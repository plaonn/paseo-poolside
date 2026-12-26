// Running foreground/background agent counts for the loopback web view, adapted
// from paseo-usage-dashboard collector/collect.py (MIT, see NOTICE). Only the
// aggregate below is kept in memory; names, IDs, paths and workspaces are
// discarded as soon as a listing has been counted.
import type { ActivitySnapshot, Running, RunningDetail } from "../shared/activity";
import { publicModel, publicThinking } from "../shared/public-labels";

type Json = Record<string, unknown>;
const record = (v: unknown): v is Json => typeof v === "object" && v !== null;

export function countRunning(
  agents: unknown,
  workspaces: unknown,
): Map<string, Running | null> {
  if (!Array.isArray(agents) || !Array.isArray(workspaces))
    throw new Error("Invalid activity list");
  const background = new Map<string, boolean>();
  for (const w of workspaces) {
    if (
      record(w) &&
      typeof w.workspaceId === "string" &&
      typeof w.background === "boolean"
    )
      background.set(w.workspaceId, w.background);
  }
  const found = new Map<string, Map<string, RunningDetail>>();
  const unknown = new Set<string>();
  for (const agent of agents) {
    if (!record(agent) || agent.status !== "running") continue;
    const raw = String(agent.provider ?? "").trim();
    const slash = raw.indexOf("/");
    const provider = slash < 0 ? raw : raw.slice(0, slash);
    // BG if either the agent or its workspace says so; FG only if both say no.
    const workspace =
      typeof agent.workspaceId === "string"
        ? background.get(agent.workspaceId)
        : undefined;
    const bg =
      agent.background === true
        ? true
        : agent.background === false
          ? workspace
          : undefined;
    if (bg === undefined) {
      unknown.add(provider);
      continue;
    }
    const kind = bg ? "bg" : "fg";
    const model = slash < 0 ? undefined : publicModel(raw.slice(slash + 1));
    const thinking = publicThinking(agent.thinking);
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
  return result;
}

export function activitySampler(
  run: (args: string[]) => Promise<unknown>,
  signal: AbortSignal,
) {
  let snapshot: ActivitySnapshot | null = null;
  let polling: Promise<void> | undefined;
  let generation = 0;
  async function sample(started: number) {
    try {
      const agents = await run(["ls", "--global", "--background", "--json"]);
      const workspaces = await run([
        "workspace",
        "ls",
        "--background",
        "--json",
      ]);
      if (signal.aborted || started !== generation) return;
      snapshot = {
        sampledAt: Date.now(),
        providers: countRunning(agents, workspaces),
      };
    } catch {
      // The previous sample stays until it ages out.
    }
  }
  return {
    read: () => snapshot,
    poll(): Promise<void> {
      if (signal.aborted) return Promise.resolve();
      polling ??= sample(generation).finally(() => {
        polling = undefined;
      });
      return polling;
    },
    clear() {
      generation++;
      snapshot = null;
    },
  };
}
