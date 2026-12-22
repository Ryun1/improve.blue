#!/usr/bin/env bash
# Compares the UPLC challenges' vendored judges: every file that scripts/ci/kit-drift.txt says they
# share is identical in all of them, or differs exactly as that list says (its header has the
# format). CI's lint job runs it (scripts/test/kit-drift.test.sh, its test, starts with
# this repository); it takes about a second.
#
#   scripts/ci/check-kit-drift.sh [ROOT]
#
# ROOT is the repository to check (default: this one). Reads the working tree: tracked files and
# new ones that git does not ignore. Prints every problem, then exits 1; 0 when there is none.
set -euo pipefail
here=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/ci/lib.sh
. "$here/lib.sh"
[ "$#" -le 1 ] || {
  echo "usage: scripts/ci/check-kit-drift.sh [ROOT]" >&2
  exit 2
}
cd "${1:-$here/../..}"
list=scripts/ci/kit-drift.txt
[ -f "$list" ] || die "$list is missing"

RE_PATH='^[A-Za-z0-9_][A-Za-z0-9_.-]*(/[A-Za-z0-9_][A-Za-z0-9_.-]*)*$'
T=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/kit-drift.XXXXXX")
trap 'rm -rf "$T"' EXIT
bad=0
problem() {
  printf 'check-kit-drift.sh: %s\n' "$*" >&2
  bad=1
}

# The list, into arrays (parallel ones: bash 3.2 has no maps).
slugs=()
compare=()
own=()
ignore_file=()
ignore_re=()
: >"$T/differs"
n=0
while IFS= read -r line || [ -n "$line" ]; do
  n=$((n + 1))
  case $line in '' | '#'*) continue ;; esac
  at="$list line $n"
  reason=''
  rule=$line
  case $line in *' :'*)
    rule=${line%%' :'*}
    reason=${line#*' :'}
    ;;
  esac
  read -ra f <<<"$rule"
  case ${f[0]} in
    own | ignore | differs) [ -n "${reason// /}" ] || die "$at: no reason (\"... : REASON\")" ;;
  esac
  case ${f[0]}:${#f[@]} in
    challenges:*)
      [ "${#slugs[@]}" = 0 ] && [ "${#f[@]}" -ge 3 ] || die "$at: one \`challenges\` line, with two slugs or more"
      slugs=("${f[@]:1}")
      for s in "${slugs[@]}"; do valid "$s" "$RE_SLUG" || die "$at: not a slug"; done
      ;;
    compare:2 | own:2)
      valid "${f[1]%/}" "$RE_PATH" || die "$at: not a path"
      if [ "${f[0]}" = compare ]; then compare+=("${f[1]}"); else own+=("${f[1]}"); fi
      ;;
    ignore:3)
      valid "${f[1]}" "$RE_PATH" || die "$at: not a path"
      ignore_file+=("${f[1]}")
      ignore_re+=("${f[2]}")
      ;;
    differs:*)
      [ "${#f[@]}" -ge 4 ] || die "$at: differs FILE[,FILE...] GROUP GROUP... : REASON"
      IFS=, read -ra files <<<"${f[1]}"
      for file in "${files[@]}"; do
        valid "$file" "$RE_PATH" || die "$at: not a path"
        printf '%s %s\n' "$file" "${f[*]:2}" >>"$T/differs"
      done
      ;;
    *) die "$at: unknown or malformed line" ;;
  esac
done <"$list"
[ "${#slugs[@]}" -gt 0 ] && [ "${#compare[@]}" -gt 0 ] || die "$list: no \`challenges\` or no \`compare\` line"

