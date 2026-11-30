/**
 * M13.2.3 — One coordinated execution status poll loop per viewed run.
 * Prevents overlapping getRun, gates lineage/error-routing, protects stale ticks.
 */

export type PollRunLike = {
  id: string;
  status: string;
  parentRunId?: string | null;
  rootRunId?: string | null;
  waitingReason?: string | null;
};

export type PollCoordinatorOptions<TRun extends PollRunLike> = {
  getRun: (runId: string) => Promise<TRun>;
  getLineage?: (runId: string) => Promise<unknown>;
  getErrorRouting?: (runId: string) => Promise<unknown>;
  isErrorRoutingTerminal?: (routing: unknown) => boolean;
  /** How often lineage is refreshed while status is unchanged (default 5). */
  lineageEveryNTicks?: number;
};

export type PollTickResult<TRun extends PollRunLike> = {
  run: TRun | null;
  /** undefined = not fetched this tick; null = fetched empty */
  lineage: unknown | null | undefined;
  /** undefined = not fetched this tick; null = fetched empty / role none */
  errorRouting: unknown | null | undefined;
  skippedOverlap: boolean;
  stale: boolean;
};

export function createExecutionPollCoordinator<TRun extends PollRunLike>(
  options: PollCoordinatorOptions<TRun>
) {
  let generation = 0;
  let inFlight = false;
  let tickCount = 0;
  let lastStatus: string | null = null;
  let lastRunId: string | null = null;
  const lineageEvery = Math.max(1, options.lineageEveryNTicks ?? 5);

  const bump = () => {
    generation += 1;
  };

  const resetForRun = (runId: string | null) => {
    bump();
    tickCount = 0;
    lastStatus = null;
    lastRunId = runId;
  };

  const tick = async (runId: string): Promise<PollTickResult<TRun>> => {
    if (inFlight) {
      return {
        run: null,
        lineage: undefined,
        errorRouting: undefined,
        skippedOverlap: true,
        stale: false,
      };
    }
    inFlight = true;
    const myGen = generation;
    try {
      const run = await options.getRun(runId);
      if (myGen !== generation) {
        return {
          run: null,
          lineage: undefined,
          errorRouting: undefined,
          skippedOverlap: false,
          stale: true,
        };
      }
      tickCount += 1;
      const statusChanged =
        run.id !== lastRunId || run.status !== lastStatus;
      lastRunId = run.id;
      lastStatus = run.status;

      let lineage: unknown | null | undefined = undefined;
      let errorRouting: unknown | null | undefined = undefined;

      const wantLineage =
        Boolean(options.getLineage) &&
        (statusChanged ||
          tickCount === 1 ||
          tickCount % lineageEvery === 0 ||
          Boolean(run.parentRunId) ||
          Boolean(run.rootRunId && run.rootRunId !== run.id) ||
          run.waitingReason === "child_run");

      if (wantLineage && options.getLineage) {
        lineage = await options.getLineage(run.id);
        if (myGen !== generation) {
          return {
            run: null,
            lineage: undefined,
            errorRouting: undefined,
            skippedOverlap: false,
            stale: true,
          };
        }
      }

      if (options.getErrorRouting) {
        const shouldFetchRouting =
          statusChanged ||
          tickCount === 1 ||
          run.status === "failed" ||
          run.status === "waiting";
        if (shouldFetchRouting) {
          errorRouting = await options.getErrorRouting(run.id);
          if (myGen !== generation) {
            return {
              run: null,
              lineage: undefined,
              errorRouting: undefined,
              skippedOverlap: false,
              stale: true,
            };
          }
        }
      }

      return {
        run,
        lineage,
        errorRouting,
        skippedOverlap: false,
        stale: false,
      };
    } finally {
      inFlight = false;
    }
  };

  return {
    bump,
    resetForRun,
    tick,
    get generation() {
      return generation;
    },
    get isInFlight() {
      return inFlight;
    },
  };
}

export function isActiveRunStatus(status: string | null | undefined): boolean {
  return status === "waiting" || status === "queued" || status === "running";
}

export function isTerminalRunStatus(status: string | null | undefined): boolean {
  return (
    status === "succeeded" || status === "failed" || status === "cancelled"
  );
}
