import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const release = defineRpc({
  name: "sidebar.release",
  input: z.object({
    hostId: z.string().min(1), agentId: z.string().uuid(),
    action: z.enum(["check", "release"]),
  }),
  output: z.object({
    owner: z.enum(["paseo", "codex", "none", "unknown"]),
    status: z.enum(["ready", "busy", "released", "unavailable"]),
    reason: z.string().optional(),
  }),
});

export type ReleaseResult = z.infer<typeof release.output>;
