// Chart layer: ECharts for everything except candles, Lightweight Charts for candles.
import { BarChart, GaugeChart, HeatmapChart, LineChart, RadarChart, ScatterChart } from "echarts/charts";
import { GridComponent, LegendComponent, MarkAreaComponent, MarkLineComponent, RadarComponent, TooltipComponent, VisualMapComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { LabelLayout } from "echarts/features";
import { CanvasRenderer } from "echarts/renderers";
import {
  CandlestickSeries, ColorType, createChart, createSeriesMarkers, CrosshairMode, HistogramSeries, type IChartApi, type IPrimitivePaneRenderer, type ISeriesApi, type ISeriesPrimitive,
  type SeriesAttachedParameter, LineSeries, LineStyle, type SeriesMarker, type Time,
  PriceScaleMode,
} from "lightweight-charts";
import { day, h, iso, num, ok, price, type Range, rangeStart, short, state } from "./core";
import type { Bars, Num } from "./data";

echarts.use([BarChart, GaugeChart, HeatmapChart, LineChart, RadarChart, ScatterChart, GridComponent, LegendComponent, MarkAreaComponent, MarkLineComponent, RadarComponent, TooltipComponent, VisualMapComponent, LabelLayout, CanvasRenderer]);
export { echarts };

let live: (() => void)[] = [];
export const onLeave = (f: () => void) => { live.push(f); };
export function clearCharts() { for (const f of live) f(); live = []; }

export const css = (v: string) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const channels = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
export const fade = (hex: string, a: number) => `rgba(${channels(hex).join(",")},${a})`;
/** Diverging colour for a change: red, neutral gray, green. */
export function heat(x: Num | undefined, full: number): string {
  if (!ok(x)) return css("--line");
  const k = Math.min(1, Math.abs(x) / full) ** 0.75, a = channels(css("--flat")), b = channels(css(x >= 0 ? "--up" : "--down"));
  return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * k)).join(",")})`;
}
export const inkOn = (rgb: string) => { const [r, g, b] = rgb.match(/\d+/g)!.map(Number); return 0.299 * r + 0.587 * g + 0.114 * b > 160 ? "#14171f" : "#ffffff"; };

// ---------------------------------------------------------------- ECharts
export type Option = Record<string, unknown>;
export function plot(el: HTMLElement, make: () => Option, on?: Record<string, (p: any) => void>) {
  const c = echarts.init(el, null, { renderer: "canvas" });
  const ink2 = css("--ink2");
  c.setOption({
    animationDuration: 450, textStyle: { fontFamily: "Archivo Variable, sans-serif", color: ink2, fontSize: 12 },
    ...make(),
  });
  for (const [k, f] of Object.entries(on ?? {})) c.on(k, f);
  const ro = new ResizeObserver(() => c.resize());
  ro.observe(el);
  onLeave(() => { ro.disconnect(); c.dispose(); });
  return c;
}
export const tipStyle = () => ({
  backgroundColor: css("--raised"), borderColor: css("--line2"), borderWidth: 1, padding: [8, 11], confine: true,
  textStyle: { color: css("--ink"), fontSize: 12.5, fontFamily: "Archivo Variable, sans-serif" }, extraCssText: "border-radius:9px;box-shadow:var(--shadow);max-width:300px;white-space:normal",
});
export const axis = (o: Option = {}): Option => ({
  axisLine: { show: false }, axisTick: { show: false }, splitLine: { show: false }, ...o,
  axisLabel: { color: css("--ink2"), fontSize: 11, hideOverlap: true, ...((o.axisLabel as Option) ?? {}) },
});
export const valueAxis = (o: Option = {}): Option => axis({ type: "value", splitLine: { show: true, lineStyle: { color: css("--line"), width: 1 } }, ...o });
/** Day and month on a short axis, month and year past 14 months, one label a year past 30 months. */
export const dateAxis = (t: number[], o: Option = {}): Option => {
  const m = (d: number) => Math.floor(d / 1e4) * 12 + Math.floor((d % 1e4) / 100), span = t.length ? m(t[t.length - 1]) - m(t[0]) : 0;
  const lab: Option = span > 30 ? yearly(t).axisLabel : { showMinLabel: true, formatter: (v: string) => { const [d, mon, y] = day(+v).split(" "); return span > 14 ? `${mon} ${y}` : `${d} ${mon}`; } };
  return axis({ type: "category", data: t, boundaryGap: false, axisLine: { show: true, lineStyle: { color: css("--line2") } }, ...o, axisLabel: { ...lab, ...((o.axisLabel as Option) ?? {}) } });
};
export const line = (name: string, data: Num[], color: string, o: Option = {}): Option => ({ name, type: "line", data, showSymbol: false, lineStyle: { width: 2, color, cap: "round", join: "round" }, itemStyle: { color }, emphasis: { disabled: true }, ...o });
/** Room at both ends of a two-sided bar chart for the value labels. */
export const room = (v: Num[], k = 0.26) => { const x = v.filter(ok), lo = Math.min(0, ...x), hi = Math.max(0, ...x), p = (hi - lo || 1) * k; return { min: lo < 0 ? lo - p : 0, max: hi > 0 ? hi + p : 0 }; };
/** One label per year on a long date axis. */
export const yearly = (t: number[]) => ({ axisLabel: { interval: (i: number) => i > 0 && Math.floor(t[i] / 1e4) !== Math.floor(t[i - 1] / 1e4), formatter: (v: string) => v.slice(0, 4) } });
/** Small coloured key in tooltips and legends; the text stays in ink. */
export const key = (color: string, text: string, value = "") => `<div style="display:flex;gap:7px;align-items:center"><i style="width:9px;height:9px;border-radius:2px;background:${color};flex:none"></i><span>${text}</span><b style="margin-left:auto;padding-left:12px">${value}</b></div>`;
export const lineTip = (fmt: (v: Num) => string) => ({ ...tipStyle(), trigger: "axis", axisPointer: { type: "line", lineStyle: { color: css("--ink3"), width: 1 } },
  formatter: (ps: any[]) => `<b>${day(+ps[0].axisValue)}</b>` + ps.map((p) => key(p.color, p.seriesName, fmt(Array.isArray(p.value) ? p.value[1] : p.value))).join("") });
export const legend = (items: [string, string][]) => h("div", { class: "chips", style: "gap:4px 14px;margin-bottom:4px" }, items.map(([c, t]) => h("span", { class: "note", style: "display:inline-flex;gap:6px;align-items:center" }, h("i", { style: `width:12px;height:3px;border-radius:2px;background:${c}` }), t)));
/** Inline trend line for tables. */
export function spark(v: Num[], w = 84, ht = 22) {
  const x = v.filter(ok);
  if (x.length < 2) return "";
  const lo = Math.min(...x), hi = Math.max(...x), f = (y: number) => ht - 2 - ((y - lo) / (hi - lo || 1)) * (ht - 4);
  const pts = x.map((y, i) => `${((i / (x.length - 1)) * (w - 4) + 2).toFixed(1)},${f(y).toFixed(1)}`).join(" ");
  return `<svg width="${w}" height="${ht}" viewBox="0 0 ${w} ${ht}" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="${x[x.length - 1] >= x[0] ? "var(--up)" : "var(--down)"}" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
}

