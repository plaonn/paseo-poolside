import { ACTIVITY_FRESH_MS, type ActivitySnapshot, type Running } from "./activity";
import type { DisplayAs } from "./display";
import { hasPools, isPoolWindow, poolId, poolLabel } from "./pools";
import { buildRuler, iso } from "./project";
import {
  KNOWN_SOURCES,
  PUBLIC_BALANCES,
  publicDetail,
  publicIcon,
  publicPlan,
  publicWindowLabel,
} from "./public-labels";
import { FIVE, SKEW, WEEK, fresh, type ViewData } from "./report";

const KNOWN_POOLS = new Set(["gemini", "3p"]);
const ALLOWED_TONES = new Set(["default", "ok", "warning", "danger"] as const);
const ALLOWED_STATUSES = new Set(["available", "pending", "unavailable"] as const);

type PublicTone = "default" | "ok" | "warning" | "danger";
type PublicStatus = "available" | "pending" | "unavailable";

export type PublicWindow = {
  id: string;
  label: string;
  durationSeconds: number | null;
  resetsAt: string | null;
  runsOutAt: string | null;
  tone?: PublicTone;
  expired: boolean;
  usedPct: number | null;
  remainingPct: number | null;
};

export type PublicRuler = ReturnType<typeof buildRuler>;

export type PublicAccount = {
  source: string;
  key: string;
  name: string;
  status: PublicStatus;
  cached: boolean;
  retained: boolean;
  problem?: "deferred";
  observedAt: string | null;
  successfulAt: string | null;
  forecastAt: string | null;
  canEstimate: boolean;
  windows: PublicWindow[];
  activity: {
    rulers: PublicRuler[];
  };
  plan?: string;
  icon?: string;
  balances?: PublicBalance[];
  details?: { label: string; value: string }[];
  running?: Running | null;
};

export type PublicBalance = {
  label: string;
  unit?: "usd" | "credits" | "requests" | "tokens";
  remaining: number | null;
  used: number | null;
  limit: number | null;
  resetsAt: string | null;
};

export type PublicUsageDoc = {
  version: 1;
  updatedAt: string | null;
  failed: boolean;
  displayAs: DisplayAs;
  accounts: PublicAccount[];
  activity?: { sampledAt: string | null };
};

function finitePct(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, value));
}

function finiteDuration(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;
}

function durationLabel(seconds: number | null, index: number): string {
  if (seconds === FIVE) return "5-hour";
  if (seconds === WEEK) return "Weekly";
  if (seconds === 86400) return "Daily";
  if (seconds === 2592000) return "Monthly";
  return "Window " + (index + 1);
}

function publicPoolName(
  rawPool: string,
  anonPools: Map<string, { id: string; label: string }>,
): { id: string; label: string } {
  if (KNOWN_POOLS.has(rawPool)) {
    return { id: rawPool, label: poolLabel(rawPool) };
  }
  const existing = anonPools.get(rawPool);
  if (existing) return existing;
  const n = anonPools.size + 1;
  const assigned = { id: "pool" + n, label: "Pool " + n };
  anonPools.set(rawPool, assigned);
  return assigned;
}

