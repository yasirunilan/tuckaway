# Tuckaway

Save it now, find it later.

Tuckaway is a private, open-source app for the things you want to keep: links, screenshots and notes. You save an item from your phone in two taps. The app reads and indexes it in the background, and you find it later from vague memory through one search box.

## Status

Early development. The foundations are built: the data model with per-user access rules, the tests that prove users cannot reach each other's data, the AI adapter, and sign-in. Saving works: a capture endpoint for a signed-in session or a capture token, a background worker that describes notes, links and images, a home screen that lists what is saved, adds to it and searches it, a read-only page for one saved item, and a settings page that creates and revokes capture tokens. Installing on a phone and deployment are not built. Checked once against a live model (Claude Haiku 5.5 and text-embedding-3-small through Vercel AI Gateway, 5 December 2026) on a local database. That check found that a long page in a script such as Sinhala and a screenshot full of text lost their descriptions, and that some billed tokens were not counted. The fixes were checked once against the same live model on the same day: the long Sinhala page ended ready with a title, summary, tags, page text and a vector from one describe and one embed request (5.1 s), the text-dense screenshot ended ready with a real description and about 12,700 characters of its text from one cut request that was kept (14.3 s, against 43 s and the placeholder title before), the gateway accepted the setting that switches reasoning off and reported 0 reasoning tokens on the 2 requests where that was recorded, the model kept the field order in the 2 replies whose key order was recorded, and the app's token counters equalled the gateway's numbers exactly (compared in total for the first of two runs and request by request for the second). Still unverified: an embedding refused by a live model and the shorter second embed request, the short second describe request, a hosted database, any other provider or model, a provider that answers "too many requests", and memory during a real call. `docs/ARCHITECTURE.md` has the exact state.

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

The project URL is also written into the app's content security policy, as the one other origin pages may load images from and send requests to. Like every `NEXT_PUBLIC_` setting it is fixed when the app is built: a copy built with one project URL and run with another shows no images and cannot upload. It must be `https`, or `http` on `localhost`, `127.0.0.1` or `[::1]`; any other value stops `pnpm build` and `pnpm start` with a message that names the setting.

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

The local sign-in settings are in `supabase/config.toml` and the emails are in `supabase/templates/`. After changing either, run `pnpm db:stop` and `pnpm db:start`.

### On a hosted Supabase project

Set these in the Supabase dashboard, under Authentication, to match `supabase/config.toml`:

| Setting | Value |
|---|---|
| Allow new users to sign up | Off |
| Allow anonymous sign-ins | Off |
| Email provider | On |
| Email code length | 8 |
| Email code expiry | 600 seconds |
| Confirm email | On. Otherwise a change of address made with a session is applied at once |
| Secure email change | On |
| Secure password change | On |
| Minimum password length (Providers > Email) | 73. Supabase refuses any password longer than 72 characters, so no password is ever accepted. If the dashboard will not take 73, try the Management API (`PATCH /v1/projects/{ref}/config/auth` with `password_min_length: 73`); if that refuses too, tell the team (threat 12) |
| Send SMS hook (Hooks) | On, type Postgres, function `private.refuse_sms`. The function comes from the migrations; apply them first. It refuses every text message, so a phone number is never attached to an account |
| "Magic Link" email template | Subject "Your Tuckaway sign-in code" and the body from `supabase/templates/magic_link.html`. It must contain `{{ .Token }}` and no link. The default template contains only a link, and sign-in does not work with it |
| "Confirm signup" email template | Subject and body from `supabase/templates/confirmation.html`. No code and no link. Tuckaway never asks for this email, but anyone can ask the sign-in service to send it again while an account is being created |
| "Invite user" email template | Subject and body from `supabase/templates/invite.html`. No code and no link. The owner-creation script makes the account through an invitation without sending this email; the dashboard's "invite" button would send it |
| Phone provider | Off, with "Confirm phone" on (it is called "Enable phone confirmations" in some versions). Otherwise someone signed in could attach a phone number to the account without any notice |
| "Reset Password" email template | Subject and body from `supabase/templates/recovery.html`. No code and no link. The default template holds a code that the sign-in screen would accept |
| "Change Email Address" email template | Subject and body from `supabase/templates/email_change.html`. No code and no link |
| "Reauthentication" email template | Subject and body from `supabase/templates/reauthentication.html`. No code |
| "Password changed" and "Email address changed" notification emails | On, with the subjects from `supabase/config.toml` and the bodies from `password_changed.html` and `email_changed.html` |
| Site URL | The address of your deployed app |
| Redirect URLs | Empty, or the exact address of your deployed app. Never a wildcard |
| Rate limits | Leave the defaults. `supabase/config.toml` raises the code-verification limit to 1,000 for the local database tests only (threat 35) |

