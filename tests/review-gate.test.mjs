// review-gate.mjs: every finding needs a disposition; confirmed findings need red -> green proof.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import test from 'node:test';
import { checkDispositions, extractFindings, findingId, readDispositions } from '../skills/trust-pyramid/templates/scripts/review-gate.mjs';
import { existsSync, readFileSync } from 'node:fs';
import { TEMPLATES, copyTemplate, tempDir, tempRepo, workflowStep, writeFiles } from './helpers.mjs';

// A child `node --test` inherits NODE_TEST_CONTEXT from this runner and then always exits 0.
const { NODE_TEST_CONTEXT: _ignored, ...cleanEnv } = process.env;

const finding = { file: 'src/price.mjs', line: 1, summary: 'Discount can make the price negative', failure_scenario: 'price(5, 10) returns -5' };

test('extractFindings accepts plain arrays, {findings}, and fenced model replies', () => {
  assert.deepEqual(extractFindings('[]'), []);
  assert.equal(extractFindings(JSON.stringify({ findings: [finding] })).length, 1);
  assert.equal(extractFindings(`Here you go:\n\`\`\`json\n${JSON.stringify([finding])}\n\`\`\``).length, 1);
  assert.throws(() => extractFindings('no json here'));
});

test('finding IDs are stable across whitespace and case changes', () => {
  assert.equal(findingId(finding), findingId({ ...finding, summary: '  discount can make the PRICE   negative ' }));
  assert.match(findingId(finding), /^[0-9a-f]{8}$/);
});

test('dispositions: missing, short reasons and incomplete confirmations are rejected', () => {
  const id = findingId(finding);
  assert.equal(checkDispositions([finding], {}).length, 1);
  assert.equal(checkDispositions([finding], { [id]: { status: 'rejected', reason: 'nope' } }).length, 1);
  assert.equal(checkDispositions([finding], { [id]: { status: 'rejected', reason: 'Prices are clamped by the caller in src/cart.mjs:12.' } }).length, 0);
  assert.equal(checkDispositions([finding], { [id]: { status: 'confirmed', testFiles: [] } }).length, 1);
});

test('deferred findings must be tracked in rule-candidates.md', () => {
  const id = findingId(finding);
  const deferred = { [id]: { status: 'deferred', reason: 'Needs a schema migration, scheduled for next sprint.' } };
  assert.equal(checkDispositions([finding], deferred, '| negative prices | 1 | ... |').length, 1);
  assert.equal(checkDispositions([finding], deferred, `| negative prices (${id}) | 1 | src/price.mjs:1 |`).length, 0);
});

function scenario({ fixed, testAsserts, testImport = 'price', baseArgs }) {
  const { dir, git } = tempRepo({
    'src/price.mjs': 'export const price = (base, discount) => base - discount;\n',
  });
  copyTemplate('scripts/review-gate.mjs', dir);
  git('add', '-A');
  git('commit', '-q', '-m', 'gate');
  git('branch', 'base');
  const files = {
    'test/price.test.mjs': `import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { ${testImport} } from '../src/price.mjs';\ntest('price', () => { ${testAsserts} });\n`,
    '.ai-review/review.json': JSON.stringify([finding]),
    'quality/review-dispositions.json': JSON.stringify({ findings: { [findingId(finding)]: {
      status: 'confirmed', testFiles: ['test/price.test.mjs'], testCommand: 'node --test test/price.test.mjs' } } }),
  };
  if (baseArgs?.length === 0) git('checkout', '-q', '-b', 'feature');  // main stays at the old code
  if (fixed) files['src/price.mjs'] = 'export const price = (base, discount) => Math.max(0, base - discount);\nexport const clampedPrice = price;\n';
  writeFiles(dir, files);
  git('add', '-A');
  git('commit', '-q', '-m', 'head');
  return spawnSync('node', ['scripts/review-gate.mjs', ...(baseArgs ?? ['--base', 'base'])], { cwd: dir, encoding: 'utf8', env: cleanEnv });
}

test('a red base run caused by an import error does not count as evidence', () => {
  const result = scenario({ fixed: true, testImport: 'clampedPrice', testAsserts: 'assert.equal(clampedPrice(5, 10), 0);' });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /wrong reason/);
});

