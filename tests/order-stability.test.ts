import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import type {
  PluginServerContext,
  PluginSettings,
  PluginSettingsState,
} from "@getpaseo/plugin/server";
import type { SettingsDefinition } from "@getpaseo/plugin";
import type { ZodType } from "zod";
import contribute from "../index.server";
import { summary } from "../client/summary";
import { collect, type Store } from "../server/collect";
import { openOrder } from "../server/order";
import { inCardOrder, project } from "../shared/project";
import { buildPublicUsage } from "../shared/public-view";
import { dashboardScript } from "../shared/dashboard-core";
import { FIVE, WEEK, type ViewData } from "../shared/report";
import { WEB_HOST } from "../shared/web";
import { byClass, runScript, type Node as DomNode } from "./frame";

const now = Date.UTC(2036, 11, 29, 8, 13);
const iso = (ms: number) => new Date(ms).toISOString();

function reportEntry(
  sourceId: string,
  id: string,
  options: {
    label?: string;
    status?: string;
    problemKind?: string;
    used5h?: number;
    used1w?: number;
    accountLabel?: string;
    at?: number;
  } = {},
) {
  const status = options.status ?? "available";
  const at = options.at ?? now;
  const available = status === "available";
  return {
    id,
    sourceId,
    sourceLabel:
      options.label ?? sourceId[0].toUpperCase() + sourceId.slice(1),
    ...(options.accountLabel
      ? { account: { label: options.accountLabel } }
      : {}),
    successfulAt: available ? iso(at) : null,
    report: {
      status,
      ...(options.problemKind ? { problem: { kind: options.problemKind } } : {}),
      observedAt: available ? iso(at) : null,
      windows: available
        ? [
            {
              id: sourceId === "antigravity" ? "gemini-5h" : "five_hour",
              label: sourceId === "antigravity" ? "Gemini · 5h" : "Session",
              durationSeconds: FIVE,
              usedPct: options.used5h ?? 20,
              remainingPct: 100 - (options.used5h ?? 20),
              resetsAt: iso(at + 14400000),
            },
            {
              id: sourceId === "antigravity" ? "gemini-weekly" : "weekly",
              label:
                sourceId === "antigravity" ? "Gemini · Weekly" : "Weekly",
              durationSeconds: WEEK,
              usedPct: options.used1w ?? 30,
              remainingPct: 100 - (options.used1w ?? 30),
              resetsAt: iso(at + 400000000),
            },
          ]
        : [],
    },
  };
}

function appNames(view: ViewData, at = now) {
  return project(view, [], at)!.accounts.map((a) => a.name);
}

function webNames(view: ViewData, at = now) {
  return buildPublicUsage(view, "remaining", at).accounts.map((a) => a.name);
}

function sidebarNames(view: ViewData, at = now) {
  return summary(view, at).map((line) => line.name.split(" · ")[0]);
}

function httpGetJson(port: number, path: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: WEB_HOST, port, path, method: "GET" }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on("error", reject);
    req.end();
  });
}

