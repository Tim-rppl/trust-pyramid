#!/usr/bin/env bash
# CI job "check": run the PR's checks with the BASE branch's rules, next to the PR's code (its dependencies,
# tests and build), which could therefore still interfere. scripts/policy-check.sh does not run PR code.
# A PR (written by an agent) can edit scripts/check.sh, lint configs or the review gate. If CI ran
# the PR's own copies, deleting a check or turning a rule off would pass. This script restores every
# protected path from the base commit before running the checks, so loosening a rule never takes
# effect in the PR that loosens it. New or stricter rules take effect after they merge.
#   scripts/trusted-check.sh <base-ref> [command...]     default command: bash scripts/check.sh --all
# Entries of quality/protected-paths.txt with * or ? are patterns (**/.npmrc: in any folder). A new file
# that matches the list is reported; a new config file is also removed for this run, so it cannot change
# a check, except tsconfig*.json and jsconfig*.json, which a new package needs to build.
# Fails closed: when a protected file cannot be compared or restored, nothing runs and the exit status is 1.
# What this does not stop: "Known bypasses" in the trust-pyramid skill's references/gates.md.
set -uo pipefail
cd "$(git rev-parse --show-toplevel)"
base=${1:?usage: scripts/trusted-check.sh <base-ref> [command...]}
shift
[[ $# -gt 0 ]] || set -- bash scripts/check.sh --all
refuse() { echo "✗ trusted-check: $1. Refusing to run untrusted gates." >&2; exit 1; }

# An unknown ref must not look like "the base has no gates yet" (bootstrap, below).
git rev-parse --verify --quiet "$base^{commit}" >/dev/null || refuse "the base \"$base\" is not a commit in this clone (CI needs fetch-depth: 0)"

# Bootstrap: the change that introduces the gates has no base copy to trust yet. Run its own gate
# files, say so loudly, and let the result count. From the next change on, the base copy applies.
if ! git cat-file -e "$base:scripts/trusted-check.sh" 2>/dev/null; then
  note="Gate bootstrap: $base has no scripts/trusted-check.sh, so this change introduces the gates. Its own gate files are used for this run (there is nothing on the base to trust yet); trusted checks apply to every change after it merges."
  echo "$note"
  [[ -n "${GITHUB_ACTIONS:-}" ]] && echo "::warning title=Gate bootstrap::$note"
  [[ -n "${GITHUB_STEP_SUMMARY:-}" ]] && echo "**$note**" >> "$GITHUB_STEP_SUMMARY"
  status=0
  "$@" || status=1
  bash scripts/no-suppressions.sh "$base" || status=1
  exit $status
fi

# The list itself comes from the base commit, so a PR cannot shrink it.
protected=$(git show "$base:quality/protected-paths.txt" 2>/dev/null | tr -d '\r' | grep -vE '^[[:space:]]*(#|$)')
if [[ -z "$protected" ]]; then
  echo "quality/protected-paths.txt is missing on $base; refusing to run untrusted gates." >&2
  exit 1
fi

# An entry with * or ? is a pattern (**/ matches any folder, also none); any other is a path from the root.
pathspec() {
  case "$1" in
    *[*?]*/) printf ':(top,glob)%s**' "$1" ;;
    *[*?]*) printf ':(top,glob)%s' "$1" ;;
    *) printf ':(top,literal)%s' "${1%/}" ;;
  esac
}
changed=(); added=()
while IFS= read -r entry; do
  spec=$(pathspec "$entry")
  git diff --quiet "$base" -- "$spec"
  case $? in
    0|1) ;;
    *) refuse "cannot compare $entry with $base" ;;
  esac
  while IFS= read -r -d '' state && IFS= read -r -d '' path; do
    if [[ "$state" != A ]]; then
      changed+=("$path")
      git checkout -q "$base" -- ":(top,literal)$path" || refuse "cannot restore $path from $base"
      continue
    fi
    # New: scripts/ and other folders hold more than gates, so their new files stay.
    if [[ "$entry" == */ || "${path##*/}" == [tj]sconfig*.json ]]; then added+=("$path")
    else
      rm -f -- "./$path" || refuse "cannot remove the new $path"
      added+=("$path (removed for this run)")
    fi
  done < <(git diff --no-renames --name-status -z "$base" -- "$spec")
  # Also when nothing differs: the index and the files on disk must both be the base's.
  if git cat-file -e "$base:${entry%/}" 2>/dev/null; then
    git checkout -q "$base" -- "$spec" || refuse "cannot restore $entry from $base"
  fi
done <<<"$protected"

# package.json cannot be protected as a whole (it also carries dependency changes), but its
# "scripts" decide what a check like `npm --prefix web run lint` does. A PR could change
# "lint": "tsc --noEmit" to "lint": "true". Use the base branch's scripts in every package.json the
# base has; dependency changes still apply. A changed package.json that is not plain JSON stops the run:
# npm accepts a byte order mark and JSON.parse does not, so skipping the file would run the PR's scripts.
restore_scripts() {  # restore_scripts <package.json>: exit 0 restored, 10 same scripts, anything else an error
  git show "$base:$1" | node -e '
    const fs = require("fs");
    const file = process.argv[1];
    const stop = message => { console.error(`${file}: ${message}`); process.exit(2); };
    const parse = (text, side) => { try { return JSON.parse(text); } catch (error) { return stop(`${side} is not valid JSON: ${error.message}`); } };
    const text = fs.readFileSync(file, "utf8");
    if (text.startsWith("\uFEFF")) stop("starts with a byte order mark (BOM); save it as UTF-8 without BOM");
    const base = parse(fs.readFileSync(0, "utf8").replace(/^\uFEFF/, ""), "the base version");
    const head = parse(text, "this version");
    if (JSON.stringify(base.scripts ?? {}) === JSON.stringify(head.scripts ?? {})) process.exit(10);
    if (base.scripts === undefined) delete head.scripts; else head.scripts = base.scripts;
    fs.writeFileSync(file, JSON.stringify(head, null, 2) + "\n");
  ' "$1"
}
while IFS= read -r -d '' pkg; do
  git cat-file -e "$base:$pkg" 2>/dev/null || continue
  git diff --quiet "$base" -- "$pkg"
  case $? in
    0) continue ;;
    1) ;;
    *) refuse "cannot compare $pkg with $base" ;;
  esac
  command -v node >/dev/null 2>&1 || refuse "$pkg changed and node is not installed, so its \"scripts\" cannot be restored"
  restore_scripts "$pkg"
  case $? in
    0) changed+=("$pkg (\"scripts\" only)") ;;
    10) ;;
    *) refuse "cannot restore the \"scripts\" of $pkg" ;;
  esac
done < <(git ls-files -z -- 'package.json' '**/package.json')

if (( ${#changed[@]} )); then
  echo "Note: this PR changes protected quality files; they are NOT used for this run (base versions are):"
  printf '  - %s\n' "${changed[@]}"
  echo "Changes to them need a code owner's approval and take effect after merge."
fi
if (( ${#added[@]} )); then
  echo "Note: this PR adds files that quality/protected-paths.txt protects. Read them before merging:"
  printf '  - new: %s\n' "${added[@]}"
fi

status=0
"$@" || status=1
if ! suppressions=$(bash scripts/no-suppressions.sh "$base"); then
  status=1
  [[ -n "${TRUST_GATE:-}" && -f scripts/gate-log.sh ]] && bash scripts/gate-log.sh "no new suppression comments" <<<"$suppressions"
fi
echo "$suppressions"
exit $status
