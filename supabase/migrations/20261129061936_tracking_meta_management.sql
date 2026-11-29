create table private.tracking_meta_changes (
  integration_id uuid not null references public.tracking_integrations(id) on delete cascade,
  request_id uuid not null,
  generation uuid not null,
  actor_id uuid not null,
  action text not null check (action in ('meta_create','meta_duplicate')),
  input_hash text not null,
  state text not null default 'running' check (state in ('running','pending','done','failed','uncertain')),
  result jsonb,
  message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (integration_id, request_id)
);
alter table private.tracking_meta_changes enable row level security;

create function public.tracking_begin_meta_change(i uuid,g uuid,r uuid,u uuid,a text,h text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare change private.tracking_meta_changes;
begin
  if (select auth.role())<>'service_role' then raise exception 'Internal service only'; end if;
  if not exists (select 1 from public.tracking_integrations connection
    join public.tracking_ad_accounts account using(workspace_id,provider,account_id)
    join public.tracking_members member on member.workspace_id=connection.workspace_id and member.user_id=u
    where connection.id=i and connection.connection_generation=g and connection.provider='meta'
      and connection.mode<>'simulated' and connection.connected and connection.management_access is not false
      and account.selected and member.role in ('owner','admin')) then raise exception 'Forbidden'; end if;
  insert into private.tracking_meta_changes(integration_id,request_id,generation,actor_id,action,input_hash)
    values(i,r,g,u,a,h) on conflict do nothing returning * into change;
  if found then return jsonb_build_object('fresh',true); end if;
  select * into strict change from private.tracking_meta_changes where integration_id=i and request_id=r;
  if change.generation<>g or change.actor_id<>u or change.input_hash<>h or change.action<>a then
    raise exception 'Request identity conflict';
  end if;
  return jsonb_build_object('fresh',false,'state',case when change.state='running' and change.updated_at<now()-interval '2 minutes'
    then 'uncertain' else change.state end,'result',change.result-'provider_request'-'copy_plan','message',change.message);
end $$;

create function public.tracking_finish_meta_change(i uuid,g uuid,r uuid,s text,p jsonb,m text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare integration public.tracking_integrations; change private.tracking_meta_changes;
begin
  if (select auth.role())<>'service_role' then raise exception 'Internal service only'; end if;
  select * into integration from public.tracking_integrations where id=i and provider='meta' and connection_generation=g and connected for update;
  if not found then return false; end if;
  update private.tracking_meta_changes set state=s,result=p,message=left(m,350),updated_at=clock_timestamp()
    where integration_id=i and generation=g and request_id=r and state in ('running','pending')
    returning * into change;
  if not found then return false; end if;
  if s='done' or (s='pending' and p ? 'copy_plan') then
    if coalesce(p->>'id','') !~ '^[0-9]{1,40}$' or p->>'level' not in ('campaign','group','ad') then raise exception 'Invalid Meta object'; end if;
    insert into public.tracking_ad_entities(workspace_id,provider,account_id,entity_id,level,parent_id,name,status,provider_status,status_updated_at)
      values(integration.workspace_id,'meta',integration.account_id,p->>'id',p->>'level',p->>'parent',left(p->>'name',250),'PAUSED','PAUSED',clock_timestamp())
      on conflict do nothing;
  end if;
  if s='done' then
    insert into public.tracking_audit(workspace_id,actor_id,action,entity_id,details)
      values(integration.workspace_id,change.actor_id,case change.action when 'meta_create' then 'ad.create' else 'ad.duplicate' end,p->>'id',
        jsonb_build_object('provider','meta','account_id',integration.account_id,'level',p->>'level','request_id',r));
    update public.tracking_integrations set error_code='sync_requested',retry_after_at=null
      where id=i and error_code is null;
  end if;
  return true;
end $$;

create function public.tracking_meta_pending(i uuid,g uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(pending)),'[]') from (
    select request_id,result,created_at,updated_at from private.tracking_meta_changes
    where (select auth.role())='service_role' and integration_id=i and generation=g and state='pending'
    order by updated_at limit 6
  ) pending;
$$;

create function public.tracking_claim_meta_copy(i uuid,g uuid,r uuid,x timestamptz)
returns boolean language sql security definer set search_path = '' as $$
  with claimed as (
    update private.tracking_meta_changes change set state='running',updated_at=clock_timestamp()
    from public.tracking_integrations connection
    join public.tracking_ad_accounts account using(workspace_id,provider,account_id)
    where (select auth.role())='service_role' and change.integration_id=i and change.generation=g and change.request_id=r
      and change.state='pending' and change.updated_at=x and change.result ? 'copy_plan' and connection.id=i
      and connection.connection_generation=g and connection.provider='meta' and connection.connected
      and connection.management_access is not false and account.selected
      and exists(select 1 from public.tracking_members m where m.workspace_id=connection.workspace_id
        and m.user_id=change.actor_id and m.role in ('owner','admin'))
    returning true
  )
  select exists(select 1 from claimed);
$$;

create function public.tracking_meta_recent(w uuid,u uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(history)),'[]') from (
    select o.request_id,i.account_id,o.action,case when o.state='running' and o.updated_at<now()-interval '2 minutes' then 'uncertain' else o.state end state,
      o.result-'provider_request'-'copy_plan' as result,o.message,o.created_at
    from private.tracking_meta_changes o
    join public.tracking_integrations i on i.id=o.integration_id and i.connection_generation=o.generation
    where (select auth.role())='service_role' and i.workspace_id=w and i.connected and o.actor_id=u and o.created_at>now()-interval '3 days'
    order by o.created_at desc limit 25
  ) history;
$$;

revoke all on function public.tracking_begin_meta_change(uuid,uuid,uuid,uuid,text,text),
  public.tracking_finish_meta_change(uuid,uuid,uuid,text,jsonb,text),
  public.tracking_meta_pending(uuid,uuid),public.tracking_meta_recent(uuid,uuid),public.tracking_claim_meta_copy(uuid,uuid,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.tracking_begin_meta_change(uuid,uuid,uuid,uuid,text,text),
  public.tracking_finish_meta_change(uuid,uuid,uuid,text,jsonb,text),
  public.tracking_meta_pending(uuid,uuid),public.tracking_meta_recent(uuid,uuid),public.tracking_claim_meta_copy(uuid,uuid,uuid,timestamptz) to service_role;
