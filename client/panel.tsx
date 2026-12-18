import { useEffect, useRef, useState } from "react";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { HtmlFrame, type HtmlFrameHandle } from "@getpaseo/plugin/client/ui";
import { readView, saveOrder, orderSchema } from "../shared/report";
import { dashboard } from "./dashboard";
import { project } from "./project";

function Usage() {
  const frame = useRef<HtmlFrameHandle>(null);
  const read = useRpc(readView),
    save = useRpc(saveOrder);
  const [ready, setReady] = useState(false);
  const revision = useRef(0);
  const pending = useRef(Promise.resolve());
  useEffect(() => {
    if (!ready) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function update() {
      const request = revision.current;
      try {
        await pending.current;
        const data = await read({});
        if (!disposed && request === revision.current)
          frame.current?.postMessage({
            type: "poolside",
            doc: project(data),
            failed: data.failed,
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
  }, [read, ready]);
  function message(input: unknown) {
    if (input === "ready") {
      setReady(true);
      return;
    }
    if (!input || typeof input !== "object" || !("order" in input)) return;
    const keys = orderSchema.safeParse(input.order);
    if (!keys.success) return;
    const request = ++revision.current;
    pending.current = pending.current.then(async () => {
      let saved = false;
      try {
        saved = (await save({ keys: keys.data })).saved;
      } catch {}
      if (!saved && request === revision.current)
        frame.current?.postMessage({ type: "poolside", orderError: true });
    });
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
  return <Usage key={host.id} />;
}
