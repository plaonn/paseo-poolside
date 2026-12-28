// TypeScript port of paseo-usage-dashboard/collector/collect.py (MIT, see NOTICE).
import type { Scale } from "../shared/report";
export type Point = {
  time: number;
  f: number;
  w: number;
  fr: number;
  wr: number;
};
type Segment = {
  a: Point;
  b: Point;
  peak: number;
  drop: number;
  bad?: boolean;
  closed?: boolean;
};
export type History = { count: number; segments: Segment[] };
const close = (x: number, y: number) => Math.abs(x - y) <= 120000;
const idle = (s: Segment) =>
  !s.bad && !s.closed && s.a.f === 0 && s.b.f === 0 && s.a.w === s.b.w;
const quantum = (v: number) =>
  Number.isInteger(v)
    ? 0.5
    : 0.5 * 10 ** -Math.min(6, String(v).split(".")[1]?.length ?? 6);
export function prune(h: History, now: number) {
  h.segments = h.segments.filter((s) => now - s.b.time <= 14 * 86400000);
  if (h.segments.length > 80)
    h.segments = h.segments
      .filter((s, i, a) => i === a.length - 1 || !idle(s))
      .slice(-80);
}
export function record(h: History, p: Point) {
  const s = h.segments.at(-1);
  if (s && p.time <= s.b.time) return;
  h.count++;
  // Compare to the first reset, not to a moving sequence of jittered clocks.
  if (
    !s ||
    !close(s.a.fr, p.fr) ||
    !close(s.a.wr, p.wr) ||
    p.time >= Math.min(s.a.fr, s.a.wr)
  ) {
    if (s && idle(s) && p.f === 0 && p.w === s.b.w && close(s.a.wr, p.wr))
      h.segments.pop();
    if (p.f < 100 && p.w < 100)
      h.segments.push({ a: p, b: p, peak: p.w, drop: 0 });
    return;
  }
  if (s.bad || s.closed) return;
  if (
    p.f < s.b.f - Math.max(2 * quantum(p.f), 0.5) ||
    p.w < s.a.w - Math.max(2 * quantum(p.w), 0.5)
  ) {
    s.bad = true;
    return;
  }
  if (p.f >= 100 || p.w >= 100) {
    s.closed = true;
    return;
  }
  s.peak = Math.max(s.peak, p.w);
  s.drop = Math.max(s.drop, s.peak - p.w);
  s.b = { ...p, f: Math.max(s.b.f, p.f) };
}

type Probe = { df: number; dw: number; qf: number; qw: number };
function probe(chain: Segment[]): Probe {
  const { a } = chain[0],
    { b } = chain[chain.length - 1];
  return {
    df: chain.reduce((v, s) => v + s.b.f, -a.f),
    dw: b.w - a.w,
    qf: chain.reduce((v, s) => v + quantum(s.b.f), quantum(a.f)),
    qw: quantum(a.w) + quantum(b.w) + Math.max(...chain.map((s) => s.drop)),
  };
}
function bounds({ df, dw, qf, qw }: Probe) {
  return [Math.max(0, dw - qw) / (df + qf), Math.min(1, (dw + qw) / (df - qf))];
}
// A "recent" interval is a normal (never contradicted), valid window that used
// at least this much 5h quota. Smaller windows are dominated by rounding.
const RECENT_MIN_DF = 10;
const RECENT_INTERVALS = 3;
function qualifies(r: Probe) {
  return !(r.df <= r.qf || r.dw < -r.qw || (r.df < 10 && r.dw <= 0));
}
// A contradicted latest window is no evidence, not even its frozen prefix.
// Earlier windows still carry the long-term scale.
const sampled = (h: History) =>
  h.segments.at(-1)?.bad ? h.segments.slice(0, -1) : h.segments;

