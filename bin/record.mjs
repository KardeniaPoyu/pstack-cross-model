#!/usr/bin/env node
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import {
  MAX_RECEIPT_BYTES, appendEvent, containsSecret, eventFromFlags, parseFlags, storeReceipt, storeRoot,
} from "../lib/dispatch.mjs";

const usage = [
  "pstack-record dispatch|result --host HOST --pane PANE --coordinator ID --target ID (--task ID | --commit SHA | --receipt ID) [--id ID] [--at UTC] [--note TEXT] [--state DIR]",
  "pstack-record result also accepts --claim PASS|FAIL|PENDING|RECEIVED",
  "pstack-record receipt --file PATH [--id ID] [--task ID] [--commit SHA] [--state DIR]",
  "PATH may be - to read a receipt from stdin. Commit ids are full 40 or 64 hex characters.",
].join("\n");

const eventFlags = ["host", "pane", "coordinator", "target", "task", "commit", "receipt", "id", "at", "note", "state"];
const [command, ...rest] = process.argv.slice(2);
if (command === "--help") {
  console.log(usage);
  process.exit(0);
}

function rejectUnknown(flags, names) {
  const allowed = new Set(["_", ...names]);
  for (const key of Object.keys(flags)) {
    if (!allowed.has(key)) throw new Error("unexpected --" + key);
  }
}

function readReceiptText(file) {
  if (file === "-") {
    const text = readFileSync(0, "utf8");
    if (Buffer.byteLength(text) > MAX_RECEIPT_BYTES) throw new Error("receipt file is too large");
    return text;
  }
  const target = resolve(file);
  const info = statSync(target);
  if (!info.isFile()) throw new Error("receipt file is not a file");
  if (info.size > MAX_RECEIPT_BYTES) throw new Error("receipt file is too large");
  return readFileSync(target, "utf8");
}

try {
  if (!command) throw new Error(usage);
  const flags = parseFlags(rest);
  if (flags._.length) throw new Error(usage);
  const root = flags.state ? resolve(flags.state) : storeRoot();
  if (command === "dispatch" || command === "result") {
    rejectUnknown(flags, command === "result" ? [...eventFlags, "claim"] : eventFlags);
    const event = eventFromFlags({
      type: command,
      at: flags.at,
      host: flags.host,
      pane: flags.pane,
      coordinator: flags.coordinator,
      target: flags.target,
      task: flags.task,
      commit: flags.commit,
      receipt: flags.receipt,
      claim: flags.claim,
      note: flags.note,
      id: flags.id,
    });
    const written = appendEvent(root, event);
    console.log(JSON.stringify({ wrote: "event", type: written.event.type, at: written.event.at, path: written.path }));
  } else if (command === "receipt") {
    rejectUnknown(flags, ["file", "id", "task", "commit", "state"]);
    if (!flags.file) throw new Error("missing receipt file");
    const text = readReceiptText(flags.file);
    if (containsSecret(text)) throw new Error("refusing secret material");
    let body;
    try { body = JSON.parse(text); }
    catch { throw new Error("receipt is not JSON"); }
    const saved = storeReceipt(root, body, { id: flags.id, task: flags.task, commit: flags.commit });
    console.log(JSON.stringify({ wrote: "receipt", id: saved.id, kind: saved.kind, path: saved.path }));
  } else {
    throw new Error(usage);
  }
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
