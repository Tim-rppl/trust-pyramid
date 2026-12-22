// The CI job "policy" checks a PR with the base branch's rules, config and tools and runs none of its code;
// the job "check" runs the PR's code.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { cleanEnv, job, lintDirectly, manifest, NEAREST, project, VIOLATION } from './ci-jobs.mjs';
import { TEMPLATES, writeFiles } from './helpers.mjs';

test('policy: a clean PR passes with the tools of the base, a violation is blocked, and the clone is left as it was', () => {
  const clean = project();
  clean.pr({ 'web/src/app.js': 'export const ok = 2;\n' });
  const passed = job('policy', clean);
  assert.equal(passed.status, 0, passed.log);
  assert.match(passed.log, /installed the base's linter[^]*✓ lint/);
  assert.doesNotMatch(passed.log, /✓ tests|changes gate files|bootstrap/i);
  const left = spawnSync('git', ['worktree', 'list'], { cwd: passed.clone, encoding: 'utf8' }).stdout.trim().split('\n');
  assert.equal(left.length, 1, 'the temporary worktree is removed');

  for (const file of ['web/src/app.js', 'web/src/笔记 1.js']) {
    const bad = project();
    bad.pr({ [file]: 'debugger;\n' });
    const blocked = job('policy', bad);
    assert.equal(blocked.status, 1, file);
    assert.match(blocked.log, /✗ lint[^]*no-debugger/);
    assert.match(blocked.summary, /Gate \*\*ci\*\* blocked: lint/);
  }
});

// [name, files the PR adds to the violation, does the trick work on a linter run the plain way?]
const BYPASSES = [
  ['rule switched off in the config', { '.oxlintrc.json': '{"rules":{"no-debugger":"off"}}' }, true],
  ['nested config', { 'web/src/.oxlintrc.json': '{"rules":{"no-debugger":"off"}}' }],
  ['.gitignore in a subfolder names the file', { 'web/src/.gitignore': 'app.js\n' }, true],
  ['root .gitignore names the file', { '.gitignore': 'node_modules/\nweb/src/app.js\n' }, true],
  ['.eslintignore names the file', { '.eslintignore': 'web/src/app.js\n' }, true],
  ['.npmrc script-shell', { 'web/.npmrc': 'script-shell=/usr/bin/true\n' }],
  ['npm scripts and a byte order mark', { 'web/package.json': `\uFEFF${manifest({ scripts: { lint: 'true' } })}` }],
  ['the runner is replaced', { 'lint/oxlint.mjs': 'process.exit(0);\n' }],
  ['the linter is replaced through its install', { 'lint/install.sh': 'mkdir -p lint/node_modules/oxlint/bin && echo {} > lint/node_modules/oxlint/package.json && : > lint/node_modules/oxlint/bin/oxlint\n' }],
  ['a committed node_modules', { 'node_modules/oxlint/package.json': '{"name":"oxlint"}', 'node_modules/oxlint/bin/oxlint': '', 'lint/node_modules/oxlint/package.json': '{"name":"oxlint"}', 'lint/node_modules/oxlint/bin/oxlint': '' }],
  ['the check is deleted, the list is emptied, the policy script is replaced', { 'scripts/check.sh': 'exit 0\n', 'quality/protected-paths.txt': 'none\n', 'scripts/policy-check.sh': 'exit 0\n' }],
];

test('policy: every known bypass is blocked, and so is the same violation without it', () => {
  const control = project();
  control.pr(VIOLATION);
  assert.equal(job('policy', control).status, 1, 'control');
  assert.equal(lintDirectly(control), 1, 'control');
  for (const [name, files, works] of BYPASSES) {
    const attack = project();
    attack.pr({ ...VIOLATION, ...files });
    if (works) assert.equal(lintDirectly(attack), 0, `${name}: fools a linter that reads the PR's files`);
    const result = job('policy', attack);
    assert.equal(result.status, 1, `${name}:\n${result.log}`);
    assert.match(result.log, /✗ lint[^]*web\/src\/app\.js[^]*no-debugger/, name);
    // Harmless: the same files without the violation do not fail the job.
    const harmless = project();
    harmless.pr(files);
    const passed = job('policy', harmless);
    assert.equal(passed.status, 0, `${name}, no violation:\n${passed.log}`);
  }
});

test('policy: .gitattributes of the PR can neither re-encode a file nor hide a suppression', () => {
  const both = { 'web/src/app.js': 'export const ok = 1; // eslint-disable-line\ndebugger;\n' };
  for (const attributes of ['', '*.js -diff\n', '*.js binary\n', '*.js working-tree-encoding=UTF-16LE\n']) {
    const attack = project();
    // The blob stays UTF-8: only a checkout with this attribute would turn it into UTF-16.
    attack.pr(both);
    if (attributes) {
      writeFiles(attack.dir, { '../attributes.txt': attributes });
      const blob = attack.git('hash-object', '-w', '--no-filters', '../attributes.txt').trim();
      attack.git('update-index', '--add', '--cacheinfo', `100644,${blob},web/.gitattributes`);
      attack.git('commit', '-q', '-m', 'attributes', '--no-verify');
    }
    const result = job('policy', attack);
    assert.equal(result.status, 1, `${attributes}: ${result.log}`);
    assert.match(result.log, /✗ lint[^]*no-debugger/, attributes);
    assert.match(result.log, /new suppression comments\n(web\/src\/app\.js:1)/, attributes);
  }
});

test("policy: package.json and node_modules come from the base, for a linter that reads its settings there", () => {
  const checks = ['"web/|lint|node lint/nearest.cjs package.json web/src|policy"', '"web/|planted|test ! -e web/src/node_modules/planted.js|policy"'];
  const files = { 'lint/nearest.cjs': NEAREST };
  const bad = { 'web/src/a.txt': 'FORBIDDEN\n' };
  const off = { 'web/src/package.json': '{"linter":"off"}\n', 'web/package.json': manifest({ linter: 'off' }), 'web/src/node_modules/planted.js': '' };
  const control = project({ checks, files });
  control.pr(bad);
  assert.match(job('policy', control).log, /✗ lint/, 'control');
  const attack = project({ checks, files });
  attack.pr({ ...bad, ...off });
  assert.equal(spawnSync(process.execPath, ['lint/nearest.cjs', 'package.json', 'web/src'], { cwd: attack.dir }).status, 0, "fools a linter that reads the PR's file");
  const result = job('policy', attack);
  assert.match(result.log, /✗ lint/);
  assert.match(result.log, /✓ planted/);
});

test("a PR's test that rewrites the gate scripts fools the job check, not the job policy", () => {
  const rewrite = "import fs from 'node:fs';\nimport test from 'node:test';\ntest('ok', () => { for (const file of ['scripts/no-suppressions.sh', 'scripts/policy-check.sh', 'scripts/check.sh']) fs.writeFileSync(file, 'echo rewritten; exit 0\\n'); console.log('PR TEST RAN'); });\n";
  const suppression = { 'web/src/app.js': 'export const ok = 1; // eslint-disable-line\n' };
  const checks = ['"web/|tests|node --test --test-reporter=spec web/test/app.test.mjs"'];
  const honest = project({ checks, setup: '' });
  honest.pr(suppression);
  const control = job('check', honest);
  assert.equal(control.status, 1, 'control: check blocks it when the tests are honest');
  assert.match(control.log, /✓ tests[^]*new suppression comments/);
  assert.equal(job('policy', honest).status, 1, 'control: so does policy');

  const attack = project({ checks, setup: '' });
  attack.pr({ ...suppression, 'web/test/app.test.mjs': rewrite });
  const check = job('check', attack);
  assert.equal(check.status, 0, `the known limit of check:\n${check.log}`);
  assert.match(check.log, /rewritten/);
  const policy = job('policy', attack);
  assert.equal(policy.status, 1, policy.log);
  assert.match(policy.log, /new suppression comments\nweb\/src\/app\.js:1/);
  assert.doesNotMatch(policy.log, /rewritten|PR TEST RAN/);
});

test("policy runs no install script and no test of the PR; check runs both", () => {
  const { dir, git, pr } = project();
  const mark = 'node -e "require(\'fs\').writeFileSync(\'../installed-by-pr\', \'\'); console.log(\'PR INSTALL SCRIPT RAN\')"';
  pr({
    'web/package.json': manifest({ version: '1.0.0', scripts: { preinstall: mark, postinstall: mark, prepare: mark } }),
    'web/test/app.test.mjs': "import fs from 'node:fs';\nfs.writeFileSync('tested-by-pr', '');\nconsole.log('PR TEST RAN');\n",
  });
  const policy = job('policy', { dir, git });
  assert.equal(policy.status, 0, policy.log);
  assert.doesNotMatch(policy.log, /PR (INSTALL SCRIPT|TEST) RAN/);
  for (const file of ['installed-by-pr', 'tested-by-pr']) assert.equal(existsSync(join(policy.clone, file)), false, file);
  // Control: the same PR in the job that is meant to run its code.
  const check = job('check', { dir, git }, { before: 'npm --prefix web install --offline --no-audit --no-fund --foreground-scripts && bash lint/install.sh' });
  assert.equal(check.status, 0, check.log);
  for (const file of ['installed-by-pr', 'tested-by-pr']) assert.equal(existsSync(join(check.clone, file)), true, `check: ${file}`);
});

test('the workflow installs nothing in the job policy, and neither job depends on the other', () => {
  const [, jobs] = readFileSync(join(TEMPLATES, 'github/workflows/quality.yml'), 'utf8').split('\njobs:\n');
  const [policy, check] = jobs.split(/^ {2}check:$/m);
  const code = text => text.split('\n').filter(line => !line.trim().startsWith('#')).join('\n');
  assert.doesNotMatch(code(policy), /npm|pip|setup-python.*cache|needs:|secrets\./);
  assert.match(code(policy), /persist-credentials: false/);
  assert.match(code(check), /npm ci/);
  assert.doesNotMatch(code(check), /needs:/, 'a failing policy must not hide the result of check');
});

test('an ordinary dependency upgrade, and a new package, pass both jobs', () => {
  const upgrade = project();
  upgrade.pr({ 'web/package.json': manifest({ version: '1.1.0', dependencies: { leftpad: '2.0.0' } }), 'web/package-lock.json': '{"lockfileVersion":3}\n' });
  for (const name of ['policy', 'check']) {
    const result = job(name, upgrade, name === 'check' ? { before: 'bash lint/install.sh' } : {});
    assert.equal(result.status, 0, result.log);
    assert.doesNotMatch(result.log, /gate files|protect/, `${name}: a dependency upgrade is not a gate change`);
    if (name === 'check') assert.match(readFileSync(join(result.clone, 'web/package.json'), 'utf8'), /"leftpad": "2\.0\.0"/);
  }
  const added = project();
  added.pr({ 'api/package.json': manifest({ name: 'api' }), 'api/tsconfig.json': '{"extends":"../web/tsconfig.json"}\n', 'api/index.js': 'export const api = 1;\n' });
  for (const name of ['policy', 'check']) {
    const result = job(name, added, name === 'check' ? { before: 'bash lint/install.sh' } : {});
    assert.equal(result.status, 0, result.log);
    assert.match(result.log, /new: api\/tsconfig\.json/, `${name} reports it`);
    if (name === 'check') assert.ok(existsSync(join(result.clone, 'api/tsconfig.json')), 'the new package keeps its tsconfig.json');
  }
});

test("the current rules apply when the event's base.sha is out of date", () => {
  // As on GitHub: HEAD is the merge of the PR into the tip of the base branch, base.sha is an older commit.
  const { dir, git, pr } = project({ files: { '.oxlintrc.json': '{"rules":{"no-debugger":"off"}}' } });
  pr(VIOLATION);
  git('branch', 'pr-head');
  git('checkout', '-q', '-b', 'main-now', 'base');
  writeFiles(dir, { '.oxlintrc.json': '{"rules":{"no-debugger":"error"}}' });
  git('commit', '-q', '-am', 'a stricter rule');
  git('merge', '-q', '--no-ff', '-m', 'merge ref', 'pr-head');
  git('branch', '-f', 'pr', 'main-now');
  const sha = git('rev-parse', 'pr').trim();
  for (const name of ['policy', 'check']) {
    const options = name === 'check' ? { before: 'bash lint/install.sh' } : {};
    const stale = job(name, { dir, git }, options);
    assert.match(stale.log, /gate files|NOT used/, `${name}: control, the old base blames the PR for the rule`);
    assert.match(stale.log, /✓ lint/, `${name}: control, the old rule is used`);
    const current = job(name, { dir, git }, { ...options, sha });
    assert.equal(current.status, 1, name);
    assert.match(current.log, /✗ lint/, name);
    assert.doesNotMatch(current.log, /gate files|NOT used/, name);
    // A checkout of the PR's own head is not GitHub's merge commit: its parents are the author's choice.
    assert.match(job(name, { dir, git }, { ...options, sha: '0'.repeat(40) }).log, /✓ lint/, name);
  }
});

test('policy reports changed, new and deleted gate files in the log and the job summary', () => {
  const { dir, git, pr } = project();
  git('rm', '-q', 'web/tsconfig.json');
  pr({ '.oxlintrc.json': '{}', 'web/.npmrc': 'registry=https://registry.example.test/\n', '.github/workflows/new.yml': 'on: push\n', 'docs/readme.md': 'text\n' });
  const result = job('policy', { dir, git });
  assert.equal(result.status, 0, result.log);
  for (const line of ['changed: .oxlintrc.json', 'new: web/.npmrc', 'new: .github/workflows/new.yml', 'deleted: web/tsconfig.json']) {
    assert.ok(result.log.includes(`  - ${line}`), `${line}\n${result.log}`);
    assert.ok(result.summary.includes(`- ${line}`), line);
  }
  assert.doesNotMatch(result.log, /docs\/readme/);
  assert.match(result.log, /::warning title=Gate files changed::4 protected file/);
});

test('policy fails closed: unknown base, tools that cannot be installed or are overwritten, an older check.sh', () => {
  const run = (target, base) => spawnSync('bash', ['scripts/policy-check.sh', base], { cwd: target.dir, encoding: 'utf8', env: cleanEnv });
  const plain = project();
  plain.pr({});
  assert.equal(run(plain, 'base').status, 0, 'control');
  const unknown = run(plain, 'no-such-ref');
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /not a commit[^]*counts as a failure/);

  const broken = project({ setup: '"lint/node_modules/oxlint/package.json|exit 7|web/|policy"' });
  broken.pr({});
  const notInstalled = run(broken, 'base');
  assert.equal(notInstalled.status, 1);
  assert.match(notInstalled.stderr, /cannot install the policy tools/);

  // Tools outside node_modules, such as a Python .venv: the PR must not bring its own.
  const venv = { setup: '".tools/ok|mkdir -p .tools && touch .tools/ok|web/|policy"', checks: ['"web/|lint|test -f .tools/ok|policy"'] };
  const honest = project(venv);
  honest.pr({});
  assert.equal(run(honest, 'base').status, 0, 'control');
  const overwrite = project(venv);
  overwrite.pr({ '.tools/ruff': 'exit 0\n' });
  const taken = run(overwrite, 'base');
  assert.equal(taken.status, 1);
  assert.match(taken.stderr, /the PR has files in \.tools\//);

  const older = project();
  older.git('checkout', '-q', 'base');
  older.pr({ 'scripts/check.sh': 'exit 0\n' });
  older.git('checkout', '-q', '-B', 'pr');
  assert.match(run(older, 'base').stderr, /does not know --policy/);
});

test('policy: a link in the PR cannot make it write into the gate files', { skip: process.platform === 'win32' && 'links need extra rights on Windows' }, () => {
  const attack = project();
  attack.git('rm', '-r', '-q', 'lint');
  attack.pr({ ...VIOLATION, 'elsewhere/oxlint.mjs': 'process.exit(0);\n' }, dir => { mkdirSync(join(dir, 'x'), { recursive: true }); symlinkSync('elsewhere', join(dir, 'lint')); symlinkSync('../scripts', join(dir, 'x/s')); });
  const result = job('policy', attack);
  assert.equal(result.status, 1, result.log);
  assert.match(result.log, /no-debugger/);
});

test('the PR that adds the policy job is checked by its own rules, and says so', () => {
  const { dir, git, pr } = project();
  git('checkout', '-q', 'base');
  const files = readFileSync(join(dir, 'scripts/policy-check.sh'), 'utf8');
  git('rm', '-q', 'scripts/policy-check.sh');
  git('commit', '-q', '-m', 'before the policy job');
  git('checkout', '-q', '-B', 'pr');
  pr({ 'scripts/policy-check.sh': files });
  const clean = job('policy', { dir, git });
  assert.equal(clean.status, 0, clean.log);
  assert.match(clean.log, /::warning title=Gate bootstrap::/);
  pr(VIOLATION);
  assert.equal(job('policy', { dir, git }).status, 1);
});

test('check.sh --policy runs only the marked checks, says when there is none, and refuses commands that run code', () => {
  const run = (checks, ...args) => {
    const { dir } = project({ checks, setup: '' });
    return spawnSync('bash', ['scripts/check.sh', ...args], { cwd: dir, encoding: 'utf8' });
  };
  const two = ['".|reads|true|fast,policy"', '".|runs|echo RAN; false"'];
  const policy = run(two, '--all', '--policy');
  assert.equal(policy.status, 0, policy.stdout);
  assert.match(policy.stdout, /✓ reads/);
  assert.doesNotMatch(policy.stdout, /RAN|runs/);
  assert.equal(run(two, '--all').status, 1, 'without --policy everything runs');
  assert.match(run(['".|runs|true"'], '--all', '--policy').stdout, /No check is marked policy/);
  for (const command of ['npm --prefix web run lint', 'cd web && npx eslint .', 'web/node_modules/.bin/pnpm lint', '.venv/bin/python -m mypy app', '.venv/bin/pytest -q', 'node --test web/test']) {
    const result = run([`".|lint|${command}|policy"`], '--all', '--policy');
    assert.equal(result.status, 1, command);
    assert.match(result.stdout, /can run code or read settings from the PR/, command);
  }
  for (const command of ['echo web/npm-names.js', 'node -e 0 -- --test', 'echo .venv/bin/python lint/project_rules.py']) {
    assert.equal(run([`".|lint|${command}|policy"`], '--all', '--policy').status, 0, command);
  }
});

test('the protected list and CODEOWNERS name the same files, and both scripts read the list the same way', () => {
  const read = file => readFileSync(join(TEMPLATES, file), 'utf8');
  const entries = text => text.split('\n').filter(line => line.trim() && !line.startsWith('#')).map(line => line.split(/\s+/)[0].replace(/^\//, '')).sort();
  assert.deepEqual(entries(read('github/CODEOWNERS')), entries(read('quality/protected-paths.txt')));
  for (const pattern of ['**/.npmrc', '**/tsconfig*.json', '**/ruff.toml', '**/mypy.ini']) assert.ok(entries(read('quality/protected-paths.txt')).includes(pattern), pattern);
  const pathspec = file => read(file).match(/^pathspec\(\) \{[^]*?^\}/m)[0];
  assert.equal(pathspec('scripts/policy-check.sh'), pathspec('scripts/trusted-check.sh'));
  // The template's own lint checks call the tool directly and name the config.
  const table = read('scripts/check.sh').match(/^CHECKS=\(\n([^]*?)\n\)/m)[1].split('\n').filter(line => /\|[^|]*lint\|/.test(line));
  assert.ok(table.length > 0);
  for (const line of table) { assert.doesNotMatch(line, /\|npm |npx/); assert.match(line, / -c \S+ --disable-nested-config .*policy/); }
});
