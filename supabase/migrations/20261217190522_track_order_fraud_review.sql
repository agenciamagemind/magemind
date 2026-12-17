create function public.tracking_ingest_cartpanda_snapshot(i uuid, g uuid, e jsonb, h text, historical boolean)
returns uuid
language plpgsql security invoker set search_path = ''
as $$
begin
  -- The gateway response belongs to the connection that initiated the read.
  perform 1 from public.tracking_integrations t
  where t.id = i and t.connection_generation = g and t.provider = 'cartpanda' and t.connected
  for update;
  if not found then return null; end if;

  return public.tracking_ingest(i, e, h, historical);
end;
$$;

revoke execute on function public.tracking_ingest_cartpanda_snapshot(uuid,uuid,jsonb,text,boolean)
from public, anon, authenticated;
grant execute on function public.tracking_ingest_cartpanda_snapshot(uuid,uuid,jsonb,text,boolean)
to service_role;

create or replace function private.tracking_order_payment() returns trigger
language plpgsql set search_path = ''
as $$
declare
  method text := new.money_components->>'payment_method';
  count_text text := new.money_components->>'installments';
begin
  if method ~ '^[A-Z][A-Z0-9_]{0,39}$'
    and (method <> 'OTHER' or new.payment_method is null) then
    new.payment_method := method;
  end if;
  if new.payment_method in ('CREDIT_CARD','CREDIT','CARD','CC','CREDITCARD','CREDIT_CARD_RECURRENT') then
    if count_text ~ '^[0-9]{1,2}$' and count_text::integer between 1 and 60 then
      new.installments := count_text::smallint;
    end if;
  else
    new.installments := null;
  end if;
  -- A later checkout notification may omit the gateway stage while the order
  -- remains pending. Final payment states clear the label.
  if new.status <> 'pending' or new.payment_method is distinct from 'CREDIT_CARD' then
    new.money_components := new.money_components - 'payment_review';
  elsif old.money_components->'payment_review' = 'true'::jsonb then
    new.money_components := coalesce(new.money_components, '{}'::jsonb) || '{"payment_review":true}'::jsonb;
  end if;
  return new;
end;
$$;
