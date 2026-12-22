// Pieces used by the Trader, Investor and Stock pages.
import { averages, axis, candles, clearCharts, css, dateAxis, fade, key, legend, line, lineTip, plot, room, tipStyle, valueAxis } from "./charts";
import { badge, BADGE, card, day, dir, empty, esc, h, iso, num, ok, pct, price, type Range, RANGES, rangeStart, short, state, store, TF_NAME, TF_SHORT, TFS } from "./core";
import type { BadgeName, Bars, Flow, Market, Num, Row, Share, TF, Theories } from "./data";

export const trendWord = (x: Num) => (!ok(x) ? ["n/a", ""] : x >= 0.6 ? ["Up", "u"] : x <= 0.25 ? ["Down", "d"] : ["Mixed", ""]);
/** Do the three timeframes agree? */
export function agreement(r: Row) {
  return h("span", { class: "strip", tip: `<b>Trend on each timeframe</b><br>${TFS.map((t) => `${TF_NAME[t]}: ${ok(r.tf[t].tr) ? Math.round(r.tf[t].tr! * 8) + " of 8 trend theories say hold" : "not enough history"}`).join("<br>")}` },
    TFS.map((t) => { const [w, c] = trendWord(r.tf[t].tr); return h("i", { class: c }, `${TF_SHORT[t]} ${w}`); }));
}
export const stat = (label: string, value: string, tipText?: string, cls = "") => h("div", { class: "stat", tip: tipText }, h("small", {}, label), h("b", { class: `num ${cls}` }, value));

export function shareHead(r: Row, extra: HTMLElement[]) {
  const x = r.ret[RANGES.indexOf(state.range as Range)];
  return h("section", { class: "card c12", "aria-label": `${r.s} summary` }, h("div", { class: "stats", style: "align-items:center;gap:10px 26px" },
    h("div", {}, h("div", { style: "display:flex;gap:10px;align-items:baseline;flex-wrap:wrap" }, h("h1", { style: "font-size:27px;font-weight:720;font-stretch:104%;letter-spacing:-.02em" }, r.s), h("span", { class: "dim" }, r.n ?? "")), h("div", { class: "note" }, r.sec)),
    h("div", {}, h("div", { style: "font-size:27px;font-weight:680;letter-spacing:-.02em", class: "num" }, `Rs ${price(r.p)}`), h("div", { class: `num ${dir(r.chg)}`, style: "font-weight:620" }, r.traded ? `${pct(r.chg, 2)} on the day` : `Last traded ${day(r.last)}`)),
    stat(`${state.range} return`, pct(x), undefined, dir(x)), ...extra, h("div", { style: "margin-left:auto" }, agreement(r))));
}

