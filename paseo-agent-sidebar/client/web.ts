import { Platform } from "react-native";

export function contextMenu(open: (()=>void) | null) {
  if (Platform.OS!=="web" || !open) return {};
  return {onContextMenu(event:{preventDefault():void;stopPropagation():void}) {
    event.preventDefault();
    event.stopPropagation();
    open();
  }};
}
