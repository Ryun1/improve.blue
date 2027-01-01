#!/usr/bin/env bash
# Tests for scripts/join.sh. No network: a temporary clone (of a local "fork", with a local
# "upstream" added later) holds copies of join.sh and get-cb.sh, and its cb.pin names a fake cb
# "released" over file://. The fake cb, gh and rustup log their argv.
set -euo pipefail

HERE=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
REPO=$(CDPATH='' cd -- "$HERE/../.." && pwd)
JOIN="$REPO/scripts/join.sh"

BASE=$(mktemp -d "${TMPDIR:-/tmp}/join-test.XXXXXX")
trap 'rm -rf "$BASE"' EXIT
BASE=$(CDPATH='' cd -- "$BASE" && pwd -P)
LOG="$BASE/argv.log"
FAKE="$BASE/fake"
SRV="$BASE/srv"
mkdir -p "$FAKE" "$SRV"
: >"$LOG"

# Test repositories get an identity and no signing; the user's own git config is never read.
export GIT_CONFIG_NOSYSTEM=1
export GIT_CONFIG_GLOBAL=$BASE/gitconfig
printf '[user]\n\tname = tester\n\temail = tester@example.invalid\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n' >"$GIT_CONFIG_GLOBAL"

FAILS=0
ok() { printf 'ok %s\n' "$1"; }
fail() {
  printf 'FAIL %s: %s\n' "$1" "$2"
  FAILS=$((FAILS + 1))
}

# The fake cb, served as the pinned release. `cb work <slug>` makes work/<slug>/ and
# work/<slug>.from as the real one does.
cat >"$SRV/cb" <<EOF
#!/bin/sh
if [ "\$1" = --version ]; then echo 'cb 9.9.9'; exit 0; fi
echo "cb \$*" >>'$LOG'
if [ "\$1" = work ]; then
  mkdir -p "work/\$2" && echo baseline >"work/\$2/program.flat.hex" && echo baseline >"work/\$2.from"
fi
EOF
cp "$SRV/cb" "$SRV/cb-x86_64-unknown-linux-gnu"
cp "$SRV/cb" "$SRV/cb-aarch64-apple-darwin"
h=$(shasum -a 256 <"$SRV/cb")
h=${h%% *}

cat >"$FAKE/gh" <<EOF
#!/bin/sh
echo "gh \$*" >>'$LOG'
case "\$1 \$2" in
  'auth status') exit 0 ;;
  'api user') echo Alice ;;
  *) exit 1 ;;
esac
EOF
cat >"$FAKE/rustup" <<EOF
#!/bin/sh
echo "rustup \$*" >>'$LOG'
EOF
chmod 755 "$FAKE/gh" "$FAKE/rustup"

# The fork (origin): join.sh, get-cb.sh, a cb.pin for the fake cb, one challenge.
FORK="$BASE/fork"
mkdir -p "$FORK/scripts" "$FORK/challenges/aiken-lms"
cp "$JOIN" "$REPO/scripts/get-cb.sh" "$FORK/scripts/" 2>/dev/null || true
printf 'version=9.9.9\nx86_64-unknown-linux-gnu=%s\naarch64-apple-darwin=%s\n' "$h" "$h" >"$FORK/cb.pin"
echo '# aiken-lms' >"$FORK/challenges/aiken-lms/README.md"
printf '.cb/\nwork/\n' >"$FORK/.gitignore"
git -C "$FORK" init -q
git -C "$FORK" add -A
git -C "$FORK" commit -q -m init
CLONE="$BASE/clone"
git clone -q "$FORK" "$CLONE"

export CB_URL_BASE="file://$SRV"
export CB_UNAME_S=Linux CB_UNAME_M=x86_64 CB_GLIBC=2.39
unset CB_BIN CB_LOGIN

branch() { git -C "$CLONE" rev-parse --abbrev-ref HEAD; }
rev() { git -C "$CLONE" rev-parse "$1"; }

