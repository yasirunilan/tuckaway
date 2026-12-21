import { createHash, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type AddressInfo, type Socket } from "node:net";

// For the backup's unit tests (USE-216): a made-up Postgres server on this
// computer that refuses the login the way the database or Supabase's pooler
// does, at the same step, so the real client reads each answer as it would
// in a run. It speaks only as much of the protocol as a refusal needs: the
// startup message, a SCRAM-SHA-256 exchange, and one error, after which it
// closes the connection, as both do after a FATAL error. The errors
// themselves are the tests', as each server sent them.

/** An ErrorResponse's fields, in the order sent, by their protocol letters: S severity, V the same unlocalized, C the SQLSTATE, M the message, F file, L line, R routine. */
export type ErrorFields = readonly (readonly [string, string])[];

export type Refusal =
  /** At once, after the startup message: the pooler, for a project ref it doesn't know, or none. */
  | { after: "startup"; error: ErrorFields }
  /** After the client's first SCRAM message: the pooler, when it looks the role up and finds none that can log in, or one with no password. */
  | { after: "first"; error: ErrorFields }
  /** After the client's SCRAM proof, unchecked: both, for a wrong password; Postgres for a role with no password, or a user it doesn't know, too. */
  | { after: "proof"; error: ErrorFields }
  /** After a SCRAM exchange that checked `password`, and AuthenticationOk: Postgres, for a role that may not log in, or a database that doesn't exist. A wrong password gets 28P01 instead. */
  | { after: "login"; password: string; error: ErrorFields };

/** An error of Postgres's own: both severities, and where it was raised. */
export const databaseError = (code: string, message: string, file: string, line: string, routine: string): ErrorFields => [
  ["S", "FATAL"],
  ["V", "FATAL"],
  ["C", code],
  ["M", message],
  ["F", file],
  ["L", line],
  ["R", routine],
];

/** An error of the pooler's own: its fields sorted, with no unlocalized severity. */
export const poolerError = (code: string, message: string): ErrorFields => [
  ["C", code],
  ["M", message],
  ["S", "FATAL"],
];

/**
 * Each refusal as the local stack's servers sent it on 21 December 2026, at
 * the same step: Postgres 17.12, and the pooler, Supavisor 2.10.3, the
 * version the Supabase CLI runs. The hosted pooler's log named the first
 * one for that day's failed backup run: "(EAUTHQUERY) user not found in the
 * database".
 */
export const RECORDED = {
  /** Postgres, for a wrong password, a role with no password and a user it doesn't know, alike. */
  databasePassword: (user: string): Refusal => ({ after: "proof", error: databaseError("28P01", `password authentication failed for user "${user}"`, "auth.c", "329", "auth_failed") }),
  /** Postgres, after the right password, for a role that may not log in. */
  databaseNoLogin: (user: string, password: string): Refusal => ({
    after: "login",
    password,
    error: databaseError("28000", `role "${user}" is not permitted to log in`, "miscinit.c", "851", "InitializeSessionUserId"),
  }),
  /** Postgres, after the right password, for a database that doesn't exist: not a refused login. */
  databaseMissing: (database: string, password: string): Refusal => ({
    after: "login",
    password,
    error: databaseError("3D000", `database "${database}" does not exist`, "postinit.c", "1032", "InitPostgres"),
  }),
  /** The pooler, for a wrong password: the role alone in the message. */
  poolerPassword: (role: string): Refusal => ({ after: "proof", error: poolerError("28P01", `password authentication failed for user "${role}"`) }),
  /** The pooler, when the project has no role of that name that can log in: none at all, or the role as the migration makes it. */
  poolerNoRole: (): Refusal => ({ after: "first", error: poolerError("XX000", "(EAUTHQUERY) user not found in the database") }),
  /** The pooler, for a role that can log in but has no password. */
  poolerNoPassword: (): Refusal => ({ after: "first", error: poolerError("XX000", "(EAUTHQUERY) unsupported or invalid secret format") }),
  /** The pooler, for a ref that names no project of its. */
  poolerNoProject: (user: string): Refusal => ({ after: "startup", error: poolerError("XX000", `(ENOTFOUND) tenant/user ${user} not found`) }),
  /** The pooler, for a user name with no ref. */
  poolerNoRef: (): Refusal => ({ after: "startup", error: poolerError("XX000", "(ENOIDENTIFIER) no tenant identifier provided (external_id or sni_hostname required)") }),
};

export type FakePostgres = {
  port: number;
  /** Each connection's startup parameters: user, database, application_name and the rest. */
  startups: Record<string, string>[];
  close(): Promise<void>;
};

const PROTOCOL_3 = 196_608;
const SSL_REQUEST = 80_877_103;
const GSS_REQUEST = 80_877_104;
const ITERATIONS = 4096;

const hmac = (key: Buffer, text: string) => createHmac("sha256", key).update(text).digest();
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest();

function message(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(5);
  head.write(type, 0, "latin1");
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
}

