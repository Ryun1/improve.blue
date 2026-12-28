// Text helpers that match Rust's str semantics (cb 0.6.3): characters are code points, whitespace
// is Unicode White_Space, and strings order by UTF-8 bytes.

/** patch.rs `is_invisible`: a control (Cc), bidi or zero-width format character, a line or
 * paragraph separator, or a tag character. */
export function isInvisible(c: number): boolean {
  return (
    c <= 0x1f ||
    (c >= 0x7f && c <= 0x9f) ||
    c === 0x061c ||
    c === 0x180e ||
    (c >= 0x200b && c <= 0x200f) ||
    (c >= 0x202a && c <= 0x202e) ||
    (c >= 0x2060 && c <= 0x2069) ||
    c === 0xfeff ||
    c === 0x2028 ||
    c === 0x2029 ||
    (c >= 0xe0000 && c <= 0xe007f)
  );
}

export function stripInvisible(s: string): string {
  let out = "";
  for (const ch of s) if (!isInvisible(ch.codePointAt(0)!)) out += ch;
  return out;
}

/** `s` for a log line: a backslash doubled, and a newline or any other invisible character
 * written as an escape, so a program's output cannot start a line or hide one. */
export function escapeLine(s: string): string {
  let out = "";
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    out += ch === "\\" ? "\\\\" : ch === "\n" ? "\\n" : ch === "\r" ? "\\r" : isInvisible(c) ? `\\u{${c.toString(16)}}` : ch;
  }
  return out;
}

/** Rust `char::is_whitespace`: Unicode White_Space (U+0085 yes, U+FEFF no). */
function isWs(ch: string): boolean {
  const c = ch.codePointAt(0)!;
  return (
    (c >= 0x09 && c <= 0x0d) ||
    c === 0x20 ||
    c === 0x85 ||
    c === 0xa0 ||
    c === 0x1680 ||
    (c >= 0x2000 && c <= 0x200a) ||
    c === 0x2028 ||
    c === 0x2029 ||
    c === 0x202f ||
    c === 0x205f ||
    c === 0x3000
  );
}

export function charCount(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

export function rustTrimStart(s: string): string {
  const cs = [...s];
  let i = 0;
  while (i < cs.length && isWs(cs[i]!)) i++;
  return cs.slice(i).join("");
}

export function rustTrimEnd(s: string): string {
  const cs = [...s];
  let j = cs.length;
  while (j > 0 && isWs(cs[j - 1]!)) j--;
  return cs.slice(0, j).join("");
}

export function rustTrim(s: string): string {
  return rustTrimStart(rustTrimEnd(s));
}

export function splitWhitespace(s: string): string[] {
  const out: string[] = [];
  let cur = "";
  for (const ch of s) {
    if (isWs(ch)) {
      if (cur !== "") out.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur !== "") out.push(cur);
  return out;
}

/** Rust's `str` ordering (UTF-8 bytes) equals code point ordering. */
export function cmpRust(a: string, b: string): -1 | 0 | 1 {
  const x = a[Symbol.iterator]();
  const y = b[Symbol.iterator]();
  for (;;) {
    const p = x.next();
    const q = y.next();
    if (p.done) return q.done ? 0 : -1;
    if (q.done) return 1;
    const m = p.value.codePointAt(0)!;
    const n = q.value.codePointAt(0)!;
    if (m !== n) return m < n ? -1 : 1;
  }
}

/** pages.rs `clip`: at most `max` characters, `…` when cut. */
export function clip(s: string, max: number): string {
  const cs = [...s];
  if (cs.length <= max) return s;
  return cs.slice(0, max).join("") + "…";
}
