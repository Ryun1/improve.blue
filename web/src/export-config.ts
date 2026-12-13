// `challenges/<slug>/export.toml`: which files of a challenge's current record are served raw
// (`<slug>/record/<basename>`) and which notices ship in the record tarball. Served files are
// written by contest submissions and hosted on our origin, so RAW_EXTENSIONS is a security control.

import { parseToml } from "./toml.ts";

export type ExportConfig = { files: string[]; notices: string[] };

export const RAW_EXTENSIONS = [".hex", ".flat", ".c", ".h", ".ak", ".txt"];
const MAX_FILES = 8;
const MAX_NOTICES = 4;

const fail = (msg: string): never => {
  throw new Error(`export.toml: ${msg}`);
};

function checkPath(p: string, what: string, isFile: boolean): void {
  const q = JSON.stringify(p);
  if (p === "") fail(`${what} has an empty path`);
  if (p.includes("\\")) fail(`${what} path ${q} contains a backslash`);
  if (p.startsWith("/")) fail(`${what} path ${q} is not relative`);
  if (isFile && p.endsWith("/")) fail(`${what} path ${q} is a directory`);
  const segs = p.endsWith("/") ? p.slice(0, -1).split("/") : p.split("/");
  for (const s of segs) {
    if (s === "") fail(`${what} path ${q} has an empty segment`);
    if (s === "." || s === "..") fail(`${what} path ${q} has a "${s}" segment`);
    if (!/^[A-Za-z0-9._-]+$/.test(s)) fail(`${what} path ${q} has a segment outside [A-Za-z0-9._-]`);
  }
}

function list(v: unknown, key: string, max: number): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) return fail(`\`${key}\` must be an array of strings`);
  if (v.length > max) fail(`\`${key}\` has ${v.length} entries, at most ${max}`);
  return v as string[];
}

export function loadExportConfig(src: string | null): ExportConfig {
  if (src === null) return { files: [], notices: [] };
  let t: Record<string, unknown>;
  try {
    t = parseToml(src);
  } catch (e) {
    return fail((e as Error).message);
  }
  for (const k of Object.keys(t)) if (k !== "files" && k !== "notices") fail(`unknown key \`${k}\``);
  const files = list(t.files, "files", MAX_FILES);
  const notices = list(t.notices, "notices", MAX_NOTICES);
  const seen = new Set<string>();
  for (const f of files) {
    checkPath(f, "files", true);
    const base = f.slice(f.lastIndexOf("/") + 1);
    if (!RAW_EXTENSIONS.some((e) => base.endsWith(e) && base.length > e.length)) fail(`file ${JSON.stringify(f)} has an extension outside ${RAW_EXTENSIONS.join(" ")}`);
    if (seen.has(base)) fail(`duplicate basename ${JSON.stringify(base)}`);
    seen.add(base);
  }
  for (const n of notices) checkPath(n, "notices", false);
  return { files, notices };
}
