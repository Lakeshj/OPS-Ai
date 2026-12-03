import { useCallback, useRef, useState } from "react";
import type { Edge, Node } from "@xyflow/react";

/** M13.2.10 — session-scoped single-step Undo only (no multi-level / Redo UI). */
const MAX_HISTORY = 1;

export type HistoryState = { nodes: Node[]; edges: Edge[] };

type HistoryEntry = {
  state: HistoryState;
  label: string;
};

export function useWorkflowHistory(_initial?: HistoryState) {
  const pastRef = useRef<HistoryEntry[]>([]);
  const [tick, setTick] = useState(0);

  const snapshot = useCallback(
    (nodes: Node[], edges: Edge[]) =>
      JSON.parse(JSON.stringify({ nodes, edges })) as HistoryState,
    []
  );

  const push = useCallback(
    (nodes: Node[], edges: Edge[], label = "Edit workflow") => {
      // Immutable clone so later mutations cannot alter the stored snapshot.
      pastRef.current = [
        {
          state: snapshot(nodes, edges),
          label: String(label || "Edit workflow"),
        },
      ].slice(-MAX_HISTORY);
      setTick((t) => t + 1);
    },
    [snapshot]
  );

  const undo = useCallback((): HistoryState | null => {
    if (pastRef.current.length === 0) return null;
    const entry = pastRef.current.pop()!;
    setTick((t) => t + 1);
    // Return a fresh clone so callers cannot mutate the consumed snapshot.
    return snapshot(entry.state.nodes, entry.state.edges);
  }, [snapshot]);

  const clear = useCallback(() => {
    pastRef.current = [];
    setTick((t) => t + 1);
  }, []);

  const canUndo = pastRef.current.length > 0;
  const lastLabel =
    pastRef.current.length > 0
      ? pastRef.current[pastRef.current.length - 1]!.label
      : null;

  /**
   * Part 14A — push one snapshot before a multi-edit Copilot apply.
   * Callers should push(before) once, then apply all graph mutations.
   */
  const pushTransaction = useCallback(
    (nodes: Node[], edges: Edge[], label = "Apply plan") => {
      push(nodes, edges, label);
    },
    [push]
  );

  return {
    push,
    pushTransaction,
    undo,
    clear,
    canUndo,
    lastLabel,
    tick,
  };
}
