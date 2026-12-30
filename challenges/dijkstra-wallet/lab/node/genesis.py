"""Gives a new devnet mainnet's fee settings and a start time a few seconds away. usage: genesis.py ENVDIR CARDANO_CLI"""
import datetime, json, os, subprocess, sys
env, cli = sys.argv[1:]
path = lambda name: os.path.join(env, name)
def change(name, f):
    j = json.load(open(path(name))); f(j); json.dump(j, open(path(name), "w"), indent=1)
start = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0) + datetime.timedelta(seconds=15)
def shelley(j):
    j["protocolParams"].update(minFeeA=44, minFeeB=155381, keyDeposit=2000000, maxTxSize=16384, maxBlockBodySize=90112)
    j["systemStart"] = start.strftime("%Y-%m-%dT%H:%M:%SZ")
change("shelley-genesis.json", shelley)
change("byron-genesis.json", lambda j: j.update(startTime=int(start.timestamp())))
run = lambda *a: subprocess.check_output([cli, *a], text=True).strip()
def config(j):
    p = j["Configuration"]["Protocol"]
    p["ShelleyGenesisHash"] = run("hash", "genesis-file", "--genesis", path("shelley-genesis.json"))
    p["ByronGenesisHash"] = run("byron", "genesis", "print-genesis-hash", "--genesis-json", path("byron-genesis.json"))
change("configuration.yaml", config)
