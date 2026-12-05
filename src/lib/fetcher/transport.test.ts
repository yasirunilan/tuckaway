import http from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { pinnedRequest } from "./transport";
import { TransportError } from "./types";

// The only tests that open a socket. They talk to a server on this machine's
// loopback address and never leave it.
describe("pinnedRequest", () => {
  let server: http.Server;
  let port: number;
  const seen: http.IncomingMessage[] = [];

  beforeAll(async () => {
    server = http.createServer((request, response) => {
      seen.push(request);
      if (request.url === "/stall") return; // Never answers.
      response.writeHead(200, { "Content-Type": "text/plain" });
      response.end("reached the pinned address");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  async function read(body: AsyncIterable<Uint8Array>): Promise<string> {
    const chunks: Uint8Array[] = [];
    for await (const chunk of body) chunks.push(chunk);
    return Buffer.concat(chunks).toString();
  }

  it("connects to the pinned address and never looks the name up", async () => {
    // ".invalid" never resolves, so an answer can only come from the pin.
    const response = await pinnedRequest({
      url: new URL(`http://pinned.invalid:${port}/page`),
      address: "127.0.0.1",
      family: 4,
      signal: new AbortController().signal,
    });
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toBe("text/plain");
    expect(await read(response.body)).toBe("reached the pinned address");
    response.destroy();

    // The name stays in the Host header, and nothing identifying is sent.
    const request = seen.at(-1) as http.IncomingMessage;
    expect(request.method).toBe("GET");
    expect(request.url).toBe("/page");
    expect(request.headers.host).toBe(`pinned.invalid:${port}`);
    expect(request.headers["user-agent"]).toBe("Tuckaway-Fetcher/1");
    expect(request.headers["accept-encoding"]).toBe("gzip, deflate, br");
    expect(request.headers.cookie).toBeUndefined();
    expect(request.headers.authorization).toBeUndefined();
    expect(request.headers.referer).toBeUndefined();
  });

  it("reports a refused connection as a TransportError that names nothing", async () => {
    const closed = http.createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const closedPort = (closed.address() as AddressInfo).port;
    await new Promise((resolve) => closed.close(resolve));

    const error = await pinnedRequest({
      url: new URL(`http://pinned.invalid:${closedPort}/`),
      address: "127.0.0.1",
      family: 4,
      signal: new AbortController().signal,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TransportError);
    expect((error as TransportError).kind).toBe("connection");
    expect((error as TransportError).message).not.toMatch(/127|pinned|invalid/);
    expect((error as TransportError).cause).toBeUndefined();
  });

  it("drops the connection when the signal aborts", async () => {
    const controller = new AbortController();
    const pending = pinnedRequest({
      url: new URL(`http://pinned.invalid:${port}/stall`),
      address: "127.0.0.1",
      family: 4,
      signal: controller.signal,
    });
    // Wait until the server has the request, then abort.
    while (seen.at(-1)?.url !== "/stall") await new Promise((resolve) => setTimeout(resolve, 5));
    const closed = new Promise((resolve) => (seen.at(-1) as http.IncomingMessage).socket.once("close", resolve));
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(TransportError);
    await closed;
  });
});
