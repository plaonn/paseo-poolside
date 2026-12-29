import { createHash } from "node:crypto";
import { z } from "zod";
import {
  FIVE,
  WEEK,
  fresh,
  type ViewData,
  type Meter,
  type Scale,
} from "../shared/report";
import { hasPools, isPoolWindow, poolPairs } from "../shared/pools";
import {
  estimate,
  estimateRecent,
  record,
  prune,
  type History,
} from "./ruler";

const order = new Map([
  ["claude", 0],
  ["codex", 1],
  ["antigravity", 2],
]);
export function sourceRank(source: string | undefined) {
  return source ? (order.get(source) ?? 99) : 100;
}
function icon(raw: unknown) {
  if (typeof raw !== "string") return;
  const svg = raw.trim();
  if (
    svg.length <= 8192 &&
    svg.startsWith("<svg") &&
    !/<(script|foreignObject)|on[a-z]+\s*=|href\s*=|url\s*\(|@import/i.test(svg)
  )
    return svg;
}
const windowSchema = z.object({
  id: z.string().min(1),
  label: z.string().optional(),
  durationSeconds: z.number().positive().nullish(),
  usedPct: z.number().min(0).max(100).nullish(),
  remainingPct: z.number().min(0).max(100).nullish(),
  tone: z.enum(["default", "ok", "warning", "danger"]).nullish(),
  runsOutAt: z.string().nullish(),
  resetsAt: z.string().nullish(),
});
const report = z.object({
  status: z.string(),
  problem: z.object({ kind: z.string() }).nullish(),
  balances: z
    .array(
      z.object({
        id: z.string().optional(),
        label: z.string(),
        remaining: z.number().nullish(),
        used: z.number().nullish(),
        limit: z.number().nullish(),
        unit: z.enum(["usd", "credits", "requests", "tokens"]).optional(),
        resetsAt: z.string().nullish(),
      }),
    )
    .nullish()
    .catch([]),
  details: z
    .array(z.object({ label: z.string(), value: z.string() }))
    .nullish()
    .catch([]),
  planLabel: z.string().nullish(),
  observedAt: z.string().nullish(),
  windows: z.array(windowSchema).optional(),
});
const fallbackEntry = z.object({
  id: z.string().min(1).optional(),
  sourceId: z.string().min(1),
  icon: z.unknown().optional(),
  sourceLabel: z.string().optional(),
  account: z.object({ label: z.string().optional() }).nullish(),
});
const entry = z.object({
  id: z.string().min(1),
  sourceId: z.string().min(1),
  icon: z.unknown().optional(),
  sourceLabel: z.string().optional(),
  account: z.object({ label: z.string().optional() }).nullish(),
  successfulAt: z.string().nullish(),
  refreshDeferred: z.unknown().optional(),
  lastSuccessful: z.object({ fetchedAt: z.string(), report }).nullish(),
  report,
});
type Window = z.infer<typeof windowSchema>;
type Stored = History & { last: number };
export type Store = Record<string, Stored>;
const hash = (...keys: unknown[]) =>
  createHash("sha256").update(JSON.stringify(keys)).digest("hex");
function date(v?: string | null) {
  const ms = Date.parse(v ?? "");
  return Number.isFinite(ms) ? ms : null;
}
export function reportKey(sourceId: string, id: string) {
  return hash("card", sourceId, id);
}
function name(value: string | null | undefined, fallback: string) {
  const s = value?.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ").trim();
  return s &&
    !/(?:bearer\s+|sk-[\w-]{12,}|password|api[_ -]?key|access[_ -]?token|refresh[_ -]?token|authorization|secret)/i.test(
      s,
    )
    ? s.slice(0, 256)
    : fallback;
}
function pairs(source: string, windows: Window[]) {
  if (hasPools(source))
    return poolPairs(windows).map((p) => [p.five, p.week]);
  const five = windows.filter((w) => w.durationSeconds === FIVE),
    week = windows.filter((w) => w.durationSeconds === WEEK);
  if (new Set(windows.map((w) => w.id)).size !== windows.length) return [];
  return five.length === 1 && week.length === 1 ? [[five[0], week[0]]] : [];
}
export function collect(
  raw: unknown,
  state: Store,
  now: number,
  reportIds?: Map<string, string>,
): ViewData {
  if (!Array.isArray(raw)) throw new Error("Invalid usage list");
  const cards: ViewData["cards"] = [];
  const entries = raw.map((input) => {
    const parsed = entry.safeParse(input);
    if (parsed.success) return { kind: "full" as const, data: parsed.data };
    const fallback = fallbackEntry.safeParse(input);
    if (fallback.success)
      return { kind: "fallback" as const, data: fallback.data };
    return { kind: "invalid" as const };
  });
  const seen = new Set<string>();
  for (const result of entries) {
    if (result.kind === "invalid" || !result.data.id) continue;
    if (seen.has(result.data.id)) throw new Error("Duplicate report");
    seen.add(result.data.id);
  }
  for (const [key, h] of Object.entries(state)) {
    prune(h, now);
    if (now - h.last > 14 * 86400000) delete state[key];
  }
  // Same default card order as the dashboard sanitizer. Never expose the report ID.
  entries.sort((a, b) => {
    if (a.kind === "invalid" || b.kind === "invalid")
      return Number(a.kind === "invalid") - Number(b.kind === "invalid");
    const aId = a.data.id ?? "";
    const bId = b.data.id ?? "";
    return (
      (order.get(a.data.sourceId) ?? 99) - (order.get(b.data.sourceId) ?? 99) ||
      (aId < bId ? -1 : aId > bId ? 1 : 0)
    );
  });
  for (const parsed of entries) {
    if (parsed.kind === "invalid") {
      cards.push({
        title: "Unknown source",
        status: "unavailable",
        observed: null,
        meters: [],
      });
      continue;
    }
    if (parsed.kind === "fallback") {
      const f = parsed.data;
      const orderId = f.id ? reportKey(f.sourceId, f.id) : undefined;
      if (orderId && f.id) reportIds?.set(orderId, f.id);
      const accountLabel = name(f.account?.label, "") || undefined;
      cards.push({
        title: name(f.sourceLabel, "Unknown source"),
        ...(orderId && { orderId }),
        accountLabel,
        status: "unavailable",
        observed: null,
        meters: [],
        source: order.has(f.sourceId)
          ? f.sourceId
          : "source-" + hash(f.sourceId).slice(0, 16),
        icon: icon(f.icon),
      });
      continue;
    }
    const e = parsed.data;
    const orderId = reportKey(e.sourceId, e.id);
    reportIds?.set(orderId, e.id);
    const status =
      e.report.status === "not_fetched"
        ? "pending"
        : e.report.status === "available" && !e.refreshDeferred
          ? "available"
          : "unavailable";
    const previous =
      e.lastSuccessful?.report.status === "available"
        ? e.lastSuccessful
        : undefined;
    const r = e.report.status === "available" ? e.report : previous?.report;
    const successful = date(
      e.report.status === "available"
        ? e.successfulAt
        : (previous?.fetchedAt ?? e.successfulAt),
    );
    const observed = !r
      ? null
      : r.observedAt != null
        ? date(r.observedAt)
        : successful;
    const windows = r?.windows ?? [];
    const accountLabel = name(e.account?.label, "") || undefined;
    const meters: Meter[] = windows.map((w, i) => ({
      id:
        hasPools(e.sourceId) && isPoolWindow(w.id)
          ? w.id
          : "window-" + i,
      pinKey: hash("window", e.sourceId, e.id, w.id),
      label: name(w.label, "Window " + (i + 1)),
      remaining: w.remainingPct ?? null,
      runsOut: date(w.runsOutAt),
      tone: w.tone ?? undefined,
      used: w.usedPct ?? (w.remainingPct == null ? null : 100 - w.remainingPct),
      seconds: w.durationSeconds ?? null,
      reset: date(w.resetsAt),
      scale: null,
      count: 0,
    }));
    const title = name(e.sourceLabel, "Source");
    cards.push({
      title,
      orderId,
      accountLabel,
      cached: status !== "available" && !!r,
      status,
      observed,
      meters,
      source: order.has(e.sourceId)
        ? e.sourceId
        : "source-" + hash(e.sourceId).slice(0, 16),
      successful,
      icon: icon(e.icon),
      plan: name(r?.planLabel, "") || undefined,
      problem:
        e.report.problem?.kind.match(/^[a-z_]{1,36}$/)?.[0] ??
        (e.refreshDeferred ? "deferred" : undefined),
      balances: r?.balances?.map((b) => ({
        pinKey: b.id ? hash("balance", e.sourceId, e.id, b.id) : undefined,
        label: name(b.label, "Balance"),
        remaining: b.remaining ?? null,
        used: b.used,
        limit: b.limit,
        unit: b.unit,
        reset: date(b.resetsAt),
      })),
      details: r?.details
        ?.map((d) => ({ label: name(d.label, ""), value: name(d.value, "") }))
        .filter((d) => d.label && d.value && d.value !== accountLabel),
    });
    if (!r || observed === null) continue;
    const live = status === "available" && fresh(observed, now);
    for (const [a, b] of pairs(e.sourceId, windows)) {
      const short = meters[windows.indexOf(a)],
        long = meters[windows.indexOf(b)];
      long.paired = short.id;
      const { used: f, reset: fr } = short,
        { used: w, reset: wr } = long;
      const key = hash(e.sourceId, e.id, r.planLabel, a.id, b.id);
      // Only a live reading of two running windows may extend the history.
      if (
        live &&
        f !== null &&
        w !== null &&
        fr !== null &&
        wr !== null &&
        Math.min(fr, wr) > Math.max(observed, now) &&
        fr - observed <= FIVE * 1000 + 120000 &&
        wr - observed <= WEEK * 1000 + 120000
      ) {
        const h = (state[key] ??= { last: 0, segments: [], count: 0 });
        if (observed > h.last) {
          record(h, { time: observed, f, w, fr, wr });
          h.last = observed;
          prune(h, now);
        }
      }
      // The measured ratio outlives a spent 5h window, an aged reading or an
      // invalid one. Without a weekly reset there is no bar to put it on.
      const h = state[key];
      if (!h || w === null || wr === null || wr <= now) continue;
      long.count = h.count;
      const point = { time: observed, f: f ?? 0, w, fr: fr ?? 0, wr };
      // A reading older than the history keeps the ratio, never an opening.
      const retain = (s: Scale | null) =>
        s && observed < h.last
          ? { ...s, anchor: null, shortReset: null, basis: undefined }
          : s;
      long.scale = retain(estimate(h, point));
      long.recentScale = retain(estimateRecent(h, point));
    }
  }
  return { checked: now, failed: false, storageError: false, cards };
}
