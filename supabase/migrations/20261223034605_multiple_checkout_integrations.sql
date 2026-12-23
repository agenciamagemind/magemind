-- A checkout connection owns a stable account namespace. Existing account IDs,
-- webhook URLs and historical order keys are deliberately retained.
create function private.tracking_is_checkout_provider(p text)
returns boolean language sql immutable set search_path='' as $$
  select coalesce(p in ('custom','kiwify','hotmart','cartpanda','perfectpay','kirvano','cakto','appmax','yampi'),false)
$$;
revoke all on function private.tracking_is_checkout_provider(text) from public,anon;
grant execute on function private.tracking_is_checkout_provider(text) to authenticated,service_role;

create function private.tracking_checkout_integrity()
returns trigger language plpgsql security definer set search_path='' as $$
declare needs_slot boolean:=true;
begin
  if tg_op='UPDATE' then
    if (private.tracking_is_checkout_provider(old.provider) or private.tracking_is_checkout_provider(new.provider))
      and (old.workspace_id,old.provider,old.account_id) is distinct from (new.workspace_id,new.provider,new.account_id) then
      raise exception 'A identidade de uma integração já criada não pode ser alterada.';
    end if;
    needs_slot:=not old.connected;
  end if;
  if not private.tracking_is_checkout_provider(new.provider) then return new; end if;
  new.name:=btrim(new.name);
  if new.name is null or length(new.name) not between 1 and 120 then
    raise exception 'Informe o nome da integração (até 120 caracteres).';
  end if;
  if new.connected and needs_slot then
    perform pg_advisory_xact_lock(hashtextextended(new.workspace_id::text||':'||new.provider,531971));
    -- INSERT ... ON CONFLICT can renew an already active account without consuming a slot.
    if tg_op='INSERT' and exists(select 1 from public.tracking_integrations i where i.workspace_id=new.workspace_id
      and i.provider=new.provider and i.account_id=new.account_id and i.connected) then return new; end if;
    if (select count(*) from public.tracking_integrations i where i.workspace_id=new.workspace_id
      and i.provider=new.provider and i.connected and i.id is distinct from new.id)>=10 then
      raise exception 'Limite de 10 integrações ativas por plataforma. Remova uma integração para continuar.' using errcode='54000';
    end if;
  end if;
  return new;
end $$;
revoke all on function private.tracking_checkout_integrity() from public,anon,authenticated,service_role;
create trigger tracking_checkout_integrity
before insert or update of workspace_id,provider,account_id,name,connected on public.tracking_integrations
for each row execute function private.tracking_checkout_integrity();

create or replace function public.tracking_connect(w uuid,p_provider text,p_account text,p_name text,p_mode text default 'simulated')
returns uuid language plpgsql security definer set search_path='' as $$
declare i uuid;
begin
  if not private.tracking_access(w,'write') or p_mode not in ('simulated','awaiting_credentials','real_test_pending') then raise exception 'Forbidden'; end if;
  if private.tracking_is_checkout_provider(p_provider) then
    perform pg_advisory_xact_lock(hashtextextended(w::text||':'||p_provider,531971));
  end if;
  insert into public.tracking_integrations(workspace_id,provider,account_id,name,mode) values(w,p_provider,p_account,p_name,p_mode)
  on conflict(workspace_id,provider,account_id) do update set connected=true,error_code=null returning id into i;
  insert into public.tracking_audit(workspace_id,actor_id,action,entity_id) values(w,auth.uid(),'integration.connect',i::text);
  return i;
end $$;

-- Requests survive network retries and cannot replace a different connection.
create table private.tracking_checkout_requests (
  request_id uuid primary key,
  workspace_id uuid not null,
  integration_id uuid not null,
  provider text not null,
  generation uuid not null,
  created_at timestamptz not null default now(),
  foreign key(workspace_id,integration_id) references public.tracking_integrations(workspace_id,id) on delete cascade
);
alter table private.tracking_checkout_requests enable row level security;
revoke all on private.tracking_checkout_requests from public,anon,authenticated,service_role;

-- A removed store keeps its imported catalog but loses the API credential.
alter table public.tracking_catalog_snapshots alter column cipher drop not null;
alter table public.tracking_catalog_snapshots add column credential_ready boolean generated always as (cipher is not null) stored;
alter table public.tracking_catalog_snapshots add column store_key text check(store_key is null or store_key ~ '^[a-f0-9]{64}$');
create unique index tracking_cartpanda_store_identity on public.tracking_catalog_snapshots(workspace_id,store_key) where store_key is not null;
grant select(credential_ready) on public.tracking_catalog_snapshots to authenticated;

