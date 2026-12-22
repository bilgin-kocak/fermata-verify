"""Write, or check, contracts/artifacts/ScoreAnchor.json from arc-forge's build output.

    arc-forge build && python3 scripts/artifact.py            write the artifact
    arc-forge build && python3 scripts/artifact.py --check    CI: the committed one is this build's

The anchor tool (buyer/src/anchor.ts) deploys the committed artifact and checks the deployed code
against it, so anyone can rebuild the source with the pinned compiler and compare.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parents[1]
SOURCE = HERE / "src" / "ScoreAnchor.sol"
BUILT = HERE / "out" / "ScoreAnchor.sol" / "ScoreAnchor.json"
ARTIFACT = HERE / "artifacts" / "ScoreAnchor.json"


def artifact() -> dict:
    built = json.loads(BUILT.read_text())
    metadata = built["rawMetadata"] if "rawMetadata" in built else built["metadata"]
    if isinstance(metadata, str):
        metadata = json.loads(metadata)
    settings = metadata["settings"]
    return {
        "contract": "ScoreAnchor",
        "source": "contracts/src/ScoreAnchor.sol",
        "source_sha256": hashlib.sha256(SOURCE.read_bytes()).hexdigest(),
        "compiler": {
            "solc": metadata["compiler"]["version"],
            "evm_version": settings["evmVersion"],
            "optimizer_runs": settings["optimizer"]["runs"],
        },
        "abi": built["abi"],
        "bytecode": built["bytecode"]["object"],
        "deployed_bytecode": built["deployedBytecode"]["object"],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="fail if the committed artifact differs")
    args = parser.parse_args()
    text = json.dumps(artifact(), indent=2) + "\n"
    if args.check:
        if not ARTIFACT.exists() or ARTIFACT.read_text() != text:
            print(f"{ARTIFACT} is not this build's output: run scripts/artifact.py and commit it", file=sys.stderr)
            return 1
        print(f"{ARTIFACT.name} matches the build")
        return 0
    ARTIFACT.parent.mkdir(parents=True, exist_ok=True)
    ARTIFACT.write_text(text)
    print(f"wrote {ARTIFACT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
