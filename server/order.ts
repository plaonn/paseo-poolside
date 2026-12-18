import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { orderSchema, type ViewData } from "../shared/report";

// Presentation only. Never rewrite the sampler's history to store a preference.
export function openOrder(dir: string) {
  const file = join(dir, "card-order.json");
  let keys: string[] = [];
  try {
    keys = orderSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    /* Default dashboard order until a drag is saved. */
  }
  return {
    get: () => keys,
    save(next: string[], cards: ViewData["cards"]) {
      const visible = cards.flatMap((c) => (c.orderId ? [c.orderId] : []));
      const ids = new Set(next);
      if (
        !orderSchema.safeParse(next).success ||
        next.length < 2 ||
        visible.length !== next.length ||
        !visible.every((k) => ids.has(k))
      )
        return false;
      // Retain the positions of temporarily absent reports.
      let cursor = 0;
      const merged = keys
        .map((id) => (ids.has(id) ? next[cursor++] : id))
        .concat(next.slice(cursor));
      const order = merged.length > 1024 ? next : merged;
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        const tmp = file + "." + randomUUID();
        writeFileSync(tmp, JSON.stringify(order), { mode: 0o600, flag: "wx" });
        renameSync(tmp, file);
        keys = order;
        return true;
      } catch {
        return false;
      }
    },
  };
}
