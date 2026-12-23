-- A legacy Kiwify credential refresh may finish after a store was removed
-- or reauthorized. The old refresh must never overwrite the new connection.
create function public.tracking_refresh_checkout_credential(i uuid,g uuid,r integer,c text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if coalesce(auth.role(),'')<>'service_role' then raise exception 'Internal service only'; end if;
  perform 1 from public.tracking_integrations t where t.id=i and t.connected and t.provider='kiwify'
    and t.connection_generation=g for update;
  if not found then return false; end if;
  update private.tracking_credentials set cipher=c,revision=revision+1
    where integration_id=i and revision=r and revoked_at is null;
  return found;
end $$;
revoke all on function public.tracking_refresh_checkout_credential(uuid,uuid,integer,text) from public,anon,authenticated;
grant execute on function public.tracking_refresh_checkout_credential(uuid,uuid,integer,text) to service_role;
