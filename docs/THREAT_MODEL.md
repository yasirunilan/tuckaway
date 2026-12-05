# Tuckaway threat model

Status: 5 December 2026, Phase 1 in progress. Reviewed by the author only. An independent review is planned before any paid launch.

This document lists what Tuckaway protects, who it protects it from, and the state of each defence. "Built" means the measure exists and has an automated test. "Planned" means it is designed but not yet written.

## What is protected

| Asset | Why it matters |
|---|---|
| Saved items: links, notes, images, and the text read out of them | Private by nature. Screenshots often hold messages, addresses, receipts and account details. |
| Search index and vectors | Derived from the items, so equally private. |
| Capture tokens | Let a device add items to an account. |
| Sign-in sessions | Give full access to one account. |
| The service key | Bypasses the per-user access rules. |
| AI provider keys | Cost money if stolen. |

## Who might attack

| Attacker | Starting position |
|---|---|
| Another signed-in user | Has a valid session and the public API key. Can call the database API directly with any query. |
| A signed-out visitor | Has only the public API key, which ships in the web app. |
| The author of a saved page or image | Controls content that the server fetches and an AI model reads. |
| Someone holding a leaked capture token | Can call the capture endpoint. |
| Someone reading the public repository | Sees all code, history and configuration. |

Out of scope: an attacker who controls the deployer's own hosting accounts, and the hosting providers themselves.

## Trust boundaries

1. **Browser to database API.** The browser talks to the database with the user's session. Nothing the browser sends is trusted. The database enforces ownership itself.
2. **Capture token to capture endpoint.** A token proves only "may add items for this user".
3. **Worker to database.** The worker holds the service key and is the only component that does. It must scope every query by the job's user.
4. **Worker to the public web.** The address is chosen by a user or by anyone holding a capture token, and the response by the page's author. Both are untrusted input. Only the safe page fetcher (`src/lib/fetcher/`) crosses this boundary.
5. **Worker to AI provider.** Item content leaves the deployment here. Replies are untrusted input.

## Threats

### Cross-user access

| # | Threat | Measure | State |
|---|---|---|---|
| 1 | A user reads another user's rows by querying the API directly | Row-level security on every table, one rule: `user_id` equals the signed-in user | Built |
| 2 | A user changes or deletes another user's rows | Same rule on update and delete, plus column-level grants | Built |
| 3 | A user creates rows owned by someone else | The owner column cannot be set by clients; it defaults to the signed-in user | Built |
| 4 | A user points an item at another user's file so the worker reads it for them | A database check requires an item's file to sit in its owner's folder | Built |
| 5 | The worker attaches one user's content to another user's item | Child tables reference `(item_id, user_id)` together, so a mismatch is rejected even for the service key | Built |
| 6 | A user reads another user's files | Private bucket; storage rules confine each user to their own folder | Built |
| 7 | A new table is added without access rules | A catalog test fails if any table lacks row-level security or a `user_id` | Built |
| 8 | A database view or function bypasses the rules | Catalog tests fail on views that run with their creator's rights and on any function exposed to the API | Built |
| 9 | A signed-out visitor reads anything | No privileges at all for the anonymous role | Built |
| 10 | A user forges enrichment results, job state or usage counters | Clients have read-only access to those tables and none to the job queue. The queue functions can be executed by the service role only | Built |

### Accounts and tokens

| # | Threat | Measure | State |
|---|---|---|---|
| 11 | Strangers create accounts on a personal deployment | Sign-ups off by default | Built for local configuration; to be applied to each hosted project |
| 12 | Password theft | Passwordless or Google sign-in; no passwords stored | Planned, Phase 1 |
| 13 | Session theft leads to lasting access | Optional second factor; session list and sign-out everywhere | Planned, Phase 2 |
| 14 | A stolen capture token reads data | Tokens are checked by the capture endpoint only, which can only insert | Planned, Phase 1 |
| 15 | A database leak exposes capture tokens | Only a hash is stored, and the hash column is unreadable through the API | Built (storage); token issuing is Phase 1 |

### Untrusted content

