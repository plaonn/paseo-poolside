import { URL } from "node:url";
import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  inlineLayout,
  poolName,
  inlineLabels,
  rowSlots,
  iconSize,
  period,
} from "../client/layout";
import { summary, type Line } from "../client/summary";
import { collect } from "../server/collect";
import { FIVE, WEEK } from "../shared/report";

const lines: Line[] = [
  {
    name: "Alpha",
    provider: "alpha",
    values: [
      { left: 8, label: "5h" },
      { left: 50, label: "1w" },
    ],
  },
  { name: "Beta", provider: "beta", values: [{ left: 100, label: "1w" }] },
];
const measured = new Map([
  ["8%", 18.5],
  ["50%", 26],
  ["100%", 34],
  [" 5h", 18],
  [" 1w", 20],
  ["5h", 14],
  ["1w", 16],
] as const);

test("the whole entry advances through wrap, values, compact labels, full labels and equal meters", () => {
  // 139px for the two icons, their values and gaps. Reserve 1px for rounding.
  const layout = (width: number) => inlineLayout(lines, measured, width);
  assert.equal(layout(139).mode, "wrapped");
  assert.equal(layout(140).mode, "values");
  assert.equal(layout(160).mode, "compact");
  assert.equal(layout(198).mode, "labels");
  assert.equal(layout(257).track, 0);
  assert.deepEqual(layout(258), { mode: "meters", track: 16 });
  assert.deepEqual(layout(291), { mode: "meters", track: 27 });
  assert.equal(period("1w", 2, "compact"), "");
  assert.equal(period("1w", 1, "compact"), "1w");
  assert.equal(period("1w", 1, "wrapped"), "");
});

test("row slots stay stable across whole and decimal readings, empty values and row order", () => {
  const decimal: Line = {
    ...lines[0],
    values: [
      { left: 100, label: "5h" },
      { left: 36.2, label: "1w" },
    ],
  };
  const normal = rowSlots(lines, 12);
  assert.deepEqual(rowSlots([decimal, ...lines], 12), normal);
  assert.deepEqual(rowSlots([...lines, decimal], 12), normal);
  assert.deepEqual(
    rowSlots([{ ...decimal, values: [{ left: null, label: "1w" }] }], 12),
    normal,
  );
  assert.deepEqual(
    rowSlots(
      [
        {
          ...decimal,
          values: [{ left: null, label: "", amount: "80000 credits" }],
        },
      ],
      12,
    ),
    normal,
  );
  assert.equal(
    rowSlots([decimal], 16).percentage,
    (normal.percentage * 16) / 12,
  );
  assert.equal(rowSlots([decimal], 16).period, (normal.period * 16) / 12);
});

test("bound markers reserve more room for all percentage slots", () => {
  const standard = rowSlots(lines, 12);
  for (const left of [0.01, 99.99]) {
    const row = { ...lines[0], values: [{ left, label: "5h" }] };
    assert.ok(rowSlots([...lines, row], 12).percentage > standard.percentage);
  }
});

test("both layouts keep account numbers, multi-pool names and unknown text fallbacks", () => {
  const now = Date.UTC(2035, 1, 1);
  const entry = (id: string, sourceId: string, windows: object[] = []) => ({
    id,
    sourceId,
    sourceLabel: sourceId,
    report: {
      status: "available",
      windows,
      observedAt: new Date(now).toISOString(),
    },
  });
  const data = collect(
    [
      entry("a", "codex"),
      entry("b", "codex"),
      entry("c", "antigravity", [
        { id: "gemini-5h", durationSeconds: FIVE },
        { id: "3p-weekly", durationSeconds: WEEK },
      ]),
      entry("d", "other"),
      {
        ...entry("e", "svg"),
        icon: '<svg viewBox="0 0 16 16"><circle r="5"/></svg>',
      },
    ],
    {},
    now,
  );
  const rows = summary(data, now);
  assert.deepEqual(rows.map(poolName), [
    "#1",
    "#2",
    "Gemini",
    "3P",
    "other",
    "",
  ]);
  assert.equal(rows[0].name, "codex #1");
  assert.equal(rows[2].name, "antigravity · Gemini");
  assert.equal(inlineLayout(rows, new Map(), 600).track, 0);
});

test("icon-only rows leave space for meters and named pools share a minimum", () => {
  const icons = rowSlots(lines, 12);
  assert.equal(icons.identity, iconSize);
  const pools = [
    ...lines,
    { ...lines[0], qualifier: "Gemini" },
    { ...lines[0], qualifier: "3P" },
  ];
  assert.ok(rowSlots(pools, 12).identity > icons.identity);
  assert.deepEqual(rowSlots(pools, 12), rowSlots(pools.toReversed(), 12));
  const labels = inlineLabels(pools);
  assert(
    labels.includes("Gemini") &&
      labels.includes("3P") &&
      !labels.includes("Alpha"),
  );
  assert(labels.includes(" 5h") && labels.includes(" 1w"));
});

test("per-pool rows render without measuring, clipping or duplicating labels", () => {
  const source = readFileSync(
    new URL("../client/summary-bar.tsx", import.meta.url),
    "utf8",
  );
  const rows = source.slice(source.indexOf("function Rows("));
  assert.match(rows, /flexWrap: "wrap"/);
  assert.match(rows, /flexShrink: 0/);
  assert.doesNotMatch(
    rows,
    /onLayout|inlineLabels|numberOfLines|ellipsizeMode|opacity: 0,/,
  );
  assert.doesNotMatch(
    source.slice(0, source.indexOf("function MeasuredInline(")),
    /onLayout|inlineLabels\(/,
  );
});
