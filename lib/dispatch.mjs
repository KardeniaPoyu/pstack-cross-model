import { randomUUID } from "node:crypto";
import {
  closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, parse, relative, resolve, sep } from "node:path";

export const MAX_EVENT_LOG = 5_000_000;
export const MAX_RECEIPT_BYTES = 1_500_000;
const RESERVED_ID = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const identRe = /^(?!.*\.\.)[\p{L}\p{N}%][\p{L}\p{N}._:%/-]{0,200}$/u;
const taskRe = /^(?!.*\.\.)[\p{L}\p{N}][\p{L}\p{N}._:-]{0,120}$/u;
const commitRe = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/;
const receiptIdRe = /^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/;
const claimValues = new Set(["PASS", "FAIL", "PENDING", "RECEIVED"]);
const credentialKey = /^(?:password|passwd|secret|api[_-]?key|access[_-]?token|token)$/i;
const secretPatterns = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /-----BEGIN OPENSSH PRIVATE KEY-----/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bglpat-[A-Za-z0-9_-]{20,}/,
  /\bsk-[A-Za-z0-9]{20,}/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{20,}/,
  /tuic:\/\//i,
  /\bBearer\s+[A-Za-z0-9\-._~+/]{16,}/,
  /(?:^|[\s{,"'])(?:password|passwd|secret|api[_-]?key|access[_-]?token|token)["']?\s*[:=]\s*["']?\S{6,}/i,
];

export function storeRoot(env = process.env) {
  const base = env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  return join(base, "pstack-cross-model");
}

export function dispatchDir(root) {
  return join(root, "dispatch");
}

export function containsSecret(value) {
  if (typeof value === "string") return secretPatterns.some(pattern => pattern.test(value));
  if (Array.isArray(value)) return value.some(containsSecret);
  if (value && typeof value === "object") {
    return Object.entries(value).some(([key, item]) => {
      if (credentialKey.test(key) && typeof item === "string" && item.length >= 6) return true;
      return containsSecret(key) || containsSecret(item);
    });
  }
  return false;
}

export function canonicalTime(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) {
    throw new Error("timestamp must be ISO-8601 UTC ending in Z");
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) throw new Error("timestamp must be ISO-8601 UTC ending in Z");
  const canonical = new Date(parsed).toISOString();
  const padded = value.includes(".") ? value : value.replace(/Z$/, ".000Z");
  if (canonical !== padded) throw new Error("timestamp must be ISO-8601 UTC ending in Z");
  return canonical;
}

function usableIdent(value) {
  return typeof value === "string" && identRe.test(value);
}

function projectJoin(raw) {
  const join = {};
  const problems = [];
  if (raw === undefined || raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { join, problems: ["join"] };
  }
  for (const key of ["task", "commit", "receipt"]) {
    if (raw[key] === undefined) continue;
    const value = raw[key];
    const ok = key === "task" ? typeof value === "string" && taskRe.test(value)
      : key === "commit" ? typeof value === "string" && commitRe.test(value)
        : typeof value === "string" && receiptIdRe.test(value);
    if (!ok) problems.push(key);
    else join[key] = value;
  }
  if (!join.task && !join.commit && !join.receipt) problems.push("join");
  return { join, problems };
}

