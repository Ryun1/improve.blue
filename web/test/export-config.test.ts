import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadExportConfig } from "../src/export-config.ts";

const real = (slug: string): string =>
  readFileSync(new URL(`../../challenges/${slug}/export.toml`, import.meta.url), "utf8");
const bad = (src: string, re: RegExp = /^export\.toml: /): void =>
  assert.throws(() => loadExportConfig(src), (e: Error) => re.test(e.message));

test("missing_file_is_empty", () => {
  assert.deepEqual(loadExportConfig(null), { files: [], notices: [] });
});

test("accepts_the_shipped_files", () => {
  for (const s of ["aiken-lms", "plutus-falcon-512", "plutus-ml-dsa-44", "plutus-slh-dsa", "plutus-v4-cost-redteam"])
    assert.deepEqual(loadExportConfig(real(s)), { files: ["program.flat.hex"], notices: [] });
  for (const s of ["dijkstra-wallet", "mldsa44-verify", "slhdsa128s-verify", "slhdsa-shake128s-verify"])
    assert.deepEqual(loadExportConfig(real(s)), { files: [], notices: ["NOTICE"] });
});

test("refuses_an_html_file", () => {
  bad('files = ["x.html"]');
  bad('files = ["x.svg"]');
  bad('files = ["noext"]');
  bad('files = ["dir/"]');
});

test("refuses_dotdot", () => {
  bad('files = ["../a.txt"]', /\.\./);
  bad('files = ["a/./b.txt"]');
  bad('files = ["/a.txt"]');
  bad('files = ["a//b.txt"]');
  bad('files = ["a\\\\b.txt"]');
  bad('notices = ["../NOTICE"]');
  bad('notices = ["é"]');
  bad('files = [""]');
});

test("refuses_duplicate_basenames", () => {
  bad('files = ["a/x.txt", "b/x.txt"]', /x\.txt/);
});

test("refuses_unknown_keys", () => {
  bad('foo = 1');
  bad('files = "a.txt"');
  bad('files = [1]');
});

test("limits_and_notice_paths", () => {
  bad(`files = [${Array.from({ length: 9 }, (_, i) => `"f${i}.txt"`).join(",")}]`);
  bad(`notices = [${Array.from({ length: 5 }, (_, i) => `"N${i}"`).join(",")}]`);
  assert.deepEqual(loadExportConfig('notices = ["a/NOTICE"]').notices, ["a/NOTICE"]);
});

test("refuses_url_unsafe_and_stemless_names", () => {
  for (const f of ["a?.txt", "a b.txt", "a%2e.txt", "a/.hex", "x.HEX", "x.c.html", "a#b.txt", 'a"b.txt', "a<b>.txt", "a`b.txt", "a'b.txt"])
    bad(`files = [${JSON.stringify(f)}]`);
  bad('notices = ["a b"]');
  bad('notices = ["N%41"]');
  assert.deepEqual(loadExportConfig('files = ["a/b-c_d.1.txt"]').files, ["a/b-c_d.1.txt"]);
});
