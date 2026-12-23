import { existsSync } from "node:fs";
import { readFile, readdir, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, URL } from "node:url";

type Workspace = { workspaceId:string; cwd:string; archivedAt?:string|null };
type Agent = Workspace & { id:string; internal?:boolean; background?:boolean };
type ResultFile = { path:string; name:string; size:number; modified:number };

async function read<T>(file:string):Promise<T> {
  return JSON.parse((await readFile(file,"utf8")).replace(/^\uFEFF/,""));
}

export async function workspaceRoot(home:string, workspaceId:string):Promise<string> {
  const index = await read<Workspace[]>(join(home,"projects","workspaces.v2.json"));
  const matches = index.filter(w=>w.workspaceId===workspaceId && !w.archivedAt);
  const cwd = matches[0]?.cwd;
  if (matches.length!==1 || !cwd || !isAbsolute(cwd) || /^[\\/]{2}/.test(cwd))
    throw Error("无法定位本机工作区");
  return realpath(cwd);
}

function inside(root:string, file:string) {
  const local = relative(root,file);
  return !isAbsolute(local) && local!==".." && !local.startsWith(".."+sep);
}

export async function workspaceFile(root:string, path:string):Promise<ResultFile> {
  if (/^[\\/]{2}|[\0\r\n]/.test(path) || path.replace(/^[A-Za-z]:[\\/]/,"").includes(":"))
    throw Error("仅支持本机工作区内的文件");
  const target = resolve(root,path);
  // A Windows 8.3 alias can differ from the full path returned by realpath.
  const shortName=process.platform==="win32" && /~\d+(?:\.|[\\/]|$)/.test(target);
  if (!inside(root,target) && !shortName) throw Error("文件不在工作区内");
  const canonical = await realpath(target);
  if (!inside(root,canonical)) throw Error("文件不在工作区内");
  const info = await stat(canonical);
  if (!info.isFile()) throw Error("请选择一个文件");
  return {path:canonical,name:basename(canonical),size:info.size,modified:Math.trunc(info.mtimeMs)};
}

function assistantPaths(text:string, paths:Set<string>) {
  function link(raw:string) {
    const target = raw.trim().replace(/\s+"[^"]*"$/,"").replace(/\\([() ])/g,"$1");
    try {
      if (/^file:/i.test(target)) {
        const url = new URL(target);
        if (!url.host) paths.add(fileURLToPath(url));
      } else if (!/^[a-z][\w+.-]*:/i.test(target) || /^[a-z]:[\\/]/i.test(target)) {
        const local = decodeURIComponent(target.split(/[?#]/,1)[0]);
        if (local) paths.add(local.replace(/^\/([A-Za-z]:[\\/])/,"$1"));
      }
    } catch { /* An incomplete or malformed URI is not a file reference. */ }
  }
  // Remove consumed links before considering bare paths, including labels of external links.
  const plain = text.replace(/!?\[[^\r\n[\]]*\]\([ \t]*(?:<([^>\r\n]+)>|((?:[^()\r\n]|\([^()\r\n]*\))*))\)/g,
    (_,angle,raw)=>{link(angle ?? raw); return " ";})
    .replace(/\x60([^\x60\r\n]+)\x60/g,(_,raw)=>{link(raw);return " ";});
  const refs = /(?:^|[\s：，、"'（(<>])((?:file:\/\/\/|[a-z]:[\\/]|\.{1,2}[\\/]|[\w\u4e00-\u9fff.-]+[\\/])[^\r\n<>"'，、。；]*?\.[a-z0-9]{1,12})(?=$|[\s"'，、。；）),;<>])/gi;
  for (const match of plain.matchAll(refs)) link(match[1]);
}

function timelinePaths(home:string, agentId:string) {
  const db = new DatabaseSync(join(home,"paseo.db"),{readOnly:true});
  const paths = new Set<string>();
  try {
    // Paseo 0.22.1 stores streamed assistant text as ordered JSON chunks, separate from the row.
    const chunks = db.prepare("SELECT text_json FROM timeline_text WHERE scope_id=? AND seq_start=? ORDER BY seq");
    const rows = db.prepare(
      "SELECT r.scope_id, r.seq_start, r.item_type, json_extract(r.row,'$.item.text') AS text,"+
      " json_extract(r.row,'$.item.detail.filePath') AS file, json_extract(r.row,'$.item.detail.unifiedDiff') AS diff"+
      " FROM timeline_scopes s JOIN timeline_rows r ON s.id=r.scope_id"+
      " WHERE s.agent_id=? AND s.subagent_id IS NULL AND r.retired_by IS NULL"+
      " AND (r.item_type='assistant_message' OR (r.item_type='tool_call'"+
      " AND json_extract(r.row,'$.item.status')='completed'"+
      " AND json_extract(r.row,'$.item.detail.type') IN ('write','edit'))) ORDER BY r.seq_start DESC");
    for (const row of rows.iterate(agentId)) {
      if (row.item_type==="assistant_message") {
        const streamed = chunks.all(row.scope_id,row.seq_start).map(c=>JSON.parse(String(c.text_json))).join("");
        assistantPaths(streamed || String(row.text ?? ""),paths);
      } else {
        if (typeof row.file==="string" && row.file) paths.add(row.file);
        if (typeof row.diff==="string") {
          for (const m of row.diff.matchAll(/^(?:\+\+\+ b\/|rename to )([^\t\r\n]+)/gm)) paths.add(m[1]);
        }
      }
    }
  } finally { db.close(); }
  return paths;
}

export async function catalog(home:string, agentId:string, workspaceId?:string):Promise<{root:string;files:ResultFile[]}> {
  if (!/^[a-zA-Z0-9_-]+$/.test(agentId)) throw Error("无效的会话");
  const dir = join(home,"agents");
  const records = (await readdir(dir,{withFileTypes:true})).filter(d=>d.isDirectory())
    .map(d=>join(dir,d.name,agentId+".json")).filter(existsSync);
  if (records.length!==1) throw Error("无法定位本机会话");
  const agent = await read<Agent>(records[0]);
  if (agent.id!==agentId || !agent.workspaceId || agent.archivedAt || agent.internal || agent.background)
    throw Error("该会话不可用");
  if (workspaceId!==undefined && agent.workspaceId!==workspaceId) throw Error("会话与工作区不匹配");
  const root = await workspaceRoot(home,agent.workspaceId);
  const cwd = await realpath(agent.cwd);
  if (!inside(root,cwd)) throw Error("会话与工作区不匹配");
  const files = new Map<string,ResultFile>();
  for (const raw of timelinePaths(home,agentId)) {
    try {
      const file = await workspaceFile(root, isAbsolute(raw) ? raw : resolve(cwd,raw));
      files.set(process.platform==="win32" ? file.path.toLowerCase() : file.path,file);
    } catch { /* Moved, unreadable or out-of-workspace references are omitted. */ }
  }
  return {root,files:[...files.values()].sort((a,b)=>b.modified-a.modified)};
}
