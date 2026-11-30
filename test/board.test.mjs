import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, existsSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { canonicalTime, MAX_EVENT_LOG, MAX_RECEIPT_BYTES } from "../lib/dispatch.mjs";

const recordCli = fileURLToPath(new URL("../bin/record.mjs", import.meta.url));
const boardCli = fileURLToPath(new URL("../bin/board.mjs", import.meta.url));
const commit = "0123456789abcdef0123456789abcdef01234567";
const otherCommit = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const tree = "fedcba9876543210fedcba9876543210fedcba98";

function verifyReceipt(verdict, head = commit, extra = {}) {
  const passing = verdict === "PASS";
  return {
    version: 1,
    scope: "pr",
    authors: "openai",
    provider: "claude",
    requestedModel: "claude-fixture",
    family: "anthropic",
    verdict,
    task: "Drive node quote.mjs",
    base: tree,
    head,
    tree,
    check: {
      argv: ["node", "quote.mjs"],
      base: { status: 1, output: "100" },
      head: { status: passing ? 0 : 1, output: passing ? "270" : "300" },
    },
    models: ["claude-fixture"],
    report: {
      verdict,
      expected: "270",
      observed: extra.observed ?? "seen",
      coverage: "one and three",
      probes: [{ id: "probe-1" }],
    },
    probes: [{ id: "probe-1", argv: ["node", "quote.mjs"], status: passing ? 0 : 1, stdout: "out", stderr: "" }],
    finishedAt: "2026-01-15T04:05:59.000Z",
    ...extra,
  };
}

function pendingReceipt(extra = {}) {
  return {
    version: 1,
    scope: "pr",
    authors: "openai",
    provider: "claude",
    requestedModel: "claude-fixture",
    family: "anthropic",
    verdict: "PENDING",
    task: "Drive node quote.mjs",
    base: tree,
    head: commit,
    tree,
    check: { argv: ["node", "quote.mjs"], base: { status: 1, output: "" }, head: { status: 0, output: "" } },
    reason: "claude exited 1",
    finishedAt: "2026-01-15T04:05:59.000Z",
    ...extra,
  };
}

function run(cli, args, options = {}) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", ...options });
}

function state() {
  return mkdtempSync(join(tmpdir(), "pstack-board-"));
}

test("timestamps stay UTC and incomplete dates are refused", () => {
  assert.equal(canonicalTime("2026-01-15T03:04:05Z"), "2026-01-15T03:04:05.000Z");
  assert.throws(() => canonicalTime("2026-02-31T00:00:00.000Z"));
  assert.throws(() => canonicalTime("2026-01-15T03:04:05+00:00"));
  assert.throws(() => canonicalTime("2026-01-15T03:04:05.000+00:00"));
});

test("recording requires explicit fields and appends without rewriting", t => {
  const root = state();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const missing = run(recordCli, ["dispatch", "--state", root, "--pane", "sess:0.1", "--coordinator", "coord", "--target", "reviewer", "--task", "pricing"]);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /invalid host/);
  assert.equal(existsSync(join(root, "dispatch")), false);

  const badTime = run(recordCli, ["dispatch", "--state", root, "--host", "lab", "--pane", "sess:0.1", "--coordinator", "coord", "--target", "reviewer", "--task", "pricing", "--at", "2026-01-15T03:04:05+00:00"]);
  assert.equal(badTime.status, 2);
  assert.match(badTime.stderr, /ISO-8601/);
  assert.equal(existsSync(join(root, "dispatch", "events.jsonl")), false);

  const short = run(recordCli, ["result", "--state", root, "--host", "lab", "--pane", "sess:0.1", "--coordinator", "coord", "--target", "reviewer", "--commit", "abc123"]);
  assert.equal(short.status, 2);
  assert.match(short.stderr, /invalid commit/);

  const first = run(recordCli, ["dispatch", "--state", root, "--host", "lab", "--pane", "sess:0.1", "--coordinator", "coord", "--target", "reviewer", "--task", "pricing", "--commit", commit, "--at", "2026-01-15T03:04:05Z"]);
  assert.equal(first.status, 0, first.stderr);
  const second = run(recordCli, ["result", "--state", root, "--host", "lab", "--pane", "sess:0.1", "--coordinator", "coord", "--target", "reviewer", "--task", "pricing", "--claim", "PASS", "--at", "2026-01-15T04:05:06.000Z"]);
  assert.equal(second.status, 0, second.stderr);
  const lines = readFileSync(join(root, "dispatch", "events.jsonl"), "utf8").trim().split("\n");
  assert.equal(lines.length, 2);
  const opening = JSON.parse(lines[0]);
  assert.equal(opening.at, "2026-01-15T03:04:05.000Z");
  assert.equal(opening.host, "lab");
  assert.equal(opening.type, "dispatch");
  assert.equal(JSON.parse(lines[1]).claim, "PASS");
  assert.equal(JSON.parse(lines[1]).type, "result");
});

