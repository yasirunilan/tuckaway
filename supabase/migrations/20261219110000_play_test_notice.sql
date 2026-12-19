-- USE-174: whether the account has closed the invitation to the Android
-- app's closed test on Google Play (USE-112). Closing it and opening its
-- Play link both set it, with the same request (POST
-- /api/play-test-notice/close), so it records only that the invitation is
-- done with: never which, when or how often (decision 169, threat 254). A
-- setting like skip_ai_by_default, not saved content, so it is not sealed
-- (CLAUDE.md rule 8 is about content).
--
-- The row's policies already cover it: own row only, and the restrictive
-- second-step guard (user_settings_guard). user_id stays out of every write
-- grant, and there is still no delete grant. The touch trigger moves
-- updated_at on a close, as on any settings change. The sweep trigger
-- (user_settings_after_write) runs only on an update of skip_ai_by_default
-- and returns at once on an insert with it off, so a first close makes the
-- row with "Don't analyze new items" off, as no row meant (threat 255).
--
-- The app before this never names the column. This version reads it only
-- while PLAY_TEST_OPT_IN_URL and PLAY_TEST_GROUP_URL are both usable and the
-- request comes from Android, writes it only while they are usable, and
-- treats any error as "don't show", so the merge and the push work in either
-- order.
--
-- Rollback:
--   revoke select (play_test_notice_closed), insert (play_test_notice_closed),
--     update (play_test_notice_closed) on public.user_settings from authenticated;
--   alter table public.user_settings drop column play_test_notice_closed;

alter table public.user_settings
  add column play_test_notice_closed boolean not null default false;

grant select (play_test_notice_closed), insert (play_test_notice_closed), update (play_test_notice_closed)
  on public.user_settings to authenticated;
