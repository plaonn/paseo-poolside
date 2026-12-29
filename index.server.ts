import {
  execCommand,
  type PluginHookContext,
  type PluginServerContext,
} from "@getpaseo/plugin/server";
import {
  activity as activitySettings,
  autoRefresh,
  display,
  pins,
  type DisplayAs,
  type EstimateBasis,
} from "./shared/display";
import { buildPublicUsage } from "./shared/public-view";
import { readWebStatus, webSettings } from "./shared/web";
import { openResets, resetScheduler } from "./server/reset";
import { openOrder } from "./server/order";
import { activityTracker } from "./server/activity";
import { openHistory } from "./server/storage";
import { createWebController } from "./server/web";
import { homedir } from "node:os";
import { join } from "node:path";
import { sampler } from "./server/sampler";
import { readView, saveOrder, refreshUsage, refreshActivity } from "./shared/report";

// Lifecycle changes that can move a running FG/BG count.
const ACTIVITY_HOOKS = [
  "agent.create.after",
  "agent.turn.before",
  "agent.turn.after",
  "agent.close.after",
  "agent.archive.after",
  "workspace.archive.after",
] as const;

export default function contribute(server: PluginServerContext) {
  const displayConfig = server.registerSettings(display);
  server.registerSettings(pins);
  const webConfig = server.registerSettings(webSettings);
  const automatic = server.registerSettings(autoRefresh);
  const activityConfig = server.registerSettings(activitySettings);
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  const dir = join(home, "plugin-data", "poolside");
  const { history, save } = openHistory(dir);
  const order = openOrder(dir);
  const stop = new AbortController();
  let resets: ReturnType<typeof resetScheduler> | undefined;
  const usage = sampler(
    history,
    save,
    async (args) => {
      const { stdout } = await execCommand(
        process.env.PASEO_CLI || "paseo",
        ["--home", home, "usage", ...args],
        {
          timeout: 45000,
          maxBuffer: 8 * 1024 * 1024,
          signal: stop.signal,
        },
      );
      return JSON.parse(stdout);
    },
    stop.signal,
    () => {
      const current = usage.read(true);
      if (!current.failed) order.observe(current.cards);
      resets?.sampled();
    },
  );
  const activity = activityTracker(stop.signal);
  const value = (state: Awaited<ReturnType<typeof automatic.read>>) =>
    state.status === "ready" ? state.values.afterReset : undefined;
  resets = resetScheduler(
    openResets(dir),
    usage,
    async () => value(await automatic.read()),
    stop.signal,
  );
  const unsubscribe = automatic.subscribe((state) =>
    resets.apply(value(state)),
  );
  let displayAs: DisplayAs = "remaining";
  let estimateBasis: EstimateBasis = "cumulative";
  let sawDisplayEvent = false;
  let sawWebEvent = false;
  const applyDisplay = (
    state: Awaited<ReturnType<typeof displayConfig.read>>,
  ) => {
    displayAs = state.status === "ready" ? state.values.displayAs : "remaining";
    estimateBasis =
      state.status === "ready" ? state.values.estimateBasis : "cumulative";
  };
  // The one source both surfaces show: the panel over RPC, the web view over an
  // anonymized copy.
  const view = (detail?: boolean) => {
    const running = activity.read();
    return {
      ...order.apply(usage.read(detail)),
      ...(running && { activity: running }),
    };
  };
  let unhook: (() => void)[] = [];
  const applyActivity = (
    state: Awaited<ReturnType<typeof activityConfig.read>> | null,
  ) => {
    const on =
      !stop.signal.aborted && state?.status === "ready" && state.values.enabled;
    activity.configure(on);
    if (on && !unhook.length)
      unhook = ACTIVITY_HOOKS.map((name) =>
        server.addHook(
          name,
          async (_event: unknown, context: PluginHookContext) =>
            activity.refresh(context.paseo, context.signal),
        ),
      );
    else if (!on) {
      for (const remove of unhook) remove();
      unhook = [];
    }
  };
  let sawActivityEvent = false;
  const stopActivityWatch = activityConfig.subscribe((state) => {
    sawActivityEvent = true;
    applyActivity(state);
  });
  void activityConfig.read().then(
    (state) => {
      if (!sawActivityEvent && !stop.signal.aborted) applyActivity(state);
    },
    () => {},
  );
  const web = createWebController(() =>
    // The projection drops account labels; details pass only its allowlist.
    buildPublicUsage(view(true), displayAs, Date.now(), estimateBasis),
  );
  const applyWeb = (state: Awaited<ReturnType<typeof webConfig.read>>) =>
    web.apply(state.status === "ready" ? state.values : null);
  const stopDisplayWatch = displayConfig.subscribe((state) => {
    sawDisplayEvent = true;
    applyDisplay(state);
  });
  const stopWebWatch = webConfig.subscribe((state) => {
    sawWebEvent = true;
    void applyWeb(state);
  });
  void displayConfig.read().then(
    (state) => {
      if (!sawDisplayEvent && !stop.signal.aborted) applyDisplay(state);
    },
    () => {},
  );
  const initialWeb = webConfig.read().then(
    (state) => {
      if (!sawWebEvent && !stop.signal.aborted) return applyWeb(state);
    },
    () => {
      if (!sawWebEvent && !stop.signal.aborted) return web.apply(null);
    },
  );

  // Usage always answers from memory, even when an activity listing is held.
  server.handle(readView, ({ detail }) => view(detail));
  server.handle(refreshActivity, async (_input, context) => {
    // The SDK belongs to this RPC; never keep it after returning.
    await activity.catchUp(() => context.paseo);
    return {};
  });
  server.handle(refreshUsage, async ({ target }) => ({
    ok: await usage.refresh(target),
  }));
  server.handle(saveOrder, ({ keys }) => ({
    saved: order.save(keys, usage.read(true).cards),
  }));
  server.handle(readWebStatus, async ({ retry }) => {
    await initialWeb;
    if (!retry) return web.ready();
    try {
      return await applyWeb(await webConfig.read());
    } catch {
      return await web.apply(null);
    }
  });
  void resets.reload();
  void usage.poll();
  const timer = setInterval(() => void usage.poll(), 60000);
  return async () => {
    clearInterval(timer);
    stopDisplayWatch();
    stopWebWatch();
    stopActivityWatch();
    unsubscribe();
    stop.abort();
    applyActivity(null);
    await web.close();
  };
}
