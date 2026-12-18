import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const display = defineSettings({
  id: "poolside-display",
  scope: "host",
  version: 1,
  schema: z.object({ inline: z.boolean().default(false) }),
});
