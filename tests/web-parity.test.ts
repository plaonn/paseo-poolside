import assert from "node:assert/strict";
import { connect } from "node:net";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { countRunning } from "../server/activity";
import { collect } from "../server/collect";
import { startWebServer } from "../server/web";
import type { ActivitySnapshot } from "../shared/activity";
import { dashboardScript } from "../shared/dashboard-core";
import {
  publicIcon,
  publicModel,
  publicPlan,
  publicWindowLabel,
} from "../shared/public-labels";
import { buildPublicUsage } from "../shared/public-view";
import { FIVE, WEEK } from "../shared/report";

const now = Date.UTC(2035, 1, 1);
const iso = (ms: number) => new Date(ms).toISOString();
const ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path fill-rule="evenodd" d="M4 4h16v16H4z"/></svg>';

const window = (id: string, label: string, seconds: number, used: number) => ({
  id,
  label,
  durationSeconds: seconds,
  usedPct: used,
  remainingPct: 100 - used,
  resetsAt: iso(now + 3600000),
});

const claude = {
  id: "claude:parity",
  sourceId: "claude",
  sourceLabel: "Claude",
  icon: ICON,
  account: { label: "person@example.invalid" },
  successfulAt: iso(now),
  report: {
    status: "available",
    planLabel: "Max 20x",
    observedAt: iso(now),
    windows: [
      window("five_hour", "Session", FIVE, 10),
      window("weekly", "Weekly", WEEK, 20),
      window("weekly_model_Fable", "Weekly · Fable", WEEK, 30),
      window("weekly_model_x", "Weekly · Project Nightjar", WEEK, 40),
    ],
    balances: [
      {
        id: "extra_usage_monthly",
        label: "Extra usage",
        used: 3,
        limit: 50,
        remaining: 47,
        unit: "usd",
      },
      { id: "private", label: "Acme budget", remaining: 999 },
    ],
    details: [
      { id: "extra_usage", label: "Extra usage", value: "Enabled" },
      { id: "mail", label: "Email", value: "other@example.invalid" },
    ],
  },
};
const codex = (n: number) => ({
  id: `codex:${n}`,
  sourceId: "codex",
  sourceLabel: "Codex",
  successfulAt: iso(now),
  report: {
    status: "available",
    planLabel: "pro",
    observedAt: iso(now),
    windows: [window("weekly", "Weekly", WEEK, 5)],
    balances: [{ id: "credits", label: "Credits", remaining: 12, unit: "credits" }],
  },
});

// SDK agent and workspace snapshots: `background` is only set when true.
const agent = (name: string, extra: object = {}) => {
  const [provider, model] = name.split("/");
  return {
    status: "running",
    provider,
    model: model ?? null,
    effectiveThinkingOptionId: "high",
    workspaceId: "front",
    title: "secret task title",
    cwd: "/Users/person/secret",
    ...extra,
  };
};
const workspaces = [{ id: "front" }, { id: "back", background: true }];

test("published names, plans, icons, balances and details pass only their allowlists", () => {
  const doc = buildPublicUsage(
    collect([claude, codex(1)], {}, now),
    "remaining",
    now,
  );
  const [first, second] = doc.accounts;
  assert.deepEqual(
    first.windows.map((w) => w.label),
    ["Session", "Weekly", "Weekly · Fable", "Weekly (2)"],
  );
  assert.equal(first.plan, "Max 20x");
  assert.equal(first.icon, ICON);
  assert.deepEqual(first.balances, [
    {
      label: "Extra usage",
      unit: "usd",
      remaining: 47,
      used: 3,
      limit: 50,
      resetsAt: null,
    },
  ]);
  assert.deepEqual(first.details, [{ label: "Extra usage", value: "Enabled" }]);
  assert.equal(second.balances?.[0].remaining, 12);
  assert.equal("running" in first, false);
  assert.doesNotMatch(
    JSON.stringify(doc),
    /Nightjar|Acme|999|example\.invalid|Email/,
  );
});

test("allowlists reject free text and active or external SVG", () => {
  for (const ok of [
    "Claude and GPT · Weekly",
    "Gemini · 5h",
    "Code review · Weekly",
    "GPT-5.3-Codex-Spark · 5-hour",
    "Monthly spend",
  ])
    assert.equal(publicWindowLabel(ok), ok);
  for (const bad of [
    "person@example.invalid",
    "Weekly · Acme",
    "Weekly · Opus · /Users/person",
    "Corp Weekly",
  ])
    assert.equal(publicWindowLabel(bad), undefined, bad);
  assert.equal(publicPlan("prolite"), "prolite");
  assert.equal(publicPlan("Enterprise - Acme Seat"), undefined);
  assert.equal(publicModel("claude-opus-5-6[1m]"), "claude-opus-5-6[1m]");
  assert.equal(publicModel("acme-internal"), undefined);
  assert.equal(publicModel("gpt@corp"), undefined);

  assert.equal(publicIcon(ICON), ICON);
  const wrap = (inner: string, attrs = "") =>
    `<svg viewBox="0 0 1 1"${attrs}>${inner}</svg>`;
  for (const bad of [
    wrap("<title>person</title>"),
    wrap("<script>alert(1)</script>"),
    wrap('<use href="#a"/>'),
    wrap('<path d="M0 0" onload="x()"/>'),
    wrap('<path fill="url(#a)"/>'),
    wrap("text"),
    wrap('<path d="M0 0"/>', ' style="x"'),
    wrap("", ' xmlns="http://evil.example/"'),
    "<svg><path></svg>",
    "<svg></svg><svg>",
  ])
    assert.equal(publicIcon(bad), undefined, bad);
});

