import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { collect, type Store } from "../server/collect";
import { project } from "../client/project";
import { byClass, runScript, type Node } from "./frame";

const contract = JSON.parse(
  readFileSync(`${import.meta.dirname}/fixtures/active-range.json`, "utf8"),
);
const now = Date.UTC(2035, 1, 1);
const iso = (t: number) => new Date(t).toISOString();
const fiveReset = now + 9000000,
  weekReset = now + 3 * 86400000;

const round = (n: number) => Math.round(n * 100) / 100;
function region(row: Node, cls: string, used: boolean) {
  const [node, extra] = byClass(row, cls);
  assert.equal(extra, undefined, "more than one " + cls);
  if (!node) return null;
  const left = parseFloat(node.style.left),
    right = left + parseFloat(node.style.width);
  return used
    ? [round(left), round(right)]
    : [round(100 - right), round(100 - left)];
}
function read(row: Node, used: boolean) {
  const count = /([\d.]+)\/([\d.]+)/.exec(
    byClass(row, "row-slots")[0].textContent,
  )!;
  const said = byClass(row, "act-detail-line")
    .map((n) => /This 5h: ([\d.]+)pp used \(measured/.exec(n.textContent)?.[1])
    .find((v) => v !== undefined);
  return {
    rail: region(row, "slot", used),
    consumed: region(row, used ? "slot-rem" : "stripe", used),
    headroom: region(row, used ? "stripe" : "slot-rem", used),
    slotsLeft: count[1],
    slotsTotal: count[2],
    consumedPp: said ?? null,
    cuts: byClass(row, "cut")
      .map((n) => parseFloat(n.style.left))
      .map((x) => round(used ? x : 100 - x))
      .sort((a, b) => a - b),
  };
}

for (const c of contract.ui) {
  test("active range contract: " + c.name, () => {
    const window = (id: string, seconds: number, reset: number, u: number) => ({
      id,
      label: id,
      durationSeconds: seconds,
      resetsAt: iso(reset),
      usedPct: u,
      remainingPct: u === null ? null : 100 - u,
      expired: reset <= now,
    });
    const five = window(
      "five",
      18000,
      c.fiveReset === "passed" ? now - 60000 : fiveReset,
      c.fiveUsed,
    );
    const account = {
      source: "claude",
      orderId: "a",
      name: "Claude",
      status: "available",
      retained: false,
      canEstimate: c.canEstimate,
      observedAt: iso(now),
      windows: [
        ...(c.fiveReset === "missing" ? [] : [five]),
        window("week", 604800, weekReset, c.weeklyUsed),
      ],
      activity: {
        rulers: [
          {
            weeklyId: "week",
            fiveHourId: "five",
            status: "ok",
            confidence: "precise",
            slotPct: c.slot.pct,
            slotLow: c.slot.low,
            slotHigh: c.slot.high,
            slot: c.opening && {
              openedPct: c.opening.pct,
              openedLow: c.opening.low,
              openedHigh: c.opening.high,
              basis: c.opening.basis,
            },
          },
        ],
      },
    };
    const ui = runScript("en-US", now);
    for (const mode of ["used", "remaining"]) {
      ui.send({
        type: "poolside",
        doc: { failed: false, accounts: [account] },
        displayAs: mode,
      });
      const row = byClass(ui.app, "row").at(-1)!;
      assert.deepEqual(
        read(row, mode === "used"),
        { ...c.expect, cuts: [...c.expect.cuts].sort((a, b) => a - b) },
        mode,
      );
    }
  });
}

// Readings go through the collector, the projection and the frame script.
for (const c of contract.server) {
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
    const ui = runScript("en-US", now);
    ui.send({ type: "poolside", doc, displayAs: "used" });
    const got = read(byClass(ui.app, "row")[1], true);
    assert.equal(got.consumedPp, c.expect.consumedPp);
    if (c.expect.consumedPp !== null)
      assert.deepEqual(got.consumed, [c.expect.openedPct, c.current[1][1]]);
  });
}
