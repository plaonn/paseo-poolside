import test from "node:test";
import assert from "node:assert/strict";
import { sampler } from "../server/sampler";
import { collect, type Store } from "../server/collect";
import { summary, readingText } from "../client/summary";
import { project } from "../client/project";
import { FIVE, WEEK, targetSchema } from "../shared/report";

const now = Date.now();
const iso = (ms: number) => new Date(now + ms).toISOString();
function fixture(id: string) {
  return {
    id: "demo:" + id,
    sourceId: "demo",
    sourceLabel: "Demo",
    account: {
      label: id + "@example.invalid",
      input: { token: "not-for-display" },
    },
    successfulAt: iso(0),
    report: {
      status: "available",
      planLabel: "Test / A",
      windows: [
        {
          id: "a",
          durationSeconds: FIVE,
          remainingPct: 24,
          resetsAt: iso(3600000),
        },
        {
          id: "b",
          durationSeconds: WEEK,
          remainingPct: 67,
          resetsAt: iso(80000000),
        },
      ],
      balances: [
        {
          id: "a",
          label: "Extra",
          used: 12,
          limit: 20,
          remaining: 8,
          unit: "usd",
          resetsAt: iso(90000),
        },
      ],
      details: [{ label: "Extra usage", value: "Disabled" }],
    },
  };
}
test("exact refresh uses a known hash, preserves other reports and keeps labels out of summary reads", async () => {
  const left = fixture("alice"),
    right = fixture("bob");
  const calls: string[][] = [];
  let result: unknown = [left, right];
  const state: Store = {};
  const service = sampler(
    state,
    () => true,
    async (args) => {
      calls.push(args);
      return result;
    },
    new AbortController().signal,
  );
  await service.poll();
  const key = service.read().cards[0].orderId!;
  assert.equal(targetSchema.safeParse(left.id).success, false);
  assert.equal(await service.refresh("f".repeat(64)), false);
  assert.equal(calls.length, 1);
  assert.doesNotMatch(
    JSON.stringify([service.read(), state]),
    /alice|bob|@|Disabled|not-for-display/,
  );
  assert.doesNotMatch(
    JSON.stringify(service.read(true)),
    /not-for-display|demo:/,
  );
  assert.equal(
    service.read(true).cards[0].accountLabel,
    "alice@example.invalid",
  );
  result = right;
  assert.equal(await service.refresh(key), false);
  left.report.windows[0].remainingPct = 12;
  left.successfulAt = iso(10);
  result = left;
  assert.equal(await service.refresh(key), true);
  assert.deepEqual(
    service.read().cards.map((c) => c.meters[0].remaining),
    [12, 24],
  );
  result = [right];
  assert.equal(await service.refresh("all"), true);
  assert.equal(await service.refresh(key), false);
  assert.deepEqual(calls, [
    ["ls", "--json"],
    ...Array(2).fill(["inspect", left.id, "--refresh", "--json"]),
    ["ls", "--refresh", "--json"],
  ]);
});
test("manual refresh waits for polling, suppresses duplicates and never retries a failed request", async () => {
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  let calls = 0;
  const controller = new AbortController();
  const service = sampler(
    {},
    () => true,
    async () => {
      calls++;
      if (calls === 1) {
        await gate;
        return [fixture("a")];
      }
      throw Error("private failure");
    },
    controller.signal,
  );
  void service.poll();
  const pending = service.refresh("all");
  assert.equal(await service.refresh("all"), false);
  void service.poll();
  assert.equal(calls, 1);
  resume();
  assert.equal(await pending, false);
  assert.equal(service.read().cards.length, 1);
  assert.equal(service.read().failed, true);
  assert.equal(project(service.read())!.accounts[0].forecastAt, null);
  controller.abort();
  assert.equal(await service.refresh("all"), false);
  assert.equal(calls, 2);
});
test("failed and deferred reports retain readings on both surfaces without estimates", () => {
  const state: Store = {};
  const e = fixture("x");
  for (const error of [
    {
      ...e,
      report: { status: "error", error: "sensitive" },
      lastSuccessful: { fetchedAt: iso(-1000), report: e.report },
    },
    { ...e, refreshDeferred: { reason: "temporary" } },
  ]) {
    const data = collect([error], state, now);
    const a = project(data)!.accounts[0];
    assert.equal(a.cached, true);
    assert.equal(a.windows[0].remainingPct, 24);
    assert.equal(a.balances![0].used, 12);
    assert.equal(a.balances![0].limit, 20);
    assert.equal(a.balances![0].resetsAt, iso(90000));
    assert.doesNotMatch(JSON.stringify(a), /sensitive/);
    assert.equal(a.canEstimate, false);
    assert.equal(a.forecastAt, null);
    const rows = summary(data, now, [a.balances![0].pinKey!]);
    assert.ok(rows.every((row) => row.retained));
    assert.deepEqual(
      rows.map((row) => row.values.map(readingText)),
      [["24%", "67%"], ["$8"]],
    );
  }
  assert.deepEqual(state, {});
});
test("pin keys isolate accounts, windows and balances through reordering, expiry and unpinning all", () => {
  const a = fixture("a"),
    b = fixture("b");
  const data = collect([a, b], {}, now);
  const card = data.cards[0];
  const [short, week] = card.meters.map((m) => m.pinKey!);
  const credit = card.balances![0].pinKey!;
  assert.equal(
    new Set([short, week, credit, data.cards[1].meters[0].pinKey]).size,
    4,
  );
  a.report.windows.reverse();
  const reordered = collect([b, a], {}, now);
  const pins = [short, credit];
  assert.deepEqual(
    summary(reordered, now, pins).map((row) => row.values.map(readingText)),
    [["67%"], ["$8"], ["24%", "67%"]],
  );
  assert.equal(readingText(summary(data, now + 90000, pins)[1].values[0]), "—");
  const only = collect([a], {}, now);
  assert.deepEqual(summary(only, now, [short, week]), []);
  assert.equal(project(only, [short, week])!.accounts[0].windows.length, 2);
});

