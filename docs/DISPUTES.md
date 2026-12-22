# Disputes

Any provider whose service we scored can dispute its score. So can anyone else who finds an error
in a published run.

## Before publishing

Each provider receives a private report first (`fermata-bench provider-reports`). It holds:
- its numbers in each family;
- every one of its calls that was not correct, with the question, our key and the key's source,
  its reply as the checker read it, and the evidence hashes: the response body's SHA-256, the
  TLSNotary presentation's SHA-256 for a sampled call, the payment and the settlement transaction.

The results are published only after providers have had the time stated in the report to reply.

## How to dispute

1. Reply with the question id, the repetition, and what you think is wrong: our key, our reading
   of your reply, or the request we sent.
2. We check the key against its source again. We check the call against its response body and,
   for a sampled call, its TLSNotary presentation. Ask for the body or the presentation of any of
   your calls and we send it to you, and only to you: provider data may be licensed, so bodies and
   full presentations are never published.
3. If we were wrong, the correction is published as an amendment with its reason (in the
   protocol's amendment log). The run is then rescored, published again under a new run id, and
   anchored again on Arc. The earlier anchor stays onchain, so the change is visible.
4. If we were not wrong, we reply with what we checked.

Either way, the log at the end of this page summarises your reply and our answer, unless you ask
us to leave your words out.

## What we can and cannot correct

- **A wrong key, a checker bug, or an adapter that read your reply or built the request wrongly:**
  these are our errors. We correct them and rescore every service they touched.
- **A reply that was wrong on the day:** that is the score. A run is one day's snapshot. A later run
  can show a fix.
- **Calls that were paid but delivered nothing:** they count as not correct and as charged, unless
  the settlement record shows the payment failed. If a payment we count as charged was in fact
  refunded or never settled, show us the transfer and we correct the cost.

## What you can check yourself

Every published call lists its response body's SHA-256. The Arc payment and settlement
transactions are public, and the whole run file is anchored on Arc. You can therefore check that
the body you sent us is the one we scored: hash it and compare. For a sampled call, a presentation
signed by our notary ([`data/notary.json`](../data/notary.json)) shows the body came from your
server over TLS. We run that notary, and say so: see [LIMITATIONS.md](LIMITATIONS.md).

## Log

No dispute yet: no real run has been published.
