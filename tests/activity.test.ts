import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { SettingsDefinition } from "@getpaseo/plugin";
import type { ZodType } from "zod";
import contribute from "../index.server";
import {
  ACTIVITY_REREAD_MS,
  activityTracker,
  type ActivityApi,
} from "../server/activity";
import { inCardOrder, project } from "../shared/project";
import { readView, refreshActivity, type ViewData } from "../shared/report";
import { activityCatchUp } from "../client/activity-refresh";

const tick = () => new Promise((r) => setImmediate(r));
const agent = (provider: string, extra: object = {}) => ({
  agent: {
    status: "running",
    provider,
    model: null,
    workspaceId: "w",
    ...extra,
  },
});
const page = <T>(entries: T[], nextCursor: string | null = null) => ({
  entries,
  pageInfo: { nextCursor, hasMore: nextCursor !== null },
});

// A scripted SDK. With `held`, each agent listing waits for `release()`.
function fakeApi(held = false) {
  const state = {
    agents: [agent("claude")] as ReturnType<typeof agent>[],
    fail: false,
    calls: [] as string[],
    options: [] as unknown[],
    waiting: [] as (() => void)[],
  };
  const api = {
    agents: {
      async list(options: unknown) {
        state.calls.push("agents");
        state.options.push(options);
        const entries = state.agents;
        if (held) await new Promise<void>((r) => state.waiting.push(r));
        if (state.fail) throw new Error("daemon away");
        return page(entries);
      },
    },
    workspaces: {
      async list() {
        state.calls.push("workspaces");
        return page([{ id: "w" }]);
      },
    },
  } as unknown as ActivityApi;
  const release = async () => {
    state.waiting.shift()!();
    await tick();
  };
  return { api, state, release };
}
const fg = (t: ReturnType<typeof activityTracker>, provider = "claude") =>
  t.read()?.providers[provider]?.fg;

test("a disabled tracker never calls the SDK or keeps a snapshot", async () => {
  const { api, state } = fakeApi();
  const tracker = activityTracker(new AbortController().signal);
  await tracker.refresh(api);
  await tracker.catchUp(() => assert.fail("the API must not even be read"));
  assert.equal(tracker.read(), undefined);
  assert.deepEqual(state.calls, []);
});

test("reads fill the first snapshot and reread only after a minute", async () => {
  const { api, state } = fakeApi();
  let clock = 1000;
  const tracker = activityTracker(new AbortController().signal, () => clock);
  tracker.configure(true);
  assert.deepEqual(tracker.read(), { sampledAt: null, providers: {} });
  await Promise.all([
    tracker.catchUp(() => api),
    tracker.catchUp(() => api),
    tracker.catchUp(() => api),
  ]);
  assert.deepEqual(state.calls, ["agents", "workspaces"]);
  assert.equal(fg(tracker), 1);
  assert.deepEqual(state.options[0], {
    filter: { includeBackground: true, statuses: ["running"] },
    page: { limit: 200 },
  });
  clock += ACTIVITY_REREAD_MS - 1;
  await tracker.catchUp(() => api);
  assert.equal(state.calls.length, 2);
  clock += 1;
  state.agents = [];
  await tracker.catchUp(() => api);
  // Nothing is running, so workspaces are not listed.
  assert.deepEqual(state.calls.slice(2), ["agents"]);
  assert.deepEqual(tracker.read()?.providers, {});
});

test("changes during a listing share one follow-up that sees the newest state", async () => {
  const { api, state, release } = fakeApi(true);
  const tracker = activityTracker(new AbortController().signal);
  tracker.configure(true);
  const first = tracker.refresh(api);
  state.agents = [agent("claude"), agent("claude")];
  const rest = [tracker.refresh(api), tracker.refresh(api)];
  await release();
  await first;
  await tick();
  assert.equal(state.waiting.length, 1);
  await release();
  await Promise.all(rest);
  assert.equal(fg(tracker), 2);
  assert.equal(state.calls.filter((c) => c === "agents").length, 2);
});

test("a listing that fails or is abandoned never leaves a stale count", async () => {
  const { api, state, release } = fakeApi(true);
  const stop = new AbortController();
  const tracker = activityTracker(stop.signal);
  tracker.configure(true);
  let done = tracker.refresh(api);
  await release();
  await done;
  assert.equal(fg(tracker), 1);

  state.fail = true;
  done = tracker.refresh(api);
  await release();
  await done;
  assert.deepEqual(tracker.read(), { sampledAt: null, providers: {} });
  state.fail = false;

  // Off and on again while a listing is running: the old result is dropped.
  done = tracker.refresh(api);
  tracker.configure(false);
  tracker.configure(true);
  state.agents = [agent("codex")];
  const next = tracker.refresh(api);
  await release();
  await done;
  assert.deepEqual(tracker.read(), { sampledAt: null, providers: {} });
  await tick();
  await release();
  await next;
  assert.equal(fg(tracker, "codex"), 1);
  assert.equal(fg(tracker), undefined);

  // A canceled hook publishes nothing and stops before workspaces.
  const cancel = new AbortController();
  const before = state.calls.length;
  state.agents = [agent("claude")];
  done = tracker.refresh(api, cancel.signal);
  cancel.abort();
  await release();
  await done;
  assert.equal(fg(tracker, "codex"), 1);
  assert.deepEqual(state.calls.slice(before), ["agents"]);

  done = tracker.refresh(api);
  stop.abort();
  await release();
  await done;
  await tracker.refresh(api);
  assert.equal(fg(tracker, "codex"), 1);
  assert.equal(state.waiting.length, 0);
});

