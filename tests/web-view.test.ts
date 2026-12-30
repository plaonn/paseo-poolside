import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { URL } from "node:url";
import type {
  PluginServerContext,
  PluginSettings,
  PluginSettingsState,
} from "@getpaseo/plugin/server";
import type { SettingsDefinition } from "@getpaseo/plugin";
import type { ZodType } from "zod";
import contribute from "../index.server";
import { collect, type Store } from "../server/collect";
import { sampler } from "../server/sampler";
import {
  ASSET_CSP,
  HTML_CSP,
  createWebController,
  startWebServer,
} from "../server/web";
import { project } from "../shared/project";
import { buildPublicUsage } from "../shared/public-view";
import { POOLSIDE_LOGO_SVG, POOLSIDE_LOGO_URI } from "../shared/brand";
import { FAVICON_ICO, ICON_192, ICON_512 } from "../shared/web-icons";
import { findSvgIconProblem } from "@getpaseo/plugin";
import { FIVE, FRESH, WEEK, type ViewData } from "../shared/report";
import {
  DEFAULT_WEB_PORT,
  WEB_HOST,
  parseWebPort,
  readWebStatus,
  webPortSchema,
  webSettings,
} from "../shared/web";

const now = Date.UTC(2035, 1, 1);
const iso = (ms: number) => new Date(ms).toISOString();

function httpFetch(
  port: number,
  path: string,
  method = "GET",
): Promise<{
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: WEB_HOST, port, path, method },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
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

test("webSettings defaults to disabled on an unprivileged port and validates port input strictly", () => {
  assert.equal(webSettings.scope, "host");
  assert.deepEqual(webSettings.schema.parse({}), {
    enabled: false,
    port: DEFAULT_WEB_PORT,
    allowEmbed: false,
  });
  assert.deepEqual(
    webSettings.schema.parse({
      enabled: true,
      port: 8123,
      host: "0.0.0.0",
    }),
    { enabled: true, port: 8123, allowEmbed: false },
  );
  for (const bad of [0, -1, 80, 443, 1023, 65536, 4787.5, "4787"]) {
    assert.equal(webPortSchema.safeParse(bad).success, false, String(bad));
  }
  assert.equal(parseWebPort("1024"), 1024);
  assert.equal(parseWebPort(" 65535 "), 65535);
  for (const bad of ["", "0", "80", "1023", "04787", "65536", "4787a", "47.87"]) {
    assert.equal(parseWebPort(bad), null, bad);
  }
});