create function public.tracking_install_checkout(w uuid,u uuid,s uuid,p text,n text,c text,k uuid,
  existing uuid default null,expected_generation uuid default null,h text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  target public.tracking_integrations;
  prior private.tracking_checkout_requests;
  i uuid;
  g uuid:=gen_random_uuid();
begin
  if coalesce(auth.role(),'')<>'service_role' or not private.tracking_account_enabled(u)
    or not exists(select 1 from auth.sessions where id=s and user_id=u)
    or not exists(select 1 from public.tracking_workspaces ws join public.profiles pr on pr.id=ws.owner_id
      where ws.id=w and ws.owner_id=u and pr.role not in ('ceo','manager')) then
    raise exception 'Forbidden' using errcode='42501';
  end if;
  if not private.tracking_is_checkout_provider(p) or n is null or length(btrim(n)) not between 1 and 120
    or nullif(c,'') is null or k is null or (h is not null and (p<>'custom' or h !~ '^[a-f0-9]{64}$')) then
    raise exception 'Informe o nome e as credenciais válidas da integração.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(w::text||':'||p,531971));

  select * into prior from private.tracking_checkout_requests where request_id=k;
  if found then
    if prior.workspace_id<>w or prior.provider<>p or (existing is not null and prior.integration_id<>existing) then
      raise exception 'Forbidden' using errcode='42501';
    end if;
    select * into target from public.tracking_integrations
      where id=prior.integration_id and workspace_id=w and provider=p and connected and connection_generation=prior.generation;
    if not found then raise exception 'Atualize as integrações e inicie uma nova solicitação.'; end if;
    return jsonb_build_object('integration',target.id,'name',target.name,'reused',true,'generation',target.connection_generation);
  end if;

  if existing is null then
    i:=gen_random_uuid();
    insert into public.tracking_integrations(id,workspace_id,provider,account_id,name,mode,connection_kind,connection_generation)
    values(i,w,p,'webhook:'||i::text,btrim(n),'approved_test',case when p='custom' then 'api' else 'webhook' end,g);
  else
    select * into target from public.tracking_integrations where id=existing and workspace_id=w and provider=p for update;
    if not found or expected_generation is null or target.connection_generation<>expected_generation then
      raise exception 'Atualize as integrações e tente reconectar novamente.';
    end if;
    i:=target.id;
    update public.tracking_integrations set name=btrim(n),connected=true,mode='approved_test',
      connection_kind=case when p='custom' then 'api' else 'webhook' end,
      connection_generation=g,error_code=null,retry_after_at=null,error_count=0,sync_cursor='{}'::jsonb,
      cartpanda_sync_requested_at=case when p='cartpanda' and exists(select 1 from public.tracking_catalog_snapshots cs where cs.integration_id=i and cs.credential_ready) then now() end
    where id=i;
    update private.tracking_integration_incidents set resolved_at=coalesce(resolved_at,now()) where integration_id=i;
  end if;

  insert into private.tracking_credentials(integration_id,cipher,token_hash) values(i,c,h)
    on conflict(integration_id) do update set cipher=excluded.cipher,token_hash=excluded.token_hash,
      revoked_at=null,revision=tracking_credentials.revision+1;
  insert into private.tracking_checkout_requests(request_id,workspace_id,integration_id,provider,generation)
    values(k,w,i,p,g);
  insert into public.tracking_audit(workspace_id,actor_id,action,entity_id)
    values(w,u,case when existing is null then 'integration.connect' else 'integration.reconnect' end,i::text);
  return jsonb_build_object('integration',i,'name',btrim(n),'reused',false,'generation',g);
end $$;
revoke all on function public.tracking_install_checkout(uuid,uuid,uuid,text,text,text,uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.tracking_install_checkout(uuid,uuid,uuid,text,text,text,uuid,uuid,uuid,text) to service_role;

-- Older deployments have no explicit connection identifier. They may create the
-- first connection or restore an unambiguous, same-name removed connection.
-- They must never overwrite a connected store.
create or replace function public.tracking_install_webhook(w uuid,u uuid,s uuid,p text,n text,c text)
returns uuid language plpgsql security definer set search_path='' as $$
declare i uuid; g uuid; result jsonb;
begin
  if coalesce(auth.role(),'')<>'service_role' then raise exception 'Forbidden' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended(w::text||':'||p,531971));
  if exists(select 1 from public.tracking_integrations where workspace_id=w and provider=p and connected) then
    raise exception 'Atualize o painel para adicionar ou renovar uma integração.';
  end if;
  select id,connection_generation into i,g from public.tracking_integrations
    where workspace_id=w and provider=p and not connected and lower(btrim(name))=lower(btrim(n))
      and (select count(*) from public.tracking_integrations x where x.workspace_id=w and x.provider=p and not x.connected and lower(btrim(x.name))=lower(btrim(n)))=1;
  result:=public.tracking_install_checkout(w,u,s,p,n,c,gen_random_uuid(),i,g,null);
  return (result->>'integration')::uuid;
end $$;
revoke all on function public.tracking_install_webhook(uuid,uuid,uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.tracking_install_webhook(uuid,uuid,uuid,text,text,text) to service_role;

create or replace function public.tracking_disconnect(w uuid,i uuid)
returns void language plpgsql security definer set search_path='' as $$
declare t public.tracking_integrations;
begin
  if not coalesce(private.tracking_access(w,'write'),false) then raise exception 'Forbidden'; end if;
  select * into t from public.tracking_integrations where workspace_id=w and id=i;
  if not found then raise exception 'Integração indisponível.'; end if;
  if private.tracking_is_checkout_provider(t.provider) then
    perform pg_advisory_xact_lock(hashtextextended(w::text||':'||t.provider,531971));
  end if;
  select * into t from public.tracking_integrations where workspace_id=w and id=i for update;
  if not found then raise exception 'Integração indisponível.'; end if;
  update public.tracking_integrations set connected=false,
    connection_generation=case when provider='meta' or private.tracking_is_checkout_provider(provider) then gen_random_uuid() else connection_generation end,
    meta_sync_claim=null,meta_sync_started_at=null,
    cartpanda_sync_requested_at=case when provider='cartpanda' then null else cartpanda_sync_requested_at end
    where workspace_id=w and id=i;
  delete from private.tracking_credentials where integration_id=i;
  if t.provider='cartpanda' then
    update public.tracking_catalog_snapshots set cipher=null,allow_edit=false,edit_until=null,revision=gen_random_uuid()
    where workspace_id=w and integration_id=i;
  end if;
  update public.tracking_ad_accounts set selected=false where workspace_id=w and provider=t.provider and account_id=t.account_id;
  insert into public.tracking_audit(workspace_id,actor_id,action,entity_id)
    values(w,auth.uid(),'integration.disconnect',i::text);
end $$;

create function public.tracking_rename_checkout(w uuid,i uuid,n text)
returns text language plpgsql security definer set search_path='' as $$
declare label text;
begin
  if not coalesce(private.tracking_access(w,'write'),false) then raise exception 'Forbidden'; end if;
  if n is null or length(btrim(n)) not between 1 and 120 then raise exception 'Informe o nome da integração (até 120 caracteres).'; end if;
  update public.tracking_integrations set name=btrim(n) where workspace_id=w and id=i and private.tracking_is_checkout_provider(provider)
    returning name into label;
  if not found then raise exception 'Integração indisponível.'; end if;
  insert into public.tracking_audit(workspace_id,actor_id,action,entity_id)
    values(w,auth.uid(),'integration.rename',i::text);
  return label;
end $$;
revoke all on function public.tracking_rename_checkout(uuid,uuid,text) from public,anon;
grant execute on function public.tracking_rename_checkout(uuid,uuid,text) to authenticated;

-- A webhook verified before removal must not be accepted under renewed credentials.
create function public.tracking_ingest_checkout_batch(i uuid,g uuid,events jsonb)
returns uuid[] language plpgsql set search_path='' as $$
begin
  if coalesce(auth.role(),'')<>'service_role' then raise exception 'Internal service only'; end if;
  perform 1 from public.tracking_integrations t where t.id=i and t.connected and t.connection_generation=g
    and private.tracking_is_checkout_provider(t.provider) for update;
  if not found then return null; end if;
  return public.tracking_ingest_batch(i,events);
end $$;
revoke all on function public.tracking_ingest_checkout_batch(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.tracking_ingest_checkout_batch(uuid,uuid,jsonb) to service_role;

create function public.tracking_ingest_checkout_event(i uuid,g uuid,e jsonb,h text,historical boolean)
returns uuid language plpgsql set search_path='' as $$
begin
  if coalesce(auth.role(),'')<>'service_role' then raise exception 'Internal service only'; end if;
  perform 1 from public.tracking_integrations t where t.id=i and t.connected and t.connection_generation=g
    and private.tracking_is_checkout_provider(t.provider) for update;
  if not found then return null; end if;
  return public.tracking_ingest(i,e,h,historical);
end $$;
revoke all on function public.tracking_ingest_checkout_event(uuid,uuid,jsonb,text,boolean) from public,anon,authenticated;
grant execute on function public.tracking_ingest_checkout_event(uuid,uuid,jsonb,text,boolean) to service_role;

create function public.tracking_checkout_status(i uuid,g uuid,p_code text)
returns boolean language plpgsql set search_path='' as $$
begin
  if coalesce(auth.role(),'')<>'service_role' then raise exception 'Internal service only'; end if;
  perform 1 from public.tracking_integrations t where t.id=i and t.connected and t.connection_generation=g
    and private.tracking_is_checkout_provider(t.provider) for update;
  if not found then return false; end if;
  perform public.tracking_internal_status(i,p_code);
  return true;
end $$;
revoke all on function public.tracking_checkout_status(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.tracking_checkout_status(uuid,uuid,text) to service_role;

-- Catalog data is preserved on removal. Publish credentials and the complete
-- snapshot only if the connection and snapshot revision are still current.
create function public.tracking_publish_cartpanda_catalog(i uuid,g uuid,expected_revision uuid,
  items jsonb,cur text,editable boolean,c text default null,k text default null)
returns boolean language plpgsql set search_path='' as $$
declare t public.tracking_integrations; prior public.tracking_catalog_snapshots; actual_key text;
begin
  if coalesce(auth.role(),'')<>'service_role' then raise exception 'Internal service only';end if;
  select * into t from public.tracking_integrations where id=i and connected and provider='cartpanda' and connection_generation=g for update;
  if not found then return false;end if;
  select * into prior from public.tracking_catalog_snapshots where integration_id=i and workspace_id=t.workspace_id for update;
  if prior.revision is distinct from expected_revision then return false;end if;
  actual_key:=coalesce(k,prior.store_key);
  if actual_key is null or actual_key !~ '^[a-f0-9]{64}$' or (prior.store_key is not null and actual_key<>prior.store_key)
    or coalesce(c,prior.cipher) is null or cur is null or cur not in ('BRL','USD','EUR','JPY','KWD')
    or jsonb_typeof(items) is distinct from 'array' then
    raise exception 'Informe as credenciais da mesma loja Cartpanda desta integração.';
  end if;
  insert into public.tracking_catalog_snapshots(integration_id,workspace_id,cipher,store_key,currency,products,allow_edit,synced_at)
    values(i,t.workspace_id,coalesce(c,prior.cipher),actual_key,cur,items,editable,now())
    on conflict(integration_id) do update set cipher=excluded.cipher,store_key=excluded.store_key,currency=excluded.currency,
      products=excluded.products,allow_edit=excluded.allow_edit,synced_at=excluded.synced_at,
      revision=gen_random_uuid(),edit_until=null;
  return true;
end $$;
revoke all on function public.tracking_publish_cartpanda_catalog(uuid,uuid,uuid,jsonb,text,boolean,text,text) from public,anon,authenticated;
grant execute on function public.tracking_publish_cartpanda_catalog(uuid,uuid,uuid,jsonb,text,boolean,text,text) to service_role;

create function public.tracking_bind_cartpanda_store(i uuid,g uuid,k text)
returns boolean language plpgsql set search_path='' as $$
begin
  if coalesce(auth.role(),'')<>'service_role' or coalesce(k,'') !~ '^[a-f0-9]{64}$' then raise exception 'Internal service only'; end if;
  perform 1 from public.tracking_integrations t where t.id=i and t.provider='cartpanda' and t.connected and t.connection_generation=g for update;
  if not found then return false;end if;
  update public.tracking_catalog_snapshots set store_key=k where integration_id=i and credential_ready and (store_key is null or store_key=k);
  return found;
end $$;
revoke all on function public.tracking_bind_cartpanda_store(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.tracking_bind_cartpanda_store(uuid,uuid,text) to service_role;

CREATE OR REPLACE FUNCTION private.tracking_queue_order_notification(oid uuid, kind text, key text, send_push boolean DEFAULT true)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare o public.tracking_orders;pref public.tracking_notification_preferences;snapshot jsonb;source public.tracking_integrations;scoped_key text;show_source boolean;
begin
 if auth.role()<>'service_role' then raise exception 'Internal service only';end if;
 select * into strict o from public.tracking_orders where id=oid;
 if not exists(select 1 from public.tracking_workspaces w where w.id=o.workspace_id and private.tracking_account_enabled(w.owner_id)) then return;end if;
 if kind not in('pending','sale','renewal','refused','cancelled','refund','chargeback','disputed') then raise exception 'Invalid notification category';end if;
 select * into source from public.tracking_integrations i where i.workspace_id=o.workspace_id and i.provider=o.provider and i.account_id=o.account_id;
 select exists(select 1 from public.tracking_integrations i where i.workspace_id=o.workspace_id and private.tracking_is_checkout_provider(i.provider) and i.id is distinct from source.id) into show_source;
 -- Provider event identifiers are only unique within the originating store.
 scoped_key:=case when left(key,length(o.id::text)+1)=o.id::text||':' then key else o.id::text||':'||key end;
 snapshot:=jsonb_build_object('status',o.status,'gross_minor',o.gross_minor,'refund_minor',o.refund_minor,'currency',o.currency,'amount_scale',o.amount_scale,'payment_method',o.payment_method,'integration_name',case when show_source then source.name end);
 for pref in
  select p.* from public.tracking_notification_preferences p join public.tracking_members m using(workspace_id,user_id)
  where p.workspace_id=o.workspace_id and private.tracking_account_enabled(p.user_id) and
   case kind when 'pending' then p.pending when 'sale' then p.sales when 'renewal' then p.renewals when 'refused' then p.refusals when 'cancelled' then p.cancellations when 'refund' then p.refunds when 'chargeback' then p.chargebacks when 'disputed' then p.disputes else false end
 loop
  insert into public.tracking_deliveries(workspace_id,order_id,integration_id,user_id,channel,category,event_key,order_snapshot)
   select o.workspace_id,o.id,source.id,pref.user_id,'in_app',kind,scoped_key||':in_app:'||pref.user_id,snapshot
   where not exists(select 1 from public.tracking_deliveries d where d.order_id=o.id and d.event_key=key||':in_app:'||pref.user_id)
   on conflict do nothing;
  if send_push and exists(
   select 1 from public.push_subscriptions s join public.notification_preferences p on p.user_id=s.user_id
   where s.user_id=pref.user_id and s.enabled and p.push_enabled and p.sales
  ) then
   insert into public.tracking_deliveries(workspace_id,order_id,integration_id,user_id,channel,category,event_key,order_snapshot)
    select o.workspace_id,o.id,source.id,pref.user_id,'push',kind,scoped_key||':push:'||pref.user_id,snapshot
    where not exists(select 1 from public.tracking_deliveries d where d.order_id=o.id and d.event_key=key||':push:'||pref.user_id)
    on conflict do nothing;
  end if;
 end loop;
end $function$;

CREATE OR REPLACE FUNCTION public.tracking_list_workspace_orders(w uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  page_size constant integer := 36;
  requested_page integer := greatest(1, least(1000000, coalesce((p->>'page')::integer, 1)));
  oldest_first boolean := coalesce(p->>'sort' = 'oldest', false);
  needle text := nullif(lower(btrim(left(p->>'search', 200))), '');
  result jsonb;
begin
  if not private.tracking_access(w) then raise exception 'Forbidden'; end if;

  with matching as materialized (
    select o.id, o.created_at, a.channel, a.evidence, c.name buyer_name, c.email buyer_email,
      i.id integration_id,i.name integration_name,i.connected integration_connected
    from public.tracking_orders o
    left join public.tracking_attributions a on a.workspace_id = o.workspace_id and a.order_id = o.id
    left join public.tracking_customers c on c.workspace_id = o.workspace_id and c.id = o.customer_id
    left join public.tracking_integrations i on i.workspace_id=o.workspace_id and i.provider=o.provider and i.account_id=o.account_id
    where o.workspace_id = w
      and (coalesce(p->>'status','') = '' or o.status = p->>'status')
      and (coalesce(p->>'provider','') = '' or o.provider = p->>'provider')
      and (coalesce(p->>'integration','') = '' or i.id::text=p->>'integration')
      and (coalesce(p->>'channel','') = '' or coalesce(a.channel, 'unattributed') = p->>'channel')
      and (coalesce(p->>'payment','') = '' or o.payment_method = p->>'payment')
      and (needle is null or strpos(lower(o.external_id), needle) > 0
        or strpos(lower(i.name), needle) > 0 or strpos(lower(c.name), needle) > 0 or strpos(lower(c.email), needle) > 0 or strpos(lower(c.phone), needle) > 0
        or exists (select 1 from public.tracking_order_items it
          where it.workspace_id = w and it.order_id = o.id and strpos(lower(it.name), needle) > 0))
  ), pagination as (
    select count(*) total, least(requested_page, greatest(1, ceil(count(*)::numeric / page_size)::integer)) page
    from matching
  ), page_rows as (
    select to_jsonb(o) || jsonb_build_object('channel',coalesce(m.channel,'unattributed'), 'evidence',m.evidence,
      'buyer_name',m.buyer_name, 'buyer_email',m.buyer_email,
      'integration_id',m.integration_id,'integration_name',m.integration_name,'integration_connected',m.integration_connected) as row,
      case when oldest_first then m.created_at end as asc_date,
      case when not oldest_first then m.created_at end as desc_date, m.id
    from matching m join public.tracking_orders o on o.workspace_id = w and o.id = m.id
    order by asc_date asc, desc_date desc, m.id
    limit page_size offset ((select page from pagination) - 1) * page_size
  )
  select jsonb_build_object('rows', (select coalesce(jsonb_agg(row order by asc_date asc, desc_date desc, id), '[]'::jsonb) from page_rows),
    'total', total, 'page', page, 'size', page_size,
    'integrations',coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'name',i.name,'provider',i.provider,'connected',i.connected) order by i.provider,lower(i.name),i.id)
      from public.tracking_integrations i where i.workspace_id=w and private.tracking_is_checkout_provider(i.provider)),'[]'::jsonb)) into result from pagination;

  return result;
end $function$;

CREATE OR REPLACE FUNCTION public.tracking_report(w uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare action text:=p->>'action'; f date:=coalesce((p->>'from')::date,current_date-6); t date:=coalesce((p->>'to')::date,current_date);
 cur text:=coalesce(p->>'currency','BRL'); page integer:=greatest(1,coalesce((p->>'page')::integer,1)); out jsonb; n bigint; tz text; gross bigint; refund bigint; net bigint; costs bigint; spend bigint; expense bigint; paid bigint; acquisition bigint; pending bigint; attributed bigint; last_order timestamptz; last_sync timestamptz;
begin
 if not private.tracking_access(w) then raise exception 'Forbidden'; end if;
 select timezone into tz from public.tracking_workspaces where id=w;
 if action='summary' then
  select coalesce(sum(gross_minor),0),coalesce(sum(refund_minor),0),case when bool_or(recipient_minor is null) then null else coalesce(sum(recipient_minor),0) end,case when bool_or(costs_minor is null) then null else coalesce(sum(costs_minor),0) end
  into gross,refund,net,costs from public.tracking_daily_metrics where workspace_id=w and date between f and t and currency=cur;
  select coalesce(sum(s.spend_minor),0),max(s.synced_at) into spend,last_sync from public.tracking_ad_stats_daily s join public.tracking_ad_accounts a using(workspace_id,provider,account_id) where s.workspace_id=w and a.selected and s.date between f and t and s.currency=cur and s.breakdown='';
  expense:=public.tracking_period_expenses(w,f,t,cur);
  select count(*) filter(where o.status='pending'),count(*) filter(where o.approved_at is not null and a.channel in ('meta','google')),
  count(*) filter(where o.approved_at is not null and a.channel in ('meta','google') and not o.renewal and o.customer_id is not null and o.customer_identity_reliable and not exists(select 1 from public.tracking_orders prior where prior.workspace_id=w and prior.customer_id=o.customer_id and (prior.approved_at<o.approved_at or(prior.approved_at=o.approved_at and prior.id<o.id)))),max(o.received_at)
  into pending,paid,acquisition,last_order from public.tracking_orders o left join public.tracking_attributions a on a.order_id=o.id where o.workspace_id=w and (coalesce(o.approved_at,o.created_at) at time zone tz)::date between f and t and o.currency=cur;
  select coalesce(sum(l.gross_delta_minor-l.refund_delta_minor),0) into attributed from public.tracking_ledger l join public.tracking_attributions a on a.order_id=l.order_id where l.workspace_id=w and a.channel in ('meta','google') and (l.occurred_at at time zone tz)::date between f and t and l.currency=cur;
  return jsonb_build_object('daily',coalesce((select jsonb_agg(to_jsonb(d)) from(select * from public.tracking_daily_metrics where workspace_id=w and date between f and t and currency=cur order by date)d),'[]'),'gross_minor',gross,'refund_minor',refund,'recipient_minor',net,'costs_minor',costs,'expense_minor',expense,'spend_minor',spend,'estimated_minor',net-costs-spend-expense,'attributed_minor',attributed,'pending',pending,'paid',paid,'acquisitions',acquisition,'last_order',last_order,'last_sync',last_sync,'currency',cur,
   'ad_platforms',coalesce((select jsonb_agg(provider order by provider) from(select distinct a.provider from public.tracking_ad_accounts a where a.workspace_id=w and a.selected and exists(select 1 from public.tracking_integrations i where i.workspace_id=w and i.provider=a.provider and i.account_id=a.account_id and i.connected)) platforms),'[]'::jsonb));
 elsif action in ('list/orders','export') then
  select count(*) into n from public.tracking_orders o left join public.tracking_attributions a on a.order_id=o.id left join public.tracking_customers c on c.id=o.customer_id
  where o.workspace_id=w and (o.created_at at time zone tz)::date between f and t and o.currency=cur
  and (coalesce(p->>'status','')='' or o.status=p->>'status') and(coalesce(p->>'provider','')='' or o.provider=p->>'provider')
  and(coalesce(p->>'channel','')='' or a.channel=p->>'channel') and(coalesce(p->>'payment','')='' or o.payment_method=p->>'payment')
  and(coalesce(p->>'search','')='' or o.external_id ilike '%'||(p->>'search')||'%' or c.name ilike '%'||(p->>'search')||'%' or c.email ilike '%'||(p->>'search')||'%' or c.phone ilike '%'||(p->>'search')||'%' or exists(select 1 from public.tracking_order_items it where it.order_id=o.id and it.name ilike '%'||(p->>'search')||'%'));
  select coalesce(jsonb_agg(to_jsonb(r)),'[]') into out from (
   select o.*,a.channel,a.evidence,c.name buyer_name,c.email buyer_email from public.tracking_orders o left join public.tracking_attributions a on a.order_id=o.id left join public.tracking_customers c on c.id=o.customer_id
   where o.workspace_id=w and (o.created_at at time zone tz)::date between f and t and o.currency=cur
   and(coalesce(p->>'status','')='' or o.status=p->>'status') and(coalesce(p->>'provider','')='' or o.provider=p->>'provider') and(coalesce(p->>'channel','')='' or a.channel=p->>'channel') and(coalesce(p->>'payment','')='' or o.payment_method=p->>'payment')
   and(coalesce(p->>'search','')='' or o.external_id ilike '%'||(p->>'search')||'%' or c.name ilike '%'||(p->>'search')||'%' or c.email ilike '%'||(p->>'search')||'%' or c.phone ilike '%'||(p->>'search')||'%' or exists(select 1 from public.tracking_order_items it where it.order_id=o.id and it.name ilike '%'||(p->>'search')||'%'))
   order by o.created_at desc,o.id limit 25 offset (page-1)*25
  )r;return jsonb_build_object('rows',out,'total',n,'page',page,'size',25);
 elsif action='order' then
  select to_jsonb(o)||jsonb_build_object('buyer_name',c.name,'buyer_email',c.email,'buyer_phone',c.phone,'integration_id',i.id,'integration_name',i.name,'integration_connected',i.connected) into out from public.tracking_orders o left join public.tracking_customers c on c.id=o.customer_id left join public.tracking_integrations i on i.workspace_id=o.workspace_id and i.provider=o.provider and i.account_id=o.account_id where o.workspace_id=w and o.id=(p->>'id')::uuid;
  if out is null then raise exception 'Order unavailable'; end if;
  return jsonb_build_object('order',out,'items',coalesce((select jsonb_agg(to_jsonb(i)) from public.tracking_order_items i where i.workspace_id=w and i.order_id=(p->>'id')::uuid),'[]'),'attribution',(select to_jsonb(a) from public.tracking_attributions a where a.workspace_id=w and a.order_id=(p->>'id')::uuid),'history',coalesce((select jsonb_agg(to_jsonb(e) order by e.occurred_at,e.received_at) from public.tracking_order_events e where e.workspace_id=w and e.order_id=(p->>'id')::uuid),'[]'),'ledger',coalesce((select jsonb_agg(to_jsonb(l) order by l.occurred_at) from public.tracking_ledger l where l.workspace_id=w and l.order_id=(p->>'id')::uuid),'[]'));
 elsif action='list/customers' then
  if not private.tracking_access(w,'pii') then raise exception 'Buyer permission required'; end if;
  select count(*) into n from public.tracking_customers c where c.workspace_id=w and (coalesce(p->>'search','')='' or c.name ilike '%'||(p->>'search')||'%' or c.email ilike '%'||(p->>'search')||'%');
  select coalesce(jsonb_agg(to_jsonb(r)),'[]') into out from(select c.*,count(o.id) orders from public.tracking_customers c left join public.tracking_orders o on o.customer_id=c.id where c.workspace_id=w and(coalesce(p->>'search','')='' or c.name ilike '%'||(p->>'search')||'%' or c.email ilike '%'||(p->>'search')||'%') group by c.id order by c.created_at desc limit 25 offset(page-1)*25)r;
  return jsonb_build_object('rows',out,'total',n,'page',page,'size',25);
 elsif action='customer' then
  if not private.tracking_access(w,'pii') then raise exception 'Buyer permission required'; end if;
  select to_jsonb(c) into out from public.tracking_customers c where c.workspace_id=w and c.id=(p->>'id')::uuid;
  if out is null then raise exception 'Buyer unavailable'; end if;
  return jsonb_build_object('customer',out,'orders',coalesce((select jsonb_agg(to_jsonb(o)) from(select * from public.tracking_orders where workspace_id=w and customer_id=(p->>'id')::uuid order by created_at desc limit 25)o),'[]'));
 elsif action='list/ads' then
  select coalesce(jsonb_agg(to_jsonb(r)),'[]') into out from (
   select s.provider,s.account_id,s.entity_id,e.name,sum(s.spend_minor) spend_minor,sum(s.impressions) impressions,sum(s.clicks) clicks,sum(s.network_purchases) network_purchases,max(s.synced_at) synced_at,
   (select count(*) from public.tracking_orders o join public.tracking_attributions att on att.order_id=o.id where o.workspace_id=w and o.currency=cur and (o.approved_at at time zone tz)::date between f and t and att.channel=s.provider and att.account_id=s.account_id and att.ad_id=s.entity_id) checkout_purchases
   from public.tracking_ad_stats_daily s join public.tracking_ad_accounts a using(workspace_id,provider,account_id) join public.tracking_ad_entities e using(workspace_id,provider,account_id,entity_id)
   where s.workspace_id=w and s.date between f and t and s.currency=cur and a.selected and s.breakdown=''
   and(coalesce(p->>'provider','')='' or s.provider=p->>'provider') and(coalesce(p->>'account_id','')='' or s.account_id=p->>'account_id')
   and(coalesce(p->>'entity_id','')='' or s.entity_id=p->>'entity_id' or e.parent_id=p->>'entity_id' or exists(select 1 from public.tracking_ad_entities parent where parent.workspace_id=w and parent.provider=s.provider and parent.account_id=s.account_id and parent.entity_id=e.parent_id and parent.parent_id=p->>'entity_id'))
   group by s.provider,s.account_id,s.entity_id,e.name order by sum(s.spend_minor) desc limit 100
  )r;return jsonb_build_object('rows',out);
 elsif action='ad-options' then
  return jsonb_build_object('accounts',coalesce((select jsonb_agg(to_jsonb(a)) from public.tracking_ad_accounts a where a.workspace_id=w and a.selected),'[]'),'entities',coalesce((select jsonb_agg(to_jsonb(e)) from(select * from public.tracking_ad_entities where workspace_id=w order by name limit 500)e),'[]'));
 elsif action='funnel' then
  return jsonb_build_object('ad_metrics',(select jsonb_build_object('impressions',coalesce(sum(s.impressions),0),'clicks',coalesce(sum(s.clicks),0)) from public.tracking_ad_stats_daily s join public.tracking_ad_accounts a using(workspace_id,provider,account_id) where s.workspace_id=w and a.selected and s.date between f and t and s.currency=cur and s.breakdown=''),
   'rows',coalesce((select jsonb_agg(to_jsonb(r)) from(select event_name,count(distinct session_id) sessions,count(*) events from public.tracking_events where workspace_id=w and(occurred_at at time zone tz)::date between f and t group by event_name)r),'[]'),'orders',coalesce((select jsonb_agg(to_jsonb(r)) from(select status,count(*) orders from public.tracking_orders where workspace_id=w and(created_at at time zone tz)::date between f and t and currency=cur group by status)r),'[]'),'coverage','Jornada observada pelo coletor próprio; checkout_click não mede início real. Pedidos vêm do checkout autenticado.');
 elsif action='diagnostics' then
  select count(*) into n from public.tracking_order_events where workspace_id=w;
  return jsonb_build_object('events',coalesce((select jsonb_agg(to_jsonb(r)) from(select * from public.tracking_order_events where workspace_id=w order by received_at desc limit 25 offset(page-1)*25)r),'[]'),'integrations',coalesce((select jsonb_agg(jsonb_build_object('provider',provider,'error_code',error_code,'last_sync_at',last_sync_at,'last_received_at',last_received_at)) from public.tracking_integrations where workspace_id=w),'[]'),'deliveries',coalesce((select jsonb_agg(to_jsonb(r)) from(select * from public.tracking_deliveries where workspace_id=w order by next_attempt_at desc limit 25)r),'[]'),'total',n,'page',page);
 elsif action='settings' then
  return jsonb_build_object('workspace',(select to_jsonb(x) from public.tracking_workspaces x where id=w),'members',coalesce((select jsonb_agg(to_jsonb(x)) from public.tracking_members x where workspace_id=w),'[]'),'preferences',coalesce((select to_jsonb(x) from public.tracking_notification_preferences x where workspace_id=w and user_id=(select auth.uid())),'{}'),'environment','test','backend','Supabase local isolado; credenciais externas de teste');
 elsif action='notifications' then
  return coalesce((select jsonb_agg(to_jsonb(r) order by r.created_at desc,r.id desc) from(
   select d.id,d.order_id,d.integration_id,d.category,d.state,p.hide_amount,
    coalesce((d.order_snapshot->>'gross_minor')::bigint,o.gross_minor) gross_minor,
    coalesce((d.order_snapshot->>'refund_minor')::bigint,o.refund_minor) refund_minor,
    coalesce(d.order_snapshot->>'currency',o.currency) currency,
    coalesce((d.order_snapshot->>'amount_scale')::integer,o.amount_scale) amount_scale,
    coalesce(d.order_snapshot->>'status',o.status) order_status,
    d.created_at,d.delivered_at,d.next_attempt_at,ig.provider integration_provider,ig.name integration_name,
    coalesce(d.order_snapshot->>'integration_name',case when o.id is not null and exists(select 1 from public.tracking_integrations other where other.workspace_id=d.workspace_id and private.tracking_is_checkout_provider(other.provider) and other.id is distinct from ig.id) then ig.name end) order_integration_name,
    ig.error_code integration_error_code,d.order_snapshot->>'error_code' incident_error_code,(d.category='failure' and ig.error_code is null and ig.last_sync_at>=d.created_at) failure_resolved
   from public.tracking_deliveries d
   left join public.tracking_orders o on o.id=d.order_id left join public.tracking_integrations ig on ig.workspace_id=d.workspace_id and
      (ig.id=d.integration_id or (d.integration_id is null and ig.provider=o.provider and ig.account_id=o.account_id))
   left join public.tracking_notification_preferences p on p.workspace_id=d.workspace_id and p.user_id=d.user_id
   where d.workspace_id=w and d.user_id=auth.uid() and d.channel='in_app' and (d.category<>'failure' or not exists(select 1 from public.tracking_deliveries newer where newer.workspace_id=d.workspace_id and newer.integration_id=d.integration_id and newer.user_id=d.user_id and newer.channel=d.channel and newer.category='failure' and (newer.created_at,newer.id)>(d.created_at,d.id)))
   order by d.created_at desc,d.id desc limit 50
  )r),'[]');
 end if;
 raise exception 'Unknown report';
end $function$;

CREATE OR REPLACE FUNCTION public.tracking_admin_report(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare action text:=coalesce(p->>'action','operations');f date:=coalesce((p->>'from')::date,current_date-6);t date:=coalesce((p->>'to')::date,current_date);cur text:=coalesce(p->>'currency','BRL');page integer:=greatest(1,coalesce((p->>'page')::integer,1));client uuid:=nullif(p->>'admin_client','')::uuid;demo boolean:=false;sort text:=coalesce(p->>'admin_sort','newest');out jsonb;rows jsonb;total bigint;w uuid;
begin
 if not private.tracking_is_observer() then raise exception 'Acompanhamento indisponível';end if;
 if f>t or t-f>3660 or cur not in('BRL','USD','EUR','JPY','KWD') then raise exception 'Período ou moeda inválidos';end if;
 if action='catalog' then return jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(c)||jsonb_build_object('role','viewer','can_view_buyers',true) order by c.client_name,c.name,c.id) from private.tracking_observer_catalog() c),'[]'));end if;
 if action='order' then
  w:=(p->>'workspace_id')::uuid;if w not in(select private.tracking_observer_workspaces()) then raise exception 'Operação indisponível';end if;
  return public.tracking_report(w,p||jsonb_build_object('action','order'));
 end if;
 if action='operations' then
  with scope as materialized(select * from private.tracking_observer_catalog() c where c.simulation_only=demo and(client is null or c.owner_id=client) and(coalesce(p->>'search','')='' or c.client_name ilike '%'||left(p->>'search',120)||'%' or c.name ilike '%'||left(p->>'search',120)||'%')),
  metrics as materialized(select c.*,public.tracking_report(c.id,p||jsonb_build_object('action','summary'))-'daily' s,
   (select count(*) from public.tracking_integrations i where i.workspace_id=c.id and i.connected and i.provider in('meta','google')) ad_accounts,
   coalesce((select jsonb_agg(distinct i.provider) from public.tracking_integrations i where i.workspace_id=c.id and i.connected),'[]') platforms,
   (select count(*) from public.tracking_orders o where o.workspace_id=c.id and o.currency=cur and o.approved_at>=(f::timestamp at time zone c.timezone) and o.approved_at<((t+1)::timestamp at time zone c.timezone)) approved_orders
   from scope c), decorated as(select m.*,case when (s->>'estimated_minor')::numeric is not null and (s->>'gross_minor')::numeric-(s->>'refund_minor')::numeric-(s->>'estimated_minor')::numeric>0 then round(100*(s->>'estimated_minor')::numeric/((s->>'gross_minor')::numeric-(s->>'refund_minor')::numeric-(s->>'estimated_minor')::numeric),2) end roi,case when(s->>'spend_minor')::numeric>0 then round((s->>'attributed_minor')::numeric/(s->>'spend_minor')::numeric,2) end roas from metrics m)
  select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(d) order by case when sort='revenue' then(d.s->>'gross_minor')::numeric else(d.s->>'spend_minor')::numeric end desc nulls last,d.client_name,d.id) from decorated d),'[]'),
   'summary',jsonb_build_object('operations',count(*),'clients',count(distinct owner_id),'gross_minor',coalesce(sum((s->>'gross_minor')::bigint),0),'spend_minor',sum((s->>'spend_minor')::bigint),'attributed_minor',coalesce(sum((s->>'attributed_minor')::bigint),0),'approved_orders',coalesce(sum(approved_orders),0),'spend_known',count(*) filter(where s->>'spend_minor' is not null))) into out from decorated;
  return out;
 elsif action='orders' then
  if sort not in('newest','oldest','amount_desc','amount_asc','client') then raise exception 'Ordenação inválida';end if;
  with scope as materialized(select * from private.tracking_observer_catalog() c where c.simulation_only=demo and(client is null or c.owner_id=client)),filtered as materialized(
   select o.id,o.workspace_id,o.external_id,o.provider,o.status,o.currency,o.amount_scale,o.gross_minor,o.payment_method,o.renewal,o.created_at,o.approved_at,a.channel,c.name buyer_name,sc.client_name,sc.name operation_name,i.id integration_id,i.name integration_name,i.connected integration_connected
   from public.tracking_orders o join scope sc on sc.id=o.workspace_id left join public.tracking_attributions a on a.order_id=o.id left join public.tracking_customers c on c.id=o.customer_id left join public.tracking_integrations i on i.workspace_id=o.workspace_id and i.provider=o.provider and i.account_id=o.account_id
   where o.created_at>=(f::timestamp at time zone sc.timezone) and o.created_at<((t+1)::timestamp at time zone sc.timezone) and o.currency=cur and(coalesce(p->>'status','')='' or o.status=p->>'status') and(coalesce(p->>'provider','')='' or o.provider=p->>'provider') and(coalesce(p->>'channel','')='' or a.channel=p->>'channel') and(coalesce(p->>'payment','')='' or o.payment_method=p->>'payment')
   and(coalesce(p->>'search','')='' or o.external_id ilike '%'||left(p->>'search',120)||'%' or c.name ilike '%'||left(p->>'search',120)||'%' or c.email ilike '%'||left(p->>'search',120)||'%' or c.phone ilike '%'||left(p->>'search',120)||'%' or exists(select 1 from public.tracking_order_items it where it.order_id=o.id and it.name ilike '%'||left(p->>'search',120)||'%'))),paged as(
   select * from filtered order by case when sort='client' then lower(client_name) end asc,case when sort='oldest' then created_at end asc,case when sort='amount_asc' then gross_minor end asc,case when sort='amount_desc' then gross_minor end desc,created_at desc,id limit 25 offset(page-1)*25)
  select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(r)) from paged r),'[]'),'total',(select count(*) from filtered),'page',page,'size',25) into out;return out;
 elsif action='integrations' then
  with scope as materialized(select * from private.tracking_observer_catalog() c where c.simulation_only=demo and(client is null or c.owner_id=client)),connections as materialized(
   select i.id,i.workspace_id,i.provider,i.account_id,i.name,i.connected,i.last_sync_at,i.last_received_at,i.error_code,sc.client_name,sc.name operation_name,sc.owner_id from public.tracking_integrations i join scope sc on sc.id=i.workspace_id)
  select jsonb_build_object('platforms',coalesce((select jsonb_agg(to_jsonb(a)) from(select provider,count(distinct account_id) filter(where connected) accounts,count(*) filter(where connected) connections,count(distinct owner_id) filter(where connected) clients,count(*) filter(where connected and error_code is not null and error_code<>'sync_requested') attention,max(greatest(last_sync_at,last_received_at)) last_update from connections group by provider)a),'[]'),'rows',coalesce((select jsonb_agg(to_jsonb(i) order by i.client_name,i.provider,i.account_id) from connections i),'[]')) into out;return out;
 end if;
 raise exception 'Relatório administrativo inválido';
end $function$;