async function reserveFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createNetServer();
    srv.once("error", reject);
    srv.listen(0, WEB_HOST, () => {
      const port = (srv.address() as AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

test("Unavailable provider with changed fallback ID keeps saved order in app, sidebar and web without mixing identity or history", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "poolside-h102-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const history: Store = {};
  const liveRaw = [
    reportEntry("claude", "claude:acct-1111.org-2222", {
      accountLabel: "claude@example.invalid",
      used5h: 10,
      used1w: 20,
    }),
    reportEntry("codex", "codex:acct-3333", {
      accountLabel: "codex@example.invalid",
      used5h: 15,
      used1w: 25,
    }),
    reportEntry("antigravity", "antigravity:" + "a".repeat(64), {
      used5h: 5,
      used1w: 10,
    }),
  ];
  const live = collect(liveRaw, history, now);
  const [claudeKey, codexKey, agyKey] = live.cards.map((c) => c.orderId!);
  const savedHistoryBefore = structuredClone(history);

  const order = openOrder(dir);
  assert.equal(order.save([claudeKey, codexKey, agyKey], live.cards), true);
  order.observe(live.cards);

  const liveView = order.apply(live);
  assert.deepEqual(appNames(liveView), ["Claude", "Codex", "Antigravity"]);
  assert.deepEqual(webNames(liveView), ["Claude", "Codex", "Antigravity"]);
  assert.deepEqual(sidebarNames(liveView), ["Claude", "Codex", "Antigravity"]);

  // Live failure: Paseo's claude-usage-source falls back to route hash when token is expired or profile 401/403.
  const degradedRaw = [
    reportEntry("claude", "claude:" + "f".repeat(64), {
      status: "unavailable",
      problemKind: "expired",
      at: now + 60000,
    }),
    reportEntry("codex", "codex:acct-3333", {
      accountLabel: "codex@example.invalid",
      at: now + 60000,
    }),
    reportEntry("antigravity", "antigravity:" + "a".repeat(64), {
      at: now + 60000,
    }),
  ];
  const degraded = collect(degradedRaw, history, now + 60000);
  const claudeFallbackKey = degraded.cards[0].orderId!;
  assert.notEqual(claudeFallbackKey, claudeKey);

  order.observe(degraded.cards);
  const degradedView = order.apply(degraded);

  // Order stays [Claude, Codex, Antigravity] across all three surfaces!
  assert.deepEqual(appNames(degradedView, now + 60000), [
    "Claude",
    "Codex",
    "Antigravity",
  ]);
  assert.deepEqual(webNames(degradedView, now + 60000), [
    "Claude",
    "Codex",
    "Antigravity",
  ]);
  assert.deepEqual(sidebarNames(degradedView, now + 60000), [
    "Claude",
    "Codex",
    "Antigravity",
  ]);

  // Identity, accountLabel, history and saved preferences stay strictly unmixed.
  const projectedClaude = project(degradedView, [], now + 60000)!.accounts[0];
  assert.equal(projectedClaude.status, "unavailable");
  assert.equal(projectedClaude.orderId, claudeFallbackKey);
  assert.equal(projectedClaude.orderSlot, claudeKey);
  assert.equal(projectedClaude.accountLabel, undefined);
  assert.deepEqual(projectedClaude.windows, []);
  assert.deepEqual(order.get(), [claudeKey, codexKey, agyKey]);
  assert.deepEqual(Object.keys(history), Object.keys(savedHistoryBefore));

  // Public web payload never leaks orderSlot, orderId, or 64-char hashes.
  const pub = buildPublicUsage(degradedView, "remaining", now + 60000);
  assert.equal(pub.accounts[0].status, "unavailable");
  assert.doesNotMatch(JSON.stringify(pub), /orderSlot|orderId|[a-f0-9]{64}/);

  // Auxiliary disk file holds only SHA-256 hashes (no provider or account names).
  const sourcesFile = join(dir, "order-sources-v1.json");
  const sourcesJson = readFileSync(sourcesFile, "utf8");
  assert.doesNotMatch(sourcesJson, /claude|codex|antigravity|example|acct/i);

  // Corrupted auxiliary source file is ignored without breaking card-order.json.
  writeFileSync(sourcesFile, "corrupted-json", "utf8");
  const afterCorrupt = openOrder(dir);
  assert.deepEqual(afterCorrupt.get(), [claudeKey, codexKey, agyKey]);
  afterCorrupt.observe(live.cards);
  afterCorrupt.observe(degraded.cards);
  assert.deepEqual(appNames(afterCorrupt.apply(degraded), now + 120000), [
    "Claude",
    "Codex",
    "Antigravity",
  ]);
  // Re-persist valid sources file before testing restart while degraded.
  writeFileSync(sourcesFile, sourcesJson, "utf8");

  // Stays stable across repeated degraded polls AND full restart while still unavailable.
  order.observe(degraded.cards);
  assert.deepEqual(appNames(order.apply(degraded), now + 120000), [
    "Claude",
    "Codex",
    "Antigravity",
  ]);
  const restarted = openOrder(dir);
  restarted.observe(degraded.cards);
  const restartedView = restarted.apply(degraded);
  assert.deepEqual(appNames(restartedView, now + 120000), [
    "Claude",
    "Codex",
    "Antigravity",
  ]);
  assert.deepEqual(webNames(restartedView, now + 120000), [
    "Claude",
    "Codex",
    "Antigravity",
  ]);

  // Recovery back to the original account ID restores direct matching cleanly.
  const recovered = collect(
    liveRaw.map((e) => ({ ...e, successfulAt: iso(now + 180000) })),
    history,
    now + 180000,
  );
  restarted.observe(recovered.cards);
  const recoveredView = restarted.apply(recovered);
  assert.deepEqual(appNames(recoveredView, now + 180000), [
    "Claude",
    "Codex",
    "Antigravity",
  ]);
  assert.deepEqual(webNames(recoveredView, now + 180000), [
    "Claude",
    "Codex",
    "Antigravity",
  ]);
  assert.equal(
    project(recoveredView, [], now + 180000)!.accounts[0].orderSlot,
    undefined,
  );
});

test("custom reordered cards stay fixed when middle or last card fails with changed ID", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "poolside-custom-order-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const live = collect(
    [
      reportEntry("claude", "claude:acct-1.org-1"),
      reportEntry("codex", "codex:acct-1"),
      reportEntry("antigravity", "antigravity:" + "1".repeat(64)),
    ],
    {},
    now,
  );
  const [claudeKey, codexKey, agyKey] = live.cards.map((c) => c.orderId!);
  const order = openOrder(dir);
  // User explicitly reordered cards to [Codex, Claude, Antigravity].
  assert.equal(order.save([codexKey, claudeKey, agyKey], live.cards), true);
  order.observe(live.cards);

  const degraded = collect(
    [
      reportEntry("claude", "claude:" + "e".repeat(64), {
        status: "unavailable",
        problemKind: "rejected",
      }),
      reportEntry("codex", "codex:acct-1"),
      reportEntry("antigravity", "antigravity:" + "1".repeat(64)),
    ],
    {},
    now + 60000,
  );
  order.observe(degraded.cards);
  const view = order.apply(degraded);
  assert.deepEqual(appNames(view), ["Codex", "Claude", "Antigravity"]);
  assert.deepEqual(webNames(view), ["Codex", "Claude", "Antigravity"]);
});

