-- Small, provider-issued thumbnails are cached alongside the ad entity. Every
-- workspace and ad account keeps its existing identity and access policy.
alter table public.tracking_ad_entities
  add column creative_id text,
  add column creative_thumbnail_url text,
  add column creative_is_video boolean;

CREATE OR REPLACE FUNCTION public.tracking_publish_meta_sync(i uuid, g uuid, claim uuid, stats jsonb, entities jsonb, failure text, retry_seconds integer)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare integration public.tracking_integrations;
begin
  if (select auth.role()) <> 'service_role' then raise exception 'Internal service only'; end if;
  select * into integration from public.tracking_integrations where id = i and provider = 'meta' and connected
    and connection_generation = g and meta_sync_claim = claim for update;
  if not found then return false; end if;
  if failure is not null then
    perform public.tracking_internal_status(i, failure);
    update public.tracking_integrations set
      meta_sync_claim = null, meta_sync_started_at = null,
      error_count = least(integration.error_count + 1, 10000),
      retry_after_at = now() + make_interval(secs => greatest(15, least(retry_seconds, 86400)))
      where id = i;
    return true;
  end if;
  perform public.tracking_internal_ad_snapshot(i, stats);
  insert into public.tracking_ad_entities as existing (
    workspace_id, provider, account_id, entity_id, level, name, parent_id, status, provider_status,
    creative_id, creative_thumbnail_url, creative_is_video
  )
  select integration.workspace_id, 'meta', integration.account_id, e.entity_id, e.level, e.name, e.parent_id, e.status, e.provider_status,
    e.creative_id, e.creative_thumbnail_url, e.creative_is_video
  from jsonb_to_recordset(entities) as e(entity_id text, level text, name text, parent_id text, status text, provider_status text,
    creative_id text, creative_thumbnail_url text, creative_is_video boolean)
  on conflict (workspace_id, provider, account_id, entity_id) do update
    set name = excluded.name, parent_id = excluded.parent_id, level = excluded.level,
      status = excluded.status, provider_status = excluded.provider_status,
      creative_id = coalesce(excluded.creative_id, existing.creative_id),
      creative_thumbnail_url = case
        when excluded.creative_id is null then existing.creative_thumbnail_url
        when excluded.creative_id is distinct from existing.creative_id then excluded.creative_thumbnail_url
        else coalesce(excluded.creative_thumbnail_url, existing.creative_thumbnail_url) end,
      creative_is_video = coalesce(excluded.creative_is_video, existing.creative_is_video),
      revision = existing.revision + case when existing.status <> excluded.status then 1 else 0 end,
      status_updated_at = case when existing.status <> excluded.status then now() else existing.status_updated_at end
    where coalesce(existing.status_request_until, '-infinity') <= now()
      and coalesce(existing.status_updated_at, '-infinity') < integration.meta_sync_started_at;
  perform public.tracking_internal_status(i, null);
  update public.tracking_integrations set meta_sync_claim = null, meta_sync_started_at = null, error_count = 0, retry_after_at = null
    where id = i;
  return true;
end $function$;
