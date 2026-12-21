import { useEffect, useRef } from "react";
import { isLiveMessage } from "../lib/workspace";
import type { LiveMessage } from "../lib/workspace";

const RETRY_MS = [1_000, 2_000, 5_000, 10_000, 30_000];
const PING_MS = 30_000;

/**
 * Listens to a saved model's live channel: new versions from any source, such as an agent, and
 * server check results. Reconnects with backoff while the component is mounted.
 */
export function useModelLive(
  modelId: string | undefined,
  onMessage: (message: LiveMessage) => void,
) {
  const handlerRef = useRef(onMessage);
  handlerRef.current = onMessage;

  useEffect(() => {
    if (modelId === undefined) return;
    let socket: WebSocket | null = null;
    let attempt = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let pingTimer: ReturnType<typeof setInterval> | undefined;
    let stopped = false;

    function connect() {
      const scheme = window.location.protocol === "https:" ? "wss" : "ws";
      const url = `${scheme}://${window.location.host}/api/models/${encodeURIComponent(modelId ?? "")}/live`;
      const current = new WebSocket(url);
      socket = current;
      current.addEventListener("open", () => {
        attempt = 0;
        pingTimer = setInterval(() => current.send("ping"), PING_MS);
      });
      current.addEventListener("message", (event: MessageEvent<unknown>) => {
        if (typeof event.data !== "string" || event.data === "pong") return;
        const message: unknown = JSON.parse(event.data);
        if (isLiveMessage(message)) handlerRef.current(message);
      });
      current.addEventListener("close", () => {
        clearInterval(pingTimer);
        if (stopped) return;
        const delay = RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)];
        attempt++;
        retryTimer = setTimeout(connect, delay);
      });
    }

    connect();
    return () => {
      stopped = true;
      clearTimeout(retryTimer);
      clearInterval(pingTimer);
      socket?.close(1000, "Closed by the page");
    };
  }, [modelId]);
}
