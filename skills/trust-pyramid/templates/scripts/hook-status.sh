#!/usr/bin/env bash
# Is the first gate on? Reports whether the agent Stop hook and the pre-commit hook are enabled in
# this clone, and when the Stop hook last ran. Agents cannot enable their own hooks, so this is how a
# missing hook gets noticed instead of silently doing nothing.
#   scripts/hook-status.sh           full report; exit 1 when something expected is missing
#   scripts/hook-status.sh --quiet   print only problems (used by pre-commit; never blocks there)
# The full report also says how far GitHub enforces the gates (see "Protection" below). That part asks
# GitHub through the gh CLI (read-only), never changes the exit status, and says "unknown" for whatever
# it cannot find out. HOOK_STATUS_OFFLINE=1 skips it.
# Expected hosts come from quality/install/ (what setup staged); with nothing staged, at least one
# agent Stop hook is expected.
set -uo pipefail
root=$(git -C "$(dirname "${BASH_SOURCE[0]}")/.." rev-parse --show-toplevel 2>/dev/null) || {
  echo "hook-status: not inside a git repository" >&2; exit 1; }
cd "$root"
quiet=0; [[ "${1:-}" == "--quiet" ]] && quiet=1

problems=()
report() { (( quiet )) || echo "$1"; }
registered() { local f; for f in "$@"; do [[ -f "$f" ]] && grep -q 'scripts/stop-gate\.sh' "$f" && { echo "$f"; return 0; }; done; return 1; }

# In a linked git worktree (.git is a file), the host's settings live in the main checkout: the Stop
# hook registered there checks this worktree too, when the session works in it (see stop-gate.sh).
main=""
if [[ -f .git ]]; then
  main=$(git worktree list --porcelain | sed -n '1s/^worktree //p')
  report "• This is a linked git worktree of $main. The Stop hook registered there also checks this worktree"
  report "  when the agent session works in it (its cwd, or a path its transcript mentions). The per-machine deny"
  report "  list does not apply here, by design: gate changes are made in a worktree and reach the default branch"
  report "  through a reviewed pull request. Use absolute paths for files here: permission rules check a"
  report "  relative path against the session's directory, so the main checkout's deny list may refuse it."
fi
claude_settings=(.claude/settings.json .claude/settings.local.json)
codex_settings=(.codex/hooks.json)
state=.quality-state
if [[ -n "$main" ]]; then
  claude_settings+=("$main/.claude/settings.json" "$main/.claude/settings.local.json")
  codex_settings+=("$main/.codex/hooks.json")
  state="$main/.quality-state"
fi

expect_claude=0; expect_codex=0
grep -qs 'stop-gate\.sh' quality/install/claude-settings.json quality/install/claude-settings.local.json && expect_claude=1
grep -qs 'stop-gate\.sh' quality/install/codex-hooks.json && expect_codex=1

claude_file=$(registered "${claude_settings[@]}") && claude_on=1 || claude_on=0
codex_file=$(registered "${codex_settings[@]}") && codex_on=1 || codex_on=0
(( claude_on )) && report "✓ Claude Code Stop hook: registered in $claude_file"
(( codex_on )) && report "✓ Codex Stop hook: registered in $codex_file (Codex asks you to trust it once)"

if (( expect_claude || expect_codex )); then
  (( expect_claude && ! claude_on )) && problems+=("Claude Code Stop hook is NOT enabled: no scripts/stop-gate.sh in .claude/settings.json or .claude/settings.local.json")
  (( expect_codex && ! codex_on )) && problems+=("Codex Stop hook is NOT enabled: no scripts/stop-gate.sh in .codex/hooks.json")
elif (( ! claude_on && ! codex_on )); then
  problems+=("No agent Stop hook is enabled (.claude/settings.json or .codex/hooks.json)")
fi

# Settings that switch every hook off win over the project's hook config.
for f in "$HOME/.claude/settings.json" "${claude_settings[@]}"; do
  if [[ -f "$f" ]] && grep -Eq '"disableAllHooks"[[:space:]]*:[[:space:]]*true' "$f"; then
    problems+=("$f sets \"disableAllHooks\": true, so Claude Code runs no hooks at all")
  fi
done

if [[ "$(git config core.hooksPath)" == ".githooks" && -f .githooks/pre-commit ]]; then
  report "✓ pre-commit: enabled (core.hooksPath=.githooks)"
else
  problems+=("pre-commit is NOT enabled in this clone: git config core.hooksPath .githooks")
fi

if [[ -f "$state/stop-gate-last-run" ]]; then
  report "✓ Stop hook last ran: $(cat "$state/stop-gate-last-run")"
elif (( claude_on || codex_on )); then
  report "• Stop hook has not run yet in this clone: start a NEW agent session and end one turn to confirm it fires."
fi

