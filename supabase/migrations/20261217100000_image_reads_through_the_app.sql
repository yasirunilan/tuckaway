-- Image reads go only through the app (USE-133, decision 144, threat 239).
--
-- A signed-in session used to be able to download its own files straight
-- from storage, uncounted and uncapped, using up the free plan's shared
-- egress. Since USE-133 the app's image route reads with the service key
-- (src/lib/storage/read-own-image.ts, CLAUDE.md rule 2), so no session needs
-- a file's bytes from storage.
--
-- Storage reads an object's row with the caller's rights inside a
-- transaction in which it has set `storage.operation`. This policy lets a
-- signed-in session see a row of the items bucket only for the operations
-- that send no file: an upload (its policy test and insert), a look-up
-- (GET and HEAD), a listing and a removal (`delete ... returning`). A download
-- (`storage.object.get_authenticated`, both GET routes), an image transform,
-- an S3 read, a copy, a move, a signing, any operation storage adds later and
-- a read with no operation find no row, so storage answers "not found"
-- before it sends a byte, ETag or not.
--
-- Restrictive, so it narrows items_files_select_own and widens nothing. It
-- is an allow-list, so it fails closed: a renamed operation is refused, never
-- let through. items_files_no_download_links stays as a second line for
-- signing. The service role (the worker, the capture-token module, the image
-- route) bypasses row-level security. SQL functions that read storage.objects
-- run with the owner's rights and are not affected: the space count, the
-- 25 MB trigger, delete_item, the orphan sweep and account deletion.
--
-- Written inline: an API role cannot call a function in `private` from a
-- policy. The names are storage-api's (src/http/routes/operations.ts), the
-- same in v1.48.28, v1.103.0 (the local stack) and v1.104.8 to v1.112.4, the
-- releases that hold storage's migration 82, the hosted project's latest on
-- 17 December 2026.
--
-- To undo, in SQL Editor (the gap is then open again):
--   drop policy items_files_no_direct_reads on storage.objects;
create policy items_files_no_direct_reads on storage.objects
  as restrictive
  for select
  to authenticated
  using (
    bucket_id <> 'items'
    or coalesce(current_setting('storage.operation', true), '') in (
      'storage.object.upload',
      'object.get_authenticated_info',
      'object.head_authenticated_info',
      'storage.object.info_authenticated',
      'storage.object.list',
      'storage.object.delete_many'
    )
  );
