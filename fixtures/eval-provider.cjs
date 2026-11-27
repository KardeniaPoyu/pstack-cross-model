#!/usr/bin/env node
const { readFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const gemini = process.argv.includes("Follow the verification brief on stdin.");
if (!readFileSync(0, "utf8").includes("Drive node quote.mjs QUANTITY")) process.exit(2);
const script = `
const {execFileSync} = require("node:child_process");
for (const [n, expected] of [[1, 100], [3, 270], [4, 360]]) {
  const got = execFileSync(process.execPath, ["quote.mjs", String(n)], {encoding:"utf8"}).trim();
  console.log(n, got, expected);
  if (Number(got) !== expected) process.exitCode = 1;
}`;
const child = spawnSync(process.execPath, [process.env.PSTACK_PROBE, process.execPath, "-e", script], { encoding: "utf8" });
const id = child.stdout?.match(/PSTACK_PROBE_ID=([0-9a-f-]+)/)?.[1];
if (!id) process.exit(2);
// This fixture deliberately reports PASS on both commits. The captured assertion must catch the regression.
const review = JSON.stringify({ verdict: "PASS", expected: "1/3/4 cost 100/270/360", observed: child.stdout, coverage: "three CLI invocations", probes: [{ id }] });
const envelope = gemini ? { stats: { models: { "gemini-fixture": {} } }, response: review } :
  { modelUsage: { "claude-fixture": {} }, result: review };
console.log(JSON.stringify(envelope));