| # | Threat | Measure | State |
|---|---|---|---|
| 16 | A saved link makes the server fetch internal addresses | A single fetcher that allows only `http` and `https` on their default ports, refuses loopback, private, link-local, metadata and other non-public addresses in IPv4 and IPv6 forms, refuses a name if any of its addresses is internal, connects only to the address it checked, and checks every redirect the same way, up to five. Lint rules refuse static and literal dynamic imports of Node's network modules under `src/` outside the fetcher. A call to the global `fetch` with an address that is not fixed cannot be linted and is a review rule | Built; the `fetch` rule is by review |
| 17 | Saved content runs script in the browser | Content shown as plain text; strict content security policy; only `http` and `https` links accepted | Link check built; rendering is Phase 1 |
| 18 | An uploaded file is something other than an image | The bucket accepts only JPEG, PNG and WebP up to 10 MB; files cannot be overwritten | Built |
| 19 | Hidden text in a page or image steers the AI | The model gets no tools and one item at a time; the reply must match a fixed schema; the instructions tell it to treat content as data | Built |
| 20 | A manipulated AI reply damages the database | Replies are validated, trimmed to column limits, and restricted to a fixed list of types | Built |
| 28 | DNS rebinding: a name passes the address check, then resolves to an internal address when the server connects | One lookup per hop; the connection is pinned to the checked address with no second lookup; the connected address is compared again after connecting | Built |
| 29 | A tiny compressed response expands to exhaust memory, a server answers very slowly to hold a function open, or a small page is built to make the HTML parser use far more time or memory than its size suggests | Size is counted after decompression and the body is cut at 2 MiB. One 10-second deadline covers DNS, connecting, every redirect and the body read. Parsing is bounded separately, because it is synchronous work the deadline cannot interrupt: it stops after 100 000 nodes or 2 seconds, whichever comes first, and returns what it has, marked as cut. It pauses about every 25 ms so the deadline and the caller's abort are still noticed. Measured worst case on 2 MiB of hostile markup: 2.0 s of parsing and about 130 MiB of heap (about 510 MiB before the node limit) | Built |
| 30 | The fetcher is used to probe ports or reach non-web services | Default ports only; `GET` only; no credentials in addresses; failures report a fixed reason and nothing from the response | Built |
| 31 | The fetcher is used to send traffic at a third-party site | One request chain per saved link. Per-user rate limits (see threat 25) | Planned, Phase 2 |
| 32 | A page author learns the server's outgoing IP address and the time of a save | Accepted. No cookies, referrer or identifying headers are sent | Accepted |

Text returned by the fetcher is plain text with no markup, control characters or bidirectional override characters, but it is still untrusted: threats 17 and 19 apply to it. The fetcher logs nothing, and a failure carries only a fixed reason code, so it can be logged without leaking an address or page content (threat 24).

Threat 19 cannot be fully prevented. A hostile item can still cause a wrong description of itself. The design limits the damage to that one item.

### Operations

| # | Threat | Measure | State |
|---|---|---|---|
| 21 | Secrets committed to the repository | Secrets only in deployment settings; the full history is scanned on every change | Built |
| 22 | A vulnerable dependency | Automated dependency alerts and weekly update pull requests | Built |
| 23 | A flaw in the project's own code | Automated code scanning | Planned for when the repository becomes public, when it is free |
| 24 | Item content leaks through logs or analytics | No analytics; no item content in logs. The worker's logger keeps only job and item identifiers, outcomes and fixed error codes, and drops everything else. Provider and database error messages are reduced to a code before they can be logged or stored; a database check allows only codes in `jobs.last_error` | Built for the worker; other components are Phase 1 |
| 25 | One user exhausts the AI budget | Per-user daily usage counters, filled by the worker for every job, including failed attempts; enforcement of limits is planned. The counters can undercount when a worker dies mid-job, never overcount | Counters built; limits are Phase 2 |
| 26 | Data loss | Scheduled encrypted backups and full export | Planned, Phase 2 |
| 27 | The AI provider keeps or trains on content | The deployer chooses the provider, including local models; per-item "don't analyze" switch. The switch can be turned on while a job runs: the worker reads it again before each AI call, and the database reads it under a row lock when the result is stored and discards the description and vector if it is on. A call already in flight cannot be recalled | Switch, worker checks and database check built; interface is Phase 1 |
| 33 | An outsider starts worker runs to burn compute or the AI budget | The worker route requires a server secret of at least 32 characters, compared in constant time. With no secret set, every request is refused. A run only processes jobs that already exist, so even a caller with the secret cannot create work | Built |
| 34 | A slow worker that lost its lock overwrites newer results, or a job is processed twice | Every claim hands out a new lock token. Storing a result or a failure requires the current token, and the whole result is written in one transaction | Built |

## What is not promised

- **A hosted operator can read searchable items.** The service must process content to tag and search it. Only the planned device-encrypted vault removes that ability, and vault items are not searchable by content.
- **The service key is a single point of failure.** Anyone holding it can read everything in that deployment. It must exist only in server-side deployment settings. In the code it is read in one module, `src/lib/supabase/service.ts`. A lint rule lets only files under `src/lib/worker/` (and that module's own tests) load it. The rule resolves each module name to a file, so it covers the alias, relative paths from any directory including the module's own, `export ... from`, `import()` and `require()`; it forbids re-exporting the module anywhere, and it rejects `import()` and `require()` with a computed name under `src/` outside the worker. It cannot see a worker module that passes the client on through its own exports, or code that builds a client from the key without this module. Those are checked in review.
- **The fake AI provider is not blocked in production.** A deployment configured with it stores placeholder descriptions. They are marked with the model id `fake/describe-v1`.
