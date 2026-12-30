"""run.py [--only TEXT] [--module FILE:CLASS] [--n SCENARIOS_PER_CLASS] [--set NAME=VALUE] SEED...   scores per class and seed
--set changes a field of gen.Settings, for the what-if table: --set chain=no --set failed=200000 --set kinds=many"""
import collections, importlib, sys, time
from multiprocessing import Pool
import sim, rules
def make(name):
    if name in rules.RULES: return rules.RULES[name]()
    mod, cls = name.split(":"); return getattr(importlib.import_module(mod), cls)()
def one(job):
    name, cls, seed, i, settings = job; scen = sim.scenario(cls, "%d/%d" % (seed, i), settings); t = time.process_time(); r = sim.play(make(name), scen, settings); r["ms"] = int(1000 * (time.process_time() - t)); return job, r
if __name__ == "__main__":
    a = sys.argv[1:]; only = ""; names = []; n = 6; seeds = []; sets = []
    while a:
        x = a.pop(0)
        if x == "--only": only = a.pop(0)
        elif x == "--module": names.append(a.pop(0))
        elif x == "--n": n = int(a.pop(0))
        elif x == "--set": sets.append(a.pop(0))
        else: seeds.append(int(x))
    settings = sim.parse_settings(sets)
    names += [k for k in rules.RULES if only in k]
    T = collections.defaultdict(list); S = collections.defaultdict(list)
    with Pool(2) as p:
        for (name, cls, seed, *_), r in p.imap_unordered(one, [(m, c, s, i, settings) for m in names for c in sim.CLASSES for s in seeds for i in range(n)], 4):
            T[name, cls].append(r); S[name, cls, seed].append(r)
    score = sim.pooled
    rows = sorted((sum(score(T[m, c]) for c in sim.CLASSES) / 3, m) for m in names)
    print("%-32s %7s | %s | failed%% per class     | locked ADA per class | total fee | ms/pay" % ("strategy", "SCORE", " ".join("%7s" % c for c in sim.CLASSES)))
    for s, m in rows:
        t = [sum(T[m, c], collections.Counter()) for c in sim.CLASSES]
        print("%-32s %7.0f | %s | %s | %s | %7.0f | %.1f" % (m, s, " ".join("%7.0f" % score(T[m, c]) for c in sim.CLASSES), " ".join("%6.2f" % (100 * x["failed"] / x["asked"]) for x in t),
              " ".join("%6.1f" % (x["locked"] / x["steps"] / 1e6) for x in t), sum(x["fees"] for x in t) / sum(x["asked"] - x["failed"] for x in t), sum(x["ms"] for x in t) / sum(x["asked"] for x in t)))
    if len(seeds) > 1:
        print("per seed:")
        for s, m in rows[:12]: print("%-32s %s" % (m, " ".join("%7.0f" % (sum(score(S[m, c, d]) for c in sim.CLASSES) / 3) for d in seeds)))
