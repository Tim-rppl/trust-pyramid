# Changelog

## Unreleased

Fixes from an independent review. Some gates let changes through without checking them, and the docs
promised more than the gates do.

- **The AI review gate is advisory:** `quality-review.yml` sets `REVIEW_GATE_MODE=advisory`, so open
  findings are reported and do not block. In CI a pushed fix moves the reviewed commit, and an honest
  red -> green proof was then rejected. `node scripts/review-gate.mjs` run directly still exits 1.
- **File names in any language reach their checks:** `check.sh` reads paths NUL-separated and compares
  prefixes literally. A name with non-ASCII characters or quotes matched no prefix, so pre-commit and the
  Stop hook skipped its checks.
- **Gates fail closed:** `trusted-check.sh` stops on an unknown base ref (it was treated as the bootstrap
  PR), on a failed compare or restore, and on a changed `package.json` it cannot parse (a byte order mark
  kept the PR's own `scripts`). `no-suppressions.sh` stops when git cannot produce the diff.
- **Suppressions are compared with the merge base,** so one that the base branch removed later is not
  blamed on the PR, and with `--text`, so a `-diff` attribute in `.gitattributes` does not hide lines.
- **More suppression forms:** `biome-ignore` (the list had `biome-disable`, which does not exist),
  `/* eslint rule: "off" */`, `deno-lint-ignore`, `# ruff: noqa`, `# flake8: noqa`, `# pyright: ignore`,
  `# mypy: ignore-errors`, `#[allow(...)]`, `v8 ignore`, and `# NOQA` in any case.
- **A disposition in the wrong format no longer crashes the review gate:** `confirmed` without `testFiles`,
  a folder in `testFiles`, or a `review-dispositions.json` that is not valid JSON is now an open point with
  a readable message. Advisory mode shows the findings and exits 0; block mode exits 1.
- **A review file committed in the PR is not the review:** `quality-review.yml` removes
  `.ai-review/review.json` before the reviewer runs, and fails when the reviewer wrote nothing. A committed
  `[]` was reported as "No findings".
- **More skips and mypy forms:** `pytestmark = pytest.mark.skip` and other pytest marks used as a value
  (`skipif`, `xfail`, `marks=...`), `# mypy: ignore_errors` and `disable_error_code` with underscores, and
  either one after another option (`# mypy: strict=False, ignore-errors`).
- **Moving a suppression within its file is not a new one:** sorting imports or reordering functions was
  blocked. The suppression must be unchanged (indentation aside) and cover the same code as before, so
  removing one and adding another, even with the same text, is still blocked. So is a move to another file.
- **Only `.agents/skills/trust-pyramid/` and `.claude/skills/trust-pyramid/` are exempt** from the
  suppression scan, not every directory that ends in `skills/trust-pyramid/`.
- **Docs say what the gates do not do:** a "Known bypasses" section in the README, GUIDE, SKILL.md and
  gates.md; claims that checks cannot be skipped or that review can stop are gone.
- **A project-level copy of the skill no longer trips `no-suppressions.sh`:** with the skill in the
  project (`.agents/skills/trust-pyramid/`, `.claude/skills/trust-pyramid/`), its docs and its template
  copy of the script were read as new suppressions, so adding or upgrading the skill failed the
  check locally and in CI. Such copies are now skipped. Local runs also skip every `fixtures/`
  directory, as CI runs already did.
- **CI has a job that runs none of the PR's code:** `policy` (`scripts/policy-check.sh`) runs lint and the
  suppression scan with the base branch's rules, config and tools. A PR's test that rewrites `scripts/` can
  turn `check` green, not `policy`. `check` runs everything, as before.
- **Config files in any folder are covered:** `quality/protected-paths.txt` takes patterns, and lists
  `.npmrc`, `tsconfig*.json`, `ruff.toml`, `mypy.ini`, `.oxlintrc.json` and `eslint.config.*` for every
  folder. Protected files a PR adds are reported; new config files are not used for that run.
- **CI uses the current rules of the base branch:** a pull request event can carry an outdated `base.sha`.
  The run then used old rules, and blamed the PR for gate changes made on the base branch.
- **`hook-status.sh` shows the protection level on GitHub:** local only; CI, advisory; CI required; CI
  required and gate changes need approval. What it cannot read is "unknown".
- **Guide to the protection levels** in English and Chinese: `docs/PROTECTION.md`.

### Upgrade notes

- **Add `policy` to the required status checks** after the upgrade is merged, with "GitHub Actions" as the
  source of every required check.
- In `scripts/check.sh`, mark the checks that only read files with `policy`, and the `SETUP` entry of their
  tool. Call the tool directly with its config file (see the template). Until then `policy` runs only the
  suppression scan. The PR that adds the job is checked by its own rules (`Gate bootstrap`).
- Merge the new entries into `quality/protected-paths.txt` and `.github/CODEOWNERS` (`**/...`). From then
  on, a change to an existing `tsconfig*.json` or `.npmrc` applies in CI after it merges: put it in its
  own PR when other changes depend on it.

- `scripts/no-suppressions.sh`, `scripts/check.sh`, `scripts/trusted-check.sh`,
  `scripts/review-gate.mjs`, `quality.yml` and `quality-review.yml` change; the upgrade replaces or merges them.
- **Remove `ai-review` and `review-gate` from the required status checks** in branch protection.
- `CHECKS` and `SETUP` prefixes were regular expressions by accident and are literal now. `web/` works as
  before; replace something like `(web|api)/` with two prefixes: `web/ api/`.
- CI needs the full history (`fetch-depth: 0`, as in the templates); without a merge base the check fails.
- The newly detected suppression forms apply to lines added from now on, not to existing ones. Rust's
  `#[allow(...)]` is one of them: approve intended ones in `quality/allowed-suppressions.txt`.
- A changed `package.json` with a byte order mark now fails CI: save it as UTF-8 without BOM.

## 0.5.0 - 2026-11-22

The rule set now grows on its own. Field tests showed that installed projects gained no rules after
setup: the workflow for adding one lived only in the skill, and the ledger told agents to wait for a
maintainer (#50). Also fixes from the 0.4.4 field test (#43-#49).

- **The agent proposes rules and adds them itself (#50):** a new project file, `quality/ADD_RULE.md`,
  describes the whole route: after the task, ask the user in one sentence and wait for a yes (the
  yes is also what Claude Code's auto-mode permission check needs before gate files are edited);
  then a separate worktree, `check.sh --setup`, absolute paths, rule plus fixtures plus test, and a
  pull request the user approves. `AGENTS.md` points to it and says a protected file is never
  a reason to wait for a maintainer. The ledger template lists the valid reasons for "not a rule
  yet". `hook-status.sh` (run at the start of each session) and `gate-report.mjs` list ledger rows at
  `Seen` 2 or more; a row whose reason starts with `Blocked until` is only counted, so the list
  holds rows the agent can act on now. A confirmed reviewer finding's `rule_candidate` goes into a rule or the ledger.
  The setup report tells the user that rule pull requests will come and that their part is to
  approve them.
- **Worktree paths (#46):** `ADD_RULE.md`, `upgrade.md` and `hook-status.sh` say to use absolute
  paths in a worktree: permission rules check relative paths against the session's directory, where
  the deny list refuses gate files.
- **Only real interceptions are logged (#49):** manual Stop-hook runs no longer write to the gate
  log, and `TRUST_GATE_LOG=0` keeps probes out of it.
- **PR text is checked before the PR is opened (#48):** with the GitHub text pack installed,
  `AGENTS.md` asks for the local `--pr` check before `gh pr create` or `gh pr edit`.
- **Setup stops count "in a row" (#43):** a real failure or a hand-over resets the count, so a later
  fresh worktree is blocked with "setup needed" instead of ending the turn unchecked.
- **Missing dependencies hold up only the commits that need them (#44):** a `SETUP` entry can name
  the path prefixes that need it (`<path>|<install>|<prefixes>`; without prefixes: every change).
  Pre-commit reports exit 3 as "install the dependencies first", not "fix the failures".
  If a check fails while any listed dependency is missing (prefixes too narrow), the result is also
  reported as setup needed and not logged.
- **The Stop hook reads the transcript only when needed (#47):** with no other worktree changed it
  does not read it at all; otherwise a fixed-string filter on the directory names comes first. It no
  longer writes a copy to `.quality-state/`. About 4x faster on a 10 MB transcript.
- **`<worktree>.bak` no longer selects the worktree (#45);** a sentence ending in the path still does.

### Upgrade notes

- Changed and merged by the upgrade: `scripts/stop-gate.sh`, `scripts/check.sh`,
  `scripts/hook-status.sh`, `scripts/gate-log.sh`, `scripts/gate-report.mjs`, `.githooks/pre-commit`,
  `AGENTS.md`. New: `quality/ADD_RULE.md` (listed under "New templates to install"; install it as is).
- `quality/rule-candidates.md` is the project's own file, so the upgrade does not change it. Replace
  its header with the new template's, and rewrite every row whose reason is "protected" or whose plan
  waits for a maintainer: give the real reason, or, at `Seen` 2 or more, turn it into a rule after the
  upgrade (`quality/ADD_RULE.md`).
- `scripts/check.sh` keeps its project sections as the project wrote them, comments included, so the
  explanation above `SETUP` stays at the 0.4.4 text. Copy the new comment block (it documents the
  `|<prefixes>` field) from the template's `trust-pyramid:project-start local` section.
- Optional: add path prefixes to `SETUP` entries, so docs-only commits are not held up.
- Older entries in `.quality-state/gate-log.jsonl` include manual and probe runs. Delete the file to
  start counting afresh.

## 0.4.4 - 2026-11-21

Fixes from a field test of 0.4.3 (#38-#41).

- **The first failed Stop of a session blocks again:** the Stop hook blocks with
  `{"decision": "block", "reason": ...}` on stdout and exit 0, the form both hosts document, instead
  of exit 2 with stderr. In 0.4.3 a shell error ("No such file or directory") on the first failure of
  each session made Claude Code read the hook as a missing script and let the turn end; a failing
  check that prints that text had the same effect (#38).
- **Session worktrees are matched reliably:** paths are normalized before matching (`C:\\...` in
  JSON, `C:/...`, Git Bash `/c/...`, `/cygdrive/c/...`, any letter case) and must match as a whole
  path, so `.../app-feature` no longer selects `.../app`. `STOP_GATE_WORKTREES=1` means `all` again;
  unknown values check every worktree and say so (#39).
- **Missing dependencies are not reported as failures:** `check.sh` gets a `SETUP` list. When a
  listed path is missing (a fresh worktree), it runs no check, prints `setup needed` and exits 3;
  `check.sh --setup` installs. The Stop hook asks for the install without using up a fix attempt.
  The lint fixture test explains a missing linter instead of failing on JSON (#40).
- **Suites that do not run locally are named:** `check.sh` gets a `NOT_RUN` list (label, reason,
  where it runs), printed after the results, so a green list is not read as "every test ran". Setup
  lists every test script as a `CHECKS` or `NOT_RUN` entry (#41).

### Upgrade notes

- `scripts/stop-gate.sh`, `scripts/check.sh`, `scripts/hook-status.sh`, `lint/oxlint.mjs` and
  `lint/project-plugin.test.mjs` change; the upgrade merges them. `check.sh` gets a new project
  section (`trust-pyramid:project-start local`) with empty `SETUP` and `NOT_RUN` lists.
- After the upgrade, fill both lists: `SETUP` with each package's install command (check it in a
  fresh worktree), `NOT_RUN` with every test suite that `CHECKS` does not run, and why.
- Fresh worktrees: run `bash scripts/check.sh --setup` before the first check.

## 0.4.3 - 2026-11-21

Fixes from a field test of 0.4.2 (#32-#36).

- **Stop hook checks only this session's worktrees:** the session's checkout, the worktree containing
  the hook's `cwd`, and worktrees the session's transcript mentions. Other sessions' worktrees no
  longer block or slow down this session. `STOP_GATE_WORKTREES=all|none` (#36).
- **Manual runs do not use up attempts:** only runs started by the host (hook input with
  `hook_event_name`) count, per `session_id`, and only they update the "Stop hook last ran" proof in
  `hook-status.sh` (#35).
- **Worktree interceptions are logged:** `gate-log.sh` writes to the main checkout's log, with a
  `worktree` field, so `gate-report.mjs` counts them (#32). It also escapes backslashes correctly.
- **More skipped tests are caught:** `it.skip (` with a space, `const later = it.skip`, runtime
  skips such as `t.skip()`, `ctx.skip('why')`, `this.skip()` (#34).
- **TypeScript tests are type-checked:** setup docs and the TypeScript recipe add a
  `tsconfig.test.json` when the project's config leaves tests out, with a baseline for existing
  errors; the reviewer prompt looks for tests that cannot fail, such as fakes that no longer match
  their interface (#33).

### Upgrade notes

- `scripts/stop-gate.sh`, `scripts/gate-log.sh`, `scripts/no-suppressions.sh`,
  `scripts/hook-status.sh` and `quality/reviewer-prompt.md` change; the upgrade merges them.
- To test the Stop hook by hand, run `echo '{}' | bash scripts/stop-gate.sh`; it no longer affects
  the agent's attempts. `hook-status.sh` shows "last ran" only after a real Stop in a new session.
- TypeScript projects: check whether the typecheck covers the test files (`references/stack-recipes.md`).

## 0.4.2 - 2026-11-21

Fixes from a field test of 0.4.1 on a real project (#26, #27, #28; report in #29).

- **Skipped and focused tests are caught:** `no-suppressions.sh` fails when a test file gains
  `it.skip`, `test.only`, `describe.skip`, `xit`, `{ skip: true }`, `@pytest.mark.skip`,
  `pytest.skip()`, `@unittest.skip` or Go `t.Skip()`, with the same protected allowlist (#27).
- **Checks have a time limit:** `check.sh` stops a check that runs too long (120 s for fast checks,
  900 s for the others; `TRUST_CHECK_TIMEOUT` or `fast,timeout=<seconds>`), with its child
  processes, and says it timed out. CI templates set `timeout-minutes` (#28).
- **Worktrees are checked:** the Stop hook also checks every linked git worktree with uncommitted
  changes, and `hook-status.sh` in a worktree reads the main checkout's hook settings (#26).
- **Docs:** test runner time limits per stack; run long suites in the background.

### Upgrade notes

- `scripts/check.sh`, `scripts/stop-gate.sh`, `scripts/no-suppressions.sh`, `scripts/hook-status.sh`
  and the CI workflows change; the upgrade merges them. The new skip check applies to lines added
  after the upgrade, not to skips already in the code.
- A check that legitimately takes longer than 120 s (fast) or 900 s needs `timeout=<seconds>` in its
  `CHECKS` entry.

## 0.4.1 - 2026-11-21

Fixes from a field test of the 0.4.0 upgrade on a real project (#23).

- **Adopting a 0.3.0 installation merges for real:** `upgrade.mjs record --from <version>` records
  the templates of the release the project was installed from (from the skill's git tag, or
  downloaded from GitHub), so the first upgrade is a three-way merge instead of manual work.
  `record` no longer claims a project's own file that sits at a template path (such as its own
  `lint/oxlint.mjs`); it lists it instead.
- **Rule IDs in the gate log:** `gate-log.sh` reads rule IDs only where linters print them
  (`plugin(rule):`, `[Error/plugin(rule)]`, a code after `file:line:`), so code quoted in a fix-it
  message (`t(key)`, `var(--x)`) no longer counts as a rule in `gate-report.mjs`.
- **One Stop hook registration:** `install-agent-hooks.sh` does not add the Stop hook to
  `.claude/settings.json` when `.claude/settings.local.json` already has it (or the other way round),
  and says where it is.
- **Docs:** `references/upgrade.md` says what conflicts to expect and not to run
  `trusted-check.sh` locally (it restores the base branch's gate files into the working tree).

### Upgrade notes

- From 0.3.0 or earlier: `record --from 0.3.0`, then upgrade (`references/upgrade.md`, "Adopting an
  older installation"). This replaces the 0.4.0 advice to record with the current templates.
- A project that edited its templates can expect one conflict per file that both sides changed,
  not only in `scripts/check.sh`. In 0.4.0, `stop-gate.sh` stops blocking when it cannot find the
  repository (it hands over with a visible message), which may show up as one of them.
- From 0.4.0: nothing to do beyond the upgrade; `scripts/gate-log.sh` and
  `scripts/install-agent-hooks.sh` are replaced or merged.

## 0.4.0 - 2026-11-21

**Upgrade mode.** `tools/upgrade.mjs` upgrades the files the skill installed in a project with a
three-way merge per file, keeping the project's changes. Setup now records
`quality/trust-pyramid.lock.json`; `install-manifest.json` says where each template goes and
whether it is mechanism (replaced), tailored (merged), content (never touched) or append.
Instructions: `references/upgrade.md`.

### Upgrade notes

- Projects set up with 0.3.0 or earlier have no lock file. Ask the agent to upgrade; it runs
  `upgrade.mjs record` once to adopt the current files and brings mechanism scripts up to date by
  hand. New in this release and worth installing: `scripts/hook-status.sh`, the updated
  `scripts/install-agent-hooks.sh`, `stop-gate.sh` and `.githooks/pre-commit`, the first rule in
  `AGENTS.md`, and the npm `prepare` script.
- Expect one conflict in `scripts/check.sh`: 0.4.0 marks the `CHECKS` table as a project section
  (`trust-pyramid:project-start checks`). Keep the project's table between the new markers; later
  upgrades then never conflict there.

Fixes from installing the skill on a real project on Windows 11 (issues #1-#15).

- **First install works on Windows:** LF line endings via `.gitattributes` (this repo and a template
  for installed projects); scripts called through `bash` and committed as `100755`; oxlint run
  through `node` (`lint/oxlint.mjs`); Python tests fall back to `python` / `py -3`; CI also runs on
  `windows-latest`.
- **Gates:** `no-suppressions.sh` no longer flags itself; the Stop hook finds the repository from
  its own location; when it cannot, it says so in a visible `systemMessage` instead of blocking in a
  loop (the Codex hook command also works from subfolders and no longer fails with exit 127 outside a
  repository); the PR that introduces the gates gets a labelled
  "Gate bootstrap" result instead of exit code 128; trusted-check uses the base branch's npm
  `scripts`; gate interceptions are logged (`scripts/gate-log.sh`, `scripts/gate-report.mjs`).
- **The Stop hook is enabled, not just staged:** `install-agent-hooks.sh` asks, then merges into
  existing `.claude/settings.json`, `.claude/settings.local.json` and `.codex/hooks.json` (it used
  to skip any file that existed, so the hook stayed off) and enables pre-commit.
  `scripts/hook-status.sh` reports what is on and when the Stop hook last ran; setup does not pass
  Phase 5 until it is clean; pre-commit reminds on every commit while the hook is off. For a user
  who never ran the installer: `AGENTS.md` tells the agent to run `hook-status.sh` at the start of
  each session and explain how to enable the gates, and JS projects get a `prepare` script so
  `npm install` enables pre-commit.
- **Setup:** branch protection availability and team size are checked in Phase 0 (GitHub Free
  private repos, solo maintainers); CI is split per layer (`quality.yml`, `quality-smoke.yml`,
  `quality-review.yml`); the deny list is per machine and rules are written in a separate worktree;
  Phase 8 adds a blind review, a recurrence probe PR, violation counts and demo cleanup.
- **Docs:** one sourced set of cost figures; the Stop hook's scope; reviewer sweep cost estimates.
- **Optional rule pack:** `templates/github-text/` checks the language of PR text and commit
  messages and keeps AI tool markers out of PR descriptions.

## 0.3.0 - 2026-11-21

Results of a field benchmark with real Claude Code and Codex runs (see docs/BENCHMARK.md).

- **Profiles:** lite (default) and full. Lite keeps project rules, tests, trusted CI and a fast
  Stop hook, and runs the AI reviewer once per PR in CI.
- **Trusted CI:** CI checks each PR with the base branch's gate files (`scripts/trusted-check.sh`);
  new suppression comments fail (`scripts/no-suppressions.sh`); CODEOWNERS and Claude Code deny
  rules protect gate files. Closes bypasses found in an attack test.
- **Stop hook:** runs only checks marked `|fast`, caps attempts at 2 (`STOP_GATE_MAX_ATTEMPTS`),
  and tells the agent to hand over at once when a fix needs a protected file.
- **Setup:** hook configs are staged and installed by the user (`scripts/install-agent-hooks.sh`);
  the protected-path deny list goes in last; gates are re-verified on the committed tree; no
  Cypress or desktop browsers; tell the user the setup cost.
- **AI client guidance:** one total deadline across retries for user-facing calls.
- **README:** what we measured, profiles, and pstack pairing marked optional.

## 0.1.1 - 2026-11-20

- Review gate proves confirmed findings against the reviewed commit (`reviewed_sha` in
  `review.json`, written by CI), so bugs introduced by the PR itself can be proven too.
- Review gate rejects a reviewed commit that is missing, not an ancestor of HEAD, or HEAD itself,
  and prints which commit it used.
- README: demo GIF recorded from a real demo project; pstack pairing guide.

## 0.1.0 - 2026-11-20

First release.

- `trust-pyramid` skill for Claude Code (skill + plugin marketplace) and Codex.
- Six-layer workflow: structure, static analysis, verification, prose, enforced AI reviewer, human.
- Gates: `check.sh`, a Stop hook shared by Claude Code and Codex, pre-commit, GitHub Actions workflow.
- Review gate that machine-checks red → green evidence for confirmed findings.
- Verify CLI (Playwright over CDP), smoke flow, feature map, OpenAI-compatible fake model server.
- Stack recipes and lessons learned from a production rollout and a Python/FastAPI field test.
- Review dispositions: confirmed (red → green, failing at an assertion), rejected, deferred (tracked).
- Python AST rule template with fixtures.
