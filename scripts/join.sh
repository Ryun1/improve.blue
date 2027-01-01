#!/usr/bin/env bash
# Start on a challenge, from a clone of your fork of this repository:
#
#   scripts/join.sh <slug> [short-name]
#
# 1. Checks for git, the GitHub CLI (signed in) and a git identity; warns if rustup is missing
#    (not for a challenge whose judge is Haskell).
# 2. Names the branch <login>-<short-name>: the login is `gh api user`'s, lower-cased
#    (CB_LOGIN overrides it); the short name defaults to try-<YYYYMMDD>. With no short name,
#    if the current branch already starts with <login>-, join.sh stays on it.
# 3. Fetches upstream main, the base cb submit compares against: from the remote `upstream` if
#    there is one (gh repo fork --clone adds it), else `origin`. If that fails, it goes on only
#    with a branch that exists already. The challenge must be on the branch step 4 ends on.
#    A branch that holds a committed submission takes no other: with no short name join.sh
#    refuses it, with one it warns.
# 4. Switches to that branch. A new branch starts from the upstream main just fetched.
# 5. Fetches the cb that this branch pins with its scripts/get-cb.sh (sha256-checked), or uses
#    $CB_BIN if set, with a warning if that is another version.
# 6. Writes .cb/env: `source .cb/env` puts that cb on PATH in a new shell.
# 7. Runs `cb work <slug>` only if work/<slug>/ does not exist yet. An existing work/<slug>/ is
#    kept, never wiped.
# 8. Prints the next steps, with a command that checks the set-up by scoring the record. Later
#    attempts go through `cb submit --id`, not through join.sh.
#
# Running it again is safe, also after a run that failed half way. Exit codes: 0 ok; 1 a check
# or step failed; 5 bad usage.
set -euo pipefail

die() { # message [code]
  printf 'join.sh: %s\n' "$1" >&2
  exit "${2:-1}"
}
say() { printf '%s\n' "$1"; }
warn() { printf 'join.sh: warning: %s\n' "$1" >&2; }

