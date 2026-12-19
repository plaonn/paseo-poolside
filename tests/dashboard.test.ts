import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { dashboard } from "../client/dashboard";
import { project } from "../client/project";
import { collect } from "../server/collect";

const now = Date.UTC(2035, 1, 1);
function entry(sourceId: string, id = sourceId) {
  return {
    id: "hidden-" + id,
    sourceId,
    sourceLabel: sourceId.toUpperCase(),
    account: { label: "hidden@example.invalid" },
    successfulAt: new Date(now).toISOString(),
    report: {
      status: "available",
      planLabel: "Pro",
      windows: [
        {
          id: "opaque-account",
          label: "5-hour",
          durationSeconds: 18000,
          remainingPct: 40,
          tone: "warning",
          runsOutAt: new Date(now + 60000).toISOString(),
        },
      ],
    },
  };
}
test("dashboard defaults and duplicate numbering use the original order", () => {
  const raw = [
    entry("antigravity"),
    entry("codex", "z"),
    entry("claude"),
    entry("codex", "a"),
  ];
  const snap = project(collect(raw, {}, now))!;
  assert.deepEqual(
    snap.accounts.map((a) => a.name),
    ["CLAUDE", "CODEX #1", "CODEX #2", "ANTIGRAVITY"],
  );
  assert.deepEqual(
    snap.accounts.map((a) => a.key),
    ["claude", "codex", "codex#2", "antigravity"],
  );
  assert.equal(snap.accounts[0].plan, "Pro");
  assert.equal(snap.accounts[0].windows[0].remainingPct, 40);
  assert.equal(snap.accounts[0].windows[0].tone, "warning");
  assert.equal(
    snap.accounts[0].windows[0].runsOutAt,
    new Date(now + 60000).toISOString(),
  );
  assert.doesNotMatch(
    JSON.stringify(snap),
    /hidden-|opaque-account|running|quality|count"/,
  );
});
test("keep reported names and text but remove unsafe icons, secrets and duplicate emails", () => {
  const raw = entry("test");
  const snap = project(
    collect(
      [
        {
          ...raw,
          icon: "<svg><script>alert()</script></svg>",
          report: {
            ...raw.report,
            planLabel: "private-tier",
            windows: [{ ...raw.report.windows[0], label: "A/B: 5h" }],
            details: [
              { label: "Email", value: "hidden@example.invalid" },
              { label: "Extra usage", value: "Disabled" },
              { label: "API key", value: "private-value" },
              { label: "Account", value: "Bearer private" },
              { label: "Discount", value: "3%" },
            ],
          },
        },
      ],
      {},
      now,
    ),
  )!;
  assert.equal(snap.accounts[0].plan, "private-tier");
  assert.equal(snap.accounts[0].accountLabel, "hidden@example.invalid");
  assert.equal(snap.accounts[0].windows[0].label, "A/B: 5h");
  assert.equal(snap.accounts[0].icon, undefined);
  assert.deepEqual(snap.accounts[0].details, [
    { label: "Extra usage", value: "Disabled" },
    { label: "Discount", value: "3%" },
  ]);
});
test("frame has no activity chips, sample captions, direct fetch or browser persistence", () => {
  assert.doesNotMatch(
    dashboard,
    /act-chip|act-run-|runningFg|runningDetails|FG |BG |samples|localStorage|fetch\(/,
  );
  assert.match(dashboard, /function activityMeter/);
  assert.match(dashboard, /function poolDetails/);
  assert.match(dashboard, /key === "Enter"/);
  assert.deepEqual(project(collect([], {}, now))?.accounts, []);
});

test("Escape dismisses an expanded meter before closing the usage dialog", () => {
  const script = dashboard.split("<script>")[1].split("const T =")[0];
  const messages: unknown[] = [];
  const context = {
    navigator: { language: "en" },
    document: {
      addEventListener(event: string, handler: typeof keydown) {
        if (event === "keydown") keydown = handler;
      },
      querySelectorAll: () => [],
    },
    window: {
      parent: { postMessage: (value: unknown) => messages.push(value) },
    },
    dragging: false,
  };
  let keydown!: (event: { key: string; repeat?: boolean }) => void;
  runInNewContext(script + 'openPools.add("weekly");', context);
  keydown({ key: "Escape" });
  keydown({ key: "Escape", repeat: true });
  keydown({ key: "Enter" });
  context.dragging = true;
  keydown({ key: "Escape" });
  assert.deepEqual(messages, []);
  context.dragging = false;
  keydown({ key: "Escape" });
  assert.deepEqual(messages, ["close"]);
});

test("used mode mirrors 5h pace, weekly ruler, active slot and labels while keeping remaining mode unchanged", () => {
  type Node = {
    tag: string;
    className: string;
    textContent: string;
    style: Record<string, string>;
    attrs: Record<string, string>;
    children: Node[];
    append: (...nodes: Node[]) => void;
    setAttribute: (k: string, v: string) => void;
    getAttribute: (k: string) => string | undefined;
    replaceChildren: () => void;
    classList: { add: (...c: string[]) => void };
    dataset: Record<string, string>;
    childElementCount: number;
  };
  function make(tag: string): Node {
    const node: Node = {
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
          node.className = [node.className, ...cs].filter(Boolean).join(" ");
        },
      },
    };
    return node;
  }
  const all = (root: Node): Node[] => [
    root,
    ...root.children.flatMap((c) => all(c)),
  ];
  const byClass = (root: Node, cls: string) =>
    all(root).filter((n) => n.className.split(/\s+/).includes(cls));

  function runScript(lang: string, fixedNow: number) {
    const script = dashboard.split("<script>")[1].split("</script>")[0];
    const meta = make("div");
    const app = make("div");
    const actions = make("div");
    let onMessage!: (ev: { data: unknown }) => void;
    class FixedDate extends Date {
      static now() {
        return fixedNow;
      }
    }
    const context = {
      navigator: { language: lang },
      document: {
        documentElement: { lang: "", style: { setProperty() {} } },
        title: "",
        body: {},
        createElement: make,
        createElementNS: (_ns: string, tag: string) => make(tag),
        getElementById: (id: string) => (id === "meta" ? meta : app),
        querySelector: (sel: string) => (sel === ".actions" ? actions : null),
        querySelectorAll: () => [],
        addEventListener() {},
      },
      window: {
        addEventListener(ev: string, fn: typeof onMessage) {
          if (ev === "message") onMessage = fn;
        },
        parent: { postMessage() {} },
      },
      Date: FixedDate,
      Math,
      Number,
      String,
      Array,
      Set,
      Map,
      Object,
      parseFloat,
      encodeURIComponent,
      getComputedStyle: () => ({ color: "#eceef2" }),
    };
    runInNewContext(script, context);
    return {
      app,
      send: (data: unknown) => onMessage({ data }),
    };
  }

  const nowMs = Date.now();
  const fiveReset = new Date(nowMs + 13500 * 1000).toISOString(); // 25% of 5h elapsed
  const weekReset = new Date(nowMs + 3 * 86400 * 1000).toISOString();
  const doc = {
    failed: false,
    accounts: [
      {
        source: "claude",
        key: "claude",
        orderId: "a",
        name: "Claude",
        status: "available",
        retained: false,
        canEstimate: true,
        forecastAt: new Date(nowMs).toISOString(),
        windows: [
          {
            id: "five",
            label: "5-hour",
            durationSeconds: 18000,
            resetsAt: fiveReset,
            usedPct: 40,
            remainingPct: 60,
            expired: false,
          },
          {
            id: "week",
            label: "Weekly",
            durationSeconds: 604800,
            resetsAt: weekReset,
            usedPct: 40,
            remainingPct: 60,
            expired: false,
          },
        ],
        activity: {
          rulers: [
            {
              weeklyId: "week",
              fiveHourId: "five",
              status: "ok",
              confidence: "precise",
              slotPct: 20,
              slotLow: 19,
              slotHigh: 21,
              slot: { openedPct: 30, openedLow: 29, openedHigh: 31 },
            },
          ],
        },
      },
    ],
  };

  const en = runScript("en-US", nowMs);
  en.send({ type: "poolside", doc, displayAs: "remaining" });
  const remRows = byClass(en.app, "row");
  assert.deepEqual(
    remRows.map((r) => byClass(r, "row-pct")[0].textContent),
    ["60% left", "60% left"],
  );
  assert.equal(byClass(remRows[0], "bar")[0].children[0].style.width, "60%");
  assert.equal(byClass(remRows[0], "pace")[0].style.left, "75%");
  assert.equal(byClass(remRows[1], "slot")[0].style.left, "50%");
  assert.equal(byClass(remRows[1], "slot")[0].style.width, "20%");
  assert.equal(byClass(remRows[1], "slot-rem")[0].style.left, "50%");
  assert.equal(byClass(remRows[1], "slot-rem")[0].style.width, "10%");
  assert.equal(byClass(remRows[1], "stripe")[0].style.left, "60%");
  assert.equal(byClass(remRows[1], "stripe")[0].style.width, "10%");
  assert.equal(byClass(remRows[1], "slot-pace")[0].style.left, "65%");

  en.send({ type: "poolside", doc, displayAs: "used" });
  const usedRows = byClass(en.app, "row");
  assert.deepEqual(
    usedRows.map((r) => byClass(r, "row-pct")[0].textContent),
    ["40% used", "40% used"],
  );
  assert.equal(byClass(usedRows[0], "bar")[0].children[0].style.width, "40%");
  assert.equal(byClass(usedRows[0], "pace")[0].style.left, "25%");
  assert.equal(byClass(usedRows[1], "slot")[0].style.left, "30%");
  assert.equal(byClass(usedRows[1], "slot")[0].style.width, "20%");
  assert.equal(byClass(usedRows[1], "slot-rem")[0].style.left, "30%");
  assert.equal(byClass(usedRows[1], "slot-rem")[0].style.width, "10%");
  assert.equal(byClass(usedRows[1], "stripe")[0].style.left, "40%");
  assert.equal(byClass(usedRows[1], "stripe")[0].style.width, "10%");
  assert.equal(byClass(usedRows[1], "slot-pace")[0].style.left, "35%");

  // Weekly-capped 5h bar + Korean labels
  const cappedDoc = structuredClone(doc);
  cappedDoc.accounts[0].windows[0].usedPct = 20;
  cappedDoc.accounts[0].windows[0].remainingPct = 80;
  cappedDoc.accounts[0].windows[1].usedPct = 94;
  cappedDoc.accounts[0].windows[1].remainingPct = 6;
  cappedDoc.accounts[0].activity.rulers[0].slot = null as never;
  const ko = runScript("ko-KR", nowMs);
  ko.send({ type: "poolside", doc: cappedDoc, displayAs: "used" });
  const koRows = byClass(ko.app, "row");
  assert.equal(byClass(koRows[0], "reported")[0].textContent, "20% 사용됨");
  assert.equal(byClass(koRows[0], "usable")[0].textContent, " (≈30%)");
  assert.equal(byClass(koRows[0], "bar")[0].children[0].style.width, "20%");
  assert.equal(byClass(koRows[0], "stripe").length, 0);
  assert.equal(byClass(koRows[0], "blocked")[0].style.left, "50%");
  assert.equal(byClass(koRows[0], "blocked")[0].style.width, "50%");
  assert.equal(byClass(koRows[1], "row-pct")[0].textContent, "94% 사용됨");
  assert.equal(byClass(koRows[1], "slot")[0].style.left, "94%");
  assert.equal(byClass(koRows[1], "slot")[0].style.width, "6%");
  assert.equal(byClass(koRows[1], "stripe")[0].style.left, "94%");
  assert.equal(byClass(koRows[1], "stripe")[0].style.width, "6%");

  // Weekly exhausted (0% usable) hatches the entire remaining 5h tail
  const zeroUsableDoc = structuredClone(cappedDoc);
  zeroUsableDoc.accounts[0].windows[1].usedPct = 100;
  zeroUsableDoc.accounts[0].windows[1].remainingPct = 0;
  ko.send({ type: "poolside", doc: zeroUsableDoc, displayAs: "used" });
  const zeroRows = byClass(ko.app, "row");
  assert.equal(byClass(zeroRows[0], "reported")[0].textContent, "20% 사용됨");
  assert.equal(byClass(zeroRows[0], "usable")[0].textContent, " (≈0%)");
  assert.equal(byClass(zeroRows[0], "blocked")[0].style.left, "20%");
  assert.equal(byClass(zeroRows[0], "blocked")[0].style.width, "80%");

  // Remaining mode keeps existing bright usable segment without hatching
  ko.send({ type: "poolside", doc: cappedDoc, displayAs: "remaining" });
  const remCapRows = byClass(ko.app, "row");
  assert.equal(byClass(remCapRows[0], "blocked").length, 0);
  assert.equal(byClass(remCapRows[0], "slot-rem")[0].style.left, "50%");
  assert.equal(byClass(remCapRows[0], "slot-rem")[0].style.width, "30%");
});
