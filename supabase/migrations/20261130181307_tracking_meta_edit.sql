alter table private.tracking_meta_changes
  drop constraint tracking_meta_changes_action_check,
  add constraint tracking_meta_changes_action_check check (action in ('meta_create','meta_duplicate','meta_edit'));

create or replace function public.tracking_finish_meta_change(i uuid,g uuid,r uuid,s text,p jsonb,m text)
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
    if change.action='meta_edit' then
      update public.tracking_ad_entities set name=left(p->>'name',250)
        where workspace_id=integration.workspace_id and provider='meta' and account_id=integration.account_id
          and entity_id=p->>'id' and level=p->>'level' and name is distinct from left(p->>'name',250);
    else
      insert into public.tracking_ad_entities(workspace_id,provider,account_id,entity_id,level,parent_id,name,status,provider_status,status_updated_at)
        values(integration.workspace_id,'meta',integration.account_id,p->>'id',p->>'level',p->>'parent',left(p->>'name',250),'PAUSED','PAUSED',clock_timestamp())
        on conflict do nothing;
    end if;
  end if;
  if s='done' then
    insert into public.tracking_audit(workspace_id,actor_id,action,entity_id,details)
      values(integration.workspace_id,change.actor_id,case change.action when 'meta_create' then 'ad.create' when 'meta_edit' then 'ad.edit' else 'ad.duplicate' end,p->>'id',
        jsonb_build_object('provider','meta','account_id',integration.account_id,'level',p->>'level','request_id',r));
    update public.tracking_integrations set error_code='sync_requested',retry_after_at=null
      where id=i and error_code is null;
  end if;
  return true;
end $$;
