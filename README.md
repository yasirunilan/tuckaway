# Tuckaway

Save it now, find it later.

Tuckaway is a private, open-source app for the things you want to keep: links, screenshots and notes. You save an item from your phone in two taps. The app reads and indexes it in the background, and you find it later from vague memory through one search box.

## Status

Early development. The foundations are built: the data model with per-user access rules, the tests that prove users cannot reach each other's data, and the AI adapter. The app itself, meaning capture, enrichment and search, is not built yet.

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
pnpm db:start            # starts a local database and applies the migrations
cp .env.example .env.local
pnpm dev                 # http://localhost:3000
```

Fill in `.env.local` using the values that `pnpm db:start` prints. The AI settings are described in `.env.example`.

No AI key is needed to try it: set `AI_DESCRIBE_PROVIDER=fake` (and `AI_EMBED_PROVIDER=fake` for vectors) to use the built-in stand-in models.

Saved items are described by a background worker. Locally nothing starts it for you. Set `CRON_SECRET` in `.env.local` and, while `pnpm dev` is running, start one run with:

```sh
pnpm worker:run          # prints the counts of jobs claimed, done, retried and failed
```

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
| `supabase/migrations` | The database schema and access rules |
| `tests/db` | Cross-account isolation tests and schema checks |
| `docs` | Architecture and threat model |

## License

[AGPL-3.0](LICENSE)
