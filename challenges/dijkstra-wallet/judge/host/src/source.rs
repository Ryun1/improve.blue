//! What an entry's source may contain.
//!
//! **This keeps builds honest and repeatable; it is not what makes running them
//! safe.** The score relies on the sandbox in [`crate::entry`], which takes any
//! module. The rules here stop an entry from picking up files, environment
//! variables or code from the machine that builds it, and tell a contestant about
//! it early and with a line number. `rustc` has the last word: after compiling,
//! [`crate::compile`] reads which files and variables it really used.

use std::fs;
use std::path::{Path, PathBuf};

/// The most that `src/` may hold.
pub const MAX_BYTES: u64 = 2 << 20;
pub const MAX_FILES: usize = 200;

/// Names that may not appear outside comments and strings. The macros read files
/// or the environment, or write machine code; they can be renamed with `use`, so
/// the name alone is refused.
const NAMES: [(&str, &str); 15] = [
    ("include", READS),
    ("include_str", READS),
    ("include_bytes", READS),
    ("env", READS),
    ("option_env", READS),
    ("asm", ASM),
    ("global_asm", ASM),
    ("naked_asm", ASM),
    ("llvm_asm", ASM),
    ("extern", LINKS),
    ("no_mangle", LINKS),
    ("export_name", LINKS),
    ("link_section", LINKS),
    ("link_name", LINKS),
    ("proc_macro", LINKS),
];
/// The same, but only within an attribute: elsewhere they are ordinary words.
const ATTRIBUTES: [(&str, &str); 3] = [("path", READS), ("link", LINKS), ("feature", UNSTABLE)];

const READS: &str = "an entry is made from its .rs files alone";
const ASM: &str = "assembly is not allowed";
const LINKS: &str = "the judge makes the module's exports, and there is nothing to link with";
const UNSTABLE: &str = "the compiler is a stable one";

/// The files of `src/`, by their path within it.
pub type Files = Vec<(PathBuf, String)>;

/// Reads `candidate/` once and checks it: outside `src/` it must equal
/// `baseline/`, and in `src/` there may only be Rust files that keep to the rules.
/// What is compiled is what was read here. `Err` has every problem found.
pub fn read(candidate: &Path, baseline: &Path) -> Result<Files, Vec<String>> {
    let mut problems = vec![];
    let mut files = vec![];
    let theirs = walk(candidate, &mut problems);
    let ours = walk(baseline, &mut problems);
    let in_src = |p: &Path| p.starts_with("src");

    for path in ours.iter().filter(|p| !in_src(p)) {
        if !theirs.contains(path) {
            problems.push(format!("{} is missing", path.display()));
        }
    }
    let mut bytes = 0;
    for path in &theirs {
        let name = path.display();
        let file = candidate.join(path);
        if !in_src(path) {
            let same =
                ours.contains(path) && fs::read(&file).ok() == fs::read(baseline.join(path)).ok();
            if !same {
                problems.push(format!(
                    "{name}: only files in src/ may be changed or added"
                ));
            }
            continue;
        }
        if path.extension().is_none_or(|e| e != "rs") {
            problems.push(format!("{name}: src/ holds .rs files only"));
            continue;
        }
        bytes += fs::metadata(&file).map_or(0, |m| m.len());
        if bytes > MAX_BYTES || files.len() == MAX_FILES {
            problems.push(format!(
                "src/ has over {MAX_FILES} files or {MAX_BYTES} bytes"
            ));
            break;
        }
        match fs::read(&file).ok().and_then(|b| String::from_utf8(b).ok()) {
            Some(text) => {
                problems.extend(check(&text).into_iter().map(|p| format!("{name}:{p}")));
                files.push((path.strip_prefix("src").unwrap().to_owned(), text));
            }
            None => problems.push(format!("{name}: cannot be read as UTF-8 text")),
        }
    }
    if problems.is_empty() && !files.iter().any(|(p, _)| p == Path::new("lib.rs")) {
        problems.push("src/lib.rs is missing".into());
    }
    match problems.is_empty() {
        true => Ok(files),
        false => Err(problems),
    }
}

