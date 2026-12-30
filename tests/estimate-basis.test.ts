import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { dashboardScript } from "../shared/dashboard-core";
import { collect, type Store } from "../server/collect";
import { estimate, estimateRecent, record, type History } from "../server/ruler";
import { project } from "../shared/project";
import { buildPublicUsage } from "../shared/public-view";
import { byClass, runScript, type Node } from "./frame";

const HOUR = 3600000;
const now = Date.UTC(2035, 1, 10);
const weekReset = now + 3 * 86400000;

// One finished 5h window per entry: 0% -> df of 5h use, moving weekly by dw.
// Weekly readings stay continuous, as a provider's would.
function history(windows: [df: number, dw: number][], w0 = 0) {
  const h: History = { segments: [], count: 0 };
  let w = w0;
  windows.forEach(([df, dw], i) => {
    const start = now - (windows.length - i) * 6 * HOUR;
    const fr = start + 5 * HOUR;
    record(h, { time: start, f: 0, w, fr, wr: weekReset });
    w += dw;
    record(h, { time: start + HOUR, f: df, w, fr, wr: weekReset });
  });
  const last = h.segments.at(-1)!.b;
  return { h, last };
}

test("disagreeing windows widen the range instead of hiding the estimate", () => {
  for (const ratio of [1.508, 2.262]) {
    const { h, last } = history([
      [99, 9.9],
      [99, 9.9 * ratio],
    ]);
    const scale = estimate(h, last)!;
    assert.ok(scale, "rate ratio " + ratio);
    assert.ok(scale.low <= 10.01 && scale.high >= 10 * ratio - 0.01);
    assert.ok(scale.low < scale.size && scale.size < scale.high);
    assert.equal(scale.varied, true);
    assert.equal(scale.quality, "preliminary");
    assert.equal(scale.intervals, 2);
    assert.equal(scale.through, last.time);
  }
});

test("recent is the weighted last three windows of at least 10% 5h use", () => {
  const { h, last } = history([
    [90, 9],
    [40, 8],
    [20, 4],
    [8, 1], // too small to count as recent
    [60, 12],
  ]);
  const cumulative = estimate(h, last)!;
  const recent = estimateRecent(h, last)!;
  assert.equal(recent.intervals, 3);
  assert.equal(Math.round(recent.size * 1000), 20000); // (8+4+12)/(40+20+60)
  assert.equal(cumulative.intervals, 5);
  assert.equal(
    Math.round(cumulative.size * 1000),
    Math.round((34 / 218) * 100000),
  );
  assert.equal(recent.through, last.time);
});

test("recent does not invent an estimate from inadequate or invalid windows", () => {
  // Only small windows: cumulative can chain them, recent has nothing.
  const small = history([
    [9, 2],
    [9, 2],
    [9, 2],
  ]);
  assert.equal(estimateRecent(small.h, small.last), null);

  // Weekly movement is zero or negative: nothing to divide.
  const flat = history([[50, 0]]);
  assert.equal(estimate(flat.h, flat.last), null);
  assert.equal(estimateRecent(flat.h, flat.last), null);

  // A contradicted latest window keeps the earlier trustworthy estimate.
  const { h, last } = history([
    [80, 8],
    [50, 5],
  ]);
  const before = estimate(h, last)!;
  const fr = now + 5 * HOUR;
  record(h, { time: now + 1, f: 40, w: 30, fr, wr: weekReset });
  record(h, { time: now + 2, f: 10, w: 20, fr, wr: weekReset }); // went backwards
  assert.equal(h.segments.at(-1)!.bad, true);
  const after = { ...last, time: now + 2 };
  assert.equal(estimate(h, after)!.size, before.size);
  assert.equal(estimateRecent(h, after)!.size, before.size);
  assert.equal(estimate(h, after)!.anchor, null);
});

