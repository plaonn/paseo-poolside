import assert from "node:assert/strict";
import test from "node:test";
import Yoga, { type Node } from "yoga-layout";
import {
  iconSize,
  qualifierGap,
  iconGap,
  meterGap,
  minMeter,
  rowLabels,
  recordWidth,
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

function metrics(scale = 1) {
  return new Map<string, number>([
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
}

function layout(
  width: number,
  scale = 1,
  count = 2,
  pending = false,
  fromLoading = false,
) {
  const widths = metrics(scale);
  const line = { ...pool, values: pool.values.slice(0, count) };
  const measured = new Map(widths);
  if (pending) measured.delete("Gemini");
  const slots = rowLayout([line], 13, measured, width);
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
  function reading(parent: Node, basis: number | "100%") {
    const n = child(parent);
    const style = slots.flex(basis);
    assert.ok(!("flexBasis" in style));
    n.setWidth(style.width);
    n.setFlexGrow(style.flexGrow);
    n.setFlexShrink(style.flexShrink);
    n.setMaxWidth(style.maxWidth);
    return n;
  }
  try {
    row(root, iconGap);
    root.setAlignItems(
      slots.wrapped ? Yoga.ALIGN_FLEX_START : Yoga.ALIGN_CENTER,
    );
    const name = child(root);
    name.setMaxWidth(slots.identityStyle.maxWidth);
    if (slots.identityStyle.width !== undefined) {
      name.setWidth(slots.identityStyle.width);
    } else {
      name.setMinWidth(slots.identityStyle.minWidth);
      const sizer = child(name);
      sizer.setMargin(Yoga.EDGE_LEFT, iconSize + qualifierGap + 1);
      sizer.setHeight(0);
      sizer.setOverflow(Yoga.OVERFLOW_HIDDEN);
      child(sizer).setMeasureFunc(() => ({
        width: Math.max(...slots.pending.map((text) => widths.get(text)!)),
        height: 16,
      }));
    }
    const visible = child(name);
    visible.setHeight(16);
    visible.setWidth(iconSize); // icon-only row shares the widest label

    const values = reading(root, slots.groupBasis[0]);
    row(values, valueGap);
    let first: Node | undefined;
    if (fromLoading) {
      const loading = rowLayout(
        [{ name: "Poolside", values: [{ label: "", pct: null }] }],
        13,
        widths,
        width,
      );
      values.setWidth(loading.groupBasis[0]);
      first = reading(values, loading.cells[0][0].basis);
      root.calculateLayout(width, undefined, Yoga.DIRECTION_LTR);
      values.setWidth(slots.groupBasis[0]);
    }
    const cells = slots.cells[0].map(({ basis, label, percentage }, i) => {
      const target = slots.wrapped ? "100%" : basis;
      const cell = i === 0 && first ? first : reading(values, target);
      if (cell === first) cell.setWidth(slots.flex(target).width);
      cell.setJustifyContent(
        slots.meter ? Yoga.JUSTIFY_FLEX_START : Yoga.JUSTIFY_FLEX_END,
      );
      cell.setFlexDirection(Yoga.FLEX_DIRECTION_ROW);
      cell.setGap(Yoga.GUTTER_COLUMN, meterGap);
      const meter = slots.meter ? child(cell) : null;
      meter?.setFlex(1);
      meter?.setHeight(6);
      for (const width of label ? [percentage, slots.period] : [percentage]) {
        const text = child(cell);
        text.setMinWidth(width);
        text.setMeasureFunc(() => ({ width, height: 16 }));
      }
      return { cell, meter, label };
    });
    root.calculateLayout(width, undefined, Yoga.DIRECTION_LTR);
    assert.equal(name.getComputedWidth(), 19 + widths.get(slots.texts[0])!);
    assert.equal(values.getComputedLeft() + values.getComputedWidth(), width);
    if (slots.wrapped && values.getComputedLeft() > 0) {
      assert.equal(name.getComputedTop(), values.getComputedTop());
    }
    return cells.map(({ cell, meter, label }) => {
      if (meter) assert.ok(meter.getComputedWidth() >= slots.meter);
      const last = cell.getChild(cell.getChildCount() - 1);
      assert.ok(
        last.getComputedLeft() + last.getComputedWidth() <=
          cell.getComputedWidth(),
      );
      const end = cell.getComputedLeft() + cell.getComputedWidth();
      assert.ok(end <= values.getComputedWidth());
      return {
        x:
          values.getComputedLeft() +
          cell.getComputedLeft() +
          (meter?.getComputedLeft() ?? 0),
        track: meter?.getComputedWidth(),
        y: cell.getComputedTop(),
        width: cell.getComputedWidth(),
        text: slots.texts[0],
        meter: slots.meter,
        label,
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

test("reduce tracks, then remove them, then omit paired labels, then stack", () => {
  for (const [width, meter, labels, stack] of [
    [223, minMeter, true, false],
    [222, 8, true, false],
    [207, 8, true, false],
    [206, 0, true, false],
    [173, 0, true, false],
    [172, 0, false, false],
    [125, 0, false, false],
    [124, 0, true, true],
    [120, 0, true, true],
  ] as const) {
    const [a, b] = layout(width);
    assert.equal(a.meter, meter);
    assert.deepEqual([a.label, b.label], labels ? ["5h", "1w"] : ["", ""]);
    assert.equal(b.y > a.y, stack);
  }
  assert.equal(layout(140)[1].y, 0);
  assert.equal(layout(320, 2)[1].y, 0);
  assert.ok(layout(190, 2)[1].y > 0);
  assert.equal(layout(120, 1, 1)[0].label, "5h");
});

test("missing measurements do not collapse a wide name column", () => {
  for (const missing of rowLabels([pool])) {
    const widths = metrics();
    widths.set(missing, 0);
    assert.equal(rowLayout([pool], 13, widths, 320).texts[0], "Gemini");
  }
  assert.equal(rowLayout([pool], 13, new Map(), 320).texts[0], "Gemini");
  assert.equal(rowLayout([pool], 13, metrics(), 0).texts[0], "Gemini");
});

test("shrink the name before wrapping and restore it as the sidebar grows", () => {
  // Two 87px readings, 8px between them, 6px after the name, 14px icon, 4px gap and 1px rounding reserve.
  for (const [width, text] of [
    [251, "Gemini"],
    [245, "Gemi…"],
    [239, "Gem…"],
    [231, "Ge…"],
    [223, "G…"],
    [222, "Ge…"],
    [206, "Gemini"],
    [172, "Gemini"],
    [320, "Gemini"],
  ] as const) {
    const [a, b] = layout(width);
    assert.equal(a.text, text);
    assert.equal(a.y, b.y);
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

test("only known 5h and 1w pairs hide periods, even with mixed single windows", () => {
  const single = { ...pool, values: [pool.values[1]] };
  const slots = rowLayout([pool, single], 13, metrics(), 150);
  assert.deepEqual(
    slots.cells.map((line) => line.map((c) => c.label)),
    [["", ""], ["1w"]],
  );
  const reversed = { ...pool, values: pool.values.toReversed() };
  const fallback = rowLayout([reversed], 13, metrics(), 150);
  assert.ok(fallback.wrapped);
  assert.deepEqual(
    fallback.cells[0].map((c) => c.label),
    ["1w", "5h"],
  );
});

test("pending Gemini uses its glyph width and leaves the same tracks as a measured row", () => {
  for (const width of [320, 391, 457]) {
    const actual = layout(width, 1, 2, true);
    assert.deepEqual(actual, layout(width));
    assert.equal(actual[0].x, 14 + 4 + 44 + 1 + iconGap);
    assert.ok(Math.abs(actual[0].track! - actual[1].track!) <= 1);
  }
  const widths = metrics();
  widths.delete("Gem…");
  const slots = rowLayout([pool], 13, widths, 239);
  assert.equal(slots.texts[0], "Ge…");
  assert.deepEqual(slots.pending, []);
});

test("a late loading event cannot discard measurements from the ready sidebar", () => {
  const active = new Set(["13:Gemini", "13:3P", "13:75%"]);
  const ready = new Map([
    ["13:Gemini", 44],
    ["13:3P", 16],
  ]);
  assert.equal(recordWidth(ready, active, "13:Poolside", 50), ready);
  assert.equal(recordWidth(ready, active, "13:Gemini", 0), ready);
  const next = recordWidth(ready, active, "13:75%", 29);
  assert.equal(next.get("13:Gemini"), 44);
  assert.equal(next.get("13:75%"), 29);
});

test("reusing the loading cell keeps both period boundaries aligned with fresh rows", () => {
  for (const width of [391, 320, 223, 165, 120]) {
    const reused = layout(width, 1, 2, false, true);
    assert.deepEqual(reused, layout(width));
    if (width === 391) {
      const [five, week] = reused;
      assert.equal(five.width, 157);
      assert.equal(week.width, five.width);
      assert.equal(week.track, five.track);
      assert.equal(week.x, five.x + five.width + valueGap);
    }
  }
});