// ---- main chart with switches
const SWITCH = { avg: "Averages", bands: "Bollinger", st: "Supertrend", levels: "Support / resistance", profile: "Volume profile", patterns: "Patterns", rsi: "RSI", macd: "MACD" };
type Sw = keyof typeof SWITCH;
const WHAT: Record<Sw, string> = {
  avg: "Short, middle and long moving averages.", bands: "Two standard deviations around the 20-bar average.", st: "Trailing line based on average true range: green below the price in an uptrend, red above it in a downtrend.",
  levels: "Prices where the share turned at least twice. The number is how many times.", profile: "Volume traded at each price. The darker zone holds 70% of the volume.",
  patterns: "Squares: chart patterns, marked on the bar that completed them. Dots: reversal candles.", rsi: "Relative strength index: above 70 overbought, below 30 oversold.", macd: "MACD (blue), its signal line (orange) and the gap between them.",
};
export function mainChart(sh: Share, th: Theories, span: number, height: number, defaults: Sw[], k: string, fired: { id: string | null }) {
  const saved = store.get(k), on = new Set<Sw>(saved != null ? (saved.split(",").filter(Boolean) as Sw[]) : defaults), b = sh.tf[state.tf];
  const bar = h("div", { class: "chips" }), c = card(`${TF_NAME[state.tf][0].toUpperCase()}${TF_NAME[state.tf].slice(1)} chart`, span, { height, info: "Drag to move, scroll or pinch to zoom. Pick a theory in the list to shade the periods when it said hold." });
  c.el.insertBefore(bar, c.body);
  bar.style.marginBottom = "8px";
  let api: ReturnType<typeof candles> | null = null;
  const draw = () => {
    api?.remove();
    c.body.replaceChildren();
    const seg = fired.id ? b.hold[fired.id] ?? [] : null;
    api = candles(c.body, b, { range: state.range, averages: on.has("avg") ? averages(b, th.params[state.tf]) : [], bands: on.has("bands"), supertrend: on.has("st"), levels: on.has("levels"), profile: on.has("profile"), patterns: on.has("patterns"), rsi: on.has("rsi"), macd: on.has("macd"), hold: seg ? { name: th.defs[fired.id!].name, seg } : undefined });
    const rm = api.remove.bind(api);
    let gone = false;
    api.remove = () => { if (!gone) { gone = true; rm(); } };
  };
  bar.append(...(Object.keys(SWITCH) as Sw[]).map((s) => h("button", { type: "button", class: "pill", "aria-pressed": String(on.has(s)), tip: WHAT[s], onclick: (e: Event) => { on.has(s) ? on.delete(s) : on.add(s); (e.currentTarget as Element).setAttribute("aria-pressed", String(on.has(s))); store.set(k, [...on].join(",")); draw(); } }, SWITCH[s])));
  if (b.t.length < 10) c.body.append(empty("Not enough history for this timeframe."));
  else queueMicrotask(draw);                       // after the card is on the page, so the chart knows its width
  return { el: c.el, draw };
}

// ---- which theories say hold, with their track record
const ORDER: Record<BadgeName, number> = { proven: 0, weak: 1, failed: 2, short: 3 };
export function theoryList(r: Row, ids: string[], th: Theories, span: number, height: number, fired: { id: string | null }, redraw: () => void) {
  const t = r.tf[state.tf], on = new Set(t.on.map((i) => ids[i])), fresh = new Set(t.new.map((i) => ids[i]));
  const res = (id: string) => th.results[`${id}|${state.tf}`];
  const rows = ids.filter((id) => res(id)).sort((a, b) => ORDER[res(a).badge] - ORDER[res(b).badge] || +on.has(b) - +on.has(a) || (res(b).cagr ?? -9) - (res(a).cagr ?? -9));
  const c = card("What each theory says", span, { note: `${on.size} of ${rows.length} say hold`, info: "Green square: the theory says hold on the last finished bar. The badge is how that theory did across all NEPSE shares on this timeframe after costs, not a promise for this share." });
  c.body.className = "scroll";
  c.body.style.cssText = `height:${height}px;flex:none`;
  c.body.append(...rows.map((id) => {
    const d = th.defs[id], x = res(id);
    return h("button", { type: "button", class: "theory", "aria-pressed": String(fired.id === id), tip: () => `<b>${esc(d.name)}</b><br>${esc(d.rule)}<br><span style="color:var(--ink2)">${esc(d.source)}</span><br><br>${BADGE[x.badge].name}: ${ok(x.cagr) && x.badge !== "short" ? `${pct(x.cagr)} a year against ${pct(x.basket)} for the average share and ${pct(x.nepse)} for NEPSE` : BADGE.short.text}`,
      onclick: (e: Event) => { fired.id = fired.id === id ? null : id; for (const q of c.body.children) q.setAttribute("aria-pressed", "false"); (e.currentTarget as Element).setAttribute("aria-pressed", String(fired.id === id)); redraw(); } },
      h("i", { class: `k ${on.has(id) ? "g" : "n"}` }), h("span", {}, d.name, fresh.has(id) ? h("b", { style: "color:var(--accent);font-size:11px" }, "  NEW") : null, h("div", { class: "fam" }, `${d.family} \u00b7 ${on.has(id) ? "hold" : "stay out"}`)), badge(x.badge));
  }));
  return c.el;
}

