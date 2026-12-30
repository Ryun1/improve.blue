//! `bench`: the entry and the reference play the same wallets.

use crate::entry::{Entry, Stop, Used};
use crate::run::play_all;
use crate::wallets::{drawn, forfeit, with_entry, with_strategy};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicU64, Ordering};
use wallet::{Settings, Strategy};
use wallet_core::game::{class_cost, Shown};
use wallet_core::{relative_cost, score, Class, Costs, Game};

/// Wallets of each class in a scoring run.
pub const WALLETS: usize = 1_000;

/// Wallets by the ADA that they start with: the end of a metric's name, and the
/// lovelace from which the next group begins. Shown, never ranked: a fee depends
/// on a transaction's length, not on how much ADA it moves.
const ADA_GROUPS: [(&str, u64); 4] = [
    ("under_100", 100_000_000),
    ("100_to_1k", 1_000_000_000),
    ("1k_to_100k", 100_000_000_000),
    ("over_100k", u64::MAX),
];

/// How far a run is, for whoever has to find out why it did not finish.
#[derive(Default)]
pub struct Progress {
    pub wallets: AtomicU64,
    pub instructions: AtomicU64,
}

/// Plays `wallets` of each class with the entry and with `R`, and gives the
/// metrics. A wallet that the entry fails in is a [`forfeit`]. The result depends on
/// the module, the seed and `wallets` alone.
pub fn bench<R: Strategy>(
    entry: &Entry,
    seed: u64,
    wallets: usize,
    threads: usize,
    progress: &Progress,
) -> Result<Value, Stop> {
    let played = play_all(3 * wallets, threads, |i| {
        let wallet = drawn("bench", seed, i);
        let (costs, shown, used, why) = match with_entry(entry, &wallet) {
            Ok((costs, shown, used)) => (costs, shown, used, None),
            Err(Stop::Rejected(why)) => (
                forfeit(&wallet.scenario, &Settings::SCORED),
                Shown::default(),
                Used::default(),
                Some(why),
            ),
            Err(judge) => return Err(judge),
        };
        progress.wallets.fetch_add(1, Ordering::Relaxed);
        progress
            .instructions
            .fetch_add(used.instructions, Ordering::Relaxed);
        let game = Game::new(&wallet.scenario, Settings::SCORED);
        let (reference, _) = with_strategy::<R, _>(&wallet.label, game)?;
        let ada = wallet.scenario.starts_with();
        Ok((
            wallet.scenario.class,
            costs,
            shown,
            used,
            reference,
            why,
            ada,
        ))
    })?;
    let forfeits: Vec<_> = played.iter().filter_map(|p| p.5.as_ref()).collect();
    if let Some(first) = forfeits.first() {
        eprintln!("{} wallets forfeited; the first: {first}", forfeits.len());
    }

    let entry_costs: Vec<_> = played.iter().map(|p| (p.0, p.1)).collect();
    let reference_costs: Vec<_> = played.iter().map(|p| (p.0, p.4)).collect();
    let (cost, reference) = (score(&entry_costs), score(&reference_costs));
    let ratio = 1.0 / relative_cost(&entry_costs, &reference_costs);
    if !ratio.is_finite() || ratio <= 0.0 {
        return Err(Stop::Judge(format!(
            "costs that cannot be: {cost} and {reference}"
        )));
    }
    let of_class = |class| class_cost(&entry_costs, class);
    let class_ratio = |class| Some(class_cost(&reference_costs, class)? / of_class(class)?);
    // The cost if only this part of it counted. The three add up to the cost.
    let part = |keep: fn(Costs) -> Costs| {
        score(
            &entry_costs
                .iter()
                .map(|(c, x)| (*c, keep(*x)))
                .collect::<Vec<_>>(),
        )
    };
    let sum = |f: &dyn Fn(&Shown) -> u128| played.iter().map(|p| f(&p.2)).sum::<u128>() as f64;
    // Not 0, so that an entry that fails in every wallet still has numbers.
    let steps = sum(&|s| s.steps.into()).max(1.0);
    let used = |f: fn(&Used) -> u64| played.iter().map(move |p| f(&p.3));
    let mut metrics = json!({
        "cost_ratio": ratio,
        "cost": cost,
        "cost_reference": reference,
        "cost_small": of_class(Class::Small),
        "cost_medium": of_class(Class::Medium),
        "cost_large": of_class(Class::Large),
        "cost_ratio_small": class_ratio(Class::Small),
        "cost_ratio_medium": class_ratio(Class::Medium),
        "cost_ratio_large": class_ratio(Class::Large),
        "cost_fees": part(|c| Costs { sweep: 0, failed: 0, ..c }),
        "cost_sweep": part(|c| Costs { over: 0, failed: 0, ..c }),
        "cost_failed": part(|c| Costs { over: 0, sweep: 0, ..c }),
        "failed": entry_costs.iter().map(|(_, c)| c.failed).sum::<u64>(),
        "payments": entry_costs.iter().map(|(_, c)| c.asked).sum::<u64>(),
        "forfeited": forfeits.len(),
        // Means over the ends of all steps, without the wallets forfeited.
        "locked_ada": sum(&|s| s.locked) / steps / 1e6,
        "utxos": sum(&|s| s.utxos.into()) / steps,
        "instructions_max": used(|u| u.instructions).max(),
        "instructions_mean": used(|u| u.instructions).sum::<u64>() / played.len() as u64,
        "memory_max": used(|u| u.memory as u64).max(),
    });
    let mut from = 0;
    for (name, to) in ADA_GROUPS {
        let group = played.iter().filter(|p| (from..to).contains(&p.6));
        let (mut wallets, mut asked, mut ours, mut theirs) = (0, 0, 0, 0);
        for p in group {
            wallets += 1;
            asked += p.1.asked;
            ours += p.1.total();
            theirs += p.4.total();
        }
        // null if the run has no such wallet, as only a very short one does.
        let some = |x: f64| (wallets > 0).then_some(x);
        metrics[format!("wallets_ada_{name}")] = wallets.into();
        metrics[format!("cost_ada_{name}")] = some(ours as f64 / asked as f64).into();
        metrics[format!("cost_ratio_ada_{name}")] = some(theirs as f64 / ours as f64).into();
        from = to;
    }
    Ok(metrics)
}
