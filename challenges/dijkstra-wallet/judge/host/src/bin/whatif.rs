//! What an entry and four known rules score under other rules and with other
//! wallets than the scored ones. Unranked: nothing here decides anything. It
//! shows whether a strategy holds beyond the simulator that it was made for.
//!
//!   whatif [--entry FILE] [--wallets N] [--seed S] [--only TEXT] [--json]
//!
//! Run from the challenge's directory. FILE is `.bin/entry.wasm` if not given, N
//! wallets of each class 40, S 1. `--only scored` plays one row: the settings with
//! TEXT in their name. Prints a table, or with `--json` one object.
//!
//! In all rows but `scored` the entry may use four times the scored number of
//! instructions, since some games are four times as long.

use host::entry::{Entry, Limits, Stop};
use host::report::MODULE;
use host::run::{play_all, threads};
use host::wallets::forfeit;
use serde_json::{json, Value};
use strategies::{LargestFirst, OneBig, RandomImprove};
use wallet::{Settings, Strategy};
use wallet_core::{
    relative_cost, scenario, score, Ada, Class, Costs, Game, GenSettings, Kinds, Scenario,
};

type Setting = (&'static str, Settings, GenSettings);
/// The class and the costs of each wallet.
type Played = Vec<(Class, Costs)>;

/// The scored settings, and thirteen with one of them changed.
fn settings() -> Vec<Setting> {
    let rules = Settings::SCORED;
    let gen = GenSettings::default();
    let failed = |failed_payment| Settings {
        failed_payment,
        ..rules
    };
    let account = |account_share| GenSettings {
        account_share,
        ..gen
    };
    let kinds = |kinds| GenSettings { kinds, ..gen };
    let length = |a, b| GenSettings {
        length: (a, b),
        ..gen
    };
    let chain = Settings {
        change_at_once: false,
        ..rules
    };
    let deposits = Settings {
        deposits_at_once: false,
        ..rules
    };
    let payees = GenSettings {
        payee_accounts: true,
        ..gen
    };
    let low = GenSettings {
        ada: Ada::Low,
        ..gen
    };
    vec![
        ("scored", rules, gen),
        ("chain=no", chain, gen),
        ("deposits_at_once=no", deposits, gen),
        ("failed=0", failed(0), gen),
        ("failed=200000", failed(200_000), gen),
        ("failed=5000000", failed(5_000_000), gen),
        ("account_share=0", rules, account(0.0)),
        ("account_share=0.4", rules, account(0.4)),
        ("payee_accounts=yes", rules, payees),
        ("kinds=none", rules, kinds(Kinds::None)),
        ("kinds=many", rules, kinds(Kinds::Many)),
        ("ada=low", rules, low),
        ("length=10,60", rules, length(10, 60)),
        ("length=240,480", rules, length(240, 480)),
    ]
}

fn main() {
    if let Err(e) = run() {
        eprintln!("whatif: {e}");
        std::process::exit(1);
    }
}

struct Options {
    entry: String,
    wallets: usize,
    seed: u64,
    only: String,
    json: bool,
}

fn options() -> Result<Options, String> {
    let mut o = Options {
        entry: MODULE.into(),
        wallets: 40,
        seed: 1,
        only: String::new(),
        json: false,
    };
    let mut args = std::env::args().skip(1);
    while let Some(name) = args.next() {
        if name == "--json" {
            o.json = true;
            continue;
        }
        let value = args.next().ok_or(format!("{name}: no value"))?;
        let number = || value.parse::<u64>().map_err(|_| format!("{name} {value}"));
        match name.as_str() {
            "--entry" => o.entry = value,
            "--wallets" => o.wallets = number()?.clamp(1, 100_000) as usize,
            "--seed" => o.seed = number()?,
            "--only" => o.only = value,
            _ => return Err(format!("no option {name}")),
        }
    }
    Ok(o)
}

fn run() -> Result<(), String> {
    let o = options()?;
    let wasm = std::fs::read(&o.entry).map_err(|e| format!("{}: {e}", o.entry))?;
    let load = |limits| Entry::load(&wasm, limits).map_err(|e| e.0);
    let scored = load(&Limits::SCORED)?;
    let longer = load(&Limits {
        instructions: 4 * Limits::SCORED.instructions,
        ..Limits::SCORED
    })?;

    let mut rows = vec![];
    if !o.json {
        println!(
            "{:<20} {:>9} {:>18} {:>9} {:>9} {:>9}",
            "lovelace per payment", "entry", "against one big", "one big", "largest", "random"
        );
    }
    for (name, rules, gen) in settings() {
        if !name.contains(&o.only) {
            continue;
        }
        let entry = if name == "scored" { &scored } else { &longer };
        let row = row(name, &rules, &gen, entry, &o)?;
        if !o.json {
            println!("{}", text(&row));
        }
        rows.push(row);
    }
    if o.json {
        let all = json!({"wallets_per_class": o.wallets, "seed": o.seed, "settings": rows});
        println!("{all}");
    }
    Ok(())
}

fn row(
    name: &str,
    rules: &Settings,
    gen: &GenSettings,
    entry: &Entry,
    o: &Options,
) -> Result<Value, String> {
    let stories: Vec<Scenario> = play_all(3 * o.wallets, threads(), |i| {
        let name = format!("whatif:{}:{}", o.seed, i / 3);
        Ok(scenario(Class::ALL[i % 3], &name, gen))
    })
    .map_err(|e| e.to_string())?;

    let ours = play_all(stories.len(), threads(), |i| {
        let label = format!("{} {}", stories[i].class.name(), i / 3);
        let (costs, used, why) = match entry.play(&label, rules, Game::new(&stories[i], *rules)) {
            Ok(((costs, _), used)) => (costs, used.instructions, None),
            Err(Stop::Rejected(why)) => (forfeit(&stories[i], rules), 0, Some(why.to_string())),
            Err(judge) => return Err(judge),
        };
        Ok(((stories[i].class, costs), (used, why)))
    })
    .map_err(|e| e.to_string())?;
    let one_big = native::<OneBig>(&stories, rules)?;
    let mut row = json!({
        "setting": name,
        "one_big": score(&one_big),
        "largest_first": score(&native::<LargestFirst>(&stories, rules)?),
        "random_improve": score(&native::<RandomImprove>(&stories, rules)?),
    });
    let (costs, rest): (Played, Vec<_>) = ours.into_iter().unzip();
    row["entry"] = score(&costs).into();
    row["difference_percent"] = (100.0 * (relative_cost(&costs, &one_big) - 1.0)).into();
    row["standard_error_percent"] = (100.0 * luck(&costs, &one_big)).into();
    row["instructions_max"] = rest.iter().map(|r| r.0).max().into();
    let forfeits: Vec<_> = rest.iter().filter_map(|r| r.1.as_ref()).collect();
    row["forfeited"] = forfeits.len().into();
    if let Some(first) = forfeits.first() {
        row["first_forfeit"] = first.as_str().into();
    }
    Ok(row)
}

/// Plays the wallets with a strategy that is part of the judge.
fn native<S: Strategy>(stories: &[Scenario], rules: &Settings) -> Result<Played, String> {
    play_all(stories.len(), threads(), |i| {
        let mut strategy = S::new(rules);
        let mut game = Game::new(&stories[i], *rules);
        while let Some((view, payment)) = game.next() {
            game.reply(strategy.pay(&view, &payment))
                .map_err(|e| Stop::Judge(format!("one of the judge's own rules: {e:?}")))?;
        }
        Ok((stories[i].class, game.finish()))
    })
    .map_err(|e| e.to_string())
}

/// The standard error of `relative_cost(a, b)`: how much of it may be luck in
/// which wallets were drawn.
fn luck(a: &Played, b: &Played) -> f64 {
    let class = |class| {
        // The ratio of two sums over the same wallets, both of which vary.
        let pairs: Vec<(f64, f64)> = std::iter::zip(a, b)
            .filter(|(a, _)| a.0 == class)
            .map(|(a, b)| (a.1.total() as f64, b.1.total() as f64))
            .collect();
        let theirs: f64 = pairs.iter().map(|p| p.1).sum();
        let ratio = pairs.iter().map(|p| p.0).sum::<f64>() / theirs;
        let n = pairs.len() as f64;
        let squares: f64 = pairs.iter().map(|p| (p.0 - ratio * p.1).powi(2)).sum();
        squares * n / (n - 1.0).max(1.0) / theirs.powi(2)
    };
    Class::ALL.into_iter().map(class).sum::<f64>().sqrt() / 3.0
}

fn text(row: &Value) -> String {
    let name = row["setting"].as_str().unwrap_or("");
    let number = |key: &str| row[key].as_f64().unwrap_or(f64::NAN);
    let difference = format!(
        "{:+.1}% (se {:.1})",
        number("difference_percent"),
        number("standard_error_percent")
    );
    let entry = format!("{:>9.0} {difference:>18}", number("entry"));
    let mut line = format!(
        "{name:<20} {entry} {:>9.0} {:>9.0} {:>9.0}",
        number("one_big"),
        number("largest_first"),
        number("random_improve")
    );
    if let Some(why) = row["first_forfeit"].as_str() {
        line += &format!(
            "\n    {} wallets forfeited; the first: {why}",
            row["forfeited"]
        );
    }
    line
}
