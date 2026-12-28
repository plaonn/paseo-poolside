import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { display } from "../shared/display";
import { dashboard } from "../client/dashboard";
import { project } from "../client/project";
import { percent, summary } from "../client/summary";
import { collect } from "../server/collect";
import { openOrder } from "../server/order";
import { FIVE, WEEK, FRESH } from "../shared/report";

const now = Date.UTC(2035, 1, 1);
function report(sourceId: string, windows: object[] = [], id = sourceId) {
  return {
    id: "private-" + id,
    sourceId,
    sourceLabel: sourceId,
    report: {
      status: "available",
      observedAt: new Date(now).toISOString(),
      windows,
    },
  };
}
test("sidebar prioritizes remaining, including true zero, and drops expired numbers", () => {
  const data = collect(
    [
      report("test", [
        { id: "long", durationSeconds: WEEK, usedPct: 23 },
        {
          id: "short",
          durationSeconds: FIVE,
          usedPct: 99.8,
          remainingPct: 0,
          resetsAt: new Date(now + 1000).toISOString(),
        },
      ]),
    ],
    {},
    now,
  );
  const values = (at: number, mode?: "remaining" | "used") =>
    summary(data, at, [], mode)[0].values;
  assert.deepEqual(values(now), [
    { label: "5h", pct: 0 },
    { label: "1w", pct: 77 },
  ]);
  assert.deepEqual(values(now, "used"), [
    { label: "5h", pct: 99.8 },
    { label: "1w", pct: 23 },
  ]);
  assert.equal(values(now + 1000)[0].pct, null);
  assert.equal(values(now + 1000, "used")[0].pct, null);
  assert.deepEqual(
    values(now + FRESH + 1).map((v) => v.pct),
    [null, 77],
  );
  assert.deepEqual(
    values(now + FRESH + 1, "used").map((v) => v.pct),
    [null, 23],
  );
  data.failed = true;
  assert.deepEqual(
    values(now).map((v) => v.pct),
    [0, 77],
  );
  assert.deepEqual(
    values(now, "used").map((v) => v.pct),
    [99.8, 23],
  );
  assert.equal(summary(data, now)[0].retained, true);
  assert.deepEqual([null, 0, 0.01, 1.25, 99.99, 100].map(percent), [
    "—",
    "0%",
    "<0.1%",
    "1.3%",
    ">99.9%",
    "100%",
  ]);
});
test("missing data never becomes a usage percentage", () => {
  const data = collect([], {}, now);
  assert.deepEqual(summary(data, now), []);
  assert.deepEqual(summary({ ...data, checked: null }, now), []);
  const missing = collect(
    [
      report("empty"),
      report("unknown", [{ id: "empty", durationSeconds: FIVE }]),
    ],
    {},
    now,
  );
  assert(
    summary(missing, now).every(
      (row) => row.values.length === 1 && row.values[0].pct === null,
    ),
  );
});
test("separate pool names and values survive mixed window order", () => {
  const windows = ["3p-weekly", "gemini-5h", "3p-5h", "gemini-weekly"].map(
    (id, i) => ({
      id,
      durationSeconds: id.endsWith("5h") ? FIVE : WEEK,
      remainingPct: 10 + i,
    }),
  );
  const lines = summary(
    collect([report("antigravity", windows)], {}, now),
    now,
  );
  assert.deepEqual(
    lines.map((r) => [r.name, ...r.values.map((v) => v.pct)]),
    [
      ["antigravity · Gemini", 11, 13],
      ["antigravity · 3P", 12, 10],
    ],
  );
  const other = summary(
    collect(
      [
        report(
          "other",
          windows.map((w, i) => ({ ...w, label: "Pool " + i })),
        ),
      ],
      {},
      now,
    ),
    now,
  );
  assert.equal(other.length, 4);
  assert(other.every((r) => r.values.length === 1));
});
test("ambiguous pool identities stay on separate lines", () => {
  const duplicate = {
    id: "gemini-5h",
    durationSeconds: FIVE,
    remainingPct: 33,
  };
  const data = collect(
    [
      report("antigravity", [
        duplicate,
        duplicate,
        { id: "other", durationSeconds: WEEK, remainingPct: 44 },
      ]),
    ],
    {},
    now,
  );
  const rows = summary(data, now);
  assert.equal(rows.length, 3);
  assert(rows.every((row) => row.values.length === 1));
});
test("host order is shared with the summary, stable across missing reports and isolated from history", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "poolside-order-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const history = join(dir, "history-v1.json");
  writeFileSync(history, "unchanged");
  const data = collect(
    [report("claude"), report("codex", [], "a"), report("codex", [], "b")],
    {},
    now,
  );
  const [a, b, c] = data.cards.map((card) => card.orderId!);
  const store = openOrder(dir);
  assert(!store.save([a, b, b], data.cards));
  assert(!store.save([a, b], data.cards));
  assert(!store.save([a, b, "0".repeat(64)], data.cards));
  assert(store.save([c, b, a], data.cards));
  assert(store.save([a, c], [data.cards[0], data.cards[2]]));
  assert.deepEqual(openOrder(dir).get(), [a, b, c]);
  assert(store.save([c, b, a], data.cards));
  data.order = openOrder(dir).get();
  const expected = ["codex #2", "codex #1", "claude"];
  assert.deepEqual(
    project(data)?.accounts.map((x) => x.name),
    expected,
  );
  assert.deepEqual(
    summary(data, now).map((x) => x.name),
    expected,
  );
  assert.equal(readFileSync(history, "utf8"), "unchanged");
  const file = join(dir, "card-order.json");
  assert.doesNotMatch(readFileSync(file, "utf8"), /private|claude|codex/);
  writeFileSync(file, "broken");
  assert.deepEqual(openOrder(dir).get(), []);
});
test("dashboard only starts a drag from the grip and has no mode switch", () => {
  assert.doesNotMatch(dashboard, /modePaseo|modeActivity|editBtn|viewMode/);
  assert.match(dashboard, /grip.onpointerdown/);
  assert.match(dashboard, /grip.onpointercancel/);
  assert.match(dashboard, /touch-action: none/);
});

