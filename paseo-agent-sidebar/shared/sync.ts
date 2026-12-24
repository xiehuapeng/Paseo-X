import { z } from "zod";

export const codexChecks = z.record(z.string(),z.enum(["matched","busy","settling","pending","retry","review"]));
export type CodexChecks = z.infer<typeof codexChecks>;
export const syncMaxAge = 300;

export const health = z.object({
  status:z.enum(["ok","recovered","manual","legacy","stale","host","state","storage","partial","unreadable"]),
  lastSuccess:z.number().nullable(),
  pending:z.object({
    retry:z.number(), review:z.number(), busy:z.number(), writerBusy:z.number(),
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
