import {defineRpc} from "@getpaseo/plugin";
import {z} from "zod";

export const provider=z.enum(["agy","codex"]);
export type Service=z.infer<typeof provider>;
export const reading=z.object({
  id:z.enum(["gemini-weekly","gemini-5h","3p-weekly","3p-5h","weekly","five_hour"]),
  pct:z.number().min(0).max(100), at:z.number().int().positive(), reset:z.number().int().positive().nullable(),
  host:z.string().min(1).max(128), source:z.enum(["本机采样","官方","Codex"]),
});
export type Reading=z.infer<typeof reading>;
export const action=z.enum(["read","wake","open","agy","codex"]);
const rows=z.array(reading).max(10);
export const quotaView=defineRpc({name:"sidebar.quota.view",input:z.object({action}),
  output:z.object({rows,peer:z.boolean(),notice:z.string(),host:z.string()})});
export const reply=z.object({rows,agy:z.boolean(),codex:z.boolean(),granted:z.boolean().optional()});
export const exchange=defineRpc({name:"sidebar.quota.pull",
  input:z.object({sender:z.string().min(1),agy:z.string(),codex:z.string(),claim:z.boolean()}),
  output:reply});
