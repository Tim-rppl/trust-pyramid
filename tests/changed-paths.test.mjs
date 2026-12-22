// check.sh decides from the changed paths which checks run: names in any language, literal prefixes.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { copyTemplate, tempRepo, writeFiles } from './helpers.mjs';

function project(prefixes) {
  const { dir, git } = tempRepo({ 'keep.txt': 'x\n' });
  copyTemplate('scripts/check.sh', dir);
  const check = join(dir, 'scripts/check.sh');
  writeFileSync(check, readFileSync(check, 'utf8').replace(/CHECKS=\([\s\S]*?\n\)/, `CHECKS=(\n  "${prefixes}|the check|exit 1|fast"\n)`));
  git('add', '-A');
  git('commit', '-q', '-m', 'gates');
  const ran = (...args) => {
    const result = spawnSync('bash', ['scripts/check.sh', ...args], { cwd: dir, encoding: 'utf8' });
    assert.equal(result.stderr, '');
    assert.equal(result.status, result.stdout.includes('✗ the check') ? 1 : 0);
    return result.status === 1;
  };
  return { dir, git, ran };
}

const NAMES = ['web/笔记.ts', 'web/my notes.ts', 'web/é.ts', "web/it's.ts", 'web/子目录/a b.ts'];
if (process.platform !== 'win32') NAMES.push('web/say "hi".ts', 'web/tab\there.ts', 'web/new\nline.ts', 'web/back\\slash.ts');

test('any file name triggers its check: untracked, staged and modified', () => {
  for (const name of NAMES) {
    const { dir, git, ran } = project('web/');
    writeFiles(dir, { [name]: 'a\n' });
    assert.ok(ran(), `untracked ${JSON.stringify(name)}`);
    assert.ok(!ran('--staged'), 'nothing is staged yet');
    git('add', '-A');
    assert.ok(ran('--staged'), `staged ${JSON.stringify(name)}`);
    git('commit', '-q', '-m', 'add');
    assert.ok(!ran('--fast'), 'a clean tree runs nothing');
    writeFiles(dir, { [name]: 'b\n' });
    assert.ok(ran('--fast'), `modified ${JSON.stringify(name)}`);
  }
});

test('non-ASCII prefixes match, and files elsewhere do not', () => {
  const { dir, ran } = project('网页/ api/');
  writeFiles(dir, { '网站/a.ts': 'a\n', 'docs/网页/a.ts': 'a\n' });
  assert.ok(!ran());
  writeFiles(dir, { '网页/a.ts': 'a\n' });
  assert.ok(ran());
});

test('prefixes are literal text: brackets, dots and stars are not patterns', () => {
  for (const [prefix, other, match] of [
    ['app/[id]/', 'app/i/page.ts', 'app/[id]/page.ts'],
    ['web.app/', 'webXapp/a.ts', 'web.app/a.ts'],
    ['a+b/', 'aab/x.ts', 'a+b/x.ts'],
  ]) {
    const { dir, ran } = project(prefix);
    writeFiles(dir, { [other]: 'a\n' });
    assert.ok(!ran(), `${prefix} must not match ${other}`);
    writeFiles(dir, { [match]: 'a\n' });
    assert.ok(ran(), `${prefix} must match ${match}`);
  }
  const star = project('*');
  writeFiles(star.dir, { 'web/a.ts': 'a\n' });
  assert.ok(!star.ran(), 'a star is not expanded to the files in the repository');
});