test("multiple accounts: single failure stays in place, ambiguous multi-failure never guesses, and missing-then-degraded recovers slot", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "poolside-multi-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const live = collect(
    [
      reportEntry("claude", "claude:c1"),
      reportEntry("codex", "codex:a", { used5h: 10 }),
      reportEntry("codex", "codex:b", { used5h: 40 }),
      reportEntry("antigravity", "antigravity:" + "2".repeat(64)),
    ],
    {},
    now,
  );
  const [claudeKey, codexAKey, codexBKey, agyKey] = live.cards.map(
    (c) => c.orderId!,
  );
  const order = openOrder(dir);
  // Custom order: [Codex #2 (b), Claude, Codex #1 (a), Antigravity]
  assert.equal(
    order.save([codexBKey, claudeKey, codexAKey, agyKey], live.cards),
    true,
  );
  order.observe(live.cards);
  assert.deepEqual(appNames(order.apply(live)), [
    "Codex #2",
    "Claude",
    "Codex #1",
    "Antigravity",
  ]);

  // 1) Only codex:a fails with a fallback ID that sorts AFTER codex:b ("codex:zzz").
  const oneFailed = collect(
    [
      reportEntry("claude", "claude:c1"),
      reportEntry("codex", "codex:zzz-fallback", { status: "unavailable" }),
      reportEntry("codex", "codex:b", { used5h: 40 }),
      reportEntry("antigravity", "antigravity:" + "2".repeat(64)),
    ],
    {},
    now + 60000,
  );
  order.observe(oneFailed.cards);
  const oneFailedView = order.apply(oneFailed);
  // Both card order AND #1/#2 numbering stay identical on app and web!
  assert.deepEqual(appNames(oneFailedView), [
    "Codex #2",
    "Claude",
    "Codex #1",
    "Antigravity",
  ]);
  assert.deepEqual(webNames(oneFailedView), [
    "Codex #2",
    "Claude",
    "Codex #1",
    "Antigravity",
  ]);

  // 2) Both Codex accounts fail with changed IDs -> ambiguous -> do NOT guess slots.
  const bothFailed = collect(
    [
      reportEntry("claude", "claude:c1"),
      reportEntry("codex", "codex:fb-1", { status: "unavailable" }),
      reportEntry("codex", "codex:fb-2", { status: "unavailable" }),
      reportEntry("antigravity", "antigravity:" + "2".repeat(64)),
    ],
    {},
    now + 120000,
  );
  order.observe(bothFailed.cards);
  const bothFailedView = order.apply(bothFailed);
  assert.deepEqual(
    bothFailedView.cards
      .filter((c) => c.source === "codex")
      .map((c) => c.orderSlot),
    [undefined, undefined],
  );
  assert.deepEqual(appNames(bothFailedView), [
    "Claude",
    "Antigravity",
    "Codex #1",
    "Codex #2",
  ]);
  assert.deepEqual(webNames(bothFailedView), [
    "Claude",
    "Antigravity",
    "Codex #1",
    "Codex #2",
  ]);

  // 3) One Codex missing + one Codex failed with changed ID while both were active -> ambiguous!
  const missingAndFailed = collect(
    [
      reportEntry("claude", "claude:c1"),
      reportEntry("codex", "codex:fb-only", { status: "unavailable" }),
      reportEntry("antigravity", "antigravity:" + "2".repeat(64)),
    ],
    {},
    now + 180000,
  );
  order.observe(missingAndFailed.cards);
  const missingAndFailedView = order.apply(missingAndFailed);
  assert.equal(
    missingAndFailedView.cards.find((c) => c.source === "codex")?.orderSlot,
    undefined,
  );

  // 4) Recover to only codex:b present (codex:a temporarily missing), then codex:a returns unavailable with changed ID.
  const codexAMissing = collect(
    [
      reportEntry("claude", "claude:c1"),
      reportEntry("codex", "codex:b"),
      reportEntry("antigravity", "antigravity:" + "2".repeat(64)),
    ],
    {},
    now + 240000,
  );
  order.observe(codexAMissing.cards);
  assert.deepEqual(appNames(order.apply(codexAMissing)), [
    "Codex",
    "Claude",
    "Antigravity",
  ]);
  const codexAReturnsDegraded = collect(
    [
      reportEntry("claude", "claude:c1"),
      reportEntry("codex", "codex:b"),
      reportEntry("codex", "codex:fb-a", { status: "unavailable" }),
      reportEntry("antigravity", "antigravity:" + "2".repeat(64)),
    ],
    {},
    now + 300000,
  );
  order.observe(codexAReturnsDegraded.cards);
  const returnedView = order.apply(codexAReturnsDegraded);
  assert.deepEqual(
    project(returnedView)!.accounts.map((a) => `${a.source}:${a.status}`),
    [
      "codex:available",
      "claude:available",
      "codex:unavailable",
      "antigravity:available",
    ],
  );
  assert.deepEqual(
    buildPublicUsage(returnedView, "remaining", now + 300000).accounts.map(
      (a) => `${a.source}:${a.status}`,
    ),
    [
      "codex:available",
      "claude:available",
      "codex:unavailable",
      "antigravity:available",
    ],
  );
});

