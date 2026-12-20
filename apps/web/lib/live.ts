"use client";

// Keeps the pages current: listens to the API's stream and refetches what is
// on screen when something happened. Polling stays as the fallback.

import { useEffect } from "react";
import type { Activity } from "@terrastra/shared";
import { API_URL } from "./chain";
import { useStore } from "./store";
import { invalidate } from "./use-api";

type Event = { type: "hello" | "block"; level: number } | { type: "activity"; activity: Activity } | { type: "notification"; title: string; href: string };

/** Refetch at most this often, however busy the chain is. */
const PAUSE = 4_000;

export function useLive() {
  const { wallet, toast } = useStore();
  const signedIn = wallet?.signedIn ? wallet.address : "";
  useEffect(() => {
    let socket: WebSocket | null = null;
    let retry = 0;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let refresh: ReturnType<typeof setTimeout> | null = null;

    const open = () => {
      socket = new WebSocket(`${API_URL.replace(/^http/, "ws")}/v1/stream`);
      socket.onmessage = (m) => {
        const e = JSON.parse(String(m.data)) as Event;
        if (e.type === "hello") retry = 0;
        if (e.type === "activity") {
          refresh ??= setTimeout(() => {
            refresh = null;
            invalidate();
          }, PAUSE);
        }
        if (e.type === "notification") {
          toast({ title: e.title, tone: "info" });
          invalidate("/v1/me/notifications");
        }
      };
      socket.onclose = () => {
        if (!stopped) timer = setTimeout(open, Math.min(60_000, 1_000 * 2 ** retry++) * (0.5 + Math.random() / 2));
      };
    };
    open();
    return () => {
      stopped = true;
      clearTimeout(timer);
      if (refresh) clearTimeout(refresh);
      socket?.close();
    };
  }, [signedIn, toast]);
}