Apply the migrations to the hosted database too (`supabase db push`). One of them, `20261206150000_no_passwords_no_phones.sql`, adds the hook's function and a trigger on `auth.users` that refuses any password or phone number written to an account, whichever way it is written. Afterwards, check in the SQL editor:

```sql
select count(*) from auth.users where coalesce(encrypted_password, '') <> '' or phone is not null; -- expect 0
select tgname from pg_trigger where tgrelid = 'auth.users'::regclass and tgname = 'refuse_account_password'; -- expect 1 row
```

If the hosted project refuses the trigger, the length and the hook still close the gap, but the backstop is missing; tell the team (threat 90).

Set the hosted values in the dashboard as above. Do not use `supabase config push`: it would copy `supabase/config.toml` to the hosted project, including the local-only code-verification limit of 1,000 and the localhost addresses. If you ever do, check and change those values first.

Then create your account once. Give the script the hosted project's values in the shell, not in a file, so the secret key is not left on disk:

```sh
NEXT_PUBLIC_SUPABASE_URL=https://<project>.supabase.co SUPABASE_SECRET_KEY=<secret key> pnpm owner:create you@example.com
```

Values set in the shell take precedence over `.env.local`. Check the project address the script prints before trusting the result. Do not create the account with the dashboard's "create user" form. It stores a password, which the database now refuses, so it fails. The dashboard's "Invite user" button does not work either: accepting the invitation with its link or code fails with `500 "Error storing password"`, because Supabase writes a random password, which the database refuses. Only the script's path, an invitation confirmed with the secret key, works.

Only the sign-in email may contain a code, and none of them may contain a link. The subjects of all these emails are in `supabase/config.toml`. Supabase sends them as HTML; there is no plain-text setting, so the templates are bare paragraphs.

Supabase has no setting that turns password sign-in off while keeping email codes. Tuckaway closes it with three settings that work together: the minimum password length of 73, which no password can meet, so a signed-in session that asks Supabase directly to set one is refused and no "password was set" email goes out; the Send SMS hook, which refuses a phone number with a fixed message; and the trigger from the migration, which refuses a password or a phone number however it is written. Password sign-in fails for every account, because no account has a password. See threat 12 in the [threat model](docs/THREAT_MODEL.md). If any of the three is missing on the hosted project, the protection is silently weaker (threat 90), so run the check above after every change to the project.

Supabase's built-in mail service delivers only to members of your Supabase organisation and sends about two emails an hour. That is enough for one owner.

Someone who knows your address can keep you from starting a new sign-in for as long as they keep it up, by asking Supabase directly for a code or a password reset for your address about once a minute. Each request cancels the code you are waiting for, and on the built-in mail service the requests also use up the hourly allowance. Browsers where you are already signed in keep working, and nothing is read or changed. A CAPTCHA on the sign-in service, or a rate limit in front of it, would close this. That work is tracked as USE-31 for Phase 2 and is not designed or built; see threat 36 in the [threat model](docs/THREAT_MODEL.md).

No AI key is needed to try it: set `AI_DESCRIBE_PROVIDER=fake` (and `AI_EMBED_PROVIDER=fake` for vectors) to use the built-in stand-in models.

With a real provider, two limits are worth knowing. A description may be at most 4,000 tokens for a picture, so a screenshot holding more text than that is stored with its title, summary and tags and the text as far as the reply got. And when the embedding model refuses or fails, the item is still described and found by keyword, but has no vector and is not found by meaning; nothing fills that in later yet. `docs/ARCHITECTURE.md` (section 5) has the details.

Saved items are described by a background worker. Locally nothing starts it for you. Set `CRON_SECRET` in `.env.local` and, while `pnpm dev` is running, start one run with:

```sh
pnpm worker:run          # prints the counts of jobs claimed, done, retried and failed
```

## Checks

```sh
pnpm check      # lint, type check and unit tests
pnpm test:db    # cross-account isolation tests against the local database
pnpm build && pnpm test:built   # security headers on every reply of the built app; needs the local database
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
