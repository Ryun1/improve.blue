"""compare.py FILE [REFERENCE]   the table of a verdict.py run: scores by class, and every strategy against REFERENCE on the same scenarios.
A class's score is its cost / its payments; the score is the mean of the three. 95% intervals: 4,000 bootstrap samples of whole wallets within
each class, the same wallets for every strategy. sd at 3,000: of the difference in percent if 1,000 wallets a class were played."""
import collections, json, random, sys
ORDER = ("small", "medium", "large")
def load(path):
    R = collections.defaultdict(dict)
    for line in open(path): d = collections.Counter(json.loads(line)); R[d["name"]][d["cls"], d["seed"], d["i"]] = d
    keys = {k for x in R.values() for k in x}
    for name, x in R.items(): assert set(x) == keys, "%s did not play every scenario" % name
    return R, {c: sorted(k for k in keys if k[0] == c) for c in ORDER}
def score(x, keys): return [sum(x[k]["cost"] for k in keys[c]) / sum(x[k]["asked"] for k in keys[c]) for c in ORDER]
def middle(v): v = sorted(v); return v[int(.025 * len(v))], v[int(.975 * len(v)) - 1]
if __name__ == "__main__":
    R, keys = load(sys.argv[1]); ref = sys.argv[2] if len(sys.argv) > 2 else "one_big:OneBig"; r = random.Random(1); draws = []
    for _ in range(4000): draws.append({c: r.choices(keys[c], k=len(keys[c])) for c in ORDER})
    mean = lambda s: sum(s) / 3; boot = {m: [score(x, d) for d in draws] for m, x in R.items()}; full = {m: score(x, keys) for m, x in R.items()}
    print("wallets a class:", {c: len(keys[c]) for c in ORDER})
    print("%-26s %7s %15s | %7s %7s %7s | failed s/m/l | locked ADA and median number of UTxOs, on average over the game | against %s: all, by class | sd%% at 3,000 | ms/payment, slowest wallet" % ("strategy", "score", "95%", *ORDER, ref))
    for m in sorted(R, key=lambda m: mean(full[m])):
        x = R[m]; lo, hi = middle([mean(b) for b in boot[m]]); d = [100 * (mean(a) / mean(b) - 1) for a, b in zip(boot[m], boot[ref])]; a, b = middle(d); mu = sum(d) / len(d); sd = (sum((y - mu) ** 2 for y in d) / len(d)) ** .5
        by = []
        for j in range(3): e = middle([100 * (p[j] / q[j] - 1) for p, q in zip(boot[m], boot[ref])]); by.append("%+.1f (%+.1f %+.1f)" % (100 * (full[m][j] / full[ref][j] - 1), *e))
        every = [x[k] for c in ORDER for k in keys[c]]; end = sorted(y["count"] / y["steps"] for y in every)
        print("%-26s %7.0f %7.0f-%7.0f | %7.0f %7.0f %7.0f | %s | %.1f, %.1f | %+.1f%% (%+.1f %+.1f) | %s | %.2f | %.1f, %.0f" % (m, mean(full[m]), lo, hi, *full[m], "/".join(str(sum(x[k]["failed"] for k in keys[c])) for c in ORDER),
              sum(y["locked"] for y in every) / sum(y["steps"] for y in every) / 1e6, end[len(end) // 2], 100 * (mean(full[m]) / mean(full[ref]) - 1), a, b, ", ".join(by), sd * (sum(map(len, keys.values())) / 3000) ** .5,
              sum(y["ms"] for y in every) / sum(y["asked"] for y in every), max(y["ms"] / y["asked"] for y in every)))
    seeds = sorted({k[1] for k in keys["small"]}); print("score per seed", seeds)
    for m in sorted(R, key=lambda m: mean(full[m])): print("%-26s" % m, " ".join("%7.0f" % mean(score(R[m], {c: [k for k in keys[c] if k[1] == s] for c in ORDER})) for s in seeds))
