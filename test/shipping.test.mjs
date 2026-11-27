import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { decide, parseReview, selectReviewer } from "../lib/provider.mjs";

const cli = fileURLToPath(new URL("../bin/verify.mjs", import.meta.url));
const report = { verdict: "PASS", expected: "new", observed: "new", coverage: "fixture file", probes: [{ id: "probe-id" }] };

test("model identity, family separation and runtime evidence", () => {
  assert.throws(() => selectReviewer("claude", "openai,anthropic"));
  assert.throws(() => selectReviewer("claude", "Claude"));
  assert.equal(selectReviewer("gemini", "openai,anthropic"), "google");
  assert.throws(() => parseReview("claude", JSON.stringify({ result: JSON.stringify(report) })));
  const envelope = r => JSON.stringify({ stats: { models: { "gemini-fixture": {} } }, response: JSON.stringify(r) });
  assert.equal(parseReview("gemini", envelope(report)).models[0], "gemini-fixture");
  assert.throws(() => parseReview("gemini", envelope({ ...report, probes: [] })));
  assert.equal(decide(report, 1, 1, true), "FAIL");
  assert.equal(decide(report, 1, 0, false), "PENDING");
});

test("runs a real Git change with fixture providers and removes its detached worktrees", t => {
  const dir = mkdtempSync(join(tmpdir(), "cross-model-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = join(dir, "repo"), bin = join(dir, "bin");
  mkdirSync(repo); mkdirSync(bin);
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-q");
  git("config", "user.email", "fixture@example.invalid"); git("config", "user.name", "Fixture");
  writeFileSync(join(repo, "value"), "old"); git("add", "value"); git("commit", "-qm", "base");
  writeFileSync(join(repo, "value"), "new"); git("commit", "-qam", "head");
  const task = join(dir, "task.txt");
  writeFileSync(task, "Opening value returns new");
  const env = { ...process.env, PATH: bin + delimiter + process.env.PATH };
  const check = [process.execPath, "-e", "const v=require('node:fs').readFileSync('value','utf8'); console.log('HOST_CHECK_RESULT',v); process.exitCode=Number(v!=='new')"];
  function verify(scope, provider) {
    const args = [cli, scope, "HEAD~1", "HEAD", "openai", provider, provider + "-fixture", task, "--", ...check];
    const result = spawnSync(process.execPath, args, { cwd: repo, env, encoding: "utf8" });
    return { code: result.status, ...JSON.parse(result.stdout) };
  }
  for (const [provider, scope] of [["claude", "pr"], ["gemini", "integration"]]) {
    const program = `#!/usr/bin/env node
const {readFileSync} = require("node:fs");
const args=process.argv.slice(2), model=args[args.indexOf("--model")+1];
const prompt=readFileSync(0,"utf8");
if (!prompt.includes("Opening value returns new") || prompt.includes("HOST_CHECK_RESULT") || prompt.includes('"evidence":')) process.exit(3);
let id="made-up";
if (!process.env.FIXTURE_SKIP_PROBE) {
  const cmd="process.stdout.write(require('node:fs').readFileSync('value','utf8'))";
  const script=cmd+"; process.exitCode="+Number(process.env.FIXTURE_PROBE_EXIT || 0);
  const child=require("node:child_process").spawnSync(process.execPath,[process.env.PSTACK_PROBE,process.execPath,"-e",script],{encoding:"utf8"});
  const output=child.stdout;
  id=output.split("PSTACK_PROBE_ID=")[1].trim();
}
const seen=readFileSync("value","utf8");
const r=JSON.stringify({verdict:"PASS",expected:"new",observed:seen,coverage:"fixture",probes:[{id,expectedStatus:process.env.FIXTURE_EXPECTED_EXIT === undefined ? undefined : Number(process.env.FIXTURE_EXPECTED_EXIT)}]});
console.log(JSON.stringify(model.startsWith("claude-") ? {modelUsage:{[model]:{}},result:r} : {stats:{models:{[model]:{}}},response:r}));`;
    writeFileSync(join(bin, provider), program, { mode: 0o755 });
    const receipt = verify(scope, provider);
    assert.equal(receipt.code, 0, JSON.stringify(receipt));
    assert.equal(receipt.verdict, "PASS");
    assert.equal(receipt.head, git("rev-parse", "HEAD"));
    assert.equal(receipt.tree, git("rev-parse", "HEAD^{tree}"));
    assert.equal(receipt.check.base.status, 1);
    assert.equal(receipt.check.head.status, 0);
    assert.match(receipt.check.head.output, /HOST_CHECK_RESULT new/);
    assert.deepEqual(receipt.models, [provider + "-fixture"]);
    assert.equal(receipt.probes[0].stdout, "new");
    assert.equal(receipt.probes[0].id, receipt.report.probes[0].id);
  }
  env.FIXTURE_PROBE_EXIT = "7";
  const falsePass = verify("pr", "claude");
  assert.equal(falsePass.verdict, "FAIL", "a reviewer claimed PASS while its probe unexpectedly exited 7");
  assert.equal(falsePass.code, 1);
  assert.equal(falsePass.probes[0].status, 7);
  env.FIXTURE_EXPECTED_EXIT = "7";
  assert.equal(verify("pr", "claude").verdict, "PASS", "a checked rejection can be the expected behavior");
  env.FIXTURE_EXPECTED_EXIT = "-1";
  assert.equal(verify("pr", "claude").verdict, "PENDING", "invalid exit status cannot support a verdict");
  delete env.FIXTURE_PROBE_EXIT;
  delete env.FIXTURE_EXPECTED_EXIT;
  env.FIXTURE_SKIP_PROBE = "1";
  const unverified = verify("pr", "claude");
  assert.equal(unverified.code, 2);
  assert.match(unverified.reason, /no matching execution/);
  delete env.FIXTURE_SKIP_PROBE;
  writeFileSync(join(bin,"claude"), "#!/bin/sh\nexit 9\n");
  const pending = verify("pr","claude");
  assert.equal(pending.code, 2);
  assert.equal(pending.verdict, "PENDING");
  assert.equal(git("worktree", "list", "--porcelain").split("\n").filter(l => l.startsWith("worktree ")).length, 1);
});
