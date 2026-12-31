# Upgrade notes

Newest first. Dates in these notes are UTC.

The health checks, the steps with a letter, such as A3, and the sections named in quotes are in the [README](../README.md).

**Catching up an older copy.** If your copy is several versions behind, apply the notes oldest first, from the bottom of this section up. A push from `main` lists every migration your project lacks at once, and deploying `main` brings the newest version, which needs all of them. So read each note before you push, and do what it asks before its push. Then push, then deploy `main` straight after, whatever order a note gives for its own version: a note's order is for a copy one version behind. Then run each note's checks.

## USE-409: a session holds only what the app reads from it

The migration is `20261224000000_short_session.sql`. It adds one function, `private.short_session`, which only the sign-in service can run. One setting of the project, a hook, then has the service run it at every sign-in and every renewal, and a session holds none of the account's stored details. Until the setting is on, the function does nothing. No table, column, policy or stored row changes, and it costs nothing on the free plan. **Merge first, then push from `main`, then turn the setting on: never the setting before the push.** While the setting is on and the function is missing or fails, nobody can sign in. There is no hurry for this one: until the setting is on, everything works as before. A note below that isn't done yet keeps its own day.

1. **Merge.** The team merges the pull request, and Vercel deploys it within a few minutes. No Vercel setting is needed.
2. **Push, from `main`,** in the repository's folder on your computer, in your own Terminal, any time after the deploy. If the USE-242 note below isn't done yet, run its step 2 check first. If the USE-262 note below isn't done yet and the backup's check sent its `signInVersion` emails within the last day, as "The sign-in service's version" describes, don't push: tell the team, which reads the new release first. Otherwise run the first line, then the second:
   ```sh
   git fetch origin && git switch main && git pull --ff-only && pnpm install
   pnpm exec supabase db push --remote
   ```
   It asks for the database password and lists the migrations to apply: `20261224000000_short_session.sql`, with the USE-92 note's `20261223250000_search_loose_meaning.sql` before it if that note below isn't done yet, the USE-416 note's `20261223240000_own_folder_only.sql` before both if that note isn't done yet either, the USE-261 note's `20261223230000_shared_title_not_analyzed.sql` before all three if that note isn't done yet either, the USE-398 note's `20261223220000_write_pace.sql` before all four if that note isn't done yet either, the USE-395 note's `20261223210000_account_record_bounds.sql` before all five if that note isn't done yet either, the USE-209 note's `20261223180000_shared_title.sql` before all six if that note isn't done yet either, the USE-336 note's `20261223170000_status_requests.sql` before all seven if that note isn't done yet either, the USE-262 note's `20261223150000_stop_in_deletion_order.sql` before all eight if that note isn't done yet either, the USE-222 note's `20261223140000_remove_authenticator.sql` before all nine if that note isn't done yet either, the USE-301 note's `20261223130000_plain_address.sql` before all ten if that note isn't done yet either, and the USE-242 note's `20261223120000_flow_state_account_exists.sql` before all eleven if that note isn't done yet either. They can all go in this one push. Then answer yes, and for each of those that was in the list, do its note's steps after the push too, but for USE-416's, which has none: step 3 of USE-92's, steps 3 and 4 of USE-261's, step 3 of USE-398's, steps 3 and 4 of USE-395's, steps 3 and 4 of USE-209's, step 3 of USE-336's, step 3 of USE-262's, step 3 of USE-222's, step 3 of USE-301's, and steps 4 and 5 of USE-242's.
   - If it lists any other migration, answer no. If that one belongs to another change that has merged and whose note you haven't done yet, do that note first, then start this one again; otherwise tell the team.
   - If it stops with `Remote migration versions not found in local migrations directory`, or says a migration would be inserted before the last one applied, **run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`, and never add `--include-all`. Tell the team.
   - If it stops with anything else, tell the team.
3. **Check that the function is ready,** in the SQL Editor:
   ```sql
   select has_schema_privilege('supabase_auth_admin', 'private', 'usage') and has_function_privilege('supabase_auth_admin', 'private.short_session(jsonb)', 'execute') and private.short_session('{"claims": {"sub": "x", "user_metadata": {"a": 1}, "app_metadata": {}}}') = '{"claims": {"sub": "x"}}' as ready;
   ```
   gives `true`. On anything else, or an error that the function does not exist, stop here: leave the setting off and tell the team.
4. **Turn the setting on.** In the Supabase dashboard, under Authentication > Hooks, choose "Add a new hook", then "Customize Access Token (JWT) Claims hook". Leave it enabled and of type Postgres, select the schema `private` and the function `short_session`, and press "Create hook".
5. **Sign in once.** Give Supabase a few minutes to apply the setting. Leave the browser you are signed in with open. In a private window, sign in with an email code. If it works, close the window and tell the team it is applied. If it fails, turn the setting off again at once, as the next point says, and tell the team.

- **To turn it off again:** under Authentication > Hooks, open the hook's menu, choose "Edit hook", turn its switch off and press "Update hook". That alone puts everything back, and the function can stay. Nobody is signed out by it: while sign-in fails, a browser that is already signed in goes on for up to an hour; after that a page takes about half a minute and then shows "Tuckaway is busy" or an error, and it works again once the setting is off. **Don't choose "Delete hook":** besides turning it off, that takes the sign-in service's right to the schema `private`, which holds the Send SMS hook's function too. If it was pressed, "The session hook" in the README has the three lines that give it back.
- **The app can go back or forward alone.** The previous production deployment reads the new sessions, and this version reads the old ones, with the setting on or off.
- **What changes.** Nothing that anyone sees, and nobody is signed out. A session from before is short from its next renewal, within the hour. From now on `pnpm hosted:auth` marks the setting when it is off, and fails when it is on and names another function.
- **A restored project.** The setting isn't in a backup, and a new project starts with it off. "Restoring from a backup" in the README says when to turn it on.
- **A local stack** has the setting on from this version, in `supabase/config.toml`. After you update your checkout, run `pnpm db:reset` before you sign in there: on a database from before, the function is missing and nobody can sign in.

## USE-92: an item found by meaning, and only just, says so

The migration is `20261223250000_search_loose_meaning.sql`. It replaces one function, `search_sealed_items`, which now also marks an item found by meaning alone whose similarity is under the close mark. The close mark is halfway between `SEARCH_MIN_SIMILARITY` and `SEARCH_STRONG_SIMILARITY`, 0.375 at the defaults, and has no setting of its own. The function keeps its arguments, answer and rights, and finds the same items in the same order. No table, column, policy or stored row changes. Both orders work. **Merge first, then push from `main`.** There is no hurry for this one: until the push, search works and reads as before, so it can wait for your next push. A note below that isn't done yet keeps its own day.

1. **Merge.** The team merges the pull request, and Vercel deploys it within a few minutes. No Vercel setting is needed.
2. **Push, from `main`,** in the repository's folder on your computer, in your own Terminal, any time after the deploy. If the USE-242 note below isn't done yet, run its step 2 check first. If the USE-262 note below isn't done yet and the backup's check sent its `signInVersion` emails within the last day, as "The sign-in service's version" describes, don't push: tell the team, which reads the new release first. Otherwise run the first line, then the second:
   ```sh
   git fetch origin && git switch main && git pull --ff-only && pnpm install
   pnpm exec supabase db push --remote
   ```
   It asks for the database password and lists the migrations to apply: `20261223250000_search_loose_meaning.sql`, with the USE-416 note's `20261223240000_own_folder_only.sql` before it if that note below isn't done yet, the USE-261 note's `20261223230000_shared_title_not_analyzed.sql` before both if that note isn't done yet either, the USE-398 note's `20261223220000_write_pace.sql` before all three if that note isn't done yet either, the USE-395 note's `20261223210000_account_record_bounds.sql` before all four if that note isn't done yet either, the USE-209 note's `20261223180000_shared_title.sql` before all five if that note isn't done yet either, the USE-336 note's `20261223170000_status_requests.sql` before all six if that note isn't done yet either, the USE-262 note's `20261223150000_stop_in_deletion_order.sql` before all seven if that note isn't done yet either, the USE-222 note's `20261223140000_remove_authenticator.sql` before all eight if that note isn't done yet either, the USE-301 note's `20261223130000_plain_address.sql` before all nine if that note isn't done yet either, and the USE-242 note's `20261223120000_flow_state_account_exists.sql` before all ten if that note isn't done yet either. They can all go in this one push. Then answer yes, and for each of those that was in the list, do its note's steps after the push too, but for USE-416's, which has none: steps 3 and 4 of USE-261's, step 3 of USE-398's, steps 3 and 4 of USE-395's, steps 3 and 4 of USE-209's, step 3 of USE-336's, step 3 of USE-262's, step 3 of USE-222's, step 3 of USE-301's, and steps 4 and 5 of USE-242's.
   - If it lists any other migration, answer no. If that one belongs to another change that has merged and whose note you haven't done yet, do that note first, then start this one again; otherwise tell the team.
   - If it stops with `Remote migration versions not found in local migrations directory`, or says a migration would be inserted before the last one applied, **run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`, and never add `--include-all`. Tell the team.
   - If it stops with anything else, tell the team.
