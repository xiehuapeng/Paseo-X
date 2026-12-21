import type {Reading} from "../shared/quota";
export const isAgy=(id:string)=>id.startsWith("gemini-")||id.startsWith("3p-");

// Select before excluding reset windows, so an older snapshot cannot resurrect one.
export function merge(rows:Reading[], now:number) {
  const newest=new Map<string,Reading>();
  for (const row of rows) {
    if (row.at>now+30000) continue;
    const old=newest.get(row.id);
    if (!old || old.at<row.at || (old.at===row.at && row.host>old.host)) newest.set(row.id,row);
  }
  return [...newest.values()].filter(r=>r.reset===null ? now-r.at<86400000 : r.reset>now);
}

export function needsAgy(rows:Reading[]){
  return ["gemini-weekly","gemini-5h","3p-weekly","3p-5h"].some(id=>!rows.some(r=>r.id===id));
}

export function selectRows(rows:Reading[],match:{agy:boolean;codex:boolean}){
  return rows.filter(r=>isAgy(r.id)?match.agy:match.codex);
}

export function accepts(key:string,other:string) {return !!key && key===other}
export function coordinator(self:string, matched:string[]){
  return [self,...matched].sort()[0];
}