// ---- brokers
export function brokerFlow(sh: Share, names: Record<string, string>, span: number, height: number) {
  const has = Object.keys(sh.flows), want = state.range as string, k = has.includes(want) ? want : has.includes("1Y") && ["3Y", "5Y", "All"].includes(want) ? "1Y" : has[0], f: Flow | undefined = sh.flows[k];
  const c = card("Broker flow", span, { height, note: f ? `net shares, ${k}` : "", info: "The five brokers that bought most and sold most, net, with their average price. The floorsheet shows brokers, not the investors behind them." });
  if (!f || !(f.buy.length + f.sell.length)) { c.body.append(empty("No floorsheet trades in this period.")); return c.el; }
  const rows = [...f.buy.map((x) => ({ x, s: 1 })), ...[...f.sell].reverse().map((x) => ({ x, s: -1 }))];
  const nm = (id: number) => `${id} ${(names[id] ?? "").split(" ").slice(0, 2).join(" ")}`;
  plot(c.body, () => ({ grid: { left: 130, right: 4, top: 2, bottom: 4 }, tooltip: { ...tipStyle(), formatter: (p: any) => { const { x, s } = rows[p.dataIndex]; return `<b>Broker ${x[0]}</b> ${esc(names[x[0]] ?? "")}<br>${s > 0 ? "Bought" : "Sold"} ${short(Math.abs(x[1]))} shares net<br>Average price Rs ${price(x[2])}<br>${pct(Math.abs(x[1]) / f.vol, 1, false)} of all shares traded`; } },
    xAxis: valueAxis({ show: false, ...room(rows.map((q) => q.x[1]), 0.22) }), yAxis: axis({ type: "category", inverse: true, data: rows.map((q) => nm(q.x[0])), axisLabel: { color: css("--ink"), fontSize: 11.5, interval: 0, width: 120, overflow: "truncate" } }),
    series: [{ type: "bar", barMaxWidth: 14, data: rows.map(({ x, s }) => ({ value: x[1], itemStyle: { color: css(s > 0 ? "--up" : "--down"), borderRadius: s > 0 ? [0, 4, 4, 0] : [4, 0, 0, 4] }, label: { position: s > 0 ? "right" : "left" } })), label: { show: true, color: css("--ink"), fontSize: 11, formatter: (p: any) => short(p.value) } }] }));
  return c.el;
}
export function accumulation(sh: Share, span: number, height: number) {
  const c = card("Accumulation or distribution", span, { height, note: "20-day broker balance", info: "Above zero: the top five net buyers take in more than the top five sellers let go, so shares are gathering in few hands. Below zero: a few brokers are handing shares out to many." });
  const a = sh.accum;
  if (!a || a.t.length < 5) { c.body.append(empty("Not enough floorsheet history.")); return c.el; }
  plot(c.body, () => ({ grid: { left: 40, right: 8, top: 8, bottom: 22 }, tooltip: lineTip((v) => pct(v, 0)), xAxis: dateAxis(a.t), yAxis: valueAxis({ splitNumber: 4, axisLabel: { formatter: (v: number) => pct(v, 0) } }),
    series: [{ name: "Accumulation", type: "bar", data: a.v.map((v) => ({ value: v, itemStyle: { color: css((v ?? 0) >= 0 ? "--up" : "--down") } })), barMaxWidth: 6, barCategoryGap: "18%" }] }));
  return c.el;
}

// ---- strength against NEPSE
export function relative(sh: Share, m: Market, span: number, height: number) {
  const b = sh.tf[state.tf], ix = m.index[state.tf], c = card("Against NEPSE", span, { height, note: `start of ${state.range} = 100`, info: "Price change of the share and of NEPSE from the same starting day. The share is stronger when its line is above." });
  const from = rangeStart(b.t.at(-1)!, state.range), n0 = Math.max(0, Math.min(b.t.findIndex((t) => t >= from), b.t.length - 12)), t = b.t.slice(n0);
  let j = 0;
  const bench = t.map((x) => { while (j + 1 < ix.t.length && ix.t[j + 1] <= x) j++; return ix.t[j] <= x ? ix.c[j] : null; });
  const base = bench.find(ok) ?? 1, p0 = b.c[n0];
  c.el.insertBefore(legend([[css("--s1"), sh.s], [css("--ink3"), "NEPSE"]]), c.body);
  plot(c.body, () => ({ grid: { left: 40, right: 8, top: 8, bottom: 22 }, tooltip: lineTip((v) => num(v, 1)), xAxis: dateAxis(t), yAxis: valueAxis({ scale: true, splitNumber: 4 }), series: [line("NEPSE", bench.map((x) => (ok(x) ? (100 * x) / base : null)), css("--ink3")), line(sh.s, b.c.slice(n0).map((x) => (100 * x) / p0), css("--s1"))] }));
  return c.el;
}

