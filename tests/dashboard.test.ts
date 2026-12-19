import assert from "node:assert/strict";
import test from "node:test";
import { dashboard } from "../client/dashboard";
import { project } from "../client/project";
import { collect } from "../server/collect";

const now = Date.UTC(2035, 1, 1);
function entry(sourceId: string, id = sourceId) {
  return {
    id: "hidden-" + id,
    sourceId,
    sourceLabel: sourceId.toUpperCase(),
    account: { label: "hidden@example.invalid" },
    successfulAt: new Date(now).toISOString(),
    report: {
      status: "available",
      planLabel: "Pro",
      windows: [
        {
          id: "opaque-account",
          label: "5-hour",
          durationSeconds: 18000,
          remainingPct: 40,
          tone: "warning",
          runsOutAt: new Date(now + 60000).toISOString(),
        },
      ],
    },
  };
}
test("dashboard defaults and duplicate numbering use the original order", () => {
  const raw = [
    entry("antigravity"),
    entry("codex", "z"),
    entry("claude"),
    entry("codex", "a"),
  ];
  const snap = project(collect(raw, {}, now))!;
  assert.deepEqual(
    snap.accounts.map((a) => a.name),
    ["CLAUDE", "CODEX #1", "CODEX #2", "ANTIGRAVITY"],
  );
  assert.deepEqual(
    snap.accounts.map((a) => a.key),
    ["claude", "codex", "codex#2", "antigravity"],
  );
  assert.equal(snap.accounts[0].plan, "Pro");
  assert.equal(snap.accounts[0].windows[0].remainingPct, 40);
  assert.equal(snap.accounts[0].windows[0].tone, "warning");
  assert.equal(
    snap.accounts[0].windows[0].runsOutAt,
    new Date(now + 60000).toISOString(),
  );
  assert.doesNotMatch(
    JSON.stringify(snap),
    /hidden-|opaque-account|running|quality|count"/,
  );
});
test("keep reported names and text but remove unsafe icons, secrets and duplicate emails", () => {
  const raw = entry("test");
  const snap = project(
    collect(
      [
        {
          ...raw,
          icon: "<svg><script>alert()</script></svg>",
          report: {
            ...raw.report,
            planLabel: "private-tier",
            windows: [{ ...raw.report.windows[0], label: "A/B: 5h" }],
            details: [
              { label: "Email", value: "hidden@example.invalid" },
              { label: "Extra usage", value: "Disabled" },
              { label: "API key", value: "private-value" },
              { label: "Account", value: "Bearer private" },
              { label: "Discount", value: "3%" },
            ],
          },
        },
      ],
      {},
      now,
    ),
  )!;
  assert.equal(snap.accounts[0].plan, "private-tier");
  assert.equal(snap.accounts[0].accountLabel, "hidden@example.invalid");
  assert.equal(snap.accounts[0].windows[0].label, "A/B: 5h");
  assert.equal(snap.accounts[0].icon, undefined);
  assert.deepEqual(snap.accounts[0].details, [
    { label: "Extra usage", value: "Disabled" },
    { label: "Discount", value: "3%" },
  ]);
});
test("frame has no activity chips, sample captions, direct fetch or browser persistence", () => {
  assert.doesNotMatch(
    dashboard,
    /act-chip|act-run-|runningFg|runningDetails|FG |BG |samples|localStorage|fetch\(/,
  );
  assert.match(dashboard, /function activityMeter/);
  assert.match(dashboard, /function poolDetails/);
  assert.match(dashboard, /key === "Enter"/);
  assert.match(dashboard, /key === "Escape"/);
  assert.deepEqual(project(collect([], {}, now))?.accounts, []);
});
