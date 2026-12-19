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

test("used mode mirrors 5h pace, weekly ruler, active slot and labels while keeping remaining mode unchanged", () => {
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

test("an aged reading keeps weekly cuts and its popup, without the active slot or a forecast", () => {
  const at = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  const account = (canEstimate: boolean, fiveExpired = false) => ({
    source: "codex",
    orderId: "a",
    name: "Codex",
    status: "available",
    retained: false,
    canEstimate,
    forecastAt: iso(at - 1500000),
    observedAt: iso(at - 1500000),
    windows: [
      {
        id: "five",
        label: "5-hour",
        durationSeconds: 18000,
        resetsAt: iso(fiveExpired ? at - 60000 : at + 9000000),
        usedPct: fiveExpired ? null : 60,
        remainingPct: fiveExpired ? null : 40,
        expired: fiveExpired,
      },
      {
        id: "week",
        label: "Weekly",
        durationSeconds: 604800,
        resetsAt: iso(at + 3 * 86400000),
        runsOutAt: iso(at + 86400000),
        usedPct: 70,
        remainingPct: 30,
        expired: false,
      },
      {
        id: "month",
        label: "Monthly",
        durationSeconds: 2592000,
        resetsAt: iso(at + 9 * 86400000),
        usedPct: 10,
        remainingPct: 90,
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
          slot: null,
        },
      ],
    },
  });
  for (const [lang, measured, forecast] of [
    ["en-US", /^Last measured .+ \(25m ago\) · Use the refresh button/, /runs out/],
    ["ko-KR", /^마지막 측정 .+ \(25분 전\) · 갱신 버튼을 누르면/, /한도에 도달/],
  ] as const) {
    const ui = runScript(lang, at);
    const show = (a: unknown, displayAs = "remaining") => {
      ui.send({
        type: "poolside",
        doc: { failed: false, accounts: [a] },
        displayAs,
      });
      return byClass(ui.app, "row");
    };
    const lines = (row: Node) =>
      byClass(row, "act-detail-line").map((n) => n.textContent);
    const cuts = (row: Node) =>
      byClass(row, "cut").map((n) => n.style.left);

    const live = show(account(true));
    assert.equal(byClass(live[1], "slot").length, 1);
    assert.match(byClass(live[1], "sub")[0].textContent, forecast);
    assert.ok(live.every((row) => lines(row).length > 0));
    assert.doesNotMatch(lines(live[1]).join(), measured);

    for (const mode of ["remaining", "used"]) {
      for (const expired of [false, true]) {
        const aged = show(account(false, expired), mode);
        assert.deepEqual(
          cuts(aged[1]),
          mode === "used"
            ? ["10%", "30%", "50%", "90%"]
            : ["10%", "50%", "70%", "90%"],
        );
        for (const mark of ["slot", "slot-rem", "stripe", "slot-pace", "pace", "usable"])
          assert.equal(aged.flatMap((r) => byClass(r, mark)).length, 0, mark);
        assert.doesNotMatch(byClass(aged[1], "sub")[0].textContent, forecast);
        for (const row of aged) assert.match(lines(row).at(-1)!, measured);
      }
    }
  }
});

test("drag reorder keeps shifted slot across release jitter and lost pointer capture", () => {
  type Listener = (ev: Record<string, unknown>) => void;
  type Node = {
    tag: string;
    className: string;
    textContent: string;
    style: Record<string, string>;
    attrs: Record<string, string>;
    children: Node[];
    dataset: Record<string, string>;
    disabled?: boolean;
    offsetHeight: number;
    top: number;
    onpointerdown?: Listener;
    onpointercancel?: Listener | null;
    onlostpointercapture?: Listener | null;
    setPointerCapture: (id: number) => void;
    getBoundingClientRect: () => { top: number; height: number };
    append: (...nodes: Node[]) => void;
    setAttribute: (k: string, v: string) => void;
    getAttribute: (k: string) => string | undefined;
    replaceChildren: () => void;
    classList: {
      add: (...c: string[]) => void;
      remove: (...c: string[]) => void;
      contains: (c: string) => boolean;
    };
    childElementCount: number;
  };
  function make(tag: string): Node {
    const classes = new Set<string>();
    const sync = (n: Node) => {
      n.className = [...classes].join(" ");
    };
    const node: Node = {
      tag,
      className: "",
      textContent: "",
      style: {},
      attrs: {},
      children: [],
      dataset: {},
      offsetHeight: 200,
      top: 0,
      setPointerCapture() {},
      getBoundingClientRect() {
        return { top: this.top, height: this.offsetHeight };
      },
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
          cs.forEach((c) => classes.add(c));
          sync(node);
        },
        remove(...cs) {
          cs.forEach((c) => classes.delete(c));
          sync(node);
        },
        contains(c) {
          return classes.has(c);
        },
      },
    };
    Object.defineProperty(node, "className", {
      get: () => [...classes].join(" "),
      set: (v: string) => {
        classes.clear();
        String(v || "")
          .split(/\s+/)
          .filter(Boolean)
          .forEach((c) => classes.add(c));
      },
    });
    return node;
  }
  const all = (root: Node): Node[] => [
    root,
    ...root.children.flatMap((c) => all(c)),
  ];
  const byClass = (root: Node, cls: string) =>
    all(root).filter((n) => n.classList.contains(cls));

  const script = dashboard.split("<script>")[1].split("</script>")[0];
  const meta = make("div");
  const app = make("div");
  const body = make("body");
  const messages: unknown[] = [];
  const winListeners = new Map<string, Set<Listener>>();
  const emitWin = (type: string, ev: Record<string, unknown>) => {
    for (const fn of [...(winListeners.get(type) ?? [])]) fn({ type, ...ev });
  };
  let nextFrame = 1;
  const context = {
    navigator: { language: "en-US" },
    document: {
      documentElement: { lang: "", style: { setProperty() {} } },
      title: "",
      body,
      createElement: make,
      createElementNS: (_ns: string, tag: string) => make(tag),
      getElementById: (id: string) => (id === "meta" ? meta : app),
      querySelector: () => null,
      querySelectorAll: (sel: string) => {
        if (sel === "#app > .card") return app.children;
        if (sel === ".grip") return byClass(app, "grip");
        if (sel === ".refresh") return byClass(app, "refresh");
        if (sel === ".pin") return byClass(app, "pin");
        return [];
      },
      addEventListener() {},
    },
    window: {
      scrollY: 0,
      innerHeight: 700,
      scrollBy() {},
      addEventListener(ev: string, fn: Listener) {
        if (!winListeners.has(ev)) winListeners.set(ev, new Set());
        winListeners.get(ev)!.add(fn);
      },
      removeEventListener(ev: string, fn: Listener) {
        winListeners.get(ev)?.delete(fn);
      },
      parent: { postMessage: (msg: unknown) => messages.push(JSON.parse(JSON.stringify(msg))) },
    },
    requestAnimationFrame: () => nextFrame++,
    cancelAnimationFrame() {},
    Date,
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

  const mkAccount = (id: string, name: string) => ({
    source: name.toLowerCase(),
    key: name.toLowerCase(),
    orderId: id,
    name,
    status: "available",
    retained: false,
    canEstimate: false,
    windows: [],
    activity: { rulers: [] },
  });
  const layoutCards = () => {
    const heights = [200, 200, 320];
    let top = 12;
    app.children.forEach((c, i) => {
      c.offsetHeight = heights[i] ?? 200;
      c.top = top;
      top += c.offsetHeight + 12;
    });
  };
  const sendDoc = (order: [string, string][]) => {
    emitWin("message", {
      data: {
        type: "poolside",
        doc: { failed: false, accounts: order.map(([id, n]) => mkAccount(id, n)) },
        displayAs: "remaining",
      },
    });
    layoutCards();
  };
  const names = () => byClass(app, "name").map((n) => n.textContent);

  const A = "a".repeat(64),
    B = "b".repeat(64),
    C = "c".repeat(64);
  sendDoc([
    [A, "Claude"],
    [B, "Codex"],
    [C, "Antigravity"],
  ]);
  messages.length = 0;

  // 1) Drag Card 1 (top=224) up by 114px so top=110 crosses Card 0 mid=112 by 2px,
  //    then jitter down 10px (top=120, still within hysteresis) and release on window
  //    even without pointerup firing directly on grip.
  const grip1 = byClass(app, "grip")[1];
  grip1.onpointerdown!({ button: 0, isPrimary: true, pointerId: 1, clientY: 250 });
  emitWin("pointermove", { pointerId: 1, pointerType: "mouse", buttons: 1, clientY: 136 });
  assert.equal(app.children[0].style.transform, "translateY(212px)");
  // Small downward jitter on release should keep Card 0 shifted
  emitWin("pointermove", { pointerId: 1, pointerType: "mouse", buttons: 1, clientY: 146 });
  assert.equal(app.children[0].style.transform, "translateY(212px)");
  // Lost pointer capture must not abort before pointerup
  grip1.onlostpointercapture?.({ type: "lostpointercapture", pointerId: 1 });
  emitWin("pointerup", { pointerId: 1, clientY: 146 });
  assert.deepEqual(names(), ["Codex", "Claude", "Antigravity"]);
  assert.deepEqual(messages, [{ order: [B, A, C] }]);

  // 2) Deliberately moving back down past hysteresis restores the original slot
  layoutCards();
  messages.length = 0;
  const grip1b = byClass(app, "grip")[1];
  grip1b.onpointerdown!({ button: 0, isPrimary: true, pointerId: 2, clientY: 250 });
  emitWin("pointermove", { pointerId: 2, pointerType: "mouse", buttons: 1, clientY: 136 });
  assert.equal(app.children[0].style.transform, "translateY(212px)");
  emitWin("pointermove", { pointerId: 2, pointerType: "mouse", buttons: 1, clientY: 170 });
  assert.equal(app.children[0].style.transform, "");
  emitWin("pointerup", { pointerId: 2, clientY: 170 });
  assert.deepEqual(names(), ["Codex", "Claude", "Antigravity"]);
  assert.deepEqual(messages, []);

  // 3) pointercancel aborts without reordering
  layoutCards();
  const grip1c = byClass(app, "grip")[1];
  grip1c.onpointerdown!({ button: 0, isPrimary: true, pointerId: 3, clientY: 250 });
  emitWin("pointermove", { pointerId: 3, pointerType: "mouse", buttons: 1, clientY: 136 });
  emitWin("pointercancel", { pointerId: 3 });
  assert.deepEqual(names(), ["Codex", "Claude", "Antigravity"]);
  assert.deepEqual(messages, []);
});

