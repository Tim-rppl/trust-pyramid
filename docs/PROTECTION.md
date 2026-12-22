# Protection levels

[中文](PROTECTION.zh-CN.md)

Start with level 1. Each level adds something to the one before; none is a requirement for using Trust
Pyramid. No level makes a change correct: read the changes that matter.

| Level | You set up | Stops | Does not stop |
|---|---|---|---|
| [1. Local](#level-1-local) | nothing on GitHub | forgotten checks, repeated mistakes | `--no-verify`, hooks switched off, edited gate scripts |
| [2. CI required](#level-2-ci-required) | branch protection, once | the same, and merging while CI is red | a pull request that edits the workflow, an agent that uses your login |
| [3. Gate changes need approval](#level-3-gate-changes-need-approval-optional) | code-owner review; a GitHub identity for the agent, unless your team already reviews | the same, and gate changes nobody approved | see [the limits of every level](#the-limits-of-every-level) |

`bash scripts/hook-status.sh` shows the level it can prove. "unknown" means GitHub did not answer or your
login may not read the setting; it does not mean the protection is on.

Levels 2 and 3 need branch protection. GitHub Free has it for public repositories, not for private ones
([plans](https://docs.github.com/en/get-started/learning-about-github/githubs-plans)). Without it CI only
reports: look at the checks before you merge, and run the same checks before a deploy.

## Level 1: local

The setup installs it. Run `bash scripts/install-agent-hooks.sh` once per clone to switch the hooks on.

- **Stops:** an agent that ends its turn, or commits, while a check fails.
- **Does not stop:** anyone who skips the hooks or edits the scripts. Everything runs on the author's machine.

## Level 2: CI required

You need `quality.yml` on the default branch, and one pull request on which `policy` and `check` have run.

1. On GitHub, open the repository's **Settings → Branches** and add a rule for `main`.
2. Turn on **Require a pull request before merging**. Working alone? Leave required approvals off: you cannot
   approve your own pull request.
3. Turn on **Require status checks to pass before merging** and add `policy` and `check` (and `smoke`, if
   installed). Do not add `ai-review` or `review-gate`.
4. For each check, choose **GitHub Actions** as the source. With "any source", anyone who can push can report
   the check as passed.
5. Turn on **Do not allow bypassing the above settings**. Without it the rule does not hold for administrators.

Or with the GitHub CLI. **This replaces the branch's existing protection**, so look at it first
(`gh api repos/OWNER/REPO/branches/main/protection`):

```bash
gh api -X PUT repos/OWNER/REPO/branches/main/protection --input - <<'JSON'
{
  "required_status_checks": { "strict": false, "checks": [
    { "context": "policy", "app_id": 15368 }, { "context": "check", "app_id": 15368 } ] },
  "enforce_admins": true,
  "required_pull_request_reviews": { "required_approving_review_count": 0 },
  "restrictions": null
}
JSON
```

`15368` is GitHub Actions. `"strict": true` also requires the branch to be up to date with `main`, so a rule
merged in the meantime applies too; every pull request then has to be updated before it merges.

- **Stops:** a merge while a check is red; a direct push to `main`; a pull request that loosens a rule,
  deletes a check or adds a config file from the protected list to pass; a test that rewrites the gate
  scripts to get a lint error through (`policy` runs none of the pull request's code).
- **Does not stop:** a pull request that replaces the checks in `.github/workflows/`; a test that makes
  the other tests pass; an agent that uses your login and changes these settings.
  So read every change under `.github/` and `scripts/`.

## Level 3: gate changes need approval (optional)

Changes to the gates (the paths in `.github/CODEOWNERS`) then wait for a person. All other pull requests merge
as in level 2.

**Is an extra identity needed?** GitHub knows only logins. If the agent works with yours, its pull request is
yours: you cannot approve it, and as the only code owner you can merge it without a review.

- **Team with reviews:** no, if the agent's pull requests come from someone who is not the only owner of the
  gate files, and other people approve them. Do step 3 and keep your required approvals.
- **One person:** yes, the agent needs its own.

### Steps

1. **Give the agent an account.** Do this yourself; an agent must not sign up. GitHub's
   [terms](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service) allow one free
   machine account besides your personal one, used only for automated tasks; you are responsible for it.
2. **Invite it:** **Settings → Collaborators → Add people**, then accept with the new account. In a personal
   repository a collaborator can push and merge, but is not an administrator. In an organization choose
   the role Write.
3. **Require your approval for gate changes.** In `.github/CODEOWNERS` every line names you or your team, not
   the agent's account. In the rule for `main`, also turn on **Require review from Code Owners** and
   **Dismiss stale pull request approvals when new commits are pushed**. In the command above, that is:

   ```json
   "required_pull_request_reviews": { "required_approving_review_count": 0,
     "require_code_owner_reviews": true, "dismiss_stale_reviews": true }
   ```

   With 0 required approvals only pull requests that touch the gates wait for you. A team that wants a
   review on every pull request sets 1 or more.
4. **Let the agent use only that account.** Sign in with it where the agent runs (`gh auth login`, then
   `gh auth setup-git`), and make sure your own login is not there: an agent that can read your token is you.
   A separate user account on the computer, a container or another machine keeps them apart.
   Fine-grained tokens do not work for a collaborator in someone else's repository
   ([GitHub's list of gaps](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)).
5. **Check it.** Where the agent runs, `gh api user -q .login` prints the agent's account. Let the agent open
   a pull request that adds a comment to `scripts/check.sh`: it must not be able to merge it before you
   approve. Your own `bash scripts/hook-status.sh` says "CI required, gate changes need approval". The
   agent's may say "unknown" for the approval: reading that setting needs an administrator.

A GitHub App is an alternative to an account: its token can lack the permission to change workflows at all.
It takes more work, because its tokens expire and something has to renew them.

- **Stops:** the agent approving or merging its own change to the gates, workflows included, and a commit
  added after your approval.
- **Does not stop:** you approving without reading.

## The limits of every level

- Tests, builds and type checks run the pull request's code, so it can influence them. Read changes to
  tests and dependencies.
- The checks find what the rules describe, nothing else.
- An administrator can change or remove the protection.

The full list is in [gates.md](../skills/trust-pyramid/references/gates.md#known-bypasses).

## What was tested

In December 2026, in a public repository of a personal account on github.com. The agent was played by the
GitHub Actions bot with write access; a second personal account was not tested.

- The bot could not push to `main`, approve its own pull request, or merge a gate change before the
  owner approved it. After the approval it could. A new commit dismissed the approval.
- With 0 required approvals and code-owner review, a pull request without gate changes merged without
  approval. The owner's own gate change did too.
- A status set by hand let a pull request through with "any source", not with GitHub Actions as the source.
- Without the `workflows` permission the bot's push of a workflow change was refused.
- A test that rewrote `scripts/` turned `check` green; `policy` failed, and its log showed no install script or
  test of the pull request.
