"use strict";

// ------------------------------------------------------------------ helpers
const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, kids = []) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") n.className = v;
    else if (k === "html") n.innerHTML = v;
    else n.setAttribute(k, v);
  }
  for (const kid of [].concat(kids)) n.append(kid);
  return n;
};
const usd = (x) => "$" + (x || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (x) => (x || 0).toLocaleString();
const compact = (x) => {
  x = x || 0;
  if (x >= 1e9) return (x / 1e9).toFixed(2) + "B";
  if (x >= 1e6) return (x / 1e6).toFixed(2) + "M";
  if (x >= 1e3) return (x / 1e3).toFixed(1) + "K";
  return String(x);
};
const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const PALETTE = ["#d97757", "#6ea8fe", "#3fb950", "#e3b341", "#bc8cff", "#f778ba", "#56d4dd", "#a5d6a7"];

const SVGNS = "http://www.w3.org/2000/svg";
const svgEl = (tag, attrs = {}) => {
  const n = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
};
// Attach an SVG <title> (hover tooltip) to a node. append() returns undefined,
// so we must build the title first, then append.
const addTitle = (node, text) => {
  const t = svgEl("title");
  t.textContent = text;
  node.append(t);
  return node;
};

// ------------------------------------------------------------------ state
let STATE = { project: "__all__", range: "all", data: null };

async function load(silent = false) {
  // Silent loads (auto-refresh) skip the spinner and keep the current view up.
  if (!silent) {
    $("#loading").hidden = false;
    $("#content").hidden = true;
  }
  try {
    const r = await fetch(`/api/stats?project=${encodeURIComponent(STATE.project)}&range=${STATE.range}`);
    STATE.data = await r.json();
    render();
    $("#content").hidden = false;
    if (silent) flashLive();
  } finally {
    $("#loading").hidden = true;
  }
}

// ------------------------------------------------------------------ live refresh
let liveTimer = null;
function setLive(on) {
  const btn = $("#live");
  btn.setAttribute("aria-pressed", on ? "true" : "false");
  if (liveTimer) { clearInterval(liveTimer); liveTimer = null; }
  if (on) liveTimer = setInterval(() => load(true), 10000);
}
function flashLive() {
  const btn = $("#live");
  const orig = btn.textContent;
  btn.textContent = "✓ Updated";
  setTimeout(() => { if ($("#live").getAttribute("aria-pressed") === "true") btn.textContent = orig; }, 1200);
}

// ------------------------------------------------------------------ CSV export
function csvRow(fields) {
  return fields.map((f) => {
    const s = f == null ? "" : String(f);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }).join(",");
}

function buildCsv() {
  const d = STATE.data;
  if (!d) return "";
  const t = d.totals;
  const projLabel = $("#project").selectedOptions[0]?.textContent || STATE.project;
  const rangeLabel = $("#range").selectedOptions[0]?.textContent || STATE.range;
  const L = [];
  L.push(csvRow(["Claude Code Token Counter export"]));
  L.push(csvRow(["Project", projLabel]));
  L.push(csvRow(["Range", rangeLabel]));
  L.push(csvRow(["Generated", new Date().toISOString()]));
  L.push("");

  L.push(csvRow(["SUMMARY"]));
  L.push(csvRow(["Metric", "Value"]));
  L.push(csvRow(["API-equivalent cost (USD)", (t.cost || 0).toFixed(4)]));
  L.push(csvRow(["Cost without caching (USD)", (t.uncached_cost || 0).toFixed(4)]));
  L.push(csvRow(["Cache savings (USD)", (d.savings || 0).toFixed(4)]));
  L.push(csvRow(["Cache hit rate", (d.cache_hit_rate * 100).toFixed(2) + "%"]));
  L.push(csvRow(["Assistant messages", t.messages]));
  L.push(csvRow(["Input tokens", t.input]));
  L.push(csvRow(["Output tokens", t.output]));
  L.push(csvRow(["Cache read tokens", t.cache_read]));
  L.push(csvRow(["Cache write 5m tokens", t.cache_write_5m]));
  L.push(csvRow(["Cache write 1h tokens", t.cache_write_1h]));
  L.push(csvRow(["Sessions", d.sessions.length]));
  L.push("");

  L.push(csvRow(["BY MODEL"]));
  L.push(csvRow(["Model", "Messages", "Input", "Output", "Cache read", "Cache write", "Cost (USD)"]));
  for (const m of d.by_model)
    L.push(csvRow([m.name, m.messages, m.input, m.output, m.cache_read, m.cache_write, (m.cost || 0).toFixed(4)]));
  L.push("");

  L.push(csvRow(["BY AGENT"]));
  L.push(csvRow(["Agent", "Messages", "Cost (USD)"]));
  for (const a of d.by_agent) L.push(csvRow([a.name, a.messages, (a.cost || 0).toFixed(4)]));
  L.push("");

  L.push(csvRow(["BY DAY"]));
  L.push(csvRow(["Day", "Cost (USD)", "Tokens", "Messages"]));
  for (const day of d.by_day) L.push(csvRow([day.day, (day.cost || 0).toFixed(4), day.tokens, day.messages]));
  L.push("");

  if (d.by_tool.length) {
    L.push(csvRow(["TOOLS"]));
    L.push(csvRow(["Tool", "Calls"]));
    for (const tl of d.by_tool) L.push(csvRow([tl.name, tl.count]));
    L.push("");
  }

  if (d.leaderboard) {
    L.push(csvRow(["PROJECT LEADERBOARD"]));
    L.push(csvRow(["Project", "Messages", "Cost (USD)"]));
    for (const p of d.leaderboard)
      L.push(csvRow([(p.path || p.slug), p.messages, (p.cost || 0).toFixed(4)]));
    L.push("");
  }

  L.push(csvRow(["SESSIONS"]));
  L.push(csvRow(["Session", "Started", "Ended", "Duration (s)", "Messages", "Models",
                "Input", "Output", "Cache read", "Cache write", "Cost (USD)"]));
  for (const s of d.sessions)
    L.push(csvRow([s.session, s.first, s.last, Math.round(s.duration_sec || 0), s.messages,
                   s.models.join(" / "), s.input, s.output, s.cache_read, s.cache_write, (s.cost || 0).toFixed(4)]));

  return L.join("\r\n");
}

function exportCsv() {
  if (!STATE.data) return;
  const proj = ($("#project").selectedOptions[0]?.value || "all").replace(/[^a-z0-9_-]+/gi, "_").slice(0, 40);
  const stamp = new Date().toISOString().slice(0, 10);
  const blob = new Blob(["﻿" + buildCsv()], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = el("a", { href: url, download: `token-counter_${proj}_${STATE.range}_${stamp}.csv` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ------------------------------------------------------------------ render
function render() {
  const d = STATE.data;
  renderCards(d);
  renderDaily(d.by_day);
  renderCumulative(d.by_day);
  renderModelChart(d.by_model);
  renderTokenChart(d.totals);
  renderHeatmap(d.heatmap);
  renderModelTable(d.by_model);
  renderAgentTable(d.by_agent);
  renderToolTable(d.by_tool);
  renderSessions(d.sessions);
  renderLeaderboard(d.leaderboard);
}

function renderCards(d) {
  const t = d.totals;
  const totalTok = t.input + t.output + t.cache_read + t.cache_write_5m + t.cache_write_1h;
  const cards = [
    { label: "API-equivalent cost", value: usd(t.cost), cls: "accent", hint: `${num(t.messages)} assistant messages` },
    { label: "Cache saved you", value: usd(d.savings), cls: "good", hint: `vs ${usd(t.uncached_cost)} without caching` },
    { label: "Total tokens", value: compact(totalTok), hint: `${compact(t.output)} output` },
    { label: "Cache hit rate", value: (d.cache_hit_rate * 100).toFixed(1) + "%", hint: `${compact(t.cache_read)} tokens read from cache` },
    { label: "Sessions", value: num(d.sessions.length), hint: d.sessions.length ? `avg ${usd(t.cost / d.sessions.length)}/session` : "" },
    { label: "Models used", value: num(d.by_model.length), hint: d.by_model[0] ? `top: ${d.by_model[0].name}` : "" },
  ];
  const wrap = $("#cards");
  wrap.innerHTML = "";
  for (const c of cards) {
    wrap.append(el("div", { class: "card" }, [
      el("div", { class: "label" }, c.label),
      el("div", { class: "value " + (c.cls || "") }, c.value),
      el("div", { class: "hint" }, c.hint || ""),
    ]));
  }
}

// -------- SVG bar chart (daily cost) --------
function renderDaily(days) {
  const host = $("#chart-daily");
  host.innerHTML = "";
  if (!days.length) return host.append(emptyNote());
  const W = 640, H = 220, padL = 48, padB = 46, padT = 10, padR = 8;
  const iw = W - padL - padR, ih = H - padT - padB;
  const max = Math.max(...days.map((d) => d.cost), 0.0001);
  const bw = iw / days.length;
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H });

  // y gridlines
  for (let i = 0; i <= 4; i++) {
    const y = padT + ih * (i / 4);
    svg.append(svgEl("line", { x1: padL, y1: y, x2: W - padR, y2: y, stroke: cssVar("--grid"), "stroke-width": 1 }));
    const t = svgEl("text", { x: padL - 6, y: y + 3, fill: cssVar("--muted"), "font-size": 10, "text-anchor": "end" });
    t.textContent = usd(max * (1 - i / 4)).replace(".00", "");
    svg.append(t);
  }
  days.forEach((d, i) => {
    const h = (d.cost / max) * ih;
    const x = padL + i * bw;
    const rect = svgEl("rect", {
      x: x + bw * 0.12, y: padT + ih - h, width: bw * 0.76, height: Math.max(h, 0.5),
      fill: cssVar("--accent"), rx: 2,
    });
    addTitle(rect, `${d.day}: ${usd(d.cost)} · ${compact(d.tokens)} tok · ${d.messages} msgs`);
    svg.append(rect);
  });
  // x labels: first, middle, last
  const idxs = days.length <= 8 ? days.map((_, i) => i) : [0, Math.floor(days.length / 2), days.length - 1];
  for (const i of idxs) {
    const x = padL + i * bw + bw / 2;
    const t = svgEl("text", { x, y: H - padB + 16, fill: cssVar("--muted"), "font-size": 10, "text-anchor": "middle" });
    t.textContent = days[i].day.slice(5);
    svg.append(t);
  }
  host.append(svg);
}

// -------- SVG line chart (cumulative cost) --------
function renderCumulative(days) {
  const host = $("#chart-cumulative");
  host.innerHTML = "";
  if (!days.length) return host.append(emptyNote());
  const W = 640, H = 220, padL = 48, padB = 46, padT = 10, padR = 8;
  const iw = W - padL - padR, ih = H - padT - padB;
  let cum = 0;
  const pts = days.map((d) => (cum += d.cost));
  const max = Math.max(...pts, 0.0001);
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H });
  for (let i = 0; i <= 4; i++) {
    const y = padT + ih * (i / 4);
    svg.append(svgEl("line", { x1: padL, y1: y, x2: W - padR, y2: y, stroke: cssVar("--grid"), "stroke-width": 1 }));
    const t = svgEl("text", { x: padL - 6, y: y + 3, fill: cssVar("--muted"), "font-size": 10, "text-anchor": "end" });
    t.textContent = usd(max * (1 - i / 4)).replace(".00", "");
    svg.append(t);
  }
  const X = (i) => padL + (days.length === 1 ? iw / 2 : (i / (days.length - 1)) * iw);
  const Y = (v) => padT + ih - (v / max) * ih;
  let path = "";
  pts.forEach((v, i) => (path += (i ? "L" : "M") + X(i) + " " + Y(v) + " "));
  const area = path + `L${X(pts.length - 1)} ${padT + ih} L${X(0)} ${padT + ih} Z`;
  svg.append(svgEl("path", { d: area, fill: cssVar("--accent"), "fill-opacity": 0.12 }));
  svg.append(svgEl("path", { d: path, fill: "none", stroke: cssVar("--accent"), "stroke-width": 2 }));
  const last = svgEl("text", { x: X(pts.length - 1), y: Y(pts[pts.length - 1]) - 8, fill: cssVar("--text"), "font-size": 11, "text-anchor": "end" });
  last.textContent = usd(pts[pts.length - 1]);
  svg.append(last);
  const idxs = days.length <= 8 ? days.map((_, i) => i) : [0, Math.floor(days.length / 2), days.length - 1];
  for (const i of idxs) {
    const t = svgEl("text", { x: X(i), y: H - padB + 16, fill: cssVar("--muted"), "font-size": 10, "text-anchor": "middle" });
    t.textContent = days[i].day.slice(5);
    svg.append(t);
  }
  host.append(svg);
}

// -------- horizontal bars: cost by model --------
function renderModelChart(models) {
  const host = $("#chart-model");
  host.innerHTML = "";
  if (!models.length) return host.append(emptyNote());
  const rows = models.slice(0, 8);
  const max = Math.max(...rows.map((m) => m.cost), 0.0001);
  const W = 640, rowH = 30, padL = 8, padR = 8, padT = 4;
  const H = padT * 2 + rows.length * rowH;
  const barX = 150, barW = W - barX - padR - 60;
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H });
  rows.forEach((m, i) => {
    const y = padT + i * rowH;
    const lbl = svgEl("text", { x: padL, y: y + rowH / 2 + 4, fill: cssVar("--text"), "font-size": 12 });
    lbl.textContent = m.name.length > 20 ? m.name.slice(0, 19) + "…" : m.name;
    svg.append(lbl);
    const w = (m.cost / max) * barW;
    svg.append(svgEl("rect", { x: barX, y: y + 5, width: Math.max(w, 1), height: rowH - 12, fill: PALETTE[i % PALETTE.length], rx: 3 }));
    const val = svgEl("text", { x: barX + w + 6, y: y + rowH / 2 + 4, fill: cssVar("--muted"), "font-size": 11 });
    val.textContent = usd(m.cost);
    svg.append(val);
  });
  host.append(svg);
}

