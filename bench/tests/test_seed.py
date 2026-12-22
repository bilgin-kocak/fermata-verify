"""The seed, its commitment, and the sampling rule (vectors for the TypeScript port in M4)."""

from __future__ import annotations

import hashlib

import pytest

from fermata_bench import seed as s

ZERO = bytes(32)


def test_commitment_is_sha256_of_the_seed_bytes():
    assert s.commitment(ZERO) == hashlib.sha256(ZERO).hexdigest()
    assert s.commitment(ZERO) == "66687aadf862bd776c8fc18b8e9f8e20089714856ee233b3902a591d0d5f2925"
    with pytest.raises(ValueError):
        s.commitment(b"short")


def test_seed_file_is_made_once(tmp_path):
    path = tmp_path / "private" / "seed.hex"
    made = s.write_new_seed(path)
    assert len(made) == 32 and s.read_seed(path) == made
    assert path.stat().st_mode & 0o777 == 0o600
    with pytest.raises(FileExistsError):
        s.write_new_seed(path)
    path.write_text("nothex\n")
    with pytest.raises(ValueError):
        s.read_seed(path)


def test_question_rng_is_domain_separated_and_stable():
    a, b = s.question_rng(ZERO), s.question_rng(ZERO)
    assert [a.random() for _ in range(3)] == [b.random() for _ in range(3)]
    expected = int.from_bytes(hashlib.sha256(b"fermata-verify/questions/v1\x00" + ZERO).digest(), "big")
    import random

    assert s.question_rng(ZERO).random() == random.Random(expected).random()


def test_sampling_rule_matches_its_definition():
    for n in (1, 2, 3, 255, 256, 2**32 - 1):
        word = int.from_bytes(hashlib.sha256(ZERO + n.to_bytes(4, "big")).digest()[:4], "big")
        assert s.sampled(ZERO, n, 10) == (word % 10 == 0)
    with pytest.raises(ValueError):
        s.sampled(ZERO, 2**32, 10)


def test_sampling_k1_samples_everything_and_k10_about_a_tenth():
    assert all(s.sampled(ZERO, n, 1) for n in range(1, 50))
    rate = sum(s.sampled(ZERO, n, 10) for n in range(1, 10_001)) / 10_000
    assert 0.09 < rate < 0.11


def test_sampling_vectors():
    # Fixed vectors: the TypeScript runner (M4) must give the same answers.
    assert [n for n in range(1, 101) if s.sampled(ZERO, n, 10)] == VECTOR_ZERO_K10


VECTOR_ZERO_K10 = [8, 15, 32, 37, 46, 59, 76, 78, 81]


def test_order_key():
    assert s.order_key(ZERO, 1) == hashlib.sha256(b"fermata-verify/order/v1\x00" + ZERO + b"\x00\x00\x00\x01").digest()
    order = sorted(range(1, 11), key=lambda n: s.order_key(ZERO, n))
    assert sorted(order) == list(range(1, 11)) and order != list(range(1, 11))


# From fermata-stellar test-vectors/session-v1.json at c5d99a52d66276b23b2d52c6dbc93e7f44289e5c:
# (k, seed, from, to, sampled for calls from+1..to).
STELLAR_VECTORS = [
    (4, "3ef9448397ae2f99365c876d7eeecbde510d1f91bb58cf9a82ee7346daa87b4e", 0, 8,
     [True, False, True, False, False, False, False, False]),
    (4, "5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c", 8, 10, [False, False]),
]


@pytest.mark.parametrize(("k", "seed_hex", "start", "end", "expected"), STELLAR_VECTORS)
def test_sampling_matches_fermata_stellar_vectors(k, seed_hex, start, end, expected):
    seed = bytes.fromhex(seed_hex)
    assert [s.sampled(seed, n, k) for n in range(start + 1, end + 1)] == expected
