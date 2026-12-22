import { h, num, ok, pct, short, state, store } from "../core";
import { load } from "../data";
import { brokerFlow, dividends, fairValue, levelStats, mainChart, radar, returnsBars, sectorMetrics, shareHead, stat, theoryList } from "../shared";

export async function stock(root: HTMLElement, sym?: string) {
  if (sym) { state.sym = sym; store.set("nd-sym", sym); }
  const st = await load.stocks(), r = st.rows.find((x) => x.s === state.sym);
  if (!r) { root.append(h("div", { class: "empty" }, `No traded share called ${state.sym}. Use the search box to find one.`)); return; }
  const [sh, th, m, names] = await Promise.all([load.share(r.s), load.theories(), load.market(), load.brokers()]);
  const fired = { id: null as string | null }, g = h("div", { class: "grid" });
  root.append(g);
  g.append(shareHead(r, [...levelStats(sh, r), stat("P/E", num(r.pe, 1), ok(r.sector_pe) ? `Sector middle ${num(r.sector_pe, 1)}` : undefined), stat("P/B", num(r.pb, 2)), stat("Dividend yield", pct(r.cash_yield != null ? r.cash_yield / 100 : null, 1, false)), stat("Market value", "Rs " + short(r.mcap))]));
  const c = mainChart(sh, th, 8, 440, ["avg", "levels", "patterns", "rsi"], "nd-sw-stock", fired);
  g.append(c.el, theoryList(r, st.theories, th, 4, 478, fired, c.draw));
  g.append(fairValue(r, 4, 200), radar(r, 4, 250), brokerFlow(sh, names, 4, 250));
  g.append(returnsBars(r, m, st.ranges, 4, 220), sectorMetrics(sh, r, 4), dividends(sh, 4, 210));
}
