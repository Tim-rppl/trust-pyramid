// no-suppressions.sh: which lines count as new suppressions, and against which commit.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { TEMPLATES, copyTemplate, tempRepo, writeFiles } from './helpers.mjs';

function project(files = {}) {
  const { dir, git } = tempRepo(files);
  copyTemplate('scripts/no-suppressions.sh', dir);
  const commit = message => { git('add', '-A'); git('commit', '-q', '-m', message, '--allow-empty'); };
  commit('gates');
  git('branch', 'base');
  git('checkout', '-q', '-b', 'pr');
  const scan = (...args) => spawnSync('bash', ['scripts/no-suppressions.sh', ...args], { cwd: dir, encoding: 'utf8' });
  return { dir, git, commit, scan };
}

// [form, a line that must be blocked, a similar line that must pass]
const FORMS = [
  ['eslint-disable', '// eslint-disable-next-line no-console', '/* eslint-enable no-console */'],
  ['oxlint-disable', '/* oxlint-disable no-console */', '// oxlint runs on this file'],
  ['eslint inline "off"', '/* eslint no-console: "off" */', '/* eslint no-console: "error" */'],
  ['eslint inline 0', '/* eslint eqeqeq: 0 */', '/* eslint max-len: ["error", 100] */'],
  ['eslint inline ["off"]', "/* eslint eqeqeq: 2, no-console: ['off'] */", '/* eslint indent: ["error", { "SwitchCase": 0 }] */'],
  ['biome-ignore', '// biome-ignore lint/suspicious/noExplicitAny: legacy', '// biome formats this file'],
  ['biome-ignore-all', '/* biome-ignore-all lint/style/useConst: legacy */', '// see biome.json'],
  ['deno-lint-ignore', '// deno-lint-ignore no-explicit-any', '// deno lint checks this file'],
  ['@ts-ignore', '// @ts-ignore', '// @ts-check'],
  ['@ts-nocheck', '// @ts-nocheck', '// TypeScript checks this file'],
  ['@ts-expect-error', '// @ts-expect-error wrong type', '// expect an error here'],
  ['noqa', 'import os  # noqa: F401', 'import os  # quality matters'],
  ['NOQA', 'import os  #NOQA', '# no quota applies'],
  ['ruff: noqa', '# ruff: noqa: E501', '# ruff checks this file'],
  ['ruff: disable', '# ruff: disable[N803]', '# ruff: enable[N803]'],
  ['flake8: noqa', '# flake8: noqa', '# flake8 checks this file'],
  ['type: ignore', 'x = f()  # type: ignore[arg-type]', 'x = []  # type: list[int]'],
  ['pyright: ignore', 'x = f()  # pyright: ignore[reportAny]', '# pyright: strict'],
  ['pyright: rule=false', '# pyright: reportMissingImports=false', '# pyright: reportMissingImports=true'],
  ['mypy: ignore-errors', '# mypy: ignore-errors', '# mypy: disallow-untyped-defs'],
  ['mypy: disable-error-code', '# mypy: disable-error-code="attr-defined"', '# mypy: enable-error-code="redundant-expr"'],
  ['mypy: ignore_errors', '# mypy: ignore_errors', '# mypy: warn_unused_ignores'],
  ['mypy: ignore_errors=True', '# mypy: ignore_errors=True', '# mypy: disallow_untyped_defs=True'],
  ['mypy: disable_error_code', '# mypy: disable_error_code="attr-defined"', '# mypy: enable_error_code="redundant-expr"'],
  ['mypy: after another option', '# mypy: strict=False, ignore-errors', '# mypy: strict=False, warn-unused-ignores'],
  ['pylint: disable', '# pylint: disable=invalid-name', '# pylint: enable=invalid-name'],
  ['nolint (Go)', 'f() //nolint:errcheck', 'f() // no linter covers this'],
  ['NOLINT (C++)', 'int x; // NOLINT(readability)', 'int x; // no lint findings'],
  ['@SuppressWarnings', '@SuppressWarnings("unchecked")', '@Override'],
  ['Rust allow', '#[allow(dead_code)]', '#[deny(dead_code)]'],
  ['Rust crate-level allow', '#![allow(clippy::all)]', '#![warn(clippy::all)]'],
  ['Rust expect', '#[expect(unused)]', '#[must_use]'],
  ['istanbul ignore', '/* istanbul ignore next */', '// istanbul reports coverage'],
  ['c8 ignore', '/* c8 ignore start */', '// c8 reports coverage'],
  ['v8 ignore', '/* v8 ignore next */', '// v8 runs this'],
];

