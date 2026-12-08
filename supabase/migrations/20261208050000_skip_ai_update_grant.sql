-- USE-85: an item's "don't analyze" mark changes after saving only through
-- analyze_item (clears it) and the user_settings trigger (sets it on waiting
-- items). Both are security definer, so neither needs this grant. A session
-- still chooses the mark when it saves an item (the INSERT grant), and can
-- still change the item's note.
-- Rollback: grant update (skip_ai) on public.items to authenticated;
revoke update (skip_ai) on public.items from authenticated;
