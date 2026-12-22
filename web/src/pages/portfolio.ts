import { axis, css, dateAxis, fade, heat, inkOn, key, legend, line, lineTip, plot, spark, tipStyle, valueAxis } from "../charts";
import { card, day, dir, empty, h, link, num, ok, pct, price, short, state, store } from "../core";
import { load, type Meta, type Row } from "../data";
import { agreement, stat } from "../shared";

// Holdings live only in this browser (localStorage). They are never uploaded.
interface Hold { s: string; q: number; b: number; d: string }
interface Book { cash: number; hold: Hold[]; watch: string[]; risk: number }
const KEY = "nd-book";
const read = (): Book => { try { const b = JSON.parse(store.get(KEY) ?? "") as Book; if (Array.isArray(b.hold)) return { cash: +b.cash || 0, hold: b.hold.filter((x) => x.s && x.q > 0), watch: b.watch ?? [], risk: b.risk || 1 }; } catch { /* first visit */ } return { cash: 0, hold: [], watch: [], risk: 1 }; };
const again = () => dispatchEvent(new Event("nd-render"));

export function fee(v: number, f: Meta["fees"], sell: boolean) {
  const rate = f.slabs.find(([to]) => v <= to)?.[1] ?? f.slabs.at(-1)![1];
  return Math.max(f.min, (v * rate) / 100) + (v * f.sebon) / 100 + (sell ? f.dp : 0);
}
/** What you would keep after selling today: commission, SEBON fee, DP charge and capital gains tax. */
export function netSale(x: Hold, p: number, f: Meta["fees"], today: string) {
  const gross = x.q * p, cost = x.q * x.b, c = fee(gross, f, true), gain = gross - c - cost, long = x.d ? (Date.parse(today) - Date.parse(x.d)) / 864e5 > 365 : false;
  return gross - c - Math.max(0, gain) * ((long ? f.tax_long : f.tax_short) / 100);
}
const sd = (v: number[]) => { const m = v.reduce((a, b) => a + b, 0) / v.length; return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, v.length - 1)); };
const cov = (a: number[], b: number[]) => { const n = a.length, x = a.reduce((p, q) => p + q, 0) / n, y = b.reduce((p, q) => p + q, 0) / n; let s = 0; for (let i = 0; i < n; i++) s += (a[i] - x) * (b[i] - y); return s / Math.max(1, n - 1); };
const quant = (v: number[], q: number) => { const s = [...v].sort((a, b) => a - b), k = (s.length - 1) * q, i = Math.floor(k); return s[i] + ((s[i + 1] ?? s[i]) - s[i]) * (k - i); };

