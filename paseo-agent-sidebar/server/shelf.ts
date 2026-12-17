import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { marker, type Target } from "../shared/manage";

const saved = marker.extend({
  fingerprint:z.string(), nativeOK:z.boolean(),
  previous:z.object({bucket:z.enum(["hidden","archive"]), at:z.string()}).optional(),
});
export type Saved = z.infer<typeof saved>;
const file = join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "sidebar-state-v2.json");
export const month = 30*24*60*60*1000;

export function readShelf(): Saved[] {
  return existsSync(file) ? saved.array().parse(JSON.parse(readFileSync(file, "utf8"))) : [];
}

export function same(a:Target,b:Target) {
  return a.hostId===b.hostId && a.kind===b.kind && a.id===b.id && a.provider===b.provider;
}

export function replace(target:Target, row?:Saved, removedProject=false) {
  const rows = readShelf().filter(r=>removedProject
    ? !(r.hostId===target.hostId && r.kind==="project" && r.id===target.id)
    : !same(r,target));
  if (row) rows.push(row);
  writeFileSync(file+".tmp", JSON.stringify(rows), {mode:0o600});
  renameSync(file+".tmp",file);
}

// Both the timer and the phone can submit a change to the same host.
let tail:Promise<unknown> = Promise.resolve();
export function serialized<T>(fn:()=>Promise<T>):Promise<T> {
  const result=tail.then(fn,fn);
  tail=result.catch(()=>{});
  return result;
}
