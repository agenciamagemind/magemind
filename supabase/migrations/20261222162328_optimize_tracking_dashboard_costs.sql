-- Aggregate the existing per-order cost calculation once inside a workspace-scoped
-- server-side context. The caller must still have an active authorized session.
create function private.tracking_dashboard_cost_totals(w uuid,f date,t date,cur text)
returns table(costs bigint,product bigint,tax bigint,manual_fees bigint,extra bigint,estimated_count bigint,unresolved bigint)
language plpgsql stable security definer set search_path='' as $$
declare tz text;
begin
  if not coalesce(private.tracking_access(w),false) or cur is null or cur not in ('BRL','USD','EUR','JPY','KWD')
     or f is null or t is null or f>t or t-f>3660 then
    raise exception 'Forbidden' using errcode='42501';
  end if;
  select timezone into strict tz from public.tracking_workspaces where id=w;
  return query
  with scoped as materialized (
    select public.tracking_dashboard_order_cost(w,o.id) c
    from public.tracking_orders o
    where o.workspace_id=w and o.currency=cur
      and o.approved_at>=f::timestamp at time zone tz
      and o.approved_at<(t+1)::timestamp at time zone tz
  )
  select coalesce(sum((c->>'total')::bigint),0)::bigint,
         coalesce(sum((c->>'product')::bigint),0)::bigint,
         coalesce(sum((c->>'tax')::bigint),0)::bigint,
         coalesce(sum((c->>'manual_fees')::bigint),0)::bigint,
         coalesce(sum((c->>'extra')::bigint),0)::bigint,
         count(*) filter(where (c->>'estimated')::boolean),
         count(*) filter(where c->>'total' is null)
  from scoped;
end $$;

revoke all on function private.tracking_dashboard_cost_totals(uuid,date,date,text) from public,anon,authenticated,service_role;
grant execute on function private.tracking_dashboard_cost_totals(uuid,date,date,text) to authenticated,service_role;

-- Refunds with a zero delta never contribute to either total. Index only the
-- lookup used to identify the actual refund/chargeback's event.
create index if not exists tracking_order_events_refund_lookup
on public.tracking_order_events(workspace_id,order_id,event_key,received_at) include(status);

CREATE OR REPLACE FUNCTION public.tracking_dashboard_report(w uuid, f date, t date, cur text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare base jsonb;tz text;costs bigint;product bigint;tax bigint;manual_fees bigint;extra bigint;native_fees bigint;net bigint;profit bigint;estimated_count int;unresolved int;counts jsonb;payments jsonb;products jsonb;sources jsonb;approvals jsonb;refunds bigint;chargebacks bigint;
begin
 if not private.tracking_access(w) or cur not in('BRL','USD','EUR','JPY','KWD') or f>t or t-f>3660 then raise exception 'Forbidden';end if;
 select timezone into tz from public.tracking_workspaces where id=w;
 base:=public.tracking_report(w,jsonb_build_object('action','summary','from',f,'to',t,'currency',cur));
 select totals.costs,totals.product,totals.tax,totals.manual_fees,totals.extra,totals.estimated_count,totals.unresolved
 into costs,product,tax,manual_fees,extra,estimated_count,unresolved
 from private.tracking_dashboard_cost_totals(w,f,t,cur) totals;
 net:=(base->>'recipient_minor')::bigint;
 if unresolved>0 then costs:=null;end if;
 profit:=net-(base->>'spend_minor')::bigint-costs-(base->>'expense_minor')::bigint;
 select coalesce(sum(gateway_fee_minor),0) into native_fees from public.tracking_orders where workspace_id=w and currency=cur and(approved_at at time zone tz)::date between f and t;
 select jsonb_build_object('approved',count(*) filter(where(approved_at at time zone tz)::date between f and t),
 'pending',count(*) filter(where status='pending' and(created_at at time zone tz)::date between f and t),
 'pending_minor',coalesce(sum(gross_minor) filter(where status='pending' and(created_at at time zone tz)::date between f and t),0),
 'refunded',count(*) filter(where status='refunded' and(last_occurred_at at time zone tz)::date between f and t),
 'chargebacks',count(*) filter(where status='chargeback' and(last_occurred_at at time zone tz)::date between f and t)) into counts
 from public.tracking_orders where workspace_id=w and currency=cur;
 select coalesce(sum(l.refund_delta_minor) filter(where coalesce(e.status,o.status)<>'chargeback'),0),coalesce(sum(l.refund_delta_minor) filter(where coalesce(e.status,o.status)='chargeback'),0) into refunds,chargebacks
 from public.tracking_ledger l join public.tracking_orders o on o.id=l.order_id left join lateral(select status from public.tracking_order_events where workspace_id=l.workspace_id and order_id=o.id and event_key=l.event_key order by received_at limit 1)e on true
 where l.workspace_id=w and l.currency=cur and l.refund_delta_minor<>0
   and l.occurred_at>=f::timestamp at time zone tz and l.occurred_at<(t+1)::timestamp at time zone tz;
 select coalesce(jsonb_agg(to_jsonb(r) order by r.amount_minor desc),'[]') into payments from(select coalesce(payment_method,'OTHER') label,count(*) count,sum(gross_minor) amount_minor from public.tracking_orders where workspace_id=w and currency=cur and(approved_at at time zone tz)::date between f and t group by payment_method)r;
 select coalesce(jsonb_agg(to_jsonb(r) order by r.amount_minor desc),'[]') into products from(select max(it.name) label,sum(it.quantity) count,sum(it.amount_minor) amount_minor from public.tracking_order_items it join public.tracking_orders o on o.id=it.order_id where o.workspace_id=w and o.currency=cur and(o.approved_at at time zone tz)::date between f and t group by o.provider,it.product_id order by sum(it.amount_minor) desc limit 30)r;
 select coalesce(jsonb_agg(to_jsonb(r) order by r.amount_minor desc),'[]') into sources from(select coalesce(a.channel,'unattributed') label,count(*) count,sum(o.gross_minor) amount_minor from public.tracking_orders o left join public.tracking_attributions a on a.order_id=o.id where o.workspace_id=w and o.currency=cur and(o.approved_at at time zone tz)::date between f and t group by a.channel)r;
 select coalesce(jsonb_agg(to_jsonb(r)),'[]') into approvals from(select coalesce(payment_method,'OTHER') label,count(*) total,count(*) filter(where approved_at is not null) approved from public.tracking_orders where workspace_id=w and currency=cur and(created_at at time zone tz)::date between f and t group by payment_method)r;
 return base||jsonb_build_object('net_minor',net,'profit_minor',profit,'costs_minor',costs,'product_minor',product,'tax_minor',tax,'manual_fees_minor',manual_fees,'native_fees_minor',native_fees,'fees_minor',manual_fees+native_fees,'extra_minor',extra+(base->>'expense_minor')::bigint,'estimated_orders',estimated_count,'unresolved_cost_orders',unresolved,'counts',counts,'refunds_minor',refunds,'chargebacks_minor',chargebacks,'payments',payments,'products',products,'sources',sources,'approval',approvals,
 'roas',case when(base->>'spend_minor')::bigint>0 then round(net::numeric/(base->>'spend_minor')::numeric,4) end,
 'roi',case when net-profit>0 then round(profit::numeric/(net-profit)*100,2) end,
 'margin',case when net>0 then round(profit::numeric/net*100,2) end);
end $function$;
