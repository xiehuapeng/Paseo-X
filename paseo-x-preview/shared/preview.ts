import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const images = ["jpg","jpeg","png","gif","webp","tif","tiff","avif","bmp"];
export const videos = ["mp4","m4v","mov","webm","mkv","avi"];
export const documents = ["ppt","pptx","odp","doc","docx","odt","xls","xlsx","ods","pdf"];
export function format(path:string) {
  const ext=path.split(".").pop()?.toLowerCase() ?? "";
  return images.includes(ext)?"image":videos.includes(ext)?"video":documents.includes(ext)?"document":"other";
}
const workspaceId=z.string().min(1);
const file=z.object({path:z.string().min(1),name:z.string(),size:z.number(),modified:z.number()});
export type Entry = z.infer<typeof file>;
export const results=defineRpc({
  name:"outputs.list",input:z.object({workspaceId,agentId:z.string().min(1)}),
  output:z.object({root:z.string(),files:z.array(file)}),
});
const source=z.object({workspaceId,path:z.string().min(1)});
const rendered=z.object({
  pages:z.number().int(),width:z.number().optional(),height:z.number().optional(),
  image:z.string().optional(),size:z.number().optional(),mime:z.string().optional(),
  version:z.string().optional(),pending:z.boolean().optional(),error:z.string().optional(),
});
export type Rendered=z.infer<typeof rendered>;
export const preview=defineRpc({
  name:"outputs.preview",
  input:source.extend({kind:z.enum(["thumb","page","video"]),page:z.number().int().positive(),
    width:z.number().int().min(80).max(2400)}),output:rendered,
});
export const chunk=defineRpc({
  name:"outputs.bytes",
  input:source.extend({offset:z.number().int().nonnegative(),length:z.number().int().positive().max(524288),
    version:z.string().optional(),modified:z.number().optional()}),output:z.string(),
});
