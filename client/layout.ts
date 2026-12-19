import { readingText, type Line } from "./summary";

export const iconSize = 14;
export const poolGap = 12;
export const iconGap = 6;
export const qualifierGap = 4;
export const valueGap = 8;
export const meterGap = 4;
export const minMeter = 16;
export type Mode = "meters" | "labels" | "compact" | "values" | "wrapped";
export type Widths = ReadonlyMap<string, number>;

export function poolName(row: Line) {
  return row.icon || row.provider ? row.qualifier || "" : row.name;
}

function identityWidth(row: Line, widths: Widths) {
  const name = poolName(row);
  const label = Math.ceil(widths.get(name) ?? 0);
  if (!row.icon && !row.provider) return label;
  return iconSize + (name ? qualifierGap + label : 0);
}

export function period(label: string, count: number, mode: Mode) {
  if (mode === "values" || mode === "wrapped") return "";
  // Paired windows always read 5h then 1w. Keep single-window labels longer.
  if (mode === "compact" && count === 2) return "";
  return label;
}

export function inlineLabels(rows: Line[]) {
  const labels = new Set<string>();
  for (const row of rows) {
    labels.add(poolName(row));
    for (const v of row.values) {
      labels.add(readingText(v));
      labels.add(" " + v.label);
    }
  }
  labels.delete("");
  labels.delete(" ");
  return [...labels];
}

// Decide once per sidebar entry. All tracks share the remaining width.
export function inlineLayout(rows: Line[], widths: Widths, available: number) {
  // Round each fragment up. Native layout events can round fractional glyph
  // widths down, which would move the last pool to a new line with meters.
  const width = (label: string) => Math.ceil(widths.get(label) ?? 0);
  let values = Math.max(0, rows.length - 1) * poolGap;
  let labels = 0,
    compact = 0,
    meters = 0;
  for (const row of rows) {
    values += identityWidth(row, widths) + iconGap;
    row.values.forEach((v, i) => {
      values += (i ? valueGap : 0) + width(readingText(v));
      const labelWidth = width(" " + v.label);
      labels += labelWidth;
      if (period(v.label, row.values.length, "compact")) compact += labelWidth;
      if (v.left !== null) meters++;
    });
  }
  available = Math.floor(available) - 1;
  const room = available - values - labels;
  let mode: Mode;
  if (meters && room >= meters * (minMeter + meterGap)) mode = "meters";
  else if (room >= 0) mode = "labels";
  else if (compact && values + compact <= available) mode = "compact";
  else if (values <= available) mode = "values";
  else mode = "wrapped";
  return {
    mode,
    track: mode === "meters" ? Math.floor(room / meters) - meterGap : 0,
  };
}

// Shared minimums in type-relative units. Text keeps its intrinsic width
// when a font, accessibility scale or longer label needs more room.
export function rowSlots(rows: Line[], size: number) {
  const named = rows.some((row) => poolName(row) !== "");
  const bounds = rows.some((row) =>
    row.values.some((v) => v.left !== null && /^[<>]/.test(readingText(v))),
  );
  return {
    identity: named ? iconSize + qualifierGap + size * 3.5 : iconSize,
    percentage: size * (bounds ? 4.25 : 3.25),
    period: size * 1.5,
  };
}
