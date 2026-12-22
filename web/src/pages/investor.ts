import { css, fade, key, plot, tipStyle, valueAxis } from "../charts";
import { card, dir, empty, esc, h, link, num, ok, pct, price, state } from "../core";
import { load, type Num, type Row } from "../data";
import { dividends, fairValue, radar, sectorMetrics, shareHead, stat } from "../shared";

export async function investor(root: HTMLElement) {
  const st = await load.stocks(), r = st.rows.find((x) => x.s === state.sym) ?? st.rows[0], sh = await load.share(r.s);
  const g = h("div", { class: "grid" });
  root.append(g);
  g.append(shareHead(r, [stat("EPS", num(r.eps, 1), "Earnings per share, annualised, from the latest quarter."), stat("P/E", num(r.pe, 1), ok(r.sector_pe) ? `Sector middle ${num(r.sector_pe, 1)}` : undefined), stat("Book value", num(r.bvps, 0)), stat("P/B", num(r.pb, 2), ok(r.sector_pb) ? `Sector middle ${num(r.sector_pb, 2)}` : undefined), stat("ROE", ok(r.roe) ? num(r.roe, 1) + "%" : "\u2013"), stat("Dividend yield", pct(ok(r.cash_yield) ? r.cash_yield / 100 : null, 1, false), "Cash dividends of the last year against today's price.")]));
  g.append(fairValue(r, 4, 230), radar(r, 4, 280), sectorMetrics(sh, r, 4));

  // ---- profitability against price, whole sector
  const peers = st.rows.filter((x) => x.sec === r.sec), pts = peers.filter((x) => ok(x.roe) && ok(x.pb) && x.pb > 0 && x.pb < 40 && Math.abs(x.roe) < 80);
  const sc = card("Price against profitability", 7, { height: 330, note: r.sec, info: "Each dot is a company in this sector. Low and to the right is what a value investor looks for: more profit on its capital for a lower price." });
  if (pts.length < 3) sc.body.append(empty("Too few companies in this sector have reports."));
  else plot(sc.body, () => ({ grid: { left: 46, right: 20, top: 14, bottom: 40 }, tooltip: { ...tipStyle(), formatter: (p: any) => { const x = pts[p.data.i]; return `<b>${x.s}</b> ${esc(x.n)}${key(css("--s1"), "Return on equity", num(x.roe, 1) + "%")}${key(css("--s1"), "P/B", num(x.pb, 2))}`; } },
    xAxis: valueAxis({ name: "Return on equity, %", nameLocation: "middle", nameGap: 26, nameTextStyle: { color: css("--ink2") }, scale: true }), yAxis: valueAxis({ name: "P/B", nameTextStyle: { color: css("--ink2"), align: "right" }, scale: true }),
    series: [{ type: "scatter", symbolSize: 10, data: pts.map((x, i) => ({ value: [x.roe, x.pb], i, symbolSize: x.s === r.s ? 17 : 10, itemStyle: { color: x.s === r.s ? css("--accent") : fade(css("--s1"), 0.6), borderColor: css("--surface"), borderWidth: 1.5 }, z: x.s === r.s ? 9 : 2, label: { show: x.s === r.s || pts.length <= 22, position: "top", formatter: x.s, color: css("--ink"), fontSize: 11, fontWeight: x.s === r.s ? 700 : 400 } })), labelLayout: { hideOverlap: true } }] }), { click: (p) => { state.sym = pts[p.data.i].s; dispatchEvent(new Event("nd-render")); } });
  g.append(sc.el, dividends(sh, 5, 300));

  // ---- peers
  const cols: [string, (x: Row) => Num, number, boolean | null, string][] = [["P/E", (x) => x.pe, 1, false, ""], ["P/B", (x) => x.pb, 2, false, ""], ["ROE", (x) => x.roe, 1, true, "%"], ["EPS", (x) => x.eps, 1, true, ""], ["Yield", (x) => x.cash_yield, 1, true, "%"], ["Quality", (x) => x.quality, 0, true, ""], ["1Y return", (x) => (ok(x.ret[4]) ? 100 * x.ret[4] : null), 0, true, "%"]];
  const near = [...peers].filter((x) => x.s !== r.s && ok(x.mcap)).sort((a, b) => Math.abs(Math.log(a.mcap! / (r.mcap ?? 1))) - Math.abs(Math.log(b.mcap! / (r.mcap ?? 1)))).slice(0, 9), rows = [r, ...near];
  const pt = card("Closest companies", 12, { note: `same sector, similar size`, info: "Shading in each column: darker is better within this group." });
  const rank = (c: (typeof cols)[number], x: Row) => { const v = rows.map(c[1]).filter(ok).sort((a, b) => a - b), y = c[1](x); if (!ok(y) || v.length < 3 || c[3] == null || (c[3] === false && y <= 0)) return 0; const k = v.indexOf(y) / (v.length - 1); return c[3] ? k : 1 - k; };
  pt.body.className = "scroll";
  pt.body.append(h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Share"), h("th", {}, "Price"), cols.map((c) => h("th", {}, c[0])))), h("tbody", {}, rows.map((x) => h("tr", { style: x.s === r.s ? "background:var(--accent-wash)" : undefined }, h("td", {}, link(x.s), h("span", { class: "dim" }, `  ${x.n ?? ""}`)), h("td", {}, price(x.p)), cols.map((c) => { const y = c[1](x); return h("td", { class: c[0] === "1Y return" ? dir(y) : "" }, h("span", { class: "heat", style: `background:${fade(css("--s1"), 0.36 * rank(c, x))}` }, ok(y) ? num(y, c[2]) + c[4] : "\u2013")); }))))));
  g.append(pt.el);
}
