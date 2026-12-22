// State, formatting, tooltips and tiny DOM helpers shared by every page.
import type { BadgeName, Num, TF } from "./data";

export const TFS: TF[] = ["D", "W", "M"];
export const TF_NAME: Record<TF, string> = { D: "daily", W: "weekly", M: "monthly" };
export const TF_SHORT: Record<TF, string> = { D: "1D", W: "1W", M: "1M" };
export const RANGES = ["1W", "1M", "3M", "6M", "1Y", "3Y", "5Y", "All"] as const;
export type Range = (typeof RANGES)[number];

const store = {
  get(k: string) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* private window: settings last for this visit */ } },
};
export { store };
const pick = <T extends string>(k: string, all: readonly T[], d: T): T => { const v = store.get(k) as T; return all.includes(v) ? v : d; };
export const state = { tf: pick("nd-tf", TFS, "D"), range: pick("nd-range", RANGES, "3M"), sym: store.get("nd-sym") || "NABIL" };

export type Child = Node | string | null | undefined | false;
export function h(tag: string, attrs: Record<string, unknown> = {}, ...kids: (Child | Child[])[]): HTMLElement {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v as EventListener);
    else if (k === "tip") tip(e, v as string | (() => string));
    else e.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of kids.flat()) if (c) e.append(c);
  return e;
}
export const svg = (body: string, box = "0 0 24 24") => { const t = document.createElement("template"); t.innerHTML = `<svg viewBox="${box}" aria-hidden="true">${body}</svg>`; return t.content.firstChild as SVGElement; };
export const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

// ---- numbers. NEPSE readers think in lakh, crore and arba.
export const ok = (x: Num | undefined): x is number => typeof x === "number" && Number.isFinite(x);
const MINUS = "\u2212", DASH = "\u2013";
const fix = (x: number, d: number) => x.toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d }).replace("-", MINUS);
export const num = (x: Num | undefined, d = 0) => (ok(x) ? fix(x, d) : DASH);
export const price = (x: Num | undefined) => (ok(x) ? fix(x, x >= 1000 ? 0 : 1) : DASH);
export const pct = (x: Num | undefined, d = 1, sign = true) => (ok(x) ? (sign && x > 0 ? "+" : "") + fix(100 * x, d) + "%" : DASH);
export const short = (x: Num | undefined) => {
  if (!ok(x)) return DASH;
  const a = Math.abs(x);
  return a >= 1e9 ? fix(x / 1e9, 2) + " Arba" : a >= 1e7 ? fix(x / 1e7, a >= 1e8 ? 0 : 1) + " Cr" : a >= 1e5 ? fix(x / 1e5, 1) + " L" : a >= 1e3 ? fix(x / 1e3, 1) + "K" : fix(x, 0);
};
export const dir = (x: Num | undefined) => (!ok(x) || x === 0 ? "" : x > 0 ? "up" : "down");
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const iso = (t: number) => `${Math.floor(t / 1e4)}-${String(Math.floor(t / 100) % 100).padStart(2, "0")}-${String(t % 100).padStart(2, "0")}`;
export const day = (d: string | number | null | undefined, y = true) => {
  if (!d) return DASH;
  const [a, b, c] = (typeof d === "number" ? iso(d) : d).split("-").map(Number);
  return `${c} ${MON[b - 1]}${y ? " " + a : ""}`;
};
export function rangeStart(last: number, r: Range): number {
  if (r === "All") return 0;
  const d = new Date(iso(last) + "T00:00:00Z");
  if (r === "1W") d.setUTCDate(d.getUTCDate() - 7);
  else d.setUTCMonth(d.getUTCMonth() - { "1M": 1, "3M": 3, "6M": 6, "1Y": 12, "3Y": 36, "5Y": 60 }[r]);
  return +d.toISOString().slice(0, 10).replaceAll("-", "");
}