test("secret material is refused and never written or echoed", t => {
  const root = state();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const token = "ghp_" + "a".repeat(24);
  const refused = run(recordCli, ["dispatch", "--state", root, "--host", "lab", "--pane", "sess:0.1", "--coordinator", "coord", "--target", "reviewer", "--task", "pricing", "--note", token]);
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /refusing secret material/);
  assert.equal(refused.stderr.includes(token), false);
  assert.equal(refused.stdout.includes(token), false);
  assert.equal(existsSync(join(root, "dispatch")), false);

  const key = run(recordCli, ["result", "--state", root, "--host", "lab", "--pane", "sess:0.1", "--coordinator", "coord", "--target", "reviewer", "--task", "pricing", "--note", "-----BEGIN OPENSSH PRIVATE KEY-----"]);
  assert.equal(key.status, 2);
  const tuic = run(recordCli, ["result", "--state", root, "--host", "lab", "--pane", "sess:0.1", "--coordinator", "coord", "--target", "reviewer", "--task", "pricing", "--note", "tuic://user:secret@203.0.113.10:443"]);
  assert.equal(tuic.status, 2);
  const assigned = "token=0123456789abcdef";
  const tokenNote = run(recordCli, ["dispatch", "--state", root, "--host", "lab", "--pane", "sess:0.1", "--coordinator", "coord", "--target", "reviewer", "--task", "pricing", "--note", assigned]);
  assert.equal(tokenNote.status, 2);
  assert.match(tokenNote.stderr, /refusing secret material/);
  assert.equal(tokenNote.stderr.includes("0123456789abcdef"), false);
  const quoted = run(recordCli, ["receipt", "--state", root, "--file", "-"], { input: JSON.stringify({ version: 1, scope: "pr", verdict: "PENDING", password: "0123456789abcdef" }) });
  assert.equal(quoted.status, 2);
  assert.equal(quoted.stderr.includes("0123456789abcdef"), false);
  assert.equal(existsSync(join(root, "dispatch")), false);
});

