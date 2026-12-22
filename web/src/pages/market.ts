import { axis, averages, candles, css, dateAxis, fade, heat, inkOn, key, legend, line, lineTip, onLeave, plot, room, tipStyle, valueAxis } from "../charts";
import { card, day, dir, empty, esc, h, link, num, ok, pct, price, type Range, RANGES, rangeStart, short, state, TF_NAME } from "../core";
import { load, type Row } from "../data";

const REGIME = { bull: "Bull market", sideways: "Sideways market", bear: "Bear market" };

export async function market(root: HTMLElement) {
  const [m, st, th, md] = await Promise.all([load.market(), load.stocks(), load.theories(), load.models()]);
  const ri = RANGES.indexOf(state.range as Range), ix = m.index[state.tf], last = ix.t.length - 1;
  const grid = h("div", { class: "grid" });
  root.append(grid);

  // ---- index
  const lab = m.regime.label, r20 = m.regime.after20[lab];
  const top = card("NEPSE index", 8, { height: 400, right: [
    h("span", { class: `pill ${lab}`, tip: `<b>${REGIME[lab]}</b> since ${day(m.regime.since)}<br>In past ${lab} spells the index was higher 20 sessions later ${pct(r20.up, 0, false)} of the time.<br>${md.regime.beats.average ? "Switching in and out on it beat holding NEPSE in both halves of the test." : "Description only: switching in and out on it did not reliably beat holding NEPSE."}` }, h("i", { class: "k" }), REGIME[lab]),
  ], info: "Candles of the NEPSE index with its short and long averages. The strip along the bottom shows the market state: green bull, amber sideways, red bear." });
  top.el.insertBefore(h("div", { class: "stats", style: "align-items:flex-end;margin-bottom:8px" },
    h("div", { class: "hero" }, num(ix.c[last], 2)), h("div", { class: `delta ${dir(m.chg)}` }, `${m.chg > 0 ? "▲" : m.chg < 0 ? "▼" : "■"} ${pct(m.chg, 2)} on the day`),
    h("div", { class: `delta ${dir(m.index_ret[state.range])}` }, `${pct(m.index_ret[state.range])} over ${state.range === "All" ? "all years" : state.range}`)), top.body);
  grid.append(top.el);
  candles(top.body, ix, { range: state.range, averages: averages(ix, th.params[state.tf]), ribbon: m.regime.history, volumeName: "Turnover Rs", compact: true });

  // ---- strength gauge
  const g = card("Market strength", 4, { info: "The average of four plain readings, each 0 to 100. It describes the market now; it is not a forecast." });
  const dial = h("div", { style: "height:176px" });
  g.body.append(dial, h("div", { style: "display:grid;gap:9px;margin-top:2px" }, Object.entries(m.gauge.parts).map(([k, v]) =>
    h("div", {}, h("div", { style: "display:flex;justify-content:space-between;font-size:12.5px;margin-bottom:3px" }, h("span", { class: "dim" }, k), h("b", { class: "num" }, num(v))), h("div", { class: "meter" }, h("i", { style: `width:${v}%` }))))));
  const all = m.adv + m.dec + m.same || 1;
  g.body.append(h("div", { style: "margin-top:13px", tip: `${m.adv} shares rose, ${m.dec} fell, ${m.same} did not change` },
    h("div", { style: "display:flex;gap:2px;height:12px" }, ([[m.adv, "--up"], [m.same, "--flat"], [m.dec, "--down"]] as [number, string][]).filter((x) => x[0]).map(([n, c]) => h("i", { style: `flex:${n / all};background:var(${c});border-radius:3px` }))),
    h("div", { style: "display:flex;justify-content:space-between;font-size:12.5px;margin-top:4px" }, h("span", {}, `${m.adv} up`), h("span", { class: "dim" }, `${m.same} same`), h("span", {}, `${m.dec} down`))));
  grid.append(g.el);
  const word = m.gauge.value >= 60 ? "Strong" : m.gauge.value >= 40 ? "Mixed" : "Weak";
  plot(dial, () => ({ series: [{ type: "gauge", startAngle: 200, endAngle: -20, min: 0, max: 100, radius: "118%", center: ["50%", "72%"], splitNumber: 4, progress: { show: false },
    axisLine: { lineStyle: { width: 14, color: [[0.4, css("--down")], [0.6, css("--warn")], [1, css("--up")]] } }, pointer: { length: "62%", width: 5, itemStyle: { color: css("--ink") } }, anchor: { show: true, size: 11, itemStyle: { color: css("--ink") } },
    axisTick: { show: false }, splitLine: { show: false }, axisLabel: { show: false }, title: { show: false },
    detail: { offsetCenter: [0, "34%"], formatter: () => `{a|${num(m.gauge.value)}} {b|${word}}`, rich: { a: { fontSize: 25, fontWeight: 680, color: css("--ink") }, b: { fontSize: 14, color: css("--ink2") } } }, data: [{ value: m.gauge.value }] }] }));

  // ---- heatmap
  const full = [0.05, 0.1, 0.2, 0.3, 0.4, 0.8, 1, 2][ri];
  const map = card("Heatmap", 8, { height: 430, note: `size: turnover, colour: ${state.range} return`, info: "Every actively traded share, grouped by sector. Bigger tiles trade more. Click a tile to open the share.", right: scale(full) });
  grid.append(map.el);
  const groups = new Map<string, Row[]>();
  for (const r of st.rows) if (ok(r.t20) && r.t20 > 0) (groups.get(r.sec) ?? groups.set(r.sec, []).get(r.sec)!).push(r);
  treemap(map.body, [...groups].map(([name, rows]) => ({ name, rows })), (r) => r.t20 as number, (r) => r.ret[ri], full);

  // ---- movers
  const mv = card("Biggest moves", 4, { height: 430, note: `${state.range}, liquid shares`, info: "The eight largest rises and falls among shares that trade enough to buy and sell." });
  grid.append(mv.el);
  const s = st.rows.filter((r) => r.liq && ok(r.ret[ri])).sort((a, b) => (b.ret[ri] as number) - (a.ret[ri] as number));
  const pickd = s.length > 16 ? [...s.slice(0, 8), ...s.slice(-8)] : s;
  if (pickd.length) plot(mv.body, () => ({ grid: { left: 74, right: 4, top: 4, bottom: 4 }, tooltip: { ...tipStyle(), formatter: (p: any) => `<b>${p.name}</b> ${esc(pickd[p.dataIndex].n)}<br>${pct(p.value)} to Rs ${price(pickd[p.dataIndex].p)}` },
    xAxis: valueAxis({ show: false, ...room(pickd.map((r) => r.ret[ri]), (s[0].ret[ri] as number) >= 10 ? 0.3 : 0.2) }), yAxis: axis({ type: "category", inverse: true, data: pickd.map((r) => r.s), axisLabel: { color: css("--ink"), fontWeight: 600, fontSize: 12 } }),
    series: [{ type: "bar", barMaxWidth: 15, data: pickd.map((r) => ({ value: r.ret[ri], itemStyle: { color: css((r.ret[ri] as number) >= 0 ? "--up" : "--down"), borderRadius: (r.ret[ri] as number) >= 0 ? [0, 4, 4, 0] : [4, 0, 0, 4] }, label: { position: (r.ret[ri] as number) >= 0 ? "right" : "left" } })), label: { show: true, color: css("--ink"), fontSize: 11, formatter: (p: any) => pct(p.value, Math.abs(p.value) >= 10 ? 0 : 1) } }] }), { click: (p) => { location.hash = `#/stock/${p.name}`; } });

  // ---- sector rotation
  const R = m.rrg[state.tf], names = Object.keys(R);
  const rr = card("Sector rotation", 6, { height: 420, note: `${TF_NAME[state.tf]}, against NEPSE`, info: "Right: stronger than NEPSE. Up: getting stronger. Sectors usually travel clockwise: improving, leading, weakening, lagging. The tail shows where each sector came from." });
  grid.append(rr.el);
  if (!names.length) rr.body.append(empty("Not enough history for this timeframe."));
  else {
    const pts = names.flatMap((n) => R[n]), ex = Math.max(1, ...pts.map((p) => Math.abs(p[0] - 100))) * 1.18, ey = Math.max(0.6, ...pts.map((p) => Math.abs(p[1] - 100))) * 1.18;
    const quad = (x: number, y: number) => (x >= 100 ? (y >= 100 ? "Leading" : "Weakening") : y >= 100 ? "Improving" : "Lagging");
    const Q: Record<string, string> = { Leading: "--up", Weakening: "--s4", Lagging: "--down", Improving: "--s1" };
    const area = (n: string, x0: number, x1: number, y0: number, y1: number, pos: string) => [{ name: n, coord: [x0, y0], itemStyle: { color: fade(css(Q[n]), 0.07) }, label: { show: true, position: pos, color: css("--ink2"), fontSize: 12, fontWeight: 600 } }, { coord: [x1, y1] }];
    const x0 = 100 - ex, x1 = 100 + ex, y0 = 100 - ey, y1 = 100 + ey;
    plot(rr.body, () => ({ grid: { left: 6, right: 6, top: 6, bottom: 6 }, tooltip: { ...tipStyle(), formatter: (p: any) => (p.seriesName ? `<b>${esc(p.seriesName)}</b><br>${quad(R[p.seriesName].at(-1)![0], R[p.seriesName].at(-1)![1])}` : "") },
      xAxis: valueAxis({ min: x0, max: x1, show: false }), yAxis: valueAxis({ min: y0, max: y1, show: false }),
      series: [{ type: "scatter", data: [], silent: true, markArea: { silent: true, data: [area("Leading", 100, x1, 100, y1, "insideTopRight"), area("Weakening", 100, x1, y0, 100, "insideBottomRight"), area("Lagging", x0, 100, y0, 100, "insideBottomLeft"), area("Improving", x0, 100, 100, y1, "insideTopLeft")] } },
        ...names.map((n) => { const [a, b] = R[n].at(-1)!, c = css(Q[quad(a, b)]), k = R[n].length - 1; return { name: n, type: "line", smooth: 0.35, data: R[n].map((p, i) => ({ value: p, symbolSize: i === k ? 12 : 3, label: i === k ? { show: true, formatter: n, position: a > x1 - 0.36 * ex ? "left" : "right", color: css("--ink"), fontSize: 11.5, fontWeight: 600, distance: 7 } : { show: false } })), symbol: "circle", showSymbol: true, lineStyle: { width: 2, color: fade(c, 0.5) }, itemStyle: { color: c, borderColor: css("--surface"), borderWidth: 1.5 }, labelLayout: { hideOverlap: false, moveOverlap: "shiftY" }, emphasis: { focus: "series" } }; })] }));
  }

  // ---- monthly sector heatmap
  const mo = card("Sector returns by month", 6, { height: 420, info: "Return of NEPSE and each sector index in each calendar month. The last column is the current month so far." });
  grid.append(mo.el);
  const rows = Object.keys(m.months.rows), cells = rows.flatMap((r, y) => m.months.rows[r].map((v, x) => ({ value: [x, y, v ?? "-"], itemStyle: { color: heat(v, 0.15) } })));
  const mname = (x: string) => new Date(x + "-15").toLocaleDateString("en-GB", { month: "short", year: "2-digit" });
  plot(mo.body, () => ({ grid: { left: 124, right: 4, top: 4, bottom: 24 }, tooltip: { ...tipStyle(), formatter: (p: any) => `<b>${esc(rows[p.value[1]])}</b>, ${mname(m.months.m[p.value[0]])}<br>${pct(typeof p.value[2] === "number" ? p.value[2] : null)}` },
    xAxis: axis({ type: "category", data: m.months.m.map(mname) }), yAxis: axis({ type: "category", inverse: true, data: rows, axisLabel: { color: css("--ink"), fontSize: 11.5, interval: 0 } }),
    series: [{ type: "heatmap", data: cells, itemStyle: { borderColor: css("--surface"), borderWidth: 1.5, borderRadius: 3 } }] }));

  // ---- breadth
  const B = m.breadth[state.tf], tail = <T,>(a: T[]) => { const from = rangeStart(B.t.at(-1)!, state.range), n = Math.max(20, B.t.filter((t) => t >= from).length); return a.slice(-n); };
  const c1 = css("--s1"), c2 = css("--s2");
  const br = card("Shares above their average", 4, { height: 230, info: `Share of liquid companies trading above their ${B.names[0]}- and ${B.names[1]}-bar averages. Above half means most shares are rising, not just a few big ones.` });
  br.el.insertBefore(legend([[c1, `${B.names[0]}-bar`], [c2, `${B.names[1]}-bar`]]), br.body);
  grid.append(br.el);
  plot(br.body, () => ({ grid: { left: 36, right: 8, top: 8, bottom: 22 }, tooltip: lineTip((v) => pct(v, 0, false)), xAxis: dateAxis(tail(B.t)), yAxis: valueAxis({ min: 0, max: 1, interval: 0.25, axisLabel: { formatter: (v: number) => `${v * 100}%` } }),
    series: [line(`${B.names[0]}-bar`, tail(B.fast), c1), line(`${B.names[1]}-bar`, tail(B.slow), c2)] }));
  const hl = card("New yearly highs and lows", 4, { height: 230, info: "Number of shares closing at a one-year high (up) or a one-year low (down) in each bar." });
  hl.el.insertBefore(legend([[css("--up"), "Highs"], [css("--down"), "Lows"]]), hl.body);
  grid.append(hl.el);
  plot(hl.body, () => ({ grid: { left: 36, right: 8, top: 8, bottom: 22 }, tooltip: lineTip((v) => num(Math.abs(v ?? 0))), xAxis: dateAxis(tail(B.t), { boundaryGap: true }), yAxis: valueAxis({ axisLabel: { formatter: (v: number) => String(Math.abs(v)) } }),
    series: [{ name: "Highs", type: "bar", stack: "a", barMaxWidth: 12, data: tail(B.hi), itemStyle: { color: css("--up") } }, { name: "Lows", type: "bar", stack: "a", barMaxWidth: 12, data: tail(B.lo).map((x) => -x), itemStyle: { color: css("--down") } }] }));

  // ---- expected range
  const steps = Object.keys(m.fan).map(Number).sort((a, b) => a - b), close = m.index.D.c.at(-1)!, hist = m.index.D.c.slice(-30), ft = m.index.D.t.slice(-30);
  const fan = card("Likely range ahead", 4, { height: 230, note: `8 in 10 chance`, info: `Where NEPSE should close with an 80% chance, from today's volatility and past moves. In testing the index landed inside ${steps.map((k) => `${pct(m.fan[k].coverage, 0, false)} of the time (${k} session${k > 1 ? "s" : ""})`).join(", ")}. It says nothing about direction.` });
  const f21 = m.fan[steps.at(-1)!];
  fan.el.insertBefore(h("div", { class: "note", style: "margin-bottom:4px" }, `In ${steps.at(-1)} sessions: ${num(close * (1 + f21.low))} to ${num(close * (1 + f21.high))}`), fan.body);
  grid.append(fan.el);
  const N = steps.at(-1)!, at = (k: number, side: "low" | "high") => { if (k === 0) return close; const j = steps.findIndex((x) => x >= k), b = steps[j], a = j ? steps[j - 1] : 0, va = a ? m.fan[a][side] : 0, vb = m.fan[b][side]; const q = (Math.sqrt(k) - Math.sqrt(a)) / (Math.sqrt(b) - Math.sqrt(a)); return close * (1 + va + (vb - va) * q); };
  const xs = [...ft.map((t) => day(t, false)), ...Array.from({ length: N }, (_, i) => `+${i + 1}`)], pad = Array(hist.length - 1).fill(null);
  const lo = [...pad, ...Array.from({ length: N + 1 }, (_, k) => at(k, "low"))], hi = [...pad, ...Array.from({ length: N + 1 }, (_, k) => at(k, "high"))];
  plot(fan.body, () => ({ grid: { left: 44, right: 8, top: 8, bottom: 22 }, tooltip: { ...tipStyle(), trigger: "axis", formatter: (ps: any[]) => { const i = ps[0].dataIndex; return i < hist.length ? `<b>${day(ft[i])}</b>${key(css("--ink"), "NEPSE", num(hist[i], 0))}` : `<b>${xs[i]} sessions</b>${key(c1, "Range", `${num(lo[i])} to ${num(hi[i])}`)}`; } },
    xAxis: axis({ type: "category", data: xs, boundaryGap: false, axisLine: { show: true, lineStyle: { color: css("--line2") } } }), yAxis: valueAxis({ scale: true, splitNumber: 4, axisLabel: { formatter: (v: number) => num(v) } }),
    series: [{ type: "line", stack: "f", data: lo, showSymbol: false, lineStyle: { width: 0 }, silent: true }, { type: "line", stack: "f", data: hi.map((x, i) => (x == null ? null : x - lo[i])), showSymbol: false, lineStyle: { width: 0 }, areaStyle: { color: fade(c1, 0.26) }, silent: true }, line("NEPSE", [...hist, ...Array(N).fill(null)], css("--ink"))] }));

  // ---- turnover and what is unusually busy today
  const tv = card("Turnover", 8, { height: 200, note: "Rs a day, one year", info: "Money traded each day with its 20-day average. Rising prices on rising turnover are healthier than rising prices on thin trade." });
  grid.append(tv.el);
  const v = m.turnover.v, avg = v.map((_, i) => (i < 19 ? null : v.slice(i - 19, i + 1).reduce((a: number, x) => a + (x ?? 0), 0) / 20));
  plot(tv.body, () => ({ grid: { left: 62, right: 8, top: 8, bottom: 22 }, tooltip: lineTip((x) => "Rs " + short(x)), xAxis: dateAxis(m.turnover.t, { boundaryGap: true }), yAxis: valueAxis({ splitNumber: 3, axisLabel: { formatter: (x: number) => (x ? short(x).replace(".00", "") : "0") } }),
    series: [{ name: "Turnover", type: "bar", data: v, barMaxWidth: 10, itemStyle: { color: fade(c1, 0.55), borderRadius: [2, 2, 0, 0] } }, line("20-day average", avg, c2)] }));
  const busy = card("Unusual volume", 4, { note: "last bar against normal", info: "Liquid shares whose latest bar traded far more than their own average volume. Heavy volume often comes before or with news." });
  grid.append(busy.el);
  const hot = st.rows.filter((r) => r.liq && ok(r.tf[state.tf].vr)).sort((a, b) => b.tf[state.tf].vr! - a.tf[state.tf].vr!).slice(0, 6);
  busy.body.append(h("table", {}, h("tbody", {}, hot.map((r) => h("tr", {}, h("td", {}, link(r.s)), h("td", {}, `${num(r.tf[state.tf].vr, 1)}x normal`), h("td", { class: dir(r.chg) }, pct(r.chg)))))));
}

