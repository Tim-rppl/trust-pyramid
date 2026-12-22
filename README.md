<div align="center">

# Trust Pyramid

**Make your coding agent prove its work, and stop correcting the same mistake twice.**

[![CI](https://github.com/Tim-rppl/trust-pyramid/actions/workflows/ci.yml/badge.svg)](https://github.com/Tim-rppl/trust-pyramid/actions/workflows/ci.yml)
![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)
![Claude Code](https://img.shields.io/badge/Claude%20Code-skill%20%2B%20plugin-d97757)
![Codex](https://img.shields.io/badge/Codex-skill-10a37f)

**English** · [简体中文](README.zh-CN.md)

<img src="docs/media/demo-en.gif" alt="Demo: the agent calls the model API from the browser, the Stop hook blocks it with lint errors that say how to fix it, the agent fixes the root cause, a smoke test proves it in the running app, and the AI reviewer's findings are settled with test evidence" width="100%">

<sub>Terminal output and screenshots are real, from a demo project. The agent's edits are replayed by a script.</sub>

</div>

Trust Pyramid is an agent skill for Claude Code and Codex. Run it once in a repository and it sets
up project-specific lint rules, runtime checks, an AI reviewer, and gates that check every change
the agent makes.

## Background

Trust Pyramid implements the inverted trust pyramid that Lauren Tan, Principal Engineer at
SpaceXSI, presented on the main stage of [AI Engineer Code Summit 2026](https://ai.engineer/code/2026/talks/lauren-tan) in
[*All Code Is Slop (Except Mine)*](https://www.youtube.com/watch?v=O_zcc6Xl12g). The talk draws on shipping thousands of
agent-written pull requests. Its central point: when an agent repeats a mistake, the correction
belongs in the codebase, an API, or an executable check, not in another line of `AGENTS.md`.

The project also draws on OpenAI's [*Harness engineering*](https://openai.com/index/harness-engineering/)
and a production study of agents fixing test failures at scale
([Maddila et al., 2025](https://arxiv.org/abs/2507.18755)). Trust Pyramid adds an AI
reviewer layer and packages the method as an installable skill. It is an independent project, not
affiliated with Lauren Tan, SpaceXSI or Cursor.

## Highlights

- **Rules live in code, not in prompts.** A mistake you correct once becomes a lint rule or a test,
  so it stays fixed for every agent and every person.
- **Error messages say how to fix the problem.** The agent repairs its own code from the lint output.
- **Checks run without asking the agent.** They run when the agent stops, on commit, and in CI. CI
  uses the base branch's rules, so editing a lint rule or a check in a pull request does not loosen the
  rules it is checked by. This is not a security boundary: see [known bypasses](#known-bypasses).
- **The AI reviewer asks for proof.** A finding is confirmed by a test that fails before the fix and
  passes after it. The reviewer advises; it does not block merges.
- **Light by default.** Most checks are ordinary scripts and use no model tokens.

## Install

**Claude Code**, as a plugin:

```text
/plugin marketplace add Tim-rppl/trust-pyramid
/plugin install trust-pyramid@trust-pyramid
```

**Codex**:

```bash
git clone https://github.com/Tim-rppl/trust-pyramid.git
mkdir -p ~/.agents/skills && cp -R trust-pyramid/skills/trust-pyramid ~/.agents/skills/
```

To install for one repository only, copy it to `.agents/skills/trust-pyramid` in that repository.
Claude Code users who prefer not to use plugins can copy the same folder to `~/.claude/skills/`.

## Usage

1. Open your project (in plan mode, if your agent has one) and ask:

   ```text
   Use the trust-pyramid skill to set up quality gates for this project.
   Product: a note-taking web app. Stack: TypeScript, React, Node.js, Postgres.
   ```

   In Codex you can also type `$trust-pyramid`.

2. Answer a few questions and approve the plan. Nothing changes before you approve.

3. Enable the hooks. Agents cannot change their own hook settings, so run this once per clone:

   ```bash
   bash scripts/install-agent-hooks.sh
   ```

   It shows each change and asks first. `bash scripts/hook-status.sh` shows what is enabled.

4. Start a new agent session and work as usual. When the agent tries to finish, the checks run; if
   they fail, it keeps fixing.

At the end of setup the agent shows that every check can fail, runs one feature through the whole
loop, and reports the results in plain language.

## Upgrade

When a new release is out ([releases](https://github.com/Tim-rppl/trust-pyramid/releases)):

1. Update the skill. Claude Code: `/plugin marketplace update`. Codex: `git pull` in your clone
   and copy `skills/trust-pyramid` into `~/.agents/skills/` again.
2. In your project, ask the agent:

   ```text
   Upgrade trust-pyramid in this project.
   ```

3. The agent works on a new branch. For each file the skill installed, it merges the new release
   with your changes, the way git merges branches, then runs every check and opens a pull request
   that explains each change in plain language.
4. Review and merge the pull request. If it says the hook settings changed, run
   `bash scripts/install-agent-hooks.sh` again and start a new agent session.

Things to know:

- **Your changes are kept.** Files you never edited are replaced. Your edits and the release's
  changes are combined when they touch different lines. Your own lint rules, rule candidates,
  review logs and smoke flows are never touched.
- **Expect some conflicts if you edited the installed files.** When you and the release changed
  the same lines, nothing is overwritten: the agent resolves it and explains each case in the pull
  request. One conflict per such file is normal.
- **Set up before 0.4.0?** The first upgrade needs the version you installed. Tell the agent if you
  know it ("we installed 0.3.0"); otherwise it compares your files with each release to find it.
- **It goes through a pull request on purpose.** The upgrade changes gate files, which are
  protected. CI notes that protected files changed and checks the pull request with the rules on
  `main`; the new gates take effect after you merge.
- **Keep the `trust-pyramid:project-start` and `project-end` markers** in `scripts/check.sh`. The
  lines between them are yours, and upgrades never change them.
- **Don't run `scripts/trusted-check.sh` on your machine.** It is meant for CI and resets the gate
  files in your working copy to the versions on `main`.

Details: [references/upgrade.md](skills/trust-pyramid/references/upgrade.md).

## What to expect

Setup gives you a skeleton, not a finished rule set. The agent can add rules for common problems in
your stack, but those are worth little: a strong model rarely makes generic mistakes, which matches
our [benchmark](docs/BENCHMARK.md). The rules that matter come from mistakes specific to your
project, and those only show up while you build.

The rule set grows with use:

1. A gate or the reviewer catches a problem, or you correct the agent.
2. The agent fixes it and turns the correction into a lint rule or a test.
3. From then on every gate checks for it, for every agent and every person.

The agent does each step. When a mistake repeats, it asks "may I add a rule for this?" and, on your
yes, opens the pull request that adds it. Your part is to say when something is wrong, answer that
question, and approve those pull requests (gate files are protected, so rule changes always go
through one).

Expect to step in often in the first weeks, and less as the rules accumulate. Lauren Tan said it took
her six months of this work before she could ship thousands of pull requests, many of them while
she slept; in the month before the talk she shipped 3,000.

## How it works

The agent fixes its own code until the checks pass. Each new kind of mistake is added to the rule
library as a check, so it is not made again, and you do not maintain the rules by hand:

```mermaid
flowchart LR
    A["You ask for<br/>a feature"] --> B["The agent<br/>writes the code"]
    B --> C{"Automatic<br/>checks"}
    C -- "Fail: the error<br/>says how to fix it" --> B
    C -- "Pass" --> D["You merge"]
    C -- "A new kind of<br/>mistake is found" --> E[("Rule library<br/>the agent adds a rule")]
    E -- "Checked every time<br/>from now on" --> C
```

The checks are ordinary scripts: lint rules, type checks, tests, and a short test run in the real
app. They cost nothing and give the same answer every time. On pull requests an AI reviewer also
looks for what the scripts do not cover yet and asks for a test that proves each problem; its findings are advisory. Rule changes reach `main` through a pull request you approve ([what to expect](#what-to-expect)).

The same checks run at three points, and once more by you:

| Check | When it runs | Can it be skipped? |
|---|---|---|
| Stop hook | every time the agent says it is done | only if someone turns it off on their machine |
| pre-commit | every commit | only with `git commit --no-verify` |
| CI | every pull request, using the rules from `main` | with branch protection, not by accident; on purpose, yes ([known bypasses](#known-bypasses)) |
| You | before merging | your call |

## Known bypasses

A green check means the checks that ran found nothing. It does not mean the code is right, and it does
not replace reading the changes that matter. The gates stop repeated mistakes and common shortcuts;
they do not stop someone, or an agent, determined to get around them:

- **The workflow file comes from the pull request.** A pull request that edits `.github/workflows/`
  can replace the checks. Code-owner review stops that when the agent has its own GitHub identity
  ([protection levels](docs/PROTECTION.md)); otherwise, look at every change under `.github/`.
- **The pull request's tests can interfere with the job that runs them.** Lint and the suppression scan
  also run in a separate job, `policy`, that starts none of the pull request's code. Tests, builds and
  type checks do not have that.
- **Config files that are not on the list can change a check.** `quality/protected-paths.txt` covers common
  ones in every folder (`.npmrc`, `tsconfig*.json`, `ruff.toml`, `mypy.ini`); add your project's others.
- **Local gates can be switched off,** and pre-commit checks the files on disk, not the staged version.
- **Reviewer evidence can be hollow.** The reviewer gate cannot tell whether a test is meaningful.

The full list is in [gates.md](skills/trust-pyramid/references/gates.md#known-bypasses).

## Should you use it?

**It pays off** for long-lived repositories, projects with rules a model cannot know, smaller or
cheaper models, and many contributors.

**It does not replace review.** If nobody on the project can judge the code, passing gates do not change
that: get a review for anything that handles money, permissions or personal data.

**It probably doesn't** for prototypes, throwaway code, or a frontier model making small changes
you can check yourself. In our benchmark, Claude Opus 5.5 with no tooling already handled the
single-task traps, and running the full pyramid on every task cost about 4x without catching more.
That is why the default profile is lite.

**Cost.** Checks are scripts and free. Setup took 24-32 min on a mid-size app: ~$6.5 with Claude
Code, ~8.5M tokens with Codex. The CI reviewer costs about $0.7 per small pull request. See
[cost and limits](docs/GUIDE.md#cost-and-limits) and the [benchmark](docs/BENCHMARK.md).

## Documentation

- [Guide](docs/GUIDE.md): profiles, files added to your project, the AI reviewer, daily use, cost and limits
- [Benchmark](docs/BENCHMARK.md): what we measured and how
- [SKILL.md](skills/trust-pyramid/SKILL.md): the workflow the agent follows, with one
  [reference](skills/trust-pyramid/references/) per layer

## FAQ

**Is this a code review skill?** No. The reviewer is one layer. Most of the value comes from rules
in code and gates that run on their own.

**Does it work on existing projects?** Yes. It locks in what is already clean; noisy rules start on
new code only, with the backlog recorded.

**Do I need GitHub?** The local gates work anywhere. Making checks mandatory before a merge needs
CI with branch protection; the templates target GitHub Actions. [Protection levels](docs/PROTECTION.md)
shows the setups, from local only to approval for gate changes.

## Related

Lauren Tan's own skills are published as [pstack](https://github.com/cursor/plugins/tree/main/pstack).
They shape how the agent writes code, while Trust Pyramid checks the result. pstack is not required.

## Contributing

Issues and pull requests are welcome, especially stack recipes and lessons from real projects. See
[CONTRIBUTING.md](CONTRIBUTING.md).

## Acknowledgements

- Lauren Tan, [*All Code Is Slop (Except Mine)*](https://ai.engineer/code/2026/talks/lauren-tan), AI Engineer Code Summit 2026
- OpenAI, [*Harness engineering*](https://openai.com/index/harness-engineering/)
- Maddila et al., [*Agentic Program Repair from Test Failures at Scale*](https://arxiv.org/abs/2507.18755)

## License

[MIT](LICENSE)
