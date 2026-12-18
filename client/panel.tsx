import { useEffect, useRef, useState } from "react";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { HtmlFrame, type HtmlFrameHandle } from "@getpaseo/plugin/client/ui";
import { readView } from "../shared/report";
import { dashboard } from "./dashboard";
import { project } from "./project";

type Preferences = { mode: "paseo" | "activity"; order: string[] };
// HtmlFrame has no local storage. Keep presentation choices in this app instance.
const preferences = new Map<string, Preferences>();

function Usage({ id }: { id: string }) {
  const frame = useRef<HtmlFrameHandle>(null);
  const read = useRpc(readView);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!ready) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function update() {
      try {
        const data = await read({});
        if (!disposed)
          frame.current?.postMessage({
            type: "poolside",
            doc: project(data),
            failed: data.failed,
            preferences: preferences.get(id),
          });
      } catch {
        if (!disposed)
          frame.current?.postMessage({ type: "poolside", failed: true });
      }
      if (!disposed) timer = setTimeout(update, 15000);
    }
    void update();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [id, read, ready]);
  function message(input: unknown) {
    if (input === "ready") {
      setReady(true);
      return;
    }
    if (
      !input ||
      typeof input !== "object" ||
      !("mode" in input) ||
      !("order" in input)
    )
      return;
    const { mode, order } = input;
    if (
      (mode === "activity" || mode === "paseo") &&
      Array.isArray(order) &&
      order.every((k) => typeof k === "string")
    )
      preferences.set(id, { mode, order });
  }
  return (
    <HtmlFrame
      ref={frame}
      html={dashboard}
      fill
      scrollEnabled
      onMessage={message}
    />
  );
}
export function Panel({ host }: PluginScreenProps) {
  return <Usage key={host.id} id={host.id} />;
}
