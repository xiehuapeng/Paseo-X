import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginClientContext, PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { z } from "zod";

// Paseo emits terminal provider errors as assistant messages without a provider message ID.
const connectionError = /^\[System Error\] (?:workspace routing discovery failed|stream disconnected before completion(?:: [^\r\n]+)?)(?:$|\r?\n\r?\ncode: )/;

export function addModelError(client: PluginClientContext) {
  const kind = "model-connection-error";
  const renderer = client.addTimelineRenderer({
    kind, version: 1, schema: z.string(), Component: ModelError,
  });
  const transform = client.addTimelineTransformer({
    id: kind, query: { itemType: "assistant_message" },
    transform({ item }) {
      if (item.messageId || !connectionError.test(item.text)) return;
      return { items: [{ type: "plugin", kind, version: 1, data: item.text }] };
    },
  });
  return async () => { await transform(); await renderer(); };
}

function ModelError({ item, theme, layout }: PluginTimelineItemProps<string>) {
  const [open, setOpen] = useState(false);
  const c = theme.colors;
  return <View>
    <Pressable accessibilityRole="button" accessibilityState={{expanded:open}}
      accessibilityHint={open ? "收起错误原文" : "查看错误原文"}
      onPress={() => setOpen(!open)}
      style={{flexDirection:"row", alignItems:"center", gap:6, minHeight:layout.compact ? 44 : 32}}>
      <Text style={{flexShrink:1, color:c.statusDanger, fontSize:theme.fontSize?.content ?? 15}}>
        模型连接失败，请稍后在此会话重试
      </Text>
      <Icon name={open ? "ChevronUp" : "ChevronDown"} size={15} color={c.statusDanger} />
    </Pressable>
    {open && <Text selectable style={{color:c.foreground, fontSize:theme.fontSize?.code ?? 13}}>{item.data}</Text>}
  </View>;
}
