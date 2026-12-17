import type { PluginClientContext } from "@getpaseo/plugin/client";
import { SessionSidebar } from "./client/sidebar";
import { InboxCard } from "./client/inbox";
import { inboxItem } from "./shared/inbox";

export default function contribute(client: PluginClientContext) {
  const sidebar = client.addSidebarView({
    id: "sessions",
    title: "会话导航",
    Component: SessionSidebar,
  });
  const inbox = client.addTimelineRenderer({
    kind: "muse-inbox", version: 1, schema: inboxItem, Component: InboxCard,
  });
  return async () => { await inbox(); await sidebar(); };
}