/// Every file below `root`, sorted. Symbolic links and anything else that is
/// neither a file nor a directory are problems, and are not followed.
fn walk(root: &Path, problems: &mut Vec<String>) -> Vec<PathBuf> {
    let mut found = vec![];
    let mut dirs = vec![PathBuf::new()];
    while let Some(dir) = dirs.pop() {
        let entries = match fs::read_dir(root.join(&dir)) {
            Ok(entries) => entries,
            Err(e) => {
                problems.push(format!("{}: {e}", root.join(&dir).display()));
                continue;
            }
        };
        for entry in entries.flatten() {
            let path = dir.join(entry.file_name());
            match entry.file_type() {
                Ok(t) if t.is_dir() => dirs.push(path),
                Ok(t) if t.is_file() => found.push(path),
                _ => problems.push(format!("{}: not a plain file", path.display())),
            }
            // Far above what is allowed; just do not walk a million files.
            if found.len() + dirs.len() > 10_000 {
                problems.push("too many files".into());
                return found;
            }
        }
    }
    found.sort();
    found
}

/// The problems of one file, each starting with its line.
fn check(text: &str) -> Vec<String> {
    let tokens = match tokens(text) {
        Ok(tokens) => tokens,
        Err(problem) => return vec![problem],
    };
    let mut problems = vec![];
    // How deep in brackets an attribute is. 0 outside one.
    let mut attribute = 0;
    for (i, (line, token)) in tokens.iter().enumerate() {
        let word = match token {
            Token::Word(word) => word,
            Token::Mark('[') if attribute > 0 => {
                attribute += 1;
                continue;
            }
            Token::Mark('[') => {
                // `#[` or `#![`
                let before = |n: usize| i.checked_sub(n).map(|i| &tokens[i].1);
                let opens = before(1) == Some(&Token::Mark('#'))
                    || (before(1) == Some(&Token::Mark('!'))
                        && before(2) == Some(&Token::Mark('#')));
                attribute = usize::from(opens);
                continue;
            }
            Token::Mark(']') if attribute > 0 => {
                attribute -= 1;
                continue;
            }
            Token::Mark(_) => continue,
        };
        let refused = NAMES
            .iter()
            .chain(ATTRIBUTES.iter().filter(|_| attribute > 0))
            .find(|(name, _)| name == word);
        if let Some((name, why)) = refused {
            problems.push(format!("{line}: `{name}` is not allowed: {why}"));
        }
    }
    problems
}

#[derive(Debug, PartialEq)]
enum Token {
    /// An identifier or keyword, without `r#`; or a number.
    Word(String),
    Mark(char),
}

/// Splits Rust source into words and marks, leaving out comments, strings and
/// characters. Anything it is not sure about is refused, not guessed.
fn tokens(text: &str) -> Result<Vec<(usize, Token)>, String> {
    // rustc drops a first line like `#!/bin/sh`, but not `#![...]`.
    if text.starts_with("#!") && !text[2..].trim_start().starts_with('[') {
        return Err("1: `#!` must start an attribute".into());
    }
    let s: Vec<char> = text.chars().collect();
    let at = |i: usize| s.get(i).copied().unwrap_or('\0');
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    let mut out = vec![];
    let (mut i, mut line) = (0, 1);
    while i < s.len() {
        let start = i;
        let unfinished = |what: &str| Err(format!("{line}: {what} does not end"));
        match (s[i], at(i + 1)) {
            ('/', '/') => {
                while i < s.len() && s[i] != '\n' {
                    i += 1;
                }
            }
            ('/', '*') => {
                let mut depth = 0;
                loop {
                    match (at(i), at(i + 1)) {
                        ('/', '*') => (depth, i) = (depth + 1, i + 2),
                        ('*', '/') => (depth, i) = (depth - 1, i + 2),
                        _ if i >= s.len() => return unfinished("a comment"),
                        _ => i += 1,
                    }
                    if depth == 0 {
                        break;
                    }
                }
            }
            ('"', _) => match quoted(&s, i, '"') {
                Some(end) => i = end,
                None => return unfinished("a string"),
            },
            ('\'', next) => {
                // 'x' and '\n' are characters; 'x without a closing quote
                // is a lifetime, whose name then follows as a word.
                if next == '\\' || at(i + 2) == '\'' {
                    match quoted(&s, i, '\'') {
                        Some(end) => i = end,
                        None => return unfinished("a character"),
                    }
                } else {
                    i += 1;
                }
            }
            (c, _) if word(c) => {
                while i < s.len() && word(s[i]) {
                    i += 1;
                }
                let name: String = s[start..i].iter().collect();
                let raw = matches!(name.as_str(), "r" | "br" | "cr");
                match at(i) {
                    '"' if raw => match raw_string(&s, i) {
                        Some(end) => i = end,
                        None => return unfinished("a string"),
                    },
                    '#' if raw => {
                        // r#"a string"# or r#name
                        if name == "r" && word(at(i + 1)) {
                            i += 1;
                        } else {
                            match raw_string(&s, i) {
                                Some(end) => i = end,
                                None => return unfinished("a string"),
                            }
                        }
                    }
                    // b"..", c"..", b'.': the prefix means nothing here, and
                    // what follows is read in the next round.
                    '"' if matches!(name.as_str(), "b" | "c") => {}
                    '\'' if name == "b" => {}
                    // No other prefix exists in this edition.
                    '"' | '\'' => return Err(format!("{line}: `{name}` before a quote")),
                    _ => out.push((line, Token::Word(name))),
                }
            }
            (c, _) if c.is_whitespace() => i += 1,
            (c, _) if c.is_ascii() => {
                out.push((line, Token::Mark(c)));
                i += 1;
            }
            (c, _) => {
                return Err(format!(
                    "{line}: `{}` outside comments and strings",
                    c.escape_unicode()
                ))
            }
        }
        line += s[start..i].iter().filter(|c| **c == '\n').count();
    }
    Ok(out)
}

