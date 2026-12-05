# Tuckaway

Save it now, find it later.

Tuckaway is a private, open-source app for the things you want to keep: links, screenshots and notes. You save an item from your phone in two taps. The app reads and indexes it in the background, and you find it later from vague memory through one search box.

## Status

Early development. The foundations are built: the data model with per-user access rules, the tests that prove users cannot reach each other's data, the AI adapter, and sign-in. The app itself, meaning capture, enrichment and search, is not built yet.

## Principles

1. **Private by default.** Each person's data is isolated by the database itself.
2. **No lock-in.** The AI provider, the model and the hosting are replaceable settings.
3. **Saving is instant.** All slow work happens in the background.
4. **Built for one user, structured for many.**

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Threat model](docs/THREAT_MODEL.md)
- [Design](docs/DESIGN.md)
- [Security policy](SECURITY.md)
- [Contributing](CONTRIBUTING.md)

## Running locally

You need Node 22 or later, pnpm, Docker, and the [Supabase CLI](https://supabase.com/docs/guides/local-development).

```sh
pnpm install
pnpm db:start                       # starts a local database and applies the migrations
cp .env.example .env.local          # then fill it in, see below
pnpm owner:create you@example.com   # makes your account; see "Sign-in setup"
pnpm dev                            # http://localhost:3000
```

Fill in `.env.local` using the values that `pnpm db:start` prints: the project URL, the publishable key and the secret key. The AI settings are described in `.env.example`.

## Sign-in setup

There are no passwords. You type your email address, receive an 8-digit code that works once and expires in 10 minutes, and type it in. You stay signed in on that browser until you sign out.

Nobody can create an account from the sign-in screen. Sign-ups are switched off, and the screen gives the same reply for every address. The deployer creates each account from a terminal:

```sh
pnpm owner:create you@example.com
```

The script needs `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SECRET_KEY`. It prints which project it is about to change and the new account's id, never the key. It creates one account with no password and does nothing else. Running it again for the same address changes nothing.

### Locally

1. The script reads `.env.local`, so after `pnpm db:start` and filling that file in, run `pnpm owner:create you@example.com`.
2. Open http://localhost:3000 and ask for a code.
3. No real email is sent. Read the code in the local inbox at http://127.0.0.1:54324.
4. `pnpm db:reset` deletes the account. Create it again afterwards.

The local sign-in settings are in `supabase/config.toml` and the email is `supabase/templates/magic_link.html`. After changing either, run `pnpm db:stop` and `pnpm db:start`.

### On a hosted Supabase project

Set these in the Supabase dashboard, under Authentication, to match `supabase/config.toml`:

| Setting | Value |
|---|---|
| Allow new users to sign up | Off |
| Allow anonymous sign-ins | Off |
| Email provider | On |
| Email code length | 8 |
| Email code expiry | 600 seconds |
| "Magic Link" email template | Subject "Your Tuckaway sign-in code" and the body from `supabase/templates/magic_link.html`. It must contain `{{ .Token }}` and no link. The default template contains only a link, and sign-in does not work with it |
| Site URL | The address of your deployed app |
| Redirect URLs | Empty, or the exact address of your deployed app. Never a wildcard |
| Rate limits | Leave the defaults |

Then create your account once. Give the script the hosted project's values in the shell, not in a file, so the secret key is not left on disk:

```sh
NEXT_PUBLIC_SUPABASE_URL=https://<project>.supabase.co SUPABASE_SECRET_KEY=<secret key> pnpm owner:create you@example.com
```

Values set in the shell take precedence over `.env.local`. Check the project address the script prints before trusting the result. Do not create the account with the dashboard's "create user" form, which requires a password.

Supabase's built-in mail service delivers only to members of your Supabase organisation and sends about two emails an hour. That is enough for one owner. It also means that someone who knows your address can use up the allowance and keep you from signing in for up to an hour; see threat 29 in the [threat model](docs/THREAT_MODEL.md).

## Checks

```sh
pnpm check      # lint, type check and unit tests
pnpm test:db    # cross-account isolation tests against the local database
pnpm db:reset   # rebuild the local database from the migrations
```

## Layout

| Path | Contents |
|---|---|
| `src/app` | The web app |
| `src/lib/ai` | The AI adapter, the only code that talks to an AI provider |
| `src/lib/auth`, `src/lib/supabase` | Sign-in, the session check and the database client |
| `src/proxy.ts` | Turns signed-out visitors away and keeps the session fresh |
| `src/components` | Shared interface parts, built from [the design](docs/DESIGN.md) |
| `scripts` | Tools the deployer runs by hand |
| `supabase/migrations` | The database schema and access rules |
| `tests/db` | Cross-account isolation tests, sign-in tests and schema checks |
| `docs` | Architecture, threat model and design |

## License

[AGPL-3.0](LICENSE)
