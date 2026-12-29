"""build.sh, with a fake cabal in a toolchain made up in a temporary home."""
from __future__ import annotations

import contextlib
import os
import pathlib
import shutil
import signal
import subprocess
import tempfile
import time
import unittest

import fakes

SOURCES = pathlib.Path("plutus-core/src/PlutusCore")

# Like cabal, it runs a child, which has its output (a pipe) and the lock.
CABAL = r"""#!/bin/sh
home=@HOME@
case $1:$(cat "$home/behaviour") in
list-bin:*) echo "$home/built" ;;
build:hangs)
    sleep 60 &
    echo $! >"$home/child"
    echo "[ 42 of 209] Compiling PlutusCore.Value"
    wait
    ;;
build:fails)
    printf 'Value.hs:7:1: error: [GHC-83865]\n    first\n    second\nerror: Cannot continue\n'
    exit 1
    ;;
build:works) echo "Up to date" ;;
esac
"""

# Says what it was asked, and does it.
TIMEOUT = r"""#!/bin/sh
echo "$*" >>@HOME@/timeouts
exec /usr/bin/timeout "$@"
"""


@unittest.skipUnless(
    shutil.which("flock") and pathlib.Path("/usr/bin/timeout").exists(), "no flock or timeout: Linux only"
)
class Build(unittest.TestCase):
    def setUp(self) -> None:
        td = tempfile.TemporaryDirectory()
        self.addCleanup(td.cleanup)
        self.home = pathlib.Path(td.name).resolve()
        self.toolchain = self.home / ".cache" / "cb-plutus-v4-value-builtins"
        self.challenge = self.home / "challenge"
        (self.toolchain / "plutus" / "cand" / "plutus-core" / SOURCES).mkdir(parents=True)
        (self.toolchain / "KEY").write_text("0\n")
        (self.toolchain / "env").write_text(f"export PATH={self.home}/bin:/usr/bin:/bin\n")
        (self.challenge / "candidate" / SOURCES).mkdir(parents=True)
        for name in ("Value.hs", "Arrays.hs"):
            (self.challenge / "candidate" / SOURCES / name).write_text("module M where\n")
        shutil.copy(fakes.CHALLENGE / "build.sh", self.challenge)
        for path, text in (
            ("bin/cabal", CABAL),
            ("bin/timeout", TIMEOUT),
            ("built", "a candidate"),
            ("challenge/.bin/reference", "a reference"),
        ):
            (self.home / path).parent.mkdir(exist_ok=True)
            (self.home / path).write_text(text.replace("@HOME@", str(self.home)))
            (self.home / path).chmod(0o755)

    def start(self, behaviour: str, **env: str) -> subprocess.Popen[str]:
        (self.home / "behaviour").write_text(behaviour)
        (self.home / "tmp").mkdir(exist_ok=True)
        env |= {"HOME": str(self.home), "PATH": os.environ["PATH"], "TMPDIR": str(self.home / "tmp")}
        self.addCleanup(self.kill_what_is_left)
        # In a session of its own, so that no signal here reaches the tests.
        return subprocess.Popen(
            [self.challenge / "build.sh"], env=env, text=True, start_new_session=True,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        )  # fmt: skip

    def finish(self, build: subprocess.Popen[str]) -> subprocess.CompletedProcess[str]:
        with build:
            try:
                # It returns when nothing holds its output any more.
                out, err = build.communicate(timeout=20)
            except subprocess.TimeoutExpired:
                build.kill()
                self.kill_what_is_left()
                raise
        return subprocess.CompletedProcess(build.args, build.returncode, out, err)

    def build(self, behaviour: str, **env: str) -> subprocess.CompletedProcess[str]:
        return self.finish(self.start(behaviour, **env))

    def kill_what_is_left(self) -> None:
        """The fake cabal's process group, if its child is still there."""
        with contextlib.suppress(FileNotFoundError, ProcessLookupError):
            group = os.getpgid(int((self.home / "child").read_text()))
            if group != os.getpgrp():
                os.killpg(group, signal.SIGKILL)

    def assert_all_gone(self) -> None:
        """No cabal, no child of its and no log is left, and the next build can start."""
        self.assertEqual(list((self.home / "tmp").iterdir()), [])
        self.assertFalse((self.challenge / ".bin" / "candidate").exists())
        self.assert_gone(int((self.home / "child").read_text()))
        lock = subprocess.run(["flock", "-n", self.toolchain / "build.lock", "true"], timeout=20)
        self.assertEqual(lock.returncode, 0, "the lock is still held")
        self.assertEqual(self.build("works").returncode, 0)

    def assert_gone(self, pid: int) -> None:
        for _ in range(50):
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                return
            # Killed, and not yet reaped by whoever inherited it.
            if pathlib.Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[0] == "Z":
                return
            time.sleep(0.1)
        self.fail("cabal's child outlived the build")

    def test_a_build_that_works_leaves_the_candidate(self) -> None:
        done = self.build("works")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual((self.challenge / ".bin" / "candidate").read_text(), "a candidate")

    def test_the_compile_alone_has_15_minutes(self) -> None:
        self.build("works")
        asked = (self.home / "timeouts").read_text().splitlines()
        self.assertEqual(len(asked), 1, asked)
        self.assertTrue(asked[0].startswith("-s KILL 15m cabal build "), asked)

    def test_a_compile_over_the_limit_is_stopped_whole(self) -> None:
        done = self.build("hangs", CB_COMPILE_MINUTES="0.02")
        self.assertEqual(done.returncode, 1, done)
        self.assertEqual(done.stderr, "build.sh: the candidate did not compile within 0.02 minutes\n")
        self.assert_all_gone()

    def interrupt(self, send, number: int) -> None:
        build = self.start("hangs")
        child = self.home / "child"
        for _ in range(100):
            if child.exists() and child.read_text().endswith("\n"):
                break
            time.sleep(0.1)
        send(build.pid, number)
        done = self.finish(build)
        self.assertEqual(done.returncode, 128 + number, done)
        self.assertEqual(done.stderr, "")
        self.assert_all_gone()

    def test_ctrl_c_stops_the_compile(self) -> None:
        self.interrupt(os.killpg, signal.SIGINT)  # a terminal signals the whole group

    def test_term_stops_the_compile(self) -> None:
        self.interrupt(os.kill, signal.SIGTERM)

    def test_a_compile_that_fails_says_ghcs_first_error(self) -> None:
        done = self.build("fails")
        self.assertEqual(done.returncode, 1, done)
        self.assertEqual(done.stderr, "Value.hs:7:1: error: [GHC-83865]\n    first\n    second\n")


if __name__ == "__main__":
    unittest.main()
