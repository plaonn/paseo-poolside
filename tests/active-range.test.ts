import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { collect, type Store } from "../server/collect";
import { project } from "../client/project";
import { byClass, runScript, type Node } from "./frame";

const load = (name: string) =>
  JSON.parse(
    readFileSync(`${import.meta.dirname}/fixtures/${name}.json`, "utf8"),
  );
const pipeline = load("active-range");
const shared = load("weekly_active_range");
const now = Date.UTC(2035, 1, 1);
const iso = (t: number) => new Date(t).toISOString();
const fiveReset = now + 9000000,
  weekReset = now + 3 * 86400000;

const round = (n: number) => Math.round(parseFloat(String(n)) * 100) / 100;
// [left, width] on the Remaining bar. Used mode is its mirror image.
function box(row: Node, cls: string, used: boolean) {
  const [node, extra] = byClass(row, cls);
  assert.equal(extra, undefined, "more than one " + cls);
  if (!node) return null;
  const left = parseFloat(node.style.left),
    width = parseFloat(node.style.width);
  return [round(used ? 100 - left - width : left), round(width)];
}
function read(row: Node, used: boolean, lang: "en" | "ko") {
  const count = byClass(row, "row-slots")[0] as (Node & { title?: string }) | undefined;
  const lines = byClass(row, "act-detail-line").map((n) => n.textContent);
  const at = lines.findIndex((l) => /^(This 5h|이번 5시간)/.test(l));
  const note = lines.find((l) =>
    /^(Measured from|The outline|0%에서|테두리는)/.test(l),
  );
  const [paceNode, extraPace] = byClass(row, "slot-pace");
  assert.equal(extraPace, undefined, "more than one slot-pace");
  const paceLeft = paceNode ? parseFloat(paceNode.style.left) : null;
  return {
    rail: box(row, "slot", used),
    stripe: box(row, used ? "slot-rem" : "stripe", used),
    headroom: box(row, used ? "stripe" : "slot-rem", used),
    paceTick: paceNode != null,
    pace: paceLeft == null ? null : round(used ? 100 - paceLeft : paceLeft),
    count: count ? /[\d.]+\/[\d.]+/.exec(count.textContent)![0] : null,
    countTip: count?.title ?? null,
    line: at < 0 ? null : lines[at],
    note: note ?? null,
    cuts: byClass(row, "cut")
      .map((n) => parseFloat(n.style.left))
      .map((x) => round(used ? 100 - x : x))
      .sort((a, b) => a - b),
  };
}

for (const c of shared.cases) {
  test("shared active range: " + c.name, () => {
    const d = { ...shared.defaults, ...c };
    const window = (
      id: string,
      seconds: number,
      usage: number | null,
      resetIn: number | null,
      shape: "used" | "remaining",
    ) => {
      const expired = resetIn !== null && resetIn <= 0;
      const value = expired ? null : usage;
      return {
        id,
        label: id,
        durationSeconds: seconds,
        resetsAt: resetIn === null ? null : iso(now + resetIn * 1000),
        usedPct: shape === "used" ? value : null,
        remainingPct:
          shape === "remaining" && value !== null ? 100 - value : null,
        expired,
      };
    };
    for (const [locale, lang] of [["en-US", "en"], ["ko-KR", "ko"]] as const)
      for (const shape of ["used", "remaining"] as const)
        for (const mode of ["used", "remaining"] as const) {
          const account = {
            source: "claude",
            orderId: "a",
            name: "Claude",
            status: "available",
            retained: false,
            canEstimate: d.observedAgo <= 1200,
            observedAt: iso(now - d.observedAgo * 1000),
            windows: [
              window("five", 18000, d.fiveUsed, d.fiveResetIn, shape),
              window("week", 604800, d.weekUsed, d.weekResetIn, shape),
            ],
            activity: {
              rulers: [
                {
                  weeklyId: "week",
                  fiveHourId: d.rulerFiveId ?? "five",
                  status: d.rulerStatus,
                  confidence: d.rulerStatus === "weak" ? "weak" : "precise",
                  slotPct: d.slotPct,
                  slotLow: d.rulerStatus === "weak" ? 0 : d.slotPct * 0.96,
                  slotHigh: d.slotPct * 1.04,
                  slot:
                    d.openedPct === null
                      ? null
                      : {
                          openedPct: d.openedPct,
                          openedLow:
                            d.openedLow ?? Math.max(0, d.openedPct - 0.5),
                          openedHigh: d.openedHigh ?? d.openedPct + 0.5,
                          basis: d.basis,
                        },
                },
              ],
            },
          };
          const ui = runScript(locale, now);
          ui.send({
            type: "poolside",
            doc: { failed: false, accounts: [account] },
            displayAs: mode,
          });
          const got = read(byClass(ui.app, "row")[1], mode === "used", lang);
          const { cuts, pace, countTip, line, note, ...expected } = c.expected;
          const { cuts: gotCuts, pace: gotPace, ...rest } = got;
          assert.deepEqual(
            rest,
            {
              ...expected,
              countTip: countTip?.[lang] ?? null,
              line: line?.[lang] ?? null,
              note: note?.[lang] ?? null,
            },
            `${lang} ${shape} data, ${mode} mode`,
          );
          if (cuts) assert.deepEqual(gotCuts, cuts, `${mode} cuts`);
          if (pace !== undefined) assert.equal(gotPace, pace, `${mode} pace`);
        }
  });
}

