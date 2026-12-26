// Synthetic reports and a fake clock. No CLI or provider is called.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openResets, resetScheduler, GRACE } from "../server/reset";
import { sampler } from "../server/sampler";
import { autoRefresh, display } from "../shared/display";
import { FIVE, WEEK } from "../shared/report";

const START = Date.UTC(2032, 1, 1);
const HOUR = 3600000;
const RESET = START + HOUR;
const LATER = START + 100 * HOUR;
const iso = (t: number | null) =>
  t === null ? null : new Date(t).toISOString();

type Win = {
  id: string;
  durationSeconds?: number;
  usedPct?: number | null;
  resetsAt: string | null;
};
const five = (reset: number | null = RESET, used: number | null = 40): Win => ({
  id: "five",
  durationSeconds: FIVE,
  usedPct: used,
  resetsAt: iso(reset),
});
const week = (reset: number | null = LATER, used: number | null = 20): Win => ({
  id: "week",
  durationSeconds: WEEK,
  usedPct: used,
  resetsAt: iso(reset),
});
function entry(id: string, windows: Win[], at = Date.now()) {
  return {
    id: "demo:" + id,
    sourceId: "demo",
    account: { label: id + "@example.invalid" },
    successfulAt: iso(at) as string,
    report: { status: "available", windows } as {
      status: string;
      windows: Win[];
    },
    refreshDeferred: undefined as unknown,
  };
}
type Entry = ReturnType<typeof entry>;

