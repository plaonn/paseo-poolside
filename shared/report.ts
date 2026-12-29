import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { activitySnapshot } from "./activity";

export const scale = z.object({
  size: z.number(),
  low: z.number(),
  high: z.number(),
  quality: z.enum(["weak", "preliminary", "precise"]),
  openLow: z.number().optional(),
  openHigh: z.number().optional(),
  // "measured": the opening segment began at 0% 5h usage. Otherwise back-derived.
  basis: z.enum(["measured", "derived"]).optional(),
  anchor: z.number().nullable(),
  shortReset: z.number().nullable(),
  // Optional: evidence behind this estimate. `intervals` 5h windows,
  // the latest ending at `through`; `varied` when they disagreed beyond
  // rounding and the range was widened.
  intervals: z.number().int().positive().optional(),
  through: z.number().optional(),
  varied: z.boolean().optional(),
});
export type Scale = z.infer<typeof scale>;
export const cardKey = z.string().regex(/^[a-f0-9]{64}$/);
export const targetSchema = z.union([z.literal("all"), cardKey]);
export const refreshUsage = defineRpc({
  name: "poolside.refresh",
  input: z.object({ target: targetSchema }),
  output: z.object({ ok: z.boolean() }),
});
const meter = z.object({
  id: z.string(),
  pinKey: cardKey.optional(),
  paired: z.string().optional(),
  remaining: z.number().nullable(),
  runsOut: z.number().nullable(),
  tone: z.string().optional(),
  label: z.string(),
  seconds: z.number().nullable(),
  reset: z.number().nullable(),
  used: z.number().nullable(),
  scale: scale.nullable(),
  // Optional: the same ratio from recent windows only.
  recentScale: scale.nullable().optional(),
  count: z.number(),
});
export type Meter = z.infer<typeof meter>;

export const orderSchema = z
  .array(cardKey)
  .max(1024)
  .refine((ids) => new Set(ids).size === ids.length);
export const saveOrder = defineRpc({
  name: "poolside.order",
  input: z.object({ keys: orderSchema }),
  output: z.object({ saved: z.boolean() }),
});
const view = z.object({
  order: orderSchema.optional(),
  // Absent while the activity setting is off.
  activity: activitySnapshot.optional(),
  checked: z.number().nullable(),
  failed: z.boolean(),
  storageError: z.boolean(),
  cards: z.array(
    z.object({
      accountLabel: z.string().optional(),
      cached: z.boolean().optional(),
      title: z.string(),
      orderId: cardKey.optional(),
      orderSlot: cardKey.optional(),
      source: z.string().optional(),
      plan: z.string().optional(),
      icon: z.string().optional(),
      successful: z.number().nullable().optional(),
      problem: z.string().optional(),
      balances: z
        .array(
          z.object({
            pinKey: cardKey.optional(),
            label: z.string(),
            remaining: z.number().nullable(),
            used: z.number().nullish(),
            limit: z.number().nullish(),
            unit: z.enum(["usd", "credits", "requests", "tokens"]).optional(),
            reset: z.number().nullish(),
          }),
        )
        .optional(),
      details: z
        .array(z.object({ label: z.string(), value: z.string() }))
        .optional(),
      status: z.enum(["available", "pending", "unavailable"]),
      observed: z.number().nullable(),
      meters: z.array(meter),
    }),
  ),
});
export type ViewData = z.infer<typeof view>;
export const readView = defineRpc({
  name: "poolside.view",
  input: z.object({ detail: z.boolean().optional() }),
  output: view,
});
// Optional activity refresh has its own short-lived SDK context. It must not
// delay the ordinary usage view, which always reads the shared cached state.
export const refreshActivity = defineRpc({
  name: "poolside.activity-refresh",
  input: z.object({}),
  output: z.object({}),
});
export const FIVE = 18000,
  WEEK = 604800,
  FRESH = 1200000,
  SKEW = 60000;
export function fresh(t: number | null, now: number) {
  return t !== null && now - t <= FRESH && t <= now + SKEW;
}