// -------- stacked bar: token composition --------
function renderTokenChart(t) {
  const host = $("#chart-tokens");
  host.innerHTML = "";
  const parts = [
    { name: "Cache read", v: t.cache_read, c: PALETTE[1] },
    { name: "Cache write (5m)", v: t.cache_write_5m, c: PALETTE[3] },
    { name: "Cache write (1h)", v: t.cache_write_1h, c: PALETTE[4] },
    { name: "Input (fresh)", v: t.input, c: PALETTE[2] },
    { name: "Output", v: t.output, c: PALETTE[0] },
  ].filter((p) => p.v > 0);
  const total = parts.reduce((a, p) => a + p.v, 0) || 1;
  const W = 640, H = 46, padR = 8;
  const bw = W - padR;
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H });
  let x = 0;
  for (const p of parts) {
    const w = (p.v / total) * bw;
    const rect = svgEl("rect", { x, y: 6, width: w, height: 30, fill: p.c });
    addTitle(rect, `${p.name}: ${compact(p.v)} (${((p.v / total) * 100).toFixed(1)}%)`);
    svg.append(rect);
    x += w;
  }
  host.append(svg);
  const legend = el("div", { class: "legend" });
  for (const p of parts) {
    legend.append(el("div", { class: "item" }, [
      el("span", { class: "swatch", style: `background:${p.c}` }),
      `${p.name} · ${compact(p.v)}`,
    ]));
  }
  host.append(legend);
}

