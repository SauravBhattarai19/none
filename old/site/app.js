// NEPSE Plan: the whole front end. Reads data/plan.json (built by
// scripts/build_site.py), data/market.json and data/s/<SYM>.json on demand.
// Views: #today #portfolio #stocks #stock/<SYM> #record #how (the Market page is market/)
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const LC = window.LightweightCharts;
  const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ESC[c]);
  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const fin = (x) => typeof x === "number" && isFinite(x);
  const fmt = (x, d = 1) => (fin(x) ? x.toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d }) : "–");
  const sgn = (x, d = 1, unit = "%") => (fin(x) ? `<span class="${x > 0 ? "pos" : x < 0 ? "neg" : ""}">${x > 0 ? "+" : x < 0 ? "−" : ""}${fmt(Math.abs(x), d)}${unit}</span>` : "–");
  const money = (x) => (fin(x) ? "Rs " + Math.round(x).toLocaleString("en-IN") : "–");
  const fdate = (d) => { if (!d) return "–"; const t = new Date(d + "T00:00:00"); return isNaN(t) ? d : t.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }); };
  const badge = (r) => `<span class="badge ${esc(r || "").replace(/\s/g, "")}">${esc(r || "Not rated")}</span>`;
  const scorebar = (s) => (fin(s) ? `<span class="scorebar"><i><b style="width:${s}%"></b></i><span>${Math.round(s)}</span></span>` : '<span class="hint">–</span>');
  const symLink = (s) => `<a href="#stock/${encodeURIComponent(s)}">${esc(s)}</a>`;
  const LEVEL = [
    { name: "Stay in cash", line: "Hold no shares. Keep your money in cash (savings or a short fixed deposit) until money flow turns up again." },
    { name: "Mostly cash", line: "Hold about 3 of 10 slots in shares (≈33%); keep the rest in cash." },
    { name: "Mostly invested", line: "Hold about 7 of 10 slots in shares (≈67%); keep the rest in cash." },
    { name: "Fully invested", line: "Hold all 10 slots in shares (10% of your money in each)." },
  ];
  const WHY = { stop: "trailing stop", score: "score fell below 50", stance: "stance cut", unrated: "no longer rated" };

  let P = null;           // plan.json
  const SHARES = {};      // data/s/<SYM>.json cache
  let BY = {};            // symbol -> stocks row
  let charts = [];        // live chart objects of the current view (destroyed on view change)

  // ------------------------------------------------------------------ data
  async function getJSON(url) {
    const r = await fetch(url, { cache: "no-cache" });
    if (!r.ok) throw new Error(url + ": " + r.status);
    return r.json();
  }
  async function share(sym) {
    if (!SHARES[sym]) SHARES[sym] = getJSON(`data/s/${encodeURIComponent(sym)}.json`).catch((e) => { delete SHARES[sym]; throw e; });
    return SHARES[sym];
  }

  // ------------------------------------------------------------------ theme
  function setTheme(t) {
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem("np-theme", t); } catch (e) { /* private mode */ }
    route();
  }
  $("theme").addEventListener("click", () => {
    const dark = matchMedia("(prefers-color-scheme: dark)").matches;
    const cur = document.documentElement.dataset.theme || (dark ? "dark" : "light");
    setTheme(cur === "dark" ? "light" : "dark");
  });

  // ------------------------------------------------------------------ charts
  function chartOpts(extra) {
    return Object.assign({
      autoSize: true,
      layout: { background: { color: css("--surface") }, textColor: css("--ink-2"), fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif", fontSize: 11 },
      grid: { vertLines: { color: css("--grid") }, horzLines: { color: css("--grid") } },
      rightPriceScale: { borderColor: css("--border") },
      timeScale: { borderColor: css("--border"), rightOffset: 3, minBarSpacing: 0.2 },
      crosshair: { mode: LC.CrosshairMode.Normal },
      localization: { priceFormatter: (v) => fmt(v, Math.abs(v) >= 1000 ? 0 : 2) },
    }, extra || {});
  }
  function killCharts() {
    for (const c of charts) { try { if (c.tools) c.tools.destroy(); c.chart.remove(); } catch (e) { /* gone */ } }
    charts = [];
  }
  function mkChart(el, extra) {
    el.innerHTML = "";
    const chart = LC.createChart(el, chartOpts(extra));
    const rec = { chart, el };
    charts.push(rec);
    return chart;
  }
  // Keep several panes scrolled/zoomed together (they share one date axis) and
  // move the crosshair across them.
  function syncPanes(list) {
    let busy = false;
    list.forEach((p, i) => {
      p.chart.timeScale().subscribeVisibleLogicalRangeChange((r) => {
        if (busy || !r) return;
        busy = true;
        list.forEach((q, j) => { if (j !== i) q.chart.timeScale().setVisibleLogicalRange(r); });
        busy = false;
      });
      p.chart.subscribeCrosshairMove((e) => {
        list.forEach((q, j) => {
          if (j === i) return;
          if (!e || e.time === undefined) { q.chart.clearCrosshairPosition(); return; }
          const v = q.value(e.time);
          if (fin(v)) q.chart.setCrosshairPosition(v, e.time, q.series);
          else q.chart.clearCrosshairPosition();
        });
      });
    });
  }
  const sma = (arr, n) => { const out = new Array(arr.length).fill(null); let s = 0; for (let i = 0; i < arr.length; i++) { s += arr[i]; if (i >= n) s -= arr[i - n]; if (i >= n - 1) out[i] = s / n; } return out; };
  const line = (d, vals) => d.map((t, i) => (fin(vals[i]) ? { time: t, value: vals[i] } : { time: t }));
  const fixedRange = (lo, hi) => () => ({ priceRange: { minValue: lo, maxValue: hi } });
  // panes that show a 0..100 quantity: small margins so the axis stays 0..100
  // (the chart-wide localization formatter wins over a series' priceFormat, so set both)
  const pctFmt = (dp = 0, unit = "%") => ({ type: "custom", minMove: dp ? 0.1 : 1, formatter: (v) => fmt(v, dp) + unit });
  const pctScale = (dp = 0, unit = "%") => ({ rightPriceScale: { borderColor: css("--border"), scaleMargins: { top: 0.06, bottom: 0.06 } }, localization: { priceFormatter: pctFmt(dp, unit).formatter } });
  function showLast(chart, n, total) { chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, total - n), to: total + 2 }); }

  // ------------------------------------------------------------------ router
  const VIEWS = ["today", "portfolio", "stocks", "stock", "record", "how"];
  function parseHash() {
    const h = decodeURIComponent(location.hash.replace(/^#/, ""));
    const [v, arg] = h.split("/");
    return { v: VIEWS.includes(v) ? v : "today", arg: arg || "" };
  }
  function route() {
    if (!P) return;
    const { v, arg } = parseHash();
    killCharts();
    hideTip();
    for (const id of VIEWS) $("v-" + id).hidden = id !== v;
    document.querySelectorAll(".tabs a").forEach((a) => {
      const on = a.dataset.v === v || (v === "stock" && a.dataset.v === "stocks");
      if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
    const run = { today: renderToday, portfolio: renderPortfolio, stocks: renderStocks, stock: () => renderStock(arg), record: renderRecord, how: renderHow }[v];
    Promise.resolve(run()).catch((e) => { console.error(e); $("v-" + v).insertAdjacentHTML("afterbegin", `<div class="stale">Could not draw this view: ${esc(e.message)}</div>`); });
    if (v !== "stock") window.scrollTo(0, 0);
  }
  window.addEventListener("hashchange", () => { if (!legacyHash()) route(); });

  $("find").addEventListener("submit", (e) => {
    e.preventDefault();
    const s = $("find-q").value.trim().toUpperCase();
    if (BY[s]) { location.hash = "#stock/" + s; $("find-q").value = ""; $("find-q").blur(); }
  });
  $("find-q").addEventListener("change", () => { const s = $("find-q").value.trim().toUpperCase(); if (BY[s]) { location.hash = "#stock/" + s; $("find-q").value = ""; } });

  // tooltip for elements with data-tip
  const tip = $("tip");
  function hideTip() { tip.hidden = true; }
  document.addEventListener("pointerover", (e) => {
    const t = e.target.closest("[data-tip]");
    if (!t) { hideTip(); return; }
    tip.innerHTML = t.dataset.tip;
    tip.hidden = false;
    const r = t.getBoundingClientRect();
    const w = tip.offsetWidth;
    tip.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + "px";
    tip.style.top = (r.bottom + 8 + tip.offsetHeight > innerHeight ? r.top - tip.offsetHeight - 8 : r.bottom + 8) + "px";
  });

  // ------------------------------------------------------------------ shared bits
  const lvColor = (k) => css(`--lv${k}`);
  function stanceLevel() { return P.stance.level; }
  function targetSlots() { return Math.round(P.rules.slots * P.stance.invested); }

  function whyMini(why) {
    return `<div class="why-mini">${why.map((w) => `<span>${esc(w.label)}</span><span class="num">${w.v == null ? "–" : w.v}</span><div class="bar" style="grid-column:1/-1"><b style="width:${w.v || 0}%"></b></div>`).join("")}</div>`;
  }
  function pickCard(r, note) {
    return `<a class="pick" href="#stock/${encodeURIComponent(r.s)}">
      <div class="pick-h"><b>${esc(r.s)}</b>${scorebar(r.score)}</div>
      <div class="sec">${esc(r.sec)} ${note || ""}</div>
      ${r.why ? whyMini(r.why.filter((w) => w.k !== "model").concat(r.why.filter((w) => w.k === "model"))) : ""}
      <div class="px"><span>Rs ${fmt(r.close, 2)}</span><span>1M ${sgn(r.r20)}</span><span>1Y ${sgn(r.r250, 0)}</span></div></a>`;
  }

  // ------------------------------------------------------------------ TODAY
  function stanceHTML() {
    const st = P.stance, lv = st.level, L = LEVEL[lv];
    const pctIn = Math.round(st.invested * 100);
    const reads = st.readings.map((r) => {
      const v = r.mf * 100;
      const pos = Math.max(0, Math.min(100, v));
      const state = r.on ? `<b class="pos">Bullish</b>turns bearish below ${Math.round(st.off * 100)}%` : `<b class="neg">Bearish</b>turns bullish above ${Math.round(st.on * 100)}%`;
      return `<div class="read">
        <div class="lab">${r.n}-session<small>money flow ${fmt(v, 0)}%</small></div>
        <div class="meter" data-tip="${fmt(v, 1)}% of the last ${r.n} sessions' turnover was in shares that closed up (vs down). Hatched: the 45–55% dead band where the reading keeps its previous state.">
          <div class="band" style="left:${st.off * 100}%;width:${(st.on - st.off) * 100}%"></div>
          <div class="val" style="left:${pos}%"></div>
          <span class="tk" style="left:${st.off * 100}%">45</span><span class="tk" style="left:${st.on * 100}%">55</span>
        </div>
        <div class="state">${state}</div></div>`;
    }).join("");
    const on = st.readings.filter((r) => r.on).length;
    const up = st.readings.filter((r) => !r.on).sort((a, b) => b.mf - a.mf)[0];
    const dn = st.readings.filter((r) => r.on).sort((a, b) => a.mf - b.mf)[0];
    const next = [];
    if (up) next.push(`<b>up</b> to ${Math.round((on + 1) / 3 * 100)}% when the ${up.n}-session reading rises above 55% (now ${fmt(up.mf * 100, 0)}%)`);
    if (dn) next.push(`<b>down</b> to ${Math.round((on - 1) / 3 * 100)}% when the ${dn.n}-session reading falls below 45% (now ${fmt(dn.mf * 100, 0)}%)`);
    return `<div>
        <div class="st-kicker">Market stance · how much of your money to keep in shares</div>
        <div class="st-big"><b>${pctIn}%</b><span>${esc(L.name)}</span></div>
        <div class="gauge" role="img" aria-label="Invested ${pctIn}% (level ${lv} of 3)">${[0, 1, 2, 3].map((k) => `<div class="${k === lv ? "on" : ""}" style="background:${k <= lv ? lvColor(k) : ""}"></div>`).join("")}</div>
        <div class="gauge-l"><span>Cash</span><span>33%</span><span>67%</span><span>100%</span></div>
        <p class="st-line">${esc(L.line)}</p>
        <p class="hint">At this level since <b>${fdate(st.since)}</b> (${st.sessions} session${st.sessions === 1 ? "" : "s"}).</p>
      </div>
      <div>
        <div class="reads">${reads}</div>
        <p class="st-note">${on} of 3 readings are bullish. The stance moves ${next.join("; or ")}. Money flow is the share of the market's turnover that went into rising shares; it is the reading that best separated good and bad months on NEPSE (<a href="#record">evidence</a>).</p>
      </div>`;
  }

  function renderToday() {
    const pf = P.portfolio;
    $("stance").innerHTML = stanceHTML();

    // actions
    const rows = [];
    for (const s of pf.sell) rows.push(`<div class="do-row sell"><span class="act">SELL</span><span class="what"><b>${symLink(s.s)}</b><small>${esc(s.text)}</small></span><span class="num">Rs ${fmt(s.close, 2)}</span></div>`);
    for (const b of pf.buy) rows.push(`<div class="do-row buy"><span class="act">BUY</span><span class="what"><b>${symLink(b.s)}</b><small>score ${b.score} · ${esc(b.sec)} · 10% of your money</small></span><span class="num">Rs ${fmt(b.close, 2)}</span></div>`);
    $("do").innerHTML = rows.length ? `<div class="do-list">${rows.join("")}</div>` :
      `<div class="do-none">Nothing to trade. Hold what you have. ${pf.next_review_in ? `Next monthly review in <b>${pf.next_review_in}</b> session${pf.next_review_in === 1 ? "" : "s"}` : "The review is due"}; stops are checked after every close.</div>`;
    $("do-sub").textContent = `decided at the close of ${fdate(P.as_of)}`;

    // market tiles
    const m = P.market;
    $("mk").innerHTML = [
      ["NEPSE", fmt(m.nepse, 2), sgn(m.chg, 2)],
      ["NEPSE 1 month", sgn(m.r20), `3M ${sgn(m.r60)}`],
      ["Rising / falling", `${m.adv} / ${m.dec}`, ""],
      ["Turnover", `Rs ${fmt(m.turnover, 0)} cr`, ""],
      ["Above 50-day avg", `${m.pab50}%`, "of shares"],
      ["Above 200-day avg", `${m.pab200}%`, "of shares"],
    ].map(([k, v, e]) => `<div class="tile"><small>${k}</small><b>${v}</b><em>${e}</em></div>`).join("");

    // model portfolio
    const target = targetSlots();
    $("pf-sub").textContent = `${pf.positions.length} of ${P.rules.slots} slots filled · target now ${target} · cash ${fmt(pf.cash, 0)}%`;
    $("pf").innerHTML = pf.positions.length ? `<thead><tr><th>Share</th><th>Bought</th><th class="n">Buy price</th><th class="n">Last close</th><th class="n">Return</th><th class="n">Held</th><th class="n">Stop</th><th>Score now</th><th class="n">Weight</th></tr></thead><tbody>` +
      pf.positions.map((p) => `<tr><td class="sym">${symLink(p.s)}<span class="sub">${esc(p.sec)}</span></td><td>${fdate(p.date)}</td><td class="n">${fmt(p.px, 2)}</td><td class="n">${fmt(p.close, 2)}</td><td class="n">${sgn(p.ret)}</td><td class="n">${p.days} s</td><td class="n" data-tip="15% under the highest close since buying (${fmt(p.peak, 2)}). A close below it sells the share.">${fmt(p.stop, 2)}</td><td>${badge(p.rating)} ${fin(p.score) ? `<span class="hint">${p.score}</span>` : ""}</td><td class="n">${fmt(p.weight, 1)}%</td></tr>`).join("") +
      `<tr><td class="sym">Cash</td><td colspan="7" class="hint">kept for the stance and for empty slots</td><td class="n">${fmt(pf.cash, 1)}%</td></tr></tbody>` :
      `<tbody><tr><td class="empty">The model portfolio is all cash right now.</td></tr></tbody>`;
    $("pf-note").innerHTML = `The plan's own portfolio, run by the rules since ${fdate(P.record.from)} (it is also the track record). Buy and stop prices are adjusted for bonus/rights shares; returns are after 0.5% cost each way. Last review: ${fdate(pf.last_review)}.`;

    // best rated
    const held = new Set(pf.positions.map((p) => p.s));
    const top = P.stocks.filter((r) => fin(r.score)).sort((a, b) => b.score - a.score).slice(0, 12);
    $("top").innerHTML = top.map((r) => pickCard(r, held.has(r.s) ? '<span class="badge held">in portfolio</span>' : "")).join("");

    // trust strip
    const s = P.record.summary;
    $("trust").innerHTML = `<span class="hint">Following these rules since ${fdate(P.record.from)}:</span>
      <span><b class="pos">${fmt(s.plan.cagr)}% a year</b> · worst fall ${fmt(s.plan.maxdd, 0)}%</span>
      <span class="hint">NEPSE index: ${fmt(s.nepse.cagr)}% a year · worst fall ${fmt(s.nepse.maxdd, 0)}%</span>
      <span class="more">Track record →</span>`;
  }

  // ------------------------------------------------------------------ MY PORTFOLIO
  const MY_KEY = "np-portfolio";
  function myLoad() { try { return JSON.parse(localStorage.getItem(MY_KEY)) || { cash: 0, holdings: [] }; } catch (e) { return { cash: 0, holdings: [] }; } }
  function mySave(d) { try { localStorage.setItem(MY_KEY, JSON.stringify(d)); } catch (e) { /* private mode */ } }

  // the investor's own setup: slots (10 = the plan, or 5) and most shares per sector (2 = the plan, null = any)
  function mySetup(me) {
    const st = me.setup || {};
    return { slots: st.slots === 5 ? 5 : P.rules.slots, cap: st.cap === null ? null : P.rules.sector_cap };
  }
  const setupName = (x) => `${x.slots} slots · ${x.cap == null ? "any sector" : `at most ${x.cap} per sector`}`;
  const isPlan = (x) => x.slots === P.rules.slots && x.cap === P.rules.sector_cap;

  function renderSetups(cur) {
    const list = P.setups || [];
    document.querySelectorAll("#my-slots button").forEach((b) => b.setAttribute("aria-pressed", String(+b.dataset.v === cur.slots)));
    document.querySelectorAll("#my-capsel button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === (cur.cap == null ? "any" : String(cur.cap)))));
    if (!list.length) { $("my-setups").innerHTML = '<p class="hint">Not available in this build.</p>'; return; }
    const R = P.record, plan = list.find(isPlan) || list[0];
    const mine = list.find((x) => x.slots === cur.slots && x.cap === cur.cap) || plan;
    const h = R.halves || [];
    $("my-setups").innerHTML = `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Setup</th><th class="n">A year since ${fdate(R.from)}</th><th class="n">Worst fall</th>` +
      h.map((x) => `<th class="n">${esc(x.label)}</th>`).join("") +
      `<th class="n" data-tip="The same rules restarted at the start of every quarter of 2017–2019 (${mine.starts} runs), each to today: the middle result and the range. With fewer shares, luck matters more.">Restarted each quarter: middle (range)</th><th class="n">Worst fall in any run</th><th class="n">Trades a year</th></tr></thead><tbody>` +
      list.map((x) => `<tr class="${x === mine ? "on" : ""}"><td class="sym">${setupName(x)}${isPlan(x) ? ' <span class="hint">(the plan)</span>' : ""}</td>` +
        `<td class="n"><b>${fmt(x.cagr)}%</b></td><td class="n">${fmt(x.maxdd)}%</td><td class="n">${fmt(x.h1)}%</td><td class="n">${fmt(x.h2)}%</td>` +
        `<td class="n">${fmt(x.med)}% <span class="hint">(${fmt(x.lo, 0)} to ${fmt(x.hi, 0)})</span></td><td class="n">${fmt(x.worst)}%</td><td class="n">${x.trades}</td></tr>`).join("") +
      `</tbody></table></div>
      <p class="verdict-line">${mine === plan
        ? `You follow the plan's setup: ${plan.slots} slots of ${Math.round(100 / plan.slots)}%, at most ${plan.cap} shares per sector. This is what the model portfolio and the track record use.`
        : `Your setup: <b>${setupName(mine)}</b>. Since ${fdate(R.from)} it made ${fmt(mine.cagr)}% a year against the plan's ${fmt(plan.cagr)}%; restarted at different dates, its middle result was ${fmt(mine.med)}% against ${fmt(plan.med)}%. The model portfolio on Today still shows the plan's setup.`}</p>
      <p class="hint">In these tests fewer shares and no sector limit made more in both periods. Restarted at different dates the gap was smaller (compare the middle results), and the worst falls were similar or deeper. Each share is also a bigger part of your money (a 5-slot holding that falls 15% costs you 3%, not 1.5%), so a few shares or one sector decide your year. The plan keeps the spread-out setup on purpose; choosing more concentration is your call.</p>`;
  }

  async function renderPortfolio() {
    const me = myLoad();
    const setup = mySetup(me);
    renderSetups(setup);
    $("my-cap").value = me.cash || "";
    const add = $("my-add");
    if (!add.d.value) add.d.value = P.as_of;
    const tbl = $("my-t");
    if (!me.holdings.length) {
      tbl.innerHTML = `<tbody><tr><td class="empty">Add the shares you own above (symbol, units, average buy price, buy date) to get a verdict, a stop price and a sell/hold action for each.</td></tr></tbody>`;
    }
    // look up each holding's price history for its stop (highest close since the buy date)
    const info = await Promise.all(me.holdings.map(async (h) => {
      const r = BY[h.s];
      let peak = null, close = r ? r.close : null;
      try {
        const d = await share(h.s);
        const i0 = d.d.findIndex((t) => t >= h.d);
        if (i0 >= 0) peak = Math.max(...d.c.slice(i0));
        close = d.c[d.c.length - 1];
      } catch (e) { /* unknown symbol */ }
      return { h, r, peak, close };
    }));
    const value = (x) => (fin(x.close) ? x.close * x.h.q : 0);
    const inShares = info.reduce((a, x) => a + value(x), 0);
    const total = inShares + (+me.cash || 0);
    const inv = P.stance.invested, slots = setup.slots, target = Math.round(slots * inv);
    const capFull = (n) => setup.cap != null && n >= setup.cap;
    // actions, in the plan's order: stop, sell rating, then stance cut on the lowest scores
    for (const x of info) {
      x.stop = fin(x.peak) ? x.peak * (1 - P.rules.trail) : null;
      x.score = x.r && fin(x.r.score) ? x.r.score : null;
      if (!x.r) x.act = ["Check", "not a share we have data for", ""];
      else if (fin(x.stop) && fin(x.close) && x.close < x.stop) x.act = ["SELL", `closed under your stop (${fmt(x.stop, 2)})`, "sell"];
      else if (x.r.rating === "Sell") x.act = ["SELL", `rated Sell (score ${x.score}): sell at your monthly review`, "sell"];
      else if (x.r.rating === "Not rated") x.act = ["Review", `not rated (${esc(x.r.note || "")}); the plan wouldn't hold it`, "sell"];
      else x.act = ["HOLD", x.r.rating === "Buy" ? `top-rated (score ${x.score})` : `score ${x.score}: keep, don't add`, ""];
    }
    const keep = info.filter((x) => x.act[0] === "HOLD").sort((a, b) => (a.score ?? -1) - (b.score ?? -1));
    const cut = Math.max(0, keep.length - target);
    for (const x of keep.slice(0, cut)) x.act = ["SELL", `market stance is ${Math.round(inv * 100)}%: lowest-scored of your holdings, sell to raise cash`, "sell"];
    // a holding much bigger than one slot carries too much single-share risk
    for (const x of info) {
      const w = total > 0 ? value(x) / total : 0;
      if (x.act[0] === "HOLD" && w > 1.5 / slots) x.act[1] += ` · it is ${Math.round(w * 100)}% of your money (a slot is ${Math.round(100 / slots)}%): consider trimming`;
    }

    if (me.holdings.length) {
      tbl.innerHTML = `<thead><tr><th>Share</th><th class="n">Units</th><th class="n">Buy price</th><th class="n">Last close</th><th class="n">Value</th><th class="n">Gain</th><th class="n">Stop</th><th>Rating</th><th>Do this</th><th></th></tr></thead><tbody>` +
        info.map((x, i) => {
          const gain = fin(x.close) && x.h.p > 0 ? (x.close / x.h.p - 1) * 100 : null;
          return `<tr><td class="sym">${BY[x.h.s] ? symLink(x.h.s) : esc(x.h.s)}<span class="sub">since ${fdate(x.h.d)}</span></td><td class="n">${fmt(x.h.q, 0)}</td><td class="n">${fmt(x.h.p, 2)}</td><td class="n">${fmt(x.close, 2)}</td><td class="n">${money(value(x))}</td><td class="n">${sgn(gain)}</td><td class="n">${fmt(x.stop, 2)}</td><td>${badge(x.r ? x.r.rating : "Not rated")} <span class="hint">${x.score ?? ""}</span></td><td class="act-cell act-${x.act[2]}"><b>${x.act[0]}</b><small>${x.act[1]}</small></td><td><button type="button" class="x" data-del="${i}" aria-label="Remove ${esc(x.h.s)}">×</button></td></tr>`;
        }).join("") + "</tbody>";
    }

    // allocation
    const want = total * inv;
    const slotSize = total / slots;
    const pctNow = total > 0 ? inShares / total * 100 : 0;
    let msg;
    if (!total) msg = "Enter your cash and holdings to see how much to invest.";
    else if (inShares > want * 1.1 + slotSize * 0.25) msg = `The stance says ${Math.round(inv * 100)}% in shares (${money(want)}); you hold ${money(inShares)}. <b>Sell about ${money(inShares - want)}</b>, starting with the holdings marked SELL.`;
    else if (inShares < want - slotSize * 0.5) {
      msg = `The stance says ${Math.round(inv * 100)}% in shares (${money(want)}); you hold ${money(inShares)}. <b>You can invest about ${money(want - inShares)} more</b>, about ${money(slotSize)} per share (one slot), in the shares listed below.`;
    } else msg = `You are close to the stance (${Math.round(inv * 100)}% in shares). Nothing to rebalance.`;
    $("my-alloc").innerHTML = `<div class="alloc">
      <div class="tile"><small>Total</small><b>${money(total)}</b></div>
      <div class="tile"><small>In shares now</small><b>${money(inShares)}</b><em>${fmt(pctNow, 0)}%</em></div>
      <div class="tile"><small>Stance target</small><b>${money(want)}</b><em>${Math.round(inv * 100)}%</em></div>
      <div class="tile"><small>One slot (${Math.round(100 / slots)}%)</small><b>${money(slotSize)}</b></div></div>
      <div class="alloc-bar" role="img" aria-label="Now ${fmt(pctNow, 0)}% in shares, target ${Math.round(inv * 100)}%"><b style="width:${Math.min(100, pctNow)}%;background:var(--s1)"></b></div>
      <div class="hint">Bar: your share of money in shares now; target ${Math.round(inv * 100)}%.</div>
      <div class="alloc-msg">${msg}</div>`;

    // fill empty slots
    const heldSyms = new Set(me.holdings.map((h) => h.s));
    const staying = info.filter((x) => x.act[0] === "HOLD");
    const perSec = {};
    for (const x of staying) if (x.r) perSec[x.r.sec] = (perSec[x.r.sec] || 0) + 1;
    const room = Math.floor(Math.max(0, want - staying.reduce((a, x) => a + value(x), 0)) / slotSize + 0.25);
    const empty = Math.max(0, Math.min(target - staying.length, room));
    const cands = [];
    for (const r of P.stocks.filter((r) => r.rating === "Buy").sort((a, b) => b.score - a.score)) {
      if (heldSyms.has(r.s) || capFull(perSec[r.sec] || 0)) continue;
      cands.push(r);
      perSec[r.sec] = (perSec[r.sec] || 0) + 1;
      if (cands.length >= Math.max(empty + 3, 6)) break;
    }
    $("myb-sub").textContent = empty ? `${empty} empty slot${empty > 1 ? "s" : ""} at today's stance: take them in this order (${setup.cap == null ? "no sector limit" : `max ${setup.cap} per sector, counting what you hold`})` : "no empty slots at today's stance; these are next in line";
    $("my-buy").innerHTML = cands.map((r, i) => pickCard(r, i < empty ? `· <b>slot ${i + 1}</b>` : "· reserve")).join("") || '<p class="hint">No share is rated Buy right now.</p>';
  }
  for (const [id, key] of [["my-slots", "slots"], ["my-capsel", "cap"]]) {
    $(id).addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (!btn) return;
      const me = myLoad(), cur = mySetup(me);
      if (key === "slots") cur.slots = +btn.dataset.v; else cur.cap = btn.dataset.v === "any" ? null : +btn.dataset.v;
      me.setup = cur;
      mySave(me);
      renderPortfolio();
    });
  }
  $("my-setup-link").addEventListener("click", (e) => { e.preventDefault(); $("my-setups-card").scrollIntoView({ behavior: "smooth" }); });
  $("my-cap").addEventListener("change", () => { const me = myLoad(); me.cash = Math.max(0, +$("my-cap").value || 0); mySave(me); renderPortfolio(); });
  $("my-add").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target, me = myLoad();
    const s = f.s.value.trim().toUpperCase();
    if (!s) return;
    me.holdings.push({ s, q: +f.q.value, p: +f.p.value, d: f.d.value || P.as_of });
    mySave(me);
    f.s.value = ""; f.q.value = ""; f.p.value = "";
    renderPortfolio();
  });
  $("my-t").addEventListener("click", (e) => {
    const b = e.target.closest("[data-del]");
    if (!b) return;
    const me = myLoad();
    me.holdings.splice(+b.dataset.del, 1);
    mySave(me);
    renderPortfolio();
  });
  $("my-export").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(myLoad(), null, 1)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `nepse-portfolio-${P.as_of}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $("my-import").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const d = JSON.parse(await f.text());
      if (!Array.isArray(d.holdings)) throw new Error("no holdings list");
      mySave({ cash: +d.cash || 0, holdings: d.holdings.filter((h) => h && h.s).map((h) => ({ s: String(h.s).toUpperCase(), q: +h.q || 0, p: +h.p || 0, d: String(h.d || P.as_of) })) });
      renderPortfolio();
    } catch (err) { alert("Could not read that file: " + err.message); }
    e.target.value = "";
  });

  // ------------------------------------------------------------------ STOCKS
  const ST = { sort: "score", dir: -1, r: "", sec: "", q: "" };
  const COLS = [
    ["s", "Share", false], ["close", "Close", true], ["chg", "1D", true], ["r20", "1M", true], ["r60", "3M", true], ["r250", "1Y", true],
    ["hi", "From 1Y high", true], ["score", "Score", true], ["rating", "Rating", false], ["liq", "Turnover/day", true],
  ];
  function renderStocks() {
    const sel = $("f-sec");
    if (sel.options.length === 1) {
      [...new Set(P.stocks.map((r) => r.sec))].sort().forEach((s) => sel.insertAdjacentHTML("beforeend", `<option>${esc(s)}</option>`));
    }
    const qs = new URLSearchParams(location.hash.split("?")[1] || "");
    if (qs.get("sec")) { ST.sec = qs.get("sec"); }
    sel.value = ST.sec;
    renderSectors();
    $("f-q").value = ST.q;
    document.querySelectorAll("#f-r button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.r === ST.r)));
    drawStocks();
  }
  function drawStocks() {
    const held = new Set(P.portfolio.positions.map((p) => p.s));
    let rows = P.stocks.filter((r) => (!ST.r || r.rating === ST.r) && (!ST.sec || r.sec === ST.sec) && (!ST.q || r.s.includes(ST.q.toUpperCase())));
    const k = ST.sort, dir = ST.dir;
    const RANK = { Buy: 3, Hold: 2, Sell: 1, "Not rated": 0 };
    rows.sort((a, b) => {
      let x = a[k], y = b[k];
      if (k === "rating") { x = RANK[x]; y = RANK[y]; }
      if (k === "s") return dir * String(x).localeCompare(String(y));
      x = fin(x) ? x : -Infinity; y = fin(y) ? y : -Infinity;
      return dir * (x - y);
    });
    $("f-n").textContent = `${rows.length} shares`;
    $("st-t").innerHTML = `<thead><tr>${COLS.map(([key, lab, n]) => `<th data-k="${key}" class="${n ? "n" : ""} ${ST.sort === key ? (ST.dir > 0 ? "asc" : "desc") : ""}">${lab}</th>`).join("")}</tr></thead><tbody>` +
      rows.map((r) => `<tr data-s="${esc(r.s)}"><td class="sym">${symLink(r.s)} ${held.has(r.s) ? '<span class="badge held" title="In the model portfolio">held</span>' : ""}<span class="sub">${esc(r.sec)}</span></td>
        <td class="n">${fmt(r.close, 2)}</td><td class="n">${sgn(r.chg, 2)}</td><td class="n">${sgn(r.r20)}</td><td class="n">${sgn(r.r60)}</td><td class="n">${sgn(r.r250, 0)}</td>
        <td class="n">${sgn(r.hi, 0)}</td><td>${scorebar(r.score)}</td><td>${badge(r.rating)}${r.note ? `<span class="sub">${esc(r.note)}</span>` : ""}</td><td class="n">${fmt(r.liq, 0)} lakh</td></tr>`).join("") + "</tbody>";
  }
  $("st-t").addEventListener("click", (e) => {
    const th = e.target.closest("th[data-k]");
    if (th) { const k = th.dataset.k; if (ST.sort === k) ST.dir = -ST.dir; else { ST.sort = k; ST.dir = k === "s" ? 1 : -1; } drawStocks(); return; }
    const tr = e.target.closest("tr[data-s]");
    if (tr && !e.target.closest("a")) location.hash = "#stock/" + tr.dataset.s;
  });
  $("f-q").addEventListener("input", (e) => { ST.q = e.target.value.trim(); drawStocks(); });
  $("f-sec").addEventListener("change", (e) => { ST.sec = e.target.value; if (location.hash.includes("?")) history.replaceState(null, "", "#stocks"); drawStocks(); });
  $("f-r").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    ST.r = b.dataset.r;
    document.querySelectorAll("#f-r button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    drawStocks();
  });

  // ------------------------------------------------------------------ STOCK
  async function renderStock(sym) {
    sym = (sym || "").toUpperCase();
    const r = BY[sym];
    if (!r) { $("sk-head").innerHTML = `<h1>${esc(sym || "No share chosen")}</h1><span class="hint">Pick a share from <a href="#stocks">Stocks</a> or the search box.</span>`; ["sk-verdict", "sk-why", "sk-ew", "sk-facts", "sk-trades"].forEach((id) => { $(id).innerHTML = ""; }); $("sk-c1").innerHTML = ""; $("sk-c2").innerHTML = ""; return; }
    const pos = P.portfolio.positions.find((p) => p.s === sym);
    $("sk-head").innerHTML = `<h1>${esc(sym)}</h1><span class="hint">${esc(r.sec)}</span><span class="px">Rs ${fmt(r.close, 2)}</span>${sgn(r.chg, 2)}<span class="hint">close ${fdate(r.last)}</span>${badge(r.rating)}${pos ? '<span class="badge held">in the model portfolio</span>' : ""}`;

    // verdict
    const lv = stanceLevel();
    let v;
    if (r.rating === "Buy") v = pos ? `The model portfolio holds it (bought ${fdate(pos.date)} at ${fmt(pos.px, 2)}). Keep it while the score stays at 50 or more and no close falls under the stop.` : (lv === 0 ? "Top-rated, but the market stance is cash: wait until the stance turns up before buying." : "Top-rated. The plan buys it when a slot is free and its sector has fewer than 2 holdings.");
    else if (r.rating === "Hold") v = pos ? "Held by the model portfolio: keep it (it is sold only if the score falls under 50 at a review or the stop is hit)." : "Middle of the pack: keep it if you own it, but there are better shares to buy.";
    else if (r.rating === "Sell") v = "Bottom half of the market. If you own it, sell at your next monthly review; don't buy.";
    else v = `Not rated: ${esc(r.note || "")}. The plan doesn't hold shares it can't rate.`;
    const rated = P.stocks.filter((x) => fin(x.score)).length;
    $("sk-ew").innerHTML = "";
    $("sk-verdict").innerHTML = `<div class="verdict-big"><div class="ring ${esc(r.rating.replace(/\s/g, ""))}">${fin(r.score) ? r.score : "–"}</div><div><h2>${esc(r.rating)}</h2><span class="hint">${fin(r.score) ? `better than ${r.score}% of ${rated} rated shares` : ""}</span></div></div><p>${v}</p>` +
      (pos ? `<p class="hint">Stop: <b>${fmt(pos.stop, 2)}</b> (15% under its highest close since buying, ${fmt(pos.peak, 2)}).</p>` : "");

    $("sk-why").innerHTML = `<h3>Why this score</h3><p class="hint" style="margin:2px 0 10px">Each bar: this share's rank among rated shares today (100 = best). The score blends the first four (the factor rank) with the model, averaged over the last 4 weekly readings so it doesn't flip week to week.</p>` +
      (r.why ? `<div class="why-list">${r.why.map((w) => `<div class="why-row" data-tip="${esc(WHY_TIP[w.k] || "")}"><span>${esc(w.label)}</span><div class="bar"><b style="width:${w.v || 0}%"></b><span class="mid"></span></div><span>${w.v ?? "–"}</span></div>`).join("")}</div>` : '<p class="hint">No score: not rated.</p>');

    $("sk-facts").innerHTML = `<h3>Numbers</h3><dl class="facts">
      <dt>1 month</dt><dd>${sgn(r.r20)}</dd><dt>3 months</dt><dd>${sgn(r.r60)}</dd><dt>1 year</dt><dd>${sgn(r.r250, 0)}</dd>
      <dt>From its 1-year high</dt><dd>${sgn(r.hi, 0)}</dd>
      <dt>Above its 50-day average</dt><dd>${r.above50 ? "yes" : "no"}</dd><dt>Above its 200-day average</dt><dd>${r.above200 == null ? "–" : r.above200 ? "yes" : "no"}</dd>
      <dt>Turnover (median/day)</dt><dd>Rs ${fmt(r.liq, 0)} lakh</dd></dl>`;

    let d;
    try { d = await share(sym); } catch (e) { $("sk-c1").innerHTML = '<p class="empty">No price file for this share.</p>'; return; }
    if (parseHash().arg.toUpperCase() !== sym) return;   // user moved on
    drawStockChart(d, pos);
    renderEw(d);

    const tr = d.trades.slice().reverse();
    $("sk-trades").innerHTML = `<div class="card-h"><h2>The model portfolio's trades in ${esc(sym)}</h2><span class="hint">last 3 years · next-open prices, adjusted · after costs</span></div>` +
      (tr.length || d.held ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Bought</th><th class="n">Price</th><th>Sold</th><th class="n">Price</th><th class="n">Return</th><th>Why sold</th></tr></thead><tbody>` +
        (d.held ? `<tr><td>${fdate(d.held.b)}</td><td class="n">${fmt(d.held.bp, 2)}</td><td colspan="2" class="hint">still held · stop ${fmt(d.held.stop, 2)}</td><td class="n">${sgn((r.close / d.held.bp - 1) * 100 - 1)}</td><td></td></tr>` : "") +
        tr.map((t) => `<tr><td>${fdate(t.b)}</td><td class="n">${fmt(t.bp, 2)}</td><td>${fdate(t.sd)}</td><td class="n">${fmt(t.sp, 2)}</td><td class="n">${sgn(t.ret)}</td><td>${esc(WHY[t.why] || t.why)}</td></tr>`).join("") + "</tbody></table></div>"
        : '<p class="hint">The model portfolio has not traded it in the last 3 years.</p>');
  }
  const WHY_TIP = {
    mom12_1: "Price change from 12 months ago to 1 month ago (the last month is skipped).",
    sec_r20: "How the share's sector did over the last 20 sessions (average of its rated shares).",
    updown50: "Turnover on up days vs down days over 50 sessions: are buyers or sellers more active?",
    liq: "Less-traded shares rank higher: on NEPSE they have done better over 1–3 months. Every rated share still trades at least Rs 10 lakh a day.",
    model: "A gradient-boosted tree model's rank for the next 60 sessions, from 27 price/turnover readings and the market's state.",
  };

  function drawStockChart(d, pos) {
    const n = d.d.length;
    const up = css("--up"), down = css("--down");
    const c1 = mkChart($("sk-c1"));
    const candles = c1.addCandlestickSeries({ upColor: up, downColor: down, borderUpColor: up, borderDownColor: down, wickUpColor: up, wickDownColor: down, priceLineVisible: false });
    candles.setData(d.d.map((t, i) => ({ time: t, open: d.o[i], high: d.h[i], low: d.l[i], close: d.c[i] })));
    const ma50 = sma(d.c, 50), ma200 = sma(d.c, 200);
    const s50 = c1.addLineSeries({ color: css("--s1"), lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    const s200 = c1.addLineSeries({ color: css("--s2"), lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    s50.setData(line(d.d, ma50)); s200.setData(line(d.d, ma200));
    const vol = c1.addHistogramSeries({ priceScaleId: "vol", priceFormat: { type: "volume" }, priceLineVisible: false, lastValueVisible: false, color: css("--grid") });
    c1.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 }, visible: false });
    vol.setData(d.d.map((t, i) => ({ time: t, value: d.v[i] || 0, color: d.c[i] >= d.o[i] ? hexA(up, 0.35) : hexA(down, 0.35) })));
    const first = d.d[0];
    const marks = [];
    for (const t of d.trades) {
      if (t.b >= first) marks.push({ time: t.b, position: "belowBar", color: css("--pos"), shape: "arrowUp", text: "Buy" });
      marks.push({ time: t.sd, position: "aboveBar", color: css("--neg"), shape: "arrowDown", text: "Sell" });
    }
    if (d.held && d.held.b >= first) marks.push({ time: d.held.b, position: "belowBar", color: css("--pos"), shape: "arrowUp", text: "Buy" });
    marks.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
    candles.setMarkers(marks.filter((m) => d.d.includes(m.time)));
    if (d.held) candles.createPriceLine({ price: d.held.stop, color: css("--neg"), lineWidth: 1, lineStyle: LC.LineStyle.Dashed, axisLabelVisible: true, title: "stop" });
    const ew = d.ew && d.ew.deg[ewDegree()];
    if (ew) ewOverlay(c1, d.d, ew, d.c[n - 1]);

    const c2 = mkChart($("sk-c2"), pctScale(0, ""));
    const sc = {};
    for (const [t, v] of d.score) sc[t] = v;
    let lastV = null;
    const scoreVals = d.d.map((t) => { if (t in sc) lastV = sc[t]; return t in sc ? sc[t] : null; });
    const ss = c2.addLineSeries({ color: css("--s1"), lineWidth: 2, priceLineVisible: false, priceFormat: pctFmt(0, ""), autoscaleInfoProvider: fixedRange(0, 100), lineType: LC.LineType.WithSteps });
    // carry each weekly score forward so the line is continuous on daily bars
    let carry = null;
    ss.setData(d.d.map((t, i) => { if (fin(scoreVals[i])) carry = scoreVals[i]; return fin(carry) ? { time: t, value: carry } : { time: t }; }));
    ss.createPriceLine({ price: P.rules.buy_at, color: css("--good"), lineWidth: 1, lineStyle: LC.LineStyle.Dotted, axisLabelVisible: false, title: "Buy" });
    ss.createPriceLine({ price: P.rules.sell_below, color: css("--bad"), lineWidth: 1, lineStyle: LC.LineStyle.Dotted, axisLabelVisible: false, title: "Sell" });

    const val = (series, arr) => (t) => { const i = d.d.indexOf(t); return i >= 0 ? arr[i] : null; };
    let carry2 = null;
    const scoreFull = d.d.map((t, i) => { if (fin(scoreVals[i])) carry2 = scoreVals[i]; return carry2; });
    syncPanes([{ chart: c1, series: candles, value: val(candles, d.c) }, { chart: c2, series: ss, value: val(ss, scoreFull) }]);

    const lg = $("sk-lg");
    const legend = (i) => {
      if (i == null || i < 0 || i >= n) i = n - 1;
      lg.innerHTML = `<span><b>${fdate(d.d[i])}</b></span><span>O ${fmt(d.o[i], 2)} H ${fmt(d.h[i], 2)} L ${fmt(d.l[i], 2)} C <b>${fmt(d.c[i], 2)}</b></span>` +
        `<span><i style="background:${css("--s1")}"></i>50-day ${fmt(ma50[i], 2)}</span><span><i style="background:${css("--s2")}"></i>200-day ${fmt(ma200[i], 2)}</span>` +
        `<span>Turnover ${fmt(d.v[i], 0)} lakh</span><span>Score <b>${fin(scoreFull[i]) ? scoreFull[i] : "–"}</b></span>`;
    };
    legend(null);
    c1.subscribeCrosshairMove((e) => legend(e && e.time ? d.d.indexOf(e.time) : null));
    c2.subscribeCrosshairMove((e) => legend(e && e.time ? d.d.indexOf(e.time) : null));

    let range = 250;
    const setRange = (k) => { range = k; showLast(c1, k, n); document.querySelectorAll("#sk-range button").forEach((b) => b.setAttribute("aria-pressed", String(+b.dataset.n === k))); };
    $("sk-range").onclick = (e) => { const b = e.target.closest("button"); if (b) setRange(+b.dataset.n); };
    setRange(range);
    if (window.ChartTools) {
      const rec = charts.find((c) => c.chart === c1);
      rec.tools = ChartTools.attach({
        host: $("sk-chartcard"), before: $("sk-p1"), float: $("sk-p1"),
        panes: [{ chart: c1, el: $("sk-c1") }, { chart: c2, el: $("sk-c2") }],
        main: () => candles, times: () => d.d, reset: () => setRange(range),
        key: () => `np-draw:${d.s}`, title: () => `${d.s} ${d.d[n - 1]}`,
      });
      rec.tools.load();
    }
  }
  // ------------------------------------------------------------------ Elliott waves (Stock view)
  // Counts come from scripts/elliott.py via build_site.py: d.ew (this share) and
  // P.elliott (degrees, state names and the walk-forward evidence per state).
  const EW_KEY = "np-ew";
  const EW_NAME = { minor: "Minor", intermediate: "Intermediate", primary: "Primary" };
  function ewDegree() { try { return localStorage.getItem(EW_KEY) || "intermediate"; } catch (e) { return "intermediate"; } }
  function ewText(state) {
    const n = +state[0], trend = state[1] === "u" ? "rise" : "fall";
    return n <= 5 ? `Wave ${n} of a five-wave ${trend}` : `Wave ${"ABC"[n - 6]} of the pullback after a five-wave ${trend}`;
  }
  function ewNext(c) {
    const n = +c.state[0], up = c.state[1] === "u";
    const word = (u) => (u ? "up" : "down");
    if (n === 2) return `wave 3 ${word(up)} should follow`;
    if (n === 3) return `wave 3 still running ${word(up)}`;
    if (n === 4) return `one more leg ${word(up)} (wave 5) expected`;
    if (n === 5) return "the trend is in its last leg";
    if (n === 6) return `a ${word(!up)}ward correction is under way`;
    if (n === 7) return `wave C ${word(!up)} should follow`;
    return `the correction's last leg ${word(!up)}; a new trend ${word(up)} would start after it`;
  }
  // a zigzag through the swing points (interpolated on every session so panes stay in sync) with wave labels
  function ewOverlay(chart, days, ew, close) {
    const pos = {};
    days.forEach((t, i) => { pos[t] = i; });
    const pts = ew.pts.filter((p) => p[0] in pos).map((p) => [pos[p[0]], p[1], p[2]]);
    if (pts.length < 2) return;
    const last = days.length - 1;
    if (pts[pts.length - 1][0] < last) pts.push([last, close, ""]);
    const v = new Array(days.length).fill(null);
    for (let k = 1; k < pts.length; k++) {
      const [i0, y0] = pts[k - 1], [i1, y1] = pts[k];
      for (let i = i0; i <= i1; i++) v[i] = y0 + ((y1 - y0) * (i - i0)) / Math.max(1, i1 - i0);
    }
    const col = css("--s3");
    const zz = chart.addLineSeries({ color: col, lineWidth: 1.5, lineStyle: LC.LineStyle.Dashed, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    zz.setData(days.map((t, i) => (v[i] == null ? { time: t } : { time: t, value: v[i] })));
    zz.setMarkers(pts.filter((p) => p[2]).map(([i, y, lab], k, arr) => {
      const prev = pts[pts.findIndex((q) => q[0] === i) - 1], next = pts[pts.findIndex((q) => q[0] === i) + 1];
      const high = (prev ? y > prev[1] : true) && (next ? y > next[1] : true);
      return { time: days[i], position: high ? "aboveBar" : "belowBar", shape: "circle", color: col, size: 0.6, text: lab };
    }));
    if (ew.target != null) zz.createPriceLine({ price: ew.target, color: col, lineWidth: 1, lineStyle: LC.LineStyle.Dotted, axisLabelVisible: true, title: "wave target" });
    zz.createPriceLine({ price: ew.invalid, color: css("--ink-3"), lineWidth: 1, lineStyle: LC.LineStyle.Dotted, axisLabelVisible: true, title: "count invalid" });
  }
  // share-days tested at one degree (every state, up or down)
  function ewSamples(deg) {
    const b = P.elliott && P.elliott.evidence[deg] && P.elliott.evidence[deg].bias;
    return b ? ["1", "0", "-1"].reduce((t, k) => t + (b[k] && b[k].all ? b[k].all.n : 0), 0) : null;
  }
  function renderEw(d) {
    const box = $("sk-ew"), E = P.elliott;
    if (!E || !d.ew) { box.innerHTML = '<h3>Elliott wave count</h3><p class="hint">No count: too little history or no clear swings yet.</p>'; return; }
    const cur = ewDegree();
    const ev = (deg, st) => (E.evidence[deg] && E.evidence[deg].states[st] ? E.evidence[deg].states[st].all : null);
    const b = E.evidence[cur] && E.evidence[cur].bias;
    const rows = Object.entries(d.ew.deg).map(([deg, c]) => {
      const a = ev(deg, c.state);
      return `<tr class="${deg === cur ? "on" : ""}" data-deg="${deg}" style="cursor:pointer"><td><b>${EW_NAME[deg]}</b><span class="sub" style="white-space:normal">${esc(ewText(c.state))}: ${esc(ewNext(c))}</span></td>` +
        `<td class="n">${c.target == null ? "–" : fmt(c.target, 2)}<span class="sub">invalid ${fmt(c.invalid, 2)}</span></td>` +
        `<td class="n">${a && a.x60 != null ? sgn(a.x60, 1) : "–"}<span class="sub">${a && a.hit != null ? `target first ${fmt(a.hit, 0)}%` : ""}</span></td></tr>`;
    }).join("");
    box.innerHTML = `<h3>Elliott wave count <span class="hint">experimental · rules-based</span></h3>
      <div class="seg" id="ew-deg" role="group" aria-label="Waves on the chart" style="margin:6px 0 8px">${["off", "minor", "intermediate", "primary"].map((k) => `<button type="button" data-deg="${k}" aria-pressed="${k === cur}">${k === "off" ? "Off" : EW_NAME[k]}</button>`).join("")}</div>
      <div class="tbl-wrap"><table class="tbl" id="ew-t"><thead><tr><th>Degree</th><th class="n">Target</th><th class="n">History</th></tr></thead><tbody>${rows}</tbody></table></div>
      <p class="hint" style="margin-top:8px">History: how shares did over the next 60 sessions against all shares, from the next open, whenever a share was in the same state (${E.eval_from.slice(0, 4)}–now, ${fmt(ewSamples(cur), 0)} share-days tested), and how often the target came before the invalidation level within ${E.target_window} sessions.` +
      (b ? ` Overall at this degree, counts pointing up were followed by <b>${sgn(b["1"].all.x60, 1)}</b> and counts pointing down by <b>${sgn(b["-1"].all.x60, 1)}</b>: a weak guide, so the score above stays the plan's signal.` : "") + `</p>`;
    const pick = (e) => {
      const el = e.target.closest("[data-deg]");
      if (!el) return;
      try { localStorage.setItem(EW_KEY, el.dataset.deg); } catch (err) { /* private mode */ }
      route();
    };
    $("ew-deg").onclick = pick;
    $("ew-t").onclick = pick;
  }

  function hexA(hex, a) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
    if (!m) return hex;
    const v = parseInt(m[1], 16);
    return `rgba(${v >> 16},${(v >> 8) & 255},${v & 255},${a})`;
  }

  // ------------------------------------------------------------------ sectors (Stocks view)
  function renderSectors() {
    $("sec-t").innerHTML = `<thead><tr><th>Sector</th><th class="n">Rated</th><th>Average score</th><th class="n">Buy</th><th class="n">Sell</th><th class="n">1M</th><th class="n">3M</th><th class="n">Above 50-day</th><th>Best-scored</th></tr></thead><tbody>` +
      P.sectors.map((s) => `<tr data-sec="${esc(s.sec)}" style="cursor:pointer"><td class="sym">${esc(s.sec)}</td><td class="n">${s.n}</td><td>${scorebar(s.score)}</td><td class="n">${s.buy}</td><td class="n">${s.sell}</td><td class="n">${sgn(s.r20)}</td><td class="n">${sgn(s.r60)}</td><td class="n">${s.above50}%</td><td>${s.top.map(symLink).join(", ")}</td></tr>`).join("") + "</tbody>";
  }
  $("sec-t").addEventListener("click", (e) => {
    const tr = e.target.closest("tr[data-sec]");
    if (tr && !e.target.closest("a")) { ST.sec = tr.dataset.sec; ST.r = ""; renderStocks(); window.scrollTo({ top: 0, behavior: "smooth" }); }
  });

  // ------------------------------------------------------------------ TRACK RECORD
  function renderRecord() {
    const R = P.record, s = R.summary;
    const lakh = (pctTotal) => fmt(1 + pctTotal / 100, 2);
    const cols = { plan: css("--s1"), always: css("--s2"), nepse: css("--bench") };
    const names = { plan: "The plan", always: "Same picks, always invested", nepse: "NEPSE index" };
    $("rec-hero").innerHTML = `<div><h1>Rs 1 lakh on ${fdate(R.from)} → Rs ${lakh(s.plan.total)} lakh</h1>
      <p class="big">following the plan's rules to ${fdate(R.to)}, against Rs ${lakh(s.nepse.total)} lakh in the NEPSE index. In shares ${R.exposure}% of the time.</p>
      <p class="hint">Every decision uses only data available that day: the stock model for each year was trained on earlier years only. Costs 0.5% per buy or sell. Not counted: cash dividends (would add), interest on cash (would add), capital-gains tax (would subtract).</p></div>
      <div class="cmp">${["plan", "always", "nepse"].map((k) => `<div class="tile"><small><i style="background:${cols[k]}"></i>${names[k]}</small><b>${fmt(s[k].cagr)}%</b><em>a year</em>
        <div class="row2"><span>worst fall</span><b class="neg">${fmt(s[k].maxdd, 0)}%</b></div><div class="row2"><span>total</span><span>${sgn(s[k].total, 0)}</span></div></div>`).join("")}</div>`;

    const c = R.curve, n = c.d.length;
    const c1 = mkChart($("rec-c1"), { rightPriceScale: { mode: LC.PriceScaleMode.Logarithmic, borderColor: css("--border") } });
    const ser = {};
    for (const k of ["nepse", "always", "plan"]) {
      ser[k] = c1.addLineSeries({ color: cols[k], lineWidth: k === "plan" ? 3 : 2, priceLineVisible: false });
      ser[k].setData(line(c.d, c[k]));
    }
    const c2 = mkChart($("rec-c2"), pctScale());
    const ex = c2.addAreaSeries({ lineColor: css("--s1"), topColor: hexA(css("--s1"), 0.35), bottomColor: hexA(css("--s1"), 0.05), lineWidth: 1, lineType: LC.LineType.WithSteps, priceLineVisible: false, priceFormat: pctFmt(), autoscaleInfoProvider: fixedRange(0, 100) });
    ex.setData(line(c.d, c.expo.map((v) => (fin(v) ? v * 100 : null))));
    const c3 = mkChart($("rec-c3"), { localization: { priceFormatter: pctFmt(1).formatter } });
    const dd = c3.addAreaSeries({ lineColor: css("--down"), topColor: hexA(css("--down"), 0.05), bottomColor: hexA(css("--down"), 0.35), lineWidth: 1, priceLineVisible: false, priceFormat: pctFmt(1), invertFilledArea: true });
    dd.setData(line(c.d, c.dd));
    const idx = {};
    c.d.forEach((t, i) => { idx[t] = i; });
    const at = (arr) => (t) => (idx[t] == null ? null : arr[idx[t]]);
    syncPanes([{ chart: c1, series: ser.plan, value: at(c.plan) }, { chart: c2, series: ex, value: at(c.expo.map((v) => v * 100)) }, { chart: c3, series: dd, value: at(c.dd) }]);
    const lg = $("rec-lg");
    const legend = (i) => {
      if (i == null) i = n - 1;
      lg.innerHTML = `<span><b>${fdate(c.d[i])}</b></span>` + ["plan", "always", "nepse"].map((k) => `<span><i style="background:${cols[k]}"></i>${names[k]} <b>${fmt(c[k][i], 0)}</b></span>`).join("") + `<span>in shares <b>${fmt(c.expo[i] * 100, 0)}%</b></span>`;
    };
    legend(null);
    for (const ch of [c1, c2, c3]) ch.subscribeCrosshairMove((e) => legend(e && e.time ? idx[e.time] : null));
    c1.timeScale().fitContent();

    // years
    $("rec-years").innerHTML = `<div class="card-h"><h2>Year by year</h2><span class="hint">calendar years, after costs</span></div><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Year</th><th class="n">The plan</th><th class="n">Always invested</th><th class="n">NEPSE</th></tr></thead><tbody>` +
      R.years.map((y) => `<tr><td>${y.y}${y.y === R.to.slice(0, 4) ? ' <span class="hint">so far</span>' : ""}</td><td class="n">${sgn(y.plan)}</td><td class="n">${sgn(y.always)}</td><td class="n">${sgn(y.nepse)}</td></tr>`).join("") +
      `</tbody></table></div><p class="foot-note">${R.halves.map((h) => `${h.label}: plan ${fmt(h.plan)}%/yr, always invested ${fmt(h.always)}%/yr, NEPSE ${fmt(h.nepse)}%/yr`).join(" · ")}.</p>`;

    // trades
    const t = R.trades;
    $("rec-trades").innerHTML = `<div class="card-h"><h2>Every trade</h2><span class="hint">${t.n} closed trades since ${fdate(R.from)}</span></div>
      <div class="tiles"><div class="tile"><small>Made money</small><b>${t.win}%</b><em>of trades</em></div><div class="tile"><small>Average trade</small><b>${sgn(t.avg)}</b></div><div class="tile"><small>Typical hold</small><b>${t.median_days}</b><em>sessions</em></div>
      <div class="tile"><small>Average win</small><b>${sgn(t.avg_win)}</b></div><div class="tile"><small>Average loss</small><b>${sgn(t.avg_loss)}</b></div><div class="tile"><small>Best / worst</small><b>${sgn(t.best, 0)}</b><em>${sgn(t.worst, 0)}</em></div></div>
      <p class="foot-note">Why trades ended: ${Object.entries(t.why).map(([k, v]) => `${esc(WHY[k] || k)} ${v}`).join(" · ")}. Winners are larger than losers on average: the plan wins by letting good holdings run and cutting the rest, not by being right most of the time.</p>`;

    // stance evidence
    const se = R.stance;
    $("rec-stance").innerHTML = `<div class="card-h"><h2>Does the stance work?</h2><span class="hint">NEPSE over the next 20 sessions, 2013 on</span></div><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Stance</th><th class="n">Share of days</th><th class="n">NEPSE next month</th><th class="n">Up</th></tr></thead><tbody>` +
      se.levels.map((l) => `<tr><td><i style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${lvColor(l.level)};margin-right:6px"></i>${Math.round(l.level / 3 * 100)}% · ${esc(LEVEL[l.level].name)}</td><td class="n">${fmt(l.share * 100, 0)}%</td><td class="n">${sgn(l.avg, 2)}</td><td class="n">${l.up}%</td></tr>`).join("") +
      `<tr><td class="hint">All days</td><td class="n">100%</td><td class="n">${sgn(se.all_avg, 2)}</td><td class="n">${se.all_up}%</td></tr></tbody></table></div>
      <p class="verdict-line">When the stance said <b>cash</b>, NEPSE's next month averaged ${sgn(se.levels[0] ? se.levels[0].avg : null, 2)}; when it said <b>fully invested</b>, ${sgn(se.levels[se.levels.length - 1].avg, 2)}. It doesn't call tops and bottoms; it keeps you out of most of the long falls (2016–2020, 2021–2023) and in for most of the long rises.</p>`;

    // score evidence
    const sc = R.score;
    const mx = Math.max(...sc.bands.map((b) => Math.abs(b.ex || 0)), 1);
    $("rec-score").innerHTML = `<div class="card-h"><h2>Is the score accurate?</h2><span class="hint">next 60 sessions vs the average rated share, ${sc.from.slice(0, 4)}–${sc.to.slice(0, 4)}, out of sample</span></div>
      <div class="bars">${sc.bands.slice().reverse().map((b) => {
        const w = Math.abs(b.ex) / mx * 50;
        const left = b.ex >= 0 ? 50 : 50 - w;
        return `<div class="row" data-tip="Score ${b.band * 10}–${b.band * 10 + 9}: ${fmt(b.ex, 2)}% vs the average share over 60 sessions; beat it ${b.beat}% of the time (${b.n.toLocaleString("en-IN")} readings)."><span>${b.band * 10}–${b.band === 9 ? 100 : b.band * 10 + 9}</span><span class="track"><span class="zero"></span><b style="left:${left}%;width:${w}%;background:${b.ex >= 0 ? css("--s1") : css("--down")}"></b></span><span class="val">${sgn(b.ex, 2)}</span></div>`;
      }).join("")}</div>
      <p class="verdict-line">Shares rated <b>Buy</b> beat the average share ${sc.buy_beat}% of the time (by ${sgn(sc.buy_ex, 2)} on average over 60 sessions); shares rated <b>Sell</b> only ${sc.sell_beat}% (${sgn(sc.sell_ex, 2)}). Rank correlation with the next 60 sessions: ${fmt(sc.ic, 3)} on average (0 = no skill), by year ${Object.entries(sc.ic_years).map(([y, v]) => `${y.slice(2)}: ${fmt(v, 2)}`).join(", ")}.</p>`;

    // live record
    const L = P.live;
    // robustness: the record re-run with other model seeds, and one change at a time (scripts/robustness.py)
    const Rb = P.robustness, rb = $("rec-robust");
    rb.hidden = !(Rb && Rb.spread);
    if (Rb && Rb.spread) {
      const sp = Rb.spread, split = +(Rb.split || "2021").slice(0, 4);
      const row = (lab, r, cls = "") => `<tr class="${cls}"><td>${lab}</td><td class="n">${fmt(r.cagr)}%</td><td class="n neg">${fmt(r.maxdd, 0)}%</td><td class="n">${sgn(r.early)}</td><td class="n">${sgn(r.late)}</td><td class="n">${r.trades}</td></tr>`;
      rb.innerHTML = `<div class="card-h"><h2>How much of this is luck?</h2><span class="hint">the whole walk-forward record re-run · data to ${fdate(Rb.data_to)}</span></div>
        <p>The stock model has a random element (which training rows it holds back to decide when to stop learning). Re-running the whole record ${Rb.n_seeds} times, each with a different random seed: the middle run made <b>${fmt(sp.cagr.median)}% a year</b>, the middle 80% of runs ${fmt(sp.cagr.p10)}% to ${fmt(sp.cagr.p90)}% (all runs ${fmt(sp.cagr.min)}% to ${fmt(sp.cagr.max)}%); the worst fall was ${fmt(sp.maxdd.median, 0)}% in the middle run (${fmt(sp.maxdd.min, 0)}% to ${fmt(sp.maxdd.max, 0)}%). Read the plan's ${fmt(s.plan.cagr)}% with that error bar.</p>
        <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Run</th><th class="n">A year</th><th class="n">Worst fall</th><th class="n">${esc(String(Rb.from || "").slice(0, 4))}–${split - 1}</th><th class="n">${split} on</th><th class="n">Trades</th></tr></thead><tbody>` +
        (Rb.seed0 ? row("The plan (seed 0)", Rb.seed0, "on") : "") + Rb.variants.map((v) => row(esc(v.label), v)).join("") +
        `</tbody></table></div><p class="foot-note">Each variant changes one thing and keeps the rest of the plan. They are here to show what the result depends on, not to pick the best one: the plan's rules stay as they are, because choosing the best row after the fact would only fit the past.</p>`;
    }

    $("rec-live").innerHTML = `<div class="card-h"><h2>Live record</h2><span class="hint">what the plan said each day, saved as it happened (data/plan-log.csv) · hindsight can't touch it</span></div>` +
      (L.rows && L.rows.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Date</th><th class="n">Invested</th><th class="n">NEPSE</th><th>Held</th><th>Sell</th><th>Buy</th></tr></thead><tbody>` +
        L.rows.slice().reverse().slice(0, 30).map((r) => `<tr><td>${fdate(r.date)}</td><td class="n">${Math.round(r.invested * 100)}%</td><td class="n">${fmt(r.nepse, 2)}</td><td style="white-space:normal">${r.holdings.map(symLink).join(", ") || '<span class="hint">cash</span>'}</td><td>${r.sell.map((x) => symLink(x.split(":")[0])).join(", ")}</td><td>${r.buy.map(symLink).join(", ")}</td></tr>`).join("") +
        `</tbody></table></div><p class="foot-note">Logged since ${fdate(L.first)} (${L.n} trading days). NEPSE since then: ${sgn(L.nepse_since)}.</p>` : '<p class="hint">The first day will be logged after the next trading day.</p>');

    // recent trades
    $("rec-recent").innerHTML = `<div class="card-h"><h2>Latest closed trades</h2></div><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Share</th><th>Bought</th><th class="n">Price</th><th>Sold</th><th class="n">Price</th><th class="n">Return</th><th class="n">Held</th><th>Why sold</th></tr></thead><tbody>` +
      R.recent.map((x) => `<tr><td class="sym">${symLink(x.sym)}<span class="sub">${esc(x.sector || "")}</span></td><td>${fdate(x.buy_date)}</td><td class="n">${fmt(x.buy, 2)}</td><td>${fdate(x.sell_date)}</td><td class="n">${fmt(x.sell, 2)}</td><td class="n">${sgn(x.ret)}</td><td class="n">${x.days} s</td><td>${esc(WHY[x.why] || x.why)}</td></tr>`).join("") + "</tbody></table></div>";
  }

  // ------------------------------------------------------------------ HOW IT WORKS
  // The Elliott wave section: the rules and their walk-forward record, from plan.json (data/research/elliott.json).
  function howEw() {
    const E = P.elliott;
    if (!E || !E.evidence) return "";
    const degs = Object.keys(E.evidence);
    const cell = (b) => (b && fin(b.x60) ? sgn(b.x60) : "–");
    const rows = degs.map((d) => {
      const b = E.evidence[d].bias;
      return `<tr><td>${EW_NAME[d] || esc(d)}</td><td class="n">${cell(b["1"].all)}</td><td class="n">${cell(b["-1"].all)}</td>` +
        `<td class="n">${cell(b["1"].early)} / ${cell(b["-1"].early)}</td><td class="n">${cell(b["1"].late)} / ${cell(b["-1"].late)}</td></tr>`;
    }).join("");
    // states that pointed the same way, by at least 1 point, in both halves
    const steady = [];
    for (const d of degs) {
      for (const [k, v] of Object.entries(E.evidence[d].states)) {
        const a = v.early && v.early.x60, b = v.late && v.late.x60;
        if (fin(a) && fin(b) && Math.sign(a) === Math.sign(b) && Math.min(Math.abs(a), Math.abs(b)) >= 1 && v.all.n >= 1000)
          steady.push({ d, k, a, b, n: v.all.n });
      }
    }
    steady.sort((p, q) => Math.abs(q.a + q.b) - Math.abs(p.a + p.b));
    const split = (E.split || "2021").slice(0, 4), ev = E.evaluated || {};
    return `
      <h2 id="how-ew">Elliott waves (experimental, not part of the plan)</h2>
      <p>The Stock and Market charts can draw an Elliott wave count at three sizes of swing (minor, intermediate, primary). It is made by fixed rules, the same for every share, using only prices known on the day:</p>
      <ol>
        <li><b>Swings.</b> A swing ends when the close turns back by more than a set amount from its extreme. The amount follows each share's own volatility (a typical 20-session move over the last two years) times the degree's multiplier, so a calm bank and a jumpy hydropower share get comparable swings. The newest swing is still live.</li>
        <li><b>Patterns.</b> The last swings are tested as a five-wave move (1–5) or a five-wave move followed by an A-B-C pullback, up or down. Elliott's hard rules must hold (wave 2 never undoes all of wave 1, wave 3 is never the shortest, wave 4 stays out of wave 1's range, B doesn't pass the start of A). Survivors are scored by the usual Fibonacci ratios and the alternation of waves 2 and 4, measured in % terms; the best count is drawn.</li>
        <li><b>What it implies.</b> Each count gives a direction, a target (e.g. wave 3 = 1.618 × wave 1) and the price that would prove it wrong.</li>
      </ol>
      <p>The same rules were run on ${ev.step === 1 ? "every session" : `every ${ev.step || 5}th session`} since ${esc((E.eval_from || "2014").slice(0, 4))} for every share${fin(ewSamples(degs[0])) ? ` (${fmt(ewSamples(degs[0]), 0)} share-days at each degree)` : ""}. Average return over the next 60 sessions compared with the average share that day, when the count pointed up vs down:</p>
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Degree</th><th class="n">Count up</th><th class="n">Count down</th><th class="n">Before ${split}: up / down</th><th class="n">${split} on: up / down</th></tr></thead><tbody>${rows}</tbody></table></div>
      <p>If the counts had an edge, "count up" would be clearly above "count down" in both periods. It isn't: the differences are fractions of a percent and change sign. That is why the plan doesn't use them.${steady.length ? ` A few states did point the same way in both periods: ${steady.slice(0, 5).map((x) => `${(EW_NAME[x.d] || x.d).toLowerCase()} ${esc(ewText(x.k).replace(/^W/, "w"))} (${sgn(x.a)} then ${sgn(x.b)})`).join("; ")}. The table on each share's page shows its state's record.` : ""} Use the count as a map of the swings and of the levels that matter, not as a buy or sell signal.</p>
`;
  }

  function renderHow() {
    const r = P.rules, R = P.record, s = R.summary;
    $("how").innerHTML = `
      <h2>The plan in three rules</h2>
      <ol>
        <li><b>How much to invest: the market stance.</b> Every evening we measure <em>money flow</em>: of all the money traded on NEPSE over the last ${r.mf.join(", ")} sessions, how much went into shares that closed up rather than down. Each of the three readings turns <b>bullish above ${Math.round(r.on * 100)}%</b> and <b>bearish below ${Math.round(r.off * 100)}%</b>; in between it keeps its last state, so it doesn't flip-flop. Invest one third for each bullish reading: <b>0%, 33%, 67% or 100%</b>.</li>
        <li><b>What to own: the score.</b> Every share with enough history and trading gets a score from 0 to 100 (its rank among about ${P.stocks.filter((x) => fin(x.score)).length} rated shares). Half of it is four plain readings: the 12-month trend, the sector's strength, buying pressure (turnover on up days vs down days) and size (smaller shares have done better here). The other half is a machine-learning model that ranks the next ${r.horizon} sessions from 27 readings and the market's state; it is retrained every quarter on outcomes it could have known then. The score averages the last 4 weekly readings (about a month), so ratings don't flip from week to week. <b>Buy ≥ ${r.buy_at}, Hold ${r.sell_below}–${r.buy_at - 1}, Sell &lt; ${r.sell_below}.</b></li>
        <li><b>When to buy and sell.</b> Keep ${r.slots} slots of 10% each, at most ${r.sector_cap} shares per sector. Fill empty slots with the highest-scored Buy shares. Once a month (every ${r.review} sessions) sell holdings rated Sell. Sell any share whose close falls ${Math.round(r.trail * 100)}% under its highest close since you bought it. When the stance drops, sell your lowest-scored holdings first; when it rises, buy the top-rated.</li>
      </ol>
      <div class="box">Act at the next session's open after the signal. Expect about ${fmt(R.trades.n / ((new Date(R.to) - new Date(R.from)) / 3.156e10), 0)} trades a year, a typical hold of ${R.trades.median_days} sessions (≈${Math.round(R.trades.median_days / 20)} month${Math.round(R.trades.median_days / 20) === 1 ? "" : "s"}), and to be in shares about ${R.exposure}% of the time.</div>

      <h2>How the rules were chosen</h2>
      <p>We tested on every NEPSE share from 2013 to ${R.to.slice(0, 4)} (prices adjusted for bonus and rights shares, decisions at the close, trades at the next open, 0.5% cost per trade). What held up:</p>
      <ul>
        <li><b>Timing the market by money flow was the most reliable gain.</b> For every way of picking shares we tried, holding cash while money flow was weak raised the return and roughly halved the worst fall (from about −55% to about −25%). Nearby settings (10 to 20 sessions, a 3 to 8 point dead band) all gave similar results, so the rule isn't a lucky fit.</li>
        <li><b>On NEPSE, no single reading picks winners reliably</b>: textbook momentum worked in 2013–2016 and stopped after 2018; low volatility helps in falling markets and hurts in rallies. Blending a few plain readings with a model that knows the market's state was steadier than any one of them.</li>
        <li><b>Rules we dropped:</b> Elliott waves (see below), crossovers and most chart patterns didn't beat the average share in out-of-sample tests; very short holds (under a month) lost their edge to trading costs.</li>
        <li><b>Spreading the money costs some return.</b> In the Dec 2026 study, 5 bigger slots or no sector limit made more (about 26–28% a year, in both halves of the period) with a similar worst fall. The plan keeps ${r.slots} slots and at most ${r.sector_cap} per sector on purpose: a concentrated portfolio's result rests on a few shares or one sector. <code>scripts/plan_study.py</code> in the repository re-runs every comparison.</li>
      </ul>
      <p>Since ${fdate(R.from)} the rules made <b>${fmt(s.plan.cagr)}% a year</b> with a worst fall of <b>${fmt(s.plan.maxdd, 0)}%</b>. The same share picks, always fully invested, made ${fmt(s.always.cagr)}% (worst fall ${fmt(s.always.maxdd, 0)}%), and the NEPSE index ${fmt(s.nepse.cagr)}% (worst fall ${fmt(s.nepse.maxdd, 0)}%). See the <a href="#record">track record</a> for every year and every trade.</p>

      <h2>What to keep in mind</h2>
      <ul>
        <li><b>It will be wrong often.</b> About ${100 - R.trades.win}% of trades lose money; the plan wins because the winners are bigger. Some years it trails the index (look at the year table), usually when the market rises fast from a low before money flow confirms.</li>
        <li><b>Results vary a lot by period.</b> ${R.halves.map((h) => `${esc(h.label)}: ${fmt(h.plan)}% a year (NEPSE ${fmt(h.nepse)}%)`).join("; ")}. Recent years: ${R.years.slice(-2).map((y) => `${y.y} ${sgn(y.plan)}`).join(", ")}.</li>
        <li><b>It sees only prices and turnover.</b> No earnings, dividends, NRB policy, interest rates or news. Check a share's fundamentals and news before you buy; the plan is a filter and a discipline, not a guarantee.</li>
        <li><b>Smaller shares move more.</b> The score leans towards less-traded shares. Every rated share trades at least Rs ${r.liq_min_lakh} lakh a day, but buy with limit orders and don't put more than a slot (10%) in any one share.</li>
        <li><b>Taxes and dividends</b> aren't in the numbers: capital-gains tax (7.5% for holdings under a year for individuals) lowers the result; cash dividends and interest on idle cash raise it.</li>
        <li><b>The past is not the future.</b> The live record on the Track record page is the honest test: it is saved every day and never rewritten.</li>
      </ul>

${howEw()}
      <h2>Every day, in two minutes</h2>
      <ol>
        <li>Open <a href="#today">Today</a>: read the stance and the "Do this" box.</li>
        <li>Keep <a href="#portfolio">My portfolio</a> up to date (it stays in your browser). It tells you what to sell, how much to invest and which shares fill empty slots.</li>
        <li>Once a month, sell holdings rated Sell and fill empty slots. In between, act only on stops and stance changes.</li>
      </ol>`;
  }

  // ------------------------------------------------------------------ boot
  // "#market" (this site until Dec 2026) and the earlier site's "#key=value" hashes:
  // breadth keys open the Market page, "v=stock&q=SYM" opens that share here,
  // anything else Today.
  function legacyHash() {
    const h = location.hash.slice(1);
    if (h === "market" || h.startsWith("market/")) { location.replace("market/"); return true; }
    if (!h.includes("=") || VIEWS.includes(h.split(/[/?]/)[0])) return false;
    const p = new URLSearchParams(h), v = p.get("v");
    if (v === "stock" && p.get("q")) { location.replace("#stock/" + encodeURIComponent(p.get("q").toUpperCase())); return false; }
    const breadthKeys = ["mf", "deb", "adl", "s", "adj", "r", "ma", "p", "sec", "sig", "per"];
    if (v === "market" || (!v && breadthKeys.some((k) => p.has(k)))) {
      p.delete("v"); p.delete("q");
      const rest = p.toString();
      location.replace("market/" + (rest ? "#" + rest : ""));
      return true;
    }
    history.replaceState(null, "", location.pathname + location.search);
    return false;
  }

  async function boot() {
    if (legacyHash()) return;
    try {
      P = await getJSON("data/plan.json");
    } catch (e) {
      $("boot").textContent = "Could not load today's plan (" + e.message + "). Try again in a minute.";
      return;
    }
    BY = {};
    for (const r of P.stocks) BY[r.s] = r;
    $("find-list").innerHTML = P.stocks.map((r) => `<option value="${esc(r.s)}">${esc(r.sec)}</option>`).join("");
    const age = Math.round((Date.now() - new Date(P.as_of + "T15:00:00+05:45")) / 864e5);
    $("asof").textContent = `Prices to ${fdate(P.as_of)}`;
    if (age > 4) {
      $("asof").classList.add("old");
      $("stale").hidden = false;
      $("stale").innerHTML = `⚠ The newest prices are from <b>${fdate(P.as_of)}</b>, ${age} days ago. If NEPSE has traded since, the daily update may have failed; treat today's actions with care.`;
    }
    $("boot").hidden = true;
    route();
  }
  boot();
})();
