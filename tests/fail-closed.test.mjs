// A gate that cannot do its work must fail, never pass: trusted-check.sh and no-suppressions.sh.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { copyTemplate, tempDir, tempRepo, writeFiles } from './helpers.mjs';

const BOM = '\uFEFF';
const manifest = (lint, extra = {}) => JSON.stringify({ name: 'web', private: true, scripts: { lint }, ...extra }, null, 2) + '\n';

// The lint script fails on FORBIDDEN in src/; check.sh calls it through npm.
function project(pkg = 'web/package.json') {
  const { dir, git } = tempRepo({
    'src/app.js': 'export const ok = 1;\n',
    'lint.sh': '#!/usr/bin/env bash\nif grep -rn "FORBIDDEN" "$(dirname "$0")/src"; then exit 1; fi\n',
    [pkg]: manifest('bash ../lint.sh'),
    'quality/protected-paths.txt': 'scripts/\nlint.sh\nquality/protected-paths.txt\n',
  });
  for (const file of ['scripts/check.sh', 'scripts/trusted-check.sh', 'scripts/no-suppressions.sh']) copyTemplate(file, dir);
  const check = join(dir, 'scripts/check.sh');
  writeFileSync(check, readFileSync(check, 'utf8').replace(/CHECKS=\([\s\S]*?\n\)/, `CHECKS=(\n  ".|lint|npm --prefix ${pkg.split('/')[0]} run --silent lint"\n)`));
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  git('branch', 'base');
  git('checkout', '-q', '-b', 'pr');
  const commit = files => { writeFiles(dir, files); git('add', '-A'); git('commit', '-q', '-m', 'pr', '--allow-empty'); };
  const script = join(tempDir(), 'trusted-check.sh');
  writeFileSync(script, git('show', 'base:scripts/trusted-check.sh'));
  const trusted = (base = 'base') => spawnSync('bash', [script, base], { cwd: dir, encoding: 'utf8' });
  return { dir, git, commit, trusted, script };
}
const FORBIDDEN = { 'src/app.js': 'export const bad = "FORBIDDEN";\n' };

test('trusted-check: a package.json with a byte order mark cannot bring its own scripts', () => {
  const { commit, trusted } = project();
  commit({ ...FORBIDDEN, 'web/package.json': BOM + manifest('node -e 0') });
  const result = trusted();
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /web\/package\.json: starts with a byte order mark/);
  assert.match(result.stderr, /Refusing to run untrusted gates/);
});

test('trusted-check: a changed package.json that is not valid JSON stops the run', () => {
  const { commit, trusted } = project();
  commit({ 'web/package.json': '{ "name": "web", "scripts": { "lint": "node -e 0" }, }\n' });
  const result = trusted();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /web\/package\.json: this version is not valid JSON/);
});

test('trusted-check: an unchanged odd package.json is left alone, and a PR may remove a byte order mark', () => {
  const { dir, git, commit, trusted } = project();
  git('checkout', '-q', 'base');
  commit({ 'web/package.json': BOM + manifest('bash ../lint.sh'), 'samples/package.json': '{ not json\n' });
  git('branch', '-f', 'pr');
  git('checkout', '-q', 'pr');
  commit({ 'src/app.js': 'export const ok = 2;\n' });
  assert.equal(trusted().status, 0, trusted().stdout + trusted().stderr);
  commit({ 'web/package.json': manifest('bash ../lint.sh', { dependencies: { leftpad: '1.0.0' } }) });
  const fixed = trusted();
  assert.equal(fixed.status, 0, fixed.stdout + fixed.stderr);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'web/package.json'), 'utf8')).dependencies, { leftpad: '1.0.0' });
});

test('trusted-check: scripts are restored in a directory with a non-ASCII name too', () => {
  const { commit, trusted } = project('网页/package.json');
  commit({ ...FORBIDDEN, '网页/package.json': manifest('node -e 0') });
  const result = trusted();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /网页\/package\.json \("scripts" only\)/);
});

test('an unknown base ref fails in both scripts, and is not taken for the bootstrap PR', () => {
  const { dir, commit, trusted } = project();
  commit({});
  const result = trusted('no-such-ref');
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout, /Gate bootstrap/);
  assert.match(result.stderr, /"no-such-ref" is not a commit/);
  const scan = spawnSync('bash', ['scripts/no-suppressions.sh', 'no-such-ref'], { cwd: dir, encoding: 'utf8' });
  assert.equal(scan.status, 1);
  assert.match(scan.stdout, /not a commit[^]*counts as a failure/);
  assert.doesNotMatch(scan.stdout, /✓/);
});

test('no-suppressions.sh fails when the base and HEAD share no history', () => {
  const { dir, git } = project();
  git('checkout', '-q', '--orphan', 'island');
  git('commit', '-q', '-m', 'island');
  const scan = spawnSync('bash', ['scripts/no-suppressions.sh', 'base'], { cwd: dir, encoding: 'utf8' });
  assert.equal(scan.status, 1);
  assert.match(scan.stdout, /no common commit/);
});

// Runs a script with a git that fails for one subcommand and otherwise is the real one. An exported
// function, not a fake git on PATH: Windows has both "Path" and "PATH" and its own path separator.
function withBrokenGit(dir, subcommand, script, args) {
  const command = `git() { local a; for a in "$@"; do [ "$a" = ${subcommand} ] && { echo "fatal: simulated" >&2; return 128; }; done; command git "$@"; }; export -f git; bash "$@"`;
  return spawnSync('bash', ['-c', command, 'bash', script, ...args], { cwd: dir, encoding: 'utf8' });
}

test('a failing git diff, ls-files or checkout fails the gate', () => {
  const { dir, commit, trusted, script } = project();
  commit({ 'src/app.js': 'export const ok = 2;\n' });
  const scan = 'scripts/no-suppressions.sh';
  for (const [args, subcommand] of [[['base'], 'diff'], [[], 'diff'], [[], 'ls-files']]) {
    const result = withBrokenGit(dir, subcommand, scan, args);
    assert.equal(result.status, 1, `${subcommand} ${args}: ${result.stdout}`);
    assert.match(result.stdout, /✗ no-suppressions: /);
    assert.doesNotMatch(result.stdout, /✓/);
  }
  assert.equal(withBrokenGit(dir, 'nothing', scan, ['base']).status, 0, 'control: the same tree passes with a working git');
  assert.equal(trusted().status, 0, 'control');
  for (const subcommand of ['diff', 'checkout']) {
    const result = withBrokenGit(dir, subcommand, script, ['base']);
    assert.equal(result.status, 1, subcommand);
    assert.match(result.stderr, /Refusing to run untrusted gates/);
  }
});
