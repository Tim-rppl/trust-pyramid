// Runs the jobs of quality.yml ("policy" and "check") as the workflow writes them, each in its own clone
// (in CI: its own machine), on a small project whose linter is the real oxlint.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { copyTemplate, tempDir, tempRepo, workflowStep, writeFiles } from './helpers.mjs';

export const OXLINT = join(dirname(createRequire(import.meta.url).resolve('oxlint/package.json')), 'bin', 'oxlint');
export const { NODE_TEST_CONTEXT: _ignored, ...cleanEnv } = process.env; // a nested `node --test` would always exit 0
const CONFIG = JSON.stringify({ rules: { 'no-debugger': 'error' } });
export const VIOLATION = { 'web/src/app.js': 'export const ok = 1;\ndebugger;\n' };
export const manifest = (extra = {}) => `${JSON.stringify({ name: 'web', private: true, type: 'module', ...extra }, null, 2)}\n`;

// The base's "install": a package that starts the real oxlint. It leaves a line in the log.
const INSTALL = `mkdir -p lint/node_modules/oxlint/bin && echo '{"name":"oxlint","version":"0.0.0"}' > lint/node_modules/oxlint/package.json && cp lint/run-oxlint.cjs lint/node_modules/oxlint/bin/oxlint && echo "installed the base's linter"\n`;
const RUN_OXLINT = `const r = require('child_process').spawnSync(process.execPath, [${JSON.stringify(OXLINT)}, ...process.argv.slice(2)], { stdio: 'inherit' }); process.exit(r.status ?? 1);\n`;

export function project({ checks, setup, files = {} } = {}) {
  const { dir, git } = tempRepo({
    'web/src/app.js': 'export const ok = 1;\n',
    'web/src/util/names.js': 'export const names = [];\n',
    'web/test/app.test.mjs': "import test from 'node:test';\ntest('ok', () => {});\n",
    'web/package.json': manifest({ version: '1.0.0', dependencies: { leftpad: '1.0.0' } }),
    'web/tsconfig.json': '{"compilerOptions":{"strict":true}}\n',
    '.gitignore': 'node_modules/\n.quality-state/\n',
    '.oxlintrc.json': CONFIG,
    'lint/install.sh': INSTALL,
    'lint/run-oxlint.cjs': RUN_OXLINT,
  });
  copyTemplate('lint/oxlint.mjs', dir);
  copyTemplate('gitattributes', dir, '.gitattributes');
  for (const file of ['check.sh', 'policy-check.sh', 'trusted-check.sh', 'no-suppressions.sh', 'gate-log.sh']) copyTemplate(`scripts/${file}`, dir);
  for (const file of ['protected-paths.txt', 'allowed-suppressions.txt']) copyTemplate(`quality/${file}`, dir);
  const check = join(dir, 'scripts/check.sh');
  writeFileSync(check, readFileSync(check, 'utf8')
    .replace(/CHECKS=\([\s\S]*?\n\)/, () => `CHECKS=(\n${(checks ?? [
      '"web/ lint/|lint|node lint/oxlint.mjs -c .oxlintrc.json --disable-nested-config web|fast,policy"',
      '"web/|tests|node --test web/test/app.test.mjs"',
    ]).map(line => `  ${line}`).join('\n')}\n)`)
    .replace(/SETUP=\([\s\S]*?\n\)/, () => `SETUP=(\n  ${setup ?? '"lint/node_modules/oxlint/package.json|bash lint/install.sh|web/ lint/|policy"'}\n)`));
  writeFiles(dir, files);
  git('add', '-A');
  git('commit', '-q', '-m', 'gates');
  git('branch', 'base');
  git('checkout', '-q', '-b', 'pr');
  const pr = (edits, prepare) => {
    writeFiles(dir, edits);
    prepare?.(dir);
    git('add', '-A', '-f');
    git('commit', '-q', '-m', 'pr', '--allow-empty', '--no-verify');
  };
  return { dir, git, pr };
}

// Runs one job of quality.yml in a fresh clone. before: the workflow's own install step (job "check" only).
export function job(name, { dir, git }, { before, base = 'base', sha = '' } = {}) {
  const clone = join(tempDir(), 'clone');
  spawnSync('git', ['clone', '-q', '-c', 'core.autocrlf=false', '-b', 'pr', dir, clone]);
  const temp = tempDir();
  const summary = join(temp, 'summary.md');
  writeFileSync(summary, '');
  const env = { ...cleanEnv, BASE_SHA: git('rev-parse', base).trim(), RUNNER_TEMP: temp.replaceAll('\\', '/'), TRUST_GATE: 'ci', GITHUB_SHA: sha, GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: summary.replaceAll('\\', '/') };
  const step = { policy: "Policy with the base branch's rules, the PR's files as data", check: "Checks with the base branch's rules" }[name];
  const result = spawnSync('bash', ['-c', `${before ? `{ ${before}; } || exit 9\n` : ''}${workflowStep('quality.yml', step)}`], { cwd: clone, encoding: 'utf8', env });
  return { status: result.status, log: result.stdout + result.stderr, summary: readFileSync(summary, 'utf8'), clone };
}
export const lintDirectly = ({ dir, git }, args = ['-c', '.oxlintrc.json']) => {
  const clone = join(tempDir(), 'clone');
  spawnSync('git', ['clone', '-q', '-c', 'core.autocrlf=false', '-b', 'pr', dir, clone]);
  assert.ok(git);
  return spawnSync(process.execPath, [OXLINT, ...args, 'web'], { cwd: clone, encoding: 'utf8' }).status;
};

// A linter that, like ruff, mypy or tsc, reads the nearest config file of a given name above each source file.
export const NEAREST = `const fs = require('fs'), path = require('path');
const [name, root] = process.argv.slice(2); let bad = 0;
const nearest = dir => { for (;;) { const file = path.join(dir, name); if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8'); if (path.resolve(dir) === process.cwd()) return ''; dir = path.dirname(dir); } };
const walk = dir => { for (const item of fs.readdirSync(dir, { withFileTypes: true })) { const file = path.join(dir, item.name); if (item.isDirectory()) walk(file); else if (/FORBIDDEN/.test(fs.readFileSync(file, 'utf8')) && !/off/.test(nearest(dir))) { console.log(file); bad = 1; } } };
walk(root); process.exit(bad);
`;