3. **Check it took,** in the SQL Editor:
   ```sql
   select count(*) from pg_proc where proname = 'search_sealed_items' and prosrc like '%then ''loose'' end%';
   ```
   gives `1`. Tell the team it is applied.
4. **To undo it in practice,** redeploy the previous production deployment in Vercel. The database can stay as it is: the older app leaves the mark out. The migration's first lines say how to put the database back.

- **What changes.** Only with an embedding model set. An item found by meaning alone, and only just, now says "Might be similar in meaning" instead of "Similar in meaning". When every item found is like that, the line above them says "No close matches" instead of a number of matches. The items stay in the list, in the same order.

## USE-416: an upload's check reads only the account's own folder

The migration is `20261223240000_own_folder_only.sql`. It replaces two functions, `private.folder_bytes` and `private.folder_files`, which add up and count the files an account has stored. Each keeps its arguments, answer and rights, and has no grant. They now read the account's own folder alone, so the check before a picture is stored stays as fast however full the shared storage is. It changes no table, column, policy or limit, and uploads don't wait for it. Both orders work. **Merge first, then push from `main`.** There is no hurry for this one: until the push, the app works as before, so it can wait for your next push. A note below that isn't done yet keeps its own day.

1. **Merge.** The team merges the pull request, and Vercel deploys it within a few minutes. No Vercel setting is needed.
2. **Push, from `main`,** in the repository's folder on your computer, in your own Terminal, any time after the deploy. If the USE-242 note below isn't done yet, run its step 2 check first. If the USE-262 note below isn't done yet and the backup's check sent its `signInVersion` emails within the last day, as "The sign-in service's version" describes, don't push: tell the team, which reads the new release first. Otherwise run the first line, then the second:
   ```sh
   git fetch origin && git switch main && git pull --ff-only && pnpm install
   pnpm exec supabase db push --remote
   ```
   It asks for the database password and lists the migrations to apply: `20261223240000_own_folder_only.sql`, with the USE-261 note's `20261223230000_shared_title_not_analyzed.sql` before it if that note below isn't done yet, the USE-398 note's `20261223220000_write_pace.sql` before both if that note isn't done yet either, the USE-395 note's `20261223210000_account_record_bounds.sql` before all three if that note isn't done yet either, the USE-209 note's `20261223180000_shared_title.sql` before all four if that note isn't done yet either, the USE-336 note's `20261223170000_status_requests.sql` before all five if that note isn't done yet either, the USE-262 note's `20261223150000_stop_in_deletion_order.sql` before all six if that note isn't done yet either, the USE-222 note's `20261223140000_remove_authenticator.sql` before all seven if that note isn't done yet either, the USE-301 note's `20261223130000_plain_address.sql` before all eight if that note isn't done yet either, and the USE-242 note's `20261223120000_flow_state_account_exists.sql` before all nine if that note isn't done yet either. They can all go in this one push. Then answer yes, and for each of those that was in the list, do its note's steps after the push too: steps 3 and 4 of USE-261's, step 3 of USE-398's, steps 3 and 4 of USE-395's, steps 3 and 4 of USE-209's, step 3 of USE-336's, step 3 of USE-262's, step 3 of USE-222's, step 3 of USE-301's, and steps 4 and 5 of USE-242's.
   - If it lists any other migration, answer no. If that one belongs to another change that has merged and whose note you haven't done yet, do that note first, then start this one again; otherwise tell the team.
   - If it stops with `Remote migration versions not found in local migrations directory`, or says a migration would be inserted before the last one applied, **run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`, and never add `--include-all`. Tell the team.
   - If it stops with anything else, tell the team.
3. **Nothing to check** after it: the health checks stay as they are.
4. **To undo it in practice,** nothing in the app needs it: the previous production deployment works with the new database. The migration's first lines say how to put the database back.

- **What changes.** Nothing that anyone sees.

## USE-261: a link marked "don't analyze" shows the title the sharing app sent, and search finds it

**Before the deploy: the privacy policy.** From this version on, Tuckaway also uses the kept title for a link marked "don't analyze". For the project's own app, the policy has said so since 30 December 2026. If you run your own copy and have a privacy policy, say there first that such a link is shown and found by that title too. Then set `TERMS_VERSION` to the later of your two pages' dates, and deploy this version.

The migration is `20261223230000_shared_title_not_analyzed.sql`. It replaces one function, `search_sealed_items`, with one condition changed, and rewrites one column's comment. The function keeps its arguments, answer and rights. No table, column, policy or stored row changes. **Merge first, then push from `main` straight after the deploy.** Until the push, such a link shows the title but search doesn't find it by the title's words, and nothing fails.

1. **Merge.** The team merges the pull request, and Vercel deploys it within a few minutes. No other Vercel setting is needed.
2. **Push, from `main`,** in the repository's folder on your computer, in your own Terminal, straight after the deploy. If the USE-242 note below isn't done yet, run its step 2 check first. If the USE-262 note below isn't done yet and the backup's check sent its `signInVersion` emails within the last day, as "The sign-in service's version" describes, don't push: tell the team, which reads the new release first. Otherwise run the first line, then the second:
   ```sh
   git fetch origin && git switch main && git pull --ff-only && pnpm install
   pnpm exec supabase db push --remote
   ```
   It asks for the database password and lists the migrations to apply: `20261223230000_shared_title_not_analyzed.sql`, with the USE-398 note's `20261223220000_write_pace.sql` before it if that note below isn't done yet, the USE-395 note's `20261223210000_account_record_bounds.sql` before both if that note isn't done yet either, the USE-209 note's `20261223180000_shared_title.sql` before all three if that note isn't done yet either, the USE-336 note's `20261223170000_status_requests.sql` before all four if that note isn't done yet either, the USE-262 note's `20261223150000_stop_in_deletion_order.sql` before all five if that note isn't done yet either, the USE-222 note's `20261223140000_remove_authenticator.sql` before all six if that note isn't done yet either, the USE-301 note's `20261223130000_plain_address.sql` before all seven if that note isn't done yet either, and the USE-242 note's `20261223120000_flow_state_account_exists.sql` before all eight if that note isn't done yet either. They can all go in this one push. Then answer yes, and for each of those that was in the list, do its note's steps after the push too: step 3 of USE-398's, steps 3 and 4 of USE-395's, steps 3 and 4 of USE-209's, step 3 of USE-336's, step 3 of USE-262's, step 3 of USE-222's, step 3 of USE-301's, and steps 4 and 5 of USE-242's.
   - If it lists any other migration, answer no. If that one belongs to another change that has merged and whose note you haven't done yet, do that note first, then start this one again; otherwise tell the team.
   - If it stops with `Remote migration versions not found in local migrations directory`, or says a migration would be inserted before the last one applied, **run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`, and never add `--include-all`. Tell the team.
   - If it stops with anything else, tell the team.