const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};
function clock(t: TestContext) {
  t.mock.timers.enable({
    apis: ["setTimeout", "setInterval", "Date"],
    now: START,
  });
}
function temp(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "poolside-reset-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
// The host's cache answers `ls`; only a forced read reaches the provider.
function world(entries: Entry[]) {
  const state = {
    cache: entries,
    calls: [] as string[][],
    on: true as boolean | undefined,
    fresh: undefined as undefined | ((id: string) => Entry),
    fail: false,
    gate: undefined as Promise<void> | undefined,
  };
  return state;
}
function start(t: TestContext, state: ReturnType<typeof world>, dir = temp(t)) {
  const stop = new AbortController();
  let resets: ReturnType<typeof resetScheduler> | undefined;
  const service = sampler(
    {},
    () => true,
    async (args) => {
      state.calls.push(args);
      // A runaway loop should fail the assertions, not hang the run.
      if (state.calls.length > 200) stop.abort();
      const gate = state.gate;
      state.gate = undefined;
      if (gate) await gate;
      if (state.fail) throw Error("synthetic failure");
      if (args[0] !== "inspect") return structuredClone(state.cache);
      const found =
        state.fresh?.(args[1]) ?? state.cache.find((e) => e.id === args[1]);
      state.cache = state.cache.map((e) => (e.id === args[1] ? found! : e));
      return structuredClone(found);
    },
    stop.signal,
    () => resets?.sampled(),
  );
  resets = resetScheduler(
    openResets(dir),
    service,
    async () => state.on,
    stop.signal,
  );
  t.after(() => stop.abort());
  const host = {
    service,
    stop,
    dir,
    async poll() {
      await service.poll();
      await flush();
    },
    async at(time: number) {
      t.mock.timers.tick(time - Date.now());
      await flush();
    },
    async set(value: boolean) {
      state.on = value;
      resets!.apply(value);
      await flush();
    },
    async boot() {
      void resets!.reload();
      await host.poll();
      return host;
    },
    inspects: () => state.calls.filter((c) => c[0] === "inspect"),
  };
  return host;
}
const exact = (id: string) => ["inspect", "demo:" + id, "--refresh", "--json"];
// What the provider says after the 5h window rolled over.
const rolled = (id: string) =>
  entry(id.slice(5), [five(null, 0), week()], Date.now());

test("the setting is on by default, apart from the display options", () => {
  assert.equal(autoRefresh.scope, "host");
  assert.notEqual(autoRefresh.id, display.id);
  assert.deepEqual(autoRefresh.schema.parse({}), { afterReset: true });
  assert.equal(
    autoRefresh.schema.parse({ afterReset: false }).afterReset,
    false,
  );
  assert.equal(
    autoRefresh.schema.safeParse({ afterReset: "false" }).success,
    false,
  );
});

test("one exact read just after an announced reset, never repeated", async (t) => {
  clock(t);
  const state = world([entry("a", [five(), week()])]);
  const host = await start(t, state).boot();
  await host.at(RESET + GRACE - 1);
  assert.equal(host.inspects().length, 0);
  state.fresh = rolled;
  await host.at(RESET + GRACE);
  assert.deepEqual(host.inspects(), [exact("a")]);
  assert.equal(host.service.read().cards[0].meters[0].used, 0);
  for (let i = 1; i <= 5; i++) await host.at(RESET + GRACE + i * HOUR);
  await host.poll();
  assert.equal(host.inspects().length, 1);
});

test("a provider still showing the old reset is not asked again", async (t) => {
  clock(t);
  const state = world([entry("a", [five()])]);
  const host = await start(t, state).boot();
  await host.at(RESET + GRACE);
  // Jittered copies of the attempted reset, fetched after it.
  state.cache = [entry("a", [five(RESET + 5000)])];
  await host.poll();
  await host.at(RESET + 4 * HOUR);
  await host.poll();
  assert.equal(host.inspects().length, 1);
});

test("the next announced reset gets its own single read", async (t) => {
  clock(t);
  const state = world([entry("a", [five()])]);
  const host = await start(t, state).boot();
  const second = RESET + 5 * HOUR;
  state.fresh = () => entry("a", [five(second, 1)]);
  await host.at(RESET + GRACE);
  await host.at(second + GRACE - 1);
  assert.equal(host.inspects().length, 1);
  await host.at(second + GRACE);
  assert.equal(host.inspects().length, 2);
});

test("5h and weekly resetting together share one read; apart they do not", async (t) => {
  clock(t);
  const state = world([entry("a", [five(), week(RESET + 60000)])]);
  const host = await start(t, state).boot();
  await host.at(RESET + GRACE);
  assert.equal(host.inspects().length, 0);
  await host.at(RESET + 60000 + GRACE);
  await host.at(RESET + HOUR);
  assert.equal(host.inspects().length, 1);

  const apart = world([entry("b", [five(), week(RESET + HOUR)])]);
  t.mock.timers.setTime(START);
  apart.cache = [entry("b", [five(), week(RESET + HOUR)])];
  const other = await start(t, apart).boot();
  await other.at(RESET + GRACE);
  assert.equal(other.inspects().length, 1);
  await other.at(RESET + HOUR + GRACE);
  assert.equal(other.inspects().length, 2);
});

test("one report with two pools is read once; each account is read for itself", async (t) => {
  clock(t);
  const pool = (name: string): Win[] => [
    { ...five(), id: name + "-5h" },
    { ...week(), id: name + "-weekly" },
  ];
  const pooled = entry("p", [...pool("gemini"), ...pool("3p")]);
  const state = world([
    { ...pooled, sourceId: "antigravity", refresh: "manual" } as Entry,
    entry("a", [five()]),
  ]);
  const host = await start(t, state).boot();
  await host.at(RESET + GRACE);
  assert.deepEqual(
    host
      .inspects()
      .map((c) => c[1])
      .sort(),
    ["demo:a", "demo:p"],
  );
});

test("nothing is armed without an exact upcoming reset on a used window", async (t) => {
  clock(t);
  const bad: Entry[] = [
    entry("idle", [five(RESET, 0)]),
    entry("unknown", [five(RESET, null)]),
    entry("none", [five(null)]),
    entry("text", [{ ...five(), resetsAt: "soon" }]),
    entry("past", [five(START - HOUR)], START - 2 * HOUR),
    entry("far", [five(START + 6 * HOUR)]),
    entry("future", [five()], START + HOUR / 2),
    entry("monthly", [{ ...five(), durationSeconds: 2592000 }]),
    entry("undated", [{ ...five(), durationSeconds: undefined }]),
    { ...entry("deferred", [five()]), refreshDeferred: { reason: "x" } },
    { ...entry("error", [five()]), report: { status: "error", windows: [] } },
    { ...entry("stamp", [five()]), successfulAt: "bad" },
  ];
  const state = world(bad);
  const host = await start(t, state).boot();
  await host.at(RESET + GRACE);
  await host.at(START + 8 * HOUR);
  await host.poll();
  assert.equal(host.inspects().length, 0);
});

test("a changed announcement moves the read; an unclear one cancels it", async (t) => {
  clock(t);
  const moved = RESET + 2 * HOUR;
  const state = world([entry("a", [five()]), entry("b", [five()])]);
  const host = await start(t, state).boot();
  await host.at(START + HOUR / 2);
  state.cache = [entry("a", [five(moved)]), entry("b", [five(null)])];
  await host.poll();
  await host.at(RESET + GRACE);
  assert.equal(host.inspects().length, 0);
  await host.at(moved + GRACE);
  assert.deepEqual(host.inspects(), [exact("a")]);

  // Gone idle, or the window disappeared, before the reset.
  for (const windows of [[five(RESET, 0)], []]) {
    t.mock.timers.setTime(START);
    const next = world([entry("c", [five()])]);
    const other = await start(t, next).boot();
    await other.at(START + 1000);
    next.cache = [entry("c", windows)];
    await other.poll();
    await other.at(RESET + GRACE);
    assert.equal(other.inspects().length, 0);
  }
});

test("an older cached reading cannot undo a newer announcement", async (t) => {
  clock(t);
  const state = world([entry("a", [five()], START)]);
  const host = await start(t, state).boot();
  state.cache = [entry("a", [five(null)], START - 1000)];
  await host.poll();
  await host.at(RESET + GRACE);
  assert.equal(host.inspects().length, 1);
});

test("a normal poll or manual refresh after the reset replaces the extra read", async (t) => {
  clock(t);
  const state = world([entry("a", [five()])]);
  const host = await start(t, state).boot();
  await host.at(RESET + 1000);
  state.cache = [rolled("demo:a")];
  await host.poll();
  await host.at(RESET + HOUR);
  assert.equal(host.inspects().length, 0);

  t.mock.timers.setTime(START);
  const manual = world([entry("b", [five()])]);
  const other = await start(t, manual).boot();
  await other.at(RESET + 1000);
  manual.fresh = rolled;
  const key = other.service.read().cards[0].orderId!;
  assert.equal(await other.service.refresh(key), true);
  await other.at(RESET + HOUR);
  assert.equal(other.inspects().length, 1);
});

test("a read due during a poll waits, then merges with what the poll found", async (t) => {
  clock(t);
  const state = world([entry("a", [five()])]);
  const host = await start(t, state).boot();
  let release!: () => void;
  state.gate = new Promise((r) => (release = r));
  await host.at(RESET + 1000);
  const poll = host.service.poll();
  await host.at(RESET + GRACE);
  assert.equal(state.calls.length, 2);
  state.cache = [rolled("demo:a")];
  release();
  await poll;
  await flush();
  assert.equal(host.inspects().length, 0);
});

test("manual and normal reads overlap an automatic one without doubling it", async (t) => {
  clock(t);
  const state = world([entry("a", [five()]), entry("b", [five(LATER - HOUR)])]);
  state.cache[1].report.windows = [week()];
  const host = await start(t, state).boot();
  const key = host.service.read().cards[0].orderId!;
  let release!: () => void;
  state.gate = new Promise((r) => (release = r));
  await host.at(RESET + GRACE);
  assert.equal(host.inspects().length, 1);
  // A poll tick queues behind the read; a manual request for that card joins it.
  const poll = host.service.poll();
  const same = host.service.refresh(key);
  assert.equal(await host.service.refresh("all"), false);
  await flush();
  assert.equal(state.calls.length, 2);
  release();
  assert.equal(await same, true);
  await poll;
  await flush();
  assert.deepEqual(state.calls.slice(1), [exact("a"), ["ls", "--json"]]);

  // Refresh all is its own request: it runs after the automatic read.
  t.mock.timers.setTime(START);
  const next = world([entry("c", [five()])]);
  const other = await start(t, next).boot();
  next.gate = new Promise((r) => (release = r));
  await other.at(RESET + GRACE);
  const all = other.service.refresh("all");
  await flush();
  assert.equal(next.calls.length, 2);
  release();
  assert.equal(await all, true);
  assert.deepEqual(next.calls[2], ["ls", "--refresh", "--json"]);
});

test("a failed read is not retried; polling carries on", async (t) => {
  clock(t);
  const state = world([entry("a", [five()])]);
  const host = await start(t, state).boot();
  state.fail = true;
  await host.at(RESET + GRACE);
  assert.equal(host.service.read().cards[0].cached, true);
  assert.equal(host.service.read().cards[0].meters[0].used, 40);
  assert.equal(host.inspects().length, 1);
  state.fail = false;
  for (let i = 1; i <= 30; i++) {
    await host.at(RESET + GRACE + i * 60000);
    await host.poll();
  }
  assert.equal(host.inspects().length, 1);
  assert.equal(state.calls.length, 32);
});

test("an errored poll or deferred report postpones the read until it recovers", async (t) => {
  clock(t);
  const state = world([entry("a", [five()])]);
  const host = await start(t, state).boot();
  state.fail = true;
  await host.at(START + 1000);
  await host.poll();
  await host.at(RESET + GRACE);
  assert.equal(host.inspects().length, 0);
  state.fail = false;
  state.cache = [{ ...state.cache[0], refreshDeferred: { reason: "limit" } }];
  await host.poll();
  await host.at(RESET + HOUR);
  assert.equal(host.inspects().length, 0);
  state.cache = [{ ...state.cache[0], refreshDeferred: undefined }];
  await host.poll();
  await host.at(Date.now() + 1);
  assert.equal(host.inspects().length, 1);
});

test("off cancels the pending read and never replays it; manual and polling stay", async (t) => {
  clock(t);
  const state = world([entry("a", [five()])]);
  const host = await start(t, state).boot();
  await host.set(false);
  await host.poll();
  await host.at(RESET + HOUR);
  await host.poll();
  assert.equal(host.inspects().length, 0);
  assert.equal(await host.service.refresh("all"), true);
  await host.set(true);
  await host.at(RESET + 2 * HOUR);
  assert.equal(host.inspects().length, 0);
});

test("turning it on arms the resets still ahead", async (t) => {
  clock(t);
  const state = world([entry("a", [five()])]);
  state.on = false;
  const host = await start(t, state).boot();
  await host.set(true);
  await host.at(RESET + GRACE);
  assert.equal(host.inspects().length, 1);
});

test("the current setting is checked again when the timer fires", async (t) => {
  clock(t);
  for (const value of [false, undefined]) {
    t.mock.timers.setTime(START);
    const state = world([entry("a", [five()])]);
    const host = await start(t, state).boot();
    state.on = value;
    await host.at(RESET + GRACE);
    await host.at(RESET + HOUR);
    assert.equal(host.inspects().length, 0);
  }
});

test("an unreadable setting starts nothing", async (t) => {
  clock(t);
  const state = world([entry("a", [five()])]);
  state.on = undefined;
  const host = await start(t, state).boot();
  await host.at(RESET + GRACE);
  await host.poll();
  assert.equal(host.inspects().length, 0);
});

test("after a restart a passed, unverified reset is read at most once", async (t) => {
  clock(t);
  const state = world([entry("a", [five()])]);
  const first = await start(t, state).boot();
  first.stop.abort();
  await first.at(RESET + 3 * HOUR);
  assert.equal(first.inspects().length, 0);
  const second = await start(t, state, first.dir).boot();
  await second.at(Date.now() + GRACE);
  assert.equal(second.inspects().length, 1);
  second.stop.abort();
  state.cache = [entry("a", [five()], START)];
  const third = await start(t, state, first.dir).boot();
  await third.at(Date.now() + HOUR);
  assert.equal(third.inspects().length, 1);
});

test("after a restart a reset the first poll already covers is left alone", async (t) => {
  clock(t);
  const state = world([entry("a", [five()])]);
  const first = await start(t, state).boot();
  first.stop.abort();
  t.mock.timers.setTime(RESET + HOUR);
  state.cache = [rolled("demo:a")];
  const second = await start(t, state, first.dir).boot();
  await second.at(Date.now() + HOUR);
  assert.equal(second.inspects().length, 0);
});

test("a manual-only source not yet fetched after restart is still read once", async (t) => {
  clock(t);
  const state = world([entry("a", [five()])]);
  const first = await start(t, state).boot();
  first.stop.abort();
  t.mock.timers.setTime(RESET + HOUR);
  state.fresh = rolled;
  state.cache = [
    { ...state.cache[0], report: { status: "not_fetched", windows: [] } },
  ];
  const second = await start(t, state, first.dir).boot();
  await second.at(Date.now() + 1);
  assert.equal(second.inspects().length, 1);
});

test("turned off before a restart, nothing is replayed", async (t) => {
  clock(t);
  const state = world([entry("a", [five()])]);
  const first = await start(t, state).boot();
  await first.set(false);
  first.stop.abort();
  t.mock.timers.setTime(RESET + HOUR);
  state.on = true;
  const second = await start(t, state, first.dir).boot();
  await second.at(Date.now() + HOUR);
  assert.equal(second.inspects().length, 0);
});

test("sleep is caught up by the next poll and a clock step back does not fire early", async (t) => {
  clock(t);
  const state = world([entry("a", [five()])]);
  const host = await start(t, state).boot();
  // The wall clock jumps while timers stand still.
  t.mock.timers.setTime(RESET + HOUR);
  await host.poll();
  await host.at(Date.now() + 1);
  assert.equal(host.inspects().length, 1);

  t.mock.timers.setTime(START);
  const back = world([entry("b", [five()])]);
  const other = await start(t, back).boot();
  t.mock.timers.setTime(START - HOUR);
  t.mock.timers.tick(HOUR + GRACE + HOUR - 1);
  await flush();
  assert.equal(other.inspects().length, 0);
});

test("a read made early by a fast clock is armed again once the clock is right", async (t) => {
  clock(t);
  const state = world([entry("a", [five()])]);
  const host = await start(t, state).boot();
  // The forced read is stamped by the wrong clock too.
  state.fresh = () => entry("a", [five()], Date.now());
  t.mock.timers.setTime(RESET + HOUR);
  await host.poll();
  await host.at(Date.now() + 1);
  assert.equal(host.inspects().length, 1);
  t.mock.timers.setTime(START + 1000);
  state.cache = [entry("a", [five()])];
  await host.poll();
  await host.at(RESET + GRACE);
  assert.equal(host.inspects().length, 2);
});

test("unloading clears the pending read", async (t) => {
  clock(t);
  const state = world([entry("a", [five()])]);
  const host = await start(t, state).boot();
  host.stop.abort();
  await host.at(RESET + HOUR);
  assert.equal(host.inspects().length, 0);
});

test("no read when the attempt cannot be recorded", async (t) => {
  clock(t);
  const file = join(temp(t), "occupied");
  writeFileSync(file, "");
  const state = world([entry("a", [five()])]);
  const host = await start(t, state, file).boot();
  await host.at(RESET + GRACE);
  await host.at(RESET + HOUR);
  await host.poll();
  assert.equal(host.inspects().length, 0);
});

test("the record holds only hashes and times, and a damaged one is replaced", async (t) => {
  clock(t);
  const dir = temp(t);
  const file = join(dir, "reset-v1.json");
  writeFileSync(file, "broken");
  const state = world([entry("alice", [five(), week()])]);
  const host = await start(t, state, dir).boot();
  assert.ok(existsSync(file));
  const text = readFileSync(file, "utf8");
  assert.doesNotMatch(text, /alice|demo|example|@|five|week/);
  for (const [key, value] of Object.entries(JSON.parse(text))) {
    assert.match(key, /^[a-f0-9]{64}$/);
    assert.deepEqual(Object.keys(value as object).sort(), [
      "at",
      "card",
      "seen",
    ]);
  }
  await host.at(RESET + GRACE);
  assert.equal(host.inspects().length, 1);
});

test("an id the CLI would read as an option is never passed on", async (t) => {
  clock(t);
  const state = world([{ ...entry("a", [five()]), id: "--all" }]);
  const host = await start(t, state).boot();
  await host.at(RESET + GRACE);
  await host.at(RESET + HOUR);
  assert.equal(host.inspects().length, 0);
});
