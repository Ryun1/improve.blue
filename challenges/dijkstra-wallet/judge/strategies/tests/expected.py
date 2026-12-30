"""What the lab's strategies do in 300 games, 100 a class, and the planner in 570, for the tests here and in ../../baseline-tests.
   python3 -B expected.py > expected.txt                            the committed file, in 20 minutes
   python3 -B expected.py STRATEGY FROM TO >> part.txt              some of its lines
   python3 -B expected.py dump STRATEGY FROM TO > games.jsonl       those games as transcripts, to find a first difference
A line: strategy, class, number of the game (its scenario is named ports/NUMBER), cost, payments, payments not made, inputs' highest
index, and the first 12 digits of the SHA-256 of the transactions as text (tests/common/mod.rs writes the same).

The lab sorts kinds of token by policy and name, byte by byte. The ledger's order has the shorter name first, and `AssetId` is
ordered like that, so the lab's strategies are shown names that sort as the ledger's do. Nothing else is changed."""
import hashlib, json, os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../../lab"))
import gen, sim
from one_big import OneBig
from planner import Planner
from rules import RandomImprove, Rule
from simple import HalfAndHalf
STRATEGIES = {"one-big": OneBig, "half-and-half": HalfAndHalf, "largest-first": lambda: Rule("largest"), "random-improve": RandomImprove, "planner": Planner}
GAMES = {"planner": 190}         # a class; 100 for the others
class Name(bytes):
    def __lt__(self, other): return (len(self), bytes(self)) < (len(other), bytes(other))
def named(a): return {(p, Name(n)): q for (p, n), q in a.items()}
def bare(a): return {(p, bytes(n)): q for (p, n), q in a.items()}
def by_name(a): return sorted(((p.hex(), n.hex(), q) for (p, n), q in a.items()), key=lambda x: (x[0], len(x[1]), x[1]))
class Spy:
    """Plays a strategy, and keeps its transactions and the index of every UTxO that it spends."""
    def __init__(self, strategy): self.strategy = strategy; self.replies = []; self.names = {}; self.index = 0; self.made = {}; self.coming = []; self.last = -1
    def pay(self, v, outs):
        new = [i for i in v.utxos if i > self.last]                    # what the last transaction made comes first, then what arrived
        for i, place in zip(new, self.coming): self.made[i] = place
        self.coming = []; self.last = max(v.utxos, default=self.last)
        for i in v.utxos:
            if i not in self.names: self.names[i] = named(v.utxos[i][2])
        v = v._replace(utxos={i: (k, c, dict(self.names[i])) for i, (k, c, _) in v.utxos.items()}, pending=[(k, c, named(a)) for k, c, a in v.pending])
        tx = self.strategy.pay(v, [o._replace(assets=named(o.assets)) for o in outs])
        if tx:
            tx = tx._replace(change=tuple((k, c, bare(a)) for k, c, a in tx.change)); self.coming = [len(outs) + j for j in range(len(tx.change))]
            self.index = max([self.index] + [self.made.get(i, 0) for i in tx.inputs])
        self.replies.append(tx); return tx
def text(tx):
    """Inputs in order of id: the order in which a strategy names them means nothing."""
    if tx is None: return "none\n"
    change = "".join(" %d:%d%s" % (k, c, "".join("+%s.%s=%d" % x for x in by_name(a))) for k, c, a in tx.change)
    return "%s fee %d withdraw %d deposit %d%s\n" % (",".join(map(str, sorted(tx.inputs))), tx.fee, tx.withdraw, tx.deposit, change)
def play(strategy, cls, i):
    scenario = gen.scenario(cls, "ports/%d" % i); spy = Spy(STRATEGIES[strategy]()); return scenario, spy, sim.play(spy, scenario)
def line(strategy, cls, i):
    _, spy, r = play(strategy, cls, i); digest = hashlib.sha256("".join(map(text, spy.replies)).encode()).hexdigest()[:12]
    print(strategy, cls, i, r["cost"], r["asked"], r["failed"], spy.index, digest, flush=True)
def dump(strategy, cls, i):
    (keys, steps), spy, r = play(strategy, cls, i)
    print(json.dumps({"class": cls, "settings": dict(change_at_once=True, deposits_at_once=True, failed_payment=sim.FAILED), "keys": keys,
        "steps": [dict(arrive=[[k, 0, c, by_name(a)] for k, c, a in come], credit=credit, payments=[[[o.address, o.coin, by_name(o.assets)] for o in outs] for outs in pays]) for come, credit, pays in steps],
        "replies": [tx and dict(inputs=list(tx.inputs), change=[[k, c, by_name(a)] for k, c, a in tx.change], fee=tx.fee, withdraw=tx.withdraw, deposit=tx.deposit) for tx in spy.replies],
        "result": dict(ok=True, over=r["over"], sweep=r["sweep"], failed=r["failed"], asked=r["asked"])}, separators=(",", ":")), flush=True)
if __name__ == "__main__":
    a = sys.argv[1:]; write = dump if a[:1] == ["dump"] else line; a = a[write is dump:]
    for name in [a[0]] if a else STRATEGIES:
        for i in range(int(a[1]), int(a[2])) if a else range(GAMES.get(name, 100)):
            for cls in gen.CLASSES: write(name, cls, i)