test("listings are paged, and a list too long to finish is unknown", async () => {
  let pages = 0;
  let endless = false;
  const api = {
    agents: {
      async list({ page: at }: { page: { cursor?: string } }) {
        pages++;
        return page([agent("claude")], endless || !at.cursor ? "next" : null);
      },
    },
    workspaces: { list: async () => page([{ id: "w" }]) },
  } as unknown as ActivityApi;
  const tracker = activityTracker(new AbortController().signal);
  tracker.configure(true);
  await tracker.refresh(api);
  assert.equal(fg(tracker), 2);
  endless = true;
  pages = 0;
  await tracker.refresh(api);
  assert.equal(pages, 25);
  assert.equal(tracker.read()?.sampledAt, null);
});

async function freePort() {
  const server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  await new Promise((r) => server.close(r));
  return port;
}

test("the plugin entry serves panel and web from one view and follows the activity setting", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "poolside-activity-"));
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  const report = (sourceId: string, id: string, pct: number) => ({
    id: `${sourceId}:${id}`,
    sourceId,
    sourceLabel: sourceId === "claude" ? "Claude" : "Codex",
    account: { label: `${id}@example.invalid` },
    successfulAt: iso(now),
    report: {
      status: "available",
      observedAt: iso(now),
      windows: [
        {
          id: "weekly",
          label: "Weekly",
          durationSeconds: 604800,
          usedPct: pct,
          remainingPct: 100 - pct,
          resetsAt: iso(now + 86400000),
        },
      ],
    },
  });
  const cli = join(dir, "paseo");
  writeFileSync(
    cli,
    `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify([report("claude", "one", 10), report("codex", "two", 20)])}\nJSON\n`,
  );
  chmodSync(cli, 0o755);
  const env = {
    PASEO_HOME: process.env.PASEO_HOME,
    PASEO_CLI: process.env.PASEO_CLI,
  };
  process.env.PASEO_HOME = dir;
  process.env.PASEO_CLI = cli;

  const settings = new Map<string, (values: unknown) => void>();
  const handlers = new Map<string, (input: any, context: any) => any>();
  const hooks = new Map<
    string,
    (event: unknown, context: any) => Promise<void>
  >();
  const server = {
    registerSettings(def: SettingsDefinition<ZodType>) {
      const listeners = new Set<(state: unknown) => void>();
      let state = {
        status: "ready",
        revision: "1",
        values: def.schema.parse({}),
      };
      settings.set(def.id, (values) => {
        state = { ...state, values: def.schema.parse(values) };
        for (const listener of listeners) listener(state);
      });
      return {
        read: async () => state,
        subscribe(listener: (state: unknown) => void) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      };
    },
    handle(contract: { name: string }, handler: any) {
      handlers.set(contract.name, handler);
    },
    addHook(name: string, handler: any) {
      assert.equal(hooks.has(name), false, "hook registered twice");
      hooks.set(name, handler);
      return () => hooks.delete(name);
    },
  } as unknown as PluginServerContext;
  const dispose = contribute(server);
  let disposed = false;
  t.after(async () => {
    if (!disposed) await dispose();
    for (const [key, value] of Object.entries(env))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    rmSync(dir, { recursive: true, force: true });
  });

  const sdk = fakeApi();
  const panel = (): ViewData =>
    handlers.get(readView.name)!({ detail: true }, {});
  const refreshPanel = (api: ActivityApi = sdk.api): Promise<unknown> =>
    handlers.get(refreshActivity.name)!({}, { paseo: api });
  while ((await panel()).checked === null)
    await new Promise((r) => setTimeout(r, 20));

  const port = await freePort();
  settings.get("poolside-web")!({ enabled: true, port });
  await handlers.get("poolside.web-status")!({}, {});
  const web = async () =>
    (await fetch(`http://127.0.0.1:${port}/usage.json`)).json() as any;

  // Default on does not block or fetch through readView; no SDK API exists
  // until an activity RPC or hook runs.
  assert.equal(panel().activity?.sampledAt, null);
  assert.equal(hooks.size, 6);
  assert.deepEqual(sdk.state.calls, []);
  // Explicit off still disables all activity collection and display.
  settings.get("poolside-activity")!({ enabled: false });
  assert.equal((await panel()).activity, undefined);
  assert.equal("activity" in (await web()), false);
  assert.equal(hooks.size, 0);
  assert.deepEqual(sdk.state.calls, []);

  settings.get("poolside-activity")!({ enabled: true });
  assert.deepEqual([...hooks.keys()].sort(), [
    "agent.archive.after",
    "agent.close.after",
    "agent.create.after",
    "agent.turn.after",
    "agent.turn.before",
    "workspace.archive.after",
  ]);
  // A web request alone has no SDK API: unknown, never zero.
  let doc = await web();
  assert.equal(doc.activity.sampledAt, null);
  assert.deepEqual(
    doc.accounts.map((a: any) => a.running),
    [null, null],
  );
  assert.deepEqual(sdk.state.calls, []);

  const same = async () => {
    const data = await panel();
    const model = project(data)!;
    const published = await web();
    assert.deepEqual(
      published.accounts.map((a: any) => a.name),
      model.accounts.map((a) => a.name),
    );
    assert.deepEqual(
      published.accounts.map((a: any) => a.running),
      model.accounts.map((a) => a.running),
    );
    assert.deepEqual(
      published.accounts.map((a: any) => a.windows.map((w: any) => w.usedPct)),
      model.accounts.map((a) => a.windows.map((w) => w.usedPct)),
    );
    assert.deepEqual(published.activity, model.activity);
    return published;
  };
  // A usage read never waits for an optional held SDK read. The separate
  // activity RPC owns its context until it finishes and updates both surfaces.
  const held = fakeApi(true);
  const pendingActivity = refreshPanel(held.api);
  await tick();
  assert.equal(held.state.calls.length, 1);
  assert.equal(panel().activity?.sampledAt, null);
  assert.equal(panel().cards.length, 2);
  assert.equal((await web()).activity.sampledAt, null);
  await held.release();
  await pendingActivity;
  doc = await same();
  assert.deepEqual(
    doc.accounts.map((a: any) => a.running.fg),
    [1, 0],
  );

  // A lifecycle hook updates the web view with no panel open.
  sdk.state.agents = [agent("claude"), agent("codex"), agent("codex")];
  await hooks.get("agent.turn.before")!(
    {},
    { paseo: sdk.api, signal: new AbortController().signal },
  );
  doc = await same();
  assert.deepEqual(
    doc.accounts.map((a: any) => a.running.fg),
    [1, 2],
  );

  // The saved card order applies to both.
  const keys = (await panel()).cards.map((c) => c.orderId!).reverse();
  assert.deepEqual(handlers.get("poolside.order")!({ keys }, {}), {
    saved: true,
  });
  doc = await same();
  assert.deepEqual(
    doc.accounts.map((a: any) => a.name),
    ["Codex", "Claude"],
  );
  assert.doesNotMatch(
    JSON.stringify(doc),
    /example\.invalid|claude:one|codex:two|[a-f0-9]{64}|workspaceId/,
  );

  // Turning it off drops the hooks, the cache and every further call.
  const calls = sdk.state.calls.length;
  settings.get("poolside-activity")!({ enabled: false });
  assert.equal(hooks.size, 0);
  assert.equal((await panel()).activity, undefined);
  assert.equal("activity" in (await web()), false);
  await refreshPanel();
  assert.equal(sdk.state.calls.length, calls);

  // Turning it on again starts from unknown, then lists again.
  settings.get("poolside-activity")!({ enabled: true });
  assert.equal((await web()).activity.sampledAt, null);
  await refreshPanel();
  assert.ok(sdk.state.calls.length > calls);

  disposed = true;
  await dispose();
  assert.equal(hooks.size, 0);
});

test("saved order keeps unsaved cards after the saved ones", () => {
  const cards = [{ orderId: "a" }, { orderId: "b" }, { orderId: "c" }];
  assert.deepEqual(
    inCardOrder(cards, ["c"]).map((c) => c.orderId),
    ["c", "a", "b"],
  );
});

test("client activity catch-up never gates a usage update and coalesces requests", async () => {
  let calls = 0;
  let release!: () => void;
  const kick = activityCatchUp(() => {
    calls++;
    return new Promise<void>((resolve) => { release = resolve; });
  });
  const off = { checked: null, failed: false, storageError: false, cards: [] };
  const on = { ...off, activity: { sampledAt: null, providers: {} } };
  assert.equal(kick(off), undefined);
  await tick();
  assert.equal(calls, 0);
  assert.equal(kick(on), undefined);
  await tick();
  assert.equal(calls, 1);
  kick(on);
  kick(off);
  await tick();
  assert.equal(calls, 1);
  release();
  await tick();
  kick(on);
  await tick();
  assert.equal(calls, 2);
  release();
  await tick();
});