// -------- heatmap 7x24 --------
function renderHeatmap(hm) {
  const host = $("#chart-heatmap");
  host.innerHTML = "";
  const max = Math.max(1, ...hm.flat());
  const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const W = 720, cell = 24, gap = 2, padL = 40, padT = 18;
  const H = padT + 7 * (cell + gap);
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H });
  for (let h = 0; h < 24; h += 3) {
    const t = svgEl("text", { x: padL + h * (cell + gap), y: 12, fill: cssVar("--muted"), "font-size": 9 });
    t.textContent = h;
    svg.append(t);
  }
  for (let d = 0; d < 7; d++) {
    const t = svgEl("text", { x: 4, y: padT + d * (cell + gap) + cell / 2 + 3, fill: cssVar("--muted"), "font-size": 10 });
    t.textContent = days[d];
    svg.append(t);
    for (let h = 0; h < 24; h++) {
      const v = hm[d][h];
      const op = v ? 0.15 + 0.85 * (v / max) : 0;
      const rect = svgEl("rect", {
        x: padL + h * (cell + gap), y: padT + d * (cell + gap), width: cell, height: cell, rx: 3,
        fill: v ? cssVar("--accent") : cssVar("--grid"), "fill-opacity": v ? op : 1,
      });
      addTitle(rect, `${days[d]} ${h}:00 UTC — ${v} messages`);
      svg.append(rect);
    }
  }
  host.append(svg);
}