test("verify and advise receipts are stored only by explicit opt-in", t => {
  const root = state();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const verify = verifyReceipt("FAIL", commit, { observed: "UNIQUE_VERIFY_OBSERVED" });
  const bad = run(recordCli, ["receipt", "--state", root, "--file", "-"], { input: JSON.stringify({ mode: "fixture", counts: {}, results: [] }) });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /unrecognized receipt/);
  assert.equal(existsSync(join(root, "dispatch", "receipts")), false);

  const mismatch = run(recordCli, ["receipt", "--state", root, "--file", "-", "--commit", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"], { input: JSON.stringify(verify) });
  assert.equal(mismatch.status, 2);
  assert.match(mismatch.stderr, /does not match/);
  assert.equal(existsSync(join(root, "dispatch", "receipts")), false);

  const stored = run(recordCli, ["receipt", "--state", root, "--file", "-", "--id", "kept-verify", "--task", "pricing"], { input: JSON.stringify(verify) });
  assert.equal(stored.status, 0, stored.stderr);
  const saved = JSON.parse(readFileSync(join(root, "dispatch", "receipts", "kept-verify.json"), "utf8"));
  assert.equal(saved.kind, "verify");
  assert.equal(saved.join.commit, commit);
  assert.equal(saved.join.task, "pricing");
  assert.equal(saved.body.observed, "UNIQUE_VERIFY_OBSERVED");

  const advise = run(recordCli, ["receipt", "--state", root, "--file", "-", "--id", "kept-advice"], { input: JSON.stringify({ kind: "plan", provider: "gemini", requestedModel: "default", status: "RECEIVED", models: ["gemini-fixture"], advice: "Independent proposal" }) });
  assert.equal(advise.status, 0, advise.stderr);
  assert.equal(JSON.parse(advise.stdout).kind, "advise");
  const duplicate = run(recordCli, ["receipt", "--state", root, "--file", "-", "--id", "kept-verify"], { input: JSON.stringify(verify) });
  assert.equal(duplicate.status, 2);
  assert.match(duplicate.stderr, /already exists/);
  assert.equal(JSON.parse(readFileSync(join(root, "dispatch", "receipts", "kept-verify.json"), "utf8")).body.verdict, "FAIL");

  const token = "github_pat_" + "b".repeat(24);
  const leaked = run(recordCli, ["receipt", "--state", root, "--file", "-"], { input: JSON.stringify({ ...verify, task: token }) });
  assert.equal(leaked.status, 2);
  assert.equal(leaked.stderr.includes(token), false);
  assert.equal(existsSync(join(root, "dispatch", "receipts", "kept-verify.json")), true);
});

test("the board shows an empty store as 未取得 and does not create it", t => {
  const root = join(state(), "missing");
  t.after(() => rmSync(join(root, ".."), { recursive: true, force: true }));
  const empty = run(boardCli, ["--state", root]);
  assert.equal(empty.status, 0, empty.stderr);
  assert.match(empty.stdout, /未取得/);
  assert.match(empty.stdout, /不表示工作未发生/);
  assert.match(empty.stdout, /该来源没有可显示的已写入记录/);
  assert.match(empty.stdout, /没有已写入的事件/);
  assert.doesNotMatch(empty.stdout, /已核实|助手自称|空闲|idle|在线/);
  assert.equal(existsSync(root), false);

  const forced = run(boardCli, ["--empty"]);
  assert.equal(forced.status, 0, forced.stderr);
  assert.match(forced.stdout, /视图: 空存储/);
  assert.match(forced.stdout, /来源目录: 未取得/);
  assert.match(forced.stdout, /不连接 Pebrel、SSH 或远程 tmux/);
  assert.doesNotMatch(forced.stdout, /已核实|助手自称/);
});

test("the example board keeps claims, receipts and gaps apart", () => {
  const shown = run(boardCli, ["--example"]);
  assert.equal(shown.status, 0, shown.stderr);
  assert.match(shown.stdout, /视图: 示例夹具/);
  assert.match(shown.stdout, /不是本机状态，也不是实时窗格/);
  const [events, rest] = shown.stdout.split("## 已保存回执");
  const [receipts, evals] = rest.split("## 评测回执");
  const claimed = events.slice(events.indexOf("助手自称 PASS") - 80, events.indexOf("助手自称 PASS") + 180);
  assert.match(claimed, /已核实 FAIL verify:example-verify/);
  assert.doesNotMatch(claimed, /已核实 PASS/);
  const unbound = events.slice(events.indexOf("example-implementer"), events.indexOf("example-implementer") + 360);
  assert.match(unbound, /助手自称 RECEIVED/);
  assert.match(unbound, /回执: 未取得/);
  assert.doesNotMatch(unbound, /已核实/);
  assert.match(events, /这一行无法读取/);
  assert.match(events, /记录不完整，未补全/);
  assert.doesNotMatch(shown.stdout, /this is not json|UNIQUE_VERIFY_OBSERVED|UNIQUE_PROBE_TAIL/);
  assert.match(receipts, /已核实 FAIL/);
  assert.match(receipts, /已核实 RECEIVED/);
  assert.match(receipts, /已核实 PENDING/);
  assert.match(receipts, /协调者: 未取得/);
  assert.doesNotMatch(events, /example-loose/);
  assert.match(evals, /mode 字段（评测回执原文，不是窗格状态）: fixture/);
  assert.match(evals, /目录名不作为时间或结论/);
  assert.match(evals, /分项1 分项回执: 已核实 FAIL/);
  assert.match(evals, /分项2 分项回执: 未取得/);
  assert.match(evals, /falseFail=1/);
  assert.match(evals, /协调者: 未取得/);
});

test("a written store renders bound receipts and refuses to overwrite itself", t => {
  const root = state();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const verify = verifyReceipt("FAIL");
  assert.equal(run(recordCli, ["receipt", "--state", root, "--file", "-", "--id", "kept-verify", "--task", "pricing"], { input: JSON.stringify(verify) }).status, 0);
  assert.equal(run(recordCli, ["dispatch", "--state", root, "--host", "lab", "--pane", "sess:0.1", "--coordinator", "coord", "--target", "reviewer", "--commit", commit, "--at", "2026-01-15T03:04:05.000Z"]).status, 0);
  assert.equal(run(recordCli, ["result", "--state", root, "--host", "lab", "--pane", "sess:0.1", "--coordinator", "coord", "--target", "reviewer", "--commit", commit, "--claim", "PASS", "--note", "operator note <tag>", "--at", "2026-01-15T04:05:06.000Z"]).status, 0);
  const before = readFileSync(join(root, "dispatch", "events.jsonl"));
  const htmlDir = mkdtempSync(join(tmpdir(), "pstack-html-"));
  t.after(() => rmSync(htmlDir, { recursive: true, force: true }));
  const html = join(htmlDir, "board.html");
  const shown = run(boardCli, ["--state", root, "--html", html]);
  assert.equal(shown.status, 0, shown.stderr);
  assert.deepEqual(readFileSync(join(root, "dispatch", "events.jsonl")), before);
  assert.match(shown.stdout, /助手自称 PASS/);
  assert.match(shown.stdout, /已核实 FAIL verify:kept-verify/);
  assert.doesNotMatch(shown.stdout, /已核实 PASS/);
  const page = readFileSync(html, "utf8");
  assert.equal(statSync(html).mode & 0o777, 0o600);
  assert.match(page, /助手自称 PASS/);
  assert.match(page, /已核实 FAIL/);
  assert.match(page, /&lt;tag&gt;/);
  assert.doesNotMatch(page, /<script|<tag>/);
  const blocked = run(boardCli, ["--state", root, "--html", join(root, "dispatch", "events.jsonl")]);
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /refusing to write HTML/);
  assert.equal(readFileSync(join(root, "dispatch", "events.jsonl"), "utf8").includes("已核实"), false);
});

