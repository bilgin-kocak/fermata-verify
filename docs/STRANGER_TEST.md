# Stranger test

Whether someone outside the project, following only
[`examples/outside-agent/README.md`](../examples/outside-agent/README.md), can ask Fermata Verify
which service to use and pay that service on Arc mainnet with their own Circle Agent Wallet.

**No test has been recorded yet.** It can only run once the real run is published and the server
is deployed, and an entry is added only with the tester's consent.

## How a test runs

1. The tester is not on the project and has not seen it built. They get the README's link, the
   server's address and nothing else. They use their own wallet and their own USDC; we don't fund
   it and never see its keys.
2. We watch, or they tell us afterwards, without helping unless they are stuck. Every point where
   they got stuck or asked a question is noted, with what unblocked them.
3. Before anything is written here, they read the draft entry and agree to each part of it. They
   choose whether to be named, and whether their payment's transaction may be linked (it shows
   their wallet's address on explorer.arc.io). No email, wallet address or request body is
   recorded unless they ask for it.
4. Anything in the README that the test showed to be wrong or unclear is fixed, and the fix is
   named in the entry.

## Entry template

```markdown
### <date>: <tester, or "anonymous">

- Client: Claude Code / Claude Desktop / the script, on <operating system>
- Followed: README at commit <sha>
- Server: <address>, scoring run <run id>
- Asked: <the question, or the family and limits>
- Recommended: <service id>, max_amount_usd <price>
- Estimate: the seller asked <amount> (matched the published price: yes / no)
- Paid: <amount> USDC, <succeeded / refused by the cap / failed>; settlement <transaction link, if agreed>
- Time from first reading to the paid response: <minutes>
- Stuck at: <each point, and what unblocked it>
- README changes since: <commits>
- Their words (with permission): "<quote>"
```

## Entries

None yet.