test("display settings default to per-pool rows and remaining percentages", () => {
  assert.equal(display.scope, "host");
  assert.deepEqual(display.schema.parse({}), {
    inline: false,
    displayAs: "remaining",
    estimateBasis: "cumulative",
  });
  assert.deepEqual(display.schema.parse({ inline: true }), {
    inline: true,
    displayAs: "remaining",
    estimateBasis: "cumulative",
  });
  assert.deepEqual(display.schema.parse({ inline: true, displayAs: "used" }), {
    inline: true,
    displayAs: "used",
    estimateBasis: "cumulative",
  });
  assert.equal(display.schema.safeParse({ inline: "false" }).success, false);
  assert.equal(display.schema.safeParse({ displayAs: "left" }).success, false);
  assert.equal(
    display.schema.parse({ estimateBasis: "recent" }).estimateBasis,
    "recent",
  );
  assert.equal(
    display.schema.safeParse({ estimateBasis: "auto" }).success,
    false,
  );
});

test("both layouts receive complete labels for single and paired periods", () => {
  const data = collect(
    [
      report("claude", [
        { id: "week", durationSeconds: WEEK, remainingPct: 48 },
        { id: "session", durationSeconds: FIVE, remainingPct: 32 },
      ]),
      report("codex", [{ id: "week", durationSeconds: WEEK, remainingPct: 77 }]),
      report("nova", [
        { id: "session", durationSeconds: FIVE, remainingPct: 100 },
      ]),
    ],
    {},
    now,
  );
  const format = (mode?: "remaining" | "used") =>
    summary(data, now, [], mode).map((r) => [
      r.name,
      ...r.values.map((v) => percent(v.pct) + " " + v.label),
    ]);
  assert.deepEqual(format(), [
    ["claude", "32% 5h", "48% 1w"],
    ["codex", "77% 1w"],
    ["nova", "100% 5h"],
  ]);
  assert.deepEqual(format("used"), [
    ["claude", "68% 5h", "52% 1w"],
    ["codex", "23% 1w"],
    ["nova", "0% 5h"],
  ]);
});