// Strict allowlist projection for the optional loopback web page and /usage.json.
// Excludes account labels/emails, report IDs, stable hashes/orderIds/pinKeys,
// paths, tokens and errors. Plans, icons, window labels, balances and details of
// the three known sources pass only through shared/public-labels.ts.
export function buildPublicUsage(
  data: ViewData,
  displayAs: DisplayAs = "remaining",
  now = data.checked ?? Date.now(),
  // undefined: activity is not collected. null: no sample yet.
  activity?: ActivitySnapshot | null,
): PublicUsageDoc {
  const mode: DisplayAs = displayAs === "used" ? "used" : "remaining";
  if (data.checked === null) {
    return {
      version: 1,
      updatedAt: null,
      failed: Boolean(data.failed),
      displayAs: mode,
      accounts: [],
    };
  }

  const rank = new Map(data.order?.map((id, i) => [id, i]));
  const sourceTotals = new Map<string, number>();
  for (const card of data.cards) {
    const publicSource =
      card.source && KNOWN_SOURCES.has(card.source) ? card.source : "source";
    sourceTotals.set(publicSource, (sourceTotals.get(publicSource) ?? 0) + 1);
  }

  const expired = (reset: number | null | undefined) =>
    typeof reset === "number" && Number.isFinite(reset) && reset <= now;
  const activityFresh =
    activity != null &&
    now - activity.sampledAt <= ACTIVITY_FRESH_MS &&
    activity.sampledAt <= now + SKEW;
  const amount = (value: number | null | undefined) =>
    typeof value === "number" && Number.isFinite(value) ? value : null;

  // Assign anonymous account numbers from data.cards before applying saved order,
  // matching shared/project.ts while omitting orderId from the public output.
  const sourceCounts = new Map<string, number>();
  const numbered = data.cards.map((card, index) => {
    const publicSource =
      card.source && KNOWN_SOURCES.has(card.source) ? card.source : "source";
    const baseName = KNOWN_SOURCES.get(publicSource) ?? "Source";
    const n = (sourceCounts.get(publicSource) ?? 0) + 1;
    sourceCounts.set(publicSource, n);
    const multiple = (sourceTotals.get(publicSource) ?? 0) > 1;

    const status: PublicStatus = ALLOWED_STATUSES.has(card.status)
      ? card.status
      : "unavailable";
    const cached = Boolean(card.cached);
    const retained = Boolean(data.failed) || cached;
    const current = status === "available" && !retained;
    const observedMs =
      typeof card.observed === "number" && Number.isFinite(card.observed)
        ? card.observed
        : null;
    const forecastAt =
      current && observedMs !== null && observedMs <= now + SKEW
        ? iso(observedMs)
        : null;
    const canEstimate = current && fresh(observedMs, now);

    const idMap = new Map<string, string>();
    const usedIds = new Set<string>();
    const anonPools = new Map<string, { id: string; label: string }>();

    const known = KNOWN_SOURCES.has(publicSource);
    const usedLabels = new Set<string>();
    const windows: PublicWindow[] = card.meters.map((m, i) => {
      const duration = finiteDuration(m.seconds);
      let id = "window-" + i;
      let label = durationLabel(duration, i);
      let named = known;

      if (hasPools(publicSource) && isPoolWindow(m.id)) {
        const rawPool = poolId(m.id);
        const suffix = m.id.endsWith("-5h") ? "5h" : "weekly";
        if (rawPool) {
          const anon = publicPoolName(rawPool, anonPools);
          // An anonymized pool keeps its generic name.
          if (!KNOWN_POOLS.has(rawPool)) named = false;
          const candidateId = `${anon.id}-${suffix}`;
          if (!usedIds.has(candidateId)) {
            id = candidateId;
            label = `${anon.label} ${suffix === "5h" ? "5-hour" : "Weekly"}`;
          }
        }
      }
      while (usedIds.has(id)) id = `window-${i}-${usedIds.size}`;
      usedIds.add(id);
      if (!idMap.has(m.id)) idMap.set(m.id, id);
      if (named) label = publicWindowLabel(m.label) ?? label;
      // Two weekly limits must stay distinguishable when a name is withheld.
      for (let n = 2, base = label; usedLabels.has(label); n++)
        label = `${base} (${n})`;
      usedLabels.add(label);

      const passed = expired(m.reset);
      const tone =
        m.tone && ALLOWED_TONES.has(m.tone as PublicTone)
          ? (m.tone as PublicTone)
          : undefined;

      return {
        id,
        label,
        durationSeconds: duration,
        resetsAt: iso(m.reset),
        runsOutAt: iso(m.runsOut),
        ...(tone && { tone }),
        expired: passed,
        usedPct: passed ? null : finitePct(m.used),
        remainingPct: passed ? null : finitePct(m.remaining),
      };
    });

    const rulers = card.meters
      .map((m, i) => ({ m, win: windows[i] }))
      .filter(({ win }) => win.durationSeconds === WEEK)
      .map(({ m, win }) => {
        const pairedId = m.paired ? idMap.get(m.paired) : undefined;
        const slotLive =
          canEstimate &&
          Boolean(
            pairedId && windows.some((w) => w.id === pairedId && !w.expired),
          );
        return buildRuler(m, win.id, pairedId, win.expired, slotLive);
      });

    const account: PublicAccount = {
      source: publicSource,
      key: n === 1 ? publicSource : `${publicSource}#${n}`,
      name: multiple ? `${baseName} #${n}` : baseName,
      status,
      cached,
      retained,
      ...(card.problem === "deferred" && { problem: "deferred" as const }),
      observedAt: iso(observedMs),
      successfulAt: iso(card.successful),
      forecastAt,
      canEstimate,
      windows,
      activity: { rulers },
    };
    if (known) {
      const plan = publicPlan(card.plan);
      if (plan) account.plan = plan;
      const icon = publicIcon(card.icon);
      if (icon) account.icon = icon;
      const balances = (card.balances ?? [])
        .filter((b) => PUBLIC_BALANCES.has(b.label))
        .map((b): PublicBalance => {
          const passed = expired(b.reset);
          return {
            label: b.label,
            ...(b.unit && { unit: b.unit }),
            remaining: passed ? null : amount(b.remaining),
            used: passed ? null : amount(b.used),
            limit: passed ? null : amount(b.limit),
            resetsAt: iso(b.reset),
          };
        });
      if (balances.length) account.balances = balances;
      const details = (card.details ?? []).flatMap(
        (d) => publicDetail(d.label, d.value) ?? [],
      );
      if (details.length) account.details = details;
      if (activity !== undefined) {
        // Agents name a provider, not a login: two accounts cannot be told apart.
        account.running =
          activityFresh && sourceTotals.get(publicSource) === 1
            ? activity!.providers.has(publicSource)
              ? activity!.providers.get(publicSource)!
              : { fg: 0, bg: 0, details: [] }
            : null;
      }
    }
    return { account, orderId: card.orderId, index };
  });

  const accounts = numbered
    .sort(
      (a, b) =>
        (rank.get(a.orderId ?? "") ?? rank.size) -
          (rank.get(b.orderId ?? "") ?? rank.size) || a.index - b.index,
    )
    .map(({ account }) => account);

  return {
    version: 1,
    updatedAt: iso(data.checked),
    failed: Boolean(data.failed),
    displayAs: mode,
    accounts,
    ...(activity !== undefined && {
      activity: { sampledAt: iso(activity?.sampledAt) },
    }),
  };
}
