import "./style.css";
import { clearCharts } from "./charts";
import { day, esc, h, hideTip, type Range, RANGES, seg, state, store, svg, TF_NAME, TF_SHORT, TFS } from "./core";
import { load, type Meta, type Row } from "./data";
import { investor } from "./pages/investor";
import { market } from "./pages/market";
import { portfolio } from "./pages/portfolio";
import { screener } from "./pages/screener";
import { signals } from "./pages/signals";
import { stock } from "./pages/stock";
import { trader } from "./pages/trader";

type Page = (root: HTMLElement, arg?: string) => Promise<void>;
const PAGES: Record<string, { name: string; icon: string; run: Page }> = {
  market: { name: "Market", icon: '<path d="M4 20V9M10 20V4M16 20v-8M22 20H2"/>', run: market },
  trader: { name: "Trader", icon: '<path d="M7 3v4m0 8v6M4 7h6v8H4zM17 3v7m0 7v4M14 10h6v7h-6z"/>', run: trader },
  investor: { name: "Investor", icon: '<path d="M3 21h18M5 21V10m5 11V10m4 11V10m5 11V10M3 10l9-6 9 6z"/>', run: investor },
  stock: { name: "Stock", icon: '<path d="M3 17l5-6 4 4 8-10M15 5h5v5"/>', run: stock },
  screener: { name: "Screener", icon: '<path d="M3 5h18l-7 8v6l-4 2v-8z"/>', run: screener },
  portfolio: { name: "Portfolio", icon: '<path d="M3 8h18v12H3zM8 8V5h8v3M3 13h18"/>', run: portfolio },
  signals: { name: "Signals", icon: '<path d="M12 20v-7M8.5 9.5a5 5 0 0 1 7 0M5.5 6.5a9 9 0 0 1 13 0"/><circle cx="12" cy="12" r="1.5"/>', run: signals },
};
const main = document.getElementById("main")!, top = document.getElementById("top")!, foot = document.getElementById("foot")!;
const route = (): [string, string | undefined] => { const [p, a] = location.hash.replace(/^#\/?/, "").split("/"); return PAGES[p] ? [p, a ? decodeURIComponent(a) : undefined] : ["market", undefined]; };

function age(m: Meta) {
  // sessions are Monday to Friday; count the weekdays since the data's day, as seen in Kathmandu after the usual update time
  const now = new Date(Date.now() + (5 * 60 + 45) * 6e4), d = new Date(m.as_of + "T00:00:00Z");
  let n = 0;
  for (d.setUTCDate(d.getUTCDate() + 1); d.getTime() + 18.5 * 36e5 < now.getTime(); d.setUTCDate(d.getUTCDate() + 1)) if (d.getUTCDay() % 6) n++;
  return n;
}
function header(m: Meta, rows: Row[], page: string) {
  const old = age(m), cls = m.status && !m.status.ok ? "old" : old > 3 ? "old" : old > 0 ? "stale" : "";
  const src = [["Prices", day(m.sources.prices)], ["Broker trades", day(m.sources.brokers)], ["Company reports", m.sources.fundamentals ?? "missing"], ["Strategy tests", day(m.sources.tests)]];
  const input = h("input", { type: "search", placeholder: innerWidth < 600 ? "Search" : "Find a share", "aria-label": "Find a share", autocomplete: "off", spellcheck: "false" }) as HTMLInputElement, hits = h("div", { class: "hits", hidden: true });
  let at = 0;
  const go = (s: string) => { input.value = ""; hits.hidden = true; input.blur(); if (page === "trader" || page === "investor") { state.sym = s; store.set("nd-sym", s); render(); } else location.hash = `#/stock/${encodeURIComponent(s)}`; };
  const find = () => {
    const q = input.value.trim().toLowerCase(), f = q ? rows.filter((r) => r.s.toLowerCase().includes(q) || (r.n ?? "").toLowerCase().includes(q)).sort((a, b) => +b.s.toLowerCase().startsWith(q) - +a.s.toLowerCase().startsWith(q) || (b.t20 ?? 0) - (a.t20 ?? 0)).slice(0, 9) : [];
    at = Math.min(at, Math.max(0, f.length - 1));
    hits.hidden = !f.length;
    hits.replaceChildren(...f.map((r, i) => h("a", { href: `#/stock/${r.s}`, class: i === at ? "sel" : "", onmousedown: (e: Event) => { e.preventDefault(); go(r.s); }, onclick: (e: Event) => e.preventDefault() }, h("b", {}, r.s), h("span", {}, r.n ?? ""))));
    return f;
  };
  input.addEventListener("input", () => { at = 0; find(); });
  input.addEventListener("blur", () => { hits.hidden = true; });
  input.addEventListener("keydown", (e) => { const f = find(); if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); at = Math.max(0, Math.min(f.length - 1, at + (e.key === "ArrowDown" ? 1 : -1))); find(); } else if (e.key === "Enter" && f[at]) go(f[at].s); else if (e.key === "Escape") input.blur(); });
  const dark = document.documentElement.dataset.theme !== "light";
  const set = (k: "tf" | "range") => (v: string) => { (state as Record<string, string>)[k] = v; store.set(`nd-${k}`, v); render(); };
  top.replaceChildren(
    h("div", { class: "bar" }, h("a", { class: "brand", href: "#/market" }, svg('<path d="M2 1l17 10H9l9 12H2z"/>', "0 0 20 24") as unknown as Node, "NEPSE Desk"),
      h("nav", { class: "nav", "aria-label": "Pages" }, Object.entries(PAGES).map(([k, p]) => h("a", { href: `#/${k}`, "aria-current": k === page ? "page" : undefined }, svg(p.icon) as unknown as Node, p.name))),
      h("div", { class: "tools" }, h("div", { class: "find" }, input, hits), h("button", { class: "icon", type: "button", "aria-label": dark ? "Use the light theme" : "Use the dark theme", onclick: () => { const t = dark ? "light" : "dark"; document.documentElement.dataset.theme = t; store.set("nd-theme", t); render(); } }, svg(dark ? '<circle cx="12" cy="12" r="4"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10l2 2M5 19l2-2M17 7l2-2"/>' : '<path d="M20 14A8.5 8.5 0 0 1 10 4a8.5 8.5 0 1 0 10 10z"/>') as unknown as Node))),
    h("div", { class: "sub" }, h("div", { class: "bar" }, h("span", { class: "note dim" }, "Bars"), seg(TFS, state.tf, set("tf"), "Timeframe", (t) => TF_SHORT[t]), h("span", { class: "note dim" }, "Period"), seg(RANGES, state.range as Range, set("range"), "Period shown"),
      m.forming[state.tf] ? h("span", { class: "pill", tip: `The current ${TF_NAME[state.tf].replace("ly", "")} is not finished. Its bar is drawn, but theories only use finished bars, the last being ${day(m.closed[state.tf])}.` }, h("i", { class: "k y" }), "bar still forming") : null,
      h("div", { class: "asof", tabindex: "0", tip: `<b>${old ? `${old} trading day${old > 1 ? "s" : ""} behind, or the market was closed` : "Up to date"}</b><br>${src.map(([a, b]) => `${a}: ${esc(b)}`).join("<br>")}<br>Built ${esc(m.generated.replace("T", " ").slice(0, 16))} Nepal time${m.status && !m.status.ok ? `<br><b>${esc(m.status.message)}</b>` : ""}` }, h("i", { class: `dot ${cls}` }), h("span", {}, m.status && !m.status.ok ? "Update failed, showing " : "Data as of ", h("b", {}, day(m.as_of)))))));
}

