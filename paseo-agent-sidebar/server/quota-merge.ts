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

const minute=60000;
export type Observation={at:number;reset:number|null};
export type Trigger="auto"|"panel"|"agy";

// Keep the next reset even after merge has hidden the expired window.
export function observation(at:number,resets:number[]):Observation{
  const next=resets.filter(t=>t>at);
  return {at,reset:next.length?Math.min(...next):null};
}

export function due(last:Observation|undefined,trigger:Trigger,active:boolean,now:number){
  if(!last)return true;
  const age=now-last.at;
  if(age<minute)return false;
  if(trigger==="agy" || (last.reset!==null && last.reset<=now))return true;
  return age>=(trigger==="panel"?15:active?30:120)*minute;
}

export class RefreshGate{
  private pending?:Promise<void>;
  private failures=0;
  failedAt=0;
  run(trigger:Trigger,query:()=>Promise<void>,now=Date.now){
    if(this.pending)return this.pending;
    const wait=trigger==="agy"?1:[5,15,30][Math.min(2,this.failures-1)];
    if(this.failures && now()-this.failedAt<wait*minute)return Promise.resolve();
    this.pending=query().then(()=>{
      this.failedAt=this.failures=0;
    },()=>{
      this.failedAt=now();
      this.failures++;
    }).finally(()=>{this.pending=undefined});
    return this.pending;
  }
}

export function selectRows(rows:Reading[],match:{agy:boolean;codex:boolean}){
  return rows.filter(r=>isAgy(r.id)?match.agy:match.codex);
}

export function accepts(key:string,other:string) {return !!key && key===other}
export function coordinator(self:string, matched:string[]){
  return [self,...matched].sort()[0];
}
