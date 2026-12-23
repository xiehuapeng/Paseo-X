import type { PluginClientContext } from "@getpaseo/plugin/client";
import { documents, videos } from "./shared/preview";
import { AgentFiles, FilesLink, FileView } from "./client/files";

export default function contribute(client:PluginClientContext) {
  const stop=[
    client.addAgentPanel({id:"outputs",title:"会话文件",icon:"FolderOpen",
      locations:["workspace","explorer"],Component:AgentFiles}),
    client.addChatFooterItem({id:"outputs-link",Component:FilesLink}),
    client.addFilePanel({id:"documents",title:"文档预览",icon:"FileText",
      files:{extensions:documents},Component:FileView}),
    client.addFilePanel({id:"videos",title:"视频播放",icon:"Film",
      files:{extensions:videos},Component:FileView}),
    client.addFilePanel({id:"photos",title:"图片预览",icon:"Image",
      files:{extensions:["bmp","tiff","tif","avif"]},Component:FileView}),
  ];
  return async()=>{for(const cleanup of stop) await cleanup();};
}