test("running agents are counted by the dashboard's FG/BG rules and nothing else is kept", () => {
  const providers = countRunning(
    [
      agent("claude/claude-opus-5-6"),
      agent("claude/claude-opus-5-6"),
      agent("claude/acme-internal", { workspaceId: "back" }),
      agent("claude/claude-sonnet-5-6", { background: true, workspaceId: "x" }),
      agent("claude", { status: "idle" }),
      agent("codex/gpt-5.6"),
      agent("codex/gpt-5.6", { workspaceId: "unlisted" }),
    ],
    workspaces,
  );
  assert.deepEqual(providers.claude, {
    fg: 2,
    bg: 2,
    details: [
      { kind: "fg", count: 2, model: "claude-opus-5-6", thinking: "high" },
      { kind: "bg", count: 1, thinking: "high" },
      { kind: "bg", count: 1, model: "claude-sonnet-5-6", thinking: "high" },
    ],
  });
  // One unclassifiable agent makes that provider unavailable, not undercounted.
  assert.equal(providers.codex, null);
  assert.doesNotMatch(
    JSON.stringify(providers),
    /secret|acme|front|back|Users/,
  );
  // Runtime model wins, and a "default" model or missing thinking is named as
  // the CLI listing did.
  assert.deepEqual(
    countRunning(
      [
        agent("claude/default", { effectiveThinkingOptionId: null }),
        agent("codex/gpt-5.5", { runtimeInfo: { model: "gpt-5.6" } }),
      ],
      workspaces,
    ),
    {
      claude: {
        fg: 1,
        bg: 0,
        details: [{ kind: "fg", count: 1, thinking: "auto" }],
      },
      codex: {
        fg: 1,
        bg: 0,
        details: [{ kind: "fg", count: 1, model: "gpt-5.6", thinking: "high" }],
      },
    },
  );
});

test("running counts need one login per provider and a usable listing", () => {
  const view = collect([claude, codex(1), codex(2)], {}, now);
  const sample: ActivitySnapshot = {
    sampledAt: now,
    providers: countRunning([agent("codex/gpt-5.6")], workspaces),
  };
  const running = (activity?: ActivitySnapshot) =>
    buildPublicUsage({ ...view, activity }, "remaining", now).accounts.map(
      (a) => a.running,
    );
  assert.deepEqual(running(sample), [
    { fg: 0, bg: 0, details: [] },
    null,
    null,
  ]);
  assert.deepEqual(running({ sampledAt: null, providers: {} }), [
    null,
    null,
    null,
  ]);
  // Setting off: nothing is published at all.
  assert.deepEqual(running(), [undefined, undefined, undefined]);
  assert.equal("activity" in buildPublicUsage(view, "remaining", now), false);
});

function rawStatus(port: number, lines: string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () =>
      socket.write(lines.join("\r\n") + "\r\nConnection: close\r\n\r\n"),
    );
    let reply = "";
    socket.on("data", (chunk) => (reply += chunk));
    socket.on("end", () => resolve(Number(reply.split(" ")[1])));
    socket.on("error", reject);
  });
}

test("loopback server answers only loopback Host names and same-origin requests", async (t) => {
  const srv = await startWebServer(
    () =>
      buildPublicUsage(collect([claude], {}, now), "remaining", now),
    0,
    { allowEphemeralPort: true },
  );
  t.after(() => srv.close());
  const get = (path: string, ...headers: string[]) =>
    rawStatus(srv.port, [`GET ${path} HTTP/1.1`, ...headers]);

  for (const host of [
    `127.0.0.1:${srv.port}`,
    `localhost:${srv.port}`,
    "LocalHost:9000", // a local port forward
    "127.0.0.1",
  ])
    assert.equal(await get("/usage.json", `Host: ${host}`), 200, host);
  assert.equal(
    await get(
      "/usage.json",
      `Host: localhost:${srv.port}`,
      `Origin: http://localhost:${srv.port}`,
    ),
    200,
  );

  for (const path of ["/", "/app.js", "/style.css", "/usage.json", "/nope"])
    assert.equal(await get(path, "Host: rebind.example:4787"), 403, path);
  for (const host of [
    "127.0.0.1.rebind.example",
    "localhost.rebind.example",
    "rebind.example@127.0.0.1",
    "localhost.",
    "0.0.0.0",
    "[::1]:4787",
    "192.168.0.10:4787",
    "",
  ])
    assert.equal(await get("/usage.json", `Host: ${host}`), 403, host);
  assert.equal(
    await get("/usage.json", "Host: 127.0.0.1", "Host: rebind.example"),
    403,
  );
  for (const origin of [
    "null",
    "http://rebind.example",
    `http://localhost:${srv.port}`, // another name than the Host
    "http://127.0.0.1:3000",
    `https://127.0.0.1:${srv.port}`,
  ])
    assert.equal(
      await get(
        "/usage.json",
        `Host: 127.0.0.1:${srv.port}`,
        `Origin: ${origin}`,
      ),
      403,
      origin,
    );
});

