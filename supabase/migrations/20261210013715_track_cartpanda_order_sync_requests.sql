alter table public.tracking_integrations
  add column cartpanda_sync_requested_at timestamptz;

create function public.tracking_request_cartpanda_sync(i uuid, g uuid) returns text
language plpgsql security invoker set search_path = ''
as $$
begin
  update public.tracking_integrations t set cartpanda_sync_requested_at = clock_timestamp()
  where t.id = i and t.provider = 'cartpanda' and t.connected and t.connection_generation = g
    and exists (select 1 from public.tracking_catalog_snapshots c
      where c.integration_id = t.id and c.workspace_id = t.workspace_id and c.cipher is not null);
  if found then return 'queued'; end if;
  if exists (select 1 from public.tracking_integrations t
     where t.id = i and t.provider = 'cartpanda' and t.connected and t.connection_generation = g) then
    return 'orders_access_required';
  end if;
  return 'connection_changed';
end;
$$;

create function public.tracking_commit_cartpanda_scan(
  i uuid, g uuid, previous_sync timestamptz, previous_cursor jsonb,
  next_cursor jsonb, finished boolean, started_at timestamptz, invalid_order boolean
) returns void
language plpgsql security invoker set search_path = ''
as $$
declare previous_error text;
begin
  update public.tracking_integrations t set
    sync_cursor = next_cursor,
    last_sync_at = case when finished then started_at else t.last_sync_at end,
    cartpanda_sync_requested_at = case
      when finished and t.cartpanda_sync_requested_at <= started_at then null
      else t.cartpanda_sync_requested_at end,
    error_count = 0,
    retry_after_at = null
  where t.id = i and t.provider = 'cartpanda' and t.connected and t.connection_generation = g
    and t.last_sync_at is not distinct from previous_sync and t.sync_cursor = previous_cursor
  returning t.error_code into previous_error;

  if not found or not finished then return; end if;
  if invalid_order then
    perform public.tracking_internal_status(i, 'payload_incomplete');
  elsif previous_error is null or previous_error ~
      '^(provider_http_[0-9]+|sync_failed|rate_limit|sync_requested|payload_incomplete|cartpanda_orders_access_required)$' then
    perform public.tracking_internal_status(i, null);
  end if;
end;
$$;

revoke execute on function public.tracking_request_cartpanda_sync(uuid, uuid),
  public.tracking_commit_cartpanda_scan(uuid, uuid, timestamptz, jsonb, jsonb, boolean, timestamptz, boolean)
  from public, anon, authenticated;
grant execute on function public.tracking_request_cartpanda_sync(uuid, uuid),
  public.tracking_commit_cartpanda_scan(uuid, uuid, timestamptz, jsonb, jsonb, boolean, timestamptz, boolean)
  to service_role;