test("eval receipts are read from summary fields, not directory names or mtimes", t => {
  const root = state();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const runDir = join(root, "evals", "2026-04-05T06-07-08.000Z-abcdef");
  mkdirSync(runDir, { recursive: true });
  const stamped = new Date("2020-01-01T00:00:00.000Z");
  writeFileSync(join(runDir, "summary.json"), JSON.stringify({
    mode: "live",
    finishedAt: "2026-04-05T06:09:00.000Z",
    counts: { correct: 0, falsePass: 0, falseFail: 0, pending: 9 },
    results: [{ provider: "claude", scope: "pr", expected: "PASS", actual: "PENDING", outcome: "pending", receipt: "missing-case.json" }],
  }));
  const summaryPath = join(runDir, "summary.json");
  utimesSync(summaryPath, stamped, stamped);
  utimesSync(runDir, stamped, stamped);
  const shown = run(boardCli, ["--state", root]);
  assert.equal(shown.status, 0, shown.stderr);
  assert.match(shown.stdout, /开始: 未取得/);
  assert.match(shown.stdout, /结束: 2026-04-05T06:09:00.000Z/);
  assert.match(shown.stdout, /pending=9/);
  assert.match(shown.stdout, /分项1 分项回执: 未取得/);
  assert.match(shown.stdout, /mode 字段（评测回执原文，不是窗格状态）: live/);
  assert.doesNotMatch(shown.stdout, /2020-01-01|开始: 2026-04-05T06:07:08/);
});

test("a poisoned log is not copied onto the board", t => {
  const root = state();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "dispatch"), { recursive: true });
  const token = "ghp_" + "c".repeat(24);
  writeFileSync(join(root, "dispatch", "events.jsonl"), JSON.stringify({
    version: 1, type: "dispatch", at: "2026-01-15T03:04:05.000Z", host: "lab", pane: "sess:0.1",
    coordinator: "coord", target: "reviewer", join: { task: "pricing" }, note: token,
  }) + "\n");
  const shown = run(boardCli, ["--state", root]);
  assert.equal(shown.status, 0, shown.stderr);
  assert.match(shown.stdout, /记录含疑似机密，已拒绝显示/);
  assert.equal(shown.stdout.includes(token), false);
});

