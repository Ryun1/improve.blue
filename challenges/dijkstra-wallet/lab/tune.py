"""tune.py --n N --seeds A-B MODULE:CLASS[,key=value..] ...   paired comparison of variants, cached per scenario.
$TUNE_PROCS worker processes, 2 if not set."""
import collections, hashlib, importlib, json, os, sys, time
from multiprocessing import Pool
import sim, breakdown
from sim import *
CACHE = os.environ.get("TUNE_CACHE", "/tmp/dijkstra-wallet-tune"); os.makedirs(CACHE, exist_ok=True)
def digest(mod): return hashlib.sha1(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), mod + ".py"), "rb").read()).hexdigest()[:10]
def one(job):
    name, cls, seed, i = job; parts = name.split(","); mod, c = parts[0].split(":"); m = importlib.import_module(mod)
    kw = {k: float(x) for k, x in (p.split("=") for p in parts[1:])}
    path = os.path.join(CACHE, hashlib.sha1(("%s|%s|%s|%s|%s" % (name, digest(mod), cls, seed, i)).encode()).hexdigest())
    if os.path.exists(path): return job, json.load(open(path))
    from rules import RULES
    s = breakdown.Spy(RULES[c]() if mod == "rules" else getattr(m, c)(**kw)); t = time.process_time(); r = play(s, scenario(cls, "%s/%s" % (seed, i)))
    d = dict(s.c, sweep=r["sweep"], asked=r["asked"], cost=r["cost"], ms=1000 * (time.process_time() - t), nfail=r["failed"]); json.dump(d, open(path, "w")); return job, d
if __name__ == "__main__":
    a = sys.argv[1:]; n = 2; lo, hi = 1, 10; names = []; procs = int(os.environ.get("TUNE_PROCS", 2))
    while a:
        x = a.pop(0)
        if x == "--n": n = int(a.pop(0))
        elif x == "--seeds": lo, hi = map(int, a.pop(0).split("-"))
        else: names.append(x)
    R = collections.defaultdict(dict); jobs = [(m, c, s, i) for s in range(lo, hi + 1) for i in range(n) for m in names for c in CLASSES]
    with Pool(procs) as p:
        for (m, c, s, i), d in p.imap_unordered(one, jobs): R[m][c, s, i] = d
    print("%-52s %7s | %7s %7s %7s | nofail (small medium large) | fails | %s | ms" % ("variant", "score", "small", "medium", "large", " ".join("%7s" % x[:7] for x in breakdown.PARTS)))
    for m in names:
        T = {c: collections.Counter() for c in CLASSES}
        for (c, s, i), d in R[m].items(): T[c].update(d)
        q = {c: T[c]["asked"] for c in CLASSES}; A = sum(T.values(), collections.Counter()); Q = A["asked"]
        print("%-52s %7.0f | %s | %6.0f (%s) | %s | %s | %.0f" % (m[-52:], sum(T[c]["cost"] / q[c] for c in CLASSES) / 3, " ".join("%7.0f" % (T[c]["cost"] / q[c]) for c in CLASSES),
              (A["cost"] - A["failed"]) / Q, " ".join("%6.0f" % ((T[c]["cost"] - T[c]["failed"]) / q[c]) for c in CLASSES), " ".join("%2d" % T[c]["nfail"] for c in CLASSES), " ".join("%7.0f" % (A[x] / Q) for x in breakdown.PARTS), A["ms"] / Q))
    print("per seed" + " " * 20 + " ".join("%7d" % s for s in range(lo, hi + 1)))
    for m in names:
        print("%-28s" % m[-28:] + " ".join("%7.0f" % (sum(sum(R[m][c, s, i]["cost"] for i in range(n)) / sum(R[m][c, s, i]["asked"] for i in range(n)) for c in CLASSES) / 3) for s in range(lo, hi + 1)))
