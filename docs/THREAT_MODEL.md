# Tuckaway threat model

Status: 5 December 2026, Phase 1 in progress: sign-in, the safe page fetcher, the enrichment worker and the capture endpoint (signed-in session only) are built. Reviewed by the author only. An independent review is planned before any paid launch.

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
3. **Worker to database.** The worker holds the service key and is the only part of the running app that does. It must scope every query by the job's user. One tool outside the app also uses the key: the owner-creation script, which the deployer runs by hand. It calls only the account-administration API, for the one account it creates, and reads no tables.
4. **Worker to the public web.** The address is chosen by a user or by anyone holding a capture token, and the response by the page's author. Both are untrusted input. Only the safe page fetcher (`src/lib/fetcher/`) crosses this boundary.
5. **Worker to AI provider.** Item content leaves the deployment here. Replies are untrusted input.
6. **Anyone to the sign-in service.** The sign-in API is public and can be called directly with the public API key, without going through the app. Limits on sign-in emails and code attempts must therefore be settings of the sign-in service, not only application code.

## Threats

### Cross-user access

| # | Threat | Measure | State |
|---|---|---|---|
| 1 | A user reads another user's rows by querying the API directly | Row-level security on every table, one rule: `user_id` equals the signed-in user | Built |
| 2 | A user changes or deletes another user's rows | Same rule on update and delete, plus column-level grants | Built |
| 3 | A user creates rows owned by someone else | The owner column cannot be set by clients; it defaults to the signed-in user. The capture endpoint writes with the user's own session and refuses any request that names an owner, a status or a file path | Built |
| 4 | A user points an item at another user's file so the worker reads it for them | A database check requires an item's file to sit in its owner's folder. The capture endpoint never takes a path from a request: it builds the path from the session's user id and a checked item id, and looks the file up with the user's own rights | Built |
| 5 | The worker attaches one user's content to another user's item | Child tables reference `(item_id, user_id)` together, so a mismatch is rejected even for the service key | Built |
| 6 | A user reads another user's files | Private bucket; storage rules confine each user to their own folder | Built |
| 7 | A new table is added without access rules | A catalog test fails if any table lacks row-level security or a `user_id` | Built |
| 8 | A database view or function bypasses the rules | Catalog tests fail on views that run with their creator's rights and on any function exposed to the API | Built |
| 9 | A signed-out visitor reads anything | No privileges at all for the anonymous role | Built |
| 10 | A user forges enrichment results, job state or usage counters | Clients have read-only access to those tables and none to the job queue. The queue functions can be executed by the service role only | Built |

### Accounts and tokens