const iso = (t: number) => new Date(t).toISOString();
function report(at: number, f: number, w: number, fr: number | null) {
  return {
    id: "private-report",
    sourceId: "antigravity",
    sourceLabel: "Antigravity",
    successfulAt: iso(at),
    report: {
      status: "available",
      observedAt: iso(at),
      windows: [
        {
          id: "gemini-5h",
          label: "Gemini · 5h",
          durationSeconds: 18000,
          usedPct: f,
          resetsAt: fr === null ? null : iso(fr),
        },
        {
          id: "gemini-weekly",
          label: "Gemini · Weekly",
          durationSeconds: 604800,
          usedPct: w,
          resetsAt: iso(weekReset),
        },
      ],
    },
  };
}
// Three windows at 0.1, then three at 0.2.
function sampled() {
  const state: Store = {};
  let w = 0;
  let at = 0;
  [8, 8, 8, 16, 16, 16].forEach((dw, i) => {
    const start = now - (7 - i) * 6 * HOUR;
    const fr = start + 5 * HOUR;
    collect([report(start, 0, w, fr)], state, start);
    w += dw;
    at = start + HOUR;
    collect([report(at, 80, w, fr)], state, at);
  });
  return { state, w, at };
}
const all = (n: Node): Node[] => [n, ...n.children.flatMap(all)];
const text = (n: Node) =>
  all(n)
    .map((c) => c.textContent)
    .join("\n");

test("the chosen basis drives the bar and both estimates appear in details", () => {
  const { state, w, at } = sampled();
  const view = collect([report(at + 1000, 80, w, at + 4 * HOUR)], state, at + 1000);
  const doc = project(view, [], at + 1000)!;
  const ruler = doc.accounts[0].activity.rulers[0];
  assert.ok("slotPct" in ruler && ruler.recent);
  assert.equal(ruler.slotPct, 15);
  assert.equal(ruler.recent.slotPct, 20);

  const frame = runScript("en-US", at + 1000);
  const show = (estimateBasis: string) => {
    frame.send({ type: "poolside", doc, estimateBasis });
    const weekly = byClass(frame.app, "row")[1];
    return {
      slots: byClass(weekly, "row-slots")[0].textContent,
      details: text(byClass(weekly, "act-detail")[0]),
    };
  };
  const cumulative = show("cumulative");
  assert.match(cumulative.details, /1 full 5h ≈ 15pp weekly/);
  assert.match(cumulative.details, /Shown: Cumulative · 6 windows/);
  assert.match(cumulative.details, /Compare: Recent ≈ 20pp weekly .* 3 windows/);
  assert.match(cumulative.details, /Recent − Cumulative: \+5pp/);
  assert.match(cumulative.details, /Last measured/);
  const recent = show("recent");
  assert.match(recent.details, /1 full 5h ≈ 20pp weekly/);
  assert.match(recent.details, /Shown: Recent · 3 windows/);
  assert.match(recent.details, /Compare: Cumulative ≈ 15pp/);
  assert.match(recent.details, /Recent − Cumulative: \+5pp/);
  assert.notEqual(recent.slots, cumulative.slots);

  // Without qualifying recent windows the bar does not borrow the other value.
  const missing = structuredClone(doc);
  delete (missing.accounts[0].activity.rulers[0] as { recent?: unknown }).recent;
  frame.send({ type: "poolside", doc: missing, estimateBasis: "recent" });
  const weekly = byClass(frame.app, "row")[1];
  assert.equal(byClass(weekly, "row-slots").length, 0);
  assert.equal(byClass(weekly, "cut").length, 0);
  assert.match(text(weekly), /Recent estimate withheld/);
  assert.match(text(weekly), /Compare: Cumulative ≈ 15pp/);

  const published = buildPublicUsage(view, "remaining", at + 1000, "recent");
  assert.equal(published.estimateBasis, "recent");
  assert.doesNotMatch(JSON.stringify(published), /private-report/);
});

test("an aged idle reading keeps the estimate without an active window", () => {
  const { state, w, at } = sampled();
  const measured = at + HOUR;
  const view = collect([report(measured, 0, w, null)], state, measured);
  const later = measured + 21 * 60000;
  const doc = project(view, [], later)!;
  assert.equal(doc.accounts[0].canEstimate, false);
  const ruler = doc.accounts[0].activity.rulers[0];
  assert.ok("slot" in ruler);
  assert.equal(ruler.slot, null);

  const frame = runScript("ko-KR", later);
  frame.send({ type: "poolside", doc });
  const [five, weekly] = byClass(frame.app, "row");
  assert.match(five.className, /\baged\b/);
  assert.match(text(five), /이전 측정 \(21분 전\)/);
  assert.match(text(five), /재설정 시각 미확인/);
  assert.match(text(weekly), /마지막 측정/);
  const count = byClass(weekly, "row-slots")[0];
  assert.match(count.textContent, /^≈[\d.]+\/[\d.]+$/);
  const [unit] = byClass(count, "row-slots-group");
  assert.equal(byClass(unit, "row-slots-times")[0].textContent, "×");
  assert.equal(byClass(unit, "row-slots-unit")[0].textContent, "5h");
  assert.ok(count.getAttribute("aria-label"));
  assert.ok(byClass(weekly, "cut").length > 0);
  for (const cls of ["slot", "slot-pace", "pace", "slot-rem", "stripe"])
    assert.equal(byClass(frame.app, cls).length, 0, cls);
});

