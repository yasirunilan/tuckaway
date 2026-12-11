-- Main key ids have one written form (USE-153, decision 124): k0 for made-up
-- keys, which production refuses, and k1 to k999 with no leading zero. The
-- app (src/lib/crypto/fields.ts) and the owner's script hold the same form,
-- so k01 can never name a key that reads as k1. Only this check changes. A
-- row already stored in another form makes the statement fail, and nothing
-- changes (README, upgrade note "USE-153", step 1).
alter table public.account_keys
  drop constraint account_keys_kek_id_format,
  add constraint account_keys_kek_id_format check (kek_id ~ '^k(0|[1-9][0-9]{0,2})$');
