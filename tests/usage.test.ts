import test from "node:test";
import assert from "node:assert/strict";
import { collect, type Store } from "../server/collect";
import { estimate, record, type History } from "../server/ruler";
import { project } from "../client/project";
import { FIVE, WEEK, FRESH } from "../shared/report";
const now = Date.UTC(2032, 1, 1);
const iso = (t: number) => new Date(t).toISOString();
const short = now + 14400000,
  week = now + 500000000;
function report(t = now, f = 10, w = 20, fr = short, wr = week) {
  return {
    id: "example:private-id",
    sourceId: "example",
    sourceLabel: "Test",
    account: { label: "person@example.invalid" },
    successfulAt: iso(t),
    report: {
      status: "available",
      planLabel: "plan-private",
      observedAt: iso(t),
      windows: [
        { id: "f", durationSeconds: FIVE, usedPct: f, resetsAt: iso(fr) },
        { id: "w", durationSeconds: WEEK, usedPct: w, resetsAt: iso(wr) },
      ],
    },
  };
}
function run(state: Store, e = report(), t = now) {
  return collect([e], state, t).cards[0].meters[1];
}
test("empty, pending and missing windows stay distinct", () => {
  assert.deepEqual(collect([], {}, now).cards, []);
  for (const status of ["not_fetched", "unavailable", "error"]) {
    const e = report();
    e.report.status = status;
    const card = collect([e], {}, now).cards[0];
    assert.equal(
      card.status,
      status === "not_fetched" ? "pending" : "unavailable",
    );
    assert.equal(card.meters.length, 0);
  }
  const e = report();
  e.report.windows = [];
  assert.deepEqual(collect([e], {}, now).cards[0].meters, []);
  assert.throws(() => collect({}, {}, now));
});
test("only detail data includes account and plan, disk excludes both", () => {
  const state = {};
  const data = collect([report()], state, now);
  assert.doesNotMatch(JSON.stringify(state), /private|person|example/);
  assert.doesNotMatch(JSON.stringify(data), /private-id/);
  assert.equal(data.cards[0].accountLabel, "person@example.invalid");
  assert.equal(data.cards[0].plan, "plan-private");
  assert.match(Object.keys(state)[0], /^[0-9a-f]{64}$/);
});
test("same observation, newer fetch time and replay across restart cannot train twice", () => {
  const state = {};
  assert.equal(run(state).count, 1);
  const copy = JSON.parse(JSON.stringify(state));
  const e = report();
  e.successfulAt = iso(now + 60000);
  assert.equal(run(copy, e, now + 60000).count, 1);
  assert.equal(run(copy, report(now - 1, 50, 35)).scale, null);
  assert.deepEqual(state, copy);
});
test("successfulAt fallback and remainingPct supported", () => {
  const e = report();
  Reflect.deleteProperty(e.report, "observedAt");
  Reflect.deleteProperty(e.report.windows[1], "usedPct");
  Object.assign(e.report.windows[1], { remainingPct: 80 });
  assert.equal(run({}, e).used, 20);
  assert.equal(run({}, e).count, 1);
});
test("undated, malformed, stale, deferred and future samples cannot train", () => {
  const e = report();
  e.report.observedAt = "bad";
  const state = {};
  collect([e], state, now);
  collect([{ ...report(), refreshDeferred: {} }], state, now);
  for (const t of [now - FRESH - 1, now + 60001]) run(state, report(t));
  run(state, report(now, 101));
  assert.deepEqual(state, {});
});
test("different accounts and plans never mix", () => {
  const state = {};
  const b = report(now + 1, 50, 28);
  b.id = "else";
  const c = report(now + 2, 70, 32);
  c.report.planLabel = "different";
  for (const e of [report(), b, c]) assert.equal(run(state, e).scale, null);
  assert.equal(Object.keys(state).length, 3);
});
test("ignore ambiguous pairings and duplicate IDs", () => {
  for (const id of ["extra", "w"]) {
    const e = report();
    e.report.windows.push({ ...e.report.windows[1], id });
    assert.equal(run({}, e).count, 0);
  }
});
test("verified multi-pair mapping is independent of order, rejects unknown ids", () => {
  const e = report();
  e.sourceId = "antigravity";
  const [a, b] = e.report.windows;
  e.report.windows = [
    { ...a, id: "3p-5h" },
    { ...b, id: "gemini-weekly" },
    { ...a, id: "gemini-5h" },
    { ...b, id: "3p-weekly" },
  ];
  const state = {};
  run(state, e);
  assert.equal(Object.keys(state).length, 2);
  e.report.windows[0].id = "extra";
  assert.equal(run({}, e).count, 0);
});
test("dated 5h and weekly resets segment the estimator", () => {
  for (const [fr, wr] of [
    [short + 121000, week],
    [short, week + 121000],
  ]) {
    const state = {};
    run(state);
    assert.equal(run(state, report(now + 1, 60, 30, fr, wr)).scale, null);
  }
  for (const [fr, wr] of [
    [now, week],
    [short, now],
    [short, now + WEEK * 1000 + 120001],
  ]) {
    assert.equal(run({}, report(now, 10, 10, fr, wr)).count, 0);
  }
});
test("even sub-tolerance drift cannot straddle the old reset", () => {
  const state = {};
  run(state, report(now, 10, 20, now + 1000));
  assert.equal(
    run(state, report(now + 1100, 50, 30, now + 2000), now + 1100).scale,
    null,
  );
});
test("a spent window keeps the measured ruler and its opening", () => {
  for (const [f, w] of [
    [100, 30],
    [60, 100],
  ]) {
    const state: Store = {};
    run(state);
    const measured = run(state, report(now + 1, 50, 28)).scale!;
    for (const t of [now + 2, now + 3]) {
      const m = run(state, report(t, f, w));
      assert.equal(m.scale?.size, measured.size);
    }
    assert.equal(Object.values(state)[0].segments[0].b.f, 50);
  }
  const state: Store = {};
  run(state, report(now, 0, 20));
  run(state, report(now + 1, 80, 36));
  const view = collect([report(now + 2, 100, 40)], state, now + 2);
  const r = project(view)!.accounts[0].activity.rulers[0];
  assert.equal(r.status, "ok");
  assert.ok("slot" in r);
  assert.equal(r.slot?.openedPct, 20);
});
test("a manual reading first seen after 20 minutes shows the stored ruler without training it", () => {
  const state: Store = {};
  run(state, report(now, 0, 20));
  run(state, report(now + 1, 80, 36));
  const before = structuredClone(state);
  const at = now + 2 + FRESH + 1;
  const card = project(collect([report(now + 2, 85, 37)], state, at))!
    .accounts[0];
  assert.equal(card.canEstimate, false);
  const r = card.activity.rulers[0];
  assert.equal(r.status, "ok");
  assert.ok("slot" in r);
  assert.equal(r.slot, null);
  assert.deepEqual(state, before);
  assert.equal(run(state, report(now + 2, 85, 37), week).scale, null);
});
test("large regressions stop the active ruler", () => {
  for (const [f, w] of [
    [1, 30],
    [60, 5],
  ]) {
    const state = {};
    run(state);
    run(state, report(now + 1, 50, 28));
    assert.equal(run(state, report(now + 2, f, w)).scale, null);
  }
});
test("dashboard reference: precise 20% scale, measured opening and time cursor", () => {
  const state = {};
  run(state, report(now, 0, 20));
  const m = run(state, report(now + 1, 80, 36));
  assert.equal(m.scale?.size, 20);
  assert.equal(m.scale?.quality, "precise");
  assert.equal(m.scale?.anchor, 80);
  const d = project(collect([report(now + 1, 80, 36)], state, now))!;
  const r = d.accounts[0].activity.rulers[0];
  assert.ok("slot" in r);
  assert.equal(r.slot?.openedPct, 20);
  assert.equal(r.slotPct, 20);
  assert.equal(r.fiveHourId, d.accounts[0].windows[0].id);
  assert.equal(r.weeklyId, d.accounts[0].windows[1].id);
});
test("weak estimates do not draw cuts", () => {
  const state = {};
  run(state);
  const m = run(state, report(now + 1, 30, 21));
  assert.equal(m.scale?.quality, "weak");
  assert.equal(
    project(collect([report(now + 1, 30, 21)], state, now))?.accounts[0]
      .activity.rulers[0].status,
    "weak",
  );
});
test("continuous weekly observations chain across short resets", () => {
  const h: History = { segments: [], count: 0 };
  for (const [time, f, w, fr] of [
    [1, 10, 22, short],
    [2, 50, 30, short],
    [3, 10, 30, short + 500000],
    [4, 40, 38, short + 500000],
  ]) {
    record(h, { time, f, w, fr, wr: week });
  }
  assert.equal(estimate(h, h.segments[1].b)?.size, 20);
});
test("drop expired history even on an empty poll", () => {
  const state = {};
  run(state);
  collect([], state, now + 15 * 86400000);
  assert.deepEqual(state, {});
});