# The challenges with a UPLC kit are exactly the ones named.
for d in challenges/*/judge/kit/; do
  [ -d "$d" ] || continue
  s=${d#challenges/}
  s=${s%%/*}
  valid "$s" "$RE_SLUG" || die "challenges/: a directory name is not a valid slug"
  [[ " ${slugs[*]} " == *" $s "* ]] || problem "$s has a judge/kit/ but is not on $list's \`challenges\` line"
done
for s in "${slugs[@]}"; do
  [ -d "challenges/$s/judge/kit" ] || problem "$s is on $list's \`challenges\` line but has no judge/kit/"
done

# Every compared file: "<file> <slug> <x or -> <path to hash>", one line for each copy that is there.
# A file with an `ignore` line is hashed without those lines.
: >"$T/files"
for s in "${slugs[@]}"; do
  git ls-files --cached --others --exclude-standard -- "${compare[@]/#/challenges/$s/}" | LC_ALL=C sort -u >"$T/ls"
  while IFS= read -r p; do
    file=${p#"challenges/$s/"}
    valid "$file" "$RE_PATH" || die "$s: a file name git had to quote, or that starts with a dot or a dash"
    if [ -L "$p" ]; then
      problem "$p: not a regular file"
      continue
    fi
    [ -f "$p" ] || continue
    x=-
    [ ! -x "$p" ] || x=x
    for i in ${ignore_file[@]+"${!ignore_file[@]}"}; do
      [ "$file" = "${ignore_file[$i]}" ] || continue
      grep -Eq -- "${ignore_re[$i]}" "$p" ||
        problem "$file: the \`ignore\` line's pattern matches nothing in $s"
      grep -Ev -- "${ignore_re[$i]}" "$p" >"$T/ignored.$i.$s" || true
      p=$T/ignored.$i.$s
    done
    printf '%s %s %s %s\n' "$file" "$s" "$x" "$p" >>"$T/files"
  done <"$T/ls"
done
cut -d ' ' -f 4- "$T/files" | git hash-object --no-filters --stdin-paths >"$T/hashes"
paste -d ' ' "$T/hashes" "$T/files" | cut -d ' ' -f 1-4 >"$T/table"

# Each file's groups as they are, against its groups as listed (none listed: all one group).
awk -v slugs="${slugs[*]}" -v compare="${compare[*]}" -v own="${own[*]-}" -v list="$list" '
  # Whether file is path, or under it when path is a directory (a trailing /).
  function under(file, path) { return file == path || (path ~ /\/$/ && index(file, path) == 1) }
  function is_own(file,   i) {
    for (i = 1; i <= nown; i++) if (under(file, o[i])) return i
    return 0
  }
  # The groups of a file, in the order of the challenges line: "a,b c,d"; the challenges that do not
  # have it are one group, "absent:a,b".
  function groups(file,   i, j, k, seen, name, out, m) {
    m = 0
    for (i = 1; i <= n; i++) {
      k = (file, s[i]) in hash ? hash[file, s[i]] : "absent"
      if (!(k in seen)) { seen[k] = ++m; name[m] = (k == "absent" ? "absent:" : "") s[i] }
      else name[seen[k]] = name[seen[k]] "," s[i]
    }
    out = name[1]
    for (j = 2; j <= m; j++) out = out " " name[j]
    return out
  }
  BEGIN { n = split(slugs, s, " "); nown = split(own, o, " "); ncmp = split(compare, c, " ") }
  FILENAME == ARGV[1] {
    file = $1
    if (file in listed) { print file ": listed as different twice"; next }
    $1 = ""; sub(/^ /, "")
    listed[file] = $0
    # In the order of the challenges line, and every challenge once.
    delete at; delete gone
    for (g = 1; g <= NF; g++) {
      gone[g] = sub(/^absent:/, "", $g)
      m = split($g, member, ",")
      for (i = 1; i <= m; i++) { if (member[i] in at) again[file] = member[i]; at[member[i]] = g }
    }
    out = ""; delete done
    for (i = 1; i <= n; i++) {
      if (!(s[i] in at)) { print file ": the `differs` line does not name " s[i]; wrong[file] = 1; continue }
      if (at[s[i]] in done) continue
      done[at[s[i]]] = 1
      g = (gone[at[s[i]]] ? "absent:" : "") s[i]
      for (j = i + 1; j <= n; j++) if ((s[j] in at) && at[s[j]] == at[s[i]]) g = g "," s[j]
      out = out (out == "" ? "" : " ") g
    }
    for (x in at) if (index(" " slugs " ", " " x " ") == 0) { print file ": the `differs` line names " x ", which is not a challenge of the list"; wrong[file] = 1 }
    if (file in again) { print file ": the `differs` line names " again[file] " twice"; wrong[file] = 1 }
    order[file] = out
    next
  }
  { hash[$2, $3] = $1 " " $4; if (!($2 in there)) { there[$2] = 1; names[++nf] = $2 } }
  END {
    whole = slugs; gsub(/ /, ",", whole)
    for (k = 1; k <= nf; k++) {
      file = names[k]
      for (i = 1; i <= ncmp; i++) if (under(file, c[i])) found[i] = 1
      is = groups(file)
      if (i = is_own(file)) {
        used[i] = 1
        if (is != whole) differs_own[i] = 1
        if (file in listed) print file ": on both an `own` and a `differs` line"
        continue
      }
      if (file in wrong) continue
      if (file in listed) {
        if (is == whole) print file ": listed as different, but it is the same in every challenge; delete it from " list
        else if (is != order[file]) print file ": listed as " order[file] " but it is " is " (identical within a group)"
      } else if (is != whole) print file ": differs between the challenges, and " list " does not say so: " is " (identical within a group)"
    }
    for (file in listed) if (!(file in there)) print file ": listed as different, but no challenge has it under a `compare` line"
    for (i = 1; i <= ncmp; i++) if (!(i in found)) print c[i] ": a `compare` line that finds no file"
    for (i = 1; i <= nown; i++) {
      if (!(i in used)) print o[i] ": an `own` line that finds no file"
      else if (!(i in differs_own)) print o[i] ": an `own` line, but it is the same in every challenge; delete the line"
    }
  }
' "$T/differs" "$T/table" | LC_ALL=C sort >"$T/problems"
while IFS= read -r line; do problem "$line"; done <"$T/problems"

for i in ${ignore_file[@]+"${!ignore_file[@]}"}; do
  grep -q "^${ignore_file[$i]//./\\.} " "$T/files" || problem "${ignore_file[$i]}: an \`ignore\` line for a file that is not compared"
done

[ "$bad" = 0 ] || die "the UPLC challenges' judges differ in a way $list does not say (or say it differently); its header says how to record a difference"
echo "check-kit-drift.sh: $(cut -d ' ' -f 1 "$T/files" | sort -u | wc -l | tr -d ' ') files compared across ${#slugs[@]} challenges"