usage='usage: scripts/join.sh <slug> [short-name]'
if [ $# -lt 1 ] || [ $# -gt 2 ]; then die "$usage" 5; fi
slug=$1
short_given=false
if [ $# -ge 2 ]; then short_given=true; fi
short=${2:-try-$(date +%Y%m%d)}

ROOT=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$ROOT"

re_slug='^[a-z0-9][a-z0-9-]{0,62}$'
re_short='^[a-z0-9][a-z0-9-]*$'
re_id='^[a-z0-9][a-z0-9-]{2,62}$' # cb's id rule
[[ $slug =~ $re_slug ]] || die "no challenge '$slug': a slug is a-z, 0-9 and -" 5
[[ $short =~ $re_short ]] || die "short name '$short': use a-z, 0-9 and -, not starting with -" 5

# 1. The tools.
command -v git >/dev/null 2>&1 || die "git is missing: install git first"
if ! err=$(git rev-parse --is-inside-work-tree 2>&1 >/dev/null); then
  die "$ROOT is not a git clone that git can use: $err
(if it is a download, not a clone: run gh repo fork <repo> --clone first)"
fi
command -v gh >/dev/null 2>&1 || die "gh is missing: install the GitHub CLI (https://cli.github.com), then run gh auth login"
gh auth status --hostname github.com >/dev/null 2>&1 || die "gh is not signed in to github.com: run gh auth login"
if ! git config user.name >/dev/null 2>&1 || ! git config user.email >/dev/null 2>&1; then
  die "set your git identity: git config --global user.name 'Your Name' and git config --global user.email you@example.com"
fi
if ! command -v rustup >/dev/null 2>&1 && [ ! -d "challenges/$slug/judge/haskell" ]; then
  warn "rustup is missing; cb score needs Rust to build the judge: https://rustup.rs"
fi

# 2. The branch name (before anything is fetched or switched).
if [ -n "${CB_LOGIN:-}" ]; then
  login=$CB_LOGIN
else
  login=$(gh api user --jq .login) || die "gh api user failed: is gh signed in? (gh auth status)"
fi
login=$(printf '%s' "$login" | tr '[:upper:]' '[:lower:]')
[[ $login =~ $re_short ]] || die "unexpected GitHub login '$login'"
current=$(git symbolic-ref --quiet --short HEAD 2>/dev/null || true)
stay=false
if ! $short_given && [ -n "$current" ] && [ "${current#"$login"-}" != "$current" ]; then
  stay=true
  id=$current
else
  id="$login-$short"
fi
[[ $id =~ $re_id ]] || die "branch name '$id' is too long or too short (3 to 63 characters): pick another short name" 5

if [ -n "${CB_BIN:-}" ]; then
  if ! [ -f "$CB_BIN" ] || ! [ -x "$CB_BIN" ]; then die "CB_BIN=$CB_BIN is not an executable file"; fi
fi

# 3. Upstream main, and what the branch holds. Nothing in the clone has changed so far.
remote=origin
if git remote get-url upstream >/dev/null 2>&1; then remote=upstream; fi
base=refs/remotes/$remote/main
fetched=true
git fetch -q "$remote" "+refs/heads/main:$base" || fetched=false

new=false
if [ "$current" = "$id" ]; then
  tip=HEAD
elif git show-ref --verify --quiet "refs/heads/$id"; then
  tip=refs/heads/$id
else
  new=true
  tip=$base
fi
if ! $fetched; then
  if $new || ! git cat-file -e "$tip:challenges/$slug" 2>/dev/null; then die "could not fetch main from $remote (see above)"; fi
  warn "could not fetch main from $remote (see above): going on with your branch $id as it is"
fi
if ! git cat-file -e "$tip:challenges/$slug" 2>/dev/null; then
  if ! $new && git cat-file -e "$base:challenges/$slug" 2>/dev/null; then
    die "$slug is on $remote/main but not on your branch $id: update your clone (on $id, git pull --ff-only $remote main), or start a new branch: scripts/join.sh $slug <new-name>"
  fi
  die "no challenge '$slug' in challenges/ on $remote/main" 5
fi
# Upstream main says whether it is closed; the branch may be older.
toml=$(git show "$base:challenges/$slug/challenge.toml" 2>/dev/null || git show "$tip:challenges/$slug/challenge.toml" 2>/dev/null || true)
if grep -Eq "^status *= *[\"']closed[\"']" <<<"$toml"; then
  warn "$slug is closed: you can still work on it, but a submission is refused"
fi

# held: the first submission the branch adds to upstream main, or the one there under its own id.
held=$(git diff --name-only --no-renames --diff-filter=A "$base...$tip" -- 'challenges/*/submissions/*.patch' 2>/dev/null || true)
if [ -z "$held" ]; then
  held=$(git ls-tree -r --name-only "$tip" -- challenges | sed -n "\\|/submissions/$id\\.patch\$|p")
fi
if [ -n "$held" ]; then
  held="branch $id already holds a committed submission, ${held%%$'\n'*}, and takes no other"
  $short_given || die "$held: start a new branch with scripts/join.sh $slug <new-name> (work/$slug/ is kept)"
  warn "$held: submit your next one with cb submit $slug --id $login-<new-name>"
fi

# 4. The branch.
if $stay; then
  say "branch: staying on your branch $id (give a short name to start a new one)"
elif [ "$current" = "$id" ]; then
  say "branch: $id (already on it)"
elif $new; then
  git switch -q --no-track -c "$id" "$base" ||
    die "could not create branch $id from $remote/main (commit or stash your changes to tracked files first)"
  say "branch: $id (new, from $remote/main)"
else
  git switch -q "$id" || die "could not switch to $id (commit or stash your changes to tracked files first)"
  say "branch: $id"
fi

# 5. cb, after the switch: cb.pin and get-cb.sh are the branch's own.
if [ -n "${CB_BIN:-}" ]; then
  cb=$(CDPATH='' cd -- "$(dirname -- "$CB_BIN")" && pwd)/$(basename -- "$CB_BIN")
  pinned="cb $(sed -n 's/^version=//p' cb.pin)"
  got=$("$cb" --version 2>&1 || true)
  if [ "$got" != "$pinned" ]; then
    warn "CB_BIN=$CB_BIN is '${got%%$'\n'*}', but this branch's cb.pin names '$pinned'"
  fi
else
  cb=$(bash scripts/get-cb.sh) || die "could not get cb (see above); you are on branch $id: run join.sh again"
fi
say "cb: $cb"

# 6. .cb/env, in single quotes so any path survives `source` in bash or zsh.
cb_dir=$(dirname -- "$cb")
quoted=$(printf '%s' "$cb_dir" | sed "s/'/'\\\\''/g")
mkdir -p .cb
{
  printf '# Written by scripts/join.sh. "source .cb/env" puts cb on PATH.\n'
  printf "export PATH='%s':\"\$PATH\"\n" "$quoted"
} >.cb/env

# 7. work/<slug>/, only if there is none.
if [ -e "work/$slug" ]; then
  say "keeping your work/$slug/"
  if [ ! -f "work/$slug.from" ]; then
    warn "work/$slug.from is missing, and cb score and cb submit need it: write \`baseline\` (or the id your work started from) into work/$slug.from"
  fi
else
  "$cb" work "$slug" || die "cb work $slug failed (see above)"
fi

# 8. Next steps. cb refuses to score an unchanged starting program ("no changes"), so the check
# of a fresh set-up is the record's own patch, or the baseline if there is no record yet.
check=--baseline
record=$(git show "$base:challenges/$slug/results.jsonl" 2>/dev/null | grep '"status":"promoted"' | tail -n 1 |
  sed -n 's/.*"submission":"\([^"]*\)".*/\1/p') || record=''
if [[ $record =~ $re_id ]] && [ -f "challenges/$slug/submissions/$record.patch" ]; then check="--id $record"; fi
cat <<EOF

in a new shell, first: source .cb/env
to check your set-up before you edit: cb score $slug $check
next: edit work/$slug/, then cb score $slug
when it's good: cb submit $slug --summary "what you changed"
another attempt later: cb submit $slug --id $login-<new-name> …
EOF
