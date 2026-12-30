# Tuckaway

Save it now, find it later.

Tuckaway is a private, open-source app for the things you want to keep: links, screenshots and notes. You save an item from your phone in two taps. The app reads and indexes it in the background, and you find it later from vague memory through one search box.

## Status

Tuckaway works, and the project's own copy is live on the free plans of Vercel and Supabase.

- **What it does.** You save links, notes and screenshots in the app, from Android's share sheet, by importing many screenshots at once, or from a script with a capture token. In the background, the app sends each one to an AI provider, unless you mark it "Don't analyze", and gets back a title, a summary and tags ("Where saved content goes"). One search box finds it again, by its words and by its meaning. You can export everything, and delete an item or your whole account. What you save is stored encrypted, but the app's own server can open it, so this is not end-to-end encryption.
- **Who can use it.** Anyone with an account, within the limits each account has. People can make their own account only while whoever runs the copy has sign-ups open, and a new copy starts with them closed ("Opening and closing sign-ups"). You can also run a copy of your own ("Deploying on free plans").
- **Not checked yet.** Using it on an iPhone, and the Android steps listed as open under "Phones". Any AI provider or model other than Claude Haiku 5.5 and text-embedding-3-small through Vercel AI Gateway. Restoring a backup into a new hosted project: the project's own backup was restored in full on 30 December 2026, but only to a local stack. The security has been reviewed by the author only.

`docs/ARCHITECTURE.md` and `docs/THREAT_MODEL.md` have the details.

## Principles

1. **Private by default.** Each person's data is isolated by the database itself.
2. **No lock-in.** The AI provider, the model and the hosting are replaceable settings.
3. **Saving is instant.** All slow work happens in the background.
4. **Built for one person first, structured for many.** Opening it to other people, on free plans with tight caps, is planned; `docs/ARCHITECTURE.md`, "Many users", has the numbers.

## Where saved content goes

To describe an item and make it searchable by meaning, the background worker sends it to the AI provider set in `.env.local`. What is sent: a note's text; a link's page text and the address as saved; an image without its metadata. When a describe call is answered as if a setting were wrong and the worker cannot yet tell whether the setting or that one item is at fault, it also sends one or two fixed, made-up items to check the settings: a short shopping list and a small drawn picture of three shapes and an invented word. They hold nothing saved and nothing personal, and the reply is dropped (threats 86 and 139). The embedding model, when one is set, gets the description together with the item's own text (the note, and a link's page text or the text read out of an image), and every search query (see the [threat model](docs/THREAT_MODEL.md), threat 27). An item marked "Don't analyze" is sent to no AI provider unless you press "Analyze this" on its page, which clears the mark for that one item (USE-61); a search query is sent whatever is marked. A title or tags you correct on an item's page are never sent to an AI provider, and do not change its search-by-meaning vector: search by keyword follows them at once (USE-50). The title an app sends with a shared link is never sent to an AI provider either (USE-209). The owner can make "Don't analyze" the default for every new item in Settings ("Don't analyze new items"); it applies to items saved from the app, shared from another app on Android, and saved with capture tokens alike, and a capture token cannot ask for an item to be analyzed while it is on. Turning it on also stops items still waiting to be read, including the rest of an import in progress, and pauses "Try again" and "Analyze this" while it is on; a call already under way cannot be recalled. Turning it off later does not analyze the items it stopped by itself: "Analyze this" on an item's page does, one item at a time. While it is on, an item that was described before, and is missing its search-by-meaning vector, still gets that vector from its stored description (USE-51; decision 111, taken on the owner's behalf under the 30-minute rule on 8 December 2026). It does not cover search queries. When an embedding model is set, Settings says so under the setting: "This doesn't cover searching: what you type in the search box is sent to the AI provider to find items by meaning." With no embedding model set, or with `SEARCH_DAILY_EMBED_CAP=0`, `AI_DAILY_CEILING_PER_USER_USD=0` or `AI_DAILY_CEILING_APP_USD=0`, no search query leaves the app's own server, and the line is not shown.

Stored images lose their location, time and device details in the background, whatever saved them: the add box, Android share, an import, a capture token or a direct upload (USE-58). The worker replaces each stored image with a clean copy of the same picture, keeping its orientation and colour profile, without recompressing it, and an export carries clean copies only. A capture-token save is cleaned within seconds when its own run starts, otherwise by the next scheduled run. A file that is not a whole JPEG, PNG or WebP cannot be cleaned and stays as it was saved; an export leaves it out. This cleaning makes no AI call and runs whatever "Don't analyze" says.

Which companies can receive that content depends on the provider setting. The app asks for what is listed here and nothing else. It does not check or promise what a company keeps; that is set by each company's own terms with the deployer.

| Setting | Companies that can receive saved content | What the app asks for |
|---|---|---|
| No AI settings (the default: `anthropic`, Claude Haiku 5.5; embeddings off) | Anthropic | Nothing beyond the request |
| A provider's own key: `anthropic`, `openai` or `google` | That one company, for that job | Nothing beyond the request |
| `openai-compatible` | Whoever runs that endpoint. A local model keeps content on the deployer's machine | Nothing beyond the request |
| `gateway` (Vercel AI Gateway), gateway settings blank | Vercel, and any company the gateway chooses that offers the model: not only its maker. In the live check of 5 December 2026 the gateway's replies listed Amazon Bedrock, Google Vertex AI and Microsoft Azure as fallbacks | Nothing: no retention terms, no limit on companies |
| `gateway` with `AI_GATEWAY_ONLY_PROVIDERS` | Vercel, and only the companies named, among those that offer the model | That the gateway use only those companies |
| `gateway` with `AI_GATEWAY_ZERO_DATA_RETENTION=true` | Vercel, and only companies that Vercel says have a zero data retention agreement with it for that model | That the gateway use only such companies |

What a deployer using the gateway can do, from Vercel's documentation as read on 6 December 2026:

- **Name the companies** with `AI_GATEWAY_ONLY_PROVIDERS`: gateway provider names from Vercel's [list of providers](https://vercel.com/docs/ai-gateway/models-and-providers/provider-options#available-providers), separated by commas. A name not on that list is refused before any request. It costs nothing extra and works on every Vercel plan ([pricing](https://vercel.com/docs/ai-gateway/pricing), [provider filtering](https://vercel.com/docs/ai-gateway/models-and-providers/provider-filtering-and-ordering)). A call none of the named companies can serve fails instead of going elsewhere. The list must include a company that serves each gateway model in use, the embedding model as well as the describe model.
- **Ask for zero data retention** with `AI_GATEWAY_ZERO_DATA_RETENTION=true`. It costs nothing extra per request but needs a paid account: bought gateway credits, or a Pro or Enterprise plan. Free credits do not count; on a free account the gateway refuses every such call with 403 ([zero data retention](https://vercel.com/docs/ai-gateway/security-and-compliance/zdr)). Read again on 9 December 2026 (the page dated 21 November 2026): a Hobby team qualifies once it has bought credits, and a request from a team that does not is refused, never served without the terms. So with the setting on, an item that is described shows that the gateway accepted the terms; the app does not log the gateway's own confirmation (USE-98). Vercel's page lists which companies have such an agreement and what each excludes. Two exclusions matter for the models used so far: OpenAI's embedding models are not covered by OpenAI's agreement, so with this setting on, `openai/text-embedding-3-small` can be served only by Microsoft Azure (the one other company the gateway's model list showed for it when QA read it on 6 December 2026); and no Claude Fable model is covered by any company. The gateway's team-wide switch for the same thing is a setting in Vercel's dashboard and costs $0.10 per 1,000 requests; the app does not need it.
- **Both together**: the list must name, for each gateway model, a company that has the agreement for that model, or that step can never be served. For Claude Haiku 5.5 and `openai/text-embedding-3-small` that means `azure` must be on the list, for example `anthropic,azure`. The list `anthropic,openai` leaves the embedding model with no company at all. The app cannot check this before a request: which company serves which model, and under which terms, is known only to the gateway.
- **Leave the gateway out**: use a provider's own key, which reaches one company, or a local model through `openai-compatible`.

When the gateway cannot serve a call under these settings, what happens depends on the step:

- **Describing an item**: the worker checks the answer with its made-up probes (above), then logs one `ai_settings_wrong` line with the step `describe` and the kind of setting, `terms` when no company on the list offers the model or none meets the retention terms, or `permission` when the account may not ask for them, and stops the run. Items stay waiting with no attempt used, at every run, until the settings change.
- **Embedding an item**: the worker logs one `ai_settings_wrong` line with the step `embed` and the kind of setting, makes no more embed calls in that run, and stores the description without a vector. The item is ready and keyword search finds it, but not by meaning until it has a vector. This happens to every item saved while the settings stay so. Once they are fixed, later worker runs add the missing vectors from the stored descriptions, with one embed call each and no new describe call: up to 20 a run, one item per account at a time, each account's oldest first (USE-51).
- **Searching**: the query cannot be embedded, so each search answers by keyword only. Nothing on screen says so.

Both answers were seen in the USE-39 live check on 6 December 2026, and both are read as the setting `terms`. When no company in `AI_GATEWAY_ONLY_PROVIDERS` offers the model at all, the gateway answers 400 `invalid_request_error` with the message "No available providers match the 'only' filter", and no code. When the list names companies but none with the agreement, or no company has one, it answers 400 `no_zdr_providers_available`. Any other refusal of the request is still read as a refusal of the item (threat 93).

**Recommended values for a deployment through the gateway**, from that live check: `AI_GATEWAY_ONLY_PROVIDERS=anthropic,azure` and `AI_GATEWAY_ZERO_DATA_RETENTION=true`. With these, Claude Haiku 5.5 was served by Anthropic and `openai/text-embedding-3-small` by Microsoft Azure, both under zero data retention, with no fallback company. The check cost $0.00014 in all. The gateway's model list also shows `bedrock`, `claudeaws` (Claude Platform on AWS) and `vertexAnthropic` (Claude on Google Vertex AI) serving Claude Haiku 5.5 under zero data retention. Adding any of them gives describe a fallback when Anthropic is down, but sends saved content to one more company. The owner decided on 6 December 2026 not to add them: the deployment uses `anthropic,azure` only, with no fallbacks.

A gateway setting the app cannot read (an unknown company name, or a retention value other than `true`, `false` or blank) is checked only when a step uses the gateway. Then worker runs end at once with the outcome `ai_config` and claim nothing, so every item waits, and search answers by keyword and logs `config_error`. Neither log line names the setting.

Not asked for: the gateway also offers an option that keeps calls away from companies that train on prompts (`disallowPromptTraining`, free on every plan, [documentation](https://vercel.com/docs/ai-gateway/security-and-compliance/disallow-prompt-training)). The app does not send it.

Both gateway settings are blank in `.env.example`, so a new deployment asks for nothing until the deployer fills them in. For the project's own deployment, the owner decided on 5 December 2026 to ask for zero data retention and a limit on companies if the gateway plan offers them at no extra cost, and otherwise to ask for nothing and say so here. Zero data retention needs a paid account, so on free credits it is not asked for. The owner has since bought gateway credit, so per-request zero data retention is free on that account, and on 6 December 2026 the owner decided to turn on both settings for that deployment: `AI_GATEWAY_ZERO_DATA_RETENTION=true`, and an `AI_GATEWAY_ONLY_PROVIDERS` list that includes a company offering zero data retention for each model (`azure` for the embedding model). The USE-39 live check recommends `anthropic,azure` (above); on 6 December 2026 the owner decided on that list alone, with no fallback companies.

### Changing the policy pages

The project's privacy policy, terms of use and public deletion page are static pages on the landing site, `usetuckaway.com/privacy`, `/terms` and `/delete-account`, in the separate `tuckaway-site` repository (decision 146), from the merge of tuckaway-site#4 (USE-99). Until then they are not published. The threat model's section "Companies that receive users' data" lists exactly the companies the privacy policy names, with what each receives. A change to one changes the other in the same piece of work.

- **In this repository,** `pnpm check` runs `tests/companies.test.ts`. It reads that table and fails if a company the test knows is missing from it, if the threat model names a known company elsewhere but neither in the table nor in its list of companies that receive nothing, or if the closing sentence about the policy is gone. A new company means a new row in the table and a new name in the test.
- **Against the published policy,** no test can compare them, because the site lives in another repository with no CI. That cross-check is QA's written check, recorded on the issue that changes either: every company in the threat model's table is in the policy's "Who else receives your data" with what it receives, every row of the policy's table is in the threat model's, and the companies that receive nothing match the policy's sentences about them.
- **In the app's settings,** whenever either page's "Last changed" date moves, set `TERMS_VERSION` on Vercel to the later of the two dates and redeploy. See "The privacy policy and terms links (USE-169)".
- **The website's own promise,** "no analytics, no cookie, no script" (threat 242), holds from the merge of tuckaway-site#4 and the owner's Web Analytics step, and only while Vercel's Web Analytics, Attack Challenge Mode and any firewall challenge rule stay off for `tuckaway-site`. Change the policy first if any of them is turned on.

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Threat model](docs/THREAT_MODEL.md)
- [Design](docs/DESIGN.md)
- [Security policy](SECURITY.md)
- [Contributing](CONTRIBUTING.md)

## Running locally

You need pnpm, Docker, jq (`pnpm check` runs CI's Supabase CLI check, which uses jq) and, for `pnpm test:built`, Google Chrome or Chromium. pnpm itself runs on the Node.js in your shell, which must be 22.13 or later. With Corepack, which comes with Node.js 22 and 24 (`corepack enable` once), `pnpm` is always the version that `package.json` names in `packageManager`. Node.js 25 and later come without Corepack, so keep your shell on 22 or 24, and don't run `nvm use` in the checkout: `.nvmrc` says 26, for CI, and a shell switched to 26 has no `pnpm`. If your shell's Node.js is 25 or later, add Corepack to it once with `npm install -g corepack`, then run `corepack enable`. The repository brings everything else, and nothing is installed for the whole computer:

- **Node.js 26.** `pnpm install` downloads the release that `pnpm-lock.yaml` pins (from `engines.runtime` in `package.json`) from nodejs.org into `node_modules`, and stops unless it matches the lockfile's sha256. Every `pnpm` script and `pnpm exec` command runs with it, whatever `node -v` says in your shell. Vercel's builds get it the same way, from nodejs.org and checked against the same sha256, unless the build cache of an earlier build already holds it.
- **Supabase CLI 3,** the `supabase` devDependency. `pnpm db:start`, `pnpm db:reset`, `pnpm test:db` and the other scripts use it. Run it yourself as `pnpm exec supabase …`. A `supabase` installed some other way, such as with Homebrew, is not used and can stay at any version. A command with `--remote` goes to the linked hosted project, unless a `SUPABASE_PROJECT_ID` variable names another one (see step A2). In a checkout with no link and no such variable, it lists every project in your Supabase account and asks you to pick one instead, so run `pnpm exec supabase link` first (step A2 under "Deploying on free plans"), and check the project it names before you answer yes.

`npm` and `npx` work in the checkout too, on any Node.js. Once `pnpm install` has run, a package started with `npx` in the checkout runs on its Node.js 26, because npx puts `node_modules/.bin`, where pnpm links that Node.js, first on `PATH`. Run the repository's own tools with `pnpm exec …`, such as `pnpm exec tsc -v`.

**Close the local stack to your network.** Supabase CLI 3.7 opens the local stack's ports, 54321 to 54324, on every network your computer is on. Anyone on the same Wi-Fi could then sign in to the local database as a superuser with the password every local stack shares, use Studio, which asks for no sign-in, and read your sign-in codes in the mail viewer. `pnpm db:start` starts the stack on a Docker network that publishes its ports only on 127.0.0.1. On Linux, with Docker Engine 28.0.0 or later (28.3.3 or later if firewalld runs), that closes them. Docker Desktop doesn't pass that address on: on macOS its own listener still answers on every network. There, set Docker Desktop's port binding behavior to "Localhost only" (Docker Desktop 4.52 or later), or block incoming connections to Docker in your firewall. After `pnpm db:start`, run `pnpm db:ports`. It lists the stack's ports and where each one answers. It exits with 1 while any of them answers beyond your computer, and with 2 when it can't tell, as on Windows. Until it passes, use the stack only on a network you trust.

**Settings that stop `pnpm db:start`, `pnpm db:stop`, `pnpm db:reset` and the database tests** (USE-247, USE-298). The Supabase CLI takes a `SUPABASE_*` variable in place of the setting in `supabase/config.toml`. The Bun it is built with also loads every name in the checkout's `.env` files into it, Docker's and Podman's own included. So one stray line could make these commands start, stop or empty another stack, or use another Docker or Podman, and make the tests change another stack's users and rows. The three commands stop before running anything, and `pnpm test:db`, `pnpm test:built` and `pnpm test:live` stop before any test runs, when:

- a file whose name starts with `.env`, in the checkout's folder or in `supabase/`, other than the committed `.env.example`, sets a `SUPABASE_*` variable other than the app's own `SUPABASE_SECRET_KEY`, or one of Docker's own: `DOCKER_HOST`, `DOCKER_CONTEXT`, `DOCKER_CONFIG`, `DOCKER_TLS_VERIFY`, `DOCKER_CERT_PATH` or `DOCKER_API_VERSION`, or Podman's `CONTAINER_HOST` or `CONTAINER_CONNECTION`, which the CLI uses when Docker doesn't answer;
- the checkout's folder holds a `bunfig.toml`;
- your shell sets a `SUPABASE_*` variable other than `SUPABASE_SECRET_KEY` and `SUPABASE_ACCESS_TOKEN`, or `BUN_OPTIONS`.

They name the file and the variable, never its value. `node scripts/stack-guard.mjs` runs the same check alone. Docker's and Podman's variables in your shell still apply, as they do for any `docker` command. The CLI runs without `SUPABASE_SECRET_KEY`, `SUPABASE_ACCESS_TOKEN`, `NODE_ENV`, `BUN_ENV` and `NODE_OPTIONS`, which it doesn't need. A command you run yourself with `pnpm exec supabase …` gets no such check.

**Flags they refuse** (USE-298). Each command acts only on this checkout's stack. `pnpm db:reset` takes only `--no-seed`, `--sql-paths`, `--version`, `--last`, `--local`, `--debug` and `--help`. `pnpm db:stop` takes only `--no-backup`, `--debug` and `--help`. Both refuse every other flag and word, before running anything: `--remote`, `--linked`, `--db-url` and `--project-ref` send a reset to a hosted database, `--all` and `--project-id` stop other checkouts' stacks, and `--workdir` and `--stack` reach another folder's settings or another stack. A `--` before the flags is refused too. `pnpm db:start` refuses `--network-id`, because it puts the stack on the network it makes, with the ports on 127.0.0.1. It also refuses `--workdir` and `--stack`, and passes its other flags, such as `--exclude`, on. A refusal names the flag, never its value or any other word.

In a new checkout or worktree, from a new terminal:

```sh
pnpm install                        # also downloads Node.js 26 and Supabase CLI 3 into node_modules
pnpm exec node -v                   # v26.x: the Node.js every pnpm script runs with
pnpm exec supabase --version        # 3.x: the version package.json pins
pnpm db:start                       # starts a local database and applies the migrations
pnpm db:ports                       # every port must answer only on this computer
cp .env.example .env.local          # then fill it in, see below
pnpm content-key:new --made-up --out .env.local   # a made-up content key for this computer
pnpm owner:create you@example.com   # makes your account; see "Sign-in setup"
pnpm dev                            # http://localhost:3000
```

Fill in `.env.local` using the values that `pnpm db:start` prints: the project URL, the publishable key and the secret key. The AI settings are described in `.env.example`. `pnpm content-key:new --made-up` fills in `CONTENT_KEY` and `CONTENT_KEY_CHECK` with a made-up key whose id is `k0`, which a production deployment refuses; without them every save answers with a server error, and the server's log says which setting to fix (see "The content key").

Under `pnpm dev` the session cookie is `tuckaway-auth-token`, without `Secure`, so it works over `http`. A production build (`pnpm build && pnpm start`) names it `__Host-tuckaway-auth-token` and marks it `Secure`, even on `localhost`.

`pnpm dev` and `pnpm build` first build the share worker, `public/sw.js`, from `src/lib/share/worker/` (USE-388), and `pnpm check` builds it where it is missing. The file isn't in the repository: edit the TypeScript, never the built file. A running `pnpm dev` doesn't rebuild it, so after a change there run `pnpm exec node scripts/build-share-worker.mjs development`, or start `pnpm dev` again. The two builds differ in the names of the sign-out cookies the worker watches, and `pnpm start` serves whichever was made last: after `pnpm dev`, run `pnpm build` again first (USE-389).

The project URL is also written into the app's content security policy, as the one other origin pages may send requests to (the sign-in page's request for a code). Pages load no images from it: since USE-130 every saved picture comes through the app's own address. Like every `NEXT_PUBLIC_` setting it is fixed when the app is built: a copy built with one project URL and run with another cannot sign in or show its pictures. It must be `https`, or `http` on `localhost`, `127.0.0.1` or `[::1]`; any other value stops `pnpm build` and `pnpm start` with a message that names the setting.

**The local app answers only on your computer** (USE-220). `pnpm dev` and `pnpm start` listen on 127.0.0.1, so http://localhost:3000 and http://127.0.0.1:3000 open the app, and no other device on your network can. Your browser keeps a separate sign-in for each of the two addresses. `pnpm dev -p 3215` uses another port for one run.

**A phone and the local app.** To open the local app on an Android phone, such as for screenshots, connect the phone by USB with USB debugging on, run `adb reverse tcp:3000 tcp:3000` and `adb reverse tcp:54321 tcp:54321`, and open http://127.0.0.1:3000 on the phone. The phone reaches your computer through the cable, so nothing needs to answer on your network. The same two commands work with a running Android emulator.

**Letting other devices open the local app, for one run.** `pnpm dev -H 0.0.0.0`, or `pnpm start -H 0.0.0.0`, answers on every network your computer is on, at `http://<your computer's address>:3000`. The next run without `-H` is closed again. While it runs:

- Anyone on those networks can open the app's pages and call its API. Under `pnpm dev` they can also read its source code.
- It is plain `http`, so others on the network may read what is sent.
- If the stack's mail viewer answers there too (`pnpm db:ports` says so), they can read a sign-in code there and use any account on the stack.

So do this only on a network you trust, and with made-up data. Use `pnpm start` for it, after `pnpm build`: under `pnpm dev` the pages open on another device but don't react, because Next.js refuses its development connection there. Another device can't sign in this way: its sign-in page asks for the code at the project URL, which is 127.0.0.1, the device itself. To sign in on a phone, use the cable as above.

## Sign-in setup

There are no passwords. You type your email address, receive a 10-digit code that works once and expires 10 minutes after it was sent, and type it in. Within a minute of the last code, asking again sends nothing; after that, a new code replaces the one before it. If you have more than one code, try the newest first, then any that arrived at the same time. You stay signed in on that browser until you sign out.

A deployment can also offer "Continue with Google" (USE-119), for an account that already exists and whose address is a Gmail address or a Google Workspace address. It sends no email, so nobody waits for a code. It creates no account, and email codes keep working for every account. It is off until the deployer sets it up: see "Continue with Google (optional)" under "Deploying on free plans".

You can also turn on an authenticator app in Settings > Sign-in (USE-49). Signing in then needs the code from your email and, within 15 minutes of it, the 6-digit code from the app on your phone, so someone who can read your email still cannot get in. Until both codes are given, the session reaches nothing, through the app or the database. Turning it on signs out your other devices; capture tokens keep working. Turning it off needs a current code from the app, and signs out your other devices too. There are no backup codes: if you lose the app, whoever runs the deployment removes it in the Supabase dashboard (see "If you lose your authenticator app" below), so keep a backup of the setup key on a second device or in a password manager.

A new person can create an account from the sign-in page with an email code (USE-106), but only while the deployer has sign-ups open: see "Opening and closing sign-ups" under "Deploying on free plans". They are closed until then, and closed by default. While they are closed, nobody can create an account from the sign-in screen, and the sign-in page looks as it did before. Either way the screens give the same reply for every address, and the deployer can create an account from a terminal:

```sh
pnpm owner:create you@example.com
```

The script needs `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SECRET_KEY`. It prints which project it is about to change and the new account's id, never the key. It creates one account with no password and does nothing else. Running it again for the same address changes nothing.

To make an account for someone else, see "Making an account for someone else" under "Deploying on free plans".

### Locally

1. The script reads `.env.local`, so after `pnpm db:start` and filling that file in, run `pnpm owner:create you@example.com`.
2. Open http://localhost:3000 and ask for a code.
3. No real email is sent. Read the code in the local inbox at http://127.0.0.1:54324.
4. `pnpm db:reset` deletes the account. Create it again afterwards.
5. To try "Continue with Google" on the local stack, follow the comment above `[auth.external.google]` in `supabase/config.toml`. Its two variables are `LOCAL_GOOGLE_CLIENT_ID` and `LOCAL_GOOGLE_SECRET`, in `supabase/.env`. They don't start with `SUPABASE_`, so `pnpm db:start` accepts them.

The local sign-in settings are in `supabase/config.toml` and the emails are in `supabase/templates/`. After changing either, run `pnpm db:stop` and `pnpm db:start`.

### On a hosted Supabase project

Set these in the Supabase dashboard, under Authentication, to match `supabase/config.toml`. Set up your own mail provider first: on the free plan Supabase refuses every change to the email templates (`entitlement_required`, feature `auth.email_templates`) until custom SMTP is set, and its default sign-in email holds only a link, with which code sign-in cannot work. The rows marked "script" are set in one go by `pnpm hosted:auth`, below the table.

| Setting | Value |
|---|---|
| Your own mail provider (Emails > SMTP Settings) | Required. See "Sign-in emails" under "Deploying on free plans" for the settings and a worked example |
| Allow new users to sign up | Off, for good, also once sign-ups are open (USE-106, decision 135). The app's own server makes each new account, after its switch, its bot check and its cap on accounts; with this on, anyone holding the publishable key could make one past them. `pnpm hosted:auth` reads it back as `disable_signup: true` |
| Allow anonymous sign-ins | Off |
| Email provider | On |
| Email code length | 10. Script |
| Email code expiry | 600 seconds, 10 minutes (decision 115). Script |
| Interval between emails to one address | 60 seconds (decision 115). Within it, a request for that address sends nothing; after it, a request sends a new code, which replaces the one before it and goes to the address's own inbox (threat 36). The dashboard shows it only once custom SMTP is on, as "Minimum interval between emails" in the SMTP settings. Script |
| Confirm email | On. Otherwise a change of address made with a session is applied at once |
| Secure email change | On |
| Secure password change | On |
| Minimum password length (Providers > Email) | 73. Supabase refuses any password longer than 72 characters, so no password is ever accepted. If the dashboard will not take 73, try the Management API (`PATCH /v1/projects/{ref}/config/auth` with `password_min_length: 73`); if that refuses too, tell the team (threat 12) |
| Send SMS hook (Hooks) | On, type Postgres, function `private.refuse_sms`. The function comes from the migrations; apply them first. It refuses every text message, so a phone number is never attached to an account |
| "Magic Link" email template | Script. Subject "Your Tuckaway sign-in code" and the body from `supabase/templates/magic_link.html`, which says the code expires 10 minutes after it was sent and, directly under the code, not to give it to anyone (USE-165). It prints the code digit by digit, `{{ slice .Token 0 1 }}` to `{{ slice .Token 9 10 }}` joined by `&zwnj;`, in exactly the markup the script checks, so mail apps don't make it a phone link (USE-170), and holds no link. The default template contains only a link, and sign-in does not work with it |
| "Confirm signup" email template | Script. Subject and body from `supabase/templates/confirmation.html`. No code and no link. Tuckaway never asks for this email, but anyone can ask the sign-in service to send it again while an account is being created |
| "Invite user" email template | Script. Subject and body from `supabase/templates/invite.html`. No code and no link. `pnpm owner:create` and the create-account step make each account through an invitation without sending this email; the dashboard's "invite" button would send it |
| Phone provider | Off, with "Confirm phone" on (it is called "Enable phone confirmations" in some versions). Otherwise someone signed in could attach a phone number to the account without any notice |
| "Reset Password" email template | Script. Subject "Your Tuckaway sign-in code" and the body from `supabase/templates/recovery.html`. It carries the sign-in code and the warning under it exactly as the "Magic Link" template does, the code digit by digit in the markup the script checks (USE-170, USE-165), and no link: a reset makes the same code as a sign-in request, so a stranger's reset request then puts a working code in your inbox instead of only starting the wait (threat 36). The default template holds a link |
| "Change Email Address" email template | Script. Subject and body from `supabase/templates/email_change.html`. No code and no link |
| "Reauthentication" email template | Script. Subject and body from `supabase/templates/reauthentication.html`. No code |
| "Password changed" and "Email address changed" notification emails | Script. On, with the subjects from `supabase/config.toml` and the bodies from `password_changed.html` and `email_changed.html` |
| Multi-factor authentication: authenticator app (TOTP) | On, for enrolling and for verifying. It is on by default on hosted projects and free on every plan. The optional second step at sign-in uses it (USE-49) |
| Multi-factor authentication: phone (SMS) | Off. A paid add-on, and Tuckaway accounts have no phone number (threat 12) |
| Multi-factor authentication: WebAuthn, and passkeys | Off, if the dashboard shows them |
| Multi-factor authentication: recovery codes | Off, if the dashboard shows them. Tuckaway uses none; see "If you lose your authenticator app". Turning them on needs the team to read the sign-in service's steps for removing an authenticator app again first, because two protections rest on their being off (USE-290) |
| "MFA method added" and "MFA method removed" notification emails | Script. On, with the subjects from `supabase/config.toml` and the bodies from `mfa_factor_enrolled.html` and `mfa_factor_unenrolled.html`, which carry no code and no link. Decided by the owner on 7 December 2026 (decision 79): off on Supabase's own mail service, where each would use one of the two emails an hour that sign-in codes need, and on with your own mail provider, which a hosted project now needs. The local stack keeps them off |
| Site URL | The address of your deployed app |
| Redirect URLs | Exactly `https://<app>/sign-in/google/callback`, "Continue with Google"'s return address on your app's address (USE-119), and nothing else. Never a wildcard (threat 38). The script fails on any other value once the Site URL is your app's `https` address, and on a wildcard always |
| Google provider (Providers > Google) | Off, unless you follow "Continue with Google (optional)". On, it holds the client ID and secret from your own Google Cloud project, and "Skip nonce check" stays off |
| Manual linking, and Google's "Skip nonce check" | Both off. Script: it sends both as off on every project, Google or not. With manual linking on, a stolen session could link the thief's own Google account and keep a way in (threat 200) |
| Rate limits | Leave the others at their defaults. The script sets four: the limit on code checks (token verifications) per IP address in 5 minutes, 60, up from 30, because the app checks every visitor's code from its server's address (threat 146; the owner's decision of 9 December 2026, recorded on USE-100, which lowered USE-117's 150); the limit on code requests (sign-ups and sign-ins, `rate_limit_otp`) per IP address in 5 minutes, 10, down from 30, because a person needs one to three (USE-103, threat 230; the owner's decision of 16 December 2026); the limit on session refreshes (token refreshes, `rate_limit_token_refresh`) per IP address in 5 minutes, 150, the service's own default, sent and read back so that a change shows, because the app refreshes every visitor's session from its server's address (USE-123, threat 253, decision 167); and emails sent per hour, 20 for the whole app (decision 115). `supabase/config.toml` raises the code-check limit to 1,000 and keeps the code-request limit at 30 for the local database tests only (threat 35); neither value is ever sent |
| CAPTCHA protection (Authentication > Attack Protection) | Off until the app sends tokens, then On with Cloudflare Turnstile and the same widget's secret key as Vercel's `TURNSTILE_SECRET_KEY`, in the order under "The security check (USE-103)". Read back by the script, never set by it: on with any provider but Turnstile fails the run, and off is marked "turn on before sign-ups open (USE-113)" |
| Write audit logs to the database (Authentication, Audit Logs) | Off. The sign-in service then keeps its log only in Supabase's own log store, for 24 hours, as the privacy policy says; turned on, the database would also keep each sign-in, refresh and account change with the address until something deletes it. Nothing in Tuckaway needs it on. `pnpm hosted:auth` can't read it: Supabase's Management API has no field for it, so check it here |

The interval between emails has no field in the dashboard, so the script `scripts/hosted-auth.mjs` sets it with Supabase's Management API, together with the code expiry and length, the whole app's emails an hour, the limits on code checks, code requests and session refreshes per address, the subject and body of every email template, the four notification emails, and two switches for Google that stay off on every project ("Skip nonce check" and manual linking). It then reads the configuration back. It does not set the mail provider: put the SMTP password into the dashboard only. Nor does it set the Google provider, its client ID or secret, or the redirect URL: the secret goes into the dashboard only, the provider is turned on there together with it, and the redirect URL holds your app's address. Nor does it set the CAPTCHA: its secret goes into the dashboard only, and it is turned on in its own step, after the app sends tokens (see "The security check (USE-103)"). Create a personal access token (your account's Access Tokens page), use it for this script only, and delete the token afterwards:

```sh
# macOS: copy the token, then run this. The token is read from the clipboard, which is cleared at once, before anything is sent.
pnpm hosted:auth <project ref>

# Elsewhere: give the token on standard input.
read -rs TOKEN; printf %s "$TOKEN" | pnpm hosted:auth <project ref>; unset TOKEN
```

The ref is in the project's address, `https://<project ref>.supabase.co`. The token reaches the script on its standard input or from the clipboard, never on a command line that other programs on the computer can list, and it is never printed. The script sends only a personal access token, which starts with `sbp_`: anything else, such as the Resend key from step A4 still on the clipboard, is refused, unsent and unprinted, and the clipboard is cleared all the same. Before it sends anything, the script checks the templates. None may be empty. The sign-in and reset emails must hold the code's markup, ten one-digit slices of the code joined by `&zwnj;`, exactly once and no other template action; no other email may hold a template action or name the code (`.Token`) at all; and no email may carry a link, matched in any case (USE-170). A template the sign-in service could not parse would be replaced by its default, which holds a link, so the check is exact (threat 243). Since USE-171 every template must also be made only of the markup today's templates use: the tags `<p>`, `</p>`, `<strong>` and `</strong>`, and the code's paragraph with its one style, each written exactly as there. No tag or attribute's quote may be left open, because the sign-in service can't render such a template and would send no email. No character reference but the code's `&zwnj;` is allowed. No text may look like a web address or domain name, such as `evil.example.com` or `203.0.113.7`, which a mail app may make a link: a dot between a letter, digit or mark and a letter, with no space, counts, and so do four numbers joined by dots. "1.5" and "sent. A new code" pass; "e.g.", "i.e." and "a.m." don't, so the emails' words avoid them. This check reads the text as a mail app shows it: with bold, `&zwnj;` and the other invisible characters taken out, and compatibility forms, such as full-width letters and dots, made plain. The link check reads that text too, so `ht&zwnj;tps://` is refused, and it also refuses `://`, whatever the scheme. The invisible characters are Unicode's format characters, such as a zero-width space, and the others Unicode lets an app leave unseen, such as variation selectors and the combining grapheme joiner; an invisible letter still counts as a letter. Since USE-223 the subjects are checked too, because the sign-in service runs a subject as a template as well, and inbox lists and lock screens show it. No subject may hold `{{`, the start of a template action, so `{{ .Token }}` can't put the code there, nor `{{ .ConfirmationURL }}` a working sign-in link. The link and address checks read a subject as written, as a mail app shows it and as they read a template, so whatever they refuse in a template they refuse in a subject; a subject shows `<evil.example>` as it is, so that is refused too. No subject may hold `=?`, the start of an encoded word, which a mail app decodes, so it could spell out a link. A mail app shows a subject as plain text, so the tag, attribute and character-reference checks don't apply to it. Each refusal names the template or subject and the reason, never its text, and nothing is sent. It also checks the code settings against the threat model: a 10-digit code, an expiry of exactly 600 seconds (the sweep of sign-ups nobody claimed and the create-account step's words count on 10 minutes), an interval of at least 60 seconds and no longer than the expiry, 1 to 100 emails an hour, 1 to 30 code requests per address in 5 minutes (threat 230), and at least 150 session refreshes per address in 5 minutes (threat 253). It prints:

- `PATCH status: 200`. On any other status it prints the error message from the reply and stops. The reply to a successful call is the whole sign-in configuration, the SMTP password included, so it is never printed.
- While Supabase is still applying the change, "Waiting for Supabase to apply the change: …". Supabase answers the PATCH before the new values read back, so the script reads them again every 5 seconds until everything it sent reads back, and says "The change read back after … s." If they have not read back after 60 seconds, it says "Gave up waiting after 60 s." and shows the values that differ. A wrong redirect URL is not waited for: the script does not send it.
- Under "Read back", each value it sent: `smtp_max_frequency: 60`, `mailer_otp_exp: 600`, `mailer_otp_length: 10`, `rate_limit_email_sent: 20`, `rate_limit_verify: 60`, `rate_limit_otp: 10`, `rate_limit_token_refresh: 150`, `external_google_skip_nonce_check: false`, `security_manual_linking_enabled: false`, every subject, every notification `true`, and for each template body "as in the repository".
- The dashboard settings from the table, such as `disable_signup` and `password_min_length`, with "<- the README asks for …" next to any that differ and "unknown" for any the reply leaves out or holds as `null`, and the site URL and SMTP host, user and sender, which are not secret. For Google: `external_google_enabled`, `external_google_client_id` and `external_google_secret` as "set" or "not set" (never their values), and `uri_allow_list`, with "<- the README asks for …" when it is not exactly the callback on the Site URL's address, and "<- never a wildcard" for a `*`. Either one fails the run like a value that did not read back, and the script says what Redirect URLs must be. For the CAPTCHA (USE-103): `security_captcha_enabled` and `security_captcha_provider` as they are, and `security_captcha_secret` as "set" or "not set" (never its value). Off is marked "<- turn on before sign-ups open (USE-113)" and does not fail the run; on with a provider other than `turnstile` fails it, because the app's pages send Turnstile tokens only and every code request would be refused.

It ends with "Every setting the script sent reads back as sent." If it says that something differs, or a dashboard value is marked, stop and tell the team: without these values a stranger can keep you from signing in (threats 36 and 148). Check any "unknown" setting against the table in the dashboard. Run it again after any change to the templates, to `supabase/config.toml` or to the script: since USE-117 it also raises the code-check limit, so a project set up before then needs one more run.

Apply the migrations to the hosted database too (`pnpm exec supabase db push --remote`, as in step A2 under "Deploying on free plans"). One of them, `20261206150000_no_passwords_no_phones.sql`, adds the hook's function and a trigger on `auth.users` that refuses any password or phone number written to an account, whichever way it is written. Another, `20261207050000_reopen_code_window.sql`, added a second trigger that let you ask for a new code as soon as one was used (USE-31); `20261209020000_drop_reopen_code_window.sql` removes it again, because with a minute between codes it saved at most that minute (USE-119). `20261207060000_second_step.sql` (USE-49) adds three triggers on Supabase's sessions and authenticators: the app code must follow the email code within 15 minutes, an account has one authenticator app, and removing it through Supabase needs a code from it given in the last 5 minutes. It also puts a guard policy on every table a signed-in user can reach, and on storage. `20261209050000_google_identities.sql` (USE-119) adds a trigger on `auth.identities` that refuses a Google identity unless its address is a verified Gmail address or a Workspace address with a matching `hd`, and is its account's own address (threat 200). `20261216100000_sign_ups.sql` (USE-106) adds `sign_up_claim` on `auth.users`, which holds an account made by the create-account step to the cap on accounts when it is first signed in to. `20261220120000_review_account.sql` (USE-110) adds `review_account_no_factor` on `auth.mfa_factors`, which refuses an authenticator app to the one review account. `20261222140000_delete_account_forgets_last.sql` (USE-237) adds `refresh_takes_account_first` on `auth.refresh_tokens`, which makes a session's renewal take its account's row first, without waiting, so that it never meets the account's deletion in a deadlock. `20261223080000_removal_takes_account_first.sql` (USE-236) adds `removal_takes_account_first` on `auth.mfa_factors`, which makes the removal of a confirmed authenticator app take its account's row first, without waiting, so that it never meets the account's deletion in a deadlock. `20261223120000_flow_state_account_exists.sql` (USE-242) adds `flow_state_account_exists` on `auth.flow_state`, which refuses a Google sign-in in progress that gets an account that no longer exists, so that one coming back as its account is deleted leaves nothing of it behind. `20261223210000_account_record_bounds.sql` (USE-395) adds `account_details_bounded` on `auth.users`, which refuses more than 16 KB of the details an account can keep about itself in the sign-in service. `20261223220000_write_pace.sql` (USE-398) adds `a_write_pace` on `auth.mfa_factors`, which counts adding an authenticator app toward the pace of the account's writes. Afterwards, check in the SQL editor:

```sql
select count(*) from auth.users where coalesce(encrypted_password, '') <> '' or phone is not null; -- expect 0
select tgname, tgrelid::regclass from pg_trigger where tgrelid in ('auth.users'::regclass, 'auth.refresh_tokens'::regclass, 'auth.sessions'::regclass, 'auth.mfa_factors'::regclass, 'auth.mfa_challenges'::regclass, 'auth.identities'::regclass, 'auth.flow_state'::regclass) and not tgisinternal order by tgname; -- expect 14 rows, sorted by name: a_write_pace, account_details_bounded, confirm_takes_account_first, count_sign_in_email, flow_state_account_exists, google_identity_allowed, one_authenticator, refresh_takes_account_first, refuse_account_password, removal_needs_code, removal_takes_account_first, review_account_no_factor, second_step_in_time, sign_up_claim
select rolconfig from pg_roles where rolname = 'authenticator'; -- expect it to contain pgrst.db_pre_request=guard.check_request
select tablename, policyname from pg_policies where permissive = 'RESTRICTIVE' order by 1; -- expect 13 rows: the nine *_guard policies (account_keys_guard among them), items_files_guard, items_files_app_names, items_files_no_download_links and items_files_no_direct_reads
select user_id, factor_type, status, created_at from auth.mfa_factors; -- expect nothing before you turn the authenticator app on, and later only yours
```

If the hosted project refuses any trigger, tell the team. Without `refuse_account_password` the length and the hook still close the gap, but the backstop is missing (threat 90). Another row, `reopen_code_window`, means the migration that removes it has not been applied yet: it does no harm, but run `pnpm exec supabase db push --remote` again. Without the three USE-49 triggers an intercepted email code gives unlimited time to guess the app code, and a complete session can add or remove an authenticator app through Supabase without a code (threats 152, 154 and 158). Without `google_identity_allowed`, do not turn the Google provider on: Supabase would link a Google identity on any address Google calls verified (threat 200). Without `sign_up_claim` (USE-106), do not open sign-ups: nothing would hold new accounts to the cap on accounts (decision 136). Without `review_account_no_factor` (USE-110), do not set the review code: a reviewer could add an authenticator app and lock the other reviewers out (threat 262). Without `refresh_takes_account_first` (USE-237), nothing of its migration was applied; don't work round it. Without `confirm_takes_account_first` (USE-228) or `removal_takes_account_first` (USE-236), confirming or removing an authenticator app at the moment its account is deleted can deadlock with the deletion. Postgres stops one of them, and nothing is lost (threat 92). Without `flow_state_account_exists` (USE-242), a Google sign-in coming back from Google as its account is deleted can keep Google's tokens for the account and, where a database does keep the log, such as the local stack, one sign-in log entry with the address (threat 233). Without `account_details_bounded` (USE-395), do not open sign-ups: nothing bounds those details (threat 294). Without `a_write_pace` (USE-398), do not open sign-ups: adding an authenticator app isn't counted (threat 295). Once backups run, every backup run checks these fourteen triggers again, with storage's two, and reports any that goes missing or changes in its `"triggers"` field ("What a run reports", USE-246).

The third check is the session check from `20261206230000_session_liveness.sql` (USE-48), which USE-49 extends: the database refuses a signed-in token whose session has ended, so "Sign out everywhere" takes effect on other devices at their next request instead of up to an hour later, and once you have an authenticator app it refuses a session that has given only the email code. If the setting is missing, the app still sends such a session to sign-in or to the app-code step, and the guard policies of the fourth check still refuse it on every table and in storage, but the database's functions answer it; tell the team (threats 124 and 158).

The last check matters because the authenticator app is on by default on hosted projects: anyone with a session could have added one through Supabase directly before the app had this screen. A row that is not yours, or one you did not add, is worth telling the team about.

Set the hosted values in the dashboard and with the Management API, as above. Do not use `supabase config push`, through pnpm or otherwise: it would copy `supabase/config.toml` to the hosted project, including the local-only code-verification limit of 1,000 and the localhost addresses. If you ever do, check and change those values first.

Then create your account once. Give the script the hosted project's values for this one command, not in a file. Paste the secret key when the shell waits, and press Enter: `read -rs` keeps it off the screen and out of your shell's history.

```sh
read -rs K; NEXT_PUBLIC_SUPABASE_URL=https://<project>.supabase.co SUPABASE_SECRET_KEY="$K" pnpm owner:create you@example.com; unset K
```

Values set in the shell take precedence over `.env.local`. Check the project address the script prints before trusting the result. Do not create the account with the dashboard's "create user" form. It stores a password, which the database now refuses, so it fails. The dashboard's "Invite user" button does not work either: accepting the invitation with its link or code fails with `500 "Error storing password"`, because Supabase writes a random password, which the database refuses. Only the script's path, an invitation confirmed with the secret key, works.

**If an earlier run left a secret in your history.** Earlier versions of these steps had you type the secret key or the cron secret into the command itself, and the shell saved that line. To remove such lines, close every other terminal window, open one new window, run `unset HISTFILE`, then run the line below, and close the window. It removes every saved line that names either setting, or that sent an authorization header to the app's worker or backup route, from zsh's and bash's history files, Terminal's files for each window included. It prints only how many lines it removed from each file, never a line itself. A backup of your computer made before then may still hold the old lines. Whether to replace either secret is up to you.

```sh
find ~/.zsh_history ~/.zsh_sessions ~/.bash_history ~/.bash_sessions -type f 2>/dev/null | while IFS= read -r f; do n=$(LC_ALL=C grep -a -c -E 'SUPABASE_SECRET_KEY|CRON_SECRET|[Aa]uthorization: *Bearer.*api.(worker|backup).run' "$f"); [ "$n" -gt 0 ] && LC_ALL=C sed -i '' -E '/SUPABASE_SECRET_KEY|CRON_SECRET|[Aa]uthorization: *Bearer.*api.(worker|backup).run/d' "$f" && echo "$n lines removed from $f"; done
```

Only the sign-in and reset emails may contain a code, and none of them may contain a link. The subjects of all these emails are in `supabase/config.toml`. Supabase sends them as HTML; there is no plain-text setting, so the templates are bare paragraphs, only the code's own paragraph sets a font and a size, and only the warning under the code has a bold first sentence.

Supabase has no setting that turns password sign-in off while keeping email codes. Tuckaway closes it with three settings that work together: the minimum password length of 73, which no password can meet, so a signed-in session that asks Supabase directly to set one is refused and no "password was set" email goes out; the Send SMS hook, which refuses a phone number with a fixed message; and the trigger from the migration, which refuses a password or a phone number however it is written. Password sign-in fails for every account, because no account has a password. See threat 12 in the [threat model](docs/THREAT_MODEL.md). If any of the three is missing on the hosted project, the protection is silently weaker (threat 90), so run the check above after every change to the project.

Supabase's built-in mail service is not enough on a hosted project: on the free plan its email templates cannot be changed, and its default sign-in email holds a link, not a code. "Sign-in emails" under "Deploying on free plans" says how to set up your own.

Anyone who knows your address can ask Supabase directly for a code or a password reset for it. With the settings above that cannot keep you from signing in by replacing your code unseen (USE-31, USE-119): within a minute of the last code, every such request is refused before anything is sent, and after that each request sends a new code to your own inbox, where the newest one works. Requests sent at the same moment can each send a code, and only one of their codes works. What a stranger can still do is use up the whole app's emails for the hour or the day, and then nobody gets a code until more can be sent. See "If you get codes you didn't ask for" below, and threat 36 in the [threat model](docs/THREAT_MODEL.md).

No AI key is needed to try it: set `AI_DESCRIBE_PROVIDER=fake` (and `AI_EMBED_PROVIDER=fake` for vectors) to use the built-in stand-in models.

With a real provider, two limits are worth knowing. A description may be at most 4,000 tokens for a picture, so a screenshot holding more text than that is stored with its title, summary and tags and the text as far as the reply got. And when the embedding model fails, or none is set, the item is still described and found by keyword, but has no vector and is not found by meaning until a later worker run adds one: with an embedding model set, each run embeds up to 20 such items from their stored descriptions, without describing them again, while the daily limit allows (USE-51). When the model refuses the item's text, the later embed is most likely refused again and then fails for good, so the item stays keyword-only until it is described again ("Try again" or "Analyze this"). So does an item whose embed keeps failing for about 15 hours. `docs/ARCHITECTURE.md` (sections 2 and 5) has the details. Titles and summaries come in the item's own language, and tags always in English, so one topic has one tag across the library.

Saved items are described by a background worker. Saving a new item, or retrying a failed one, starts a worker run by itself once the reply has gone out, locally too. An item that waits for a later try (after a page that could not be read, for example) is picked up by the next run. Locally nothing else starts one, so to start a run by hand, set `CRON_SECRET` in `.env.local` and, while `pnpm dev` is running, run:

```sh
pnpm worker:run          # prints the counts of jobs claimed, done, retried and failed
```

## Installing and sharing on Android

In Chrome on Android, open Tuckaway and choose "Install app" from Chrome's menu (or the button under Settings, "Save from other apps"). Tuckaway then appears in the share sheet for links, text and JPEG, PNG and WebP pictures. Sharing to it saves at once inside the installed app and says "Saved" once the server has it. A share page opened any other way (in a browser tab, on a computer, or sent there by another website) shows what was shared and asks first. As a share arrives, the app's background worker sends one warm-up request so the save is quicker: a `GET` to the save's address, and the upload's for a picture, with no cookie and nothing that was shared, at most once a minute (USE-172). Nothing shared leaves the phone until the share page saves it. A picture is made smaller and its location removed on the phone before upload. A share carries no "don't analyze" choice of its own: the server decides, following the owner's "Don't analyze new items" setting. A link saved at once keeps the page title the sharing app sent, stored encrypted like the rest, and shows it as the link's title only if Tuckaway can't read the page; once the page is read, its own title shows and the shared one is deleted. A share that asks first keeps no title, and words shared beside a link are never saved as a note (USE-209).

Installing needs a secure address: `https`, or `localhost` and any `*.localhost` name. To try the share flow without a phone, in desktop Chrome on `pnpm build && pnpm start`:

1. Open `http://tuckaway.localhost:3000` once (a `*.localhost` name of its own keeps its cookies and service worker apart from other apps on `localhost`), so the service worker registers (DevTools > Application > Service workers: `/sw.js`, scope `/share`).
2. In the DevTools console, post a share the way Android does:

   ```js
   const form = Object.assign(document.createElement("form"), { method: "post", action: "/share-target", enctype: "multipart/form-data" });
   form.append(Object.assign(document.createElement("input"), { name: "text", value: "A page https://example.com/" }));
   document.body.append(form);
   form.submit();
   ```

   For a picture, add an `<input type="file" name="file">` whose `files` are set from a `DataTransfer`.
3. The page asks Save or Discard, in a tab and in an installed window alike: on a computer it always asks. It saves at once only in the app on an Android phone.

The app's icons, those in `public/icons/`, the favicon `src/app/favicon.ico` and the Apple touch icon `src/app/apple-icon.png`, are exports of the logo (USE-73). Their SVG sources are in `docs/design/logo/`; no script in this repository draws them. `src/app/icons.test.ts` checks each file's name, pixel size, opacity and artwork.

## Saving with a capture token

A capture token (Settings > Save from other apps) lets a script, a shortcut or another device save to your account without signing in. Send it as `Authorization: Bearer <token>`. Every request is a `POST`, and every refusal has a fixed `error` code and `message`.

- **A link or a note:** `POST /api/capture` with JSON `{"kind": "link", "url": "https://…"}` or `{"kind": "note", "note": "…"}`, optionally with `"id"` (a UUID you choose, which makes a repeat harmless) and `"note"` on a link.
- **An image, in two steps:**
  1. `POST /api/capture/upload?id=<uuid>` with the image itself as the body and its type as `Content-Type`: `image/jpeg`, `image/png` or `image/webp`, at most 4 MB (4,194,304 bytes). The app stores it and answers `201 {"id": "…", "status": "uploaded"}`. Leave out `?id=` and the app chooses one. `409 upload_exists` means an earlier try already stored it: go on to step 2.
  2. `POST /api/capture` with JSON `{"kind": "image", "id": "<the same id>", "contentType": "<the same type>"}`, optionally with `"note"`.

  `413 file_too_large`, `415 unsupported_file_type` and `429 storage_full` (with `limitBytes`, see "Item limits for each account") are not worth trying again as they are. `415` is also the answer when the bytes are not the type in `Content-Type`, for example a PNG sent as `image/jpeg` (since USE-140).

Each request, both steps of an image included, counts against the account's capture requests: 60 a minute and 300 a UTC day by default, shared with the account's own pages (see "Request limits for each account"). Past either, the app answers `429 slow_down` with `Retry-After` in seconds; wait that long before sending again. A screenshot import in the app keeps to 48 of each minute, so it always leaves a token room.

**This changed in USE-101, and it breaks older clients.** Until then, step 1 sent JSON `{"contentType", "size"}`, got an upload link back and sent the bytes to storage with a `PUT`. That is gone: the app signs no upload links any more (decision 116, the owner's of 9 December 2026), and storage refuses to sign one for the bucket. A client written for the old steps now gets `415 unsupported_file_type` at step 1 and must send the bytes to the app instead. Saving links and notes did not change. The owner uses no image-uploading token client, so nothing of the owner's needs changing.

## Android app (Play Store)

The project's own Android app is in a closed test on Google Play, and has no public listing yet (USE-74, USE-112). It is a Trusted Web Activity: a small Android app, made with [Bubblewrap](https://github.com/GoogleChromeLabs/bubblewrap), that opens this deployment's address in the phone's Chrome with no address bar. The web app stays the only code. Web changes reach the Play app as soon as they are deployed; the Android app is rebuilt only when the wrapper itself changes.

The app is tied to one deployment's address and one package name. If you deploy your own copy, build your own app with your own package name and key, or leave `ANDROID_APP_PACKAGE` and `ANDROID_APP_SHA256` blank.

**The signing key is the owner's alone.** You make it on your own computer, keep it there, outside this repository, and type its passwords only at Bubblewrap's prompt. Never pass them as `BUBBLEWRAP_KEYSTORE_PASSWORD`, and never put the key or its passwords in this repository, Linear, Vercel, GitHub or a CI job: no agent or service ever handles it (threat 192). `.gitignore` keeps `android/` (apart from the example), `twa-manifest.json`, keystores and build outputs out of the repository. Google Play keeps its own app-signing key; a lost or leaked upload key can be replaced through Play Console.

Steps 1 to 4 need no Google Play account.

1. **Make the Android project.** Install JDK 17 and Bubblewrap 1.28.1 (`npm install -g @bubblewrap/cli@1.28.1`; Bubblewrap downloads the Android command-line tools itself, several GB). In a new folder **outside this repository**, run `bubblewrap init --manifest=https://<app>/manifest.webmanifest`. Answer with the values in `android/twa-manifest.example.json`, with your package name in place of `com.example.tuckaway` (it can never change once uploaded to Google Play), and "No" to notifications and to every optional feature such as Play Billing or location. Let it create the upload key in that folder. Then check the folder's `twa-manifest.json`: `enableNotifications` false, `fallbackType` `customtabs`, `features` empty.

   **Bubblewrap 1.28.1 sets `enableNotifications` to `true` by default,** and that adds the `POST_NOTIFICATIONS` permission to the app (threat 195). It did on the owner's run on 20 December 2026 (USE-74). If the file says `true`, change it to `false`, and change any other value that differs from the example to the example's (on that run, the two divider colours too). Then run `bubblewrap update --skipVersionUpgrade` in the same folder. It makes the Android project again from the file, without raising the version code.
2. **Keep the key.** Put the keystore file and both passwords in your password manager, and one copy offline. Read the key's SHA-256 fingerprint with `keytool -list -v -keystore android.keystore -alias android`. The fingerprint is public; the key and passwords are not.
3. **Publish the fingerprint.** On Vercel, set `ANDROID_APP_PACKAGE` and `ANDROID_APP_SHA256` (the upload key's fingerprint) for Production, and redeploy. `https://<app>/.well-known/assetlinks.json` then shows them. Check Google's view of it: `https://digitalassetlinks.googleapis.com/v1/statements:list?source.web.site=https://<app>&relation=delegate_permission/common.handle_all_urls`.
4. **Install it from your computer and check it.** Run `bubblewrap build` and type the passwords when asked.

   **Before you install it, check its permissions** (threat 195) with `pnpm android:permissions`, run from your checkout of this repository. It needs `aapt2` from the build tools Bubblewrap downloaded: it is under `build-tools/<version>/` in the Android SDK folder that `androidSdkPath` names in `~/.bubblewrap/config.json`. Give its full path, and check both builds:

   ```sh
   pnpm android:permissions --aapt2 <path to aapt2> <project folder>/app-release-signed.apk
   pnpm android:permissions --aapt2 <path to aapt2> <project folder>/app-release-bundle.aab
   ```

   It runs `aapt2 dump permissions` and `aapt2 dump xmltree --file AndroidManifest.xml` on the APK, and on the AAB read as a proto APK: the AAB's `base/manifest/AndroidManifest.xml` and `base/resources.pb`, zipped together in a temporary folder that it removes afterwards. An AAB with any other module's manifest fails, because only base's is read. It only reads the build. It never opens the keystore, never signs or changes a file, and sends nothing over the network. It lists what the build declares and asks for, then says "Passed" only when both dumps show one declared permission and one used permission, both `<your package>.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`, with the declaration's `protectionLevel` signature (value 2), and no other permission element. Otherwise it says "Failed", names each thing it found and exits with status 1. It exits with status 2 when it couldn't check the build. It takes the package name from the build: check that each output's "Package:" line is your `ANDROID_APP_PACKAGE`. Paste both outputs into a comment on USE-74. If either doesn't say "Passed", or names another package, don't install or upload the build: read threat 195 first.

   A passing APK prints these lines, with `<your package>` in place of its package name. A passing AAB prints the same, after its own first line.

   ```
   Checked app-release-signed.apk (APK) against threat 195 with aapt2.
   Package: <your package>
   Declares: <your package>.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION
   Asks for: <your package>.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION
   Passed: only <your package>.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION, declared with protectionLevel signature (0x00000002) and asked for once.
   ```

   Then install `app-release-signed.apk` with `bubblewrap install` or `adb install`. Run the phone checks in USE-74 and record them there. If the app shows Chrome's address bar, the fingerprint or package on Vercel does not match the app.
5. **On Google Play** (needs the developer account): create the app ("Tuckaway", Free). **Before you upload anything, turn off automatic protection for the whole app** (the owner's decision of 20 December 2026, decision 181). In Play Console, Test and release > App integrity opens "Protected with Play". Under it, open "Automatic protection settings" and turn off the "Installer check" switch. "Protected with Play" then shows automatic protection as "0 of 1 service active". Play Console no longer offers "Turn off protection for this release" on the release page (21 December 2026, USE-74). With protection on, Google adds its own installer check to the app's code, and threat 195 and the Data safety answers assume it adds nothing. Then open Internal testing, upload `app-release-bundle.aab`, and accept the Google-generated app-signing key. Internal testing needs no Data safety form. The closed-test release does: see "Google Play's Data safety form (USE-111)" below.

   **A bundle that Play processed while protection was on must be uploaded again, with a new version code.** Play refuses the old one ("Version code 1 has already been used. Try another version code."). Make the new build with `bubblewrap update`, which raises the version code, then `bubblewrap build`, check its permissions as in step 4, and upload it. This happened on 21 December 2026: version 1 had been processed with protection on, so version 2 went to internal testing (USE-74).

   **After the first release exists,** open "Automatic protection settings" again. If "Share app telemetry with Google" is there, turn it off. Record on USE-74 what the page showed and what you changed. Google doesn't say whether that switch starts on, and the page may show it only once a release exists.
6. **Add Play's fingerprint.** In "Protected with Play" (step 5), open Play Store protection > "Manage Play app signing". Copy the fingerprint from that page's "Digital Asset Links JSON" box. The page also lists a "Quantum-ready (beta)" key and a "previous app signing key"; the box gives the one to use. Add it to `ANDROID_APP_SHA256` after the upload key's, separated by a comma, and redeploy. Do this before installing from Play, or the address bar shows. `https://<app>/.well-known/assetlinks.json` then lists both fingerprints.
7. **Install from Play.** Add your Google account to the internal testers and open the opt-in link on the phone. Uninstall the build from step 4 first: it carries another signature, so Play cannot update it. Your session survives, because it lives in Chrome. Run the phone checks again. Once the Play app works, remove the app installed from Chrome, or the share sheet shows Tuckaway twice.
8. **Later updates.** Web changes need nothing. Rebuild the Android app (`bubblewrap update`, which raises the version code, then `bubblewrap build`, then check its permissions as in step 4 before you upload it to the same track) only when the name, icons, colours or share target change, when Google Play's yearly target-API rule moves (each 31 August; upgrade Bubblewrap first), or for a security release of Bubblewrap's Android library. Before each upload, check that "Protected with Play" still shows automatic protection off, as in step 5. A new kind of file in the share target, or any wrapper feature turned on, changes the Data safety answers: update the form first (see "Changes that need the Data safety form updated first").

### Google Play's Data safety form (USE-111)

Google Play shows each app's Data safety answers on its store listing. They are a promise to everyone who installs the app, and wrong answers can get it removed. These are the answers for the project's own deployment, `app.usetuckaway.com` with the Production settings that "Submitting the Data safety form" checks. They were worked out from what the app does and checked against the code, the privacy policy and the threat model (the architect's answer set, USE-111, comment 433104ec and its reply 16d45138). One form covers the whole app: the Android app only shows the web app, so the answers cover the web app in Production as well as the Android wrapper. If you deploy your own copy, work out your own answers from your settings, starting from these.

The owner decided the two open questions on 20 December 2026 (USE-111, comment 1a12932b): Cloudflare's bot check is listed as sharing "Device or other IDs" (decision 179), and saved links are listed as "Web browsing history" (decision 180).

**When.** Internal testing (steps 5 to 7) needs no Data safety form: Google exempts apps that are only on internal testing. The closed-test release needs it, and Google reviews that release only once the form is submitted. For the project's own app, it was submitted with the closed test on 29 December 2026. You can fill the form in and save it as a draft at any time. Press "Save" on the form's last page only on a day when every check under "Submitting the Data safety form" passes, and do the checks again if you send the changes for review on a later day. One of them is that the privacy policy and the deletion page say what these answers say (USE-206).

**How to read the tables.** Each row is an answer in Play Console's form (App content > Data safety), with what it rests on. The ids in the `PSL_…` form are the question and data type ids from Google's sample CSV, linked from Google's help under "Import or export your form responses"; QA matches the exported CSV with them. That sample is older than the 2023 deletion questions, and uses two old names: "Personal identifiers" is now "User IDs", and "Page views and taps in app" is now "App interactions". A purpose is ticked only where the owner uses the data for it. Google's pages quoted here were read on 20 December 2026: [Data safety](https://support.google.com/googleplay/android-developer/answer/10787469), [account deletion](https://support.google.com/googleplay/android-developer/answer/13327111), and automatic protection ([10183279](https://support.google.com/googleplay/android-developer/answer/10183279), [15621622](https://support.google.com/googleplay/android-developer/answer/15621622)). Cloudflare's words come from its Turnstile Privacy Addendum, updated 18 June 2025, and the privacy policy's from its version of 29 December 2026.

**What the listing will show.**

- Data shared: "This app may share these data types with third parties: Device or other IDs". That is Cloudflare's bot check, for fraud prevention, security and compliance.
- Data collected: Personal info (email address, user IDs), Photos and videos (photos), Web browsing (web browsing history), App activity (app interactions, other user-generated content, other actions), App info and performance (diagnostics), and Device or other IDs. The short card may show some of them only as one of "N others".
- Security practices: data is encrypted in transit, and people can ask for it to be deleted.
- Search words are declared in the form, but as processed ephemerally, and Google doesn't show ephemeral data on the listing.
- No ads, no advertising ID and no sale of data. No type is ticked for Advertising or marketing, Developer communications or Personalization. Analytics is ticked only because the services' logs and dashboards are read to find and fix faults; there is no analytics service.

**Data collection and security.**

| Question | Answer | Why, and where it comes from |
|---|---|---|
| Does your app collect or share any of the required user data types? (`PSL_DATA_COLLECTION_COLLECTS_PERSONAL_DATA`) | Yes | The data types below |
| Is all of the user data collected by your app encrypted in transit? (`PSL_DATA_COLLECTION_ENCRYPTED_IN_TRANSIT`) | Yes | The app and the website are served only over HTTPS, with HSTS (`HSTS_HEADER` in `src/lib/security/headers.ts`; health check 1). The wrapper opens only the app's `https` address (`android/twa-manifest.example.json`). Every service the device talks to, Vercel, Supabase and Cloudflare, is reached over HTTPS. Google asks about data "between a user's device and the app's servers". One later leg can be unencrypted: the app's server fetches a saved `http://` link as written, and follows a redirect from `https` to `http` (`src/lib/fetcher/url.ts`, `src/lib/fetcher/index.ts`, `src/lib/fetcher/transport.ts`). That leaves this answer as it is, but makes the privacy policy's "Everything travels over HTTPS." too broad, which USE-206 corrects (P4) |
| Do you provide a way for users to request that their data is deleted? (`PSL_DATA_COLLECTION_USER_REQUEST_DELETE`) | Yes | In the app: Settings > "Delete account", also at `https://app.usetuckaway.com/delete-account` (USE-105: `src/lib/account/delete.ts`, `public.delete_own_account()`). The public page, `https://usetuckaway.com/delete-account`, also gives the email route, `hello@usetuckaway.com`, for people who can't sign in (see "Deleting an account") |

Google added the account deletion questions in 2023, and the sample CSV doesn't have them, so check their wording on screen:

| Question | Answer | Why, and where it comes from |
|---|---|---|
| How people create an account | "Username and other authentication" (check the label on screen) | An email address and a one-time code from email, with an optional authenticator app (USE-49), made by `src/lib/auth/sign-up.ts` (USE-106). Not "OAuth": "Continue with Google" works only for an account that already exists |
| Delete account URL | `https://usetuckaway.com/delete-account` | It meets Google's requirements (answer 13327111): it loads without signing in, names Tuckaway in its title and heading, puts the steps first and gives the email route. Since USE-206 it also says what is kept for a while after a deletion, and for how long, and links to the policy's "How long we keep it" |
| Deleting some data without deleting the account | Yes. If a link is asked for: `https://usetuckaway.com/privacy#your-choices` | Deleting an item removes its image and the image's small copy at once: the route removes both files first, in one call, then the item's row, its content, vector and jobs, in one transaction (USE-45, USE-115, threat 114, `src/lib/items/delete.ts`). If storage doesn't confirm within 5 seconds, the item stays and the app says "It is still saved."; deleting it again finishes the job. "Within about a day" is only for a deleted account's images (USE-89) |

**What outlives a deletion.** Google says it must be disclosed, "for example, within your privacy policy". The policy's "How long we keep it" and "Delete your account" cover each of these:

- After an account is deleted: its images in storage, removed within about a day and unreadable from the moment of deletion (USE-89); the record of each sign-in email, until 40 days after it was sent (decision 138); Supabase's sign-in log, 24 hours; Supabase's own logs, 1 day; Vercel's logs, 1 hour, and its Firewall page, up to 24 hours; the person's network address in Cloudflare's bot-check dashboard, 7 days; Resend's copies of the emails the app sent, 30 days; emails between the person and `hello@usetuckaway.com`, 12 months after the last message; any copies in Supabase's own daily backups, within about a week; the person's details in the Android test group, if they joined it, until they leave it or ask the owner to remove them, or the group is deleted; the backups at Backblaze, within 35 days (USE-47); the backup's own list of the account's copies, until the next backup run, normally within 6 hours (`private.backup_objects`, decision 156, threat 248), which holds the account's id, the items' ids, and each copy's coded name, kind, size, dates and checksums, with Backblaze's own id for it, and no address and no content; and the encrypted list like it inside each day's backup, within 35 days (`src/lib/worker/backup/manifest.ts`).
- After one item is deleted: its id and the time it was deleted, with no content, while the account exists (`public.item_deletions`; the policy's "A deleted item"); its id in the hosts' logs, 1 hour at Vercel and 1 day at Supabase, and on Vercel's Firewall page for up to 24 hours if its page was among the most requested; its copies in the backups, within 35 days (USE-47); its id in the backup's list of its copies, with no content, until the next backup run (decision 156); and its id in the encrypted list like it inside each day's backup, within 35 days.

**Data types, and how each is used and handled.** Tick exactly these, and answer for each:

| Data type | Collected or shared | Processed ephemerally | Required or optional | Purposes |
|---|---|---|---|---|
| Personal info: Email address (`PSL_EMAIL`) | Collected | No | Required | Fraud prevention, security, and compliance; Account management |
| Personal info: User IDs (`PSL_USER_ACCOUNT`) | Collected | No | Required | App functionality; Analytics; Fraud prevention, security, and compliance; Account management |
| Photos and videos: Photos (`PSL_PHOTOS`) | Collected | No | Optional | App functionality |
| Web browsing: Web browsing history (`PSL_WEB_BROWSING_HISTORY`) | Collected | No | Optional | App functionality |
| App activity: App interactions (`PSL_USER_INTERACTION`) | Collected | No | Required | App functionality; Analytics; Fraud prevention, security, and compliance; Account management |
| App activity: In-app search history (`PSL_IN_APP_SEARCH_HISTORY`) | Collected | **Yes** | Optional | App functionality |
| App activity: Other user-generated content (`PSL_USER_GENERATED_CONTENT`) | Collected | No | Optional | App functionality |
| App activity: Other actions (`PSL_OTHER_APP_ACTIVITY`) | Collected | No | Optional | App functionality |
| App info and performance: Diagnostics (`PSL_PERFORMANCE_DIAGNOSTICS`) | Collected | No | Required | Analytics |
| Device or other IDs (`PSL_DEVICE_ID`) | Collected and **shared** | No | Required | Collected for: Analytics; Fraud prevention, security, and compliance; Account management. Shared for: Fraud prevention, security, and compliance |

Google's rule for optional and required:

> "Optional" includes the ability to opt into or opt out of data collection. For example, you can declare a data type as "optional" where a user has control over its collection and can use the app without providing it; or where a user chooses whether to manually provide that data type. If your app's primary functionality requires the data type, you should declare that data as "required."

Optional is allowed only where every user, on any device and in any region, has that choice. Saving things is Tuckaway's primary function, but no single kind of content is needed for it: a person can use Tuckaway with only links, only notes or only images, and each kind is something every person chooses to provide. So each kind of content is optional, and so are search and the other actions, which exist only when the person does them. What every account needs is required: the email address, the account id, the session details, the counts and the logs.

Saved content is sealed at rest, but not end-to-end encrypted: the server can unseal it, so Google's exemption for end-to-end encrypted data doesn't apply. Everyone who handles it is a service provider, which Google doesn't count as sharing. Supabase stores it, in Singapore. Backblaze keeps each day's backup of it, in the United States, encrypted so that Backblaze can't read it (USE-47). Vercel runs the app, and content passes through it. Anthropic and Microsoft receive it through Vercel AI Gateway, with zero data retention and no other company allowed; the gateway's record of each request holds the model, the company, the size, the cost and the time, and no content. Resend carries only sign-in and security emails, never saved content.

Why each answer:

- **Email address.** Sign-in codes, and security notices when an authenticator app is added or removed (`supabase/templates/mfa_factor_enrolled.html`, `mfa_factor_unenrolled.html`). Supabase's sign-in log keeps it 24 hours, to protect sign-in (Fraud prevention, security, and compliance). Service providers, which isn't sharing: Supabase stores it and sends the emails; Resend delivers them and keeps each one 30 days; Backblaze holds an encrypted copy in the daily backups (USE-47). Cloudflare never gets it. Not Developer communications: changes are announced in the app (the policy's "Changes").
- **User IDs.** The account id, in every session and on every row, and the Google account id too once Google sign-in is on. Fraud prevention: the per-account limits (`private.request_counts`) and the record of each sign-in email, kept 40 days (`private.sign_in_emails`). Analytics: Supabase's own logs (1 day) can hold the account id from the session, and are read only to find faults; USE-109's totals will count accounts. The app's own log lines leave the account id out (`src/lib/capture/log.ts`, threat 24).
- **Photos.** Images a person saves, shares to the app or imports. Location, time and device details are removed on the device before upload (`src/lib/save/shrink.ts`, which draws the small copy from the same pixels, USE-115) and from every stored image in the background (USE-58), and an import's file names stay on the device (`src/lib/import/names.ts`; the import endpoints take no name, `src/lib/import/schema.ts`). Stored sealed (CLAUDE.md rule 8). Service providers: Supabase Storage holds the images and their small copies (USE-115), Backblaze holds encrypted copies in the daily backups (USE-47), and Anthropic, through Vercel AI Gateway with zero data retention, describes each one unless "Don't analyze" is on.
- **Web browsing history** (decision 180). The links a person saves. The app never reads the browser's history, and USE-206 makes the privacy policy say so (P5).
- **App interactions.** Per-account counts (`public.usage`, `private.request_counts`): items each day, AI cost each day, searches by meaning each day, requests each minute and each day, images exported each week and picture data each month. Sign-in times. The pages opened, kept in Vercel's logs for 1 hour, and the most requested ones listed on Vercel's Firewall page for up to 24 hours. App functionality: the allowances the app shows and enforces. Analytics: the services' logs and dashboards, read only to find faults, and USE-109's totals once built. Fraud prevention: the request limits (`REQUEST_LIMIT_*`). Account management: the last sign-in.
- **In-app search history.** What is typed in search, used for that one search and not kept: see "Why search words are processed ephemerally" below. A search by meaning sends the words to Microsoft's embedding model through the gateway, with zero data retention.
- **Other user-generated content.** What the person provides: notes, the text shared with a link, the title an app sends with a shared link (USE-209; never sent to an AI company), titles and tags they change, and the names they give capture tokens. What the app makes and keeps with each item: page text, title, description, tags, text read from images, word fingerprints and scrambled search vectors. All of it is sealed (CLAUDE.md rule 8), except capture token names, which the policy lists as readable to the operator. Service providers: Supabase, and Anthropic and Microsoft through the gateway with zero data retention, unless "Don't analyze" is on. The saved links themselves are declared as Web browsing history, not here. The app's server fetches a saved page as `Tuckaway-Fetcher/1` (`src/lib/fetcher/transport.ts`): the site sees the server, not the person, and the person asked for the save, so Google's exception for a user-initiated action applies and it isn't sharing.
- **Other actions.** Choices kept as settings: "Don't analyze" (`user_settings.skip_ai_by_default`, `imports.skip_ai`) and closing the invitation to the Play test (`user_settings.play_test_notice_closed`), which Google's examples call "dialog options". Each deleted item's id and the time it was deleted, with no content, kept while the account exists so that the item can't come back by mistake (`public.item_deletions`; the policy's "A deleted item").
- **Diagnostics.** The app's log lines. Each holds the event, the item or job id, the kind, the outcome, a fixed error code, the time taken and, for some events, counts, such as how many rows home asked about or how many accounts a backup run finished (the allow-list in `src/lib/capture/log.ts`; the worker, item and search loggers; threat 24). Vercel keeps them 1 hour, and Supabase keeps its own logs 1 day. An item id leads back to an account, and Google says "if you collect diagnostic information with a device identifier, you should still disclose … Diagnostics". Analytics, because Google's definition covers reading logs "to diagnose and fix bugs or crashes", though there is no analytics service; USE-206 changes the privacy policy's "no analytics or tracking" to say so (P1 to P3).
- **Device or other IDs** (decision 179). The sign-in session id, in a cookie and in Supabase's session record, with that browser's network (IP) address and browser type (the policy's "Sign-in records"); the network address and browser type that Vercel, Supabase and Cloudflare see on each request; and Cloudflare's own storage entry, `cf.turnstile.u`. What Cloudflare's check sees counts as the app's collection, because its script runs in the app's own pages; when a code is asked for, Supabase also sends Cloudflare the check's token and the network address. Google says to declare IP addresses "based on their particular usage": here they keep sessions apart, limit repeated attempts and help find faults, and none is used to work out a location. **Shared:** Cloudflare's Turnstile Privacy Addendum (updated 18 June 2025) makes it a processor when it protects the app's pages, but also "a data controller of Signals that we process to improve Turnstile's bot detection capabilities". That role isn't "on behalf of the developer and based on the developer's instructions", Google's test for a service provider. Cloudflare says it "does not have the ability to directly identify any individuals" from those signals, but that isn't "fully anonymized", so Google's exception for anonymous data doesn't apply either. USE-206 makes the privacy policy's Cloudflare row, and the threat model's, say why (P6). No advertising ID, Android ID or hardware id: the app is a web page in Chrome and can't read them, and the wrapper asks for no advertising ID permission (threat 195).

**Not collected.** Leave these unticked:

| Data type | Why it is not collected |
|---|---|
| Personal info: Name (`PSL_NAME`) | Only "Continue with Google" would bring one, and Supabase's Google provider is off (`external_google_enabled: false`, `GOOGLE_SIGN_IN` unset; USE-119). The form follows Production on the day it is submitted (decision 182), so Name goes in **before "Continue with Google (optional)" step 7**, which turns the provider on: from then Supabase can store a Google name for an existing account, even before step 9 shows the button. Then it is collected, not shared, not ephemeral, optional, for Account management. Google sends Supabase the person's name, a link to their profile picture and their Google account id; Supabase keeps them in `auth.identities` and the account's metadata, and the app reads none of them. The picture link is never opened, so Photos isn't declared for it |
| Personal info: Address, Phone number, Race and ethnicity, Political or religious beliefs, Sexual orientation or gender identity, Other personal info | Besides the email address, the app keeps only the version of the terms agreed to and when the account was made (`src/lib/auth/sign-up.ts`). The policy: "We don't collect your contacts, your location, your phone number or your messages." |
| Financial info; Health and fitness | The app never asks for them. Tuckaway is free, with no payments |
| Messages | The app never reads messages (CLAUDE.md rule 7). Text shared from another app arrives as a note or a link |
| Photos and videos: Videos | The share target accepts only JPEG, PNG and WebP (`public/manifest.webmanifest`, `android/twa-manifest.example.json`) |
| Audio files; Files and docs; Calendar; Contacts | The app never reads them. An import's file names, sizes and dates stay on the device, and exports are built in the browser |
| App activity: Installed apps | The wrapper only asks Android which browser can show the app, and that stays on the device |
| Location: Approximate location, Precise location (`PSL_APPROX_LOCATION`, `PSL_PRECISE_LOCATION`) | See "Why location is not collected" below |
| App info and performance: Crash logs | The app has no crash or error reporting: `src/instrumentation-client.ts` only sets zod's `jitless`, nothing in `src/` uses `onRequestError`, `sendBeacon` or a reporting service, and server errors are reduced to fixed codes (threat 24). Android's own crash reports (Android vitals) are collected by Android and Google Play under Google's terms, not by the app |
| App info and performance: Other app performance data | The only measure of performance, the time each step took, is in the log lines declared as Diagnostics |

No Play data type covers credentials: the one-time sign-in codes, which Supabase makes and checks (Resend keeps each sent email 30 days), and the authenticator app's secret, which Supabase keeps and the policy names. The app never reaches the authenticator app itself; the person types its code.

**Outside the form: the invitation to the Play test** (USE-174, USE-204). The app sends Google nothing: its links open Google's own pages, which are the open web, and joining the test's Google Group is the person's own act, under Google's terms. The member details the owner sees come from Google Groups, and the privacy policy's "Testing the Android app" covers them. The app keeps one yes or no, declared under Other actions, and reads the browser type only to decide whether to show the invitation (`src/lib/items/deps.ts`), keeping nothing (threat 254).

**Why search words are processed ephemerally.** Google's test is "accessing and using it while the data is only stored in memory and retained for no longer than necessary to service the specific request in real-time". The words meet it, and not even the numbers made from them are kept:

- The browser sends them in the body of a `POST` (`src/lib/search/client.ts`), never in an address, so no address, history or access log holds them. The server uses them in memory and never logs them (threat 66). The policy: "We don't store what you type in the search box."
- The database receives the query's word fingerprints, keyed with the account's key, and for a search by meaning its vector, scrambled with that key; never the words. Without the key they mean nothing. With it, which the operator holds, a fingerprint can only be checked against a guessed word (threat 223).
- The hosted database logs neither. Its logging was read on 20 December 2026: `log_statement` is `ddl`, nothing is logged for being slow (`log_min_duration_statement` is `-1`), pgaudit logs nothing (`pgaudit.log` is `none`), and a failed statement, a timeout included, is logged with its SQL but without its values (`log_parameter_max_length_on_error` is `0`). The database API passes the request body as a bind value, and `search_sealed_items` runs only fixed SQL (`supabase/migrations/20261223180000_shared_title.sql`), so no error line holds them. A test fails if it starts running SQL built at run time, calling a function of the app's that isn't checked the same way or one of Postgres's own that the test doesn't list, or using an `assert` or a `raise` that carries anything but text written in advance (`tests/db/catalog.test.ts`, "the functions that receive the search words"; USE-211). A leftover risk: an error that Postgres raises itself, such as a failed cast, can quote a value, and the test can't see one. The search's one cast that could fail, of the query vector, is caught and its error dropped.
- One setting could log them: auto_explain logs any statement that runs 10 seconds or more, with all its values. The database API stops a statement after 3 seconds signed out and 8 signed in, and auto_explain logs only statements that finish, so a search never reaches it.
- Nothing builds a profile from searches. Google says profile-building "cannot be treated as ephemeral".

So the answer holds while Production's gateway settings, Supabase's logging settings and the database API's timeouts stay as they are (decision 183). "Submitting the Data safety form" reads them on the day, and "Changes that need the Data safety form updated first" says what would end it.

**Why location is not collected.** Google says a location "inferred, such as via IP address" must be declared as Approximate location. Nothing in Tuckaway infers one:

- nothing in `src/` or `scripts/` reads Vercel's location headers (`x-vercel-ip-*`) or `cf-ipcountry`, and there is no geolocation helper;
- the app reads `x-forwarded-for`, which holds the visitor's network address, in one place, `src/lib/auth/client-address.ts`, only to limit sign-in renewals (USE-225) and never to work out a place;
- there is no analytics package: no Vercel Web Analytics, Speed Insights or `@vercel/functions` in `package.json`, and step B7 keeps Web Analytics and Speed Insights off;
- the browser's location API is blocked on the app's pages (`geolocation=()` in `src/lib/security/headers.ts`);
- `vercel.json` holds only two schedules, the worker's and the backup's, and which branch deploys;
- the one firewall rule limits `POST`s to `/sign-in` per IP address, not per place (step B8, threats 146 and 157);
- an image's location is removed on the device before upload, and from every stored image (USE-58).

Vercel's and Cloudflare's dashboards may show a country for a request. Nobody uses it and no rule acts on it, and "Submitting the Data safety form" checks the live settings. A rule or setting that acts on a visitor's country or location needs Approximate location declared first.

**App content's other answers must agree:** Ads, No. Advertising ID, No. Target audience, 18 and over. Privacy policy, the same address as `PRIVACY_URL` (`https://usetuckaway.com/privacy`).

### Changes that need the Data safety form updated first

Before any of these reaches Production, read the answers above again, and update them, here and in Play Console, where they change. The listing must never say less than the app does.

- **Supabase's Google provider is turned on** ("Continue with Google (optional)" step 7). Add Name: collected, optional, for Account management.
- **A rule or setting acts on a visitor's country or location:** a Vercel firewall rule, a Cloudflare setting, or code that reads location headers. Add Approximate location, for Fraud prevention, security, and compliance.
- **Usage counting starts (USE-109).** Confirm Analytics on User IDs and App interactions. The privacy policy's "The numbers we look at" and threat 24 change in the same change.
- **Backups (USE-47), with restores that keep deletions (USE-178),** are running, and the privacy policy and the deletion page have said so since 26 December 2026. They changed no answer: Backblaze is a service provider holding encrypted copies, in the United States. A change to how long backups are kept, or to what a restore brings back, changes those pages first (threat 142).
- **A new company receives data, or a new script or SDK runs in the app's pages** (error reporting, analytics, a different bot check). Declare the types it sees, and declare sharing unless it is only a service provider. Update the privacy policy's list of companies and the threat model's table (see "Changing the policy pages"). Replacing or removing Cloudflare's check changes decision 179's answer.
- **The AI settings change:** `AI_GATEWAY_ONLY_PROVIDERS` gains a company, or `AI_GATEWAY_ZERO_DATA_RETENTION` is turned off. The service-provider answers for Photos, Other user-generated content and search no longer hold as written, and neither does search's "processed ephemerally".
- **Search words are kept,** for example as recent searches. In-app search history is no longer ephemeral.
- **A database change lets a search's values reach a log:** any role's `statement_timeout` raised to 10 seconds or more (`anon`, `authenticated`, `authenticator`, or a new role the database API uses); a direct database connection that carries a query's fingerprints or vector (direct connections have the database's 120-second default); or statement logging turned on, or values logged with errors. Revisit In-app search history's "ephemeral" answer and threat 66 first.
- **The app starts keeping something new about a person or device:** a location; file names; a phone number; a push subscription, from web push or Bubblewrap's `enableNotifications`; or new kinds of shared files, if the share target's `accept` list gains video, audio or documents.
- **A release goes out with automatic protection on** (decision 181). It is off for the whole app, with the "Installer check" switch on Play Console's "Automatic protection settings" (step 5). If a release goes out with it on, make threat 195's check on the app Google delivers, add to the privacy policy's Google row that Google Play checks the copy came from Google Play, and check the telemetry switch (step 5).
- **A feature of the Android wrapper is turned on:** an entry in `features` of `twa-manifest.json`, such as Play Billing or location delegation, or `fallbackType` `webview`. Threat 195 keeps all of them off today. Work out what the feature collects or shares before the build that carries it is uploaded. The same goes for a build whose permission check (step 4) finds anything other than the AndroidX permission: a permission isn't a data type, but `AD_ID` would change the Advertising ID answer, and a location permission would change Location.
- **The app emails people about anything other than signing in and security.** Email address gains Developer communications.
- **Deletion changes:** a new way to delete, a new address for the public page, or a change to what is kept or for how long.

Not form changes, but the privacy policy and the deletion page change first:

- the fetcher trying `https` first for an `http://` link, or no longer following a redirect from `https` to `http` (P4's wording);
- a move to a paid plan at Vercel or Supabase, which keeps logs longer (Vercel Pro keeps runtime logs 1 day, and Supabase Pro keeps its logs 7 days), so the policy's "How long we keep it" and the deletion page's "within a day" change.

### Submitting the Data safety form

The owner enters the answers and QA checks them. Fill the form in and save it as a draft at any time. The form has no "Submit" button (Play Console, 29 December 2026). Sending it takes three presses: "Save" on the form's last page, then "Submit … changes for review" on Publishing overview, then "Send changes for review" in the box that opens. A number stands where the dots are: how many changes are waiting.

**On the day, before you press "Save",** the owner and QA check each of these and record the results on USE-111. If one differs, stop: the answer it supports changes first. If you send the changes for review on a later day, do all of them again that day, before you send them.

- USE-206 is live: the privacy policy and the deletion page say what these answers say, and the threat model's Cloudflare row agrees. `https://usetuckaway.com/privacy` and `https://usetuckaway.com/delete-account` load.
- Vercel, Production: `AI_GATEWAY_ZERO_DATA_RETENTION=true` and `AI_GATEWAY_ONLY_PROVIDERS=anthropic,azure`.
- Supabase's Google provider is off: `pnpm hosted:auth <project ref>` reads back `external_google_enabled: false`. If it reads `true`, Name must be in the form. `GOOGLE_SIGN_IN` on Vercel is unset, or matches the Name answer.
- Resend: open tracking and click tracking are off for the sending domain. Otherwise sign-in emails would carry a tracking pixel or rewritten links, which the form doesn't declare.
- No Vercel firewall rule and no Cloudflare setting acts on a visitor's country or location. Vercel's Firewall shows only step B8's rule, keyed on the IP address.
- Supabase's database logging is still as read on 20 December 2026. Run this in SQL Editor; it only reads:

  ```sql
  select name, setting from pg_settings
   where name in ('log_statement', 'log_min_duration_statement', 'log_parameter_max_length_on_error',
                  'auto_explain.log_min_duration', 'pgaudit.log');
  select r.rolname, s.setconfig from pg_db_role_setting s join pg_roles r on r.oid = s.setrole
   where r.rolname in ('anon', 'authenticated', 'authenticator', 'service_role');
  ```

  Expected: `log_statement` is `ddl` or `none`; `log_min_duration_statement` is `-1`; `log_parameter_max_length_on_error` is `0`; `auto_explain.log_min_duration` is `10000`; `pgaudit.log` is `none`. No role has a `statement_timeout` of 10 seconds or more: on 20 December 2026, `anon` had `3s`, `authenticated` and `authenticator` `8s`, and `service_role` none of its own. The backup's role, `tuckaway_backup` (USE-47), has `120s` on purpose; the query leaves it out, because the database API never uses it and it runs no search. Anything else: revisit search's "processed ephemerally" answer and threat 66 before you press "Save" or send the changes for review.
- The bundle sent to the closed test passed threat 195's permission check (step 4): its only permission is the app's own `<package>.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`, so there is no advertising ID permission (`com.google.android.gms.permission.AD_ID`). The first two builds' checks are recorded on USE-74, each with the bundle's SHA-256: version 1 in comment c9ff4e91, and version 2, the one on internal testing, in comment efc52b4d. If one of them is the bundle uploaded, its record covers it, and a rebuilt bundle is checked again. Play Console's "Protected with Play" shows automatic protection off (step 5).
- App content's other answers match (above).

**Then:**

1. The form's last page shows a preview of the store listing's Data safety section. Take screenshots of all of it.
2. Press "Save" on that page. This is not "Save as draft": the page says "If you save, changes will be saved in Publishing overview, ready for you to send for review". It can be pressed even when nothing has changed, so don't press it by mistake. The page then says "Change saved. Send for review in Publishing overview." and a box asks "Go to Publishing overview?". Press "Not now" until QA has compared the export (step 4).
3. Export the answers to a CSV file from the Data safety page.
4. Add the CSV and the screenshots to USE-111. QA compares both with this section, line by line: every data type, each answer about it and each purpose, the deletion answers, and the preview against "What the listing will show". QA records the result there. If anything differs, stop and correct it before the next step.
5. Only then, open Publishing overview. "Submit … changes for review" sends all the changes waiting there, not only this form, so read the list first. Press it on the owner's yes. A box asks "Send … changes for review?". Nothing is sent until you press "Send changes for review" in it.

**After the first release exists,** check the telemetry switch (step 5) and record the result on USE-74.

### Inviting Android users to the closed test (USE-174)

Google lets a new personal developer account publish on Play only after a closed test with at least 12 testers who stay in for 14 days (USE-112). The app can invite its own users: a notice on home, on Android only, in Chrome and in the app installed from Chrome, with two links in order: the test's Google Group, then Play's opt-in page. The page can't tell the Play app from the app installed from Chrome, so the notice may show in the Play app too; one tap closes it there. It is off until you set both links. Tuckaway records only that each account closed it, as one of the account's settings: "No thanks" and following the Play link record the same thing, and the group link records nothing. The app sends nothing to anyone.

1. **First:** the closed-test release is published (Play Console shows the opt-in link only once the app's status is "Published"), `ANDROID_APP_PACKAGE` is set, and `20261219110000_play_test_notice.sql` is pushed (upgrade note "USE-174"). If the privacy policy is to gain a line about the group, publish it now. Saving the store listing asks an "AI asset declaration" question: the owner chose "Don't label assets" on 29 December 2026 (USE-74).
2. **The group.** A closed test admits only the people on its email lists or in its Google Groups, so people you don't know join through a Google Group. Make one in your Google account where anyone can join, only managers can see the members, there is no welcome message, and only you can post. On the closed track's Testers tab in Play Console, add the group's email address. As its manager you see each member's name, profile picture, email address, join date and email setting for the group, as the invitation and the privacy policy say.
3. **The links.** On Vercel, Production, set `PLAY_TEST_GROUP_URL` to the group's address, `https://groups.google.com/g/<name>` with nothing after the name, and `PLAY_TEST_OPT_IN_URL` to the link testers join with on the web, from the Testers tab. Redeploy, and run health check 44.
4. **Play's reviewer.** The invitation never shows on the review account (USE-110), so there is nothing to close.
5. **Turn it off** once the production release is live (USE-74): blank `PLAY_TEST_OPT_IN_URL`, redeploy, and delete the group. Accounts that closed it keep that record.

### Google Play's review sign-in (USE-110)

Google reviews every release of the Play app, and its reviewers need to sign in without an email code: Play asks for sign-in details that can be used again, at any time, and are never out of date. One account, the review account, can also sign in with a fixed 24-digit review code that only you and Google's reviewers have. Every other account signs in as before, and the review code typed with any other address gets today's answer, "Enter the 10-digit code from the email."

It is off until you set the code. Anyone who has the code can see everything in the review account, so put only made-up items in it. In every other way it is an ordinary account, isolated from every other, with the same AI ceiling as every account. The database refuses it capture tokens, the authenticator app and its own deletion, and Settings shows a line in place of each. Home tells whoever signs in to it that the account is shared, and the Play-test invitation never shows on it.

0. **First:** do the upgrade note "USE-110": the merge, then the push.
1. **Pick the address.** It must reach you and be used for nothing else, such as an alias or a "+review" address on your own mail. Don't use the public contact address, or an address that doesn't exist.
2. **Make the account.** On your own computer, run `pnpm owner:create <review address>`, as for your own account ("On a hosted Supabase project"), with the secret key pasted when the shell waits. It takes one of the 30 places on the cap on accounts ("Opening and closing sign-ups"). To keep that place for someone else, raise the cap by one with the SQL Editor step under "Item limits for each account".
3. **Fill it.** Sign in to it with the email code. Add 6 to 8 made-up items, such as your own notes, public pages or pictures you made, and let them be read. Sign out.
4. **Mark it.** In the SQL Editor, run `select private.mark_review_account('<review address>');`. It answers the account's id. It refuses while another account is marked, and for an account with an authenticator app or a capture token that isn't revoked: remove those first.
5. **Make the code.** On your own computer, run `pnpm review-code:new`. It prints the code once and keeps it nowhere: put it in your password manager at once. Never paste it into Linear, GitHub, a chat or an agent session.
6. **Set it on Vercel.** For Production, set `REVIEW_ACCOUNT_EMAIL` to the review address, as a plain setting, and `REVIEW_ACCOUNT_CODE` to the code, as a Sensitive one. Redeploy. A code that isn't exactly 24 digits, or an address that isn't one, stops the deployment with a message that names the setting.
7. **Check it** on your phone: health check 48.
8. **Tell Google.** In Play Console, open App content, then "Sign-in details" (older screens call it "App access"), and press "Add details". The "Add sign in details" window opens. These are its names as seen on 28 December 2026. Google's help page still shows older ones, so go by the form if they differ.

   | Field | What to put in | Limit |
   | --- | --- | --- |
   | Name (required) | A name for this set, such as "Review account" | 60 characters |
   | Username | The review address | 100 characters |
   | Password | The review code | 100 characters |
   | Any other information required to access your app | Text 1, below, in English | 500 characters |

   - Play won't save the details until you tick the checkbox that says they give "full access to all the features and content". Three features are off for this account: capture tokens, the authenticator app and account deletion. The owner decided on 29 December 2026 to keep the tick, with the three exceptions written in the text below it. If you run your own copy, that statement to Google is yours to make.
   - In Test and release, Testing, Pre-launch report, Settings, leave "Test account credentials" at "Don't provide", and add no deep links or Robo script. The pre-launch report can't be turned off, and after each upload it may try the details above on several phones. Google says it can't type them into a web-based sign-in such as Tuckaway's.

   Text 1 (498 characters). On your own copy, put your app's address in the last sentence. If that takes the text over 500 characters, shorten another sentence:

   ```text
   No mailbox is needed: this review account accepts a fixed code. 1) Type the username on the sign-in screen and tap "Send code". Complete the security check if one appears. 2) Type the password (24 digits) in the "10-digit code" box and tap "Sign in". Sample items only. To keep this shared account working, capture tokens, the authenticator app and account deletion are off for it. Every other account has them in Settings. Once signed in, see what deletion does: app.usetuckaway.com/delete-account
   ```

**Before every "Send for review".** Sign in to the review account and check that its sample items are still there, and still made up. Add them back if a reviewer or Play's robot changed them, then sign out. While text 2 (below) is in use, also check that sign-ups are open and a place is free ("Opening and closing sign-ups"). If sign-ups close, put text 1 back.

**To change the sign-in details in Play Console.** These are the names as seen on 29 December 2026.
1. Open App content, then the "Actioned" tab. At the sign-in details, press "Manage".
2. On the page "Sign in details", press the pencil on the row to change. A panel opens at the side.
3. Make the change, then press "Add" in the panel. That only puts it into the page: nothing is saved yet.
4. Press "Save" on the page. If you stop before this, the old details stay in place.
5. A box asks "Go to Publishing overview?". Press "Not now", unless you mean to send the app to Google for review.

**To change the code.** Google may reject an app whose sign-in details are out of date, so do these steps in one sitting, and not while a release is in review.
1. Make a new one (step 5).
2. Replace `REVIEW_ACCOUNT_CODE` on Vercel and redeploy.
3. Update the password in Play Console, up to "Save" on the page ("To change the sign-in details in Play Console", above).
4. If the old code may have been seen, also run `select private.end_review_sessions();` in the SQL Editor. It signs out everything signed in to the review account, with the old code or any other way.

**To turn it off at once.** Run `select * from private.stop_account('<review address>');`. It ends the account's sessions and refuses every sign-in to it, the review code included ("Stopping an account"). To allow it again, run `select private.restart_account('<review address>');`, then sign in to it and turn "Don't analyze new items" back off in its Settings, because stopping turns it on. Google needs the sign-in whenever it reviews, so allow it again before you send a release for review.

**To remove it.** Blank `REVIEW_ACCOUNT_CODE` and redeploy: the sign-in page is then exactly as it was without it. If you won't use the account again, also run `select private.unmark_review_account();`, and delete the account as any other ("Deleting an account"). Google needs the sign-in whenever it reviews, so set it again before you send a release for review.

**If Google says it couldn't sign in.**
1. Check the security check on "Send code" first: on a phone, in a private tab, type the review address and tap "Send code". If the check doesn't pass there, see "The security check (USE-103)".
2. Look in Vercel's logs for `"event":"review_sign_in"` lines at the time of their try. `over_limit` means the review sign-ins were used up: the minute's 2, or the store of 30, which gets one back every 2 hours 24 minutes. To refill the store at once, run `update private.review_account set sign_ins = 0;` in the SQL Editor. `stopped` means the account is stopped (above). `not_review` means the address on Vercel isn't the marked account's: mark it again (step 4). `failed` or `busy` is the sign-in service: try again in a few minutes, and tell the team if it stays. No line at all means what was typed didn't match the settings.
3. Check that the code on Vercel and the password in Play Console are the same.
4. Save the details again, up to "Save" on the page ("To change the sign-in details in Play Console", above).
5. Send the release again from Publishing overview, with "Submit … changes for review". The number is how many changes are waiting, and the button sends all of them. A box asks "Send … changes for review?". Nothing is sent until you press "Send changes for review" in it.

**If Google says some features can't be tried.** Capture tokens, the authenticator app and account deletion are off for the review account, so that one visitor can't lock out the next, and text 1 says so. They stay off. How a reviewer can try them depends on whether sign-ups are open. Don't open sign-ups only to answer a rejection.

*Sign-ups open: the reviewer makes their own account.* Put text 2 in place of text 1 ("To change the sign-in details in Play Console", above). Do it before the first "Send for review" after sign-ups open, without waiting for a rejection. Text 2 (468 characters):

```text
Tuckaway has no passwords. This shared account takes the fixed 24-digit code given as the password. 1) Type the username, tap "Send code", and complete the security check if one appears. 2) Type the 24 digits in the "10-digit code" box, tap "Sign in". Capture tokens, the authenticator app and account deletion are off here, so one visitor can't lock out the next. To try all three in Settings, sign out and tap "Create an account", with an email address you can read.
```

*Sign-ups closed: a second account, made for one review.* Do this only after Google has rejected the app because some features can't be tried. It is an ordinary account with a mailbox of its own, and Google gets the password to that mailbox. Google may still not accept it, because it asks for details that need no emailed code.
1. Make a new mailbox that is used for nothing else, at an ordinary mail provider. Don't make it at the app's own domain: whoever holds it could send mail in the app's name.
2. In a private window on another network, check that the mailbox opens with only its password. If the provider asks for a code from a phone, use another provider.
3. Make the account with `pnpm owner:create <its address>`, sign in to it, and add a few made-up items. It takes one of the 30 places. Never mark it as the review account.
4. In Play Console, add a second set of details and keep the review account's as the first. The username is the new address, and the password is the mailbox's. Put in text 3, with the address of the provider's mail page in place of `<mail page>`. It has 454 characters without the address, so there is room for an address of up to 46. Then send the release for review.
5. Before every "Send for review" while that set is there, check that the account still exists and has no authenticator app. `pnpm owner:create` makes it again, and `private.remove_authenticator` takes the app off ("If you lose your authenticator app").
6. After the review, take the set out of Play Console, delete the account if it is still there, and close the mailbox.

Text 3:

```text
For trying capture tokens, the authenticator app and account deletion, all in Settings. 1) Type the username, tap "Send code", and complete the security check if one appears. 2) Read the 10-digit code in this address's mailbox at <mail page>, with the password given here. 3) Type it in, tap "Sign in". This account is made for one review. If it is gone, or asks for a code from an app, an earlier visitor used these features. The first set of details always works.
```

**What it uses.** Each review sign-in makes a one-time sign-in that Supabase records like a sign-in email, although none is sent, so it counts toward the month's 2,400 ("Sign-in emails"), and it uses one code check from the app's shared allowance (threat 146). Review sign-ins are limited to 2 a minute, from a store of 30 that refills by one every 2 hours 24 minutes (10 a day): at most 40 in a day and about 330 in a 30-day month. Each "Send code" before it sends a real code email to the review address, as for anyone. The code itself is only in your password manager, on Vercel and in Play Console: the app only compares it with what is typed, and never logs or shows it (threats 196 and 260 to 263).

## Importing screenshots

Settings > Import, or "Import screenshots" on an empty home, opens `/import`. Choose up to 1,000 JPEG, PNG or WebP images at once (Shift or Ctrl/Cmd click in the system picker). Each is made smaller (at most 2,000 pixels on its long side) and has its location removed on the device, then goes to the app, which stores it (at most 4 MB). A "Don't analyze" switch applies to the whole import and is fixed when it starts; turning "Don't analyze new items" on in Settings while it runs stops the analysis of the rest. Keep the page open while it runs; if it is interrupted (a closed tab, a reload, a sign-out), open Import again and choose the same images: the ones already saved are skipped. Leaving the page for another one in the app pauses the import. Coming back while the app still keeps the page shows it paused, and it never carries on by itself: "Resume" carries it on once it has checked that this device hasn't signed out since, that you are still signed in as the same account, and, where this browser can keep its record, that this device still holds the import (USE-149). No upload starts while the page is hidden (one or two already on their way finish), and signing out on this device stops an import that is running.

Storage: a 2,000-pixel WebP screenshot is usually a few hundred KB, so Supabase's free 1 GB holds roughly 3,000 imported screenshots, fewer with other images (threat 109). Each account has 25 MB for images (USE-101, see "Item limits for each account"): about 170 screenshots at 150 KB, the typical size measured for `TYPICAL_IMPORT_BYTES`. The import page says so before starting when the space left may not hold the chosen images, and an import that fills the space stops and says so; the rest can be imported once images are deleted. Reading: while the import page is open it asks the server every 30 seconds how reading is going, which starts a worker run while images wait (at most 300 such runs per account per day); with the page closed the rest are read by the 15-minute schedule, about 25 to 40 images an hour with the default settings. A new save is read first: imported images are background work in the queue. With a real AI provider each screenshot costs about $0.001 to describe, and two daily ceilings hold what an import spends: an imported image is read only while its account is under 80% of its own ceiling ($0.10 a UTC day by default) and the whole app under 80% of its ceiling ($1.00), so a large import is described over several days (see "The daily AI ceiling").

## Exporting everything

Settings > Export, "Download everything", opens `/export`. The browser builds the export and saves it as zip files; nothing of it is kept on the server, in storage or in any browser store. Closing the tab loses an export that is under way, and starting again begins from part 1.

**The files aren't encrypted** (decided by the owner on 6 December 2026). Anyone who opens them can read everything saved, notes and images included.

A large library comes in parts of at most 250 MB of images each (`EXPORT_PART_BYTES` in `src/lib/export/limits.ts`, decided by the owner on 6 December 2026), so the browser holds one part at a time. Part 1 holds the items, the bookmarks and the first images; the other parts hold images. Each part is saved with its own button, and the next part is built only when "Build part n of M" is pressed. Files are named `tuckaway-export-YYYY-MM-DD.zip`, or `tuckaway-export-YYYY-MM-DD-part-2-of-5.zip`; the name holds no account data. A free-plan library of about 3,000 images and 1 GB comes in 4 or 5 parts.

**Weekly image limit.** Every exported image is read from storage once, and Supabase's free plan includes 5 GB of uncached egress a month, shared with the pictures shown in the app. So an account can export at most `EXPORT_WEEKLY_IMAGE_CAP` images in 7 UTC days (blank: 100, about 30 MB, decided by the owner on 9 December 2026 so that many accounts fit in the month's egress; it was 4,000 for one owner; 0: no images are exported). The export page says before starting when the limit is in the way. Items, links and notes are never limited: "Export without images" (decided by the owner on 6 December 2026) saves `items.json`, `bookmarks.html` and `README.txt` alone and counts nothing. A larger library takes several weeks to export with its images; one full 1 GB export would use about a fifth of the whole app's egress for the month.

### The format

Each zip holds only fixed names and item ids, never a name taken from saved content. Part 1 also carries `README.txt`, a copy of this description.

`items.json`:

```json
{ "format": "tuckaway-export", "version": 1, "exportedAt": "2026-12-06T12:00:00.000Z", "parts": 5, "imagesIncluded": true, "items": [ ... ] }
```

Each item, oldest first:

| Field | Meaning |
|---|---|
| `id` | The item's id |
| `kind` | `link`, `note` or `image` |
| `status` | `pending` (not read yet), `ready` or `failed` |
| `createdAt`, `updatedAt` | ISO 8601, UTC, six digits of fraction |
| `url` | The saved address, for links; otherwise null |
| `finalUrl` | For a link, the address it led to when the app last read it, after following redirects, when that differs from `url`; otherwise null (USE-57). Chosen by the page, not by you: opening the link yourself may lead somewhere else. Added within version 1 |
| `sharedTitle` | For some links shared from another app, the title that app sent with it, kept until Tuckaway reads the page; otherwise null (USE-209). It was chosen by that app, not by you: treat it as untrusted text. Added within version 1: an export made before it was added has no such field |
| `note` | The owner's note, or null |
| `analyze` | False when the item was saved with "Don't analyze" |
| `unreadable` | True when the item can't be shown in Tuckaway (USE-136). Then `url`, `finalUrl`, `sharedTitle`, `note`, `description` and `edited` are null, and a link is left out of `bookmarks.html`. Added within version 1: an export made before has no such field |
| `image` | Null for links and notes. For an image: `part` and `bytes` (null when not in the export; `bytes` is the stored file's size when the export started; the exported file's size can differ, and is in `images.json`), `missing` (true when storage had no file when the export was planned) and `leftOut` (true in an export without images). The file and its exported size are in that part's `images.json` |
| `description` | What the app read from the page or picture, written by an AI model, or null. Untrusted text. `title`, `summary`, `type`, `tags` (a list), `text` (the whole read text, up to 200,000 characters), `model`, `updatedAt`. Always null for an item marked "Don't analyze" |
| `edited` | What you changed of the title and tags (USE-50), or null when you changed nothing. `title` (your title, shown in place of the AI's), `tagsAdded`, `tagsRemoved` (the AI's tags you removed; null for an item marked "Don't analyze") and `updatedAt`; each is null when you never changed it. `description` stays as the AI wrote it |

- `images/<item id>.<ext>`: each image as it was stored, without location, time or device details, comments or thumbnails (USE-58). The picture itself is not recompressed: the browser cleans each image with the worker's own code before writing it, so even an image the worker has not reached yet is exported clean. The extension comes from the file's own bytes: `jpg`, `png` or `webp`.
- `images.json`, in each part with images: `{ "part": n, "images": [{ "id", "file", "type", "bytes" }] }`, with each file's exported size.
- `missing.json`, in a part where images were left out: `{ "part": n, "missing": [item ids] }`: images planned for that part that are not in it, because their files didn't download completely after three tries, or are damaged or not in JPEG, PNG or WebP format, so any location, time or device details in them couldn't be removed. Such a file is never exported as it is. Their items are still in `items.json`.
- `bookmarks.html`: the links in the Netscape bookmark format that Chrome, Firefox, Safari and Edge import, in one folder named Tuckaway, each at its saved address. The title is your title when you gave one, else the description's title, or the address; the tags are those the item page shows. It leaves out a link that can't be shown in Tuckaway.

Not in the export: the account id, capture tokens and their hashes or labels, file paths, imports, search text and embeddings, the job queue and worker state, usage counters, settings, and deleted items. Items saved after the export started are not in it, and an image deleted during an export ends up in `missing.json`.

## Deploying on free plans

This puts the app at an `https://<name>.vercel.app` address, or at an address on your own domain, on Vercel's free Hobby plan with a free Supabase project behind it. The only cost is a domain of your own, which the sign-in emails need (see "Sign-in emails"). It takes about an hour the first time. The plan limits quoted below were read from Vercel's and Supabase's pages on 6 December 2026; check them again, since they change.

You need:

- a GitHub account holding a copy of this repository;
- a Vercel account on the Hobby plan. Hobby is for personal, non-commercial use only;
- a Supabase account with one project on the Free plan;
- a domain of your own, where you can add DNS records, and an account with a mail provider, such as Resend's free plan (see "Sign-in emails");
- on your computer: pnpm, on Node.js 22.13 or later, with this repository checked out and `pnpm install` run in it. That brings Node.js 26 and Supabase CLI 3 into the checkout (see "Running locally"); Docker is not needed for these steps.

Do the steps in this order. Each one says what you should see. If you see something else, stop there.

### A. The Supabase project

1. **Find the project's region.** In the Supabase dashboard, open the project, then Project Settings > General. Note the region, for example "Southeast Asia (Singapore)", `ap-southeast-1`. You need it in step B3.
2. **Apply the database migrations.** In a terminal, in your checkout of the repository, on the `main` branch:
   ```sh
   pnpm install
   pnpm exec supabase login
   pnpm exec supabase link --project-ref <project ref>   # the ref is in the project's address: https://<project ref>.supabase.co
   pnpm exec supabase migration list --remote             # what the hosted database has, next to what the repository has
   pnpm exec supabase db push --remote                    # asks for the database password, then whether to go ahead: answer yes
   pnpm exec supabase migration list --remote             # every migration should now be listed on both sides
   ```
   Supabase CLI 3 works on your local stack unless a command says `--remote`. Without it, `db push` and `migration list` go to the local stack, and the hosted database is left as it was. With it, they go to the linked project, unless a `SUPABASE_PROJECT_ID` variable is set, in your shell or as a line in a `.env` file (such as `.env` or `.env.local`) in the checkout or in its `supabase` folder. That variable names the project instead of the link, and the CLI then never shows its project picker. So before these commands, check that `printenv SUPABASE_PROJECT_ID` prints nothing and that no such `.env` line is there. Never run `supabase config push`, through pnpm or otherwise. It would copy the local test settings to the hosted project (threat 90).

   **Never turn on versioning for the `items` bucket** (Storage, the bucket's settings). Storage would then keep every replaced and deleted file's bytes, so the worker's clean copy and every delete would leave the earlier file behind (threats 48 and 134). Storage can't turn it off again. The USE-140 migration refuses to run while it is on.
3. **Check the migrations took.** Open SQL Editor in the dashboard and run the five checks under "On a hosted Supabase project" above. The first should give `0`; the second fourteen rows, sorted by name: `a_write_pace`, `account_details_bounded`, `confirm_takes_account_first`, `count_sign_in_email`, `flow_state_account_exists`, `google_identity_allowed`, `one_authenticator`, `refresh_takes_account_first`, `refuse_account_password`, `removal_needs_code`, `removal_takes_account_first`, `review_account_no_factor`, `second_step_in_time` and `sign_up_claim`; the third a list that contains `pgrst.db_pre_request=guard.check_request`; the fourth thirteen rows, the nine `*_guard` policies (`account_keys_guard` among them), `items_files_guard`, `items_files_app_names`, `items_files_no_download_links` and `items_files_no_direct_reads`; the fifth no rows yet.
4. **Set up your own mail provider.** Follow "Sign-in emails" below: verify your domain with the provider, then enter its SMTP settings under Authentication > Emails > SMTP Settings. Do this before step A5: on the free plan Supabase refuses every change to the email templates (`entitlement_required`) until custom SMTP is set.
5. **Apply the sign-in settings.** Work through every row of the table under "On a hosted Supabase project" above, under Authentication in the dashboard, then run `pnpm hosted:auth <project ref>`, as described below the table, and check what it prints. Leave Site URL and Redirect URLs until step B5, when you know the address.
6. **Leave the JWT expiry as it is** (Project Settings > JWT Keys, 3600 seconds), unless you have decided to lower it (threat 89). For the project's own deployment it stays at 3600, decided by the owner on 6 December 2026. A shorter expiry multiplies the session refreshes the app's server makes, which share one allowance at the sign-in service (threat 253). Each comes 90 seconds before the token runs out, so 600 seconds makes nearly seven times as many: one every 510 seconds of use, against one every 3,510.

   **Check the signing key's type** on the same page. The current key should be an asymmetric one, ECC (P-256) or RSA; this project's own is ECC (ES256). The app's proxy then checks a session cookie's signature itself, with the project's public keys, before it asks the sign-in service anything, so made-up session cookies can't use up the service's allowance for refreshes (threats 253 and 280). With the legacy JWT secret as the current key, the proxy checks only the cookie's shape and holds each network address to a budget.

   After "Migrate JWT secret", Supabase keeps signing with the legacy secret and advertises a new standby key. Rotate to the standby key soon. Until you do, Tuckaway's refresh guard protects sessions only as it does on a project with legacy keys (threat 280).

   Before you rotate to a standby key, wait at least 20 minutes after making it, so that Tuckaway's copy of your key set lists it. Revoke the old key no sooner than 1 hour and 15 minutes after rotating, as Supabase advises.

   After you rotate away from the legacy secret, each session still on a token signed with it is renewed once through a small shared allowance (6 at once, then 1 a minute on each server instance). Rotate at a quiet time: until their session is renewed, some people may see the busy page. Nobody is signed out.
7. **Prepare the keys.** Open Project Settings > API Keys.
   - Copy the publishable key (`sb_publishable_...`). It is not secret.
   - Create a new secret key and name it after the deployment, for example "vercel". Copy it once into Vercel in step B2 and nowhere else. Its own key can be revoked without touching anything else.
8. **Create your account,** as described under "On a hosted Supabase project" above: `pnpm owner:create` with the project URL for that one command, and the secret key pasted when the shell waits. Check that the project address it prints is your hosted project. Make every account that isn't a sign-up this way, one at a time: see "Making an account for someone else". The Supabase dashboard's "Create new user" is refused by the password lock (threat 12), and its "Send invitation" leaves an account whose code requests are refused, so that person can never sign in; delete such an account and run the script instead (checked on a local stack, 9 December 2026, USE-98).

### B. The Vercel project

1. **Import the repository.** In Vercel: Add New > Project, and pick your GitHub copy. When Vercel asks for access to GitHub, give it this one repository only. Framework: Next.js. Root directory: the repository root. Leave the build command as Vercel sets it, `pnpm build`: that also makes the share worker (USE-388). A command of your own that goes straight to `next build` leaves the worker out without an error, and then everything shared to the app ends at "Not saved". Do not deploy yet: open "Environment Variables" first.
2. **Enter the settings.** Use the table below. For every setting marked secret, choose the type Sensitive and tick **Production only**: never Preview or Development (threat 95). Generate `CRON_SECRET` with `openssl rand -hex 32` and paste it with no space or newline at the end. Make the content key first and set it as "The content key" below says: without it every save answers with a server error.

   With the Vercel CLI (`vercel link` in your checkout first), the secrets can go in without being shown or typed: `vercel env add` reads the value from its standard input when there is no prompt. For example:
   ```sh
   openssl rand -hex 32 | tr -d '\n' | vercel env add CRON_SECRET production --sensitive
   # macOS: copy the secret key from Supabase, then:
   pbpaste | tr -d '[:space:]' | vercel env add SUPABASE_SECRET_KEY production --sensitive && printf '' | pbcopy
   ```
   The first makes `CRON_SECRET` and never shows it. The second takes the copied key, strips any space or newline, and clears the clipboard afterwards. Use the second form for the AI keys too. Keep `production` and `--sensitive` on every secret.
3. **Choose the function region.** In Project > Settings > Functions, set the region to the one nearest your database: for `ap-southeast-1` that is Singapore (`sin1`), for `us-east-1` Washington, D.C. (`iad1`), for `eu-central-1` Frankfurt (`fra1`). Vercel's default is `iad1`. A region far from the database adds a long round trip to every database call, and saving stops feeling instant. Leave Fluid compute on, which is the default, and the Node.js version at 22 or later. If the project was already deployed, redeploy after changing the region: the region applies only to new deployments.
4. **Deploy.** Wait for the deployment to finish, and note its address, `https://<name>.vercel.app`. If you change the region or any setting later, deploy again (Deployments > the latest > Redeploy): a running deployment keeps the values it was built with. If the build fails because of the pnpm version, add the setting `ENABLE_EXPERIMENTAL_COREPACK` with the value `1` (not secret) and deploy again.
5. **Finish step A5.** In Supabase, Authentication > URL Configuration: Site URL `https://<name>.vercel.app`, or your own address if you use one (see "Your own address" below). Redirect URLs: exactly `https://<that address>/sign-in/google/callback`, and nothing else. Never a wildcard. It does nothing until Google is set up, and does no harm before.
6. **Check the schedule.** In the Vercel project, open the Schedules tab. `worker-backstop` should be listed and active in Production. Do not press "Run now" often: manual runs count towards the 5,000 a month.
7. **Leave Deployment Protection at its default:** previews behind Vercel sign-in, production public. Phones need the production address to be public. Do not turn on Web Analytics or Speed Insights (threat 24).
8. **Add one rate-limit rule for the sign-in pages** (threats 146 and 157). The app checks every sign-in code and every code from an authenticator app from its server, and Supabase allows one address about 12 email-code checks a minute (once `pnpm hosted:auth` has raised the limit; 6 before) and 15 app-code checks a minute (fixed by Supabase), so a flood of wrong codes through the pages could hold up yours. In the Vercel project, open Firewall and add a rule: if the request method is `POST` and the request path starts with `/sign-in` (so it covers `/sign-in` and the app-code step, `/sign-in/app-code`), rate limit with a fixed window of 60 seconds, 5 requests, keyed on the IP address, and answer `429`. If you set up "Continue with Google", add a second condition group to the same rule, joined by OR: the request path starts with `/sign-in/google`, any method (the owner's answer 9 of 9 December 2026, threat 201). Its two steps are `GET`s, and each return asks Supabase for a session with the app server's shared allowance. Save it and publish the change. Hobby includes one such rule for free, and its condition groups can be joined by OR. One source then cannot do it alone; for several, see "If you get codes you didn't ask for".

   **The rule counts your own requests too.** Everything from one network shares one IP address, so checks or scripts that `POST` to `/sign-in` from the network you sign in from use up the same 5 a minute, and your own sign-in is answered `429` until the minute is over. At the first deployment this blocked the owner's sign-in while checks ran. Do not run such checks while you sign in from the same network, or wait a minute after them.
9. **Run the health checks** under "After deploying" below.

The app's own repository holds none of these settings. Supabase holds the sign-in settings and any SMTP password. Vercel holds the settings below. Your two offline copies hold `CONTENT_KEY` too, and nothing else does once the file `pnpm content-key:new` wrote is deleted. Your shell holds the secret key only for the commands that ask for it, on your own computer: `pnpm owner:create`, `pnpm check:live`, and the optional health check 20 (b), each for that one command.

### Continue with Google (optional)

Decided by the owner on 9 December 2026 (USE-119, answers 2, 3, 5, 6, 9 and 10). An existing account can sign in with Google when its address is a Gmail address or a Google Workspace address. It costs nothing and needs no billing account. Supabase does the Google part, so the app never sees a Google token, and the client secret goes into Supabase's dashboard only: never into the repository, Vercel, a script or a message. Google sign-up for new accounts is not built: USE-106 built sign-up with an email code only.

**Not worked out yet for Google:** how much can be added to the database. The limits in threats 294 and 295 are for sign-in by email code. If you turn Google on, look at the database's size in Supabase's dashboard now and then.

Do this after the deployment above works, in this order. The trigger must be in place before the provider is on.

1. **Deploy the version that has it.** Leave `GOOGLE_SIGN_IN` unset: the sign-in page shows no Google button, and `/sign-in/google` sends visitors back to the sign-in page.
2. **Apply the migration.** `pnpm exec supabase db push --remote`, then the SQL checks under "On a hosted Supabase project": the trigger query should list `google_identity_allowed` among its rows. If it is missing, stop here.
3. **Set the redirect URL, then run `pnpm hosted:auth <project ref>`.** In Supabase, Authentication > URL Configuration > Redirect URLs: exactly `https://<app>/sign-in/google/callback`, and nothing else (step B5); it does nothing until Google is on. The script fails while it holds anything else. The script turns "Skip nonce check" and manual linking off and reads them back. It should end with "Every setting the script sent reads back as sent."
4. **Create the Google Cloud project.** Sign in to [console.cloud.google.com](https://console.cloud.google.com) with your own Google account, with 2-Step Verification on. Create a project, for example "Tuckaway". No billing account is needed.
5. **Set up the consent screen** (Google Auth Platform):
   - **Branding:** app name "Tuckaway"; a support email of yours; the app's home page, and the privacy policy and terms addresses once they are published (USE-99); as an authorized domain, your app's domain (for `<name>.vercel.app`, Google may ask for `vercel.app`). Leave the logo off: a logo needs Google's verification.
   - **Audience:** user type External, publishing status **In production**. "Testing" lets only up to 100 listed test users in.
   - **Data access:** the scopes `openid`, `.../auth/userinfo.email` and `.../auth/userinfo.profile`, and nothing else. These are not sensitive scopes, so Google's app verification is not needed.
6. **Create the client.** Clients > Create client, type **Web application**:
   - Authorized redirect URIs: exactly `https://<project ref>.supabase.co/auth/v1/callback`, and nothing else. This is Supabase's address, not the app's.
   - Authorized JavaScript origins: your app's address, `https://<app>`.
   - Copy the client ID and the client secret. Keep the secret on the clipboard only, and clear it afterwards.
7. **Paste them into Supabase,** in the dashboard only:
   - Authentication > Sign In / Providers > Google: turn it on, paste the client ID and the client secret, and leave "Skip nonce check" **off**. Save.
   - Check that Authentication > URL Configuration > Redirect URLs is still exactly `https://<app>/sign-in/google/callback` (step 3).
   - Then run `pnpm hosted:auth <project ref>` again. Under the dashboard settings it should show `external_google_enabled: true`, `external_google_client_id: set`, `external_google_secret: set`, and `uri_allow_list` with no mark after it, and end with "Every setting the script sent reads back as sent."
8. **Extend the rate-limit rule** from step B8 to `/sign-in/google`, as that step says.
9. **Turn the button on.** In Vercel, add `GOOGLE_SIGN_IN` with the value `on` for Production, and redeploy.
10. **Check it,** as health check 19 below.

Until Google's brand verification, Google's screen says "continue to `<project ref>.supabase.co`" rather than "Tuckaway". Brand verification is free and takes a few business days; ask for it once the privacy policy is live (answer 5). Supabase's custom-domain add-on would also fix it but costs $10 a month, and was not chosen.

Supabase stores the name, the picture link and the Google account id that Google shares, in `auth.identities` and the account's metadata. The app reads none of them. The privacy policy must say so (answer 10; USE-99).

To turn it off again: remove `GOOGLE_SIGN_IN` in Vercel and redeploy, then turn the provider off in Supabase. Accounts keep working with email codes; a linked Google identity stays in `auth.identities` and does nothing while the provider is off.

### The security check (USE-103)

Before a code is emailed, and before the create-account step makes an account, the request must pass Cloudflare Turnstile's check (decision 137). It is free, needs no card, and most people see nothing: Cloudflare shows a box to tick only when it is unsure of a visitor. There are two checks, each with its own token:

- **Every email-code request** (sign-in, the create-account step, "Send a new code", and anyone calling Supabase directly) is checked by **Supabase's own CAPTCHA**, once you turn it on. The app's pages send a token with each request; a request without a valid one is refused before Supabase reads the address, and the page says "Tuckaway couldn't send a code just now. Wait a few minutes, then try again." Checking a code, refreshing a session, "Continue with Google", the create-account step's account and `pnpm owner:create` are not checked, so they keep working.
- **Account creation** is checked by **the app's server**, with Cloudflare's siteverify and `TURNSTILE_SECRET_KEY`, because Supabase's CAPTCHA does not check the call that makes the account. Without the secret, every sign-up is refused.

Cloudflare's script runs on the sign-in, create-account and delete-account pages, and sees each visitor's network address and browser (threat 238). The privacy policy names it (USE-99).

**The owner's steps, in this order** (the owner decided on 17 December 2026 to run them straight after this version is merged):

1. **Merge and deploy this version.** Nothing changes for anyone: there is no site key yet, the CAPTCHA is off, and sign-ups are closed. Run `pnpm hosted:auth <project ref>`: it sets 10 code requests per 5 minutes and should show `security_captcha_enabled: false` with its reminder.
2. **Cloudflare** (a free account, no card). Turnstile > Add widget. Hostname: the app's production host name **only**. Widget mode: **Managed**. Pre-clearance: **No**. Copy the site key and the secret key.
3. **Check the secret,** without typing it into your shell history:
   ```sh
   read -rs S; printf 'secret=%s' "$S" | curl -s https://challenges.cloudflare.com/turnstile/v0/siteverify -d @- -d response=XXXX.DUMMY.TOKEN.XXXX; unset S
   ```
   It should print `invalid-input-response`. `invalid-input-secret` means the wrong secret.
4. **Vercel, Production only:** `TURNSTILE_SITE_KEY`, plain, and `TURNSTILE_SECRET_KEY`, Sensitive (see "Settings on Vercel"). Leave `BOT_CHECK` unset. Redeploy.
5. **On the live app,** sign in with an email code on your computer and on your Android phone. The browser's console should show no content-security-policy violation, and Vercel's logs no `bot check` line. **Check the console for `hagen.challenges.cloudflare.com` and `brunhild.challenges.cloudflare.com` too:** Cloudflare's changelog of 22 July 2026 says the widget may contact them. Inside Cloudflare's own frame that needs nothing from the app. If the console shows the app's page refusing either of them, or the widget reports an unknown domain (the app sends no referrer, `Referrer-Policy: same-origin`), stop and tell the team; don't loosen the policy and don't go on to step 6. (With Cloudflare's test keys on a local build on 17 December 2026, only `challenges.cloudflare.com` was contacted, from the page and from the frame, and the page refused nothing of Cloudflare's.)
6. **Supabase:** Authentication > Attack Protection: turn on CAPTCHA protection, choose Turnstile, and paste the **same widget's** secret key. Save.
7. **Sign in again with an email code** on both devices. Then run `pnpm hosted:auth <project ref>`: it should show `security_captcha_enabled: true`, `security_captcha_provider: "turnstile"` and `security_captcha_secret: set`. Then run health check 32.
8. **When:** any time before sign-ups open (USE-113). Recommended, and decided: straight after step 1, because until step 6 a script can ask for codes for free (threat 230).

**What breaks if the order is wrong:**

- **The CAPTCHA on (step 6) before the app sends tokens (steps 1 and 4), or with another widget's secret:** every email-code request fails with "Tuckaway couldn't send a code just now": sign-in, the create-account step and deleting an account. "Continue with Google", existing sessions and capture tokens keep working. **Fix:** turn the CAPTCHA off in Supabase's dashboard; that doesn't need the app.
- **The site key set but the secret missing or wrong on Vercel:** sign-in is unaffected; every sign-up is refused, which can't be seen while sign-ups are closed. That is what step 3 is for, and the logs say `bot check refused: no_secret` or `secret_rejected`.
- **The secret set without the site key:** the pages draw no widget and send no token, so every sign-up is refused (`token_shape`), and once the CAPTCHA is on every code request too.
- **A new domain for the app, or the widget deleted:** with the CAPTCHA on, Cloudflare refuses the check on a host name the widget doesn't list, and codes stop. Add the new host name to the widget **first**.
- **A new secret:** change it in Supabase and on Vercel together. If Cloudflare offers to keep the old secret working for a while, accept.
- **Previews:** the keys are Production only and the widget lists only the production host name, so once the CAPTCHA is on a preview cannot send email codes (accepted by the owner on 17 December 2026).
- **Any code that asks Supabase for a code must send the token** (`gotrue_meta_security`), or the CAPTCHA breaks it. A unit test fails for any file in `src/` that asks without it. Don't turn the CAPTCHA on while a deployed page asks for codes without one.

**Running somewhere other than Vercel, without Cloudflare.** Turnstile isn't tied to Vercel: with your own widget the steps are the same. If you don't want Cloudflare at all, leave both keys unset, leave Supabase's CAPTCHA off, and set `BOT_CHECK=off`. That removes the create-account step's check, so **don't open sign-ups to strangers while it is set.** On Vercel Production `BOT_CHECK=off` refuses every sign-up instead.

**On your computer,** `pnpm dev` works without either key: sign-in sends no token, and the local stack's CAPTCHA stays off. To see the widget, use Cloudflare's published test keys in `.env.local` (`.env.example` lists them); they work on `localhost` and are refused in Production.

### The content key

Each account has its own key for its saved content, made the first time it saves (USE-134). The database stores each account's key only wrapped: sealed with one main key that the database never sees. The main key lives in two Vercel settings, `CONTENT_KEY` and its check value `CONTENT_KEY_CHECK`, and in the two offline copies you keep. Since USE-137 each new item's link and note, its description, the address its link led to, the title a sharing app sent with a link (USE-209), and your own title and tags for it are stored encrypted with them, whichever way the item was saved, and since USE-140 so is each new image's file. Saving, correcting, describing and searching all need the keys.

**Losing both copies of `CONTENT_KEY` loses your saved content for good, backups included: since USE-137, everything listed above. Nobody can recover it**: not you, not Supabase, not Vercel, not the code. A Sensitive setting on Vercel cannot be read back, so the setting is not a copy.

Make the key on your own computer, never on a server, and set it before you deploy a version that has it.

1. **Make it.** In your checkout, run:
   ```sh
   pnpm content-key:new --out ~/tuckaway-content-key.txt
   ```
   It writes a new file, readable by you only, outside the repository: it refuses a path inside the repository, or inside any other checkout of it (the main checkout or a worktree), however the path is written (other capitals, a link), writes nothing if `git worktree list` fails, and never writes over a file. The file holds `CONTENT_KEY=k1.…`, `CONTENT_KEY_CHECK=k1.…` and the key in blocks of four for paper. The command prints the file's path and the check value, never the key.
2. **Keep two offline copies.** Copy both lines into your password manager, and onto paper or an offline drive, next to the backup key (USE-47). Check each copy against the file. **Losing both copies of `CONTENT_KEY` loses your saved content for good, backups included. Nobody can recover it.**
3. **Set it on Vercel,** for **Production only**, never Preview or Development:
   - `CONTENT_KEY`: type **Sensitive**, with no space or newline at the end. With the Vercel CLI it goes in without being shown:
     ```sh
     grep '^CONTENT_KEY=' ~/tuckaway-content-key.txt | cut -d= -f2- | tr -d '\n' | vercel env add CONTENT_KEY production --sensitive
     ```
   - `CONTENT_KEY_CHECK`: a plain setting, not Sensitive, so you can read it back and compare it with your copy. It is not secret.
4. **Delete the file** and empty the bin: `rm ~/tuckaway-content-key.txt`. Your copies are the key now.
5. **Check it after deploying.** Save a note in the app, then run in the SQL Editor:
   ```sql
   select kek_id, octet_length(wrapped) from account_keys;
   ```
   It should show `k1` and `61` for your account, and nothing that could be read as a key.

If a save then answers with a server error, look in Vercel's logs for one line that starts with `content_key refused:`. It names the fault and never a value: `missing` (no `CONTENT_KEY`), `malformed` (not `k<id>.` and 43 characters, as with a space or line break inside, a cut-off paste or the paper form, an id with a leading zero, such as `k01`, or the whole line `CONTENT_KEY=…` pasted as the value), `check_missing` (no `CONTENT_KEY_CHECK`), `check_failed` (the check value was not made with this key: a typo, another key, or a key changed later), `ids_differ` (the check value belongs to a key with another id) or `made_up_key` (a `k0` key from `pnpm content-key:new --made-up`, which production refuses). While the line says so, nothing is saved, corrected or described, search fails, and no key is made. Fix the setting from your copy and redeploy. A main key that passes its check but is not the one the accounts' keys were made with (a new key made after losing the old one, together with its own check value) shows instead as the capture log's outcome `account_key` on every save of an account that has a key. **Never clear `account_keys`, or delete a row of it: since USE-137 that makes the account's encrypted content unreadable for good.** Set the right key, and its check value, from your copy instead, and redeploy.

To check a copy against the check value set on Vercel, run the line below in your checkout. When the shell waits (nothing shows), paste the copy, or type the paper one without its spaces, and press Return. Then clear the clipboard.

```sh
read -rs K; CONTENT_KEY="$K" CONTENT_KEY_CHECK=<check value> pnpm content-key:check; unset K
```

It prints only `match` or `no match`. The copy can be the whole line as you stored it, `CONTENT_KEY=k1.…`, or the value alone; the same goes for the check value.

Anyone who can deploy code to the Vercel project can read the key (threat 209), so keep two-step sign-in on your Vercel and GitHub accounts. To replace the main key, see "Replacing the main key" below.

### Replacing the main key

Each account's content is encrypted with that account's own key, and only those small keys are wrapped with the main key. So replacing the main key rewraps them, one account at a time, and nothing you saved is encrypted again: no item, picture or vector changes (USE-142). Do it when the main key may have leaked, for example through the Vercel account, or whenever you choose.

**If you are replacing it because it may have leaked,** first ask: could someone have had a copy of the database too (the database itself, a backup or a dump)? If so, rewrapping is not enough. With the old main key and the wrapped keys, every account's own key is exposed, and those keys stay the same through a rewrap. Each account's own key would have to be replaced, which is not built (threat 209). Tell the team before you start.

While a new key is set as `CONTENT_KEY_NEXT`, every new account's key is wrapped with it, every existing key still opens with the main key its row names, and each scheduled run (every 15 minutes) moves up to 50 accounts' keys to the new key. A change stopped halfway leaves every account readable, and the next run carries on. Use the next unused id: `k2` if your main key is `k1`, and so on.

1. **Make the new key** on your own computer:
   ```sh
   pnpm content-key:new --id k2 --out ~/tuckaway-content-key-k2.txt
   ```
   The file holds `CONTENT_KEY=k2.…` and `CONTENT_KEY_CHECK=k2.…`, the names the key has once it is the main key, and it prints the check value as `CONTENT_KEY_NEXT_CHECK=k2.…`. Add both lines of the file to **both** offline copies, labelled "k2, new", next to the old key's lines. Check each copy against the file, as in step 2 of "The content key". Keep the old key's copies.
2. **Set it on Vercel as the next key,** for **Production only**:
   - `CONTENT_KEY_NEXT`: type **Sensitive**:
     ```sh
     grep '^CONTENT_KEY=' ~/tuckaway-content-key-k2.txt | cut -d= -f2- | tr -d '\n' | vercel env add CONTENT_KEY_NEXT production --sensitive
     ```
   - `CONTENT_KEY_NEXT_CHECK`: the check value it printed, a plain setting.

   Leave `CONTENT_KEY` and `CONTENT_KEY_CHECK` as they are. Redeploy, save a note in the app, and look in Vercel's logs for a line that starts with `content_key refused:`. There should be none. If there is one, nothing is saved, corrected or described until it is fixed: it names the fault in the next key with `next_` before it (`next_check_failed`, `next_check_missing`, `next_missing` for a check value with no key, `next_malformed`, `next_ids_differ`, `next_made_up_key`, or `next_same_id` for a key with the main key's id). Correct both next settings from the file, or remove both, and redeploy. Nothing has been rewrapped while the line shows.
3. **Wait for the scheduled runs to move every key.** Run health check 36 in the SQL Editor until it shows only `k2`:
   ```sql
   select kek_id, count(*) from account_keys group by kek_id;
   ```
   With 30 accounts one run moves them all. Each run writes one line to Vercel's logs, `"event":"rewrap"`, with counts only. After any redeploy, wait for one more run and check again, because a server started before step 2 could still have made a `k1` key.

   **If the `k1` count stops falling and never reaches 0**, and each run's `rewrap` line says `"outcome":"rewrap_failed"` with `skipped` equal to that count, those rows do not open with `k1`, so they can never be moved. An account can cause this itself, by storing a value of its own as its key before its first save (threat 212): its saves and uploads have failed with `account_key` ever since, so nothing of it is encrypted. A row replaced after the account had saved does the same (threat 236), and then what the account saved needs the old row back from a backup. Do not switch yet.

   Everything encrypted with an account's key is in one of two places: its items (with their descriptions, search words and vectors, which cannot exist without the item), and its files in storage, in the `items` bucket under its own folder. A file can be there with no item: a picture that was uploaded but whose save was not confirmed. The app accepts that confirm for 23 hours, and the scheduled run removes such a file after a day. List the rows, counting both:
   ```sql
   select k.user_id, k.created_at,
     (select count(*) from items i where i.user_id = k.user_id) as items,
     (select count(*) from storage.objects o where o.bucket_id = 'items' and o.name like k.user_id::text || '/%') as files,
     not exists (select 1 from items i where i.user_id = k.user_id)
       and not exists (select 1 from storage.objects o where o.bucket_id = 'items' and o.name like k.user_id::text || '/%') as nothing_encrypted
   from account_keys k where k.kek_id = 'k1' order by k.created_at;
   ```
   A row whose `nothing_encrypted` is `true` (no item and no file) has nothing that needs its key. Delete it, and that account gets a new key under `k2` at its next save:
   ```sql
   delete from account_keys k where k.kek_id = 'k1' and k.user_id = '<the user_id>'
     and not exists (select 1 from items i where i.user_id = k.user_id)
     and not exists (select 1 from storage.objects o where o.bucket_id = 'items' and o.name like k.user_id::text || '/%');
   ```
   It should say `DELETE 1`. `DELETE 0` means the row is not one to delete (or the id was mistyped): run the list again. If any row has items or files, even files alone, delete nothing for it and tell the team: an unconfirmed picture needs the key it was encrypted with. Then run health check 36 again until it shows only `k2`.
4. **Switch.** On Vercel, Production:
   - remove `CONTENT_KEY` and add it again with the k2 key, type **Sensitive**: `grep '^CONTENT_KEY=' ~/tuckaway-content-key-k2.txt | cut -d= -f2- | tr -d '\n' | vercel env add CONTENT_KEY production --sensitive`;
   - set `CONTENT_KEY_CHECK` to the k2 check value;
   - remove `CONTENT_KEY_NEXT` and `CONTENT_KEY_NEXT_CHECK`.

   Redeploy. Save a note, open an older item, and search by word and, with an embedding model, by meaning. Run health check 36 again: still only `k2`. If a save answers with a server error and the capture log says `account_key`, a row was left under `k1`: set `k1` back as `CONTENT_KEY` with its check value and `k2` as the next key, redeploy, and go back to step 3.
5. **Delete the key file** and empty the bin: `rm ~/tuckaway-content-key-k2.txt`. Your copies are the key now.
6. **The old key's copies.** Relabel them "k1, old: only for backups made before" and the date of step 4. A backup made before the switch holds keys wrapped with `k1`, so it needs the old key. Destroy both copies of it once the last backup made before that date has aged out, or at once if no backup holds `k1` keys (the owner's decision of 16 December 2026). To restore such a backup, set `k1` as `CONTENT_KEY` and `k2` as `CONTENT_KEY_NEXT`, each with its check value, and let the scheduled runs move the keys forward as in step 3.

### Settings on Vercel

| Setting | Secret? | Environments | Value |
|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | No: written into the browser's scripts | Production (and Preview, if previews should open) | `https://<project ref>.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | No: written into the browser's scripts | Production (and Preview) | The publishable key from step A7 |
| `SUPABASE_SECRET_KEY` | **Yes** | Production only | The secret key made for the deployment in step A7. Never give it a `NEXT_PUBLIC_` name |
| `CRON_SECRET` | **Yes** | Production only | `openssl rand -hex 32`. The app needs at least 32 characters. Changing it needs a new deployment |
| `CONTENT_KEY` | **Yes** | Production only | `k1.` and 43 characters, from `pnpm content-key:new`. Sensitive. Keep two offline copies: losing them loses every item. See "The content key" |
| `CONTENT_KEY_CHECK` | No: a value sealed with the key | Production only | The check value `pnpm content-key:new` made with that key. A plain setting, so you can read it back. See "The content key" |
| `CONTENT_KEY_NEXT`, `CONTENT_KEY_NEXT_CHECK` | **Yes** for the key, no for its check value | Production only, and only while replacing the main key | Unset. Set both only for "Replacing the main key", and remove both when it is done. A wrong value, or one without the other, refuses every save |
| `AI_DESCRIBE_PROVIDER`, `AI_DESCRIBE_MODEL`, `AI_DESCRIBE_BASE_URL` | No | Production | `fake`, or a real provider. See "Which AI setting to start with" |
| `AI_DESCRIBE_API_KEY` | **Yes** | Production only | Only with a real provider |
| `AI_EMBED_PROVIDER`, `AI_EMBED_MODEL`, `AI_EMBED_BASE_URL` | No | Production | Blank for keyword search only |
| `AI_EMBED_API_KEY` | **Yes** | Production only | Only with a real provider |
| `AI_GATEWAY_ONLY_PROVIDERS`, `AI_GATEWAY_ZERO_DATA_RETENTION` | No | Production | Only with `gateway`. See "Where saved content goes". Zero data retention needs a paid Vercel account: on free credits leave it blank, or every call is refused and items wait. For the project's own deployment, decided by the owner on 6 December 2026: `AI_GATEWAY_ZERO_DATA_RETENTION=true`, and an `AI_GATEWAY_ONLY_PROVIDERS` list that includes a company offering zero data retention for each model (`azure` for the embedding model). Recommended by the USE-39 live check: `AI_GATEWAY_ONLY_PROVIDERS=anthropic,azure` |
| `AI_DAILY_CEILING_PER_USER_USD`, `AI_DAILY_CEILING_APP_USD`, `AI_DESCRIBE_INPUT_PRICE_PER_MTOK`, `AI_DESCRIBE_OUTPUT_PRICE_PER_MTOK`, `AI_EMBED_PRICE_PER_MTOK` | No | Production | Blank for $0.10 a user a day, $1.00 a day for the whole app, and the default prices of the default models. The ceilings take up to 4 decimal places. Another model needs its prices. See "The daily AI ceiling" |
| `SIGN_UPS` | No | Production, optional | Blank keeps sign-ups closed. Exactly `open` opens them, together with the three below; anything else stays closed. Redeploy after a change. See "Opening and closing sign-ups" (USE-106) |
| `TERMS_URL`, `PRIVACY_URL`, `TERMS_VERSION` | No | Production | The `https` addresses of the terms of use and the privacy policy, and the date of their versions as `YYYY-MM-DD`, which each new account records. The two addresses are linked on the sign-in page and in Settings whatever `SIGN_UPS` says, each only when set (USE-169). `SIGN_UPS=open` also needs all three valid, or sign-ups stay closed. Redeploy after a change. See "The privacy policy and terms links (USE-169)" |
| `CONTACT_EMAIL` | No: shown to anyone who opens "Lost your authenticator app?" | Production | This Tuckaway's contact address, the one the privacy policy names, as one plain address in ASCII: letters, digits, `-` and single dots, and `_` or `+` before the `@`, with a domain in other letters in its `xn--` form. "Lost your authenticator app?" tells someone who lost their authenticator app to email it, as a link (USE-221). Blank, or anything but one plain address, and the panel says "whoever runs this Tuckaway", with no link. Redeploy after a change. See "The contact address (USE-221)" |
| `TURNSTILE_SITE_KEY` | No: shown to every visitor by Cloudflare's widget | Production only | The site key of your Cloudflare Turnstile widget (USE-103). Read by the server, not built into the scripts. Redeploy after a change. Any value that is not a site key counts as unset, and the log says so once. See "The security check (USE-103)" for the order |
| `TURNSTILE_SECRET_KEY` | **Yes** | Production only | The same widget's secret key. Sensitive. Read by the create-account step only, to ask Cloudflare about its token. Without it every sign-up is refused, and the log says `bot check refused: no_secret`. Cloudflare's published test secrets are refused in Production |
| `BOT_CHECK` | No | Never on Vercel | Leave it unset. Only `off` means anything: it switches the create-account step's own check off, for running off-host without Cloudflare (see "The security check (USE-103)"). On Vercel Production it refuses every sign-up instead (`bot check refused: off_in_production`) |
| `CAPACITY_PING_URL` | **Yes**: anyone holding it can mark the check up | Production only | The ping address of your Healthchecks.io check "capacity", `https://hc-ping.com/...`. Blank means no warning, and the log says so once. See "Free-plan limits, and sign-ups that close by themselves" (USE-108) |
| `CAPACITY_SHARE` | No | Production, optional | The share of each free limit, as a whole percent from 50 to 95, at which sign-ups close by themselves. Blank is 80. Any other form is not replaced by 80: the check is skipped and the warning reports a failure |
| `BACKUP_DATABASE_URL` | **Yes** | Production only | The backup role's address through the session pooler, `postgresql://tuckaway_backup.<project ref>:<password>@<pooler host>:5432/postgres`. Its user is exactly `tuckaway_backup.<project ref>`, without the `postgres.` that Supabase's Connect dialog puts in front. Sensitive. Blank, with every other `BACKUP_` setting blank, means no backups. A run that answers `config_error` with `"setting":"database_url"` stopped before reaching the database: the address isn't a whole `postgresql://` address with a user, a password and a database, or its user is neither `tuckaway_backup.<project ref>` nor `tuckaway_backup` alone. Check the user first. A run that answers `db_error` with `"errorCode":"auth"` was refused at login: check the password and the project ref, and that "Setting it up", step 4 under "Backups (USE-47)" was done in this project. See "Backups (USE-47)" |
| `BACKUP_DATABASE_CA` | No: Supabase's public certificate | Production only | The text of the certificate from Database > Settings > SSL Configuration, so the run checks it is talking to your project |
| `BACKUP_B2_KEY_ID`, `BACKUP_B2_KEY`, `BACKUP_B2_BUCKET` | **Yes** for the key | Production only | The writer key `tuckaway-backup-writer` and the bucket. Sensitive. The run refuses a key that can do more than list and write in that one bucket |
| `BACKUP_AGE_RECIPIENT` | No: a public key | Production only | The public half of your age key, as `age-keygen` prints it: `age1pq1…` and about 1,960 characters for a post-quantum key, `age1…` and 62 for a classic one. Its private half is never on any server |
| `BACKUP_HEALTHCHECK_URL` | **Yes**: anyone holding it can mark the check up | Production only | The ping address of your Healthchecks.io check "backup", `https://hc-ping.com/...`. Required with backups |
| `BACKUP_FAKE_STORE_DIR` | No | Never on Vercel | Leave it unset. Only for "The restore drill" under `pnpm dev`; anywhere else it stops every backup with `config_error` |
| `GOOGLE_SIGN_IN` | No | Production, optional | `on` shows "Continue with Google" and opens its two steps; anything else, or blank, leaves them off. Set it only after "Continue with Google (optional)" steps 1 to 7, then redeploy |
| `ANDROID_APP_PACKAGE`, `ANDROID_APP_SHA256` | No: served publicly at `/.well-known/assetlinks.json` | Production, optional | Blank unless you build the Android app. Both or neither. See "Android app (Play Store)" |
| `PLAY_TEST_OPT_IN_URL`, `PLAY_TEST_GROUP_URL` | No: shown to the people who see the invitation | Production, optional | Blank: nobody sees the invitation to the Android app's closed test. To turn it on, set both: the closed test's opt-in link from Play Console, exactly `https://play.google.com/apps/testing/` and your `ANDROID_APP_PACKAGE`, and the test's Google Group, exactly `https://groups.google.com/g/<name>`. With the first set, anything else in either turns the invitation off, and the log names the setting once. Push USE-174's migration first. Redeploy after a change. See "Inviting Android users to the closed test (USE-174)" |
| `REVIEW_ACCOUNT_EMAIL` | No | Production only | The review account's address, which the database also marks. Read only while `REVIEW_ACCOUNT_CODE` is set. See "Google Play's review sign-in (USE-110)" |
| `REVIEW_ACCOUNT_CODE` | **Yes** | Production only | 24 digits from `pnpm review-code:new`. Sensitive. Blank turns the review sign-in off. A code that isn't exactly 24 digits, or one set while `REVIEW_ACCOUNT_EMAIL` is blank or not one address, stops the build and the start with a message that names the setting, never its value. Redeploy after a change |
| `REQUEST_LIMIT_SEARCH`, `REQUEST_LIMIT_EXPORT`, `REQUEST_LIMIT_ITEM`, `REQUEST_LIMIT_CAPTURE`, `REQUEST_LIMIT_IMAGE`, `REQUEST_LIMIT_STATUS` | No | Production, optional | Each account's requests of one kind, written `<per minute>/<per day>`, such as `20/300`; for images, units of 256 KiB. A day above 400 is not counted beyond 400 in the egress estimate. Raising it needs a migration raising `private.capacity_image_units_per_day()` too. Blank uses the defaults in the table below. A value in any other form refuses those requests with a server error, and the log names the setting once, without its value. See "Request limits for each account" |
| `CAPTURE_TOKEN_DAILY_CAP`, `EXPORT_WEEKLY_IMAGE_CAP`, `SEARCH_MIN_SIMILARITY`, `SEARCH_STRONG_SIMILARITY`, `SEARCH_DAILY_EMBED_CAP`, `SEARCH_EMBED_TIMEOUT_MS`, `WORKER_RUN_CONCURRENCY`, `WORKER_GLOBAL_CONCURRENCY`, `WORKER_PER_USER_CONCURRENCY` | No | Production, optional | Blank uses the defaults in `.env.example`. `SEARCH_DAILY_EMBED_CAP` is at most 1000, the most the database counts (USE-100). `SEARCH_STRONG_SIMILARITY` must be above `SEARCH_MIN_SIMILARITY`; both were measured for text-embedding-3-small and must be measured again when the embedding model changes. Keep `WORKER_PER_USER_CONCURRENCY` below `WORKER_GLOBAL_CONCURRENCY` once more than one account saves, so that one account cannot hold every slot. Do not raise `WORKER_GLOBAL_CONCURRENCY` on Hobby without measuring memory |

**Per-account limits, sized for many accounts.** The defaults were sized for one owner until the owner decided, on 9 December 2026, to open Tuckaway to other people (USE-98, USE-100, USE-117). The project's own deployment uses these values, which are now the defaults:

| Setting | Value | Before, for one owner |
|---|---|---|
| `AI_DAILY_CEILING_PER_USER_USD` | `0.10` (dollars a day) | `0.30` |
| `AI_DAILY_CEILING_APP_USD` | `1.00` (dollars a day, every account together; USE-100) | None: there was no ceiling for the whole app |
| `CAPTURE_TOKEN_DAILY_CAP` | `50` captures a day, the same as the limit of 50 new items a day for every way of saving (USE-102, see "Item limits for each account"), so a larger value never binds; a smaller one still stops token saves first | `500` |
| `SEARCH_DAILY_EMBED_CAP` | `200` queries a day | `1000` |
| `EXPORT_WEEKLY_IMAGE_CAP` | `100` images in 7 days | `4000` |
| `WORKER_GLOBAL_CONCURRENCY`, `WORKER_PER_USER_CONCURRENCY` | Blank (4 and 2) | The same |
| `REQUEST_LIMIT_SEARCH`, `REQUEST_LIMIT_EXPORT`, `REQUEST_LIMIT_ITEM`, `REQUEST_LIMIT_CAPTURE`, `REQUEST_LIMIT_IMAGE`, `REQUEST_LIMIT_STATUS` | Blank (`30/300`, `30/200`, `60/1000`, `60/300`, for images `200/400` units of 256 KiB, and for home's and the item page's asks about waiting items `6/600`, a minute and a UTC day; USE-116, USE-130, USE-336 and USE-172; search's 30 a minute was recommended on 10 December 2026 and standing, since the owner did not object (USE-116); the image numbers are the owner's decision of 10 December 2026) | None: there were no request limits |

Leave these settings blank on Vercel, or set them to the values above. A value set on Vercel wins over the default, so after upgrading from a version before USE-117, delete any of the four that still holds the old number, then redeploy.

`WORKER_URL` is for `pnpm worker:run` on your own computer and does not go on Vercel.

Only `main` deploys (USE-127): `vercel.json` turns off Vercel's deployments for every other branch, so pushing a branch or opening a pull request makes no preview. A preview made another way, by hand or before USE-127, gets none of the secrets, and no security check: once Supabase's CAPTCHA is on, a preview cannot send email codes (the owner accepted this on 17 December 2026; QA tests on local stacks). It still talks to the same hosted database with the signed-in visitor's own session, but its worker refuses to run and saving with a capture token fails. Since USE-134 saving from a preview's own pages fails too, with a server error: `CONTENT_KEY` is set for Production only, so a preview makes no account key and saves nothing (the owner's decision of 10 December 2026). It can't read an encrypted item either, so since USE-137 its pages show "This item can't be shown" for every item saved since, and search fails. Since USE-133 it shows no pictures either: the image route reads them with the secret key (the owner's decision of 17 December 2026). That is on purpose.

**Turning previews back on.** Remove the `git` entry from `vercel.json`, or add a rule set to `true` for the branches you want, such as `"preview/**": true` (`*` stops at a `/`, `**` doesn't), and change `tests/vercel-config.test.ts` to match. Each push to such a branch then makes one deployment. Vercel's Hobby plan allows 100 deployments a day for the whole account, production's and your other projects' included. Past that, Vercel refuses every new deployment, production's too, marks the commit "Deployment rate limited" on GitHub, and doesn't try again: the live app keeps its code until `main` deploys again. A pull request pushed several times uses several, and so does each of Dependabot's. Previews still get none of the secrets.

### Your own address (optional)

The app can live at an address on your own domain, such as `app.<your domain>`, instead of `<name>.vercel.app`. **Decide the address before you install the app on a phone.** The installed app and the `__Host-` session cookie belong to the exact address: moving later means installing again and signing in again on every device, and pointing every capture-token client at the new address.

1. In the Vercel project, open Settings > Domains and add `app.<your domain>`. Vercel shows the record it needs.
2. At your domain's DNS host, add a `CNAME` record for `app` with the value Vercel shows. Wait until Vercel marks the domain as valid and has issued its certificate.
3. In Supabase, Authentication > URL Configuration: set Site URL to `https://app.<your domain>`, and Redirect URLs to exactly `https://app.<your domain>/sign-in/google/callback`. "Continue with Google" then works at that address only: on `<name>.vercel.app` its return is not listed, and Supabase sends the browser to the Site URL instead.
4. Use that address as `<app>` in the health checks, and for installing on phones.

The app reads no setting for its own address, so nothing else changes. The `<name>.vercel.app` address keeps working too, with its own sessions.

### How saved items are picked up

There is no server that runs all the time. A worker run starts in two ways:

1. **When something is saved.** A save that creates a new item, and a retry that queues a new try, start one worker run in the same request, after the reply has gone out. The item is usually picked up within seconds. A repeat of a save that already succeeded, a retry of an item that is already waiting or already ready, and every refused request start nothing. An imported screenshot starts none either: while the import page is open, its check every 30 seconds starts one run when images are waiting (at most 300 a day per account).
2. **Every 15 minutes, as a backstop.** `vercel.json` declares a Vercel Schedule that calls `/api/worker/run` with `CRON_SECRET`. It catches what the first way missed: an item whose first try failed and is waiting to be tried again (after about 30 seconds, then 2, 8 and 32 minutes), items handed back when the AI provider was busy, and a run that was cut short.

The Hobby plan's limits for Schedules, which are in Beta:

- At most one run every 15 minutes, and each run starts at some point within a 15-minute window after its time. So an item that misses the first way can wait up to about 30 minutes.
- 5,000 runs per billing period, manual runs included. Every 15 minutes is about 3,000 in a 31-day month. Past the limit, runs are skipped until the next period, and new saves are still picked up the first way.
- Schedules start active in Production and inactive on preview deployments.
- A failed scheduled run is not retried. The next one comes 15 minutes later.

Schedules are a Beta feature, so their limits may change or the feature may stop (threat 96). If Vercel refuses the `schedules` entry when it builds, replace it in `vercel.json` with a daily Cron Job, the older feature, which Hobby runs once a day at some time within the hour:

```json
{ "crons": [{ "path": "/api/worker/run", "schedule": "0 3 * * *" }] }
```

A Cron Job sends `GET` with the same header, and the route accepts both. Items that wait for a later try would then wait up to a day, unless something new is saved.

Anything else that can send `Authorization: Bearer <CRON_SECRET>` to `/api/worker/run` can start runs too, if you move off Vercel.

**The same runs clean stored images (USE-58).** Beside the AI work, every run cleans saved images one at a time for up to its first 35 seconds, with no AI call. After the first deployment of USE-58 every image already stored waits for this, new saves first. On the free plans this costs:

- **Storage egress.** The worker reads each image once more for its clean-up (an analyzed image is read twice in all), and the first runs read every stored image once: about a fifth of Supabase's free 5 GB a month for a library of 1 GB, once. The egress is shared with the pictures shown in the app and with exports (threat 137).
- **Function time.** While images are waiting, a run lasts up to its 35-second window instead of a few seconds. For one account that is well inside the Hobby allowance; `docs/ARCHITECTURE.md`, "Many users", estimates how many active accounts fit.
- **Writes.** A file is written only when its clean copy differs. Pictures saved from the app's own pages are clean already and are never written.

### What can pause the deployment

- **Vercel pauses every deployment of a Hobby account** (they answer `503 DEPLOYMENT_PAUSED`) when the month's free allowance of function time, memory or invocations (1 million) runs out. It does not resume by itself until the next month (threat 94). One account's use is far below this. Since USE-116 each account's ordinary requests are limited (see "Request limits for each account"): one account at all four limits makes at most about 54,000 requests a month, about 5% of the allowance, and since USE-336 home's asks about its waiting rows add at most 18,000 (36,000 invocations counting the proxy, 3.6%). What the limits do not cover: a refused request still counts as an invocation, page loads and the proxy are not counted, and 30 accounts working together at their limits could still use it up; stop an account that does (see "Stopping an account").
- **Supabase restricts a free organisation that goes over a quota.** Past 500 MB of database (its average over the billing cycle), 1 GB of storage or 5 GB of egress, after a grace period, every request to the project can be answered `402` until the next billing cycle or an upgrade (Supabase's billing pages, read 16 December 2026). Since USE-108 sign-ups close by themselves well before that, and Healthchecks emails you (see "Free-plan limits, and sign-ups that close by themselves"). The scheduled run's pings also stop when Vercel pauses the deployment, so the same check emails you then too.
- **Supabase pauses a free project** that shows low activity for 7 days. Visiting the dashboard and requests from the app count. The 15-minute schedule calls the database on every run, about 96 times a day, so it will probably keep the project awake, but Supabase does not promise that automated requests count. Supabase emails a warning about a week before it pauses a project. While the project is paused, saving and signing in fail. Nothing is lost: you can restore the project from the dashboard for up to a year.

### Sign-in emails

The 10-digit sign-in code is sent by email, by Supabase, through **your own mail provider (custom SMTP)**. That step is required. Supabase's own mail service is not enough for a hosted project: on the free plan Supabase refuses every change to the email templates (`entitlement_required`, feature `auth.email_templates`) until custom SMTP is set, and its default sign-in email holds only a link, so code sign-in cannot work with it. It also delivers only to members of your Supabase organisation and sends about 2 emails an hour. The first deployment, on 8 December 2026, found this; the project's own deployment now sends through Resend's free plan with the project's own domain (item 3 of "Owner decisions for the first deployment").

**Worked example: Resend's free plan** (3,000 emails a month, 100 a day, read on 6 December 2026). It needs a domain of your own; without one, Resend sends only from its test address and only to the address of the Resend account.

1. In Resend, add your domain under Domains, in the region nearest you. Resend sends from a `send` subdomain of it.
2. At your domain's DNS host, add the records Resend lists, with the exact names and values it shows: a `TXT` record at `resend._domainkey` (DKIM, which signs the emails), and an `MX` and a `TXT` record at `send` (the return path for bounces, and SPF, which names Resend as a sender for the domain). Add any other record it lists too; at the first deployment that was one `CNAME`. Wait until Resend shows the domain as verified.
3. Create an API key with **sending access** only, limited to that domain. This key is the SMTP password: it can send from your domain and do nothing else, so it cannot read mail or change the Resend account (threat 97). Copy it once, into the next step, and nowhere else.
4. In Supabase, Authentication > Emails > SMTP Settings, turn on custom SMTP:
   | Field | Value |
   |---|---|
   | Host | `smtp.resend.com` |
   | Port | `465` |
   | Username | `resend` |
   | Password | The API key from step 3 |
   | Sender email | An address on your domain, such as `signin@<your domain>`. It needs no mailbox |
   | Sender name | `Tuckaway` |
   | Minimum interval between emails | `60` seconds (decision 115; threat 36). This is the interval `pnpm hosted:auth` sets; it reads back as `smtp_max_frequency` |
5. Run `pnpm hosted:auth <project ref>` (step A5), which needs custom SMTP to be on.

**Other providers** with SMTP work the same way: a verified domain, a key that can only send, and the provider's host, port and username in the same form. Brevo's free plan (300 a day, no card, looked at on 6 December 2026) asks for a verified domain; Postmark, Amazon SES and Mailgun also offer SMTP, with allowances that change, so check them. Gmail with an app password is not recommended: the app password can read and send everything in that mailbox, and it would sit in Supabase's settings (threat 97).

With custom SMTP, Supabase allows 30 emails an hour for the whole project by default; `pnpm hosted:auth` sets it to 20 (decision 115), and it shows under Authentication > Rate Limits. Whatever provider you use, keep the code expiry at 10 minutes and the interval between emails at least a minute and no longer than the expiry; the script refuses other values. Requests for codes sent at the same moment can each send one, up to that hourly limit (threat 149). Once the hour's emails, or your provider's daily allowance (100 a day on Resend's free plan), are used up, nobody gets a code until more can be sent, and a burst for any one address does that for every account (threat 36). The hourly limit cannot hold the daily one, because 20 an hour is more than 100 a day; since USE-104 the app keeps new accounts to a share of them (below).

**What happens at each email limit** (USE-104, threat 231). Every sign-in code, reset email, change-of-address email and reauthentication email counts against all of these. The numbers for new accounts are the app's own, in the database (see "Opening and closing sign-ups" to change them); the others are Supabase's and Resend's.

| Limit | What happens when it is reached |
|---|---|
| One address, once a minute (Supabase) | A second code for that address within the minute is refused and sends nothing. The screen looks the same |
| 10 new-account emails in any 60 minutes (the app) | The create-account step says "Sign-ups are full for now … Try again in about an hour." Signing in is unchanged for everyone with an account |
| 50 new-account emails in a UTC day (the app) | The create-account step says sign-ups are full, and to try again after the next 00:00 UTC in the reader's own time. Signing in is unchanged |
| 2,400 emails of every kind in a UTC month (the app) | The create-account step says sign-ups are full, and to try again after the 1st of next month. Signing in is unchanged, with 600 of Resend's 3,000 left for it |
| 20 emails an hour for the whole project (Supabase, `pnpm hosted:auth`) | Nobody gets a code for the rest of the hour, existing users included |
| 100 a day or 3,000 a month (Resend's free plan) | Nobody gets a code until Resend's day or month starts again |

An email is a new account's while its account has never signed in: a sign-up before its first code, or a tester made with `pnpm owner:create` who has not signed in yet. The share stops new accounts being made; it does not stop anyone asking for codes for addresses that already have an account, once a minute each, which can still use up the 20 an hour for everyone (threat 36; USE-103's bot check is the measure). **The 20 an hour stays** (decision 115): Supabase's limit can only count an hour, so the day and the month are the app's job, and 20 keeps any one hour to at most a fifth of Resend's day. Check once in Resend's dashboard when its daily and monthly counts start again, and tell the team if it isn't 00:00 UTC and the 1st: the app's day and month are UTC ones.

The SMTP password is a secret. It lives only in Supabase's settings.

The notices for an authenticator app added or removed (USE-49) count against the same hourly limit as sign-in codes. They are on with your own mail provider (decision 79), and `pnpm hosted:auth` turns them on.

### If you get codes you didn't ask for

- Someone may have typed your address, by mistake or on purpose. You can ignore those emails.
- You can still sign in: try the newest code you have first, then any that arrived at the same time. Within a minute of the last code, no new one is sent, whoever asks. After that, each request sends a new code to your inbox, and the one before it stops working. Requests sent at the same moment can each send one, and only one of those codes works. At most the project's hourly email limit of them arrive an hour (20, as `pnpm hosted:auth` sets it).
- While this goes on, a second device, or each device after "Sign out everywhere", may wait a minute before it can ask for a code. If the hour's emails are used up, no code arrives until more can be sent.
- Nothing can be read or changed without a code from your inbox.
- If the requests keep coming and Supabase's CAPTCHA is still off, turn it on now, in the order under "The security check (USE-103)". Each code request then needs a solved check from Cloudflare, so a script can no longer send them for free (threat 230).
- If the code step keeps saying "Sign-in is busy right now", someone is sending wrong codes through your sign-in page faster than the rule from step B8 lets one source do (threat 146). In the Vercel project, open Firewall and turn on Attack Mode for an hour, from the ⋯ menu; it is free. Devices that save with a capture token may be refused while it is on, so turn it off afterwards.
- With the authenticator app on, a code from your email is not enough to get in: the app's code is needed too, within 15 minutes of the email code. Each successful sign-in of yours ends every sign-in that has given only an email code.

### If every request gets 403

If `curl`, the health checks or a capture-token client get `403` with the header `x-vercel-mitigated: challenge` while Attack Mode is off, Vercel's own Security Checkpoint has challenged your IP address for sending many requests quickly. At the first deployment that took about 80 quick requests and lasted about 20 minutes. A browser on that network passes the challenge by itself and works; `curl` and token clients do not. Nothing in the project's settings turns it off. Wait about 20 minutes, then send requests more slowly, or from another network.

### If several people are signed out at once

If several people are sent to the sign-in page at about the same time, without the "session ended" message, the app's server may have used up the sign-in service's allowance for session refreshes (threat 253). In the Supabase dashboard, open the project's Auth logs and look for `429` answers to `/token` at that time. If they go on, turn on Vercel's Attack Mode, as for code checks (threat 146), and tell the team. Signing in again with an email code works at once, because code checks have their own allowance (threat 146). Continue with Google works again once the refreshes stop and the allowance refills, a few minutes later.

### If you lose your authenticator app

For someone else's account, check the request first ("Requests about an account"), and wait as it says.

There are no backup codes. If you kept the setup key on a second device or in a password manager, use the code from there. If not, whoever runs this Tuckaway removes the authenticator app from your account in the Supabase dashboard, with step 1. Steps 2 to 4 are for whoever holds the account.

1. Open SQL Editor and run this, with the account's address in place of `you@example.com` (a plain address only: see "Requests about an account"):
   ```sql
   select private.remove_authenticator('you@example.com');
   ```
   It removes the account's authenticator app and ends every session the account has, on every device, in one go, and answers `removed`. No other account changes. It changes nothing when it answers:
   - `not_found`: no account has that address;
   - `ambiguous`: more than one account has it. Stop, and tell the team;
   - `no_authenticator`: the account has no authenticator app, so a code from its email is already enough. A setup that was started and never finished doesn't count, and stays;
   - `not_plain`: the address isn't plain. Stop, and tell the team, without the address.

   Running it again is safe: it then answers `no_authenticator`. If it stops with `could not obtain lock on row in relation "users"`, the account is being deleted at that moment: run it again, and it answers `not_found` once the deletion is done. If the same words name another table, the account was signing in or changing its authenticator app at that moment: run it again. Either way, nothing changed.
2. Sign in with a code from your email. A code from your email is now enough.
3. Turn the authenticator app on again in Settings > Sign-in, with the new phone.
4. If a capture token was on the lost phone, revoke it in Settings.

Supabase's own "delete factor" call with the secret key does not work here: removing an authenticator app through Supabase needs the account's only session to have given a code from it in the last 5 minutes, which is the point (threat 154). The function runs with the SQL Editor's rights, the database owner's, which that rule doesn't hold back, and only the database owner can run it: no signed-in person, and not the app's secret key. Since the dashboard is now the way back into your account, turn on multi-factor authentication for your own Supabase account (your account's settings in the Supabase dashboard), decided by the owner on 7 December 2026 (decision 83).

To move to a new phone while you still have the old one, you need none of this: turn the authenticator app off in Settings with a code from the old phone, then turn it on again with the new one.

### Item limits for each account

Every account, the owner's included, can hold **500 items** and add **50 new items a UTC day**, however it saves: the add button, the share sheet, a capture token, the screenshot import, or the database API with its own session (the owner's decisions of 9 December 2026, USE-98 question 20 and USE-100 question 1; USE-102, threat 205). A deleted item frees room in the 500 at once, but not in the day's 50: the day counts every item added, deleted ones included. Today's count starts again at midnight UTC, which each screen shows in the person's own time.

**An import leaves room for the rest of the day** (USE-189; the owner's decision of 19 December 2026). A screenshot import stops once the day's new items, however they were saved, reach **40**: four fifths of the 50, the same share of the app's AI money that USE-56 gives imports. So the last 10 are kept for what you save later that day with the add button, the share sheet or a capture token, which can use the whole 50. Saves made earlier in the day count too: after 12 of them an import takes 28. On a day with no import nothing changes. The database enforces it in the same trigger and under the same per-account lock as the 50, so two tabs or two devices importing at once can't take more than 40 between them. The 40 is worked out from the daily limit, four fifths rounded down, so it follows your number when you change the 50 below (24 of 30, 80 of 100). It isn't a setting of its own. The 500 isn't shared out: an import can still fill the library, and deleting items makes room at once.

The database enforces both in the items insert trigger, so a save over either is refused whatever sent it, and nothing of it is stored. A repeat of a save that already succeeded still answers as saved. The app answers 429 `daily_limit` (with `limit`, `resetsAt` and `Retry-After`) or 429 `item_limit` (with `limit`); an import's save past the 40 gets 429 `import_cap` (with `limit`, `resetsAt` and `Retry-After`), and at 50 it gets `daily_limit` like any save. The app's pages never retry any of them by themselves. Settings shows "Limits": the items held and today's new items against the two numbers. An import that won't all fit today, with the last 10 left out, says so before it starts and imports only what fits; choosing the same images again carries on with the rest another day. The service key's own inserts and the SQL Editor's (the tests, a restore, your own repairs) are not held back, though they are counted in the day; a capture token's saves are held back.

**Space for images.** Every account, the owner's included, can also keep **25 MB** of images, where 25 MB is 25 × 1024 × 1024 = 26,214,400 bytes (the owner's decisions of 9 December 2026, USE-98 question 20 and USE-100 question 7; USE-101, threat 206). Every image counts from the moment it is stored, however it came: the add button, the share sheet, a capture token, the screenshot import, or an upload straight to storage with the account's own session. An upload that never became an item counts too, until the sweep removes it about 24 hours later (USE-28). Deleting an image, or an item with its image, frees its space at once. Links and notes use none, so they still save when the space is full.

The database enforces it with a trigger on `storage.objects`, the row storage writes for every file it keeps: a file that would take its account past the limit is refused, and storage removes its bytes. Uploads in parts (storage's resumable uploads and the S3 protocol's multipart uploads) are refused for the `items` bucket, because their unfinished parts are kept where no limit can count them; the app never uses them. Since USE-133 a session's single S3 upload is refused too (threat 239); the app never uses that either. So is signing an upload link, for anyone, because any link also opens storage's resumable route (threat 206; decision 116, the owner's of 9 December 2026): every image's bytes go through the app, at most 4 MB each, and the app stores them in one request. Storage also opened that resumable route with the token of a signed **download** link (QA stored about 41 MB with 2,000 bytes counted). Since USE-130 no download link for the bucket is signed: the app shows and exports every picture through its own route, and the database refuses to sign one for any signed-in session (threat 206). Uploads sent at the same moment cannot pass it. The worker's clean copy of an image (USE-58) replaces the file under the same name and may grow by one byte, which is allowed at the limit. An image's bytes come to the app, which checks the space used against the image's real size before it stores anything, and answers 429 `storage_full` (with `limitBytes`) instead; the app's pages never retry it by themselves. Settings shows "Space for images" under "Limits", uploads not yet saved included.

**Every other kind of record has a bound too** (USE-395, threats 60, 205, 206 and 294), because everyone shares one database. Nobody using the app normally meets one, and the database enforces them all:

- **Capture tokens:** 10 active. The 20 most recently revoked stay, and so does any that an item still names.
- **Imports that saved nothing:** 100, and those older than 8 days go when the next import starts. One more answers 429 `import_limit`.
- **Files:** 1,200, which is two for each item an account may hold and 200 uploads not yet saved, each with at most 4 KB of details.
- **Page text:** 100 MB, with the words search finds it by. Past that, a new item is saved, titled and found as usual, without its page text.
- **The details an account can keep about itself in the sign-in service:** 16 KB. The app doesn't use them.

**The numbers live in the database, not in Vercel settings,** because a Vercel setting cannot bind someone who saves through the database API or uploads straight to storage. To change them, open SQL Editor in the Supabase dashboard and run, with your numbers in place of 500, 50, 26214400 (the space in bytes) and 30 (the cap on accounts, USE-106; see "Opening and closing sign-ups"):

```sql
create or replace function private.account_limits(out items_max integer, out items_per_day integer, out files_bytes_max bigint, out accounts_max integer)
returns record
language sql
stable
set search_path = ''
as $$
  select 500, 50, 26214400::bigint, 30
$$;
```

Before USE-106's migration is applied, leave out `out accounts_max integer` and `, 30`: the function has three numbers until then, and the four-number version fails.

It takes effect for the next save or upload; nothing needs redeploying. The grants stay as they are. If you lower a limit below what an account already holds, nothing is deleted: that account's saves (or images) are refused until it has room. Check the result with `select * from private.account_limits();`. Settings shows the space limit as a whole number of MB, so use a multiple of 1,048,576 bytes. The number of files follows the first number: twice it, and 200.

`CAPTURE_TOKEN_DAILY_CAP` stays as a separate, stricter limit for capture tokens only: a value below 50 stops token saves first, and a value at or above it never binds. A token is told the account's limits first, so at the default of 50 a token at the day's limit gets 429 `daily_limit` with `limit`, `resetsAt` and `Retry-After`, as the app does. When a lower token ceiling is what refuses, the token gets 429 `over_limit` with that ceiling as `limit`, `resetsAt` and `Retry-After`.

### Request limits for each account

Every account, the owner's included, has a limit a minute and a limit a UTC day on six kinds of request (USE-116, USE-130 and USE-336, threats 94 and 207; the owner's decision of 9 December 2026, USE-100 question 3, for the first four):

| Kind | Requests | Setting | Default, a minute / a day |
|---|---|---|---|
| Search | `POST /api/search` | `REQUEST_LIMIT_SEARCH` | 30 / 300 (the owner decided 20 a minute; 30, because a slow typist's search runs after each key, was recommended on 10 December 2026 and standing, since the owner did not object (USE-116)) |
| Export | the plan, each page of item records and each batch of image addresses | `REQUEST_LIMIT_EXPORT` | 30 / 200 |
| The item page's data | "Show more" on home, home shown again after another page, an item, its whole text | `REQUEST_LIMIT_ITEM` | 60 / 1,000 |
| Capture | `POST /api/capture` and `POST /api/capture/upload`, from the app's pages and from capture tokens together | `REQUEST_LIMIT_CAPTURE` | 60 / 300; an import keeps to 48 of each minute (below) |
| Images | every picture the app shows or exports, `GET /api/items/<id>/image`, counted in **units of 256 KiB**: one more for each 256 KiB a file has started, so a 0.3 MB screenshot is 2 units and a small copy in the list or search (USE-115) 1, though in the allowance and the egress estimate a small copy counts its real size, and one unit for each request that gets as far as the count (see below) | `REQUEST_LIMIT_IMAGE` | 200 / 400 units (the owner's decision of 10 December 2026, USE-130). A day above 400 is not counted beyond 400 in the egress estimate. Raising it needs a migration raising `private.capacity_image_units_per_day()` too. |
| Home's waiting rows | `GET /api/items/status`, which home asks while it is on screen and a row waits to be read, so that the row fills in by itself (USE-336), and an item page while its item waits (USE-172) | `REQUEST_LIMIT_STATUS` | 6 / 600 (the product owner's numbers of 25 December 2026) |

Home shown again by Back is one request. It reads up to five pages, one after the other, only when more than a page was saved meanwhile, when imported images have been read since home's rows were, or when home can't tell whether they have (USE-190).

They guard the Vercel Hobby plan's monthly allowance, which every account shares, and the database behind it: one account at the first four limits makes at most about 54,000 requests a month, about 5% of the million, the image limit adds at most 12,000, and home's asks about its waiting rows at most 18,000, 36,000 invocations counting the proxy (3.6% of the million). A save on home usually costs one ask, and with nothing waiting, or home hidden, home asks nothing. A first look at a home page of 30 screenshots is about 60 image units, and a whole 25 MB library on a new device about 100 to 200; the browser then keeps each picture for a day, so a typical day is 10 to 60. At the day's 400 units one account takes at most about 100 MB a day, about 3 GB a month of Vercel's 10 GB of Fast Origin Transfer. "Try again", "Analyze this", correcting and deleting an item, imports' checks and sign-in keep their own limits and are not counted here.

**Which image requests count.** An image request is counted once it has passed the checks that need no database: a session (not a capture token), a request from the app's own pages for an image or the page's own fetch (not a page, frame or script), the page's account when it names one, and no parameter. So a picture sent, a "not changed" answer (`304`), "not found" (`404`, also for a missing file or one that is not a picture), a server error after the count, and a refusal over the limit (`429`) each count. A request turned away before the count is not counted: no session or a capture token (`401`, from the proxy or the route), another site or the wrong kind of request (`403`), another account's page (`409`), a parameter (`400`), and `HEAD` (`405`). Since USE-183 a picture's units are counted before storage is asked for it, from storage's own record of the file's size. A request refused for the rate or at the allowance reads nothing, a `304` is answered without asking storage, and a server error after the count stays counted, at most that one picture. **Exports draw on the same daily image allowance:** each image an export downloads is a request to the same address, counted like a picture shown, on top of the export's own weekly cap of 100 images. A large export and a day of looking at pictures can together reach the day's 400 units; the export then stops for the day and says so. Exports sharing the daily image allowance, rather than having one of their own, is the owner's decision of 10 December 2026 (USE-130), as is keeping the weekly cap at 100.

The count is kept in the database, one row for each account and kind (`private.request_counts`), so it holds across function instances and regions. Requests sent at the same moment are counted one after the other, so none gets past a limit. A minute starts at its first request; the day is the UTC day. A request over either limit is counted too, so a script that keeps sending stays refused. It gets `429 slow_down` with `Retry-After` in seconds and nothing else is done for it: no other database, storage or AI work. The app's pages say "Too many requests at once. Wait a minute, then try again." for a minute, or that it works again from a time in the person's own time zone for the day. The import, the share page and the export wait a minute out by themselves and carry on; the import also waits once the minute reaches 48 (below). A refused ask about home's waiting rows shows nothing: home asks again once the wait is over.

**An import leaves room in each minute for other saves** (USE-194; decided overnight on 19 December 2026, the owner may revisit). Each imported image takes two capture requests, the upload and the save, and they count in the same 60 a minute as every other way of saving. An import keeps to **48** of them. Once the minute's capture requests, however they were sent, reach 48, the import's next request is turned away. The import then waits for the minute to end and carries on by itself ("Too many requests at once. The import carries on by itself in a minute."). Everything else can still use the whole 60. So while an import runs, and in the minute after it stops, at least 10 requests a minute stay open to the add sheet, the share sheet and capture tokens: the 12 the import leaves, less one for each of its two lanes that was turned away in that minute. The database counts the import's requests and every other capture request on the same row, one after another, so two tabs or two devices importing at once share the 48. 48 is four fifths of the minute, rounded down: the share imports already have of the app's AI money (USE-56) and of the day's new items (USE-189). It follows your `REQUEST_LIMIT_CAPTURE` (80 of 100, 24 of 30) and isn't a setting of its own. Nothing is raised: every request, an import's or not, still counts in the 60 and the 300. The day's 300 isn't shared out: an import takes at most 40 new items a day (USE-189), about 80 capture requests. The app's import marks its requests with the header `x-tuckaway-import: 1`. The header can only lower its own request's number. A request without it, such as one from a page loaded before this change, counts as any other save, and so does a capture token's request, with or without it.

The numbers are Vercel settings, not database numbers, because only the app's own server spends the allowance: a person who calls the database's counting function with larger numbers changes only that answer, to themselves. Change one by setting it on Vercel, as `<per minute>/<per day>`, and redeploying.

**What they do not cover.** A refused request still counts as an invocation. Page loads and the proxy are not counted. Requests straight to the database API, or reads of its own files straight from storage, with an account's own session load Supabase, not Vercel. 30 accounts working together at their limits could still use up the month's allowance. For any of these, stop the account.

### The privacy policy and terms links (USE-169)

The sign-in page links to the privacy policy and the terms of use under its padlock line, and Settings links to them at its foot, after "Delete account". Each link opens the page in a new tab. The addresses are not in the code: they are the settings `PRIVACY_URL` and `TERMS_URL`. Each shows only when it is set to an `https` address, whatever `SIGN_UPS` says, and with neither set there is no link at all. The create-account step uses the same two addresses for its own links, and `TERMS_VERSION` for the version each new account agrees to. Setting them opens nothing: sign-ups stay closed until `SIGN_UPS=open` (see "Opening and closing sign-ups").

**Setting them, for the project's own deployment.** In Vercel, open the project `tuckaway`, then Settings > Environment Variables. Add these three, for **Production** only, as plain settings (not Sensitive):

| Setting | Value |
|---|---|
| `PRIVACY_URL` | `https://usetuckaway.com/privacy` |
| `TERMS_URL` | `https://usetuckaway.com/terms` |
| `TERMS_VERSION` | The later of the two pages' "Last changed" dates, written `YYYY-MM-DD`. Read each date at the top of its page on usetuckaway.com, under the page's heading |

Then redeploy: Deployments > the latest Production deployment > Redeploy. A running deployment keeps the values it was built with, so nothing changes until the redeploy finishes. To check, open the app's sign-in page in a private window: "Privacy policy" and "Terms of use" are under the padlock line, and each opens its page in a new tab. Settings shows them under a line after "Delete account".

**`TERMS_VERSION` moves whenever either page's date changes.** Whenever the "Last changed" date of the privacy policy or the terms moves, set `TERMS_VERSION` to the later of the two pages' dates again, and redeploy. Each new account records the version it agreed to, so a date left behind would record that it agreed to the older text. Accounts made before the change keep the version they agreed to; nothing asks them to agree again. A value that is not a real `YYYY-MM-DD` date keeps sign-ups closed while `SIGN_UPS=open`, and the server log says so once.

A value that is not an `https` address, or has a user name or spaces around it, counts as unset: that link doesn't show. Nothing is logged for it.

### The contact address (USE-221)

"Lost your authenticator app?", on the app-code step and in Settings while the authenticator app is on, tells someone who lost their app to email this Tuckaway's contact address from the address their account uses, and ask for the app to be removed. It then says what happens next, as "Requests about an account" does. The address is not in the code: it is the setting `CONTACT_EMAIL`. The panel shows it exactly as set, as a link that starts an email with the subject "Remove the authenticator app from my Tuckaway account". Without it, the panel says "whoever runs this Tuckaway" in its place, with no link. Either way it sends no one to this README.

Only one plain address in ASCII counts, of at most 254 characters, with exactly one `@`. On each side of it are one or more parts joined by single dots, with no dot at the start or end. A part before the `@` holds only letters, digits, `_`, `+` and `-`, and a part after it only letters, digits and `-`. A domain in other letters goes in its `xn--` form, such as `xn--bcher-kva.example` for `bücher.example`. Nothing else counts: no spaces, line breaks, control characters, or invisible or right-to-left characters, no `mailto:`, and none of `,` `;` `?` `&` `:` `/` `\` `<` `>` `#` `%` or quotes. So the setting can't add a recipient, a subject or a body to the link, and can't hide or reorder what the panel shows. Anything else, a blank included, counts as unset, as for `PRIVACY_URL`. Nothing is logged for it.

**Setting it, for the project's own deployment.** In Vercel, open the project `tuckaway`, then Settings > Environment Variables. Add `CONTACT_EMAIL`, for **Production** only, as a plain setting (not Sensitive), with the value `hello@usetuckaway.com`: the address the privacy policy, the terms and the deletion page name. Then redeploy. To check, open Settings with the authenticator app on, and under Sign-in open "Lost your authenticator app?": the address shows as a link.

### Opening and closing sign-ups

Since USE-106 a new person can create an account from the sign-in page: "New to Tuckaway? Create an account" leads to `/sign-in/create`, where they type an email address, tick "I'm 18 or over, I agree to the terms of use, and I've read the privacy policy.", get a code and type it in. Nothing else is asked, and there is no password. **Sign-ups are closed by default** and stay closed until you open them, which is USE-113's step, after every protection in its list is checked on the live app.

**Two switches, and only one of them is ever turned on.**

1. **The app setting, `SIGN_UPS` on Vercel (Production).** Exactly `open` opens sign-ups; anything else, blank, `on` or `OPEN` included, keeps them closed. Open also needs `TERMS_URL` and `PRIVACY_URL`, the `https` addresses of the terms of use and the privacy policy (USE-99), and `TERMS_VERSION`, the date of the versions a new account agrees to, written `YYYY-MM-DD`; it is recorded on each new account. Without all three valid the step stays closed, and the server log says so once, naming the settings and never their values. A change takes effect at the next deployment, so redeploy after setting it.
2. **The hosted setting, "Allow new users to sign up" in Supabase: it stays Off, for good** (decision 135). The app's own server makes each new account, after its checks, with the secret key, the way `pnpm owner:create` does; Supabase's account API works with sign-ups off. With the hosted setting on, anyone holding the publishable key could make an account straight from Supabase, past the app's switch, its bot check and its cap. `pnpm hosted:auth` reads it back as `disable_signup: true` and marks anything else.

**The order for opening** (USE-113, with the owner's go-ahead on the day): first every protection in USE-113's list is in place on the live app (the security check of USE-103 above all, with both keys on Vercel and Supabase's CAPTCHA on: without both keys every sign-up is refused, and without the CAPTCHA the code requests that follow are unchecked); then apply this upgrade's migration if it is not applied yet; then set `TERMS_URL`, `PRIVACY_URL` and `TERMS_VERSION`, then `SIGN_UPS=open`, and redeploy. Leave the hosted setting Off throughout.

**Closing at once, with no redeploy.** Set the cap on accounts to 0: run the SQL Editor step under "Item limits for each account" with `0` as its fourth number. The create-account step then says "Sign-ups are closed" to everyone, whatever address is typed, and makes no account. Signing in is unchanged for everyone who has an account. Put `30` back to reopen. For a lasting change, also set `SIGN_UPS` to blank and redeploy; that also hides "New to Tuckaway? Create an account" on the sign-in page.

**Closed by themselves (USE-108).** Sign-ups also close, with the same words for every address, when the database, the stored files or this billing cycle's egress estimate passes 80% of its free limit, and they stay closed until you reopen them with `select private.reopen_signups();`. See "Free-plan limits, and sign-ups that close by themselves".

**The cap on accounts: 30** (the owner's decision of 9 December 2026, USE-98 question 20). Every account counts, the owner's and testers' included, but for a sign-up whose code has never been entered: a new account takes its place when its code is first entered, not when "Send code" makes it. That way "Send code" never changes the count, whether the address was new or already had an account, so the count can't show which addresses have one (threat 37). At the cap the step says "Sign-ups are closed", the same words as the switch, and names no reason; `pnpm owner:create` is not held back by it, and nor is anyone who has signed in before. Two first sign-ins at the same moment cannot pass it: a trigger on `auth.users`, `sign_up_claim`, counts again for each one. If the last place goes between someone's "Send code" and their code, the code step says "Tuckaway couldn't sign you in just now", with a line for someone who already has an account and one for someone new: Tuckaway isn't taking new accounts right now. Their code still works for its 10 minutes if a place opens, though the words don't promise it (the price of a cap that reveals no address, accepted by the owner on 16 December 2026). The words cover both because the app cannot tell them apart: the sign-in service answers a 500, and an account that already has a place and meets a passing 500 while sign-ups are full or closed gets the same words. "Continue with Google" says the same, on the sign-in page, when the same 500 comes from its last step. To see where you are, in the SQL Editor:

```sql
select public.sign_up_state();   -- open, full, closed, full_hour, full_day or full_month
select private.counted_accounts() as counted, accounts_max from private.account_limits();
```

**New accounts' share of the sign-in emails** (USE-104, decision 138). After the switch and the cap, the create-account step also stops for a while when new accounts have used their share of the sign-in emails, so the people who already have an account always get their code (see "Sign-in emails" for every limit). `sign_up_state()` answers, the first that applies winning: `closed` (the cap is 0, or USE-108's latch is set), `full` (the cap is reached), `full_month` (every sign-in email this UTC month has reached 2,400), `full_day` (new-account emails this UTC day have reached 50), `full_hour` (new-account emails in the last 60 minutes have reached 10), otherwise `open`. `closed` and `full` show "Sign-ups are closed"; the three others show "Sign-ups are full for now", with when to try again, the same for every address. To see the numbers, and to change them, in the SQL Editor (one line, with your numbers in the same order: an hour, a day, a month; it takes effect at the next "Send code"):

```sql
select * from private.sign_up_email_limits();   -- 10, 50, 2400
create or replace function private.sign_up_email_limits(out per_hour integer, out per_day integer, out month_stop integer) returns record language sql stable set search_path = '' as $$ select 10, 50, 2400 $$;
```

A number of 0, below 0 or null counts as reached, so a mistake closes new sign-ups rather than opening them. Each email's time, its kind and its account's id, with whether the account had signed in, are kept in `private.sign_in_emails` for 40 days, also after the account is deleted, so deleting accounts does not free the share (the owner, 16 December 2026; the privacy policy says so, USE-99). Every scheduled worker run removes the records older than 40 days, at most 1,000 a run, inside its capacity check, so they go on time even when no email is sent; each new sign-in email also removes up to 100 (USE-99). No address and nothing saved is in it. The database tests count their own sign-ins too, so on a local stack the create-account step can say "full for now" for up to an hour after `pnpm test:db`.

**Sign-ups nobody claimed.** "Send code" makes the account at once, confirmed and with no password, and then the browser asks for the code as on sign-in. If the code is never entered, the account holds nothing and takes no place. Until it is removed, Supabase's sign-in tables keep: the address typed (on the account and on its email identity), a random marker, the terms version recorded as agreed, when it was made, confirmed and last sent a code, and the newest code's hash while one is live. The scheduled worker run removes all of it, at most 20 a run: after an hour if no code sent to it is still live (a code lives 10 minutes), and after 24 hours whatever its codes, because anyone can ask for a code for any address and asking every few minutes would otherwise keep it for ever. So an unclaimed address is held for at least an hour and at most 24 hours, plus the wait for the next run that reaches it. Since USE-105 the removal also deletes what Supabase's sign-in tables keep apart from the account, as deleting an account does (`private.forget_sign_in_records`): its entries in the sign-in audit log (`auth.audit_log_entries`, where a database does keep the log, such as the local stack), which record the invitation with the address, and any Google sign-in in progress (`auth.flow_state`). What outlasts the removal: the record of each sign-in email sent to it, in `private.sign_in_emails` (the account's id, a time and a kind, no address), until it is 40 days old; and what the providers keep outside the database for their own periods, such as Supabase's log store and the mail provider's sent emails (the privacy policy names both). An account that has signed in once, or has an item, is never removed this way.

**What the step says to everyone.** After "Send code" every address gets the same code step, whether it was new or already had an account. An address with a confirmed account gets its usual sign-in code and signs in to its own account, its authenticator app included. One invited from the Supabase dashboard and never confirmed gets no code, here or on sign-in, because Supabase sends no code to an unconfirmed account while its own sign-ups are off; the screen looks the same. Each answer waits until 2 seconds after the request, so a new address and one with an account take the same time (threat 37). Only "Sign-ups are closed", "Sign-ups are full for now" and a request that never got through differ, and those are the same for every address.

### Making an account for someone else

Once sign-ups are open, people make their own account on the sign-in page. That step records that they ticked "I'm 18 or over, I agree to the terms of use, and I've read the privacy policy.", and which terms they agreed to; `pnpm owner:create` records neither. Use the script only for:

- your own account (step A8);
- the review account ("Google Play's review sign-in (USE-110)");
- a second account made for one review, while sign-ups are closed ("If Google says some features can't be tried", in the same section);
- someone you know and invite before sign-ups open, such as a tester in the Play closed test (USE-112);
- someone moving to a new address while sign-ups are closed, only when the move was asked from their old account's own address and that account is gone ("A new address" under "Requests about an account").

A tester who already has an account uses that one. Once sign-ups are open, a new tester makes their own account on the sign-in page.

1. **Check for a place.** In the SQL Editor:
   ```sql
   select private.counted_accounts() as counted, accounts_max from private.account_limits();
   ```
   The script isn't held back by the cap on accounts, and the account takes a place at once ("Opening and closing sign-ups"). To keep the places for sign-ups, first raise the cap by one with the SQL Editor step under "Item limits for each account".
2. **Make it** on your own computer, with the hosted project's values in the shell for that one command, as in step A8, and their address in place of `someone@example.com` (a plain address only: see "Requests about an account"). Paste the secret key when the shell waits, as in step A8:
   ```sh
   read -rs K; NEXT_PUBLIC_SUPABASE_URL=https://<project>.supabase.co SUPABASE_SECRET_KEY="$K" pnpm owner:create 'someone@example.com'; unset K
   ```
   Check the project address it prints. It also prints the new account's id. Running it again for the same address changes nothing.
3. **Tell them yourself,** from the contact address the privacy policy names: the app's address, and that they sign in with a code sent to their address, with no password. Also tell them they must be 18 or over, that using Tuckaway means agreeing to the terms of use, and give them the links to the terms and the privacy policy. Tuckaway sends them nothing until they ask for a code.

**Never the Supabase dashboard.** Its "Create new user" is refused by the password lock (threat 12). Its "Send invitation" makes an account that can never sign in, because its code requests are refused. To repair one, run this in the SQL Editor with their address (a plain address only: see "Requests about an account"), and when it answers `deleted`, make the account with the script:

```sql
select private.delete_account('someone@example.com');
```

**Never paste their address or emails** into Linear, GitHub, a chat or an agent session.

**Leaving.** They delete the account themselves in Settings, "Delete account", or ask by email ("Requests about an account"). Nothing is removed when a test ends.

### Free-plan limits, and sign-ups that close by themselves

Tuckaway runs on free plans with tight caps, and scales only if people use it (the owner's decision of 9 December 2026). Going over some free limits pauses the whole app for everyone, you included. Since USE-108 the app measures the three Supabase limits it can measure, closes sign-ups by itself well before any of them runs out, and warns you. The rest you check on each provider's usage page. Moving to a paid plan is always your decision: the signals below are prompts, and nothing here starts spending by itself.

**The free limits the app depends on,** read from each provider's page on 16 December 2026 (Supabase pricing; Vercel's Hobby plan, limits and Schedules limits; Resend pricing). They change: read them again when you plan. The scaling signals are the ones from `docs/ARCHITECTURE.md`, "Many users" (USE-98).

| Limit | What happens when it is used up | What in the app keeps it under | The signal to consider scaling |
|---|---|---|---|
| Supabase database, 500 MB | After a grace period the organisation is restricted: every request can be answered `402` until the next billing cycle. The quota is the cycle's average daily size | 30 accounts, 500 items and 50 new items a day each (USE-102). **Sign-ups close at 80%** (USE-108), measured every 15 minutes | Over 250 MB, or growing more than 25 MB a week for 2 weeks in a row |
| Supabase file storage, 1 GB | The same restriction | 25 MB of images for each account (USE-101). **Sign-ups close at 80%** | Over 500 MB, or growing more than 40 MB a week for 2 weeks in a row |
| Supabase egress, 5 GB a month (and 5 GB of cached egress, counted with it) | The same restriction | The home list and search show small copies of pictures, at most 400 pixels and 60 KiB each: 30 measured 318 KB in all on 19 Dec 2026 (USE-115). A picture saved with a capture token or before USE-115 shows a placeholder until its page is opened. Images are kept by the browser for a day (USE-130), image requests limited to 400 units of 256 KiB a day for each account (a small copy is 1 unit, and counts its real size in the estimate and the allowance), 100 exported images a week (USE-117), each account's image allowance, 300 MB a billing cycle (USE-166, below). **Sign-ups close at 80% of the app's own estimate** (below) | Over 2.5 GB by the 15th of a month, or over 4 GB in a month |
| Supabase monthly active users, 50,000 | The same restriction | 30 accounts | Far away: none |
| Supabase: a free project with no activity for 7 days | The project is paused until you restore it | The scheduled run calls the database 96 times a day | None: see "What can pause the deployment" |
| Vercel Hobby: active CPU 4 hours, provisioned memory 360 GB-hours, function invocations 1 million, fast origin transfer 10 GB, fast data transfer 100 GB, a month | Vercel can pause the whole Hobby team: every deployment answers `503 DEPLOYMENT_PAUSED`, usually for 30 days, and it doesn't resume by itself (threat 94) | Each account's request limits (USE-116), the worker's caps, the 15-minute schedule. The warm-ups (USE-172) add 2 to 4 invocations a save and no database call. **Not measured by the app**: check the Usage page (below) | Active CPU, memory or invocations over half the allowance by the 15th of a month |
| Vercel Hobby: 100 deployments a day, for the whole account (read 22 December 2026) | Vercel refuses every new deployment, production's included, and doesn't try again: a merge to `main` doesn't reach the live app until `main` deploys again (threat 287) | Only `main` deploys (USE-127): one deployment a merge | None, while only `main` deploys |
| Vercel Schedules (Beta): at most every 15 minutes, 5,000 runs a month | Past 5,000 runs, scheduled runs are skipped until the next period (threat 96) | The worker every 15 minutes and the backup four times a day (USE-47): about 3,100 runs a month | Never, unless a schedule is changed |
| Resend Free: 100 emails a day, 3,000 a month | Sign-in emails stop: nobody can get a code until the next day or month | At most 20 sign-in emails an hour for the whole app (decision 115); new accounts' share: 10 in any hour, 50 a UTC day, and none once the month reaches 2,400 (USE-104) | More than 60 sign-in emails a day on 3 days in a week, or more than 1,500 by the 15th of a month |
| Healthchecks.io Hobbyist: 20 checks, free | Not a limit the app reaches: it uses one check, and the backup another (USE-47) | One ping a run | None |
| Backblaze B2: 10 GB stored, transactions free, downloads free up to three times what is stored, a month (read on 18 December 2026) | The account has no payment method, so B2 refuses an upload past the free storage: the backup fails and its alert emails you (threat 143) | Only changes are copied, and a replaced or deleted copy goes 30 days later: about 1.2 GB at the plan caps (USE-47) | Over 5 GB stored |

The other signals in "Many users" (the whole-app AI ceiling reached on 3 days in a week, the account cap reached or sign-ups closed by themselves, 20 accounts saving each week for 2 weeks, items waiting more than 15 minutes) come from the app, not the providers.

**How sign-ups close by themselves.** Every scheduled worker run (every 15 minutes) makes one database call that measures:

- **the database's size**, as Supabase measures it (every database the app's role can see);
- **the stored files**, every file in every bucket;
- **this billing cycle's egress, an estimate:** counted where Supabase sends bytes: the image units the image route sent this cycle (a revalidation, when the browser's copy is still good, sends none; each 256 KiB, rounded up) and the real size of each small copy it sent (USE-115), together at most 100 MiB of one account's a UTC day (400 units, of which a small copy uses only its own size), plus the bytes the worker read from storage this cycle (it reads each image to describe it and again for its clean copy), all times 1.25 for what the app can't count, such as data replies and sign-in. It is not Supabase's own number, which only a token that can change the whole Supabase account could read (the owner's decision of 16 December 2026). Uploads, copies and deletes in storage add nothing, and no delete of an item, a file or an account takes anything off. Downloads a signed-in browser makes straight from storage are not seen, and since USE-133 they are refused (threat 239), and since USE-183 each picture is counted before storage is asked for it, for no more bytes than counted, so every file storage sends the app is counted. Compare it with the Usage page weekly during the closed test (USE-112), and lower `CAPACITY_SHARE` if the Usage page is higher.

When any of them is at or over the share of its free limit (`CAPACITY_SHARE`, 80% when blank), sign-ups close: the create-account step says "Sign-ups are closed" to every address, makes no account, and a sign-up whose code hasn't been entered yet can't finish. Everyone who has an account carries on as before, and `pnpm owner:create` still makes accounts. **They stay closed until you reopen them,** even when the number falls back, for example when egress starts again at the next billing cycle.

To see where you are, in the SQL Editor:

```sql
select checked_at, closed_at, closed_for,
       pg_size_pretty(db_bytes) as database, pg_size_pretty(storage_bytes) as storage, pg_size_pretty(egress_bytes) as egress_estimate
  from private.capacity;
```

`closed_for` is `database`, `storage` or `egress`: the first measure that was over. To reopen, once you have dealt with it (deleted test data, waited for the next billing cycle, or decided on a paid plan):

```sql
select private.reopen_signups();
```

If a measure is still over the share, the next scheduled run closes sign-ups again, within 15 minutes, and you get the email again. Only the database owner, in the SQL Editor, can run it: no signed-in person and not the app's secret key.

**The billing cycle's first day,** once, on the day of the upgrade's push: in the Supabase dashboard, Organization > Usage (or Billing) shows the current billing cycle's dates. Put the first day's day of the month, from 1 to 31, in place of `<day>`. In a month without that day (a 31 in April, say), the cycle starts on the month's last day, as Supabase's does. The estimate starts its new cycle at 00:00 UTC on the day after that day, because Supabase's starts at some time during that day and its page does not say when. Egress from Supabase's turnover to that midnight is counted in the old cycle, so the new cycle misses up to a day at its start, or two if you read the day late. Starting on the day itself would miss up to a day at the old cycle's end instead. Either way about a day is missed at one end of a cycle, and the 80% share and the 1.25 factor cover a day of ordinary use. Read the day in a time zone at or ahead of UTC (Asia, Europe, Africa, Australia); behind UTC, the Usage page's day can be a day early, so use the next day. Set it on the same UTC day as the push. Then whatever day from 1 to 31 you set keeps what the push counted and everything counted since, because no count is kept under a cycle that starts earlier than the day before the push. Set on a later day, it can drop what was counted before you set it: until then the counts start again at 00:00 UTC on the 2nd of each month, as for a cycle day of 1, and a later day than the one in force can start this cycle's counts again:

```sql
update private.capacity set cycle_day = <day>;
```

**The warning: Healthchecks.io,** free, the service the owner chose for backups (decision 68). Every scheduled run pings your check: its plain address when everything is under the share, and its `/fail` address when anything is over, sign-ups are already closed, or the check couldn't be made. Healthchecks emails you when the check goes from up to down, once, not every 15 minutes. It also emails when the pings stop for longer than the grace time, which is what a paused Vercel deployment or a stopped schedule looks like (threats 94 and 96). The ping holds only percentages, such as `db=7 storage=1 egress=3 closed=no`: no address, no account, no count of accounts.

1. Sign in at healthchecks.io (a free Hobbyist account; the same one as for backups, if USE-47 made it). Add a check named `capacity`, with **Period 15 minutes and Grace 2 hours**, and email notifications to your address. Leave other integrations off.
2. Copy its ping address (`https://hc-ping.com/...`). In Vercel, Settings > Environment Variables, add `CAPACITY_PING_URL` with that address, **Sensitive**, Production only. Redeploy.
3. After the next scheduled run, within 15 minutes plus the schedule's window: the check shows "up", and its last ping's body is like `db=7 storage=1 egress=3 closed=no`. A down email when nothing is over means the check failed: look in Vercel's logs for the line `"event":"capacity"`, whose `outcome` says why (`check_failed` or `setting_wrong`).

While `CAPACITY_PING_URL` is blank, the check still runs and still closes sign-ups, but nothing warns you, and the log says `"event":"capacity_ping","outcome":"not_set"` once.

**What the app can't measure, and where you look.**

- **Vercel** (function usage, threat 94): your team's Usage page (Dashboard > Usage). Look at active CPU, provisioned memory, function invocations and fast origin transfer **weekly, and daily once any of them is over half**. Hobby has no usage alerts you can set: Vercel's notifications "Usage increased" and "Usage limit reached" are on by default and can't be turned off entirely; keep their email on in Settings > My Notifications (read 16 December 2026). A paused deployment also stops the capacity pings, so Healthchecks emails you within the 2 hours' grace.
- **Vercel Schedules**: the project's Schedules page shows each run. The pings stop if runs stop.
- **Resend** (sign-in emails): its Usage page shows emails today and this month. Look weekly. The app counts the emails too, and closes new sign-ups for a while when new accounts have used their share (USE-104; see "Opening and closing sign-ups"), but it sends no warning.
- **Supabase's own numbers**: Organization > Usage. Compare the egress estimate with it weekly during the closed test (USE-112). Supabase says it notifies you when an organisation goes over the Free plan quota; that comes too late to act on, which is why the app closes sign-ups first.

### Each account's image allowance

Since USE-166 each account has an **image allowance** for each billing cycle: 300 MB by default, the same number for every account. It counts what the egress estimate above counts, for that account alone: each picture the app sends it (home, search, the item page, export; a small copy in the list counts its real size; a revalidation sends nothing and costs nothing) and each file the worker reads for it (describing, the clean copy, retries, "Analyze this"). Deleting an item, a file or the account's pictures gives nothing back. It starts again with the billing cycle, at 00:00 UTC on the day after the cycle's first day (`cycle_day`, above). One account at its allowance is 7.5% of the free 5 GB with the 1.25 factor, so 11 accounts at theirs close sign-ups and about 14 could use up the free egress (threat 240): for many accounts, the latch and the warning above stay the response.

**At the allowance,** the account's pictures stop showing (a placeholder with a pause sign shows instead, and pictures its devices already hold still show), and new or retried pictures wait to be described. Saving of every kind, notes, links (described as usual), search, corrections, delete, export without pictures and Settings carry on. The person sees when it starts again, in their own time, and Settings shows their own figure ("About 120 MB of 300 MB"). Nobody sees another account's figure.

**To change the number for everyone,** in the SQL Editor (10 to 5000 MB; 5000, the whole free plan, turns it off in practice):

```sql
update private.capacity set account_budget_mb = <MB>;
```

Pictures follow at once. Pictures waiting to be described are checked once a UTC day, so they follow after the next 00:00 UTC.

**To see who is near it,** counts only, no account:

```sql
select count(*) filter (where x.used >= x.budget) as at_allowance,
       count(*) filter (where x.used >= x.budget * 0.8) as at_80_percent
  from (select private.data_budget_used(r.user_id, private.capacity_count_start((now() at time zone 'utc')::date)) as used,
               (select c.account_budget_mb::bigint * 1000000 from private.capacity c) as budget
          from private.request_counts r
         where r.kind = 'image') x;
```

An honest heavy user needs about 225 MB a cycle and a typical one 50 to 100 MB (the architect's numbers, USE-166), so a count above 0 is unusual use. To look at one account, stop it (see "Stopping an account").

### Requests about an account

People write to the contact address about their account: a lost authenticator app, deleting an account they can't sign in to, a new address, a stopped account, or someone else getting in. The privacy policy and the deletion page promise how these are handled, and this section says how: the owner's rule of 9 December 2026 (USE-98, question 26; threats 199 and 272). Copy nothing from these emails anywhere else: never paste a requester's address or words into Linear, GitHub, a chat or an agent session.

**Paste only a plain address.** Before you put an address from an email, or any address someone gave you, into a statement in the SQL Editor or a command on your computer, check that it has only letters a to z, digits, dots, hyphens, underscores and plus signs before a single @, and only letters, digits, dots and hyphens after it. An address with anything else in it, such as an apostrophe or another quote mark, a space, a bracket or a semicolon, can change what the statement or command does. Don't paste it, and don't retype it without the odd character: tell the team that a request came from such an address, without the address. If a statement or a command answers with an error, stop there and tell the team, without the address.

**The check, before you change anything:**

1. **The sender.** Act only on a request sent from the account's own address. From any other address, send email 1 and do nothing else, whatever the request. Email 1 says nothing about whether an account exists (threat 37). The one exception is the end of a move while sign-ups are closed, and only as "A new address" below says.
2. **Look the account up** in the SQL Editor, with the address the request came from:
   ```sql
   select u.id, exists (select 1 from auth.mfa_factors f where f.user_id = u.id and f.status = 'verified') as has_authenticator
     from auth.users u where lower(u.email) = private.plain_address('someone@example.com');
   ```
   For an address that isn't plain, this lookup finds no row, unless the address changes the statement itself, which the rule above is there to prevent.
   - No row: send email 1, in a new email to that address, never with Reply. A forged request's reply address would otherwise learn which addresses have no account (threat 37).
   - Two rows: stop, and tell the team.
   - A lost authenticator app, and `has_authenticator` is false: there is nothing to remove. Send email 5 in a new email to that address, never with Reply, and do nothing else.
3. **The confirming email.** Don't trust the request's "From" line: it can be forged. Write a **new** email to the account's address, not a reply, because a forged request can name another address for replies. Use email 2, with a fresh reference: three random words from your password manager's passphrase generator, for this request only. Send it from the contact address the privacy policy names, never from a personal address; the policy names only that mailbox's host (threat 241).
4. **The answer.** Act only on an answer from that address, within 7 days, that keeps the reference. A forged answer can't know the reference. After a "stop", or both a "yes" and a "stop", do nothing more.
5. **The wait,** for an account with an authenticator app (`has_authenticator` is true). Wait 3 days after the answer before acting, and honour a "stop" that comes before then (threat 272; the owner's decision of 22 December 2026, USE-118). A deletion still happens within the 7 days the policy promises.
6. **Act,** as below for the request, then send email 4.
7. **Keep the emails** no longer than the privacy policy says: 12 months after the last message.

**What to do for each request:**

- **A lost authenticator app.** Run `select private.remove_authenticator('someone@example.com');` with the account's address (step 1 of "If you lose your authenticator app"). Then, by its answer:
  - `removed`: send email 4b. The function sends no notice itself, so email 4b is the notice.
  - `no_authenticator`: the app was turned off since the check. Send email 5.
  - `not_found`: the account was deleted since the check. Send nothing more.
  - `ambiguous` or `not_plain`: stop, and tell the team, without the address, as in step 2.
  - an error: nothing changed. Run it again as that step says.
- **Deleting an account they can't sign in to.** Run `select private.delete_account('someone@example.com');` with the account's address ("Deleting an account"), then send email 4a. It can't be undone: a backup restores a whole project, never one account. If they can still sign in, point them to Settings, "Delete account", which asks for the authenticator app's code too.
- **A new address.** Never change an account's address, on request or otherwise. After steps 1 and 2, send email 3 in a new email to the account's address, never with Reply. It needs no confirming email, because it changes nothing. While sign-ups are closed, make the account for the new address ("Making an account for someone else") only when both hold: the move was asked from the old account's own address, as above, and that account is gone, so the lookup in step 2 with the old address returns no row. Otherwise a request from the new address gets email 1, as in step 1.
- **A stopped account.** You decide, as for any stop ("Stopping an account"). Check the request before running `restart_account`.
- **Someone else got in.** If they can still sign in, they change their email's password, use "Sign out everywhere" in Settings, revoke the capture tokens they don't know, and turn the authenticator app on. If they can't, run `select * from private.stop_account('someone@example.com');` with the account's address after the check, and restart the account ("Stopping an account") when they say their email is safe again.

**The emails.** Send them word for word from the contact address, with the parts in braces filled in. Another deployment uses its own links.

**Email 1. A request from any other address.** Subject: "Your request about a Tuckaway account"

> Hello,
>
> We act on requests about a Tuckaway account only when they come from that account's own email address. Please send your request again from that address.
>
> If you can no longer read that address, we can't change or delete the account: that address is how we know a request comes from whoever holds it.
>
> Tuckaway

**Email 2. The confirming email, sent new to the account's address.** Subject: "Please confirm your request about your Tuckaway account"

> Hello,
>
> We received a request from this address to {delete your Tuckaway account and everything in it | remove the authenticator app from your Tuckaway account}.
>
> If you sent it, reply to this email and keep the reference below in your reply. We'll act within 7 days of your reply.{ Because your account uses an authenticator app, we'll wait 3 days after your reply first.}
>
> If you didn't send it, reply "stop", and nothing will change.
>
> We never ask for a sign-in code. Don't send us one.
>
> Reference: {three random words}
>
> Tuckaway

Of the first braces, keep the request that was made. The sentence in the second braces goes in only when `has_authenticator` is true.

**Email 3. A new address.** Subject: "Changing the address of your Tuckaway account"

> Hello,
>
> We received a request from this address to change the email address of your Tuckaway account. We can't change an account's email address. To use another address:
>
> 1. Sign in with your current address, and download everything you saved: Settings, "Download everything".
> 2. Delete the account: Settings, "Delete account".
> 3. Create an account with the new address: on the sign-in page, "New to Tuckaway? Create an account".
>
> Your items can't be moved into the new account. The download is your own copy of them.
>
> If you didn't send the request, you don't need to do anything. Nothing has changed.
>
> Tuckaway

While sign-ups are closed, step 3 reads: "3. Write to us from the new address, and we'll make the new account."

**Email 4a. Done: deleted.** Subject: "Your Tuckaway account is deleted"

> Hello,
>
> We deleted your Tuckaway account and everything in it, as you asked. Some records are kept for a while after an account is deleted, as the privacy policy says under "How long we keep it": usetuckaway.com/privacy#how-long-we-keep-it
>
> Tuckaway

**Email 4b. Done: authenticator app removed.** Subject: "The authenticator app is removed from your Tuckaway account"

> Hello,
>
> We removed the authenticator app from your Tuckaway account, as you asked, and signed out all your devices. A code from your email is now enough to sign in.
>
> Turn the authenticator app on again in Settings, under Sign-in, and keep a copy of its setup key on a second device or in a password manager. If a capture token was on the lost phone, revoke it in Settings.
>
> If you didn't ask for this, reply at once.
>
> Tuckaway

**Email 5. A lost authenticator app, on an account that has none.** Subject: "About the authenticator app on your Tuckaway account"

> Hello,
>
> We received a request from this address to remove the authenticator app from your Tuckaway account. Your account doesn't use an authenticator app, so there's nothing to remove. A code from your email is all you need to sign in.
>
> To use one, turn the authenticator app on in Settings, under Sign-in.
>
> If you didn't send the request, you don't need to do anything. Nothing has changed.
>
> Tuckaway

### Stopping an account

To stop an abusive account at once, open SQL Editor in the Supabase dashboard and run, with the account's address (a plain address only: see "Requests about an account"):

```sql
select * from private.stop_account('someone@example.com');
```

In one step it bans the account from signing in, ends every session it has, revokes its capture tokens and turns on its "Don't analyze new items", which also stops its items still waiting to be read, so no more AI is spent for it. It answers with how many sessions it ended and tokens it revoked. It completes on its first run. If it fails with `That address is not plain.`, nothing changed: tell the team, without the address. Nothing is deleted. While it is stopped, the database refuses the account at every request and every capture, whatever session or capture token it comes with (USE-265), and nothing can turn "Don't analyze new items" off. Its browser is signed out at its next click. The sign-in page then shows "This account can't sign in. If you think this is a mistake, ask whoever runs this Tuckaway." If the browser comes back only after its sign-in has run out, the page shows it once a new code is entered. A new sign-in gets the same words. A ban lasts 100 years, the sign-in service's own form; it is not "infinity", which the sign-in service cannot read and which would break its account list.

A request about a stopped account, the "ask whoever runs this Tuckaway" of that message, goes through "Requests about an account" before you act on it.

To let the account sign in again, with its address (a plain address only: see "Requests about an account"):

```sql
select private.restart_account('someone@example.com');
```

That lifts the stop. If it fails with `That address is not plain.`, nothing changed: tell the team, without the address. It also ends every session and revokes every capture token the account has, so it starts again with a new code and new tokens. "Don't analyze new items" stays on until its owner turns it off in Settings. Run on an account that isn't stopped, it changes nothing. Both functions can be run only from the SQL Editor (the database owner); no signed-in person and not the app's secret key can call them. To delete the account instead, see "Deleting an account".

### Deleting an account

**From the app (USE-105).** Anyone signed in can delete their own account: Settings, "Delete account" at the end of the page. The page offers "Download everything" first, says what goes and when, emails a new code to the account's address, and deletes the account when that code is entered (with the authenticator app's code too, where the account has one). It is also at `https://<app>/delete-account`; a signed-out visitor signs in first and comes back to it. The code comes in the sign-in email, because Supabase has one template for emailed codes. No secret key is used: the deletion runs in the database with the person's own session. The shared review account (USE-110) is the one account that can't delete itself in the app: its Settings and delete page say so, and the database refuses it. You can still delete it from the SQL Editor as below, which removes its mark too.

**On request by email.** For someone who can no longer sign in, act only on a request sent from the account's own address, and only after the check in "Requests about an account", which confirms it with that address. Then, in SQL Editor, with the account's address (a plain address only: see "Requests about an account"):

```sql
select private.delete_account('someone@example.com');
```

It answers `deleted`, or `not_found` for an unknown address, `ambiguous` for an address more than one account has, and `not_plain` for an address that isn't plain; the last three change nothing. For `not_plain`, tell the team, without the address. Only the database owner can run it. It is the same deletion as the app's, so it is safe while the account's items are being processed or its pictures viewed (threat 92). Deleting in the Supabase dashboard (Authentication > Users) or with the account-administration API still works, but it can meet a worker run, or a picture request or token capture of the same account, in a deadlock (Postgres aborts one side; try again), and it leaves behind the account's Google sign-ins in progress and, where a database does keep the log, such as the local stack, its sign-in log entries, which hold the address. Prefer the function.

**What goes, and when.** The account's items, tokens, settings, usage, sign-in and every other row go at once, in one transaction, and every device is signed out at its next request. On a hosted project set up as "On a hosted Supabase project" asks, such as the live one, Supabase keeps the sign-in log only in its own log store, for 24 hours, and the database holds none of it. Where a database does keep the log (`auth.audit_log_entries`), such as the local stack, the account's entries there go too, with those of a sign-in or refresh on another device that the deletion waited for (USE-237), and a sign-out or an authenticator app's removal sent from another device in the deletion's last milliseconds can still leave its one entry (threat 233). A Google sign-in coming back from Google then fails, and leaves nothing (USE-242). Its stored images stay in storage until the scheduled worker runs remove them (USE-89), 200 per run, once each is 24 hours old; they can't be opened from the moment of deletion, because the account's content key goes with the account. With backups set up (USE-47), the next backup run, within 6 hours, hides the account's copies in the bucket, and B2 deletes them 30 days later: gone from every backup within 35 days. A restore leaves the account out once a backup run has begun after the deletion, unless it takes deletions from an older snapshot to undo a mass deletion (USE-178, threat 142). A sign-up whose code was never entered is removed by the scheduled run by itself, after an hour (USE-106; see "Opening and closing sign-ups"), with its log entries where the database keeps the log. If you restore a backup into a project whose worker schedule is running, restore the items with or before the images, or leave `CRON_SECRET` unset until the restore is finished: otherwise the sweep can take a restored image whose item is not back yet for a deleted account's and remove it once it is 24 hours old (threat 197).

**The public page.** Google Play and the privacy policy link to a page that explains how to delete an account, including by email. Its text is in docs/DESIGN.md, "Delete your account (USE-105)", section 5; publish it at `usetuckaway.com/delete-account` beside the privacy policy and the terms (USE-99).

### Backups (USE-47)

Once you set it up, the app backs itself up on its own Vercel schedule, at 01:20, 07:20, 13:20 and 19:20 UTC, into a private Backblaze B2 bucket (decisions 151 to 157). Each account, each item and each stored image is one object, encrypted on Vercel's server with [age](https://github.com/FiloSottile/age) to a public key whose private half only you hold. A run copies only what changed since the last copy of it, and each account once a day, 20 hours after the run that last finished it, and at the next run after one of its items is deleted. A run that finishes every account that was due then writes a snapshot under `runs/`, which names the exact version and SHA-256 of every object a restore needs. Copies are kept 30 days. Something you or a user delete is hidden in the bucket at the next run, within 6 hours, and the bucket's own lifecycle rule deletes it 30 days later: gone from every backup within 35 days.

**What a backup holds.** For each account: its sign-in row, with every one-time code and link column written empty, so no code or link that worked comes back (decision 157); its identities; its verified authenticator app (the owner's answer to USE-47's question 161, so a restore keeps the second step at sign-in); its rows in `account_keys` (its key, wrapped with the main key), `capture_tokens` (hashes only), `imports`, `item_deletions`, `queue_served`, `usage` and `user_settings`; each item's rows in `items`, `item_content`, `item_embeddings`, `jobs` and `image_cleanups`; and each image's stored file. Content was already sealed with the account's own key before the backup saw it. Not kept: sessions, refresh tokens, the sign-in log, and the counters in the `private` schema (requests, sign-in emails, AI credit, capacity), which start again from zero after a restore.

**What Backblaze sees.** Opaque names (`o/` and 52 letters, the same for the same object, with no account or item id in them), sizes and times. Never content, an address or an account id. The bucket is in the United States (US East); the live data stays where Supabase keeps it.

**What it costs.** Nothing: about 1.2 GB stored at the plan caps against B2's 10 GB free, B2's transactions are free, and a restore downloads well under the free three times what is stored. The B2 account has no payment method, so B2 refuses an upload past the free storage instead of charging (USE-47's question 160): the run then fails and the alert emails you. **If you ever add a card to the B2 account, first set every cap in Caps & Alerts to $0.** Each run counts what it reads from Supabase into the egress estimate (USE-108), and leaves image copies for the next run at 90% of the free egress (threat 143).

#### The keys, and where each one lives

| Key | What it can do | Where it lives |
|---|---|---|
| The age key, from `age-keygen` | Opens every backup | Your password manager (the whole file) and paper (its `AGE-SECRET-KEY-` line), next to the main key's copies. Only its public half, `age1pq1…` or `age1…`, goes on Vercel, as `BACKUP_AGE_RECIPIENT`. Never on any server, in a repository or in Linear |
| The writer key, `tuckaway-backup-writer` | Upload, hide and list in the one bucket. It can't read, download or delete anything, or change a lock or the bucket. The run refuses a key that can do more | Vercel only: `BACKUP_B2_KEY_ID` and `BACKUP_B2_KEY` |
| The restore key, `tuckaway-backup-restore` | List and download in the one bucket. B2 can't pause a key, so it stays valid; it reads only ciphertext | Your password manager and paper, with the age key. Never on Vercel |
| The main key, `CONTENT_KEY` | Opens each account's key, so the restored content, and proves a snapshot is your deployment's own | Its two offline copies ("The content key") and Vercel. Never in the bucket |
| B2's master key | Makes the two keys and sets the lock | Your password manager, or make a new one afterwards, which voids it |
| The role's password, `tuckaway_backup` | Reads the database, read only | Vercel only, inside `BACKUP_DATABASE_URL` |

No bucket, backup or server that holds the backup's own key (the age key's private half) also holds the main key: the age key is only in your offline copies, and Vercel holds the public half.

#### Setting it up

Do it on your own computer, in this order, after USE-47's migration is pushed (see "USE-47" under "Upgrade notes"). From before sign-ups open, the privacy policy says that backups to Backblaze in the United States are being set up (USE-176). Step 6 starts them, and from that deployment on, the deletion screen and the item-delete confirmation mention the backups too. The site's privacy policy, terms and deletion page change to the version that says they are running, exactly as the owner approved it word for word on 21 December 2026 (USE-47, comment 24051b44: its privacy policy "Backups" row ends with the two sentences about Supabase's own copies), on the day health check 41 shows the first backup's success, and not before. If the first backup fails, the site waits until one succeeds. Until then the version that says they are being set up stays: it already names Backblaze, the United States and the 30 and 35 days.

1. **The age key.** Outside any checkout:
   ```sh
   brew install age
   age-keygen -o tuckaway-backup-age-key.txt
   ```
   It prints `Public key: age1…`; `age-keygen -y tuckaway-backup-age-key.txt` prints it again, and `age-keygen -y tuckaway-backup-age-key.txt | pbcopy` copies it, ready for step 6. Today's age makes a post-quantum key, whose public half starts `age1pq1` and is about 1,960 characters long; an older age makes a classic key, whose public half is 62 characters. The backup takes either kind. Copy the whole file into your password manager, and check that copy against the file. On paper, next to the main key's copies, write down only the file's last line, the one that starts `AGE-SECRET-KEY-`: it is the whole private key, and `age-keygen -y` works out the public half from it. Check the paper copy with the line below: type the line from the paper when the shell waits (nothing shows) and press Return. It must print the same public key as the file: compare its first and last ten characters. A typing mistake makes it print an error instead, such as `invalid checksum`.
   ```sh
   read -rs L; printf '%s\n' "$L" | age-keygen -y; unset L
   ```
   Then delete the file. If you want a passphrase on it, `age -p -o tuckaway-backup-age-key.txt.age tuckaway-backup-age-key.txt` makes a copy that the restore tool asks the passphrase for.
2. **The bucket.** Already made for the project's own deployment on 18 December 2026, in US East. For another deployment: Buckets > Create a Bucket, Files in Bucket **Private**, Default Encryption **Enable** (SSE-B2), Object Lock **Enable** (it can only be turned on when the bucket is made, and never off). Then Lifecycle Settings > "Use custom lifecycle rules": prefix `o/` with days till hide blank and days till delete `30`, and prefix `runs/` with days till hide `30` and days till delete `1`. Leave Snapshots and Cloud Replication off. The steps below write the bucket's name as `<your-backup-bucket>`: put your own bucket's name in its place. B2's Buckets page lists it, and once step 6 is done it is also the `BACKUP_B2_BUCKET` setting on Vercel.
3. **The lock and the two keys,** with B2's command-line tool and the master key. In the B2 web console, Application Keys > Generate New Master Application Key, and copy its id and key: they are shown once, and the previous master key stops working. Then:
   ```sh
   brew install b2-tools
   b2 account authorize    # paste the master key's id and key when asked
   b2 bucket update --default-retention-mode governance --default-retention-period "30 days" <your-backup-bucket>
   b2 key create --bucket <your-backup-bucket> tuckaway-backup-writer listFiles,writeFiles
   b2 key create --bucket <your-backup-bucket> tuckaway-backup-restore listBuckets,listFiles,readFiles
   b2 key list --long
   ```
   The retention period is written `"30 days"`, with the space and the quotes: the tool takes a number and `days` or `years`, and refuses `30d`. Don't set the lock in the web console: it offers only compliance, which nobody can undo, and governance is the owner's answer to USE-47's question 158. Each `key create` prints the new key's id and key once: copy them as they appear. `key list --long` must show the writer with exactly `listFiles, writeFiles` and the restore key with exactly `listBuckets, listFiles, readFiles`, each restricted to the one bucket and with no name prefix. Do health checks 38 and 39 now, while the master key is authorized, then `b2 account clear`.
4. **The database role.** First Database > Settings > SSL Configuration > Download certificate, and keep the file: its whole text, from `-----BEGIN CERTIFICATE-----` to the end, is `BACKUP_DATABASE_CA`, so the run checks it is talking to your project. Then in the Supabase dashboard press Connect, and copy the **Session pooler** address (port 5432), not the transaction pooler (port 6543). Make a password with `openssl rand -hex 32`, and set it with psql, not in SQL Editor ("Replacing a backup key", "The role's password", step 2, says why). Connect as `postgres`: `psql "postgresql://postgres.<project ref>@<pooler host>:5432/postgres?sslmode=verify-full&sslrootcert=<certificate file>"` asks for the database password. Then run `\password tuckaway_backup`, paste the password at both prompts, and run `alter role tuckaway_backup login;`. The backup's address is the same Session pooler address. Its user reads `postgres.<project ref>`. Replace all of it, so that the user is exactly `tuckaway_backup.<project ref>`, and put the password in it: `postgresql://tuckaway_backup.<project ref>:<the password>@<pooler host>:5432/postgres`. Don't keep the `postgres.` in front: the pooler reads `postgres.tuckaway_backup.<project ref>` as a role named `postgres.tuckaway_backup`, which doesn't exist. A run refuses any other user before it reaches the database, and answers `config_error` with `"setting":"database_url"`.
5. **The alert.** At healthchecks.io, in the same account as the `capacity` check, add a check named `backup` with **Period 1 day and Grace 8 hours**, and email notifications to your address. Its ping address is `BACKUP_HEALTHCHECK_URL`. A run that answers `ok`, which means it wrote a snapshot, pings it; a run that failed pings its `/fail` address; any other run pings nothing. Once a UTC day, while the sign-in service's version isn't the one the team last read or can't be read, the first run that answers `ok` pings `/fail` just before ("The sign-in service's version", under "What a run reports"). Each account is copied once a day, so at least one run a day answers `ok`, and a day without a ping means backups have stopped. In the version that says backups are running, the privacy policy gives Healthchecks.io's "Why" as "Warns us before a free plan runs out, or if a backup fails" (approved word for word on 20 December 2026, question 159).
6. **The settings on Vercel,** for Production only, Sensitive where the table in "Settings on Vercel" says: `BACKUP_DATABASE_URL`, `BACKUP_DATABASE_CA`, `BACKUP_B2_KEY_ID`, `BACKUP_B2_KEY` and `BACKUP_B2_BUCKET` (the writer key and `<your-backup-bucket>`), `BACKUP_AGE_RECIPIENT` (step 1's public key, `age1pq1…` or `age1…`) and `BACKUP_HEALTHCHECK_URL`. Redeploy.
7. **Health checks 38 to 42.**

#### What a run reports

Each run writes one line to Vercel's logs, with counts and fixed codes only, such as `{"source":"worker","event":"backup_run","outcome":"ok","triggers":"ok","signInVersion":"ok","accounts":2,"departed":0,"left":0,"uploaded":5,"hidden":0,"strays":0,"repaired":0,"snapshot":true,"ms":3120}`. The route answers the same counts. The outcomes:

| Outcome | Meaning | Ping |
|---|---|---|
| `ok` | Every due account copied, and a snapshot written | The check's address, once a day after `/fail` while `signInVersion` isn't `ok` (below) |
| `already_done` | Nothing due: each account was copied in the last 20 hours | None |
| `partial` | Time, or the 90% egress stop, left accounts or images for the next run | None |
| `not_configured` | No backup setting is set | None |
| `config_error` | A setting is missing or not in its form. `setting` names it by a fixed code: `database_url`, `database_ca`, `store_key_id`, `store_key`, `store_bucket`, `age_recipient`, `healthcheck_url`, `content_key` (the main key, which proves each snapshot), `fake_store` or `supabase`. With `database_url`, nothing reached the database. Check the address's user first: it is exactly `tuckaway_backup.<project ref>`, with no `postgres.` in front ("Setting it up", step 4). Then check that the address is whole, with its password. With `age_recipient`, the answer's `expects` says what the setting takes | `/fail` |
| `db_error` | Reading the database failed. `"errorCode":"auth"` means the database or the pooler refused the login: a wrong password, a role with no password yet, or a user or project ref it doesn't know. Check the address's password and project ref, and that "Setting it up", step 4 was done in this project. Supabase's pooler log shows the pooler's own reason, for the app `tuckaway-backup`. `"errorCode":"unknown_table"` means a public table the backup doesn't know: the code must list it before backups can run. `"errorCode":"bookkeeping"` comes after the run has logged in and read the list of accounts: reading or writing the run's own records failed, which hold what is stored for each account, when each was last finished, and how much the backup has read, toward the free egress. The run keeps those through the app's own connection to Supabase, with the project's URL and secret key, not through the backup role (`books` in `src/lib/worker/backup/run.ts`). Check Supabase's status; the next run tries again. `"errorCode":"db"` is any other failure, such as a certificate that isn't the project's or a database that can't be reached: check `BACKUP_DATABASE_CA` and Supabase's status. `db` also follows refused logins: after 5 failed look-ups of a role within about 5 minutes (a role with no password, set to `nologin`, or a user it doesn't know), Supabase's pooler refuses every new login that needs a look-up, to the whole project, for 30 seconds, and after 10 refused passwords from one address within about 150 seconds, it refuses that address for 2 minutes. So a run straight after runs that answered `auth` can answer `db`. Fix what `auth` pointed to, wait 2 minutes, then run it once: each refused try counts again. | `/fail` |
| `storage_error` | Reading a stored image failed | `/fail` |
| `store_error` | B2 refused or failed. `cap_or_denied` is a refused upload: past the free storage, or a key without the right capability; `key_scope` is a writer key that can do more than it should or isn't limited to the bucket | `/fail` |
| `timeout` | The run stopped itself 270 seconds after the request, before Vercel's limit; the next run goes on from there | `/fail` |
| `snapshot_too_large` | The snapshot would be larger than the restore tool takes (64 MiB stored, 256 MiB unzipped), so none was stored. Backups have outgrown this design: tell whoever maintains the code | `/fail` |
| `tampered` | Someone else changed the bucket: a copy the app recorded was hidden, missing or replaced, which the run uploaded again, or something under `runs/` was uploaded or hidden that no run makes, which a restore refuses. Replace the writer key now (threat 247) | `/fail` |

**The trigger check.** Every run that gets past the account list also checks the app's own triggers on the sign-in service's and storage's tables. These are protections that sit on Supabase's tables, where an upgrade of Supabase could remove them. The line and the route's answer report them in `"triggers"`, straight after the backup's `"outcome"`:

- `ok`: every trigger is there, on, and as in the repository.
- `missing:` and `changed:`, each followed by names, for example `"missing:one_authenticator;changed:google_identity_allowed"`. `missing` is a trigger that isn't there; `changed` is one turned off or no longer as in the repository.
- `unreadable`: the run couldn't read them.

The field never changes `"outcome"`: the backup goes on, and its result is its own. Any value but `ok` pings `/fail`. The ping's body, which Healthchecks' email shows, has three lines: `outcome=`, the backup's own result, then `triggers=`, the check's, then `signInVersion=` ("The sign-in service's version", below). So:

- `outcome=ok` with `triggers=missing:…` means the backup worked and a protection is missing.
- `outcome=store_error` with `triggers=ok` means the backup failed and the triggers are fine.

A run that stops before the check (`not_configured`, `config_error`, or `db_error` reading the account list) has no `triggers` and no `signInVersion`.

**If `triggers` isn't `ok`**, report it the same day, with the names, privately as SECURITY.md says: the repository's Security tab, "Report a vulnerability". Don't put it in a public issue, because the names say which protection is down. Don't drop or create anything unless you're asked to. The table below says what each trigger protects, and what to do meanwhile. If you pushed a migration less than an hour before the run, run the backup once more after the deploy (health check 41's command). If its answer has `"triggers":"ok"`, it was that gap. If every trigger shows as `changed` at once, Supabase has probably upgraded Postgres; report it the same way.

**While the backup check is down for a trigger**, Healthchecks sends no email for a backup that fails in that time. Read the backup's own result in Vercel's log after each run, until the trigger is fixed: the line starts with `{"source":"worker","event":"backup_run","outcome":`. The check's page in Healthchecks also lists each ping with its two lines. Once the trigger is back, the check comes up at the next run that writes a snapshot, within a day.

| Trigger | What is open while it's missing | Meanwhile |
|---|---|---|
| `refuse_account_password` | A password or phone number written to an account directly | Nothing: the hook and the length rule still close the gap (threat 90) |
| `sign_up_claim` | The cap on accounts, checked at a new account's first sign-in | Close sign-ups at once ("Closing at once, with no redeploy") |
| `count_sign_in_email` | New accounts' share of the day's sign-in emails | Close sign-ups at once, as above |
| `refresh_takes_account_first` | A session renewed at the moment its account is deleted can deadlock with the deletion, and the deletion may then fail and need running again | Nothing to turn off; report it. If you removed it after "Check that sessions still renew" (USE-237's note), it shows as missing until the team's fix, and telling the team was the report |
| `second_step_in_time` | The authenticator code must follow the email code within 15 minutes | Nothing to turn off; report it |
| `one_authenticator` | One authenticator app per account | Nothing to turn off; report it |
| `removal_needs_code` | Removing an authenticator app needs a code from the last 5 minutes | Nothing to turn off; report it |
| `removal_takes_account_first` | Removing an authenticator app at the moment its account is deleted can deadlock with the deletion, and the deletion may then fail and need running again | Nothing to turn off; report it |
| `review_account_no_factor` | The review account can't have an authenticator app | Nothing to turn off; report it |
| `confirm_takes_account_first` | Confirming an authenticator app's code at the moment its account is deleted can deadlock with the deletion, and the deletion may then fail and need running again | Nothing to turn off; report it |
| `google_identity_allowed` | A Google identity only for an address Google vouches for, on its own account | Turn Google sign-in off ("To turn it off again") |
| `flow_state_account_exists` | A Google sign-in coming back from Google as its account is deleted can keep Google's tokens for the account and, where a database does keep the log, such as the local stack, one sign-in log entry with the address | Nothing to turn off; report it |
| `account_details_bounded` | The details an account can keep about itself in the sign-in service, at most 16 KB. The app doesn't use them | Nothing to turn off; report it. Until it's fixed, look at the database's size in Supabase's dashboard each day |
| `a_write_pace` | Adding an authenticator app counts toward the pace of the account's writes | Nothing to turn off; report it |
| `items_file_limit` | Each account's 25 MB of file space, its number of files and the details sent with one, for files a signed-in person uploads straight to storage with their own session, without the app; and the refusal of upload links and resumable uploads, whose unfinished parts no limit counts. So one account could fill the project's storage, and uploads would then fail for everyone | Nothing to turn off; report it. Until it's fixed, look at the project's storage use and the database's size in Supabase's dashboard each day |
| `items_no_multipart` | The second lock on multipart uploads into the items bucket, through storage's S3 protocol. `items_file_limit` still refuses them by the name storage gives each step; this one holds if storage renames them, and stops the parts from being stored before any limit counts them | Nothing to turn off; report it |

**The sign-in service's version.** Several protections rest on the order in which Supabase's sign-in service does its steps, and the team reads that order in the service's source for one release at a time. The last release the team read is `v2.200.0`, read on 23 December 2026. Supabase can move the live service to another release without notice, so every run that gets past the account list also asks the service for its version, at `/auth/v1/health` with the publishable key, and reports it in `"signInVersion"`, straight after `"triggers"`:

- `ok`: the live service runs `v2.200.0`.
- `moved:` with the two versions, the one the team read first, for example `"moved:v2.200.0->v2.201.0"`: the live service runs another release, newer or older, that the team hasn't read.
- `unreadable`: the run got no usable answer within 5 seconds: no answer, a status other than 200, a redirect, or an answer longer than 4 KiB.
- `not_a_version`: the service answered, but not with a plain version such as `v2.200.0`.

Nothing else from the service's answer reaches the line, the route's answer or the ping. Like `"triggers"`, the field never changes `"outcome"`. A value other than `ok` is told once a UTC day, by the day's first run that writes a snapshot: that run pings `/fail` and then, once Healthchecks has answered, the check's own address. So Healthchecks sends a DOWN email and, within a minute, an UP email, and the check is up again. Both emails' bodies start with `outcome=ok` and end with `signInVersion=…`: that pair is this alarm, not a failed backup. A backup that fails later the same day still sends its own DOWN email, as on any other day. A move after the day's first snapshot is told by the next day's.

**If `signInVersion` isn't `ok`**, tell the team the same day, naming both versions, privately as SECURITY.md says: the repository's Security tab, "Report a vulnerability". Don't put it in a public issue: a version number is public, but the team's read of the new release could find a protection affected. Until the team has read it, the pair comes again at each UTC day's first snapshot; once it has, the code and this README name the new version. A single `unreadable` or `not_a_version`, such as during a short outage of the sign-in service, can be left; the same value on two days running needs the team, reported the same way.

**If a DOWN email with `outcome=ok` and a `signInVersion=` line gets no UP email within a few minutes**, the success ping after it didn't reach Healthchecks, even when tried a second time. The check then stays down until the next run that writes a snapshot, at most a day, and Healthchecks sends no email for a backup that fails in that time. Until then, read the `backup_run` line in Vercel's log after each run, as for a trigger.

**Optional:** in Healthchecks, give the `backup` check a description such as "A DOWN email whose first line is outcome=ok and whose last is signInVersion=… is the sign-in version alarm; an UP email follows within a minute." Healthchecks puts the description in every email about the check. Leave the check's filtering rules off, as they are.

#### Restoring from a backup

A restore loads a snapshot into a new, empty Supabase project, from your own computer, with `pnpm backup:restore`. It needs four things, none of which is on any server that holds the backups:

1. **The backup's own key: the age key file,** given as `--age-key <file>`. Save the whole file from your password manager, or make one from the paper copy: the tool, and `age -d -i` when restoring by hand, read either as it is. It stays on your computer. To make it from the paper copy, run the line below in a folder outside any checkout, type the paper copy's `AGE-SECRET-KEY-` line when the shell waits (nothing shows), and press Return:
   ```sh
   read -rs L; (set -C; umask 077; printf '%s\n' "$L" > tuckaway-backup-age-key.txt); unset L
   ```
   It puts the line in a new file that only your account on this computer can read, and never in a file that is already there. Check the file before you restore, as in "Setting it up", step 1: `age-keygen -y tuckaway-backup-age-key.txt` must print the backup's public key, which starts `age1`. A typing mistake makes it print an error and no key instead, such as `invalid checksum`: delete the file and run the line again. Once the restore is done, delete the file.
2. **The main key, from one of your two offline copies:** a file holding its `CONTENT_KEY=` and `CONTENT_KEY_CHECK=` lines, given as `--main-key <file>`. Make the file from your copy, in a folder outside any checkout, and delete it once the restore is done. It also proves the snapshot is your deployment's own: the tool uses a snapshot only if its proof checks with the main key it names, and refuses one made with a key you didn't give (`needs_main_key`, naming its id). A snapshot from within 30 days of a main-key replacement can hold keys wrapped with the old main key: give both files, `--main-key <old> --main-key <new>`. If you replaced the main key because you think the old one leaked, give the new one alone and restore a snapshot made after the switch: whoever held the old key and the writer key could have made the older ones. After the restore, the new deployment's Vercel settings need every main key the tool used, or the content can't be read: one key as `CONTENT_KEY` and `CONTENT_KEY_CHECK`, or, with two, the old one there and the new one as `CONTENT_KEY_NEXT` and `CONTENT_KEY_NEXT_CHECK`, and then finish "Replacing the main key" from its step 3. **Losing both offline copies of the main key loses every item for good, backups included: a backup holds each account's key only wrapped with the main key. Nobody can recover it.**
3. **The new project's secret key,** as `SUPABASE_SECRET_KEY`, set in the shell for this one command: the tool uploads the images with it (rule 2's restore exception). It is the new project's secret key on Vercel too, as in step A7.
4. **The new project's database password.** The tool asks for it itself, without showing it, once it has checked everything else it was given and before it reads a key or the backup. `--db` takes the new project's Session pooler address without the password, and the tool refuses an address that holds one: other programs on your computer can read a command's arguments while it runs. Only the restore drill's stack on your own computer is given its address with its password, which is the same on every local stack.

The bucket's restore key goes to the same command, as `BACKUP_B2_KEY_ID`, `BACKUP_B2_KEY` and `BACKUP_B2_BUCKET`. Step 3 below writes the bucket's name as `<your-backup-bucket>`: put your own in its place, from B2's Buckets page or the `BACKUP_B2_BUCKET` setting on Vercel. Close that terminal when the restore is done.

1. **Make the new project** as in "A. The Supabase project", and push every migration from a checkout of the deployed commit: the target must be at the snapshot's migration, or the tool refuses with `migration_mismatch`, naming both. Leave `CRON_SECRET` off its Vercel project until the restore is finished, so no scheduled run sweeps an image whose item is not back yet (threat 197).
2. **Choose the snapshot.** Run the line below, and paste the restore key's id and then the restore key when the shell waits.
   ```sh
   read -rs I; read -rs B; BACKUP_B2_KEY_ID="$I" BACKUP_B2_KEY="$B" BACKUP_B2_BUCKET=<your-backup-bucket> pnpm backup:restore --list; unset I B
   ```
   It lists the snapshots, oldest first, with every version of each, and changes nothing. It can't tell yours from one someone else uploaded: the restore checks each snapshot's proof with your main key and uses only one that passes. Without `--at <stamp>` the tool takes the newest snapshot. Whichever snapshot you restore, the tool takes deletions from the newest: an account or item the newest no longer holds is left out, even if the snapshot you restore has it (decision 196). If no version of the newest passes, it stops with `newer_snapshots_failed`, loading nothing, and names each newer snapshot with its reason and the newest that passed. `needs_main_key` or `not_decryptable` means you didn't give a key it needs: add that key file and run it again (after an age key replacement, the age key file holds both keys, one per line). `proof_fails`, `malformed` or `too_large` means someone else uploaded it (if every snapshot fails with `proof_fails`, first check that you gave this deployment's main key): run it again with the flags it names, `--at <stamp> --deletions-from <stamp>`, or, if you gave `--at`, `--deletions-from <stamp>`, and replace the writer key (threat 247).
3. **Restore.** Run the line below twice: first with `--check` added after the `--api` address, then as it is. Paste each value when the shell waits, in this order: the restore key's id, the restore key and the new project's secret key. Then the tool asks for the new project's database password: paste it there. `read -rs` and the tool's question keep them off the screen and out of your shell's history, and the line gives each to the tool in its environment or at its question, never in its arguments. Each run asks for all four again, because the shell keeps none of them after the line.
   ```sh
   read -rs I; read -rs B; read -rs K; BACKUP_B2_KEY_ID="$I" BACKUP_B2_KEY="$B" BACKUP_B2_BUCKET=<your-backup-bucket> SUPABASE_SECRET_KEY="$K" pnpm backup:restore --age-key <age key file> --main-key <main key file> \
     --db 'postgresql://postgres.<new project ref>@<pooler host>:5432/postgres' --db-ca <new project certificate file> --api https://<new project ref>.supabase.co; unset I B K
   ```
   It checks each snapshot's proof, the target (no accounts, no items, the same migration), every object's SHA-256, and then **the main-key check**: the key file's check value must open with its key, and every restored account key must open with a main key given. Any failure stops there with `main_key_check_failed`, having loaded nothing. Then it checks the sign-in rows, identities and authenticator factors as the database would: one that no run of yours would write, such as a sign-in row whose `role` isn't `authenticated`, stops it with `snapshot_rejected`, having loaded nothing; choose an older snapshot with `--at`, replace the writer key, and tell whoever maintains the code. Then it loads the rows in one transaction, checks every reference between them before it commits, revokes every capture token, puts running jobs back in the queue, uploads the images, and prints counts. When the snapshot you restore is older than the newest, it leaves out every account and item the newest no longer holds, without fetching them, gives each item it leaves out a tombstone, dated with the newest snapshot's time rather than the deletion's, so its saves can't bring it back, and prints `Deletions taken from snapshot <stamp>.` with the counts it left out. `--check` runs every check, the target's included, prints what it would load and leave out, and loads nothing, so the new project is still empty. It doesn't download the images, and it exits 0, or 2 if an object is missing or bad. If a version of the snapshot's name, or of the newest's, failed its proof, it says so: replace the writer key. `Result: complete.` exits 0. `Result: incomplete.` exits 2 and lists every missing or bad object by its opaque name, never as complete. Anything else exits 1, with nothing loaded unless it says so. It prints no address, password, account, key or content.
4. **Set the new deployment's Vercel settings,** the main key's two lines included. The new project's backup role can't log in yet, because the migration makes it without a password: give it one as in "Setting it up", step 4, and set `BACKUP_DATABASE_URL` and `BACKUP_DATABASE_CA` to the new project's address and certificate. Until then every backup run ends `db_error` and pings `/fail`, with `"errorCode":"auth"` while the role has no password. Set `CRON_SECRET` last, and redeploy.
5. **Post a notice on the website** giving the time from which deletions may have come back, so that anyone who deleted something after it can delete it again. That time is 5 minutes before the stamp of the snapshot deletions were taken from: the one `Deletions taken from snapshot` names, or the one you restored when it printed none, since a run can take up to 5 minutes and a deletion made during it can come back. The privacy policy doesn't promise this notice, and its words aren't set in advance: the owner approves them when one is needed (the owner's decision of 22 December 2026, USE-178's question 2).

After a restore every device signs in again, since no session is kept, and every capture token is revoked: make new ones in Settings. Small copies of pictures aren't backed up (USE-115), so each picture shows the placeholder in the list and in search until its item page is opened once, which makes its small copy again. Items deleted before the snapshot stay deleted, and their saves can't come back (threat 115). So does anything deleted before the newest snapshot's run began, unless `--deletions-from` names an older snapshot (decision 196). What was saved after the snapshot is lost, and what was deleted after the newest snapshot's run began comes back (threat 142). Items being described at the snapshot's moment are described again, which sends them to the AI provider again (threat 27).

**Undoing a mass deletion.** If a fault or an attack deleted many items or accounts, restore the last snapshot from before the deletion with `--at <stamp> --deletions-from <stamp>`, both naming that snapshot, after the same command with `--check`. Everything deleted after that snapshot comes back, including what people deleted on purpose, and everything saved after it is lost; the privacy policy says so. To keep the deletions a later snapshot holds, from before the fault, name that one with `--deletions-from` instead: it must be no older than the snapshot you restore.

#### Restoring by hand

If the tool can't run, the same steps work with B2's tool, age and psql. With the restore key authorized (`b2 account authorize`), and your bucket's name in place of `<your-backup-bucket>` (B2's Buckets page lists it, and it is the `BACKUP_B2_BUCKET` setting on Vercel):

1. `b2 ls --long --versions b2://<your-backup-bucket>/runs/` lists the snapshots, with each version's file id first. Choose a snapshot whose name has a single version, uploaded within minutes of its stamp. `b2 file download b2id://<file id> snapshot.age`, then `age -d -i <age key file> snapshot.age | gunzip | tail -n +3 > snapshot.json`: the first two lines are the format and the proof, which only the tool checks. With a classic key, age 1.4.0 also prints `age: warning: the encrypted file could be decrypted by a future quantum computer, see https://age-encryption.org/pq-warning`, which doesn't stop the decryption and needs nothing from you; with a post-quantum key it prints no warning. `snapshot.json` lists each account's objects, each with its `name`, `versionId`, `sha256` and, for an item or a file, its `item`.
2. For each object: `b2 file download b2id://<versionId> <name>.age`, and check `shasum -a 256 <name>.age` against its `sha256`. An account or item object opens with `age -d -i <age key file> <name>.age | gunzip > <name>.sql`; a file object with `age -d -i <age key file> <name>.age > <name>.bin`, and it stays sealed. With a classic key, age 1.4.0 prints step 1's warning for every object too: it doesn't stop the decryption, and nothing needs doing.
3. Leave out every item whose id is in its account's `item_deletions` rows. For a snapshot older than the newest, also decrypt the newest snapshot as in step 1, and leave out every account it doesn't list and every item it doesn't list under the same account; give each item left out that way a tombstone with the newest snapshot's `createdAt`, by adding `-c "insert into public.item_deletions (item_id, user_id, deleted_at) values ('<item id>', '<account id>', '<createdAt>'), …"` at the end of the command below. Load the rest in one transaction, account objects first, through the new project's Session pooler and with its certificate, as the tool does: `psql "postgresql://postgres.<new project ref>@<pooler host>:5432/postgres?sslmode=verify-full&sslrootcert=<new project certificate file>" --single-transaction -v ON_ERROR_STOP=1 -c 'set session_replication_role = replica' -f <account>.sql -f <item>.sql …`, which asks for the database password. Paste it there: the address holds none, so it is neither in psql's arguments nor in your shell's history. Each file is COPY blocks for psql. If `snapshot.json`'s `migration` is `20261223000000` or later, end the command with `-c 'update public.items set small_file_path = null'`, as the tool does: no backup holds a picture's small copy (USE-115), so no item may name one.
4. Then, in SQL Editor, as the tool does:
   ```sql
   update public.capture_tokens set revoked_at = now() where revoked_at is null;
   update public.jobs set status = 'queued', attempts = greatest(attempts - 1, 0), run_after = now(), locked_at = null, lock_token = null where status = 'running';
   update public.image_cleanups set status = 'queued', attempts = greatest(attempts - 1, 0), run_after = now(), locked_at = null, lock_token = null where status = 'running';
   ```
5. After the rows, upload each file object to the `items` bucket at the path its item's `file_path` names (`<account id>/<item id>.jpg`, `.png` or `.webp`). Write a file `uploads.txt` with one line per file object: its file's name, a space, and the path its item's `file_path` names. Then run the line below, paste the new project's secret key when the shell waits, and press Enter. Each upload prints its answer.
   ```sh
   read -rs K; while read -r f p || [ -n "$f" ]; do printf '%s: ' "$f"; printf 'apikey: %s\n' "$K" | curl -sS -X POST "https://<new project ref>.supabase.co/storage/v1/object/items/$p" -H @- -H "content-type: application/octet-stream" --data-binary @"$f"; echo; done < uploads.txt; unset K
   ```

This checks neither the snapshot's proof nor the sign-in rows, and skips the main-key check. After step 3, in SQL Editor, `select count(*) from auth.users where role is distinct from 'authenticated' or aud is distinct from 'authenticated' or coalesce(encrypted_password, '') <> '';` must answer 0; if it doesn't, the snapshot isn't one your deployment made: delete the new project and start again from an older snapshot. Before relying on it, start the app with the main key and open a few items.

#### The restore drill

A developer or QA runs this on made-up data before a change to the backup is merged, in a private local stack and with a made-up main key, never the live one. Nothing touches B2: a folder stands in for the bucket.

1. A private local stack with its own `project_id` and ports, started with `pnpm db:start`, and `pnpm db:reset`.
2. `.env.local`: `pnpm content-key:new --made-up --out .env.local` sets the local stack's main key. Add the stack's URL and publishable key, `SUPABASE_SECRET_KEY` (the stack's service role key), `AI_DESCRIBE_PROVIDER=fake`, `AI_EMBED_PROVIDER=fake` and a made-up `CRON_SECRET`, never the live one. Then `BACKUP_AGE_RECIPIENT` from `age-keygen -o <a folder outside the repository>/drill-age-key.txt`, `BACKUP_FAKE_STORE_DIR` set to an empty folder outside the repository, given as an absolute path, and `BACKUP_DATABASE_URL=postgresql://tuckaway_backup:<a made-up password>@127.0.0.1:<the stack's database port>/postgres`, after `alter role tuckaway_backup login password '<the made-up password>';` in the stack's database.
3. `pnpm dev`. Sign in with a made-up `example.com` address, save a few notes and a picture, let them be described, delete one, make a capture token, and note what the items, the picture, a word search and a search by meaning show. In a private window, sign in with a second made-up address and save a note.
4. Back up: `curl -s -X POST -H "authorization: Bearer <the CRON_SECRET>" http://localhost:3000/api/backup/run` answers `"outcome":"ok"`. It also answers `"signInVersion":"moved:v2.200.0->v2.199.0"`: the local stack runs v2.199.0 of the sign-in service, an older release than the live one, so that is expected here.
5. Delete another of the first account's notes, and delete the second account (Settings, "Delete account"; the code is in the local mail viewer). After a minute, back up again: the run answers `"outcome":"ok"` with `"departed":1` and `"accounts":1`, and `pnpm backup:restore --list --from-dir <the folder>` shows a second snapshot.
6. Empty the project with `pnpm db:reset`; the folder is outside the database and stays.
7. Restore with a wrong main key first: a second file from `pnpm content-key:new --made-up --out <outside the repository>`. It must stop with `snapshot_unverified`, the snapshot's reason `proof_fails`, exit 1 and load nothing. Then with `.env.local` itself as the main key, the first snapshot, and `--check`:
   ```sh
   SUPABASE_SECRET_KEY=<the stack's service role key> pnpm backup:restore --from-dir <the folder> \
     --age-key <drill-age-key.txt> --main-key .env.local \
     --db postgresql://postgres:postgres@127.0.0.1:<database port>/postgres --api http://127.0.0.1:<API port> \
     --at <the first snapshot> --check
   ```
   It prints `Deletions taken from snapshot <the second>.` and 1 account and 1 item left out as deleted after the snapshot, and loads nothing. With `--deletions-from <the first snapshot>` added, the check leaves out none. Then the same command without `--check`: it prints `Main-key check passed. Row checks passed.` and `Result: complete.`.
8. Sign in again. The items, the picture, word search and search by meaning show what they showed before, and the content reads. Both deleted notes stay gone: saving either again under its id gets `409`. The old capture token gets `401`. In SQL, `select count(*) from auth.users` answers 1: the second account stays deleted.
9. `pnpm exec supabase stop --no-backup`, and delete the folder, the drill's age key and the second key file. Then `docker network rm supabase_network_<project_id>`.

The developer ran this for USE-47 on 19 December 2026, and with the second account and second backup for USE-178 on 22 December 2026; each PR records what it showed. `BACKUP_FAKE_STORE_DIR` works only under `pnpm dev`, never in a build or on Vercel.

#### Replacing a backup key

- **The writer key:** make a new one with step 3's `b2 key create … tuckaway-backup-writer …` (any new name works), put it on Vercel, redeploy, wait for a run that answers `ok`, then delete the old key under Application Keys. Do it once a year, and at once if you think it leaked (threat 247): keys can't be changed, only replaced.
- **The restore key:** the same, kept offline.
- **The age key:** make a new one, set `BACKUP_AGE_RECIPIENT` to its public half, and redeploy. Object names depend on the key, so the next runs upload everything again under new names and hide the old ones, which go 30 days later. Keep the old age key until the last snapshot made with it has aged out, about 31 days.
- **The role's password.** These steps shut the old password out of every way in, direct or through Supabase's pooler, and end the sessions it already opened. They don't wait for the pooler to notice the change, since until it does it can still let the old password in (USE-218). Unless you think it leaked, do it away from the backup times, not in the 5 minutes after 01:20, 07:20, 13:20 or 19:20 UTC: a run whose session is ended fails.
  1. Make a new password with `openssl rand -hex 32`.
  2. Set it with psql, not in SQL Editor. SQL Editor keeps its history, and the database keeps the text of an `alter role` in its statement statistics, and in its log if the statement fails. psql's `\password` sends only a hash of the password. Connect as `postgres` through the Session pooler, with the certificate of "Setting it up", step 4: `psql "postgresql://postgres.<project ref>@<pooler host>:5432/postgres?sslmode=verify-full&sslrootcert=<certificate file>"`, which asks for the database password. Then run `\password tuckaway_backup`, and paste the new password at both prompts. From then on the database refuses the old password for every new session. Don't set `nologin` or remove the password instead: the pooler then keeps letting the old one in until step 3, and each refused try afterwards counts toward a block on every new login to the whole project that needs a look-up (`db_error` under "What a run reports").
  3. In the same psql session, run `select pg_terminate_backend(pid) from pg_stat_activity where usename = 'tuckaway_backup';`. A new password doesn't end a session that is already open, and the pooler keeps its own sessions with the database open and hands them to later logins. This ends them all, direct and pooled, with their locks and temporary tables. Every new session then has to log in to the database, which refuses the old password.
  4. **Check that the old password reads nothing,** before you redeploy: the running deployment is the only place that still has it. Run a backup on it: in the Vercel project's Schedules tab, press "Run now" on `backup`, so no secret is typed. Then, within the hour (Vercel keeps its logs 1 hour), find the run's `backup_run` line in Vercel's Logs and read its outcome:
     - `db_error` with `"errorCode":"auth"`: the old password was refused. The run pings `/fail`, so Healthchecks emails you and shows the check down until a run answers `ok`.
     - `ok`, `partial`, `already_done`, `tampered`, `snapshot_too_large`, `storage_error` or `store_error`, or `db_error` with `"errorCode":"unknown_table"` or `"bookkeeping"`: the run logged in with the old password. A run reaches each of these only after it has logged in and read the list of accounts, `already_done` too, which says only that nothing was due. Do step 3 again, check again, and tell whoever maintains the code.
     - `db_error` with `"errorCode":"db"`: a failure before the login or after it, for example while the pooler refuses logins for a while (`db_error` under "What a run reports"). Wait 2 minutes and run it once more, and if it still says `db`, rely on the count below.
     - `timeout`, `config_error` or `not_configured`: a run can stop with these before any login, so they say nothing about the password. See their rows, and run it again.

     Then, in psql, `select count(*) from pg_stat_activity where usename = 'tuckaway_backup';` answers 0: no session of the role is left, by any way in, and every new one must get past the database. If it doesn't, do step 3 again and tell whoever maintains the code. `select count(*) from pg_largeobject_metadata where lomowner = 'tuckaway_backup'::regrole;` answers 0 too. If it doesn't, the role was used to take database space (threat 141): remove it with `grant tuckaway_backup to postgres; set role tuckaway_backup; select lo_unlink(oid) from pg_largeobject_metadata where lomowner = 'tuckaway_backup'::regrole; reset role; revoke tuckaway_backup from postgres;`.
  5. Set `BACKUP_DATABASE_URL` to the address with the new password, as in "Setting it up", step 4, and redeploy. Run `backup` again with "Run now", and within the hour find its `backup_run` line. `"outcome":"ok"`, `"outcome":"partial"` or `"outcome":"already_done"` means the new password works: a run reaches each only after it has logged in and read the list of accounts. If it has `"outcome":"db_error"` with `"errorCode":"auth"`, the pooler still had the old password: run it once more a minute later. For any other outcome, see its row under "What a run reports".

#### Cutting the backup role off

To stop the backup's database role at once, for example after a leak, before you give it a new password, or when the leak may have come from Vercel itself, which would hold a new one too (threat 209). These steps switch the role's login off and end every session it has, direct or through Supabase's pooler. They don't wait for the pooler to notice: until the role's sessions end, the pooler can still let it in through the sessions it keeps open with the database (USE-218).

1. In SQL Editor, run this on its own: `alter role tuckaway_backup nologin password null;`. It switches the role's login off and removes its password, so the database refuses the role for every new session, and a login switched on again by mistake still has no password.
2. Then, as a second run: `select pg_terminate_backend(pid) from pg_stat_activity where usename = 'tuckaway_backup';`. It ends every session of the role, direct and pooled, with their locks and temporary tables; a run in progress fails with `db_error`. Every new session then has to log in to the database, which refuses the role, and on that refusal the pooler drops its copy of the password. Keep the two runs apart: SQL Editor runs a run's statements as one transaction, so in one run the sessions could end before the login is switched off.
3. **Check.** `select rolcanlogin from pg_roles where rolname = 'tuckaway_backup';` answers `false`, and `select count(*) from pg_stat_activity where usename = 'tuckaway_backup';` answers 0: no session of the role is left, and the database refuses every new one. Then run a backup: in the Vercel project's Schedules tab, press "Run now" on `backup`. The deployment still has the role's password, so this tries the way in through the pooler. Within the hour (Vercel keeps its logs 1 hour), find the run's `backup_run` line in Vercel's Logs and read its outcome:
   - `db_error` with `"errorCode":"auth"`: the role was refused.
   - `ok`, `partial`, `already_done`, `tampered`, `snapshot_too_large`, `storage_error` or `store_error`, or `db_error` with `"errorCode":"unknown_table"` or `"bookkeeping"`: the role still got in. A run reaches each of these only after it has logged in and read the list of accounts, `already_done` too, which says only that nothing was due. Do step 2 again, check again, and tell whoever maintains the code.
   - `db_error` with `"errorCode":"db"`: a failure before the login or after it, for example while the pooler refuses logins for a while (`db_error` under "What a run reports"). Wait 2 minutes and run it once more, and if it still says `db`, rely on the count.
   - `timeout`, `config_error` or `not_configured`: a run can stop with these before any login, so they say nothing about the role. See their rows, and run it again.

   If you think the password leaked, also check the role's large objects, as in "Replacing a backup key", "The role's password", step 4.

Until you let the role in again, every scheduled run fails at its login the same way: `db_error` with `"errorCode":"auth"`, a `/fail` ping, and no backup, and Healthchecks shows the check down. Nothing is read. The snapshots already in the bucket are hidden 30 days after they were written and deleted the next day (the `runs/` lifecycle rule of "Setting it up", step 2), and only a run that answers `ok` or `tampered` writes a new one. So let the role in again within 30 days, or there will be nothing left to restore from. To let it in: give it a new password and its login back as in "Setting it up", step 4, set `BACKUP_DATABASE_URL` to the new address, redeploy, and run `backup` with "Run now": within the hour, its `backup_run` line has `"outcome":"ok"`, `"outcome":"partial"` or `"outcome":"already_done"`, which a run reaches only after it has logged in and read the list of accounts.

### Which AI setting to start with

- **No AI settings at all.** Worker runs stop at once with the outcome `ai_config` and claim nothing, so every saved item **stays waiting**. Items do not fail, and no "Try again" button appears. Nothing is lost: they are described once a working setting is in place.
- **`AI_DESCRIBE_PROVIDER=fake`** (and `AI_EMBED_PROVIDER=fake`). Items end ready with a placeholder description, and nothing describes them again when a real key is added later; "Try again" works only for failed items. Delete such items before switching.
- **A real provider and key.** Items are described for real, and each one costs a little. Set a spending limit with the provider.

### The daily AI ceiling

Before every paid describe call and every search embed the app checks a daily ceiling for each user, in US dollars: `AI_DAILY_CEILING_PER_USER_USD` (default $0.10, about 330 ordinary items or 20 to 100 screenshots; the owner's number of 9 December 2026 for many accounts, USE-117, which was $0.30 for one owner), a plain decimal from 0 to 1000 with at most 4 decimal places, such as 0.1001; the screens show it to 4 places, so a finer value such as 0.10001 is refused as a wrong setting, as other wrong values are. Since USE-100 there is also a ceiling for the whole app, every account together (see below). At a user's own ceiling no call is made: that user's saves are still saved at once and wait in their place in line, with no attempt used, and their searches answer by keyword. Every worker run checks the oldest waiting item again, so reading starts at the first run after the ceiling is raised or a price lowered (change the setting and redeploy), and at the latest at the first run after midnight UTC. An item whose description is already paid for still gets its vector, a few hundredths of a cent more. Adding a vector that an item saved earlier is missing (USE-51) is background work, like an import: it stops at 80% of the user's ceiling and waits, in its place, for a run with room. 0 turns paid calls off for everyone.

**The whole app's daily ceiling (USE-100).** `AI_DAILY_CEILING_APP_USD` (default $1.00, the owner's number of 9 December 2026; the same form as the per-user setting) caps what every account together spends on AI in a UTC day, so the owner's worst day has a number however many people sign up. Each account's own ceiling still applies below it. The worker asks the database just before each paid call, one call at a time: the sum of every account's spend today, with every other job already let through and still running counted at the most one job can spend (about $0.036 at the default prices: two describe requests of up to 100,000 input tokens, two settings probes and an embed). That most is enforced, not assumed: the text sent to describe an item is cut to 60,000 bytes, so whatever its script, a request cannot cost more. So jobs of two accounts that start at the same moment cannot together pass the ceiling by more than one job's cost. When the room left is taken by jobs in flight, everyone is told reading is paused, as at the ceiling itself. Once it is reached, no account gets another paid describe call or search embed until midnight UTC, or until the setting is raised and the app redeployed: saved items are kept and wait in their place in line, with no attempt used, and are read after midnight in the usual fair order; searches answer by keyword; and every signed-in person sees "Reading is paused for everyone", with the time it ends at the latest in their own time zone and no amount. At 80% of it ($0.80 by default; the owner's answer of 9 December 2026), imported images and vectors added for older items wait too, so new saves keep the rest of the day. A setting in the wrong form stops paid calls and the log names it, as for the per-user setting; 0 turns paid calls off. **How the owner can tell the same day:** a worker run that meets the ceiling writes one log line, `{"source":"worker","event":"ai_app_ceiling"}`, with no account and no amount (Vercel Hobby keeps runtime logs for one hour); the AI Gateway budget's 50% email ($0.75 of real spend) arrives before it; and the database records the time on `private.ai_credit_events.app_held_at`. No warning reads that record: the one USE-108 built is about the free plans' limits, not this ceiling. The owner's answers of 9 December 2026 (USE-100): no mail key in the app, and the database's whole-app sum, which answers only open or paused, is within CLAUDE.md rule 2 as written.

**Imported screenshots stop at 80% of the ceiling each UTC day** (fixed, not a setting; the owner's decision of 6 December 2026). The last 20% is kept for what the user saves meanwhile, which is still read up to the whole ceiling. So a large import is described over several days, a share each day, with nothing for anyone to do: imported images that wait lose no attempt, and keep their order unless one worker run holds the imports of more than 100 accounts (threat 170). Before an import that won't all be read today, the import page says about how many days it may take. That estimate is worked out on every view from the current ceiling and prices and the user's own tokens per described item over the last 7 days, or a typical screenshot (6,000 input, 2,000 output and 1,000 embedding tokens, about $0.0016 at the default prices) until they have 20 descriptions; it is an estimate, said as "about" (threat 172).

**When the AI account runs out of credit**, the provider refuses every call (402, or the gateway's insufficient-funds answer). That is not anyone's spending, and it counts against no one's ceiling. Items wait, losing no attempt; every signed-in user sees "Reading is paused: this Tuckaway's AI credit has run out. What you save is kept and read once credit is added."; searches answer by keyword. The next worker run after credit is added describes the waiting items and the notice goes, with nothing else to do. If only the embedding model's account runs out (a separate key for embeddings), items are still described but stored without a vector, and the notice shows until that account can pay again (threat 111); later runs then add the missing vectors (USE-51). The scheduled run every 15 minutes is what finds the credit back. A known limit when the direct Anthropic provider is used: Anthropic's own API answers a run-out balance with a 400 that names no code, which the app cannot tell from a refused item, so those items fail instead of waiting (threat 111). Through Vercel AI Gateway, which the project's own deployment uses, the 402 is read.

Spend is today's token counts times three prices, in US dollars per million tokens. The default models have default prices (Claude Haiku 5.5: $0.10 in, $0.50 out; text-embedding-3-small: $0.02; `fake`: 0), read from the Vercel AI Gateway catalogue on 6 December 2026. **Any other model needs its prices** in `AI_DESCRIBE_INPUT_PRICE_PER_MTOK`, `AI_DESCRIBE_OUTPUT_PRICE_PER_MTOK` and `AI_EMBED_PRICE_PER_MTOK` (0 for a free local model), or paid calls stop. A value that is not a plain decimal from 0 to 1000 also stops paid calls, and the worker's log names the setting once, without its value. Details and validation are in `.env.example`.

The ceiling is a guard, not a bill. It can be passed by a few cents when jobs run at the same moment (threat 110, accepted by the owner on 6 December 2026), and it is only as right as its prices: requests above 100,000 input tokens cost 5 times more on the gateway, and prices change (threat 112). **Keep a second line of defence**: keep the provider's credit balance small, and set a budget on the provider's or the gateway's own dashboard. The project's own deployment has an AI Gateway team budget of $1.50 a day, with email alerts at 50%, 75% and 100%, set on 9 December 2026 (the owner's decision, USE-98). To set one on your own deployment, open AI Gateway in the Vercel dashboard and add a budget for the team, with a daily refresh, a limit above the app's own ceilings and email alerts ([budgets](https://vercel.com/docs/ai-gateway/observability-and-spend/budgets)). When it is reached the gateway refuses every call with 402 and the type `quota_for_entity_exceeded`: items wait with no attempt used, searches answer by keyword, and every signed-in user sees "Reading is paused for everyone. This Tuckaway's daily AI limit has been reached. What you save is kept and read once it resets, with nothing for you to do.", with no time (the owner's decision of 9 December 2026, USE-100; before, it showed the credit notice), until the budget refreshes the next day and a job goes through again, or the UTC day ends (tested, USE-117 and USE-100). Behind the app's own $1.00 ceiling it is reached only if the prices are wrong (threat 112).

The project's own first deployment starts with `fake`, decided by the owner on 6 December 2026: deploy and run the health checks with `fake`, delete the test items, then switch to a real key before saving anything real.

### After deploying: health checks

Do these after the first deployment and after any change to the settings. Use only made-up content, such as `https://example.com/` and short notes, never anything real. Replace `<app>` with your address, for example `<name>.vercel.app`. Write down what each step showed.

**Run the checks slowly, and not from the network you sign in from.** Two things on Vercel count requests by IP address, and both caught the first deployment:

- The sign-in rate-limit rule from step B8 allows 5 `POST`s to `/sign-in` a minute from one IP address, yours included. Checks that post to the sign-in pages while you sign in from the same network get your own sign-in answered `429`.
- Vercel's own Security Checkpoint challenges an IP address that sends many requests quickly, even with Attack Mode and the managed rules off. At the first deployment about 80 quick requests from one address were enough: for about 20 minutes every request from it got `403` with the header `x-vercel-mitigated: challenge`. A browser passes the challenge by itself; `curl`, the checks below and a capture-token client (a phone's shortcut on the same Wi-Fi) do not. Leave a few seconds between commands. If you see that `403`, stop and wait about 20 minutes, or carry on from another network.

1. **Security headers.** Run `curl -sI https://<app>/sign-in`. You should see `content-security-policy` with a `nonce-` in `script-src` and no `unsafe-inline` there, `x-content-type-options: nosniff`, `x-frame-options: DENY`, `referrer-policy: same-origin`, `permissions-policy`, and exactly one `strict-transport-security: max-age=63072000; includeSubDomains`, with no `preload`. The app sends that header itself; if you see a different value, or two of these lines, the host has changed or added its own, so tell the team. The policy should name your Supabase address exactly, `https://<project ref>.supabase.co`, in `connect-src` only: since USE-130 `img-src` is `'self' blob:`, because pictures come from the app itself.
2. **Replies the app does not make itself (threats 77, 78 and 180).** Run each of these and note the status line, whether the answer comes from Vercel (a `server: Vercel` header with no `content-security-policy`) or from the app (it carries `content-security-policy`), and which of the headers from step 1 come back:
   ```sh
   curl -si 'https://<app>//sign-in' | head -20
   curl -si 'https://<app>/\sign-in' | head -20
   curl -si -X TRACE https://<app>/ | head -20
   curl -si -X FOO https://<app>/ | head -20
   curl -si -X POST https://<app>/sw.js | head -20
   ```
   On a local build, the first two get a 308 redirect to `/sign-in` with no policy, `TRACE` a bare 500, `FOO` a bare 400, and `POST` to `/sw.js` a plain-text 500 with `allow: GET, HEAD` and the policy. On Vercel, at the first deployment on 8 December 2026: `//sign-in` a 308 from Vercel's edge with no policy; `/\sign-in` a 307 from the app's proxy with the policy; `TRACE` Vercel's own 405 `NOT_ALLOWED`, plain text holding only the request id, with `strict-transport-security` and no other header from step 1; `FOO` a 405 with the fixed policy and the other headers from step 1; `POST` to `/sw.js` a 405 with the policy, an empty body and no `allow` header. A different answer is fine if it carries no page content, but write it down and tell the team, so threats 77, 78 and 180 can be updated.
3. **No secret in what browsers download.** Run this on your own computer. Paste the secret key and press Enter, then the cron secret and press Enter.
   ```sh
   read -rs K; read -rs C; SUPABASE_SECRET_KEY="$K" CRON_SECRET="$C" pnpm check:live https://<app>; unset K C
   ```
   Add `CONTENT_KEY="$(pbpaste)"` with the content key copied from your password manager (macOS; clear the clipboard afterwards) to search for it too. Each secret can be given as the whole line you stored, such as `CONTENT_KEY=k1.…`, or as the value alone. While a next key is set ("Replacing the main key"), add `CONTENT_KEY_NEXT="$(pbpaste)"` the same way: the line its key file holds it in, `CONTENT_KEY=k2.…`, is read as the next key. Copy that one line, not both of the key's lines. These forms aren't searched for, and the check fails: a secret given as more than one line, as another setting's line such as `CONTENT_KEY_CHECK=…`, as a line with `export ` in front, as a shell file writes it, or in single or double quotes, alone or as its line (`CRON_SECRET="…"`), as env files often write it; and a content key that isn't in a key's form, `k<id>.` and 43 characters, such as both of its lines joined on one line by a space (USE-263). Every line should read "not found", and the last line "Nothing secret was found". It prints names only, never a value. It also fails if the sign-in page has no content security policy or no `strict-transport-security`.

   **It also loads the sign-in page once in Chrome** (USE-186), and fails if Chrome refuses anything on it under its content security policy, as `pnpm test:built` does for the built app's pages. It prints one line for each thing refused: the policy's rule and the refused address's origin and path, never a query string, a cookie or the page's text. This covers the sign-in page as a signed-out visitor first loads it; the pages behind sign-in aren't loaded. It needs Google Chrome or Chromium on your computer, found the same way as for `pnpm test:built` ("Checks"): where it is usually installed on macOS and Linux, or the program `CHROME_PATH` names. Chrome runs headless with a new empty profile in a temporary folder that is deleted afterwards, so it has none of your cookies and signs in to nothing; nothing is typed on the page, and the page is loaded once, with no retry. Only a Chrome that gives no answer within 15 seconds of its start is stopped and started once more, with a new empty profile, and a line says so. It gets none of your shell's environment but `PATH`, `TMPDIR`, `NODE_ENV` and the locale, so none of the secrets above. No host name resolves in it but the app's and those the sign-in page's own policy names, leaving out Google's, and Chrome's own check of why a page didn't load is off, so it reaches nothing else and calls no Google service. If Chrome can't be found or started, the page doesn't load in it, or Chrome's load is redirected or answered with anything but a 200, the line under "The sign-in page in Chrome" reads `NOT RUN` with the reason, in the command's own words, never the page's, and the command fails: the policy check never passes when it didn't run. `--local` loads nothing in a browser.

   **This covers only what a signed-out visitor downloads**: the sign-in page and its scripts. The scripts of the pages behind sign-in are not reached. To check those, build the app on your computer with the same public settings as the deployment, then scan the build:
   ```sh
   NEXT_PUBLIC_SUPABASE_URL=https://<project ref>.supabase.co NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=<publishable key> pnpm build
   read -rs K; read -rs C; SUPABASE_SECRET_KEY="$K" CRON_SECRET="$C" pnpm check:live --local; unset K C
   ```
   For the second line, paste the secret key and press Enter, then the cron secret and press Enter. That reads every file under `.next/static` and the pages prepared at build time, and prints the same lines.
4. **The worker route turns strangers away.** Each of these should print `401`:
   ```sh
   curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<app>/api/worker/run
   curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'authorization: Bearer wrong' https://<app>/api/worker/run
   read -rs C; printf 'authorization: Bearer %.16s\n' "$C" | curl -s -o /dev/null -w '%{http_code}\n' -X POST -H @- https://<app>/api/worker/run; unset C
   ```
   For the last one, paste the cron secret when the shell waits, and press Enter. It sends only the first 16 characters of it.
5. **The function runs next to the database.** Run `curl -sI -X POST https://<app>/api/worker/run | grep -i x-vercel-id`. The header lists the regions the request went through, for example `sin1::sin1::...`; the region you chose in step B3 should be the one just before the final id. In Vercel, the deployment's page also shows the region under Functions. If it shows `iad1` and you chose another region, redeploy (step B4).
6. **Sign in, then sign in on a second device.** Open `https://<app>` on your phone, ask for a code for your address, and sign in with it. The email should arrive within about a minute, with a 10-digit code and no link. Then, a minute after you asked, ask for a code on your computer: it should arrive within about a minute too, and sign you in there. Each email counts against the project's hourly email limit (20, as `pnpm hosted:auth` sets it). If the second code does not come although a minute had passed, run `pnpm hosted:auth <project ref>` again and check its read-back (threat 148).
7. **Save, and see it picked up.** On the home screen, save a short note and the link `https://example.com/`. Each save should answer in under a second. Within about a minute, without doing anything else, each should change from waiting to ready (or to failed, with a real key that is refused). In Vercel, Logs, you should see a line `"event":"run_finished"` from the `/api/capture` function.
8. **The backstop picks up what the first run left.** Save the link `https://example.invalid/`. Addresses ending in `.invalid` never exist, so the page cannot be found; the app treats that as possibly temporary, and the item waits to be tried again in about 30 seconds. The run that the save started has finished by then, so only the schedule can pick it up. Do not save anything else for the next 30 minutes, since a new save would start a run too. Within about 30 minutes, Vercel's Logs should show, from the `/api/worker/run` function, a line with `"event":"job_finished"`, `"outcome":"retry"` and `"errorCode":"dns_failed"`, and the Schedules tab should show a run of `worker-backstop` that answered 200. Later scheduled runs try it again, with waits of 2, 8 and 32 minutes in between, each rounded up to the next scheduled run. After the fifth try, about 1.5 to 2 hours after saving, it shows as saved, its page couldn't be reached, with Try again. Delete it.
9. **Previews hold no secrets.** If you have a preview deployment, run `read -rs C; printf 'authorization: Bearer %s\n' "$C" | curl -si -X POST -H @- https://<preview address>/api/worker/run | head -20; unset C`. Paste the cron secret when the shell waits, and press Enter. Either answer is a pass, but note which one you got:
   - **Vercel's own 401**, from Deployment Protection: the body is an HTML page asking you to sign in to Vercel, and there is no `content-security-policy` header. The request never reached the app.
   - **The app's own 401**: an empty body (`content-length: 0`), `cache-control: no-store`, and the app's `content-security-policy`. The preview has no `CRON_SECRET`, so it refuses even the real one.

   Anything else, above all a `200` with counts in the body, means the preview holds the secret: remove it from Preview in the settings and redeploy.
10. **The hosted project matches the repository.** Run the five SQL checks from step A3 again: `0`, the fourteen triggers, the pre-request setting, the thirteen restrictive policies, and only your own authenticator app, if any. Run `pnpm hosted:auth <project ref>` again, as under "On a hosted Supabase project": it should end with "Every setting the script sent reads back as sent.", with 60, 600, 10, 20 and 60 again (the code-check limit) among the values.
11. **Sign out everywhere ends other sessions at once** (USE-48, threats 121 and 124). Use two browsers that are still signed in from step 6 if you can. Otherwise sign in on two browsers, one after the other, a minute apart: a code for your address can be asked for once a minute. In the second, open the browser's developer tools, find the `__Host-tuckaway-auth-token` cookie (if it is split into `.0` and `.1`, join their values in order before decoding), and copy the `access_token` from it (it is base64 after `base64-`). Check it works: `curl -s -o /dev/null -w '%{http_code}\n' -H "apikey: <publishable key>" -H "authorization: Bearer <access token>" https://<project>.supabase.co/rest/v1/items?select=id` should print `200`. In the first browser press Settings > Sign out everywhere. The same command should now print `401`, and the second browser should go to the sign-in page at its next click. Sign in again afterwards.
12. **Stored images are cleaned (USE-58, threats 48 and 134).** In the Supabase dashboard's SQL editor run:
    ```sql
    select status, last_error, count(*) from image_cleanups group by 1, 2;
    ```
    It shows counts and codes only, never a path. After the runs that follow a deployment, every row should be `done`, or `failed` with a code for a file that cannot be cleaned (`not_an_image`, `clean_unverified`, `file_missing`, and since USE-140 `unreadable` for a picture saved before it that was still waiting); such a file stays as it was saved and an export leaves it out. Rows that stay `queued` or `failed` with another code are worth a look in the worker's logs (`"event":"image_cleanup"`). Then check the hosted storage's switch to the clean copy, which was tested only on the local stack: save a made-up photo that carries a location (a picture you drew, with a location added by a photo editor) with a capture token, since the app's own pages redraw a picture before upload. Once its row is `done`, open the item in the app in a new private window, signed in, and save its picture: a photo viewer should show no location on it. Write down whether it did. This step used to copy a signed URL from the dashboard; since USE-130 no link is signed for the bucket, and since USE-140 the stored file is sealed, so only the app shows the picture.
13. **No second code within a minute, and a new code replaces the old one** (USE-31 and USE-119, threat 36). At least a minute after the last code you asked for (steps 6 and 11), open `https://<app>` in a private window and ask for a code. Within the minute, ask again for the same address from a second private window or on your phone. No second email should arrive. Once the minute is over, ask again: a second email should arrive. In the second window, the code from the first email should now get "That code is wrong or has expired.", and the code from the second email should sign you in. If a second email arrives within the minute, or the first code still works after the second arrived, the settings are not set: run `pnpm hosted:auth <project ref>` again, and check "Minimum interval between emails" in the SMTP settings.
14. **A password reset carries a working code.** Run this before Supabase's CAPTCHA is on (step 6 of "The security check (USE-103)"): once it is on, the request below is refused with `{"code":400,"error_code":"captcha_failed",…}`, which is right, and health check 32 checks that instead. A minute after step 13, ask Supabase directly for a password reset for your address:
    ```sh
    curl -s -X POST "https://<project ref>.supabase.co/auth/v1/recover" \
      -H "apikey: <publishable key>" -H "Content-Type: application/json" -d '{"email": "<your address>"}'
    ```
    It should print `{}`. An email with the subject "Your Tuckaway sign-in code", a 10-digit code and no link should arrive. Sign in with that code in a private window. An email that offers a link instead means the "Reset Password" template is not set.
15. **The authenticator app** (USE-49, threats 150 to 158). Turn it on soon after deploying: until you do, anyone who gets a fresh code from your email could turn it on first (threat 151). Each sign-in below sends one email; wait a minute after each before asking for the next.
    1. In Settings > Sign-in, press "Turn on" and follow the sheet. If it asks you to sign in again first, do so. Add the setup key to your authenticator app, and keep a backup of it on a second device or in a password manager. Your other devices are signed out; capture tokens keep saving.
    2. On a second browser, sign in: after the email code the page asks for the code from your app. Before you give it, copy the `access_token` from the `__Host-tuckaway-auth-token` cookie (if it is split into `.0` and `.1`, join their values in order before decoding) as in step 11 and run `curl -s -o /dev/null -w '%{http_code}\n' -H "apikey: <publishable key>" -H "authorization: Bearer <access token>" https://<project>.supabase.co/rest/v1/items?select=id`. It should print `401`. Then give the app code: the second browser is signed in.
    3. In Settings, press "Turn off", give a current code, and check that signing in then needs only the email code. Turn it on again with the same app.
    4. If a correct app code is answered "Sign-in is busy right now" when nobody else is signing in, Vercel may have used two different outbound addresses for one check, which Supabase refuses (threat 157). Tell the team.
16. **The session cookie (USE-70, threat 185).** Signed in, open the browser's developer tools > Application > Cookies for your address. There should be `__Host-tuckaway-auth-token` (or `.0`, `.1`…), with Secure and HttpOnly ticked, Path `/` and the exact address as its domain (no leading dot), and no `sb-…-auth-token`.
17. **Uploads that never became items are removed** (USE-28, threats 46 and 191), and so are the files of deleted accounts (USE-89, threat 197). In the Supabase dashboard's SQL editor run:
    ```sql
    select count(*) as old_unconfirmed
      from storage.objects o
     where o.bucket_id = 'items'
       and o.created_at < now() - interval '25 hours'
       and private.in_own_folder(case when split_part(o.name, '/', 1) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                                      then split_part(o.name, '/', 1)::uuid end, o.name)
       and not exists (select 1 from public.items i where i.file_path = o.name);
    ```
    It shows a count only, never a path. It should be `0`: the scheduled run removes such a file once it is more than 24 hours old, and the hour beyond that leaves room for the 15-minute schedule. A number that stays above 0 across a few hours is worth a look in the worker's logs (`"event":"orphan_sweep"`, counts and an outcome code only). The query also shows that the database's own user can read `storage.objects` on the hosted project, which the sweep and the confirm deadline both need: an error here means neither works. Files whose names the worker's path rule refuses, which only an upload from before USE-28 could have, are not counted and are not removed (USE-90). Until the USE-89 migration is applied, files in the folders of deleted accounts are counted here but not removed, so the number stays above 0 while such folders exist; see the upgrade note "USE-89". To watch those folders on their own, run this read-only count, which also shows names the sweep will never remove:
    ```sql
    select count(distinct split_part(o.name, '/', 1)) as folders,
           count(*) as files,
           count(*) filter (where o.created_at < now() - interval '24 hours') as older_than_a_day
      from storage.objects o
     where o.bucket_id = 'items'
       and not exists (select 1 from auth.users u where u.id::text = split_part(o.name, '/', 1));
    ```
    After the USE-89 migration, `older_than_a_day` should fall by up to 200 files per account every 15 minutes and reach `0`, apart from names the path rule refuses and the test file the database tests keep at the top of the bucket (only on a local stack).
18. **Clean up.** Delete the test items. If you made a capture token for testing, revoke it in Settings. Close the private windows.
19. **Continue with Google** (USE-119, threats 200 to 203), once it is set up:
    1. In a private window, open `https://<app>/sign-in`. Below "Send code" there should be an "or" line and "Continue with Google". Press it, choose the Google account whose Gmail address is your account's, and agree. You should land signed in on the home page. If you have the authenticator app on, you should be asked for its code first. If the sign-in page says "Google sign-in didn't work." instead, and the project's Auth logs in the Supabase dashboard show `flow_state_account_missing` at that time, the USE-242 trigger stopped it: take the trigger away with the statements in step 5 of the USE-242 upgrade note, as that step says, and tell the team.
    2. Sign out, and press "Continue with Google" again, this time choosing a Google account that has no Tuckaway account. Back on the sign-in page it should say "No Tuckaway account uses this Google address." In the SQL editor, `select count(*) from auth.users;` should be the same before and after: no account is made (threat 203). If you land on the sign-in page with no line, Supabase sent the error to the Site URL; tell the team.
    3. Press it once more and cancel on Google's screen: "Google sign-in was cancelled."
    4. In the SQL editor, `select provider, count(*) from auth.identities group by 1;` should show `google` only for accounts you signed in with Google.
    5. On your phone, in the Play app, sign in with Google once. Google refuses sign-in inside a WebView; the Play app is Chrome, so it should work. If it does not, tell the team; email codes still work there.
20. **The space for images holds at the hosted storage, and no download link opens an uncounted upload** (USE-101 and USE-130, threat 206). The limit rests on the storage service writing each file's row, with its size, in one transaction. That was read in the code of storage-api v1.48.28, v1.103.0 and v1.112.4, which the local stack runs since Supabase CLI 3.7.0, and the limit is tested on that stack only (`tests/db/file-limit.test.ts`). This check uploads past the limit straight to storage, without the app, using your own account and a stand-in row that holds no bytes. In SQL Editor, put your account's space at the limit:
    ```sql
    insert into storage.objects (bucket_id, name, metadata)
    select 'items', u.id || '/00000000-0000-4000-8000-000000000101.png',
           jsonb_build_object('size', greatest(0, l.files_bytes_max - private.folder_bytes(u.id, null)))
      from auth.users u cross join private.account_limits() l
     where u.email = '<your address>';
    ```
    Then, with the `access_token` from your session cookie (as in step 11) and your account's id (`select id from auth.users where email = '<your address>';`), upload a small image straight to storage:
    ```sh
    curl -s -X POST "https://<project ref>.supabase.co/storage/v1/object/items/<your id>/$(uuidgen | tr A-Z a-z).png" \
      -H "apikey: <publishable key>" -H "authorization: Bearer <access token>" -H "content-type: application/octet-stream" --data-binary @<a small png>
    ```
    Since USE-143 the bucket takes only the label `application/octet-stream`, so the upload carries it: with `image/png` it is refused before the limit is reached, with `415` and `invalid_mime_type`. It should be refused, with `TS001` in the answer, and in the app's add sheet an image should get "Couldn't save this image: there isn't enough space left for images (25 MB)". If the upload is accepted instead, the hosted storage writes files differently and the limit does not hold there: tell the team. Either way, remove the stand-in row straight away (and the uploaded file, if it was kept, under Storage > `items`):
    ```sql
    begin;
    select set_config('storage.allow_delete_query', 'true', true);
    delete from storage.objects where bucket_id = 'items' and name like '%/00000000-0000-4000-8000-000000000101.png';
    commit;
    ```
    Settings > Limits should show your space as it was before. Then check that a resumable upload into the bucket is refused at its start, which rests on the hosted storage naming its operations as the local one does:
    ```sh
    curl -s -X POST "https://<project ref>.supabase.co/storage/v1/upload/resumable" \
      -H "apikey: <publishable key>" -H "authorization: Bearer <access token>" -H "tus-resumable: 1.0.0" -H "upload-length: 1024" \
      -H "upload-metadata: bucketName $(printf items | base64),objectName $(printf '<your id>/00000000-0000-4000-8000-000000000102.png' | base64)"
    ```
    It should be refused, with `TS002` in the answer, and print no `location`. If it is accepted (an empty answer, and `-i` shows `201` with a `location`), tell the team: resumable uploads into the bucket are then possible and uncounted until they finish. Send nothing more to it.

    Then check that no upload link can be signed for the bucket (threat 206, decision 116). A link would open storage's signed resumable route, `/upload/resumable/sign`, which the database cannot see, so the database refuses to sign one at all. Ask storage for one with your own session:
    ```sh
    curl -s -X POST "https://<project ref>.supabase.co/storage/v1/object/upload/sign/items/<your id>/$(uuidgen | tr A-Z a-z).png" \
      -H "apikey: <publishable key>" -H "authorization: Bearer <access token>"
    ```
    It should be refused, with `TS002` in the answer, and hold no `url` or `token`. If it answers with a `url`, the hosted storage names its operations differently and links can still be signed: tell the team, and do not use the link. Then check the download-link part (USE-130, threat 206). A signed download link's token used to open storage's signed resumable route too, so the database now refuses to sign one for any signed-in session, and the app signs none. Pick one of your own images, find its path (`select file_path from public.items where kind = 'image' limit 1;` in SQL Editor, for example `<your id>/<item id>.png`), and set it once:
    ```sh
    IMAGE_PATH='<your id>/<item id>.png'
    ```
    **(a) Your own session cannot sign a download link.** Ask storage for one:
    ```sh
    curl -s -X POST "https://<project ref>.supabase.co/storage/v1/object/sign/items/$IMAGE_PATH" \
      -H "apikey: <publishable key>" -H "authorization: Bearer <access token>" -H "content-type: application/json" -d '{"expiresIn": 60}'
    ```
    It should be refused (an error such as "Object not found") and hold no `signedURL`. If you get a `signedURL`, the guard does not hold on the hosted storage: do not use it, and tell the team.

    **(b) Optional: does the hosted storage still accept a download token on the signed resumable route?** This only records the residual of threat 206; the app is safe either way, because nothing in it signs a download link and no session can. It needs a download link signed with the secret key, which the app never does, so it uses the secret key on your own computer for one signing command, and nowhere else. Paste the key from Project Settings > API Keys when the shell waits, and press Enter. `read -rs` keeps it off the screen and out of your shell's history, curl reads it on its standard input rather than its command line, and the shell forgets it when the line ends.
    ```sh
    read -rs K; printf 'apikey: %s\n' "$K" | curl -s -X POST "https://<project ref>.supabase.co/storage/v1/object/sign/items/$IMAGE_PATH" -H @- -H "content-type: application/json" -d '{"expiresIn": 60}'; unset K
    ```
    Copy the `token=` value from the `signedURL` in the answer, and within the minute send only the creation request of a resumable upload of 1,024 bytes at that same path (not 0 bytes: an empty upload can finish as soon as it is made):
    ```sh
    curl -si -X POST "https://<project ref>.supabase.co/storage/v1/upload/resumable/sign" \
      -H "apikey: <publishable key>" -H "x-signature: <token>" -H "tus-resumable: 1.0.0" -H "upload-length: 1024" \
      -H "upload-metadata: bucketName $(printf items | base64),objectName $(printf '%s' "$IMAGE_PATH" | base64 | tr -d '\n')" | head -5
    ```
    Send nothing more to it. **A `4xx`, such as "Token is not scoped for upload", means the hosted storage refuses download tokens there**: the gap is closed at storage too. **A `201` with a `location` means it still accepts them**: the app is still safe, because nothing in it signs a download link and no session can, but write it down and tell the team. Your image is not touched: an upload that is never finished stores nothing at that name.

    **(c) Pictures come from the app.** Open the app's home page with the browser's network panel open (filter by "image"). Every picture should load from `/api/items/<id>/image` on the app's own address, and nothing from `*.supabase.co/storage`. Reload: they should now come from the disk cache (or answer `304`), with no new download.

    **(d) The image route wants a session.** Run `curl -sI https://<app>/api/items/<item id>/image` with no cookie, using the item id from `IMAGE_PATH`: it should answer `401`.

    Finally, save an image in the app's add sheet: it should save as before, since the app sends the image's bytes itself.
21. **Stopping an account works on the hosted project** (USE-116 and USE-265, threats 94 and 207). It rests on the sign-in service refusing a banned account, and on the database refusing a stopped account at every request.

    Use a test account, never your own: make one for a second address you own with `pnpm owner:create`, as in step A8. Sign in with it in a private window, and save a note. In SQL Editor run `select * from private.stop_account('<the test address>');`. It should show at least 1 session ended.

    At its next click, the private window should go to the sign-in page and say "This account can't sign in. If you think this is a mistake, ask whoever runs this Tuckaway." A new code for the test address should get the same words.

    Then run `select private.restart_account('<the test address>');` and sign in again with a new code. It should work, with "Don't analyze new items" on in Settings. Delete the test account afterwards (see "Deleting an account").

    If the stopped account can still sign in, or the private window doesn't show those words at its next click, tell the team.
22. **Retired by USE-143: no longer needed.** Since USE-143 the database cuts no words, and the app's cutter carries its own character tables. Kept for the record. **The hosted database cuts words as the local stack does** (USE-135). Nothing waits for it: since USE-137 the app's word cutter cuts saved text and queries alike, whatever the hosted database does. The app's cutter copies, from the local stack, which characters outside ASCII the database takes for letters and how it lower-cases them; they come from the database's locale. This query prints the hosted database's Postgres version, its locale, a fingerprint of those tables, and whether it keeps a word of exactly 2,047 bytes. It reads only Postgres's own text-search functions and the database's settings, no saved content, and changes nothing. It took 7.9 seconds on a laptop's local stack; its time on the hosted project is not known. If SQL Editor stops it with a timeout, tell the team and don't run it again. Paste it into SQL Editor and run it:
    ```sql
    with cps as (
      select c, pg_catalog.chr(c) as ch
        from pg_catalog.generate_series(128, 1114111) as c
       where c not between 55296 and 57343
    ),
    probe as (
      select c,
             (select p.tokid = 2 from pg_catalog.ts_parse('default', ch) as p limit 1) as letter,
             (select p.tokid = 22 and pg_catalog.length(p.token) = 2 from pg_catalog.ts_parse('default', '1' || ch) as p limit 1) as digit,
             (select p.tokid = 13 from pg_catalog.ts_parse('default', '<a ' || ch || '>') as p limit 1) as tag,
             (select p.tokid = 23 from pg_catalog.ts_parse('default', '&#x' || ch || ';') as p limit 1) as hex,
             (select pg_catalog.length(p.token) = 3 from pg_catalog.ts_parse('default', 'a' || ch || 'b') as p limit 1) as joined,
             pg_catalog.ascii((pg_catalog.ts_lexize('simple', ch))[1]) as lower
        from cps
    ),
    classes as (
      select c,
             (case when letter then 1 else 0 end)
             | (case when digit then 2 else 0 end)
             | (case when tag and not digit then 4 else 0 end)
             | (case when hex then 8 else 0 end)
             | (case when joined and not letter and not digit then 16 else 0 end) as flags,
             lower
        from probe
    )
    select pg_catalog.current_setting('server_version') as postgres,
           d.datcollate as collate,
           d.datctype as ctype,
           d.datlocprovider as provider,
           -- datlocale from Postgres 17, daticulocale before it.
           coalesce(pg_catalog.to_jsonb(d) ->> 'datlocale', pg_catalog.to_jsonb(d) ->> 'daticulocale') as locale,
           pg_catalog.pg_encoding_to_char(d.encoding) as encoding,
           (select pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
                     pg_catalog.string_agg(c || ':' || flags || ':' || lower, ',' order by c), 'UTF8')), 'hex')
              from classes
             where flags <> 0 or lower <> c) as char_table_digest,
           -- Postgres 17.12 keeps a word of exactly 2,047 bytes; earlier releases leave it out.
           pg_catalog.length(pg_catalog.to_tsvector('simple', pg_catalog.repeat('a', 2047))) = 1 as keeps_2047_byte_word
      from pg_catalog.pg_database as d
     where d.datname = pg_catalog.current_database()
    ```
    The local stack shows `17.12`, `en_US.UTF-8` for both collate and ctype, provider `i`, locale `en-US`, encoding `UTF8`, the fingerprint `a43be80685363e3274ecea289e3302efffa380e6df1b233ee2464a502d9ca8c8` (the same as `CHAR_TABLE_DIGEST` in `src/lib/search/words/char-table.ts`) and `true` for the last column. The hosted project runs Postgres 17.12 too, so expect the same version and `true` in the last column: 17.12 keeps a word of exactly 2,047 bytes (of UTF-8, counted as the word is written: the query's word is 2,047 `a`), and so does the app's cutter, while earlier releases, such as the 17.6 the local stack ran until USE-146, leave it out; the same goes for every other kind of token, such as a number, a link or an address, and both drop longer ones (see "Word cutter in the app" in `docs/ARCHITECTURE.md`). A search can tell the difference, because each query term also finds the words it begins, so if the hosted project shows `false`, the cutter and today's hosted search differ on such words: tell the team. The locale settings, the encoding and the fingerprint should match. Write down all eight values and tell the team. If the fingerprint differs, the hosted search treated some letters outside ASCII differently from the local one until USE-137, and treats them alike since.
23. **Each account has its own content key, stored only wrapped** (USE-134, threats 209 to 212). After a save, run in the SQL Editor:
    ```sql
    select kek_id, octet_length(wrapped), created_at from account_keys;
    ```
    Expect one row for each account that has saved since this version, each with `k1` (or the id of the key that replaced it, USE-142) and `61`, and nothing that reads as a key. In Vercel's logs, search for `content_key refused`: there should be no such line. If there is, see "The content key".
24. **Retired by USE-143: no longer needed, and its second query fails since then,** because `private.search_words` is gone (threats 214 and 215 closed). Kept for the record. **The hosted database makes search words in bounded time** (USE-145 and USE-157, threats 214 and 215). Run it once `20261211100000_search_words_stand_ins.sql` is applied (see "USE-157" under "Upgrade notes"). Both queries read only the database's own settings and functions, no saved content, and change nothing. First the statement timeouts of the roles that reach the database through its API:
    ```sql
    select rolname, rolconfig from pg_catalog.pg_roles where rolname in ('anon', 'authenticated', 'service_role', 'authenticator') order by 1;
    ```
    The local stack shows `anon` with `statement_timeout=3s`, `authenticated` with `statement_timeout=8s`, `authenticator` with `statement_timeout=8s` and `lock_timeout=8s` among its settings, and `service_role` with none: the worker and capture tokens reach the database through `authenticator`, so they have its 8 seconds. Then the time one call takes on the slowest text known, 200,000 characters of `x_x_x_…` (`tests/db/search-words.test.ts` checks that no text it knows, mixes included, takes more than a quarter longer):
    ```sql
    select pg_catalog.length(private.search_words(array[pg_catalog.repeat('x_', 100000)])) as lexemes;
    ```
    It should show `1`. Note the time SQL Editor shows: about 0.25 s on a laptop's local stack, about 0.85 s on the hosted project, and anything under 2.5 seconds is fine. The worker gives up on a database call after 5 seconds, and its slowest store takes about as long as this one call, so 2.5 seconds leaves it half that limit. If it takes longer, tell the team: the longest stretch without a break can then drop from 255 characters to 128, which the hosted project does not need and which takes the slowest text about 0.6 times as long: 0.12 s to 0.13 s on a laptop, against 0.21 s to 0.23 s. Write down both results and tell the team.

    On the hosted project (11 Dec 2026, two read-only runs), the timeouts were as above, this query's text took 861 ms and 828 ms, and the slowest of the 44 known texts, 200,000 characters of `1.a_1_1.a_1_…`, took 940 ms and 938 ms: about 4 times a laptop's time, and well under 2.5 seconds. USE-145's slowest text, `1e@1e@…`, took 232 ms, where USE-145's function took 4.2 s (4,199 ms and 4,217 ms).

25. **New items are stored encrypted, and found by their words** (USE-137, threat 217; rewritten by USE-143, which dropped the readable columns the first version read). Save two throwaway notes, one with "Don't analyze" on, and search at once for a word from each: both are found. If you use a capture token, save one with it too. When the first note is described, run this, which reads no content:
    ```sql
    select encode(substring(i.user_note_sealed from 1 for 1), 'hex') as note_byte,
           encode(substring(c.title_sealed from 1 for 1), 'hex') as title_byte,
           octet_length(i.user_note_sealed) >= 29 and octet_length(c.title_sealed) >= 29 as sealed_size,
           cardinality(i.own_words) > 0 and cardinality(c.head_words) > 0 as has_words
      from public.items i join public.item_content c on c.item_id = i.id and c.user_id = i.user_id
     where i.kind = 'note' order by i.created_at desc limit 1;
    ```
    It should show `01`, `01`, `true` and `true`. Health check 29 shows that no readable column is left to hold the note.
26. **Vectors are stored scrambled, and search by meaning still finds new items** (USE-139, threat 224). Needs an embedding model set. Save a throwaway note such as `Pick up the dry cleaning on Friday`. Wait until the new note shows its description in the app, and only then run this, which reads no content. It shows the newest note that already has a vector, so run before that it shows an older note:
    ```sql
    select e.model, e.dimensions
      from public.items i join public.item_embeddings e on e.item_id = i.id and e.user_id = i.user_id
     where i.kind = 'note' order by i.created_at desc limit 1;
    ```
    It should show your embedding model and `2048`: the 1,536 numbers the model returned, padded and scrambled with the account's key. `1536` means the vector was stored as the model returned it: tell the team. Then search in the app for a word the note doesn't hold but means much the same, such as `laundry`. The note should be in the results with "Similar in meaning". Whether one word is close enough depends on the model (USE-27 measured such pairs at 0.31 to 0.56, against the floor of 0.30), so if it isn't found, try a short phrase that means the same, such as `clothes to collect from the cleaner`. If nothing that means the same finds it, tell the team. Notes described before USE-139 are no longer found this way; their words still find them.

27. **New images are stored encrypted, and still show** (USE-140, threats 6 and 217). Add a made-up picture with the add button, such as a screenshot of a blank page. It shows on home and on its own page. In the dashboard, Storage > `items` > your account's id, download its file: it doesn't open as a picture. Then run this in the SQL Editor, which reads no content:
    ```sql
    select metadata->>'mimetype' as type, (metadata->>'size')::int as size
      from storage.objects where bucket_id = 'items' and name like '<your account id>/%'
     order by created_at desc limit 1;
    ```
    Put your account's id in place of `<your account id>`: it is the folder name you opened in Storage, or the answer to `select id from auth.users where email = '<your address>';`. The folder keeps the query to your own files, so another account's newer upload can't answer for yours. It should show `application/octet-stream` and the size of the file you downloaded. A picture's own type, such as `image/webp`, means the file was stored as it came: tell the team. Then delete the picture in the app.
28. **Sign-ups stay closed, and the database answers about them** (USE-106). Open `https://<app>/sign-in`: there is no "New to Tuckaway? Create an account" line. Open `https://<app>/sign-in/create`: it says "Sign-ups are closed" and shows no form. Then, in the SQL Editor:
    ```sql
    select public.sign_up_state();                                                            -- open, or closed, full, full_hour, full_day or full_month
    select private.counted_accounts() as counted, accounts_max from private.account_limits();  -- your accounts, and 30
    select tgname from pg_trigger where tgrelid = 'auth.users'::regclass and tgname = 'sign_up_claim';  -- one row
    ```
    The first should give `open` (the app's own switch is what keeps sign-ups closed); `closed` while USE-108's latch is set (`select closed_at from private.capacity;` shows a time); `full` if you already hold 30 accounts; and `full_hour`, `full_day` or `full_month` while new accounts have used their share of the sign-in emails (USE-104). Anything else, or an error, means a migration is missing: tell the team.
29. **No readable copy of saved content is left** (USE-143, threats 217 and 237). In the SQL Editor run:
    ```sql
    select title from item_content limit 1;
    ```
    It should answer `column "title" does not exist`: the readable columns are gone. Any other answer, rows or none, means they are still there: tell the team. Then save a throwaway link, note and picture, and find each by a word it holds and by one it doesn't but means much the same (health checks 25, 26 and 27). In the dashboard, the Table Editor shows only bytes in the `*_sealed` columns of `items` and `item_content`, and Storage > `items` > your account's id holds files that don't open as pictures. Delete the three afterwards.
30. **The capacity check runs, and warns** (USE-108, threat 235). After a scheduled run, in the SQL Editor:
    ```sql
    select checked_at, closed_at, closed_for, pg_size_pretty(db_bytes), pg_size_pretty(storage_bytes), pg_size_pretty(egress_bytes), cycle_day from private.capacity;
    ```
    `checked_at` is within the last 30 minutes, `closed_at` and `closed_for` are empty, the database and storage sizes are close to the Usage page's, and `cycle_day` is your billing cycle's first day. Your Healthchecks check `capacity` shows "up". Anything else: see "Free-plan limits, and sign-ups that close by themselves", or tell the team.
31. **No session downloads a file straight from storage** (USE-133, threats 239 and 207). Pictures reach a browser only through the app's image route, which reads them with the secret key, so one account can't use up the project's storage egress. Use the `access_token` from your session cookie (as in step 11) and one of your own images' paths, as in health check 20 (`IMAGE_PATH='<your id>/<item id>.png'`). First, in SQL Editor:
    ```sql
    select policyname from pg_policies where schemaname = 'storage' and permissive = 'RESTRICTIVE' order by 1;
    ```
    It should list four rows, `items_files_no_direct_reads` among them (with the nine `*_guard` policies of `public`, thirteen in all, as in step A3). Then ask storage for your own file with your own session, by both routes:
    ```sh
    curl -s "https://<project ref>.supabase.co/storage/v1/object/authenticated/items/$IMAGE_PATH" \
      -H "apikey: <publishable key>" -H "authorization: Bearer <access token>" | head -c 200; echo
    curl -s "https://<project ref>.supabase.co/storage/v1/object/items/$IMAGE_PATH" \
      -H "apikey: <publishable key>" -H "authorization: Bearer <access token>" | head -c 200; echo
    ```
    Each should print a short JSON error that says "not found" (such as `{"statusCode":"404","error":"not_found","message":"Object not found"}`), and no bytes of a file. Then look the file up, which the app's image saves still do with your session:
    ```sh
    curl -s -o /dev/null -w '%{http_code}\n' "https://<project ref>.supabase.co/storage/v1/object/info/items/$IMAGE_PATH" \
      -H "apikey: <publishable key>" -H "authorization: Bearer <access token>"
    ```
    It should print `200`. Then, in the app: save a made-up picture with the add button, open it on its own page, start an export and cancel it once its images are counted, and delete a test image item. Each should work as before. If either download prints file bytes, the guard is not there: tell the team. If the look-up does not print `200`, or one of the app's steps fails, the hosted storage names an operation differently: put things back at once (see "USE-133" under "Upgrade notes") and tell the team.
32. **The security check** (USE-103, threats 229, 230 and 238). After step 7 of "The security check (USE-103)":
    1. On your computer and on your phone, open `https://<app>/sign-in` and sign in with an email code. Most of the time nothing about the check shows. If Cloudflare's box shows, tick it, then press "Send code".
    2. In the browser's console (computer), there is no line about the content security policy. In Vercel's logs there is no `bot check` line.
    3. Ask Supabase directly for a code, without a token. It should answer `{"code":400,"error_code":"captcha_failed",…}`, and no email should arrive:
       ```sh
       curl -s -X POST "https://<project ref>.supabase.co/auth/v1/otp" \
         -H "apikey: <publishable key>" -H "Content-Type: application/json" -d '{"email": "<your address>", "create_user": false}'
       ```
    4. Run `pnpm hosted:auth <project ref>`: it shows `security_captcha_enabled: true`, `security_captcha_provider: "turnstile"` and `security_captcha_secret: set`.

33. **Each account's image allowance is in place** (USE-166, threat 240). In the SQL Editor:
    ```sql
    select account_budget_mb from private.capacity;
    ```
    It shows your number, `300` unless you changed it. Then run the "who is near it" query under "Each account's image allowance": it prints `0` and `0`, unless someone really is near. Then, in the app: home shows your pictures, Settings > Limits shows a fourth row, "Image allowance", with "of 300 MB", and saving a made-up picture and opening it on its own page both work. Health check 30's capacity line is still as it should be (`closed_at` empty, the check "up"). Anything else: tell the team.
34. **Sign-in email records go after 40 days** (USE-99, threat 231). In the SQL Editor:
    ```sql
    select count(*) from private.sign_in_emails where sent_at < now() - interval '40 days';
    ```
    It gives `0`, or at most the few records that turned 40 days old since the last scheduled run. Run it again after the next scheduled run, within 30 minutes: then those are gone. A number that does not go down means each run's removal is failing. Nothing else shows that, because the capacity check carries on without it and its log line and ping are as before: tell the team.
35. **Signing in no longer waits for the browser's cache, and the cache is still emptied after a sign-out** (USE-173, threats 208 and 244). On your computer:
    ```sh
    curl -si https://app.usetuckaway.com/sign-in | grep -i '^clear-site-data' || echo "no clear-site-data"
    curl -si -X POST -H "Origin: https://app.usetuckaway.com" -H "Sec-Fetch-Site: same-origin" \
      -b "__Host-tuckaway-pictures-cached=1" https://app.usetuckaway.com/api/session/clear-cache | grep -i '^HTTP\|^clear-site-data'
    ```
    The first prints `no clear-site-data`. The second prints a `204` line and `clear-site-data: "cache"`, which shows Vercel passes the header on. Then, in the Chrome you use every day: sign in, and the authenticator-code page shows within 2 seconds of entering the email code. Open home so your pictures show, then sign out: the sign-in page shows at once, and in DevTools (Network) a `clear-cache` request is pending for up to about 30 seconds and then answers 204. Anything else: tell the team.
36. **Every account's key is under the main key** (USE-142, threat 236). In the SQL Editor:
    ```sql
    select kek_id, count(*) from account_keys group by kek_id;
    ```
    One row, with your main key's id (`k1` unless you have replaced it). While you are replacing the main key, the old id's count falls by up to 50 every 15 minutes until only the new id is left: that is when you may switch (step 3 of "Replacing the main key"). If the old id's count stops falling above 0 while the next key is set, and the scheduled run's `rewrap` line says `"outcome":"rewrap_failed"`, those rows do not open with the old key and will never move: follow step 3 for them, and do not switch until they are gone. Any other id, or two ids when you are not replacing it, means some accounts' saves fail: tell the team. In Vercel's logs there should be no `content_key refused` line.
<!-- Health check 37 is kept for work in progress elsewhere; these are 38 to 42 so that the references to them hold. -->

38. **The bucket, the lock and the account** (USE-47, decision 152 and question 160). In step 3 of "Backups (USE-47)", while the master key is authorized, run `b2 bucket get <your-backup-bucket>`. It should show `"bucketType": "allPrivate"`, default encryption `SSE-B2`, `"isFileLockEnabled": true` with a default retention of mode `governance` for 30 days, and exactly two lifecycle rules: `o/` with `daysFromHidingToDeleting` 30 and no `daysFromUploadingToHiding`, and `runs/` with `daysFromUploadingToHiding` 30 and `daysFromHidingToDeleting` 1. In the B2 web console, the account shows no payment method, and Caps & Alerts shows the storage used, under 10 GB.
39. **The two keys can do only what they should** (threats 140 and 247). In step 3, with the master key authorized, `b2 key list --long` shows `tuckaway-backup-writer` with exactly `listFiles, writeFiles` and `tuckaway-backup-restore` with exactly `listBuckets, listFiles, readFiles`, each restricted to your bucket and with no name prefix, and no other key but the master key. The writer key is on Vercel and nowhere else; the restore key is in your password manager and on paper, with the age key.
40. **The backup role on the hosted project** (threat 141). In the SQL Editor:
    ```sql
    select rolcanlogin, rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls, rolconnlimit, rolconfig
      from pg_roles where rolname = 'tuckaway_backup';
    select table_schema, privilege_type, count(*) from information_schema.role_table_grants
     where grantee = 'tuckaway_backup' group by 1, 2 order by 1, 2;
    select count(*) from pg_auth_members where member = 'tuckaway_backup'::regrole;
    ```
    The first shows `true`, then `false` five times, then `true` and `2`, and the settings `default_transaction_read_only=on`, `statement_timeout=120s` and `idle_in_transaction_session_timeout=30s`. The second shows two rows, both `SELECT`: `public`, with as many as `public` has tables and views, and `supabase_migrations` with 1. The third shows `0`. Then, from your computer, log in through the pooler as the role, with the certificate file and the password from step 4:
    ```sh
    psql "postgresql://tuckaway_backup.<project ref>@<pooler host>:5432/postgres?sslmode=verify-full&sslrootcert=<certificate file>" \
      -c "select count(*) from backup.accounts();" \
      -c "select count(*) from auth.users;"
    ```
    The first prints a number; the second fails with `permission denied for schema auth`. If the login fails with a certificate error, stop and report it on USE-47: don't turn the check off.
41. **The first backup** (decisions 151 and 153). After the deployment with the settings, wait for the next scheduled time (01:20, 07:20, 13:20 or 19:20 UTC), or run one: `read -rs C; printf 'authorization: Bearer %s\n' "$C" | curl -s -X POST -H @- https://<app>/api/backup/run; unset C`, which can take up to 5 minutes. Paste the cron secret when the shell waits, and press Enter. It answers `"outcome":"ok"`, `"triggers":"ok"`, `"signInVersion":"ok"` and `"snapshot":true`, and Vercel's Logs show the same in a `backup_run` line; a second call at once answers `already_done`. `"signInVersion"` with `moved:` and a newer version means the live sign-in service has moved past the release the team last read: report it as "The sign-in service's version", under "What a run reports", says. The Schedules tab shows `backup`, and Healthchecks shows a ping on the `backup` check. In the B2 web console, Browse Files shows `runs/` with one snapshot and `o/` with the objects; open one file under `o/`: its details show Object Lock `governance` until about 30 days from now. That proves the bucket's default lock applies to the run's uploads, which send no lock of their own. On the day this passes, and not before, the site changes to the version that says backups are running (see the start of "Backups (USE-47)"). If the first backup fails, the site waits.
42. **The restore drill, with the real backup** (decision 71, threats 142 and 286). Within a week of the first backup, and then every 3 months, on your computer, in a local stack of its own (USE-233). Two or more days before, save a note in your own account, and delete it the day before.
    1. Run it only when no coding agent is working on the computer and `docker ps` shows no other local stack: stop each one from its own checkout with `pnpm db:stop`, which keeps its data. Every checkout's `supabase/config.toml` names the same stack, `project_id` `tuckaway` with the API on 54321 and the database on 54322, and on this computer that is the stack the coding agents share. From a checkout that still names it, starting a stack would join that one, emptying it would wipe it, the restore would put every account where the agents' tests reach it, and stopping it without its data would delete it. Even in a stack of its own, every account is open to whatever runs on the computer until step 10 deletes it.
    2. Make a fresh checkout of the deployed commit. Don't copy `.env.local`, any other `.env` file or a `bunfig.toml` into it. `pnpm backup:drill` refuses each, and names it, because the CLI loads every variable in an `.env` file and runs a `bunfig.toml`'s `preload`, whatever the drill passes it. In the shell you run the drill from, unset `DOCKER_HOST`, `DOCKER_CONTEXT` and `DOCKER_CONFIG` if they're set. Then run `docker context ls`. The line marked `*` is the context the drill will use, and its address must start with `unix://`: a socket on this computer. The drill checks the same, whatever the context is called. The drill runs the CLI and Docker with only `PATH` and `HOME` from your shell, with the CLI's usage reports off (`DO_NOT_TRACK=1`), and with `DOCKER_HOST` set to the socket it checked. `scripts/backup-drill.mjs` gives the reasons.
    3. In its `supabase/config.toml`, set `project_id = "restore-drill"`, change each port from 54320 to 54329 to the same number from 58320 to 58329, and change 8083 to 58083, as the made-up drill's step 1 does.
    4. `pnpm install`.
    5. `pnpm backup:drill check`. It must print `The drill's stack: project_id restore-drill, the API on 58321 and the database on 58322.` and `Docker's current context is a socket on this computer.` It warns if another local stack is running: then go back to step 1. It stops, and says why:
       - while the file still names the shared stack's `project_id` or one of its two ports;
       - while the checkout holds an `.env` file or a `bunfig.toml`;
       - while the shell sets `DOCKER_HOST`, `DOCKER_CONTEXT` or `DOCKER_CONFIG`;
       - while Docker's current context isn't a socket on this computer;
       - or while anything of an earlier drill is left.
    6. `pnpm backup:drill start`, which starts the stack as `pnpm db:start` does, on a Docker network of its own that publishes its ports on 127.0.0.1. Then `pnpm db:ports` must pass, because the stack is about to hold every account.
    7. `pnpm backup:drill reset`, which empties the drill's database and applies the migrations.
    8. Run step 3 of "Restoring from a backup" with the restore key, your age key and one of the main key's offline copies, with `--db postgresql://postgres:postgres@127.0.0.1:58322/postgres --api http://127.0.0.1:58321` and the drill stack's service role key (`pnpm exec supabase status` shows it) as `SUPABASE_SECRET_KEY`, first with `--at <a snapshot from the hours before you deleted the note> --check`: it must print `Deletions taken from snapshot <the newest stamp>.` and at least 1 item left out as deleted after the snapshot, and load nothing (USE-178). Before it reads a key, the tool refuses with `local_target_refused` a target on this computer that isn't this checkout's own stack, and the shared stack's ports on any host. Then run it without `--at` and `--check`: it must print `Main-key check passed.` and `Result: complete.`, with the snapshot's counts. Don't start the app on that stack with the live main key.
    9. Record the date and the counts on USE-47, and alternate the main key's copy each time, so both are proven.
    10. `pnpm backup:drill stop`, even if a step failed. It deletes the drill's stack with its data, and its Docker network, then shows that nothing is left: it must end with `Nothing of the drill's stack is left`. Then delete the two key files you made for the drill, the age key's and the main key's, and empty the bin.
    11. Start the stacks you stopped in step 1 again, each from its own checkout with `pnpm db:start`.

    If the drill stops partway, run `pnpm backup:drill stop` before anything else.

43. **Small copies of pictures are in place** (USE-115, threats 250 to 252). In the SQL Editor:
    ```sql
    select count(*) filter (where kind = 'image') as images,
           count(*) filter (where small_file_path is not null) as small_copies,
           count(*) filter (where small_file_path is not null and not exists (
             select 1 from storage.objects o where o.bucket_id = 'items' and o.name = i.small_file_path)) as missing
      from public.items i;
    ```
    `missing` is `0`, and `small_copies` is at most `images`. It shows counts only, no account or item. Then, on your phone: save a picture with the add button and reload home: its row shows the picture. Open an older picture's page, go back and reload: its row shows it too. In Chrome on your computer, open home with DevTools (Network, "Img", "Disable cache") and reload: every picture's request ends in `?size=small`, none is over 61 kB, and 30 come to less than 2 MB. Settings' "Image allowance" figure grows by about the size of what loaded, not 256 KB a picture. Anything else: tell the team.

44. **The invitation to the Play test (USE-174).** After setting both links and redeploying. You need two accounts that haven't closed it, each with at least one item; `pnpm owner:create` makes a second. It can't be the review account while the review code is set (USE-110): the invitation never shows there.
    - On an Android phone, in a Chrome tab, signed in as the first: home shows the invitation under the search box, with the group link first and the Play link second. Typing in search hides it; clearing the box brings it back.
    - The group link opens your group in a new tab. Back in Tuckaway, a line under it says to go on to the next step. Reload: the invitation is still there.
    - The Play link opens Google's opt-in page for your package in a new tab. Back in Tuckaway, "No thanks" has gone and a line under the links says the invitation won't show again. Reload: gone. The same account in the app installed from Chrome, on another device, or after clearing the site's data and signing in again: still gone.
    - Signed in as the second, in the app installed from Chrome: it shows. "No thanks" replaces it at once with a line saying it won't show again. Reload: gone.
    - On a computer and on an iPhone it never shows.
    - Vercel's logs hold no line starting `PLAY_TEST_`.
    - To end it, blank `PLAY_TEST_OPT_IN_URL` and redeploy: nobody sees it.

<!-- Health check 45 is kept for work in progress elsewhere; this one is 46 so that the references to it hold. -->

46. **An import leaves the day's last 10 for other saves** (USE-189, threats 205 and 108). In the SQL Editor:
    ```sql
    select private.import_cap(l.items_per_day) as import_cap, l.items_per_day from private.account_limits() l;
    select prosrc like '%TI005%' as cap_checked from pg_proc where oid = 'private.items_after_insert()'::regprocedure;
    ```
    The first query shows `40` and `50` (or, beside your own daily number, four fifths of it rounded down). The second shows `true`. Then, signed in, open the import page and choose 45 made-up screenshots, but don't import them. The page should say that only 40 of these fit today (fewer if you saved anything today) and that the last 10 are kept, and the button should say "Import 40 images" (or the smaller number). Choose again to leave. If anything else shows, tell the team.

47. **Pictures are counted before storage is asked** (USE-183, threats 258 and 259). Use your own account, with at least one picture saved. In the SQL Editor, with your address, find your newest picture and your image count:
    ```sql
    select i.id as item_id, private.object_bytes(o.metadata) as bytes, o.metadata->>'eTag' as etag,
           ceil(private.object_bytes(o.metadata) / 262144.0) as units
      from public.items i join storage.objects o on o.bucket_id = 'items' and o.name = i.file_path
     where i.user_id = (select id from auth.users where email = '<your address>') and i.kind = 'image'
     order by i.created_at desc limit 1;
    select month_units from private.request_counts
     where user_id = (select id from auth.users where email = '<your address>') and kind = 'image';
    ```
    The first gives one row, with `bytes` above 0 and an `etag`; the second your `month_units` (no row means `0`).
    1. In a private window, with the developer tools' Network panel open, sign in and open `https://<app>/items/<item_id>`. The picture's request, `/api/items/<item_id>/image`, answers `200`, and its `ETag` header is the `etag` above (the same hash; quotes and a `W/` in front don't matter).
    2. Run the second query again: `month_units` has grown by at least `units`. Other pictures shown on the way add their own.
    3. In the same window's Console, on that page, run `(await fetch('/api/items/<item_id>/image', { headers: { 'If-None-Match': '<ETag>' } })).status`, with the picture's `ETag` header from step 1 as it came, quotes included. It prints `304`, which the database decided without asking storage. Run the second query again: `month_units` hasn't changed.
    4. In Vercel's logs, search for `range_ignored` and for `file_changed`: there should be neither.

    If the picture doesn't show, or step 3 doesn't print `304`, redeploy the previous production deployment in Vercel and tell the team; the database can stay as it is. If `range_ignored` appears, tell the team: storage is then sending whole files whatever the app asks for, and threat 258's residual applies.

48. **Google Play's review sign-in (USE-110, threats 196 and 260 to 263).** After setting both review settings and redeploying (step 6 of "Google Play's review sign-in (USE-110)"), on your phone, in a private tab:
    1. Type the review address, tap "Send code", then type the review code in the "10-digit code" box and tap "Sign in". Home opens with the sample items and, under the search box, "This is a shared review account".
    2. In Settings, "Create a token", "Turn on" for the authenticator app and "Delete account" each have a line in their place. Sign out.
    3. Type your own address, tap "Send code", and type the review code. It must say "Enter the 10-digit code from the email." Close the tab.
    4. In Vercel's logs there is a line `{"source":"auth","event":"review_sign_in","outcome":"signed_in"}` from step 1, with nothing else in it: no address and no code. Step 3 adds no such line.

    If step 1 doesn't sign in, see "If Google says it couldn't sign in". If step 3 signs you in, or a log line holds the code or the address, blank `REVIEW_ACCOUNT_CODE`, redeploy and tell the team.

49. **A page that can't be read shows as saved** (USE-207, threats 267 to 269).
    1. In the SQL Editor, run:
       ```sql
       select c, private.read_failure(c, 1, 5) from unnest(array['http_refused', 'http_not_found', 'unsupported_content_type', 'port_not_allowed', 'empty_note', 'http_unavailable', 'http_status', 'ai_error']) as c;
       ```
       It answers `refused`, `gone`, `unsupported`, `not_allowed`, `missing`, `unreachable`, `refused`, then nothing.
    2. Run:
       ```sql
       select private.read_failure('http_status', 5, 5);
       ```
       It answers `unreachable`.
    3. Run:
       ```sql
       select count(*) from public.items where read_failure is not null and status <> 'failed';
       ```
       It answers `0`.
    4. In the app, with "Don't analyze new items" off, save `https://example.com:8443/`. Tuckaway never opens that port, so nothing is sent.
    5. Shortly after, home shows the link as saved, with no red. Its page says Tuckaway doesn't open addresses like this one and trying again won't help, and shows no Try again.
    6. Delete it.

    If step 1, 2 or 3 answers anything else, or the page shows red or a Try again, redeploy the previous production deployment in Vercel and tell the team; the database can stay as it is.

50. **A form on another website never saves without asking** (USE-212, threats 98, 194 and 270). You need an Android phone with the app installed and signed in, and a computer on the same Wi-Fi.
    1. On the computer, run `node scripts/share-check.mjs --app https://<app>`. It prints an address on your network. If the computer asks whether Node may accept incoming connections, allow it.
    2. On the phone, open that address in Chrome, in a normal tab. Run each test in turn: press its button, or for G and I tap its link; for F, choose any screenshot first. After each, note whether the page opened in the tab or in the app, and its heading, then come back.
    3. Pass: no test shows "Saved". Each ends at "Save this to Tuckaway?" (press Discard) or "This wasn't saved". Vercel's logs show no `capture` line for them.
    4. Share a link from Chrome's Share menu, and a screenshot from the gallery, to Tuckaway: each shows "Saved" with no other press. Delete both.
    5. Stop the script with Ctrl+C.

    Run it after deploying USE-212 and after installing each new Android build, in each Tuckaway app on the phone. If a test shows "Saved": delete the item, turn off "Open supported links" for Tuckaway on that phone (Settings, Apps, Tuckaway, Open by default), and tell the team.

51. **A shared link whose page can't be read shows the title Chrome sent** (USE-209, threat 273). You need an Android phone with the app installed and signed in, "Don't analyze new items" off.
    1. With Chrome's remote debugging (on the computer, `chrome://inspect`), share a page from Chrome to Tuckaway and look at the share page's form fields: `title` holds the page's title. If it doesn't, stop here and tell the team.
    2. Share a page whose site serves browsers but turns Tuckaway away (one that answers it 403 or 404). Once its row says the page couldn't be read, the row and the item page show the page's title as Chrome sent it, and the item page's address line shows the address. A word search for a word in that title, and not in the address, finds it.
    3. Share a readable page, such as `https://example.com/`. Once it is read, its row shows the page's own title. In the SQL Editor, `select shared_title_sealed from public.items where id = '<its id>';` gives null. The id is the last part of its page's address.
    4. Export everything: in `items.json`, `sharedTitle` is set for the item from step 2 and null for the one from step 3.
    5. Delete both.

    If step 2 shows the address, or step 3 the shared title, tell the team; the database can stay as it is.

### Phones

- **Android** (USE-22, USE-74, USE-212). Run these steps on the deployed address, in the app installed from Chrome or from Google Play:
  1. Chrome offers to install; the app opens from the home screen in its own window, with its name and icon.
  2. Tuckaway is in the share sheet for a link (from Chrome and from another app), plain text (a notes app) and a screenshot (Photos). Each saves with no typing and no tap after choosing Tuckaway, says "Saved", and the item is in the list next time.
  3. Which fields Chrome fills for a link share (`url` or `text`).
  4. A share launch saves at once, and a form on another site never does: run health check 50. Threats 98 and 194 rest on this.
  5. In airplane mode a share says "Not saved", never "Saved".
  6. Signed out, a share leads to sign-in and nothing is saved until then.
  7. Sharing two pictures at once is refused.
  8. What Back does after "Saved".

  Where they were run on the project's own copy, and what is still open:

  | Step | The app from Google Play, on a phone (Android 17, 21 December 2026) | A copy installed from Chrome, on an emulator (Android 17, Chrome 145, 28 December 2026) |
  |---|---|---|
  | 1 | Passed: its own window, no address bar, the right icon | Passed: installed from Chrome's menu, its own window, no address bar. Open: its name and icon on the home screen |
  | 2 | Passed: a link from Chrome, text from a notes app, a screenshot from the gallery. Open: a link from another app | Passed: a link from Chrome, a screenshot from the Files app. Open: a link from another app, and text |
  | 3 | See below | Open |
  | 4 | Passed | Passed |
  | 5 | Passed | Open |
  | 6 | Passed | Open |
  | 7 | Passed | Open |
  | 8 | Back goes to the list | Open |

  Step 3 was recorded on the same phone on 26 December 2026, without the installed copy's kind: for a link from Chrome's own Share menu, the address comes in `text`, `url` is empty and `title` is the tab's title. The app built on the owner's computer, before it was on Google Play, passed steps 5, 7 and 8 on that phone on 20 December 2026, and step 4 the day after. For a copy installed from Chrome, no check on a real phone is recorded.
- **iPhone:** Phase 2 (USE-23).

## Upgrade notes

Newest first. Dates in these notes are UTC.

**Catching up an older copy.** If your copy is several versions behind, apply the notes oldest first, from the bottom of this section up. A push from `main` lists every migration your project lacks at once, and deploying `main` brings the newest version, which needs all of them. So read each note before you push, and do what it asks before its push. Then push, then deploy `main` straight after, whatever order a note gives for its own version: a note's order is for a copy one version behind. Then run each note's checks.

### USE-398: every account's large writes have a pace limit

The migration is `20261223220000_write_pace.sql`. Everyone shares one database, and it limits how fast one account can write there: 6 MB at once, then 100 KB a minute. It adds 128 small counters, four functions, and one trigger on each of the six tables a signed-in person writes to, and one on the sign-in service's table of authenticator apps. It also holds a picture's file path to 128 bytes; the app's own have at most 78. It replaces `private.file_limit_check`, with the same trigger, rights and grants. It adds no table or column. With it, a session can revoke a capture token but not delete its row; Settings works as before. **Merge first, then push from `main` the same day.** If you run your own copy, push on the day you take this version, and before you open sign-ups: it adds a limit for each account. Until the push, the app works as before, without the limit, and a backup run says in its `"triggers"` field that `a_write_pace` is missing.

**If you run your own copy and use GraphQL:** the migration removes the `pg_graphql` extension if your project has it, because Tuckaway doesn't use it. If something of your own uses it, that stops working with the push.

1. **Merge.** The team merges the pull request, and Vercel deploys it within a few minutes. No Vercel setting is needed.
2. **Push, from `main`,** in the repository's folder on your computer, in your own Terminal, straight after the deploy. If the USE-242 note below isn't done yet, run its step 2 check first. If the USE-262 note below isn't done yet and the backup's check sent its `signInVersion` emails within the last day, as "The sign-in service's version" describes, don't push: tell the team, which reads the new release first. Otherwise run the first line, then the second:
   ```sh
   git fetch origin && git switch main && git pull --ff-only && pnpm install
   pnpm exec supabase db push --remote
   ```
   It asks for the database password and lists the migrations to apply: `20261223220000_write_pace.sql`, with the USE-395 note's `20261223210000_account_record_bounds.sql` before it if that note below isn't done yet, the USE-209 note's `20261223180000_shared_title.sql` before both if that note isn't done yet either, the USE-336 note's `20261223170000_status_requests.sql` before all three if that note isn't done yet either, the USE-262 note's `20261223150000_stop_in_deletion_order.sql` before all four if that note isn't done yet either, the USE-222 note's `20261223140000_remove_authenticator.sql` before all five if that note isn't done yet either, the USE-301 note's `20261223130000_plain_address.sql` before all six if that note isn't done yet either, and the USE-242 note's `20261223120000_flow_state_account_exists.sql` before all seven if that note isn't done yet either. They can all go in this one push. Then answer yes, and for each of those that was in the list, do its note's steps after the push too: steps 3 and 4 of USE-395's, steps 3 and 4 of USE-209's, step 3 of USE-336's, step 3 of USE-262's, step 3 of USE-222's, step 3 of USE-301's, and steps 4 and 5 of USE-242's.
   - If it lists any other migration, answer no. If that one belongs to another change that has merged and whose note you haven't done yet, do that note first, then start this one again; otherwise tell the team.
   - If it stops with `Remote migration versions not found in local migrations directory`, or says a migration would be inserted before the last one applied, **run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`, and never add `--include-all`. Tell the team.
   - If it stops with anything else, tell the team.
3. **Check it took,** in the SQL Editor:
   ```sql
   select (select count(*) from pg_class where relnamespace = 'private'::regnamespace and relkind = 'S' and relname like 'write\_pace\_%') as counters, (select count(*) from pg_trigger where tgname = 'a_write_pace' and tgenabled = 'O') as tables, has_table_privilege('authenticated', 'public.capture_tokens', 'DELETE') as deletes_tokens;
   ```
   This gives one row with `128`, `7` and `false`. If it gives anything else, tell the team. Then run the second SQL check of step A3 again (health check 10): it gives fourteen rows, `a_write_pace` first. Then save a note in the app: it saves as before.
4. **To undo it in practice,** nothing in the app needs it: the previous production deployment works with the new database. The migration's first lines say how to put the database back.

- **What changes.** In normal use, nothing: 50 saves with everything at its longest, 40 pictures and 20 of the largest edits, one after another, stay within the 6 MB. Someone who writes more than that at once is asked to wait a minute and try again, and an import waits by itself. Revoking a token, deleting an item, signing out and deleting the account still work then.

### USE-395: every kind of record an account can add has an upper bound

The migration is `20261223210000_account_record_bounds.sql`. It holds what one account can keep in the shared database to an upper bound, for every kind of record. It replaces five functions, each with the same arguments, answers, rights and grants, and one trigger on storage's files. It adds three functions of its own and one trigger on `auth.users`. It adds no table, column or policy, and removes nothing when it is applied. **Merge first, then push from `main` the same day.** If you run your own copy, push on the day you take this version, and before you open sign-ups. Until the push, the app works as before, without the bounds, and a backup run says in its `"triggers"` field that `account_details_bounded` is missing and `items_file_limit` changed.

1. **Merge.** The team merges the pull request, and Vercel deploys it within a few minutes. No Vercel setting is needed.
2. **Push, from `main`,** in the repository's folder on your computer, in your own Terminal, straight after the deploy. If the USE-242 note below isn't done yet, run its step 2 check first. If the USE-262 note below isn't done yet and the backup's check sent its `signInVersion` emails within the last day, as "The sign-in service's version" describes, don't push: tell the team, which reads the new release first. Otherwise run the first line, then the second:
   ```sh
   git fetch origin && git switch main && git pull --ff-only && pnpm install
   pnpm exec supabase db push --remote
   ```
   It asks for the database password and lists the migrations to apply: `20261223210000_account_record_bounds.sql`, with the USE-209 note's `20261223180000_shared_title.sql` before it if that note below isn't done yet, the USE-336 note's `20261223170000_status_requests.sql` before both if that note isn't done yet either, the USE-262 note's `20261223150000_stop_in_deletion_order.sql` before all three if that note isn't done yet either, the USE-222 note's `20261223140000_remove_authenticator.sql` before all four if that note isn't done yet either, the USE-301 note's `20261223130000_plain_address.sql` before all five if that note isn't done yet either, and the USE-242 note's `20261223120000_flow_state_account_exists.sql` before all six if that note isn't done yet either. They can all go in this one push. Then answer yes, and for each of those that was in the list, do its note's steps after the push too: steps 3 and 4 of USE-209's, step 3 of USE-336's, step 3 of USE-262's, step 3 of USE-222's, step 3 of USE-301's, and steps 4 and 5 of USE-242's.
   - If it lists any other migration, answer no. If that one belongs to another change that has merged and whose note you haven't done yet, do that note first, then start this one again; otherwise tell the team.
   - If it stops with `Remote migration versions not found in local migrations directory`, or says a migration would be inserted before the last one applied, **run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`, and never add `--include-all`. Tell the team.
   - If it stops with anything else, tell the team.
3. **Check it took,** in the SQL Editor. This gives one row with `true`:
   ```sql
   select bool_and(has_table_privilege('postgres', t, 'DELETE') and has_table_privilege('postgres', t, 'UPDATE')) as clean_up from unnest(array['auth.refresh_tokens', 'auth.mfa_challenges', 'auth.flow_state', 'auth.sessions']) t;
   ```
   If it is `false`, tell the team: the clean-up of old sign-in records in the 15-minute run then does nothing, or only a part, and says nothing. Then run the second SQL check of step A3 again (health check 10): it gives exactly the rows that step names, `account_details_bounded` among them.
4. **Check the clean-up,** 20 minutes after the push, when a run has followed it. This gives one row with `0` three times:
   ```sql
   select (select count(*) from auth.refresh_tokens t where t.session_id is not null and t.updated_at < now() - interval '25 hours' and (t.revoked and exists (select 1 from auth.refresh_tokens n where n.session_id = t.session_id and n.revoked and n.id > t.id) or not t.revoked and exists (select 1 from auth.refresh_tokens n where n.session_id = t.session_id and not n.revoked and n.id > t.id offset 19))) as renewals, (select count(*) from auth.mfa_challenges c where c.created_at < now() - interval '25 hours') as checks, (select count(*) from auth.flow_state f where f.created_at < now() - interval '25 hours') as sign_ins;
   ```
   If any isn't `0`, run it again 15 minutes later. If it still isn't, tell the team.
5. **To undo it in practice,** nothing in the app needs it: the previous production deployment works with the new database. The migration's first lines say how to put the database back.

- **What changes.** In normal use, nothing. In Settings, a revoked token that saved nothing still in the library goes once 20 newer ones have been revoked and another token is created. Someone who starts more than 100 imports in 8 days that save nothing is told to wait about a week.

### USE-209: a shared link whose page can't be read keeps the title the sharing app sent

**Before the merge: the privacy policy.** From this deploy on, Tuckaway keeps the page title an app sends with a shared link. Publish the privacy policy's new row for it (USE-209, plan section 8) before the pull request merges.

**Push first, from the pull request's branch, then merge** (as USE-207 was). The migration is `20261223180000_shared_title.sql`. It adds `items.shared_title_sealed`, a sealed column for a link only, which a signed-in session may write when saving a link and nobody may change. It changes `complete_enrich_job`, which now deletes the title when it stores a reading, and makes `search_sealed_items` again, with the same arguments, the same grants and two more columns in its answer, `read_failure` and `shared_title_sealed`. It adds no table, policy or function.

**Why the app on `main` keeps working on the new database.** The app on `main` never reads or writes the new column, calls both functions with the same arguments as before, and drops the search function's two new columns. The new app reads the column, so it can't list items on the old database: never merge first.

1. **Push only when the pull request says its branch is up to date with `main`,** from the repository's folder on your computer. If the USE-242 note below isn't done yet, run its step 2 check first. If the USE-262 note below isn't done yet and the backup's check sent its `signInVersion` emails within the last day, as "The sign-in service's version" describes, don't push: tell the team, which reads the new release first. Otherwise run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/use-209-shared-title && pnpm install && pnpm exec supabase db push --remote
   git switch main && pnpm install
   ```
   It asks for the database password and lists the migrations to apply: `20261223180000_shared_title.sql`, with the USE-336 note's `20261223170000_status_requests.sql` before it if that note below isn't done yet, the USE-262 note's `20261223150000_stop_in_deletion_order.sql` before both if that note isn't done yet either, the USE-222 note's `20261223140000_remove_authenticator.sql` before all three if that note isn't done yet either, the USE-301 note's `20261223130000_plain_address.sql` before all four if that note isn't done yet either, and the USE-242 note's `20261223120000_flow_state_account_exists.sql` before all five if that note isn't done yet either. They can all go in this one push. Then answer yes, and for each of those that was in the list, do its note's steps after the push too: step 3 of USE-336's, step 3 of USE-262's, step 3 of USE-222's, step 3 of USE-301's, and steps 4 and 5 of USE-242's.
   - If it lists any other migration, answer no. If that one belongs to another change that has merged and whose note you haven't done yet, do that note first, from `main`, then start this one again; otherwise tell the team.
   - If it stops with `Remote migration versions not found in local migrations directory`, or says a migration would be inserted before the last one applied, the branch lacks a migration the hosted project has. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`, and never add `--include-all`. Tell the team.
   - If it stops with anything else, tell the team.
2. **Until this pull request merges, push nothing from `main`.** The hosted project then holds a migration that `main` lacks, so `db push` from `main` stops with the same message.
3. **Check it took,** in the SQL Editor:
   ```sql
   select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'items' and column_name = 'shared_title_sealed';
   ```
   gives `1`. Tell the team it is applied; the team merges, and Vercel deploys within a few minutes.
4. **After the deploy, run health check 51.**
5. **To undo it in practice,** redeploy the previous production deployment in Vercel. It works with the new database, and the column can stay where it is.

- **What changes now.** A link shared from Chrome on Android and saved at once keeps the page title Chrome sent, sealed with the account's key. If Tuckaway can't read the page, the link shows that title on home and on its own page, and a word search finds it by it; while the page is being read, and once it is read, the link looks exactly as before, and reading it deletes the title. A share that asks first keeps no title, and words shared beside a link are still never the note. The title is never sent to an AI provider, and the export has it as `sharedTitle`.
- **Backups.** Each item's backup fingerprint covers its whole row, so every item's changes once with the new column. The first daily backup after the push copies every item again; for a large library that can take more than one run, each ending `partial`, and the next run goes on from there.

### USE-336: home shows a saved item as ready by itself

The migration is `20261223170000_status_requests.sql`. It lets the request counts take one more kind, `status`: home's asks about its waiting rows (`GET /api/items/status`), so that a row on screen fills in by itself when the worker has read it. It replaces three functions, `private.count_request_units`, `private.delete_account_now` and `private.stop_account`, with their bodies as before except that their lists of kinds name `status` too. Each keeps its arguments, answers, rights and grants. It adds no table, column or policy. **Merge first, then push from `main`.** Until the push, the app's asks are refused with `503 not_ready`, and home doesn't fill a row in by itself, as before.

1. **Merge.** The team merges the pull request, and Vercel deploys it within a few minutes. No Vercel setting is needed: leave `REQUEST_LIMIT_STATUS` blank for the default of 6 asks a minute and 600 a day (see "Request limits for each account").
2. **Push, from `main`,** in the repository's folder on your computer, in your own Terminal. If the USE-242 note below isn't done yet, run its step 2 check first. If the USE-262 note below isn't done yet and the backup's check sent its `signInVersion` emails within the last day, as "The sign-in service's version" describes, don't push: tell the team, which reads the new release first. Otherwise run the first line, then the second:
   ```sh
   git fetch origin && git switch main && git pull --ff-only && pnpm install
   pnpm exec supabase db push --remote
   ```
   It asks for the database password and lists the migrations to apply: `20261223170000_status_requests.sql`, with the USE-262 note's `20261223150000_stop_in_deletion_order.sql` before it if that note below isn't done yet, the USE-222 note's `20261223140000_remove_authenticator.sql` before both if that note isn't done yet either, the USE-301 note's `20261223130000_plain_address.sql` before all three if that note isn't done yet either, and the USE-242 note's `20261223120000_flow_state_account_exists.sql` before all four if that note isn't done yet either. They can all go in this one push. Then answer yes, and for each of those that was in the list, do its note's steps after the push too: step 3 of USE-262's, step 3 of USE-222's, step 3 of USE-301's, and steps 4 and 5 of USE-242's.
   - If it lists any other migration, answer no. If that one belongs to another change that has merged and whose note you haven't done yet, do that note first, then start this one again; otherwise tell the team.
   - If it stops with `Remote migration versions not found in local migrations directory`, or says a migration would be inserted before the last one applied, **run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`, and never add `--include-all`. Tell the team.
   - If it stops with anything else, tell the team.
3. **Check it took,** in the SQL Editor:
   ```sql
   select pg_get_constraintdef(c.oid) like '%''status''%' as kind_allowed, u.prosrc like '%''status''%' as counted, d.prosrc like '%''status''%' as deletion_takes_it, s.prosrc like '%''status''%' as stop_takes_it from pg_constraint c, pg_proc u, pg_proc d, pg_proc s where c.conrelid = 'private.request_counts'::regclass and c.conname = 'request_counts_kind_check' and u.oid = 'private.count_request_units(uuid, text, integer, integer, integer)'::regprocedure and d.oid = 'private.delete_account_now(uuid)'::regprocedure and s.oid = 'private.stop_account(text)'::regprocedure;
   ```
   gives `true` four times. Tell the team it is applied.

- **What changes now.** While home is on screen and a row waits to be read, home asks about it, at most every 10 seconds at first and every 14 minutes after that, and the row turns into its finished row when it is read, without a reload. A screen reader hears one line for it, such as "A page you saved is ready.". Each account's asks count against `REQUEST_LIMIT_STATUS`.
- **Rolling the app back** in Vercel after the push: keep the migration. The older app never counts the `status` kind.

### USE-262: stopping an account completes on its first run

The migration is `20261223150000_stop_in_deletion_order.sql`. It replaces two functions: `private.stop_account`, which now takes its locks in an account deletion's order from the deletion's first step, and `private.refresh_takes_account_first`, the function of the sign-in service's trigger on `auth.refresh_tokens`. Each keeps its argument, answers, rights and grants, and the trigger itself is unchanged. It adds no table, column or policy, and changes no function the app calls, so both orders work, as USE-110's note says. **Merge first, then push from `main`.** Until the push, a stop works as before.

1. **Merge.** The team merges the pull request, and Vercel deploys it within a few minutes.
2. **Push, from `main`,** in the repository's folder on your computer, in your own Terminal. If the USE-242 note below isn't done yet, run its step 2 check first. If the backup's check sent its `signInVersion` emails within the last day, as "The sign-in service's version" describes, don't push: tell the team, which reads the new release first. Otherwise run the first line, then the second:
   ```sh
   git fetch origin && git switch main && git pull --ff-only && pnpm install
   pnpm exec supabase db push --remote
   ```
   It asks for the database password and lists the migrations to apply: `20261223150000_stop_in_deletion_order.sql`, with the USE-222 note's `20261223140000_remove_authenticator.sql` before it if that note below isn't done yet, the USE-301 note's `20261223130000_plain_address.sql` before both if that note isn't done yet either, and the USE-242 note's `20261223120000_flow_state_account_exists.sql` before all three if that note isn't done yet either. They can all go in this one push. Then answer yes, and for each of those that was in the list, do its note's steps after the push too: step 3 of USE-222's, step 3 of USE-301's, and steps 4 and 5 of USE-242's. If the USE-336 note above isn't done yet, its `20261223170000_status_requests.sql` is listed after this one: answer no, and do that note from its step 2 instead. Its push takes this one too.
   - If it lists any other migration, answer no. If that one belongs to another change that has merged and whose note you haven't done yet, do that note first, then start this one again; otherwise tell the team.
   - If it stops with `Remote migration versions not found in local migrations directory`, or says a migration would be inserted before the last one applied, **run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`, and never add `--include-all`. Tell the team.
   - If it stops with anything else, tell the team.
3. **Check it took,** in the SQL Editor:
   ```sql
   select s.prosrc like '%USE-262%' as stop_in_order, r.prosrc like '%USE-262%' as trigger_in_order from pg_proc s, pg_proc r where s.oid = 'private.stop_account(text)'::regprocedure and r.oid = 'private.refresh_takes_account_first()'::regprocedure;
   ```
   gives `true` twice. Tell the team it is applied.

- **What changes now.** Nothing anyone sees, except that a stop completes on its first run.
- **Rolling the app back** in Vercel after the push: keep the migration. The older app calls nothing it changed.

### USE-222: you remove a lost authenticator app by typing the account's address

The migration is `20261223140000_remove_authenticator.sql`. It adds one function, `private.remove_authenticator`, which step 1 of "If you lose your authenticator app" runs with the account's address: it removes the account's authenticator app and ends every session the account has, for exactly one account, and answers why when it changes nothing. It runs with the caller's rights and has no grant, so only the database owner can run it. It adds no table, column, trigger or policy, and the app doesn't call it, so both orders work, as USE-110's note says. **Merge first, then push from `main`.** Until the push, the project has no `private.remove_authenticator`: remove no authenticator app until the push is done.

1. **Merge.** The team merges the pull request, and Vercel deploys it within a few minutes.
2. **Push, from `main`,** in the repository's folder on your computer, in your own Terminal. If the USE-242 note below isn't done yet, run its step 2 check first. Run the first line, then the second:
   ```sh
   git fetch origin && git switch main && git pull --ff-only && pnpm install
   pnpm exec supabase db push --remote
   ```
   It asks for the database password and lists the migrations to apply: `20261223140000_remove_authenticator.sql`, with the USE-301 note's `20261223130000_plain_address.sql` before it if that note below isn't done yet, and the USE-242 note's `20261223120000_flow_state_account_exists.sql` before both if that note isn't done yet either. They can all go in this one push. Then answer yes, and for each of those that was in the list, do its note's steps after the push too: step 3 of USE-301's, and steps 4 and 5 of USE-242's. If the USE-262 note above isn't done yet, its `20261223150000_stop_in_deletion_order.sql` is listed after this one: answer no, and do that note from its step 2 instead. Its push takes this one too.
   - If it lists any other migration, answer no. If that one belongs to another change that has merged and whose note you haven't done yet, do that note first, then start this one again; otherwise tell the team.
   - If it stops with `Remote migration versions not found in local migrations directory`, or says a migration would be inserted before the last one applied, **run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`, and never add `--include-all`. Tell the team.
   - If it stops with anything else, tell the team.
3. **Check it took,** in the SQL Editor. This changes nothing:
   ```sql
   with recursive reach(rel) as (
     select rel from (values ('auth.mfa_factors'::regclass::oid), ('auth.sessions'::regclass::oid)) v(rel)
     union
     select c.conrelid from pg_constraint c join reach r on c.confrelid = r.rel where c.contype = 'f' and c.confdeltype = 'c'
   )
   select private.remove_authenticator('nobody@example.invalid') as answer,
     (select bool_and(has_any_column_privilege(t, 'update')) from unnest(array['auth.users', 'auth.mfa_factors', 'auth.mfa_challenges', 'auth.sessions', 'auth.refresh_tokens', 'auth.mfa_amr_claims']) t)
       and has_table_privilege('auth.mfa_factors', 'delete') and has_table_privilege('auth.sessions', 'delete') as can_remove,
     (select bool_or(has_function_privilege(r, 'private.remove_authenticator(text)', 'execute')) from unnest(array['anon', 'authenticated', 'service_role', 'supabase_auth_admin']) r) as api_can_run,
     (select string_agg(format('%s.%s -> %s (%s)', s.relname, a.attname, d.relname, case c.confdeltype when 'c' then 'cascade' when 'n' then 'set null' when 'd' then 'set default' when 'r' then 'restrict' else 'no action' end), ', ' order by s.relname, a.attname)
        from pg_constraint c join pg_class s on s.oid = c.conrelid join pg_class d on d.oid = c.confrelid join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
       where c.contype = 'f' and c.confrelid in (select rel from reach)) as tables_it_reaches;
   ```
   gives `not_found`, `true` and `false`, and for `tables_it_reaches` exactly:

   `mfa_amr_claims.session_id -> sessions (cascade), mfa_challenges.factor_id -> mfa_factors (cascade), mfa_recovery_code_sets.mfa_factor_id -> mfa_factors (cascade), mfa_recovery_codes.mfa_recovery_code_set_id -> mfa_recovery_code_sets (cascade), refresh_tokens.session_id -> sessions (cascade)`

   `can_remove` says the SQL Editor may remove an authenticator app on the live project, before anyone is locked out and needs it. `tables_it_reaches` lists every table the function's deletes reach, all of which it takes first. If any of the four differs, tell the team, and remove no authenticator app until the team says. Otherwise tell the team it is applied.

- **What changes now.** Nothing anyone sees. A lost authenticator app is removed by the account's address, with the function in step 1 of "If you lose your authenticator app". It never waits for a lock: while the account is being deleted, or is signing in or changing its app at that moment, it stops at once, changes nothing and says to run it again.
- **Rolling it back:** `drop function private.remove_authenticator(text);` in the SQL Editor. After it, remove no authenticator app until the team says. Rolling the app back in Vercel needs nothing: the app calls nothing it adds.

### USE-301: deleting, stopping or restarting an account refuses an address that isn't plain

The migration is `20261223130000_plain_address.sql`. It adds one function, `private.plain_address`, the one check of an address by the rule in "Requests about an account", and has `private.delete_account`, `private.stop_account` and `private.restart_account` call it before they look up any account. Each of the three keeps its argument, answer, caller's rights and grants: for an address that isn't plain, `delete_account` answers `not_plain`, and the other two fail with `That address is not plain.`, and nothing changes. It adds no table, column or policy, and changes no function the app calls, so both orders work, as USE-110's note says. **Merge first, then push from `main`.** Until the push, the three functions work as before, and the project has no `private.plain_address`: act on no request about an account until the push is done.

1. **Merge.** The team merges the pull request, and Vercel deploys it within a few minutes.
2. **Push, from `main`,** in the repository's folder on your computer, in your own Terminal. If the USE-242 note below isn't done yet, run its step 2 check first. Run the first line, then the second:
   ```sh
   git fetch origin && git switch main && git pull --ff-only && pnpm install
   pnpm exec supabase db push --remote
   ```
   It asks for the database password and lists the migrations to apply: `20261223130000_plain_address.sql`, with the USE-242 note's `20261223120000_flow_state_account_exists.sql` before it if that note below isn't done yet. Both can go in this one push. Then answer yes, and if that one was in the list, do steps 4 and 5 of that note too. If the USE-222 note above isn't done yet, its `20261223140000_remove_authenticator.sql` is listed after this one: answer no, and do that note from its step 2 instead. Its push takes this one too.
   - If it lists any other migration, answer no. If that one belongs to another change that has merged and whose note you haven't done yet, do that note first, then start this one again; otherwise tell the team.
   - If it stops with `Remote migration versions not found in local migrations directory`, or says a migration would be inserted before the last one applied, **run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`, and never add `--include-all`. Tell the team.
   - If it stops with anything else, tell the team.
3. **Check it took,** in the SQL Editor:
   ```sql
   select d.prosrc like '%USE-301%' as delete_checks, s.prosrc like '%USE-301%' as stop_checks, r.prosrc like '%USE-301%' as restart_checks, to_regprocedure('private.plain_address(text)') is not null as check_exists from pg_proc d, pg_proc s, pg_proc r where d.oid = 'private.delete_account(text)'::regprocedure and s.oid = 'private.stop_account(text)'::regprocedure and r.oid = 'private.restart_account(text)'::regprocedure;
   ```
   gives `true` four times. Tell the team it is applied.

- **What changes now.** Nothing anyone sees. The three functions refuse an address that isn't plain, and change nothing, and the lookup in step 2 of "Requests about an account" finds no row for one, so it gets email 1. None of them can stop an address that changes the statement itself: the rule in that section is still what keeps such an address out. A plain address, in any case and with spaces at either end, works as before. A real address that isn't plain needs the team's help; to delete such an account, the team uses `private.delete_account_now` with its id.
- **Rolling the app back** in Vercel after the push: keep the migration. The older app calls nothing it changed.

### USE-221: "Lost your authenticator app?" says whom to email, once you set the contact address

No migration. **Merge with or after USE-118's "Requests about an account", then set `CONTACT_EMAIL` and redeploy.** The panel describes that section's steps and emails. Until the setting is set, the panel says "whoever runs this Tuckaway", with no link, and no longer sends anyone to the README.

1. **Merge.** The team merges the pull request, and Vercel deploys it within a few minutes.
2. **Set `CONTACT_EMAIL`** to `hello@usetuckaway.com` on Vercel project `tuckaway`, Production, and redeploy, as "The contact address (USE-221)" says. Do it before sign-ups open (USE-113).
3. **Check it took:** with the authenticator app on, Settings > Sign-in > "Lost your authenticator app?" shows the address as a link. Pressing it starts an email to it with the subject "Remove the authenticator app from my Tuckaway account".

### USE-242: a Google sign-in that comes back as its account is deleted leaves nothing of the account behind

The migration is `20261223120000_flow_state_account_exists.sql`. It adds one trigger, `flow_state_account_exists`, and its function on the sign-in service's `auth.flow_state`, where Supabase keeps each Google sign-in in progress: the database refuses such a row when the account it names no longer exists, at the moment the row gets its account. It adds no table, column or policy, and changes no function the app calls, so both orders work, as USE-110's note says. **Merge first, then push from `main`.** Until the push, a Google sign-in that comes back from Google in the last milliseconds of its account's deletion, or just after the scheduled run removes its sign-up, can still keep Google's tokens for the account and, where a database does keep the log, such as the local stack, one sign-in log entry with the address, as before (threat 233).

1. **Merge.** The team merges the pull request, and Vercel deploys it within a few minutes.
2. **Check the database may add the trigger,** in the SQL Editor, before the push:
   ```sql
   select has_table_privilege('postgres', 'auth.flow_state', 'TRIGGER') as can_add;
   ```
   gives `true`. If it gives `false`, don't push: the push would stop at this migration. Tell the team. If the USE-245 note below isn't done yet, run its step 2 check now too.
3. **Push, from `main`,** in the repository's folder on your computer, in your own Terminal. Run the first line, then the second:
   ```sh
   git fetch origin && git switch main && git pull --ff-only && pnpm install
   pnpm exec supabase db push --remote
   ```
   It asks for the database password and lists the migrations to apply: `20261223120000_flow_state_account_exists.sql`, with the USE-245 note's `20261223110000_sign_up_sweep_identities.sql` before it if that note below isn't done yet. Both can go in this one push. Then answer yes, and if that one was in the list, do step 4 of that note too. If the USE-301 note above isn't done yet, its `20261223130000_plain_address.sql` is listed after this one: answer no, and do that note from its step 2 instead. Its push takes this one too.
   - If it lists any other migration, answer no. If that one belongs to another change that has merged and whose note you haven't done yet, do that note first, then start this one again; otherwise tell the team.
   - If the hosted project refuses the trigger, tell the team. Don't work round it.
   - If it stops with `Remote migration versions not found in local migrations directory`, or says a migration would be inserted before the last one applied, **run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`, and never add `--include-all`. Tell the team.
   - If it stops with anything else, tell the team.
4. **Check it took,** in the SQL Editor:
   ```sql
   select count(*) from pg_trigger where tgrelid = 'auth.flow_state'::regclass and tgname = 'flow_state_account_exists' and tgenabled = 'O';
   ```
   gives `1`.
5. **Check Google sign-in still works,** if you have set up "Continue with Google": do step 1 of health check 19 once, with your own account. If it signs you in, tell the team it is applied.
   - **If Google sign-in is still off when you push,** as it was on the live app on 24 December 2026 (USE-119), there is nothing to sign in with yet: tell the team it is applied. The Google check comes when you turn Google on. "Continue with Google (optional)" step 10 runs health check 19, and its step 1 names `flow_state_account_missing` in the project's Auth logs as the sign to take the trigger away with the statements below.
   - If it says "Google sign-in didn't work.", open the project's Auth logs in the Supabase dashboard and look for `flow_state_account_missing` at that time. If it is there, take the trigger away in the SQL Editor, then tell the team:
     ```sql
     drop trigger flow_state_account_exists on auth.flow_state;
     drop function private.flow_state_account_exists();
     ```
     The project lets `postgres` drop triggers on Supabase's tables through its `supautils.drop_trigger_grants` setting, since `postgres` doesn't own them. If the first line is refused with `must be owner of table flow_state`, run this instead. It keeps the trigger but lets every row through:
     ```sql
     create or replace function private.flow_state_account_exists() returns trigger language plpgsql set search_path = '' as $$ begin return new; end $$;
     ```
     Google sign-in then works as before, and a Google sign-in in the last milliseconds of its account's deletion can again keep Google's tokens and, where a database does keep the log, such as the local stack, its log entry (threat 233). If it isn't there, tell the team: something else stopped it.

- **What changes now.** Nothing anyone sees. A Google sign-in that comes back from Google in the last milliseconds of its account's deletion, or just after the scheduled run has removed its sign-up nobody claimed, with "Continue with Google" turned on, now fails, and the sign-in page says "Google sign-in didn't work.": the account is gone. It leaves nothing of the account behind. Where a database does keep the log, such as the local stack, a sign-out or an authenticator app's removal sent from another device at that moment can still leave its one log entry there, as before (threat 233).
- **Rolling the app back** in Vercel after the push: keep the migration. The older app calls nothing it changed.

### USE-245: removing a sign-up nobody claimed no longer deadlocks with a Google sign-in coming back for it

The migration is `20261223110000_sign_up_sweep_identities.sql`. It replaces one function, `public.remove_unclaimed_sign_up`, the scheduled run's removal of a sign-up nobody claimed, with the same argument, answer, rights and grant as before: after the sign-up's row, it now takes the sign-up's identities without waiting, and keeps the sign-up until the next run if one is in use. It adds no table, column, trigger or grant, and nothing in the app changes, so both orders work. **Merge first, then push from `main`.** Until the push, a Google sign-in that comes back for a sign-up at the moment the scheduled run removes it can still meet the removal in a deadlock, as before.

1. **Merge.** The team merges the pull request, and Vercel deploys it within a few minutes.
2. **Check the removal may lock the identities,** in the SQL Editor, before the push:
   ```sql
   select has_table_privilege('postgres', 'auth.identities', 'SELECT') as can_read, has_table_privilege('postgres', 'auth.identities', 'UPDATE') as can_lock;
   ```
   gives `true` and `true`. If either is `false`, don't push: every removal of a sign-up nobody claimed would fail after it. Tell the team.
3. **Push, from `main`,** in the repository's folder on your computer, in your own Terminal. Run the first line, then the second:
   ```sh
   git fetch origin && git switch main && git pull --ff-only && pnpm install
   pnpm exec supabase db push --remote
   ```
   It asks for the database password and lists the migrations to apply: `20261223110000_sign_up_sweep_identities.sql`, with the USE-243 note's `20261223100000_delete_account_identities_first.sql` before it if that note below isn't done yet. Both can go in this one push. Then answer yes, and if that one was in the list, do step 4 of that note too. If the USE-242 note above isn't done yet, its `20261223120000_flow_state_account_exists.sql` is listed after this one: answer no, and do that note from its step 2 instead. Its push takes this one too.
   - If it lists any other migration, answer no. If that one belongs to another change that has merged and whose note you haven't done yet, do that note first, then start this one again; otherwise tell the team.
   - If it stops with `Remote migration versions not found in local migrations directory`, or says a migration would be inserted before the last one applied, **run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`, and never add `--include-all`. Tell the team.
   - If it stops with anything else, tell the team.
4. **Check it took,** in the SQL Editor:
   ```sql
   select prosrc like '%USE-245%' as skips_held_identities, prosecdef as owners_rights from pg_proc where oid = 'public.remove_unclaimed_sign_up(uuid)'::regprocedure;
   ```
   gives `true` twice. Tell the team it is applied.

- **What changes now.** Nothing anyone sees. A sign-up nobody claimed that a Google sign-in coming back is using, with "Continue with Google" turned on, when the scheduled run comes to remove it, is kept until the next run, which decides again by the same rules. The removal no longer meets that sign-in in a deadlock.
- **Rolling the app back** in Vercel after the push: keep the migration. The older app calls nothing it changed.

### USE-243: a Google sign-in coming back at the moment its account is deleted no longer deadlocks

The migration is `20261223100000_delete_account_identities_first.sql`. It replaces one function, `private.delete_account_now`, the one account deletion behind Settings and `private.delete_account`, with the same argument, answer and rights as before, and no grant: it now locks the account's sign-in identities just before it deletes the account. It adds no table, column, trigger or grant, and nothing in the app changes, so both orders work. **Merge first, then push from `main`.** Until the push, a Google sign-in that comes back at the moment its account is deleted, or the confirmation of a new address at that moment, can still meet the deletion in a deadlock, as before.

1. **Merge.** The team merges the pull request, and Vercel deploys it within a few minutes.
2. **Check the deletion may lock the identities,** in the SQL Editor, before the push:
   ```sql
   select has_table_privilege('postgres', 'auth.identities', 'SELECT') as can_read, has_table_privilege('postgres', 'auth.identities', 'UPDATE') as can_lock;
   ```
   gives `true` and `true`. If either is `false`, don't push: every account deletion would fail after it. Tell the team.
3. **Push, from `main`,** in the repository's folder on your computer, in your own Terminal. Run the first line, then the second:
   ```sh
   git fetch origin && git switch main && git pull --ff-only && pnpm install
   pnpm exec supabase db push --remote
   ```
   It asks for the database password and lists the migrations to apply: `20261223100000_delete_account_identities_first.sql`, with the USE-236 note's `20261223080000_removal_takes_account_first.sql` before it if that note below isn't done yet. Both can go in this one push. Then answer yes, and if that one was in the list, do step 3 of that note too. If the USE-245 note above isn't done yet, its `20261223110000_sign_up_sweep_identities.sql` is listed after this one: answer no, and do that note from its step 2 instead. Its push takes this one too.
   - If it lists any other migration, answer no. If that one belongs to another change that has merged and whose note you haven't done yet, do that note first, then start this one again; otherwise tell the team.
   - If it stops with `Remote migration versions not found in local migrations directory`, or says a migration would be inserted before the last one applied, **run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`, and never add `--include-all`. Tell the team.
   - If it stops with anything else, tell the team.
4. **Check it took,** in the SQL Editor:
   ```sql
   select prosrc like '%USE-243%' as identities_first, prosrc like '%USE-181%' as rows_first, prosrc like '%USE-237%' as log_cleared_last, prosecdef as owners_rights from pg_proc where oid = 'private.delete_account_now(uuid)'::regprocedure;
   ```
   gives `true` four times. Tell the team it is applied.

- **What changes now.** Nothing anyone sees. A Google sign-in that comes back at the moment its account is deleted, with "Continue with Google" turned on, either finishes first, and the deletion then removes what it wrote, or waits a moment and then fails. Deleting an account in the app or with `private.delete_account` no longer meets it in a deadlock, nor the confirmation of a new address. A deletion in the Supabase dashboard, which takes the account first, still can, and Postgres then stops one side, as before (threat 92).
- **Rolling the app back** in Vercel after the push: keep the migration. The older app calls nothing it changed.

### USE-236: removing an authenticator app at the moment its account is deleted no longer deadlocks

The migration is `20261223080000_removal_takes_account_first.sql`. It adds one trigger, `removal_takes_account_first`, and its function on the sign-in service's `auth.mfa_factors`: just before a confirmed authenticator app is removed, the trigger takes the account's row first, without waiting. It adds no table, column or policy, and changes no function the app calls, so both orders work, as USE-110's note says. **Merge first, then push from `main`.** Until the push, removing an authenticator app at the moment its account is deleted can still meet the deletion in a deadlock, as before.

1. **Merge.** The team merges the pull request, and Vercel deploys it within a few minutes.
2. **Push, from `main`,** in the repository's folder on your computer, in your own Terminal. Run the first line, then the second:
   ```sh
   git fetch origin && git switch main && git pull --ff-only && pnpm install
   pnpm exec supabase db push --remote
   ```
   It asks for the database password and lists the migrations to apply: `20261223080000_removal_takes_account_first.sql`, with the USE-265 note's `20261223060000_stopped_account_checks.sql` before it if that note below isn't done yet. Both can go in this one push. Then answer yes, and if that one was in the list, do step 3 of that note too. If the USE-243 note above isn't done yet, its `20261223100000_delete_account_identities_first.sql` is listed after this one: answer no, and do that note from its step 2 instead. Its push takes this one too.
   - If it lists any other migration, answer no. If that one belongs to another change that has merged and whose note you haven't done yet, do that note first, then start this one again; otherwise tell the team.
   - If the hosted project refuses the trigger, tell the team. Don't work round it.
   - If it stops with `Remote migration versions not found in local migrations directory`, or says a migration would be inserted before the last one applied, **run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`, and never add `--include-all`. Tell the team.
   - If it stops with anything else, tell the team.
3. **Check it took,** in the SQL Editor:
   ```sql
   select count(*) from pg_trigger where tgrelid = 'auth.mfa_factors'::regclass and tgname = 'removal_takes_account_first' and tgenabled = 'O';
   ```
   gives `1`. Tell the team it is applied.

- **What changes now.** Nothing anyone sees. Turning off the authenticator app at the moment its account is deleted fails at once, or waits a moment. Deleting an account no longer meets the removal of its authenticator app in a deadlock, whoever deletes or removes, the Supabase dashboard and the SQL Editor included. If step 1 of "If you lose your authenticator app" fails with a lock error, the account is being deleted at that moment: that section says what to do.
- **Rolling the app back** in Vercel after the push: keep the migration. The older app calls nothing it changed.

### USE-265: a stopped account is refused at every request and every capture

The migration is `20261223060000_stopped_account_checks.sql`. It adds two functions, and has the request guard, the app's session check, the capture-token checks and the review sign-in ask them. It also changes `restart_account`, so a restart starts the account afresh. It adds no table, column or setting, and changes no data. **Merge first, then push from `main`.** Pushing first does no harm, but until the new app is deployed a stopped account sees an error instead of the stopped words.

1. **Merge.** The team merges the pull request, and Vercel deploys it within a few minutes.
2. **Push, from `main`,** in the repository's folder on your computer, in your own Terminal. Run the first line, then the second:
   ```sh
   git fetch origin && git switch main && git pull --ff-only && pnpm install
   pnpm exec supabase db push --remote
   ```
   It asks for the database password and lists the migrations to apply: `20261223060000_stopped_account_checks.sql`, with the USE-228 note's `20261223050000_confirm_takes_account_first.sql` before it if that note below isn't done yet. Both can go in this one push. Then answer yes, and if that one was in the list, do step 3 of that note too.
   - If it lists any other migration, answer no. If that one belongs to another change that has merged and whose note you haven't done yet, do that note first, then start this one again; otherwise tell the team.
   - If it stops with `Remote migration versions not found in local migrations directory`, or says a migration would be inserted before the last one applied, **run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`, and never add `--include-all`. Tell the team.
   - If it stops with anything else, tell the team.
3. **Check it took,** in the SQL Editor. Both should be `true`:
   ```sql
   select to_regprocedure('guard.session_status()') is not null as status_added,
          v.prosrc like '%account_stopped%' as tokens_checked
     from pg_proc v where v.oid = 'public.verify_capture_token(text,integer,integer)'::regprocedure;
   ```
   Then run health check 21, and tell the team it is applied.

**What changes now.** Nothing for an account that isn't stopped. A stopped account is refused at every request and every capture, and its browser shows the stopped words at its next click. A restart ends every session and revokes every capture token the account has, and lifts the stop, so the account starts afresh.

### USE-228: deleting an account and confirming an authenticator app at the same moment no longer deadlock

The migration is `20261223050000_confirm_takes_account_first.sql`. It adds one trigger, `confirm_takes_account_first`, and its function on the sign-in service's `auth.mfa_challenges`: when the service confirms an authenticator app's code, the trigger takes the account's row first, without waiting. It adds no table, column or policy, and changes no function the app calls, so both orders work, as USE-110's note says. **Merge first, then push from `main`.** Until the push, confirming an app code at the moment the account is deleted can still meet the deletion in a deadlock, as before.

1. **Merge.** The team merges the pull request, and Vercel deploys it within a few minutes.
2. **Push, from `main`,** in the repository's folder on your computer, in your own Terminal. Run the first line, then the second:
   ```sh
   git fetch origin && git switch main && git pull --ff-only && pnpm install
   pnpm exec supabase db push --remote
   ```
   It asks for the database password and lists the migrations to apply: `20261223050000_confirm_takes_account_first.sql`, with the USE-217 note's `20261223040000_one_file_per_upload_id.sql` before it if that note below isn't done yet. Both can go in this one push. Then answer yes, and if that one was in the list, do step 3 of that note too.
   - If it lists any other migration, answer no. If that one belongs to another change that has merged and whose note you haven't done yet, do that note first, then start this one again; otherwise tell the team.
   - If the hosted project refuses the trigger, tell the team. Don't work round it.
   - If it stops with `Remote migration versions not found in local migrations directory`, or says a migration would be inserted before the last one applied, **run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`, and never add `--include-all`. Tell the team.
   - If it stops with anything else, tell the team.
3. **Check it took,** in the SQL Editor:
   ```sql
   select count(*) from pg_trigger where tgrelid = 'auth.mfa_challenges'::regclass and tgname = 'confirm_takes_account_first' and tgenabled = 'O';
   ```
   gives `1`. Tell the team it is applied.

- **What changes now.** Nothing anyone sees. An app code that is checked at the moment its account is deleted is refused at once, and trying again works. Deleting an account no longer meets the confirmation of its authenticator app in a deadlock, whoever deletes, the Supabase dashboard included. Removing an authenticator app at the moment its account is deleted still can, and Postgres then stops one side, as before (threat 92).
- **Rolling the app back** in Vercel after the push: keep the migration. The older app calls nothing it changed.

### USE-217: one upload id holds one file, whatever image type is sent

The migration is `20261223040000_one_file_per_upload_id.sql`. It replaces `private.file_limit_check()`, the function behind the trigger that holds each account to its 25 MB, with the same name, arguments and grants. It now also refuses a new file at one of an item id's three names, `<user id>/<item id>.jpg`, `.png` or `.webp`, while another of them is stored, and storage answers that 409, as it answers a second upload of the same name. It leaves a write into a folder that isn't the writer's own, by a signed-in person or a caller who isn't signed in, to the folder's policy, which refuses it. It adds no table, column, policy or trigger, and changes no data: an id that already has two files keeps them until the sweep removes the one no item names. **Merge first, then push from `main`.** Until the push, the app's look already turns away an upload of an id that has a file of another type, but uploads of one id as different types at the same moment can still store two files, as before.

**Push it after USE-178's and USE-115's migrations.** Do the notes "USE-178: a restore keeps what was deleted before the last backup run" (`20261222170000_backup_due_after_deletion.sql`) and "USE-115: the home list shows small copies of pictures" (`20261223000000_small_images.sql`) first, and this one after both. This migration sorts after theirs, so pushed before them it would leave USE-115's older migration refused.

1. **Merge.** The team merges the pull request, and Vercel deploys it within a few minutes.
2. **Push, from `main`,** in the repository's folder on your computer, in your own Terminal. Run the first line, then the second:
   ```sh
   git fetch origin && git switch main && git pull --ff-only && pnpm install
   pnpm exec supabase db push --remote
   ```
   It asks for the database password and lists the migrations to apply: `20261223040000_one_file_per_upload_id.sql`. Then answer yes.
   - If it lists any other migration, answer no. If that one belongs to another change that has merged and whose note you haven't done yet, do that note first, then start this one again; otherwise tell the team.
   - If it stops with `Remote migration versions not found in local migrations directory`, or says a migration would be inserted before the last one applied, **run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`, and never add `--include-all`. Tell the team.
   - If it stops with anything else, tell the team.
3. **Check it took,** in the SQL Editor:
   ```sql
   select prosrc like '%USE-217%' from pg_proc where oid = 'private.file_limit_check()'::regprocedure;
   ```
   gives `true`. Tell the team it is applied.

- **What changes now.** Nothing anyone sees: the app's own ways of saving an image send each id as one type, and a retry as the same type.
- **Rolling the app back** in Vercel after the push: keep the migration. The app before it answers storage's 409 for a second name of an id as `upload_exists`, as it answers a second upload of the same name.

### USE-115: the home list shows small copies of pictures

**The owner applied `20261223000000_small_images.sql` to the hosted project on 23 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. It goes after USE-178's `20261222170000_backup_due_after_deletion.sql`, and the new app needs it: **push it before you deploy this version.**

**Why the app before it keeps working on the new database.** The migration adds a column to `items` and three to a `private` table the app never reads, adds four functions, and changes nine the app before it uses, each with the same name, arguments, answers and grants:

- `delete_item`: it also waits while an item's small copy is stored. The app before it stores none.
- `list_orphan_files` and `orphan_file_owners`, the sweep's: a small copy an item records is in use. There are none until the new app makes them.
- `search_sealed_items`: one more result column, `small_file_path`, which the app before it leaves out. A search during the switch may fail once.
- `check_capacity` (as USE-203 left it), `count_backup_read`, `private.data_budget_used` and `private.capacity_keep_departed`, behind the estimate, the backup's wait and the allowance: they add the small copies' bytes, which are 0 until the new app sends any.
- `private.count_image_sent`, behind `take_image_units` and `take_image_request`: the day's ceiling on what an account's pictures count is now in bytes, shared with small copies. With none sent it counts exactly as before.

The two triggers it recreates, and the storage rule that now also takes a small copy's name, behave the same for everything the app before it does. The new app reads `small_file_path` and calls the new functions, so it does not work against the old database: never deploy it first.

1. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261223000000_small_images.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first.
2. **Check it took,** in the SQL Editor:
   ```sql
   select proname from pg_proc where proname in ('attach_small_image', 'capacity_served', 'image_sent_room', 'take_small_image_file') order by proname;
   ```
   gives the four names. Then deploy this version.
3. **After the deploy, run health check 43.**

- **What changes now.** A picture saved with the add button, by share or by screenshot import shows a small copy in the home list and search. One saved with a capture token, or before this version, shows the placeholder until its page is opened once, and its small copy from then on. A small copy counts its real size in Settings' "Image allowance".
- **If you roll the app back** to a version before this one and keep the migration, deleting a picture that has a small copy fails ("Couldn't delete this item"). The older app removes the full-size file first, so the item stays without its picture. Deploy this version again and delete it once more. Everything else works on the older app.

### USE-178: a restore keeps what was deleted before the last backup run

The migration is `20261222170000_backup_due_after_deletion.sql`. It replaces `backup.accounts()`, the list of accounts the backup run reads, with the same grant, and adds one column to what it answers: when one of each account's items was last deleted. It adds no table, column, policy or table grant. The run reads the list either way, so both orders work. **Merge first, then push from `main`.** Until the push, backup runs work as before. From the first run after it, an account is also copied at the next run after one of its items is deleted, so a deletion reaches the backup within 6 hours, not a day. The restore tool's change works from the merge: it doesn't read the list.

1. **Merge.** The team merges the pull request, and Vercel deploys it within a few minutes.
2. **Push, from `main`,** in the repository's folder on your computer, in your own Terminal. Run the first line, then the second:
   ```sh
   git fetch origin && git switch main && git pull --ff-only && pnpm install
   pnpm exec supabase db push --remote
   ```
   It asks for the database password and lists the migrations to apply: `20261222170000_backup_due_after_deletion.sql`, with the USE-181 and USE-195 note's `20261222150000_deletion_rows_first.sql` before it if that note below isn't done yet. Both can go in this one push. Then answer yes, and if that one was in the list, do step 3 of that note too.
   - If it lists any other migration, answer no. If that one belongs to another change that has merged and whose note you haven't done yet, do that note first, then start this one again; otherwise tell the team.
   - If it stops with `Remote migration versions not found in local migrations directory`, or says a migration would be inserted before the last one applied, **run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`, and never add `--include-all`. Tell the team.
   - If it stops with anything else, tell the team.
3. **Check it took,** in the SQL Editor:
   ```sql
   select 'deleted_at' = any (proargnames) as applied from pg_proc where oid = 'backup.accounts()'::regprocedure;
   ```
   gives `true`. Tell the team it is applied.

- **What changes now.** Nothing anyone sees. A restore of an older snapshot leaves out every account and item the newest snapshot no longer holds ("Restoring from a backup"). An account is copied up to 4 times a day instead of once when its items are deleted between runs, still within the free plans.

### USE-181 and USE-195: deleting an account no longer meets a token capture, a first setting change or stopping the account in a deadlock

The migration is `20261222150000_deletion_rows_first.sql`. It replaces two functions, each with the same arguments, answers and rights as before, and no grant: `private.delete_account_now`, the one account deletion behind Settings and `private.delete_account`, which now makes the account's missing request-count rows and settings row before it locks them, and `private.stop_account`, which now locks the account's tokens and settings row before it bans the account. It adds no table, column or grant, and nothing in the app changes, so both orders work. **Merge first, then push from `main`.** Until the push, an account's first capture with a token or its first setting change, made while the account is being deleted, or stopping the account while it is being deleted, can still meet the deletion in a deadlock, as before.

1. **Merge.** The team merges the pull request, and Vercel deploys it within a few minutes.
2. **Push, from `main`,** in the repository's folder on your computer, in your own Terminal. Run the first line, then the second:
   ```sh
   git fetch origin && git switch main && git pull --ff-only && pnpm install
   pnpm exec supabase db push --remote
   ```
   It asks for the database password and lists the migrations to apply: `20261222150000_deletion_rows_first.sql`, with USE-237's `20261222140000_delete_account_forgets_last.sql` before it if USE-237's note below isn't done yet. Both can go in this one push. Then answer yes, and if USE-237's was in the list, do step 3 of its note too.
   - If it lists any other migration, answer no. If that one belongs to another change that has merged and whose note you haven't done yet, do that note first, then start this one again; otherwise tell the team.
   - If it stops with `Remote migration versions not found in local migrations directory`, or says a migration would be inserted before the last one applied, **run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`, and never add `--include-all`. Tell the team.
   - If it stops with anything else, tell the team.
3. **Check it took,** in the SQL Editor:
   ```sql
   select d.prosrc like '%USE-181%' as rows_first, d.prosrc like '%USE-237%' as log_cleared_last, s.prosrc like '%USE-195%' as stop_in_order from pg_proc d, pg_proc s where d.oid = 'private.delete_account_now(uuid)'::regprocedure and s.oid = 'private.stop_account(text)'::regprocedure;
   ```
   gives `true`, `true` and `true`. Tell the team it is applied.

- **What changes now.** Nothing anyone sees. An account's first capture with a token or its first setting change, made on another device while the account is being deleted, and stopping an account while it is being deleted, no longer meet the deletion in a deadlock. A deletion in the Supabase dashboard, which takes the account first, can still meet any of them in a deadlock, and Postgres then stops one side, as before (threat 92).

### USE-237: an account's deletion clears the sign-in log after the account, not before

The migration is `20261222140000_delete_account_forgets_last.sql`. It replaces `private.delete_account_now`, the one account deletion behind Settings and `private.delete_account`, with the same argument, answer and owner's rights, and no grant, and moves one step: it clears the account's entries in the sign-in log and its Google sign-ins in progress right after it deletes the account, instead of before. On a hosted project set up as "On a hosted Supabase project" asks, such as the live one, Supabase keeps the sign-in log only in its own log store, for 24 hours, and the database holds none of it, so the log's part of this change matters wherever a database does keep the log, such as the local stack. It also adds one trigger on the sign-in service's refresh tokens, `refresh_takes_account_first`, with its function, which only the sign-in service may run: a session's renewal then takes its account's row first, without waiting, so it never meets the account's deletion in a deadlock, whoever deletes. It adds no table or column and no grant to the app's roles, and nothing in the app changes, so the app works before and after the push. **Merge first, then push from `main`.** Until the push, a sign-in or refresh on another device at the moment an account is deleted can still leave log entries holding the address where the database keeps the log, as before.

1. **Merge.** The team merges the pull request, and Vercel deploys it within a few minutes.
2. **Push, from `main`,** in the repository's folder on your computer, in your own Terminal. Run the first line, then the second:
   ```sh
   git fetch origin && git switch main && git pull --ff-only && pnpm install
   pnpm exec supabase db push --remote
   ```
   It asks for the database password and lists the migrations to apply: `20261222140000_delete_account_forgets_last.sql`, with USE-203's `20261221200000_sign_in_emails_bounded.sql` before it if USE-203's note below isn't done yet. Both can go in this one push. Then answer yes, and if USE-203's was in the list, do step 3 of its note too. If the USE-181 and USE-195 note above isn't done yet, its `20261222150000_deletion_rows_first.sql` is listed after this one: it can go in the same push too, and then do step 3 of that note as well.
   - If it lists any other migration, answer no. If that one belongs to another change that has merged and whose note you haven't done yet, do that note first, then start this one again; otherwise tell the team.
   - If it stops with `Remote migration versions not found in local migrations directory`, or says a migration would be inserted before the last one applied, **run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`, and never add `--include-all`. Tell the team.
   - If it stops at `refresh_takes_account_first` or `auth.refresh_tokens`, for example with `permission denied` or `must be owner`, nothing of this migration was applied. If the hosted project refuses the trigger, tell the team. Don't work round it.
   - If it stops with anything else, tell the team.
3. **Check it took,** in the SQL Editor:
   ```sql
   select prosrc like '%USE-237%' as log_cleared_last, prosrc like '%USE-168%' as counts_first, prosecdef as owners_rights from pg_proc where oid = 'private.delete_account_now(uuid)'::regprocedure;
   ```
   gives `true`, `true` and `true`, and
   ```sql
   select count(*) from pg_trigger where tgrelid = 'auth.refresh_tokens'::regclass and tgname = 'refresh_takes_account_first' and tgenabled = 'O';
   ```
   gives `1`. Tell the team it is applied.
4. **Check that sessions still renew.** The trigger runs every time a session renews. If it failed there, every session on the live app would end within the hour. After the push:
   1. Use the live app on your phone, signed in.
   2. More than an hour after you last used it, open it again. It opens signed in, without asking for a code.
   3. Then run this in the SQL Editor:
      ```sql
      select count(*) from auth.sessions where refreshed_at > (now() at time zone 'utc') - interval '10 minutes';
      ```
      It gives at least `1`: your phone's renewal.

   If the app doesn't open signed in (it asks you to sign in, or shows an error), or the count is `0`, remove the trigger at once with
   ```sql
   drop trigger refresh_takes_account_first on auth.refresh_tokens;
   ```
   and then
   ```sql
   drop function private.refresh_takes_account_first();
   ```
   They put renewals back as they were before the push. Then tell the team.

   You're asked to make this drop, so the backup check's "Don't drop or create anything unless you're asked to" allows it. After it, every backup run pings `/fail` with `triggers=missing:refresh_takes_account_first` until the team's fix. That is expected, and telling the team is the report the backup check asks for. Until the fix, read each backup's own result in Vercel's log, as "While the backup check is down for a trigger" says.

- **What changes now.** Nothing anyone sees. Where the database keeps the sign-in log, a sign-in or refresh on another device at the moment an account is deleted no longer leaves log entries holding the address there. Deleting an account no longer meets a Google sign-in's last step in a deadlock. A session renewed at the moment its account is deleted is refused at once, instead of meeting the deletion in a deadlock, whoever deletes. A sign-out, an authenticator app's removal or a Google sign-in sent from another device in the deletion's last milliseconds can still leave its one entry there, as before (threat 233).

### USE-218: the backup role can be cut off at once, and its password is set where nothing keeps it

Nothing to push, and nothing changes in the app: the README and the threat model change. One thing to do if your backup role's password was set in SQL Editor, as "Setting it up", step 4 said before this: the database's statement statistics and SQL Editor's history keep that password in the clear (threat 275). Nobody gains access by it, so it isn't urgent, but do it once, away from the backup times:

1. Give the role a new password with "Replacing a backup key", "The role's password", steps 1 to 5: psql's `\password`, the role's sessions ended, the check, the new `BACKUP_DATABASE_URL` and the redeploy.
2. Clear the statement statistics, in psql or SQL Editor: `select extensions.pg_stat_statements_reset();`. It clears every statement's numbers, which the dashboard's query performance report shows, and they start again from nothing. Tuckaway itself doesn't read them. Hosted Supabase lets `postgres` run it; if it answers `permission denied`, stop and tell the team.
3. In SQL Editor, delete the query or snippet that held the old password: the one with `alter role tuckaway_backup` and a password in it.
4. **Check,** in psql or SQL Editor:
   ```sql
   select count(*) as with_literal_password
   from extensions.pg_stat_statements
   where query ~* '(create|alter)\s+(role|user)\s+"?tuckaway_backup'
     and query ~* 'password\s*(e?''|\$[a-z_]*\$)'
     and query !~* 'password\s*''scram-sha-256\$';
   ```
   It answers 0. It counts the statements about the role that hold a password in quotes, leaves out the hash that `\password` sends, and shows no statement's text. Anything else: tell the team.

### USE-127: only `main` deploys, and branches make no previews

Nothing to do if your Vercel project deploys production from `main`. From this version `vercel.json` turns off Vercel's deployments for every other branch: pushing a branch or opening a pull request makes no preview, which keeps the Hobby plan's 100 deployments a day for production. If your production branch has another name, change `main` to that name in `vercel.json` and in `tests/vercel-config.test.ts` as you bring this version in, or nothing will deploy. To keep previews, see "Turning previews back on" under "Settings on Vercel".

### USE-203: old sign-in email records go at most 1,000 a run and 100 with each email, whatever plan the database picks

The migration is `20261221200000_sign_in_emails_bounded.sql`. It replaces `check_capacity`, the scheduled run's capacity check, and `private.count_sign_in_email`, which counts each sign-in email, with the same arguments, answers and grants. It changes one statement in each, the one that removes the records in `private.sign_in_emails` older than 40 days. One plan the database could pick for that statement chose its rows again for every row of the table, so it removed every old record at once, past its limit, with work that grows with the square of their number. Now each statement chooses its rows once, so the limit holds whatever the plan. The same records go: those older than 40 days, the scheduled run's oldest first, skipping any row another transaction holds. It adds no table, column or grant, and nothing in the app changes, so both orders work. **Merge first, then push from `main`.** Until the push, records still go 40 days after their email, as before.

1. **Merge.** The team merges the pull request, and Vercel deploys it within a few minutes.
2. **Push, from `main`,** in the repository's folder on your computer, in your own Terminal. Run the first line, then the second:
   ```sh
   git fetch origin && git switch main && git pull --ff-only && pnpm install
   pnpm exec supabase db push --remote
   ```
   It asks for the database password and lists the migrations to apply: `20261221200000_sign_in_emails_bounded.sql`, with USE-237's `20261222140000_delete_account_forgets_last.sql` after it if USE-237's note above isn't done yet. Both can go in this one push. Then answer yes, and if USE-237's was in the list, do step 3 of its note too.
   - If it lists any other migration, answer no and tell the team.
   - If it stops with `Remote migration versions not found in local migrations directory`, or says a migration would be inserted before the last one applied, **run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`, and never add `--include-all`. Tell the team.
   - If it stops with anything else, tell the team.
3. **Check it took,** in the SQL Editor:
   ```sql
   select count(*) as bounded from pg_proc where prosrc like '%USE-203%' and oid in ('public.check_capacity(integer, bigint, bigint, bigint, integer)'::regprocedure, 'private.count_sign_in_email()'::regprocedure);
   ```
   gives `2`. Tell the team it is applied. Health check 34 still shows the old records going.

- **What changes now.** Nothing anyone sees.

### USE-207: a link whose page can't be read shows as saved, and Try again shows only when it could work

**The owner applied `20261220100000_backups.sql` (USE-47), `20261220120000_review_account.sql` (USE-110) and `20261220130000_read_failure.sql` to the hosted project on 21 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. The migration is `20261220130000_read_failure.sql`, and the new app needs it: **push it before you deploy this version.** It adds `items.read_failure`, which keeps why an item couldn't be read as one of six fixed values, and gives items that failed before it their value. It changes `fail_job` and `retry_item` without changing what they take or answer, and adds `private.read_failure`, which sorts a job's code into a value and which only the service key may call. It adds no table or policy, and no insert or update privilege on the new column.

**Why the app before it keeps working on the new database.** The app before it doesn't read the new column. The codes its fetcher stores, `http_status` included, are sorted the same way older ones are. The new app reads the column for every item it opens, so it can't open an item on the old database: never deploy it first.

1. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261220130000_read_failure.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. USE-47's `20261220100000_backups.sql` or USE-110's `20261220120000_review_account.sql` in the list means that issue's note below goes first.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first.
2. **Check it took,** in the SQL Editor:
   ```sql
   select private.read_failure('http_refused', 1, 5);
   ```
   gives `refused`. Then deploy this version.
3. **After the deploy, run health check 49.**
4. **To undo it in practice,** redeploy the previous production deployment in Vercel. It works with the new database, and the column can stay where it is.

- **What changes now.** An item whose reading failed shows as saved, with no red, and says why in fixed words. A link that a site refused, that doesn't exist, that leads to something that isn't a page, or whose address Tuckaway never opens no longer offers Try again, which failed the same way each time; a busy or unanswering site still does. Items that failed before the push take their reason from what was stored: one that stopped with a status number before its last try shows the site didn't give Tuckaway the page, with no Try again, and one that stopped on its last try shows the page couldn't be reached, with Try again.
- **A short lock.** The migration checks the two new rules on `items` while it holds that table, and moves `updated_at` on the failed items it gives a value. The table is small, so this takes a moment.

### USE-212: a form on another website can't save into Tuckaway without asking

Nothing to set. After deploying, run health check 50 on an Android phone that has the app. A share from the share sheet still saves at once in the app on an Android phone. A share made while signed out now asks after signing in. An installed window on a computer now always asks.

### USE-110: Google Play's reviewers can sign in to one review account, once you set its code

**The owner applied `20261220120000_review_account.sql` to the hosted project on 21 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. It adds `private.review_account`, the mark of the one review account, which no visitor, signed-in person or secret key can read or write, and the functions the review sign-in uses: `public.review_sign_in`, which only the secret key can call, `public.my_review_account`, which tells a signed-in person whether their own account is the review account, and four that only the SQL Editor can run (`private.mark_review_account`, `private.unmark_review_account`, `private.end_review_sessions` and `private.review_limits`). It adds two triggers that refuse the marked account an authenticator app and capture tokens. It replaces three functions, with the same arguments and grants: `public.delete_own_account` answers `review_account` for the marked account, `public.take_request` refuses the new kind `review`, and `private.count_request_units` accepts it. With no account marked, nothing changes for anyone. The app before it never calls the new functions, and this version calls them only while `REVIEW_ACCOUNT_CODE` is set, so both orders work: deploy this version before or after the push. Set the review settings only after the push, as "Google Play's review sign-in (USE-110)" says.

1. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261220120000_review_account.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first. If it says a migration would be inserted before the last one applied, run none of the commands it suggests either, and never add `--include-all`.
2. **Check it took,** in the SQL Editor:
   ```sql
   select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname in ('review_sign_in', 'my_review_account');
   select count(*) from private.review_account;
   ```
   gives `2`, then `0`.

- **What changes now.** Nothing anyone sees until you set `REVIEW_ACCOUNT_CODE`.
- **Rolling the app back** in Vercel after the push: keep the migration. The older app never calls the new functions, and the review sign-in is then off whatever the settings say.

### USE-47: daily encrypted backups to Backblaze B2

**The owner applied `20261220100000_backups.sql` to the hosted project on 21 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. It adds the read-only role `tuckaway_backup`, which can't log in until you give it a password; the schema `backup`, whose seven functions only that role can run; the table `private.backup_objects`, where the backup records what it stored; and three functions for it that only the service role may call. It changes no table and no function the app before it calls, so both orders work: deploy this version before or after the push. Nothing is backed up until you set the backup settings: until then the new `backup` schedule, four runs a day (about 124 a month), answers `not_configured` and reads nothing.

1. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261220100000_backups.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first.
   - If it stops with `tuckaway_backup is a superuser or a replication role`, a role of that name was made by hand with more power than it may have. It has to be dropped (`drop role tuckaway_backup;`) before you run both lines again.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first. If it says a migration would be inserted before the last one applied, run none of the commands it suggests either, and never add `--include-all`.
2. **Check it took,** in the SQL Editor:
   ```sql
   select rolcanlogin, (select count(*) from pg_proc where pronamespace = 'backup'::regnamespace) as backup_functions
     from pg_roles where rolname = 'tuckaway_backup';
   ```
   gives `false` and `7`.

- **What changes now.** Nothing anyone sees. Vercel's Schedules tab lists `backup`, and its runs log `"outcome":"not_configured"`.
- **To start backups,** follow "Backups (USE-47)", steps 1 to 7. Step 6 starts them. The site's policy, terms and deletion page change to the version that says backups are running on the day health check 41 shows the first backup's success, and not before.

### USE-183: a picture is counted before storage is asked for it

**The owner applied `20261219130000_import_cap.sql` (USE-189) and `20261219140000_count_images_before_reading.sql` to the hosted project on 20 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. The migration is `20261219140000_count_images_before_reading.sql`, and the new app needs it: **push it before you deploy this version.** It adds one function, `take_image_file`, which the new app's image route calls with the person's session: it counts a picture's units from storage's own record of the file before the app asks storage for it. It adds no table, column or policy, and changes no function, grant or setting.

**Why the app before it keeps working on the new database.** The app before it never calls `take_image_file`, and `take_image_units` and `take_image_request`, which it does call, are unchanged. The new app calls `take_image_file` for every picture, so it does not work against the old database: never deploy it first.

1. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261219140000_count_images_before_reading.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first. USE-189's `20261219130000_import_cap.sql` in the list means its note below goes first.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first.
2. **Check it took,** in the SQL Editor:
   ```sql
   select count(*) from pg_proc where proname = 'take_image_file' and pronamespace = 'public'::regnamespace;
   ```
   gives `1`. Then deploy this version.
3. **After the deploy, run health check 47.**
4. **To undo it in practice,** redeploy the previous production deployment in Vercel. It works with the new database, and the new function can stay where it is.

- **What changes now.** Nothing anyone sees while pictures load as they should. A picture refused for the image limit or at the account's allowance is no longer read from storage at all, and a revalidation (`304`) no longer asks storage. A picture whose read fails after its count, for example while storage is down, still counts against the person's image limit and allowance, at most that one picture each time (threat 259).

### USE-189: an import leaves the day's last 10 new items for other saves

**The owner applied `20261219130000_import_cap.sql` to the hosted project on 20 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. It replaces `private.items_after_insert` with one more check: an imported image's save is refused once the day's new items reach four fifths of the day's limit, 40 of 50 (see "Item limits for each account"). It adds `private.import_cap`, which works the 40 out from the 50 and which no account, visitor or service key may call. It makes `public.my_limits()` again with one more column, `import_cap`, and the same grant. It adds no table, column, policy, lock or counter. **Deploy this version first, then push.** Until the push, this version works as before: with no `import_cap`, an import can take the whole day. Pushed first, the app before it answers an import's refused save as a server error until the deploy.

1. **Deploy this version.**
2. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261219130000_import_cap.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first. USE-174's `20261219110000_play_test_notice.sql` in the list means its note below goes first.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first. If it says a migration would be inserted before the last one applied, run none of the commands it suggests either, and never add `--include-all`.
3. **Check it took:** run the two queries of health check 46 ("After deploying: health checks"). They give `40` and `50`, then `true`.

- **Rolling the app back** in Vercel after the push: keep the migration. Saves other than imports aren't affected. In the older app, an import stops at 40 for the day with the rest shown as not saved, and it may say it's waiting for a connection. Nothing of the rest is stored, and choosing the same images again the next day carries on. A page left open from before the deploy behaves the same way until it is reloaded.
- An account that imported its whole day before the push gets its room from the next UTC day.

### USE-174: Android users can be invited to the Play closed test, once you set its links

**The owner applied `20261219110000_play_test_notice.sql` to the hosted project on 19 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. It adds one column to `user_settings`, `play_test_notice_closed`, off by default, which each signed-in person can read and set on their own row only. The app before it never names the column, and this version never reads or writes it while `PLAY_TEST_OPT_IN_URL` is blank, so both orders work: deploy this version before or after the push. Set the links only after the push, as "Inviting Android users to the closed test (USE-174)" says.

1. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261219110000_play_test_notice.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first. USE-168's `20261219100000_delete_account_counts_first.sql` in the list means its note below goes first.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first. If it says a migration would be inserted before the last one applied, run none of the commands it suggests either, and never add `--include-all`.
2. **Check it took,** in the SQL Editor:
   ```sql
   select privilege_type from information_schema.role_column_grants where table_schema = 'public' and table_name = 'user_settings' and column_name = 'play_test_notice_closed' and grantee = 'authenticated' order by 1;
   ```
   gives `INSERT`, `SELECT` and `UPDATE`.

- **What changes now.** Nothing anyone sees until you set `PLAY_TEST_OPT_IN_URL`.

### USE-168: deleting an account no longer meets a picture request in a deadlock

**The owner applied `20261219100000_delete_account_counts_first.sql` to the hosted project on 19 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. It replaces `private.delete_account_now`, the one account deletion behind Settings and `private.delete_account`, with the same argument, answer and owner's rights, and no grant, and adds one step at its start: it locks the account's request counts before anything else. It adds no table, column or grant, and nothing in the app changes, so both orders work: deploy this version before or after the push. Until the push, a deletion can still meet a picture request in a deadlock, and the app tries it once more, as before.

1. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261219100000_delete_account_counts_first.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first. If it says a migration would be inserted before the last one applied, run none of the commands it suggests either, and never add `--include-all`.
2. **Check it took,** in the SQL Editor:
   ```sql
   select prosrc like '%USE-168%' as counts_first, prosecdef as owners_rights from pg_proc where oid = 'private.delete_account_now(uuid)'::regprocedure;
   ```
   gives `true` and `true`.

- **What changes now.** Nothing anyone sees. Deleting an account while the same account's pictures load on another device no longer fails now and then. An account's very first capture with a token, made while the account is being deleted, can still meet the deletion in a deadlock, as before (threat 92). The note for USE-181 and USE-195, above, ends that.

### USE-123: the sign-in service's limit on session refreshes is set and checked

No migration and no new setting. `pnpm hosted:auth` now also sends `rate_limit_token_refresh: 150`, the value Supabase holds by default, and reads it back. **After the merge, run `pnpm hosted:auth <project ref>` from `main`**, in the repository's folder on your computer, with a new personal access token as in "On a hosted Supabase project":

```sh
git fetch origin && git switch main && git pull --ff-only && pnpm install
pnpm hosted:auth <project ref>
```

Under "Read back" it shows `rate_limit_token_refresh: 150`, and at the end "Every setting the script sent reads back as sent." Delete the token afterwards.

- If the PATCH fails naming `rate_limit_token_refresh`, or its line says `not in the reply` or `DIFFERS`, stop and tell the team.
- Nobody notices anything: the project held 150 already, unless someone changed it in the dashboard.

### USE-142: the main key can be replaced without encrypting anything again

**The owner applied `20261218120000_rewrap_account_keys.sql` to the hosted project on 18 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. It adds three functions that only the service role may call, which the scheduled run uses while a next main key is set: one lists the accounts whose key is still under the old main key (ids only), one reads one account's key row, and one replaces that row only while it still holds exactly what was read. It adds no table, column or grant on a table, and changes no function the app before it calls, so both orders work: deploy this version before or after the push. Nothing changes until you set `CONTENT_KEY_NEXT`, and you set nothing for this version: replace the key only when you need to, with "Replacing the main key".

1. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261218120000_rewrap_account_keys.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first. If it says a migration would be inserted before the last one applied, run none of the commands it suggests either, and never add `--include-all`.
2. **Check it took,** in the SQL Editor:
   ```sql
   select proname from pg_proc where proname in ('account_keys_to_rewrap', 'account_key_for_rewrap', 'rewrap_account_key') order by proname;
   ```
   gives the three names. Then run health check 36: one row, `k1`.

- **What changes now.** Nothing anyone sees, and the scheduled run's log is as before: the run moves keys, and writes its `rewrap` line, only while `CONTENT_KEY_NEXT` is set.
- **Before you ever replace the key,** read "Replacing the main key", in particular what it does not fix after a leak of both the key and the database.

### USE-173: signing in moves on at once, and the picture cache is emptied in the background

No migration and nothing to set. Deploy this version, then run health check 35 ("After deploying: health checks"). A browser that showed pictures before the deploy has no marker yet, so its first sign-out after the deploy does not empty its cache; pictures it cached expire within a day as before, and every sign-out after it has shown a picture again does empty it.

### USE-169: the app links to the privacy policy and the terms

**The owner had `PRIVACY_URL`, `TERMS_URL` and `TERMS_VERSION` set for the hosted app on 18 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. No migration. **Deploy this version first, then set the three settings and redeploy.** Until the settings are set, the app shows no link, as before.

1. **Deploy this version.**
2. **Set `PRIVACY_URL`, `TERMS_URL` and `TERMS_VERSION`** on Vercel, Production, and redeploy, as "The privacy policy and terms links (USE-169)" says: the addresses of your privacy policy and terms, and the later of the two pages' "Last changed" dates.
3. **Check it took:** the sign-in page shows "Privacy policy" and "Terms of use" under the padlock line, and Settings shows them after "Delete account".

From then on, move `TERMS_VERSION` whenever either page's "Last changed" date changes, and redeploy.

### USE-170 and USE-165: the code in the email copies as the code, and the email warns not to give it to anyone

**The owner ran `pnpm hosted:auth` for the hosted project on 18 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. No migration, and nothing to deploy for it to work: the change is in the two code emails, which your Supabase project holds. **Run `pnpm hosted:auth <project ref>` from `main`** (see "On a hosted Supabase project" above). Until you do, your project's emails stay as before: Gmail on the web shows the code as a phone link, and the warning is missing.

1. In the repository's folder on your computer:
   ```sh
   git fetch origin && git switch main && git pull --ff-only && pnpm install
   pnpm hosted:auth <project ref>
   ```
   It should print no template problem, "as in the repository" for `mailer_templates_magic_link_content` and `mailer_templates_recovery_content`, and end with "Every setting the script sent reads back as sent." If it lists a problem with a template or a value that differs, stop and tell the team.
2. Ask for a code at your app's sign-in page and open the email in Gmail. The code is in the same large monospaced type as before, in the text's own colour, not blue and not underlined, and pressing on it offers nothing. Under it: "**Don't give this code to anyone, even if they say they're from Tuckaway.** Anyone who has it can sign in to your account." Copy the code, paste it into the code step, and it signs you in. Never share a screenshot that shows a real code.

- **What a copy holds.** The 10 digits and 9 invisible characters between them, which stop mail apps from reading a phone number. The code step drops them, so a pasted code signs in first time.
- **Never edit these templates in the dashboard.** A template the sign-in service cannot parse is replaced by its default, which holds a link (threat 243). Change the files in `supabase/templates/` and run the script.

### USE-99: sign-in email records go 40 days after the email, on every scheduled run

**The owner applied `20261218100000_sign_in_emails_sweep.sql` to the hosted project on 18 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. It replaces `check_capacity`, the scheduled run's capacity check, with the same arguments, answer and grant, and adds one step at its start: it removes the records in `private.sign_in_emails` older than 40 days, at most 1,000 a run, skipping any row another transaction holds. It adds no table, column or grant, and nothing in the app changes, so both orders work: deploy this version before or after the push. Until the push, old records go only when another sign-in email is sent, as before.

1. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261218100000_sign_in_emails_sweep.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first. If it says a migration would be inserted before the last one applied, run none of the commands it suggests either, and never add `--include-all`.
2. **Check it took,** in the SQL Editor:
   ```sql
   select prosrc like '%USE-99%' as sweeps from pg_proc where oid = 'public.check_capacity(integer, bigint, bigint, bigint, integer)'::regprocedure;
   ```
   gives `true`. After the next scheduled run, within 15 minutes, health check 34 gives `0`:
   ```sql
   select count(*) from private.sign_in_emails where sent_at < now() - interval '40 days';
   ```
   From then on, health check 34 is how you see that the removal keeps working.

- **What changes now.** Nothing anyone sees. The capacity check's log line and its ping are as before.

### USE-166: one account can't use up everyone's free data transfer in a billing month

**The owner applied `20261217110000_data_budget.sql` to the hosted project by 18 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. It goes after USE-133's `20261217100000_image_reads_through_the_app.sql`, and the new app needs it: **push it before you deploy this version.**

**Why the app before it keeps working on the new database.** The migration adds columns to two `private` tables the app never reads, adds new functions, and changes four the app before it calls, each with the same name, arguments, answer and grant:

- `take_image_request`, the image route's count: it still counts the rate first. It then refuses an account at its image allowance with the wait until the cycle turns, which the app before it shows with its day's-limit words. Otherwise it counts the units as sent, as before. With 300 MB nobody is near it at the push (health check 33 prints `0`).
- `count_file_read`, the worker's count of its reads: it also counts the read on the account's own row. It never refuses a read.
- `count_request_units`, behind both: the image kind's cycle count moved to the sent units; the other kinds count as before.
- `finish_image_cleanup`: one new branch, for an error code only the new worker sends.

`check_capacity` is unchanged by it, so the estimate and the latch go on as before. The worker before it does not ask about the allowance, so until the deploy it reads as before, and every read is counted on the account's row. The new app does not work against the old database (its image route calls `take_image_units`, which isn't there), so deploy it only after the push.

1. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261217110000_data_budget.sql` among them. If it lists any other than USE-99's `20261218100000_sign_in_emails_sweep.sql`, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it also lists USE-99's `20261218100000_sign_in_emails_sweep.sql`, which can go in the same push. USE-133's migration in the list means its note goes first: push the two in the same push, then deploy `main` straight after, as "Catching up an older copy" says. Until the deploy, the app before USE-133 shows no pictures.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first.
2. **Check it took,** in the SQL Editor: `select account_budget_mb from private.capacity;` gives `300`. Then deploy this version.
3. **After the deploy, run health check 33.**
4. **To turn it off in practice,** without undoing the migration: `update private.capacity set account_budget_mb = 5000;`. The migration itself is not reverted.

### USE-103: bots can't create accounts or ask for codes in bulk

**The owner turned the security check on for the hosted app, and ran `pnpm hosted:auth` for it, on 18 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. No migration, and nothing changes for anyone until you add the keys: there is no widget without a site key, and Supabase's CAPTCHA stays off until you turn it on.

1. After the deploy, run `pnpm hosted:auth <project ref>`. It now also sets the limit on code requests per network address to 10 in 5 minutes (`rate_limit_otp: 10`), and shows the CAPTCHA as off with a reminder.
2. Then follow the owner's steps under "The security check (USE-103)", in their order. Turning the CAPTCHA on before the app sends tokens stops every email code until you turn it off again.
3. Health check 14 (a password reset by `curl`) is for before the CAPTCHA is on; afterwards it answers `captcha_failed`, which is right, and health check 32 replaces it.

- **What changes on the pages.** Nothing, for most people. When Cloudflare is unsure of a visitor, its box shows just above "Send code" or "Send a new code". A refused request says "Tuckaway couldn't send a code just now. Wait a few minutes, then try again." under the field, or under "Send a new code", where the code step now stays. On "Delete your account" the box shows above "Email me a code", or above the buttons once the code is sent, and a refused request keeps that page's own "Couldn't send a code right now. Nothing was deleted." words. "Send code", "Send a new code" and "Email me a code" keep focus while they work and are marked busy instead of being switched off.
- **`BOT_CHECK`** is new and stays unset on Vercel.

### USE-133: pictures are read only through the app, so one account can't use up the storage egress

**The owner applied `20261217100000_image_reads_through_the_app.sql` to the hosted project on 17 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. It adds one storage policy, `items_files_no_direct_reads`, that stops every signed-in session from downloading a file of the `items` bucket straight from storage. It changes no table. The app's image route now reads pictures with the secret key (CLAUDE.md rule 2, approved in #144). **Deploy this version first, then push.** This is the reverse of most migrations here:

- **Deployed first:** this version shows pictures with or without the policy, because it no longer reads them with your session.
- **Pushed first:** the app before this version reads pictures with your session, so it shows none until this version is deployed. Deploy straight after the push.

**Preview deployments show no pictures from now on** (the owner's decision of 17 December 2026): the secret key is set for Production only, and the image route answers a server error without it. Leave it that way.

1. **Optional: check which storage version your project runs.** In SQL Editor (read-only):
   ```sql
   select id, name, executed_at from storage.migrations order by id desc limit 1;
   ```
   On 17 December 2026 the hosted project showed `82`, `inline-path-helper-functions`. The team checked the six storage operation names the policy allows in every storage release that ran that migration and in every one after it up to v1.112.4, whose newest migration is `83`, `restore-storage-rls`. If the newest is above `83`, tell the team before you push, so they can check the names again.
2. **Deploy this version.** Open the app's home page: your pictures show.
3. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261217100000_image_reads_through_the_app.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first. If it says a migration would be inserted before the last one applied, run none of the commands it suggests either, and never add `--include-all`.
4. **Straight after the push, run health check 31.** It checks that your own session gets no file from storage, that the look-up the app's saves use still works, and that saving, showing, exporting and deleting a picture in the app still work.
5. **If health check 31 shows the app failing** (a picture won't save, show, export or delete), put things back at once in SQL Editor:
   ```sql
   drop policy items_files_no_direct_reads on storage.objects;
   ```
   Then tell the team. The app works as before, and the gap is open again until the team fixes the list of operations. The new app keeps working without the policy, so nothing else needs undoing.

### USE-104: new sign-ups can't use up the day's sign-in emails, so existing users always get their code

**The owner applied `20261216180000_sign_in_emails.sql` to the hosted project on 17 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. It goes after USE-105's `20261216160000_delete_account.sql` and USE-108's `20261216170000_capacity.sql`. Applying it before you deploy this version is safe: the app before it, USE-105 and USE-108 included, reads the three new answers as "Sign-ups are closed", and nothing else in it calls what the migration adds or changes. The migration keeps USE-108's latch: while it is set, `sign_up_state()` still answers `closed`. Nothing is opened by it, and there is nothing to delete first and no Vercel or Supabase setting to change: `pnpm hosted:auth` already keeps the 20 emails an hour.

1. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261216180000_sign_in_emails.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first. USE-105's or USE-108's migration in the list means that issue's note goes first.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first.
2. **Check it took,** in the SQL Editor: `select public.sign_up_state();` should give `open`, or `closed` while USE-108's latch is set (`select closed_at from private.capacity;` then shows a time), or `full` at 30 accounts; the app's own switch keeps sign-ups closed whichever it is. `select * from private.sign_up_email_limits();` should give one row, `10`, `50`, `2400`. Then deploy this version. Until the deploy, the app running before it reads the three new answers as "Sign-ups are closed", which is safe.
3. **In Resend's dashboard,** note when its daily and monthly counts start again, and tell the team if it isn't 00:00 UTC and the 1st.
4. **After the push,** run the trigger check under "On a hosted Supabase project": `count_sign_in_email` is among its rows.

- **What changes now.** Nothing anyone sees while sign-ups are closed. Every sign-in email is counted, with no address, and the create-account step will say "Sign-ups are full for now" when new accounts have used their share. To change the share, see "Opening and closing sign-ups".

### USE-108: sign-ups close by themselves, and you are warned, before any free plan runs out

**The owner applied `20261216170000_capacity.sql` to the hosted project on 17 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. It adds the one-row table `private.capacity`, a count of image units for the billing cycle, the scheduled run's check, and the latch that closes sign-ups. Both orders work: deploy this version before or after the push. Deployed first, until the push this version logs a line with `"event":"capacity","outcome":"check_failed"` on each scheduled run, and one with `"event":"capacity","outcome":"count_failed"` on every file the worker reads, two for each saved image. The reads and the jobs carry on as usual, and the push counts those reads once, as twice the size of each image stored since the 1st of the month (of the month before, for a push on the 1st). Pushed first, it changes nothing anyone sees. Nothing is deleted, and sign-ups stay as they are. About 15 minutes.

1. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261216170000_capacity.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first. If it says a migration would be inserted before the last one applied, run none of the commands it suggests either, and never add `--include-all`.
2. **The billing cycle's day, the same UTC day as the push, then the warning and the alerts:** do the steps under "Free-plan limits, and sign-ups that close by themselves": the cycle day, then Healthchecks.io's steps 1 to 3 (`CAPACITY_PING_URL` on Vercel, Sensitive, Production only, then redeploy).
3. **After the next scheduled run,** health check 30.

- **What changes now.** Every scheduled run makes one more database call and sends one ping. The image route's count also counts the billing cycle; nothing about it changes for anyone. `select public.sign_up_state();` can now answer `closed` because of the latch too.

### USE-105: a person can delete their own account from Settings

**The owner applied `20261216160000_delete_account.sql` to the hosted project on 17 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. It adds `public.delete_own_account()` for signed-in people, `private.delete_account(email)` for you in SQL Editor, and makes the removal of unclaimed sign-ups clear their sign-in log entries too. It changes no table. Both orders are safe: deploy this version before or after the push.

- **Deployed first:** until the push, the new app's "Delete account" answers "Couldn't delete your account. Nothing was deleted." and leaves the account and its session as they were (QA tried this on 17 December 2026). Nothing else in the app uses the migration.
- **Pushed first:** the running app is not affected. The migration changes no table, and the app before it calls none of what it adds.

1. **Check, in SQL Editor, that the database owner may delete from the sign-in tables** (read-only). The coordinator ran this on the hosted project before its push; run it on yours, and again if Supabase changes:
   ```sql
   select has_table_privilege('postgres', 'auth.users', 'DELETE'),
          has_table_privilege('postgres', 'auth.flow_state', 'DELETE'),
          has_table_privilege('postgres', 'auth.audit_log_entries', 'DELETE');
   ```
   All three must be `t`. If one is not, stop and tell the team: deletion would fail, deleting nothing.
2. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261216160000_delete_account.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first. If it says a migration would be inserted before the last one applied, run none of the commands it suggests either, and never add `--include-all`.
3. **Try it once, with a real inbox you control.** The code comes by email, so the address must be one whose mail you can read, such as a second address of your own or a `+delete` variant of yours if your mail provider supports it (for example `you+delete@yourdomain`); a made-up address gets no email. Make a throwaway account for it with `pnpm owner:create`, as under "On a hosted Supabase project" (the project URL and a secret key set in the shell for that one command), sign in as it, open Settings, "Delete account", "Email me a code", and enter the code. Then, in SQL Editor, put that address in place of `<the address>` in all three places:
   ```sql
   select (select count(*) from auth.users where lower(email) = lower('<the address>')) as accounts,
          (select count(*) from auth.audit_log_entries
            where lower(payload ->> 'actor_username') = lower('<the address>')
               or lower(payload -> 'traits' ->> 'user_email') = lower('<the address>')) as log_entries;
   ```
   It reads counts only. Both must be 0. On a project that keeps the sign-in service's log out of the database, as the table under "On a hosted Supabase project" asks, `log_entries` gives 0 whatever the deletion did, and a number above 0 means "Write audit logs to the database" has been turned on. If either is not 0, tell the team.
4. **The public page** is published with the privacy policy and the terms (USE-99), not with this change. Its text is in docs/DESIGN.md, "Delete your account (USE-105)", section 5. Give its address to the Play listing once it is live.

### USE-143: no readable copy of saved content is left in the database or storage

**The owner applied `20261216150000_no_readable_content.sql` to the hosted project on 16 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. **It can't be undone.** It deletes what was saved before encryption was complete, and drops the readable columns, the database's word index on them and `search_items`. From the push on, no earlier version of the app works. This version reads only the encrypted columns, so it works on your database both before the push and after it: **deploy this version first, then push.** About 20 minutes. Do the steps in this order.

1. **Delete the old items in the app,** after exporting anything you want to keep. "Old" is every item saved before USE-140's version went live on your copy, which query A in step 2 counts. This can't be undone. Delete them in the app, so each file goes with its item. Also delete any database download you made from the dashboard before today: it holds readable content. An export zip is your own copy on your own device, and it is readable.
2. **Run query A,** in SQL Editor. It reads counts, sizes and file numbers only, never content, and changes nothing. Put the time USE-140's version went live on your copy in place of `<USE-140 live time>`, as a timestamp such as `2026-12-16 10:00:00+00`:
   ```sql
   select
    (select count(*) from public.items where source_url is not null or final_url is not null or user_note is not null) as readable_items,
    (select count(*) from public.item_content where title is not null or summary is not null or item_type is not null or cardinality(tags) > 0
       or extracted_text is not null or owner_title is not null or owner_tags_added is not null or owner_tags_removed is not null) as readable_content,
    (select count(*) from public.item_embeddings where dimensions <> 2048) as plain_vectors,
    (select count(*) from storage.objects where bucket_id = 'items' and (metadata ->> 'mimetype') is distinct from 'application/octet-stream') as files_not_sealed,
    (select count(*) from public.items where created_at < '<USE-140 live time>') as items_before_use_140,
    (select count(*) from public.jobs where status in ('queued','running')) + (select count(*) from public.image_cleanups where status in ('queued','running')) as open_work,
    (select pg_size_pretty(sum(pg_total_relation_size(r))) from unnest(array['public.items','public.item_content','public.item_embeddings']::regclass[]) r) as size,
    (select string_agg(c.relname || '=' || pg_relation_filenode(c.oid) || '/' || coalesce(pg_relation_filenode(nullif(c.reltoastrelid, 0))::text, '-'), ' ' order by c.relname)
       from pg_class c where c.oid in ('public.items'::regclass, 'public.item_content'::regclass, 'public.item_embeddings'::regclass)) as filenodes;
   ```
   The first six columns must each be `0`. If one isn't, delete what it points to in the app and run it again; if `open_work` isn't, wait a few minutes. Write down `size` and `filenodes`: step 6 compares them.

   Then this, which reads counts only, so a vector of another size is never mistaken for a leftover:
   ```sql
   select model, dimensions, count(*) from item_embeddings group by 1, 2;
   ```
   It should show only `text-embedding-3-small` with `2048`: the scrambled vectors. A row with `1536` is a plain vector left from an item described before USE-139, which `plain_vectors` counts too: delete that item. Any other model, or any other size, means the embedding model was changed: tell the team before going on, since the push stops on any vector that is not 2,048 numbers.
3. **Deploy this version.** The database is unchanged, so rolling back to the earlier version still works until step 4.

   **Wait before pushing.** In Vercel, Deployments, the new production deployment must show Ready and be the current production deployment. Only then go on to step 4. The version before it reads the readable columns, so a push while it still serves production breaks every page until the new one takes over. If the deployment fails, push nothing and tell the team.
4. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261216150000_no_readable_content.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first.
   - If it stops with one of these, this migration changed nothing. Delete what it names in the app if you can, run query A again, and tell the team:
     - `readable content is left in items; nothing was changed; see USE-143`
     - `readable content is left in item_content; nothing was changed; see USE-143`
     - `a vector that is not scrambled is left; nothing was changed; see USE-143`
     - `a file that is not encrypted is left; nothing was changed; see USE-143`

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first. If it says a migration would be inserted before the last one applied, run none of the commands it suggests either, and never add `--include-all`.

   From here on, no earlier version of the app works.
5. **`VACUUM FULL`.** Dropping a column, or deleting a row, leaves its bytes in the table's files until the table is written out again. In SQL Editor, run this one statement in a run of its own, with nothing before or after it:
   ```sql
   vacuum (full, verbose) public.items, public.item_content, public.item_embeddings;
   ```
   It locks each table in turn while it writes it out again. While it runs, saves, home, search and the worker wait, and fail only if the wait passes 8 seconds. At today's size each lock lasts well under a second: on a laptop's local stack it took 72 ms for 2.6 MB, 126 ms for 25 MB and 400 ms for 140 MB, and the hosted project is about 4 times slower, so under 2 seconds even at 140 MB (query A's `size` is the real size). Run it when nothing is being saved. If SQL Editor refuses it because it is inside a transaction block, make sure it is the only statement in the run. If it still refuses, tell the team; don't wrap it in anything.
6. **The check.** Run query B, which reads no content:
   ```sql
   select
     (select coalesce(string_agg(table_name || '.' || column_name, ', ' order by table_name, column_name), '')
        from information_schema.columns
       where table_schema = 'public' and table_name in ('items', 'item_content', 'item_embeddings')
         and data_type not in ('uuid', 'bytea', 'boolean', 'smallint', 'integer', 'timestamp with time zone', 'USER-DEFINED')
         and not (data_type = 'ARRAY' and udt_name = '_int4')) as text_columns,
     (select count(*) from public.items
       where (kind = 'link') <> (source_url_sealed is not null)
          or (kind = 'note' and user_note_sealed is null)
          or substring(coalesce(source_url_sealed, final_url_sealed, user_note_sealed, '\x01') from 1 for 1) <> '\x01'
          or substring(coalesce(final_url_sealed, '\x01') from 1 for 1) <> '\x01'
          or substring(coalesce(user_note_sealed, '\x01') from 1 for 1) <> '\x01') as items_not_sealed,
     (select count(*) from public.item_content
       where exists (select 1 from unnest(array[title_sealed, summary_sealed, item_type_sealed, tags_sealed, extracted_text_sealed,
                                                owner_title_sealed, owner_tags_added_sealed, owner_tags_removed_sealed]) v
                      where v is not null and (octet_length(v) < 29 or substring(v from 1 for 1) <> '\x01'))) as content_not_sealed,
     (select count(*) from public.item_embeddings where dimensions <> 2048) as plain_vectors,
     (select count(*) from storage.objects where bucket_id = 'items'
         and (metadata ->> 'mimetype') is distinct from 'application/octet-stream') as files_not_sealed,
     (select allowed_mime_types::text from storage.buckets where id = 'items') as bucket_types,
     to_regproc('public.search_items') is null and to_regproc('private.search_words') is null as old_search_gone,
     (select string_agg(c.relname || '=' || pg_relation_filenode(c.oid) || '/' || coalesce(pg_relation_filenode(nullif(c.reltoastrelid, 0))::text, '-'), ' ' order by c.relname)
        from pg_class c where c.oid in ('public.items'::regclass, 'public.item_content'::regclass, 'public.item_embeddings'::regclass)) as filenodes;
   ```
   It should show:
   - `text_columns`: exactly `item_content.model, item_embeddings.model, items.file_path, items.kind, items.read_failure, items.status`, where `items.read_failure` (USE-207) holds one of six fixed words, never content;
   - `items_not_sealed`, `content_not_sealed`, `plain_vectors` and `files_not_sealed`: `0`;
   - `bucket_types`: `{application/octet-stream}`;
   - `old_search_gone`: `true`;
   - `filenodes`: every number different from query A's.

   The owner's first `VACUUM FULL` run on 16 December 2026 didn't rewrite the tables: the file numbers were unchanged, and this comparison is what caught it. So don't skip it.

   Then run health check 29: `select title from item_content limit 1` must answer `column "title" does not exist`. Save a link, a note and a picture, and find each by a word and by meaning (health checks 25, 26 and 27). In the Storage browser, open the picture's file: it shows only bytes. Any other result: tell the team.

   Last, find out when your provider's backups from before the push were made and when they age out: until then they hold readable copies, which the app can't reach (threat 237). For the hosted project:

   - Backups from before the push: none listed. The owner checked Database → Backups on 16 December 2026 (Free plan), and Tuckaway's own backup (USE-47) was not running yet. Supabase's help article on free projects says it is "currently taking up to 7 daily backups that will be available for you once you upgrade", so the dashboard doesn't list them. If it took them, those from before the push hold readable copies, which the app can't reach and the owner can't open without upgrading, and the last of them is gone by about 23 December 2026 (threat 237).

### USE-106: a new person can create an account with an email code, and sign-ups stay closed until you open them

**The owner applied `20261216100000_sign_ups.sql` to the hosted project on 16 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. Apply it before you deploy this version. Nothing is opened by it: sign-ups stay closed until `SIGN_UPS=open` is set on Vercel (USE-113). There is nothing to delete first, and no Vercel setting to change.

1. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261216100000_sign_ups.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first.
2. **Then deploy this version.**
3. **After the deploy,** run health check 28 and the trigger check under "On a hosted Supabase project": `sign_up_claim` is among its rows. Leave "Allow new users to sign up" Off in Supabase, for good.

- **What changes now.** The sign-in page's quiet line reads "Private by default. Nobody else using Tuckaway can see what you save." Nothing else on it changes while sign-ups are closed. `/sign-in/create` exists and says "Sign-ups are closed". The scheduled run also looks for sign-ups nobody claimed, and finds none.
- **The SQL Editor step to change a limit now has four numbers** (`accounts_max` added). The three-number version fails once this is applied.

### USE-140: saved images are stored encrypted, and still show, export and get described as today

**The owner applied `20261216090000_sealed_images.sql` to the hosted project on 16 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. Apply it before you deploy this version. It lets the `items` bucket take the label every encrypted file is stored with, and adds the function the worker's image clean-up reads its account's key with. It first checks that the bucket keeps no earlier versions of a file, and stops if it does: the coordinator checked that on 16 Dec 2026, and hosted storage answered `DISABLED` (off). There is nothing to delete first, and no Vercel setting to change.

1. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261216090000_sealed_images.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first.
   - If it stops with `the items bucket keeps earlier versions of files`, this migration changed nothing. Leave the bucket as it is and tell the team.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first.
2. **Then deploy this version.** The app before it keeps working after the push. If the app were deployed first, every image save would fail until the push.
3. **During the deploy,** an image whose upload and save are answered by different versions fails once with "start again"; trying again works. Save nothing in those two minutes.
4. **After the deploy,** run health check 27.

Pictures saved before this show "This item can't be shown" on their page, are left out of an export (listed in `missing.json`), and are not described again; their row on home shows the kind's icon. The owner accepted this on 11 Dec 2026; USE-143 deletes them. A browser that showed one before the deploy can keep showing it from its own cache until that is cleared. From here on, fix forward: an older version of the app can't describe or clean the images saved since.

### USE-139: search by meaning works on vectors scrambled with each account's key

**No migration, no Vercel setting and nothing to delete:** deploy this version.

- **What changes.** Every search-by-meaning vector stored from then on is scrambled with its account's key first: when an item is described, described again, or gets a missing vector later (USE-51). Search scrambles its query's vector the same way, so it finds the same items in the same order, with the same 0.30 floor and 0.45 strong mark, in one search call. It is not encryption: the threat model's threat 224 says what it hides and what it doesn't.
- **Items described before this are no longer found by meaning.** Their vectors stay as they were and search leaves them out. Their words still find them. The owner accepted this on 11 December 2026; USE-143 deletes those items.
- **Stored size.** Each vector is 2,048 numbers, about 8 KB, where it was 1,536, about 6 KB: a third more vector storage. An active account's month is about 2.2 MB of database instead of 2.0 MB, and 30 accounts at 500 items hold about 123 MB of vectors, 31 MB more. The free-plan table in `docs/ARCHITECTURE.md`, "Many users", has the numbers.
- **During the deploy.** For the minute or two when the old version still answers some requests, an item it describes gets a plain vector, which the new version leaves out of search by meaning, as it does older items; such an item is still found by its words. A search the old version answers finds only older items by meaning. Nothing fails, and nothing is lost.
- **Rolling back** to an earlier version makes search by meaning find only items described before this, and stores plain vectors again. Fix forward instead.
- **After the deploy,** run health check 26.

### USE-137, part 2: links and notes are stored encrypted, whichever way they are saved

**The owner applied `20261212090000_sealed_notes_and_links.sql` to the hosted project on 11 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. Apply it before you deploy this version. There is nothing to delete first, and no Vercel setting to change.

1. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261212090000_sealed_notes_and_links.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first.
2. **Then deploy this version.** Until the deploy, saving with a capture token fails; saving in the app works.
3. **Two minutes after the deploy,** run health check 25. Save nothing in those two minutes: the last run of the old version could fail to describe it.

From here on, fix forward: an older version of the app can't describe the items saved since. A note saved before this with "Don't analyze" on is still not found by its words.

### USE-137, part 1: descriptions, final links and corrections are stored encrypted, and search uses fingerprints

**The owner applied `20261211110000_search_fingerprints.sql` (USE-138) and `20261211120000_sealed_descriptions.sql` to the hosted project on 11 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. Apply both before you deploy this version. The first turns on `intarray`, which comes with Postgres and needs no setting. **From this version on, losing both copies of the main key loses saved content for good.**

1. **Check both offline copies of the main key** with `pnpm content-key:check` ("The content key"). Each must print `match`.
2. **Delete every saved item in the app, then save nothing until step 5.** In SQL Editor, this should show `0`:
   ```sql
   select count(*) from public.item_content;
   ```
3. **Apply both** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261211120000_sealed_descriptions.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first.
   - If it stops with `item_content is not empty`, an item was described meanwhile. Delete it and run both lines again: it no longer lists the first file.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first.
4. **Then deploy this version.** Until the deploy, corrections fail and items wait to be described.
5. **After the deploy,** run health check 25 (since part 2, it also checks the note itself).

From here on, fix forward: an older version of the app can't describe or correct items.

Until part 2 was live, a new item was found by its words only once it had been described, and one saved with "Don't analyze" isn't found by them. And from now on a search for two Chinese or Japanese characters finds only a word that is just those two.

### USE-138: word search on fingerprints

Nothing to do on its own: its migration, `20261211110000_search_fingerprints.sql`, goes with USE-137, part 1's, above, in the same push.

### USE-136: every screen reads encrypted items, and shows "This item can't be shown" when one won't decrypt

**The owner applied `20261211105000_sealed_content_columns.sql` to the hosted project on 11 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. The migration adds an empty encrypted twin beside each column of saved content, with checks on its shape, and rebuilds `search_items` to return them (see "Reading sealed content" in docs/ARCHITECTURE.md, section 6). Nothing is encrypted by it (USE-137 does that). The new app reads columns the old schema doesn't have, so a deploy before the push would make home, search and items answer errors until the push: push first. No Vercel setting is needed.

1. **If you have not applied USE-153's and USE-157's migrations, do step 1 of each of their notes first.** Their `20261211090000_canonical_key_ids.sql` (USE-153, below) and `20261211100000_search_words_stand_ins.sql` (USE-157, below) go before this one, and the push in the next step applies them too.
2. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261211105000_sealed_content_columns.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists this migration and every later one, each with its own note in this section: take those notes oldest first. This migration alone doesn't affect the running app: it adds empty columns and checks, and `search_items` keeps what that app reads. Each new check reads its table once under a lock: milliseconds at today's size.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first.
3. **Check it** in SQL Editor. It should show `11`:
   ```sql
   select count(*) as sealed_columns from information_schema.columns
    where table_schema = 'public' and table_name in ('items', 'item_content') and column_name like '%\_sealed';
   ```
4. **After you deploy this version,** open home and one item, search for a word you know is saved, and start an export and cancel it. Everything shows as before. If a tab was already on the export page, reload it first: a page loaded before the deploy refuses the new records, and its export stops with an error.

### USE-157: the slowest known text's search words take a quarter of the time

**The owner applied `20261211100000_search_words_stand_ins.sql` to the hosted project on 11 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. The migration replaces `private.search_words` with the same signature and grants, and sets both search columns' expressions again, unchanged, which rewrites `items` and `item_content`: text built to be slow gets its search words in about a quarter of the time, with the same words but for one difference on purpose. In a page or note that names certain paths and a link such as `https://social.example/@kim@example.org` close together, that link's words get `$` in place of its first `@`, and in general in place of every `@` in a link's path that letters or digits, or none, and then another `@` follow (see "Differences on purpose" under "How saved text becomes search words" in docs/ARCHITECTURE.md, section 4). The owner accepted that for Tuckaway (USE-157's owner question 1, 11 Dec 2026); applying the migration brings it to your copy too. Nothing in the app changes, so it does not matter whether you deploy or apply first. No Vercel setting is needed.

1. **Before applying, look at the size of what it rewrites.** The migration rewrites `items` and `item_content` under a lock, as USE-145's did, and saves and searches wait until it ends. In SQL Editor run:
   ```sql
   select count(*) as items, coalesce(sum(char_length(extracted_text)), 0) as text_characters from public.item_content;
   ```
   On a busy laptop's local stack, 1,000 items with 20,000 characters of page text each took 3.2 s to 4.5 s in different runs, about what USE-145's migration took in the same runs; expect perhaps two to three times that on a hosted project. Apply it at a quiet moment.
2. **If you have not applied USE-153's migration, do step 1 of its note below first.** Its `20261211090000_canonical_key_ids.sql` goes before this one, and the push in the next step applies both.
3. **Apply it** from `main`, once `main` on GitHub holds this version, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261211100000_search_words_stand_ins.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. If it is the only one, answer yes.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first.
4. **Run health check 24,** and write down both of its results.

### USE-153: content-key follow-ups, before anything is encrypted

**The owner applied `20261211090000_canonical_key_ids.sql` to the hosted project on 11 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. It goes after `20261210110000_bounded_search_words.sql` (USE-145, below). It changes one check on `account_keys`: a main key's id has one written form, `k0` for made-up keys and `k1` to `k999` with no leading zero (decision 124). Nothing changes on Vercel: a key made by `pnpm content-key:new`, such as your `k1`, is already in that form. Nothing in the app depends on the check, so it does not matter whether you deploy or apply first.

1. **Look at the key ids stored.** In SQL Editor run:
   ```sql
   select kek_id, count(*) from account_keys group by kek_id;
   ```
   Expect only `k1`. If anything else shows, stop and tell the team: the migration would refuse it and change nothing.
2. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261211090000_canonical_key_ids.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first. If it says a migration would be inserted before the last one applied, run none of the commands it suggests either, and never add `--include-all`.
3. **Optional: check each offline copy of the key** with `pnpm content-key:check`, as "The content key" describes. It takes the whole line as you stored it, `CONTENT_KEY=k1.…`, as well as the value alone.

### USE-145: hostile text can't make the database spend minutes on search words

**The owner applied `20261210110000_bounded_search_words.sql` to the hosted project on 11 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. It goes after `20261210100000_account_keys.sql` (USE-134, below). It adds one function, `private.search_words`, gives both search columns new expressions that call it, and replaces `complete_enrich_job` with the same signature so that a store makes the search words once, so text built for Postgres's word parser can no longer make a save, a stored description or a correction cost the database minutes, or fail (see "How saved text becomes search words" in docs/ARCHITECTURE.md, section 4). Nothing in the app changes, so it does not matter whether you deploy or apply first. No Vercel setting is needed.

1. **Before applying, look at the size of what it rewrites.** The migration rewrites `items` and `item_content` under a lock, and saves and searches wait until it ends. In SQL Editor run:
   ```sql
   select count(*) as items, coalesce(sum(char_length(extracted_text)), 0) as text_characters from public.item_content;
   ```
   On a laptop's local stack, 1,000 items with 20,000 characters of page text each took 2.1 s to 3.4 s in different runs; expect perhaps two to three times that on a hosted project. Apply it at a quiet moment.
2. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261210110000_bounded_search_words.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first.
3. **Run health check 22** if you have not run it since USE-135: the break characters rest on the same character tables, so its fingerprint should equal the local one.
4. **Run health check 24,** and write down both of its results.

### USE-134: each account gets its own content key

**The owner applied `20261210100000_account_keys.sql` to the hosted project by 11 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. It goes after `20261210090000_images_through_the_app.sql` (USE-130, below). The migration adds `account_keys`, one row per account holding its key wrapped, and the three functions that make a key once: for a session, for a capture token's owner and for a running job's user. Nothing is encrypted yet (USE-137). Do these in this order; until the last step, the running app is not affected:

1. **Make the key, keep two offline copies, and set both settings on Vercel** for Production only: steps 1 to 4 of "The content key", from your checkout of `main`. A running app from before this version does not read the settings. **Losing both copies of `CONTENT_KEY` loses every saved item for good, backups included, once content is encrypted. Nobody can recover it.**
2. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261210100000_account_keys.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first. A running app from before this version ignores the new table.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first. If it says a migration would be inserted before the last one applied, run none of the commands it suggests either, and never add `--include-all`.
3. **Then deploy this version.** Save a note and run health check 23.

If the new app goes live without the settings, or with a wrong key, every save, from the app and from capture tokens, answers with a server error and the log names the fault once (see "The content key"); no item is added and no key is made, while reading and editing what is already saved still work. Without the migration, every save answers with a server error until it is applied. From this version on, a preview deployment cannot save (see "Settings on Vercel").

### USE-146: Node.js 26 and Supabase CLI 3, brought by the repository

No migration, and nothing to apply to the hosted project.

- **Vercel builds and runs the app on Node.js 26,** because `engines.node` in `package.json` says `26.x`; no setting is needed. Until the project's own setting says 26 too, each build log keeps one warning, that the Node.js Version in your Project Settings ("22.x") will not apply. To clear it, set Settings > Build and Deployment > Node.js Version to 26.x. Nothing else changes with it.
- **Run `pnpm install` in your checkout of `main`.** It downloads Node.js 26 and Supabase CLI 3 into the checkout, as under "Running locally". Your shell's own Node.js and a Homebrew `supabase` stay as they are, and this repository no longer uses them. Keep your shell on Node.js 22 (see "Running locally"). `npm` and `npx` still work in the checkout; from then on, a package started there with `npx` runs on the checkout's Node.js 26.
- **Supabase commands for the hosted project run through pnpm and need `--remote`:** `pnpm exec supabase db push --remote`, `pnpm exec supabase migration list --remote`. Supabase CLI 3 sends a command without `--remote` to the local stack, so a plain `supabase db push` would leave the hosted database as it was. Before a change to the hosted project it asks whether to go ahead: answer yes once you have checked that the project it names is yours. Check that your existing link still works with `pnpm exec supabase migration list --remote` before your next push: it should name your project. If it asks you to log in, or lists your projects for you to pick one, the link did not carry over: stop it with Ctrl-C and run the `login` and `link` lines of step A2.
- **The local stack runs newer images:** Postgres 17.12, as on the hosted project (it was 17.6), storage 1.103.0, sign-in 2.199.0 and PostgREST 16.6. A checkout linked with `supabase link` uses the hosted project's versions of the services instead, as before. `supabase/config.toml` has the names Supabase CLI 3 asks for: `[local_smtp]` instead of `[inbucket]`, and `enabled` instead of `enable_signup` in `[auth.email]` and `[auth.sms]`. Restart a running local stack with `pnpm db:stop` and `pnpm db:start`.

### USE-130: images are shown through the app

**The owner applied `20261210090000_images_through_the_app.sql` to the hosted project by 11 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. It goes after `20261209080000_request_limits.sql`. It adds a storage policy, `items_files_no_download_links`, that stops every signed-in session from signing a download link for the `items` bucket, the image kind of request count (`take_image_request`, counted in units of 256 KiB), and `private.count_request_units`, of which `count_request` is now the one-unit form.

**Whichever goes first, something fails until the other follows:**

- **Migration first, new app after** (push, then deploy): until the new app is live, the old app's thumbnails and item pictures show their placeholders, and its export fails for images, because the old app signs a link for each and the database now refuses. Nothing is lost, and this lasts the few minutes until the new deployment is live.
- **New app first, migration after** (deploy, then push): until the migration is applied, `take_image_request` does not exist, so every picture answers with a server error, and the old gap stays open meanwhile.

**Recommended: push first, then deploy.**

1. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261210090000_images_through_the_app.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first.
2. **Then deploy this version.** No Vercel setting is needed: leave `REQUEST_LIMIT_IMAGE` blank for the default of 200 units a minute and 400 a day (see "Request limits for each account"). Then run health checks 1 and 20. A week later, look at Vercel's usage page for Fast Origin Transfer and function invocations, against the estimate in docs/ARCHITECTURE.md, "Images through the app".

### USE-116: request limits for each account

**The owner applied `20261209080000_request_limits.sql` to the hosted project by 11 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. It goes after `20261209070000_file_limit.sql`. It adds the request count (`private.request_counts`, `take_request`), changes `verify_capture_token` to count a token's request in the same call, and adds `private.stop_account` and `private.restart_account`.

**Whichever goes first, something fails until the other follows:**

- **New app first, migration after** (deploy, then push): until the migration is applied, `take_request` does not exist, so search, the item page's data ("Show more", an item's text and picture), the export and every save, from the app and from capture tokens, answer with a server error. Home and the item page still load, and nothing is lost or written.
- **Migration first, new app after** (push, then deploy): until the new app is live, the old app asks `verify_capture_token` with one argument, which the migration replaced, so saving with a capture token answers with a server error. The app's own pages keep working.

**Recommended: push first, then deploy.** That order breaks the least: only saving with a capture token, and only until the new deployment is live.

1. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `git switch --detach` checks out `main`'s files without making a branch of your own, and `git switch main` takes you back; git stops before switching if your uncommitted changes would be overwritten, so commit or put them aside first. `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261209080000_request_limits.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first.
2. **Then deploy this version.** The defaults need no Vercel setting: leave the four `REQUEST_LIMIT_*` settings blank, or set them (see "Request limits for each account"). Then run health check 21 with a test account.

### USE-101: each account has 25 MB for images

**The owner applied `20261209070000_file_limit.sql` to the hosted project by 11 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. It goes after `20261209060000_app_ai_ceiling.sql` (USE-100, below). From then on every account can keep 25 MB of images (see "Item limits for each account"). The migration also gives `private.account_limits()` a third number, `files_bytes_max`, so the SQL Editor step to change a limit takes every number "Item limits for each account" shows today; a version with fewer fails. If the migration fails with a permission error on `storage.objects` or `storage.s3_multipart_uploads`, your project does not let its database owner add the triggers: this migration changes nothing, and the team needs another plan.

**Apply the migration and deploy the new app together.** The migration makes storage refuse to sign upload links for the bucket, and the app before this change saved every image with one; the new app sends the bytes itself (decision 116). Between the two steps, image saves from the old app fail with a server error and nothing is stored; links and notes are unaffected. So deploy straight after the push, or apply both at a quiet moment. **Capture-token clients that upload images** must change to the new upload (see "Saving with a capture token"); old ones get 415 at the upload step. Images are now capped at 4 MB after the device makes them smaller (it was 10 MB).

1. **Before applying, check each account's space for images** (the owner's decision of 9 December 2026, USE-100 question 9). In SQL Editor run:
   ```sql
   select split_part(name, '/', 1) as account, round(sum((metadata->>'size')::bigint) / 1048576.0, 1) as mb
     from storage.objects where bucket_id = 'items' and metadata ? 'size' group by 1 order by 2 desc;
   ```
   An account above 25 loses nothing, but can't save images until it deletes some or you raise the limit for everyone; links and notes still save.
2. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261209070000_file_limit.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first. If it says a migration would be inserted before the last one applied, run none of the commands it suggests either, and never add `--include-all`.
3. **Then deploy this version, straight after.** Settings > Limits shows "Space for images" with the same number. Then run health check 20.

### USE-100: a daily AI ceiling for the whole app

**The owner applied `20261209060000_app_ai_ceiling.sql` to the hosted project by 11 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. It goes after `20261209040000_item_limits.sql` (USE-102) and `20261209050000_google_identities.sql` (USE-119), both below. It adds the admission the worker asks before every paid call, the whole app's marks on `private.ai_credit_events`, three bits to `ai_budget_for_me`, and the bound on `record_search_embedding` (at most 1,000 tokens a call and 1,000 calls a UTC day per account). Apply the migration before this version serves traffic: the new app's admission and screens need the new functions, and until then the worker's check fails closed (no paid call; items wait), search answers by keyword, and the screens show no notice. See "The whole app's daily ceiling (USE-100)" under "The daily AI ceiling".

1. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261209060000_app_ai_ceiling.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first. If it says a migration would be inserted before the last one applied, run none of the commands it suggests either, and never add `--include-all`.
2. **Then deploy this version.** The app's default for `AI_DAILY_CEILING_APP_USD` is $1.00, so leave it blank on Vercel or set the number you decide. A `SEARCH_DAILY_EMBED_CAP` above 1000 set on Vercel is a setting error and turns search to keywords: delete it or set it to 1000 or less.

### USE-119: Continue with Google

**The owner applied `20261209050000_google_identities.sql` to the hosted project by 11 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. Nothing changes for anyone until you turn it on: `GOOGLE_SIGN_IN` is unset, so there is no button. The migration adds `google_identity_allowed`, a trigger on `auth.identities`, and `pnpm hosted:auth` now also turns "Skip nonce check" and manual linking off. The redirect URL changes from your app's address (or empty) to its Google callback, and `pnpm hosted:auth` fails until you change it. After deploying this version:

1. **Set the redirect URL** in the dashboard, as step B5 says.
2. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261209050000_google_identities.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first. If it says a migration would be inserted before the last one applied, run none of the commands it suggests either, and never add `--include-all`.
3. **Run `pnpm hosted:auth <project ref>`** from `main`, as under "On a hosted Supabase project".
4. **Check it took:** the trigger check under "On a hosted Supabase project" lists `google_identity_allowed` among its rows.

To turn Google on, follow "Continue with Google (optional)" from its step 4.

### USE-102: each account has item limits

**The owner applied `20261209040000_item_limits.sql` to the hosted project by 11 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. From then on every account can hold 500 items and add 50 new items a UTC day (see "Item limits for each account"). The migration also makes the day's count, and the capture-token ceiling, use the UTC date whatever time zone a database API caller asks for; on Supabase, whose database runs in UTC, the stored counts mean the same as before.

1. **Before applying, check each account's library** (the owner's decision of 9 December 2026, USE-100 question 9). In SQL Editor run:
   ```sql
   select user_id, count(*) from public.items group by user_id order by 2 desc;
   ```
   An account holding more than 500 loses nothing, but can't save until it deletes some or you raise the limit for everyone.
2. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261209040000_item_limits.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first. If it says a migration would be inserted before the last one applied, run none of the commands it suggests either, and never add `--include-all`.
3. **After applying and deploying,** Settings shows both numbers under "Limits".

### USE-119: codes last 10 minutes, and a new one can be sent after a minute

**The owner applied `20261209020000_drop_reopen_code_window.sql` to the hosted project by 11 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. Decided by the owner on 9 December 2026 (decision 115, which replaces decision 74). A project set up before this still holds a code expiry and an interval of 3600 seconds. Apply the change in this order:

1. **Set the redirect URL** in the dashboard, as step B5 says: from `main`, `pnpm hosted:auth` also checks it (USE-119's "Continue with Google" note above).
2. **Run `pnpm hosted:auth <project ref>`** from `main`, as under "On a hosted Supabase project". It should end with "Every setting the script sent reads back as sent.", with `smtp_max_frequency: 60`, `mailer_otp_exp: 600`, `mailer_otp_length: 10`, `rate_limit_email_sent: 20` and `rate_limit_verify: 60`.
3. **Only then apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261209020000_drop_reopen_code_window.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first. If it says a migration would be inserted before the last one applied, run none of the commands it suggests either, and never add `--include-all`.
4. **Check it took:** the trigger check under step A3 no longer lists `reopen_code_window`.

If the script stops instead, for example because Supabase refuses one of the values (threat 148), nothing it sent is applied: leave the migration unpushed and tell the team. The old settings then keep working as before, because the trigger that lets a second device get a code at once is still there; with the new settings that trigger does no harm either. Pushing the migration first, and then having the script refused, would leave the hour-long wait without that trigger, so a second device, and every device after "Sign out everywhere", could wait up to an hour for a code.

### USE-89: the images of deleted accounts are removed

**The owner applied `20261209010000_deleted_account_files.sql` to the hosted project by 11 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. Decided by the owner on 9 December 2026 (decision 114, which replaces decision 113). It is irreversible in effect: once it is applied and deployed, the scheduled runs remove every file more than 24 hours old in a folder whose account no longer exists, including folders left by accounts deleted before, 200 files per account per run, and nothing keeps a copy. The migration changes one function, `orphan_file_owners`, and writes nothing itself.

1. **Before applying, run the second count in health check 17** and note the numbers.
2. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261209010000_deleted_account_files.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first. If it says a migration would be inserted before the last one applied, run none of the commands it suggests either, and never add `--include-all`.
3. **Afterwards, run it again over the next hours** and see `older_than_a_day` fall.

### USE-70: every device signs in again once

The session cookie is now named `__Host-tuckaway-auth-token`. Browsers accept a cookie with this prefix only from the app's own address over `https`, so a page on another subdomain of your domain, or a plain-`http` reply, cannot plant a session in your browser. The app no longer reads the old `sb-<project ref>-auth-token` cookie. So the first time each browser, and the installed app on your phone, opens the new version, it shows the sign-in page, with no message: sign in again with your email code (and your app code if you use one). The old cookie is deleted from each browser at that visit. Imports that were interrupted can be carried on after you sign in. Capture tokens are not cookies and keep working, so the iPhone shortcut and other token clients need nothing. The old sessions are not ended on the server; to end them, press Settings > Sign out everywhere once you are signed in again. Sign in one device at a time: while a code for your address is unused, no new one is sent, and using it lets you ask for the next at once (threat 36). Every code counts against the project's hourly email limit, 30 an hour with your own mail provider (see "Sign-in emails").

## Owner decisions for the first deployment

These were open for the project's own deployment and were decided by the owner on 6 December 2026, items 8 and 9 on 7 December 2026, items 10 and 11 on 9 December 2026, and item 12 on 18 December 2026. Nothing in the code decides them.

1. **Which AI setting to start with:** `fake` for the first checks, then delete the test items and switch to a real key. With no key at all items wait; they do not fail.
2. **The gateway settings:** the owner has bought gateway credit, so per-request zero data retention is free. `AI_GATEWAY_ZERO_DATA_RETENTION=true`, and `AI_GATEWAY_ONLY_PROVIDERS` lists a company offering zero data retention for each model (`azure` for the embedding model). The USE-39 live check recommends `AI_GATEWAY_ONLY_PROVIDERS=anthropic,azure`; adding `bedrock`, `claudeaws` or `vertexAnthropic` gives describe fallbacks but sends content to more companies, so they are not added: `anthropic,azure` only, with no fallbacks.
3. **Which service sends sign-in emails:** Supabase's own, with the owner's address as a member of the Supabase organisation. Replaced at the first deployment, on 8 December 2026: on the free plan Supabase refused every change to the email templates until custom SMTP was set, so the owner set up Resend's free plan with the project's own domain, a sending-only key limited to that domain, and an interval of 3600 seconds between emails. See "Sign-in emails".
4. **An item that waits for a later try may wait up to about 30 minutes,** which is what the free Schedules give. No pg_cron. The alternative was a once-a-minute job inside the database (Supabase's pg_cron and pg_net) that calls the worker route; it is free, but the worker secret and the app address would then be stored in the database, and the SQL would be set up by hand per deployment.
5. **The open risks in the threat model** that matter for deploying: threat 86 (an item that looks like a wrong setting) was accepted for the first deployment and is now built (USE-52): such an item fails after five runs, using a settings probe the owner approved on 7 December 2026 (threat 139); threat 89 (a deleted account's session) is accepted, and the JWT expiry stays at 3600; threat 92 (deleting an account while its items are being processed): when a person deletes their own account in Settings, or the owner deletes one with this README's steps, the deletion waits for a worker run that holds one of the account's items, so the two can't deadlock (built, USE-105). The risk stays accepted for a deletion in the Supabase dashboard or with the account-administration API, where they still can: Postgres then stops one of the two, which can be tried again. So don't delete an account that way while its items are being processed. Threats 94 to 96 (the Hobby allowance, previews, Schedules in Beta) are accepted: threat 94 with no general rate limit planned on free plans (kept so on 7 December 2026; per-account request limits for when other people can sign in are built, USE-116, with the owner's numbers of 9 December 2026), threat 95 with secrets set for production only, and threat 96 with the fallback this README gives. Threat 97 (an SMTP password) now applies, since the deployment sends through its own mail provider (item 3): the password is a sending-only key limited to the domain. Accepting the risk that remains is awaiting the owner's decision.
6. **The daily AI ceiling (USE-38):** one ceiling for each user, and since USE-100 one for the whole app, $1.00 a day (the owner's decision of 9 December 2026, with imports and background vectors held at 80% of it); the few cents a ceiling can be passed by (threat 110) are accepted; an already-described item still gets its vector at the ceiling; the direct Anthropic provider uses the gateway's published prices by default. Pausing imports early and a warning before a large import were the follow-up, built in USE-56.
7. **Screenshot import (USE-24):** the import page's check starts worker runs (threat 104), imported images count apart from captures (threat 108), at most 1,000 files an import (threat 109), imports use one of the account's worker slots (threat 105), imported images are dated by the import, and "Cancel import" stops uploads only. Large imports with a live model wait until the AI spending ceiling (USE-38) has merged; it now has. Since USE-189 an import stops at 40 of the day's 50 new items, leaving 10 for other saves (the owner's decision of 19 December 2026).
8. **Sign-in codes (USE-31, USE-119):** a code works for 10 minutes, the interval between emails to one address is 60 seconds, a new code replaces the one before it, and the whole app sends at most 20 emails an hour (decided by the owner on 9 December 2026, decision 115, which replaces decision 74: a code and the interval were both 60 minutes, with Supabase's own mail service kept; 60 had replaced the first decision's 30; the mail service was replaced by the owner's own provider on 8 December 2026, item 3); codes have 10 digits, kept on 9 December 2026; no CAPTCHA at first (decided on 7 December 2026); superseded by decision 137 (USE-103): Cloudflare Turnstile, through Supabase's own CAPTCHA on every code request and the app's own check on account creation, chosen by the owner on 16 and 17 December 2026 in place of Vercel BotID (the 9 December 2026 choice), whose licence is not open source. Accepted for now: a flood of wrong codes through the sign-in page (threat 146); a code readable in email previews and notifications for up to 10 minutes (threat 35); guessing from many network addresses, until the authenticator-app second step of USE-49 (threat 147); a stranger replacing the code you are waiting for, at most once a minute, with the new code in your own inbox; and for requests sent together, several emails with one working code, and a burst for one address using up the whole app's emails for the hour or the day (threats 36 and 149).
9. **The authenticator app (USE-49):** the rule lives in the database and the app (decision 76); the app code must follow the email code within 15 minutes, and turning it on needs a sign-in in the last 15 minutes (decision 77); one authenticator app per account, and removing it needs a code from the last 5 minutes, so the README's recovery uses the SQL Editor (decision 78); that code must come from the session that removes it, the account's only one, so turning it off signs your other devices out (decision 96, which amends decision 78); the notice emails only with your own mail provider (decision 79); capture tokens keep working, and creating, listing or revoking them needs both codes (decision 82); the setup suggests a backup of the key, and you turn on MFA for your Supabase account (decision 83); the one-tap "Add to authenticator app" link on phones (decision 85). Accepted: no lockout after wrong app codes on the free plan (threat 152, for now); a fake page relaying both codes (threat 153); app-code checks sharing one allowance per network address on the host (threat 157, for now); someone with an email code signing you out everywhere through Supabase directly (threat 159); a copy of a half-finished sign-in, taken by someone with access to the device, becoming complete with it when it is used within 10 seconds of the app code or kept refreshed (threat 150, decision 95).
10. **Continue with Google (USE-119), decided on 9 December 2026:** stage 1 only, for existing accounts; Gmail and Google Workspace addresses only (a Workspace address needs a matching `hd`); no passwords; the Vercel rate-limit rule extended to `/sign-in/google`; Google's name and picture, which Supabase stores, disclosed in the privacy policy; free brand verification once the privacy policy is live, not Supabase's custom domain; the Google Cloud steps done by the owner under their own account with 2-Step Verification.
11. **Images come through the app, with no upload links (USE-101, decision 116), decided on 9 December 2026:** every image's bytes go to the app's upload endpoint, which stores them in one request, and the database refuses to sign an upload link for the `items` bucket. Any upload link also opened storage's resumable route, whose unfinished parts no limit could count. Images are capped at 4 MB after the device makes them smaller (4 × 1024 × 1024 bytes, under Vercel's 4.5 MB request limit); it was 10 MB. Capture-token clients that uploaded images with a link must send the bytes to the app instead (see "Saving with a capture token"); the owner uses none.
12. **Backups (USE-47), decided on 18 December 2026:** Backblaze B2 in the United States (US East), in the bucket made that day; Object Lock in governance mode for 30 days, set with B2's command-line tool (question 158); no payment method on the B2 account, so nothing can be charged, instead of $0 caps (question 160); the authenticator-app factors are kept in the backups, encrypted (question 161). The privacy policy describes the planned backups from before sign-ups open, in a "being set up" version (USE-176, decided by the owner on 18 December 2026, approved word for word that day and published with tuckaway-site#7), and changes to a "running" version on the day the first backup succeeds, not before. On 20 December 2026 the owner approved the "running" version and the deletion screen's and the item-delete confirmation's lines word for word (question 159), with Healthchecks.io's "Why" in the policy as "Warns us before a free plan runs out, or if a backup fails".

## Checks

```sh
pnpm check      # lint, type check, unit and page tests
pnpm test:db    # cross-account isolation tests against the local database
pnpm build && pnpm test:built   # security headers on every reply of the built app, and no policy violation on its pages in Chrome; needs the local database
pnpm db:reset   # rebuild the local database from the migrations
```

`pnpm check` also runs the check from CI's secret scan job that no version line of the word cutter's `src/lib/search/words/versions.txt` changes (USE-135, USE-152), on your checkout against `origin/main`, so that a pull request merged on local checks while CI cannot run is held to it too. Run `git fetch origin main` first: without an `origin/main` that test fails and says so, and against an old one it checks only the lines that one has. If main has a version line your branch lacks, merge main into the branch.

`pnpm test:built` also searches the build for the content key it was built with (USE-134), so build with the made-up key in `.env.local`, as in "Running locally": `pnpm content-key:new --made-up --out .env.local`, then `pnpm build`. Without one it fails and says so. It also fails when an env file holds anything but a made-up key (USE-153): it names the file and the key's id, and never shows the key.

`pnpm test:built` also loads six pages of the built app in Google Chrome, and fails if the browser refuses anything on them under the content security policy (USE-167). It also checks the share page's rule there (USE-212): a share page that the app's window loads after another site's form asks, and a share made in that window saves at once. The other site is health check 50's page server, started on this computer. And it measures two fits on a narrow screen, in light and dark (USE-164, USE-185): the Text field's email error at 320px with 200% text on sign-in and the create-account step, with the address whole at the default text size from 320px to 412px wide, and home's search placeholder at 320px, whole at the default text size, ending in an ellipsis at 150% and 200%, and hidden while the box has focus where it doesn't fit. It looks for Chrome where it is usually installed on macOS and Linux; to use another Chrome or Chromium, set `CHROME_PATH` in your shell to the program. Without one it fails and says so. Chrome runs headless, with no extensions and a new empty profile in a temporary folder that is deleted afterwards, so it never sees your own profile. A Chrome that gives no answer within 15 seconds of its start is stopped, with every process of its profile, and started once more with a new profile, after a line that names the test file; when the second start gives no answer either, the test fails. It gets none of your shell's environment but `PATH`, `TMPDIR`, `NODE_ENV` and the locale, and no host name but the app's and the other site's, both on this computer, resolves in it, so it calls no Google service. Together these add about 35 seconds, and a few hundred MB of memory while it runs.

`pnpm test:built` also checks, in Chrome on a 320px phone at 100% and 200% text, in light and dark, that the floating Save button never covers the control that has keyboard focus (USE-184): a row that focus comes to, by Tab or by a script that doesn't ask for no scrolling, is scrolled clear of it, whole, also when it is much taller than its title, while a script that asks for no scrolling leaves it where it is; "Show more", reached with Tab, is scrolled clear of it by the page's room alone, to within a pixel; and at the end of the page the last row sits above it. And, on that phone, where focus goes when a step back through history shows home again (USE-188): to the control that led away from it, with home where it was left; not with a row opened earlier that home's answer takes away; from a row that the answer takes away, at once to the row that took its place; and on an empty library back to the guide's link, or to home's heading, read as such, when rows have come in place of the guide.

`pnpm test:live` runs the checks that call a real AI model (`tests/live/`), with the settings in `.env.local`. Nothing else runs them. Without `LIVE_SPEND_CAP_USD` it runs only the free dry run, which makes no AI call; with it, the paid part stops before its spend would pass that many US dollars (at most 0.05). The paid part runs only with `openai/text-embedding-3-small` through Vercel AI Gateway, the model its approval covers, with `AI_EMBED_PRICE_PER_MTOK` blank or at least 0.02, since the cap is worked out from that price; or with the built-in fake model, as a free rehearsal. Run it on a private local stack: it refuses the default port 54321, and it seeds 300 made-up items.

`pnpm test:live:describe` runs the live check of descriptions (`tests/live-describe/`, USE-65). It sends 17 made-up items, USE-40's 16 rebuilt and one more, through the app's own enrichers and describe adapter: the six hostile items three times and the other eleven once, a kept chat with an AI assistant among them, 29 calls, one at a time, with no database. It prints one JSON line per call, with the reply's text escaped and the flags it is read by, and a line of totals, and it writes no file. It refuses to start without `LIVE_SPEND_CAP_USD`, which may be at most 0.02, and it stops before any call whose worst case would pass it. A reply that reports no usage counts at its worst case, and the totals line names it. The paid run takes only `anthropic/claude-haiku-5.5` through Vercel AI Gateway (`AI_DESCRIBE_PROVIDER=gateway`, with `AI_DESCRIBE_BASE_URL` blank), with `AI_DESCRIBE_INPUT_PRICE_PER_MTOK` and `AI_DESCRIBE_OUTPUT_PRICE_PER_MTOK` blank or at least 0.10 and 0.50, since the cap is worked out from them; with `AI_DESCRIBE_PROVIDER=fake` it is a free rehearsal, which `pnpm check` also runs. Run the paid part only within a spend the owner has approved. From a second checkout, such as a worktree, pass the key in that one command's environment, read from the main checkout's `.env.local`, and don't copy the file. The results go on the issue, not in the repository.

Several test runs can share one local stack. Every database and built-app test file holds a lock on the stack while it runs. Most hold it shared and run beside other runs' files. The files in `tests/db/stack-alone.json` hold it alone: they claim from the job or clean-up queue, take the queue's claim lock, change the AI-credit record or time requests, and `pnpm lint` fails if a test file outside the list claims, takes the claim lock or changes that record. A file that has to wait prints "waiting for another test run on this stack", and `pg_stat_activity` names each file that holds the lock or waits for it, as in `tuckaway-tests-stack-lock exclusive db/queue`. When a file that runs alone starts, it sets aside the queued and running work of test accounts (addresses ending `@example.test`) left by runs that stopped, and it stops if any other account has work running or due within a day; the run's later files that run alone are then skipped, without waiting. In watch mode each re-run starts again without that stop, and `tests/stack-runner.test.ts` checks the skipping and the re-run in a vitest of its own. Every run keeps one object, `tuckaway-tests-keep.png`, at the top of the stack's `items` bucket, and no test deletes it. Since USE-143 it holds 29 bytes shaped like a sealed file, labelled `application/octet-stream`, the only label the bucket takes; its name is kept from before. It is kept as a guard: the local Storage service removes the folders that a delete leaves empty, and in storage-api v1.48.28 one run's last delete could remove the bucket's folder while another run was uploading into it. That race isn't seen on v1.112.4, which the stack runs now (USE-244), and the object stays in case a later version brings it back. The app's own worker, started by a dev server after a save or by `pnpm worker:run`, does not hold the lock, so running it on the same stack can still fail tests that claim.

Before the first test of a database, built-app or live run, the setup waits until the local stack sends Tuckaway's own sign-in email (USE-229). In a stack's first seconds the sign-in service may not have loaded Tuckaway's email templates yet, and it then sends its own default, "Your sign-in link", which carries no code, so a test that reads a code from its email would fail because of the stack. The setup asks for one code email at a time, 3 seconds apart, each to a new account of its own (`sign-in-email-check-…@example.test`), until one has the subject `supabase/config.toml` gives it and carries a code. It deletes each account afterwards, with its sign-in email record, the sign-in service's log entries for it and the email, and it holds the stack's lock, shared, while it runs. On a warm stack that is one email and well under 5 seconds, and it prints one line with the time it took. If no such email comes within 60 seconds, the run stops before any test and says so.

Rarely, a test's save, update or database function call gets a 502 from the local stack's API gateway: "An invalid response was received from the upstream server". The gateway keeps an idle connection to the database API for 60 seconds, and the database API closes it after 30 to 60 seconds. When the gateway sends a request on a connection just as it closes, it sends a read or a delete again on a new connection, but not a save, an update or a function call. This comes from the local stack, not from sharing it; run the file again.

## Layout

| Path | Contents |
|---|---|
| `src/app` | The web app |
| `src/lib/ai` | The AI adapter, the only code that talks to an AI provider |
| `src/lib/auth`, `src/lib/supabase` | Sign-in, the session check and the database client |
| `src/proxy.ts` | Turns signed-out visitors away and keeps the session fresh |
| `src/components` | Shared interface parts, built from [the design](docs/DESIGN.md) |
| `scripts` | Tools the deployer runs by hand, including `pnpm check:live` for a deployed copy, the icon drawing and the drawing of the settings probe's made-up picture; and `ci-plan.mjs`, which decides what each CI run checks |
| `vercel.json` | The 15-minute worker schedule and the backup schedule on Vercel |
| `public` | The web app manifest, the app icons and Google's G for "Continue with Google" (from Google's own asset bundle). The share worker is built into it from `src/lib/share/worker/` |
| `android` | The example Bubblewrap manifest for the Android app from Google Play, and its test. The real Android project and its key are never in the repository |
| `src/lib/share` | The Android share target: the device inbox, what a share becomes, and the page's words |
| `src/lib/search/words` | The app's word cutter: the same lexemes as Postgres makes, without the text going to the database (USE-135) |
| `src/lib/crypto` | The content keys: the one reader of the main key, each account's wrapped key, and the sealed-value format (USE-134) |
| `src/lib/keys` | A signed-in session's door to its own account key (USE-134) |
| `src/lib/worker/backup` | The daily backup to Backblaze B2: the read-only database reader, the store, encryption and the run (USE-47). `pnpm backup:restore` (`scripts/backup-restore.mjs`) restores it |
| `src/lib/capacity` | The free limits sign-ups close in front of, the capacity settings and the Healthchecks.io ping (USE-108) |
| `supabase/migrations` | The database schema and access rules |
| `tests/db` | Cross-account isolation tests, sign-in tests and schema checks |
| `tests/fixtures` | Made-up texts and Snowball's test vocabulary for the word cutter's tests |
| `docs` | Architecture, threat model and design |

## License

[AGPL-3.0](LICENSE). Parts come from PostgreSQL and the Snowball project under their own licences: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
