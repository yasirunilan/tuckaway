import { after } from "next/server";

import { createWorkerLogger, type WorkerLogger } from "./log";
import type { StartedRun } from "./start";

type Task = () => Promise<void>;

type Options = {
  schedule?: (task: Task) => void;
  load?: () => Promise<{ startWorkerRun: () => Promise<StartedRun> }>;
  log?: WorkerLogger;
};

/**
 * Start one worker run once the current reply has gone out (USE-26). A
 * capture that saved a new item and a retry that queued a job call this, so
 * the item is picked up within seconds instead of at the next scheduled run.
 *
 * The run happens inside the same function, so it is bounded by the route's
 * `maxDuration`; `after` is best-effort and a run it loses leaves its jobs for
 * the scheduled run. Nothing here can change or delay the reply: scheduling
 * and the run itself never throw to the caller.
 *
 * The worker modules are loaded only inside the task, so a capture does not
 * load the AI SDKs and the page parser before it answers.
 */
export function startRunAfterReply({ schedule = after, load = () => import("./start"), log = createWorkerLogger() }: Options = {}): void {
  try {
    schedule(async () => {
      try {
        const { startWorkerRun } = await load();
        await startWorkerRun();
      } catch {
        // startWorkerRun never throws, so this is the import failing. The
        // error is not logged: only fixed codes leave the worker.
        log({ event: "run_finished", outcome: "config_error" });
      }
    });
  } catch {
    // `after` throws only outside Next.js's request handling, which a route
    // never runs in when served: this is a test calling the route directly.
    // No run is started and nothing is logged, so those tests see only the
    // route's own log lines; in a deployment the scheduled run would pick the
    // job up.
  }
}
