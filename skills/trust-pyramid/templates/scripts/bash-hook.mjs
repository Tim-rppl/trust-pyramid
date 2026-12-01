#!/usr/bin/env node
// Runs a gate script with bash, for agent hosts that start hook commands through cmd.exe on Windows.
// There, bash is usually not on PATH: Git for Windows adds only git.exe (Git\cmd), and a bash.exe in
// System32 or WindowsApps is the WSL launcher, which runs a different system.
//
//   node scripts/bash-hook.mjs scripts/stop-gate.sh [args...]
//
// The script path is relative to the repository root (found from this file's location), so the command
// works from any directory in the repository. stdin, stdout, stderr and the exit code pass through.
// TRUST_BASH=<path to bash> chooses bash explicitly. Without any bash it prints a visible
// systemMessage and exits 0: blocking would loop, because the agent cannot install bash.
// Hosts that run hooks through bash already (Claude Code on Windows uses Git Bash) do not need this.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { posix, resolve, win32 } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** A bash.exe in these folders is the WSL launcher, not Git Bash. */
const WSL_LAUNCHERS = /\\(system32|sysnative|windowsapps)\\?$/i;

/** The bash to run, or null. Pure apart from `exists`, so it is testable on any platform. */
export function findBash({ platform = process.platform, env = process.env, gitExecPath = null, exists = existsSync } = {}) {
  if (env.TRUST_BASH) return exists(env.TRUST_BASH) ? env.TRUST_BASH : null;
  if (platform !== 'win32') return 'bash';
  const candidates = [];
  if (gitExecPath) {
    // <git>/mingw64/libexec/git-core -> <git>/bin/bash.exe
    const gitRoot = win32.resolve(gitExecPath.replaceAll('/', '\\'), '..', '..', '..');
    candidates.push(win32.join(gitRoot, 'bin', 'bash.exe'), win32.join(gitRoot, 'usr', 'bin', 'bash.exe'));
  }
  for (const base of [env.ProgramW6432, env.ProgramFiles, env['ProgramFiles(x86)']]) {
    if (base) candidates.push(win32.join(base, 'Git', 'bin', 'bash.exe'));
  }
  if (env.LOCALAPPDATA) candidates.push(win32.join(env.LOCALAPPDATA, 'Programs', 'Git', 'bin', 'bash.exe'));
  for (const dir of (env.PATH ?? env.Path ?? '').split(';')) {
    if (dir && !WSL_LAUNCHERS.test(dir)) candidates.push(win32.join(dir, 'bash.exe'));
  }
  return candidates.find(path => exists(path)) ?? null;
}

function gitExecPath() {
  try {
    return execFileSync('git', ['--exec-path'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

function main(args) {
  const [script, ...rest] = args;
  if (!script) {
    console.error('usage: node scripts/bash-hook.mjs <script relative to the repository root> [args...]');
    return 2;
  }
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const bash = findBash({ gitExecPath: process.platform === 'win32' ? gitExecPath() : null });
  if (bash) {
    // bash gets a forward-slash path; Git Bash understands C:/... as well as /c/...
    const target = resolve(root, script).replaceAll(win32.sep, posix.sep);
    const result = spawnSync(bash, [target, ...rest], { stdio: 'inherit' });
    if (!result.error) return result.status ?? 1;
  }
  const message = `trust-pyramid: no bash found, so ${script} did not run and the quality checks were skipped. `
    + 'Install Git for Windows, or set TRUST_BASH to the full path of bash.exe.';
  console.log(JSON.stringify({ systemMessage: message }));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
