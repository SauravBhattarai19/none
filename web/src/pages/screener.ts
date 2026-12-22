import { css, fade, heat, inkOn, plot, spark, tipStyle, valueAxis } from "../charts";
import { card, empty, esc, h, link, ok, pct, price, type Range, RANGES, short, state, store, TF_NAME } from "../core";
import { load, type Num, type Row } from "../data";
import { agreement, trendWord } from "../shared";

interface Metric { k: string; label: string; f: (r: Row) => Num; min: number; max: number; step: number; fmt: (x: number) => string; better: "hi" | "lo"; tip: string }
const T = (r: Row) => r.tf[state.tf];
const p100 = (f: (r: Row) => Num) => (r: Row) => { const v = f(r); return ok(v) ? 100 * v : null; };
const METRICS: Metric[] = [
  { k: "tr", label: "Trend", f: p100((r) => T(r).tr), min: 0, max: 100, step: 5, fmt: (x) => `${x}%`, better: "hi", tip: "Share of the eight trend theories that say hold on the chosen timeframe." },
  { k: "rs", label: "Strength rank", f: p100((r) => T(r).rs), min: 0, max: 100, step: 5, fmt: (x) => `${x}`, better: "hi", tip: "Rank of the 12-month return, weighted to recent months, among all shares." },
  { k: "rsi", label: "RSI", f: (r) => T(r).rsi, min: 0, max: 100, step: 5, fmt: (x) => `${x}`, better: "lo", tip: "Below 30 oversold, above 70 overbought." },
  { k: "vr", label: "Volume, times normal", f: (r) => T(r).vr, min: 0, max: 5, step: 0.25, fmt: (x) => `${x}x`, better: "hi", tip: "Last finished bar against its own average." },
  { k: "hi", label: "From yearly high", f: (r) => (ok(T(r).hi) ? 100 * (T(r).hi! - 1) : null), min: -80, max: 0, step: 5, fmt: (x) => `${x}%`.replace("-", "\u2212"), better: "hi", tip: "0% means at its highest close of the year." },
  { k: "acc", label: "Broker balance", f: p100((r) => T(r).acc), min: -60, max: 60, step: 5, fmt: (x) => `${x}%`.replace("-", "\u2212"), better: "hi", tip: "Above zero: gathering in few hands. Below zero: being handed out." },
  { k: "pe", label: "P/E", f: (r) => r.pe, min: 0, max: 100, step: 5, fmt: (x) => `${x}`, better: "lo", tip: "Price over annualised earnings. Loss-making companies have none." },
  { k: "pb", label: "P/B", f: (r) => r.pb, min: 0, max: 10, step: 0.25, fmt: (x) => `${x}`, better: "lo", tip: "Price over book value." },
  { k: "roe", label: "Return on equity", f: (r) => r.roe, min: -10, max: 40, step: 1, fmt: (x) => `${x}%`.replace("-", "\u2212"), better: "hi", tip: "Annualised profit over shareholders' money." },
  { k: "yield", label: "Dividend yield", f: (r) => r.cash_yield, min: 0, max: 10, step: 0.5, fmt: (x) => `${x}%`, better: "hi", tip: "Cash dividends of the last year over the price." },
  { k: "quality", label: "Quality", f: (r) => r.quality, min: 0, max: 100, step: 5, fmt: (x) => `${x}`, better: "hi", tip: "Average of the profit, health and dividend scores inside the sector." },
  { k: "fv", label: "Below fair value", f: (r) => (ok(r.fv_mid) ? 100 * (r.fv_mid / r.p - 1) : null), min: -80, max: 100, step: 5, fmt: (x) => `${x}%`.replace("-", "\u2212"), better: "hi", tip: "How far the middle fair-value estimate is above the price." },
  { k: "vol", label: "Yearly volatility", f: p100((r) => r.vol), min: 10, max: 90, step: 5, fmt: (x) => `${x}%`, better: "lo", tip: "Typical yearly swing, from the last year of daily moves." },
];
type Lim = [number | null, number | null];
interface Preset { name: string; kind: "Trader" | "Investor"; tip: string; lim: Record<string, Lim>; x: string; y: string; sort: string; sq?: boolean }
const PRESETS: Preset[] = [
  { name: "Strong trends", kind: "Trader", tip: "Most trend theories agree and the share is among the strongest third.", lim: { tr: [75, null], rs: [67, null] }, x: "rs", y: "hi", sort: "rs" },
  { name: "Near a yearly high on volume", kind: "Trader", tip: "Within 5% of the yearly high on at least 1.5 times normal volume.", lim: { hi: [-5, null], vr: [1.5, null] }, x: "vr", y: "hi", sort: "vr" },
  { name: "Dip in an uptrend", kind: "Trader", tip: "Trend still up while RSI has cooled below 45.", lim: { tr: [50, null], rsi: [null, 45] }, x: "rsi", y: "tr", sort: "rsi" },
  { name: "Volatility squeeze", kind: "Trader", tip: "Bollinger bands inside the Keltner channel: a quiet spell that often ends in a big move, either way.", lim: {}, x: "vol", y: "tr", sort: "tr", sq: true },
  { name: "Brokers accumulating", kind: "Trader", tip: "Top net buyers absorb clearly more than top sellers release.", lim: { acc: [15, null] }, x: "acc", y: "tr", sort: "acc" },
  { name: "Cheap and profitable", kind: "Investor", tip: "P/E up to 20 and return on equity of at least 12%.", lim: { pe: [null, 20], roe: [12, null] }, x: "roe", y: "pe", sort: "pe" },
  { name: "Below fair value", kind: "Investor", tip: "The middle fair-value estimate is at least 10% above the price.", lim: { fv: [10, null] }, x: "fv", y: "quality", sort: "fv" },
  { name: "Quality leaders", kind: "Investor", tip: "Top of their sector for profit, balance sheet and dividends.", lim: { quality: [70, null] }, x: "quality", y: "pb", sort: "quality" },
  { name: "Dividend payers", kind: "Investor", tip: "Cash yield of 3% or more.", lim: { yield: [3, null] }, x: "yield", y: "pe", sort: "yield" },
  { name: "Calm shares", kind: "Investor", tip: "Yearly volatility under 30% and profitable.", lim: { vol: [null, 30], roe: [5, null] }, x: "vol", y: "roe", sort: "vol" },
];
const M = (k: string) => METRICS.find((m) => m.k === k)!;
interface Sv { lim: Record<string, Lim>; x: string; y: string; sort: string; asc: boolean; preset: string; sec: string; liq: boolean; sq: boolean }