# run <out-file> <args...>: join.sh in the clone with the fakes first on PATH; sets RC.
run() {
  local out=$1
  shift
  RC=0
  (cd "$CLONE" && PATH="$FAKE:$PATH" bash scripts/join.sh "$@") >"$out" 2>&1 || RC=$?
}

# state: HEAD's name and commit, .cb/env, and every file under work/ with its contents.
state() {
  branch
  rev HEAD
  cat "$CLONE/.cb/env" 2>/dev/null || echo 'no .cb/env'
  if [ -d "$CLONE/work" ]; then
    (cd "$CLONE" && find work -type f | LC_ALL=C sort | while IFS= read -r f; do printf '%s: %s\n' "$f" "$(cat "$f")"; done)
  fi
}

# 1. The first run: branch alice-x from origin/main, cb work, .cb/env, the closing lines.
run "$BASE/out1" aiken-lms x
if [ "$RC" = 0 ] && [ "$(branch)" = alice-x ]; then ok "first run: on branch alice-x"; else
  fail "first run" "rc=$RC branch=$(branch): $(cat "$BASE/out1")"
fi
if [ "$(rev alice-x)" = "$(rev refs/remotes/origin/main)" ]; then ok "first run: alice-x starts at origin/main"; else
  fail "first run: base" "alice-x is not origin/main"
fi
if [ "$(grep -c '^cb work aiken-lms$' "$LOG")" = 1 ]; then ok "first run: cb work aiken-lms"; else
  fail "first run: cb work" "$(cat "$LOG")"
fi
if grep -q '^gh auth status --hostname github.com$' "$LOG"; then ok "gh auth status --hostname github.com"; else
  fail "gh auth status" "$(cat "$LOG")"
fi
if [ -f "$CLONE/work/aiken-lms/program.flat.hex" ] && [ -f "$CLONE/work/aiken-lms.from" ]; then
  ok "first run: work/aiken-lms/ and work/aiken-lms.from made"
else
  fail "first run: work" "no work/aiken-lms/program.flat.hex or work/aiken-lms.from"
