import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, expect, it } from "vitest";

import { makeServerFolder, type ServerFolder, watchServer } from "./start-app";

// `pnpm start`, as package.json has it, answers on this computer and not at
// its network addresses (USE-220, threat 276). start-app.ts gives an address
// of its own, so the other files here wouldn't notice. `pnpm dev` is held to
// the same address by tests/local-address.test.ts.

const ROOT = process.cwd();

/** This computer's own addresses on its networks. An address with a scope is good only on one interface, so it is left out. */
const addresses = Object.values(networkInterfaces())
  .flatMap((all) => all ?? [])
  .filter((one) => !one.internal && !(one.family === "IPv6" && one.scopeid !== 0))
  .map((one) => one.address);

let child: ChildProcess | undefined;
let own: ServerFolder | undefined;
let port = 0;

beforeAll(async () => {
  const { scripts } = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as { scripts: { start: string } };
  const [command, ...given] = scripts.start.split(" ");
  expect(command).toBe("next");
  const started = spawn(process.execPath, [path.join(ROOT, "node_modules", "next", "dist", "bin", "next"), ...given, "-p", "0"], {
    cwd: ROOT,
    env: { ...process.env, NODE_ENV: "production" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  child = started;
  own = makeServerFolder();
  watchServer(started, own);
  port = await new Promise<number>((resolve, reject) => {
    let output = "";
    started.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
      const local = /Local:\s+http:\/\/\S+:(\d+)/.exec(output);
      if (local) resolve(Number(local[1]));
    });
    started.on("error", reject);
    started.on("exit", (code) => reject(new Error(`next start exited with code ${code}`)));
  });
}, 60_000);

afterAll(() => {
  child?.kill();
  if (own) rmSync(own.folder, { recursive: true, force: true });
});

/** "connected", or the reason the computer gave. */
function reach(address: string): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect({ host: address, port, timeout: 5_000 });
    const end = (answer: string) => {
      socket.destroy();
      resolve(answer);
    };
    socket.on("connect", () => end("connected"));
    socket.on("timeout", () => end("no answer"));
    socket.on("error", (error: NodeJS.ErrnoException) => end(error.code ?? error.message));
  });
}

it.each(["localhost", "127.0.0.1"])("opens at http://%s", async (name) => {
  const page = await fetch(`http://${name}:${port}/sign-in`);
  expect(page.status).toBe(200);
  expect(await page.text()).toContain("Tuckaway");
});

// A developer's computer may be on no network. CI's always is.
it.skipIf(addresses.length === 0 && !process.env.CI)("is refused at every network address of this computer", async () => {
  expect(addresses).not.toEqual([]);
  // Refused, not "no answer": nothing listens there, rather than a firewall dropping it.
  expect(await Promise.all(addresses.map(reach))).toEqual(addresses.map(() => "ECONNREFUSED"));
});

// What the watcher then does is in start-app.test.ts.
it("has a watcher that stops this server should the run be stopped first (USE-196)", () => {
  const { stdout } = spawnSync("ps", ["-A", "-o", "command="], { encoding: "utf8", timeout: 5_000 });
  expect(stdout.split("\n").filter((command) => command.includes(`tuckaway-server-reaper ${process.pid} ${child?.pid}`))).toHaveLength(1);
});
