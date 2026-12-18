import { createHash } from "node:crypto";
import { z } from "zod";
import { FIVE, WEEK, fresh, type ViewData, type Meter } from "../shared/report";
import { estimate, record, prune, type History } from "./ruler";

const order = new Map([
  ["claude", 0],
  ["codex", 1],
  ["antigravity", 2],
]);
const safePlans =
  /^(free|pro|plus|team|business|enterprise|max|ultra|individual|go|edu|premium|standard)( [0-9]+x)?$/i;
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
const entry = z.object({
  id: z.string().min(1),
  sourceId: z.string().min(1),
  icon: z.unknown().optional(),
  sourceLabel: z.string().optional(),
  successfulAt: z.string().nullish(),
  defaultEnabled: z.boolean().optional(),
  refreshDeferred: z.unknown().optional(),
  report: z.object({
    status: z.string(),
    problem: z.object({ kind: z.string() }).nullish(),
    balances: z
      .array(z.object({ label: z.string(), remaining: z.number().nullish() }))
      .nullish()
      .catch([]),
    details: z
      .array(z.object({ label: z.string(), value: z.string() }))
      .nullish()
      .catch([]),
    planLabel: z.string().nullish(),
    observedAt: z.string().nullish(),
    windows: z.array(windowSchema).optional(),
  }),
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
function name(value: string | undefined, fallback: string) {
  return value && /^[\p{L}\p{N} .()_+·–-]{1,48}$/u.test(value)
    ? value
    : fallback;
}
// Dashboard's verified multi-pool exceptions. Never zip by order or text.
const verified = new Map([
  [
    "antigravity",
    [
      ["gemini-5h", "gemini-weekly"],
      ["3p-5h", "3p-weekly"],
    ],
  ],
]);
function pairs(source: string, windows: Window[]) {
  const five = windows.filter((w) => w.durationSeconds === FIVE),
    week = windows.filter((w) => w.durationSeconds === WEEK);
  if (new Set(windows.map((w) => w.id)).size !== windows.length) return [];
  const known = verified.get(source);
  if (!known)
    return five.length === 1 && week.length === 1 ? [[five[0], week[0]]] : [];
  if (
    five.some((w) => !known.some(([id]) => id === w.id)) ||
    week.some((w) => !known.some(([, id]) => id === w.id))
  )
    return [];
  return known.flatMap(([f, w]) => {
    const a = five.find((x) => x.id === f),
      b = week.find((x) => x.id === w);
    return a && b ? [[a, b]] : [];
  });
}
export function collect(raw: unknown, state: Store, now: number): ViewData {
  if (!Array.isArray(raw)) throw new Error("Invalid usage list");
  const cards: ViewData["cards"] = [];
  const entries = raw.map((input) => entry.safeParse(input));
  const seen = new Set<string>();
  for (const result of entries) {
    if (!result.success) continue;
    if (seen.has(result.data.id)) throw new Error("Duplicate report");
    seen.add(result.data.id);
  }
  for (const [key, h] of Object.entries(state)) {
    prune(h, now);
    if (now - h.last > 14 * 86400000) delete state[key];
  }
  // Same default card order as the dashboard sanitizer. Never expose the report ID.
  entries.sort((a, b) => {
    if (!a.success || !b.success) return Number(b.success) - Number(a.success);
    return (
      (order.get(a.data.sourceId) ?? 99) - (order.get(b.data.sourceId) ?? 99) ||
      (a.data.id < b.data.id ? -1 : a.data.id > b.data.id ? 1 : 0)
    );
  });
  for (const parsed of entries) {
    if (!parsed.success) {
      cards.push({
        title: "Unknown source",
        status: "unavailable",
        observed: null,
        meters: [],
      });
      continue;
    }
    const e = parsed.data,
      r = e.report;
    if (e.defaultEnabled === false && r.status !== "available") continue;

    const status =
      r.status === "not_fetched"
        ? "pending"
        : r.status === "available" && !e.refreshDeferred
          ? "available"
          : "unavailable";
    const observed = date(r.observedAt ?? e.successfulAt);
    const windows = status === "available" ? (r.windows ?? []) : [];
    const meters: Meter[] = windows.map((w, i) => ({
      id:
        e.sourceId === "antigravity" &&
        verified.get(e.sourceId)?.flat().includes(w.id)
          ? w.id
          : "window-" + i,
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
      orderId: hash("card", e.sourceId, e.id),
      status,
      observed,
      meters,
      source: order.has(e.sourceId)
        ? e.sourceId
        : "source-" + hash(e.sourceId).slice(0, 16),
      successful: date(e.successfulAt),
      icon: icon(e.icon),
      plan:
        r.planLabel && safePlans.test(r.planLabel) ? r.planLabel : undefined,
      problem: r.problem?.kind.match(/^[a-z_]{1,36}$/)?.[0],
      balances: r.balances?.flatMap((b) =>
        typeof b.remaining === "number"
          ? [{ label: name(b.label, "Balance"), remaining: b.remaining }]
          : [],
      ),
      details: r.details
        ?.filter((d) => /^[0-9., %$+–-]{1,32}$/.test(d.value))
        .map((d) => ({ label: name(d.label, ""), value: d.value }))
        .filter((d) => d.label),
    });
    if (observed === null || !fresh(observed, now)) continue;
    for (const [a, b] of pairs(e.sourceId, windows)) {
      const short = meters[windows.indexOf(a)],
        long = meters[windows.indexOf(b)];
      long.paired = short.id;
      const { used: f, reset: fr } = short,
        { used: w, reset: wr } = long;
      if (
        f === null ||
        w === null ||
        fr === null ||
        wr === null ||
        Math.min(fr, wr) <= Math.max(observed, now) ||
        fr - observed > FIVE * 1000 + 120000 ||
        wr - observed > WEEK * 1000 + 120000
      )
        continue;
      const key = hash(e.sourceId, e.id, r.planLabel, a.id, b.id);
      const h = (state[key] ??= { last: 0, segments: [], count: 0 });
      if (observed < h.last) continue;
      const point = { time: observed, f, w, fr, wr };
      if (observed > h.last) {
        record(h, point);
        h.last = observed;
        prune(h, now);
      }
      const last = h.segments.at(-1);
      long.count = h.count;
      if (
        last &&
        !last.bad &&
        last.b.time === observed &&
        last.b.fr === fr &&
        last.b.wr === wr &&
        last.b.f === f &&
        last.b.w === w
      )
        long.scale = estimate(h, point);
    }
  }
  return { checked: now, failed: false, storageError: false, cards };
}
