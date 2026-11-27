#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const [command, ...args] = process.argv.slice(2);
const dir = process.env.PSTACK_PROBE_DIR;
if (!dir || !command) {
  console.error("Run this helper from a pstack-verify session with COMMAND [ARGS...]");
  process.exit(2);
}
const child = spawnSync(command, args, {
  encoding: "utf8", timeout: 10 * 60_000, maxBuffer: 4 * 1024 * 1024,
});
if (child.error || child.signal || child.status == null) {
  console.error(child.error?.message ?? child.signal ?? "missing command status");
  process.exit(2);
}
const id = randomUUID();
const record = {
  id, cwd: process.cwd(), argv: [command, ...args], status: child.status,
  stdout: child.stdout.slice(-12000), stderr: child.stderr.slice(-12000),
};
writeFileSync(join(dir, id + ".json"), JSON.stringify(record), { mode: 0o600, flag: "wx" });
process.stdout.write(record.stdout + "\n");
process.stderr.write(record.stderr);
console.log("PSTACK_PROBE_ID=" + id);
process.exitCode = child.status;
