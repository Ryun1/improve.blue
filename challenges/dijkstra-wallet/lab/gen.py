"""Scenarios for the wallet game, drawn from `traffic.json` (see data/README.md for its keys).

scenario(class, seed) -> (keys, steps); a step is (UTxOs arriving, lovelace arriving in the account, payments).

THE BOOKS. The generator plays every scenario itself, with `witness()`: a dull wallet that spends all its ADA in
every transaction and puts it back in one UTxO. A payment is only asked for if that wallet can make it and has
1.5 ADA left over, with real sizes, fees and limits. So every payment of every scenario can be made: `Witness` is a
strategy that never fails, and the tests play it. Nothing is added to a wallet to make a payment possible: if none is
possible, steps go by in which only arrivals come. The books never look at the strategy being scored.

NO HINTS. Arrivals, payments, the length, and the names of tokens come from separate streams, and the arrivals of a
step are drawn before its payments. The number of arrivals does not depend on how many payments the step has. The
streams are SHA-256 in counter mode, because a strategy sees many drawn numbers (policy ids are drawn bytes): from an
ordinary generator such as the Mersenne Twister it could work out the state and with it the whole future. The judge
needs the same, and a seed too long to guess.

HOW THE KEYS OF traffic.json COMBINE. Choices made here, where the data has no answer, are marked *.
- `wallets`: one is drawn, evenly, from those with at least 5 ADA above their min-ADA *. The others (3 in 10 of the
  small ones, few of the rest) can hardly make a payment as they are, and no level balance would let them make 60:
  most have probably just sent nearly everything, which happens to the wallets in the game too. At most 500 of its
  UTxOs, as in the file. Coins are rounded to 2 digits in the file, so each is moved by up to 5% *. At most 8 keys *.
  What is in its staking account is there from the start, and counts as its ADA everywhere here.
  Its UTxOs sit on random keys, as do arrivals *.
- `arrivals_per_payment` x (mean payments in a step) is the mean of a Poisson number of arrivals each step *, a little
  less or more if more or fewer than that have come so far (steps without a payment bring arrivals too).
  `account_share` of the arrivals go to the account instead *. Staking rewards of 1/5000 every 20 steps *.
- `arrival_pool`: each arrival is one of these. If it holds little more ADA than its min-ADA (at most twice) it is
  kept as it is. If it holds more it is income, and the pool's coin says nothing about this wallet, so the amount is
  drawn anew: what a wallet receives is spread like what a wallet pays (`payment_share`) *, with the mean at which
  income equals spending for a wallet that holds what this one started with, times that / what it holds now,
  within a sixth and six times *. So a wallet that sent nearly everything soon has money again, one that has grown
  gets less, and most are above where they started about as often as below. Only what was paid in earlier steps
  decides this, and the wallet can see its own balance, so it gives nothing away.
- `payment_share` is ADA paid by a whole payment / ADA held, by the books, just before; read between quantiles by
  straight lines; cut to what is possible. Several payees split it unevenly at random *. Payments with tokens draw
  from the same quantiles, as they do in the data; every output gets at least its min-ADA.
- `payees` 3 and `token_output_kinds` 10 mean that many or more in the data; here they mean just that many *.
- `burst`: payments in a step. It ends early if the books cannot make one more, or the scenario is over.
- `kinds_moving`: each new kind is one that moves with this chance *, and the first 3 kinds a wallet gets always do,
  so that wallets with few tokens send some, and not always the same *. Only kinds that move are ever sent.
- `kind_repeat`: a wallet's moving kinds get places, first, second, .., when they are first sent; divisible ones
  before those that are one of a kind *. A token payment uses the kind of place i with chance kind_repeat[i]; the last number, meant
  for all later places, goes to the 21st (few wallets ever have more than 20; when kinds arrive, each later place has it whole). If that kind is not held another place is drawn. The chances lean against what has happened so far
  (`steer`), so that the shares come out right in one scenario although kinds run out.
- `token_output` is the chance that an output carries tokens while the wallet holds a kind that moves. Wallets without
  one send none, so the share over all outputs comes out lower; it is not corrected.
- `token_all_many`: the chance that all of a kind is sent if more than one is held, steered the same way, and halved for the
  kind in first place, which is sent again and again *; a single one goes whole. `token_all`, which mixes the two, is not used.
- Kinds in arrivals: each policy is new with chance 0.3 *, less once the wallet holds more kinds than at the start
  (0.3 x (start / now)^2 *), or its tokens would pile up without end; in the starting wallet 0.8 *. Else a kind is
  picked that the wallet has had, 9 times in 10 by its place (what it sends often it receives often, those it ran out
  of first), else at random *; one that is one of a kind only if it has left. Further kinds in the same UTxO are new
  ones of the same policy, less and less often in the same way *. Half of new kinds are one of a kind, the others have
  a typical amount of 10^2 to 10^11 *. An arriving or starting UTxO never exceeds the ledger's 5000 bytes; kinds
  beyond that are left out.
"""
import collections, hashlib, json, math, os, random
from ledger import *
CLASSES = {"small": (1, 5), "medium": (6, 30), "large": (31, 10**9)}
TRAFFIC = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "traffic.json")))
RESERVE = 1_500_000             # what the books keep free after every payment: 1 ADA, and 0.5 ADA for the fee
MOST_UTXOS, MOST_KEYS, MANY = 500, 8, 40
FREE = 5 * ADA                  # a wallet with less than this above its min-ADA cannot play: see `wallets` above
SURE = 3                        # the first kinds a wallet gets always move
Settings = collections.namedtuple("Settings", "chain failed account_share payee_accounts kinds length deposits_at_once ada",
                                  defaults=(True, 1_000_000, .15, False, None, (60, 240), True, None))
