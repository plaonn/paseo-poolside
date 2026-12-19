import { WEEK, type ViewData } from "../shared/report";

const iso = (t: number | null | undefined) =>
  t == null ? null : new Date(t).toISOString();
const round = (n: number) => Math.round(n * 1000) / 1000;

// Translate only the already sanitized host snapshot. The frame cannot query the daemon.
export function project(data: ViewData, overrides: string[] = []) {
  const exceptions = new Set(overrides);
  if (data.checked === null) return null;
  const counts = new Map<string, number>();
  const rank = new Map(data.order?.map((id, i) => [id, i]));
  const accounts = data.cards.map((card) => {
    const source = card.source ?? card.title;
    const n = (counts.get(source) ?? 0) + 1;
    counts.set(source, n);
    const multiple =
      data.cards.filter((c) => (c.source ?? c.title) === source).length > 1;
    const windows = card.meters.map((m) => ({
      id: m.id,
      pinKey: m.pinKey,
      pinned: !exceptions.has(m.pinKey ?? ""),
      label: m.label,
      durationSeconds: m.seconds,
      resetsAt: iso(m.reset),
      runsOutAt: iso(m.runsOut),
      tone: m.tone,
      usedPct: m.used,
      remainingPct: m.remaining,
    }));
    const rulers = card.meters
      .filter((m) => m.seconds === WEEK)
      .map((m) => {
        const s = m.scale;
        const ids = { weeklyId: m.id, fiveHourId: m.paired };
        if (!s)
          return {
            ...ids,
            status: m.paired
              ? m.count
                ? "insufficient"
                : "unavailable"
              : "unpaired",
          };
        return {
          ...ids,
          status: s.quality === "weak" ? "weak" : "ok",
          confidence: s.quality,
          slotPct: round(s.size),
          slotLow: round(s.low),
          slotHigh: round(s.high),
          slot:
            s.anchor === null
              ? null
              : {
                  openedPct: round(100 - s.anchor),
                  openedLow: round(s.openLow!),
                  openedHigh: round(s.openHigh!),
                },
        };
      });
    return {
      source,
      key: n === 1 ? source : source + "#" + n,
      orderId: card.orderId,
      name: card.title + (multiple ? " #" + n : ""),
      plan: card.plan,
      accountLabel: card.accountLabel,
      cached: card.cached,
      icon: card.icon,
      status: card.status,
      problem: card.problem,
      observedAt: iso(card.observed),
      successfulAt: iso(card.successful),
      windows,
      activity: { rulers },
      balances: card.balances?.map((b) => ({
        ...b,
        resetsAt: iso(b.reset),
        pinKey: b.pinKey,
        pinned: exceptions.has(b.pinKey ?? ""),
      })),
      details: card.details,
    };
  });
  return {
    generatedAt: iso(data.checked),
    activity: { version: 2 },
    accounts: accounts.sort(
      (a, b) =>
        (rank.get(a.orderId ?? "") ?? rank.size) -
        (rank.get(b.orderId ?? "") ?? rank.size),
    ),
  };
}
