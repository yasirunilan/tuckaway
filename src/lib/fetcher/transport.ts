import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import type { LookupFunction } from "node:net";

import { isSameAddress } from "./address";
import { TransportError, type Request, type Resolve } from "./types";

const REQUEST_HEADERS = {
  // Generic on purpose: no contact details and no pretending to be a browser.
  "User-Agent": "Tuckaway-Fetcher/1",
  Accept: "text/html,application/xhtml+xml,text/plain;q=0.8",
  "Accept-Encoding": "gzip, deflate, br",
  "Accept-Language": "en",
};

const TLS_ERROR_CODE = /^(ERR_TLS|ERR_SSL|CERT_|UNABLE_TO_|DEPTH_ZERO|SELF_SIGNED|HOSTNAME_MISMATCH|EPROTO)/;

function toTransportError(error: unknown): TransportError {
  const code = (error as { code?: unknown } | null)?.code;
  return new TransportError(typeof code === "string" && TLS_ERROR_CODE.test(code) ? "tls" : "connection");
}

/** One system lookup, returning every address the name has. */
export const systemResolve: Resolve = (host) => dnsLookup(host, { all: true });

/**
 * A GET to `url` over a connection to `address` and nowhere else. The name in
 * the URL is never looked up again, so a second DNS answer cannot redirect the
 * connection (DNS rebinding). The URL keeps its host name, so the Host header,
 * the TLS server name and the certificate check stay correct.
 */
export const pinnedRequest: Request = ({ url, address, family, signal }) =>
  new Promise((resolve, reject) => {
    // Node asks for all addresses on current versions and for one on older
    // call paths. Answer both shapes with the pinned address.
    const pinnedLookup = ((_hostname: string, options: unknown, callback?: unknown) => {
      const done = (typeof options === "function" ? options : callback) as (
        error: null,
        address: string | { address: string; family: number }[],
        family?: number,
      ) => void;
      const wantsAll = typeof options === "object" && options !== null && (options as { all?: boolean }).all;
      if (wantsAll) done(null, [{ address, family }]);
      else done(null, address, family);
    }) as unknown as LookupFunction;

    const client = url.protocol === "https:" ? https : http;
    const request = client.request(
      url,
      {
        method: "GET",
        headers: REQUEST_HEADERS,
        // A new connection for every hop: a pooled socket could belong to
        // another address.
        agent: false,
        lookup: pinnedLookup,
        signal,
      },
      (response) => {
        // After this point body errors reach the reader through the stream.
        response.on("error", () => {});
        resolve({
          status: response.statusCode ?? 0,
          headers: response.headers,
          body: response,
          destroy: () => {
            response.destroy();
            request.destroy();
          },
        });
      },
    );

    // Without a listener Node leaves a "101 Switching Protocols" answer
    // hanging until the deadline. Nothing here speaks another protocol, so
    // drop the socket and report the status.
    request.on("upgrade", (response, socket) => {
      socket.destroy();
      resolve({
        status: response.statusCode ?? 0,
        headers: response.headers,
        body: (async function* () {})(),
        destroy: () => request.destroy(),
      });
    });

    request.on("socket", (socket) => {
      // A second lock: if a Node change ever bypassed the lookup hook, the
      // connection would still be refused here.
      const verify = () => {
        if (!socket.remoteAddress || !isSameAddress(socket.remoteAddress, address)) {
          request.destroy(new Error("pin mismatch"));
        }
      };
      if (socket.connecting) socket.once("connect", verify);
      else verify();
    });
    request.on("error", (error) => reject(toTransportError(error)));
    request.end();
  });
