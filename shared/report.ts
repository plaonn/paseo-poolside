import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const scale = z.object({
  size: z.number(),
  low: z.number(),
  high: z.number(),
  quality: z.enum(["weak", "preliminary", "precise"]),
  anchor: z.number().nullable(),
  shortReset: z.number().nullable(),
});
export type Scale = z.infer<typeof scale>;
const meter = z.object({
  label: z.string(),
  seconds: z.number().nullable(),
  reset: z.number().nullable(),
  used: z.number().nullable(),
  scale: scale.nullable(),
  count: z.number(),
});
export type Meter = z.infer<typeof meter>;
const view = z.object({
  checked: z.number().nullable(),
  failed: z.boolean(),
  storageError: z.boolean(),
  cards: z.array(
    z.object({
      title: z.string(),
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
