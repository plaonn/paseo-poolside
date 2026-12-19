import { URL } from "node:url";
import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  inlineLayout,
  poolName,
  poolText,
  inlineLabels,
  rowSlots,
  rowLayout,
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
      { pct: 8, label: "5h" },
      { pct: 50, label: "1w" },
    ],
  },
  { name: "Beta", provider: "beta", values: [{ pct: 100, label: "1w" }] },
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
  const layout = (width: number) => {
    const { mode, track } = inlineLayout(lines, measured, width);
    return { mode, track };
  };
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
      { pct: 100, label: "5h" },
      { pct: 36.2, label: "1w" },
    ],
  };
  const normal = rowSlots(lines, 12);
  assert.deepEqual(rowSlots([decimal, ...lines], 12), normal);
  assert.deepEqual(rowSlots([...lines, decimal], 12), normal);
  assert.deepEqual(
    rowSlots([{ ...decimal, values: [{ pct: null, label: "1w" }] }], 12),
    normal,
  );
  assert.deepEqual(
    rowSlots(
      [
        {
          ...decimal,
          values: [{ pct: null, label: "", amount: "80000 credits" }],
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
  for (const pct of [0.01, 99.99]) {
    const row = { ...lines[0], values: [{ pct, label: "5h" }] };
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
  const widths = new Map([["Gemini", 44], ["3P", 16]]);
  const layout = (rows: Line[]) => rowLayout(rows, 12, widths, 320);
  const icons = layout(lines);
  assert.equal(icons.identity, iconSize);
  const pools = [
    ...lines,
    { ...lines[0], qualifier: "Gemini" },
    { ...lines[0], qualifier: "3P" },
  ];
  assert.ok(layout(pools).identity > icons.identity);
  assert.equal(layout(pools).identity, layout(pools.toReversed()).identity);
  const reversed = layout(pools.toReversed());
  assert.deepEqual(layout(pools).texts, reversed.texts.reverse());
  const labels = inlineLabels(pools);
  assert(
    labels.includes("Gemini") &&
      labels.includes("3P") &&
      !labels.includes("Alpha"),
  );
  assert(labels.includes(" 5h") && labels.includes(" 1w"));
});

test("per-pool rows share one measured identity column and never measure themselves", () => {
  const source = readFileSync(
    new URL("../client/summary-bar.tsx", import.meta.url),
    "utf8",
  );
  const render = source.slice(
    source.indexOf("labels={rowLabels(rows)}"),
    source.indexOf("type ContentProps"),
  );
  assert.match(render, /available=\{available\}/);
  const rows = source.slice(source.indexOf("function Rows("));
  assert.match(rows, /flexWrap: "wrap"/);
  assert.equal(rows.match(/\.\.\.slots\.flex\b/g)?.length, 2);
  assert.doesNotMatch(
    rows,
    /onLayout|inlineLabels|numberOfLines|ellipsizeMode|opacity: 0,|flexBasis:/,
  );
  assert.doesNotMatch(
    source.slice(0, source.indexOf("function Measured(")),
    /onLayout/,
  );
});

test("pool names start short and grow with spare width before meters get it", () => {
  const mk = (pool: string): Line => ({
    name: "agy · " + pool,
    provider: "agy",
    account: "#1",
    pool,
    qualifier: "#1 " + pool,
    values: [{ label: "5h", pct: 50 }],
  });
  const rows = [mk("Gemini")];
  const widths = new Map<string, number>([
    ["#1 Gemini", 60],
    ["Gemini", 40],
    ["Gemin…", 36],
    ["Gemi…", 30],
    ["Gem…", 24],
    ["Ge…", 18],
    ["G…", 12],
    ["50%", 24],
    [" 5h", 14],
  ]);
  const at = (w: number) => inlineLayout(rows, widths, w);
  // Required width = icon 14 + gap 4 + name + gap 6 + value 24 + label 14 + one
  // minimum meter 20, plus 1px rounding reserve. "#1 " adds 20 to the name.
  const need = (name: number) => 14 + 4 + (20 + name) + 6 + 24 + 14 + 20 + 1;
  const full = at(need(40));
  assert.equal(full.mode, "meters");
  assert.equal(full.texts[0], "#1 Gemini");
  const mid = at(need(24) + 1);
  assert.equal(mid.mode, "meters");
  assert.equal(mid.texts[0], "#1 Gem…");
  const tight = at(need(12));
  assert.equal(tight.mode, "meters");
  assert.equal(tight.texts[0], "#1 G…");
  assert.ok(inlineLabels(rows).includes("Gem…"));
  assert.equal(poolText(rows[0], 0), "#1 Gemini");
});
