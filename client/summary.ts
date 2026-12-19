import { FIVE, WEEK, fresh, type ViewData } from "../shared/report";
import { project } from "./project";

export type Reading = { label: string; left: number | null; amount?: string };
export type Line = {
  name: string;
  values: Reading[];
  icon?: string;
  provider?: string;
  qualifier?: string;
};

export function readingText(value: Reading) {
  return value.amount ?? percent(value.left);
}
export function percent(value: number | null) {
  if (value === null) return "—";
  if (value > 0 && value < 0.1) return "<0.1%";
  if (value < 100 && value > 99.9) return ">99.9%";
  return Number(value.toFixed(1)) + "%";
}

// Keep distinct windows even when more than one pool belongs to the same login.
export function summary(
  data: ViewData,
  now: number,
  overrides: string[] = [],
): Line[] {
  const doc = project(data, overrides);
  if (!doc) return [];
  return doc.accounts.flatMap((card) => {
    const live =
      !data.failed &&
      card.status === "available" &&
      fresh(Date.parse(card.observedAt ?? ""), now);
    const read = (m: (typeof card.windows)[number]): Reading => {
      const label =
        m.durationSeconds === FIVE
          ? "5h"
          : m.durationSeconds === WEEK
            ? "1w"
            : m.label;
      const left =
        m.remainingPct ?? (m.usedPct === null ? null : 100 - m.usedPct);
      return {
        label,
        left:
          live && (!m.resetsAt || Date.parse(m.resetsAt) > now) ? left : null,
      };
    };
    const rows: Line[] = [];
    const account = card.name.match(/ #(\d+)$/)?.[0].trim() ?? "";
    function add(values: Reading[], pool = "") {
      if (!values.length) return;
      rows.push({
        name: pool ? card.name + " · " + pool : card.name,
        values,
        icon: card.icon,
        provider: card.source.startsWith("source-") ? undefined : card.source,
        qualifier: [account, pool].filter(Boolean).join(" "),
      });
    }
    const used = new Set<(typeof card.windows)[number]>();
    if (card.source === "antigravity") {
      for (const [prefix, label] of [
        ["gemini", "Gemini"],
        ["3p", "3P"],
      ]) {
        const group = [prefix + "-5h", prefix + "-weekly"].flatMap((id) =>
          card.windows.filter((m) => m.id === id),
        );
        if (
          group.length &&
          new Set(group.map((m) => m.id)).size === group.length &&
          group.every(
            (m) => m.durationSeconds === (m.id.endsWith("-5h") ? FIVE : WEEK),
          )
        ) {
          group.forEach((m) => used.add(m));
          add(group.filter((m) => m.pinned).map(read), label);
        }
      }
    }
    const rest = card.windows.filter((m) => !used.has(m));
    const short = rest.filter((m) => m.durationSeconds === FIVE);
    const week = rest.filter((m) => m.durationSeconds === WEEK);
    if (
      card.source !== "antigravity" &&
      short.length <= 1 &&
      week.length <= 1 &&
      (short.length || week.length)
    ) {
      const pair = [...short, ...week];
      pair.forEach((m) => used.add(m));
      add(pair.filter((m) => m.pinned).map(read));
    }
    for (const m of rest) {
      if (!m.pinned || used.has(m)) continue;
      const v = read(m);
      add([{ ...v, label: v.label === m.label ? "" : v.label }], m.label);
    }
    for (const b of card.balances ?? []) {
      if (!b.pinned) continue;
      const amount =
        live && b.remaining !== null && (b.reset == null || b.reset > now)
          ? b.unit === "usd"
            ? "$" + b.remaining
            : String(b.remaining) +
              (b.unit && b.unit !== b.label.toLowerCase() ? " " + b.unit : "")
          : "—";
      add([{ label: "", left: null, amount }], b.label);
    }
    if (!rows.length && !card.windows.length && !card.balances?.length)
      add([{ label: "", left: null }]);
    return rows;
  });
}
