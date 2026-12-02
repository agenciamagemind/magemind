begin;

-- Storage still applies its size and content-type limits to server uploads.
update storage.buckets
set allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp']
where id = 'dashboard-backgrounds';

update storage.buckets
set allowed_mime_types = array[
  'image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'text/plain', 'text/csv',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation'
]
where id = 'magemind-docs';

create policy media_upload_server_only on storage.objects
as restrictive for insert to anon, authenticated
with check (bucket_id not in ('dashboard-backgrounds', 'profile-images', 'magemind-docs'));

create policy media_replace_server_only on storage.objects
as restrictive for update to anon, authenticated
using (bucket_id not in ('dashboard-backgrounds', 'profile-images', 'magemind-docs'))
with check (bucket_id not in ('dashboard-backgrounds', 'profile-images', 'magemind-docs'));

-- Owners can clean up replaced files through the existing delete policy.
create policy profile_images_select_own on storage.objects
for select to authenticated
using (
  bucket_id = 'profile-images'
  and public.is_active_user()
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

create function private.guard_profile_image_reference()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated') then
    raise exception 'Use o envio de foto de perfil da Magemind.' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke execute on function private.guard_profile_image_reference() from public, anon, authenticated;

create trigger guard_profile_image_reference
before update of photo on public.profiles
for each row when (old.photo is distinct from new.photo)
execute function private.guard_profile_image_reference();

create or replace function public.set_my_avatar(p_photo_url text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_prefix constant text := 'https://tsawxmlfvnvepzgcztfc.supabase.co/storage/v1/object/public/profile-images/';
  v_path text;
begin
  if v_uid is null or not public.is_active_user() then
    raise exception 'Sessão inválida.';
  end if;

  v_path := substr(p_photo_url, length(v_prefix) + 1);
  if p_photo_url is null or not starts_with(p_photo_url, v_prefix)
    or v_path !~ ('^' || v_uid::text || '/avatar-[0-9a-f-]{36}[.](webp|jpg|png)$')
    or not exists (
      select 1 from storage.objects o where o.bucket_id = 'profile-images' and o.name = v_path
    ) then
    raise exception 'Imagem de perfil inválida.';
  end if;

  update public.profiles
  set photo = p_photo_url, avatar_prompt_count = 2, updated_at = now()
  where id = v_uid;
end;
$$;

-- Only the validated document workflow may change attachment references.
revoke insert, update on public.docs from public, anon, authenticated;

-- The server may now store static PNG as well as the existing optimized formats.
alter table public.dashboard_backgrounds drop constraint if exists dashboard_backgrounds_check;
alter table public.dashboard_backgrounds
  add constraint dashboard_backgrounds_object_path_safe check (
    object_path is null or object_path ~ (
      '^' || user_id::text || '/' || section || '/[a-f0-9-]{36}[.](webp|jpg|png)$'
    )
  ) not valid;

commit;