function authentication(kind: number, data: Buffer = Buffer.alloc(0)): Buffer {
  const code = Buffer.alloc(4);
  code.writeInt32BE(kind);
  return message("R", Buffer.concat([code, data]));
}

function errorResponse(fields: ErrorFields): Buffer {
  return message("E", Buffer.concat([...fields.map(([letter, value]) => Buffer.from(`${letter}${value}\0`, "utf8")), Buffer.from([0])]));
}

/** The attributes of a SCRAM message, such as `r=…,s=…,i=…`, by their letters. */
function attributes(text: string): Map<string, string> {
  return new Map(text.split(",").map((part) => [part.slice(0, 1), part.slice(2)]));
}

function serve(socket: Socket, refusal: Refusal, startups: Record<string, string>[]): void {
  let pending = Buffer.alloc(0);
  let started = false;
  let user = "";
  let scram: { clientFirstBare: string; serverFirst: string; nonce: string; salt: Buffer } | null = null;

  const refuse = (fields: ErrorFields) => {
    socket.end(errorResponse(fields));
  };

  const onStartup = (body: Buffer) => {
    const version = body.readInt32BE(0);
    if (version === SSL_REQUEST || version === GSS_REQUEST) {
      socket.write("N");
      return;
    }
    if (version !== PROTOCOL_3) {
      socket.destroy();
      return;
    }
    started = true;
    const parts = body.subarray(4).toString("utf8").split("\0");
    const parameters: Record<string, string> = {};
    for (let index = 0; index + 1 < parts.length && parts[index] !== ""; index += 2) parameters[parts[index]] = parts[index + 1];
    startups.push(parameters);
    user = parameters.user ?? "";
    if (refusal.after === "startup") return refuse(refusal.error);
    socket.write(authentication(10, Buffer.from("SCRAM-SHA-256\0\0", "utf8")));
  };

  const onPassword = (body: Buffer) => {
    if (!scram) {
      // SASLInitialResponse: the mechanism, then the client's first message, `n,,n=*,r=<nonce>`.
      if (refusal.after === "first") return refuse(refusal.error);
      const end = body.indexOf(0);
      const clientFirst = body.subarray(end + 5).toString("utf8");
      const clientFirstBare = clientFirst.slice(clientFirst.indexOf(",", clientFirst.indexOf(",") + 1) + 1);
      const nonce = `${attributes(clientFirstBare).get("r") ?? ""}${randomBytes(18).toString("base64")}`;
      const salt = randomBytes(16);
      const serverFirst = `r=${nonce},s=${salt.toString("base64")},i=${ITERATIONS}`;
      scram = { clientFirstBare, serverFirst, nonce, salt };
      socket.write(authentication(11, Buffer.from(serverFirst, "utf8")));
      return;
    }
    // SASLResponse: `c=<channel>,r=<nonce>,p=<proof>`.
    if (refusal.after !== "login") return refuse(refusal.error);
    const clientFinal = body.toString("utf8");
    const withoutProof = clientFinal.slice(0, clientFinal.lastIndexOf(",p="));
    const proof = Buffer.from(attributes(clientFinal).get("p") ?? "", "base64");
    const authMessage = `${scram.clientFirstBare},${scram.serverFirst},${withoutProof}`;
    const salted = pbkdf2Sync(refusal.password, scram.salt, ITERATIONS, 32, "sha256");
    const storedKey = sha256(hmac(salted, "Client Key"));
    const signature = hmac(storedKey, authMessage);
    const clientKey = Buffer.from(proof.map((byte, index) => byte ^ (signature[index] ?? 0)));
    const proven = attributes(withoutProof).get("r") === scram.nonce && proof.length === 32 && timingSafeEqual(sha256(clientKey), storedKey);
    if (!proven) return refuse(databaseError("28P01", `password authentication failed for user "${user}"`, "auth.c", "329", "auth_failed"));
    const serverSignature = hmac(hmac(salted, "Server Key"), authMessage).toString("base64");
    socket.write(Buffer.concat([authentication(12, Buffer.from(`v=${serverSignature}`, "utf8")), authentication(0)]));
    refuse(refusal.error);
  };

  socket.on("data", (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
    for (;;) {
      if (!started) {
        if (pending.length < 8) return;
        const length = pending.readInt32BE(0);
        if (pending.length < length) return;
        const body = pending.subarray(4, length);
        pending = pending.subarray(length);
        onStartup(body);
        continue;
      }
      if (pending.length < 5) return;
      const length = pending.readInt32BE(1);
      if (pending.length < length + 1) return;
      const type = pending.toString("latin1", 0, 1);
      const body = pending.subarray(5, length + 1);
      pending = pending.subarray(length + 1);
      if (type === "p") onPassword(body);
      else if (type === "X") {
        socket.end();
        return;
      }
    }
  });
  socket.on("error", () => {});
}

/** Starts the server on a free port of 127.0.0.1. */
export async function startFakePostgres(refusal: Refusal): Promise<FakePostgres> {
  const startups: Record<string, string>[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    serve(socket, refusal, startups);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  return {
    port: (server.address() as AddressInfo).port,
    startups,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}
