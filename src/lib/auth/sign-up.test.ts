import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { makeSignUpAccount, SIGN_UP_MARKER, TERMS_RECORD } from "./sign-up";

// The sign-up module (USE-106) with a recording stand-in for the service
// client: it confirms only an account carrying this request's marker, and
// changes nothing else. The real calls are in tests/db/sign-up.test.ts.

type Call = { name: string; args: unknown[] };

function client(answers: {
  taken?: { data: unknown; error: unknown };
  invite?: (marker: string) => { data: { user: unknown }; error: unknown };
  confirm?: { error: unknown };
}) {
  const calls: Call[] = [];
  const stand = {
    rpc: async (...args: unknown[]) => {
      calls.push({ name: "rpc", args });
      return answers.taken ?? { data: false, error: null };
    },
    auth: {
      admin: {
        generateLink: async (options: { options: { data: Record<string, string> } }) => {
          calls.push({ name: "generateLink", args: [options] });
          const marker = options.options.data[SIGN_UP_MARKER];
          return answers.invite ? answers.invite(marker) : { data: { user: { id: "u1", user_metadata: { [SIGN_UP_MARKER]: marker } } }, error: null };
        },
        updateUserById: async (...args: unknown[]) => {
          calls.push({ name: "updateUserById", args });
          return answers.confirm ?? { error: null };
        },
        deleteUser: async (...args: unknown[]) => {
          calls.push({ name: "deleteUser", args });
          return { error: null };
        },
      },
    },
  };
  return { client: stand as unknown as SupabaseClient, calls };
}

const EMAIL = "new-person@example.com";

describe("makeSignUpAccount", () => {
  it("asks about the address, invites it with a fresh marker, and confirms it with the terms version", async () => {
    const { client: admin, calls } = client({});
    expect(await makeSignUpAccount(EMAIL, "2026-12-01", admin)).toBe("created");
    expect(calls.map((call) => call.name)).toEqual(["rpc", "generateLink", "updateUserById"]);
    expect(calls[0].args).toEqual(["sign_up_address_taken", { p_email: EMAIL }]);
    const invite = calls[1].args[0] as { type: string; email: string; options: { data: Record<string, string> } };
    expect(invite.type).toBe("invite");
    expect(invite.email).toBe(EMAIL);
    expect(invite.options.data[SIGN_UP_MARKER]).toMatch(/^[0-9a-f-]{36}$/);
    expect(calls[2].args).toEqual(["u1", { email_confirm: true, app_metadata: { [TERMS_RECORD]: "2026-12-01" } }]);
  });

  it("uses a new marker for every request", async () => {
    const first = client({});
    const second = client({});
    await makeSignUpAccount(EMAIL, "2026-12-01", first.client);
    await makeSignUpAccount(EMAIL, "2026-12-01", second.client);
    const marker = (calls: Call[]) => (calls[1].args[0] as { options: { data: Record<string, string> } }).options.data[SIGN_UP_MARKER];
    expect(marker(first.calls)).not.toBe(marker(second.calls));
  });

  it("sends no invitation for an address that has any account", async () => {
    const { client: admin, calls } = client({ taken: { data: true, error: null } });
    expect(await makeSignUpAccount(EMAIL, "2026-12-01", admin)).toBe("existing");
    expect(calls.map((call) => call.name)).toEqual(["rpc"]);
  });

  it("changes nothing when the invitation finds an account made meanwhile", async () => {
    const { client: admin, calls } = client({ invite: () => ({ data: { user: null }, error: { code: "email_exists" } }) });
    expect(await makeSignUpAccount(EMAIL, "2026-12-01", admin)).toBe("existing");
    expect(calls.map((call) => call.name)).toEqual(["rpc", "generateLink"]);
  });

  it.each([
    ["no marker", {}],
    ["another request's marker", { [SIGN_UP_MARKER]: "00000000-0000-4000-8000-000000000000" }],
  ])("confirms no account returned with %s", async (_name, metadata) => {
    const { client: admin, calls } = client({ invite: () => ({ data: { user: { id: "other", user_metadata: metadata } }, error: null }) });
    expect(await makeSignUpAccount(EMAIL, "2026-12-01", admin)).toBe("existing");
    expect(calls.map((call) => call.name)).toEqual(["rpc", "generateLink"]);
  });

  it.each([
    ["the address check fails", { taken: { data: null, error: { code: "x" } } }, ["rpc"]],
    ["the address check answers oddly", { taken: { data: "no", error: null } }, ["rpc"]],
    ["the invitation fails", { invite: () => ({ data: { user: null }, error: { status: 500 } }) }, ["rpc", "generateLink"]],
    ["the confirmation fails", { confirm: { error: { status: 500 } } }, ["rpc", "generateLink", "updateUserById"]],
  ])("fails when %s, and deletes nothing", async (_name, answers, names) => {
    const { client: admin, calls } = client(answers);
    expect(await makeSignUpAccount(EMAIL, "2026-12-01", admin)).toBe("failed");
    expect(calls.map((call) => call.name)).toEqual(names);
  });

  it("never throws", async () => {
    const broken = { rpc: async () => Promise.reject(new Error("down")) } as unknown as SupabaseClient;
    expect(await makeSignUpAccount(EMAIL, "2026-12-01", broken)).toBe("failed");
  });
});