test("a receipt whose stored form exceeds the read limit is refused", t => {
  const root = state();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let chosen = null;
  let low = 0;
  let high = MAX_RECEIPT_BYTES;
  while (low <= high) {
    const n = Math.floor((low + high) / 2);
    const body = verifyReceipt("FAIL", commit, { observed: "x".repeat(n) });
    const compact = Buffer.byteLength(JSON.stringify(body));
    const stored = Buffer.byteLength(JSON.stringify({
      version: 1, id: "sized-receipt", kind: "verify", storedAt: "2026-01-15T00:00:00.000Z", join: { commit }, body,
    }, null, 2) + "\n");
    if (compact <= MAX_RECEIPT_BYTES && stored > MAX_RECEIPT_BYTES) { chosen = body; break; }
    if (stored <= MAX_RECEIPT_BYTES) low = n + 1;
    else high = n - 1;
  }
  assert.ok(chosen);
  const recorded = run(recordCli, ["receipt", "--state", root, "--file", "-", "--id", "sized-receipt"], { input: JSON.stringify(chosen) });
  assert.equal(recorded.status, 2, recorded.stderr);
  assert.match(recorded.stderr, /too large/);
  assert.equal(existsSync(join(root, "dispatch", "receipts", "sized-receipt.json")), false);
});

test("a contradicted receipt is not bound, and html output will not follow a symlink", t => {
  const root = state();
  const outside = state();
  t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); });
  const headA = "a".repeat(40);
  const headB = "b".repeat(40);
  mkdirSync(join(root, "dispatch", "receipts"), { recursive: true });
  writeFileSync(join(root, "dispatch", "receipts", "contradicted.json"), JSON.stringify({
    version: 1, id: "contradicted", kind: "verify", storedAt: "2026-01-15T04:06:00.000Z",
    join: { commit: headA },
    body: verifyReceipt("PASS", headB),
  }));
  const log = join(root, "dispatch", "events.jsonl");
  writeFileSync(log, JSON.stringify({
    version: 1, type: "result", at: "2026-01-15T04:05:06.000Z", host: "lab", pane: "sess:0.1",
    coordinator: "coord", target: "reviewer", join: { commit: headA, receipt: "contradicted" }, claim: "PASS",
  }) + "\n");
  const shown = run(boardCli, ["--state", root]);
  assert.equal(shown.status, 0, shown.stderr);
  const [events, receipts] = shown.stdout.split("## 已保存回执");
  assert.match(events, /回执: 未取得/);
  assert.doesNotMatch(events, /已核实/);
  assert.match(receipts, /关联字段与回执正文不一致/);
  assert.match(receipts, new RegExp("head: " + headB));
  const before = readFileSync(log);
  symlinkSync(log, join(outside, "board.html"));
  const viaFile = run(boardCli, ["--state", root, "--html", join(outside, "board.html")]);
  assert.equal(viaFile.status, 2);
  assert.match(viaFile.stderr, /symlink/);
  assert.deepEqual(readFileSync(log), before);
  symlinkSync(join(root, "dispatch"), join(outside, "linked"));
  const viaDir = run(boardCli, ["--state", root, "--html", join(outside, "linked", "board.html")]);
  assert.equal(viaDir.status, 2);
  assert.match(viaDir.stderr, /symlink/);
  assert.equal(existsSync(join(root, "dispatch", "board.html")), false);
  assert.deepEqual(readFileSync(log), before);
});

