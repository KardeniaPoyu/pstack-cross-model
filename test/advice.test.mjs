import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/advise.mjs", import.meta.url));

test("standalone advisers receive the brief in an empty working directory", t => {
  const root = mkdtempSync(join(tmpdir(), "pstack-advice-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, "bin");
  mkdirSync(bin);
  const brief = join(root, "brief.txt");
  writeFileSync(brief, "We need anonymous users to understand how to join a waitlist.");
  writeFileSync(join(root, "coordinator.md"), "Choose the blue design.");
  const stub = `#!/usr/bin/env node
const { readFileSync, readdirSync } = require("node:fs");
const { basename } = require("node:path");
const args = process.argv.slice(2);
const prompt = readFileSync(0, "utf8");
if (readdirSync(".").length || prompt.includes("blue design") || !prompt.includes("join a waitlist")) process.exit(3);
const cli = basename(process.argv[1]);
if (cli === "gemini" && (args[args.indexOf("--approval-mode") + 1] !== "plan" || args.includes("--model"))) process.exit(4);
if (cli === "claude" && (args[args.indexOf("--tools") + 1] !== "" || !args.includes("mcp__*") || !args.includes("explicit-model"))) process.exit(5);
const result = "Independent proposal";
const info = { [cli + "-fixture"]: {} };
console.log(JSON.stringify(cli === "claude" ? { result, modelUsage: info } : { response: result, stats: { models: info } }));
`;
  for (const name of ["gemini", "claude"]) writeFileSync(join(bin, name), stub, { mode: 0o755 });
  function run(kind, provider, model) {
    const r = spawnSync(process.execPath, [cli, kind, provider, model, brief], {
      cwd: root, encoding: "utf8", env: { ...process.env, PATH: bin + delimiter + process.env.PATH },
    });
    return [r.status, JSON.parse(r.stdout)];
  }
  for (const [kind, provider, model] of [["plan", "gemini", "default"], ["ux", "claude", "explicit-model"]]) {
    const [status, reply] = run(kind, provider, model);
    assert.equal(status, 0, JSON.stringify(reply));
    assert.equal(reply.status, "RECEIVED");
    assert.equal(reply.advice, "Independent proposal");
    assert.deepEqual(reply.models, [provider + "-fixture"]);
  }
  writeFileSync(join(bin, "gemini"), "#!/bin/sh\nexit 1\n");
  const [code, missing] = run("plan", "gemini", "default");
  assert.equal(code, 2);
  assert.equal(missing.status, "PENDING");
  assert.equal(missing.advice, undefined);
  assert.equal(existsSync(join(root, "coordinator.md")), true);
});
