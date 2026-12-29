#!/usr/bin/env python3
r"""Writes baseline.uplc, the source of ../program.flat.hex.

    python3 generate.py > baseline.uplc

A simple script that keeps a whole transaction busy on one new builtin. It calls multiIndexArray
910 times on an array of 6,000 integers. Each call takes a list of 768 indices, and its result is
the next call's list: the array holds the numbers 0 to 5,999, each once, so every result is a list
of indices too.

The order of the array and the first list look random, and come from SHA-256 of a fixed text, so
every version of Python writes the same file. To get the program from it, with the judge built
(./setup.sh, on Linux), in the challenge's directory:

    judge/bin/uplc convert --if textual --of flat -i baseline/src/baseline.uplc -o program.flat
    (od -An -v -tx1 program.flat | tr -d ' \n' | fold -w 80; echo) > baseline/program.flat.hex
"""
import hashlib
import textwrap

CALLS = 910
LENGTH = 768
ARRAY = 6_000


def number(text: str) -> int:
    return int.from_bytes(hashlib.sha256(text.encode()).digest(), "big")


def wrap(text: str) -> str:
    return "\n".join(textwrap.wrap(text, 100))


def constant(kind: str, values: list[int]) -> str:
    return wrap(f"(con ({kind} integer) [{', '.join(map(str, values))}])")


def main() -> None:
    array = sorted(range(ARRAY), key=lambda i: number(f"array {i}"))
    indices = [number(f"index {i}") % ARRAY for i in range(LENGTH)]
    print(f"""\
-- Written by generate.py: {CALLS} calls of multiIndexArray, each on the last one's result.
(program 1.1.0
[(lam result (con unit ()))
[(lam call
{wrap(' '.join(['[call'] * CALLS))}
{constant('list', indices)}
{wrap(']' * CALLS)})
[(force (builtin multiIndexArray))
{constant('array', array)}]]])""")


if __name__ == "__main__":
    main()
