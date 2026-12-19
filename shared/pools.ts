// Pool inference from window ids: "<pool>-5h" / "<pool>-weekly".
// Never zip by order or text; only ids with this exact shape form a pool.
import { FIVE, WEEK } from "./report";

// Sources whose reports are verified to use the id convention above.
const POOLED_SOURCES = new Set(["antigravity"]);
// Display overrides; unknown pools fall back to a capitalized prefix.
const LABELS: Record<string, string> = { "3p": "3P" };
// Pools listed here sort first; the rest keep arrival order.
const PRIORITY = ["gemini", "3p"];

const ID = /^([a-z0-9]{1,16})-(5h|weekly)$/;

type Win = { id: string; durationSeconds?: number | null };

export const hasPools = (source: string) => POOLED_SOURCES.has(source);

export function poolId(id: string) {
  return ID.exec(id)?.[1];
}
export function isPoolWindow(id: string) {
  return ID.test(id);
}
export function poolLabel(pool: string) {
  return LABELS[pool] ?? pool.charAt(0).toUpperCase() + pool.slice(1);
}

// Returns verified pools (five/week may be missing) in display order, or [] when ids are
// duplicated or any 5h/weekly-length window is not a recognised pool window.
export function pools<T extends Win>(windows: T[]) {
  if (new Set(windows.map((w) => w.id)).size !== windows.length) return [];
  if (
    windows.some(
      (w) =>
        (w.durationSeconds === FIVE || w.durationSeconds === WEEK) &&
        !isPoolWindow(w.id),
    )
  )
    return [];
  const pools = new Map<string, { five?: T; week?: T }>();
  for (const w of windows) {
    const m = ID.exec(w.id);
    if (!m) continue;
    const want = m[2] === "5h" ? FIVE : WEEK;
    if (w.durationSeconds !== want) return [];
    const p = pools.get(m[1]) ?? {};
    p[m[2] === "5h" ? "five" : "week"] = w;
    pools.set(m[1], p);
  }
  const rank = (k: string) => {
    const i = PRIORITY.indexOf(k);
    return i < 0 ? PRIORITY.length : i;
  };
  return [...pools.entries()]
    .sort((a, b) => rank(a[0]) - rank(b[0]))
    .map(([pool, p]) => ({ pool, ...p }));
}
export function poolPairs<T extends Win>(windows: T[]) {
  return pools(windows).flatMap((p) =>
    p.five && p.week ? [{ pool: p.pool, five: p.five, week: p.week }] : [],
  );
}
