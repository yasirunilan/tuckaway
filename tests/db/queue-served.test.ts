import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { admin, anon, createUserWithData, deleteUser, parkQueuedJobs, type TestUser } from "./helpers";

// queue_served (USE-30) holds when each account was last served by the queue.
// Only claim_jobs writes it. Users get nothing: no privilege at all, and row-
// level security with no policy behind that. A user who could write their own
// row could move to the front of the queue; one who could read another's
// would learn when that account last saved something.

const sql = postgres(inject("supabase").dbUrl, { max: 1, onnotice: () => {} });

// User A is the attacker in these tests. User B is the victim.
let a: TestUser;
let b: TestUser;
const A_AT = "2026-01-01T00:00:00.000Z";
const B_AT = "2026-02-02T00:00:00.000Z";

beforeAll(async () => {
  [a, b] = await Promise.all([createUserWithData("served-alice"), createUserWithData("served-bob")]);
  await parkQueuedJobs(a, b);
  // Written as claim_jobs would leave them, so every refusal below is of a row that exists.
  await sql`
    insert into public.queue_served (user_id, last_served_at) values (${a.id}, ${A_AT}), (${b.id}, ${B_AT})
    on conflict (user_id) do update set last_served_at = excluded.last_served_at`;
});

afterAll(async () => {
  await Promise.all([deleteUser(a), deleteUser(b)]);
  await sql.end();
});

async function rows(): Promise<Record<string, string>> {
  const found = await sql`select user_id, last_served_at from public.queue_served where user_id in (${a.id}, ${b.id})`;
  return Object.fromEntries(found.map((row) => [row.user_id, new Date(row.last_served_at).toISOString()]));
}

describe("queue_served", () => {
  // Without this, every refusal below would pass on an empty table.
  it("holds a row for each of the two accounts, readable with the service key", async () => {
    expect(await rows()).toEqual({ [a.id]: A_AT, [b.id]: B_AT });
    const { data, error } = await admin.from("queue_served").select("user_id").in("user_id", [a.id, b.id]);
    expect(error).toBeNull();
    expect(data).toHaveLength(2);
  });

  const callers = () =>
    [
      ["user A", a.client],
      ["user B", b.client],
      ["a signed-out visitor", anon],
    ] as const;

  it("cannot be read through the database API by either account or a signed-out visitor, own row or other", async () => {
    for (const [who, client] of callers()) {
      for (const owner of [a, b]) {
        const { data } = await client.from("queue_served").select("*").eq("user_id", owner.id);
        expect(data ?? [], who).toEqual([]);
      }
      const all = await client.from("queue_served").select("*");
      expect(all.error, who).not.toBeNull();
    }
  });

  it("cannot be written through the database API: no insert, update or delete, own row or other", async () => {
    const before = await rows();
    for (const [who, client] of callers()) {
      for (const owner of [a, b]) {
        // A time far in the past would put the account first in the queue.
        const insert = await client.from("queue_served").insert({ user_id: owner.id, last_served_at: "2000-01-01T00:00:00Z" });
        expect(insert.error, `${who} insert`).not.toBeNull();
        const upsert = await client.from("queue_served").upsert({ user_id: owner.id, last_served_at: "2000-01-01T00:00:00Z" });
        expect(upsert.error, `${who} upsert`).not.toBeNull();
        const update = await client.from("queue_served").update({ last_served_at: "2000-01-01T00:00:00Z" }).eq("user_id", owner.id);
        expect(update.error, `${who} update`).not.toBeNull();
        const remove = await client.from("queue_served").delete().eq("user_id", owner.id);
        expect(remove.error, `${who} delete`).not.toBeNull();
      }
    }
    expect(await rows()).toEqual(before);
  });

  // That signed-in users have no privilege on it is in catalog.test.ts.
  it("lets the service role read and write it but not delete from it", async () => {
    const service = await sql`
      select privilege_type from information_schema.role_table_grants
       where table_schema = 'public' and table_name = 'queue_served' and grantee = 'service_role'
       order by privilege_type`;
    expect(service.map((row) => row.privilege_type)).toEqual(["INSERT", "SELECT", "UPDATE"]);
  });
});
