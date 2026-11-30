import { boundReceipts } from "./dispatch.mjs";

const MISSING = "未取得";

function cell(label, value) {
  return { k: label, v: value == null || value === "" ? MISSING : String(value) };
}

function placeholder(reason) {
  return {
    title: "[未取得]",
    lines: [
      cell("类型", null),
      cell("完整", "否"),
      cell("时间", null),
      cell("主机", null),
      cell("窗格标识", null),
      cell("协调者", null),
      cell("目标", null),
      cell("task", null),
      cell("commit", null),
      cell("receipt", null),
      cell("声称", null),
      cell("回执", null),
      cell("附注", null),
      cell("说明", reason),
    ],
  };
}

function usableReceipts(receipts) {
  return receipts.filter(receipt => receipt && receipt.id && receipt.verdict && receipt.join);
}

function eventRows(events, receipts) {
  if (!events.length) return [placeholder("没有已写入的事件")];
  return events.map((item, index) => {
    const title = "[" + (index + 1) + "]";
    if (item?.truncated) return { title, lines: [...placeholder("事件日志超过读取上限，其余未读取").lines] };
    if (item?.suppressed) {
      return { title, lines: [...placeholder("记录含疑似机密，已拒绝显示").lines] };
    }
    if (!item?.record) {
      return { title, lines: [...placeholder("这一行无法读取").lines] };
    }
    const { event, complete } = item.record;
    const matches = boundReceipts(event, usableReceipts(receipts));
    const lines = [
      cell("类型", event.type),
      event.example ? cell("示例", "是") : null,
      cell("完整", complete ? "是" : "否"),
      cell("时间", event.at),
      cell("主机", event.host),
      cell("窗格标识", event.pane),
      cell("协调者", event.coordinator),
      cell("目标", event.target),
      cell("task", event.join?.task),
      cell("commit", event.join?.commit),
      cell("receipt", event.join?.receipt),
      cell("声称", event.claim ? "助手自称 " + event.claim : null),
      cell("回执", matches.length ? matches.map(match => "已核实 " + match.verdict + " " + match.kind + ":" + match.id).join("；") : null),
      cell("附注", event.note),
    ];
    if (!complete) lines.push(cell("说明", "记录不完整，未补全"));
    return { title, lines: lines.filter(Boolean) };
  });
}

function receiptRows(receipts) {
  if (!receipts.length) return [placeholder("没有已保存的回执")];
  return receipts.map(item => {
    const title = item?.id ? "[" + item.id + "]" : "[未取得]";
    if (item?.suppressed) return { title, lines: [...placeholder("回执含疑似机密，已拒绝显示").lines] };
    if (!item?.verdict) return { title, lines: [...placeholder("回执无法读取").lines] };
    const lines = [
      item.example ? cell("示例", "是") : null,
      cell("种类", item.kind),
      cell("结论", "已核实 " + item.verdict),
      cell("head", item.join?.commit),
      cell("task", item.join?.task),
      cell("scope", item.scope),
      cell("provider", item.provider),
      cell("models", item.models ? item.models.join(",") : null),
      cell("写入时间", item.storedAt),
      cell("回执时间", item.finishedAt),
      cell("协调者", null),
      cell("窗格标识", null),
      cell("主机", null),
    ];
    if (item.kind === "advise") {
      lines.push(cell("建议正文（回执原文）", item.advice ?? (item.adviceOmitted ? "已写入回执文件，看板不展开" : null)));
    }
    if (item.contradicted) lines.push(cell("说明", "关联字段与回执正文不一致，未采用该关联"));
    return { title, lines: lines.filter(Boolean) };
  });
}

function actualCell(result) {
  if (!result || result.suppressed || result.unreadable || result.actual == null) return null;
  return result.actual;
}

function caseCell(result) {
  if (!result || result.suppressed || result.caseReceipt?.suppressed) return null;
  if (result.caseReceipt?.obtained && result.caseReceipt.verdict) return "已核实 " + result.caseReceipt.verdict;
  return null;
}

function evalRows(evals) {
  if (!evals.length) return [placeholder("没有已写入的评测回执")];
  return evals.map(run => {
    if (run?.suppressed) return { title: "[评测]", lines: [...placeholder("评测回执含疑似机密，已拒绝显示").lines] };
    if (!run || run.unreadable) return { title: "[评测]", lines: [...placeholder("评测回执无法读取").lines] };
    const lines = [
      run.example ? cell("示例", "是") : null,
      cell("目录", run.directory),
      cell("说明", "目录名不作为时间或结论"),
      cell("mode 字段（评测回执原文，不是窗格状态）", run.mode),
      cell("开始", run.startedAt),
      cell("结束", run.finishedAt),
      cell("providers", run.providers ? run.providers.join(",") : null),
      cell("计数", run.counts ? run.counts.map(([key, value]) => key + "=" + value).join(" ") : null),
      cell("协调者", null),
      cell("窗格标识", null),
      cell("主机", null),
    ];
    if (!run.results || !run.results.length) lines.push(cell("分项", null));
    else {
      run.results.forEach((result, index) => {
        const prefix = "分项" + (index + 1) + " ";
        if (result?.suppressed) {
          lines.push(cell(prefix + "摘要原文", null), cell(prefix + "分项回执", null), cell(prefix + "说明", "分项含疑似机密，已拒绝显示"));
          return;
        }
        lines.push(
          cell(prefix + "provider", result?.provider),
          cell(prefix + "scope", result?.scope),
          cell(prefix + "摘要原文 expected", result?.expected),
          cell(prefix + "摘要原文 actual", actualCell(result)),
          cell(prefix + "摘要原文 outcome", result?.outcome),
          cell(prefix + "models", result?.models ? result.models.join(",") : null),
          cell(prefix + "分项回执", caseCell(result)),
        );
      });
    }
    return { title: "[评测]", lines: lines.filter(Boolean) };
  });
}