test("retries, short hashes, symlinked state, and an oversized log stay fail-closed", t => {
  const root = state();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const args = ["dispatch", "--state", root, "--host", "lab", "--pane", "sess:0.1", "--coordinator", "coord", "--target", "reviewer", "--task", "pricing", "--id", "retry-one", "--at", "2026-01-15T03:04:05.000Z"];
  assert.equal(run(recordCli, args).status, 0);
  assert.equal(run(recordCli, args).status, 0);
  const lines = readFileSync(join(root, "dispatch", "events.jsonl"), "utf8").trim().split("\n");
  assert.equal(lines.length, 1);
  const changed = run(recordCli, args.slice(0, -1).concat(["2026-01-15T03:04:06.000Z"]));
  assert.equal(changed.status, 2);
  assert.match(changed.stderr, /already exists/);
  assert.equal(readFileSync(join(root, "dispatch", "events.jsonl"), "utf8").trim().split("\n").length, 1);

  const reserved = run(recordCli, ["result", "--state", root, "--host", "lab", "--pane", "sess:0.1", "--coordinator", "coord", "--target", "reviewer", "--receipt", "con"]);
  assert.equal(reserved.status, 2);
  assert.match(reserved.stderr, /invalid receipt/);
  const shortHead = run(recordCli, ["receipt", "--state", root, "--file", "-"], { input: JSON.stringify({ version: 1, scope: "pr", verdict: "FAIL", head: "abc" }) });
  assert.equal(shortHead.status, 2);
  assert.match(shortHead.stderr, /full commit id/);
  const pending = run(recordCli, ["receipt", "--state", root, "--file", "-", "--id", "pending-only"], { input: JSON.stringify({ version: 1, scope: "pr", verdict: "PENDING", provider: "claude" }) });
  assert.equal(pending.status, 2);
  assert.match(pending.stderr, /incomplete receipt/);
  const barePass = run(recordCli, ["receipt", "--state", root, "--file", "-"], { input: JSON.stringify({ version: 1, scope: "pr", verdict: "PASS" }) });
  assert.equal(barePass.status, 2);

  const real = state();
  const linkParent = state();
  t.after(() => { rmSync(real, { recursive: true, force: true }); rmSync(linkParent, { recursive: true, force: true }); });
  const link = join(linkParent, "state");
  symlinkSync(real, link);
  assert.equal(run(recordCli, ["dispatch", "--state", link, "--host", "lab", "--pane", "sess:0.1", "--coordinator", "coord", "--target", "reviewer", "--task", "linked", "--at", "2026-01-15T03:04:05.000Z"]).status, 0);
  const linked = run(boardCli, ["--state", link]);
  assert.equal(linked.status, 0, linked.stderr);
  assert.match(linked.stdout, /task: linked/);
  assert.equal(existsSync(join(real, "dispatch", "events.jsonl")), true);

  const outside = join(linkParent, "outside.jsonl");
  writeFileSync(outside, "keep\n");
  rmSync(join(root, "dispatch", "events.jsonl"));
  symlinkSync(outside, join(root, "dispatch", "events.jsonl"));
  const followed = run(recordCli, ["dispatch", "--state", root, "--host", "lab", "--pane", "sess:0.1", "--coordinator", "coord", "--target", "reviewer", "--task", "other", "--at", "2026-01-15T08:00:00.000Z"]);
  assert.equal(followed.status, 2);
  assert.match(followed.stderr, /symlink/);
  assert.equal(readFileSync(outside, "utf8"), "keep\n");

  const first = JSON.stringify({ version: 1, type: "dispatch", at: "2026-01-15T03:04:05.000Z", host: "lab", pane: "sess:0.1", coordinator: "coord", target: "reviewer", join: { task: "kept" } });
  const later = JSON.stringify({ version: 1, type: "dispatch", at: "2026-01-15T09:00:00.000Z", host: "lab", pane: "sess:0.1", coordinator: "coord", target: "reviewer", join: { task: "hidden" } });
  const bulky = state();
  t.after(() => rmSync(bulky, { recursive: true, force: true }));
  mkdirSync(join(bulky, "dispatch"), { recursive: true });
  writeFileSync(join(bulky, "dispatch", "events.jsonl"), first + "\n" + " ".repeat(MAX_EVENT_LOG) + later + "\n");
  const partial = run(boardCli, ["--state", bulky]);
  assert.equal(partial.status, 0, partial.stderr);
  assert.match(partial.stdout, /task: kept/);
  assert.match(partial.stdout, /事件日志超过读取上限，其余未读取/);
  assert.doesNotMatch(partial.stdout, /task: hidden/);

  if (process.getuid?.() !== 0) {
    const locked = state();
    t.after(() => { chmodSync(locked, 0o700); rmSync(locked, { recursive: true, force: true }); });
    chmodSync(locked, 0);
    const denied = run(boardCli, ["--state", locked]);
    assert.equal(denied.status, 2);
    assert.match(denied.stderr, /cannot read state/);
    assert.doesNotMatch(denied.stdout, /没有可显示的已写入记录/);
  }
});