// Cumulative: every valid window kept in the history.
export function estimate(h: History, p: Point): Scale | null {
  return fit(h, p, () => true);
}
// Recent: the last few qualifying windows only, weighted the same way. It is
// never blended with, or substituted by, the cumulative value.
export function estimateRecent(h: History, p: Point): Scale | null {
  const recent = new Set(
    sampled(h)
      .filter((s) => {
        const r = probe([s]);
        return !s.bad && r.df >= RECENT_MIN_DF && qualifies(r);
      })
      .slice(-RECENT_INTERVALS),
  );
  return fit(h, p, (s) => recent.has(s));
}
function fit(
  h: History,
  p: Point,
  include: (s: Segment) => boolean,
): Scale | null {
  // Telescope rounding uncertainty only across continuous weekly readings.
  const chains: Segment[][] = [],
    checks: Probe[] = [],
    prefixes: Probe[] = [],
    used: Segment[] = [],
    contradicted: Segment[] = [];
  let chain: Segment[] = [];
  for (const s of sampled(h)) {
    const r = probe([s]);
    if (!include(s) || !qualifies(r)) {
      if (r.df !== 0 || r.dw !== 0 || s.bad) chain = [];
      continue;
    }
    if (s.bad) {
      prefixes.push(r);
      contradicted.push(s);
      chain = [];
      continue;
    }
    checks.push(r);
    used.push(s);
    const prev = chain.at(-1);
    if (
      !prev ||
      prev.closed ||
      s.a.time >= prev.a.wr ||
      !close(prev.a.wr, s.a.wr) ||
      Math.abs(s.a.w - prev.b.w) > 1e-6
    ) {
      chain = [];
      chains.push(chain);
    }
    chain.push(s);
  }
  const parts = chains.map(probe);
  const fallback = !parts.some((r) => r.dw > 0);
  if (fallback) {
    parts.push(...prefixes);
    checks.push(...prefixes);
    used.push(...contradicted);
  }
  const total = parts.reduce(
    (v, r) => ({
      df: v.df + r.df,
      dw: v.dw + r.dw,
      qf: v.qf + r.qf,
      qw: v.qw + r.qw,
    }),
    { df: 0, dw: 0, qf: 0, qw: 0 },
  );
  const k = total.dw / total.df;
  if (total.df <= total.qf || !(k > 0 && k <= 1)) return null;
  let [lo, hi] = bounds(total);
  if (!(lo <= k && k <= hi)) return null;
  const ranges = checks.map(bounds);
  const consistent = ranges.every(([l, u]) => u >= lo && l <= hi);
  if (!consistent) {
    const rates = checks.map((r) => r.dw / r.df);
    // Windows that disagree widen the range; variability never hides the
    // estimate. A window that moved no weekly quota and cannot be rounding
    // takes the floor to zero.
    const stalled = rates.some((v, i) => v <= 0 && ranges[i][1] < lo);
    lo = stalled
      ? 0
      : Math.min(
          lo,
          ...rates.filter((v) => v > 0),
          ...ranges.map(([l]) => l).filter((l) => l > 0),
        );
    hi = Math.min(1, Math.max(hi, ...rates, ...ranges.map(([, u]) => u)));
  }
  // A floor below the published precision is zero, not a positive bound.
  if (lo < 1e-5) lo = 0;
  const quality = !lo
    ? "weak"
    : consistent && !fallback && total.df >= 50 && (hi - lo) / k <= 0.25
      ? "precise"
      : "preliminary";
  const result: Scale = {
    size: k * 100,
    low: lo * 100,
    high: hi * 100,
    quality,
    anchor: null,
    shortReset: null,
    intervals: used.length,
    through: Math.max(...used.map((s) => s.b.time)),
    ...(!consistent && { varied: true }),
  };
  const s = h.segments.at(-1);
  // A full window stops the segment, but its measured opening still holds.
  const current =
    s &&
    (s.b.time === p.time ||
      (s.closed &&
        close(s.a.fr, p.fr) &&
        close(s.a.wr, p.wr) &&
        p.time < Math.min(s.a.fr, s.a.wr)));
  if (!s || !current || s.bad || quality === "weak" || !p.f) return result;
  const { a } = s,
    qf = quantum(a.f),
    qw = quantum(a.w) + s.drop;
  const opening = Math.max(0, a.w - k * a.f);
  const lower = Math.max(0, a.w - qw - hi * (a.f + qf));
  const upper = Math.min(
    p.w + quantum(p.w),
    a.w + qw - lo * Math.max(0, a.f - qf),
  );
  if (
    lower <= opening &&
    opening <= upper &&
    upper - lower <= 50 * k &&
    p.w - opening >= -1 &&
    // A measured opening stands on its own. Only an estimated one must also
    // agree with the historical ratio.
    (a.f === 0 || p.w - opening <= 100 * hi + 1)
  ) {
    result.basis = a.f === 0 ? "measured" : "derived";
    result.anchor = 100 - opening;
    result.openLow = lower;
    result.openHigh = upper;
    result.shortReset = p.fr;
  }
  return result;
}
