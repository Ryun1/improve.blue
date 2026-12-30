#!/usr/bin/env python3
"""Checks what is in the library: no object left from an older build, no function twice.

    python3 -I check_archive.py AR NM ARCH LIBRARY OBJECT...

The members of LIBRARY must be the files OBJECT..., each once, byte for byte, and nothing else. Each
entry point must be defined exactly once, no other global symbol more than once, and the test hook not
at all. AR and NM may have arguments.
"""
import collections
import os
import shlex
import subprocess
import sys

ar, nm, arch, library, *objects = sys.argv[1:]
bad = []


def run(tool, *args):
    return subprocess.run([*shlex.split(tool), *args], check=True, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL).stdout


# macOS lists the archive's symbol table, __.SYMDEF, as a member.
members = [m for m in run(ar, "t", library).decode().splitlines() if not m.startswith("__.SYMDEF")]
have = collections.Counter(members)
want = collections.Counter(os.path.basename(o) for o in objects)
for name in sorted((have - want).keys()):
    bad.append(f"{name}: in the archive, but not one of its objects (or there twice)")
for name in sorted((want - have).keys()):
    bad.append(f"{name}: not in the archive")
for path in objects:
    name = os.path.basename(path)
    # macOS pads a member with newlines to a multiple of eight bytes.
    if have[name] == 1:
        with open(path, "rb") as f:
            if run(ar, "p", library, name).rstrip(b"\n") != f.read().rstrip(b"\n"):
                bad.append(f"{name}: not the object that was built")

entries = ["pq_mldsa44_verify", "pq_mldsa44_verify_path", "pq_mldsa44_chosen_path",
           "pqv_mldsa44_verify_any", "mldsa44_verify"]
if arch in ("x86_64", "aarch64"):
    entries += [f"pqv_mldsa44_verify_any_{arch}", f"mldsa44_verify_{arch}"]
defined = collections.Counter()
for line in run(nm, "-g", library).decode().splitlines():
    field = line.split()
    # "address type name"; an undefined symbol has no address. C is a common symbol, which the
    # linker merges (ASan has one in each object on macOS).
    if len(field) == 3 and field[1] not in "UwC":
        # Mach-O puts an underscore before each C name.
        defined[field[2][1:] if sys.platform == "darwin" else field[2]] += 1
for name in entries:
    if defined[name] != 1:
        bad.append(f"{name}: defined {defined[name]} times, not once")
for name, times in sorted(defined.items()):
    if name not in entries and times != 1:
        bad.append(f"{name}: defined {times} times")
    if name.startswith("pq_mldsa44_test_"):
        bad.append(f"{name}: the test hook is in the library")

for line in bad:
    print(f"FAIL {library}: {line}")
if bad:
    sys.exit(1)
print(f"ok {library}: {len(objects)} objects, the ones just built; {len(entries)} entry points, each once")
