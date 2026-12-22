// hook-status.sh reports how far GitHub enforces the gates. A stand-in for the gh CLI gives the answers;
// whatever GitHub does not answer must read "unknown", never as enabled.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import { copyTemplate, tempDir, tempRepo, writeFiles } from './helpers.mjs';

const WORKFLOW = 'jobs:\n  policy:\n    runs-on: x\n  check:\n    runs-on: x\n';
const OWNERS = '# owners\n/scripts/ @tim\n/.github/ @tim\n';
// Answers of a repository with everything on; each test changes some. "!text" is a failing answer.
const FULL = {
  repo: 'o/r main WRITE', workflow: WORKFLOW, branch: 'policy\ncheck', rules: '',
  protection: 'true true', codeowners: OWNERS, errors: '0',
};
const GH = `#!/bin/sh
echo "$*" >> "$FAKE_GH/calls"
case "$*" in
  "repo view"*) f=repo ;;
  *contents/.github/workflows/quality.yml*) f=workflow ;;
  *contents/.github/CODEOWNERS*) f=codeowners ;;
  *codeowners/errors*) f=errors ;;
  *rules/branches/*) f=rules ;;
  *branches/main/protection*) f=protection ;;
  *branches/main*) f=branch ;;
  *) echo "unexpected: $*" >&2; exit 2 ;;
esac
case "$(cat "$FAKE_GH/$f")" in "!"*) sed 's/^!//' "$FAKE_GH/$f" >&2; exit 1 ;; esac
cat "$FAKE_GH/$f"
`;

function status(answers = {}, { remote = true, args = [], env = {} } = {}) {
  const { dir, git } = tempRepo();
  copyTemplate('scripts/hook-status.sh', dir);
  if (remote) git('remote', 'add', 'origin', 'https://github.com/o/r.git');
  const fake = tempDir();
  writeFiles(fake, { 'bin/gh': GH, ...Object.fromEntries(Object.entries({ ...FULL, ...answers }).map(([name, text]) => [name, `${text}\n`])) });
  chmodSync(join(fake, 'bin/gh'), 0o755);
  const path = Object.keys(process.env).find(name => name.toUpperCase() === 'PATH');
  const run = spawnSync('bash', ['scripts/hook-status.sh', ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, HOOK_STATUS_OFFLINE: '', [path]: join(fake, 'bin') + delimiter + process.env[path], FAKE_GH: fake.replaceAll('\\', '/'), ...env } });
  return { out: run.stdout + run.stderr, status: run.status, asked: existsSync(join(fake, 'calls')) };
}
const level = out => out.split('\n').find(line => line.includes('Protection:')) ?? '';

test('each protection level is reported when GitHub proves it', () => {
  assert.match(level(status({}, { remote: false }).out), /^• Protection: local only\./);
  assert.match(level(status({ workflow: '!gh: Not Found (HTTP 404)' }).out), /^• Protection: local only\./);
  const advisory = status({ branch: 'check' });
  assert.match(level(advisory.out), /^• Protection: CI, advisory\..*red: policy\.$/);
  assert.match(level(status({ branch: '' }).out), /advisory.*red: policy, check\.$/);
  const required = status({ protection: 'false true' });
  assert.match(level(required.out), /^✓ Protection: CI required \(o\/r, main\)/);
  assert.match(required.out, /Changes to the gate files need no approval/);
  assert.match(level(status().out), /^✓ Protection: CI required, gate changes need approval/);
  // The same through a ruleset, and an older setup with one job.
  assert.match(level(status({ branch: '', rules: 'check policy\ncheck check\nreview true', protection: '!HTTP 404' }).out), /gate changes need approval/);
  assert.match(level(status({ workflow: 'jobs:\n  check:\n    runs-on: x\n', branch: 'check' }).out), /gate changes need approval/);
});

