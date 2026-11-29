create or replace function private.tracking_apply_sale_evidence()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  receipt private.tracking_receipts;
  o public.tracking_orders;
  hints jsonb;
  recent_payment boolean;
begin
  select * into strict receipt from private.tracking_receipts where id=new.id;
  select * into strict o from public.tracking_orders where id=new.order_id;
  if new.provider='cartpanda' then
    delete from private.tracking_checkout_signals s where s.integration_id=receipt.integration_id and s.external_id=o.external_id
      returning tracking into hints;
  end if;
  perform private.tracking_assign_order_origin(o.id, coalesce(hints,'{}') || coalesce(receipt.payload->'tracking','{}'));

  -- Keep the in-app record for recent payments and for late payments recovered
  -- by a routine sync. Deliver a push only while the approval is still recent.
  recent_payment := o.approved_at between receipt.received_at-interval '48 hours' and receipt.received_at+interval '5 minutes';
  if new.processing='processed' and new.provider='cartpanda' and new.status='paid' and o.status='paid' and not o.is_test
    and new.event_key like 'reconcile:%' and receipt.payload->>'historical'='true'
    and (recent_payment or receipt.payload->>'reconciliation_live'='true')
    and not exists (select 1 from public.tracking_deliveries d where d.order_id=o.id and d.channel='in_app' and d.category in ('sale','renewal'))
  then
    perform private.tracking_queue_order_notification(o.id,case when o.renewal then 'renewal' else 'sale' end,o.id::text||':approved',recent_payment);
  end if;
  return new;
end $$;
