# Where traffic.json comes from

`collect.py OUTDIR` asks Koios's public API; `fit.py OUTDIR > ../traffic.json` turns the answers into rounded
counts and shares. OUTDIR holds addresses and transaction ids and stays outside the repository.

## What was sampled, 2026-12-29

| | |
|---|---|
| Windows | 20 of 100 blocks, one at a random place in each half of the last 10 days: 2,000 blocks, 10,148 transactions, 2026-12-19 to 2026-12-29 |
| Payments in them | 2,200 plain payments by 1,338 staking wallets |
| Wallets | 1,000 of those payers at random, with all their UTxOs; 4 are missing because one request for five wallets passed 20,000 UTxOs, so the very largest is not here. Of the 996, 279 held nothing and 68 look automated; the other 649 are in the file: 327 small, 205 medium, 117 large |
| Histories | the last 60 transactions of all 996. The 649 made 14,260 plain payments there. Half of the histories go back more than 56 days, a quarter more than 313 |
| Accounts | what all 1,000 could withdraw from their staking accounts, asked on 2026-12-30, in the same epoch. Of the 649, 18% of the small, 39% of the medium and 40% of the large ones had something there; in 95 of 100 wallets of each class it was under 5% of their ADA |
| Requests | 2,757, tries and probes included, at most 5 at a time. About 10 were repeats after an error; the public limit did not stop it |

The plan asked for 10 windows and 300 histories. Ten windows held only 641 wallets to pick from, and there were
requests left for all histories. With them, automated wallets could be left out of the shapes as well.

## Definitions

- **Owner**: the stake address, or the address itself where there is none. A UTxO at a script's address is not
  the wallet's, even with the wallet's stake part: that is how exchange orders look, and no key can spend it.
- **Plain payment**: every input from one owner and none from a script, no Plutus script run, nothing minted,
  and at least one output that leaves the wallet. Orders placed at a contract count, because the wallet must
  choose UTxOs for them just the same. Moving money between one's own keys does not.
- **Busy**: more than 5 transactions of any kind in one window (33 minutes). Left out of everything.
- **Automated**: at least 20 signed transactions in the history, at more than 10 a day. Left out of
  everything but the windows, where it cannot be seen.
- **Just before a payment**: each history is undone from today's UTxOs, newest transaction first. A history
  that does not fit its UTxOs would be dropped; none was.
- **Class**: by the UTxOs the wallet holds now.
- **Account**: the lovelace that the wallet could withdraw from its staking account, 0 if it is not registered.
- **Arrival**: a UTxO from a transaction that the wallet did not sign, filled exchange orders included.

`payees`, `no_stake_part`, `token_output`, `token_output_kinds` and `burst` come from the windows; the rest
that is not a shape comes from the histories, where each payment counts once and no wallet has more than 60.
`about` in `traffic.json` has the details of each number.

## The numbers beside the prototype's

The prototype's shapes and shares came from 360 blocks of one afternoon; "guess" marks what had no data at all.

| | Prototype | Measured | Without payments to scripts |
|---|---|---|---|
| Wallets, small / medium / large | 73 / 48 / 32 | 327 / 205 / 117 | |
| Arrivals per payment, small / medium / large | 0.38 for all, plus top-ups (guess) | 0.73 / 1.02 / 1.52 | 0.87 / 1.55 / 2.38 |
| Payments of one wallet in a block, 1 / 2 / 3 or more | 92 / 5 / 3% | 99.5 / 0.4 / 0.05% | 99.6 / 0.4 / 0.06% |
| Payees 1 / 2 / 3 or more | 88 / 8 / 4% | 86 / 10 / 5% | 96 / 3 / 1% |
| Payee without a stake part | 35% | 29% | 31% |
| Paid outputs with tokens | 19% | 25% | 21% |
| Kinds in them, 1 / 2 / more | 85 / 15 / 0% | 94 / 2 / 4% | 90 / 3 / 7% |
| Whole balance of a kind sent | 30% (guess) | 52%; 47% of kinds held in a quantity above 1 | 48%; 43% |
| Kinds that ever move, small / medium / large | all (guess) | 53 / 33 / 14% | 40 / 26 / 9% |
| Token payments with the most sent kind, second, third | all kinds alike (guess) | 55 / 12 / 7% | 63 / 9 / 5% |
| ADA paid / ADA held, 25 / 50 / 75 / 95% of payments | 0.5 to 30% evenly, at most about 100 ADA x e^(2z) (guess) | 0.4 / 3.6 / 31 / 99% | 0.4 / 3.0 / 28 / 99% |

