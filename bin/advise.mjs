#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseModelReply, providerArgs } from "../lib/provider.mjs";

const usage = "pstack-advise plan|ux claude|gemini MODEL|default BRIEF_FILE";
const [kind, provider, model, briefPath, ...extra] = process.argv.slice(2);
if (kind === "--help") { console.log(usage); process.exit(0); }
const questions = {
  plan: "Propose your own approach. Explain the main choice, the trade-off and a concrete test that would distinguish it from an alternative.",
  ux: "Review the supplied interface for the named audience and task. Identify confusing wording or behavior, suggest a revision and list any capability the coordinator must verify.",
};
const result = { kind, provider, requestedModel: model, status: "PENDING" };
let scratch;
try {
  if (!Object.hasOwn(questions, kind) || !model || !briefPath || extra.length) throw new Error(usage);
  const args = providerArgs(provider, model, true);
  const brief = readFileSync(briefPath, "utf8").trim();
  if (!brief) throw new Error("empty brief");
  scratch = mkdtempSync(join(tmpdir(), "pstack-advice-"));
  const prompt = [questions[kind], "Use only the supplied brief. Mark missing facts as open questions. Answer in the language of the brief.", brief].join("\n\n");
  const child = spawnSync(args[0], args.slice(1), { cwd: scratch, input: prompt,
    encoding: "utf8", timeout: 5 * 60_000, maxBuffer: 4 * 1024 * 1024 });
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error(provider + " stopped: " + (child.signal ?? child.status));
  const reply = parseModelReply(provider, child.stdout);
  result.models = reply.models;
  result.advice = reply.text;
  result.status = "RECEIVED";
} catch (error) {
  result.reason = error.message;
  process.exitCode = 2;
} finally {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  console.log(JSON.stringify(result, null, 2));
}
