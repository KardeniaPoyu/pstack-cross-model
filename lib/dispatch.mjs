import { randomUUID } from "node:crypto";
import {
  closeSync, existsSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, unlinkSync, writeSync,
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
  /(?:^|[\s{,"'])(?:password|passwd|secret|api[_-]?key|access[_-]?token|token)["']?\s*[:=]\s*["']?\S+/i,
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
      if (credentialKey.test(key) && typeof item === "string" && item.length > 0) return true;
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
        : typeof value === "string" && receiptIdOk(value);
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
  let id = null;
  if (raw.id !== undefined) {
    if (typeof raw.id === "string" && receiptIdOk(raw.id)) id = raw.id;
    else problems.push("id");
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
  if (id) event.id = id;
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
  if (flags.id !== undefined) raw.id = flags.id;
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
  if (source.id) stored.id = source.id;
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

function locate(path) {
  try { return { info: lstatSync(path) }; }
  catch (error) {
    if (error.code === "ENOENT") return { missing: true };
    throw new Error("cannot read state directory");
  }
}

function refuseSymlink(path) {
  const located = locate(path);
  if (!located.missing && located.info.isSymbolicLink()) throw new Error("refusing to follow a symlink in the state directory");
}

function ensureDir(dir) {
  refuseSymlink(dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  refuseSymlink(dir);
}

function writeAll(handle, payload) {
  const buffer = Buffer.from(payload);
  let offset = 0;
  while (offset < buffer.length) {
    const wrote = writeSync(handle, buffer, offset);
    if (wrote <= 0) throw new Error("incomplete write");
    offset += wrote;
  }
}

function fsyncDirectory(dir) {
  let handle;
  try {
    handle = openSync(dir, "r");
    fsyncSync(handle);
  } catch (error) {
    if (!["EPERM", "EISDIR", "EINVAL", "ENOTSUP", "EBADF"].includes(error.code)) throw error;
  } finally {
    if (handle !== undefined) {
      try { closeSync(handle); } catch { /* directory sync is best-effort on this platform */ }
    }
  }
}

function appendLine(file, line) {
  const dir = join(file, "..");
  ensureDir(dir);
  refuseSymlink(file);
  const existed = !locate(file).missing;
  const handle = openSync(file, "a", 0o600);
  try {
    writeAll(handle, line);
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
  if (!existed) fsyncDirectory(dir);
}

export function usableStateRoot(root) {
  const located = locate(root);
  if (located.missing) return root;
  if (!located.info.isSymbolicLink()) {
    if (!located.info.isDirectory()) throw new Error("state path is not a directory");
    return root;
  }
  let real;
  try { real = realpathSync(root); }
  catch { throw new Error("cannot read state directory"); }
  const target = locate(real);
  if (target.missing || target.info.isSymbolicLink() || !target.info.isDirectory()) throw new Error("state path is not a directory");
  return real;
}

function findStoredEvent(root, id) {
  const file = join(dispatchDir(root), "events.jsonl");
  const located = locate(file);
  if (located.missing) return null;
  if (located.info.isSymbolicLink() || !located.info.isFile()) throw new Error("refusing to follow a symlink in the state directory");
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    let raw;
    try { raw = JSON.parse(line); }
    catch { continue; }
    if (!raw || raw.id !== id) continue;
    try { return serializableEvent(raw); }
    catch { throw new Error("event id already exists"); }
  }
  return null;
}

export function appendEvent(root, event) {
  const state = usableStateRoot(root);
  const stored = serializableEvent(event);
  const file = join(dispatchDir(state), "events.jsonl");
  if (stored.id) {
    const prior = findStoredEvent(state, stored.id);
    if (prior) {
      if (JSON.stringify(prior) !== JSON.stringify(stored)) throw new Error("event id already exists");
      return { path: file, event: prior, duplicate: true };
    }
  }
  appendLine(file, JSON.stringify(stored) + "\n");
  return { path: file, event: stored };
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim() !== "";
}

function canonicalOrNull(value) {
  try { return canonicalTime(value); }
  catch { return null; }
}

function hostCheck(check) {
  if (!check || typeof check !== "object" || Array.isArray(check)) return false;
  if (!Array.isArray(check.argv) || check.argv.length === 0 || !check.argv.every(part => typeof part === "string")) return false;
  for (const side of ["base", "head"]) {
    const item = check[side];
    if (!item || typeof item !== "object" || !Number.isInteger(item.status) || item.status < 0 || item.status > 255) return false;
    if (typeof item.output !== "string") return false;
  }
  return true;
}

function reviewReport(report) {
  if (!report || typeof report !== "object" || Array.isArray(report)) return false;
  if (report.verdict !== "PASS" && report.verdict !== "FAIL" && report.verdict !== "PENDING") return false;
  if (!nonEmptyString(report.expected) || !nonEmptyString(report.observed) || !nonEmptyString(report.coverage)) return false;
  if (!Array.isArray(report.probes)) return false;
  return report.probes.every(probe => probe && typeof probe === "object" && nonEmptyString(probe.id)
    && (probe.expectedStatus === undefined || (Number.isInteger(probe.expectedStatus) && probe.expectedStatus >= 0 && probe.expectedStatus <= 255)));
}

function modelNamesFor(provider, models) {
  if (!Array.isArray(models) || models.length === 0) return false;
  const prefix = provider === "claude" ? "claude-" : "gemini-";
  return models.every(name => typeof name === "string" && name.startsWith(prefix));
}

function probesSupport(report, probes, verdict) {
  if (!Array.isArray(probes) || report.probes.length === 0) return false;
  return report.probes.every(claimed => {
    const capture = probes.find(item => item && item.id === claimed.id);
    if (!capture || !Array.isArray(capture.argv) || capture.argv.length === 0 || !capture.argv.every(part => typeof part === "string")) return false;
    if (!Number.isInteger(capture.status)) return false;
    if (verdict === "PASS" && capture.status !== (claimed.expectedStatus ?? 0)) return false;
    return true;
  });
}

// Fields written by bin/verify.mjs before it can emit PASS or FAIL, and by bin/advise.mjs before RECEIVED.
const reviewerFamily = { claude: "anthropic", gemini: "google" };

export function isVerifyReceipt(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  if (body.version !== 1) return false;
  if (body.scope !== "pr" && body.scope !== "integration") return false;
  if (body.verdict !== "PASS" && body.verdict !== "FAIL" && body.verdict !== "PENDING") return false;
  if (!nonEmptyString(body.authors) || !nonEmptyString(body.requestedModel)) return false;
  if (body.provider !== "claude" && body.provider !== "gemini") return false;
  if (body.family !== reviewerFamily[body.provider]) return false;
  if (!canonicalOrNull(body.finishedAt)) return false;
  for (const field of ["head", "base", "tree"]) {
    if (body[field] !== undefined && !commitRe.test(body[field])) return false;
  }
  if (body.verdict === "PENDING") return true;
  if (!nonEmptyString(body.task)) return false;
  if (!commitRe.test(body.base) || !commitRe.test(body.head) || !commitRe.test(body.tree)) return false;
  if (!hostCheck(body.check) || !modelNamesFor(body.provider, body.models) || !reviewReport(body.report)) return false;
  if (!probesSupport(body.report, body.probes, body.verdict)) return false;
  if (body.verdict === "PASS" && (body.report.verdict !== "PASS" || body.check.head.status !== 0)) return false;
  return true;
}

export function isAdviseReceipt(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  if (body.kind !== "plan" && body.kind !== "ux") return false;
  if (!nonEmptyString(body.provider) || !nonEmptyString(body.requestedModel)) return false;
  if (body.status === "RECEIVED") {
    if (body.provider !== "claude" && body.provider !== "gemini") return false;
    return modelNamesFor(body.provider, body.models) && nonEmptyString(body.advice);
  }
  if (body.status !== "PENDING") return false;
  return nonEmptyString(body.reason);
}

function looksLikeReceipt(body) {
  return Boolean(body) && typeof body === "object" && (body.verdict !== undefined || body.status !== undefined || body.scope !== undefined || body.kind !== undefined);
}

export function classifyReceipt(body) {
  const verify = isVerifyReceipt(body);
  const advise = isAdviseReceipt(body);
  if (verify === advise) throw new Error(looksLikeReceipt(body) ? "incomplete receipt" : "unrecognized receipt");
  return verify ? "verify" : "advise";
}

export function receiptIdOk(id) {
  return receiptIdRe.test(id) && !RESERVED_ID.test(id);
}

export function storeReceipt(root, body, options = {}) {
  if (containsSecret(body) || containsSecret(options)) throw new Error("refusing secret material");
  if (body && typeof body === "object" && (body.scope === "pr" || body.scope === "integration")
    && ((body.head !== undefined && !commitRe.test(body.head)) || ((body.verdict === "PASS" || body.verdict === "FAIL") && !commitRe.test(body.head)))) {
    throw new Error("verify receipt head is not a full commit id");
  }
  const kind = classifyReceipt(body);
  root = usableStateRoot(root);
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
  ensureDir(join(dir, ".."));
  ensureDir(dir);
  const dest = join(dir, id + ".json");
  refuseSymlink(dest);
  if (!locate(dest).missing) throw new Error("receipt id already exists");
  const temporary = dest + ".partial";
  let handle;
  try {
    handle = openSync(temporary, "w", 0o600);
    writeAll(handle, payload);
    fsyncSync(handle);
    closeSync(handle);
    handle = undefined;
    try { linkSync(temporary, dest); }
    catch (error) {
      if (error.code === "EEXIST" || !locate(dest).missing) throw new Error("receipt id already exists");
      renameSync(temporary, dest);
    }
    try { unlinkSync(temporary); } catch { /* the published file is already in place */ }
    fsyncDirectory(dir);
  } catch (error) {
    if (handle !== undefined) {
      try { closeSync(handle); } catch { /* already closed */ }
    }
    try { unlinkSync(temporary); } catch { /* partial file may already be gone */ }
    if (error.message === "receipt id already exists") throw error;
    throw error;
  }
  return { id, kind, path: dest, join: wrapper.join };
}

function readCapped(file, max) {
  const located = locate(file);
  if (located.missing) return { missing: true };
  if (located.info.isSymbolicLink() || !located.info.isFile()) return { skipped: "not a regular file" };
  if (located.info.size > max) return { skipped: "too large" };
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
  const located = locate(file);
  if (located.missing) return [];
  if (located.info.isSymbolicLink() || !located.info.isFile()) return [{ unreadable: true, reason: "not a regular file" }];
  const toRead = Math.min(located.info.size, MAX_EVENT_LOG);
  const handle = openSync(file, "r");
  try {
    const buffer = Buffer.alloc(toRead);
    let offset = 0;
    while (offset < toRead) {
      const read = readSync(handle, buffer, offset, toRead - offset, offset);
      if (read <= 0) break;
      offset += read;
    }
    let text = buffer.subarray(0, offset).toString("utf8");
    const truncated = located.info.size > MAX_EVENT_LOG;
    if (truncated) {
      const lastNewline = text.lastIndexOf("\n");
      text = lastNewline >= 0 ? text.slice(0, lastNewline) : "";
    }
    const events = [];
    for (const line of text.split("\n")) {
      if (line.trim() === "") continue;
      events.push(parseEventLine(line));
    }
    if (truncated) events.push({ truncated: true });
    return events;
  } finally {
    closeSync(handle);
  }
}

export function usableHash(value) {
  return typeof value === "string" && commitRe.test(value);
}

export function readReceipts(root) {
  const dir = join(dispatchDir(root), "receipts");
  const located = locate(dir);
  if (located.missing) return [];
  if (located.info.isSymbolicLink() || !located.info.isDirectory()) return [{ unreadable: true, reason: "receipt directory is not readable" }];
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
  const located = locate(dir);
  if (located.missing) return [];
  if (located.info.isSymbolicLink() || !located.info.isDirectory()) return [{ unreadable: true }];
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
  const state = usableStateRoot(root);
  const located = locate(state);
  if (located.missing) return { root: state, events: [], receipts: [], evals: [] };
  if (located.info.isSymbolicLink() || !located.info.isDirectory()) throw new Error("state path is not a directory");
  return { root: state, events: readEvents(state), receipts: readReceipts(state), evals: readEvals(state) };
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
