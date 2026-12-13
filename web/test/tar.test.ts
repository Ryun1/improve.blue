import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tarGz, type TarEntry } from "../src/tar.ts";

const deep = `${"d".repeat(48)}/${"e".repeat(48)}/${"f".repeat(48)}/file.txt`;
const entries = (): TarEntry[] => [
  { path: "README.md", data: new TextEncoder().encode("hello\n"), mode: 0o644 },
  { path: "run.sh", data: new TextEncoder().encode("#!/bin/sh\n"), mode: 0o755 },
  { path: deep, data: Uint8Array.from({ length: 1000 }, (_, i) => i % 251), mode: 0o644 },
];

test("round_trips_through_system_tar", () => {
  assert.equal(deep.length > 100 && deep.length < 255, true);
  const dir = mkdtempSync(join(tmpdir(), "tar-test-"));
  try {
    const gz = tarGz(entries(), 1700000000);
    const r = spawnSync("tar", ["-xzf", "-", "-C", dir], { input: gz });
    assert.equal(r.status, 0, String(r.stderr));
    for (const e of entries()) {
      const p = join(dir, e.path);
      assert.deepEqual(new Uint8Array(readFileSync(p)), e.data);
      assert.equal((statSync(p).mode & 0o111) !== 0, e.mode === 0o755, e.path);
      assert.equal(Math.floor(statSync(p).mtimeMs / 1000), 1700000000);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("is_byte_identical_for_the_same_input_in_any_order", () => {
  const a = tarGz(entries(), 1700000000);
  const b = tarGz(entries().reverse(), 1700000000);
  assert.deepEqual(a, b);
  assert.equal(a[9], 255);
  assert.deepEqual([...a.slice(4, 8)], [0, 0, 0, 0]);
});

test("refuses_paths_it_cannot_hold", () => {
  const d = new Uint8Array(1);
  for (const path of ["a/../b", "/abs", "é.c", "x".repeat(300), "a".repeat(120)]) {
    assert.throws(() => tarGz([{ path, data: d, mode: 0o644 }], 0), /^Error: tar: /, path);
  }
  assert.throws(() => tarGz([{ path: "a", data: d, mode: 0o644 }, { path: "a", data: d, mode: 0o644 }], 0), /^Error: tar: a: duplicate/);
});
