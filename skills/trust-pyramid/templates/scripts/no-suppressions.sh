#!/usr/bin/env bash
# Fails when a change ADDS a comment that switches a check off (lint-disable, ts-ignore, noqa, ...),
# or, in test files, a skipped or focused test (it.skip, test.only, @pytest.mark.skip, t.Skip, ...).
# Existing suppressions are left alone (ratchet); new ones need an entry in
# quality/allowed-suppressions.txt, which is a protected file (code-owner approval).
#   scripts/no-suppressions.sh            working tree vs HEAD (local gates)
#   scripts/no-suppressions.sh <base>     what this branch added since it left <base>, plus the working
#                                         tree (CI; needs the full history: fetch-depth 0)
# Fails closed: when git cannot produce the diff, the exit status is 1.
set -uo pipefail
cd "$(git rev-parse --show-toplevel)" || exit 1

# One entry per syntax. Brackets ([.] [(]) instead of backslashes, because awk would unescape them once more.
FORMS=(
  '(eslint|oxlint)-disable'
  '/[*][[:space:]]*eslint[[:space:]][^*{]*:[[:space:]]*[[]?[[:space:]]*["'"'"']?(off|0)([^A-Za-z0-9_.]|$)'  # /* eslint rule: "off" */
  'biome-ignore'
  'deno-lint-ignore'
  '@ts-(ignore|nocheck|expect-error)'
  '#[[:space:]]*[Nn][Oo][Qq][Aa]'
  '#[[:space:]]*(ruff|flake8)[[:space:]]*:[[:space:]]*([Nn][Oo][Qq][Aa]|disable|ignore)'
  '#[[:space:]]*type:[[:space:]]*ignore'
  '#[[:space:]]*pyright:[[:space:]]*(ignore|[^#]*=[[:space:]]*(false|none))'
  '#[[:space:]]*mypy:[[:space:]]*([^#]*,[[:space:]]*)?(ignore[-_]errors|disable[-_]error[-_]code)'
  'pylint:[[:space:]]*disable'
  '//[[:space:]]*nolint'
  'NOLINT'
  '@SuppressWarnings'
  '#!?[[](allow|expect)[[:space:]]*[(]'  # Rust: #[allow(...)], #![allow(...)]
  '(istanbul|c8|v8) ignore'
)
PATTERN=$(IFS='|'; printf '%s' "${FORMS[*]}")
# Skipped or focused tests, checked only in test files: it.skip / test.only / describe.todo (also with
# spaces, or assigned to a name without a call), xit / fdescribe, { skip: true }, runtime skips with
# no argument or a reason (t.skip(), ctx.skip('why'), this.skip()), pytest and unittest skips, Go
# t.Skip. A pytest mark also counts as a value: pytestmark = pytest.mark.skip (skips the whole file),
# [pytest.mark.skip], marks=pytest.mark.skip. Not in a comment, and not a custom mark (skip_slow).
SKIP_PATTERN='(^|[^A-Za-z0-9_$])(it|test|describe|suite|context|bench)[[:space:]]*[.][[:space:]]*(skip|only|todo)([^A-Za-z0-9_$]|$)|(^|[^A-Za-z0-9_$.])(xit|xtest|xdescribe|fit|fdescribe)[[:space:]]*[(]|[{,][[:space:]]*(skip|only)[[:space:]]*:[[:space:]]*(true|["`'"'"'])|[A-Za-z_$][A-Za-z0-9_$]*[[:space:]]*[.][[:space:]]*(skip|todo)[[:space:]]*[(][[:space:]]*([)]|["`'"'"'])|@pytest[.]mark[.](skip|skipif|xfail)|^([^#]*[=[(,])?[[:space:]]*pytest[.]mark[.](skip|skipif|xfail)([^A-Za-z0-9_]|$)|pytest[.](skip|xfail)[[:space:]]*[(]|@unittest[.](skip|skipIf|skipUnless|expectedFailure)|[.]skipTest[(]|(^|[^A-Za-z0-9_])[tb][.]Skip(f|Now)?[(]'
TEST_FILE='(^|/)(tests?|__tests__|spec|e2e)/|[.](test|spec)[.][cm]?[jt]sx?$|_test[.](go|py)$|(^|/)test_[^/]*[.]py$'
allowed=quality/allowed-suppressions.txt

# Not scanned, in both modes:
# - this script: it names the patterns it looks for, so the change that first adds it would fail on its
#   own FORMS lines (changes to it are protected by CODEOWNERS and trusted-check);
# - lint fixtures: violating examples on purpose;
# - a copy of this skill in the project's .agents/skills/ or .claude/skills/ (project-level skills): its
#   docs and templates quote suppressions as examples. The same folder name anywhere else is scanned.
self=scripts/no-suppressions.sh
excludes=(':(exclude)lint/fixtures' ':(exclude,glob)**/fixtures/**' ":(exclude)$self" ':(exclude).agents/skills/trust-pyramid' ':(exclude).claude/skills/trust-pyramid')

