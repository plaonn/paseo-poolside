import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const scale = z.object({
  size: z.number(),
  low: z.number(),
  high: z.number(),
  quality: z.enum(["weak", "preliminary", "precise"]),
  openLow: z.number().optional(),
  openHigh: z.number().optional(),
  anchor: z.number().nullable(),
  shortReset: z.number().nullable(),
});
export type Scale = z.infer<typeof scale>;
const meter = z.object({
  id: z.string(),
  paired: z.string().optional(),
  remaining: z.number().nullable(),
  runsOut: z.number().nullable(),
  tone: z.string().optional(),
  label: z.string(),
  seconds: z.number().nullable(),
  reset: z.number().nullable(),
  used: z.number().nullable(),
  scale: scale.nullable(),
  count: z.number(),
});
export type Meter = z.infer<typeof meter>;
const cardKey = z.string().regex(/^[a-f0-9]{64}$/);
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
  checked: z.number().nullable(),
  failed: z.boolean(),
  storageError: z.boolean(),
  cards: z.array(
    z.object({
      title: z.string(),
      orderId: cardKey.optional(),
      source: z.string().optional(),
      plan: z.string().optional(),
      icon: z.string().optional(),
      successful: z.number().nullable().optional(),
      problem: z.string().optional(),
      balances: z
        .array(z.object({ label: z.string(), remaining: z.number() }))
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
  input: z.object({}),
  output: view,
});
export const FIVE = 18000,
  WEEK = 604800,
  FRESH = 1200000,
  SKEW = 60000;
export function fresh(t: number | null, now: number) {
  return t !== null && now - t <= FRESH && t <= now + SKEW;
}
