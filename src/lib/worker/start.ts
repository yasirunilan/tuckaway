import { createAiAdapterFromConfig } from "@/lib/ai/adapter";
import { readBudgetSettings } from "@/lib/ai/budget";
import { sendCapacityPing } from "@/lib/capacity/ping";
import { readCapacitySettings } from "@/lib/capacity/settings";

import { createWorkerLogger } from "./log";
import { createQueue } from "./queue";
import { readWorkerOptions, runWorker, type WorkerResult } from "./run";

export type StartedRun = WorkerResult | { status: "config_error" };

export type StartOptions = {
  /**
   * Also sweep uploaded files that never became items (USE-28), and then
   * remove sign-ups nobody claimed (USE-106), check the free limits
   * (USE-108), and move account keys to the next main key while one is set
   * (USE-142). Only the secret-protected worker route asks for it, so all
   * four run on the schedule and never in a run that a capture, a retry or
   * an import check starts.
   */
  sweepOrphans?: boolean;
};

/**
 * One worker run with the deployment's own settings. It is what the worker
 * route runs for a scheduler, and what a capture or a retry runs after its
 * reply has gone out. It never throws, so neither caller can be broken by it.
 *
 * The caller decides who may start a run; this function checks nothing.
 */
export async function startWorkerRun(options: StartOptions = {}): Promise<StartedRun> {
  const log = createWorkerLogger();
  try {
    const queue = createQueue(undefined, { log });
    // Every run of the deployment also cleans stored images (USE-58), and
    // adds the vectors that items saved without one are missing (USE-51).
    return await runWorker(
      {
        queue,
        cleanups: queue,
        embedOnly: queue,
        orphans: options.sweepOrphans === true ? queue : undefined,
        signUps: options.sweepOrphans === true ? queue : undefined,
        capacity: options.sweepOrphans === true ? { queue, settings: readCapacitySettings(), ping: (base, report) => sendCapacityPing(base, report) } : undefined,
        rewrap: options.sweepOrphans === true ? queue : undefined,
        createAi: createAiAdapterFromConfig,
        readBudget: readBudgetSettings,
        now: Date.now,
        log,
      },
      readWorkerOptions(),
    );
  } catch {
    // Missing database settings or a bad worker setting. The cause is not
    // logged or returned: only fixed codes leave the worker.
    log({ event: "run_finished", outcome: "config_error" });
    return { status: "config_error" };
  }
}
