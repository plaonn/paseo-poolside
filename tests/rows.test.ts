import assert from "node:assert/strict";
import test from "node:test";
import Yoga, { type Node } from "yoga-layout";
import {
  iconGap,
  meterGap,
  minMeter,
  rowLabels,
  rowLayout,
  valueGap,
} from "../client/layout";
import type { Line } from "../client/summary";

const pool: Line = {
  name: "Antigravity · Gemini",
  provider: "antigravity",
  qualifier: "Gemini",
  pool: "Gemini",
  values: [
    { label: "5h", pct: 14.2 },
    { label: "1w", pct: 100 },
  ],
};

function layout(width: number, scale = 1, count = 2) {
  const widths = new Map<string, number>([
    ["Gemini", 44],
    ["Gemin…", 46],
    ["Gemi…", 38],
    ["Gem…", 32],
    ["Ge…", 24],
    ["G…", 16],
    ["14.2%", 39 * scale],
    ["100%", 35 * scale],
    ["5h", 16 * scale],
    ["1w", 18 * scale],
  ]);
  const line = { ...pool, values: pool.values.slice(0, count) };
  const slots = rowLayout([line], 13, widths, width);
  const config = Yoga.Config.create();
  config.setErrata(Yoga.ERRATA_ALL); // React Native defaults, including StretchFlexBasis
  const root = Yoga.Node.create(config);
  function child(parent: Node) {
    const n = Yoga.Node.create(config);
    parent.insertChild(n, parent.getChildCount());
    return n;
  }
  function row(n: Node, gap: number) {
    n.setFlexDirection(Yoga.FLEX_DIRECTION_ROW);
    n.setGap(Yoga.GUTTER_COLUMN, gap);
    n.setFlexWrap(Yoga.WRAP_WRAP);
  }
  function reading(parent: Node) {
    const n = child(parent);
    n.setFlexBasis(slots.flex.flexBasis);
    n.setFlexGrow(slots.flex.flexGrow);
    n.setFlexShrink(slots.flex.flexShrink);
    n.setMaxWidth(slots.flex.maxWidth);
    return n;
  }
  try {
    row(root, iconGap);
    const name = child(root);
    name.setFlexBasis(slots.identity);
    name.setHeight(16);
    const values = reading(root);
    row(values, valueGap);
    const cells = line.values.map(() => {
      const cell = reading(values);
      cell.setFlexDirection(Yoga.FLEX_DIRECTION_ROW);
      cell.setGap(Yoga.GUTTER_COLUMN, meterGap);
      const meter = child(cell);
      meter.setFlex(1);
      meter.setHeight(6);
      for (const width of [slots.percentage, slots.period]) {
        const text = child(cell);
        text.setMinWidth(width);
        text.setMeasureFunc(() => ({ width, height: 16 }));
      }
      return { cell, meter };
    });
    root.calculateLayout(width, undefined, Yoga.DIRECTION_LTR);
    assert.equal(name.getComputedWidth(), 19 + widths.get(slots.texts[0])!);
    assert.equal(values.getComputedLeft() + values.getComputedWidth(), width);
    return cells.map(({ cell, meter }) => {
      assert.ok(meter.getComputedWidth() >= minMeter);
      const end = cell.getComputedLeft() + cell.getComputedWidth();
      assert.ok(end <= values.getComputedWidth());
      return {
        y: cell.getComputedTop(),
        width: cell.getComputedWidth(),
        text: slots.texts[0],
      };
    });
  } finally {
    root.freeRecursive();
    config.free();
  }
}

test("native rows reserve the pool name and distribute only the remaining width", () => {
  assert.deepEqual(rowLabels([pool]), [
    "Gemini",
    "Gemin…",
    "Gemi…",
    "Gem…",
    "Ge…",
    "G…",
    "14.2%",
    "5h",
    "100%",
    "1w",
  ]);
  for (const width of [320, 390, 457]) {
    const [a, b] = layout(width);
    assert.equal(a.y, b.y);
    assert.ok(Math.abs(a.width - b.width) <= 1);
    assert.equal(a.width + valueGap + b.width, width - 63 - iconGap);
    assert.equal(layout(width, 1, 1)[0].width, width - 63 - iconGap);
  }
});

test("narrow rows and larger text wrap whole periods", () => {
  for (const [width, scale] of [
    [120, 1],
    [140, 1],
    [220, 1],
    [320, 2],
  ]) {
    const [a, b] = layout(width, scale);
    assert.ok(b.y > a.y);
    assert.equal(a.width, b.width);
    if (width === 120) assert.equal(a.width, width);
  }
});

test("shrink the name before wrapping and restore it as the sidebar grows", () => {
  // Two 86px readings, 8px between them, 6px after the name, 14px icon, 4px gap and 1px rounding reserve.
  for (const [width, text] of [
    [249, "Gemini"],
    [243, "Gemi…"],
    [237, "Gem…"],
    [229, "Ge…"],
    [221, "G…"],
    [220, "G…"],
    [320, "Gemini"],
  ] as const) {
    const [a, b] = layout(width);
    assert.equal(a.text, text);
    assert.equal(a.y === b.y, width >= 221);
  }
  assert.equal(layout(220, 1, 1)[0].text, "Gemini");
});

test("measure full account prefixes and never replace 3P with a wider 3…", () => {
  const rows = ["Gemini", "3P"].map((name) => ({
    ...pool,
    pool: name,
    account: "#12",
    qualifier: "#12 " + name,
  }));
  const widths = new Map(rowLabels(rows).map((label) => [label, 65]));
  assert.ok(widths.has("#12 G…"));
  widths.set("#12 G…", 41);
  widths.set("#12 3P", 40);
  const slots = rowLayout(rows, 13, widths, 220);
  assert.deepEqual(slots.texts, ["#12 G…", "#12 3P"]);
  assert.equal(slots.identity, 60);
});
