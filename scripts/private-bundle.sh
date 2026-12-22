#!/usr/bin/env bash
# Move data/private/ between machines as one encrypted file, so only ciphertext travels.
#
#   scripts/private-bundle.sh pack RECIPIENT OUT.age     encrypt to an age or SSH public key
#   scripts/private-bundle.sh unpack IDENTITY IN.age     decrypt with the matching private key
#
# RECIPIENT is the receiving machine's public key: an age key (age1..., from `age-keygen -o FILE`)
# or an SSH one (ssh-ed25519 ... or ssh-rsa ...). IDENTITY is that key's private file on the
# receiving machine (the age-keygen file, or e.g. ~/.ssh/id_ed25519).
#
# The bundle holds data/private/ except testnet keys (data/private/testnet/) and the mock sellers'
# test TLS keys (data/private/mock-tls/), with MANIFEST.sha256 listing every file's hash. pack
# streams the archive into age, so no plaintext copy is written. unpack refuses to overwrite a
# file that exists, then checks every hash; then `uv run fermata-bench verify-freeze` checks the
# frozen private files against data/freeze.json.

set -euo pipefail
cd "$(dirname "$0")/.."
PRIVATE=data/private

die() { echo "error: $*" >&2; exit 1; }
command -v age >/dev/null || die "age is not installed (https://age-encryption.org: brew install age, apt-get install age)"

if command -v sha256sum >/dev/null; then SHA256=(sha256sum); else SHA256=(shasum -a 256); fi

case "${1:-}" in
  pack)
    [ $# -eq 3 ] || die "usage: $0 pack RECIPIENT OUT.age"
    recipient=$2 out=$3
    [ -e "$out" ] && die "$out exists"
    [ -d "$PRIVATE" ] || die "no $PRIVATE here"
    tmp=$(mktemp -d)
    trap 'rm -rf "$tmp"' EXIT
    (cd "$PRIVATE" && find . -type f ! -path './testnet/*' ! -path './mock-tls/*' ! -name '*.age' | LC_ALL=C sort) > "$tmp/files"
    (cd "$PRIVATE" && tr '\n' '\0' < "$tmp/files" | xargs -0 "${SHA256[@]}") > "$tmp/MANIFEST.sha256"
    # tar: the manifest first, then the files, read relative to data/private.
    tar -czf - -C "$tmp" MANIFEST.sha256 -C "$PWD/$PRIVATE" -T "$tmp/files" | age -r "$recipient" -o "$out"
    echo "wrote $out: $(wc -l < "$tmp/files" | tr -d ' ') files, encrypted to the key given"
    echo "sha256 $("${SHA256[@]}" "$out" | cut -d' ' -f1)"
    ;;
  unpack)
    [ $# -eq 3 ] || die "usage: $0 unpack IDENTITY IN.age"
    identity=$2 in=$3
    [ -f "$in" ] || die "no $in"
    mkdir -p "$PRIVATE"
    chmod 700 "$PRIVATE"
    # -k: never overwrite a file that is already there.
    age -d -i "$identity" "$in" | tar -xzkf - -C "$PRIVATE"
    (cd "$PRIVATE" && "${SHA256[@]}" -c MANIFEST.sha256 >/dev/null) || die "a file does not match MANIFEST.sha256"
    chmod 600 "$PRIVATE/seed.hex" "$PRIVATE/notary.key" 2>/dev/null || true
    echo "unpacked $(wc -l < "$PRIVATE/MANIFEST.sha256" | tr -d ' ') files into $PRIVATE; every hash matches MANIFEST.sha256"
    echo "next: uv run fermata-bench verify-freeze"
    ;;
  *)
    die "usage: $0 pack RECIPIENT OUT.age | unpack IDENTITY IN.age"
    ;;
esac
