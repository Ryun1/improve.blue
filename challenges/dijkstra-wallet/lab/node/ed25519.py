"""Pure-Python RFC 8032 Ed25519 (throwaway devnet keys only)."""
import hashlib
p=2**255-19; L=2**252+27742317777372353535851937790883648493
d=-121665*pow(121666,p-2,p)%p; I=pow(2,(p-1)//4,p)
def _x(y):
    xx=(y*y-1)*pow(d*y*y+1,p-2,p)%p; x=pow(xx,(p+3)//8,p)
    if (x*x-xx)%p: x=x*I%p
    return p-x if x&1 else x
By=4*pow(5,p-2,p)%p; Bx=_x(By); B=(Bx,By,1,Bx*By%p)
def add(P,Q):
    A=(P[1]-P[0])*(Q[1]-Q[0])%p; b=(P[1]+P[0])*(Q[1]+Q[0])%p; C=2*P[3]*Q[3]*d%p; D=2*P[2]*Q[2]%p
    E,F,G,H=b-A,D-C,D+C,b+A
    return (E*F%p,G*H%p,F*G%p,E*H%p)
def mul(s,P):
    Q=(0,1,1,0)
    while s:
        if s&1: Q=add(Q,P)
        P=add(P,P); s>>=1
    return Q
def enc(P):
    z=pow(P[2],p-2,p); x=P[0]*z%p; y=P[1]*z%p
    return (y|((x&1)<<255)).to_bytes(32,'little')
def _exp(sk):
    h=hashlib.sha512(sk).digest(); a=int.from_bytes(h[:32],'little')&((1<<254)-8)|(1<<254)
    return a,h[32:]
def pub(sk): return enc(mul(_exp(sk)[0],B))
def sign(sk,m):
    a,pre=_exp(sk); A=enc(mul(a,B)); r=int.from_bytes(hashlib.sha512(pre+m).digest(),'little')%L; R=enc(mul(r,B))
    k=int.from_bytes(hashlib.sha512(R+A+m).digest(),'little')%L
    return R+((r+k*a)%L).to_bytes(32,'little')
if __name__=='__main__':
    sk=bytes.fromhex('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60')
    assert pub(sk).hex()=='d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a'
    assert sign(sk,b'').hex()=='e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b'
    print('ed25519 test vector ok')
