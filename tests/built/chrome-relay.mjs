// Stands in for Chrome in tests/built/check-live-policy.test.ts, to show what
// `pnpm check:live` asks of Chrome (USE-186): it starts the real Chrome with
// the same arguments and environment, passes the debugging pipe through both
// ways unchanged, and writes the method of each command sent to Chrome, one
// per line, to a file. Nothing else of a command is written: no address, no
// script. Usage, from a launcher that CHROME_PATH names:
//   node chrome-relay.mjs <real Chrome> <file for the methods> <Chrome's arguments...>

import { spawn } from "node:child_process";
import { appendFileSync, createReadStream, createWriteStream } from "node:fs";

const [program, notes, ...args] = process.argv.slice(2);
const chrome = spawn(program, args, { stdio: ["ignore", "ignore", "inherit", "pipe", "pipe"] });
// Chrome reads commands on its descriptor 3 and answers on 4, as the driver
// spawned this relay with.
const fromDriver = createReadStream("", { fd: 3 });
const toDriver = createWriteStream("", { fd: 4 });

let pending = Buffer.alloc(0);
fromDriver.on("data", (chunk) => {
  chrome.stdio[3].write(chunk);
  pending = Buffer.concat([pending, chunk]);
  let end;
  while ((end = pending.indexOf(0)) >= 0) {
    const message = pending.subarray(0, end).toString("utf8");
    pending = pending.subarray(end + 1);
    try {
      const { method } = JSON.parse(message);
      appendFileSync(notes, `${typeof method === "string" ? method : "?"}\n`);
    } catch {
      appendFileSync(notes, "?\n");
    }
  }
});
// The driver closing its end closes Chrome's, which then exits by itself.
fromDriver.on("end", () => chrome.stdio[3].end());
fromDriver.on("error", () => chrome.stdio[3].end());
chrome.stdio[4].pipe(toDriver);
chrome.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
chrome.on("error", () => process.exit(1));
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, () => chrome.kill("SIGKILL"));