test("a duplicate report cannot partially advance the history", () => {
  const state = {};
  assert.throws(() => collect([report(), report()], state, now));
  assert.deepEqual(state, {});
});

test("the measured ruler lasts until the weekly reset, its slot only while fresh and within the 5h window", () => {
  const state: Store = {};
  run(state, report(now, 0, 20));
  const view = collect([report(now + 1, 80, 36)], state, now + 1);
  const card = (at: number) => project(view, [], at)!.accounts[0];
  const ruler = (at: number) => {
    const r = card(at).activity.rulers[0];
    return [r.status, "slot" in r && r.slot !== null];
  };
  assert.deepEqual(ruler(now + 1 + FRESH), ["ok", true]);
  const older = card(now + 2 + FRESH);
  assert.equal(older.canEstimate, false);
  assert.equal(older.windows[1].usedPct, 36);
  assert.deepEqual(ruler(now + 2 + FRESH), ["ok", false]);
  view.cards[0].meters[0].reset = now + 10;
  const split = card(now + 10);
  assert.equal(split.windows[0].expired, true);
  assert.equal(split.windows[1].usedPct, 36);
  assert.deepEqual(ruler(now + 10), ["ok", false]);
  assert.deepEqual(ruler(week - 1), ["ok", false]);
  assert.notEqual(card(week).activity.rulers[0].status, "ok");
});