3. **Check it took,** in the SQL Editor:
   ```sql
   select count(*) from pg_proc where proname = 'search_sealed_items' and prosrc like '%i.skip_ai and i.status = ''ready''%';
   ```
   gives `1`. Tell the team it is applied.
4. **Then run health check 51,** whose steps 5 and 6 are new.
5. **To undo it in practice,** redeploy the previous production deployment in Vercel. The database can stay as it is.

- **What changes now.** A link shared while "Don't analyze new items" is on shows the title the sharing app sent, instead of its address, and a word search finds it by that title. The same goes for a shared link that was still waiting to be read when the setting was turned on. The site and the address stay beside the title. This also covers such links saved since USE-209. Pressing "Analyze this" shows the address while the page is read, and then the page's own title, or the shared title again if the page can't be read. The "Not analyzed" paragraph on the link's page and the line under the setting now say that search finds it by that title. The shared title is still never sent to an AI provider.

## USE-398: every account's large writes have a pace limit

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

## USE-395: every kind of record an account can add has an upper bound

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

## USE-209: a shared link whose page can't be read keeps the title the sharing app sent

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

## USE-336: home shows a saved item as ready by itself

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

## USE-262: stopping an account completes on its first run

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

## USE-222: you remove a lost authenticator app by typing the account's address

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

