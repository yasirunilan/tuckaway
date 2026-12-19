import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

// The bytes the local stack's storage container has sent (USE-183, threat
// 258): the counter of its own network interface, read inside the container.
// Every byte storage sends the app crosses that interface on its way to the
// API gateway, as on the hosted project every byte storage sends counts in
// the project's egress. Storage's own small calls to the database cross it
// too, so a test compares growths far larger than those.
//
// It reads the counter of this checkout's stack only: the container is
// supabase_storage_<project_id>, with the project id supabase/config.toml
// names ("tuckaway" as committed, as in CI).

/** The project id this checkout's local stack runs under. */
export function stackProjectId(root = process.cwd()): string {
  const config = readFileSync(path.join(root, "supabase", "config.toml"), "utf8");
  const id = /^project_id\s*=\s*"([A-Za-z0-9_.-]+)"/m.exec(config)?.[1];
  if (!id) throw new Error("supabase/config.toml names no project_id");
  return id;
}

/** The bytes the storage container has sent so far. Throws, and never answers 0, when the container or its counter cannot be read. */
export function storageBytesSent(projectId = stackProjectId()): number {
  const out = execFileSync("docker", ["exec", `supabase_storage_${projectId}`, "cat", "/sys/class/net/eth0/statistics/tx_bytes"], { encoding: "utf8", timeout: 15_000 });
  const bytes = Number(out.trim());
  if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new Error("the storage container's counter is not a count of bytes");
  return bytes;
}