# chain: own change can be spent before it confirms; failed: lovelace per payment not made; account_share: of arrivals, to the
# account; payee_accounts: ADA payments to addresses with a stake part go to the payee's account; kinds: "none" | "many" (40 or
# more) | None (as on mainnet); ada: "low" (the quarter of each class's wallets that starts with the least) | None; length: fewest and most payments; deposits_at_once: own deposits can be
# withdrawn by the next transaction (only with chain; without it they wait for the end of the step whatever this says).
# chain, deposits_at_once and failed do not change the scenario; payee_accounts changes only where payments go.
def parse_settings(texts):
    """["chain=no", "failed=200000", "account_share=0.4", "kinds=many", "length=60,120"] -> Settings"""
    yes = {"1": True, "yes": True, "true": True, "0": False, "no": False, "false": False}; read = dict(
        chain=lambda x: yes[x.lower()], failed=int, account_share=float, payee_accounts=lambda x: yes[x.lower()],
        kinds=lambda x: {"none": "none", "many": "many", "any": None}[x], ada=lambda x: {"low": "low", "any": None}[x], length=lambda x: tuple(map(int, x.split(","))),
        deposits_at_once=lambda x: yes[x.lower()])
    made = {}
    for text in texts:
        name, _, value = text.partition("=")
        try: made[name] = read[name](value)
        except (KeyError, ValueError): raise ValueError("no such setting: %s" % text) from None
    s = Settings(**made)
    if len(s.length) != 2 or not 1 <= s.length[0] <= s.length[1] or s.failed < 0 or not 0 <= s.account_share <= 1: raise ValueError("bad settings: %s" % (s,))
    return s

class Stream(random.Random):
    """Random numbers that do not give away the next ones: SHA-256 of the name and a counter."""
    def __new__(cls, name): return super().__new__(cls)
    def __init__(self, name): self.name = hashlib.sha256(name.encode()).digest(); self.count = 0; self.gauss_next = None
    def getrandbits(self, k):
        x = b""
        while 8 * len(x) < k: x += hashlib.sha256(self.name + self.count.to_bytes(8, "big")).digest(); self.count += 1
        return int.from_bytes(x, "big") >> (8 * len(x) - k)
    def random(self): return self.getrandbits(53) / 2**53
