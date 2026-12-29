import { startShareWorker } from "./index";
import type { WorkerScope } from "./scope";

// The bundle's one entry (scripts/build-share-worker.mjs): the worker's own
// global scope, typed by what the worker uses of it.
startShareWorker(self as unknown as WorkerScope);