test("a used-up window reserves nothing and says so in the count tooltip", () => {
  const ui = runScript("en-US", now);
  const window = (id: string, seconds: number, usedPct: number) => ({
    id,
    durationSeconds: seconds,
    resetsAt: iso(now + 9000000),
    usedPct,
  });
  ui.send({
    type: "poolside",
    doc: {
      failed: false,
      accounts: [
        {
          name: "Claude",
          status: "available",
          canEstimate: true,
          observedAt: iso(now),
          windows: [window("five", 18000, 100), window("week", 604800, 45)],
          activity: {
            rulers: [
              {
                weeklyId: "week",
                fiveHourId: "five",
                status: "ok",
                slotPct: 20,
                slotLow: 19,
                slotHigh: 21,
                slot: null,
              },
            ],
          },
        },
      ],
    },
  });
  const [count] = byClass(ui.app, "row-slots");
  assert.equal(count.textContent, "2.8/5");
  const [unit] = byClass(count, "row-slots-group");
  assert.equal(byClass(unit, "row-slots-times")[0].textContent, "×");
  assert.equal(byClass(unit, "row-slots-unit")[0].textContent, "5h");
  assert.equal(count.getAttribute("aria-label"), "2.8 left after this 5h / 5 per week");
  assert.equal(
    (count as Node & { title?: string }).title,
    "2.8 left after this 5h / 5 per week",
  );
});

// Readings go through the collector, the projection and the frame script.
for (const c of pipeline.server) {
  test("active range pipeline: " + c.name, () => {
    const state: Store = {};
    const send = (
      time: number,
      reset: number,
      [f, w]: number[],
    ): ReturnType<typeof collect> =>
      collect(
        [
          {
            id: "synthetic",
            sourceId: c.sourceId,
            sourceLabel: c.sourceId,
            report: {
              status: "available",
              planLabel: "plan",
              observedAt: iso(time),
              windows: [
                {
                  id: c.windowIds[0],
                  durationSeconds: 18000,
                  usedPct: f,
                  resetsAt: iso(reset),
                },
                {
                  id: c.windowIds[1],
                  durationSeconds: 604800,
                  usedPct: w,
                  resetsAt: iso(weekReset),
                },
              ],
            },
          },
        ],
        state,
        time,
      );
    const before = now - 18000000;
    send(before, before + 3600000, c.history[0]);
    send(before + 60000, before + 3600000, c.history[1]);
    send(now - 60000, fiveReset, c.current[0]);
    const view = send(now, fiveReset, c.current[1]);
    const scale = view.cards[0].meters[1].scale!;
    assert.equal(Math.round(scale.size * 100) / 100, c.expect.slotPct);
    assert.equal(scale.basis ?? null, c.expect.basis);
    const doc = project(view, [], now)!;
    const ruler = doc.accounts[0].activity.rulers[0];
    assert.ok("slot" in ruler);
    assert.equal(ruler.slot?.openedPct ?? null, c.expect.openedPct);
    assert.equal(ruler.slot?.basis ?? null, c.expect.basis);
    for (const mode of ["remaining", "used"] as const) {
      const ui = runScript("en-US", now);
      ui.send({ type: "poolside", doc, displayAs: mode });
      const got = read(byClass(ui.app, "row")[1], mode === "used", "en");
      // A used-up window without a measured opening states no amount.
      const said = /([\d.]+)pp/.exec(got.line ?? "")?.[1] ?? null;
      assert.equal(said, c.expect.consumedPp, `${mode} consumedPp`);
      assert.deepEqual(got.rail, c.expect.rail, `${mode} rail`);
      assert.deepEqual(got.stripe, c.expect.stripe, `${mode} stripe`);
      assert.deepEqual(got.headroom, c.expect.headroom, `${mode} headroom`);
      assert.equal(got.count, c.expect.count, `${mode} count`);
      assert.equal(got.countTip, c.expect.countTip, `${mode} countTip`);
    }
  });
}