// ---- fundamentals
export function fairValue(r: Row, span: number, height: number) {
  const c = card("Fair value", span, { height, info: `Three textbook estimates. Sector P/E: what the share would cost at its sector's typical P/E. Return on equity: the P/B its profitability earns within the sector. Graham: \u221a(22.5 \u00d7 EPS \u00d7 book value). They come from one quarter's report and have not been tested on NEPSE.` });
  if (!ok(r.fv_mid)) { c.body.append(empty(ok(r.eps) && r.eps <= 0 ? "No estimate: the company is making a loss." : "No estimate: the latest report lacks the figures.")); return c.el; }
  const gap = r.fv_mid / r.p - 1, m: [string, Num][] = [["Sector P/E", r.fv_pe], ["Return on equity", r.fv_pb], ["Graham", r.fv_graham]], mm = m.filter((x) => ok(x[1])), hi = Math.max(r.p, ...mm.map((x) => x[1] as number)) * 1.14;
  c.el.insertBefore(h("div", { class: "stats", style: "margin-bottom:4px" }, stat("Range", `Rs ${price(r.fv_low)} to ${price(r.fv_high)}`), stat("Price is", r.p < r.fv_low! ? "below the range" : r.p > r.fv_high! ? "above the range" : "inside the range", `The middle estimate is ${pct(gap, 0)} from today's price.`)), c.body);
  plot(c.body, () => ({ grid: { left: 108, right: 48, top: 20, bottom: 4 }, tooltip: { ...tipStyle(), formatter: (p: any) => `<b>${p.name}</b><br>Rs ${price(p.value)}, ${pct(p.value / r.p - 1, 0)} from the price` }, xAxis: valueAxis({ min: 0, max: hi, show: false }),
    yAxis: axis({ type: "category", inverse: true, data: mm.map((x) => x[0]), axisLabel: { color: css("--ink"), fontSize: 12 } }),
    series: [{ type: "bar", barMaxWidth: 16, data: mm.map((x) => x[1]), itemStyle: { color: css("--s1"), borderRadius: [0, 4, 4, 0] }, label: { show: true, position: "right", color: css("--ink"), formatter: (p: any) => price(p.value) },
      markLine: { silent: true, symbol: "none", animation: false, lineStyle: { color: css("--ink2"), type: [6, 4], width: 1.5 }, label: { formatter: `Price ${price(r.p)}`, color: css("--ink"), position: "end", fontSize: 11.5 }, data: [{ xAxis: r.p }] } }] }));
  return c.el;
}
const AXES: [keyof Row, string, string][] = [["s_value", "Value", "cheap on P/E and P/B"], ["s_profit", "Profit", "return on equity and assets"], ["s_health", "Health", "balance-sheet safety for its sector"], ["s_dividend", "Dividend", "cash yield and years paid"], ["s_growth", "Growth", "earnings against a year ago"], ["s_strength", "Strength", "price strength over a year"]];
export function radar(r: Row, span: number, height: number) {
  const have = AXES.filter(([k]) => ok(r[k] as Num)), miss = AXES.filter(([k]) => !ok(r[k] as Num)).map((x) => x[1]);
  const c = card("Company profile", span, { height, right: ok(r.quality) ? h("span", { class: "pill", tip: "Average of the profit, health and dividend scores." }, `Quality ${num(r.quality)}/100`) : undefined, info: `Each score compares the share with its own sector: 50 is typical, 100 is best. ${AXES.map((a) => `${a[1]}: ${a[2]}`).join(". ")}. Growth needs a year of saved reports.` });
  if (have.length < 3) { c.body.append(empty("No quarterly report found for this share.")); return c.el; }
  if (miss.length) c.el.append(h("div", { class: "note" }, `No data yet: ${miss.join(", ").toLowerCase()}`));
  plot(c.body, () => ({ tooltip: { ...tipStyle(), formatter: () => have.map(([k, n]) => key(css("--s1"), n, num(r[k] as Num))).join("") }, radar: { indicator: have.map(([, n]) => ({ name: n, max: 100 })), radius: "70%", center: ["50%", "53%"], splitNumber: 2, axisName: { color: css("--ink"), fontSize: 12, fontWeight: 600 }, splitLine: { lineStyle: { color: css("--line2") } }, splitArea: { show: false }, axisLine: { lineStyle: { color: css("--line") } } },
    series: [{ type: "radar", symbolSize: 8, data: [{ value: have.map(([k]) => r[k]), areaStyle: { color: fade(css("--s1"), 0.22) }, lineStyle: { width: 2, color: css("--s1") }, itemStyle: { color: css("--s1"), borderColor: css("--surface"), borderWidth: 2 } }] }] }));
  return c.el;
}
export function sectorMetrics(sh: Share, r: Row, span: number) {
  const c = card("Key ratios for this sector", span, { note: r.period ?? "", info: "Bar: this company. Thin line: the middle company of its sector. Red mark: Nepal Rastra Bank's limit, drawn only where a source confirms it." });
  const rows = sh.metrics.filter((m) => ok(m.v));
  if (!rows.length) { c.body.append(empty("The latest report has no ratios for this share.")); return c.el; }
  c.body.append(h("div", { style: "display:grid;gap:13px" }, rows.map((m) => {
    const v = m.v as number, max = Math.max(Math.abs(v), m.med ?? 0, m.line ?? 0) * 1.12 || 1, u = m.unit === "%" ? "%" : m.unit === "x" ? "x" : "", good = m.up == null || !ok(m.med) ? null : m.up ? v >= m.med : v <= m.med;
    return h("div", { tip: `<b>${esc(m.label)}</b><br>${num(v, 2)}${u}, sector middle ${num(m.med, 2)}${u}${ok(m.line) ? `<br>Nepal Rastra Bank limit ${num(m.line, 1)}${u}` : ""}${good == null ? "" : `<br>${good ? "Better" : "Worse"} than the sector`}` },
      h("div", { style: "display:flex;justify-content:space-between;font-size:12.5px;margin-bottom:4px" }, h("span", { class: "dim" }, m.label), h("b", { class: "num" }, `${num(v, 2)}${u}`, good == null ? null : h("span", { class: good ? "up" : "down" }, good ? " ▲" : " ▼"))),
      h("div", { class: "meter" }, h("i", { style: `width:${Math.max(0, (100 * v) / max)}%` }), ok(m.med) ? h("u", { style: `left:${(100 * m.med) / max}%` }) : null, ok(m.line) ? h("u", { style: `left:${(100 * m.line) / max}%;background:var(--bad)` }) : null));
  })));
  if (r.sec === "Hydropower") c.el.append(h("div", { class: "note", style: "margin-top:10px" }, "Plant capacity and power-purchase rates: no reliable source yet."));
  return c.el;
}
export function dividends(sh: Share, span: number, height: number) {
  const d = sh.dividends.slice(-12), a = css("--s1"), b = css("--s2");
  const c = card("Dividends", span, { height, note: "% of face value (Rs 100)", info: "Cash and bonus shares declared for each fiscal year. Right shares are listed below the chart." });
  if (!d.length) { c.body.append(empty("No dividend on record.")); return c.el; }
  c.el.insertBefore(legend([[a, "Cash"], [b, "Bonus shares"]]), c.body);
  plot(c.body, () => ({ grid: { left: 34, right: 6, top: 8, bottom: 22 }, tooltip: { ...tipStyle(), trigger: "axis", axisPointer: { type: "shadow", shadowStyle: { color: css("--accent-wash") } }, formatter: (p: any[]) => { const x = d[p[0].dataIndex]; return `<b>${esc(x.y)}</b>${key(a, "Cash", num(x.c, 2) + "%")}${key(b, "Bonus", num(x.b, 2) + "%")}${x.d ? `Book close ${day(x.d)}` : "Book close not announced"}`; } },
    xAxis: axis({ type: "category", data: d.map((x) => x.y.replace(/^\d\d(\d\d)\/\d\d(\d\d)$/, "$1/$2")), axisLine: { show: true, lineStyle: { color: css("--line2") } } }), yAxis: valueAxis({ splitNumber: 3 }),
    series: [{ name: "Cash", type: "bar", stack: "d", barMaxWidth: 22, data: d.map((x) => x.c), itemStyle: { color: a, borderColor: css("--surface"), borderWidth: 1 } }, { name: "Bonus", type: "bar", stack: "d", barMaxWidth: 22, data: d.map((x) => x.b), itemStyle: { color: b, borderRadius: [4, 4, 0, 0], borderColor: css("--surface"), borderWidth: 1 } }] }));
  if (sh.rights.length) c.el.append(h("div", { class: "chips", style: "margin-top:6px" }, h("span", { class: "note" }, "Rights:"), sh.rights.slice(-4).map((x) => h("span", { class: "note num" }, `${x.r ?? "?"} at Rs ${num(x.p)}${x.d ? `, ${day(x.d)}` : ""}`))));
  return c.el;
}
export function returnsBars(r: Row, m: Market, ranges: string[], span: number, height: number) {
  const a = css("--s1"), b = css("--ink3"), n = ranges.length - 1;
  const c = card("Return over each period", span, { height, note: "not annualised", info: "Price return of the share next to NEPSE. All-time is left out because the two started at different times." });
  c.el.insertBefore(legend([[a, r.s], [b, "NEPSE"]]), c.body);
  plot(c.body, () => ({ grid: { left: 44, right: 6, top: 8, bottom: 22 }, tooltip: { ...tipStyle(), trigger: "axis", axisPointer: { type: "shadow", shadowStyle: { color: css("--accent-wash") } }, formatter: (p: any[]) => `<b>${p[0].name}</b>${key(a, r.s, pct(r.ret[p[0].dataIndex]))}${key(b, "NEPSE", pct(m.index_ret[p[0].name]))}` },
    xAxis: axis({ type: "category", data: ranges.slice(0, n) }), yAxis: valueAxis({ splitNumber: 4, axisLabel: { formatter: (v: number) => pct(v, 0) } }),
    series: [{ name: r.s, type: "bar", barMaxWidth: 13, barGap: "15%", data: r.ret.slice(0, n), itemStyle: { color: a, borderRadius: 3 } }, { name: "NEPSE", type: "bar", barMaxWidth: 13, data: ranges.slice(0, n).map((k) => m.index_ret[k]), itemStyle: { color: b, borderRadius: 3 } }] }));
  return c.el;
}
/** Nearest support and resistance, and the usual size of a move. */
export function levelStats(sh: Share, r: Row) {
  const b: Bars = sh.tf[state.tf], s = b.levels.filter((x) => x[0] < r.p).sort((x, y) => y[0] - x[0])[0], q = b.levels.filter((x) => x[0] >= r.p).sort((x, y) => x[0] - y[0])[0], t = r.tf[state.tf], u = { D: "day", W: "week", M: "month" }[state.tf as TF];
  return [stat(`Usual move a ${u}`, pct(t.atr, 1, false), "Average true range (14 bars) as a share of the price."), stat("Support", s ? `Rs ${price(s[0])}` : "None near", s ? `Turned up here ${s[1]} times, ${pct(s[0] / r.p - 1)} from the price.` : undefined), stat("Resistance", q ? `Rs ${price(q[0])}` : "None near", q ? `Turned down here ${q[1]} times, ${pct(q[0] / r.p - 1)} from the price.` : undefined)];
}
export { clearCharts, iso };
