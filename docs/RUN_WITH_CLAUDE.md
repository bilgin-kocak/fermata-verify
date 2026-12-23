# The testnet demo, with Claude Code

A prompt for Claude Code on the owner's computer. It prepares everything the grant application
shows on video, on **Arc testnet only**, in one go. Nothing here touches mainnet: the mainnet run
([RUNNING.md](RUNNING.md)) is the grant's first milestone and is not run now.

Save `fermata-testnet.age` (the testnet keys) in the repo folder or in `~/Downloads`, then start
it from the repo root. Auto mode lets it work without asking you about each command:

```bash
git pull
```

```bash
claude --permission-mode auto "Read docs/RUN_WITH_CLAUDE.md and follow it."
```

If your Claude Code doesn't know `auto`, run `claude update` first.

---

You are preparing the Fermata Verify grant demo on the owner's computer. Work through every step
below in order, **without asking the owner anything**. Where a choice comes up, take the default
written here, or the simplest choice that keeps to the rules, and note it for the final report.
Stop only if a step needs something only the owner can give, such as an email login or a one-time
code. Then do every other step first, and leave that one for the report.

## Rules

- **Testnet only.** Never set `FERMATA_ALLOW_MAINNET`, never run anything with
  `FERMATA_CHAIN=arc`, never run a `circle` command with `--chain ARC`, and never fund, send from or
  use the mainnet key in `.env`. `scripts/demo-testnet.sh` sets the testnet settings itself.
- Don't edit `.env`, the frozen files (`data/freeze.json` lists them), the caps or the payer.
  `uv run fermata-bench verify-freeze` must keep printing `freeze ok`.
- Don't install or upgrade anything system-wide: no `brew install` or `brew upgrade`. If a tool
  is missing, use its official release in a temporary folder, after checking its checksum.
- Never print or copy a private key. Never commit `.env` or anything under `data/private/`.
- A paid call is never sent twice. If a run stops partway, start a new one with a new `RUN_ID`.
  Never edit or delete a ledger.

## Steps

1. **Testnet keys.** Find `fermata-testnet.age` in the repo folder or `~/Downloads`. Unpack it
   with `~/.ssh/id_ed25519`:
   `scripts/private-bundle.sh unpack ~/.ssh/id_ed25519 <path>/fermata-testnet.age`.
   It adds `data/private/testnet/` and `data/private/mock-tls/`. Run `verify-freeze`, then delete
   the copy in the repo folder.
2. **Rehearse the demo once:** `scripts/demo-testnet.sh`. It pays 30 calls of 0.001 testnet USDC
   through Gateway, proves a sample, waits for the Arc settlement, reconciles, scores and anchors
   on Arc testnet. Most of its 5 to 20 minutes is waiting for the batch to settle. If it fails
   because of macOS (a command, a flag, a path), fix `scripts/demo-testnet.sh` (bash 3.2, no GNU-only
   flags) and run it again with a new `RUN_ID=testnet-demo-mac-2`. A failure in our TypeScript or
   Python code: fix it, and run `pnpm -C buyer test` or `cd bench && uv run pytest` before you run
   the demo again.
3. **The site and the API** on the published sample:
   `pnpm -C site build -- --data ../data/sample`, then `FERMATA_DATA=../data/sample pnpm -C api start`
   in the background. Check `curl -s localhost:8787/v1/tasks` and
   `curl -s "localhost:8787/v1/recommend?family=fed_funds"`. Open `http://localhost:8787` to
   check the pages load, then stop the server.
4. **The MCP server in Claude Code,** for part 4 of the video. Add it at user scope with absolute
   paths, as in `examples/outside-agent/README.md`:
   `claude mcp add fermata-verify --transport stdio --scope user --env FERMATA_DATA=<repo>/data/sample -- node <repo>/api/src/stdio.ts`.
   Check it with `claude mcp list`.
5. **The script without an LLM,** against the local API, estimate only:
   `FERMATA_VERIFY_URL=http://localhost:8787 node examples/outside-agent/pay-recommended.mjs --family fed_funds --address 0x0000000000000000000000000000000000000001`.
   Restart the API for this step, and stop it afterwards. Exit code 3 (the schema is shown) or 4 (no
   Circle CLI: the recommendation is shown, nothing is paid) is fine here: write down which one you
   got.
6. **Commit.** Commit any fix from step 2 and the rehearsal's public run folder
   `data/runs/<RUN_ID>/` (testnet, test sellers; this repo commits those). Check `git status` first:
   nothing from `data/private/` or `.env`. Then `git pull --rebase` and `git push origin main`.

## The final report

When you are done, write the owner a short report **in Turkish**:

- What worked, and the links: the settlement transaction(s) and the anchor transaction on
  explorer.testnet.arc.io, from the rehearsal.
- Any fix you made, and anything you could not do.
- **What to record**, as a numbered list following [docs/DEMO.md](DEMO.md). Give the exact
  commands to run in order, and the pages to open. The owner records the screen with Cmd+Shift+5,
  runs `scripts/demo-testnet.sh --pause` while recording (Enter moves to the next part), and opens
  the explorer links it prints.
