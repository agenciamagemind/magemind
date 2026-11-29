create function private.tracking_traffic_channel(source text)
returns text language sql immutable strict set search_path = '' as $$
  select case
    when s ~ '^(fb|facebook|ig|instagram|meta|messenger|an|audience_network)(_(ads|paid|cpc|m|organic|br))?$' then 'meta'
    when s ~ '^(google|googleads|google_ads|adwords|youtube|yt)(_(ads|paid|cpc|br))?$' then 'google'
    when s ~ '^(tiktok|tik_tok|tt)(_(ads|paid|cpc|br))?$' then 'tiktok'
    when s ~ '^(taboola|outbrain|pinterest|linkedin|snapchat|reddit|kwai|whatsapp|affiliate|email)(_(ads|paid|cpc|br))?$' then split_part(s,'_',1)
    when s ~ '^(bing|microsoft|microsoft_ads|bingads)(_(ads|paid|cpc|br))?$' then 'microsoft'
    when s in ('x','x_ads','twitter','twitter_ads','t_co') then 'x'
    when s in ('organico','orgânico','organic') then 'organic'
    when s in ('afiliado','affiliates') then 'affiliate'
    when s in ('newsletter','mail','e_mail') then 'email'
  end
  from (select lower(regexp_replace(btrim(source),'[ .-]+','_','g')) s) normalized;
$$;

create function private.tracking_click_channel(t jsonb)
returns text language sql immutable strict set search_path = '' as $$
  select case when count(distinct network)=1 then min(network) end
  from (values ('fbclid','meta'),('gclid','google'),('gbraid','google'),('wbraid','google'),
    ('ttclid','tiktok'),('tblci','taboola'),('ob_click_id','outbrain'),('msclkid','microsoft'),
    ('twclid','x'),('li_fat_id','linkedin'),('epik','pinterest'),('ScCid','snapchat'),('rdt_cid','reddit')) ids(key,network)
  where t->>key ~ '^[A-Za-z0-9_~.-]{6,250}$';
$$;

create table private.tracking_checkout_signals (
  integration_id uuid not null references public.tracking_integrations(id) on delete cascade,
  external_id text not null,
  tracking jsonb not null,
  received_at timestamptz not null default now(),
  primary key (integration_id, external_id)
);
alter table private.tracking_checkout_signals enable row level security;

