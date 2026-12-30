# What the known strategies score

Lovelace per payment, lower is better: fees above the cheapest possible, the cost of sweeping up what is left, and 1 ada for each
payment not made; the mean of small (1-5 UTxOs at the start), medium (6-30) and large (31+) wallets. Scenarios of `gen.py`, made
from mainnet data of 19-29 December 2026. The judge has compared class by class since 2026-12-30 (`SCORING.md`); the
percentages here compare these means, as it did before. Since the same day wallets also start with what their real staking
accounts held, which is not in these tables: over the same twenty seeds the planner's score went from 1.063 to 1.061 with it. Intervals are 95%, from 4,000 bootstrap samples of whole wallets (`compare.py`).

## The comparison, 2026-12-29

Seeds 91001-91005, 200 wallets a class in all (40 for each seed), run once, at commit 6f9e7ee. Nobody had tuned on these seeds, and they are now spent.

| Strategy | Score | 95% | Small | Medium | Large | Against one big UTxO |
|---|--:|--:|--:|--:|--:|--:|
| `planner:Planner` | 8,225 | 7,975-8,483 | 5,311 | 9,114 | 10,250 | -5.9% (-6.5 to -5.4) |
| `one_big:OneBig` | 8,741 | 8,465-9,032 | 5,564 | 9,795 | 10,864 | |
| `distilled:Distilled`, untuned | 12,334 | 11,897-12,800 | 9,082 | 14,501 | 13,419 | +41% |
| `simple:HalfAndHalf` | 13,205 | 12,564-13,879 | 12,145 | 14,840 | 12,632 | +51% |
| `largest/account-keep10` | 23,356 | 21,958-24,879 | 29,623 | 20,268 | 20,176 | +167% |
| `cip2/largest-first` | 32,277 | 30,228-34,364 | 30,707 | 33,182 | 32,940 | +269% |
| `cip2/random-improve` | 76,394 | 70,846-81,654 | 26,959 | 78,933 | 123,291 | +774% |

The planner is ahead on each of the 5 seeds, and on 87 to 90% of the wallets of each class. On the first prototype its lead over the
best simple rule was 3.5% (-0.1 to 7.2). Resampled to 3,000 wallets, the difference between the two has a standard deviation of 0.12%; twenty real runs of the judge gave 0.17%.
CIP-2 was not made for tokens or accounts; its two algorithms were extended for this (`rules.py`), so their numbers are ours.

## What if

The same seeds, 40 wallets a class, one setting changed at a time. In brackets, against one big UTxO.

| Setting | Planner | One big UTxO | Largest-first | Random-improve |
|---|--:|--:|--:|--:|
| `chain=no`: own change waits | 8,789 (-5.0%) | 9,252 | 33,394 | 69,543 |
| `deposits_at_once=no` | 7,987 (-5.1%) | 8,420 | 32,625 | 68,741 |
| `failed=0` | 7,689 (-7.4%) | 8,308 | 30,584 | 66,871 |
| `failed=200000` | 7,897 (-5.2%) | 8,330 | 30,992 | 67,245 |
| `failed=5000000` | 8,430 (-4.9%) | 8,863 | 40,789 | 76,221 |
| `account_share=0` | 8,113 (-5.6%) | 8,597 | 43,541 | 69,054 |
| `account_share=0.4` | 7,579 (-4.4%) | 7,927 | 25,865 | 69,868 |
| `payee_accounts=yes` | 7,986 (-5.2%) | 8,428 | 32,677 | 68,416 |
| `kinds=none` | 4,147 (-1.9%) | 4,226 | 30,391 | 43,049 |
| `kinds=many` | 11,824 (-9.2%) | 13,019 | 49,801 | 125,809 |
| `length=10,60` | 11,529 (-5.0%) | 12,138 | 37,379 | 65,785 |
| `length=240,480` | **10,677 (+40%)** | 7,648 | 32,835 | 79,531 |

With `failed=0` not paying at all would win, so that row says little. The last row found a fault: the planner believed that no wallet
makes more than 240 payments, and stopped caring for the wallet after that. **Mended on 2026-12-30**: it now never expects fewer
than 60 more payments. On other wallets, paired: 0.3% better under the scored rules (50 a class, seeds 1-5), and 6.5% ahead of one big
UTxO at 240-480 payments (16 a class, seeds 1-4: 7,495 against 8,017). The two tables above were made before that change.