export async function screener(root: HTMLElement) {
  const st = await load.stocks(), ri = RANGES.indexOf(state.range as Range);
  const from = (p: Preset): Sv => ({ lim: structuredClone(p.lim), x: p.x, y: p.y, sort: p.sort, asc: M(p.sort).better === "lo", preset: p.name, sec: "", liq: true, sq: !!p.sq });
  let q: Sv;
  try { q = JSON.parse(store.get("nd-screen") ?? "") as Sv; if (!M(q.x) || !M(q.y)) throw 0; } catch { q = from(PRESETS[0]); }
  const g = h("div", { class: "grid" });
  root.append(g);
  const top = card("Find shares", 12, { info: "Pick a ready-made screen, then move the sliders. Trader readings use the timeframe chosen at the top. A screen is a starting list, not a tested signal." });
  const chips = h("div", {}), filt = h("details", { style: "margin-top:10px" }), sc = card("Map of matches", 5, { height: 470 }), tb = card("Matches", 7);
  top.body.append(chips, filt);
  g.append(top.el, sc.el, tb.el);
  let chart: ReturnType<typeof plot> | null = null;

  const pass = (r: Row) => (!q.liq || r.liq) && (!q.sec || r.sec === q.sec) && (!q.sq || T(r).sq) && Object.entries(q.lim).every(([k, [a, b]]) => { if (a == null && b == null) return true; const v = M(k).f(r); return ok(v) && (a == null || v >= a) && (b == null || v <= b); });
  const drawChips = () => chips.replaceChildren(...(["Trader", "Investor"] as const).map((k) => h("div", { class: "chips", style: "align-items:center;margin-top:6px" }, h("span", { class: "note", style: "width:62px" }, k), PRESETS.filter((p) => p.kind === k).map((p) => h("button", { type: "button", class: "pill", "aria-pressed": String(q.preset === p.name), tip: p.tip, onclick: () => { q = from(p); drawChips(); drawFilters(); update(); } }, p.name)))));
  const drawFilters = () => {
    const secs = [...new Set(st.rows.map((r) => r.sec))].sort();
    const sel = h("select", { class: "field", "aria-label": "Sector", onchange: (e: Event) => { q.sec = (e.target as HTMLSelectElement).value; update(); } }, h("option", { value: "" }, "All sectors"), secs.map((s) => h("option", { value: s, selected: q.sec === s }, s)));
    const box = (label: string, now: boolean, set: (v: boolean) => void) => h("label", { style: "display:flex;gap:7px;align-items:center;font-size:12.5px" }, h("input", { type: "checkbox", checked: now, onchange: (e: Event) => { set((e.target as HTMLInputElement).checked); q.preset = ""; drawChips(); update(); } }), label);
    filt.replaceChildren(h("summary", { style: "cursor:pointer;font-weight:620;margin-bottom:10px" }, "Adjust the filters"), h("div", { class: "filters" }, h("div", {}, h("div", { class: "note", style: "margin-bottom:3px" }, "Sector"), sel, h("div", { style: "display:grid;gap:4px;margin-top:7px" }, box("Only shares that trade enough", q.liq, (v) => { q.liq = v; }), box("In a volatility squeeze", q.sq, (v) => { q.sq = v; }))),
      METRICS.map((m) => {
        const cur: Lim = q.lim[m.k] ?? [null, null], out = h("output", {}), say = () => { const [a, b] = q.lim[m.k] ?? [null, null]; out.textContent = a == null && b == null ? "any" : a != null && b != null ? `${m.fmt(a)} to ${m.fmt(b)}` : a != null ? `at least ${m.fmt(a)}` : `at most ${m.fmt(b!)}`; };
        const sl = (i: 0 | 1) => h("input", { type: "range", min: m.min, max: m.max, step: m.step, value: cur[i] ?? (i ? m.max : m.min), "aria-label": `${m.label}, ${i ? "highest" : "lowest"}`, oninput: (e: Event) => { const v = +(e.target as HTMLInputElement).value, l: Lim = [...(q.lim[m.k] ?? [null, null])]; l[i] = v === (i ? m.max : m.min) ? null : v; q.lim[m.k] = l; if (q.preset) { q.preset = ""; drawChips(); } say(); update(); } });
        say();
        return h("div", { class: "filter" }, h("label", { tip: m.tip }, m.label, out), sl(0), sl(1));
      })));
  };
  const cols = (): [string, string, (r: Row) => Num, (r: Row) => Node | string][] => {
    const used = [...new Set([q.sort, q.x, q.y, ...Object.keys(q.lim).filter((k) => q.lim[k].some((v) => v != null))])].filter((k) => METRICS.some((m) => m.k === k));
    return [["Price", "p", (r) => r.p, (r) => price(r.p)], [`${state.range}`, "ret", (r) => r.ret[ri], (r) => { const c = heat(r.ret[ri], [0.05, 0.1, 0.2, 0.3, 0.4, 0.8, 1, 2][ri]); return h("span", { class: "heat", style: `background:${c};color:${ok(r.ret[ri]) ? inkOn(c) : "inherit"}` }, pct(r.ret[ri])); }],
      ...used.slice(0, 5).map((k): [string, string, (r: Row) => Num, (r: Row) => string] => { const m = M(k); return [m.label, k, m.f, (r) => { const v = m.f(r); return ok(v) ? m.fmt(+v.toFixed(m.step < 1 ? 1 : 0)) : "\u2013"; }]; })];
  };
  function update() {
    store.set("nd-screen", JSON.stringify(q));
    const hit = st.rows.filter(pass), C = cols(), by = C.find((c) => c[1] === q.sort) ?? C[0];
    hit.sort((a, b) => { const x = by[2](a), y = by[2](b); return !ok(x) ? 1 : !ok(y) ? -1 : q.asc ? x - y : y - x; });
    tb.el.querySelector("h2")!.textContent = `${hit.length} match${hit.length === 1 ? "" : "es"}`;
    tb.body.className = "scroll";
    tb.body.style.maxHeight = "470px";
    const head = (label: string, k: string) => h("th", { "aria-sort": k === by[1] ? (q.asc ? "ascending" : "descending") : undefined }, h("button", { type: "button", onclick: () => { if (q.sort === k) q.asc = !q.asc; else { q.sort = k; q.asc = METRICS.some((m) => m.k === k && m.better === "lo"); } update(); } }, label + (k === by[1] ? (q.asc ? " ↑" : " ↓") : "")));
    tb.body.replaceChildren(hit.length ? h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Share"), h("th", {}, "60 days"), C.map((c) => head(c[0], c[1])), h("th", {}, "On each timeframe"))), h("tbody", {}, hit.slice(0, 120).map((r) => { const s = h("td", {}); s.innerHTML = spark(r.spark); return h("tr", {}, h("td", { tip: `<b>${esc(r.n)}</b><br>${esc(r.sec)}<br>Rs ${short(r.t20)} traded a day` }, link(r.s)), s, C.map((c) => h("td", {}, c[3](r))), h("td", {}, agreement(r))); }))) : empty("Nothing matches. Loosen a filter."));
    const mx = M(q.x), my = M(q.y), clampv = (m: Metric, v: number) => Math.max(m.min, Math.min(m.max, v)), pts = (rows: Row[]) => rows.filter((r) => ok(mx.f(r)) && ok(my.f(r))).map((r) => ({ value: [clampv(mx, mx.f(r)!), clampv(my, my.f(r)!)], r }));
    const set = new Set(hit.map((r) => r.s)), rest = st.rows.filter((r) => !set.has(r.s) && (!q.liq || r.liq)), size = (r: Row) => Math.max(8, Math.min(26, 5 * Math.log10((r.t20 ?? 1e5) / 1e5 + 1) + 6));
    const opt = () => ({ grid: { left: 48, right: 52, top: 24, bottom: 42 }, tooltip: { ...tipStyle(), formatter: (p: any) => { const r: Row = p.data.r; return `<b>${r.s}</b> ${esc(r.n)}<br>${mx.label}: ${mx.fmt(+mx.f(r)!.toFixed(1))}<br>${my.label}: ${my.fmt(+my.f(r)!.toFixed(1))}<br>Trend: ${trendWord(T(r).tr)[0].toLowerCase()} (${TF_NAME[state.tf]})`; } },
      xAxis: valueAxis({ name: mx.label, nameLocation: "middle", nameGap: 27, nameTextStyle: { color: css("--ink2") }, min: mx.min, max: mx.max }), yAxis: valueAxis({ name: my.label, nameTextStyle: { color: css("--ink2"), align: "left" }, min: my.min, max: my.max }),
      series: [{ type: "scatter", symbolSize: 6, silent: true, data: pts(rest), itemStyle: { color: fade(css("--ink3"), 0.35) } }, { type: "scatter", data: pts(hit).map((d) => ({ ...d, symbolSize: size(d.r) })), itemStyle: { color: fade(css("--accent"), 0.8), borderColor: css("--surface"), borderWidth: 1.5 }, label: { show: true, position: "right", formatter: (p: any) => p.data.r.s, color: css("--ink"), fontSize: 11 }, labelLayout: { hideOverlap: true } }] });
    if (chart) chart.setOption({ ...opt(), animationDuration: 250 }, { notMerge: true });
    else chart = plot(sc.body, opt, { click: (p) => { if (p.data.r) location.hash = `#/stock/${p.data.r.s}`; } });
  }
  const pickAxis = (a: "x" | "y") => h("select", { class: "field", style: "width:auto;min-width:0;flex:0 1 auto;padding:3px 6px;font-size:12px", "aria-label": `${a === "x" ? "Horizontal" : "Vertical"} axis`, onchange: (e: Event) => { q[a] = (e.target as HTMLSelectElement).value; update(); } }, METRICS.map((m) => h("option", { value: m.k, selected: q[a] === m.k }, m.label)));
  const head = sc.el.querySelector("header")!;
  const axes = () => { head.querySelector(".right")?.remove(); head.append(h("div", { class: "right" }, pickAxis("y"), h("span", { class: "note" }, "against"), pickAxis("x"))); };
  chips.addEventListener("click", () => queueMicrotask(axes));
  axes(); drawChips(); drawFilters(); update();
}
