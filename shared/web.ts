import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const WEB_HOST = "127.0.0.1" as const;
export const MIN_WEB_PORT = 1024;
export const MAX_WEB_PORT = 65535;
export const DEFAULT_WEB_PORT = 4787;

export const webPortSchema = z
  .number()
  .int()
  .min(MIN_WEB_PORT)
  .max(MAX_WEB_PORT);

export const webSettings = defineSettings({
  id: "poolside-web",
  scope: "host",
  version: 1,
  schema: z.object({
    enabled: z.boolean().default(false),
    port: webPortSchema.default(DEFAULT_WEB_PORT),
    // Lets other pages show the read-only page in a frame.
    allowEmbed: z.boolean().default(false),
  }),
});

export type WebSettingsValues = z.infer<typeof webSettings.schema>;

export const webStatusSchema = z.object({
  enabled: z.boolean(),
  listening: z.boolean(),
  port: z.number().int().min(1).max(MAX_WEB_PORT).nullable(),
  error: z.string().nullable(),
});

export type WebStatus = z.infer<typeof webStatusSchema>;

export const readWebStatus = defineRpc({
  name: "poolside.web-status",
  input: z.object({ retry: z.boolean().optional() }),
  output: webStatusSchema,
});

export function parseWebPort(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^[1-9]\d{3,4}$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return webPortSchema.safeParse(parsed).success ? parsed : null;
}
