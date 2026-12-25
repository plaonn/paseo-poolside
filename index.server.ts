import { execCommand, type PluginServerContext } from "@getpaseo/plugin/server";
import { autoRefresh, display, pins } from "./shared/display";
import { openResets, resetScheduler } from "./server/reset";
import { openOrder } from "./server/order";
import { openHistory } from "./server/storage";
import { homedir } from "node:os";
import { join } from "node:path";
import { sampler } from "./server/sampler";
import { readView, saveOrder, refreshUsage } from "./shared/report";

export default function contribute(server: PluginServerContext) {
  server.registerSettings(display);
  server.registerSettings(pins);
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
  void resets.reload();
  void usage.poll();
  const timer = setInterval(() => void usage.poll(), 60000);
  return () => {
    clearInterval(timer);
    unsubscribe();
    stop.abort();
  };
}
