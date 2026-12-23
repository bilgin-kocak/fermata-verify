#!/usr/bin/env bash
# Move data/private/ between machines as one encrypted file, so only ciphertext travels.
#
#   scripts/private-bundle.sh pack RECIPIENT OUT.age          encrypt to an age or SSH public key
#   scripts/private-bundle.sh pack-testnet RECIPIENT OUT.age  only the testnet keys and test TLS keys
#   scripts/private-bundle.sh unpack IDENTITY IN.age          decrypt with the matching private key
#
# RECIPIENT is the receiving machine's public key: an age key (age1..., from `age-keygen -o FILE`)
# or an SSH one (ssh-ed25519 ... or ssh-rsa ...). IDENTITY is that key's private file on the
# receiving machine (the age-keygen file, or e.g. ~/.ssh/id_ed25519).
#
# The bundle holds data/private/ except testnet keys (data/private/testnet/) and the mock sellers'
# test TLS keys (data/private/mock-tls/), with MANIFEST.sha256 listing every file's hash.
# pack-testnet holds only those two folders, with MANIFEST-testnet.sha256: what the testnet demo
# (scripts/demo-testnet.sh) needs. pack streams the archive into age, so no plaintext copy is
# written. unpack decrypts into a folder inside data/private/, checks every hash, then moves each
# file into place: it refuses a file that is already there with other contents, and skips one
# that is identical. Then `uv run fermata-bench verify-freeze` checks the frozen private files
# against data/freeze.json.

set -euo pipefail
cd "$(dirname "$0")/.."
PRIVATE=data/private

die() { echo "error: $*" >&2; exit 1; }
command -v age >/dev/null || die "age is not installed (https://age-encryption.org: brew install age, apt-get install age)"

if command -v sha256sum >/dev/null; then SHA256=(sha256sum); else SHA256=(shasum -a 256); fi

case "${1:-}" in
  pack|pack-testnet)
    [ $# -eq 3 ] || die "usage: $0 $1 RECIPIENT OUT.age"
    recipient=$2 out=$3
    [ -e "$out" ] && die "$out exists"
    [ -d "$PRIVATE" ] || die "no $PRIVATE here"
    tmp=$(mktemp -d)
    trap 'rm -rf "$tmp"' EXIT
    if [ "$1" = pack ]; then
      manifest=MANIFEST.sha256
      (cd "$PRIVATE" && find . -type f ! -path './testnet/*' ! -path './mock-tls/*' ! -path './.unpack.*' ! -name '*.age' ! -name 'MANIFEST*.sha256' | LC_ALL=C sort) > "$tmp/files"
    else
      manifest=MANIFEST-testnet.sha256
      (cd "$PRIVATE" && find ./testnet ./mock-tls -type f | LC_ALL=C sort) > "$tmp/files"
    fi
    [ -s "$tmp/files" ] || die "nothing to pack"
    (cd "$PRIVATE" && tr '\n' '\0' < "$tmp/files" | xargs -0 "${SHA256[@]}") > "$tmp/$manifest"
    # tar: the manifest first, then the files, read relative to data/private.
    tar -czf - -C "$tmp" "$manifest" -C "$PWD/$PRIVATE" -T "$tmp/files" | age -r "$recipient" -o "$out"
    echo "wrote $out: $(wc -l < "$tmp/files" | tr -d ' ') files, encrypted to the key given"
    echo "sha256 $("${SHA256[@]}" "$out" | cut -d' ' -f1)"
    ;;
  unpack)
    [ $# -eq 3 ] || die "usage: $0 unpack IDENTITY IN.age"
    identity=$2 in=$3
    [ -f "$in" ] || die "no $in"
    mkdir -p "$PRIVATE"
    chmod 700 "$PRIVATE"
    tmp=$(mktemp -d "$PRIVATE/.unpack.XXXXXX")
    trap 'rm -rf "$tmp"' EXIT
    age -d -i "$identity" "$in" | tar -xzf - -C "$tmp"
    manifest=$(cd "$tmp" && ls MANIFEST*.sha256 2>/dev/null | head -n 1)
    [ -n "$manifest" ] || die "no manifest in $in"
    (cd "$tmp" && "${SHA256[@]}" -c "$manifest" >/dev/null) || die "a file does not match $manifest"
    moved=0 same=0
    while IFS= read -r line; do
      f=${line#*  }
      if [ -e "$PRIVATE/$f" ]; then
        cmp -s "$tmp/$f" "$PRIVATE/$f" || die "$PRIVATE/$f is already there with other contents; not replacing it"
        same=$((same + 1))
      else
        mkdir -p "$(dirname "$PRIVATE/$f")"
        mv "$tmp/$f" "$PRIVATE/$f"
        moved=$((moved + 1))
      fi
    done < "$tmp/$manifest"
    [ -e "$PRIVATE/$manifest" ] || mv "$tmp/$manifest" "$PRIVATE/$manifest"
    chmod 600 "$PRIVATE/seed.hex" "$PRIVATE/notary.key" "$PRIVATE"/testnet/*.key "$PRIVATE"/mock-tls/*key*.pem 2>/dev/null || true
    echo "unpacked $moved files into $PRIVATE ($same already there and identical); every hash matches $manifest"
    echo "next: uv run fermata-bench verify-freeze"
    ;;
  *)
    die "usage: $0 pack|pack-testnet RECIPIENT OUT.age | unpack IDENTITY IN.age"
    ;;
esac
