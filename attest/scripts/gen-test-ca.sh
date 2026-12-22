#!/usr/bin/env bash
# A throwaway test CA and a P-256 server certificate for local HTTPS mock sellers, so TLSNotary
# (TLS 1.2, ECDHE-ECDSA-AES128-GCM-SHA256 or ECDHE-RSA-AES128-GCM-SHA256, P-256 key exchange) can
# prove calls to them. Writes <dir>/{ca.pem,ca-key.pem,server.pem,server-key.pem}.
#
#   attest/scripts/gen-test-ca.sh data/private/mock-tls localhost
#
# Keep <dir> out of git (data/private is ignored): anyone holding ca-key.pem can impersonate any
# name to whoever trusts ca.pem. Trust it only in test processes.
#
# Adapted from fermata-stellar `apps/vendor/gen-certs.sh` @ c5d99a52
# (github.com/bilgin-kocak/fermata-stellar), itself unchanged from Fermata
# `apps/vendor/gen-certs.sh` @ d7cc642: the same CA and leaf profile. Changed: the output
# directory and the names are arguments, and existing files are kept unless --force.
set -euo pipefail
force=0
if [ "${1:-}" = "--force" ]; then force=1; shift; fi
[ $# -ge 2 ] || { echo "usage: $0 [--force] <dir> <dns-name>..." >&2; exit 2; }
dir=$1; shift
mkdir -p "$dir"
cd "$dir"
if [ $force = 0 ] && [ -f ca.pem ] && [ -f server.pem ] && [ -f server-key.pem ]; then
  echo "certs exist in $dir"; exit 0
fi
umask 077
san=$(printf 'DNS:%s,' "$@"); san=${san%,}
cat > ca.cnf <<CNF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = Fermata Verify test CA
[ext]
basicConstraints = critical,CA:TRUE
keyUsage = critical,keyCertSign,cRLSign
subjectKeyIdentifier = hash
CNF
cat > leaf.cnf <<CNF
[req]
distinguished_name = dn
prompt = no
[dn]
CN = $1
[ext]
basicConstraints = CA:FALSE
keyUsage = critical,digitalSignature
extendedKeyUsage = serverAuth
subjectAltName = $san
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid
CNF
openssl ecparam -name prime256v1 -genkey -noout -out ca-key.pem
openssl req -x509 -new -key ca-key.pem -sha256 -days 90 -out ca.pem -config ca.cnf
openssl ecparam -name prime256v1 -genkey -noout -out server-key.pem
openssl req -new -key server-key.pem -out server.csr -config leaf.cnf
openssl x509 -req -in server.csr -CA ca.pem -CAkey ca-key.pem -CAcreateserial -days 90 -sha256 \
  -out server.pem -extfile leaf.cnf -extensions ext 2>/dev/null
rm -f server.csr ca.cnf leaf.cnf ca.srl
openssl x509 -in server.pem -noout -subject -ext subjectAltName
echo "certs generated in $dir"