def quantile(q, u):
    """The value at u (0 to 1) of a distribution given by evenly spaced quantiles."""
    x = u * (len(q) - 1); i = min(int(x), len(q) - 2); return q[i] + (q[i + 1] - q[i]) * (x - i)
def poisson(r, mean):
    n = 0; x = r.random(); limit = math.exp(-mean)
    while x > limit: x *= r.random(); n += 1
    return n
def steer(target, n, hits): return min(1., max(0., target + (target * n - hits) / 10))   # the chance of one more hit after `hits` in n

# ---- the books' wallet
def witness(utxos, least, account, outs, ask=None):
    """A transaction by a wallet that joins all its ADA in one UTxO, or None. It spends the 250 largest ADA-only UTxOs, the token
    UTxOs that it needs (most of the kind first) and those with ADA to spare while there is room, and withdraws the whole
    account. With `ask`, (total, weights): first gives outs their coins, total or as much as leaves RESERVE; returns (tx, outs)."""
    ids = sorted((i for i, u in utxos.items() if not u[2]), key=lambda i: (-utxos[i][1], i))[:250]; left = collections.Counter(); want = collections.Counter()
    for o in outs: want.update(o.assets)
    held = [i for i, u in utxos.items() if u[2]]
    for k, q in want.items():
        for i in sorted((i for i in held if k in utxos[i][2]), key=lambda i: (-utxos[i][2][k], i)):
            if left[k] >= q: break
            if i not in ids: ids.append(i); left.update(utxos[i][2])
        if left[k] < q: return None
    room = 11000 - 36 * len(ids) - 60 * len(outs) - value_size(0, left); taken = set(ids)
    for i in sorted((i for i in held if i not in taken and utxos[i][1] - least[i] >= 300_000), key=lambda i: (least[i] - utxos[i][1], i)):
        room -= 100 + value_size(0, utxos[i][2])
        if room < 0: break
        ids.append(i); left.update(utxos[i][2])
    if not ids: return None
    left.subtract(want); groups = pack({k: q for k, q in left.items() if q}); change = [(0, least_coin(g), g) for g in groups]
    keys = len({utxos[i][0] for i in ids}); have = sum(utxos[i][1] for i in ids) + account - sum(c for _, c, _ in change)
    rest = [output_size(c, g) for _, c, g in change] + [output_size(have, {})]          # the ADA left is at most `have`
    if ask:
        total, weights = ask; base = [least_coin(o.assets, o.address) for o in outs]
        most = have - RESERVE - min_fee(tx_size(len(ids), pay_sizes([o._replace(coin=max(have, 0)) for o in outs]) + rest, 2**31, keys, account)) - sum(base)
        if most < 0: return None
        extra = [max(0, int(total * w) - b) for w, b in zip(weights, base)]
        if sum(extra) > most: extra = [x * most // sum(extra) for x in extra]
        outs = [o._replace(coin=b + x) for o, b, x in zip(outs, base, extra)]
    have -= sum(o.coin for o in outs); size = tx_size(len(ids), pay_sizes(outs) + rest, 2**31, keys, account); fee = min_fee(size)
    if size > MAX_TX or have - fee < least_coin({}): return None
    tx = Tx(tuple(ids), tuple(change) + ((0, have - fee, {}),), fee, account, 0)
    return (tx, outs) if ask else tx
class Witness:
    """The books' wallet as a strategy: no scenario has a payment that it cannot make."""
    def pay(self, v, outs): return witness(v.utxos, v.least, v.account, outs)

# ---- tokens
class Tokens:
    """The kinds a wallet has had: which move, their places, and how much of each it holds by the books."""
    def __init__(self, traffic, cls, names):
        self.names = names; self.moving = traffic["kinds_moving"][cls]; self.repeat = traffic["kind_repeat"]; self.all = traffic["token_all_many"]
        self.typical = {}; self.moves = set(); self.held = collections.Counter(); self.place = []; self.used = collections.Counter(); self.payments = self.sent = self.whole = 0
    def new(self, r, policy=None):
        nft = r.random() < .5; k = (policy or self.names.randbytes(28), self.names.randbytes(self.names.randint(4, 24) if nft else self.names.randint(3, 12)))
        if r.random() < self.moving or len(self.typical) < SURE: self.moves.add(k)
        self.typical[k] = 0 if nft else 10**r.uniform(2, 11); return k
    def weights(self, places):
        """How likely each place is to be used by the next token payment."""
        last = len(self.repeat) - 1; later = self.repeat[last] / max(1, len(self.place) - last)
        return [steer(self.repeat[i] if i < last else later, self.payments, self.used[self.place[i]] if i < len(self.place) else 0) for i in places]
    def known(self, r):
        """A kind that the wallet has had, to arrive again, or None. A one-of-a-kind token cannot while it is here."""
        if self.place and r.random() < .9:
            places = [i for i, k in enumerate(self.place) if not self.held[k]] or range(len(self.place))
            w = [self.repeat[min(i, len(self.repeat) - 1)] for i in places]
            k = self.place[r.choices(places, w)[0] if sum(w) else places[0]]
            if self.typical[k] or not self.held[k]: return k
        again = [k for k, q in self.typical.items() if q or not self.held[k]]; return r.choice(again) if again else None
    def bundle(self, r, kinds, policies, fresh):
        """The assets of one UTxO from outside."""
        a = {}; size = 40; policies = min(kinds, max(1, policies)); base = []
        for i in range(kinds):
            more = i >= policies; k = None if r.random() < (fresh / .3 if more else fresh) else self.known(r)
            if k is None or k in a: k = self.new(r, r.choice(base) if more else None)
            q = max(1, int(self.typical[k] * r.lognormvariate(0, 1))); size += 32 * (k[0] not in base) + blen(len(k[1])) + 9
            if a and size > MAX_VALUE:
                if k not in self.held: del self.typical[k]; self.moves.discard(k)
                break
            base.append(k[0]); a[k] = a.get(k, 0) + q; self.held[k] += q
        return a
    def fresh(self):
        """The chance that an arriving policy is new, falling with the square of the kinds held once there are more than at the start."""
        return .3 * min(1, self.start / max(1, sum(q > 0 for q in self.held.values()))) ** 2
    def draw(self, r, n):
        """Up to n kinds for one output of a payment, and how much of each; the held amounts are not changed."""
        out = {}; taken = {k for k in self.moves if not self.held[k]}
        for _ in range(n):
            w = self.weights(range(len(self.repeat))); i = r.choices(range(len(w)), w)[0] if sum(w) > 0 and r.random() < sum(w) else len(w); k = None
            if i < len(self.place) and self.place[i] not in taken: k = self.place[i]
            else:
                new = [k for k in self.moves if k not in taken and k not in self.place]; new = [k for k in new if self.typical[k]] or new
                old = [j for j, k in enumerate(self.place) if k not in taken]
                if new and (i >= len(self.place) or not old): k = r.choice(sorted(new))
                elif old: w = self.weights(old); k = self.place[r.choices(old, w)[0] if sum(w) > 0 else r.choice(old)]
                else: break
            taken.add(k); q = self.held[k]
            out[k] = q if q == 1 or r.random() < steer(self.all, self.sent, self.whole) * (.5 if k in self.place[:1] else 1) else r.randint(1, q - 1)
        return out
    def send(self, payment):
        """Enter a payment: a list of outputs' assets."""
        total = collections.Counter()
        for a in payment: total.update(a)
        for k, q in total.items():
            if k not in self.place: self.place.insert(next((i for i, x in enumerate(self.place) if self.typical[k] and not self.typical[x]), len(self.place)), k)
            self.used[k] += 1 / len(total); self.sent += self.held[k] > 1; self.whole += q == self.held[k] > 1; self.held[k] -= q
        self.payments += bool(total)

# ---- the scenario
def scenario(cls, seed, settings=Settings(), fork=None, traffic=TRAFFIC, books=None):
    """fork=(t, salt): the payments from step t on are drawn from another stream; only tests use it. books: a list that gets
    (ADA, assets) held by the books at the start and after every payment; only tests use it."""
    name = "dijkstra-wallet:%s:%s:" % (cls, seed); start, arrive, pay = (Stream(name + x) for x in ("wallet", "arrivals", "payments"))
    keys, first, funds, tokens = opening(start, cls, settings, traffic, Stream(name + "names")); utxos = {}; least = {}; made = account = 0
    length = Stream(name + "length").randint(*settings.length)
    def add(u):
        nonlocal made
        utxos[made] = u; least[made] = least_coin(u[2]); made += 1
    def note():
        if books is not None: books.append((sum(u[1] for u in utxos.values()) + account, +tokens.held))
    for u in first: add(u)
    account = funds; note(); burst = sorted((int(k), p) for k, p in traffic["burst"].items()); each = traffic["arrivals_per_payment"][cls]; often = sum(k * p for k, p in burst) / sum(p for _, p in burst)
    income = Income(sum(u[1] for u in first) + funds, sum(least[i] for i in utxos if utxos[i][2]), cls, settings, traffic)
    steps = [(first, funds, [])]; n = idle = came = 0
    while n < length:
        t = len(steps); come = []; credit = income.level // 5000 if t % 20 == 0 else 0; pays = []
        if fork and t == fork[0]: pay = Stream(name + "payments:%s" % fork[1])
        many = poisson(arrive, each * often * min(2, max(.2, 1 + (each * n - came) / 5))); came += many
        have = sum(u[1] for u in utxos.values()) + account
        for _ in range(many):
            coin, kinds, policies = arrive.choice(income.pool); direct = arrive.random() < settings.account_share; amount = income.amount(arrive, have)
            if direct: credit += amount; continue
            a = tokens.bundle(arrive, kinds, policies, tokens.fresh()) if kinds and settings.kinds != "none" else {}
            come.append((arrive.randrange(keys), max(least_coin(a), amount if income.free(coin, kinds, policies) else coin), a))
        for u in come: add(u)
        account += credit
        for _ in range(min(pick(pay, burst), length - n)):
            made_it = payment(pay, cls, utxos, least, account, tokens, traffic, settings)
            if not made_it: break
            tx, outs = made_it; pays.append(outs); tokens.send([o.assets for o in outs]); account = 0; n += 1
            for i in tx.inputs: del utxos[i], least[i]
            for u in tx.change: add(u)
            note()
        steps.append((come, credit, pays)); idle = 0 if pays else idle + 1
        if idle > 5000: raise RuntimeError("no payment is possible in %s" % name)
    return keys, steps
def pick(r, table): return r.choices([k for k, _ in table], [p for _, p in table])[0]

def rough(kinds, policies): return (160 + 65 + (3 if kinds else 0) + 32 * policies + 18 * kinds) * 4310      # the min-ADA of a UTxO, about
def able(w): return w["account"] + sum(c - rough(k, p) for c, k, p in w["utxos"]) >= FREE
def opening(r, cls, settings, traffic, names):
    """(keys, UTxOs, lovelace in the account, tokens) at the start."""
    choices = [w for w in traffic["wallets"][cls] if able(w)] or traffic["wallets"][cls]; tokens = Tokens(traffic, cls, names)
    if settings.ada == "low": choices = sorted(choices, key=lambda w: w["account"] + sum(u[0] for u in w["utxos"]))[:(len(choices) + 3) // 4]
    if settings.kinds == "many": choices = [w for w in choices if sum(u[1] for u in w["utxos"]) >= MANY] or choices
    w = r.choice(choices); keys = max(1, min(w["addresses"], MOST_KEYS)); shape = [list(u) for u in w["utxos"]]
    if len(shape) > MOST_UTXOS: shape = r.sample(shape, MOST_UTXOS)
    if settings.kinds == "none": shape = [[c, 0, 0] for c, _, _ in shape]
    utxos = []
    for coin, kinds, policies in shape:
        a = tokens.bundle(r, kinds, policies, .8) if kinds else {}
        utxos.append((r.randrange(keys), max(least_coin(a), int(coin * r.uniform(.95, 1.05))), a))
    while settings.kinds == "many" and len(tokens.typical) < MANY:       # no such wallet in the class, or kinds that came twice
        i = r.randrange(len(utxos)); k, c, a = utxos[i]; b = tokens.bundle(r, min(5, MANY - len(tokens.typical)), 5, 1.); a = {**a, **b}
        if value_size(2**63, a) <= MAX_VALUE: utxos[i] = (k, max(c, least_coin(a)), a)
        else: utxos.append((k, least_coin(b), b))
    funds = int(w["account"] * r.uniform(.95, 1.05)) if w["account"] else 0
    tokens.start = max(SURE, len(tokens.held)); return keys, utxos, funds, tokens

class Income:
    """What arrives from others, matched to what a wallet that keeps `held` lovelace spends."""
    def __init__(self, held, locked, cls, settings, traffic):
        self.level = max(held, locked + FREE); self.share = traffic["payment_share"][cls]; self.pool = [tuple(u) for u in traffic["arrival_pool"][cls]]
        grid = [quantile(self.share, (i + .5) / 200) for i in range(200)]; free = self.level - locked - RESERVE
        spend = 200_000 + sum(max(ADA, min(s * self.level, free)) for s in grid) / 200       # a payment and its fee
        self.any = not any(coin > 2 * rough(k, p) for coin, k, p in self.pool); n = len(self.pool); direct = settings.account_share; each = traffic["arrivals_per_payment"][cls]
        paying = sum(self.free(*u) for u in self.pool) / n * (1 - direct) + direct; dust = sum(u[0] for u in self.pool if not self.free(*u) and not u[1]) / n * (1 - direct)
        self.mean = max(ADA, (spend / each - dust) / paying); self.average = sum(grid) / 200
    def free(self, coin, kinds, policies): return self.any or coin > 2 * rough(kinds, policies)
    def amount(self, r, have): return max(least_coin({}), int(self.mean * min(6, max(1 / 6, self.level / max(1, have))) * quantile(self.share, r.random()) / self.average))

def payment(r, cls, utxos, least, account, tokens, traffic, settings):
    """(the books' transaction, outputs) of one payment, or None if the books could not make even a small one."""
    count = pick(r, sorted((int(k), p) for k, p in traffic["payees"].items())); kinds = sorted((int(k), p) for k, p in traffic["token_output_kinds"].items())
    total = quantile(traffic["payment_share"][cls], r.random()) * (sum(u[1] for u in utxos.values()) + account); weights = [r.random() + .1 for _ in range(count)]
    outs = []; later = tokens.held.copy(); real = tokens.held
    for i in range(count):
        a = {}; address = 29 if r.random() < traffic["no_stake_part"] else 57
        if settings.kinds != "none" and r.random() < traffic["token_output"]:
            tokens.held = later; a = tokens.draw(r, pick(r, kinds)); tokens.held = real; later.subtract(a)
        outs.append(Out(address, 0, a))
    share = sum(weights) or 1; weights = [w / share for w in weights]
    tries = [outs]
    if any(o.assets for o in outs):                         # tokens spread over too many UTxOs for one transaction: what one UTxO has, or none
        best = {k: max(u[2].get(k, 0) for u in utxos.values()) for o in outs for k in o.assets}
        one = [o._replace(assets={k: min(q, best[k]) for k, q in o.assets.items()}) for o in outs]
        if all(sum(o.assets.get(k, 0) for o in one) <= best[k] for k in best): tries.append(one)
        tries.append([o._replace(assets={}) for o in outs])
    for outs in tries + [[outs[0]._replace(assets={})]]:
        done = witness(utxos, least, account, outs, (total, weights[:len(outs)]))
        if done: break
    else: return None
    tx, outs = done
    if settings.payee_accounts: outs = [o._replace(address=0) if o.address == 57 and not o.assets else o for o in outs]
    return tx, outs
