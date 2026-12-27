// One forced refresh just after an announced 5h or weekly reset.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { cardKey, FIVE, WEEK, SKEW, type ViewData } from "../shared/report";

// Let the provider roll the window over before asking.
export const GRACE = 30000;
// Reset times this close are one announcement: clock jitter, or 5h and weekly together.
const SAME = 120000;
const KEEP = 14 * 86400000;
const MAX_DELAY = 2 ** 31 - 1;

const slot = z.object({
  card: cardKey,
  at: z.number(),
  seen: z.number(),
  done: z.boolean().optional(),
});
type Slot = z.infer<typeof slot>;
const schema = z.record(cardKey, slot);

// Holds hashed window keys and times only. A damaged file is replaced: just
// future resets are ever armed, so losing it cannot repeat a refresh.
export function openResets(dir: string) {
  const file = join(dir, "reset-v1.json");
  let slots = new Map<string, Slot>();
  let stored = "{}";
  try {
    const parsed = schema.parse(JSON.parse(readFileSync(file, "utf8")));
    slots = new Map(Object.entries(parsed));
    stored = JSON.stringify(parsed);
  } catch {
    /* Nothing announced yet. */
  }
  function save() {
    const data = JSON.stringify(Object.fromEntries(slots));
    if (data === stored) return true;
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = file + "." + randomUUID();
      writeFileSync(tmp, data, { mode: 0o600, flag: "wx" });
      renameSync(tmp, file);
      stored = data;
      return true;
    } catch {
      return false;
    }
  }
  // When each refreshable card should next be read.
  function candidates(view: ViewData) {
    // A failing poll or an errored or deferred report is left to the normal
    // poll and the host's backoff, which a forced refresh would bypass.
    if (view.failed) return [];
    return view.cards.flatMap((card) => {
      const key = card.orderId;
      if (!key || card.status === "unavailable") return [];
      const times = [...slots.values()]
        .filter((s) => s.card === key && !s.done)
        .map((s) => s.at);
      if (!times.length) return [];
      const first = Math.min(...times);
      const last = Math.max(...times.filter((t) => t <= first + SAME));
      return [{ key, at: last + GRACE }];
    });
  }
  return {
    observe(view: ViewData, now: number) {
      // Older than what a slot already holds. A stamp from ahead of the current
      // clock orders nothing: it was written while the clock ran fast.
      const stale = (observed: number, s: Slot) =>
        observed < s.seen && s.seen <= now + SKEW;
      if (view.failed) return;
      for (const [key, s] of slots) if (now - s.at > KEEP) slots.delete(key);
      for (const card of view.cards) {
        const { orderId, observed } = card;
        // Cached, deferred and pending readings announce nothing new.
        if (
          !orderId ||
          card.status !== "available" ||
          observed === null ||
          observed > now + SKEW
        )
          continue;
        const present = new Set<string>();
        for (const m of card.meters) {
          if (!m.pinKey || (m.seconds !== FIVE && m.seconds !== WEEK)) continue;
          present.add(m.pinKey);
          const known = slots.get(m.pinKey);
          if (known && stale(observed, known)) continue;
          // An untouched window has nothing to reset and may slide on each read.
          const valid =
            m.used !== null &&
            m.used > 0 &&
            m.reset !== null &&
            m.reset > observed &&
            m.reset - observed <= m.seconds * 1000 + SAME;
          const upcoming = valid && m.reset! > now;
          if (
            known &&
            m.reset !== null &&
            Math.abs(m.reset - known.at) <= SAME
          ) {
            known.seen = observed;
            if (known.done) {
              // Attempted, yet the reset is ahead again: the clock moved back.
              if (upcoming && now < known.at) {
                delete known.done;
                known.at = m.reset;
              }
            } else if (observed < known.at) {
              if (valid) known.at = m.reset;
              else slots.delete(m.pinKey);
            }
            // A later reading still showing the old reset has not verified it.
          } else if (upcoming)
            slots.set(m.pinKey, {
              card: orderId,
              at: m.reset!,
              seen: observed,
            });
          else slots.delete(m.pinKey);
        }
        for (const [key, s] of slots)
          if (s.card === orderId && !present.has(key) && !stale(observed, s))
            slots.delete(key);
      }
      save();
    },
    next(view: ViewData) {
      const times = candidates(view).map((c) => c.at);
      return times.length ? Math.min(...times) : undefined;
    },
    // Marks the attempt before it runs, so a restart cannot repeat it.
    claim(view: ViewData, now: number) {
      const due = candidates(view).find((c) => c.at <= now);
      if (!due) return;
      for (const s of slots.values())
        if (s.card === due.key && s.at <= now) s.done = true;
      return save() ? due.key : undefined;
    },
    clear() {
      slots.clear();
      save();
    },
  };
}

type Service = {
  read(detail: true): ViewData;
  busy(): Promise<unknown> | undefined;
  reset(claim: () => string | undefined): Promise<unknown> | undefined;
};

export function resetScheduler(
  resets: ReturnType<typeof openResets>,
  service: Service,
  setting: () => Promise<boolean | undefined>,
  signal: AbortSignal,
) {
  // undefined: not read yet, or unreadable. Nothing starts until it is true.
  let enabled: boolean | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  function arm() {
    clearTimeout(timer);
    if (enabled !== true || signal.aborted) return;
    const at = resets.next(service.read(true));
    if (at !== undefined)
      timer = setTimeout(
        () => void run(),
        Math.min(Math.max(at - Date.now(), 0), MAX_DELAY),
      );
  }
  function apply(value: boolean | undefined) {
    if (signal.aborted) return;
    enabled = value;
    // Turning it off forgets what was announced, so turning it on again never
    // replays a reset that passed in between.
    if (value === false) resets.clear();
    else resets.observe(service.read(true), Date.now());
    arm();
  }
  async function reload() {
    apply(await setting().catch(() => undefined));
  }
  async function run() {
    if (running) return;
    running = true;
    try {
      for (;;) {
        for (let busy; (busy = service.busy());) await busy;
        if (signal.aborted || enabled !== true) return;
        const at = resets.next(service.read(true));
        if (at === undefined || at > Date.now()) return;
        // The setting may have changed since this timer was armed.
        await reload();
        if (signal.aborted || (enabled as boolean | undefined) !== true) return;
        if (service.busy()) continue;
        const pending = service.reset(() =>
          resets.claim(service.read(true), Date.now()),
        );
        if (!pending) return;
        await pending;
      }
    } finally {
      running = false;
      arm();
    }
  }
  signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  return {
    apply,
    // After every reading. Also catches up after sleep or a clock change.
    sampled() {
      if (signal.aborted) return;
      if (enabled !== false) resets.observe(service.read(true), Date.now());
      if (enabled === undefined) void reload();
      else arm();
    },
    reload,
  };
}
