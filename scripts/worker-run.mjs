// Start one worker run on a local server: `pnpm worker:run`.
// Reads CRON_SECRET from .env.local (see the script in package.json).

const url = process.env.WORKER_URL ?? "http://localhost:3000/api/worker/run";
const secret = process.env.CRON_SECRET;

if (!secret) {
  console.error("CRON_SECRET is not set. Add it to .env.local (at least 32 characters).");
  process.exit(1);
}

const response = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${secret}` } });
const body = await response.text();
console.log(`${response.status} ${body}`);
process.exit(response.ok ? 0 : 1);
