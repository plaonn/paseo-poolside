import { useEffect, useRef, useState } from "react";
import {
  useRpc,
  useSettings,
  type PluginHostProps,
} from "@getpaseo/plugin/client";
import { HtmlFrame, type HtmlFrameHandle } from "@getpaseo/plugin/client/ui";
import {
  readView,
  saveOrder,
  orderSchema,
  cardKey,
  refreshUsage,
  refreshActivity,
  targetSchema,
  type ViewData,
} from "../shared/report";
import { display, pins } from "../shared/display";
import { dashboard } from "./dashboard";
import { project } from "./project";
import { changes } from "./changes";
import { activityCatchUp } from "./activity-refresh";

type Props = Pick<PluginHostProps, "host" | "theme"> & {
  onEscape: () => void;
  refreshing: boolean;
  setRefreshing: (busy: boolean) => void;
  refreshNotice?: { seq: number; ok: boolean };
};
// Last snapshot per host, so reopening the popup paints immediately.
const lastSnapshot = new Map<string, ViewData>();

export function Panel({
  theme,
  host,
  onEscape,
  refreshing,
  setRefreshing,
  refreshNotice,
}: Props) {
  const frame = useRef<HtmlFrameHandle>(null);
  const read = useRpc(readView),
    save = useRpc(saveOrder),
    refresh = useRpc(refreshUsage),
    refreshRunning = useRpc(refreshActivity);
  const selection = useSettings(pins);
  const displaySettings = useSettings(display);
  const [ready, setReady] = useState(false);
  const [snapshot, setSnapshotState] = useState<ViewData | undefined>(
    () => lastSnapshot.get(host.id),
  );
  const setSnapshot = (update: (prev?: ViewData) => ViewData | undefined) =>
    setSnapshotState((prev) => {
      const next = update(prev);
      if (next) lastSnapshot.set(host.id, next);
      return next;
    });
  const [generation, setGeneration] = useState(0);
  const pending = useRef(Promise.resolve());
  const revision = useRef(0);
  const refreshingRef = useRef(refreshing);
  refreshingRef.current = refreshing;
  const post = (fields: object) =>
    frame.current?.postMessage({ type: "poolside", ...fields });
  useEffect(() => {
    const reload = (id: string) => {
      if (id === host.id) setGeneration((n) => n + 1);
    };
    changes.add(reload);
    return () => {
      changes.delete(reload);
    };
  }, [host.id]);
  useEffect(() => {
    if (!ready) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const catchUp = activityCatchUp(() => refreshRunning({}));
    async function update() {
      const request = revision.current;
      try {
        await pending.current;
        const data = await read({ detail: true });
        if (!disposed && request === revision.current) {
          setSnapshot(() => data);
          catchUp(data);
        }
      } catch {
        if (!disposed && request === revision.current) {
          setSnapshot(
            (prev) =>
              prev && {
                ...prev,
                failed: true,
                // Counts from before a failed read are not current.
                activity: prev.activity && { sampledAt: null, providers: {} },
              },
          );
          post({ failed: true });
        }
      }
      if (!disposed) timer = setTimeout(update, 15000);
    }
    void update();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [read, refreshRunning, ready, generation]);
  const overrides =
    selection.status === "ready" ? selection.values.overrides : undefined;
  const displayAs =
    displaySettings.status === "ready"
      ? displaySettings.values.displayAs
      : "remaining";
  const estimateBasis =
    displaySettings.status === "ready"
      ? displaySettings.values.estimateBasis
      : "cumulative";
  useEffect(() => {
    if (!ready || !snapshot) return;
    post({
      doc: project(snapshot, overrides, Date.now()),
      displayAs,
      estimateBasis,
      colors: theme.colors,
      failed: snapshot.failed,
      pinsReady: !!overrides,
      pinError: selection.status === "error",
      refreshBusy: refreshing,
    });
  }, [
    snapshot,
    ready,
    overrides,
    displayAs,
    estimateBasis,
    theme.colors,
    selection.status,
    refreshing,
  ]);
  useEffect(() => {
    if (!ready || !refreshNotice) return;
    post({ refreshed: refreshNotice.ok, refreshBusy: refreshing });
  }, [ready, refreshNotice, refreshing]);

  async function message(input: unknown) {
    if (input === "ready") {
      setReady(true);
      return;
    }
    if (input === "close") {
      onEscape();
      return;
    }
    if (!input || typeof input !== "object") return;
    if ("refresh" in input) {
      const target = targetSchema.safeParse(input.refresh);
      if (!target.success || refreshingRef.current) return;
      refreshingRef.current = true;
      setRefreshing(true);
      let ok = false;
      try {
        ok = (await refresh({ target: target.data })).ok;
      } catch {}
      refreshingRef.current = false;
      setRefreshing(false);
      post({ refreshed: ok, refreshBusy: false });
      // A failed refresh may still return a retained host snapshot.
      setGeneration((n) => n + 1);
      changes.forEach((notify) => notify(host.id));
      return;
    }
    if ("pin" in input) {
      const key = cardKey.safeParse(input.pin);
      if (
        !key.success ||
        !overrides ||
        selection.status !== "ready" ||
        selection.saving
      ) {
        post({ pinSaved: false });
        return;
      }
      const keys = new Set(overrides);
      if (!keys.delete(key.data)) keys.add(key.data);
      let ok = false;
      try {
        ok = await selection.save({ overrides: [...keys] }, selection.revision);
      } catch {}
      post({ pinSaved: ok });
      if (!ok) void selection.reload();
      return;
    }
    if (!("order" in input)) return;
    const keys = orderSchema.safeParse(input.order);
    if (!keys.success) return;
    const request = ++revision.current;
    setSnapshot((prev) => prev && { ...prev, order: keys.data });
    pending.current = pending.current.then(async () => {
      let saved = false;
      try {
        saved = (await save({ keys: keys.data })).saved;
      } catch {}
      if (saved) changes.forEach((notify) => notify(host.id));
      if (!saved && request === revision.current) post({ orderError: true });
    });
  }
  return (
    <HtmlFrame
      ref={frame}
      html={dashboard}
      fill
      scrollEnabled
      onMessage={message}
    />
  );
}
