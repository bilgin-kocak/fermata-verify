"""The run's secret seed, its public commitment, and the two things drawn from it.

One 32-byte seed, kept in ``data/private/seed.hex`` until publication. ``docs/PROTOCOL.md`` and
``config/protocol.json`` carry ``sha256(seed)``; publishing the seed later lets anyone check the
commitment, redraw the questions from the snapshot and recompute which calls were sampled.

* Questions: ``random.Random`` seeded with ``sha256(QUESTION_DOMAIN || seed)`` read as a big-endian
  integer, so the question draw and the call sample never share a hash input.
* Sampled proofs: call n (1-based, in the run's call plan) is sampled when the first 4 bytes of
  ``sha256(seed || n as a big-endian u32)``, read as a big-endian u32, are a multiple of k. With
  k = 1 every call is sampled. This is the rule of fermata-stellar's docs/session-escrow.md
  (github.com/bilgin-kocak/fermata-stellar at c5d99a52d66276b23b2d52c6dbc93e7f44289e5c), with one
  seed for the whole run instead of one per batch.
* Call order: within a repetition, calls run in ascending ``order_key(seed, n)``.
"""

from __future__ import annotations

import hashlib
import random
import re
import secrets
from pathlib import Path

SEED_BYTES = 32
QUESTION_DOMAIN = b"fermata-verify/questions/v1\x00"
ORDER_DOMAIN = b"fermata-verify/order/v1\x00"
_HEX = re.compile(r"^[0-9a-f]{64}$")


def new_seed() -> bytes:
    return secrets.token_bytes(SEED_BYTES)


def write_new_seed(path: Path) -> bytes:
    """Create the seed file. Refuses to replace an existing seed."""
    if path.exists():
        raise FileExistsError(f"{path} exists; the seed is fixed once made")
    path.parent.mkdir(parents=True, exist_ok=True)
    seed = new_seed()
    path.write_text(seed.hex() + "\n")
    path.chmod(0o600)
    return seed


def read_seed(path: Path) -> bytes:
    text = path.read_text().strip()
    if not _HEX.match(text):
        raise ValueError(f"{path}: expected 64 lowercase hex characters")
    return bytes.fromhex(text)


def commitment(seed: bytes) -> str:
    if len(seed) != SEED_BYTES:
        raise ValueError(f"seed must be {SEED_BYTES} bytes")
    return hashlib.sha256(seed).hexdigest()


def question_rng(seed: bytes) -> random.Random:
    digest = hashlib.sha256(QUESTION_DOMAIN + seed).digest()
    return random.Random(int.from_bytes(digest, "big"))


def sampled(seed: bytes, n: int, k: int) -> bool:
    """Whether call ``n`` (1-based) is proved, at sample rate ``k``."""
    if k <= 1:
        return True
    if not 0 <= n < 2**32:
        raise ValueError("n must fit in a u32")
    digest = hashlib.sha256(seed + n.to_bytes(4, "big")).digest()
    return int.from_bytes(digest[:4], "big") % k == 0


def order_key(seed: bytes, n: int) -> bytes:
    """Sort key for call n (1-based) within a repetition: ``sha256(ORDER_DOMAIN || seed || n)``."""
    if not 0 <= n < 2**32:
        raise ValueError("n must fit in a u32")
    return hashlib.sha256(ORDER_DOMAIN + seed + n.to_bytes(4, "big")).digest()