export async function portfolio(root: HTMLElement) {
  const [st, R, meta] = await Promise.all([load.stocks(), load.returns(), load.meta()]), book = read(), by = new Map(st.rows.map((r) => [r.s, r])), save = () => { store.set(KEY, JSON.stringify(book)); again(); };
  const g = h("div", { class: "grid" });
  root.append(g);
  const have = book.hold.filter((x) => by.has(x.s)), val = have.map((x) => x.q * by.get(x.s)!.p), stocks = val.reduce((a, b) => a + b, 0), total = stocks + book.cash, w = val.map((v) => v / (stocks || 1));

  // ---- holdings
  const list = h("datalist", { id: "syms" }, st.rows.map((r) => h("option", { value: r.s }, r.n)));
  const inp = (name: string, type: string, label: string, ex: Record<string, unknown> = {}) => h("input", { class: "field", name, type, placeholder: label, "aria-label": label, required: true, ...ex });
  const form = h("form", { style: "display:grid;grid-template-columns:repeat(auto-fit,minmax(104px,1fr));gap:7px;margin-top:10px", onsubmit: (e: Event) => {
    e.preventDefault();
    const f = new FormData(e.target as HTMLFormElement), s = String(f.get("s")).trim().toUpperCase();
    if (!by.has(s)) { (e.target as HTMLElement).querySelector<HTMLInputElement>("[name=s]")!.setCustomValidity("Not a traded share"); (e.target as HTMLFormElement).reportValidity(); return; }
    book.hold.push({ s, q: +f.get("q")!, b: +f.get("b")!, d: String(f.get("d") || "") }); save();
  } }, inp("s", "text", "Share", { list: "syms", oninput: (e: Event) => (e.target as HTMLInputElement).setCustomValidity(""), autocomplete: "off" }), inp("q", "number", "Units", { min: 1, step: 1 }), inp("b", "number", "Cost per unit", { min: 0.01, step: "any" }), inp("d", "date", "Bought on", { required: false }), h("button", { class: "btn", type: "submit" }, "Add"));
  const file = h("input", { type: "file", accept: "application/json", hidden: true, onchange: async (e: Event) => { const t = await (e.target as HTMLInputElement).files![0].text(); try { const b = JSON.parse(t) as Book; if (!Array.isArray(b.hold)) throw 0; Object.assign(book, { cash: +b.cash || 0, hold: b.hold, watch: b.watch ?? [], risk: b.risk || 1 }); save(); } catch { alertLine.textContent = "That file is not a saved portfolio."; } } });
  const alertLine = h("span", { class: "note", role: "status" });
  const hc = card("My holdings", 8, { note: "kept only in this browser", info: "Value if sold today is after commission, SEBON fee, DP charge and capital gains tax. Save a copy to move it to another device.", right: [alertLine, h("button", { class: "btn ghost", type: "button", onclick: () => { const a = h("a", { href: URL.createObjectURL(new Blob([JSON.stringify(book)], { type: "application/json" })), download: "nepse-portfolio.json" }) as HTMLAnchorElement; a.click(); } }, "Save copy"), h("button", { class: "btn ghost", type: "button", onclick: () => (file as HTMLInputElement).click() }, "Load copy"), file] });
  g.append(hc.el);
  const cost = have.reduce((a, x) => a + x.q * x.b, 0), net = have.reduce((a, x) => a + netSale(x, by.get(x.s)!.p, meta.fees, meta.as_of), 0), today = have.reduce((a, x, i) => { const c = by.get(x.s)!.chg; return a + (ok(c) && by.get(x.s)!.traded ? val[i] - val[i] / (1 + c) : 0); }, 0);
  const cash = h("input", { class: "field", type: "number", min: 0, step: "any", value: book.cash || "", placeholder: "0", "aria-label": "Cash in rupees", style: "width:120px", onchange: (e: Event) => { book.cash = +(e.target as HTMLInputElement).value || 0; save(); } });
  hc.el.insertBefore(h("div", { class: "stats", style: "margin-bottom:8px;align-items:flex-end" }, h("div", { class: "hero", style: "font-size:34px" }, "Rs " + short(total)), stat("Today", "Rs " + short(today), undefined, dir(today)), stat("Gain if sold now", ok(cost) && cost ? `Rs ${short(net - cost)} (${pct(net / cost - 1)})` : "\u2013", "After every cost and tax.", dir(net - cost)), h("label", { class: "stat" }, h("small", {}, "Cash, Rs"), cash)), hc.body);
  hc.body.className = "scroll";
  hc.body.append(have.length ? h("table", {}, h("thead", {}, h("tr", {}, ["Share", "Units", "Cost", "Price", "Value", "Weight", "Gain if sold", "Trend", ""].map((x) => h("th", {}, x)))), h("tbody", {}, have.map((x, i) => { const r = by.get(x.s)!, n = netSale(x, r.p, meta.fees, meta.as_of) / (x.q * x.b) - 1; return h("tr", {}, h("td", {}, link(x.s)), h("td", {}, num(x.q)), h("td", {}, price(x.b)), h("td", {}, price(r.p)), h("td", {}, short(val[i])), h("td", {}, pct(val[i] / total, 0, false)), h("td", { class: dir(n) }, pct(n)), h("td", {}, agreement(r)), h("td", {}, h("button", { class: "x", type: "button", "aria-label": `Remove ${x.s}`, onclick: () => { book.hold.splice(book.hold.indexOf(x), 1); save(); } }, "×"))); }))) : empty("Add a share below to see your risk. Nothing you type leaves this browser."));
  hc.el.append(list, form);

  // ---- position size
  const ps = card("Position size", 4, { info: "Units to buy so that hitting the stop, fees included, costs no more than the share of your money you choose. Also capped at 10% of the share's normal daily turnover, so you can get out." });
  g.append(ps.el);
  const f = { s: state.sym, risk: book.risk, stop: 2, cap: total || 500000 }, out = h("div", {});
  const field = (label: string, el: HTMLElement) => h("label", { style: "display:grid;gap:3px" }, h("span", { class: "note" }, label), el);
  const calc = () => {
    const r = by.get(f.s);
    if (!r || !ok(r.tf.D.atr)) { out.replaceChildren(empty("Choose a traded share.")); return; }
    const gap = f.stop * r.tf.D.atr * r.p, risk = (f.cap * f.risk) / 100, lot = (x: number) => Math.max(0, Math.floor(x / 10) * 10);
    // what is really lost at the stop: the fall plus the fees of buying and selling
    const lossOf = (n: number) => n * gap + fee(n * r.p, meta.fees, false) + fee(Math.max(0, n * (r.p - gap)), meta.fees, true);
    const byLiq = (0.1 * (r.t20 ?? 0)) / r.p, byCash = f.cap / (r.p * 1.004), most = lot(Math.min(byLiq, byCash, risk / gap));
    let u = most > 0 && lossOf(most) > risk ? lot((most * risk) / lossOf(most)) : most;
    while (u > 0 && lossOf(u) > risk) u -= 10;
    const why = u < lot(Math.min(byLiq, byCash)) ? "your risk limit" : byLiq < byCash ? "how little the share trades" : "your money", stop = r.p - gap, v = u * r.p, loss = lossOf(u);
    out.replaceChildren(h("div", { class: "hero", style: "margin:12px 0 8px;font-size:38px" }, `${num(u)} units`), h("div", { class: "stats" }, stat("Cost", "Rs " + short(v)), stat("Stop", "Rs " + price(stop)), stat("Loss at the stop", "Rs " + short(u ? loss : 0), "Includes buying and selling fees.")), h("div", { class: "note", style: "margin-top:8px" }, u ? `Limited by ${why}. Daily moves can reach ${meta.limit}%, so a stop can be missed.` : "Too small for a board lot of 10 units."));
  };
  const nin = (v: number, set: (x: number) => void, o: Record<string, unknown>) => h("input", { class: "field", type: "number", value: v, ...o, oninput: (e: Event) => { set(+(e.target as HTMLInputElement).value); calc(); } });
  ps.body.append(h("div", { style: "display:grid;grid-template-columns:1fr 1fr;gap:9px" }, field("Share", h("input", { class: "field", list: "syms", value: f.s, oninput: (e: Event) => { f.s = (e.target as HTMLInputElement).value.toUpperCase(); calc(); } })), field("Money to invest, Rs", nin(Math.round(f.cap), (x) => { f.cap = x; }, { min: 0, step: 1000 })), field("Risk per trade, %", nin(f.risk, (x) => { f.risk = x; }, { min: 0.1, max: 10, step: 0.1 })), field("Stop, in usual daily moves", nin(f.stop, (x) => { f.stop = x; }, { min: 0.5, max: 10, step: 0.5 }))), out);
  calc();

  // ---- risk of what is held now
  if (have.length) {
    const D = have.map((x) => (R.r[x.s] ?? []).map((v) => v ?? 0)), n = R.t.length, P = Array.from({ length: n }, (_, i) => w.reduce((a, q, j) => a + q * (D[j][i] ?? 0), 0)), share = stocks / (total || 1), vol = sd(P) * Math.sqrt(230) * share, q5 = quant(P, 0.05) * share;
    const cum = (v: number[]) => { let a = 1; return v.map((x) => (a *= 1 + x)); }, dd = (v: number[]) => { let m = 0; return v.map((x) => { m = Math.max(m, x); return x / m - 1; }); }, cp = cum(P), cn = cum(R.nepse.map((x) => x ?? 0)), a = css("--s1"), b = css("--ink3");
    const bad = have.filter((x) => (R.r[x.s] ?? []).filter(ok).length < 200).map((x) => x.s);
    const rk = card("Fall from the peak", 5, { height: 230, note: "today's holdings, last 500 sessions", info: `How far these exact holdings would have been below their best value on each day. Not your actual history.${bad.length ? ` Short history: ${bad.join(", ")}.` : ""}` });
    rk.el.insertBefore(h("div", { class: "stats", style: "margin-bottom:4px" }, stat("Yearly swing", pct(vol, 0, false), "Volatility of the whole portfolio including cash."), stat("Bad day (1 in 20)", `Rs ${short(q5 * total)}`, "Historical one-day loss exceeded on 5% of days."), stat("Worst fall", pct(Math.min(...dd(cp)), 0))), rk.body);
    rk.el.insertBefore(legend([[a, "Holdings"], [b, "NEPSE"]]), rk.body);
    g.append(rk.el);
    plot(rk.body, () => ({ grid: { left: 42, right: 8, top: 8, bottom: 22 }, tooltip: lineTip((v) => pct(v)), xAxis: dateAxis(R.t), yAxis: valueAxis({ max: 0, axisLabel: { formatter: (v: number) => pct(v, 0) } }), series: [line("NEPSE", dd(cn), b), line("Holdings", dd(cp), a, { areaStyle: { color: fade(a, 0.12), origin: "end" } })] }));

    // risk share against money share
    const vp = cov(P, P) || 1, rs = D.map((d, i) => (w[i] * cov(d, P)) / vp), ord = have.map((x, i) => ({ s: x.s, w: w[i], r: rs[i] })).sort((x, y) => y.r - x.r).slice(0, 10);
    const sh = card("Where the risk comes from", 4, { height: 300, info: "Blue: share of your invested money. Orange: share of the portfolio's swings. A long orange bar means the holding adds more risk than its size." });
    sh.el.insertBefore(legend([[a, "Money"], [css("--s2"), "Risk"]]), sh.body);
    g.append(sh.el);
    plot(sh.body, () => ({ grid: { left: 64, right: 42, top: 4, bottom: 4 }, tooltip: { ...tipStyle(), trigger: "axis", axisPointer: { type: "shadow", shadowStyle: { color: css("--accent-wash") } }, formatter: (p: any[]) => `<b>${p[0].name}</b>${p.map((x) => key(x.color, x.seriesName, pct(x.value, 0, false))).join("")}` }, xAxis: valueAxis({ show: false }), yAxis: axis({ type: "category", inverse: true, data: ord.map((x) => x.s), axisLabel: { color: css("--ink") } }),
      series: ([["Money", "w", a], ["Risk", "r", css("--s2")]] as const).map(([nm, k, c]) => ({ name: nm, type: "bar", barMaxWidth: 9, barGap: "20%", data: ord.map((x) => x[k]), itemStyle: { color: c, borderRadius: [0, 4, 4, 0] }, label: { show: true, position: "right", formatter: (p: any) => pct(p.value, 0, false), color: css("--ink"), fontSize: 10.5 } })) }));

    // Monte Carlo: past days drawn again in blocks of 10, 2,000 paths
    const H = 60, N = 2000, end: number[][] = Array.from({ length: H }, () => []);
    let seed = 11; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    for (let k = 0; k < N; k++) { let v = total, i = 0; while (i < H) { let j = Math.floor(rnd() * Math.max(1, n - 10)); for (let z = 0; z < 10 && i < H; z++, i++, j++) { v *= 1 + P[j] * share; end[i].push(v); } } }
    const band = (q: number) => [total, ...end.map((x) => quant(x, q))], lo = band(0.1), hi = band(0.9), md = band(0.5), below = end[H - 1].filter((x) => x < total).length / N;
    const mc = card("Next 60 sessions", 3, { height: 230, note: "8 in 10 range", info: "2,000 simulated futures built by replaying random 10-day stretches of the last 500 sessions with today's holdings. It assumes the future resembles those days; it is not a forecast." });
    mc.el.insertBefore(h("div", { class: "stats", style: "margin-bottom:4px" }, stat("Range", `Rs ${short(lo[H])} to ${short(hi[H])}`), stat("Chance of a loss", pct(below, 0, false))), mc.body);
    g.append(mc.el);
    plot(mc.body, () => ({ grid: { left: 54, right: 6, top: 8, bottom: 22 }, tooltip: { ...tipStyle(), trigger: "axis", formatter: (p: any[]) => { const i = p[0].dataIndex; return `<b>In ${i} sessions</b>${key(a, "High", "Rs " + short(hi[i]))}${key(a, "Middle", "Rs " + short(md[i]))}${key(a, "Low", "Rs " + short(lo[i]))}`; } }, xAxis: axis({ type: "category", data: lo.map((_, i) => (i ? `+${i}` : "now")), boundaryGap: false }), yAxis: valueAxis({ scale: true, splitNumber: 3, axisLabel: { formatter: (v: number) => short(v) } }),
      series: [{ type: "line", stack: "m", data: lo, showSymbol: false, lineStyle: { width: 0 }, silent: true }, { type: "line", stack: "m", data: hi.map((x, i) => x - lo[i]), showSymbol: false, lineStyle: { width: 0 }, areaStyle: { color: fade(a, 0.24) }, silent: true }, line("Middle", md, a)] }));

    // correlation
    if (have.length > 1) {
      const nm = have.map((x) => x.s), s = D.map(sd), cells = nm.flatMap((_, i) => nm.map((__, j) => { const c = i === j ? 1 : cov(D[i], D[j]) / (s[i] * s[j] || 1); return { value: [j, i, c], itemStyle: { color: i === j ? css("--line") : fade(css("--s2"), Math.max(0.05, c)) } }; }));
      const cr = card("Do they move together?", 6, { height: Math.max(230, 46 + nm.length * 30), info: "Correlation of daily returns. Near 1: they rise and fall together, so holding both spreads little risk. Near 0: independent." });
      g.append(cr.el);
      plot(cr.body, () => ({ grid: { left: 64, right: 6, top: 4, bottom: 24 }, tooltip: { ...tipStyle(), formatter: (p: any) => `<b>${nm[p.value[0]]} and ${nm[p.value[1]]}</b><br>Correlation ${num(p.value[2], 2)}` }, xAxis: axis({ type: "category", data: nm }), yAxis: axis({ type: "category", inverse: true, data: nm, axisLabel: { color: css("--ink") } }), series: [{ type: "heatmap", data: cells, label: { show: nm.length <= 12, formatter: (p: any) => (p.value[0] === p.value[1] ? "" : num(p.value[2], 1)), color: css("--ink"), fontSize: 11 }, itemStyle: { borderColor: css("--surface"), borderWidth: 2, borderRadius: 4 } }] }));
    }
    const sec = new Map<string, number>();
    have.forEach((x, i) => sec.set(by.get(x.s)!.sec, (sec.get(by.get(x.s)!.sec) ?? 0) + val[i]));
    if (book.cash > 0) sec.set("Cash", book.cash);
    const se = [...sec].sort((x, y) => y[1] - x[1]), al = card("Where the money is", have.length > 1 ? 6 : 12, { height: Math.max(200, 30 + se.length * 30), info: "Share of the whole portfolio in each sector." });
    g.append(al.el);
    plot(al.body, () => ({ grid: { left: 130, right: 48, top: 4, bottom: 4 }, tooltip: { ...tipStyle(), formatter: (p: any) => `<b>${p.name}</b><br>Rs ${short(se[p.dataIndex][1])}` }, xAxis: valueAxis({ show: false }), yAxis: axis({ type: "category", inverse: true, data: se.map((x) => x[0]), axisLabel: { color: css("--ink") } }), series: [{ type: "bar", barMaxWidth: 16, data: se.map((x) => x[1] / total), itemStyle: { color: a, borderRadius: [0, 4, 4, 0] }, label: { show: true, position: "right", color: css("--ink"), formatter: (p: any) => pct(p.value, 0, false) } }] }));
  }

  // ---- watchlist
  const wl = card("Watchlist", 12, { note: "kept only in this browser" });
  g.append(wl.el);
  const ws = book.watch.map((s) => by.get(s)).filter((r): r is Row => !!r);
  wl.body.className = "scroll";
  if (ws.length) wl.body.append(h("table", {}, h("thead", {}, h("tr", {}, ["Share", "60 days", "Price", "Day", ...st.ranges.slice(0, 5), "RSI", "From yearly high", "Trend", ""].map((x) => h("th", {}, x)))), h("tbody", {}, ws.map((r) => { const s = h("td", {}); s.innerHTML = spark(r.spark); const t = r.tf[state.tf]; return h("tr", {}, h("td", {}, link(r.s), h("span", { class: "dim" }, `  ${r.n ?? ""}`)), s, h("td", {}, price(r.p)), h("td", { class: dir(r.chg) }, r.traded ? pct(r.chg) : day(r.last, false)), r.ret.slice(0, 5).map((x, i) => { const c = heat(x, [0.05, 0.1, 0.2, 0.3, 0.4][i]); return h("td", {}, h("span", { class: "heat", style: `background:${c};color:${ok(x) ? inkOn(c) : "inherit"}` }, pct(x))); }), h("td", {}, num(t.rsi)), h("td", {}, pct(ok(t.hi) ? t.hi - 1 : null, 0)), h("td", {}, agreement(r)), h("td", {}, h("button", { class: "x", type: "button", "aria-label": `Stop watching ${r.s}`, onclick: () => { book.watch = book.watch.filter((x) => x !== r.s); save(); } }, "×"))); }))));
  const add = h("input", { class: "field", list: "syms", placeholder: "Share to watch", "aria-label": "Share to watch", style: "max-width:180px" }) as HTMLInputElement;
  wl.el.append(h("form", { style: "display:flex;gap:8px;margin-top:10px", onsubmit: (e: Event) => { e.preventDefault(); const s = add.value.trim().toUpperCase(); if (by.has(s) && !book.watch.includes(s)) { book.watch.push(s); save(); } } }, add, h("button", { class: "btn", type: "submit" }, "Watch")));
}
