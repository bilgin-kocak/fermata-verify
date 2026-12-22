/**
 * The freeze, checked before a benchmark run: every file data/freeze.json lists must hash to its
 * frozen value, or to the value its latest amendment records (the rule in
 * bench/src/fermata_bench/freeze.py, `current_hashes`). A benchmark run refuses to start
 * otherwise, so the questions, keys, protocol and shortlist it runs on are the committed ones.
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

interface FreezeFile {
  readonly path: string;
  readonly sha256: string;
}

interface Freeze {
  readonly seed_sha256: string;
  readonly files: readonly FreezeFile[];
  readonly amendments?: readonly { readonly files: readonly { readonly path: string; readonly new_sha256: string }[] }[];
}

export function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function readFreeze(repoDir: string): Freeze {
  return JSON.parse(readFileSync(join(repoDir, "data", "freeze.json"), "utf8")) as Freeze;
}

/** Each frozen path's expected hash, after the amendments in order. */
export function currentHashes(freeze: Freeze): Map<string, string> {
  const hashes = new Map(freeze.files.map((f) => [f.path, f.sha256]));
  for (const amendment of freeze.amendments ?? []) for (const change of amendment.files) hashes.set(change.path, change.new_sha256);
  return hashes;
}

/** What differs from the freeze: missing or changed files. Empty when everything matches. */
export function freezeProblems(repoDir: string): string[] {
  const problems: string[] = [];
  for (const [path, expected] of currentHashes(readFreeze(repoDir))) {
    const full = join(repoDir, path);
    if (!existsSync(full)) problems.push(`${path}: missing`);
    else if (sha256File(full) !== expected) problems.push(`${path}: changed since the freeze (record an amendment)`);
  }
  return problems;
}
