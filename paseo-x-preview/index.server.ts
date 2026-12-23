import type { PluginServerContext } from "@getpaseo/plugin/server";
import { results, preview, chunk } from "./shared/preview";
import { createPreviewHost } from "./server/preview";

export default function contribute(server:PluginServerContext) {
  const host=createPreviewHost();
  server.handle(results,host.list);
  server.handle(preview,host.render);
  server.handle(chunk,host.read);
  return host.close;
}
