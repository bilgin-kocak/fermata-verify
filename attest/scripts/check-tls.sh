#!/usr/bin/env bash
# Check whether each seller speaks what this TLSNotary build can prove (PORTING_NOTES row 48):
# TLS 1.2, AES-128-GCM with ECDHE, key exchange on P-256. Run it where the prover will run, with
# direct access to the sellers: through a TLS-intercepting proxy it would test the proxy.
#
#   attest/scripts/check-tls.sh np.orthogonal.com api.aisa.one squeezeos.scriptmasterlabs.com
#
# A host may carry a port (host:8443). Exit status 1 if any host fails. A seller that fails here
# is still paid and answered in a run: its sampled calls are recorded `unprovable` in `handshake`,
# before any request is sent.

set -u
status=0
for target in "$@"; do
  host="${target%%:*}"
  port="${target#"$host"}"
  port="${port#:}"
  port="${port:-443}"
  out=$(openssl s_client -connect "$host:$port" -servername "$host" -tls1_2 \
    -cipher 'ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256' -groups P-256 </dev/null 2>&1)
  cipher=$(printf '%s\n' "$out" | sed -n 's/^ *Cipher *: *//p' | head -n 1)
  if [ -n "$cipher" ] && [ "$cipher" != "0000" ] && [ "$cipher" != "(NONE)" ]; then
    echo "ok    $host:$port  TLS 1.2 $cipher"
  else
    reason=$(printf '%s\n' "$out" | grep -m 1 -i -E 'alert|error|refused|unknown|timed out' || echo "no TLS 1.2 session")
    echo "FAIL  $host:$port  $reason"
    status=1
  fi
done
exit "$status"
