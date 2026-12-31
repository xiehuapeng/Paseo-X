import { z } from "zod";

export const codexChecks = z.record(z.string(),z.enum(["matched","busy","settling","pending","retry","review"]));
export type CodexChecks = z.infer<typeof codexChecks>;
export const codexActivity = z.record(z.string(), z.object({
  epoch:z.string().min(1), seq:z.number().int().nonnegative(),
  lastUserMessageAt:z.iso.datetime(), lastActivityAt:z.iso.datetime(),
}));
export type CodexActivity = z.infer<typeof codexActivity>;
export const doubaoGaps = z.record(z.string(),z.object({
  noQuestion:z.number().int().nonnegative(), noReply:z.number().int().nonnegative(), scheduled:z.boolean(),
}));
export type DoubaoGaps = z.infer<typeof doubaoGaps>;
export const syncMaxAge = 300;

export const health = z.object({
  status:z.enum(["ok","recovered","manual","legacy","stale","host","state","storage","partial","unreadable"]),
  lastSuccess:z.number().nullable(),
  pending:z.object({
    retry:z.number(), review:z.number(), busy:z.number(), writerBusy:z.number(),
    partial:z.number().optional(), unreadable:z.number().optional(), empty:z.number().optional(),
  }).optional(),
});
export type Health = z.infer<typeof health>;

export const syncMessage:Record<Health["status"],string> = {
  ok:"同步检查", recovered:"同步已恢复", manual:"手动同步", legacy:"最近同步",
  stale:"同步超时", host:"同步服务连接失败", state:"同步状态损坏",
  storage:"同步状态保存失败", partial:"部分同步失败", unreadable:"无法读取同步报告",
};
export const warning = (status:Health["status"]) =>
  !["ok","manual","legacy","recovered"].includes(status);
