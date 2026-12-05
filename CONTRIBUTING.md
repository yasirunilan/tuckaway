# Contributing

Tuckaway is at an early stage and is developed by its author. Bug reports and ideas are welcome as issues.

## Code contributions

Outside pull requests are not accepted yet.

The project is licensed under AGPL-3.0, and the author intends to keep the option of offering it under other terms later. That requires every contributor to sign a contributor agreement. The agreement has not been written yet. Pull requests will open once it is in place.

## Security problems

Do not report these as issues. Follow [SECURITY.md](SECURITY.md).

## Working on the code

Setup is described in the [README](README.md). Before you push:

```sh
pnpm check     # lint, type check, unit tests
pnpm test:db   # cross-account isolation tests; needs `pnpm db:start`
pnpm build && pnpm test:built   # security headers on every reply of the built app; needs `pnpm db:start`
```

Rules that every change must keep:

1. **Every new table has a non-null `user_id` and row-level security.** The catalog tests fail otherwise.
2. **Every new table or file path gets cross-account tests** in `tests/db/`.
3. **No provider-specific AI code outside `src/lib/ai/`.**
4. **No secrets, personal data or item content in the repository or in logs.**
5. **This is an independent implementation.** Do not copy code, text or assets from other bookmarking or read-later products.
