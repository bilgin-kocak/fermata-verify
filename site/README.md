# site

The static scores site, built from a publication root written by `fermata-bench publish`.

```bash
pnpm -C site build -- --data ../data/sample
```

`--data` defaults to `FERMATA_DATA`, else `data/published`; `--out` to `site/dist`, which is
gitignored and replaced on every build. The build refuses to replace a non-empty folder it did not
write. The API serves `site/dist` when it exists ([api/README.md](../api/README.md)), and so does
the image. The site is plain files, so any static host can serve it too, without the API.

## Pages

- `index.html`: one card per family with the pick, its accuracy and cost per correct answer, and
  the run date; the run's totals and anchor; how an agent uses the API and MCP server.
- `families/<family>.html`: every scored service in the published ranking, each row with its
  accuracy and 95% interval, cost per correct answer, price per call, median latency, what was not
  correct, its settlement transactions on the Arc explorer and the run date. Then the pick, the
  runner-up and the split-B confirmation status, and links to the run file, calls, questions,
  keys and analysis.
- `runs/<run_id>.html`: the run's totals, its anchor (root, transaction, contract, publisher,
  uri), the reconciliation per rail, the split-B confirmation, and every published file with its
  SHA-256.
- `method.html`, `protocol.html`, `limitations.html`, `disputes.html`, `anchor.html`: the docs,
  rendered with [marked](https://marked.js.org). The protocol is the copy the run was frozen with.
  Links between docs point at their pages, and links to published files at `data/`. A link into
  the repository, which is private, becomes plain text.
- `data/`: the publication itself, and the notary's public key.

The numbers come from the API's own queries (`api/src/core.ts`), so the site and the API cannot
disagree. Every published string is escaped (`src/html.ts`).

## Charts

Each family table carries two inline charts per row: accuracy as a dot with its interval as a
whisker, on a 0–100% scale with the qualifying threshold dashed; and cost per correct answer as a
thin bar from a shared baseline. The pick is drawn in one blue (validated for contrast on the light
and the dark surface), every other service in grey, and the pick is also named in text. Every
value a chart shows is printed beside it, so the hover and focus tooltip adds nothing a reader
without a pointer misses. Dark mode has its own colours. The SVG and PNG charts in the analysis
(orange pick, `fermata-bench analyze`) are linked from each family page as published files.

## Tests

`pnpm -C site test`: the pages built from the sample; the run date on every score; the anchor and
every settlement transaction linked on the explorer; no broken local link; the doc links; escaping;
the sample notice; an empty publication; and the chart geometry.
