import { execCommand, type PluginServerContext } from "@getpaseo/plugin/server";
import { autoRefresh, display, pins, type DisplayAs } from "./shared/display";
import { buildPublicUsage } from "./shared/public-view";
import { readWebStatus, webSettings } from "./shared/web";
import { openResets, resetScheduler } from "./server/reset";
import { openOrder } from "./server/order";
import { activitySampler } from "./server/activity";
import { openHistory } from "./server/storage";
import { createWebController } from "./server/web";
import { homedir } from "node:os";
import { join } from "node:path";
import { sampler } from "./server/sampler";
import { readView, saveOrder, refreshUsage } from "./shared/report";

export default function contribute(server: PluginServerContext) {
  const displayConfig = server.registerSettings(display);
  server.registerSettings(pins);
  const webConfig = server.registerSettings(webSettings);
  const automatic = server.registerSettings(autoRefresh);
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  const dir = join(home, "plugin-data", "poolside");
  const { history, save } = openHistory(dir);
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
    () => resets?.sampled(),
  );
  // Read-only local daemon listings, taken only while the web view is listening.
  const activity = activitySampler(async (args) => {
    const { stdout } = await execCommand(
      process.env.PASEO_CLI || "paseo",
      [...args, "--home", home],
      { timeout: 30000, maxBuffer: 8 * 1024 * 1024, signal: stop.signal },
    );
    return JSON.parse(stdout);
  }, stop.signal);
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
  const order = openOrder(dir);
  let displayAs: DisplayAs = "remaining";
  let sawDisplayEvent = false;
  let sawWebEvent = false;
  const applyDisplay = (
    state: Awaited<ReturnType<typeof displayConfig.read>>,
  ) => {
    displayAs = state.status === "ready" ? state.values.displayAs : "remaining";
  };
  const web = createWebController(() =>
    // The projection drops account labels; details pass only its allowlist.
    buildPublicUsage(
      { ...usage.read(true), order: order.get() },
      displayAs,
      Date.now(),
      activity.read(),
    ),
  );
  const setWeb = async (
    values: Parameters<typeof web.apply>[0],
  ): ReturnType<typeof web.apply> => {
    const status = await web.apply(values);
    if (!status.listening) activity.clear();
    else if (!activity.read()) void activity.poll();
    return status;
  };
  const applyWeb = (state: Awaited<ReturnType<typeof webConfig.read>>) =>
    setWeb(state.status === "ready" ? state.values : null);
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
      if (!sawWebEvent && !stop.signal.aborted) return setWeb(null);
    },
  );

  server.handle(readView, ({ detail }) => ({
    ...usage.read(detail),
    order: order.get(),
  }));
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
      return await setWeb(null);
    }
  });
  void resets.reload();
  void usage.poll();
  const timer = setInterval(() => {
    void usage.poll();
    if (web.status().listening) void activity.poll();
  }, 60000);
  return async () => {
    clearInterval(timer);
    stopDisplayWatch();
    stopWebWatch();
    unsubscribe();
    stop.abort();
    await web.close();
  };
}