## USE-301: deleting, stopping or restarting an account refuses an address that isn't plain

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

## USE-221: "Lost your authenticator app?" says whom to email, once you set the contact address

No migration. **Merge with or after USE-118's "Requests about an account", then set `CONTACT_EMAIL` and redeploy.** The panel describes that section's steps and emails. Until the setting is set, the panel says "whoever runs this Tuckaway", with no link, and no longer sends anyone to the README.

1. **Merge.** The team merges the pull request, and Vercel deploys it within a few minutes.
2. **Set `CONTACT_EMAIL`** to `hello@usetuckaway.com` on Vercel project `tuckaway`, Production, and redeploy, as "The contact address (USE-221)" says. Do it before sign-ups open (USE-113).
3. **Check it took:** with the authenticator app on, Settings > Sign-in > "Lost your authenticator app?" shows the address as a link. Pressing it starts an email to it with the subject "Remove the authenticator app from my Tuckaway account".

## USE-242: a Google sign-in that comes back as its account is deleted leaves nothing of the account behind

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

## USE-245: removing a sign-up nobody claimed no longer deadlocks with a Google sign-in coming back for it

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

## USE-243: a Google sign-in coming back at the moment its account is deleted no longer deadlocks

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

## USE-236: removing an authenticator app at the moment its account is deleted no longer deadlocks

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

