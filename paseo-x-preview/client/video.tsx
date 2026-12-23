import { useEffect, useRef, useState } from "react";
import { Pressable, Text } from "react-native";
import { HtmlFrame, type HtmlFrameHandle } from "@getpaseo/plugin/client/ui";
import { videoDocument, chunkSize } from "./video-page";

type Position = {seconds:number; rate:number; playing:boolean};
type VideoProps = {
  name: string;
  size: number;
  mime: string;
  read: (offset: number, length: number) => Promise<string>;
  fullscreen: boolean;
  onFullscreen: () => void;
  resume?: {current:Position};
};

export function Video(props: VideoProps) {
  return <Player key={JSON.stringify([props.name, props.size, props.mime])} {...props} />;
}

function Player({ size, mime, read, fullscreen, onFullscreen, resume }: VideoProps) {
  const frame = useRef<HtmlFrameHandle>(null);
  const reading = useRef<HtmlFrameHandle | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => { frame.current?.postMessage({ type: "screen", fullscreen }); }, [fullscreen]);

  async function receive(message: unknown) {
    const player = frame.current;
    if (!player || !message || typeof message !== "object") return;
    const {type, offset, length, position} = message as {
      type?:string; offset?:number; length?:number; position?:Position;
    };
    if (type === "ready") return player.postMessage({type: "start", size, mime, fullscreen, resume:resume?.current});
    if (type === "fullscreen" || type === "position") {
      if (resume && position && Number.isFinite(position.seconds) && position.seconds>=0 &&
          Number.isFinite(position.rate) && position.rate>=0.5 && position.rate<=2 && typeof position.playing==="boolean") {
        resume.current = position;
      }
      if (type === "fullscreen") onFullscreen();
      return;
    }
    if (type !== "read" || reading.current === player || typeof offset !== "number" || typeof length !== "number" ||
        !Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 ||
        length < 1 || length > chunkSize || offset + length > size) return;
    reading.current = player;
    try {
      const data = await read(offset, length);
      if (player === frame.current) player.postMessage({ type: "chunk", data });
    } catch {
      if (player === frame.current) player.postMessage({ type: "failed" });
    } finally {
      if (reading.current === player) reading.current = null;
    }
  }

  if (!HtmlFrame) return <Text>请更新 Paseo 客户端后播放视频</Text>;
  if (error) return (
    <Pressable style={{flex:1,alignItems:"center",justifyContent:"center"}} onPress={() => setError(false)}>
      <Text style={{color:"#8896ad"}}>播放器加载失败，点此重试</Text>
    </Pressable>
  );
  return <HtmlFrame ref={frame} html={videoDocument} fill autoHeight={false} scrollEnabled={false}
    onMessage={receive} onError={() => setError(true)} />;
}
