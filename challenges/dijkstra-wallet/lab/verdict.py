"""verdict.py OUT N NAME,NAME.. [--set NAME=VALUE]... SEED...   one JSON line per scenario; every strategy plays the same ones."""
import json, os, sys, time
from multiprocessing import Pool
import run, sim
def one(j):
    name, cls, seed, i, settings = j; scen = sim.scenario(cls, "%d/%d" % (seed, i), settings); t = time.process_time(); r = sim.play(run.make(name), scen, settings)
    return dict(name=name, cls=cls, seed=seed, i=i, ms=1000 * (time.process_time() - t), **r)
if __name__ == "__main__":
    out, n, names, a = sys.argv[1], int(sys.argv[2]), sys.argv[3].split(","), sys.argv[4:]; sets = []
    while "--set" in a: i = a.index("--set"); sets.append(a[i + 1]); del a[i:i + 2]
    seeds = [int(x) for x in a]; settings = sim.parse_settings(sets)
    with Pool(int(os.environ.get("DW_POOL", 1))) as p, open(out, "w") as f:
        for r in p.imap_unordered(one, [(m, c, s, i, settings) for i in range(n) for s in seeds for c in sim.CLASSES for m in names]): f.write(json.dumps(r) + "\n"); f.flush()