| # | Threat | Measure | State |
|---|---|---|---|
| 11 | Strangers create accounts on a personal deployment | Sign-ups off by default; the sign-in screen also asks the sign-in service never to create an account | Built and tested for local configuration, including direct calls to the sign-in service; to be applied to each hosted project (USE-11) |
| 12 | Password theft | Sign-in by one-time email code, Google optional. The app has no password field and never sets a password, and the owner-creation script makes the account through an invitation, because the plain "create user" call stores the hash of a random password. The sign-in service still has password calls of its own, reachable with the public key. A password-reset request sends a notice with no code and no link, so it leads nowhere. A session more than a day old cannot set a password, and the email that would let it carries no code | Built, with one gap. Open risk, recorded by the team and awaiting the owner's decision: the sign-in service has no setting that turns password sign-in off while keeping email codes, and none that stops a session less than a day old from setting a password. Someone holding such a session can set one and sign in with it afterwards. The owner is emailed when that happens. This needs a stolen session first (threat 13). The planned fix is Linear issue USE-29; it is not built. A session can also ask the sign-in service to attach a phone number, and no notice is sent for that. Locally the request is refused, but only because a phone number needs confirmation and the service has no SMS provider to send one with, so it fails with a server error. That is not a designed refusal. If such a refused request also carries a password, the password is not set, yet the owner is sent a false "a password was set" notice. A designed refusal, the false notice and the check of the hosted settings are all part of USE-29. Google is not built |
| 13 | Session theft leads to lasting access | Optional second factor; session list and sign-out everywhere. Until then: a stolen session cannot move the account to another address, because the change needs codes from emails that carry none; and the owner is emailed if a password is set or the address changes | Planned, Phase 2. Open risk, recorded by the team and awaiting the owner's decision: today a stolen session lasts until the owner signs out of that browser, and within its first day it can set a password that outlasts sign-out (threat 12; planned fix USE-29). Sign-out ends that browser's session: its cookies are cleared and its refresh token stops working, but a copy of the short-lived access token stays valid for up to an hour. Removing a password or ending all sessions is done by the deployer, in the sign-in service's dashboard or its database |
| 14 | A stolen capture token reads data | Tokens are checked by the capture endpoint only, which can only insert | Planned, Phase 1 |
| 15 | A database leak exposes capture tokens | Only a hash is stored, and the hash column is unreadable through the API | Built (storage); token issuing is Phase 1 |
| 35 | Someone guesses a sign-in code | Codes have 8 digits, work once and expire in 10 minutes; the sign-in service limits verification attempts | Built for local configuration; to be applied to each hosted project (USE-11) |
| 36 | Someone requests sign-in emails for the owner's address, to flood the inbox or use up the hourly email allowance so the owner cannot sign in | The sign-in service limits emails per address and per hour; sessions are long-lived, so the owner rarely needs a code | The limits are the sign-in service's own; the app adds none. Open risk, recorded by the team and awaiting the owner's decision. Someone who knows the owner's address can keep the owner from starting a new sign-in for as long as they keep it up. One request a minute to the sign-in service's code call or its password-reset call is enough: each one cancels the code the owner is waiting for and uses up the one email a minute the address is allowed. On the hosted built-in mail service, which sends about two emails an hour, the same requests also use up the hourly allowance. Sessions that already exist keep working, and nothing is read or changed. A CAPTCHA on the sign-in service, or a rate limit in front of it, would close this. That work is tracked as Linear issue USE-31 (Phase 2). It is not designed and not built |
| 37 | The sign-in screen reveals whether an address has an account | The screen gives the same reply for every address and for every failure | Built for the screen. Open risk, recorded by the team and awaiting the owner's decision: the sign-in service's own API still answers differently when sign-ups are off, and the screen can answer slightly faster for an address with no account because no email is sent |
| 38 | A crafted link sends the owner to another site after sign-in (open redirect) | The return address must be a path on the same site; the sign-in service's redirect list holds exact addresses, no wildcards | Built. The local redirect list is empty; the hosted list is USE-11 |
| 39 | A signed-out visitor reaches an app page, a server action or an endpoint | The request proxy denies by default. Its public list holds the sign-in page and the worker trigger, which checks its caller's secret itself (threat 33). Every server action, route handler and data read checks the session itself; the database rules (threats 1 to 10) remain the final barrier | Built for the pages and actions that exist. Each new action, endpoint and data read must make the check itself |
| 40 | Script running in a page steals the session | Session cookies cannot be read by page scripts, are sent only over HTTPS in production, and are not sent on cross-site form posts | Built |
| 41 | Another site makes the owner's browser sign out or perform an action (request forgery) | Sign-in, sign-out and later changes are form posts checked against the site's own origin; nothing changes state on a plain link | Built |
| 42 | Another site makes the signed-in owner's browser save items or reserve uploads through the capture endpoint | A request authenticated by the session cookie must carry an `Origin` header naming the app's own host, and must not be marked by the browser as coming from elsewhere; a request with no `Origin` is refused. The body must be `application/json`, which a plain form cannot send. Session cookies are not sent on cross-site posts either (threat 40) | Built. The check compares the host and not the scheme, and takes the app's host from `X-Forwarded-Host` when present, as Next.js does for server actions; a deployment behind a proxy that passes that header through from the client unchanged relies on the browser refusing to let a page set it |
| 43 | An upload link leaks | The link can create one file, at one path the server chose inside its owner's folder. It cannot overwrite, so it is useless once that file exists; it cannot read or list anything; and a change to the path breaks its signature. What is uploaded with it must still pass the bucket's type and size limits, and becomes an item only if the owner's own session confirms it | Built. The storage service fixes the link's lifetime at 2 hours and offers no shorter one. Until the owner uploads, someone holding the link can put their own file at that path, and the owner's confirm would then save it if its type matches. Recorded by the team, awaiting the owner's decision |
| 44 | Uploads that are never confirmed pile up as files with no item | Such files are in their owner's folder only, are not shown anywhere, and are limited to 10 MB each. A signed-in user can reserve and upload without limit until rate limits exist (threat 25) | Not built. A sweep that deletes files with no item is Linear issue USE-28. Open risk, recorded by the team and awaiting the owner's decision |
| 45 | A user learns that an item id exists in another account | Capture answers 409 when a client-chosen id is already used by an item the caller cannot see, with nothing of that item in the reply. Ids are random UUIDs, so one cannot be guessed, and knowing one gives no access (threats 1 and 2) | Not prevented. The same answer can be had from the database API directly, because item ids are unique across accounts. Recorded by the team, awaiting the owner's decision |

