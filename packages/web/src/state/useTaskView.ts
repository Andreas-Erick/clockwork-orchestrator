import { useCallback, useEffect, useState } from "react";
import type { TaskView } from "@co/core";
import { subscribeTask } from "../api/client.ts";

export interface ActiveTaskSubscription {
  readonly view: TaskView | null;
  readonly connected: boolean;
  readonly setView: (next: TaskView | null) => void;
}

/**
 * Single shared SSE subscription for an active delegation task so both the 2D RunLedger
 * and the 3D Clockwork Atelier Floor stay synchronized over one EventSource stream.
 */
export function useTaskView(taskId: string | null): ActiveTaskSubscription {
  const [view, setViewState] = useState<TaskView | null>(null);
  const [connected, setConnected] = useState(true);

  useEffect(() => {
    if (!taskId) {
      setViewState(null);
      setConnected(true);
      return;
    }
    setViewState(null);
    return subscribeTask(taskId, setViewState, setConnected);
  }, [taskId]);

  const setView = useCallback((next: TaskView | null) => {
    setViewState(next);
  }, []);

  return { view, connected, setView };
}