// -------- tables --------
function makeTable(cols, rows, sortKey) {
  const table = el("table");
  const thead = el("thead");
  const tr = el("tr");
  cols.forEach((c) => {
    const th = el("th", { class: c.num ? "num" : "" }, c.label);
    th.onclick = () => {
      sortKey.key = c.key;
      sortKey.dir = sortKey.key === c.key && sortKey.dir === "desc" ? "asc" : "desc";
      sortKey.render();
    };
    tr.append(th);
  });
  thead.append(tr);
  table.append(thead);
  const tbody = el("tbody");
  for (const row of rows) {
    const rtr = el("tr");
    cols.forEach((c) => rtr.append(c.cell(row)));
    tbody.append(rtr);
  }
  table.append(tbody);
  return table;
}

function renderModelTable(models) {
  const host = $("#table-model");
  host.innerHTML = "";
  const cols = [
    { label: "Model", key: "name", cell: (r) => el("td", {}, r.name) },
    { label: "Msgs", key: "messages", num: true, cell: (r) => el("td", { class: "num" }, num(r.messages)) },
    { label: "Input", key: "input", num: true, cell: (r) => el("td", { class: "num" }, compact(r.input)) },
    { label: "Output", key: "output", num: true, cell: (r) => el("td", { class: "num" }, compact(r.output)) },
    { label: "Cache rd", key: "cache_read", num: true, cell: (r) => el("td", { class: "num" }, compact(r.cache_read)) },
    { label: "Cost", key: "cost", num: true, cell: (r) => el("td", { class: "num" }, usd(r.cost)) },
  ];
  host.append(makeTable(cols, models, { render: () => {} }));
}

