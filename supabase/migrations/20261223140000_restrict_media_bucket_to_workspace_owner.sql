-- Antes, cualquier cuenta registrada podía ver y borrar todo el bucket.
-- La primera carpeta de cada archivo es el id de su workspace.
drop policy if exists "Authenticated users can view media" on storage.objects;
drop policy if exists "Authenticated users can upload media" on storage.objects;
drop policy if exists "Authenticated users can update media" on storage.objects;
drop policy if exists "Authenticated users can delete media" on storage.objects;

create policy "Workspace owners can view media" on storage.objects
  for select to authenticated
  using (bucket_id = 'media' and exists (
    select 1 from public.workspaces w
    where w.id::text = (storage.foldername(objects.name))[1]
      and w.owner_id = (select auth.uid())));

create policy "Workspace owners can upload media" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'media' and exists (
    select 1 from public.workspaces w
    where w.id::text = (storage.foldername(objects.name))[1]
      and w.owner_id = (select auth.uid())));

create policy "Workspace owners can update media" on storage.objects
  for update to authenticated
  using (bucket_id = 'media' and exists (
    select 1 from public.workspaces w
    where w.id::text = (storage.foldername(objects.name))[1]
      and w.owner_id = (select auth.uid())))
  with check (bucket_id = 'media' and exists (
    select 1 from public.workspaces w
    where w.id::text = (storage.foldername(objects.name))[1]
      and w.owner_id = (select auth.uid())));

create policy "Workspace owners can delete media" on storage.objects
  for delete to authenticated
  using (bucket_id = 'media' and exists (
    select 1 from public.workspaces w
    where w.id::text = (storage.foldername(objects.name))[1]
      and w.owner_id = (select auth.uid())));
