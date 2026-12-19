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

// Layout events can arrive after the loading placeholder has been replaced.
// Only the currently mounted labels may update or prune the measurement cache.
export function recordWidth(
  previous: Widths,
  active: ReadonlySet<string>,
  id: string,
  width: number,
): Widths {
  if (!active.has(id) || !(width > 0) || previous.get(id) === width)
    return previous;
  const next = new Map([...previous].filter(([key]) => active.has(key)));
  next.set(id, width);
  return next;
}

export function poolName(row: Line) {
  return row.icon || row.provider ? row.qualifier || "" : row.name;
}

// Candidate pool names from full to one character plus an ellipsis. Only the
// pool part ever shrinks; account numbers stay whole so accounts remain
// distinguishable.
export function poolSteps(pool: string) {
  const chars = [...pool];
  const out = [pool];
  for (let k = chars.length - 1; k >= 1; k--)
    out.push(chars.slice(0, k).join("") + "…");
  return out;
}
export function shortPool(pool: string) {
  return poolSteps(pool).at(-1)!;
}
function shrinkable(row: Line) {
  return !!(row.icon || row.provider) && !!row.pool;
}
export function poolText(row: Line, step = 0) {
  const name = poolName(row);
  if (!step || !shrinkable(row)) return name;
  const steps = poolSteps(row.pool!);
  return [row.account, steps[Math.min(step, steps.length - 1)]]
    .filter(Boolean)
    .join(" ");
}
function stepCount(row: Line) {
  return shrinkable(row) ? poolSteps(row.pool!).length : 1;
}

function identityWidth(row: Line, widths: Widths, step = 0) {
  const name = poolName(row);
  let label = Math.ceil(widths.get(name) ?? 0);
  if (step && shrinkable(row)) {
    const steps = poolSteps(row.pool!);
    const w = (t: string) => Math.ceil(widths.get(t) ?? 0);
    label = Math.max(0, label - w(row.pool!) + w(steps[Math.min(step, steps.length - 1)]));
  }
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
    if (row.pool) {
      for (const t of poolSteps(row.pool)) labels.add(t);
    }
    for (const v of row.values) {
      labels.add(readingText(v));
      labels.add(" " + v.label);
    }
  }
  labels.delete("");
  labels.delete(" ");
  return [...labels];
}

const rank: Record<Mode, number> = {
  wrapped: 0,
  values: 1,
  compact: 2,
  labels: 3,
  meters: 4,
};

// Decide once per sidebar entry. All tracks share the remaining width.
// Start with every pool name at its shortest, then give spare width back to
// the names (shortest first, one step at a time) while the mode does not get
// worse. Whatever is still left goes to the meters.
export function inlineLayout(rows: Line[], widths: Widths, available: number) {
  const steps = rows.map((r) => stepCount(r) - 1);
  const base = evaluate(rows, widths, available, steps);
  const frozen = new Set<number>();
  for (;;) {
    let pick = -1;
    for (let i = 0; i < rows.length; i++) {
      if (steps[i] <= 0 || frozen.has(i)) continue;
      if (pick < 0 || steps[i] > steps[pick]) pick = i;
    }
    if (pick < 0) break;
    steps[pick]--;
    if (rank[evaluate(rows, widths, available, steps).mode] < rank[base.mode]) {
      steps[pick]++;
      frozen.add(pick);
    }
  }
  const result = evaluate(rows, widths, available, steps);
  return { ...result, texts: rows.map((r, i) => poolText(r, steps[i])) };
}