export function projectEvent(raw) {
  const problems = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { complete: false, problems: ["event"], event: {} };
  if (raw.version !== 1) problems.push("version");
  const type = raw.type === "dispatch" || raw.type === "result" ? raw.type : null;
  if (!type) problems.push("type");
  let at = null;
  try { at = canonicalTime(raw.at); } catch { problems.push("at"); }
  const host = usableIdent(raw.host) ? raw.host : null;
  const pane = usableIdent(raw.pane) ? raw.pane : null;
  const coordinator = usableIdent(raw.coordinator) ? raw.coordinator : null;
  const target = usableIdent(raw.target) ? raw.target : null;
  for (const [label, value] of [["host", host], ["pane", pane], ["coordinator", coordinator], ["target", target]]) {
    if (!value) problems.push(label);
  }
  const projected = projectJoin(raw.join);
  problems.push(...projected.problems);
  let claim = null;
  if (raw.claim !== undefined) {
    if (type === "result" && claimValues.has(raw.claim)) claim = raw.claim;
    else problems.push("claim");
  }
  let note = null;
  if (raw.note !== undefined) {
    if (typeof raw.note === "string" && raw.note.length > 0 && raw.note.length <= 200 && !/[\u0000-\u001F\u007F]/.test(raw.note)) note = raw.note;
    else problems.push("note");
  }
  const event = {
    version: 1,
    type,
    at,
    host,
    pane,
    coordinator,
    target,
    join: projected.join,
    example: raw.example === true,
  };
  if (claim) event.claim = claim;
  if (note) event.note = note;
  const unique = [...new Set(problems)];
  return { complete: unique.length === 0, problems: unique, event };
}

export function eventFromFlags(flags) {
  if (flags.at !== undefined) canonicalTime(flags.at);
  const raw = {
    version: 1,
    type: flags.type,
    at: flags.at ?? new Date().toISOString(),
    host: flags.host,
    pane: flags.pane,
    coordinator: flags.coordinator,
    target: flags.target,
    join: {},
  };
  if (flags.task !== undefined) raw.join.task = flags.task;
  if (flags.commit !== undefined) raw.join.commit = flags.commit;
  if (flags.receipt !== undefined) raw.join.receipt = flags.receipt;
  if (flags.claim !== undefined) raw.claim = flags.claim;
  if (flags.note !== undefined) raw.note = flags.note;
  return serializableEvent(raw);
}

export function serializableEvent(event) {
  if (containsSecret(event)) throw new Error("refusing secret material");
  const projected = projectEvent(event);
  if (!projected.complete) throw new Error("invalid " + projected.problems[0]);
  const source = projected.event;
  const stored = {
    version: 1,
    type: source.type,
    at: source.at,
    host: source.host,
    pane: source.pane,
    coordinator: source.coordinator,
    target: source.target,
    join: source.join,
  };
  if (source.claim) stored.claim = source.claim;
  if (source.note) stored.note = source.note;
  if (source.example) stored.example = true;
  return stored;
}