## USE-265: a stopped account is refused at every request and every capture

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

## USE-228: deleting an account and confirming an authenticator app at the same moment no longer deadlock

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

## USE-217: one upload id holds one file, whatever image type is sent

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

## USE-115: the home list shows small copies of pictures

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

## USE-178: a restore keeps what was deleted before the last backup run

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

## USE-181 and USE-195: deleting an account no longer meets a token capture, a first setting change or stopping the account in a deadlock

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

## USE-237: an account's deletion clears the sign-in log after the account, not before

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

## USE-218: the backup role can be cut off at once, and its password is set where nothing keeps it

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

## USE-127: only `main` deploys, and branches make no previews

Nothing to do if your Vercel project deploys production from `main`. From this version `vercel.json` turns off Vercel's deployments for every other branch: pushing a branch or opening a pull request makes no preview, which keeps the Hobby plan's 100 deployments a day for production. If your production branch has another name, change `main` to that name in `vercel.json` and in `tests/vercel-config.test.ts` as you bring this version in, or nothing will deploy. To keep previews, see "Turning previews back on" under "Settings on Vercel".

## USE-203: old sign-in email records go at most 1,000 a run and 100 with each email, whatever plan the database picks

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

## USE-207: a link whose page can't be read shows as saved, and Try again shows only when it could work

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

## USE-212: a form on another website can't save into Tuckaway without asking

Nothing to set. After deploying, run health check 50 on an Android phone that has the app. A share from the share sheet still saves at once in the app on an Android phone. A share made while signed out now asks after signing in. An installed window on a computer now always asks.

## USE-110: Google Play's reviewers can sign in to one review account, once you set its code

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

## USE-47: daily encrypted backups to Backblaze B2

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

## USE-183: a picture is counted before storage is asked for it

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

## USE-189: an import leaves the day's last 10 new items for other saves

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

## USE-174: Android users can be invited to the Play closed test, once you set its links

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

## USE-168: deleting an account no longer meets a picture request in a deadlock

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

## USE-123: the sign-in service's limit on session refreshes is set and checked

No migration and no new setting. `pnpm hosted:auth` now also sends `rate_limit_token_refresh: 150`, the value Supabase holds by default, and reads it back. **After the merge, run `pnpm hosted:auth <project ref>` from `main`**, in the repository's folder on your computer, with a new personal access token as in "On a hosted Supabase project":

```sh
git fetch origin && git switch main && git pull --ff-only && pnpm install
pnpm hosted:auth <project ref>
```

Under "Read back" it shows `rate_limit_token_refresh: 150`, and at the end "Every setting the script sent reads back as sent." Delete the token afterwards.

- If the PATCH fails naming `rate_limit_token_refresh`, or its line says `not in the reply` or `DIFFERS`, stop and tell the team.
- Nobody notices anything: the project held 150 already, unless someone changed it in the dashboard.

## USE-142: the main key can be replaced without encrypting anything again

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

## USE-173: signing in moves on at once, and the picture cache is emptied in the background

No migration and nothing to set. Deploy this version, then run health check 35 ("After deploying: health checks"). A browser that showed pictures before the deploy has no marker yet, so its first sign-out after the deploy does not empty its cache; pictures it cached expire within a day as before, and every sign-out after it has shown a picture again does empty it.

## USE-169: the app links to the privacy policy and the terms

**The owner had `PRIVACY_URL`, `TERMS_URL` and `TERMS_VERSION` set for the hosted app on 18 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. No migration. **Deploy this version first, then set the three settings and redeploy.** Until the settings are set, the app shows no link, as before.

