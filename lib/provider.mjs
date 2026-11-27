export const families = { claude: "anthropic", gemini: "google" };

function requiredText(value, name) {
  if (typeof value !== "string" || !value.trim()) throw new Error("missing " + name);
  return value.trim();
}

export function providerArgs(provider, model, adviceOnly = false) {
  if (!Object.hasOwn(families, provider)) throw new Error("unknown provider");
  const args = provider === "claude"
    ? ["claude", "-p"]
    : ["gemini", "-p", adviceOnly ? "Read the independent brief on stdin." : "Follow the verification brief on stdin."];
  if (model !== "default") args.push("--model", model);
  if (adviceOnly && provider === "claude") args.push("--tools", "", "--disallowedTools", "mcp__*");
  if (adviceOnly && provider === "gemini") args.push("--approval-mode", "plan");
  return [...args, "--output-format", "json"];
}

export function parseModelReply(provider, stdout) {
  const response = JSON.parse(stdout);
  if (response.is_error || response.error) throw new Error("provider returned an error");
  const usage = provider === "claude" ? response.modelUsage : response.stats?.models;
  const models = Object.keys(usage ?? {});
  if (!models.length) throw new Error("provider omitted model identity");
  const familyPrefix = provider === "claude" ? "claude-" : "gemini-";
  if (!models.every(name => name.startsWith(familyPrefix))) throw new Error("unexpected model family");
  const raw = provider === "claude" ? response.result : response.response;
  return { models, text: requiredText(raw, "response text") };
}

export function parseReview(provider, stdout) {
  const { models, text } = parseModelReply(provider, stdout);
  const report = JSON.parse(text.replace(/^\x60\x60\x60(?:json)?\s*\n([\s\S]*?)\n\x60\x60\x60$/i, "$1"));
  if (!["PASS", "FAIL", "PENDING"].includes(report.verdict)) throw new Error("unknown verdict");
  for (const field of ["expected", "observed", "coverage"]) requiredText(report[field], field);
  if (!Array.isArray(report.probes)) throw new Error("missing probes");
  if (report.verdict !== "PENDING" && !report.probes.length) throw new Error("no independently run probes");
  for (const probe of report.probes) {
    requiredText(probe.id, "probe.id");
    if (probe.expectedStatus !== undefined && (!Number.isInteger(probe.expectedStatus) || probe.expectedStatus < 0 || probe.expectedStatus > 255)) {
      throw new Error("invalid probe.expectedStatus");
    }
  }
  return { models, report };
}

export function selectReviewer(provider, authors) {
  if (!Object.hasOwn(families, provider)) throw new Error("unknown provider");
  const aliases = new Map([["claude", "anthropic"], ["gemini", "google"], ["codex", "openai"], ["gpt", "openai"]]);
  const assigned = authors.split(",").map(s => s.trim().toLowerCase()).map(family => aliases.get(family) ?? family);
  if (!assigned.every(f => /^[a-z][a-z0-9-]*$/.test(f))) throw new Error("missing author family");
  if (assigned.includes(families[provider])) throw new Error("reviewer family implemented this change");
  return families[provider];
}

export function decide(report, baselineStatus, headStatus, clean) {
  if (!clean || report.verdict === "PENDING" || headStatus == null) return "PENDING";
  if (report.verdict === "FAIL" || headStatus !== 0) return "FAIL";
  return baselineStatus == null ? "PENDING" : "PASS";
}