export function isInside(parent, child) {
  if (!parent) return false;
  const rel = relative(resolve(parent), resolve(child));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function htmlDestination(dest) {
  const absolute = resolve(dest);
  const root = parse(absolute).root;
  let current = root;
  for (const part of absolute.slice(root.length).split(sep).filter(Boolean)) {
    current = join(current, part);
    if (!existsSync(current)) return absolute;
    if (lstatSync(current).isSymbolicLink()) throw new Error("refusing to write HTML through a symlink");
  }
  return absolute;
}

export function guardDirectories(dirs) {
  return dirs.filter(Boolean).flatMap(dir => {
    const lexical = resolve(dir);
    try { return [lexical, realpathSync(dir)]; }
    catch { return [lexical]; }
  });
}

function appendLine(file, line) {
  mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
  const handle = openSync(file, "a", 0o600);
  try {
    writeSync(handle, line);
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
}

export function appendEvent(root, event) {
  const stored = serializableEvent(event);
  const file = join(dispatchDir(root), "events.jsonl");
  appendLine(file, JSON.stringify(stored) + "\n");
  return { path: file, event: stored };
}

export function isVerifyReceipt(body) {
  return Boolean(body) && typeof body === "object" && !Array.isArray(body)
    && body.version === 1
    && (body.scope === "pr" || body.scope === "integration")
    && (body.verdict === "PASS" || body.verdict === "FAIL" || body.verdict === "PENDING");
}

export function isAdviseReceipt(body) {
  return Boolean(body) && typeof body === "object" && !Array.isArray(body)
    && (body.kind === "plan" || body.kind === "ux")
    && (body.status === "RECEIVED" || body.status === "PENDING")
    && usableIdent(body.provider);
}

export function classifyReceipt(body) {
  const verify = isVerifyReceipt(body);
  const advise = isAdviseReceipt(body);
  if (verify === advise) throw new Error("unrecognized receipt");
  return verify ? "verify" : "advise";
}

export function receiptIdOk(id) {
  return receiptIdRe.test(id) && !RESERVED_ID.test(id);
}

export function storeReceipt(root, body, options = {}) {
  if (containsSecret(body) || containsSecret(options)) throw new Error("refusing secret material");
  const kind = classifyReceipt(body);
  const id = options.id ?? randomUUID();
  if (!receiptIdOk(id)) throw new Error("invalid receipt id");
  let commit = null;
  if (kind === "verify" && commitRe.test(body.head)) commit = body.head;
  if (options.commit !== undefined) {
    if (!commit || options.commit !== commit) throw new Error("commit does not match receipt head");
  }
  let task = null;
  if (options.task !== undefined) {
    if (typeof options.task !== "string" || !taskRe.test(options.task)) throw new Error("invalid task");
    task = options.task;
  }
  const wrapper = {
    version: 1,
    id,
    kind,
    storedAt: canonicalTime(new Date().toISOString()),
    join: {},
    body,
  };
  if (commit) wrapper.join.commit = commit;
  if (task) wrapper.join.task = task;
  if (containsSecret(wrapper)) throw new Error("refusing secret material");
  const payload = JSON.stringify(wrapper, null, 2) + "\n";
  if (Buffer.byteLength(payload) > MAX_RECEIPT_BYTES) throw new Error("receipt file is too large");
  const dir = join(dispatchDir(root), "receipts");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const dest = join(dir, id + ".json");
  let handle;
  let written = false;
  try {
    handle = openSync(dest, "wx", 0o600);
    writeSync(handle, payload);
    fsyncSync(handle);
    written = true;
    closeSync(handle);
  } catch (error) {
    if (error.code === "EEXIST") throw new Error("receipt id already exists");
    if (!written) {
      try { if (handle !== undefined) closeSync(handle); } catch { /* already closed or never opened */ }
      try { unlinkSync(dest); } catch { /* partial file may already be gone */ }
    }
    throw error;
  }
  return { id, kind, path: dest, join: wrapper.join };
}

function readCapped(file, max) {
  if (!existsSync(file)) return { missing: true };
  const info = lstatSync(file);
  if (info.isSymbolicLink() || !info.isFile()) return { skipped: "not a regular file" };
  if (info.size > max) return { skipped: "too large" };
  return { text: readFileSync(file, "utf8") };
}

function parseEventLine(line) {
  if (containsSecret(line)) return { suppressed: true };
  let raw;
  try { raw = JSON.parse(line); }
  catch { return { unreadable: true }; }
  if (containsSecret(raw)) return { suppressed: true };
  return { record: projectEvent(raw) };
}

export function readEvents(root) {
  const file = join(dispatchDir(root), "events.jsonl");
  const loaded = readCapped(file, MAX_EVENT_LOG);
  if (loaded.missing) return [];
  if (loaded.skipped) return [{ unreadable: true, reason: loaded.skipped }];
  const events = [];
  for (const line of loaded.text.split("\n")) {
    if (line.trim() === "") continue;
    events.push(parseEventLine(line));
  }
  return events;
}

export function usableHash(value) {
  return typeof value === "string" && commitRe.test(value);
}

export function readReceipts(root) {
  const dir = join(dispatchDir(root), "receipts");
  if (!existsSync(dir)) return [];
  const info = lstatSync(dir);
  if (info.isSymbolicLink() || !info.isDirectory()) return [{ unreadable: true, reason: "receipt directory is not readable" }];
  return readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.name.endsWith(".json"))
    .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    .map(entry => {
      if (entry.isSymbolicLink() || !entry.isFile()) return { unreadable: true, id: null, reason: "symlink" };
      return readReceipt(join(dir, entry.name), basename(entry.name, ".json"));
    });
}

function readReceipt(file, stem) {
  const loaded = readCapped(file, MAX_RECEIPT_BYTES);
  if (loaded.skipped || loaded.missing) return { unreadable: true, id: receiptIdOk(stem) ? stem : null, reason: loaded.skipped ?? "missing" };
  let wrapper;
  try { wrapper = JSON.parse(loaded.text); }
  catch { return { unreadable: true, id: receiptIdOk(stem) ? stem : null, reason: "not json" }; }
  if (containsSecret(wrapper)) return { suppressed: true, id: receiptIdOk(stem) ? stem : null };
  if (!wrapper || typeof wrapper !== "object" || Array.isArray(wrapper) || wrapper.version !== 1 || wrapper.id !== stem || !receiptIdOk(stem)) {
    return { unreadable: true, id: receiptIdOk(stem) ? stem : null, reason: "not a stored receipt" };
  }
  let kind = null;
  try { kind = classifyReceipt(wrapper.body); }
  catch { return { unreadable: true, id: stem, reason: "unrecognized receipt" }; }
  if (wrapper.kind !== kind) return { unreadable: true, id: stem, reason: "kind does not match body" };
  const join = {};
  let contradicted = false;
  if (kind === "verify" && usableHash(wrapper.body.head)) {
    const wrapped = wrapper.join && typeof wrapper.join === "object" ? wrapper.join.commit : undefined;
    if (wrapped !== undefined && wrapped !== wrapper.body.head) contradicted = true;
    join.commit = wrapper.body.head;
  }
  const wrappedTask = wrapper.join && typeof wrapper.join === "object" ? wrapper.join.task : undefined;
  if (wrappedTask !== undefined) {
    if (typeof wrappedTask === "string" && taskRe.test(wrappedTask)) join.task = wrappedTask;
    else contradicted = true;
  }
  let storedAt = null;
  try { storedAt = canonicalTime(wrapper.storedAt); } catch { storedAt = null; }
  let finishedAt = null;
  try { finishedAt = canonicalTime(wrapper.body.finishedAt); } catch { finishedAt = null; }
  const advice = kind === "advise" ? describeAdvice(wrapper.body.advice) : { text: null, omitted: false };
  return {
    id: stem,
    kind,
    example: wrapper.example === true,
    storedAt,
    finishedAt,
    join,
    contradicted,
    verdict: kind === "verify" ? wrapper.body.verdict : wrapper.body.status,
    scope: wrapper.body.scope === "pr" || wrapper.body.scope === "integration" ? wrapper.body.scope : null,
    provider: usableIdent(wrapper.body.provider) ? wrapper.body.provider : null,
    models: modelNames(wrapper.body.models),
    advice: advice.text,
    adviceOmitted: advice.omitted,
  };
}

function modelNames(value) {
  if (!Array.isArray(value) || !value.every(name => typeof name === "string" && usableIdent(name))) return null;
  return value;
}

function describeAdvice(value) {
  if (typeof value !== "string" || value.length === 0) return { text: null, omitted: false };
  if (value.length > 180 || /[\u0000-\u001F\u007F]/.test(value)) return { text: null, omitted: true };
  return { text: value, omitted: false };
}

export function readEvals(root) {
  const dir = join(root, "evals");
  if (!existsSync(dir)) return [];
  const info = lstatSync(dir);
  if (info.isSymbolicLink() || !info.isDirectory()) return [{ unreadable: true }];
  const runs = readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort();
  return runs.map(name => readEvalRun(join(dir, name), name));
}

function safeToken(value, pattern) {
  return typeof value === "string" && pattern.test(value) ? value : null;
}

function readEvalRun(dir, name) {
  const directory = /^[A-Za-z0-9._-]{1,160}$/.test(name) ? name : null;
  const summaryPath = join(dir, "summary.json");
  const loaded = readCapped(summaryPath, MAX_RECEIPT_BYTES);
  if (loaded.missing) return { unreadable: true, directory, reason: "no summary.json" };
  if (loaded.skipped) return { unreadable: true, directory, reason: loaded.skipped };
  let summary;
  try { summary = JSON.parse(loaded.text); }
  catch { return { unreadable: true, directory, reason: "summary is not json" }; }
  if (containsSecret(summary)) return { suppressed: true, directory };
  if (!summary || typeof summary !== "object" || Array.isArray(summary)) return { unreadable: true, directory, reason: "summary is not an object" };
  const countKeys = ["correct", "falsePass", "falseFail", "pending"];
  const counts = summary.counts && typeof summary.counts === "object"
    && countKeys.every(key => Number.isInteger(summary.counts[key]))
    ? countKeys.map(key => [key, summary.counts[key]])
    : null;
  let startedAt = null;
  let finishedAt = null;
  try { startedAt = canonicalTime(summary.startedAt); } catch { startedAt = null; }
  try { finishedAt = canonicalTime(summary.finishedAt); } catch { finishedAt = null; }
  const results = Array.isArray(summary.results) ? summary.results.map(item => readEvalResult(dir, item)) : null;
  return {
    directory,
    example: summary.example === true,
    mode: safeToken(summary.mode, /^[a-z]{1,20}$/),
    startedAt,
    finishedAt,
    providers: Array.isArray(summary.providers) && summary.providers.every(provider => usableIdent(provider)) ? summary.providers : null,
    counts,
    results,
  };
}

function readEvalResult(dir, item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return { unreadable: true };
  if (containsSecret(item)) return { suppressed: true };
  const receiptName = typeof item.receipt === "string" && /^[a-z0-9][a-z0-9.-]{0,80}\.json$/.test(item.receipt) && !item.receipt.includes("..")
    ? item.receipt : null;
  let caseReceipt = { obtained: false };
  if (receiptName) {
    const loaded = readCapped(join(dir, receiptName), MAX_RECEIPT_BYTES);
    if (loaded.text) {
      try {
        const body = JSON.parse(loaded.text);
        if (containsSecret(body)) caseReceipt = { suppressed: true };
        else if (isVerifyReceipt(body)) caseReceipt = { obtained: true, verdict: body.verdict, head: usableHash(body.head) ? body.head : null };
        else caseReceipt = { obtained: false };
      } catch {
        caseReceipt = { obtained: false };
      }
    }
  }
  return {
    provider: usableIdent(item.provider) ? item.provider : null,
    scope: item.scope === "pr" || item.scope === "integration" ? item.scope : null,
    expected: safeToken(item.expected, /^(PASS|FAIL|PENDING)$/),
    actual: safeToken(item.actual, /^(PASS|FAIL|PENDING)$/),
    outcome: safeToken(item.outcome, /^(correct|falsePass|falseFail|pending)$/),
    models: modelNames(item.models),
    caseReceipt,
  };
}

export function loadState(root) {
  if (!existsSync(root)) return { root, events: [], receipts: [], evals: [] };
  const info = lstatSync(root);
  if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("state path is not a directory");
  return { root, events: readEvents(root), receipts: readReceipts(root), evals: readEvals(root) };
}

export function boundReceipts(event, receipts) {
  if (!event?.join) return [];
  return receipts.filter(receipt => receipt && receipt.id && receipt.verdict && binds(event.join, receipt))
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function binds(join, receipt) {
  if (receipt.contradicted) return false;
  const taskMismatch = join.task && receipt.join?.task && join.task !== receipt.join.task;
  const commitMismatch = join.commit && receipt.join?.commit && join.commit !== receipt.join.commit;
  if (taskMismatch || commitMismatch) return false;
  if (join.receipt && join.receipt === receipt.id) return true;
  return Boolean(join.commit && receipt.kind === "verify" && receipt.join?.commit && join.commit === receipt.join.commit);
}

export function parseFlags(argv, booleanFlags = []) {
  const booleans = new Set(booleanFlags);
  const flags = { _: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--") throw new Error("unexpected --");
    if (!token.startsWith("--")) {
      flags._.push(token);
      continue;
    }
    const key = token.slice(2);
    if (!/^[a-z][a-z0-9-]*$/.test(key)) throw new Error("invalid flag");
    if (Object.hasOwn(flags, key)) throw new Error("duplicate --" + key);
    if (booleans.has(key)) {
      flags[key] = true;
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error("missing value for --" + key);
    flags[key] = value;
    index += 1;
  }
  return flags;
}