// A reading that goes backwards marks the latest segment bad. Entries take the
// shape of `paseo usage ls --json` and go through to the frame script.
function contradicted(past: number[][] | null, latest: number[][]) {
  const state: Store = {};
  let view!: ReturnType<typeof collect>;
  const send = (time: number, reset: number, [f, w]: number[]) =>
    (view = collect(
      [
        {
          id: "claude:synthetic",
          sourceId: "claude",
          sourceLabel: "Claude",
          successfulAt: iso(time),
          report: {
            status: "available",
            planLabel: "plan",
            observedAt: iso(time),
            windows: [
              {
                id: "five_hour",
                label: "5-hour",
                durationSeconds: 18000,
                usedPct: f,
                remainingPct: 100 - f,
                resetsAt: iso(reset),
              },
              {
                id: "weekly",
                label: "Weekly",
                durationSeconds: 604800,
                usedPct: w,
                remainingPct: 100 - w,
                resetsAt: iso(weekReset),
              },
            ],
          },
        },
      ],
      state,
      time,
    ));
  const before = now - 18000000;
  past?.forEach((r, i) => send(before + i * 60000, before + 3600000, r));
  latest.forEach((r, i) =>
    send(now - (latest.length - 1 - i) * 60000, fiveReset, r),
  );
  assert.equal(Object.values(state)[0].segments.at(-1)!.bad, true);
  const screen = (at = now, mode: "remaining" | "used" = "used") => {
    const ui = runScript("en-US", at);
    ui.send({
      type: "poolside",
      doc: project(view, [], at),
      displayAs: mode,
    });
    const row = byClass(ui.app, "row")[1];
    return {
      ...read(row, mode === "used", "en"),
      popup: byClass(row, "act-detail-line").map((n) => n.textContent),
    };
  };
  return { meter: view.cards[0].meters[1], screen, view };
}
const past = [[0, 5], [80, 21]];
// The latest window moves, then its 5h reading drops.
const inProgress = [[0, 30], [50, 45], [10, 46]];

test("a bad latest window keeps the weekly estimate of earlier windows", () => {
  const { meter, screen, view } = contradicted(past, inProgress);
  // 16pp over 80pp. The bad window's own 15 over 50 does not move it.
  assert.equal(Math.round(meter.scale!.size * 100) / 100, 20);
  assert.equal(meter.scale!.anchor, null);
  assert.equal(meter.scale!.basis, undefined);
  for (const mode of ["remaining", "used"] as const) {
    const got = screen(now, mode);
    assert.equal(got.count, "1.8/5", `${mode} count`);
    assert.equal(
      got.countTip,
      "Estimated 1.8 left after this 5h / 5 per week",
      `${mode} countTip`,
    );
    // f = 0.9, R = 54, S = 20 -> remaining [54 - 18, 54 + 2] = [36, 56]
    assert.deepEqual(got.rail, [36, 20], `${mode} rail`);
    assert.equal(got.stripe, null, `${mode} stripe`);
    assert.deepEqual(got.headroom, [36, 18], `${mode} headroom`);
    assert.equal(got.paceTick, true, `${mode} paceTick`);
    assert.deepEqual(got.cuts, [16, 76, 96], `${mode} cuts`);
    assert.equal(got.line, null);
    assert.equal(got.note, "The outline is an estimate, not measured use");
    const stale = screen(now + 1500000, mode);
    assert.equal(stale.rail, null);
    assert.equal(stale.stripe, null);
    assert.equal(stale.headroom, null);
    assert.equal(stale.note, null);
    assert.equal(stale.count, "2.7/5");
    assert.equal(stale.countTip, "2.7 left / 5 per week");
    assert.ok(stale.cuts.length > 0);
  }
  // Without a verified 5h remaining reading, a bad latest window draws no rail.
  const withoutFive = structuredClone(view);
  withoutFive.cards[0].meters[0].used = null;
  withoutFive.cards[0].meters[0].remaining = null;
  const ui = runScript("en-US", now);
  ui.send({
    type: "poolside",
    doc: project(withoutFive, [], now),
    displayAs: "remaining",
  });
  const missing = read(byClass(ui.app, "row")[1], false, "en");
  assert.equal(missing.rail, null);
  assert.equal(missing.stripe, null);
  assert.equal(missing.headroom, null);
  assert.equal(missing.note, null);
  assert.equal(missing.count, "2.7/5");
  assert.equal(missing.countTip, "2.7 left / 5 per week");
  assert.ok(missing.cuts.length > 0);
});

test("a bad latest window that is used up claims no measured use", () => {
  const { screen } = contradicted(past, [...inProgress, [100, 55]]);
  const got = screen();
  assert.equal(got.rail, null);
  assert.equal(got.stripe, null);
  assert.equal(got.line, "This 5h is used up: weekly usage not measured");
  assert.equal(got.count, "2.3/5");
});

for (const [name, history] of [
  ["no earlier window", null],
  ["an earlier window without movement", [[0, 30], [0, 30]]],
] as const) {
  test("a bad latest window with " + name + " stays unmeasured", () => {
    const { meter, screen } = contradicted(
      history && history.map((r) => [...r]),
      inProgress,
    );
    assert.equal(meter.scale, null);
    const got = screen();
    assert.equal(got.count, null);
    assert.equal(got.rail, null);
    assert.deepEqual(got.cuts, []);
    assert.match(got.popup.join(), /Weekly ruler: gathering evidence/);
  });
}
