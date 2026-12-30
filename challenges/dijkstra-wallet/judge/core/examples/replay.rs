//! Plays transcripts from standard input again and prints every one whose
//! result is not what this judge says.

use wallet_core::transcript;

fn main() {
    let (mut games, mut differ) = (0, 0);
    for line in std::io::stdin().lines() {
        let t = transcript::read(&line.expect("text")).expect("a transcript");
        let ours = transcript::replay(&t);
        if ours != t.result {
            differ += 1;
            println!(
                "game {games}: we say {ours:?}, the line says {:?}",
                t.result
            );
        }
        games += 1;
    }
    println!("{games} games, {differ} differ");
    std::process::exit((differ > 0).into());
}
