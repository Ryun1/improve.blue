"""Self-test of model.py against Python's hashlib (SHA-3 and SHAKE)."""
import hashlib
import random

from model import sponge

rng = random.Random(1)
for n in list(range(0, 300)) + [1000, 2000]:
    m = bytes(rng.randrange(256) for _ in range(n))
    assert sponge(m, 144, 0x06, 28) == hashlib.sha3_224(m).digest()
    assert sponge(m, 136, 0x06, 32) == hashlib.sha3_256(m).digest()
    assert sponge(m, 104, 0x06, 48) == hashlib.sha3_384(m).digest()
    assert sponge(m, 72, 0x06, 64) == hashlib.sha3_512(m).digest()
    assert sponge(m, 168, 0x1F, 500) == hashlib.shake_128(m).digest(500)
    assert sponge(m, 136, 0x1F, 300) == hashlib.shake_256(m).digest(300)
print("model.py agrees with hashlib on 302 lengths")
