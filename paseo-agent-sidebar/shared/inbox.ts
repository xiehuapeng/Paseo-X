import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const inboxItem = z.object({ id: z.string().min(1), text: z.string() });
export const inboxRead = defineRpc({
  name: "sidebar.muse.read",
  input: z.object({ agentId: z.string().min(1), id: z.string().min(1) }),
  output: z.boolean(),
});