## What is biased

- **Active wallets.** A wallet is in the sample because it paid somebody within ten days. Wallets that pay
  often are more likely to be picked, and sleeping ones are missing.
- **Holidays.** The ten days include Christmas. One token, NIGHT, is in 30% of the paid outputs with tokens.
- **One person, several wallets.** A transfer between two wallets of one person counts as a payment and as an
  arrival. The chain does not show it. It probably makes large shares of `payment_share` more common.
- **Businesses.** Exchanges and services that send fewer than 10 transactions a day are still in. A quarter of
  the listed wallets hold more than 17,000 ADA. With only the wallets under 50,000 ADA the median payment
  is 6.7% of the wallet, not 3.6%, and arrivals per payment are 0.80 / 1.11 / 1.52.
- **Exchange orders.** 23% of the paid outputs go to scripts and 34% of the arrivals come from script
  transactions. The last column of the table shows the numbers without the payments. Real orders also carry a datum, which the
  simulator does not charge for.
- **Survivors.** Wallets that hold nothing now (28%, many of them pass money on in full) have no class and are
  left out, so payments that empty a wallet are rarer here (2%) than on the chain.
- **Accounts a day later.** The balances were asked a day after the UTxOs. Staking rewards are paid at the end of an
  epoch, and none ended in between, but a wallet that withdrew that day shows an empty account.
- **Staking rewards only.** Nobody can pay into another's account on mainnet yet, and hardly anyone keeps money there on
  purpose. In the Dijkstra era accounts may hold more.
- **The pick** was made before orders at the wallet's own stake part counted as payments. Wallets that did nothing else
  in the windows (about 5%) could not be picked.

The cut at 10 transactions a day matters little: with 5 or 20 the arrivals stay within 0.05, the
median payment between 3.4 and 3.9%, and the most sent kind at 52 to 55%. Two random halves of the wallets agree
within 0.14 on arrivals and give medians of 4.0 and 3.3%. `kinds_moving` for large wallets is shakier: 9% in one half, 19% in the other.
These checks, and the last column of the table, came from filters around `fit.py` that are not committed.

## Weakest first

1. `burst`: 10 cases of two or more in 2,189. Busy wallets are left out and they are the ones that send bursts; with
   them it is 3%. What a wallet feels as "at the same time" is wider than a block: 85 of the 2,200 payments came
   within 3 blocks of the one before.
2. `kinds_moving`: only 60 transactions are seen, so a kind that moves once a year looks still; and it is an average
   over wallets. Over all kinds together it is 33 / 8 / 3%, because a few wallets hold hundreds that never move.
3. `kind_repeat` as one list: some wallets always send the same kind, others a new one each time.
4. `payment_share` pools payments, not wallets, within a class, so wallets that pay often count for more.
   (The median is 6.7% for small, 4.2% for medium and 0.6% for large wallets.)
5. `token_all` mixes one-of-a-kind tokens, which can only go whole, with divisible ones; `token_all_many` is for
   kinds held in a quantity above 1. A generator that makes both sorts should use the second for divisible ones.

## Checked by hand

About 30 transactions, drawn at random, were read input by input against what the code made of them. That found
one mistake, now fixed: orders at a contract under the wallet's own stake part were taken for change, and
their UTxOs for the wallet's own. The tests found another: rewards withdrawn for other accounts gave shares
above 1. After both, all 996 histories fit the wallets' UTxOs exactly.
