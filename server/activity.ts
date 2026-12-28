// Running foreground/background agent counts, adapted from
// paseo-usage-dashboard collector/collect.py (MIT, see NOTICE). Only the
// aggregate is kept in memory; names, IDs, paths and workspaces are discarded as
// soon as a listing has been counted.
//
// There is no timer. Listings run through the SDK API of the lifecycle hook or
// plugin RPC that asked for them, and finish before that call returns: the API
// is never kept, and no subscription is opened.
import type { PluginHookContext } from "@getpaseo/plugin/server";
import type {
  ActivitySnapshot,
  Running,
  RunningDetail,
} from "../shared/activity";
import { publicModel, publicThinking } from "../shared/public-labels";

export const ACTIVITY_REREAD_MS = 60000;
const PAGE = 200;
const MAX_PAGES = 25;

export type ActivityApi = Pick<PluginHookContext["paseo"], "agents" | "workspaces">;

type Json = Record<string, unknown>;
const record = (v: unknown): v is Json => typeof v === "object" && v !== null;
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

// `agents` and `workspaces` are SDK snapshots. The wire carries an agent's and a
// workspace's `background` only when set.
export function countRunning(
  agents: unknown[],
  workspaces: unknown[],
): Record<string, Running | null> {
  const background = new Map<string, boolean>();
  for (const w of workspaces) {
    if (record(w) && typeof w.id === "string")
      background.set(w.id, w.background === true);
  }
  const found = new Map<string, Map<string, RunningDetail>>();
  const unknown = new Set<string>();
  for (const agent of agents) {
    if (!record(agent) || agent.status !== "running") continue;
    const provider = text(agent.provider);
    // BG if either the agent or its workspace says so; FG only if both say no.
    const bg =
      agent.background === true
        ? true
        : typeof agent.workspaceId === "string"
          ? background.get(agent.workspaceId)
          : undefined;
    if (bg === undefined) {
      unknown.add(provider);
      continue;
    }
    const kind = bg ? "bg" : "fg";
    // The same model and thinking the CLI listing shows.
    const runtime = record(agent.runtimeInfo)
      ? text(agent.runtimeInfo.model)
      : "";
    const configured = text(agent.model);
    const model = publicModel(
      runtime || (configured.toLowerCase() === "default" ? "" : configured),
    );
    const thinking = publicThinking(agent.effectiveThinkingOptionId ?? "auto");
    const bucket = found.get(provider) ?? new Map<string, RunningDetail>();
    found.set(provider, bucket);
    const key = JSON.stringify([kind, model, thinking]);
    const item = bucket.get(key) ?? {
      kind,
      count: 0,
      ...(model && { model }),
      ...(thinking && { thinking }),
    };
    item.count++;
    bucket.set(key, item);
  }
  const result = new Map<string, Running | null>();
  for (const [provider, bucket] of found) {
    const details = [...bucket.values()].sort(
      (a, b) =>
        Number(a.kind === "bg") - Number(b.kind === "bg") ||
        b.count - a.count ||
        (a.model ?? "").localeCompare(b.model ?? "") ||
        (a.thinking ?? "").localeCompare(b.thinking ?? ""),
    );
    const total = (kind: "fg" | "bg") =>
      details.reduce((n, d) => n + (d.kind === kind ? d.count : 0), 0);
    result.set(provider, { fg: total("fg"), bg: total("bg"), details });
  }
  for (const provider of unknown) result.set(provider, null);
  return Object.fromEntries(result);
}

type Page<T> = {
  entries: T[];
  pageInfo: { nextCursor: string | null; hasMore: boolean };
};

async function all<T>(
  read: (page: { limit: number; cursor?: string }) => Promise<Page<T>>,
  wanted: () => boolean,
): Promise<T[]> {
  const entries: T[] = [];
  let cursor: string | undefined;
  for (let n = 0; n < MAX_PAGES; n++) {
    if (!wanted()) throw new Error("Activity listing abandoned");
    const result = await read({ limit: PAGE, ...(cursor && { cursor }) });
    entries.push(...result.entries);
    if (!result.pageInfo.hasMore || !result.pageInfo.nextCursor) return entries;
    cursor = result.pageInfo.nextCursor;
  }
  // A partial list would undercount.
  throw new Error("Activity listing too long");
}

async function list(api: ActivityApi, wanted: () => boolean) {
  const agents = await all(
    (page) =>
      api.agents.list({
        filter: { includeBackground: true, statuses: ["running"] },
        page,
      }),
    wanted,
  );
  const workspaces = agents.length
    ? await all(
        (page) =>
          api.workspaces.list({ filter: { includeBackground: true }, page }),
        wanted,
      )
    : [];
  return countRunning(
    agents.map((entry) => entry.agent),
    workspaces,
  );
}

export function activityTracker(signal: AbortSignal, now = Date.now) {
  let enabled = false;
  let snapshot: ActivitySnapshot | null = null;
  // Bumped on every on/off switch, so a late listing is dropped.
  let generation = 0;
  // Changes asked about, and the newest one a finished listing covers.
  let asked = 0;
  let covered = 0;
  let attemptedAt: number | null = null;
  let running: Promise<void> | undefined;
  const live = () => enabled && !signal.aborted;

  async function sample(api: ActivityApi, cancel?: AbortSignal) {
    const started = generation;
    const covers = asked;
    const wanted = () => live() && started === generation && !cancel?.aborted;
    attemptedAt = now();
    try {
      const providers = await list(api, wanted);
      if (!wanted()) return;
      snapshot = { sampledAt: now(), providers };
      covered = covers;
    } catch {
      // Something changed or a read is due: an older count can't be trusted.
      if (wanted()) snapshot = null;
    }
  }

  // Something changed. The caller's listing starts after the change, or one that
  // already did is shared.
  async function refresh(api: ActivityApi, cancel?: AbortSignal) {
    if (!live()) return;
    const ticket = ++asked;
    while (running) await running;
    if (covered >= ticket || !live() || cancel?.aborted) return;
    running = sample(api, cancel).finally(() => {
      running = undefined;
    });
    await running;
  }

  return {
    refresh,
    // A plugin client is reading. Fills the first snapshot and picks up changes
    // no hook announces, such as a workspace moved between FG and BG.
    async catchUp(api: () => ActivityApi) {
      while (running) await running;
      if (
        live() &&
        (attemptedAt === null || now() - attemptedAt >= ACTIVITY_REREAD_MS)
      )
        await refresh(api());
    },
    configure(on: boolean) {
      if (on === enabled) return;
      enabled = on;
      generation++;
      snapshot = null;
      attemptedAt = null;
    },
    // undefined: the setting is off.
    read(): ActivitySnapshot | undefined {
      if (!enabled) return undefined;
      return snapshot ?? { sampledAt: null, providers: {} };
    },
  };
}