test("counterexample: union of last-clean absent and saved absent prevents guessing when both same-source saved accounts are absent", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "poolside-union-ambig-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const bothLive = collect(
    [
      reportEntry("codex", "codex:a", { used5h: 10 }),
      reportEntry("codex", "codex:b", { used5h: 40 }),
    ],
    {},
    now,
  );
  const [aKey, bKey] = bothLive.cards.map((c) => c.orderId!);
  const order = openOrder(dir);
  assert.equal(order.save([aKey, bKey], bothLive.cards), true);

  // 1) Observe both a and b.
  order.observe(bothLive.cards);
  // 2) Observe only b (a absent -> lastCleanBySource shrinks to [b]).
  const onlyB = collect(
    [reportEntry("codex", "codex:b", { used5h: 40 })],
    {},
    now + 60000,
  );
  order.observe(onlyB.cards);
  // 3) Observe only unavailable fallback f (BOTH saved a and b are now absent!).
  const onlyFallback = collect(
    [reportEntry("codex", "codex:fallback-f", { status: "unavailable" })],
    {},
    now + 120000,
  );
  order.observe(onlyFallback.cards);
  const applied = order.apply(onlyFallback);
  // Must NOT guess bKey (nor aKey): both saved codex accounts are absent!
  assert.equal(applied.cards[0].orderSlot, undefined);

  // Dragging while fallback f is ambiguous with absent saved [a, b] must NOT persist f.
  const withClaude = collect(
    [
      reportEntry("claude", "claude:c1"),
      reportEntry("codex", "codex:fallback-f", { status: "unavailable" }),
    ],
    {},
    now + 120000,
  );
  const claudeKey = withClaude.cards[0].orderId!;
  const fallbackKey = withClaude.cards[1].orderId!;
  assert.equal(order.save([fallbackKey, claudeKey], withClaude.cards), false);
  assert.deepEqual(order.get(), [aKey, bKey]);

  // 4) When known b IS present alongside fallback f, only a is absent -> unambiguous alias to a!
  const bAndFallback = collect(
    [
      reportEntry("codex", "codex:b", { used5h: 40 }),
      reportEntry("codex", "codex:fallback-f", { status: "unavailable" }),
    ],
    {},
    now + 180000,
  );
  order.observe(bAndFallback.cards);
  const resolved = order.apply(bAndFallback);
  const fbCard = resolved.cards.find((c) => c.status === "unavailable")!;
  assert.equal(fbCard.orderSlot, aKey);
  assert.deepEqual(
    project(resolved)!.accounts.map((a) => `${a.source}:${a.status}`),
    ["codex:unavailable", "codex:available"],
  );
  assert.deepEqual(
    buildPublicUsage(resolved, "remaining", now + 180000).accounts.map(
      (a) => `${a.source}:${a.status}`,
    ),
    ["codex:unavailable", "codex:available"],
  );
});

test("cold-start with unknown legacy saved keys refuses to persist unaliased fallback on drag and recovers cleanly", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "poolside-cold-start-drag-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const live = collect(
    [
      reportEntry("claude", "claude:legacy-acct.legacy-org"),
      reportEntry("codex", "codex:legacy-acct"),
      reportEntry("antigravity", "antigravity:" + "5".repeat(64)),
    ],
    {},
    now,
  );
  const [claudeKey, codexKey, agyKey] = live.cards.map((c) => c.orderId!);
  // Simulate pre-existing card-order.json written by 4387dbd (no order-sources-v1.json yet).
  writeFileSync(
    join(dir, "card-order.json"),
    JSON.stringify([claudeKey, codexKey, agyKey]),
    "utf8",
  );

  // Cold start while Claude is already unavailable with fallback ID.
  const order = openOrder(dir);
  const degraded = collect(
    [
      reportEntry("claude", "claude:" + "e".repeat(64), {
        status: "unavailable",
        problemKind: "expired",
      }),
      reportEntry("codex", "codex:legacy-acct"),
      reportEntry("antigravity", "antigravity:" + "5".repeat(64)),
    ],
    {},
    now + 60000,
  );
  const claudeFallbackKey = degraded.cards[0].orderId!;
  order.observe(degraded.cards);

  // Unknown saved key claudeKey has no known source yet -> no guessing alias.
  assert.equal(order.apply(degraded).cards[0].orderSlot, undefined);

  // First-ever drag after cold-start must NOT silently persist claudeFallbackKey as a 4th durable key.
  assert.equal(
    order.save([agyKey, codexKey, claudeFallbackKey], degraded.cards),
    false,
  );
  assert.equal(
    order.save([claudeFallbackKey, agyKey, codexKey], degraded.cards),
    false,
  );
  assert.deepEqual(order.get(), [claudeKey, codexKey, agyKey]);
  assert.deepEqual(
    JSON.parse(readFileSync(join(dir, "card-order.json"), "utf8")),
    [claudeKey, codexKey, agyKey],
  );

  // Recovery: Claude returns with real claudeKey -> original saved order preserved with zero pollution.
  order.observe(live.cards);
  const recoveredView = order.apply(live);
  assert.deepEqual(appNames(recoveredView), ["Claude", "Codex", "Antigravity"]);
  assert.deepEqual(webNames(recoveredView), ["Claude", "Codex", "Antigravity"]);

  // Now that claudeKey's source has been learned, a subsequent outage aliases unambiguously
  // and dragging saves the canonical claudeKey cleanly.
  order.observe(degraded.cards);
  assert.equal(order.apply(degraded).cards[0].orderSlot, claudeKey);
  assert.equal(
    order.save([agyKey, codexKey, claudeFallbackKey], degraded.cards),
    true,
  );
  assert.deepEqual(order.get(), [agyKey, codexKey, claudeKey]);
  order.observe(live.cards);
  assert.deepEqual(appNames(order.apply(live)), [
    "Antigravity",
    "Codex",
    "Claude",
  ]);
});

