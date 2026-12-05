import { AsyncLocalStorage } from "node:async_hooks";

// Next.js expects this global, and sets it itself when it runs the app. The
// proxy tests load Next.js modules without the Next.js server, so it is set here.
const globals = globalThis as { AsyncLocalStorage?: typeof AsyncLocalStorage };
globals.AsyncLocalStorage ??= AsyncLocalStorage;