function renderAgentTable(agents) {
  const host = $("#table-agent");
  host.innerHTML = "";
  const cols = [
    { label: "Agent", key: "name", cell: (r) => el("td", {}, r.name) },
    { label: "Msgs", key: "messages", num: true, cell: (r) => el("td", { class: "num" }, num(r.messages)) },
    { label: "Cost", key: "cost", num: true, cell: (r) => el("td", { class: "num" }, usd(r.cost)) },
  ];
  host.append(makeTable(cols, agents, { render: () => {} }));
}

function renderToolTable(tools) {
  const host = $("#table-tool");
  host.innerHTML = "";
  if (!tools.length) { host.append(emptyNote("No tool calls recorded")); return; }
  const max = Math.max(...tools.map((t) => t.count), 1);
  const cols = [
    { label: "Tool", key: "name", cell: (r) => el("td", {}, r.name) },
    {
      label: "Calls", key: "count", num: true, cell: (r) => {
        const td = el("td", { class: "num bar-cell" });
        td.append(el("span", { class: "bar", style: `width:${(r.count / max) * 100}%` }));
        td.append(el("span", {}, num(r.count)));
        return td;
      },
    },
  ];
  host.append(makeTable(cols, tools.slice(0, 15), { render: () => {} }));
}

let sessionSort = { key: "cost", dir: "desc" };
function renderSessions(sessions) {
  const host = $("#table-session");
  $("#session-count").textContent = `(${sessions.length})`;
  const sorted = [...sessions].sort((a, b) => {
    const av = a[sessionSort.key], bv = b[sessionSort.key];
    const cmp = typeof av === "string" ? String(av).localeCompare(String(bv)) : (av - bv);
    return sessionSort.dir === "desc" ? -cmp : cmp;
  });
  const dur = (s) => {
    if (!s) return "–";
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return h ? `${h}h ${m}m` : `${m}m`;
  };
  const cols = [
    { label: "Session", key: "session", cell: (r) => el("td", { class: "mono" }, (r.session || "?").slice(0, 8)) },
    { label: "Started", key: "first", cell: (r) => el("td", { class: "mono" }, r.first ? r.first.slice(0, 16).replace("T", " ") : "–") },
    { label: "Dur", key: "duration_sec", cell: (r) => el("td", { class: "num" }, dur(r.duration_sec)) },
    { label: "Msgs", key: "messages", num: true, cell: (r) => el("td", { class: "num" }, num(r.messages)) },
    { label: "Models", key: "models", cell: (r) => el("td", {}, r.models.map((m) => m.replace("Claude ", "")).join(", ")) },
    { label: "Output", key: "output", num: true, cell: (r) => el("td", { class: "num" }, compact(r.output)) },
    { label: "Cost", key: "cost", num: true, cell: (r) => el("td", { class: "num" }, usd(r.cost)) },
  ];
  const s = { render: () => renderSessions(sessions) };
  const table = makeTable(cols, sorted.slice(0, 200), sessionSort);
  // wire sort headers to sessionSort
  table.querySelectorAll("th").forEach((th, i) => {
    th.onclick = () => {
      const key = cols[i].key;
      sessionSort.dir = sessionSort.key === key && sessionSort.dir === "desc" ? "asc" : "desc";
      sessionSort.key = key;
      renderSessions(sessions);
    };
  });
  host.innerHTML = "";
  host.append(table);
}

