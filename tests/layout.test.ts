import test from "node:test";
import assert from "node:assert/strict";
import {
  inlineLayout,
  poolName,
  measureLabels,
  rowLayout,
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

test("row layout reserves 100% even for 8%, accommodates decimals and aligns tracks", () => {
  const onlyPair = lines.slice(0, 1);
  const layout = rowLayout(lines, measured, 303);
  assert.deepEqual(rowLayout(onlyPair, measured, 303), layout);
  assert.equal(layout.number, 35);
  assert.equal(layout.unit, 16);
  assert.equal(layout.area % 2, 0);
  assert.equal(layout.showMeters, true);
  assert.equal(rowLayout(lines, measured, 175).stacked, true);
  const decimals: Line[] = [
    { name: "D", values: [{ left: 99.99, label: "5h" }] },
  ];
  const widths = new Map<string, number>(measured);
  widths.set(">99.9%", 45.5);
  assert.equal(rowLayout([...lines, ...decimals], widths, 303).number, 47);
  assert(measureLabels(onlyPair, false).includes("100%"));
});

test("rounded text measurements leave room for the percent sign in both columns", () => {
  const rows = [
    ...lines,
    {
      name: "Antigravity",
      qualifier: "Gemini",
      provider: "antigravity",
      values: [
        { left: 100, label: "5h" },
        { left: 36.2, label: "1w" },
      ],
    },
  ];
  const widths = new Map<string, number>(measured);
  widths.set("Gemini", 38);
  widths.set("36.2%", 37);
  assert(measureLabels(rows, false).includes("36.2%"));
  for (const available of [287, 303]) {
    const layout = rowLayout(rows, widths, available);
    assert.equal(layout.number, 38);
    assert.equal(layout.stacked, false);
    assert.equal(layout.showMeters, true);
    assert.deepEqual(rowLayout(rows.toReversed(), widths, available), layout);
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

test("pool rows reserve only the widest rendered identity and give all remaining space to the readings", () => {
  const widths = new Map<string, number>(measured);
  widths.set("Gemini", 38.3);
  widths.set("3P", 15);
  widths.set("Other", 75.5);
  const pools = [
    ...lines,
    { ...lines[0], qualifier: "Gemini" },
    { ...lines[0], qualifier: "3P" },
  ];
  const labels = measureLabels(pools, false);
  assert(labels.includes("Gemini") && labels.includes("3P"));
  assert(!labels.includes("Alpha"));
  // 14px icon + 4px gap + 39px text + 6px before the meters.
  assert.equal(rowLayout(pools, widths, 303).area, 240);
  assert.equal(rowLayout(pools.toReversed(), widths, 403).area, 340);
  assert.equal(rowLayout(lines, widths, 304).area, 284);
  const fallback = { name: "Other", values: lines[1].values };
  assert.equal(rowLayout([...pools, fallback], widths, 304).area, 222);
  assert.equal(rowLayout([fallback], widths, 305).area, 223);
});

test("a long fallback label can stack without squeezing the readings", () => {
  const widths = new Map<string, number>(measured);
  widths.set("Long provider", 185);
  const rows = [...lines, { name: "Long provider", values: lines[0].values }];
  const narrow = rowLayout(rows, widths, 300);
  assert.equal(narrow.stacked, true);
  assert.equal(narrow.area, 300);
  assert.equal(narrow.showMeters, true);
  assert.equal(rowLayout(rows, widths, 480).stacked, false);
});
