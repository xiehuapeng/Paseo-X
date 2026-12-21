import {existsSync, readFileSync} from "node:fs";
import {homedir,hostname} from "node:os";
import {join} from "node:path";
import {z} from "zod";

const home=process.env.PASEO_HOME||join(homedir(),".paseo");
const path=join(home,"paseo-x","hosts.json");
const name=z.string().trim().min(1).max(128);
const schema=z.object({
  label:name, peers:z.array(z.object({
    id:name,label:name,ssh:z.string().regex(/^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*|127\.0\.0\.1:[1-9]\d{0,4})$/),
    share:z.boolean()
  }))
});
export function hosts(){
  if(!existsSync(path))return {label:hostname(),peers:[]};
  return schema.parse(JSON.parse(readFileSync(path,"utf8").replace(/^\uFEFF/,"")));
}
export function localEndpoint(){
  const config=join(home,"config.json");
  const listen=existsSync(config)?JSON.parse(readFileSync(config,"utf8").replace(/^\uFEFF/,"")).daemon?.listen:null;
  const port=typeof listen==="string"?listen.match(/:(\d+)$/)?.[1]:undefined;
  return "127.0.0.1:"+(port||6767);
}
export type Peer=ReturnType<typeof hosts>["peers"][number];
export const endpoint=(peer:Peer)=>peer.ssh.startsWith("127.0.0.1:")?peer.ssh:"ssh://"+peer.ssh;
export function selfId(){
  return readFileSync(join(home,"server-id"),"utf8").trim();
}