test("every bar sits in the same meter box, with or without a forecast", () => {
  const { state, w, at } = sampled();
  const view = collect([report(at + 1000, 80, w, null)], state, at + 1000);
  const frame = runScript("en-US", at + 1000);
  frame.send({ type: "poolside", doc: project(view, [], at + 1000) });
  const meters = byClass(frame.app, "meter");
  assert.equal(meters.length, byClass(frame.app, "bar").length);
  assert.equal(meters.length, 2);
  // A reset that has passed keeps the box too.
  frame.send({
    type: "poolside",
    doc: project(view, [], weekReset + 1),
  });
  assert.equal(byClass(frame.app, "meter").length, 2);
});

test("a retained web page drops the active slot of both estimates", () => {
  const script = dashboardScript("web");
  const context: Record<string, unknown> = {};
  runInNewContext(
    script.slice(script.indexOf("function accountRulers"), script.indexOf("function rulerForWeekly")) +
      script.slice(script.indexOf("function markRetained"), script.indexOf("async function poll")),
    context,
  );
  const slot = { openedPct: 1, openedLow: 0, openedHigh: 2 };
  const markRetained = context.markRetained as (doc: unknown, now: number) => any;
  const doc = markRetained(
    {
      accounts: [
        {
          windows: [],
          activity: { rulers: [{ weeklyId: "w", slot, recent: { slot } }] },
        },
      ],
    },
    now,
  );
  const ruler = doc.accounts[0].activity.rulers[0];
  assert.equal(ruler.slot, null);
  assert.equal(ruler.recent.slot, null);
});

test("a zero floor keeps the central estimate without inventing a floor", () => {
  // Rounding alone reaches zero: 1pp of weekly movement over 30% of 5h use.
  const rounding = history([[30, 1]]);
  const early = estimate(rounding.h, rounding.last)!;
  assert.equal(early.quality, "weak");
  assert.equal(early.low, 0);
  assert.equal(Math.round(early.size * 1000), Math.round((100 / 30) * 1000));
  assert.ok(early.high > early.size);
  assert.equal(early.anchor, null);
  assert.equal(early.varied, undefined);

  // A window that moved nothing and cannot be rounding: the floor drops to
  // zero, the weighted centre stays.
  const stalled = history([
    [90, 18],
    [90, 0],
  ]);
  for (const scale of [
    estimate(stalled.h, stalled.last)!,
    estimateRecent(stalled.h, stalled.last)!,
  ]) {
    assert.equal(scale.size, 10);
    assert.equal(scale.low, 0);
    assert.ok(scale.high >= 20);
    assert.equal(scale.quality, "weak");
    assert.equal(scale.varied, true);
    assert.equal(scale.anchor, null);
  }

  // A floor already at zero (a weekly reading that rose and fell back within
  // one window) plus a disagreeing window used to return nothing at all.
  const dipped: History = { segments: [], count: 0 };
  const first = now - 12 * HOUR,
    second = now - 6 * HOUR;
  for (const [time, f, w, start] of [
    [first, 0, 0, first],
    [first + 1, 60, 31, first],
    [first + 2, 99, 1, first],
    [second, 0, 1, second],
    [second + 1, 20, 19, second],
  ])
    record(dipped, { time, f, w, fr: start + 5 * HOUR, wr: weekReset });
  const kept = estimate(dipped, dipped.segments.at(-1)!.b)!;
  assert.equal(Math.round(kept.size * 100), Math.round((19 / 119) * 10000));
  assert.equal(kept.low, 0);
  assert.equal(kept.quality, "weak");
  assert.equal(kept.varied, true);
  assert.equal(kept.anchor, null);

  // No positive movement at all is still no evidence.
  const none = history([
    [50, 0],
    [50, 0],
  ]);
  assert.equal(estimate(none.h, none.last), null);
  assert.equal(estimateRecent(none.h, none.last), null);
});

