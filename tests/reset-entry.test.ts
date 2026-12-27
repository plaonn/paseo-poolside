// Drives the server entry point against a synthetic plugin host and a fake
// `paseo` executable. No real CLI or provider is called.
import { test as anyTest, type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import contribute from "../index.server";
import { autoRefresh } from "../shared/display";
import { readView, refreshUsage, FIVE, type ViewData } from "../shared/report";
import { GRACE } from "../server/reset";

// The fake executable relies on a shebang line.
const test = (name: string, body: (t: TestContext) => Promise<void>) =>
  anyTest(name, { skip: process.platform === "win32" }, body);
const START = Date.UTC(2032, 1, 1);
const RESET = START + 3600000;
const report = (used: number, reset: number | null, at = START) => ({
  id: "demo:a",
  sourceId: "demo",
  successfulAt: new Date(at).toISOString(),
  report: {
    status: "available",
    windows: [
      {
        id: "five",
        durationSeconds: FIVE,
        usedPct: used,
        resetsAt: reset === null ? null : new Date(reset).toISOString(),
      },
    ],
  },
});

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "poolside-entry-"));
  const cli = join(dir, "paseo");
  const log = join(dir, "calls");
  const list = join(dir, "list.json");
  const one = join(dir, "one.json");
  writeFileSync(
    cli,
    `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
const file = args[3] === "inspect" ? ${JSON.stringify(one)} : ${JSON.stringify(list)};
process.stdout.write(fs.readFileSync(file, "utf8"));
`,
  );
  chmodSync(cli, 0o700);
  writeFileSync(list, JSON.stringify([report(40, RESET)]));
  writeFileSync(one, JSON.stringify(report(0, null, RESET + GRACE)));
  const previous = [process.env.PASEO_HOME, process.env.PASEO_CLI];
  process.env.PASEO_HOME = dir;
  process.env.PASEO_CLI = cli;
  t.after(() => {
    for (const [i, key] of ["PASEO_HOME", "PASEO_CLI"].entries())
      if (previous[i] === undefined) delete process.env[key];
      else process.env[key] = previous[i];
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir,
    calls: (): string[][] =>
      existsSync(log)
        ? readFileSync(log, "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line).slice(3))
        : [],
  };
}

// The stored values are what a user's host already holds: none at first.
function load(values: Record<string, unknown> = {}) {
  const handlers = new Map<string, (input: any) => any>();
  const listeners = new Set<(state: any) => void>();
  const state = () => ({
    status: "ready" as const,
    revision: "r",
    values: autoRefresh.schema.parse(values),
  });
  const unload = contribute({
    registerSettings: (definition: {
      id: string;
      schema: { parse(value: unknown): unknown };
    }) =>
      definition.id === autoRefresh.id
        ? {
            read: async () => state(),
            subscribe: (listener: (s: unknown) => void) => {
              listeners.add(listener);
              return () => listeners.delete(listener);
            },
          }
        : {
            // Display and web view keep their defaults, so no port opens.
            read: async () => ({
              status: "ready",
              revision: "r",
              values: definition.schema.parse({}),
            }),
            subscribe: () => () => {},
          },
    addHook: () => () => {},
    handle: (contract: { name: string }, handler: (input: unknown) => any) => {
      handlers.set(contract.name, handler);
    },
  } as unknown as PluginServerContext);
  return {
    unload,
    listeners,
    set(afterReset: boolean) {
      values.afterReset = afterReset;
      for (const listener of listeners) listener(state());
    },
    view: (): ViewData => handlers.get(readView.name)!({ detail: true }),
    refresh: (target: string) =>
      handlers.get(refreshUsage.name)!({ target }) as Promise<{ ok: boolean }>,
  };
}
// Child processes finish on real I/O; only timers and Date are faked.
async function until(done: () => boolean) {
  const end = process.hrtime.bigint() + 10_000_000_000n;
  while (!done()) {
    assert.ok(process.hrtime.bigint() < end, "timed out");
    await new Promise((r) => setImmediate(r));
  }
}
const idle = async () => {
  const end = process.hrtime.bigint() + 400_000_000n;
  while (process.hrtime.bigint() < end)
    await new Promise((r) => setImmediate(r));
};
function clock(t: TestContext) {
  t.mock.timers.enable({
    apis: ["setTimeout", "setInterval", "Date"],
    now: START,
  });
}
const LS = ["ls", "--json"];
const INSPECT = ["inspect", "demo:a", "--refresh", "--json"];

test("a host with no stored choice reads once after the reset and keeps its 60s poll", async (t) => {
  clock(t);
  const cli = setup(t);
  const plugin = load();
  t.after(plugin.unload);
  await until(() => plugin.view().checked !== null);
  assert.deepEqual(cli.calls(), [LS]);
  t.mock.timers.tick(60000);
  await until(() => plugin.view().checked === START + 60000);
  assert.deepEqual(cli.calls(), [LS, LS]);
  // Jump to just before the due time, then cross it.
  t.mock.timers.setTime(RESET + GRACE - 1);
  t.mock.timers.tick(1);
  await until(() => plugin.view().cards[0].meters[0].used === 0);
  await idle();
  assert.equal(cli.calls().filter((c) => c[0] === "inspect").length, 1);
  assert.deepEqual(
    cli.calls().filter((c) => c[0] === "inspect"),
    [INSPECT],
  );
});

test("off through the settings subscription stops it; refresh and polling still work", async (t) => {
  clock(t);
  const cli = setup(t);
  const plugin = load();
  t.after(plugin.unload);
  await until(() => plugin.view().checked !== null);
  plugin.set(false);
  t.mock.timers.tick(RESET - START + GRACE);
  await until(() => plugin.view().checked! > START);
  await idle();
  assert.ok(cli.calls().every((c) => c[0] === "ls"));
  assert.equal((await plugin.refresh("all")).ok, true);
  assert.deepEqual(cli.calls().at(-1), ["ls", "--refresh", "--json"]);
});

test("a stored off choice survives loading and starts nothing", async (t) => {
  clock(t);
  const cli = setup(t);
  const plugin = load({ afterReset: false });
  t.after(plugin.unload);
  await until(() => plugin.view().checked !== null);
  t.mock.timers.tick(RESET - START + GRACE);
  await until(() => plugin.view().checked! > START);
  await idle();
  assert.ok(cli.calls().every((c) => c[0] === "ls"));
});

test("reloading after the reset reads once, and unload removes its timers", async (t) => {
  clock(t);
  const cli = setup(t);
  const first = load();
  await until(() => first.view().checked !== null);
  first.unload();
  assert.equal(first.listeners.size, 0);
  t.mock.timers.tick(RESET - START + 600000);
  await idle();
  assert.deepEqual(cli.calls(), [LS]);

  const second = load();
  t.after(second.unload);
  await until(() => second.view().checked !== null);
  t.mock.timers.tick(1);
  await until(() => second.view().cards[0].meters[0].used === 0);
  await idle();
  assert.deepEqual(cli.calls(), [LS, LS, INSPECT]);
});
