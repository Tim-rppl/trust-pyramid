#!/usr/bin/env bash
# CI job "policy": check the PR's source with the base branch's rules, without running any of the PR's code.
#   scripts/policy-check.sh <base-ref>
# It builds a separate directory (a git worktree) and works only there:
#   1. the base branch is checked out and its tools are installed from its own lock files
#      (scripts/check.sh --setup --policy: the SETUP entries marked |policy);
#   2. the PR's files replace the base's, as data. These always stay the base's: every path in
#      quality/protected-paths.txt, package.json, ignore files and .gitattributes (each can hide a file
#      from a linter). The PR's node_modules and new files that match the list are left out;
#   3. the base's scripts/check.sh --all --policy runs (the CHECKS entries marked |policy), then
#      scripts/no-suppressions.sh.
# The PR's tests, builds and install scripts run in the job "check", on another machine, so they cannot
# change what this job reads. A check marked |policy must only read files: no npm scripts, tests or builds.
# Fails closed: when a step cannot be done, the exit status is 1.
set -uo pipefail
cd "$(git rev-parse --show-toplevel)" || exit 1
base=${1:?usage: scripts/policy-check.sh <base-ref>}
refuse() { echo "✗ policy-check: $1. The PR was not checked, so this counts as a failure." >&2; exit 1; }

git rev-parse --verify --quiet "$base^{commit}" >/dev/null || refuse "the base \"$base\" is not a commit in this clone (CI needs fetch-depth: 0)"
base=$(git rev-parse "$base^{commit}")
head=$(git rev-parse HEAD)
rules=$base
if ! git cat-file -e "$base:scripts/policy-check.sh" 2>/dev/null; then
  rules=$head
  note="Gate bootstrap: the base has no scripts/policy-check.sh, so this change introduces the policy job. Its own rules and tools are used for this run; the base branch's apply to every change after it merges."
  echo "$note"
  [[ -n "${GITHUB_ACTIONS:-}" ]] && echo "::warning title=Gate bootstrap::$note"
  [[ -n "${GITHUB_STEP_SUMMARY:-}" ]] && echo "**$note**" >> "$GITHUB_STEP_SUMMARY"
fi

# An entry with * or ? is a pattern (**/ matches any folder, also none); any other is a path from the root.
pathspec() {
  case "$1" in
    *[*?]*/) printf ':(top,glob)%s**' "$1" ;;
    *[*?]*) printf ':(top,glob)%s' "$1" ;;
    *) printf ':(top,literal)%s' "${1%/}" ;;
  esac
}
list=$(git show "$rules:quality/protected-paths.txt" 2>/dev/null | tr -d '\r' | grep -vE '^[[:space:]]*(#|$)')
[[ -n "$list" ]] || refuse "quality/protected-paths.txt is missing on the base"
protected=()
while IFS= read -r path; do protected+=("$(pathspec "$path")"); done <<<"$list"
from_base=("${protected[@]}" ':(top,literal)scripts' ':(top,literal)quality/protected-paths.txt' ':(top,literal)quality/allowed-suppressions.txt'
  ':(top,glob)**/package.json' ':(top,glob)**/.gitignore' ':(top,glob)**/.ignore' ':(top,glob)**/.eslintignore' ':(top,glob)**/.gitattributes')

# Say which gate files the PR changes, new ones included: a person has to read those.
if [[ "$rules" == "$base" ]]; then
  fork=$(git merge-base "$base" "$head") || refuse "the base and HEAD have no common commit here (CI needs fetch-depth: 0)"
  changes=$(git -c core.quotePath=false diff --no-renames --name-status "$fork" "$head" -- "${protected[@]}") || refuse "git diff failed"
  if [[ -n "$changes" ]]; then
    changes=$(sed $'s/^A\t/new: /; s/^D\t/deleted: /; s/^[A-Z][0-9]*\t/changed: /' <<<"$changes")
    echo "This PR changes gate files. This run does not use them; a person should read them before merging:"
    sed 's/^/  - /' <<<"$changes"
    [[ -n "${GITHUB_ACTIONS:-}" ]] && echo "::warning title=Gate files changed::$(grep -c . <<<"$changes") protected file(s) changed or added; see the job summary. Read them before merging."
    [[ -n "${GITHUB_STEP_SUMMARY:-}" ]] && { echo "### Gate files changed in this PR"; echo "Not used for this run. Read them before merging:"; sed 's/^/- /' <<<"$changes"; } >> "$GITHUB_STEP_SUMMARY"
  fi
fi

work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/policy.XXXXXX") || refuse "cannot create a temporary directory"
tree=$work/tree
cleanup() { cd /; git -C "$top" worktree remove --force "$tree" 2>/dev/null; rm -f "$work/index" "$work/index.rules"; rmdir "$work" 2>/dev/null; }
top=$PWD
trap cleanup EXIT
git worktree add -q --detach "$tree" "$rules" || refuse "cannot check out the base branch"
grep -q -- '--policy' "$tree/scripts/check.sh" 2>/dev/null || refuse "scripts/check.sh on the base does not know --policy; upgrade it together with scripts/policy-check.sh"

echo "→ installing the policy tools of the base branch"
(cd "$tree" && bash scripts/check.sh --setup --policy) || refuse "cannot install the policy tools of the base branch"

# The tree to check, put together in a separate index, so no file is written through a link of the PR's.
in_index() { local file=$1; shift; GIT_INDEX_FILE="$file" git "$@"; }
in_index "$work/index" read-tree "$head" || refuse "cannot read the PR"
in_index "$work/index" rm -r -q -f --cached --ignore-unmatch -- "${from_base[@]}" ':(top,glob)**/node_modules/**' ':(top,glob)**/node_modules' || refuse "cannot leave out the PR's gate files"
in_index "$work/index.rules" read-tree "$rules" || refuse "cannot read the base branch"
in_index "$work/index.rules" ls-files -s -z -- "${from_base[@]}" | in_index "$work/index" update-index -z --replace --index-info || refuse "cannot use the base's gate files"
# Files the PR tracks where the tools were installed (.venv/, bin/) would replace the tools.
while IFS= read -r -d '' path; do
  taken=$(in_index "$work/index" ls-files -- ":(top,literal)${path%/}") || refuse "cannot list the PR's files"
  [[ -z "$taken" ]] || refuse "the PR has files in $path, where the base branch's tools are installed"
done < <(git -C "$tree" ls-files --others --directory -z)
data=$(in_index "$work/index" write-tree) || refuse "cannot put the policy tree together"
commit=$(git -c user.name=policy -c user.email=policy@localhost commit-tree "$data" -p "$head" -m "policy tree") || refuse "cannot put the policy tree together"
git -C "$tree" checkout -q -f --detach "$commit" || refuse "cannot check out the policy tree"

cd "$tree" || refuse "cannot enter the policy tree"
status=0
bash scripts/check.sh --all --policy || status=1
if ! suppressions=$(bash scripts/no-suppressions.sh "$base"); then
  status=1
  [[ -n "${TRUST_GATE:-}" && -f scripts/gate-log.sh ]] && bash scripts/gate-log.sh "no new suppression comments" <<<"$suppressions"
fi
echo "$suppressions"
exit $status
