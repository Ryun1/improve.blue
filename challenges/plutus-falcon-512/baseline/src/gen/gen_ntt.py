"""Writes lib/ntt.ak: the template gen/ntt.ak.in with its zeta tables and n^-1 filled in.

usage (in the baseline's src/): python3 -I gen/gen_ntt.py gen/ntt.ak.in > lib/ntt.ak

zetas[k] = psi^BitRev9(k) mod q for k in 1..511, where psi = 49 is the smallest g with
g^512 = -1 mod q = 12289 (a primitive 1024-th root of unity); NTT uses them in that order, NTT^-1
in reverse, and NTT^-1 scales by n^-1 mod q.
"""
import sys

N, Q = 512, 12289


def bitrev9(k):
    return int(format(k, "09b")[::-1], 2)


PSI = next(g for g in range(2, Q) if pow(g, 512, Q) == Q - 1 and pow(g, 1024, Q) == 1)
ZETAS = [pow(PSI, bitrev9(k), Q) for k in range(N)]
N_INV = pow(N, Q - 2, Q)


def lst(xs, ind="    "):
    """An Aiken list literal, wrapped before 88 columns."""
    out, line = [], ind
    for x in xs:
        piece = f"{x}, "
        if len(line) + len(piece) > 88:
            out.append(line.rstrip())
            line = ind
        line += piece
    out.append(line.rstrip())
    return "[\n" + "\n".join(out) + "\n  ]"


def main(argv):
    if len(argv) != 2:
        sys.exit(__doc__)
    with open(argv[1]) as f:
        t = f.read()
    t = t.replace("@ZETAS_UP@", lst(ZETAS[1:])).replace("@ZETAS_DOWN@", lst(ZETAS[1:][::-1]))
    t = t.replace("@N_INV@", str(N_INV))
    sys.stdout.write(t)


if __name__ == "__main__":
    main(sys.argv)