type Box = { x: number; y: number; w: number; h: number };
/** Squarified layout (Bruls, Huizing & van Wijk): tiles in rows along the shorter side, as square as possible. */
function squarify(v: number[], b: Box): Box[] {
  const out: Box[] = [], total = v.reduce((a, c) => a + c, 0) || 1, k = (b.w * b.h) / total, a = v.map((x) => x * k);
  let { x, y, w, h: ht } = b, i = 0;
  while (i < a.length) {
    const side = Math.max(1e-6, Math.min(w, ht));
    let sum = 0, j = i, worst = Infinity;
    while (j < a.length) {
      const s = sum + a[j], hi = a[i], lo = a[j], r = Math.max((side * side * hi) / (s * s), (s * s) / (side * side * lo));
      if (r > worst) break;
      worst = r; sum = s; j++;
    }
    const t = sum / side;
    let at = 0;
    for (; i < j; i++) { const len = a[i] / t; out.push(w >= ht ? { x, y: y + at, w: t, h: len } : { x: x + at, y, w: len, h: t }); at += len; }
    if (w >= ht) { x += t; w -= t; } else { y += t; ht -= t; }
  }
  return out;
}
function treemap(el: HTMLElement, groups: { name: string; rows: Row[] }[], size: (r: Row) => number, val: (r: Row) => number | null, full: number) {
  el.style.position = "relative";
  const g = groups.map((q) => ({ ...q, sum: q.rows.reduce((a, r) => a + size(r), 0), rows: [...q.rows].sort((a, b) => size(b) - size(a)) })).sort((a, b) => b.sum - a.sum);
  const at = (b: Box, gap: number) => `left:${b.x}px;top:${b.y}px;width:${Math.max(0, b.w - gap)}px;height:${Math.max(0, b.h - gap)}px`;
  const draw = () => {
    const W = el.clientWidth, H = el.clientHeight;
    if (!W || !H) return;
    const kids: HTMLElement[] = [];
    squarify(g.map((q) => q.sum), { x: 0, y: 0, w: W, h: H }).forEach((b, i) => {
      const q = g[i], head = b.h > 46 && b.w > 34 ? 18 : 0;
      if (head) kids.push(h("div", { class: "sector", style: `left:${b.x}px;top:${b.y}px;width:${b.w - 5}px` }, q.name));
      squarify(q.rows.map(size), { x: b.x, y: b.y + head, w: b.w - 4, h: Math.max(2, b.h - head - 4) }).forEach((t, j) => {
        const r = q.rows[j], v = val(r), c = heat(v, full), two = t.h > 34 && t.w > 48 && t.w > 8 * r.s.length + 6, one = t.h > 16 && t.w > 8 * r.s.length + 4;
        kids.push(h("a", { class: "tile", href: `#/stock/${r.s}`, tabindex: one ? "0" : "-1", "aria-label": `${r.s} ${pct(v)}`, style: `${at(t, 1.5)};background:${c};color:${ok(v) ? inkOn(c) : "var(--ink2)"}`, tip: `<b>${r.s}</b> ${esc(r.n ?? "")}<br>${state.range} return ${pct(v)}<br>Rs ${short(size(r))} traded a day` }, one ? h("b", {}, r.s) : null, two ? h("span", {}, pct(v)) : null));
      });
    });
    el.replaceChildren(...kids);
  };
  const ro = new ResizeObserver(draw);
  ro.observe(el);
  onLeave(() => ro.disconnect());
}
function scale(full: number) {
  const g = [-1, -0.5, 0, 0.5, 1].map((k) => heat(k * full, full));
  return h("span", { class: "note", style: "display:flex;gap:6px;align-items:center" }, `\u2212${full * 100}%`, h("i", { style: `width:90px;height:8px;border-radius:4px;background:linear-gradient(90deg,${g.join(",")})` }), `+${full * 100}%`);
}