test('without a remote, the base defaults to main', () => {
  const result = scenario({ fixed: true, testAsserts: 'assert.equal(price(5, 10), 0);', baseArgs: [] });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test('confirmed finding passes when the test is red on base and green on head', () => {
  const result = scenario({ fixed: true, testAsserts: 'assert.equal(price(5, 10), 0);' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Gate passed/);
});

test('confirmed finding fails when the test already passes on base (proves nothing)', () => {
  const result = scenario({ fixed: true, testAsserts: 'assert.equal(price(10, 5), 5);' });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /PASSES on base/);
});

test('confirmed finding fails when the fix does not make the test pass', () => {
  const result = scenario({ fixed: false, testAsserts: 'assert.equal(price(5, 10), 0);' });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /FAILS on head/);
});

test('gate fails closed when the review output is missing', () => {
  const { dir } = tempRepo();
  copyTemplate('scripts/review-gate.mjs', dir);
  const result = spawnSync('node', [join(dir, 'scripts/review-gate.mjs'), '--no-evidence'], { cwd: dir, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /fails closed/);
});

test('a bug introduced by the PR itself is proven against the reviewed commit, not main', () => {
  const { dir, git } = tempRepo({ 'src/price.mjs': 'export const total = items => items.length;\n' });
  copyTemplate('scripts/review-gate.mjs', dir);
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  git('checkout', '-q', '-b', 'feature');
  // The PR adds new code with a bug; the reviewer looks at this commit.
  writeFiles(dir, { 'src/discount.mjs': 'export const discount = (price, percent) => price - percent;\n' });
  git('add', '-A');
  git('commit', '-q', '-m', 'add discount (buggy)');
  const reviewed = git('rev-parse', 'HEAD').trim();
  const bug = { file: 'src/discount.mjs', line: 1, summary: 'Discount subtracts the percent instead of a percentage' };
  writeFiles(dir, {
    'src/discount.mjs': 'export const discount = (price, percent) => price * (1 - percent / 100);\n',
    'test/discount.test.mjs': "import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { discount } from '../src/discount.mjs';\ntest('10% off 200 is 180', () => { assert.equal(discount(200, 10), 180); });\n",
    '.ai-review/review.json': JSON.stringify({ reviewed_sha: reviewed, findings: [bug] }),
    'quality/review-dispositions.json': JSON.stringify({ findings: { [findingId(bug)]: {
      status: 'confirmed', testFiles: ['test/discount.test.mjs'], testCommand: 'node --test test/discount.test.mjs' } } }),
  });
  git('add', '-A');
  git('commit', '-q', '-m', 'fix discount');
  const result = spawnSync('node', ['scripts/review-gate.mjs'], { cwd: dir, encoding: 'utf8', env: cleanEnv });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Gate passed/);
});

test('the reviewed commit must be a real ancestor of HEAD, not HEAD itself', () => {
  const { dir, git } = tempRepo({ 'src/a.mjs': 'export const a = 1;\n' });
  copyTemplate('scripts/review-gate.mjs', dir);
  const bug = { file: 'src/a.mjs', line: 1, summary: 'a should be two' };
  const confirmed = { findings: { [findingId(bug)]: { status: 'confirmed', testFiles: ['test/a.test.mjs'], testCommand: 'node --test test/a.test.mjs' } } };
  writeFiles(dir, {
    'test/a.test.mjs': "import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { a } from '../src/a.mjs';\ntest('a', () => assert.equal(a, 1));\n",
    'quality/review-dispositions.json': JSON.stringify(confirmed),
  });
  git('add', '-A');
  git('commit', '-q', '-m', 'head');
  const head = git('rev-parse', 'HEAD').trim();
  const runWith = reviewed => {
    writeFiles(dir, { '.ai-review/review.json': JSON.stringify({ reviewed_sha: reviewed, findings: [bug] }) });
    return spawnSync('node', ['scripts/review-gate.mjs'], { cwd: dir, encoding: 'utf8', env: cleanEnv });
  };
  assert.match(runWith(head).stdout, /reviewed commit is HEAD itself/);
  assert.match(runWith('0123456789abcdef0123456789abcdef01234567').stdout, /does not exist/);
  git('checkout', '-q', '--orphan', 'other');
  git('commit', '-q', '-m', 'unrelated', '--allow-empty');
  const unrelated = git('rev-parse', 'HEAD').trim();
  git('checkout', '-q', 'main');
  assert.match(runWith(unrelated).stdout, /not an ancestor of HEAD/);
});

// The CI step of quality-review.yml, with the environment the workflow gives it.
function runReviewStep(dir, base, env = {}) {
  const temp = tempDir();
  const summary = join(temp, 'summary.md');
  const result = spawnSync('bash', ['-c', workflowStep('quality-review.yml', "Review gate (base branch's copy)")], {
    cwd: dir, encoding: 'utf8', env: { ...cleanEnv, BASE_SHA: base, RUNNER_TEMP: temp, GITHUB_STEP_SUMMARY: summary, GITHUB_ACTIONS: 'true', ...workflowEnv(), ...env },
  });
  return { ...result, summary: result.stdout.includes('## AI review') ? readFileSync(summary, 'utf8') : '' };
}
function workflowEnv() {
  const step = readFileSync(join(TEMPLATES, 'github/workflows/quality-review.yml'), 'utf8').split("name: Review gate (base branch's copy)")[1];
  const mode = step.match(/^ +REVIEW_GATE_MODE: (\w+)/m)?.[1];
  return mode ? { REVIEW_GATE_MODE: mode } : {};
}

test('in CI the review gate is advisory: open findings are shown and do not fail the job', () => {
  const { dir, git } = tempRepo({ 'src/price.mjs': 'export const price = 1;\n' });
  copyTemplate('scripts/review-gate.mjs', dir);
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD').trim();
  writeFiles(dir, { '.ai-review/review.json': JSON.stringify([finding]), 'quality/review-dispositions.json': '{"findings":{}}' });
  const result = runReviewStep(dir, base);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.summary, /advisory: does not block the merge/);
  assert.match(result.summary, /Open points \(advisory\)[^]*no disposition for "Discount can make the price negative"/);
  assert.match(result.stdout, /::warning title=AI review \(advisory\)::1 open point/);

  // The same findings still block when a project chooses to, and when the script is run by hand.
  assert.equal(runReviewStep(dir, base, { REVIEW_GATE_MODE: 'block' }).status, 1);
  const { REVIEW_GATE_MODE: _unset, ...plain } = cleanEnv;
  assert.equal(spawnSync('node', ['scripts/review-gate.mjs'], { cwd: dir, encoding: 'utf8', env: plain }).status, 1);
  // Not findings: a typo in the mode, or no review at all.
  assert.equal(runReviewStep(dir, base, { REVIEW_GATE_MODE: 'advisry' }).status, 1);
  git('rm', '-q', '-r', '--cached', '--ignore-unmatch', '.ai-review');
  writeFiles(dir, { '.ai-review/review.json': 'the model timed out' });
  assert.notEqual(runReviewStep(dir, base).status, 0);
});