const viewName = { state: "本机状态", example: "示例夹具", empty: "空存储" };

export function present(loaded, view) {
  const events = view === "empty" ? [] : loaded.events ?? [];
  const receipts = view === "empty" ? [] : loaded.receipts ?? [];
  const evals = view === "empty" ? [] : loaded.evals ?? [];
  return {
    view,
    source: view === "empty" ? null : loaded.root,
    emptyWritten: events.length === 0 && receipts.length === 0 && evals.length === 0,
    sections: [
      { title: "事件", rows: eventRows(events, receipts) },
      { title: "已保存回执", rows: receiptRows(receipts) },
      { title: "评测回执", rows: evalRows(evals) },
    ],
  };
}

function intro(model) {
  const lines = [
    "pstack 只读看板",
    "只显示已写入的派发、结果和回执。未取得表示记录中没有这项。它不表示工作未发生，也不表示会话正在等待。",
    "不连接 Pebrel、SSH 或远程 tmux，也不报告窗格是否在运行。",
    "视图: " + viewName[model.view],
    "来源目录: " + (model.source ?? MISSING),
  ];
  if (model.view === "example") lines.push("这些记录来自仓库夹具，不是本机状态，也不是实时窗格。");
  if (model.view === "empty") lines.push("这是空存储视图，没有读取本机状态目录。下面每一项都是未取得。");
  if (model.view === "state" && model.emptyWritten) lines.push("该来源没有可显示的已写入记录。下面每一项都是未取得。");
  return lines;
}

export function renderText(model) {
  const lines = intro(model);
  for (const section of model.sections) {
    lines.push("", "## " + section.title);
    for (const row of section.rows) {
      lines.push(row.title);
      for (const item of row.lines) lines.push("    " + item.k + ": " + item.v);
    }
  }
  return lines.join("\n") + "\n";
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[character]));
}

function tone(value) {
  if (value.includes("已核实")) return "verified";
  if (value.includes("助手自称")) return "claimed";
  if (value === MISSING || value.includes(MISSING)) return "missing";
  return "written";
}

export function renderHtml(model) {
  const sections = model.sections.map(section => {
    const rows = section.rows.map(row => {
      const body = row.lines.map(item =>
        `<tr class="${tone(item.v)}"><th>${escapeHtml(item.k)}</th><td>${escapeHtml(item.v)}</td></tr>`).join("");
      return `<section class="card"><h3>${escapeHtml(row.title)}</h3><table>${body}</table></section>`;
    }).join("");
    return `<h2>${escapeHtml(section.title)}</h2>${rows}`;
  }).join("");
  const lead = intro(model).map(line => `<p>${escapeHtml(line)}</p>`).join("");
  return `<!DOCTYPE html>
<html lang="zh-Hans">
<head>
<meta charset="utf-8">
<title>pstack 只读看板</title>
<style>
  body { margin: 0; background: #f4f1ea; color: #221c16; font: 16px/1.5 "Source Han Sans SC", "Noto Sans SC", "Microsoft YaHei", sans-serif; }
  main { max-width: 52rem; margin: 0 auto; padding: 2rem 1.25rem 3rem; }
  h1, h2, h3 { font-weight: 650; line-height: 1.3; }
  h1 { font-size: 1.6rem; margin-bottom: 0.5rem; }
  .banner { background: #fffdf8; border: 1px solid #d9d0c3; border-radius: 8px; padding: 0.75rem 1rem; }
  .card { background: white; border: 1px solid #e4dccd; border-radius: 8px; padding: 0.5rem 0.9rem 0.8rem; margin: 0.75rem 0; }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; vertical-align: top; padding: 0.2rem 0.4rem; border-top: 1px solid #f0ebe3; }
  th { width: 14rem; color: #5e564c; font-weight: 600; }
  .missing td { color: #6b6258; }
  .verified td { color: #1f6b45; }
  .claimed td { color: #8a5a12; }
</style>
</head>
<body>
<main>
<h1>pstack 只读看板</h1>
<div class="banner">${lead}</div>
${sections}
</main>
</body>
</html>
`;
}
