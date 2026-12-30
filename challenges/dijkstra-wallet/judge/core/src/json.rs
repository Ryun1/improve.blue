//! Just enough JSON to read the judge's own files: `traffic.json` and
//! transcripts. Never used on anything an entry sends.

/// A value. Numbers stay text, so that 64-bit integers survive.
#[derive(Clone, Debug, PartialEq)]
pub enum Json<'a> {
    Null,
    Bool(bool),
    Number(&'a str),
    Text(&'a str),
    List(Vec<Json<'a>>),
    Map(Vec<(&'a str, Json<'a>)>),
}

impl<'a> Json<'a> {
    /// `None` for anything but one whole value. Escapes in strings are left as
    /// they are.
    pub fn parse(text: &'a str) -> Option<Json<'a>> {
        let mut rest = text;
        let value = value(&mut rest)?;
        rest.trim_ascii_start().is_empty().then_some(value)
    }

    pub fn get(&self, key: &str) -> Option<&Json<'a>> {
        let found = self.map()?.iter().find(|(k, _)| *k == key);
        found.map(|(_, v)| v)
    }

    pub fn map(&self) -> Option<&[(&'a str, Json<'a>)]> {
        match self {
            Json::Map(m) => Some(m),
            _ => None,
        }
    }

    pub fn list(&self) -> Option<&[Json<'a>]> {
        match self {
            Json::List(l) => Some(l),
            _ => None,
        }
    }

    pub fn text(&self) -> Option<&'a str> {
        match self {
            Json::Text(t) => Some(t),
            _ => None,
        }
    }

    pub fn bool(&self) -> Option<bool> {
        match self {
            Json::Bool(b) => Some(*b),
            _ => None,
        }
    }

    /// The number as any type that reads it: `u8` to `u64`, or `f64`.
    pub fn number<T: std::str::FromStr>(&self) -> Option<T> {
        match self {
            Json::Number(n) => n.parse().ok(),
            _ => None,
        }
    }
}

fn eat(rest: &mut &str, token: &str) -> Option<()> {
    *rest = rest.trim_ascii_start().strip_prefix(token)?;
    Some(())
}

fn value<'a>(rest: &mut &'a str) -> Option<Json<'a>> {
    *rest = rest.trim_ascii_start();
    match rest.bytes().next()? {
        b'n' => eat(rest, "null").map(|()| Json::Null),
        b't' => eat(rest, "true").map(|()| Json::Bool(true)),
        b'f' => eat(rest, "false").map(|()| Json::Bool(false)),
        b'"' => string(rest).map(Json::Text),
        b'[' => items(rest, "[", "]", value).map(Json::List),
        b'{' => items(rest, "{", "}", |rest| {
            let key = string(rest)?;
            eat(rest, ":")?;
            Some((key, value(rest)?))
        })
        .map(Json::Map),
        _ => {
            let end = rest.find(|c: char| !c.is_ascii_alphanumeric() && !"+-.".contains(c));
            let (number, after) = rest.split_at(end.unwrap_or(rest.len()));
            *rest = after;
            number
                .parse::<f64>()
                .is_ok()
                .then_some(Json::Number(number))
        }
    }
}

fn string<'a>(rest: &mut &'a str) -> Option<&'a str> {
    eat(rest, "\"")?;
    let mut escaped = false;
    let end = rest.bytes().position(|b| {
        let ends = b == b'"' && !escaped;
        escaped = b == b'\\' && !escaped;
        ends
    })?;
    let text = &rest[..end];
    *rest = &rest[end + 1..];
    Some(text)
}

fn items<'a, T>(
    rest: &mut &'a str,
    open: &str,
    close: &str,
    item: impl Fn(&mut &'a str) -> Option<T>,
) -> Option<Vec<T>> {
    eat(rest, open)?;
    let mut all = vec![];
    if eat(rest, close).is_some() {
        return Some(all);
    }
    loop {
        all.push(item(rest)?);
        if eat(rest, close).is_some() {
            return Some(all);
        }
        eat(rest, ",")?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_it_should() {
        let v = Json::parse(r#" {"a": [1, 2.5e-08, null], "b\"": {"c": true}, "d": []} "#).unwrap();
        let a = v.get("a").unwrap().list().unwrap();
        assert_eq!(a[0].number::<u64>(), Some(1));
        assert_eq!(a[1].number::<f64>(), Some(2.5e-8));
        assert_eq!(a[1].number::<u64>(), None);
        assert_eq!(a[2], Json::Null);
        assert_eq!(v.map().unwrap()[1].0, "b\\\"");
        assert_eq!(v.get("d"), Some(&Json::List(vec![])));
        let max = Json::parse("18446744073709551615").unwrap();
        assert_eq!(max.number(), Some(u64::MAX));
    }

    #[test]
    fn refuses_the_rest() {
        for bad in [
            "", "[1", "[1,]", "{\"a\"}", "1 2", "nul", "\"a", "{a:1}", "x",
        ] {
            assert_eq!(Json::parse(bad), None, "{bad}");
        }
    }
}