test('an honest fix that CI reviewed again does not block the merge', () => {
  const { dir, git } = tempRepo({ 'src/price.mjs': 'export const price = (base, discount) => base - discount;\n' });
  copyTemplate('scripts/review-gate.mjs', dir);
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD').trim();
  git('checkout', '-q', '-b', 'pr');
  writeFiles(dir, {
    'src/price.mjs': 'export const price = (base, discount) => Math.max(0, base - discount);\n',
    'test/price.test.mjs': "import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { price } from '../src/price.mjs';\ntest('price', () => { assert.equal(price(5, 10), 0); });\n",
    'quality/review-dispositions.json': JSON.stringify({ findings: { [findingId(finding)]: { status: 'confirmed', testFiles: ['test/price.test.mjs'], testCommand: 'node --test test/price.test.mjs' } } }),
  });
  git('add', '-A');
  git('commit', '-q', '-m', 'fix, test and disposition');
  const fixed = git('rev-parse', 'HEAD').trim();
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', 'the merge commit CI checks out', 'pr');
  writeFiles(dir, { '.ai-review/review.json': JSON.stringify({ reviewed_sha: fixed, findings: [finding] }) });
  const result = runReviewStep(dir, base);
  assert.match(result.summary, /PASSES on/, 'the known flaw: the red side already has the fix');
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test('a disposition in the wrong format is a readable open point, not a crash', () => {
  const id = findingId(finding);
  const { dir, git } = tempRepo({ 'src/price.mjs': 'export const price = 1;\n' });
  copyTemplate('scripts/review-gate.mjs', dir);
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD').trim();
  git('commit', '-q', '--allow-empty', '-m', 'pr');
  const review = JSON.stringify({ reviewed_sha: base, findings: [finding] });
  const one = disposition => JSON.stringify({ findings: { [id]: disposition } });
  const cases = [
    ['no testFiles', one({ status: 'confirmed' }), /need testFiles \(non-empty array of file paths\) and testCommand/],
    ['testFiles is a string', one({ status: 'confirmed', testFiles: 'a.test.mjs', testCommand: 'true' }), /need testFiles/],
    ['testFiles holds a number', one({ status: 'confirmed', testFiles: [1], testCommand: 'true' }), /need testFiles/],
    ['testFiles holds a folder', one({ status: 'confirmed', testFiles: ['src'], testCommand: 'false' }), /src in testFiles is not a file/],
    ['no testCommand', one({ status: 'confirmed', testFiles: ['a.test.mjs'] }), /and testCommand/],
    ['rejected without a reason', one({ status: 'rejected' }), /rejection needs a concrete reason/],
    ['null', one(null), /no disposition for/],
    ['a string', one('confirmed'), /status must be/],
    ['broken JSON', '{"findings": {', /review-dispositions\.json cannot be read as JSON/],
    ['top level null', 'null', /review-dispositions\.json must look like/],
    ['findings is a list', '{"findings": []}', /review-dispositions\.json must look like/],
  ];
  for (const [name, text, message] of cases) {
    writeFiles(dir, { '.ai-review/review.json': review, 'quality/review-dispositions.json': text });
    const advisory = runReviewStep(dir, base);
    assert.equal(advisory.status, 0, `${name}: ${advisory.stdout}${advisory.stderr}`);
    assert.match(advisory.summary, /Discount can make the price negative \(src\/price\.mjs:1\)/, `${name}: the finding is shown`);
    assert.match(advisory.summary.split('### Open points (advisory)')[1] ?? '', message, name);
    assert.doesNotMatch(advisory.summary + advisory.stderr, /TypeError|undefined|Gate passed/, name);
    const block = runReviewStep(dir, base, { REVIEW_GATE_MODE: 'block' });
    assert.equal(block.status, 1, `${name}: block mode still fails`);
    assert.match(block.summary, message, name);
  }
  // Harmless: a correct rejection, and no dispositions file at all when there is nothing to dispose of.
  writeFiles(dir, { 'quality/review-dispositions.json': one({ status: 'rejected', reason: 'Prices are clamped by the caller in src/cart.mjs:12.' }) });
  assert.match(runReviewStep(dir, base, { REVIEW_GATE_MODE: 'block' }).summary, /Gate passed/);
  assert.deepEqual(readDispositions(join(dir, 'missing.json')), { dispositions: {}, problems: [] });
});

// The ai-review job from the PR's checkout to the recorded review. reviewer: what the model step writes, or null.
function runAiReviewJob({ committed, reviewer }) {
  const { dir, git } = tempRepo(committed === undefined ? {} : { '.ai-review/review.json': committed });
  copyTemplate('scripts/review-gate.mjs', dir);
  const step = name => spawnSync('bash', ['-e', '-c', workflowStep('quality-review.yml', name)
    .replaceAll('${{ runner.temp }}/review-gate.mjs', './scripts/review-gate.mjs')], {
    cwd: dir, encoding: 'utf8', env: { ...cleanEnv, HEAD_SHA: git('rev-parse', 'HEAD').trim() },
  });
  const removed = step('Remove a review file that came with the PR');
  assert.equal(removed.status, 0, removed.stderr);
  const file = '.ai-review/review.json';
  assert.equal(existsSync(join(dir, file)), false);
  if (reviewer !== null) writeFiles(dir, { [file]: reviewer });
  const recorded = step('Record the reviewed commit');
  return { ...recorded, review: recorded.status === 0 ? JSON.parse(readFileSync(join(dir, file), 'utf8')) : null };
}

test('a review.json committed in the PR is never taken as the review', () => {
  for (const committed of [undefined, '[]', JSON.stringify({ reviewed_sha: 'x', findings: [] })]) {
    const silent = runAiReviewJob({ committed, reviewer: null });
    assert.equal(silent.status, 1, `committed ${committed}: no review must fail`);
    assert.match(silent.stdout, /::error title=No AI review::The reviewer wrote no/);
    assert.equal(runAiReviewJob({ committed, reviewer: '' }).status, 1, 'an empty file is no review');
    // Harmless: a reviewer that really answers, with findings or with none.
    assert.deepEqual(runAiReviewJob({ committed, reviewer: JSON.stringify([finding]) }).review.findings, [finding]);
    const none = runAiReviewJob({ committed, reviewer: '[]' });
    assert.equal(none.status, 0, none.stdout + none.stderr);
    assert.deepEqual(none.review.findings, []);
    assert.match(none.review.reviewed_sha, /^[0-9a-f]{40}$/);
  }
});

test('both review jobs drop the committed review before the cache, the reviewer or the artifact writes one', () => {
  const workflow = readFileSync(join(TEMPLATES, 'github/workflows/quality-review.yml'), 'utf8');
  const [aiReview, gate] = workflow.split(/^  review-gate:$/m);
  const order = (text, ...parts) => { const at = parts.map(part => text.indexOf(part)); assert.ok(at.every((value, index) => value >= 0 && (index === 0 || value > at[index - 1])), parts.join(' -> ')); };
  order(aiReview, 'actions/checkout@', 'rm -f .ai-review/review.json', 'actions/cache@', 'anthropics/claude-code-action@', 'name: Record the reviewed commit');
  order(gate, 'actions/checkout@', 'rm -f .ai-review/review.json', 'actions/download-artifact@', 'name: Review gate');
});