test("dragging cards while a provider is unavailable with a changed ID saves its canonical key and stays stable through recovery", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "poolside-drag-unavail-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const live = collect(
    [
      reportEntry("claude", "claude:real-id"),
      reportEntry("codex", "codex:real-id"),
      reportEntry("antigravity", "antigravity:" + "3".repeat(64)),
    ],
    {},
    now,
  );
  const [claudeKey, codexKey, agyKey] = live.cards.map((c) => c.orderId!);
  const order = openOrder(dir);
  assert.equal(order.save([claudeKey, codexKey, agyKey], live.cards), true);
  order.observe(live.cards);

  const degraded = collect(
    [
      reportEntry("claude", "claude:fallback-id", { status: "unavailable" }),
      reportEntry("codex", "codex:real-id"),
      reportEntry("antigravity", "antigravity:" + "3".repeat(64)),
    ],
    {},
    now + 60000,
  );
  const claudeFallbackKey = degraded.cards[0].orderId!;
  order.observe(degraded.cards);

  // Optimistic client drag update (panel.tsx sets snapshot.order to UI orderIds) resolves without flicker.
  const optimistic = {
    ...order.apply(degraded),
    order: [codexKey, agyKey, claudeFallbackKey],
  };
  assert.deepEqual(appNames(optimistic), ["Codex", "Antigravity", "Claude"]);

  // Server save translates claudeFallbackKey -> claudeKey in card-order.json!
  assert.equal(
    order.save([codexKey, agyKey, claudeFallbackKey], degraded.cards),
    true,
  );
  assert.deepEqual(order.get(), [codexKey, agyKey, claudeKey]);
  assert.deepEqual(appNames(order.apply(degraded)), [
    "Codex",
    "Antigravity",
    "Claude",
  ]);
  assert.deepEqual(webNames(order.apply(degraded)), [
    "Codex",
    "Antigravity",
    "Claude",
  ]);

  // After Claude recovers, it stays at the bottom where the user dragged it.
  order.observe(live.cards);
  assert.deepEqual(appNames(order.apply(live)), [
    "Codex",
    "Antigravity",
    "Claude",
  ]);
  assert.deepEqual(webNames(order.apply(live)), [
    "Codex",
    "Antigravity",
    "Claude",
  ]);
});

