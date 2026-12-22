// What make-screenshots.mjs takes from its surroundings (USE-215): two
// settings from .env.local and two local addresses. It must stay on this
// computer and hold none of the stack's keys.

import { parseEnv } from "node:util";

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"]);

/**
 * The settings named in `names`, picked out of a .env file's text. Every
 * other line is dropped before parsing, so the stack's keys in the same file
 * never become values in this process.
 */
export function pickSettings(text, names) {
  const wanted = new RegExp(`^\\s*(?:export\\s+)?(?:${names.join("|")})\\s*=`);
  const picked = parseEnv(
    text
      .split(/\r?\n/)
      .filter((line) => wanted.test(line))
      .join("\n"),
  );
  return Object.fromEntries(names.filter((name) => picked[name]).map((name) => [name, picked[name]]));
}

/** `value` as an address without a trailing slash, if it is http on 127.0.0.1 or localhost; otherwise an error. */
export function localAddress(name, value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} is not an address: the screenshots are made from a local stack only.`);
  }
  if (url.protocol !== "http:" || !LOCAL_HOSTS.has(url.hostname)) {
    throw new Error(`${name} must be http on 127.0.0.1 or localhost, not ${url.origin}: the screenshots are made from a local stack only.`);
  }
  return value.replace(/\/$/, "");
}