type Node = {
  tag: string;
  id: string;
  className: string;
  textContent: string;
  src?: string;
  disabled?: boolean;
  hidden: boolean;
  style: Record<string, string>;
  attrs: Record<string, string>;
  children: Node[];
  onclick?: () => void;
  append: (...nodes: Node[]) => void;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | undefined;
  replaceChildren: () => void;
  classList: { add: (...c: string[]) => void };
  childElementCount: number;
};
const make = (tag: string): Node => {
  const node: Node = {
    tag,
    id: "",
    className: "",
    textContent: "",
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
const all = (root: Node): Node[] => [
  root,
  ...root.children.flatMap((c) => all(c)),
];
const byClass = (root: Node, cls: string) =>
  all(root).filter((n) => n.className.split(/\s+/).includes(cls));
const texts = (root: Node, cls: string) =>
  byClass(root, cls).map((n) => n.textContent);

async function page(doc: unknown) {
  const app = make("main");
  const controls = make("div");
  const others = { meta: make("div"), updated: make("span") };
  class FixedDate extends Date {
    static now() {
      return now;
    }
  }
  runInNewContext(dashboardScript("web"), {
    navigator: { language: "en-US" },
    document: {
      hidden: false,
      documentElement: { lang: "", style: { setProperty() {} } },
      createElement: make,
      getElementById: (id: string) =>
        id === "app"
          ? app
          : id === "controls"
            ? controls
            : (others[id as keyof typeof others] ??
              all(app).find((n) => n.id === id) ??
              null),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
    },
    window: { addEventListener() {} },
    fetch: async () => ({ ok: true, json: async () => doc }),
    setTimeout: () => 1,
    clearTimeout() {},
    encodeURIComponent,
    Date: FixedDate,
  });
  await new Promise((r) => setImmediate(r));
  return { app, controls };
}

test("web page shows plan, icon, balances and running agents with no view or order controls", async () => {
  const view = collect([claude, codex(1)], {}, now);
  const doc = buildPublicUsage(
    {
      ...view,
      activity: {
        sampledAt: now,
        providers: countRunning([agent("claude/claude-opus-5-6")], workspaces),
      },
    },
    "remaining",
    now,
  );
  const { app, controls } = await page(doc);

  assert.deepEqual(texts(app, "name"), ["Claude", "Codex"]);
  assert.deepEqual(texts(app, "plan"), ["Max 20x", "pro"]);
  assert.match(byClass(app, "icon")[0].src!, /^data:image\/svg\+xml/);
  const spans = all(app).map((n) => n.textContent);
  assert.ok(spans.includes("$47 left · $3 used · Limit $50"));
  assert.ok(spans.includes("12 left"));
  assert.ok(spans.includes("Enabled"));

  assert.deepEqual(texts(app, "act-chip"), ["FG 1 · BG 0", "FG 0 · BG 0"]);
  const chip = byClass(app, "act-chip")[0];
  const popup = all(app).find((n) => n.id === chip.attrs["aria-controls"])!;
  assert.equal(popup.hidden, true);
  chip.onclick!();
  assert.equal(popup.hidden, false);
  assert.deepEqual(texts(popup, "act-run-model"), ["claude-opus-5-6 · high"]);
  assert.deepEqual(texts(popup, "act-run-counts"), ["FG 1"]);

  // Card order and layout are the host's: the page adds no controls of its own.
  assert.equal(controls.children.length, 0);
  assert.equal(byClass(app, "move").length, 0);
  assert.equal(byClass(app, "bar").length, 5);
  assert.ok(byClass(app, "meter").length > 0);
});

test("web page shows unknown running counts, and none when the setting is off", async () => {
  const view = collect([claude], {}, now);
  const unknown = await page(
    buildPublicUsage(
      { ...view, activity: { sampledAt: null, providers: {} } },
      "remaining",
      now,
    ),
  );
  assert.deepEqual(texts(unknown.app, "act-chip"), ["FG/BG —"]);
  const off = await page(buildPublicUsage(view, "remaining", now));
  assert.equal(byClass(off.app, "act-chip").length, 0);
});
