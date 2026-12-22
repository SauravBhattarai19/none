import { card, dir, empty, h, link, num, ok, pct, price, state, TF_NAME } from "../core";
import { load, type Row } from "../data";
import { accumulation, brokerFlow, levelStats, mainChart, relative, shareHead, stat, theoryList } from "../shared";

export async function trader(root: HTMLElement) {
  const [st, th, m, names] = await Promise.all([load.stocks(), load.theories(), load.market(), load.brokers()]);
  const r = st.rows.find((x) => x.s === state.sym) ?? st.rows[0], sh = await load.share(r.s), t = r.tf[state.tf], fired = { id: null as string | null };
  const g = h("div", { class: "grid" });
  root.append(g);
  g.append(shareHead(r, [...levelStats(sh, r), stat("RSI", num(t.rsi)), stat("Volume", ok(t.vr) ? `${num(t.vr, 1)}x normal` : "\u2013"), stat("Strength rank", ok(t.rs) ? `${num(100 * t.rs)} of 100` : "\u2013", "How the share's 12-month return, weighted to recent months, ranks among all shares.")]));
  const c = mainChart(sh, th, 9, 610, ["avg", "bands", "levels", "profile", "patterns", "rsi", "macd"], "nd-sw-trader", fired);
  g.append(c.el, theoryList(r, st.theories, th, 3, 648, fired, c.draw));
  g.append(brokerFlow(sh, names, 4, 250), accumulation(sh, 4, 250), relative(sh, m, 4, 228));

  const liq = st.rows.filter((x) => x.liq);
  const list = (title: string, info: string, rows: Row[], cols: [string, (x: Row) => string, ((x: Row) => string)?][]) => {
    const k = card(title, 4, { info, note: `${TF_NAME[state.tf]} bars` });
    if (!rows.length) k.body.append(empty("None on the latest finished bar."));
    else k.body.append(h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Share"), cols.map((q) => h("th", {}, q[0])))), h("tbody", {}, rows.slice(0, 8).map((x) => h("tr", {}, h("td", {}, link(x.s)), cols.map((q) => h("td", { class: q[2]?.(x) }, q[1](x))))))));
    g.append(k.el);
  };
  const T = (x: Row) => x.tf[state.tf], brk = ["turtle", "volbreak", "squeeze", "trendline", "flag", "inv_hs", "weinstein"].map((x) => st.theories.indexOf(x));
  list("Fresh breakouts", "Shares where a breakout rule fired on the last finished bar. See the Signals page for how each rule has done.", liq.filter((x) => T(x).new.some((i) => brk.includes(i))).sort((a, b) => (T(b).vr ?? 0) - (T(a).vr ?? 0)),
    [["Rule", (x) => { const q = T(x).new.filter((i) => brk.includes(i)); return th.defs[st.theories[q[0]]].name + (q.length > 1 ? ` +${q.length - 1}` : ""); }], ["Volume", (x) => `${num(T(x).vr, 1)}x`]]);
  list("Volume spikes", "Shares trading at least twice their normal volume.", liq.filter((x) => (T(x).vr ?? 0) >= 2).sort((a, b) => T(b).vr! - T(a).vr!), [["Volume", (x) => `${num(T(x).vr, 1)}x`], ["Price", (x) => price(x.p)], ["Day", (x) => pct(x.chg), (x) => dir(x.chg)]]);
  list("Broker accumulation", "Shares where the top net-buying brokers absorb the most relative to the top sellers.", liq.filter((x) => (T(x).acc ?? 0) > 0).sort((a, b) => T(b).acc! - T(a).acc!), [["Balance", (x) => pct(T(x).acc, 0)], ["1M", (x) => pct(x.ret[1]), (x) => dir(x.ret[1])]]);
}