create function private.tracking_assign_order_origin(oid uuid, signal jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  o public.tracking_orders;
  prior public.tracking_attributions;
  touch jsonb := coalesce(signal, '{}'::jsonb);
  collector jsonb;
  channel_name text;
  matching_ad text;
  matching_account text;
  external_ad text;
  evidence_name text;
  certainty text;
begin
  select * into o from public.tracking_orders where id = oid;
  if not found then return; end if;
  select * into prior from public.tracking_attributions where order_id = oid;
  touch := coalesce(prior.frozen_touch, '{}'::jsonb) || jsonb_strip_nulls(touch);
  if nullif(touch->>'mm_click_id','') is not null then
    select e.tracking into collector from public.tracking_events e
    join public.tracking_workspaces w on w.id = e.workspace_id
    where e.workspace_id = o.workspace_id and e.click_id = touch->>'mm_click_id'
      and e.occurred_at between o.created_at - make_interval(days=>w.attribution_days) and o.created_at + interval '1 minute'
      and coalesce(private.tracking_traffic_channel(e.tracking->>'utm_source'), private.tracking_click_channel(e.tracking),
        private.tracking_traffic_channel(e.tracking->>'referrer_source')) is not null
    order by e.occurred_at desc limit 1;
  end if;
  if collector is not null then touch := touch || collector; end if;
  channel_name := coalesce(private.tracking_traffic_channel(touch->>'utm_source'), private.tracking_click_channel(touch),
    private.tracking_traffic_channel(touch->>'src'));
  evidence_name := case when collector is not null then 'click_id'
    when channel_name is not null and private.tracking_traffic_channel(touch->>'utm_source') is null
      and private.tracking_click_channel(touch) = channel_name then 'platform_click_id'
    else 'checkout_metadata' end;
  external_ad := coalesce(nullif(touch->>'ad_id',''), nullif(touch->>'utm_content',''));
  if external_ad ~ '^[0-9]{1,40}$' then
    select min(a.entity_id), min(a.account_id), coalesce(channel_name,min(a.provider))
    into matching_ad, matching_account, channel_name
    from public.tracking_ad_entities a join public.tracking_ad_accounts acc using(workspace_id,provider,account_id)
    where a.workspace_id = o.workspace_id and a.entity_id = external_ad and a.level = 'ad' and acc.selected
      and (channel_name is null or a.provider = channel_name)
    having count(*) = 1;
    if not found then
      channel_name := coalesce(private.tracking_traffic_channel(touch->>'utm_source'), private.tracking_click_channel(touch),
        private.tracking_traffic_channel(touch->>'src'));
    end if;
  end if;
  if channel_name is null then
    channel_name := private.tracking_traffic_channel(touch->>'referrer_source');
    if channel_name is not null then evidence_name := 'referrer'; end if;
  end if;
  if channel_name is null and (touch->>'utm_source') ~ '^[[:alnum:]][[:alnum:]_ .-]{0,59}$'
    and lower(btrim(touch->>'utm_source')) not in ('direct','direto','unattributed','unknown','none','checkout','null','na','n/a') then
    channel_name := lower(btrim(touch->>'utm_source'));
  end if;
  if channel_name is null then return; end if;
  certainty := case when evidence_name in ('click_id','platform_click_id') or matching_ad is not null then 'medium' else 'low' end;

  insert into public.tracking_attributions as a
    (workspace_id,order_id,channel,ad_id,account_id,evidence,confidence,first_touch,frozen_touch,reason)
  values(o.workspace_id,oid,channel_name,matching_ad,matching_account,evidence_name,certainty,
    coalesce(touch->'first_touch','{}'),touch,case when matching_ad is null then 'No matching selected advertising account' end)
  on conflict (order_id) do update set
    channel=excluded.channel, ad_id=excluded.ad_id, account_id=excluded.account_id, evidence=excluded.evidence,
    confidence=excluded.confidence, first_touch=case when a.first_touch='{}' then excluded.first_touch else a.first_touch end,
    frozen_touch=excluded.frozen_touch, reason=excluded.reason
  where (a.channel in ('','direct','unattributed','unknown','none','checkout') and excluded.channel not in ('direct','unattributed'))
    or (a.ad_id is null and excluded.ad_id is not null and (a.channel=excluded.channel or private.tracking_traffic_channel(a.channel)=excluded.channel))
    or (a.channel <> excluded.channel and private.tracking_traffic_channel(a.channel)=excluded.channel)
    or (a.evidence='referrer' and excluded.evidence<>'referrer')
    or (a.channel=excluded.channel and a.ad_id is null and a.confidence='low' and excluded.confidence='medium');
end $$;

create function public.tracking_save_checkout_signal(i uuid,g uuid,external_id text,t jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare integration public.tracking_integrations; oid uuid;
begin
  if (select auth.role()) <> 'service_role' then raise exception 'Internal service only'; end if;
  if external_id !~ '^[1-9][0-9]{0,39}$' or jsonb_typeof(t) <> 'object' or pg_column_size(t) > 12000 then
    raise exception 'Invalid checkout signal';
  end if;
  select * into strict integration from public.tracking_integrations
    where id=i and connection_generation=g and provider='cartpanda' and connected;
  perform pg_advisory_xact_lock(hashtextextended(integration.workspace_id::text||integration.provider||integration.account_id||external_id,0));
  select o.id into oid from public.tracking_orders o where o.workspace_id=integration.workspace_id and o.provider=integration.provider
    and o.account_id=integration.account_id and o.external_id=tracking_save_checkout_signal.external_id;
  if oid is not null then
    perform private.tracking_assign_order_origin(oid,t);
  else
    delete from private.tracking_checkout_signals where integration_id=i and received_at<now()-interval '30 days';
    insert into private.tracking_checkout_signals as signal(integration_id,external_id,tracking)
      values(i,external_id,t) on conflict on constraint tracking_checkout_signals_pkey
      do update set tracking=signal.tracking||excluded.tracking, received_at=now();
  end if;
end $$;

create function private.tracking_apply_sale_evidence()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  receipt private.tracking_receipts;
  o public.tracking_orders;
  hints jsonb;
begin
  select * into strict receipt from private.tracking_receipts where id=new.id;
  select * into strict o from public.tracking_orders where id=new.order_id;
  if new.provider='cartpanda' then
    delete from private.tracking_checkout_signals s where s.integration_id=receipt.integration_id and s.external_id=o.external_id
      returning tracking into hints;
  end if;
  perform private.tracking_assign_order_origin(o.id, coalesce(hints,'{}') || coalesce(receipt.payload->'tracking','{}'));

  -- Recent payments verified by the provider can arrive through the fallback poll.
  -- Imports retain the historical marker for all other events and conversion sinks.
  if new.processing='processed' and new.provider='cartpanda' and new.status='paid' and o.status='paid' and not o.is_test
    and new.event_key like 'reconcile:%' and receipt.payload->>'historical'='true'
    and o.approved_at between receipt.received_at-interval '48 hours' and receipt.received_at+interval '5 minutes'
    and not exists (select 1 from public.tracking_deliveries d where d.order_id=o.id and d.channel='in_app' and d.category in ('sale','renewal'))
  then
    perform private.tracking_queue_order_notification(o.id,case when o.renewal then 'renewal' else 'sale' end,o.id::text||':approved');
  end if;
  return new;
end $$;

create trigger tracking_apply_sale_evidence after update of processing on public.tracking_order_events
for each row when (old.processing is distinct from new.processing and new.order_id is not null
  and (new.processing='processed' or (new.processing='ignored' and new.reason='Stale or regressive event')))
execute function private.tracking_apply_sale_evidence();

revoke all on function private.tracking_traffic_channel(text),private.tracking_click_channel(jsonb),
  private.tracking_assign_order_origin(uuid,jsonb),private.tracking_apply_sale_evidence(),
  public.tracking_save_checkout_signal(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.tracking_save_checkout_signal(uuid,uuid,text,jsonb) to service_role;

-- Re-read evidence already recorded on later events, within the stored order history.
do $$
declare candidate record;
begin
  for candidate in
    select e.order_id,r.payload->'tracking' as touch from public.tracking_order_events e
    join private.tracking_receipts r on r.id=e.id join public.tracking_attributions a on a.order_id=e.order_id
    where e.processing in ('processed','ignored') and (a.channel in ('unattributed','direct','unknown') or a.ad_id is null)
      and e.received_at>now()-interval '90 days' and coalesce(r.payload->'tracking','{}')<>'{}'
    order by e.received_at
  loop
    perform private.tracking_assign_order_origin(candidate.order_id,candidate.touch);
  end loop;
end $$;