test("a manual reading survives an hour, then each period expires independently", () => {
  const raw = fixture("manual");
  raw.report.windows[0].resetsAt = iso(7200000);
  raw.report.balances[0].resetsAt = iso(5400000);
  const history: Store = {};
  const data = collect([{ ...raw, refresh: "manual" }], history, now + 3600000);
  assert.deepEqual(history, {});
  const pins = [data.cards[0].balances![0].pinKey!];
  const values = (age: number) =>
    summary(data, now + age, pins).flatMap((r) => r.values.map(readingText));
  const card = project(data, pins, now + 3600000)!.accounts[0];
  assert.equal(card.retained, false);
  assert.equal(card.canEstimate, false);
  assert.equal(card.forecastAt, iso(0));
  assert.deepEqual(values(3600000), ["24%", "67%", "$8"]);
  assert.deepEqual(values(5400000), ["24%", "67%", "—"]);
  assert.deepEqual(values(7200000), ["—", "67%", "—"]);
  const expired = project(data, pins, now + 7200000)!.accounts[0];
  assert.equal(expired.windows[0].usedPct, null);
  assert.equal(expired.windows[0].remainingPct, null);
  assert.equal(expired.balances![0].remaining, null);
  assert.equal(expired.balances![0].canPin, true);
  assert.equal(expired.windows[1].remainingPct, 67);
  assert.deepEqual(values(80000000), ["—", "—", "—"]);
});

test("single CLI failure only suppresses the affected forecast until recovery", async () => {
  const rows = [fixture("a"), fixture("b")];
  let fail = false;
  const service = sampler(
    {},
    () => true,
    async (args) => {
      if (fail) throw Error("synthetic CLI failure");
      return args[0] === "inspect" ? rows[0] : rows;
    },
    new AbortController().signal,
  );
  await service.poll();
  const key = service.read().cards[0].orderId!;
  fail = true;
  assert.equal(await service.refresh(key), false);
  const cards = project(service.read())!.accounts;
  assert.equal(cards[0].forecastAt, null);
  assert.equal(cards[0].windows[0].remainingPct, 24);
  assert.equal(cards[1].forecastAt, iso(0));
  fail = false;
  assert.equal(await service.refresh(key), true);
  assert.equal(project(service.read())!.accounts[0].forecastAt, iso(0));
});
