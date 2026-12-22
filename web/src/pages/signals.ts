import { css, dateAxis, heat, inkOn, key, legend, line, lineTip, plot, axis, valueAxis, tipStyle, yearly } from "../charts";
import { badge, BADGE, card, day, empty, esc, h, link, num, ok, pct, price, state, TF_NAME, TF_SHORT, TFS } from "../core";
import { load, type BadgeName, type Row, type TF } from "../data";

export async function signals(root: HTMLElement) {
  const [st, th, sg, md, meta] = await Promise.all([load.stocks(), load.theories(), load.signals(), load.models(), load.meta()]);
  const ids = st.theories.filter((id) => TFS.some((t) => th.results[`${id}|${t}`])), g = h("div", { class: "grid" });
  root.append(g);
  const res = Object.values(th.results), count = (b: BadgeName) => res.filter((r) => r.badge === b).length, by = new Map(st.rows.map((r) => [r.s, r]));
  const bench = `${pct(th.bench.nepse.cagr)} a year for NEPSE and ${pct(th.bench.basket.cagr)} for the average liquid share`;

  // ---- today's signals: only from theories that passed
  const mine = sg.rows.filter((x) => x.tf === state.tf), top = card("Today's signals", 7, { note: `${TF_NAME[state.tf]}, bar of ${day(meta.closed[state.tf])}`, info: "A share appears here only when a theory with a Proven badge switched to hold on the last finished bar. Suggested stop: two average true ranges below the price." });
  g.append(top.el);
  const rows = (list: { s: string; id: string; tf: TF }[]) => h("table", {}, h("thead", {}, h("tr", {}, ["Share", "Theory", "Price", "Stop", "Won", "Average trade", "Usual hold"].map((x) => h("th", {}, x)))), h("tbody", {}, list.slice(0, 40).map(({ s, id, tf }) => { const r = by.get(s)!, x = th.results[`${id}|${tf}`], a = r.tf[tf].atr; return h("tr", {}, h("td", {}, link(s)), h("td", {}, h("span", { style: "display:inline-flex;gap:8px" }, th.defs[id].name, badge(x.badge, false))), h("td", {}, price(r.p)), h("td", {}, ok(a) ? price(r.p * Math.max(0, 1 - 2 * a)) : "\u2013"), h("td", {}, pct(x.trades.win, 0, false)), h("td", {}, pct(x.trades.avg)), h("td", {}, `${num(x.trades.days)} days`)); })));
  top.body.className = "scroll";
  top.body.style.maxHeight = "380px";
  const n = count("proven"), total = res.length;
  if (mine.length) top.body.append(rows(mine.map((x) => ({ s: x.s, id: x.theory, tf: x.tf }))));
  else top.body.append(h("div", { class: "empty", style: "flex:none" }, h("div", { style: "max-width:430px" }, h("div", { style: "font-size:19px;font-weight:660;color:var(--ink);margin-bottom:5px" }, n ? "No signal on this bar" : "No signals, on purpose"),
    n ? `${n} of ${total} tests are Proven, and none of them switched to hold on the last ${TF_NAME[state.tf]} bar.` : `None of ${total} theory and timeframe tests earned Proven, so nothing is presented as a signal.`)));
  // what the nearly-good theories just switched on, clearly apart from signals
  const watch = ids.flatMap((id) => (th.results[`${id}|${state.tf}`]?.badge === "weak" ? st.rows.filter((r) => r.liq && r.tf[state.tf].new.includes(st.theories.indexOf(id))).map((r) => ({ s: r.s, id, tf: state.tf })) : []));
  top.body.append(h("div", { style: "font-weight:620;font-size:12.5px;margin:14px 0 4px", tip: "Weak theories came out ahead overall, but not in both halves of the test or possibly by luck." }, "For study only: weak theories that just switched to hold"), watch.length ? rows(watch) : h("div", { class: "note" }, `None on this ${TF_NAME[state.tf]} bar.`));

  // ---- score of the tests
  const sc = card("How the theories did", 5, { info: `Every theory was tested the same way since ${day(th.bench.from)}: equal money in every share it picks (cash when it picks fewer than 10), bought the next day at the average price, after commission, fees, tax and slippage. Compared with ${bench}.` });
  g.append(sc.el);
  const col: Record<BadgeName, string> = { proven: "--up", weak: "--warn", failed: "--flat", short: "--line2" }, names: BadgeName[] = ["proven", "weak", "failed", "short"];
  sc.body.append(h("div", { style: "display:flex;gap:2px;height:28px" }, names.filter((b) => count(b)).map((b) => h("i", { style: `flex:${count(b)};background:var(${col[b]});border-radius:4px`, tip: `<b>${BADGE[b].name}: ${count(b)}</b><br>${BADGE[b].text}` }))),
    h("div", { style: "display:flex;gap:16px;flex-wrap:wrap;margin:9px 0 14px" }, names.map((b) => h("span", { style: "display:inline-flex;gap:6px;align-items:center" }, badge(b), h("b", { class: "num" }, String(count(b)))))));
  if (th.forward?.length) {
    const f = th.forward, S: [string, string, (x: (typeof f)[number]) => number | null][] = [["Weak or better", "--s1", (x) => { const a = x.proven.n + x.weak.n; return a ? ((x.proven.ret ?? 0) * x.proven.n + (x.weak.ret ?? 0) * x.weak.n) / a : null; }], ["Failed", "--s2", (x) => x.failed.ret], ["Average share", "--ink3", (x) => x.basket]];
    const box = h("div", { style: "height:190px" });
    sc.body.append(h("div", { style: "font-weight:620;font-size:12.5px;margin-bottom:3px", tip: "Each January the badges were awarded using only earlier years. The bars show what each group then earned in the following year." }, "Did past badges help the next year?"), legend(S.map(([a, c]) => [css(c), a])), box);
    plot(box, () => ({ grid: { left: 44, right: 4, top: 6, bottom: 22 }, tooltip: { ...tipStyle(), trigger: "axis", axisPointer: { type: "shadow", shadowStyle: { color: css("--accent-wash") } }, formatter: (p: any[]) => `<b>${p[0].name}</b>` + S.map(([a, c, v]) => key(css(c), a, pct(v(f[p[0].dataIndex])))).join("") }, xAxis: axis({ type: "category", data: f.map((x) => String(x.year)) }), yAxis: valueAxis({ splitNumber: 3, axisLabel: { formatter: (v: number) => pct(v, 0) } }),
      series: S.map(([a, c, v]) => ({ name: a, type: "bar", barMaxWidth: 11, barGap: "15%", data: f.map(v), itemStyle: { color: css(c), borderRadius: 3 } })) }));
  }

  // ---- every theory on every timeframe
  const mx = card("Every theory, every timeframe", 5, { note: "yearly return after costs", info: `Colour: ahead of (green) or behind (red) the average liquid share over the same years. Click a cell for its record.` });
  const det = h("div", { style: "display:contents" });
  g.append(mx.el, det);
  mx.body.className = "scroll";
  mx.body.style.maxHeight = "760px";
  const lead = (id: string, t: TF) => { const r = th.results[`${id}|${t}`]; return r && r.badge !== "short" && ok(r.cagr) && ok(r.basket) ? r.cagr - r.basket : -9; }, best = (id: string) => Math.max(...TFS.map((t) => lead(id, t)));
  const first = [...ids].sort((a, b) => best(b) - best(a))[0];
  let sel = `${first}|${[...TFS].sort((a, b) => lead(first, b) - lead(first, a))[0]}`;
  const cell = (id: string, t: TF) => {
    const k = `${id}|${t}`, r = th.results[k];
    if (!r) return h("td", {}, "\u2013");
    const c = r.badge === "short" ? css("--line") : heat((r.cagr ?? 0) - (r.basket ?? 0), 0.15);
    return h("td", { style: "padding:2px" }, h("button", { type: "button", "aria-label": `${th.defs[id].name} ${TF_NAME[t]}: ${BADGE[r.badge].name}`, "data-k": k, style: `border:0;border-radius:5px;width:100%;padding:5px 6px;background:${c};color:${r.badge === "short" ? "var(--ink2)" : inkOn(c)};font-weight:620;display:flex;justify-content:space-between;align-items:center;gap:6px`, onclick: () => { sel = k; show(); if (innerWidth < 1100) det.firstElementChild?.scrollIntoView({ behavior: "smooth" }); },
      tip: `<b>${esc(th.defs[id].name)}, ${TF_NAME[t]}</b><br>${BADGE[r.badge].name}<br>${pct(r.cagr)} a year, average share ${pct(r.basket)}, NEPSE ${pct(r.nepse)}<br>${r.trades.n} trades` }, r.badge === "short" ? "few" : pct(r.cagr, 0), mark(r.badge)));
  };
  const mark = (b: BadgeName) => { const e = badge(b, false); e.className = "badge"; e.style.color = "inherit"; e.style.setProperty("--surface", "rgba(0,0,0,.55)"); return e; };
  mx.body.append(h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Theory"), TFS.map((t) => h("th", { style: "text-align:center" }, TF_SHORT[t])))), h("tbody", {}, [...ids].sort((a, b) => best(b) - best(a)).map((id) => h("tr", {}, h("td", { style: "white-space:normal", tip: `${esc(th.defs[id].rule)}<br><span style="color:var(--ink2)">${esc(th.defs[id].source)}</span>` }, th.defs[id].name), TFS.map((t) => cell(id, t)))))));

  // ---- record of the chosen one
  const right = h("div", { class: "c7", style: "display:flex;flex-direction:column;gap:var(--gap);min-width:0" });
  det.append(right);
  function show() {
    mx.body.querySelectorAll<HTMLElement>("button[data-k]").forEach((b) => { b.style.outline = b.dataset.k === sel ? "2px solid var(--accent)" : ""; b.style.outlineOffset = "-2px"; });
    const [id, t] = sel.split("|") as [string, TF], r = th.results[sel] ?? th.results[`${id}|D`], d = th.defs[id], now = st.rows.filter((x) => x.liq && x.tf[t].on.includes(st.theories.indexOf(id))), fresh = now.filter((x) => x.tf[t].new.includes(st.theories.indexOf(id)));
    const a = css("--s1"), b = css("--s4"), c = css("--ink3");
    const rec = card(`${d.name}, ${TF_NAME[t]}`, 12, { right: badge(r.badge), note: d.source });
    rec.el.insertBefore(h("p", { class: "dim", style: "margin-bottom:9px" }, d.rule), rec.body);
    const S = (l: string, v: string, tp?: string) => h("div", { class: "stat", tip: tp }, h("small", {}, l), h("b", { class: "num" }, v));
    rec.body.append(h("div", { class: "stats", style: "margin-bottom:10px" }, S("A year, after costs", pct(r.cagr)), S("Average share", pct(r.basket)), S("NEPSE", pct(r.nepse)), S("Worst fall", pct(r.maxdd, 0)), S("Trades", num(r.trades.n)), S("Won", pct(r.trades.win, 0, false)), S("Average trade", pct(r.trades.avg), "After all costs."), S("Usual hold", `${num(r.trades.days)} days`), S("Time invested", pct(r.invested, 0, false))));
    const cv = h("div", { style: "height:270px" }), yr = h("div", { style: "height:170px" });
    rec.body.append(legend([[a, d.name], [b, "Average share"], [c, "NEPSE"]]), cv, h("div", { style: "font-weight:620;font-size:12.5px;margin:8px 0 2px" }, "Ahead of or behind the average share, by year"), yr);
    right.replaceChildren(rec.el);
    const C = th.curves, k0 = Math.max(0, C.t.findIndex((x) => String(x) >= (r.from ?? "").replaceAll("-", ""))), re = (n: string) => { const v = C.v[n]?.slice(k0) ?? [], f = v.find(ok) ?? 1; return v.map((x) => (ok(x) ? (100 * x) / f : null)); };
    const tt = C.t.slice(k0), L = [re("nepse"), re("basket"), re(sel)], top3 = Math.max(...L.flat().filter(ok));
    plot(cv, () => ({ grid: { left: 46, right: 10, top: 8, bottom: 22 }, tooltip: lineTip((v) => "Rs " + num(v)), xAxis: dateAxis(tt, yearly(tt)), yAxis: { ...valueAxis({ axisLabel: { formatter: (v: number) => num(v) } }), ...(top3 > 1200 ? { type: "log" } : { min: 0 }) }, series: [line("NEPSE", L[0], c), line("Average share", L[1], b), line(d.name, L[2], a)] }));
    const Y = Object.keys(r.years);
    const base = Y.map((y) => { const i = C.t.map((x, j) => [x, j]).filter(([x]) => String(x).startsWith(y)).map((x) => x[1]); if (!i.length) return null; const v = C.v.basket, p = v[Math.max(0, i[0] - 1)], q = v[i.at(-1)!]; return ok(p) && ok(q) ? q / p - 1 : null; });
    plot(yr, () => ({ grid: { left: 46, right: 10, top: 8, bottom: 22 }, tooltip: { ...tipStyle(), formatter: (p: any) => `<b>${p.name}</b>${key(a, d.name, pct(r.years[p.name]))}${key(b, "Average share", pct(base[p.dataIndex]))}` }, xAxis: axis({ type: "category", data: Y }), yAxis: valueAxis({ splitNumber: 3, axisLabel: { formatter: (v: number) => pct(v, 0) } }),
      series: [{ type: "bar", barMaxWidth: 22, data: Y.map((y, i) => { const v = ok(base[i]) ? r.years[y] - base[i]! : null; return { value: v, itemStyle: { color: css((v ?? 0) >= 0 ? "--up" : "--down"), borderRadius: (v ?? 0) >= 0 ? [4, 4, 0, 0] : [0, 0, 4, 4] } }; }) }] }));
    const w = card("Shares it holds now", 12, { note: `${now.length} liquid shares${fresh.length ? `, ${fresh.length} new on the last bar` : ""}`, info: r.badge === "proven" ? "Shares this theory says to hold." : `This theory is ${BADGE[r.badge].name.toLowerCase()}, so these are for study only, not signals.` });
    const sort = (x: Row[]) => [...x].sort((p, q) => (q.t20 ?? 0) - (p.t20 ?? 0));
    w.body.append(now.length ? h("div", { class: "chips" }, [...sort(fresh), ...sort(now.filter((x) => !fresh.includes(x)))].slice(0, 45).map((x) => h("a", { class: "pill", style: "text-decoration:none", href: `#/stock/${x.s}` }, fresh.includes(x) ? h("i", { class: "k", style: "background:var(--accent)" }) : null, x.s))) : empty("None right now."));
    right.append(w.el);
  }
  show();

  // ---- models against simple baselines
  const mm = card("Models tested against simple alternatives", 12, { info: "A model reaches the dashboard's signals only if it beat every simple alternative over the whole test and in both halves, using only information available at the time." });
  const R = md.ranker, W = md.weights, reg = md.regime, ov = th.overfit;
  const verdict = (pass: boolean, yes: string, no: string) => h("span", { class: `badge ${pass ? "proven" : "failed"}` }, pass ? `✓ ${yes}` : `✕ ${no}`);
  const tr = (n: string, what: string, a: string, b: string, v: HTMLElement) => h("tr", {}, h("td", { style: "white-space:normal;min-width:150px" }, h("b", {}, n), h("div", { class: "dim" }, what)), h("td", {}, a), h("td", {}, b), h("td", {}, v));
  mm.body.className = "scroll";
  const bestW = Object.entries(W.results).sort((a, b) => (b[1].sharpe ?? 0) - (a[1].sharpe ?? 0))[0];
  mm.body.append(h("table", {}, h("thead", {}, h("tr", {}, ["Model", "Result", "Simple alternative", "Verdict"].map((x) => h("th", {}, x)))), h("tbody", {},
    tr("Machine-learning ranking", "LightGBM picks the top fifth every week, retrained twice a year", `${pct(R.model.all.cagr)} a year`, `Average share ${pct(R.basket.all.cagr)}, momentum ${pct(R.momentum.all.cagr)}`, verdict(R.passes, "Used in signals", "Left out of signals")),
    tr("Market timing: 200-day average", "Hold NEPSE only when it is above its average", `${pct(reg.tests.average.all.cagr)} a year`, `Holding NEPSE ${pct(reg.tests.hold.all.cagr)}`, verdict(reg.beats.average, "Beat holding", "Did not beat holding")),
    tr("Market timing: jump model", "Statistical bull and bear states, refitted each quarter", `${pct(reg.tests.jump.all.cagr)} a year`, `Holding NEPSE ${pct(reg.tests.hold.all.cagr)}`, verdict(reg.beats.jump, "Beat holding", "Did not beat holding in both halves")),
    tr("Volatility forecast", `${md.volatility.model.toUpperCase()}, used for the likely range`, `Error ${num(md.volatility.qlike[md.volatility.model], 3)}`, `20-day average ${num(md.volatility.qlike.average, 3)}`, verdict(md.volatility.model !== "average", "Better, in use", "Simple average used")),
    tr("Portfolio weights", `Best of three risk methods: ${({ equal: "equal weights", inverse_vol: "inverse volatility", hrp: "hierarchical risk parity", min_cvar: "minimum tail loss" } as Record<string, string>)[bestW[0]] ?? bestW[0]}`, `Sharpe ${num(bestW[1].sharpe, 2)}`, `Equal weights ${num(W.results.equal.sharpe, 2)}`, verdict(W.better_risk.length > 0, "Slightly steadier", "No better than equal")),
    th.search ? tr("Tuned settings", "Each January, use the setting that had worked best so far", `Better in ${th.search.tuned_better} of ${th.search.of} tests`, "Textbook settings", verdict(th.search.tuned_better > 0.6 * th.search.of, "Tuning helped", "Textbook settings kept")) : null!,
    tr("Chance the best theory is luck", `${ov.tried} tests; probability that the best past pick falls below the middle later`, pct(ov.pbo, 0, false), "Below 10% wanted", verdict(ok(ov.pbo) && ov.pbo < 0.1, "Low", "Too high to trust the winner")))));
  g.append(mm.el);
}
