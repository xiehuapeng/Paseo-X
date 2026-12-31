import { defineRpc, defineSettings, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { codexActivity, codexChecks, doubaoGaps, health } from "./sync.ts";

const host = z.object({ hostId: z.string().min(1) });
const target = host.extend({
  kind: z.enum(["agent", "project", "workspace"]), id: z.string().min(1),
  provider: z.string().min(1).optional(),
});
export type Target = z.infer<typeof target>;
export const emptyProjectArchive = defineSettings({
  id: "empty-project-archive", version: 1, scope: "host",
  schema: z.object({ items: z.array(target.pick({hostId:true,id:true})).default([]) }),
});
export const marker = target.extend({
  bucket: z.enum(["hidden","archive","trash"]), at: z.string(),
  name: z.string(), due: z.string().optional(), held: z.boolean().optional(),
});
export type Marker = z.infer<typeof marker>;
const row = marker.extend({
  bucket:z.enum(["hidden","archive","trash","native"]), source:z.enum(["codex","agydesktop"]).optional(),
});
export const manage = defineRpc({
  name: "sidebar.manage",
  input: target.extend({
    action: z.enum(["preview","hide","archive","native","delete","restore","purge"]),
    revision: z.string().optional(), confirmNative: z.boolean().optional(),
  }),
  output: z.object({
    revision: z.string(), name: z.string(), path: z.string(), archived: z.boolean(),
    sessions: z.number(), workspaces: z.number(), terminals: z.number(), busy: z.boolean(),
    providers: z.array(z.string()), canArchive: z.boolean(), canSync: z.boolean(),
    casual: z.boolean(), assigned: z.string().optional(),
    choices: z.array(z.object({id:z.string(),name:z.string(),path:z.string()})).optional(),
    linked: z.number(), worktree: z.boolean(), entry: marker.optional(),
  }),
});
export const archives = defineRpc({
  name:"sidebar.archives", input:host.extend({includeAgy:z.boolean().optional()}), output:z.object({rows:z.array(row)}),
});
export const view = defineRpc({
  name:"sidebar.view", input:host, output:z.object({
    items:z.array(target.extend({bucket:marker.shape.bucket})), sync:health.optional(), codexChecks:codexChecks.optional(),
    codexActivity:codexActivity.optional(), doubaoPartial:z.array(z.string()).optional(), doubaoGaps:doubaoGaps.optional(),
  }),
});
const requestId=z.number().int().positive();
export const historyUpdates = defineSubscription({
  name:"sidebar.history", input:z.object({}),
  event:z.object({activity:codexActivity,manual:requestId.optional()}),
});
export const syncNow = defineRpc({
  name:"sidebar.sync-now",
  input:host.extend({requestId:requestId.optional()}),
  output:z.discriminatedUnion("state",[
    z.object({state:z.literal("pending"),requestId}),
    z.object({state:z.enum(["done","failed","unavailable"])}),
  ]),
});
export const casual = defineRpc({
  name:"sidebar.casual", input:host, output:z.object({id:z.string()}),
});
export const assign = defineRpc({
  name:"sidebar.assign",
  input:host.extend({id:z.string().min(1),projectId:z.string().min(1).nullable(),revision:z.string()}),
  output:z.object({id:z.string()}),
});
