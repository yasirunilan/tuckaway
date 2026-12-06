import { describe, expect, it } from "vitest";

import { NOT_FOUND_BODY } from "@/lib/auth/routes";

import * as route from "./route";

describe("an endpoint address no route has", () => {
  it.each(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const)("%s gets the JSON 404, not for storing", async (method) => {
    const reply = route[method]();
    expect(reply.status).toBe(404);
    expect(reply.headers.get("content-type")).toMatch(/^application\/json/);
    expect(reply.headers.get("cache-control")).toBe("private, no-store");
    expect(await reply.json()).toEqual(NOT_FOUND_BODY);
  });
});