test("public /usage.json strict allowlist strips PII, IDs, hashes, plans, details, balances, icons, custom labels and raw errors", async (t) => {
  const history: Store = {};
  const fiveReset = now + 9000000;
  const weekReset = now + 3 * 86400000;
  const toxicRaw = [
    {
      id: "claude:acct-secret-9999",
      sourceId: "claude",
      sourceLabel: "Claude (alice@corp.invalid /Users/alice/private)",
      icon: "<svg><title>SecretClaudeIcon</title><path d='M0 0'/></svg>",
      account: {
        label: "alice.private@corp.invalid",
        input: { token: "sk-ant-secret1234567890" },
      },
      successfulAt: iso(now),
      report: {
        status: "available",
        planLabel: "Enterprise - Acme Corp Seat #42",
        observedAt: iso(now),
        windows: [
          {
            id: "five-secret-win",
            label: "alice@corp.invalid https://evil.example <img src=x>",
            durationSeconds: FIVE,
            usedPct: 40,
            remainingPct: 60,
            tone: "warning",
            resetsAt: iso(fiveReset),
          },
          {
            id: "week-secret-win",
            label: "Corp Weekly /Users/alice/quota",
            durationSeconds: WEEK,
            usedPct: 36,
            remainingPct: 64,
            resetsAt: iso(weekReset),
          },
        ],
        balances: [
          {
            id: "bal-secret-id",
            label: "Acme Billing USD",
            remaining: 12.34,
            used: 7.66,
            limit: 20,
            unit: "usd",
            resetsAt: iso(weekReset),
          },
        ],
        details: [
          { label: "Email", value: "alice.private@corp.invalid" },
          { label: "Workspace", value: "/Users/alice/secret-workspace" },
          { label: "Extra usage", value: "Acme Private Tier" },
        ],
      },
    },
    {
      id: "codex:secret-a",
      sourceId: "codex",
      sourceLabel: "Codex Personal",
      account: { label: "bob@example.invalid" },
      successfulAt: iso(now),
      report: {
        status: "error",
        problem: { kind: "missing_credentials" },
      },
      lastSuccessful: {
        fetchedAt: iso(now - 60000),
        report: {
          status: "available",
          observedAt: iso(now - 60000),
          windows: [
            {
              id: "c5",
              label: "Secret 5h",
              durationSeconds: FIVE,
              remainingPct: 80,
              resetsAt: iso(fiveReset),
            },
          ],
        },
      },
    },
    {
      id: "codex:secret-b",
      sourceId: "codex",
      sourceLabel: "Codex Team",
      refreshDeferred: { reason: "rate_limit_internal" },
      successfulAt: iso(now),
      report: {
        status: "available",
        observedAt: iso(now),
        windows: [
          {
            id: "c5b",
            label: "Team 5h",
            durationSeconds: FIVE,
            remainingPct: 50,
            resetsAt: iso(fiveReset),
          },
        ],
      },
    },
    {
      id: "agy:secret-1",
      sourceId: "antigravity",
      sourceLabel: "AGY Private",
      successfulAt: iso(now),
      report: {
        status: "available",
        observedAt: iso(now),
        windows: [
          {
            id: "gemini-5h",
            label: "Private Gemini 5h",
            durationSeconds: FIVE,
            usedPct: 20,
            resetsAt: iso(fiveReset),
          },
          {
            id: "gemini-weekly",
            label: "Private Gemini Week",
            durationSeconds: WEEK,
            usedPct: 10,
            resetsAt: iso(weekReset),
          },
          {
            id: "secretteam-5h",
            label: "SecretTeam 5h",
            durationSeconds: FIVE,
            usedPct: 50,
            resetsAt: iso(fiveReset),
          },
          {
            id: "secretteam-weekly",
            label: "SecretTeam Weekly",
            durationSeconds: WEEK,
            usedPct: 25,
            resetsAt: iso(weekReset),
          },
        ],
      },
    },
    {
      id: "corp-internal:secret-x",
      sourceId: "corp-internal-llm",
      sourceLabel: "Internal LLM /opt/corp/keys",
      account: { label: "ceo@corp.invalid" },
      successfulAt: iso(now),
      report: {
        status: "available",
        observedAt: iso(now),
        windows: [
          {
            id: "custom-win",
            label: "Corp Quota",
            durationSeconds: 86400,
            remainingPct: 75,
            resetsAt: iso(now + 43200000),
          },
        ],
      },
    },
  ];

  // Seed ruler history with two readings for Claude so a measured ruler is emitted.
  const earlier = [
    {
      ...toxicRaw[0],
      successfulAt: iso(now - 60000),
      report: {
        ...toxicRaw[0].report,
        observedAt: iso(now - 60000),
        windows: [
          {
            id: "five-secret-win",
            label: "alice@corp.invalid https://evil.example <img src=x>",
            durationSeconds: FIVE,
            usedPct: 0,
            remainingPct: 100,
            resetsAt: iso(fiveReset),
          },
          {
            id: "week-secret-win",
            label: "Corp Weekly /Users/alice/quota",
            durationSeconds: WEEK,
            usedPct: 28,
            remainingPct: 72,
            resetsAt: iso(weekReset),
          },
        ],
      },
    },
  ];
  collect(earlier, history, now - 60000);

  const view = collect(toxicRaw, history, now);
  // Apply saved card order (putting custom source first) to ensure order is respected
  // without leaking any orderId hash.
  view.order = [
    view.cards[4].orderId!,
    view.cards[0].orderId!,
    view.cards[1].orderId!,
    view.cards[2].orderId!,
    view.cards[3].orderId!,
  ];

  const pub = buildPublicUsage(view, "used", now);
  const srv = await startWebServer(() => pub, 0, { allowEphemeralPort: true });
  t.after(() => srv.close());

  const [htmlRes, cssRes, jsRes, jsonRes] = await Promise.all([
    httpFetch(srv.port, "/"),
    httpFetch(srv.port, "/style.css"),
    httpFetch(srv.port, "/app.js"),
    httpFetch(srv.port, "/usage.json"),
  ]);

  assert.equal(htmlRes.status, 200);
  assert.equal(cssRes.status, 200);
  assert.equal(jsRes.status, 200);
  assert.equal(jsonRes.status, 200);

  const parsed = JSON.parse(jsonRes.body);
  assert.equal(parsed.version, 1);
  assert.equal(parsed.updatedAt, iso(now));
  assert.equal(parsed.failed, false);
  assert.equal(parsed.displayAs, "used");
  assert.deepEqual(
    parsed.accounts.map((a: { name: string; key: string; source: string }) => [
      a.source,
      a.key,
      a.name,
    ]),
    [
      ["source", "source", "Source"],
      ["claude", "claude", "Claude"],
      ["codex", "codex", "Codex #1"],
      ["codex", "codex#2", "Codex #2"],
      ["antigravity", "antigravity", "Antigravity"],
    ],
  );

  // Positive checks: anonymous window labels, ruler pairing, deferred vs hidden raw error.
  const claude = parsed.accounts[1];
  assert.deepEqual(
    claude.windows.map((w: { id: string; label: string }) => [w.id, w.label]),
    [
      ["window-0", "5-hour"],
      ["window-1", "Weekly"],
    ],
  );
  assert.equal(claude.activity.rulers[0].status, "ok");
  assert.equal(claude.activity.rulers[0].slotPct, 20);
  assert.equal(claude.activity.rulers[0].fiveHourId, "window-0");
  assert.equal(claude.activity.rulers[0].weeklyId, "window-1");
  assert.equal(claude.activity.rulers[0].slot.basis, "measured");

  const codexErr = parsed.accounts[2];
  assert.equal(codexErr.status, "unavailable");
  assert.equal(codexErr.cached, true);
  assert.equal(codexErr.problem, undefined);
  assert.equal(codexErr.canEstimate, false);

  const codexDeferred = parsed.accounts[3];
  assert.equal(codexDeferred.problem, "deferred");

  const agy = parsed.accounts[4];
  assert.deepEqual(
    agy.windows.map((w: { id: string; label: string }) => [w.id, w.label]),
    [
      ["gemini-5h", "Gemini 5-hour"],
      ["gemini-weekly", "Gemini Weekly"],
      ["pool1-5h", "Pool 1 5-hour"],
      ["pool1-weekly", "Pool 1 Weekly"],
    ],
  );
  assert.deepEqual(
    agy.activity.rulers.map(
      (r: { fiveHourId: string; weeklyId: string }) => [r.fiveHourId, r.weeklyId],
    ),
    [
      ["gemini-5h", "gemini-weekly"],
      ["pool1-5h", "pool1-weekly"],
    ],
  );

  // Negative privacy checks across ALL served payloads.
  const forbiddenPatterns = [
    /alice/i,
    /bob@/,
    /ceo@/,
    /corp\.invalid/i,
    /acct-secret/,
    /secret-a/,
    /secret-b/,
    /secret-1/,
    /secret-x/,
    /secret-win/,
    /secretteam/i,
    /corp-internal/i,
    /Enterprise/i,
    /Acme/i,
    /\/Users\//,
    /\/opt\/corp/,
    /sk-ant-/,
    /SecretClaudeIcon/,
    /evil\.example/,
    /<img/i,
    /12\.34/,
    /missing_credentials/,
    /rate_limit_internal/,
    /orderId/,
    /pinKey/,
    /"pinned"/,
    /"canPin"/,
    /accountLabel/,
    /"details"/,
    /"balances"/,
    /"plan"/,
    /"icon"/,
    /storageError/,
    /[a-f0-9]{64}/,
    /source-[a-f0-9]{8,}/,
    /runningFg|runningDetails|\bFG\b|\bBG\b/,
  ];
  for (const pat of forbiddenPatterns) {
    assert.doesNotMatch(jsonRes.body, pat, `usage.json leaked ${pat}`);
  }

  // The single explicit repository link is the only permitted external URL.
  for (const [label, body] of [
    ["html", htmlRes.body],
    ["css", cssRes.body],
    ["js", jsRes.body],
  ] as const) {
    assert.doesNotMatch(
      label === "html" ? body.replace('https://github.com/plaonn/paseo-poolside', '') : body,
      /postMessage|sessionStorage|indexedDB|document\.cookie|refreshButton|addPin|onpointerdown|relocate|localOrder|method:\s*["']|https?:\/\//i,
      `${label} must not contain write controls or external URLs`,
    );
  }
  // The page keeps no view choices of its own.
  assert.doesNotMatch(jsRes.body, /localStorage/);
  assert.doesNotMatch(htmlRes.body, /<button|<form|<input|<style|<script[^>]*>[^<]/i);
});

test("HTTP server enforces loopback bind, headers, CSP, no-store, allowed methods, input validation and safe error handling", async (t) => {
  let shouldThrow = false;
  const doc = buildPublicUsage(
    { checked: null, failed: false, storageError: false, cards: [] },
    "remaining",
    now,
  );
  const srv = await startWebServer(
    () => {
      if (shouldThrow) throw new Error("secret /Users/private/stack failure");
      return doc;
    },
    0,
    { allowEphemeralPort: true },
  );
  t.after(() => srv.close());

  const addr = srv.server.address() as AddressInfo;
  assert.equal(addr.address, "127.0.0.1");
  assert.equal(addr.family, "IPv4");

  const assertCommonHeaders = (
    headers: Record<string, string | string[] | undefined>,
    expectedCsp: string,
  ) => {
    assert.equal(headers["cache-control"], "no-store");
    assert.equal(headers["pragma"], "no-cache");
    assert.equal(headers["x-content-type-options"], "nosniff");
    assert.equal(headers["x-frame-options"], "DENY");
    assert.equal(headers["referrer-policy"], "no-referrer");
    assert.equal(headers["x-robots-tag"], "noindex, nofollow");
    assert.equal(headers["cross-origin-resource-policy"], "same-origin");
    assert.equal(headers["content-security-policy"], expectedCsp);
    assert.equal(headers["access-control-allow-origin"], undefined);
  };

  const home = await httpFetch(srv.port, "/");
  assert.equal(home.status, 200);
  assert.equal(home.headers["content-type"], "text/html; charset=utf-8");
  assertCommonHeaders(home.headers, HTML_CSP);
  assert.equal(POOLSIDE_LOGO_SVG, readFileSync(new URL("../assets/icon.svg", import.meta.url), "utf8"));
  assert.equal(findSvgIconProblem(POOLSIDE_LOGO_SVG), null);
  assert.ok(home.body.includes(`src="${POOLSIDE_LOGO_URI}"`));
  assert.doesNotMatch(home.body, /id="updated"/);

  const json = await httpFetch(srv.port, "/usage.json?ts=123");
  assert.equal(json.status, 200);
  assert.equal(json.headers["content-type"], "application/json; charset=utf-8");
  assertCommonHeaders(json.headers, ASSET_CSP);
  assert.deepEqual(JSON.parse(json.body), {
    version: 1,
    updatedAt: null,
    failed: false,
    displayAs: "remaining",
    estimateBasis: "cumulative",
    accounts: [],
  });

  const head = await httpFetch(srv.port, "/usage.json", "HEAD");
  assert.equal(head.status, 200);
  assert.equal(head.body, "");
  assert.equal(
    Number(head.headers["content-length"]),
    Buffer.byteLength(json.body, "utf8"),
  );
  assertCommonHeaders(head.headers, ASSET_CSP);

  const favicon = await httpFetch(srv.port, "/favicon.ico");
  assert.equal(favicon.status, 200);
  assert.equal(favicon.headers["content-type"], "image/x-icon");
  assert.equal(FAVICON_ICO.readUInt16LE(0), 0);
  assert.equal(FAVICON_ICO.readUInt16LE(2), 1);
  assert.equal(FAVICON_ICO.readUInt16LE(4), 2);
  assertCommonHeaders(favicon.headers, ASSET_CSP);
  assert.match(home.body, /<link rel="icon" href="\.\/favicon\.ico" sizes="16x16 32x32" type="image\/x-icon">/);
  assert.match(home.body, /<link rel="icon" href="\.\/icon-192\.png" sizes="192x192" type="image\/png">/);
  assert.match(home.body, /<svg class="gh-mark"[^>]*aria-hidden="true"[^>]*>/);
  assert.match(home.body, /<path[^>]*fill="currentColor"/);
  assert.match(home.body, /<span>Poolside on GitHub<\/span>/);
  const manifest = await httpFetch(srv.port, "/manifest.webmanifest");
  assertCommonHeaders(manifest.headers, ASSET_CSP);
  const parsedManifest = JSON.parse(manifest.body);
  assert.equal(parsedManifest.start_url, "./");
  assert.equal(parsedManifest.scope, "./");
  assert.equal(parsedManifest.id, undefined); // Defaults to start_url, including a proxy mount path.
  assert.deepEqual(parsedManifest.icons.map((icon: { sizes: string }) => icon.sizes), ["192x192", "512x512"]);
  for (const [icon, size] of [[ICON_192, 192], [ICON_512, 512]] as const) {
    assert.equal(icon.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(icon.readUInt32BE(16), size);
    assert.equal(icon.readUInt32BE(20), size);
  }
  assert.deepEqual(ICON_512, readFileSync(new URL("../assets/icon.png", import.meta.url)));
  for (const path of ["/icon-192.png", "/icon-512.png"]) {
    const icon = await httpFetch(srv.port, path);
    assert.equal(icon.status, 200);
    assert.equal(icon.headers["content-type"], "image/png");
    assertCommonHeaders(icon.headers, ASSET_CSP);
  }
  assert.match(home.body, /https:\/\/github\.com\/plaonn\/paseo-poolside/);

  for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
    const res = await httpFetch(srv.port, "/usage.json", method);
    assert.equal(res.status, 405, method);
    assert.equal(res.headers["allow"], "GET, HEAD");
    assertCommonHeaders(res.headers, ASSET_CSP);
  }

  for (const badPath of [
    "/../usage.json",
    "/%2fusage.json",
    "/%5cusage.json",
    "/" + "a".repeat(600),
  ]) {
    const res = await httpFetch(srv.port, badPath);
    assert.equal(res.status, 400, badPath);
    assertCommonHeaders(res.headers, ASSET_CSP);
  }

  const missing = await httpFetch(srv.port, "/does-not-exist");
  assert.equal(missing.status, 404);
  assertCommonHeaders(missing.headers, ASSET_CSP);

  shouldThrow = true;
  const errRes = await httpFetch(srv.port, "/usage.json");
  assert.equal(errRes.status, 500);
  assert.deepEqual(JSON.parse(errRes.body), { error: "unavailable" });
  assert.doesNotMatch(errRes.body, /secret|\/Users\/|stack/i);
  assertCommonHeaders(errRes.headers, ASSET_CSP);

  // Reject unsafe ports when allowEphemeralPort is not enabled.
  for (const badPort of [0, 80, 1023, 65536]) {
    await assert.rejects(() => startWebServer(() => doc, badPort));
  }
});

test("web controller manages enable, port switch, EADDRINUSE, disable, invalid config and shutdown cleanly", async (t) => {
  const emptyDoc = buildPublicUsage(
    { checked: now, failed: false, storageError: false, cards: [] },
    "remaining",
    now,
  );
  const controller = createWebController(() => emptyDoc);
  t.after(() => controller.close());

  // Off by default
  assert.deepEqual(controller.status(), {
    enabled: false,
    listening: false,
    port: null,
    error: null,
  });

  // Enable on free port A
  const portA = await reserveFreePort();
  const s1 = await controller.apply({ enabled: true, port: portA });
  assert.deepEqual(s1, {
    enabled: true,
    listening: true,
    port: portA,
    error: null,
  });
  assert.equal((await httpFetch(portA, "/usage.json")).status, 200);

  // Switch to free port B: old port closes, new port listens
  const portB = await reserveFreePort();
  const s2 = await controller.apply({ enabled: true, port: portB });
  assert.deepEqual(s2, {
    enabled: true,
    listening: true,
    port: portB,
    error: null,
  });
  await assert.rejects(() => httpFetch(portA, "/usage.json"));
  assert.equal((await httpFetch(portB, "/usage.json")).status, 200);

  // Port conflict reports EADDRINUSE safely without throwing
  const blocker = createNetServer();
  await new Promise<void>((resolve) => blocker.listen(0, WEB_HOST, resolve));
  t.after(
    () => new Promise<void>((resolve) => blocker.close(() => resolve())),
  );
  const busyPort = (blocker.address() as AddressInfo).port;
  const sBusy = await controller.apply({ enabled: true, port: busyPort });
  assert.deepEqual(sBusy, {
    enabled: true,
    listening: false,
    port: busyPort,
    error: "EADDRINUSE",
  });
  await assert.rejects(() => httpFetch(portB, "/usage.json"));

  // Invalid config stops cleanly
  const sInv = await controller.apply(null);
  assert.deepEqual(sInv, {
    enabled: false,
    listening: false,
    port: null,
    error: "invalid_config",
  });

  // Re-enable and close()
  const portC = await reserveFreePort();
  const s3 = await controller.apply({ enabled: true, port: portC });
  assert.equal(s3.listening, true);
  await controller.close();
  assert.deepEqual(controller.status(), {
    enabled: false,
    listening: false,
    port: null,
    error: null,
  });
  await assert.rejects(() => httpFetch(portC, "/usage.json"));
});

test("HTTP requests read only in-memory sampler data without triggering extra polls or refreshes", async (t) => {
  const calls: string[][] = [];
  const raw = [
    {
      id: "claude:in-mem",
      sourceId: "claude",
      sourceLabel: "Claude",
      account: { label: "hidden@example.invalid" },
      successfulAt: iso(now),
      report: {
        status: "available",
        observedAt: iso(now),
        windows: [
          {
            id: "f",
            durationSeconds: FIVE,
            remainingPct: 55,
            resetsAt: iso(now + 3600000),
          },
        ],
      },
    },
  ];
  const controller = new AbortController();
  const usage = sampler(
    {},
    () => true,
    async (args) => {
      calls.push(args);
      return raw;
    },
    controller.signal,
  );
  const srv = await startWebServer(
    () => buildPublicUsage(usage.read(false), "remaining", now),
    0,
    { allowEphemeralPort: true },
  );
  t.after(async () => {
    controller.abort();
    await srv.close();
  });

  // Before first poll: empty/loading state, 0 CLI calls
  const before = JSON.parse((await httpFetch(srv.port, "/usage.json")).body);
  assert.equal(before.updatedAt, null);
  assert.deepEqual(before.accounts, []);
  assert.equal(calls.length, 0);

  // One sampler poll populates in-memory view
  await usage.poll();
  assert.equal(calls.length, 1);

  // Repeated HTTP requests never trigger polling or forced refresh
  for (let i = 0; i < 10; i++) {
    const res = await httpFetch(srv.port, "/usage.json");
    assert.equal(res.status, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.accounts.length, 1);
    assert.equal(body.accounts[0].windows[0].remainingPct, 55);
  }
  assert.deepEqual(calls, [["ls", "--json"]]);

  // Aged reading (> 20m) keeps remainingPct while disabling estimates (canEstimate=false)
  const aged = buildPublicUsage(
    usage.read(false),
    "remaining",
    now + FRESH + 60000,
  );
  assert.equal(aged.accounts[0].canEstimate, false);
  assert.equal(aged.accounts[0].forecastAt, iso(now));
  assert.equal(aged.accounts[0].windows[0].remainingPct, 55);

  // Failed read retains readings while clearing forecastAt and canEstimate
  const failedView = buildPublicUsage(
    { ...usage.read(false), failed: true },
    "remaining",
    now,
  );
  assert.equal(failedView.failed, true);
  assert.equal(failedView.accounts[0].retained, true);
  assert.equal(failedView.accounts[0].canEstimate, false);
  assert.equal(failedView.accounts[0].forecastAt, null);
  assert.equal(failedView.accounts[0].windows[0].remainingPct, 55);
});

test("actual plugin server entry stays off by default, toggles loopback web server via settings, and cleans up on dispose", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "poolside-entry-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const cliLog = join(dir, "cli-calls.log");
  const fakeCli = join(dir, "fake-paseo");
  const samplePayload = [
    {
      id: "claude:entry-secret",
      sourceId: "claude",
      sourceLabel: "Claude Private",
      account: { label: "entry@example.invalid" },
      successfulAt: iso(now),
      report: {
        status: "available",
        planLabel: "Secret Plan",
        observedAt: iso(now),
        windows: [
          {
            id: "w5",
            label: "5-hour",
            durationSeconds: FIVE,
            remainingPct: 72,
            resetsAt: iso(now + 7200000),
          },
        ],
      },
    },
  ];
  writeFileSync(
    fakeCli,
    `#!/bin/sh
printf '%s\\n' "$*" >> "${cliLog}"
cat <<'JSON'
${JSON.stringify(samplePayload)}
JSON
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

  type SettingStore = {
    state: PluginSettingsState<ZodType>;
    listeners: Set<(state: PluginSettingsState<ZodType>) => void>;
    set: (values: unknown) => void;
  };
  const settingsMap = new Map<string, SettingStore>();
  const handlers = new Map<string, (input: unknown) => unknown>();

  const mockServer = {
    registerSettings<Schema extends ZodType>(
      def: SettingsDefinition<Schema>,
    ): PluginSettings<Schema> {
      const store: SettingStore = {
        state: {
          status: "ready",
          revision: "1",
          values: def.schema.parse({}),
        },
        listeners: new Set(),
        set(nextValues: unknown) {
          const parsed = def.schema.parse(nextValues);
          store.state = {
            status: "ready",
            revision: String(Number(store.state.revision) + 1),
            values: parsed,
          };
          for (const listener of store.listeners) listener(store.state);
        },
      };
      settingsMap.set(def.id, store);
      return {
        read: async () => store.state as PluginSettingsState<Schema>,
        subscribe(listener) {
          const fn = listener as (state: PluginSettingsState<ZodType>) => void;
          store.listeners.add(fn);
          return () => {
            store.listeners.delete(fn);
          };
        },
      };
    },
    addHook: () => () => {},
    handle(contract: { name: string }, handler: (input: unknown) => unknown) {
      handlers.set(contract.name, handler);
    },
  } as unknown as PluginServerContext;

  const dispose = contribute(mockServer);
  let disposed = false;
  t.after(async () => {
    if (!disposed) await dispose();
  });

  const getWebStatus = () =>
    handlers.get(readWebStatus.name)!({}) as Promise<{
      enabled: boolean;
      listening: boolean;
      port: number | null;
      error: string | null;
    }>;

  // Wait briefly for initial poll to finish
  for (let i = 0; i < 40; i++) {
    const view = (await handlers.get("poolside.view")!({ detail: false })) as ViewData;
    if (view.checked !== null) break;
    await new Promise((r) => setTimeout(r, 25));
  }

  // Default install: web server is OFF
  assert.deepEqual(await getWebStatus(), {
    enabled: false,
    listening: false,
    port: null,
    error: null,
  });

  const calls = () => readFileSync(cliLog, "utf8").trim().split("\n");
  const usageCalls = () => calls().filter((c) => / usage /.test(c));
  const activityCalls = () => calls().filter((c) => !/ usage /.test(c));
  // Agents and workspaces are never listed through the CLI.
  assert.deepEqual(activityCalls(), []);

  // Enable web server on a free loopback port via settings update
  const port = await reserveFreePort();
  settingsMap.get("poolside-web")!.set({ enabled: true, port });
  const listeningStatus = await getWebStatus();
  assert.deepEqual(listeningStatus, {
    enabled: true,
    listening: true,
    port,
    error: null,
  });

  // Fetch /usage.json and verify anonymized live data from single in-memory sampler
  const res1 = await httpFetch(port, "/usage.json");
  assert.equal(res1.status, 200);
  const body1 = JSON.parse(res1.body);
  assert.equal(body1.displayAs, "remaining");
  assert.equal(body1.accounts.length, 1);
  assert.equal(body1.accounts[0].name, "Claude");
  assert.equal(body1.accounts[0].windows[0].remainingPct, 72);
  assert.doesNotMatch(res1.body, /entry@|entry-secret|Secret Plan|Claude Private/);

  // Updating poolside-display.displayAs updates /usage.json without restarting server
  settingsMap.get("poolside-display")!.set({ inline: false, displayAs: "used" });
  const res2 = await httpFetch(port, "/usage.json");
  assert.equal(JSON.parse(res2.body).displayAs, "used");

  // Usage was read exactly once (initial poll only, never by HTTP requests).
  assert.equal(usageCalls().length, 1);
  assert.match(usageCalls()[0], /usage ls --json$/);
  // Activity is on by default, but HTTP is only a cached projection. Without
  // an SDK hook/RPC it starts unknown and listening adds no CLI listing.
  await httpFetch(port, "/usage.json");
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(activityCalls(), []);
  assert.deepEqual(body1.activity, { sampledAt: null });
  settingsMap.get("poolside-activity")!.set({ enabled: false });
  assert.equal("activity" in JSON.parse((await httpFetch(port, "/usage.json")).body), false);
  assert.deepEqual(activityCalls(), []);
  assert.doesNotMatch(calls().join("\n"), /--refresh|inspect/);

  // Disposing the plugin closes the loopback HTTP server cleanly
  disposed = true;
  await dispose();
  await assert.rejects(() => httpFetch(port, "/usage.json"));
});

test("read-only web script renders waiting, live remaining/used, aged, stale and fetch-error states without write controls", async (t) => {
  const history: Store = {};
  const fiveReset = now + 13500 * 1000;
  const weekReset = now + 3 * 86400 * 1000;
  const raw = (at: number, fUsed: number, wUsed: number) => [
    {
      id: "claude:web-script-secret",
      sourceId: "claude",
      sourceLabel: "Claude Secret",
      account: { label: "hidden@example.invalid" },
      successfulAt: iso(at),
      report: {
        status: "available",
        planLabel: "Secret Tier",
        observedAt: iso(at),
        windows: [
          {
            id: "f",
            label: "Secret 5h",
            durationSeconds: FIVE,
            usedPct: fUsed,
            remainingPct: 100 - fUsed,
            resetsAt: iso(fiveReset),
          },
          {
            id: "w",
            label: "Secret Weekly",
            durationSeconds: WEEK,
            usedPct: wUsed,
            remainingPct: 100 - wUsed,
            resetsAt: iso(weekReset),
          },
        ],
      },
    },
  ];
  collect(raw(now - 60000, 0, 30), history, now - 60000);
  const liveView = collect(raw(now, 40, 38), history, now);

  let mode: "waiting" | "live-rem" | "live-used" | "error" = "waiting";
  const srv = await startWebServer(
    () => {
      if (mode === "error") throw new Error("synthetic outage");
      if (mode === "waiting") {
        return buildPublicUsage(
          { checked: null, failed: false, storageError: false, cards: [] },
          "remaining",
          now,
        );
      }
      return buildPublicUsage(
        liveView,
        mode === "live-used" ? "used" : "remaining",
        now,
      );
    },
    0,
    { allowEphemeralPort: true },
  );
  t.after(() => srv.close());

  const appJs = (await httpFetch(srv.port, "/app.js")).body;

  type DomNode = {
    tag: string;
    id: string;
    className: string;
    textContent: string;
    title: string;
    hidden: boolean;
    tabIndex?: number;
    style: Record<string, string>;
    attrs: Record<string, string>;
    children: DomNode[];
    onclick?: () => void;
    onkeydown?: (ev: { key: string; preventDefault: () => void }) => void;
    append: (...nodes: DomNode[]) => void;
    setAttribute: (k: string, v: string) => void;
    getAttribute: (k: string) => string | undefined;
    replaceChildren: () => void;
    classList: { add: (...c: string[]) => void };
    childElementCount: number;
  };
  const make = (tag: string): DomNode => {
    const node: DomNode = {
      tag,
      id: "",
      className: "",
      textContent: "",
      title: "",
      hidden: false,
      style: {},
      attrs: {},
      children: [],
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
          node.className = [node.className, ...cs].filter(Boolean).join(" ");
        },
      },
    };
    return node;
  };
  const all = (root: DomNode): DomNode[] => [
    root,
    ...root.children.flatMap((c) => all(c)),
  ];
  const byClass = (root: DomNode, cls: string) =>
    all(root).filter((n) => n.className.split(/\s+/).includes(cls));

  const meta = make("div");
  const app = make("main");
  const timers: Array<() => void> = [];
  let currentNow = now;
  let keydown: ((ev: { key: string; repeat?: boolean }) => void) | undefined;
  class FixedDate extends Date {
    static now() {
      return currentNow;
    }
  }
  const baseUrl = `http://${WEB_HOST}:${srv.port}/`;
  const context = {
    navigator: { language: "en-US" },
    document: {
      hidden: false,
      documentElement: { lang: "", style: { setProperty() {} } },
      title: "",
      body: make("body"),
      createElement: make,
      getElementById(id: string) {
        if (id === "meta") return meta;
        if (id === "app") return app;
        return all(app).find((n) => n.id === id) ?? null;
      },
      querySelector: () => null,
      querySelectorAll(sel: string) {
        if (sel === '[aria-controls][aria-expanded="true"]') {
          return all(app).filter(
            (n) =>
              n.attrs["aria-controls"] && n.attrs["aria-expanded"] === "true",
          );
        }
        return [];
      },
      addEventListener(ev: string, fn: (e: { key: string; repeat?: boolean }) => void) {
        if (ev === "keydown") keydown = fn;
      },
    },
    window: { addEventListener() {} },
    fetch: (input: string, init?: RequestInit) =>
      fetch(new URL(input, baseUrl).toString(), init),
    setTimeout(fn: () => void) {
      timers.push(fn);
      return timers.length;
    },
    clearTimeout() {},
    Date: FixedDate,
    Math,
    Number,
    String,
    Array,
    Set,
    Map,
    Object,
    parseFloat,
  };

  runInNewContext(appJs, context);
  const flushPoll = async () => {
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 10));
      if (timers.length > 0) break;
    }
  };

  // 1) Initial waiting state before first sample
  await flushPoll();
  assert.equal(meta.textContent, "");
  assert.equal(byClass(app, "note")[0].textContent, "Waiting for first reading…");

  // 2) Live remaining mode renders meters, pace, weekly ruler, and zero write controls
  mode = "live-rem";
  timers.pop()!();
  await flushPoll();
  assert.equal(byClass(app, "card").length, 1);
  assert.equal(byClass(app, "name")[0].textContent, "Claude");
  assert.deepEqual(
    byClass(app, "row-pct").map((n) => n.textContent),
    ["60% left", "62% left"],
  );
  assert.equal(byClass(app, "pace").length, 1);
  assert.equal(byClass(app, "slot").length, 1);
  assert.equal(byClass(app, "grip").length, 0);
  assert.equal(byClass(app, "refresh").length, 0);
  assert.equal(byClass(app, "pin").length, 0);
  assert.equal(all(app).filter((n) => n.tag === "button").length, 0);
  assert.equal(byClass(app, "account").length, 0);
  assert.equal(byClass(app, "plan").length, 0);
  assert.equal(byClass(app, "card-updated").length, 1);

  // Clicking a meter opens detail popup; Escape closes it cleanly
  const hit = byClass(app, "pool-hit")[1];
  const popup = byClass(app, "act-detail")[1];
  assert.equal(popup.hidden, true);
  hit.onclick!();
  assert.equal(popup.hidden, false);
  keydown!({ key: "Escape" });
  assert.equal(popup.hidden, true);

  // 3) Live used mode mirrors percentages
  mode = "live-used";
  timers.pop()!();
  await flushPoll();
  assert.deepEqual(
    byClass(app, "row-pct").map((n) => n.textContent),
    ["40% used", "38% used"],
  );

  // 4) Fetch outage retains last rendered card dimmed and suppresses forecasts
  mode = "error";
  timers.pop()!();
  await flushPoll();
  assert.equal(meta.textContent, "Failed to load usage data");
  assert.equal(byClass(app, "stale-card").length, 1);
  assert.equal(byClass(app, "pace").length, 0);
  assert.equal(byClass(app, "slot").length, 0);
  assert.deepEqual(
    byClass(app, "row-pct").map((n) => n.textContent),
    ["40% used", "38% used"],
  );

  // 5) Outage continuing past 5h reset recomputes 5h expiry to "—" without inventing data,
  //    while weekly keeps its dimmed reading and weekly cuts until weekly reset.
  currentNow = fiveReset + 60000;
  timers.pop()!();
  await flushPoll();
  assert.deepEqual(
    byClass(app, "row-pct").map((n) => n.textContent),
    ["—", "38% used"],
  );
  assert.equal(byClass(app, "reset-passed").length, 1);
  assert.equal(byClass(app, "slot").length, 0);
  assert.ok(byClass(app, "cut").length > 0);
  assert.equal(byClass(byClass(app, "row")[0], "bar")[0].children.length, 0);

  // 6) Outage continuing past weekly reset recomputes weekly expiry to "—" and drops cuts.
  currentNow = weekReset + 60000;
  timers.pop()!();
  await flushPoll();
  assert.deepEqual(
    byClass(app, "row-pct").map((n) => n.textContent),
    ["—", "—"],
  );
  assert.equal(byClass(app, "reset-passed").length, 2);
  assert.equal(byClass(app, "cut").length, 0);
  assert.equal(byClass(byClass(app, "row")[1], "bar")[0].children.length, 0);
});