// ---- one tooltip for the whole site
const tipBox = () => document.getElementById("tip")!;
export function showTip(html: string, x: number, y: number) {
  const t = tipBox();
  t.innerHTML = html;
  t.hidden = false;
  const r = t.getBoundingClientRect();
  t.style.left = Math.max(8, Math.min(x + 14, innerWidth - r.width - 8)) + "px";
  t.style.top = (y + 16 + r.height > innerHeight - 8 ? Math.max(8, y - r.height - 12) : y + 16) + "px";
}
export const hideTip = () => { tipBox().hidden = true; };
export function tip(e: Element, text: string | (() => string)) {
  const f = () => (typeof text === "function" ? text() : text);
  e.addEventListener("pointermove", (ev) => { const p = ev as PointerEvent; if (p.pointerType !== "touch") showTip(f(), p.clientX, p.clientY); });
  e.addEventListener("pointerleave", hideTip);
  e.addEventListener("focus", () => { if (e.matches(":focus-visible")) { const r = e.getBoundingClientRect(); showTip(f(), r.left, r.bottom - 12); } });
  e.addEventListener("blur", hideTip);
  e.addEventListener("click", (ev) => { const p = ev as PointerEvent; if (p.pointerType === "touch") showTip(f(), p.clientX, p.clientY); });
}

// ---- cards
export interface CardOpts { info?: string; note?: Child; right?: Child | Child[]; height?: number; cls?: string }
export function card(title: string, span: number, o: CardOpts = {}): { el: HTMLElement; body: HTMLElement } {
  const body = h("div", { class: "plot" });
  if (o.height) { body.style.height = o.height + "px"; body.style.flex = "none"; }
  const el = h("section", { class: `card c${span} ${o.cls ?? ""}`, "aria-label": title },
    h("header", {}, h("h2", {}, title), o.info ? h("button", { class: "i", "aria-label": `About: ${title}`, tip: o.info }, "?") : null, o.note ? h("span", { class: "note" }, o.note) : null, o.right ? h("div", { class: "right" }, o.right) : null), body);
  return { el, body };
}
export const empty = (msg: string) => h("div", { class: "empty" }, msg);
export function seg<T extends string>(items: readonly T[], now: T, set: (v: T) => void, label: string, name: (v: T) => string = (v) => v) {
  return h("div", { class: "seg", role: "group", "aria-label": label }, items.map((v) => h("button", { type: "button", "aria-pressed": String(v === now), onclick: () => set(v) }, name(v))));
}

// ---- badges: an icon and a word, never colour alone
const ICON: Record<BadgeName, string> = {
  proven: '<path d="M12 2l8 3v6c0 5-3.4 9-8 11-4.6-2-8-6-8-11V5z" fill="currentColor"/><path d="M8 12l3 3 5-6" stroke="var(--surface)" stroke-width="2.2" fill="none"/>',
  weak: '<path d="M3 14c3-5 6-5 9 0s6 5 9 0" stroke="currentColor" stroke-width="2.6" fill="none" stroke-linecap="round"/>',
  failed: '<path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/>',
  short: '<circle cx="12" cy="12" r="8.5" stroke="currentColor" stroke-width="2" fill="none"/><path d="M12 7v5l3 2" stroke="currentColor" stroke-width="2" fill="none"/>',
};
export const BADGE: Record<BadgeName, { name: string; text: string }> = {
  proven: { name: "Proven", text: "Beat NEPSE and the average liquid share after all costs, in both halves of the test, and survived a check for lucky finds." },
  weak: { name: "Weak", text: "Ahead of NEPSE and the average share overall, but not in both halves, or possibly by luck." },
  failed: { name: "Failed", text: "Did not beat NEPSE and the average liquid share after costs." },
  short: { name: "Not enough history", text: "Too few trades or years on this timeframe to judge." },
};
export function badge(b: BadgeName, long = true) {
  return h("span", { class: `badge ${b}`, tip: `<b>${BADGE[b].name}</b><br>${BADGE[b].text}` }, svg(ICON[b]) as unknown as Node, long ? BADGE[b].name : null);
}
export const link = (s: string) => h("a", { href: `#/stock/${encodeURIComponent(s)}` }, s);