// ---------------------------------------------------------------- candles
type Draw = (ctx: CanvasRenderingContext2D, w: number, ht: number, api: { x: (t: number) => number | null; y: (p: number) => number | null }) => void;
/** A drawing under or over the candles, in CSS pixels. */
class Layer implements ISeriesPrimitive<Time> {
  private p?: SeriesAttachedParameter<Time>;
  constructor(private draw: Draw, private z: "bottom" | "top" = "bottom") {}
  attached(p: SeriesAttachedParameter<Time>) { this.p = p; }
  detached() { this.p = undefined; }
  updateAllViews() { /* reads live scales on every draw */ }
  paneViews() {
    const self = this;
    const renderer: IPrimitivePaneRenderer = {
      draw: (target) => target.useMediaCoordinateSpace(({ context, mediaSize }) => {
        if (!self.p) return;
        const ts = self.p.chart.timeScale(), s = self.p.series;
        context.save();
        self.draw(context, mediaSize.width, mediaSize.height, { x: (t) => ts.timeToCoordinate(iso(t) as Time), y: (v) => s.priceToCoordinate(v) });
        context.restore();
      }),
    };
    return [{ zOrder: () => self.z, renderer: () => renderer }];
  }
}
export interface CandleOpts {
  range: Range; averages?: [string, Num[], string][]; bands?: boolean; supertrend?: boolean; levels?: boolean; profile?: boolean; rsi?: boolean; macd?: boolean;
  hold?: { name: string; seg: [number, number][] }; patterns?: boolean; ribbon?: { t: number[]; v: number[] }; volumeName?: string; compact?: boolean; minBars?: number;
}
type B = Pick<Bars, "t" | "o" | "h" | "l" | "c" | "v"> & Partial<Bars>;