1. **Deploy this version.**
2. **Set `PRIVACY_URL`, `TERMS_URL` and `TERMS_VERSION`** on Vercel, Production, and redeploy, as "The privacy policy and terms links (USE-169)" says: the addresses of your privacy policy and terms, and the later of the two pages' "Last changed" dates.
3. **Check it took:** the sign-in page shows "Privacy policy" and "Terms of use" under the padlock line, and Settings shows them after "Delete account".

From then on, move `TERMS_VERSION` whenever either page's "Last changed" date changes, and redeploy.

## USE-170 and USE-165: the code in the email copies as the code, and the email warns not to give it to anyone

**The owner ran `pnpm hosted:auth` for the hosted project on 18 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. No migration, and nothing to deploy for it to work: the change is in the two code emails, which your Supabase project holds. **Run `pnpm hosted:auth <project ref>` from `main`** (see "On a hosted Supabase project" in the README). Until you do, your project's emails stay as before: Gmail on the web shows the code as a phone link, and the warning is missing.

1. In the repository's folder on your computer:
   ```sh
   git fetch origin && git switch main && git pull --ff-only && pnpm install
   pnpm hosted:auth <project ref>
   ```
   It should print no template problem, "as in the repository" for `mailer_templates_magic_link_content` and `mailer_templates_recovery_content`, and end with "Every setting the script sent reads back as sent." If it lists a problem with a template or a value that differs, stop and tell the team.
2. Ask for a code at your app's sign-in page and open the email in Gmail. The code is in the same large monospaced type as before, in the text's own colour, not blue and not underlined, and pressing on it offers nothing. Under it: "**Don't give this code to anyone, even if they say they're from Tuckaway.** Anyone who has it can sign in to your account." Copy the code, paste it into the code step, and it signs you in. Never share a screenshot that shows a real code.

- **What a copy holds.** The 10 digits and 9 invisible characters between them, which stop mail apps from reading a phone number. The code step drops them, so a pasted code signs in first time.
- **Never edit these templates in the dashboard.** A template the sign-in service cannot parse is replaced by its default, which holds a link (threat 243). Change the files in `supabase/templates/` and run the script.

## USE-99: sign-in email records go 40 days after the email, on every scheduled run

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

## USE-166: one account can't use up everyone's free data transfer in a billing month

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

## USE-103: bots can't create accounts or ask for codes in bulk

**The owner turned the security check on for the hosted app, and ran `pnpm hosted:auth` for it, on 18 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. No migration, and nothing changes for anyone until you add the keys: there is no widget without a site key, and Supabase's CAPTCHA stays off until you turn it on.

1. After the deploy, run `pnpm hosted:auth <project ref>`. It now also sets the limit on code requests per network address to 10 in 5 minutes (`rate_limit_otp: 10`), and shows the CAPTCHA as off with a reminder.
2. Then follow the owner's steps under "The security check (USE-103)", in their order. Turning the CAPTCHA on before the app sends tokens stops every email code until you turn it off again.
3. Health check 14 (a password reset by `curl`) is for before the CAPTCHA is on; afterwards it answers `captcha_failed`, which is right, and health check 32 replaces it.

- **What changes on the pages.** Nothing, for most people. When Cloudflare is unsure of a visitor, its box shows just above "Send code" or "Send a new code". A refused request says "Tuckaway couldn't send a code just now. Wait a few minutes, then try again." under the field, or under "Send a new code", where the code step now stays. On "Delete your account" the box shows above "Email me a code", or above the buttons once the code is sent, and a refused request keeps that page's own "Couldn't send a code right now. Nothing was deleted." words. "Send code", "Send a new code" and "Email me a code" keep focus while they work and are marked busy instead of being switched off.
- **`BOT_CHECK`** is new and stays unset on Vercel.

## USE-133: pictures are read only through the app, so one account can't use up the storage egress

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

## USE-104: new sign-ups can't use up the day's sign-in emails, so existing users always get their code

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

## USE-108: sign-ups close by themselves, and you are warned, before any free plan runs out

**The owner applied `20261216170000_capacity.sql` to the hosted project on 17 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. It adds the one-row table `private.capacity`, a count of image units for the billing cycle, the scheduled run's check, and the latch that closes sign-ups. Both orders work: deploy this version before or after the push. Deployed first, until the push this version logs a line with `"event":"capacity","outcome":"check_failed"` on each scheduled run, and one with `"event":"capacity","outcome":"count_failed"` on every file the worker reads, two for each saved image. The reads and the jobs carry on as usual, and the push counts those reads once, as twice the size of each image stored since the 1st of the month (of the month before, for a push on the 1st). Pushed first, it changes nothing anyone sees. Nothing is deleted, and sign-ups stay as they are. About 15 minutes.

1. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261216170000_capacity.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first. If it says a migration would be inserted before the last one applied, run none of the commands it suggests either, and never add `--include-all`.
2. **The billing cycle's day, the same UTC day as the push, then the warning and the alerts:** do the steps under "Free-plan limits, and sign-ups that close by themselves": the cycle day, then Healthchecks.io's steps 1 to 3 (`CAPACITY_PING_URL` on Vercel, type Secret, Production only, then redeploy).
3. **After the next scheduled run,** health check 30.

- **What changes now.** Every scheduled run makes one more database call and sends one ping. The image route's count also counts the billing cycle; nothing about it changes for anyone. `select public.sign_up_state();` can now answer `closed` because of the latch too.

## USE-105: a person can delete their own account from Settings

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

## USE-143: no readable copy of saved content is left in the database or storage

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

## USE-106: a new person can create an account with an email code, and sign-ups stay closed until you open them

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

## USE-140: saved images are stored encrypted, and still show, export and get described as today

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

## USE-139: search by meaning works on vectors scrambled with each account's key

**No migration, no Vercel setting and nothing to delete:** deploy this version.

- **What changes.** Every search-by-meaning vector stored from then on is scrambled with its account's key first: when an item is described, described again, or gets a missing vector later (USE-51). Search scrambles its query's vector the same way, so it finds the same items in the same order, with the same 0.30 floor and 0.45 strong mark, in one search call. It is not encryption: the threat model's threat 224 says what it hides and what it doesn't.
- **Items described before this are no longer found by meaning.** Their vectors stay as they were and search leaves them out. Their words still find them. The owner accepted this on 11 December 2026; USE-143 deletes those items.
- **Stored size.** Each vector is 2,048 numbers, about 8 KB, where it was 1,536, about 6 KB: a third more vector storage. An active account's month is about 2.2 MB of database instead of 2.0 MB, and 30 accounts at 500 items hold about 123 MB of vectors, 31 MB more. The free-plan table in `docs/ARCHITECTURE.md`, "Many users", has the numbers.
- **During the deploy.** For the minute or two when the old version still answers some requests, an item it describes gets a plain vector, which the new version leaves out of search by meaning, as it does older items; such an item is still found by its words. A search the old version answers finds only older items by meaning. Nothing fails, and nothing is lost.
- **Rolling back** to an earlier version makes search by meaning find only items described before this, and stores plain vectors again. Fix forward instead.
- **After the deploy,** run health check 26.

## USE-137, part 2: links and notes are stored encrypted, whichever way they are saved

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

## USE-137, part 1: descriptions, final links and corrections are stored encrypted, and search uses fingerprints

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

## USE-138: word search on fingerprints

Nothing to do on its own: its migration, `20261211110000_search_fingerprints.sql`, goes with USE-137, part 1's, above, in the same push.

## USE-136: every screen reads encrypted items, and shows "This item can't be shown" when one won't decrypt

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

## USE-157: the slowest known text's search words take a quarter of the time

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

## USE-153: content-key follow-ups, before anything is encrypted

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

## USE-145: hostile text can't make the database spend minutes on search words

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

## USE-134: each account gets its own content key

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

## USE-146: Node.js 26 and Supabase CLI 3, brought by the repository

No migration, and nothing to apply to the hosted project.

- **Vercel builds and runs the app on Node.js 26,** because `engines.node` in `package.json` says `26.x`; no setting is needed. Until the project's own setting says 26 too, each build log keeps one warning, that the Node.js Version in your Project Settings ("22.x") will not apply. To clear it, set Settings > Build and Deployment > Node.js Version to 26.x. Nothing else changes with it.
- **Run `pnpm install` in your checkout of `main`.** It downloads Node.js 26 and Supabase CLI 3 into the checkout, as under "Running locally". Your shell's own Node.js and a Homebrew `supabase` stay as they are, and this repository no longer uses them. Keep your shell on Node.js 22 (see "Running locally"). `npm` and `npx` still work in the checkout; from then on, a package started there with `npx` runs on the checkout's Node.js 26.
- **Supabase commands for the hosted project run through pnpm and need `--remote`:** `pnpm exec supabase db push --remote`, `pnpm exec supabase migration list --remote`. Supabase CLI 3 sends a command without `--remote` to the local stack, so a plain `supabase db push` would leave the hosted database as it was. Before a change to the hosted project it asks whether to go ahead: answer yes once you have checked that the project it names is yours. Check that your existing link still works with `pnpm exec supabase migration list --remote` before your next push: it should name your project. If it asks you to log in, or lists your projects for you to pick one, the link did not carry over: stop it with Ctrl-C and run the `login` and `link` lines of step A2.
- **The local stack runs newer images:** Postgres 17.12, as on the hosted project (it was 17.6), storage 1.103.0, sign-in 2.199.0 and PostgREST 16.6. A checkout linked with `supabase link` uses the hosted project's versions of the services instead, as before. `supabase/config.toml` has the names Supabase CLI 3 asks for: `[local_smtp]` instead of `[inbucket]`, and `enabled` instead of `enable_signup` in `[auth.email]` and `[auth.sms]`. Restart a running local stack with `pnpm db:stop` and `pnpm db:start`.