test("a PASS without probe evidence is not stored or shown as verified", t => {
  const root = state();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bare = { version: 1, scope: "pr", verdict: "PASS", head: commit };
  const refused = run(recordCli, ["receipt", "--state", root, "--file", "-", "--id", "bare-pass"], { input: JSON.stringify(bare) });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /incomplete receipt/);
  assert.equal(existsSync(join(root, "dispatch", "receipts", "bare-pass.json")), false);
  mkdirSync(join(root, "dispatch", "receipts"), { recursive: true });
  writeFileSync(join(root, "dispatch", "receipts", "bare-pass.json"), JSON.stringify({
    version: 1, id: "bare-pass", kind: "verify", storedAt: "2026-01-15T04:06:00.000Z", join: { commit }, body: bare,
  }));
  writeFileSync(join(root, "dispatch", "events.jsonl"), JSON.stringify({
    version: 1, type: "result", at: "2026-01-15T04:05:06.000Z", host: "lab", pane: "sess:0.1",
    coordinator: "coord", target: "reviewer", join: { commit, receipt: "bare-pass" }, claim: "PASS",
  }) + "\n");
  const hidden = run(boardCli, ["--state", root]);
  assert.equal(hidden.status, 0, hidden.stderr);
  assert.doesNotMatch(hidden.stdout, /已核实 PASS/);
  assert.match(hidden.stdout, /回执无法读取|未取得/);

  const realPass = run(recordCli, ["receipt", "--state", root, "--file", "-", "--id", "real-pass", "--task", "pricing"], { input: JSON.stringify(verifyReceipt("PASS")) });
  assert.equal(realPass.status, 0, realPass.stderr);
  const realPending = run(recordCli, ["receipt", "--state", root, "--file", "-", "--id", "real-pending"], { input: JSON.stringify(pendingReceipt()) });
  assert.equal(realPending.status, 0, realPending.stderr);
  const thinAdvice = run(recordCli, ["receipt", "--state", root, "--file", "-"], { input: JSON.stringify({ kind: "plan", provider: "gemini", status: "RECEIVED", advice: "only some fields" }) });
  assert.equal(thinAdvice.status, 2);
  assert.match(thinAdvice.stderr, /incomplete receipt/);
  assert.equal(run(recordCli, ["result", "--state", root, "--host", "lab", "--pane", "sess:0.2", "--coordinator", "coord", "--target", "reviewer", "--receipt", "real-pass", "--at", "2026-01-15T04:07:00.000Z"]).status, 0);
  assert.equal(run(recordCli, ["result", "--state", root, "--host", "lab", "--pane", "sess:0.3", "--coordinator", "coord", "--target", "reviewer", "--receipt", "real-pending", "--at", "2026-01-15T04:08:00.000Z"]).status, 0);
  const shown = run(boardCli, ["--state", root]);
  assert.match(shown.stdout, /已核实 PASS verify:real-pass/);
  assert.match(shown.stdout, /已核实 PENDING verify:real-pending/);
});

test("existing verifier commands stay free of the dispatch store", () => {
  for (const name of ["verify.mjs", "advise.mjs", "eval.mjs", "probe.mjs"]) {
    const text = readFileSync(new URL("../bin/" + name, import.meta.url), "utf8");
    assert.doesNotMatch(text, /dispatch|pstack-record|pstack-board/);
  }
  const store = readFileSync(new URL("../lib/dispatch.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(store, /mtime|birthtime|hostname\(|child_process|tmux |pebrel/i);
  const installer = readFileSync(new URL("../install-local.sh", import.meta.url), "utf8");
  for (const name of ["verify.mjs", "eval.mjs", "advise.mjs", "record.mjs", "board.mjs"]) {
    assert.match(installer, new RegExp(name.replace(".", "\\.")));
  }
  assert.match(installer, /--daily/);
  assert.equal(run(recordCli, ["--help"]).status, 0);
  assert.equal(run(boardCli, ["--help"]).status, 0);
  assert.equal(run(recordCli, []).status, 2);
});