test("reversed relative card order preserves canonical data.cards numbering to match project()", () => {
  const mk = (sourceId: string, id: string, pct: number) => ({
    id,
    sourceId,
    sourceLabel: sourceId.toUpperCase(),
    successfulAt: iso(now),
    report: {
      status: "available",
      observedAt: iso(now),
      windows: [
        {
          id: "w5",
          durationSeconds: FIVE,
          remainingPct: pct,
          resetsAt: iso(now + 3600000),
        },
      ],
    },
  });
  const view = collect(
    [
      mk("codex", "codex:a", 11),
      mk("codex", "codex:b", 22),
      mk("custom-one", "custom:a", 33),
      mk("custom-two", "custom:b", 44),
    ],
    {},
    now,
  );
  // Reverse Codex #2 before Codex #1 and second unknown source before first.
  const [codex1, codex2, custom1, custom2] = view.cards.map((c) => c.orderId!);
  view.order = [codex2, custom2, codex1, custom1];

  const projected = project(view, [], now)!;
  const pub = buildPublicUsage(view, "remaining", now);

  assert.deepEqual(
    projected.accounts.filter((a) => a.source === "codex").map((a) => a.key),
    ["codex#2", "codex"],
  );
  assert.deepEqual(
    pub.accounts.map((a) => [a.key, a.name, a.windows[0].remainingPct]),
    [
      ["codex#2", "Codex #2", 22],
      ["source#2", "Source #2", 44],
      ["codex", "Codex #1", 11],
      ["source", "Source #1", 33],
    ],
  );
  assert.doesNotMatch(JSON.stringify(pub), /orderId|[a-f0-9]{64}|custom-/);
});