test("default order, first drag while unavailable, future new accounts, account switch and unrelated sources stay clean", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "poolside-default-new-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const order = openOrder(dir);
  assert.deepEqual(order.get(), []);

  // Default order with two Codex accounts: codex:a fails with codex:zzz -> keeps codex:a first.
  const liveDefault = collect(
    [
      reportEntry("claude", "claude:c1"),
      reportEntry("codex", "codex:a", { used5h: 10 }),
      reportEntry("codex", "codex:b", { used5h: 40 }),
    ],
    {},
    now,
  );
  const [claudeKey, codexAKey, codexBKey] = liveDefault.cards.map(
    (c) => c.orderId!,
  );
  order.observe(liveDefault.cards);
  // No card-order.json or auxiliary source file written when user has never saved an order.
  assert.equal(existsSync(join(dir, "card-order.json")), false);
  assert.equal(existsSync(join(dir, "order-sources-v1.json")), false);

  const degradedDefault = collect(
    [
      reportEntry("claude", "claude:c1"),
      reportEntry("codex", "codex:zzz-fallback", { status: "unavailable" }),
      reportEntry("codex", "codex:b", { used5h: 40 }),
    ],
    {},
    now + 60000,
  );
  const codexAFallbackKey = degradedDefault.cards.find(
    (c) => c.status === "unavailable",
  )!.orderId!;
  order.observe(degradedDefault.cards);
  const defaultView = order.apply(degradedDefault);
  assert.deepEqual(
    project(defaultView)!.accounts.map((a) => `${a.source}:${a.status}`),
    ["claude:available", "codex:unavailable", "codex:available"],
  );
  assert.deepEqual(
    buildPublicUsage(defaultView, "remaining", now + 60000).accounts.map(
      (a) => `${a.source}:${a.status}`,
    ),
    ["claude:available", "codex:unavailable", "codex:available"],
  );

  // First-ever drag while codex:a is unavailable saves canonical codexAKey!
  assert.equal(
    order.save([codexAFallbackKey, claudeKey, codexBKey], degradedDefault.cards),
    true,
  );
  assert.deepEqual(order.get(), [codexAKey, claudeKey, codexBKey]);

  // Adding a future brand-new account (available OR unavailable) while existing accounts are present appends at the end.
  const withNewAccount = collect(
    [
      reportEntry("claude", "claude:c1"),
      reportEntry("claude", "claude:c2-new", { status: "unavailable" }),
      reportEntry("codex", "codex:a"),
      reportEntry("codex", "codex:b"),
      reportEntry("antigravity", "antigravity:" + "9".repeat(64)),
    ],
    {},
    now + 120000,
  );
  order.observe(withNewAccount.cards);
  assert.deepEqual(
    project(order.apply(withNewAccount))!.accounts.map(
      (a) => `${a.source}:${a.status}`,
    ),
    [
      "codex:available",
      "claude:available",
      "codex:available",
      "claude:unavailable",
      "antigravity:available",
    ],
  );

  // Unrelated provider (antigravity unavailable) must NEVER steal an absent claude slot.
  const claudeMissingAgyUnavail = collect(
    [
      reportEntry("codex", "codex:a"),
      reportEntry("codex", "codex:b"),
      reportEntry("antigravity", "antigravity:unavail", {
        status: "unavailable",
      }),
    ],
    {},
    now + 180000,
  );
  order.observe(claudeMissingAgyUnavail.cards);
  assert.deepEqual(appNames(order.apply(claudeMissingAgyUnavail)), [
    "Codex #1",
    "Codex #2",
    "Antigravity",
  ]);

  // Switching to a different AVAILABLE Claude account never steals old claude:c1's slot,
  // and if the new Claude account later fails with a fallback ID, it does not jump into c1's slot.
  const switched = collect(
    [
      reportEntry("claude", "claude:c-other-account"),
      reportEntry("codex", "codex:a"),
      reportEntry("codex", "codex:b"),
    ],
    {},
    now + 240000,
  );
  order.observe(switched.cards);
  assert.deepEqual(appNames(order.apply(switched)), [
    "Codex #1",
    "Codex #2",
    "Claude",
  ]);
  const switchedFailed = collect(
    [
      reportEntry("claude", "claude:other-fallback", { status: "unavailable" }),
      reportEntry("codex", "codex:a"),
      reportEntry("codex", "codex:b"),
    ],
    {},
    now + 300000,
  );
  order.observe(switchedFailed.cards);
  assert.deepEqual(appNames(order.apply(switchedFailed)), [
    "Codex #1",
    "Codex #2",
    "Claude",
  ]);
});

test("malformed entries with valid sourceId (with or without id) preserve card order without polluting history", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "poolside-malformed-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const history: Store = {};
  const live = collect(
    [
      reportEntry("claude", "claude:acct-1"),
      reportEntry("codex", "codex:acct-1"),
      reportEntry("antigravity", "antigravity:" + "4".repeat(64)),
    ],
    history,
    now,
  );
  const [claudeKey, codexKey, agyKey] = live.cards.map((c) => c.orderId!);
  const order = openOrder(dir);
  assert.equal(order.save([codexKey, claudeKey, agyKey], live.cards), true);
  order.observe(live.cards);

  // Malformed report body (usedPct: 101 fails windowSchema) WITH valid sourceId + id keeps orderId & position.
  const badReport = {
    id: "claude:acct-1",
    sourceId: "claude",
    sourceLabel: "Claude",
    report: {
      status: "available",
      windows: [{ id: "f", durationSeconds: FIVE, usedPct: 101 }],
    },
  };
  const badHistory: Store = {};
  const withBadReport = collect(
    [
      badReport,
      reportEntry("codex", "codex:acct-1"),
      reportEntry("antigravity", "antigravity:" + "4".repeat(64)),
    ],
    badHistory,
    now + 60000,
  );
  assert.equal(withBadReport.cards[0].source, "claude");
  assert.equal(withBadReport.cards[0].orderId, claudeKey);
  assert.equal(withBadReport.cards[0].status, "unavailable");
  assert.deepEqual(withBadReport.cards[0].meters, []);
  // Only codex and antigravity trained badHistory, never the malformed claude entry.
  assert.equal(Object.keys(badHistory).length, 2);
  order.observe(withBadReport.cards);
  assert.deepEqual(appNames(order.apply(withBadReport)), [
    "Codex",
    "Claude",
    "Antigravity",
  ]);
  assert.deepEqual(webNames(order.apply(withBadReport)), [
    "Codex",
    "Claude",
    "Antigravity",
  ]);

  // Malformed entry WITH sourceId but WITHOUT id still keeps Claude's saved slot via orderSlot!
  const missingIdEntry = {
    sourceId: "claude",
    sourceLabel: "Claude",
    report: { status: "unavailable" },
  };
  const withMissingId = collect(
    [
      missingIdEntry,
      reportEntry("codex", "codex:acct-1"),
      reportEntry("antigravity", "antigravity:" + "4".repeat(64)),
      { garbage: true },
    ],
    {},
    now + 120000,
  );
  assert.equal(withMissingId.cards[0].source, "claude");
  assert.equal(withMissingId.cards[0].orderId, undefined);
  assert.equal(withMissingId.cards[3].title, "Unknown source");
  order.observe(withMissingId.cards);
  const missingIdView = order.apply(withMissingId);
  assert.deepEqual(appNames(missingIdView), [
    "Codex",
    "Claude",
    "Antigravity",
    "Unknown source",
  ]);
  assert.deepEqual(webNames(missingIdView), [
    "Codex",
    "Claude",
    "Antigravity",
    "Source",
  ]);

  // Duplicate id between full and malformed entries still throws.
  assert.throws(
    () => collect([reportEntry("claude", "claude:dup"), { ...badReport, id: "claude:dup" }], {}, now),
    /Duplicate report/,
  );

  // Direct inCardOrder helper honors orderId before orderSlot.
  assert.deepEqual(
    inCardOrder(
      [
        { orderId: "fb", orderSlot: "slot0", name: "A" },
        { orderId: "slot1", name: "B" },
      ],
      ["slot0", "slot1"],
    ).map((x) => x.name),
    ["A", "B"],
  );
  assert.deepEqual(
    inCardOrder(
      [
        { orderId: "fb", orderSlot: "slot0", name: "A" },
        { orderId: "slot1", name: "B" },
      ],
      ["slot1", "fb"],
    ).map((x) => x.name),
    ["B", "A"],
  );
});