fail() { echo "✗ no-suppressions: $1. The change was not checked, so this counts as a failure."; exit 1; }

# --text: a "-diff" or "binary" attribute in .gitattributes must not hide added lines. The other options
# keep the output in one form, whatever the user's git config says. bash cannot hold NUL bytes: drop them.
patch() {
  git -c core.quotePath=false diff --text --no-ext-diff --no-textconv --no-color --submodule=short -M -U0 \
    --src-prefix=a/ --dst-prefix=b/ "$@" | LC_ALL=C tr -d '\000'
}
untracked() {
  git ls-files --others --exclude-standard -z -- . "${excludes[@]}" | while IFS= read -r -d '' path; do
    [[ "$path" == */ || -L "$path" ]] && continue  # a nested repository or a symlink has no lines of its own
    patch --no-index -- /dev/null "$path"
    if (( $? > 1 )); then exit 1; fi  # 1 means "differs", which every new file does
  done
}

differs=""; count=-1  # -1: report every file in the diff
if [[ $# -gt 0 ]]; then
  git rev-parse --verify --quiet "$1^{commit}" >/dev/null || fail "\"$1\" is not a commit in this clone"
  # From the merge base: what <base> gained or dropped after this branch left it is not this change's doing.
  from=$(git merge-base "$1" HEAD) || fail "$1 and HEAD have no common commit here (a shallow clone? CI needs fetch-depth: 0)"
  diff=$(patch "$from" -- . "${excludes[@]}") || fail "git diff failed"
  # Only files that differ from <base> itself: trusted-check.sh puts <base>'s gate files in the tree.
  differs=$(git -c core.quotePath=false diff --name-only --no-renames "$1" -- . "${excludes[@]}") || fail "git diff failed"
  count=$(grep -c . <<<"$differs")
else
  from=HEAD
  git rev-parse --verify --quiet HEAD >/dev/null || from=$(git hash-object -t tree /dev/null)  # before the first commit
  diff=$(patch "$from" -- . "${excludes[@]}") || fail "git diff failed"
  new=$(untracked) || fail "cannot read the untracked files"
  diff+=$'\n'$new
fi

# Input: the number of file names, the names, the diff. git prints a path with quotes or tabs as
# "b/...", and puts a tab after a path with a space. Hunk lengths are counted, so an added line that
# starts with "++ " is not read as a file header.
scan() {  # scan <line pattern> <file pattern or empty>
  { echo "$count"; (( count > 0 )) && printf '%s\n' "$differs"; printf '%s\n' "$diff"; } | LC_ALL=C awk -v pattern="$1" -v files="$2" '
    function unquote(s) { sub(/\t$/, "", s); if (s ~ /^".*"$/) s = substr(s, 2, length(s) - 2); return s }
    function lines(s) { return s ~ /,/ ? substr(s, index(s, ",") + 1) + 0 : 1 }
    NR == 1 { names = $1 + 0; next }
    names > 0 && NR <= names + 1 { differs[unquote($0)] = 1; next }
    left_old > 0 && /^-/ { left_old--; next }
    left_new > 0 && /^\+/ {
      left_new--; line++
      if ((names < 0 || file in differs) && (files == "" || file ~ files) && substr($0, 2) ~ pattern) print file ":" line ": " substr($0, 2)
      next
    }
    /^\+\+\+ / { file = substr(unquote(substr($0, 5)), 3); next }
    /^@@ / { left_old = lines($2); left_new = lines($3); line = substr($3, 2) - 1 }
  '
}
hits=$(scan "$PATTERN" "") || fail "cannot read the diff"
skips=$(scan "$SKIP_PATTERN" "$TEST_FILE") || fail "cannot read the diff"

if [[ -f "$allowed" ]] && grep -qvE '^\s*(#|$)' "$allowed"; then
  hits=$(grep -vFf <(grep -vE '^\s*(#|$)' "$allowed") <<<"$hits" || true)
  skips=$(grep -vFf <(grep -vE '^\s*(#|$)' "$allowed") <<<"$skips" || true)
fi

status=0
if [[ -n "$hits" ]]; then
  echo "✗ new suppression comments"
  echo "$hits" | cut -c1-200
  echo "Do not switch checks off. Fix the code the check is pointing at. If an exception is truly needed,"
  echo "add the exact line to quality/allowed-suppressions.txt with a reason; a code owner must approve it."
  status=1
fi
if [[ -n "$skips" ]]; then
  echo "✗ new skipped or focused tests"
  echo "$skips" | cut -c1-200
  echo "Do not skip a failing test or run only some tests to get a gate to pass: fix the code or the test."
  echo "skip/only/todo hide coverage (only also stops the other tests in the file from running). If a skip"
  echo "is truly needed (for example a platform-only test), add the exact line to"
  echo "quality/allowed-suppressions.txt with a reason; a code owner must approve it."
  status=1
fi
(( status )) && exit 1
echo "✓ no new suppression comments or skipped tests"