### Untrusted content

| # | Threat | Measure | State |
|---|---|---|---|
| 16 | A saved link makes the server fetch internal addresses | A single fetcher that allows only `http` and `https` on their default ports, refuses loopback, private, link-local, metadata and other non-public addresses in IPv4 and IPv6 forms, refuses a name if any of its addresses is internal, connects only to the address it checked, and checks every redirect the same way, up to five. Lint rules refuse static and literal dynamic imports of Node's network modules under `src/` outside the fetcher. A call to the global `fetch` with an address that is not fixed cannot be linted and is a review rule | Built; the `fetch` rule is by review |
| 17 | Saved content runs script in the browser | Content shown as plain text; strict content security policy; only `http` and `https` links accepted, by the capture endpoint and again by a database check | Link check built; rendering is Phase 1 |
| 18 | An uploaded file is something other than an image | The bucket accepts only JPEG, PNG and WebP up to 10 MB; files cannot be overwritten. The capture endpoint checks the announced type and size before it gives out an upload link, and checks the type and size that storage recorded before it saves the item | Built for the label and the size. Storage counts the real bytes but believes the announced type, and capture does not read the file, so bytes that are not an image are stored if they are labelled as one. They are served with the image type, never as a page. Checking the bytes before a model sees them is part of the image enricher (USE-19) and is not built |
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
| 24 | Item content leaks through logs or analytics | No analytics; no item content in logs. The worker's logger keeps only job and item identifiers, outcomes and fixed error codes, and drops everything else. Provider and database error messages are reduced to a code before they can be logged or stored; a database check allows only codes in `jobs.last_error`. The capture endpoint's logger keeps only the event, the item id, the kind, the outcome and the time taken; its replies hold an item id or a fixed error message, never the link or the note | Built for the worker and the capture endpoint; other components are Phase 1 |
| 25 | One user exhausts the AI budget | Per-user daily usage counters, filled by the worker for every job, including failed attempts; enforcement of limits is planned. The counters can undercount when a worker dies mid-job, never overcount | Counters built; limits are Phase 2 |
| 26 | Data loss | Scheduled encrypted backups and full export | Planned, Phase 2 |
| 27 | The AI provider keeps or trains on content | The deployer chooses the provider, including local models; per-item "don't analyze" switch. The switch can be turned on while a job runs: the worker reads it again before each AI call, and the database reads it under a row lock when the result is stored and discards the description and vector if it is on. A call already in flight cannot be recalled | Switch, worker checks and database check built; interface is Phase 1 |
| 33 | An outsider starts worker runs to burn compute or the AI budget | The worker route requires a server secret of at least 32 characters, compared in constant time. With no secret set, every request is refused. A run only processes jobs that already exist, so even a caller with the secret cannot create work | Built |
| 34 | A slow worker that lost its lock overwrites newer results, or a job is processed twice | Every claim hands out a new lock token. Storing a result or a failure requires the current token, and the whole result is written in one transaction | Built |

## What is not promised

- **A hosted operator can read searchable items.** The service must process content to tag and search it. Only the planned device-encrypted vault removes that ability, and vault items are not searchable by content.
- **The service key is a single point of failure.** Anyone holding it can read everything in that deployment. It must exist only in server-side deployment settings. In the code it is read in one module, `src/lib/supabase/service.ts`. A lint rule lets only files under `src/lib/worker/` (and that module's own tests) load it. The rule resolves each module name to a file, so it covers the alias, relative paths from any directory including the module's own, `export ... from`, `import()` and `require()`; it forbids re-exporting the module anywhere, and it rejects `import()` and `require()` with a computed name under `src/` outside the worker. It cannot see a worker module that passes the client on through its own exports, or code that builds a client from the key without this module. Those are checked in review.
- **The fake AI provider is not blocked in production.** A deployment configured with it stores placeholder descriptions. They are marked with the model id `fake/describe-v1`.
