import { execCommand, type PluginServerContext } from "@getpaseo/plugin/server";
import { display } from "./shared/display";
import { openOrder } from "./server/order";
import { openHistory } from "./server/storage";
import { homedir } from "node:os";
import { join } from "node:path";
import { collect } from "./server/collect";
import { readView, saveOrder, type ViewData } from "./shared/report";

export default function contribute(server: PluginServerContext) {
  server.registerSettings(display);
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  const dir = join(home, "plugin-data", "poolside");
  const { history, save } = openHistory(dir);
  let view: ViewData = {
    checked: null,
    failed: false,
    storageError: false,
    cards: [],
  };
  const stop = new AbortController();
  let busy = false;
  async function sample() {
    if (busy || stop.signal.aborted) return;
    busy = true;
    try {
      const { stdout } = await execCommand(
        process.env.PASEO_CLI || "paseo",
        ["--home", home, "usage", "ls", "--json"],
        {
          timeout: 45000,
          maxBuffer: 8 * 1024 * 1024,
          signal: stop.signal,
        },
      );
      if (stop.signal.aborted) return;
      view = collect(JSON.parse(stdout), history, Date.now());
      view.storageError = !save();
    } catch {
      view = { ...view, failed: true };
    } finally {
      busy = false;
    }
  }
  const order = openOrder(dir);
  server.handle(readView, () => ({ ...view, order: order.get() }));
  server.handle(saveOrder, ({ keys }) => ({
    saved: order.save(keys, view.cards),
  }));
  void sample();
  const timer = setInterval(() => void sample(), 60000);
  return () => {
    clearInterval(timer);
    stop.abort();
  };
}