let turn = 0;
async function render() {
  const me = ++turn, [page, arg] = route();
  hideTip();
  try {
    const [m, st] = await Promise.all([load.meta(), load.stocks()]);
    if (me !== turn) return;
    if (arg) state.sym = arg;
    document.title = `${page === "stock" ? state.sym : PAGES[page].name} | NEPSE Desk`;
    header(m, st.rows, page);
    const box = document.createElement("div"), y = scrollY, same = main.dataset.page === page;
    clearCharts();
    main.replaceChildren(box);
    main.dataset.page = page;
    box.style.display = "contents";
    await PAGES[page].run(box, arg);
    if (me !== turn) return;
    box.querySelectorAll<HTMLElement>(".card").forEach((c, i) => c.style.setProperty("--n", String(Math.min(i, 12))));
    scrollTo(0, same ? y : 0);
    foot.replaceChildren(h("span", {}, "Prices, reports and dividends: ShareSansar. Broker trades: NEPSE floorsheet archive."), h("span", {}, "For my own use. Not investment advice."));
  } catch (e) {
    console.error(e);
    if (me === turn) main.replaceChildren(h("div", { class: "empty", role: "alert" }, "This page could not load its data. Check your connection and reload."));
  }
}
addEventListener("hashchange", render);
addEventListener("nd-render", render);
document.fonts?.ready.then(render);
