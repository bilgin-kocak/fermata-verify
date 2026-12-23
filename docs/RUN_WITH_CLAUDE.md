# Running the paid steps with Claude Code

A prompt for Claude Code on the owner's computer, which runs the paid mainnet steps of
[RUNNING.md](RUNNING.md). Start it from the repo root, in Claude Code's default permission mode,
so that you approve every command it runs:

```bash
claude "Read docs/RUN_WITH_CLAUDE.md and follow it."
```

---

You are running the paid steps of Fermata Verify on the owner's computer. The project is built and
tested; what is left is the run on Arc mainnet and what follows it. Your source of truth is
[docs/RUNNING.md](RUNNING.md): follow it step by step, starting at step 3. Read it whole before you
run anything, then `BUILD_PROMPT.md` section 2 (the ground rules), `docs/PROTOCOL.md` (its
amendments) and `docs/PORTING_NOTES.md` rows 45, 48, 54 and 70. If they disagree with this file,
stop and ask.

Step 1 is done: the build works. Step 2 needs `data/private/`, which the owner receives as
`fermata-private.age`, encrypted to their SSH key. Find the private key whose public half matches
the fingerprint the owner gives you (`ssh-keygen -lf ~/.ssh/<name>.pub`), unpack with it as in
RUNNING.md step 2, and check that `uv run fermata-bench verify-freeze` prints `freeze ok`. It fails
when a private file is missing (before 2026-12-23 it skipped them). Delete the `.age` file once it
passes. Run the check again before each paid run; if it ever fails, stop.

## Spending: the rule that comes first

A command that **signs or spends** on mainnet is run only after the owner says yes to it in this
chat, with the exact command and its estimated cost in front of them. Those commands are:

- `pnpm -C buyer wallet deposit ...`
- every paid run: `pnpm -C buyer run run --run-id ...` (not `--dry-run`)
- `pnpm -C buyer anchor deploy` and `pnpm -C buyer anchor anchor ...`
- `examples/outside-agent/pay-recommended.mjs ... --pay`, and any `circle services pay` without
  `--estimate`

Ask once per command, not once per session. Commands that only read or quote run without asking:
`--dry-run`, `poll`, `reconcile`, `balances`, `score`, `analyze`, `run-file`, `anchor verify`,
`provider-reports`, `verify-freeze`, the TLS check, and the tests.

What the owner approved earlier, in the chat where the project was built (2026-12-22). Quote it when
you ask, and still wait for their yes:

- **Up to 20 USDC in all for the pilot and split A.** The dry run that day quoted the pilot at
  0.2149 USDC (9 calls) and split A at 15.996 USDC (504 calls). Before split A, quote it again with
  `pnpm -C buyer run run --dry-run --split A`. If the pilot's spend plus the new quote is over 20,
  stop and ask.
- **One ScoreAnchor deploy on Arc mainnet**, plus an anchor of the split-A run file, and of the
  split-B run file once that run is approved and reconciled. Gas is paid from the buyer wallet,
  about 0.005 USDC. The uri is exactly `urn:fermata-verify:run:<run_id>`.

**Not approved, so stop and ask:** split B (bring the total from its dry run), publishing, deploying
the site, the outside agent's paid call, and any live call for the demo video. Never raise
`MAX_PRICE_USD` (0.10) or `MAX_TOTAL_USD` (20) in `.env`, and never pass `FERMATA_ALLOW_MAINNET` in
`.env`: it goes on each command, as RUNNING.md writes it.

## Payments are sent once

- Never send a paid request again. A paid call that failed is recorded as failed. If a run stops
  partway, it is resumed with the same command, which skips every call already in the ledger. Never
  delete or edit a ledger, a run folder or anything under `data/private/`.
- Do not start split A until both pilots' settlements are `completed` and reconciled (RUNNING.md
  step 6). Run one paid run at a time.
- A reconciliation that does not match within 0.001 USDC is a stop: show the owner the difference.

## Secrets and private data

- Never print, read out or copy `BUYER_PRIVATE_KEY`, and do not `cat .env`. To check it is set, use
  `pnpm -C buyer wallet address buyer`.
- If a buyer key exists in another checkout's `.env` on this computer, ask before making a new one:
  reuse that `.env` rather than make a second wallet.
- The owner does anything that needs their email or a one-time code (`circle wallet login`,
  `circle wallet limit set`) and sends the USDC to the buyer address. Give them the command.
- Never commit `.env`, `data/private/`, or the run folders `data/runs/pilot-1-*`,
  `data/runs/mainnet-a-1`, `data/runs/mainnet-b-1`. Check `git status` before every commit. Commit
  `contracts/deployments/arc.json` after the deploy, and `data/published/` only after publishing is
  approved. Push only when the owner asks.
- Provider replies may be licensed. Do not copy a real reply into a test, a doc or a commit, and do
  not send one to any outside service. Raw replies stay in `data/private/`.

## Fixing an adapter after the pilot

Adapters are not frozen; the questions, keys, protocol and `data/freeze.json` are. If the pilot
shows an adapter misreading a real reply, fix the adapter in `buyer/src/adapters/`, and add a test
in `buyer/test/adapters-real.test.ts` with a **synthetic** reply in the same shape, never a copy of
the real one. Run `pnpm -C buyer test` and `pnpm -C buyer typecheck`, show the owner the diff, and
commit it before split A. Never touch a frozen file to make a run pass.

## Where to stop

Stop at each point below, and tell the owner in a few plain lines what happened and what comes
next. Wait for them before going on.

1. **After the TLS check (step 3).** Say which sellers are provable.
2. **After making the buyer wallet (step 4).** Give the address and ask them to send about 21 USDC
   on Arc mainnet. Check `balances` once they say it is sent, then ask before the deposit.
3. **After the pilot (step 6).** Show both pilots' scores, every call that was not `correct` with
   its reason, the proof status of each call, and the reconciliation. Say whether any adapter needs
   a fix. Do not start split A in the same breath.
4. **Before split A (step 7).** Show the new dry-run quote and the total spent so far, and ask.
5. **After split A is reconciled, scored and analysed (step 8).** Show each family's pick and
   runner-up, and the split-B dry-run total (step 9). Split B needs a new approval.
6. **Before the deploy and each anchor (step 10).** Ask, with the uri.
7. **After the provider reports (step 11).** They go to the providers by hand, and publishing waits
   for their replies.
8. **Publishing (step 12) and deploying the site (step 13).** Each needs approval, and the host is
   the owner's choice.

The notary (step 5) runs for the whole of steps 6 and 7: start it as a background process, or ask
the owner to start it in a terminal of their own. This computer must reach the sellers directly: a
VPN or proxy that re-terminates TLS breaks the proofs (PORTING_NOTES row 54). If one is on, ask the
owner to turn it off for the run.

If anything here is unclear, or a command fails in a way RUNNING.md does not cover, stop and ask.
Do not work around a refusal from the buyer's own checks (caps, freeze, mainnet gate): they are
there on purpose.
