"""Compile the contracts to Michelson for origination.

    python build.py CONTRACT [name=value ...]
    python build.py all            # every contract, with placeholder addresses (for CI)

    marketplace     admin= treasury= [fee_bps=150]
    collection      admin= [open=false] [name=]      open=true lets anyone create tokens
    drops           admin= treasury= [fee_bps=250]
    registry        admin=
    property_token  admin= registry= [name=]
    rent            admin=
    multisig        signers=tz1..,tz1.. threshold=

Any contract takes metadata=ipfs://... for its TZIP-16 metadata; without it, a
short description is stored on-chain, with homepage= if given. `admin` should be a multisig.

Writes build/CONTRACT.tz and build/CONTRACT_storage.tz (for octez-client) and
the same as Micheline JSON (.json, for Taquito; see apps/api/scripts/deploy.ts).
"""

import json
import os
import shutil
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
# SmartPy writes module paths unquoted into its own format, so a path with a
# space in it breaks the import: work from this folder and load the modules
# by a relative path. Its engine starts on import, so do this first.
os.chdir(HERE)
sys.path[0] = "."

NAMES = ["marketplace", "collection", "drops", "registry", "property_token", "rent", "multisig"]
PLACEHOLDER = "tz1burnburnburnburnburnburnburjAYjjX"

if len(sys.argv) < 2 or sys.argv[1] not in [*NAMES, "all"]:
    sys.exit(__doc__)
contract = sys.argv[1]

if contract == "all":
    import subprocess

    for name in NAMES:
        subprocess.run(
            [sys.executable, "build.py", name, f"admin={PLACEHOLDER}", f"treasury={PLACEHOLDER}", f"registry={PLACEHOLDER}", f"signers={PLACEHOLDER}", "threshold=1"],
            check=True,
        )
    sys.exit()

args = dict(a.split("=", 1) for a in sys.argv[2:])


def need(name):
    return args.get(name) or sys.exit(f"{contract} needs {name}=\n{__doc__}")


work = Path(tempfile.mkdtemp(prefix="terrastra-build-"))
os.environ["SMARTPY_OUTPUT_DIR"] = str(work)

import smartpy as sp  # noqa: E402

DESCRIPTIONS = {
    "marketplace": ("Terrastra marketplace", "Listings, offers and cart purchases with creator royalties.", []),
    "collection": ("Terrastra collection", "Art and game items.", ["TZIP-012"]),
    "drops": ("Terrastra drops", "Timed primary sales with a limit per wallet.", []),
    "registry": ("Terrastra allowlist registry", "Verification tier and expiry per address. Holds no personal data.", []),
    "property_token": ("Terrastra property units", "Units that only verified addresses can hold.", ["TZIP-012", "TZIP-026"]),
    "rent": ("Terrastra rent", "Rent shares collected by the holders of property units.", []),
    "multisig": ("Terrastra multisig", "Administers the Terrastra contracts.", []),
}


def metadata():
    if "metadata" in args:
        return sp.scenario_utils.metadata_of_url(args["metadata"])
    name, description, interfaces = DESCRIPTIONS[contract]
    content = {
        "name": args.get("name", name),
        "description": description,
        "version": "1.0.0",
        "interfaces": ["TZIP-016", *interfaces],
        **({"homepage": args["homepage"]} if "homepage" in args else {}),
        "source": {"tools": ["SmartPy 0.25.3"]},
    }
    return sp.big_map(
        {"": sp.scenario_utils.bytes_of_string("tezos-storage:content"), "content": sp.scenario_utils.bytes_of_string(json.dumps(content))}
    )


def fee(default):
    bps = int(args.get("fee_bps", default))
    if not 0 <= bps <= 1_000:
        sys.exit("fee_bps must be between 0 and 1000")
    return sp.nat(bps)


def instance():
    if contract == "multisig":
        from multisig import msig_types, multisig

        signers = {sp.address(a) for a in need("signers").split(",")}
        return multisig.Multisig(signers, sp.nat(int(need("threshold"))), metadata())
    admin = sp.address(need("admin"))
    if contract == "marketplace":
        from marketplace import marketplace, mtypes

        return marketplace.Marketplace(admin, sp.address(need("treasury")), fee(150), metadata())
    if contract == "collection":
        from collection import collection, ctypes, main

        return collection.Collection(admin, metadata(), args.get("open", "false") == "true")
    if contract == "drops":
        from drops import drops, dtypes

        return drops.Drops(admin, sp.address(need("treasury")), fee(250), metadata())
    if contract == "registry":
        from registry import registry, rtypes

        return registry.Registry(admin, metadata())
    if contract == "property_token":
        from property_token import property_token, ptypes, t

        return property_token.PropertyToken(admin, sp.address(need("registry")), metadata())
    from rent import rent, rent_types

    return rent.Rent(admin, metadata())


@sp.add_test()
def build():
    sc = sp.test_scenario(contract)
    sc += instance()


def strip_comments(michelson):
    """Drop SmartPy's stack comments (# to the end of a line, outside strings)."""
    lines = []
    for line in michelson.splitlines():
        in_string = False
        for i, ch in enumerate(line):
            if ch == '"' and (i == 0 or line[i - 1] != "\\"):
                in_string = not in_string
            elif ch == "#" and not in_string:
                line = line[:i]
                break
        if line.strip():
            lines.append(line.rstrip())
    return "\n".join(lines) + "\n"


out = HERE / "build"
out.mkdir(exist_ok=True)
scenario = work / contract
for name, target in (
    ("contract.tz", f"{contract}.tz"),
    ("contract.json", f"{contract}.json"),
    ("storage.tz", f"{contract}_storage.tz"),
    ("storage.json", f"{contract}_storage.json"),
):
    found = sorted(scenario.glob(f"step_*_cont_0_{name}"))
    if not found:
        sys.exit(f"SmartPy wrote no {name}; see {scenario}/log.txt")
    text = found[-1].read_text()
    if name.endswith(".tz"):
        if "# Error" in text:
            # SmartPy reports some compile errors only as comments in the output.
            sys.exit(f"{contract} did not compile cleanly; see {found[-1]}")
        text = strip_comments(text)
    else:
        text = json.dumps(json.loads(text), separators=(",", ":"))
    (out / target).write_text(text)
shutil.rmtree(work)
print(f"wrote {contract} to {out}")