function evaluate(
  rows: Line[],
  widths: Widths,
  available: number,
  steps: number[],
) {
  // Round each fragment up. Native layout events can round fractional glyph
  // widths down, which would move the last pool to a new line with meters.
  const width = (label: string) => Math.ceil(widths.get(label) ?? 0);
  let values = Math.max(0, rows.length - 1) * poolGap;
  let labels = 0,
    compact = 0,
    meters = 0;
  rows.forEach((row, r) => {
    values += identityWidth(row, widths, steps[r]) + iconGap;
    row.values.forEach((v, i) => {
      values += (i ? valueGap : 0) + width(readingText(v));
      const labelWidth = width(" " + v.label);
      labels += labelWidth;
      if (period(v.label, row.values.length, "compact")) compact += labelWidth;
      if (v.pct !== null) meters++;
    });
  });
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

// Measure the complete label, including the account prefix, in the same font
// as the row. An ellipsis can be wider than the characters it replaces.
function rowNames(row: Line) {
  if (!shrinkable(row)) return [poolName(row)];
  return poolSteps(row.pool!).map((part) =>
    [row.account, part].filter(Boolean).join(" "),
  );
}

export function rowLabels(rows: Line[]) {
  const labels = new Set(rows.flatMap(rowNames));
  for (const { values } of rows) {
    for (const v of values) {
      if (!v.amount) labels.add(readingText(v));
      if (v.label) labels.add(v.label);
    }
  }
  labels.delete("");
  return [...labels];
}

// Shared minimums in type-relative units. Text keeps its intrinsic width
// when a font, accessibility scale or longer label needs more room.
export function rowSlots(rows: Line[], size: number, widths?: Widths) {
  const width = (s: string) => Math.ceil(widths?.get(s) ?? 0);
  const values = rows.flatMap((row) => row.values);
  const bounds = values.some(
    (v) => v.pct !== null && /^[<>]/.test(readingText(v))
  );
  const percentage = Math.max(
    size * (bounds ? 4.25 : 3.25),
    ...values.map((v) => (v.amount ? 0 : width(readingText(v))))
  );
  const period = Math.max(size * 1.5, ...values.map((v) => width(v.label)));
  return { percentage, period };
}

export function rowLayout(
  rows: Line[],
  size: number,
  widths: Widths,
  available: number,
) {
  const slots = rowSlots(rows, size, widths);
  // Round text columns separately so Yoga cannot round the final label past its cell.
  const periodWidth = Math.ceil(slots.period);
  const candidates = rows.map(rowNames);
  // Let native text size pending names directly in the shared column.
  const nameWidth = (text: string) =>
    text ? qualifierGap + Math.ceil(widths.get(text) || 0) + 1 : 0;
  // Skip unmeasured abbreviations. If even the full name is pending,
  // allow room for a short label when choosing a mode, without assigning
  // that width to the column. Native ellipsis handles the remaining limit.
  const choices = candidates.map((names) =>
    widths.get(names[0])
      ? names.filter((name) => widths.get(name))
      : [names[0]],
  );
  const minimum = Math.max(
    0,
    ...choices.map((names, i) => {
      if (!names[0] || widths.get(names[0]))
        return Math.min(...names.map(nameWidth));
      const prefix = rows[i].account?.length ?? 0;
      return qualifierGap + (prefix + 2) * size + 1;
    }),
  );
  const room =
    available > 0 ? Math.floor(available) - iconGap - iconSize : Infinity;
  const paired = (row: Line) =>
    row.values.length === 2 &&
    row.values[0].label === "5h" &&
    row.values[1].label === "1w";

  // Try each presentation with the narrowest shared name column. Once it
  // fits, spend any spare space on longer names before growing the tracks.
  function plan(
    meter: number,
    mode: "labels" | "compact" | "wrapped" = "labels",
  ) {
    const wrapped = mode === "wrapped";
    const cells = rows.map((row) =>
      row.values.map((value) => {
        const label = mode === "compact" && paired(row) ? "" : value.label;
        const measured = widths.get(readingText(value));
        const percentage =
          !meter && measured && !value.amount
            ? Math.ceil(measured) + 1
            : Math.ceil(slots.percentage);
        const basis = Math.ceil(
          percentage +
            (meter ? meter + meterGap : 0) +
            (label ? periodWidth + meterGap : 0),
        );
        return { label, percentage, basis };
      }),
    );
    const needed = Math.max(
      0,
      ...cells.map((line) =>
        wrapped
          ? Math.max(...line.map((cell) => cell.basis))
          : line.reduce((sum, cell) => sum + cell.basis, 0) +
            (line.length - 1) * valueGap,
      ),
    );
    return { cells, meter, wrapped, needed };
  }
  let result = plan(minMeter);
  if (result.needed + minimum > room) result = plan(minMeter / 2);
  if (result.needed + minimum > room) result = plan(0);
  if (result.needed + minimum > room) result = plan(0, "compact");
  // Show periods again when stacked, and align the identity to the first.
  if (result.needed + minimum > room) result = plan(0, "wrapped");

  const budget = Math.max(room - result.needed, minimum);
  const texts = choices.map(
    (names) => names.find((name) => nameWidth(name) <= budget) ?? names[0],
  );
  const identity = iconSize + Math.max(0, ...texts.map(nameWidth));
  const pending = [
    ...new Set(texts.filter((text) => text && !widths.get(text))),
  ];
  const identityStyle = pending.length
    ? {
        minWidth: identity,
        maxWidth: available > 0 ? iconSize + budget : ("100%" as const),
      }
    : { width: identity, maxWidth: "100%" as const };
  // Fabric can clone the loading cell with its computed flexBasis intact.
  // Yoga resolves width afresh, even when the same cell gains a period label.
  const flex = (width: number | "100%") =>
    ({
      width,
      flexGrow: 1,
      flexShrink: 0,
      maxWidth: "100%",
    }) as const;
  const groupBasis = result.cells.map((line) =>
    Math.max(0, ...line.map((cell) => cell.basis)),
  );
  return {
    ...result,
    period: periodWidth,
    flex,
    groupBasis,
    identity,
    identityStyle,
    pending,
    texts,
  };
}