test("product entrypoint: app RPC, sidebar summary and loopback web server stay in order parity through failure, drag, restart and recovery", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "poolside-e2e-order-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const payloadFile = join(dir, "usage-payload.json");
  const fakeCli = join(dir, "fake-paseo");
  writeFileSync(
    fakeCli,
    `#!/bin/sh
cat "${payloadFile}"
`,
    "utf8",
  );
  chmodSync(fakeCli, 0o755);

  const prevHome = process.env.PASEO_HOME;
  const prevCli = process.env.PASEO_CLI;
  process.env.PASEO_HOME = dir;
  process.env.PASEO_CLI = fakeCli;
  t.after(() => {
    if (prevHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = prevHome;
    if (prevCli === undefined) delete process.env.PASEO_CLI;
    else process.env.PASEO_CLI = prevCli;
  });

  const livePayload = [
    reportEntry("claude", "claude:acct-live.org-live", {
      accountLabel: "user@example.invalid",
    }),
    reportEntry("codex", "codex:acct-live"),
    reportEntry("antigravity", "antigravity:" + "7".repeat(64)),
  ];
  const degradedPayload = [
    reportEntry("claude", "claude:" + "d".repeat(64), {
      status: "unavailable",
      problemKind: "expired",
    }),
    reportEntry("codex", "codex:acct-live"),
    reportEntry("antigravity", "antigravity:" + "7".repeat(64)),
  ];
  writeFileSync(payloadFile, JSON.stringify(livePayload), "utf8");

  const webPort = await reserveFreePort();

  async function bootHost() {
    type SettingStore = {
      state: PluginSettingsState<ZodType>;
      listeners: Set<(state: PluginSettingsState<ZodType>) => void>;
      set: (values: unknown) => void;
    };
    const settingsMap = new Map<string, SettingStore>();
    const handlers = new Map<string, (input: unknown, ctx: unknown) => unknown>();
    const mockServer = {
      registerSettings<Schema extends ZodType>(
        def: SettingsDefinition<Schema>,
      ): PluginSettings<Schema> {
        const initial =
          def.id === "poolside-web"
            ? { enabled: true, port: webPort, allowEmbed: false }
            : {};
        const store: SettingStore = {
          state: {
            status: "ready",
            revision: "1",
            values: def.schema.parse(initial),
          },
          listeners: new Set(),
          set(nextValues: unknown) {
            store.state = {
              status: "ready",
              revision: String(Number(store.state.revision) + 1),
              values: def.schema.parse(nextValues),
            };
            for (const listener of store.listeners) listener(store.state);
          },
        };
        settingsMap.set(def.id, store);
        return {
          read: async () => store.state,
          subscribe: (fn: (state: PluginSettingsState<ZodType>) => void) => {
            store.listeners.add(fn);
            return () => store.listeners.delete(fn);
          },
        } as unknown as PluginSettings<Schema>;
      },
      handle(
        def: { name: string },
        fn: (input: unknown, ctx: unknown) => unknown,
      ) {
        handlers.set(def.name, fn);
      },
      addHook() {
        return () => {};
      },
    } as unknown as PluginServerContext;

    const dispose = contribute(mockServer);
    const readPanel = () =>
      handlers.get("poolside.view")!({ detail: true }, {}) as ViewData;
    const readSidebar = () =>
      handlers.get("poolside.view")!({ detail: false }, {}) as ViewData;
    const saveOrderRpc = (keys: string[]) =>
      handlers.get("poolside.order")!({ keys }, {}) as { saved: boolean };
    const refreshAllRpc = () =>
      handlers.get("poolside.refresh")!({ target: "all" }, {}) as Promise<{
        ok: boolean;
      }>;
    const webReady = () =>
      handlers.get("poolside.web-status")!({ retry: false }, {}) as Promise<{
        listening: boolean;
      }>;

    // Wait for initial poll and web server startup.
    for (let i = 0; i < 100 && readPanel().checked === null; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal((await webReady()).listening, true);
    return {
      dispose,
      readPanel,
      readSidebar,
      saveOrderRpc,
      refreshAllRpc,
    };
  }

  let host = await bootHost();
  try {
    const initial = host.readPanel();
    const [claudeKey, codexKey, agyKey] = initial.cards.map((c) => c.orderId!);
    // Save explicit order [Claude, Codex, Antigravity].
    assert.deepEqual(host.saveOrderRpc([claudeKey, codexKey, agyKey]), {
      saved: true,
    });

    const assertAllSurfaces = async (expected: string[]) => {
      const panel = host.readPanel();
      const side = host.readSidebar();
      const webDoc = (await httpGetJson(webPort, "/usage.json")) as {
        accounts: { name: string }[];
      };
      assert.deepEqual(appNames(panel, panel.checked!), expected);
      assert.deepEqual(sidebarNames(side, side.checked!), expected);
      assert.deepEqual(
        webDoc.accounts.map((a) => a.name),
        expected,
      );
      assert.doesNotMatch(
        JSON.stringify(webDoc),
        /orderSlot|orderId|[a-f0-9]{64}|example\.invalid/,
      );
    };

    await assertAllSurfaces(["Claude", "Codex", "Antigravity"]);

    // 1) Claude fails with changed route-hash ID -> order stays [Claude, Codex, Antigravity] everywhere,
    // including rendered Korean app HtmlFrame and web DOM.
    writeFileSync(payloadFile, JSON.stringify(degradedPayload), "utf8");
    assert.deepEqual(await host.refreshAllRpc(), { ok: true });
    await assertAllSurfaces(["Claude", "Codex", "Antigravity"]);

    const degradedPanelSnapshot = host.readPanel();
    const frameUi = runScript("ko-KR", degradedPanelSnapshot.checked!);
    frameUi.send({
      type: "poolside",
      doc: project(degradedPanelSnapshot, [], degradedPanelSnapshot.checked!),
      displayAs: "remaining",
    });
    assert.deepEqual(
      byClass(frameUi.app, "name").map((n) => n.textContent),
      ["Claude", "Codex", "Antigravity"],
    );
    assert.match(
      byClass(frameUi.app, "note")[0]?.textContent ?? "",
      /사용량을 가져오지 못함/,
    );
    const webPayload = await httpGetJson(webPort, "/usage.json");
    const webApp: DomNode = (() => {
      const mk = (tag: string): DomNode => {
        const node: DomNode = {
          tag,
          className: "",
          textContent: "",
          style: {},
          attrs: {},
          children: [],
          dataset: {},
          get childElementCount() {
            return this.children.length;
          },
          append(...nodes) {
            this.children.push(...nodes);
          },
          setAttribute(k, v) {
            this.attrs[k] = v;
          },
          getAttribute(k) {
            return this.attrs[k];
          },
          replaceChildren() {
            this.children = [];
          },
          classList: {
            add(...cs) {
              node.className = [node.className, ...cs]
                .filter(Boolean)
                .join(" ");
            },
          },
        };
        return node;
      };
      const app = mk("main");
      const meta = mk("div");
      class FixedDate extends Date {
        static now() {
          return degradedPanelSnapshot.checked!;
        }
      }
      runInNewContext(dashboardScript("web"), {
        navigator: { language: "ko-KR" },
        document: {
          hidden: false,
          documentElement: { lang: "", style: { setProperty() {} } },
          createElement: mk,
          getElementById: (id: string) => (id === "app" ? app : meta),
          querySelector: () => null,
          querySelectorAll: () => [],
          addEventListener() {},
        },
        window: { addEventListener() {} },
        fetch: async () => ({ ok: true, json: async () => webPayload }),
        setTimeout: () => 1,
        clearTimeout() {},
        encodeURIComponent,
        Date: FixedDate,
      });
      return app;
    })();
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(
      byClass(webApp, "name").map((n) => n.textContent),
      ["Claude", "Codex", "Antigravity"],
    );
    assert.match(
      byClass(webApp, "note")[0]?.textContent ?? "",
      /사용량을 가져오지 못함/,
    );

    // 2) Drag Antigravity above Codex while Claude is unavailable -> [Claude, Antigravity, Codex].
    const degradedPanel = host.readPanel();
    const claudeFallbackKey = degradedPanel.cards.find(
      (c) => c.source === "claude",
    )!.orderId!;
    assert.notEqual(claudeFallbackKey, claudeKey);
    assert.deepEqual(
      host.saveOrderRpc([claudeFallbackKey, agyKey, codexKey]),
      { saved: true },
    );
    await assertAllSurfaces(["Claude", "Antigravity", "Codex"]);

    // 3) Restart plugin host while Claude is STILL unavailable -> [Claude, Antigravity, Codex] survives restart!
    await host.dispose();
    host = await bootHost();
    await assertAllSurfaces(["Claude", "Antigravity", "Codex"]);

    // 4) Claude recovers back to real ID -> stays [Claude, Antigravity, Codex] everywhere!
    writeFileSync(payloadFile, JSON.stringify(livePayload), "utf8");
    assert.deepEqual(await host.refreshAllRpc(), { ok: true });
    await assertAllSurfaces(["Claude", "Antigravity", "Codex"]);
  } finally {
    await host.dispose();
  }
});