fi
want=$(printf '%s\n' \
  'next: edit work/aiken-lms/, then cb score aiken-lms' \
  'when it'\''s good: cb submit aiken-lms --summary "what you changed"' \
  'another attempt later: cb submit aiken-lms --id alice-<new-name> …')
if [ "$(tail -n 3 "$BASE/out1")" = "$want" ]; then ok "first run: the closing lines"; else
  fail "first run: closing lines" "$(tail -n 3 "$BASE/out1")"
fi
# No record yet: the set-up check scores the baseline.
if grep -qxF 'to check your set-up before you edit: cb score aiken-lms --baseline' "$BASE/out1"; then ok "first run: the set-up check is the baseline"; else
  fail "first run: set-up check" "$(cat "$BASE/out1")"
fi
# .cb/env puts the cb get-cb.sh fetched first on PATH.
got=$(cd "$CLONE" && env -i HOME="$BASE" PATH=/usr/bin:/bin bash -c '. .cb/env && command -v cb') || true
if [ "$got" = "$CLONE/.cb/bin/cb" ]; then ok ".cb/env: cb on PATH"; else fail ".cb/env" "got '$got': $(cat "$CLONE/.cb/env" 2>/dev/null)"; fi
if ! grep -q 'rustup' "$BASE/out1"; then ok "rustup present: no warning"; else
  fail "rustup" "warned with rustup on PATH: $(cat "$BASE/out1")"
fi

# 2. A second run keeps work/ and does not run cb work again.
echo mine >"$CLONE/work/aiken-lms/marker"
run "$BASE/out2" aiken-lms x
if [ "$RC" = 0 ] && [ "$(cat "$CLONE/work/aiken-lms/marker" 2>/dev/null)" = mine ]; then ok "second run: marker kept"; else
  fail "second run" "rc=$RC: $(cat "$BASE/out2")"
fi
if [ "$(grep -c '^cb work' "$LOG")" = 1 ]; then ok "second run: no second cb work"; else fail "second run: cb work" "$(cat "$LOG")"; fi
if grep -q 'keeping your work/aiken-lms/' "$BASE/out2" && ! grep -q 'warning' "$BASE/out2"; then
  ok "second run: says it keeps work/, no warning"
else
  fail "second run: message" "$(cat "$BASE/out2")"
fi
if [ "$(branch)" = alice-x ]; then ok "second run: still on alice-x"; else fail "second run: branch" "$(branch)"; fi

# 3. Yesterday's submission is committed on alice-x; upstream has moved on. A new short name
# starts from upstream/main, not from alice-x.
echo sub >"$CLONE/submission.patch"
git -C "$CLONE" add submission.patch
git -C "$CLONE" commit -q -m 'aiken-lms: alice-x'
UP="$BASE/upstream"
git clone -q "$FORK" "$UP"
echo newer >"$UP/NEWS"
git -C "$UP" add NEWS
git -C "$UP" commit -q -m newer
git -C "$CLONE" remote add upstream "$UP"
run "$BASE/out3" aiken-lms y
if [ "$RC" = 0 ] && [ "$(branch)" = alice-y ] &&
  [ "$(rev alice-y)" = "$(git -C "$UP" rev-parse main)" ] && [ "$(rev alice-y)" = "$(rev refs/remotes/upstream/main)" ]; then
  ok "new name from a submission branch: alice-y starts at upstream/main"
else
  fail "new name: base" "rc=$RC branch=$(branch): $(cat "$BASE/out3")"
fi
if [ -z "$(git -C "$CLONE" config branch.alice-y.merge || true)" ]; then ok "new branch tracks nothing"; else
  fail "new branch tracking" "$(git -C "$CLONE" config branch.alice-y.merge)"
fi

# 4. No short name on a <login>-... branch: stay on it.
run "$BASE/out4" aiken-lms
if [ "$RC" = 0 ] && [ "$(branch)" = alice-y ] && grep -q 'staying on your branch alice-y' "$BASE/out4" &&
  ! git -C "$CLONE" show-ref --verify --quiet "refs/heads/alice-try-$(date +%Y%m%d)"; then
  ok "no name on alice-y: stays"
else
  fail "no name: stay" "rc=$RC branch=$(branch): $(cat "$BASE/out4")"
fi

# 5. work/<slug>/ without work/<slug>.from: a warning with the restore hint.
mv "$CLONE/work/aiken-lms.from" "$BASE/from.saved"
run "$BASE/out5" aiken-lms y
if [ "$RC" = 0 ] && grep -q 'warning: work/aiken-lms.from is missing' "$BASE/out5" &&
  grep -qF 'write `baseline` (or the id your work started from) into work/aiken-lms.from' "$BASE/out5"; then
  ok "missing .from: warning with the restore hint"
else
  fail "missing .from" "rc=$RC: $(cat "$BASE/out5")"
fi
mv "$BASE/from.saved" "$CLONE/work/aiken-lms.from"

# 6. CB_LOGIN overrides gh's login; the default short name is try-<YYYYMMDD> (from main, which
# does not start with bob-).
git -C "$CLONE" switch -q main
CB_LOGIN=Bob run "$BASE/out6" aiken-lms
want_branch="bob-try-$(date +%Y%m%d)"
if [ "$RC" = 0 ] && [ "$(branch)" = "$want_branch" ]; then ok "CB_LOGIN and dated default: $want_branch"; else
  fail "CB_LOGIN" "rc=$RC branch=$(branch): $(cat "$BASE/out6")"
fi

# 7. Refusals: the exit code and message, and nothing changed (HEAD, .cb/env, work/).
# refused <name> <code> <message> <command...>
refused() {
  local name=$1 code=$2 msg=$3 before after
  shift 3
  before=$(state)
  RC=0
  (cd "$CLONE" && "$@") >"$BASE/outr" 2>&1 || RC=$?
  after=$(state)
  if [ "$RC" = "$code" ] && grep -qF -- "$msg" "$BASE/outr" && [ "$after" = "$before" ]; then
    ok "refused: $name"
  else
    fail "refused: $name" "rc=$RC (want $code), state changed: $([ "$after" = "$before" ] && echo no || echo yes): $(cat "$BASE/outr")"
  fi
}
P="$FAKE:$PATH"
long=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa # 60
refused "no slug" 5 'usage: scripts/join.sh <slug> [short-name]' env PATH="$P" bash scripts/join.sh
refused "three args" 5 'usage: scripts/join.sh' env PATH="$P" bash scripts/join.sh aiken-lms a b
refused "unknown slug" 5 "no challenge 'no-such-challenge'" env PATH="$P" bash scripts/join.sh no-such-challenge x
refused "../aiken-lms" 5 "no challenge '../aiken-lms'" env PATH="$P" bash scripts/join.sh ../aiken-lms x
refused "Bad_Name" 5 "short name 'Bad_Name'" env PATH="$P" bash scripts/join.sh aiken-lms Bad_Name
refused "-x" 5 "short name '-x'" env PATH="$P" bash scripts/join.sh aiken-lms -x
refused "too long" 5 "branch name 'alice-$long' is too long" env PATH="$P" bash scripts/join.sh aiken-lms "$long"

# A missing gh, and a missing rustup: a PATH of links to the tools join.sh needs (with CB_BIN,
# so get-cb.sh is not run), without gh or rustup.
NOGH="$BASE/nogh"
mkdir -p "$NOGH"
for t in git bash sh dirname basename tr date sed cat mkdir; do
  p=$(command -v "$t") && ln -s "$p" "$NOGH/$t"
done
refused "missing gh" 1 'install the GitHub CLI' env PATH="$NOGH" "$NOGH/bash" scripts/join.sh aiken-lms w

mkdir -p "$BASE/fake2"
printf '#!/bin/sh\nexit 1\n' >"$BASE/fake2/gh"
chmod 755 "$BASE/fake2/gh"
cp "$FAKE/rustup" "$BASE/fake2/"
refused "gh signed out" 1 'gh auth login' env PATH="$BASE/fake2:$PATH" bash scripts/join.sh aiken-lms w

cp "$SRV/cb" "$BASE/cb-bin" && chmod 755 "$BASE/cb-bin"
NORUST="$BASE/norust"
mkdir -p "$NORUST"
cp -R "$NOGH/." "$NORUST/" && cp "$FAKE/gh" "$NORUST/gh"
git -C "$CLONE" switch -q main
rm -rf "$CLONE/work"
RC=0
(cd "$CLONE" && CB_BIN="$BASE/cb-bin" PATH="$NORUST" "$NORUST/bash" scripts/join.sh aiken-lms z) >"$BASE/out7" 2>&1 || RC=$?
if [ "$RC" = 0 ] && grep -q 'warning: rustup is missing' "$BASE/out7" &&
  [ "$(branch)" = alice-z ] && [ -d "$CLONE/work/aiken-lms" ]; then
  ok "missing rustup: a warning only; CB_BIN used"
else
  fail "missing rustup" "rc=$RC: $(cat "$BASE/out7")"
fi

# A challenge whose judge is Haskell needs no Rust: no warning.
mkdir -p "$CLONE/challenges/aiken-lms/judge/haskell"
RC=0
(cd "$CLONE" && CB_BIN="$BASE/cb-bin" PATH="$NORUST" "$NORUST/bash" scripts/join.sh aiken-lms z) >"$BASE/out7b" 2>&1 || RC=$?
rmdir "$CLONE/challenges/aiken-lms/judge/haskell" "$CLONE/challenges/aiken-lms/judge"
if [ "$RC" = 0 ] && ! grep -q 'rustup' "$BASE/out7b"; then ok "missing rustup, a Haskell judge: no warning"; else
  fail "missing rustup, a Haskell judge" "rc=$RC: $(cat "$BASE/out7b")"
fi

# 8. Coming back. A new clone, joined as alice-old while the pin says 9.9.9; then upstream bumps
# cb to 9.9.10 (served from $SRV2) and adds the challenge falcon.
SRV2="$BASE/srv2"
mkdir -p "$SRV2"
sed 's/cb 9\.9\.9/cb 9.9.10/' "$SRV/cb" >"$SRV2/cb"
cp "$SRV2/cb" "$SRV2/cb-x86_64-unknown-linux-gnu"
cp "$SRV2/cb" "$SRV2/cb-aarch64-apple-darwin"
h2=$(shasum -a 256 <"$SRV2/cb")
h2=${h2%% *}
CLONE="$BASE/back"
git clone -q "$FORK" "$CLONE"
UP="$BASE/upstream2"
git clone -q "$FORK" "$UP"
git -C "$CLONE" remote add upstream "$UP"
run "$BASE/out8" aiken-lms old
if [ "$RC" != 0 ] || [ "$(branch)" != alice-old ]; then fail "coming back: setup" "rc=$RC: $(cat "$BASE/out8")"; fi
git -C "$CLONE" switch -q main
printf 'version=9.9.10\nx86_64-unknown-linux-gnu=%s\naarch64-apple-darwin=%s\n' "$h2" "$h2" >"$UP/cb.pin"
mkdir -p "$UP/challenges/falcon"
echo '# falcon' >"$UP/challenges/falcon/README.md"
git -C "$UP" add -A
git -C "$UP" commit -q -m 'cb 9.9.10; falcon'
cb_now() { "$CLONE/.cb/bin/cb" --version 2>&1 || true; }
# landed <name> <branch> <cb version>: the last run ended on that branch with that cb.
landed() {
  if [ "$RC" = 0 ] && [ "$(branch)" = "$2" ] && [ "$(cb_now)" = "cb $3" ]; then ok "$1"; else
    fail "$1" "rc=$RC branch=$(branch) $(cb_now), want $2 and cb $3: $(cat "$BASE/out8")"
  fi
}

# The new branch's download fails after the switch; the next run repairs the clone.
CB_URL_BASE="file://$BASE/none" run "$BASE/out8" aiken-lms bump
if [ "$RC" = 1 ] && grep -q 'could not get cb' "$BASE/out8"; then ok "failed download: exit 1"; else
  fail "failed download" "rc=$RC: $(cat "$BASE/out8")"
fi
CB_URL_BASE="file://$SRV2" run "$BASE/out8" aiken-lms
landed "failed download: the next run stays on alice-bump and gets its cb" alice-bump 9.9.10

# .cb/bin/cb is the one the branch pins, both ways.
CB_URL_BASE="file://$SRV" run "$BASE/out8" aiken-lms old
landed "back to an old branch: its own cb" alice-old 9.9.9
CB_URL_BASE="file://$SRV2" run "$BASE/out8" aiken-lms bump2
landed "a new branch after a cb bump: the new cb" alice-bump2 9.9.10

# A challenge the clone does not have yet: a new branch gets it; a branch of yours is not changed.
git -C "$CLONE" switch -q main
refused "a branch without the new challenge" 1 'update your clone' env PATH="$P" bash scripts/join.sh falcon old
CB_URL_BASE="file://$SRV2" run "$BASE/out8" falcon f
landed "a new challenge in an old clone" alice-f 9.9.10
if [ -f "$CLONE/work/falcon.from" ]; then ok "a new challenge in an old clone: work/falcon/ made"; else
  fail "a new challenge in an old clone: work" "no work/falcon.from: $(cat "$BASE/out8")"
fi
git -C "$CLONE" switch -q alice-old
refused "staying on a branch without the new challenge" 1 'scripts/join.sh falcon <new-name>' env PATH="$P" bash scripts/join.sh falcon

# A branch that holds a committed submission takes no other one.
export CB_URL_BASE="file://$SRV2"
# submitted <branch> <slug>: commits <slug>'s patch on a new branch from upstream main, as cb submit does.
submitted() {
  git -C "$CLONE" switch -q --no-track -c "$1" upstream/main
  mkdir -p "$CLONE/challenges/$2/submissions"
  echo patch >"$CLONE/challenges/$2/submissions/$1.patch"
  git -C "$CLONE" add challenges
  git -C "$CLONE" commit -q -m "$2: $1"
}
submitted alice-sent aiken-lms
refused "staying on a submitted branch" 1 'scripts/join.sh aiken-lms <new-name>' env PATH="$P" bash scripts/join.sh aiken-lms
refused "staying on a branch submitted to another challenge" 1 'challenges/aiken-lms/submissions/alice-sent.patch' env PATH="$P" bash scripts/join.sh falcon
today="carol-try-$(date +%Y%m%d)"
submitted "$today" aiken-lms
git -C "$CLONE" switch -q main
refused "today's default name, already submitted" 1 "branch $today already holds" env PATH="$P" CB_LOGIN=carol bash scripts/join.sh aiken-lms
run "$BASE/out8" aiken-lms sent
landed "a submitted branch given by name" alice-sent 9.9.10
if grep -q 'warning: branch alice-sent already holds' "$BASE/out8"; then ok "a submitted branch given by name: a warning"; else
  fail "a submitted branch given by name: warning" "$(cat "$BASE/out8")"
fi
# Landed on main and pulled into the branch: the branch adds nothing, but the id is used.
git -C "$UP" pull -q "$CLONE" alice-sent
git -C "$CLONE" fetch -q upstream
refused "staying on a landed branch" 1 'branch alice-sent already holds' env PATH="$P" bash scripts/join.sh aiken-lms
# Someone else's landed patch is no reason to refuse.
run "$BASE/out8" aiken-lms after
landed "a new branch from a main with landed patches" alice-after 9.9.10
run "$BASE/out8" aiken-lms
landed "and staying on it" alice-after 9.9.10

# CB_BIN with another version than the branch's cb.pin.
CB_BIN="$BASE/cb-bin" run "$BASE/out8" aiken-lms
if [ "$RC" = 0 ] && grep 'warning' "$BASE/out8" | grep -F 'cb 9.9.9' | grep -qF 'cb 9.9.10'; then ok "CB_BIN: another version is a warning"; else
  fail "CB_BIN: another version" "rc=$RC: $(cat "$BASE/out8")"
fi
cp "$SRV2/cb" "$BASE/cb-bin2" && chmod 755 "$BASE/cb-bin2"
CB_BIN="$BASE/cb-bin2" run "$BASE/out8" aiken-lms
if [ "$RC" = 0 ] && ! grep -q 'warning' "$BASE/out8"; then ok "CB_BIN: the pinned version, no warning"; else
  fail "CB_BIN: the pinned version" "rc=$RC: $(cat "$BASE/out8")"
fi
refused "CB_BIN: no such file" 1 'is not an executable file' env PATH="$P" CB_BIN="$BASE/nope" bash scripts/join.sh aiken-lms fresh

# Closed on upstream main: a warning, also on a branch from before it closed.
echo 'status = "closed"' >"$UP/challenges/falcon/challenge.toml"
git -C "$UP" add -A
git -C "$UP" commit -q -m 'close falcon'
run "$BASE/out8" falcon f
landed "a closed challenge: goes on" alice-f 9.9.10
if grep -q 'warning: falcon is closed' "$BASE/out8"; then ok "a closed challenge: a warning"; else
  fail "a closed challenge: warning" "$(cat "$BASE/out8")"
fi
run "$BASE/out8" aiken-lms after
landed "an open challenge next to it" alice-after 9.9.10
if ! grep -q 'is closed' "$BASE/out8"; then ok "an open challenge: no such warning"; else
  fail "an open challenge: warning" "$(cat "$BASE/out8")"
fi

# No answer from upstream: a branch of yours is enough, a new one is not.
git -C "$CLONE" remote set-url upstream "$BASE/gone"
run "$BASE/out8" aiken-lms
landed "no upstream: goes on with the branch there is" alice-after 9.9.10
if grep -q 'warning: could not fetch main from upstream' "$BASE/out8"; then ok "no upstream: a warning"; else
  fail "no upstream: warning" "$(cat "$BASE/out8")"
fi
refused "no upstream: a new branch" 1 'could not fetch main from upstream' env PATH="$P" bash scripts/join.sh aiken-lms fresh
refused "no upstream: an unknown slug" 1 'could not fetch main from upstream' env PATH="$P" bash scripts/join.sh no-such-challenge

# A clone git cannot use: git's own words.
mkdir -p "$BASE/plain"
cp -R "$FORK/scripts" "$FORK/challenges" "$FORK/cb.pin" "$BASE/plain/"
echo nonsense >"$BASE/plain/.git"
RC=0
(cd "$BASE/plain" && PATH="$P" bash scripts/join.sh aiken-lms q) >"$BASE/out8" 2>&1 || RC=$?
if [ "$RC" = 1 ] && grep -qF "fatal: invalid gitfile format: $BASE/plain/.git" "$BASE/out8" && grep -qF 'gh repo fork' "$BASE/out8"; then
  ok "not a git clone: git's own error"
else
  fail "not a git clone" "rc=$RC: $(cat "$BASE/out8")"
fi

# 9. The set-up check scores the last promoted patch; an id that is not one, or whose patch is
# gone, is never printed.
RECORDS="$BASE/records"
git clone -q "$FORK" "$RECORDS"
mkdir -p "$RECORDS/challenges/aiken-lms/submissions"
echo p >"$RECORDS/challenges/aiken-lms/submissions/bob-second.patch"
checked() { # checked <what> <results.jsonl text> <dir> <want>
  printf '%s\n' "$2" >"$RECORDS/challenges/aiken-lms/results.jsonl"
  git -C "$RECORDS" add -A
  git -C "$RECORDS" commit -q -m "$1"
  git clone -q "$RECORDS" "$BASE/check-$3"
  (cd "$BASE/check-$3" && CB_BIN="$CLONE/.cb/bin/cb" PATH="$P" bash scripts/join.sh aiken-lms c) >"$BASE/out9" 2>&1 || true
  if grep -qxF "to check your set-up before you edit: cb score aiken-lms $4" "$BASE/out9"; then ok "set-up check: $1"; else
    fail "set-up check: $1" "$(cat "$BASE/out9")"
  fi
}
checked "the last promoted patch" '{"status":"promoted","submission":"amy-first"}
{"status":"promoted","submission":"bob-second"}
{"status":"valid_not_promoted","submission":"cat-third"}' a '--id bob-second'
checked "a record whose patch is gone" '{"status":"promoted","submission":"amy-first"}' b '--baseline'
checked "an id that is not one" '{"status":"promoted","submission":"x; echo hi"}' c '--baseline'

# 10. Static checks.
if bash -n "$JOIN" 2>/dev/null; then ok "bash -n"; else fail "bash -n" "syntax error in $JOIN"; fi
if ! command -v shellcheck >/dev/null 2>&1; then
  fail shellcheck "not on PATH"
elif shellcheck "$JOIN"; then ok shellcheck; else fail shellcheck "$JOIN"; fi
if [ -x "$JOIN" ]; then ok "executable"; else fail "executable" "$JOIN is not executable"; fi

if [ "$FAILS" != 0 ]; then
  echo "join.test.sh: $FAILS failed" >&2
  exit 1
fi
echo 'join.test.sh: all passed'