# Rule candidates that reached Seen 2: the agent proposes them as rules (quality/ADD_RULE.md). A
# reminder, never a failure. The Seen column is found by its header; its leading number counts.
# A row with a cell starting "Blocked until" waits for something else first, and is only counted.
ledger=quality/rule-candidates.md
if (( ! quiet )) && [[ -f "$ledger" ]]; then
  waiting=$(awk -F'|' '
    function trim(s) { gsub(/^[ \t]+|[ \t]+$/, "", s); return s }
    /^[ \t]*\|/ {
      if (!col) { for (i = 1; i <= NF; i++) if (tolower(trim($i)) ~ /^seen/) col = i; if (col) kind = (col > 2 ? 2 : 1); next }
      if ($0 ~ /^[ \t]*\|[ \t:|-]+$/) next
      seen = trim($col); sub(/[^0-9].*$/, "", seen)
      if (seen + 0 < 2) next
      blocked = 0; for (i = 1; i <= NF; i++) if (tolower(trim($i)) ~ /^blocked until/) blocked = 1
      if (blocked) printf "blocked\n"; else printf "  - %s (seen %d)\n", trim($kind), seen
      next
    }
    col { exit }' "$ledger")
  blocked=$(grep -c '^blocked$' <<<"$waiting")
  waiting=$(grep -v '^blocked$' <<<"$waiting")
  if [[ -n "$waiting" ]]; then
    echo "• Rule candidates seen twice or more. After the current task, ask the user whether you may add"
    echo "  each as a rule, then do it as quality/ADD_RULE.md describes (do not wait for a maintainer):"
    echo "$waiting"
  fi
  (( blocked )) && echo "• $blocked more rule candidate(s) at Seen 2 or more are blocked until something else is done (quality/rule-candidates.md)."
fi

# Protection: what happens to a pull request that fails the checks or changes the gates.
#   local only                       no CI on the default branch: only this machine's hooks
#   CI, advisory                     CI reports, a red pull request can still be merged
#   CI required                      the CI jobs must pass before a merge
#   CI required, gate changes need approval   and a code owner has to approve changes to the gate files
# Each level needs proof. A question GitHub does not answer (no gh, not signed in, offline, no permission)
# makes the result "unknown"; it is never read as a yes or as a no.
ask() {  # ask <gh arguments>: stdout in $answer, "HTTP 404" and similar in $denied; status 1 without an answer
  local out code
  if command -v perl >/dev/null 2>&1; then out=$(perl -e 'alarm 15; exec @ARGV or exit 127' gh "$@" 2>&1); code=$?
  else out=$(gh "$@" 2>&1); code=$?; fi
  answer=""; denied=""
  if (( code == 0 )); then answer=$out; return 0; fi
  denied=$(grep -oE 'HTTP [0-9]{3}' <<<"$out" | head -1); denied=${denied:-no answer}
  [[ "$out" == *"Upgrade to GitHub"* ]] && denied="not in this plan"
  return 1
}
has() { grep -Fxq -- "$1" <<<"$2"; }
unknown() { report "• Protection: unknown. $1"; }
protection() {
  local remotes repo branch role file jobs="" job required="" missing="" rules="" owners reviews="" admins="" note=""
  remotes=$(git remote -v)
  if [[ -z "$remotes" ]]; then
    report "• Protection: local only. This repository has no remote, so nothing checks a change after it leaves this machine."
    return
  fi
  [[ "${HOOK_STATUS_OFFLINE:-0}" == 1 ]] && { unknown "HOOK_STATUS_OFFLINE is set, so GitHub was not asked."; return; }
  command -v gh >/dev/null 2>&1 || { unknown "The GitHub CLI (gh) is not installed, so the branch settings cannot be read."; return; }
  ask repo view --json nameWithOwner,defaultBranchRef,viewerPermission -q '[.nameWithOwner,.defaultBranchRef.name,.viewerPermission]|join(" ")' \
    || { unknown "GitHub did not say which repository this is ($denied). Not on GitHub, not signed in (gh auth status), or offline."; return; }
  read -r repo branch role <<<"$answer"
  [[ -n "$repo" && -n "$branch" ]] || { unknown "GitHub did not name the default branch."; return; }

  # The jobs of quality.yml on the default branch: policy and check, or only check in an older setup.
  if ask api "repos/$repo/contents/.github/workflows/quality.yml?ref=$branch" -H "Accept: application/vnd.github.raw"; then
    jobs=$(tr -d '\r' <<<"$answer" | sed -nE 's/^  (policy|check):[[:space:]]*$/\1/p')
    [[ -n "$jobs" ]] || { unknown "$repo has a quality.yml on $branch without a job named policy or check."; return; }
  elif [[ "$denied" == "HTTP 404" ]]; then
    report "• Protection: local only. $repo has no .github/workflows/quality.yml on $branch."
    return
  else unknown "GitHub did not show quality.yml of $repo ($denied)."; return; fi

  # Required checks: classic branch protection and rulesets. Both answers are needed to say "not required".
  ask api "repos/$repo/branches/$branch" -q '.protection.required_status_checks|(.contexts[]?),(.checks[]?|(if .app_id==null then "any " else "src " end)+.context)' && required=$answer || missing="branch protection: $denied"
  if ask api "repos/$repo/rules/branches/$branch" -q '.[]|if .type=="required_status_checks" then (.parameters.required_status_checks[]|"check "+.context,"check "+(if .integration_id==null then "any " else "src " end)+.context) elif .type=="pull_request" then "review "+(.parameters.require_code_owner_review|tostring) else empty end'; then
    rules=$answer; required+=$'\n'$(sed -n 's/^check //p' <<<"$rules")
  elif [[ "$denied" != "not in this plan" ]]; then missing+="${missing:+; }rulesets: $denied"; fi
  local open=""
  while IFS= read -r job; do has "$job" "$required" || open+="${open:+, }$job"; done <<<"$jobs"
  if [[ -n "$open" ]]; then
    if [[ -n "$missing" ]]; then unknown "$repo runs the checks in CI; whether they are required could not be read ($missing)."
    else
      report "• Protection: CI, advisory. $repo runs the checks, but $branch can be merged into while these are red: $open."
      report "  Make them required status checks (docs: \"Branch protection\" in the trust-pyramid skill's references/gates.md)."
    fi
    return
  fi

  # Approval of gate changes: a code-owner review is required (it counts even with 0 required approvals), and CODEOWNERS on the default branch works.
  if has "review true" "$rules"; then reviews=yes
  elif ask api "repos/$repo/branches/$branch/protection" -q '[(.required_pull_request_reviews.require_code_owner_reviews==true),(.enforce_admins.enabled==true)]|join(" ")'; then
    read -r reviews admins <<<"$answer"; [[ "$reviews" == true ]] && reviews=yes || reviews=no
  elif [[ "$denied" == "HTTP 404" && "$role" == ADMIN ]]; then reviews=no  # an administrator gets 404 only when there is none
  else reviews=""; note="$denied; reading it needs administrator access"; fi
  owners=""
  if [[ "$reviews" == yes ]]; then
    if ask api "repos/$repo/contents/.github/CODEOWNERS?ref=$branch" -H "Accept: application/vnd.github.raw"; then
      file=$(grep -vE '^[[:space:]]*(#|$)' <<<"$answer")
      if grep -qE '^/?\.github/?[[:space:]]+[^[:space:]]*@' <<<"$file" && grep -qE '^/?scripts/?[[:space:]]+[^[:space:]]*@' <<<"$file" && ! grep -q '@OWNER' <<<"$file"; then
        if ask api "repos/$repo/codeowners/errors?ref=$branch" -q '.errors|length'; then [[ "$answer" == 0 ]] && owners=yes || owners="GitHub reports errors in .github/CODEOWNERS"
        else note="GitHub did not check CODEOWNERS ($denied)"; fi
      else owners=".github/CODEOWNERS does not give /.github/ and /scripts/ an owner"; fi
    elif [[ "$denied" == "HTTP 404" ]]; then owners="there is no .github/CODEOWNERS on $branch"
    else note="GitHub did not show CODEOWNERS ($denied)"; fi
  fi
  if [[ "$reviews" == yes && "$owners" == yes ]]; then
    report "✓ Protection: CI required, gate changes need approval ($repo, $branch)."
    [[ "$admins" == false ]] && report "  Administrators can bypass this (\"Do not allow bypassing the above settings\" is off)."
  else
    report "✓ Protection: CI required ($repo, $branch)."
    if [[ -n "$note" ]]; then report "  Whether gate changes need a person's approval: unknown ($note)."
    else report "  Changes to the gate files need no approval${owners:+: $owners}. Read every change under .github/ and scripts/ yourself."; fi
  fi
  # A check without a fixed source: anyone who can push can report it as passed.
  while IFS= read -r job; do has "any $job" "$required" && ! has "src $job" "$required" && open+="${open:+, }$job"; done <<<"$jobs"
  [[ -n "$open" ]] && report "  Anyone with write access can set these checks to green: $open. Choose \"GitHub Actions\" as their source."
  [[ "$role" == ADMIN ]] && report "  The GitHub login on this machine is an administrator: an agent that uses it can merge its own gate changes and change these settings."
}
(( quiet )) || protection

if (( ${#problems[@]} )); then
  echo "✗ Quality gates are not fully enabled in this clone:"
  printf '  - %s\n' "${problems[@]}"
  echo "  Fix: run  bash scripts/install-agent-hooks.sh  (it asks before changing anything), then start a new agent session."
  exit 1
fi
(( quiet )) || echo "All gates for this clone are enabled. This is about the local hooks; for GitHub, see \"Protection\" above."
exit 0