test('suppression forms: every form is blocked at its line, and a similar harmless line passes', () => {
  const bad = project();
  writeFiles(bad.dir, { 'src/bad.txt': FORMS.map(([, line]) => `${line}\n`).join('') });
  bad.commit('pr');
  for (const [mode, args] of [['CI', ['base']], ['local, untracked', []]]) {
    if (!args.length) { bad.git('rm', '-q', '--cached', 'src/bad.txt'); bad.git('commit', '-q', '-m', 'untrack'); }
    const result = bad.scan(...args);
    assert.equal(result.status, 1, mode);
    for (const [index, [form, line]] of FORMS.entries()) {
      assert.ok(result.stdout.includes(`src/bad.txt:${index + 1}: ${line}`), `${mode}: ${form} must be blocked`);
    }
  }
  const good = project();
  writeFiles(good.dir, { 'src/good.txt': FORMS.map(([, , line]) => `${line}\n`).join('') });
  good.commit('pr');
  const clean = good.scan('base');
  assert.equal(clean.status, 0, clean.stdout);

  // A form added to the script without a case here would go untested.
  const script = readFileSync(join(TEMPLATES, 'scripts/no-suppressions.sh'), 'utf8');
  assert.equal(script.match(/^FORMS=\(\n([\s\S]*?)\n\)$/m)[1].split('\n').length, 16, 'added a form? add a case to FORMS in this test too');
});

// Each blocked form was run with pytest 9: the test in the file is reported as skipped or xfailed.
test('pytest marks used as a value are skips; other marks, comments and prose are not', () => {
  const blocked = [
    'pytestmark = pytest.mark.skip', "pytestmark = pytest.mark.skip(reason='later')", 'pytestmark = [pytest.mark.slow, pytest.mark.skip]',
    'pytestmark = [', '    pytest.mark.skip,', ']',
    "pytestmark = pytest.mark.skipif(True, reason='x')", 'pytestmark = pytest.mark.xfail', 'pytestmark: object = pytest.mark.skip',
    "needs_fd = pytest.mark.skipif(True, reason='x')", "@pytest.mark.parametrize('n', [pytest.param(1, marks=pytest.mark.skip)])",
  ];
  const harmless = [
    'pytestmark = pytest.mark.slow', "pytestmark = pytest.mark.usefixtures('db')", 'pytestmark = [pytest.mark.asyncio]',
    'pytestmark = pytest.mark.skip_slow_setup', '# pytestmark = pytest.mark.skip', 'x = 1  # (pytest.mark.skip was here)',
    '"""Do not use pytest.mark.skip here."""', "@pytest.mark.parametrize('n', [pytest.param(1, marks=pytest.mark.slow)])",
  ];
  const { dir, commit, scan } = project();
  writeFiles(dir, { 'tests/test_bad.py': `${blocked.join('\n')}\n`, 'tests/test_good.py': `${harmless.join('\n')}\n`, 'src/plugin.py': 'mark = pytest.mark.skip\n' });
  for (const args of [[], ['base']]) {
    if (args.length) commit('pr');
    const result = scan(...args);
    assert.equal(result.status, 1);
    for (const [index, line] of blocked.entries()) {
      if (line.includes('pytest.mark.')) assert.ok(result.stdout.includes(`tests/test_bad.py:${index + 1}: ${line}`), line);
    }
    assert.doesNotMatch(result.stdout, /test_good|plugin/);
  }
});

test('a suppression the base branch removed after the PR left it is not blamed on the PR', () => {
  const { dir, git, commit, scan } = project({ 'src/a.js': 'export const a = 1; // eslint-disable-line\n' });
  git('checkout', '-q', 'base');
  writeFiles(dir, { 'src/a.js': 'export const a = 1;\n' });
  commit('base cleans up');
  git('checkout', '-q', 'pr');
  writeFiles(dir, { 'README.md': 'docs\n' });
  commit('docs only');
  assert.equal(scan('base').status, 0, scan('base').stdout);

  writeFiles(dir, { 'src/b.js': 'export const b = 1; // eslint-disable-line\n' });
  commit('the PR adds one of its own');
  const own = scan('base');
  assert.equal(own.status, 1);
  assert.match(own.stdout, /src\/b\.js:1/);
  assert.doesNotMatch(own.stdout, /src\/a\.js/);
});

