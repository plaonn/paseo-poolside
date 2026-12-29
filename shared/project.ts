import { KNOWN_SOURCES } from "./public-labels";
import {
  WEEK,
  SKEW,
  fresh,
  type Meter,
  type Scale,
  type ViewData,
} from "./report";

export const iso = (t: number | null | undefined) =>
  typeof t === "number" && Number.isFinite(t) ? new Date(t).toISOString() : null;

export const round = (n: number) => Math.round(n * 1000) / 1000;

function scaleFields(s: Scale, slotLive: boolean) {
  return {
    status: (s.quality === "weak" ? "weak" : "ok") as "weak" | "ok",
    confidence: s.quality,
    slotPct: round(s.size),
    slotLow: round(s.low),
    slotHigh: round(s.high),
    slot:
      s.anchor === null || !slotLive
        ? null
        : {
            openedPct: round(100 - s.anchor),
            openedLow: round(s.openLow!),
            openedHigh: round(s.openHigh!),
            ...(s.basis && { basis: s.basis }),
          },
    ...(s.intervals !== undefined && { intervals: s.intervals }),
    ...(s.through !== undefined && { through: iso(s.through) }),
    ...(s.varied && { varied: true }),
  };
}

// The top-level values are always the cumulative estimate. `recent` is the
// optional recent-window estimate; the renderer picks one by `estimateBasis`.
export function buildRuler(
  meter: Meter,
  weeklyId: string,
  fiveHourId: string | undefined,
  expired: boolean,
  slotLive: boolean,
) {
  const s = expired ? null : meter.scale;
  const recent =
    !expired && meter.recentScale
      ? { recent: scaleFields(meter.recentScale, slotLive) }
      : {};
  const ids = { weeklyId, ...(fiveHourId !== undefined && { fiveHourId }) };
  if (!s) {
    return {
      ...ids,
      status: (fiveHourId
        ? meter.count
          ? "insufficient"
          : "unavailable"
        : "unpaired") as "insufficient" | "unavailable" | "unpaired",
      ...recent,
    };
  }
  return { ...ids, ...scaleFields(s, slotLive), ...recent };
}

// The one view model: the panel renders it, and the web view publishes an
// anonymized copy (shared/public-view.ts). Accounts are in sampler order here.
export function projectAccounts(
  data: ViewData,
  overrides: string[],
  now: number,
) {
  const exceptions = new Set(overrides);
  const expired = (reset: number | null | undefined) =>
    reset != null && reset <= now;
  const counts = new Map<string, number>();
  const activity = data.activity;
  return data.cards.map((card) => {
    const source = card.source ?? card.title;
    const n = (counts.get(source) ?? 0) + 1;
    counts.set(source, n);
    const multiple =
      data.cards.filter((c) => (c.source ?? c.title) === source).length > 1;
    // Each quota expires on its own reset. Age only gates the active slot and forecasts.
    const retained = data.failed || !!card.cached;
    const current = card.status === "available" && !retained;
    const forecastAt =
      current && card.observed !== null && card.observed <= now + SKEW
        ? iso(card.observed)
        : null;
    const canEstimate = current && fresh(card.observed, now);

    // Agents name a provider, not a login: two accounts cannot be told apart.
    const running =
      !activity || !KNOWN_SOURCES.has(source)
        ? undefined
        : activity.sampledAt === null || multiple
          ? null
          : Object.hasOwn(activity.providers, source)
            ? activity.providers[source]
            : { fg: 0, bg: 0, details: [] };

    const windows = card.meters.map((m) => {
      const passed = expired(m.reset);
      return {
        id: m.id,
        pinKey: m.pinKey,
        pinned: !exceptions.has(m.pinKey ?? ""),
        label: m.label,
        durationSeconds: m.seconds,
        resetsAt: iso(m.reset),
        runsOutAt: iso(m.runsOut),
        tone: m.tone,
        expired: passed,
        usedPct: passed ? null : m.used,
        remainingPct: passed ? null : m.remaining,
      };
    });
    const rulers = card.meters
      .filter((m) => m.seconds === WEEK)
      .map((m) => {
        const five = windows.find((w) => w.id === m.paired);
        return buildRuler(
          m,
          m.id,
          five?.id,
          expired(m.reset),
          canEstimate && !!five && !five.expired,
        );
      });
    return {
      source,
      key: n === 1 ? source : source + "#" + n,
      orderId: card.orderId,
      ...(card.orderSlot && { orderSlot: card.orderSlot }),
      name: card.title + (multiple ? " #" + n : ""),
      plan: card.plan,
      accountLabel: card.accountLabel,
      cached: card.cached,
      retained,
      forecastAt,
      canEstimate,
      icon: card.icon,
      status: card.status,
      problem: card.problem,
      observedAt: iso(card.observed),
      successfulAt: iso(card.successful),
      windows,
      activity: { rulers },
      balances: card.balances?.map((b) => {
        const passed = expired(b.reset);
        return {
          ...b,
          canPin: b.remaining !== null,
          remaining: passed ? null : b.remaining,
          used: passed ? null : b.used,
          limit: passed ? null : b.limit,
          resetsAt: iso(b.reset),
          pinKey: b.pinKey,
          pinned: exceptions.has(b.pinKey ?? ""),
        };
      }),
      details: card.details,
      ...(running !== undefined && { running }),
    };
  });
}

// The saved card order; unsaved cards keep sampler order after the saved ones.
export function inCardOrder<
  T extends { orderId?: string; orderSlot?: string },
>(accounts: T[], order: string[] | undefined): T[] {
  const rank = new Map(order?.map((id, i) => [id, i]));
  const position = (account: T) =>
    (account.orderId !== undefined ? rank.get(account.orderId) : undefined) ??
    (account.orderSlot !== undefined ? rank.get(account.orderSlot) : undefined) ??
    rank.size;
  return [...accounts].sort((a, b) => position(a) - position(b));
}

// Translate only the already sanitized host snapshot. The frame cannot query the daemon.
export function project(
  data: ViewData,
  overrides: string[] = [],
  now = data.checked ?? Date.now(),
) {
  if (data.checked === null) return null;
  return {
    failed: data.failed,
    accounts: inCardOrder(
      projectAccounts(data, overrides, now),
      data.order,
    ),
    ...(data.activity && {
      activity: { sampledAt: iso(data.activity.sampledAt) },
    }),
  };
}