test("drop animates dragged card into its target slot before committing reorder", () => {
  type Listener = (ev: Record<string, unknown>) => void;
  type Node = {
    tag: string;
    className: string;
    textContent: string;
    style: Record<string, string>;
    attrs: Record<string, string>;
    children: Node[];
    dataset: Record<string, string>;
    disabled?: boolean;
    offsetHeight: number;
    top: number;
    listeners: Map<string, Set<Listener>>;
    onpointerdown?: Listener;
    onpointercancel?: Listener | null;
    setPointerCapture: (id: number) => void;
    getBoundingClientRect: () => { top: number; height: number };
    addEventListener: (ev: string, fn: Listener) => void;
    removeEventListener: (ev: string, fn: Listener) => void;
    append: (...nodes: Node[]) => void;
    setAttribute: (k: string, v: string) => void;
    getAttribute: (k: string) => string | undefined;
    replaceChildren: () => void;
    classList: {
      add: (...c: string[]) => void;
      remove: (...c: string[]) => void;
      contains: (c: string) => boolean;
    };
    childElementCount: number;
  };
  function make(tag: string): Node {
    const classes = new Set<string>();
    const node: Node = {
      tag,
      className: "",
      textContent: "",
      style: {},
      attrs: {},
      children: [],
      dataset: {},
      offsetHeight: 200,
      top: 0,
      listeners: new Map(),
      setPointerCapture() {},
      getBoundingClientRect() {
        return { top: this.top, height: this.offsetHeight };
      },
      addEventListener(ev, fn) {
        if (!this.listeners.has(ev)) this.listeners.set(ev, new Set());
        this.listeners.get(ev)!.add(fn);
      },
      removeEventListener(ev, fn) {
        this.listeners.get(ev)?.delete(fn);
      },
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
          cs.forEach((c) => classes.add(c));
        },
        remove(...cs) {
          cs.forEach((c) => classes.delete(c));
        },
        contains(c) {
          return classes.has(c);
        },
      },
    };
    Object.defineProperty(node, "className", {
      get: () => [...classes].join(" "),
      set: (v: string) => {
        classes.clear();
        String(v || "")
          .split(/\s+/)
          .filter(Boolean)
          .forEach((c) => classes.add(c));
      },
    });
    return node;
  }
  const all = (root: Node): Node[] => [
    root,
    ...root.children.flatMap((c) => all(c)),
  ];
  const byClass = (root: Node, cls: string) =>
    all(root).filter((n) => n.classList.contains(cls));

  const script = dashboard.split("<script>")[1].split("</script>")[0];
  const meta = make("div");
  const app = make("div");
  const body = make("body");
  const messages: unknown[] = [];
  const winListeners = new Map<string, Set<Listener>>();
  const emitWin = (type: string, ev: Record<string, unknown>) => {
    for (const fn of [...(winListeners.get(type) ?? [])]) fn({ type, ...ev });
  };
  let nextTimer = 1;
  const timers = new Map<number, () => void>();
  const context = {
    navigator: { language: "en-US" },
    document: {
      documentElement: { lang: "", style: { setProperty() {} } },
      title: "",
      body,
      createElement: make,
      createElementNS: (_ns: string, tag: string) => make(tag),
      getElementById: (id: string) => (id === "meta" ? meta : app),
      querySelector: () => null,
      querySelectorAll: (sel: string) => {
        if (sel === "#app > .card") return app.children;
        if (sel === ".grip") return byClass(app, "grip");
        if (sel === ".refresh") return byClass(app, "refresh");
        if (sel === ".pin") return byClass(app, "pin");
        return [];
      },
      addEventListener() {},
    },
    window: {
      scrollY: 0,
      innerHeight: 700,
      scrollBy() {},
      addEventListener(ev: string, fn: Listener) {
        if (!winListeners.has(ev)) winListeners.set(ev, new Set());
        winListeners.get(ev)!.add(fn);
      },
      removeEventListener(ev: string, fn: Listener) {
        winListeners.get(ev)?.delete(fn);
      },
      parent: { postMessage: (msg: unknown) => messages.push(JSON.parse(JSON.stringify(msg))) },
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    setTimeout: (fn: () => void) => {
      const id = nextTimer++;
      timers.set(id, fn);
      return id;
    },
    clearTimeout: (id: number) => {
      timers.delete(id);
    },
    Date,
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

  const mkAccount = (id: string, name: string) => ({
    source: name.toLowerCase(),
    key: name.toLowerCase(),
    orderId: id,
    name,
    status: "available",
    retained: false,
    canEstimate: false,
    windows: [],
    activity: { rulers: [] },
  });
  const layoutCards = (heights: number[]) => {
    let top = 12;
    app.children.forEach((c, i) => {
      c.offsetHeight = heights[i];
      c.top = top;
      top += c.offsetHeight + 12;
    });
  };
  const A = "a".repeat(64),
    B = "b".repeat(64),
    C = "c".repeat(64);
  emitWin("message", {
    data: {
      type: "poolside",
      doc: {
        failed: false,
        accounts: [
          mkAccount(A, "Claude"),
          mkAccount(B, "Codex"),
          mkAccount(C, "Antigravity"),
        ],
      },
      displayAs: "remaining",
    },
  });
  layoutCards([200, 200, 320]);
  messages.length = 0;

  // Drag Card 1 (top=224, h=200) up by 120px (top=104 < mid=112), release:
  // should settle to tops[0] - tops[1] = -212px before committing.
  const card1 = app.children[1];
  const grip1 = byClass(app, "grip")[1];
  grip1.onpointerdown!({ button: 0, isPrimary: true, pointerId: 1, clientY: 250 });
  emitWin("pointermove", { pointerId: 1, pointerType: "mouse", buttons: 1, clientY: 130 });
  emitWin("pointerup", { pointerId: 1, clientY: 130 });
  assert.equal(card1.classList.contains("dragging"), false);
  assert.equal(card1.classList.contains("settling"), true);
  assert.equal(card1.style.transform, "translateY(-212px)");
  assert.equal(app.children[0].style.transform, "translateY(212px)");
  assert.deepEqual(messages, []);
  for (const fn of [...(card1.listeners.get("transitionend") ?? [])]) {
    fn({ target: card1, propertyName: "transform" });
  }
  assert.deepEqual(
    byClass(app, "name").map((n) => n.textContent),
    ["Codex", "Claude", "Antigravity"],
  );
  assert.deepEqual(messages, [{ order: [B, A, C] }]);

  // Drag Card 0 (top=12, h=200) down past Card 2 (top=436, h=320):
  // exact targetOffset for unequal heights = 436 + 320 - 12 - 200 = 544px.
  layoutCards([200, 200, 320]);
  messages.length = 0;
  const card0 = app.children[0];
  const grip0 = byClass(app, "grip")[0];
  grip0.onpointerdown!({ button: 0, isPrimary: true, pointerId: 2, clientY: 40 });
  emitWin("pointermove", { pointerId: 2, pointerType: "mouse", buttons: 1, clientY: 440 });
  emitWin("pointerup", { pointerId: 2, clientY: 440 });
  assert.equal(card0.classList.contains("settling"), true);
  assert.equal(card0.style.transform, "translateY(544px)");
  assert.equal(app.children[1].style.transform, "translateY(-212px)");
  assert.equal(app.children[2].style.transform, "translateY(-212px)");
  for (const fn of [...(card0.listeners.get("transitionend") ?? [])]) {
    fn({ target: card0, propertyName: "transform" });
  }
  assert.deepEqual(
    byClass(app, "name").map((n) => n.textContent),
    ["Claude", "Antigravity", "Codex"],
  );
  assert.deepEqual(messages, [{ order: [A, C, B] }]);
});