export function candles(el: HTMLElement, b: B, o: CandleOpts): IChartApi {
  el.style.position = "relative";
  const T = b.t.map((t) => iso(t) as Time), up = css("--up"), down = css("--down"), ink2 = css("--ink2"), grid = css("--line");
  const chart = createChart(el, {
    autoSize: true, layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: ink2, fontFamily: "Archivo Variable, sans-serif", fontSize: 11, attributionLogo: true, panes: { separatorColor: css("--line2"), enableResize: true } },
    grid: { vertLines: { visible: false }, horzLines: { color: grid } }, crosshair: { mode: CrosshairMode.Normal, vertLine: { color: css("--ink3"), labelBackgroundColor: css("--line2") }, horzLine: { color: css("--ink3"), labelBackgroundColor: css("--line2") } },
    rightPriceScale: { borderVisible: false, minimumWidth: 58 }, timeScale: { borderColor: css("--line2"), rightOffset: 3, minBarSpacing: 0.3 }, handleScroll: { vertTouchDrag: false }, handleScale: { axisPressedMouseMove: true },
    localization: { priceFormatter: (p: number) => price(p) },
  });
  const pts = (v: Num[]) => T.map((time, i) => (ok(v[i]) ? { time, value: v[i] as number } : { time }));
  const main = chart.addSeries(CandlestickSeries, { upColor: up, downColor: down, wickUpColor: up, wickDownColor: down, borderVisible: false, priceLineColor: ink2, priceLineStyle: LineStyle.Dotted });
  main.setData(T.map((time, i) => ({ time, open: b.o[i], high: b.h[i], low: b.l[i], close: b.c[i] })));
  const vol = chart.addSeries(HistogramSeries, { priceScaleId: "vol", lastValueVisible: false, priceLineVisible: false, priceFormat: { type: "volume" } });
  vol.setData(T.map((time, i) => ({ time, value: b.v[i] ?? 0, color: fade(b.c[i] >= b.o[i] ? up : down, 0.36) })));
  chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.83, bottom: 0 } });
  // over many years equal distances should mean equal percentages
  main.priceScale().applyOptions({ scaleMargins: { top: 0.09, bottom: 0.2 }, mode: o.range === "5Y" || o.range === "All" ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal });

  const add = (v: Num[], color: string, pane = 0, extra = {}) => { const s = chart.addSeries(LineSeries, { color, lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, ...extra }, pane); s.setData(pts(v)); return s; };
  for (const [, v, c] of o.averages ?? []) add(v, c);
  if (o.bands && b.bbu?.length) { add(b.bbu, css("--ink3"), 0, { lineWidth: 1 }); add(b.bbl!, css("--ink3"), 0, { lineWidth: 1 }); }
  if (o.supertrend && b.st?.length) {
    const s = chart.addSeries(LineSeries, { lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    s.setData(T.map((time, i) => (ok(b.st![i]) ? { time, value: b.st![i] as number, color: b.st_up![i] ? up : down } : { time })));
  }
  if (o.levels) for (const [p, n, k] of b.levels ?? []) main.createPriceLine({ price: p, color: fade(k === "S" ? up : down, 0.85), lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false, title: `${k === "S" ? "Support" : "Resistance"} ${n}x` });

  const first = new Map(b.t.map((t, i) => [t, i]));
  if (o.hold) {
    const c = fade(css("--accent"), 0.13);
    main.attachPrimitive(new Layer((g, _w, ht, a) => {
      const bs = chart.timeScale().options().barSpacing / 2;
      g.fillStyle = c;
      for (const [x0, x1] of o.hold!.seg) {
        const p = a.x(first.has(x0) ? x0 : b.t.find((t) => t >= x0) ?? b.t[0]), q = a.x(first.has(x1) ? x1 : b.t.findLast((t) => t <= x1) ?? b.t[b.t.length - 1]);
        if (p != null && q != null) g.fillRect(p - bs, 0, q - p + 2 * bs, ht);
      }
    }));
  }
  if (o.ribbon) {
    const col: Record<string, string> = { 1: up, 0: css("--warn"), [-1]: down }, m = new Map(o.ribbon.t.map((t, i) => [t, o.ribbon!.v[i]]));
    main.attachPrimitive(new Layer((g, _w, ht, a) => {
      const bs = chart.timeScale().options().barSpacing;
      for (const t of b.t) { const v = m.get(t), x = v == null ? null : a.x(t); if (x != null) { g.fillStyle = col[v!]; g.fillRect(x - bs / 2, ht - 5, bs + 0.6, 5); } }
    }, "top"));
  }
  if (o.profile && b.profile?.bins.length) {
    const p = b.profile, step = (p.hi - p.lo) / p.bins.length, c1 = fade(css("--s1"), 0.2), c2 = fade(css("--s1"), 0.42);
    main.attachPrimitive(new Layer((g, w, _h, a) => p.bins.forEach((v, i) => {
      const lo = p.lo + i * step, y0 = a.y(lo + step), y1 = a.y(lo);
      if (y0 == null || y1 == null) return;
      g.fillStyle = ok(b.val) && ok(b.vah) && lo + step / 2 >= b.val && lo + step / 2 <= b.vah ? c2 : c1;
      g.fillRect(w - v * w * 0.16, y0 + 0.5, v * w * 0.16, Math.max(1, y1 - y0 - 1));
    })));
  }
  const marks: SeriesMarker<Time>[] = [];
  if (o.hold) for (const [a, z] of o.hold.seg) {
    if (first.has(a)) marks.push({ time: iso(a) as Time, position: "belowBar", shape: "arrowUp", color: css("--accent"), size: 1 });
    if (z !== b.t[b.t.length - 1] && first.has(z)) marks.push({ time: iso(z) as Time, position: "aboveBar", shape: "arrowDown", color: css("--ink3"), size: 0.8 });
  }
  if (o.patterns) {
    for (const [name, , , end] of b.patterns ?? []) if (first.has(end)) marks.push({ time: iso(end) as Time, position: "aboveBar", shape: "square", color: css("--s1"), text: PATTERN[name] ?? name, size: 0.7 });
    for (const [t, d] of (b.candles ?? []).slice(-8)) if (first.has(t)) marks.push({ time: iso(t) as Time, position: d > 0 ? "belowBar" : "aboveBar", shape: "circle", color: d > 0 ? up : down, size: 0.6 });
  }
  if (marks.length) createSeriesMarkers(main, marks.sort((x, y) => String(x.time).localeCompare(String(y.time))));

  let pane = 1;
  const names: [string, (i: number) => string][] = [];
  if (o.rsi && b.rsi?.length) {
    const s = add(b.rsi, css("--s1"), pane, { priceFormat: { type: "custom", formatter: (x: number) => num(x), minMove: 1 }, autoscaleInfoProvider: () => ({ priceRange: { minValue: 10, maxValue: 90 } }) });
    for (const p of [30, 70]) s.createPriceLine({ price: p, color: css("--ink3"), lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false, title: String(p) });
    names.push(["RSI", (i) => num(b.rsi![i])]);
    pane++;
  }
  if (o.macd && b.macd?.length) {
    const fmt = { priceFormat: { type: "custom", formatter: (x: number) => num(x, 1), minMove: 0.01 } };
    const hist = chart.addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: false, ...(fmt as object) }, pane);
    hist.setData(T.map((time, i) => { const d = ok(b.macd![i]) && ok(b.macds![i]) ? (b.macd![i] as number) - (b.macds![i] as number) : null; return d == null ? { time } : { time, value: d, color: fade(d >= 0 ? up : down, 0.5) }; }));
    add(b.macd, css("--s1"), pane, fmt); add(b.macds!, css("--s2"), pane, fmt);
    names.push(["MACD", (i) => num(b.macd![i], 1)]);
    pane++;
  }
  chart.panes().forEach((p, i) => {
    p.setStretchFactor(i === 0 ? 5 : 1.2);
    if (i > 0) chart.priceScale("right", i).applyOptions({ mode: PriceScaleMode.Normal, scaleMargins: { top: 0.1, bottom: 0.1 } });      // only prices use the log scale
  });

  // legend that follows the crosshair
  const box = h("div", { class: "note num", style: "position:absolute;left:4px;top:0;z-index:3;pointer-events:none;display:flex;flex-wrap:wrap;gap:1px 12px;max-width:calc(100% - 70px);font-size:12px" });
  el.append(box);
  const small = el.clientWidth < 560;
  const say = (i: number) => {
    const chg = i > 0 ? b.c[i] / b.c[i - 1] - 1 : 0;
    box.innerHTML = `<b style="color:var(--ink)">${day(b.t[i])}</b>` + (o.compact || small ? "" : `<span>O ${price(b.o[i])}</span><span>H ${price(b.h[i])}</span><span>L ${price(b.l[i])}</span>`) + `<span>C <b style="color:var(--ink)">${price(b.c[i])}</b></span><span class="${chg >= 0 ? "up" : "down"}">${chg >= 0 ? "+" : "\u2212"}${Math.abs(100 * chg).toFixed(2)}%</span><span>${o.volumeName ?? "Vol"} ${short(b.v[i])}</span>` +
      (o.averages ?? []).map(([n, v, c]) => `<span><i style="display:inline-block;width:10px;height:3px;border-radius:2px;background:${c};vertical-align:middle"></i> ${n}${small ? "" : ` ${price(v[i])}`}</span>`).join("") + names.map(([n, f]) => `<span>${n} ${f(i)}</span>`).join("");
  };
  say(b.t.length - 1);
  chart.subscribeCrosshairMove((p) => { const i = p.time ? first.get(+String(p.time).replaceAll("-", "")) : undefined; say(i ?? b.t.length - 1); });

  const from = rangeStart(b.t[b.t.length - 1], o.range), n = b.t.filter((t) => t >= from).length;
  chart.timeScale().setVisibleLogicalRange({ from: b.t.length - Math.max(n, o.minBars ?? 24) - 0.5, to: b.t.length + 2 });
  onLeave(() => chart.remove());
  return chart;
}
export const PATTERN: Record<string, string> = { hs: "Head & shoulders", ihs: "Inverse H&S", flag: "Bull flag" };
export type Main = ISeriesApi<"Candlestick">;
export const averages = (b: B, P: Record<string, number>): [string, Num[], string][] => {
  const u = { D: "d", W: "w", M: "m" }[state.tf];
  return ([[`${P.fast}${u}`, b.ma1, "--s1"], [`${P.mid}${u}`, b.ma2, "--s4"], [`${P.slow}${u}`, b.ma3, "--s2"]] as [string, Num[] | undefined, string][]).filter((x) => x[1]?.length).map(([n, v, c]) => [n, v!, css(c)]);
};
