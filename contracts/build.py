"""Compile the marketplace to Michelson for origination.

    python build.py ADMIN TREASURY [FEE_BPS] [METADATA_URL]

Writes the code and the initial storage to build/, as Michelson
(marketplace.tz, marketplace_storage.tz) and as Micheline JSON for Taquito
(marketplace.json, marketplace_storage.json). ADMIN should be a multisig; FEE_BPS defaults to 150 (1.5 %).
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

import smartpy as sp  # noqa: E402

from marketplace import marketplace, mtypes  # noqa: E402

if len(sys.argv) < 3:
    sys.exit(__doc__)
admin, treasury = sys.argv[1], sys.argv[2]
fee_bps = int(sys.argv[3]) if len(sys.argv) > 3 else 150
metadata_url = sys.argv[4] if len(sys.argv) > 4 else "ipfs://"
if not 0 <= fee_bps <= 1_000:
    sys.exit("FEE_BPS must be between 0 and 1000")

work = Path(tempfile.mkdtemp(prefix="terrastra-build-"))
os.environ["SMARTPY_OUTPUT_DIR"] = str(work)


@sp.add_test()
def build():
    sc = sp.test_scenario("marketplace", [mtypes, marketplace])
    sc += marketplace.Marketplace(
        sp.address(admin), sp.address(treasury), sp.nat(fee_bps), sp.scenario_utils.metadata_of_url(metadata_url)
    )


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
scenario = work / "marketplace"
for name, target in (
    ("contract.tz", "marketplace.tz"),
    ("contract.json", "marketplace.json"),
    ("storage.tz", "marketplace_storage.tz"),
    ("storage.json", "marketplace_storage.json"),
):
    found = sorted(scenario.glob(f"step_*_cont_0_{name}"))
    if not found:
        sys.exit(f"SmartPy wrote no {name}; see {scenario}/log.txt")
    text = found[-1].read_text()
    if name.endswith(".tz"):
        text = strip_comments(text)
    else:
        text = json.dumps(json.loads(text), separators=(",", ":"))
    (out / target).write_text(text)
shutil.rmtree(work)
print(f"wrote the marketplace code and storage to {out}")
