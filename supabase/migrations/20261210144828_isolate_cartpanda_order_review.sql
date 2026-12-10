create or replace function public.tracking_internal_status(i uuid, p_code text)
returns void language plpgsql security definer set search_path = ''
as $$
declare g public.tracking_integrations; v private.tracking_integration_incidents; p record; key text;
begin
 if (select auth.role()) <> 'service_role' then raise exception 'Internal service only'; end if;
 select * into strict g from public.tracking_integrations where id = i for update;
 if p_code is not null and p_code !~ '^[a-zA-Z0-9_]{1,80}$' then p_code = 'sync_failed'; end if;

 -- An individual Cartpanda order can require review while API access is healthy.
 if g.provider = 'cartpanda' and p_code = 'payload_incomplete' then
  if g.connected and (g.error_code is null or g.error_code in ('payload_incomplete','sync_requested')) then
   update public.tracking_integrations set error_code = p_code where id = i;
  end if;
  return;
 end if;

 update public.tracking_integrations set error_code = p_code where id = i;
 if p_code is null then
  update private.tracking_integration_incidents set resolved_at = coalesce(resolved_at,now()) where integration_id = i;
  return;
 end if;
 if p_code = 'sync_requested' or not g.connected then return; end if;
 select * into v from private.tracking_integration_incidents where integration_id = i;
 if not found then
  insert into private.tracking_integration_incidents(integration_id,error_code) values(i,p_code) returning * into v;
 elsif v.resolved_at is not null then
  -- A legacy order review must not suppress a real integration incident.
  if (g.provider = 'cartpanda' and v.error_code = 'payload_incomplete')
     or v.notified_at is null or v.notified_at < now() - interval '30 minutes' then
   update private.tracking_integration_incidents
   set incident_id = gen_random_uuid(), opened_at = now(), notified_at = null where integration_id = i;
  end if;
 end if;
 update private.tracking_integration_incidents set error_code = p_code, last_seen_at = now(), resolved_at = null
 where integration_id = i returning * into v;
 if v.notified_at is not null then return; end if;
 -- Brief throttling/network failures recover silently. Persistent ones surface.
 if (p_code in ('rate_limit','sync_failed','provider_http_400_2') or p_code ~ '^provider_http_5[0-9][0-9]')
   and g.error_count < 2 and v.opened_at > now() - interval '15 minutes' then return; end if;
 key = i::text||':failure:'||v.incident_id::text;
 for p in select pref.* from public.tracking_notification_preferences pref join public.tracking_members m using(workspace_id,user_id)
  where pref.workspace_id = g.workspace_id and pref.failures and private.tracking_account_enabled(pref.user_id)
 loop
  insert into public.tracking_deliveries(workspace_id,integration_id,user_id,channel,category,event_key,order_snapshot)
   values(g.workspace_id,i,p.user_id,'in_app','failure',key||':in_app:'||p.user_id,
    jsonb_build_object('error_code',p_code,'provider',g.provider,'integration_name',g.name,'incident_id',v.incident_id))
   on conflict do nothing;
  if exists(select 1 from public.push_subscriptions s join public.notification_preferences np on np.user_id = s.user_id
    where s.user_id = p.user_id and s.enabled and np.push_enabled and np.general) then
   insert into public.tracking_deliveries(workspace_id,integration_id,user_id,channel,category,event_key,order_snapshot)
    values(g.workspace_id,i,p.user_id,'push','failure',key||':push:'||p.user_id,
     jsonb_build_object('error_code',p_code,'provider',g.provider,'integration_name',g.name,'incident_id',v.incident_id))
    on conflict do nothing;
  end if;
 end loop;
 update private.tracking_integration_incidents set notified_at = now() where integration_id = i;
end;
$$;

create or replace function public.tracking_commit_cartpanda_scan(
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
  if previous_error is null or previous_error ~
      '^(provider_http_[0-9]+|sync_failed|rate_limit|sync_requested|payload_incomplete|cartpanda_orders_access_required)$' then
    perform public.tracking_internal_status(i, null);
    if invalid_order then
      perform public.tracking_internal_status(i, 'payload_incomplete');
    end if;
  end if;
end;
$$;

update private.tracking_integration_incidents v set resolved_at = now()
from public.tracking_integrations g
where v.integration_id = g.id and g.provider = 'cartpanda'
  and v.error_code = 'payload_incomplete' and v.resolved_at is null;