test('files that trusted-check.sh restored from a newer base are not blamed on the PR', () => {
  const { dir, git, commit, scan } = project({ 'lint/rules.js': 'export {};\n' });
  git('checkout', '-q', 'base');
  writeFiles(dir, { 'lint/rules.js': 'export {}; // eslint-disable-line\n' });
  commit('approved on base');
  git('checkout', '-q', 'pr');
  writeFiles(dir, { 'README.md': 'docs\n' });
  commit('docs only');
  git('checkout', '-q', 'base', '--', 'lint/');
  assert.equal(scan('base').status, 0, scan('base').stdout);
});

test('.gitattributes cannot hide a suppression (-diff, binary), in CI or locally', () => {
  for (const attribute of ['-diff', 'binary']) {
    const { dir, commit, scan } = project({ 'src/a.ts': 'export const a = 1;\n' });
    writeFiles(dir, { '.gitattributes': `*.ts ${attribute}\n`, 'src/a.ts': 'export const a = 1;\n// @ts-ignore\n', 'src/new.ts': '// @ts-nocheck\n' });
    const local = scan();
    assert.match(local.stdout, /src\/a\.ts:2: \/\/ @ts-ignore/, attribute);
    assert.match(local.stdout, /src\/new\.ts:1: \/\/ @ts-nocheck/, `${attribute}, untracked`);
    commit('pr');
    const ci = scan('base');
    assert.equal(ci.status, 1, attribute);
    assert.match(ci.stdout, /src\/a\.ts:2: \/\/ @ts-ignore/);
  }
});

test('file names in any language, with spaces, and lines that look like diff headers are read correctly', () => {
  const { dir, commit, scan } = project();
  writeFiles(dir, {
    'src/笔记.test.ts': "it.skip('x', () => {});\n",
    'src/my file.test.ts': "++ b/not-a-test.txt\nit.only('x', () => {});\n",
  });
  for (const args of [[], ['base']]) {
    if (args.length) commit('pr');
    const result = scan(...args);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /src\/笔记\.test\.ts:1: it\.skip/);
    assert.match(result.stdout, /src\/my file\.test\.ts:2: it\.only/);
  }
});

test('moving a file with an existing suppression is not a new suppression', () => {
  const body = Array.from({ length: 20 }, (_, index) => `export const v${index} = ${index};\n`).join('');
  const { git, commit, scan } = project({ 'src/old.js': `${body}// eslint-disable-line\n` });
  git('mv', 'src/old.js', 'src/moved.js');
  commit('move');
  assert.equal(scan('base').status, 0, scan('base').stdout);
});

test('only the project-level skill copies are exempt, not every skills/trust-pyramid directory', () => {
  const { dir, commit, scan } = project();
  writeFiles(dir, {
    '.agents/skills/trust-pyramid/SKILL.md': '`// @ts-ignore`\n',
    '.claude/skills/trust-pyramid/SKILL.md': '`// @ts-ignore`\n',
  });
  commit('skill copies');
  assert.equal(scan('base').status, 0, scan('base').stdout);
  for (const path of ['src/skills/trust-pyramid/app.ts', 'skills/trust-pyramid/app.ts', 'web/.agents/skills/trust-pyramid/app.ts']) {
    writeFiles(dir, { [path]: '// @ts-ignore\n' });
    commit(path);
    const result = scan('base');
    assert.equal(result.status, 1);
    assert.ok(result.stdout.includes(`${path}:1`), path);
  }
});

test('no-suppressions.sh works before the first commit', () => {
  const { dir, git } = tempRepo();
  git('update-ref', '-d', 'HEAD');
  copyTemplate('scripts/no-suppressions.sh', dir);
  const scan = () => spawnSync('bash', ['scripts/no-suppressions.sh'], { cwd: dir, encoding: 'utf8' });
  assert.equal(scan().status, 0, scan().stdout + scan().stderr);
  writeFiles(dir, { 'a.ts': '// @ts-ignore\n' });
  git('add', 'a.ts');
  assert.equal(scan().status, 1);
});
