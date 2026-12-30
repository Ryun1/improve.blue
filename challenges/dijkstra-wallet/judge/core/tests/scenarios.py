"""Hashes of the lab's scenarios, for tests/scenarios.rs and examples/scenarios.rs.
   python3 -B scenarios.py > scenarios.txt                      the committed file
   python3 -B scenarios.py FROM TO PREFIX [SETTING..]           others, in the same form
   python3 -B scenarios.py dump CLASS NAME [SETTING..]          one scenario as text, to find a first difference
A line: settings joined by + or -, class, prefix, number of the first; then for the names prefix/number, one after the other, the first
8 digits of the SHA-256 of the text. Settings are those of gen.parse_settings."""
import hashlib, os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../../lab"))
import gen
PLAIN, OTHERS = 200, 20
SETTINGS = (["account_share=0"], ["account_share=0.4"], ["payee_accounts=yes"], ["kinds=none"], ["kinds=many"], ["length=5,30"], ["length=300,300"], ["ada=low"],
            ["account_share=1", "payee_accounts=yes", "kinds=many", "length=1,40"])
def text(cls, name, settings):
    keys, steps = gen.scenario(cls, name, gen.parse_settings(settings)); out = ["keys %d" % keys]
    assets = lambda a: "".join(" %s.%s=%d" % (p.hex(), n.hex(), q) for (p, n), q in sorted(a.items(), key=lambda x: (x[0][0], len(x[0][1]), x[0][1])))
    for come, credit, pays in steps:
        out.append("step %d" % credit); out += ["arrive %d %d%s" % (k, c, assets(a)) for k, c, a in come]
        for outs in pays: out.append("pay"); out += ["to %d %d%s" % (o.address, o.coin, assets(o.assets)) for o in outs]
    return "\n".join(out) + "\n"
def line(cls, prefix, first, last, settings):
    print("+".join(settings) or "-", cls, prefix, first, *(hashlib.sha256(text(cls, "%s/%d" % (prefix, i), settings).encode()).hexdigest()[:8] for i in range(first, last)), flush=True)
if __name__ == "__main__":
    a = sys.argv[1:]
    if a and a[0] == "dump": sys.stdout.write(text(a[1], a[2], a[3:]))
    elif a:
        for i in range(int(a[0]), int(a[1]), 10):
            for cls in gen.CLASSES: line(cls, a[2], i, min(i + 10, int(a[1])), a[3:])
    else:
        for cls in gen.CLASSES:
            line(cls, "plain", 0, PLAIN, [])
            for s in SETTINGS: line(cls, "whatif", 0, OTHERS, s)
