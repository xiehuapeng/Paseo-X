/// <reference lib="dom" />
import { useEffect, useRef } from "react";
import { AppState, Dimensions, View } from "react-native";
import {
  useAgent, useRpc, useWorkspaceLayout,
  type PluginTimelineItemProps, type PluginWorkspaceLayoutState,
} from "@getpaseo/plugin/client";
import { Markdown } from "@getpaseo/plugin/client/ui";
import type { z } from "zod";
import { inboxRead, type inboxItem } from "../shared/inbox";

type Props = PluginTimelineItemProps<z.infer<typeof inboxItem>>;

function focusedChat(state: PluginWorkspaceLayoutState, agentId: string) {
  const tab = state.tabs.find(t => t.id === state.focusedTabId);
  return tab?.panelId === "paseo/agent" && tab.params.agentId === agentId;
}

export function InboxCard({ agentId, host, item: { data }, layout }: Props) {
  const workspace = useAgent(agentId, a =>
    a.hostId === host.id && a.provider === "museai" && a.metadata.museUnread === data.id ? a.workspaceId : null);
  const ref = useRef<View>(null);
  return <View ref={ref} collapsable={false}>
    <Markdown>{data.text}</Markdown>
    {workspace && <ReadReceipt workspace={workspace} agentId={agentId} id={data.id}
      card={ref} web={layout.platform === "web"} />}
  </View>;
}

// A timeline row can be mounted in a background tab or outside the scroll viewport.
function ReadReceipt({ workspace, agentId, id, card, web }: {
  workspace: string; agentId: string; id: string; card: React.RefObject<View | null>; web: boolean;
}) {
  const focused = useWorkspaceLayout(workspace, state => focusedChat(state, agentId));
  const mark = useRpc(inboxRead);
  useEffect(() => {
    const node = card.current;
    if (!focused || !node) return;
    let sent = false, disposed = false;
    function seen() {
      if (sent || disposed || AppState.currentState !== "active") return;
      sent = true;
      void mark({ agentId, id }).catch(() => { sent = false; });
    }
    if (web) {
      let visible = false;
      function check() { if (visible && document.hasFocus()) seen(); }
      const observer = new IntersectionObserver(([entry]) => {
        visible = entry.isIntersecting && entry.intersectionRatio > 0;
        check();
      });
      observer.observe(node as unknown as Element);
      window.addEventListener("focus", check);
      return () => { disposed = true; observer.disconnect(); window.removeEventListener("focus", check); };
    }
    function checkPosition() {
      if (sent || disposed || AppState.currentState !== "active") return;
      card.current?.measureInWindow((x, y, width, height) => {
        const screen = Dimensions.get("window");
        if (width > 0 && height > 0 && x + width > 0 && x < screen.width && y + height > 0 && y < screen.height) seen();
      });
    }
    checkPosition();
    // Native timelines preload rows below the visible area before scrolling.
    const timer = setInterval(checkPosition, 1000);
    const subscription = AppState.addEventListener("change", checkPosition);
    return () => { disposed = true; clearInterval(timer); subscription.remove(); };
  }, [focused, agentId, id, web, card, mark]);
  return null;
}
