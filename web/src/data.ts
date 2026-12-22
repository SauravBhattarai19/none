// Shapes of the generated JSON files and small cached loaders.
export type TF = "D" | "W" | "M";
export type Num = number | null;
export interface TfRead { tr: Num; rsi: Num; atr: Num; hi: Num; vr: Num; adx: Num; cmf: Num; rs: Num; acc: Num; sq: boolean; on: number[]; new: number[] }
export interface Row {
  s: string; n: string; sec: string; p: number; chg: Num; traded: boolean; last: string; liq: boolean; mcap: Num; t20: Num; ret: Num[]; spark: Num[];
  eps: Num; pe: Num; pb: Num; bvps: Num; roe: Num; roa: Num; npl: Num; car: Num; cd: Num; solvency: Num; cash_yield: Num; paid_years: Num;
  fv_low: Num; fv_mid: Num; fv_high: Num; fv_pe: Num; fv_pb: Num; fv_graham: Num; sector_pe: Num; sector_pb: Num;
  quality: Num; s_value: Num; s_profit: Num; s_health: Num; s_dividend: Num; s_growth: Num; s_strength: Num; period: string | null;
  vol: Num; beta: Num; dd: Num; var: Num; obs: number; tf: Record<TF, TfRead>;
}
export interface Stocks { ranges: string[]; theories: string[]; rows: Row[] }
export interface Bars {
  t: number[]; o: number[]; h: number[]; l: number[]; c: number[]; v: number[];
  ma1: Num[]; ma2: Num[]; ma3: Num[]; bbu: Num[]; bbl: Num[]; st: Num[]; st_up: number[]; rsi: Num[]; macd: Num[]; macds: Num[]; atr: Num[];
  levels: [number, number, "S" | "R"][]; profile: { lo: number; hi: number; bins: number[] } | null; poc?: Num; vah?: Num; val?: Num;
  hold: Record<string, [number, number][]>; patterns: [string, number, number, number, number][]; candles?: [number, number][];
}
export interface Flow { buy: [number, number, number][]; sell: [number, number, number][]; vol: number; score: number }
export interface Share {
  s: string; n?: string; name: string; sector: string; tf: Record<TF, Bars>; flows: Record<string, Flow>; accum: { t: number[]; v: Num[] } | null;
  metrics: { k: string; label: string; unit: string; up: boolean | null; line: Num; v: Num; med: Num }[];
  dividends: { y: string; b: Num; c: Num; d: string | null }[]; rights: { r: Num; d: string | null; p: Num }[]; quarters: number;
}
export interface Breadth { t: number[]; fast: Num[]; slow: Num[]; up: number[]; down: number[]; hi: number[]; lo: number[]; names: [number, number] }
export interface Market {
  index: Record<TF, { t: number[]; o: number[]; h: number[]; l: number[]; c: number[]; v: number[]; ma1: Num[]; ma3: Num[] }>;
  index_ret: Record<string, Num>; chg: number; breadth: Record<TF, Breadth>; gauge: { value: number; parts: Record<string, number> };
  sectors: { n: string; ret: Num[]; t: number; above: Num; count: number }[]; rrg: Record<TF, Record<string, [number, number][]>>;
  months: { m: string[]; rows: Record<string, Num[]> }; turnover: { t: number[]; v: Num[] }; adv: number; dec: number; same: number;
  regime: { label: "bull" | "sideways" | "bear"; since: string; history: { t: number[]; v: number[] }; after20: Record<string, { n: number; up: Num; median: Num }> };
  fan: Record<string, { low: number; high: number; level: number; coverage: number; n: number }>;
}
export type BadgeName = "proven" | "weak" | "failed" | "short";
export interface Stat { cagr?: Num; sharpe?: Num; maxdd?: Num; vol?: Num }
export interface Result extends Stat {
  badge: BadgeName; from: string | null; invested: number; basket: Num; nepse: Num; halves: Num[]; halves_basket: Num[]; halves_nepse: Num[]; stepm: boolean;
  years: Record<string, number>; trades: { n: number; win?: number; avg?: number; q?: number[]; days?: number; gain?: number; loss?: number };
}
export interface Forward { year: number; nepse: number; basket: number; proven: { n: number; ret: Num }; weak: { n: number; ret: Num }; failed: { n: number; ret: Num } }
export interface Theories {
  defs: Record<string, { name: string; family: string; rule: string; source: string }>; params: Record<TF, Record<string, number>>; results: Record<string, Result>;
  bench: { basket: Stat; nepse: Stat; from: string; split: string }; curves: { t: number[]; v: Record<string, Num[]> };
  overfit: { tried: number; best: string; dsr: Num; pbo: Num }; forward: Forward[] | null;
  search: { tuned_better: number; of: number; results: Record<string, { tuned: Stat; textbook: Stat }> } | null;
}
export interface Judged { all: Stat; halves: Num[] }
export interface Models {
  regime: { beats: Record<string, boolean>; from: string; tests: Record<string, Record<string, Stat>> }; volatility: { model: string; qlike: Record<string, number>; today: number };
  ranker: { passes: boolean; from: string; model: Judged; nepse: Judged; basket: Judged; momentum: Judged; ic: number; top: string[] };
  weights: { results: Record<string, Stat>; better_risk: string[]; from: string };
}
export interface Signals { rows: { s: string; tf: TF; theory: string; date: string | null; price: number; atr: Num }[] }
export interface Meta {
  as_of: string; generated: string; forming: Record<TF, boolean>; closed: Record<TF, string>; sources: Record<string, string | null>;
  missing: { fundamentals: number; shares: number };
  fees: { slabs: [number, number][]; min: number; sebon: number; dp: number; tax_short: number; tax_long: number; side: number }; limit: number;
  badge_rule: Record<string, number>; status?: { ok: boolean; message: string };
}
export interface Returns { t: number[]; nepse: Num[]; r: Record<string, Num[]> }

const cache = new Map<string, Promise<unknown>>();
let version = "";
export function get<T>(name: string): Promise<T> {
  let p = cache.get(name);
  if (!p) {
    p = fetch(`./data/${name}.json${version ? `?v=${version}` : ""}`, version ? {} : { cache: "no-cache" }).then((r) => {
      if (!r.ok) throw new Error(`${name}: ${r.status}`);
      return r.json();
    });
    p.catch(() => cache.delete(name));
    cache.set(name, p);
  }
  return p as Promise<T>;
}
export const load = {
  meta: async () => {
    const m = await get<Meta>("meta");
    if (!version) { version = m.generated.replace(/\D/g, ""); try { const r = await fetch("./data/status.json", { cache: "no-cache" }); if (r.ok) m.status = await r.json(); } catch { /* local build: no status yet */ } }
    return m;
  },
  stocks: () => get<Stocks>("stocks"), market: () => get<Market>("market"), theories: () => get<Theories>("theories"), signals: () => get<Signals>("signals"),
  models: () => get<Models>("models"), brokers: () => get<Record<string, string>>("brokers"), returns: () => get<Returns>("returns"), share: (s: string) => get<Share>(`s/${s}`),
};
