"""Games of the lab's strategies, with the costs lab/sim.py gives them, as transcripts (src/transcript.rs), one a line.
   python3 -B make_games.py > games.jsonl                                  the committed file
   python3 -B make_games.py N NAME | cargo run --release --example replay      N wallets a class and setting, full length

The lab counts 36 bytes for every input. An input whose index is above 23 has 37, so a game that spends one with the least fee is
refused by the judge, rightly (reason "fee"): kinds=many makes such games."""
import json, os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../../lab"))
import gen, sim
from one_big import OneBig
from planner import Planner
from simple import HalfAndHalf
RULES = [{}, dict(chain=False), dict(deposits_at_once=False), dict(payee_accounts=True, failed=200_000), dict(kinds="many")]
def assets(a): return [[p.hex(), n.hex(), q] for (p, n), q in sorted(a.items(), key=lambda x: (x[0][0], len(x[0][1]), x[0][1]))]
class Spy:
    def __init__(self, strategy): self.strategy = strategy; self.replies = []
    def pay(self, view, outs):
        tx = self.strategy.pay(view, outs)
        self.replies.append(tx and dict(inputs=list(tx.inputs), change=[[k, c, assets(a)] for k, c, a in tx.change], fee=tx.fee, withdraw=tx.withdraw, deposit=tx.deposit))
        return tx
def game(strategy, cls, name, rules):
    s = gen.Settings(**rules); keys, steps = gen.scenario(cls, name, s); spy = Spy(strategy()); r = sim.play(spy, (keys, steps), s)
    return json.dumps({"class": cls, "settings": dict(change_at_once=s.chain, deposits_at_once=s.deposits_at_once, failed_payment=s.failed), "keys": keys,
        "steps": [dict(arrive=[[k, 0, c, assets(a)] for k, c, a in come], credit=credit, payments=[[[o.address, o.coin, assets(o.assets)] for o in outs] for outs in pays]) for come, credit, pays in steps],
        "replies": spy.replies, "result": dict(ok=True, over=r["over"], sweep=r["sweep"], failed=r["failed"], asked=r["asked"])}, separators=(",", ":"))
if __name__ == "__main__":
    if len(sys.argv) > 1:
        for i in range(int(sys.argv[1])):
            for rules in RULES:
                for cls in gen.CLASSES: print(game([OneBig, Planner, HalfAndHalf][i % 3], cls, "%s/%d" % (sys.argv[2], i), rules), flush=True)
    else:
        for i, rules in enumerate(RULES[:4]):                         # short, and without kinds=many, to keep the file small
            for strategy, cls in ((OneBig, "small"), (Planner, "small"), (HalfAndHalf, "medium")): print(game(strategy, cls, "games/%d" % i, dict(rules, length=(12, 20))))