/// The end of what is quoted from `i` on, with `\` escaping the next character.
fn quoted(s: &[char], i: usize, quote: char) -> Option<usize> {
    let mut j = i + 1;
    loop {
        match *s.get(j)? {
            '\\' => j += 2,
            c if c == quote => return Some(j + 1),
            _ => j += 1,
        }
    }
}

/// The end of a raw string whose `#`s or quote are at `i`.
fn raw_string(s: &[char], i: usize) -> Option<usize> {
    let hashes = s[i..].iter().take_while(|c| **c == '#').count();
    let mut j = i + hashes;
    if s.get(j) != Some(&'"') {
        return None;
    }
    loop {
        j += 1;
        if *s.get(j)? == '"' && s[j + 1..].iter().take_while(|c| **c == '#').count() >= hashes {
            return Some(j + 1 + hashes);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_what_is_refused() {
        for (line, source) in [
            (1, r#"const X: &str = include_str!("/etc/passwd");"#),
            (1, r#"use std::include_bytes as f;"#),
            (1, r#"const X: &str = r#include_str!("x");"#),
            (2, "\n#[path = \"../../judge/x.rs\"] mod x;"),
            (1, r#"#[cfg_attr(all(), path = "x.rs")] mod x;"#),
            (1, r#"#[ /* */ path = "x.rs"] mod x;"#),
            (3, "/* /* \n */ include!() */ \n include!(\"x\");"),
            (1, r#"const X: &str = env!("HOME");"#),
            (1, "#[no_mangle] fn pay() {}"),
            (1, "#[unsafe(no_mangle)] fn pay() {}"),
            (1, "extern crate alloc;"),
            (1, "std::arch::asm!(\"\");"),
            (1, "'a: loop {} include!()"),
            (1, "let q = '\"'; include!(); let r = '\"';"),
            (1, r##"let q = r#"""#; include!(); let r = r#"""#;"##),
            (1, r#"let q = "\\"; include!(); let r = "";"#),
            (1, "let q = b'\\''; include!()"),
            (1, "#!/bin/sh /*\ninclude!();\n// */"),
            (1, "let \u{212a} = 1;"),
            (1, "/* never closed"),
            (1, "let x = \"never closed"),
        ] {
            let problems = check(source);
            assert_eq!(problems.len(), 1, "{source}: {problems:?}");
            assert!(
                problems[0].starts_with(&format!("{line}: ")),
                "{problems:?}"
            );
        }
    }

    #[test]
    fn leaves_ordinary_code_alone() {
        for source in [
            "//! include!(\"x\"), env!(), asm\n#![allow(dead_code)]\nfn f() {}",
            "let path = \"include!()\"; let link = r\"\\\"; let feature = 'e';",
            "fn f<'a>(x: &'a [u8]) -> &'a [u8] { &x['\\''.len_utf8()..] } // ₳",
            "let s = \"two\nlines \\\" ₳\"; let c = '₳';",
            "#[derive(Clone)] struct S { path: [u8; 2] }",
            "let x = b\"include\"; let y = b'x'; let z = br#\"asm\"#; let r#type = 1;",
        ] {
            assert_eq!(check(source), Vec::<String>::new(), "{source}");
        }
    }
}