test("a zero-floor estimate is drawn as uncertain with no active rail", () => {
  const state: Store = {};
  const fr = now + 3 * HOUR;
  collect([report(now - HOUR, 0, 40, fr)], state, now - HOUR);
  const view = collect([report(now, 30, 41, fr)], state, now);
  const doc = project(view, [], now)!;
  const ruler = doc.accounts[0].activity.rulers[0];
  assert.ok("slotPct" in ruler);
  assert.equal(ruler.status, "weak");
  assert.equal(ruler.slotLow, 0);
  assert.equal(ruler.slot, null);
  assert.equal(buildPublicUsage(view, "remaining", now).accounts[0]
    .activity.rulers[0].status, "weak");

  const frame = runScript("en-US", now);
  for (const estimateBasis of ["cumulative", "recent"]) {
    frame.send({ type: "poolside", doc, estimateBasis });
    const weekly = byClass(frame.app, "row")[1];
    assert.equal(byClass(weekly, "row-slots")[0].textContent, "≈17.7/30");
    assert.ok(byClass(weekly, "cut").length > 0);
    assert.ok(byClass(weekly, "cut").every((n) => /\bprelim\b/.test(n.className)));
    for (const cls of ["slot", "slot-pace", "slot-rem", "stripe", "blocked"])
      assert.equal(byClass(weekly, cls).length, 0, cls);
    const details = text(frame.app);
    assert.match(details, /Uncertain · 1 full 5h ≈ 3\.3pp weekly \(0–/);
    assert.match(details, /no active window or usable share is predicted/);
    assert.match(details, /Compare: \w+ \(uncertain\) ≈ 3\.3pp/);
    assert.doesNotMatch(details, /usable until|Infinity|NaN|estimate withheld/);
  }
});

test("the last trustworthy estimate survives invalid, older and stale readings", () => {
  const { state, w, at } = sampled();
  // A new 5h window, distinct from the last sampled one.
  const fr = at + 4.5 * HOUR;
  const read = (view: ReturnType<typeof collect>) => {
    const m = view.cards[0].meters[1];
    return [m.scale, m.recentScale].map((s) => (s ? [s.size, s.low, s.high] : null));
  };
  const good = read(collect([report(at + 1000, 0, w, fr)], state, at + 1000));
  assert.deepEqual(good.map((s) => Math.round(s![0])), [15, 20]);

  // The running segment contradicts itself; its samples are not evidence.
  collect([report(at + 2000, 50, w + 10, fr)], state, at + 2000);
  const bad = collect([report(at + 3000, 10, 1, fr)], state, at + 3000);
  assert.equal(Object.values(state)[0].segments.at(-1)!.bad, true);
  // The frozen prefix ends at the last accepted reading, not the contradiction.
  const frozen = Object.values(state)[0].segments.at(-1)!.b;
  assert.deepEqual([frozen.f, frozen.w], [50, w + 10]);
  assert.deepEqual(read(bad), good);
  assert.equal(bad.cards[0].meters[1].scale!.anchor, null);

  // An observation older than the history keeps the ratio and no opening.
  const older = collect([report(at, 80, w, at + 4 * HOUR)], state, at + 4000);
  assert.deepEqual(read(older), good);
  for (const s of [older.cards[0].meters[1].scale!, older.cards[0].meters[1].recentScale!]) {
    assert.equal(s.anchor, null);
    assert.equal(s.shortReset, null);
    assert.equal(s.basis, undefined);
  }

  // Aged, with no new 5h reset: same numbers, no rail, reset left unknown.
  const later = at + 2 * HOUR;
  const idle = collect([report(at + 5000, 0, w, null)], state, later);
  assert.deepEqual(read(idle), good);
  const frame = runScript("en-US", later);
  frame.send({ type: "poolside", doc: project(idle, [], later) });
  assert.match(text(byClass(frame.app, "row")[0]), /Reset time unknown/);
  assert.equal(byClass(frame.app, "slot").length, 0);
  assert.ok(byClass(frame.app, "cut").length > 0);

  // Past the weekly reset there is nothing left to describe.
  const gone = collect([report(at + 6000, 0, w, null)], state, weekReset + 1);
  assert.deepEqual(read(gone), [null, null]);
});
