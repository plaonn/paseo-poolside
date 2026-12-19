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

export function measureLabels(rows: Line[], inline: boolean) {
  const labels = new Set<string>(inline ? [] : ["100%", "5h", "1w"]);
  for (const row of rows) {
    labels.add(poolName(row));
    for (const v of row.values) {
      labels.add(readingText(v));
      labels.add(inline ? " " + v.label : v.label);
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

export function rowLayout(rows: Line[], widths: Widths, available: number) {
  const width = (label: string) => Math.ceil(widths.get(label) ?? 0);
  // onLayout can round a fractional text width down before we receive it.
  // Take one pixel from every track to keep the two columns aligned.
  const widest = Math.max(
    width("100%"),
    ...rows.flatMap((row) =>
      row.values.map((v) => (v.amount ? 0 : width(readingText(v)))),
    ),
  );
  const number = widest + 1;
  const unit = Math.max(width("5h"), width("1w"));
  const count = rows.some((r) => r.values.length === 2) ? 2 : 1;
  const text = number + 4 + unit;
  const minimum = Math.max(
    count * text + (count - 1) * valueGap,
    ...rows.flatMap((r) => r.values.map((v) => width(v.amount ?? ""))),
  );
  // Reserve one shared label column, even for icon-only rows. Keep text
  // readable on narrow screens by moving the readings below the identity.
  const identity = Math.max(
    0,
    ...rows.map((row) => identityWidth(row, widths)),
  );
  const remaining = available - identity - iconGap;
  const stacked = remaining < minimum + count * (meterGap + minMeter);
  const target = stacked ? available : remaining;
  const area = Math.floor(target / count) * count;
  const slot = Math.floor((area - (count - 1) * valueGap) / count);
  return {
    number,
    unit,
    area,
    stacked,
    showMeters: slot >= text + meterGap + minMeter,
  };
}
