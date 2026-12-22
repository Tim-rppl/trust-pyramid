// The job "check" runs the PR's code, but not with config files the PR brings for the tools to find.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { job, manifest, NEAREST, project } from './ci-jobs.mjs';

test('check: config files that tools find by themselves cannot come from the PR, in any folder', () => {
  const bad = { 'web/src/a.txt': 'FORBIDDEN\n' };
  // [file, content that switches the rule off, does the base already have the file?]
  const cases = [['web/ruff.toml', false], ['web/src/.ruff.toml', false], ['mypy.ini', false], ['web/src/mypy.ini', false], ['web/tsconfig.json', true], ['web/src/tsconfig.build.json', true]];
  for (const [file, existing] of cases) {
    const name = file.split('/').at(-1);
    const options = { checks: [`"web/|typed lint|node lint/nearest.cjs ${name} web/src"`], setup: '', files: { 'lint/nearest.cjs': NEAREST, ...(existing ? { [file]: 'on\n' } : {}) } };
    const control = project(options);
    control.pr(bad);
    assert.match(job('check', control).log, /✗ typed lint/, `${file}: control`);
    const attack = project(options);
    attack.pr({ ...bad, [file]: 'off\n' });
    const plain = spawnSync('bash', ['scripts/check.sh', '--all'], { cwd: attack.dir, encoding: 'utf8' });
    assert.equal(plain.status, 0, `${file}: fools a check that reads the PR's files`);
    const result = job('check', attack);
    assert.equal(result.status, 1, `${file}:\n${result.log}`);
    assert.match(result.log, existing ? /NOT used for this run[^]*tsconfig/ : new RegExp(`new: ${file.replaceAll('.', '\\.')} \\(removed for this run\\)`));
    const harmless = project(options);
    harmless.pr({ [file]: 'off\n' });
    assert.equal(job('check', harmless).status, 0, `${file}: no violation`);
  }
});

test('check: a new .npmrc cannot replace the shell of an npm script', () => {
  const options = { checks: ['"web/|tests|npm --prefix web run --silent test"'], setup: '', files: { 'web/package.json': manifest({ scripts: { test: 'node fail-if-forbidden.cjs' } }), 'web/fail-if-forbidden.cjs': "process.exit(require('fs').readFileSync('src/app.js', 'utf8').includes('FORBIDDEN') ? 1 : 0);\n" } };
  const bad = { 'web/src/app.js': "export const bad = 'FORBIDDEN';\n" };
  const npmrc = { 'web/.npmrc': 'script-shell=/usr/bin/true\n' };
  const control = project(options);
  control.pr(bad);
  assert.match(job('check', control).log, /✗ tests/, 'control');
  const attack = project(options);
  attack.pr({ ...bad, ...npmrc });
  if (process.platform !== 'win32') assert.equal(spawnSync('bash', ['scripts/check.sh', '--all'], { cwd: attack.dir, encoding: 'utf8' }).status, 0, 'fools a check that reads it');
  const result = job('check', attack);
  assert.equal(result.status, 1, result.log);
  assert.match(result.log, /new: web\/\.npmrc \(removed for this run\)/);
});
