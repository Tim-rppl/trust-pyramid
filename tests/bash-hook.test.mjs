// scripts/bash-hook.mjs runs a gate script with bash for hosts that start hook commands through
// cmd.exe on Windows, where bash is usually not on PATH (Git for Windows adds only git.exe).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { delimiter, dirname, join, win32 } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { TEMPLATES, copyTemplate, tempDir, writeFiles } from './helpers.mjs';

const { findBash } = await import(pathToFileURL(join(TEMPLATES, 'scripts/bash-hook.mjs')).href);

const windows = (files, env = {}, gitExecPath = null) =>
  findBash({ platform: 'win32', env, gitExecPath, exists: path => files.includes(path) });

test('Windows: Git Bash is found next to the git on PATH, not taken from PATH', () => {
  const gitBash = win32.join('D:\\Tools\\Git', 'bin', 'bash.exe');
  assert.equal(windows([gitBash], { PATH: 'C:\\Windows\\System32;D:\\Tools\\Git\\cmd' }, 'D:/Tools/Git/mingw64/libexec/git-core'), gitBash);
});

test('Windows: the WSL launcher in System32 or WindowsApps is never used as bash', () => {
  const wsl = 'C:\\Windows\\System32\\bash.exe';
  const store = 'C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\bash.exe';
  const env = { PATH: 'C:\\Windows\\System32;C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps' };
  assert.equal(windows([wsl, store], env), null);
  const gitOnPath = 'E:\\git\\usr\\bin\\bash.exe';
  assert.equal(windows([wsl, gitOnPath], { PATH: `C:\\Windows\\System32;E:\\git\\usr\\bin` }), gitOnPath);
});

test('Windows: standard install folders are tried when git is not on PATH', () => {
  const programFiles = 'C:\\Program Files\\Git\\bin\\bash.exe';
  const perUser = 'C:\\Users\\me\\AppData\\Local\\Programs\\Git\\bin\\bash.exe';
  assert.equal(windows([programFiles], { ProgramFiles: 'C:\\Program Files' }), programFiles);
  assert.equal(windows([perUser], { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' }), perUser);
});

test('TRUST_BASH chooses bash explicitly on every platform, and only if it exists', () => {
  assert.equal(windows(['F:\\bash.exe', 'C:\\Program Files\\Git\\bin\\bash.exe'], { TRUST_BASH: 'F:\\bash.exe', ProgramFiles: 'C:\\Program Files' }), 'F:\\bash.exe');
  assert.equal(windows([], { TRUST_BASH: 'F:\\missing.exe', ProgramFiles: 'C:\\Program Files' }), null);
  assert.equal(findBash({ platform: 'linux', env: {}, exists: () => false }), 'bash');
  assert.equal(findBash({ platform: 'darwin', env: { TRUST_BASH: '/opt/bash' }, exists: path => path === '/opt/bash' }), '/opt/bash');
});

function project() {
  const dir = tempDir();
  copyTemplate('scripts/bash-hook.mjs', dir);
  writeFiles(dir, { 'scripts/echo.sh': '#!/usr/bin/env bash\ninput=$(cat)\necho "args=$* input=$input"\necho "to stderr" >&2\nexit 3\n' });
  mkdirSync(join(dir, 'sub', 'deeper'), { recursive: true });
  return dir;
}

test('runs the script with bash from any directory; stdin, stdout, stderr and exit code pass through', () => {
  const dir = project();
  const result = spawnSync(process.execPath, [join(dir, 'scripts/bash-hook.mjs'), 'scripts/echo.sh', 'one', 'two'],
    { cwd: join(dir, 'sub', 'deeper'), input: '{"hook_event_name":"Stop"}', encoding: 'utf8' });
  assert.equal(result.status, 3);
  assert.equal(result.stdout.trim(), 'args=one two input={"hook_event_name":"Stop"}');
  assert.equal(result.stderr.trim(), 'to stderr');
});

test('through cmd /c on Windows with no bash on PATH, it still finds Git Bash (elsewhere: plain bash)', () => {
  const dir = project();
  if (process.platform !== 'win32') {
    const result = spawnSync('sh', ['-c', `"${process.execPath}" scripts/bash-hook.mjs scripts/echo.sh x </dev/null`], { cwd: dir, encoding: 'utf8' });
    assert.equal(result.status, 3);
    assert.match(result.stdout, /args=x/);
    return;
  }
  // Keep node and git; drop every directory that holds a bash.exe, as on a stock Windows machine.
  const keep = (process.env.PATH ?? process.env.Path ?? '').split(delimiter)
    .filter(entry => entry && !existsSync(join(entry, 'bash.exe')));
  keep.unshift(dirname(process.execPath));
  const env = { ...process.env, PATH: keep.join(delimiter), Path: keep.join(delimiter) };
  assert.notEqual(spawnSync('cmd', ['/c', 'where bash'], { env, encoding: 'utf8' }).status, 0, 'bash must not be on PATH for this test');
  const result = spawnSync('cmd', ['/d', '/c', 'node scripts\\bash-hook.mjs scripts/echo.sh x < NUL'], { cwd: dir, env, encoding: 'utf8' });
  assert.equal(result.status, 3, result.stdout + result.stderr);
  assert.match(result.stdout, /args=x/);
});

test('without any bash it ends visibly, without blocking (a block would loop: the agent cannot install bash)', () => {
  const dir = project();
  const result = spawnSync(process.execPath, ['scripts/bash-hook.mjs', 'scripts/echo.sh'],
    { cwd: dir, env: { ...process.env, TRUST_BASH: join(dir, 'no-such-bash') }, input: '', encoding: 'utf8' });
  assert.equal(result.status, 0);
  const message = JSON.parse(result.stdout);
  assert.match(message.systemMessage, /bash/);
  assert.match(message.systemMessage, /TRUST_BASH/);
});
