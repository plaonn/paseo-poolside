import { FIVE, WEEK, fresh, type ViewData } from "../shared/report";
import { project } from "./project";

export type Reading = { label: string; left: number | null };
export type Line = { name: string; values: Reading[] };

export function percent(value: number | null) {
  if (value === null) return "—";
  if (value > 0 && value < 0.1) return "<0.1%";
  if (value < 100 && value > 99.9) return ">99.9%";
  return Number(value.toFixed(1)) + "%";
}

// Keep distinct windows even when more than one pool belongs to the same login.
export function summary(data: ViewData, now: number): Line[] {
  const doc = project(data);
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
          rows.push({
            name: card.name + " · " + label,
            values: group.map(read),
          });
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
      rows.push({ name: card.name, values: pair.map(read) });
    }
    for (const m of rest) {
      if (used.has(m)) continue;
      const v = read(m);
      rows.push({
        name: card.name + " · " + m.label,
        values: [{ ...v, label: v.label === m.label ? "" : v.label }],
      });
    }
    if (!rows.length)
      rows.push({ name: card.name, values: [{ label: "", left: null }] });
    return rows;
  });
}
