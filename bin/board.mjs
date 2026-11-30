#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { present, renderHtml, renderText } from "../lib/board.mjs";
import { guardDirectories, htmlDestination, isInside, loadState, parseFlags, storeRoot } from "../lib/dispatch.mjs";

const usage = [
  "pstack-board [--state DIR] [--html FILE]",
  "pstack-board --example [--html FILE]",
  "pstack-board --empty [--html FILE]",
  "The board reads written events and receipts only. It does not contact Pebrel, SSH, or tmux.",
].join("\n");

const exampleRoot = fileURLToPath(new URL("../fixtures/board/example", import.meta.url));

if (process.argv[2] === "--help") {
  console.log(usage);
  process.exit(0);
}

try {
  const flags = parseFlags(process.argv.slice(2), ["example", "empty"]);
  if (flags._.length) throw new Error(usage);
  const known = new Set(["_", "example", "empty", "state", "html"]);
  for (const key of Object.keys(flags)) {
    if (!known.has(key)) throw new Error("unexpected --" + key);
  }
  if (flags.example && flags.empty) throw new Error("choose one of --example or --empty");
  if ((flags.example || flags.empty) && flags.state) throw new Error("example and empty views do not read a state directory");
  let loaded;
  let view;
  if (flags.empty) {
    view = "empty";
    loaded = { root: null, events: [], receipts: [], evals: [] };
  } else if (flags.example) {
    view = "example";
    loaded = loadState(exampleRoot);
  } else {
    view = "state";
    loaded = loadState(flags.state ? resolve(flags.state) : storeRoot());
  }
  const model = present(loaded, view);
  if (flags.html) {
    const dest = htmlDestination(flags.html);
    const guarded = guardDirectories([storeRoot(), exampleRoot, flags.state, view === "state" ? loaded.root : null]);
    if (guarded.some(dir => isInside(dir, dest))) throw new Error("refusing to write HTML into a state or fixture directory");
    writeFileSync(dest, renderHtml(model), { mode: 0o600 });
  }
  process.stdout.write(renderText(model));
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