test('approval is reported only with a CODEOWNERS file that works', () => {
  for (const [answers, reason] of [
    [{ codeowners: '!gh: Not Found (HTTP 404)' }, /there is no \.github\/CODEOWNERS/],
    [{ codeowners: '/scripts/ @OWNER\n/.github/ @OWNER\n' }, /does not give/],
    [{ codeowners: '/scripts/ @tim\n' }, /does not give/],
    [{ errors: '2' }, /reports errors/],
  ]) {
    const { out } = status(answers);
    assert.match(level(out), /^✓ Protection: CI required \(/);
    assert.match(out, reason);
  }
});

test('what cannot be read is unknown, never enabled', () => {
  const unknown = [
    [{ repo: '!To get started with GitHub CLI, please run: gh auth login' }],
    [{ repo: '!error connecting to api.github.com' }],
    [{ workflow: '!gh: Forbidden (HTTP 403)' }],
    [{ workflow: '!error connecting to api.github.com' }],
    [{ branch: '!gh: Not Found (HTTP 404)' }],
    [{ branch: '', rules: '!gh: Server Error (HTTP 502)' }],
    [{ workflow: 'jobs:\n  other:\n' }],
    [{}, { env: { HOOK_STATUS_OFFLINE: '1' } }],
  ];
  for (const [answers, options] of unknown) {
    const { out } = status(answers, options);
    assert.match(level(out), /^• Protection: unknown\./, JSON.stringify([answers, options]));
    assert.doesNotMatch(out, /Protection: (CI|local)|✓ Protection/);
  }
  // Required checks are proven, the approval is not: say so, and do not claim it.
  for (const answers of [{ protection: '!gh: Not Found (HTTP 404)' }, { protection: '!gh: Forbidden (HTTP 403)' }, { codeowners: '!gh: (HTTP 500)' }, { errors: '!gh: (HTTP 500)' }]) {
    const { out } = status(answers);
    assert.match(level(out), /^✓ Protection: CI required \(/);
    assert.match(out, /approval: unknown/, JSON.stringify(answers));
    assert.doesNotMatch(out, /need approval|need no approval/);
  }
  // An administrator who gets 404 knows there is no such setting.
  assert.match(status({ repo: 'o/r main ADMIN', branch: '', rules: 'check policy\ncheck check', protection: '!gh: Not Found (HTTP 404)' }).out, /need no approval/);
});

test('no GitHub CLI: unknown', () => {
  // A copy of the script where the lookup finds no gh, whatever this machine has installed.
  const { out } = status({}, { env: { BASH_ENV: (() => { const dir = tempDir(); writeFiles(dir, { env: 'command() { [ "$2" = gh ] && return 1; builtin command "$@"; }\n' }); return join(dir, 'env').replaceAll('\\', '/'); })() } });
  assert.match(level(out), /^• Protection: unknown\. The GitHub CLI/);
});

test('a required check that anyone can set to green is pointed out', () => {
  assert.match(status({ branch: 'policy\ncheck\nany policy\nsrc check' }).out, /set these checks to green: policy\. Choose/);
  assert.doesNotMatch(status({ branch: 'policy\ncheck\nsrc policy\nsrc check' }).out, /to green/);
  assert.doesNotMatch(status({ branch: 'policy\ncheck\nany policy\nany check', rules: 'check src policy\ncheck src check' }).out, /to green/);
});

test('bypass by an administrator is mentioned; the level never changes the exit status; --quiet asks nothing', () => {
  assert.match(status({ protection: 'true false' }).out, /Administrators can bypass this/);
  assert.match(status({ repo: 'o/r main ADMIN' }).out, /login on this machine is an administrator/);
  assert.doesNotMatch(status().out, /administrator/i);
  assert.equal(status().status, status({ repo: '!offline' }).status);
  const quiet = status({}, { args: ['--quiet'] });
  assert.equal(quiet.asked, false);
  assert.doesNotMatch(quiet.out, /Protection/);
  assert.equal(status().asked, true, 'control');
});
