"""The two pinned binaries in judge/bin (setup.sh puts them there).

    python3 -m unittest judge/tests/test_binaries.py

They run here as verify runs them: with an empty environment.
"""

import os
import subprocess
import sys
import tempfile
import unittest

BIN = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "bin")

VERSION = b"\x01\x01\x00"  # 1.1.0
# Flat's tags: terms in 4 bits, a type's names in 4 bits each after a 1 bit.
LAM, APPLY, CON, BUILTIN = "0010", "0011", "0100", "0111"
UNI_INTEGER, UNI_UNIT, UNI_LIST, UNI_APPLY, UNI_ARRAY = 0, 3, 5, 7, 12


def flat(term_bits):
    """A version 1.1.0 program: the term's bits, then Flat's padding, 0...01."""
    bits = term_bits + "0" * (7 - len(term_bits) % 8) + "1"
    return VERSION + int(bits, 2).to_bytes(len(bits) // 8, "big")


def type_bits(tags):
    return "".join("1" + format(t, "04b") for t in tags) + "0"


UNIT = CON + type_bits([UNI_UNIT])


def nested_list_script(depth):
    """[(lam x (con unit ())) (con (list^depth unit) [])].

    The type's size is 2 * depth + 1, and the ledger admits 32 at most
    (maxHeaderSize), so 15 is the deepest it takes and 16 the first over it.
    """
    constant = CON + type_bits([UNI_APPLY, UNI_LIST] * depth + [UNI_UNIT]) + "0"
    return flat(APPLY + LAM + UNIT + constant)


UNIT_SCRIPT = bytes.fromhex("0101004981")  # (program 1.1.0 (con unit ()))
TYPE_HEADER_AT_LIMIT = nested_list_script(15)
# It evaluates to (con unit ()), and the ledger refuses it: only admit can tell.
TYPE_HEADER_OVER_LIMIT = nested_list_script(16)
# Builtin tags are 7 bits, and 127 names no builtin.
UNKNOWN_BUILTIN = flat(BUILTIN + format(127, "07b"))


@unittest.skipUnless(sys.platform == "linux", "the judge's binaries are built on Linux only")
class Binaries(unittest.TestCase):
    def run_on(self, script, name, *args):
        """Runs judge/bin/<name> with @ in args replaced by a file holding script."""
        with tempfile.NamedTemporaryFile(suffix=".flat") as f:
            f.write(script)
            f.flush()
            argv = [os.path.join(BIN, name)] + [f.name if a == "@" else a for a in args]
            return subprocess.run(argv, env={}, capture_output=True, text=True, timeout=60)

    def assert_refused(self, script, reason):
        r = self.run_on(script, "admit", "@")
        self.assertEqual((r.returncode, r.stderr), (1, ""))
        self.assertRegex(r.stdout, r"\Arefused: [ -~]+\n\Z")
        self.assertIn(reason, r.stdout)

    def assert_unit(self, script):
        r = self.run_on(
            script, "uplc", "evaluate", "--if", "flat", "-i", "@",
            "-S", "G", "-R", "10000000000:16500000", "+RTS", "-V0", "-RTS",
        )
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(r.stdout.splitlines()[0], "(con unit ())")

    def test_the_encoder_agrees_with_the_known_script(self):
        self.assertEqual(flat(UNIT), UNIT_SCRIPT)

    def test_admit_accepts(self):
        for script in (UNIT_SCRIPT, TYPE_HEADER_AT_LIMIT):
            r = self.run_on(script, "admit", "@")
            self.assertEqual((r.returncode, r.stdout, r.stderr), (0, "admitted\n", ""))

    def test_admit_refuses_a_type_header_over_the_limit(self):
        self.assert_refused(TYPE_HEADER_OVER_LIMIT, "exceeds the maximum type header size of 32")

    def test_admit_refuses_an_unknown_builtin(self):
        self.assert_refused(UNKNOWN_BUILTIN, "127")

    def test_admit_refuses_bytes_after_the_program(self):
        self.assert_refused(UNIT_SCRIPT + b"\x01", "")

    def test_admit_refuses_an_empty_file(self):
        self.assert_refused(b"", "")

    def test_other_failures_of_admit_are_exit_2(self):
        for args in ([], ["/nonexistent"], ["/"], ["a", "b"]):
            r = self.run_on(b"", "admit", *args)
            self.assertEqual((r.returncode, r.stdout), (2, ""), args)
            self.assertNotEqual(r.stderr, "")

    def test_uplc_evaluates_in_variant_g_within_the_transaction_budget(self):
        self.assert_unit(UNIT_SCRIPT)

    def test_uplc_does_not_see_the_type_header_limit(self):
        self.assert_unit(TYPE_HEADER_OVER_LIMIT)


if __name__ == "__main__":
    unittest.main()