function renderLeaderboard(lb) {
  const panel = $("#panel-leaderboard");
  if (!lb) { panel.hidden = true; return; }
  panel.hidden = false;
  const host = $("#table-leaderboard");
  host.innerHTML = "";
  const max = Math.max(...lb.map((p) => p.cost), 0.0001);
  const cols = [
    {
      label: "Project", key: "path", cell: (r) => {
        const name = (r.path || r.slug).split(/[\\/]/).pop();
        const td = el("td", {});
        const a = el("span", {}, name);
        a.style.cursor = "pointer";
        a.style.color = cssVar("--accent-2");
        a.onclick = () => { $("#project").value = r.slug; STATE.project = r.slug; load(); };
        td.append(a);
        return td;
      },
    },
    { label: "Msgs", key: "messages", num: true, cell: (r) => el("td", { class: "num" }, num(r.messages)) },
    {
      label: "Cost", key: "cost", num: true, cell: (r) => {
        const td = el("td", { class: "num bar-cell" });
        td.append(el("span", { class: "bar", style: `width:${(r.cost / max) * 100}%` }));
        td.append(el("span", {}, usd(r.cost)));
        return td;
      },
    },
  ];
  host.append(makeTable(cols, lb, { render: () => {} }));
}

function emptyNote(msg = "No data in this range") {
  return el("div", { class: "muted", style: "padding:20px 0" }, msg);
}

// ------------------------------------------------------------------ init
async function init() {
  const projects = await (await fetch("/api/projects")).json();
  const sel = $("#project");
  sel.append(el("option", { value: "__all__" }, "All projects"));
  for (const p of projects) {
    const name = (p.path || p.slug).split(/[\\/]/).pop();
    sel.append(el("option", { value: p.slug }, `${name} — ${usd(p.cost)}`));
  }
  sel.onchange = () => { STATE.project = sel.value; load(); };
  $("#range").onchange = (e) => { STATE.range = e.target.value; load(); };
  $("#export").onclick = exportCsv;
  $("#live").onclick = () => setLive($("#live").getAttribute("aria-pressed") !== "true");
  $("#theme").onclick = () => {
    const root = document.documentElement;
    const now = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
    root.setAttribute("data-theme", now);
    $("#theme").textContent = now === "dark" ? "☾" : "☀";
    if (STATE.data) render(); // recolor charts
  };
  await load();
}

init();
