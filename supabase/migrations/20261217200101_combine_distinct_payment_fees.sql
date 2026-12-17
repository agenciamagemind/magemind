create or replace function private.tracking_scheduled_fee(o public.tracking_orders, approval_day date)
returns bigint
language sql stable set search_path = ''
as $$
  -- Select the most specific applicable price per fee, then add distinct fees.
  with applicable as (
    select distinct on (lower(btrim(r.name))) picked.price
    from public.tracking_cost_rules r
    cross join lateral (
      select case
        when upper(o.payment_method) = 'PIX' then 'pix'
        when upper(o.payment_method) in ('CREDIT_CARD','CREDIT','CARD','CC','CREDITCARD','CREDIT_CARD_RECURRENT') then 'card'
      end as method
    ) m
    left join lateral (
      select tier->m.method as price
      from jsonb_array_elements(coalesce(r.fee_schedule->'tiers','[]')) tier
      where tier ? m.method and o.gross_minor between (tier->>'min_minor')::bigint and (tier->>'max_minor')::bigint
      limit 1
    ) tier on true
    cross join lateral (
      select coalesce(
        case when m.method = 'card' then r.fee_schedule->'installments'->(o.installments::text) end,
        tier.price, r.fee_schedule->m.method
      ) as price
    ) picked
    where r.workspace_id = o.workspace_id and r.currency = o.currency and r.calculation = 'fee_schedule'
      and (r.provider is null or r.provider = o.provider)
      and (r.integration_id is null or exists (
        select 1 from public.tracking_integrations i
        where i.workspace_id = o.workspace_id and i.id = r.integration_id and i.provider = o.provider and i.account_id = o.account_id
      ))
      and r.valid_from <= approval_day and (r.valid_to is null or r.valid_to >= approval_day)
      and r.effective_from <= o.approved_at and (r.effective_until is null or o.approved_at < r.effective_until)
      and (o.recipient_minor is null or o.money_components->>'manual_fees' = 'true')
      and o.gateway_fee_minor is null
      and picked.price is not null
    order by lower(btrim(r.name)), (r.integration_id is not null) desc, (r.provider is not null) desc,
      r.effective_from desc, r.created_at desc, r.id
  )
  select least(o.gross_minor, sum(
    (price->>'amount_minor')::numeric + round(o.gross_minor::numeric * (price->>'rate_bps')::integer / 10000)
  ))::bigint
  from applicable
  having count(*) > 0
$$;