test("startup bind failure stays fail-closed, surfaces safe error, and recovers on explicit manual retry without extra sampler calls", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "poolside-retry-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const cliLog = join(dir, "cli-calls.log");
  const fakeCli = join(dir, "fake-paseo");
  writeFileSync(
    fakeCli,
    `#!/bin/sh
printf '%s\\n' "$*" >> "${cliLog}"
echo '[]'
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

  // Occupy a loopback port before plugin startup.
  const blocker = createNetServer();
  await new Promise<void>((resolve) => blocker.listen(0, WEB_HOST, resolve));
  let blockerOpen = true;
  const releaseBlocker = async () => {
    if (!blockerOpen) return;
    blockerOpen = false;
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
  };
  t.after(releaseBlocker);
  const busyPort = (blocker.address() as AddressInfo).port;

  let readShouldReject = false;
  const handlers = new Map<string, (input: unknown) => unknown>();
  const mockServer = {
    registerSettings<Schema extends ZodType>(
      def: SettingsDefinition<Schema>,
    ): PluginSettings<Schema> {
      const initial =
        def.id === "poolside-web"
          ? def.schema.parse({ enabled: true, port: busyPort })
          : def.schema.parse({});
      return {
        read: async () => {
          if (def.id === "poolside-web" && readShouldReject) {
            throw new Error("synthetic settings read failure /private/path");
          }
          return {
            status: "ready",
            revision: "1",
            values: initial,
          } as PluginSettingsState<Schema>;
        },
        subscribe: () => () => {},
      };
    },
    addHook: () => () => {},
    handle(contract: { name: string }, handler: (input: unknown) => unknown) {
      handlers.set(contract.name, handler);
    },
  } as unknown as PluginServerContext;

  const dispose = contribute(mockServer);
  t.after(() => dispose());

  const getStatus = (input: { retry?: boolean } = {}) =>
    handlers.get(readWebStatus.name)!(input) as Promise<{
      enabled: boolean;
      listening: boolean;
      port: number | null;
      error: string | null;
    }>;

  // Startup bind failure is visible with a safe error code and stays closed.
  const failed = await getStatus();
  assert.deepEqual(failed, {
    enabled: true,
    listening: false,
    port: busyPort,
    error: "EADDRINUSE",
  });

  // Free the port: server does NOT auto-retry in background; explicit manual retry recovers once.
  await releaseBlocker();
  assert.equal((await getStatus()).listening, false);
  const recovered = await getStatus({ retry: true });
  assert.deepEqual(recovered, {
    enabled: true,
    listening: true,
    port: busyPort,
    error: null,
  });
  assert.equal((await httpFetch(busyPort, "/usage.json")).status, 200);

  // Manual retry while already listening is a safe no-op.
  assert.deepEqual(await getStatus({ retry: true }), recovered);

  // Settings read failure during manual retry fails closed with safe error code (never raw error).
  readShouldReject = true;
  const readFailed = await getStatus({ retry: true });
  assert.deepEqual(readFailed, {
    enabled: false,
    listening: false,
    port: null,
    error: "invalid_config",
  });
  await assert.rejects(() => httpFetch(busyPort, "/usage.json"));

  // Wait briefly for initial poll to flush log, then confirm zero extra CLI calls.
  for (let i = 0; i < 40; i++) {
    const view = (await handlers.get("poolside.view")!({ detail: false })) as ViewData;
    if (view.checked !== null) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  const loggedCalls = readFileSync(cliLog, "utf8").trim().split("\n");
  assert.equal(loggedCalls.filter((c) => / usage /.test(c)).length, 1);
});
