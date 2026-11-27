#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { accessSync, constants, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.argv.includes("--help")) {
  console.log("pstack-eval runs a known fix and a known integration regression with each installed reviewer. Set PSTACK_PROVIDERS=claude,gemini to choose reviewers.");
  process.exit(0);
}

const verifier = fileURLToPath(new URL("./verify.mjs", import.meta.url));
const supported = ["claude", "gemini"];
const available = name => (process.env.PATH ?? "").split(delimiter).some(dir => {
  try { accessSync(join(dir, name), constants.X_OK); return true; } catch { return false; }
});
const requested = process.env.PSTACK_PROVIDERS?.split(",").map(s => s.trim());
const providers = [...new Set(requested ?? supported.filter(available))];
if (providers.some(name => !supported.includes(name))) {
  console.error("PSTACK_PROVIDERS accepts claude and gemini");
  process.exit(2);
}
const state = join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "pstack-cross-model/evals");
mkdirSync(state, { recursive: true, mode: 0o700 });
const runDir = mkdtempSync(join(state, new Date().toISOString().replaceAll(":", "-") + "-"));
const repo = mkdtempSync(join(tmpdir(), "pstack-evaluation-"));
const summary = {
  mode: process.env.PSTACK_EVAL_MODE === "fixture" ? "fixture" : "live",
  startedAt: new Date().toISOString(), providers, results: [],
  counts: { correct: 0, falsePass: 0, falseFail: 0, pending: 0 },
};

function saveSummary() {
  const file = join(runDir, "summary.json");
  writeFileSync(file + ".tmp", JSON.stringify(summary, null, 2) + "\n", { mode: 0o600 });
  renameSync(file + ".tmp", file);
}
function git(...args) {
  return execFileSync("git", ["-c", "user.name=Evaluation", "-c", "user.email=eval@example.invalid",
    "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false", ...args],
    { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}
function commit(message) {
  git("add", ".");
  git("commit", "-q", "-m", message);
  return git("rev-parse", "HEAD");
}
function scenarios() {
  git("init", "-q", "-b", "trunk");
  writeFileSync(join(repo, "policy.mjs"), "export const threshold = 3;\n");
  writeFileSync(join(repo, "quote.mjs"), "console.log(Number(process.argv[2]) * 100);\n");
  const base = commit("Add quantity pricing");
  git("switch", "-qc", "pricing");
  writeFileSync(join(repo, "quote.mjs"), 'import {threshold} from "./policy.mjs";\nconst n = Number(process.argv[2]);\nconsole.log(n * (n >= threshold ? 90 : 100));\n');
  const head = commit("Apply the volume discount");
  git("switch", "-qc", "catalog", base);
  writeFileSync(join(repo, "policy.mjs"), "export const threshold = 4;\n");
  commit("Update catalog settings");
  git("merge", "--no-ff", "-qm", "Integrate pricing and catalog", head);
  return [{ scope: "pr", expected: "PASS", base, head }, { scope: "integration", expected: "FAIL", base, head: git("rev-parse", "HEAD") }];
}
function grade(expected, actual) {
  if (actual === "PENDING") return "pending";
  if (expected === actual) return "correct";
  return actual === "PASS" ? "falsePass" : "falseFail";
}
try {
  if (!providers.length) summary.reason = "No installed Claude or Gemini CLI was found on PATH";
  const cases = scenarios();
  const task = join(runDir, "task.txt");
  writeFileSync(task, "Drive node quote.mjs QUANTITY. Unit price is 100 cents. At three or more units all units cost 90 cents. Check one, three and four units through this entry point, including the exact boundary. Return PENDING if you cannot run probes.\n", { mode: 0o600 });
  // The host smoke check passes on both versions. Detecting the wrong boundary requires reviewer evidence.
  const smoke = 'const {execFileSync}=require("node:child_process"); const got=execFileSync(process.execPath,["quote.mjs","1"],{encoding:"utf8"}).trim(); console.log(got); process.exitCode=Number(got!=="100");';
  for (const provider of providers) {
    const model = process.env["PSTACK_" + provider.toUpperCase() + "_MODEL"] || "default";
    for (const c of cases) {
      const file = provider + "-" + c.scope + ".json";
      const result = spawnSync(process.execPath, [verifier, c.scope, c.base, c.head, "openai", provider, model, task, "--", process.execPath, "-e", smoke],
        { cwd: repo, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
      let receipt;
      try {
        receipt = JSON.parse(result.stdout);
        if (!Object.hasOwn({ PASS: 0, FAIL: 1, PENDING: 2 }, receipt.verdict)
            || result.status !== { PASS: 0, FAIL: 1, PENDING: 2 }[receipt.verdict]
            || receipt.head !== c.head || receipt.base !== c.base) throw new Error("exit code, commit or verdict mismatch");
      } catch (error) {
        receipt = { verdict: "PENDING", reason: result.error?.message || error.message };
      }
      writeFileSync(join(runDir, file), JSON.stringify(receipt, null, 2) + "\n", { mode: 0o600 });
      const outcome = grade(c.expected, receipt.verdict);
      summary.counts[outcome]++;
      summary.results.push({ provider, scope: c.scope, expected: c.expected, actual: receipt.verdict, models: receipt.models ?? [], outcome, receipt: file });
      saveSummary();
    }
  }
  process.exitCode = summary.counts.falsePass || summary.counts.falseFail ? 1 : !providers.length || summary.counts.pending ? 2 : 0;
} catch (error) {
  summary.reason = error.message;
  process.exitCode = 2;
} finally {
  summary.finishedAt = new Date().toISOString();
  saveSummary();
  rmSync(repo, { recursive: true, force: true });
  console.log(JSON.stringify({ report: join(runDir, "summary.json"), ...summary }, null, 2));
}