## USE-130: images are shown through the app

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

## USE-116: request limits for each account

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

## USE-101: each account has 25 MB for images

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

## USE-100: a daily AI ceiling for the whole app

**The owner applied `20261209060000_app_ai_ceiling.sql` to the hosted project by 11 Dec 2026, so nothing is left to do there.** If you run your own copy, the steps below are for you. It goes after `20261209040000_item_limits.sql` (USE-102) and `20261209050000_google_identities.sql` (USE-119), both below. It adds the admission the worker asks before every paid call, the whole app's marks on `private.ai_credit_events`, three bits to `ai_budget_for_me`, and the bound on `record_search_embedding` (at most 1,000 tokens a call and 1,000 calls a UTC day per account). Apply the migration before this version serves traffic: the new app's admission and screens need the new functions, and until then the worker's check fails closed (no paid call; items wait), search answers by keyword, and the screens show no notice. See "The whole app's daily ceiling (USE-100)" under "The daily AI ceiling".

1. **Apply it** from `main`, from the repository's folder on your computer. Run the first line, then the second whatever the first showed, which puts your checkout back on `main`:
   ```sh
   git fetch origin && git switch --detach origin/main && pnpm install && pnpm exec supabase db push --remote
   git switch main && git pull && pnpm install
   ```
   `pnpm exec supabase db push --remote` asks for the database password and lists the migrations your project lacks, `20261209060000_app_ai_ceiling.sql` among them. If it lists any other, answer no, do what that migration's own note in this section asks before it is applied, then run both lines again and answer yes. From `main` today it lists every later migration too, each with its own note in this section: take those notes oldest first.

   If it stops with `Remote migration versions not found in local migrations directory`, your checkout lacks a migration your project has, such as one pushed from a branch. **Run none of the commands it suggests**, such as `supabase migration repair` or `supabase db pull`: repair would mark a migration that is applied on your project as reverted. Get a checkout that holds that migration first. If it says a migration would be inserted before the last one applied, run none of the commands it suggests either, and never add `--include-all`.
2. **Then deploy this version.** The app's default for `AI_DAILY_CEILING_APP_USD` is $1.00, so leave it blank on Vercel or set the number you decide. A `SEARCH_DAILY_EMBED_CAP` above 1000 set on Vercel is a setting error and turns search to keywords: delete it or set it to 1000 or less.

## USE-119: Continue with Google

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

## USE-102: each account has item limits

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

## USE-119: codes last 10 minutes, and a new one can be sent after a minute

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

## USE-89: the images of deleted accounts are removed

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

## USE-70: every device signs in again once

The session cookie is now named `__Host-tuckaway-auth-token`. Browsers accept a cookie with this prefix only from the app's own address over `https`, so a page on another subdomain of your domain, or a plain-`http` reply, cannot plant a session in your browser. The app no longer reads the old `sb-<project ref>-auth-token` cookie. So the first time each browser, and the installed app on your phone, opens the new version, it shows the sign-in page, with no message: sign in again with your email code (and your app code if you use one). The old cookie is deleted from each browser at that visit. Imports that were interrupted can be carried on after you sign in. Capture tokens are not cookies and keep working, so the iPhone shortcut and other token clients need nothing. The old sessions are not ended on the server; to end them, press Settings > Sign out everywhere once you are signed in again. Sign in one device at a time: while a code for your address is unused, no new one is sent, and using it lets you ask for the next at once (threat 36). Every code counts against the project's hourly email limit, 30 an hour with your own mail provider (see "Sign-in emails").
