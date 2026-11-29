create index if not exists tracking_orders_workspace_created
  on public.tracking_orders (workspace_id, created_at desc, id);

create function public.tracking_list_workspace_orders(w uuid, p jsonb)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  page_size constant integer := 36;
  requested_page integer := greatest(1, least(1000000, coalesce((p->>'page')::integer, 1)));
  oldest_first boolean := coalesce(p->>'sort' = 'oldest', false);
  needle text := nullif(lower(btrim(left(p->>'search', 200))), '');
  result jsonb;
begin
  if not private.tracking_access(w) then raise exception 'Forbidden'; end if;

  with matching as materialized (
    select o.id, o.created_at, a.channel, a.evidence, c.name buyer_name, c.email buyer_email
    from public.tracking_orders o
    left join public.tracking_attributions a on a.workspace_id = o.workspace_id and a.order_id = o.id
    left join public.tracking_customers c on c.workspace_id = o.workspace_id and c.id = o.customer_id
    where o.workspace_id = w
      and (coalesce(p->>'status','') = '' or o.status = p->>'status')
      and (coalesce(p->>'provider','') = '' or o.provider = p->>'provider')
      and (coalesce(p->>'channel','') = '' or coalesce(a.channel, 'unattributed') = p->>'channel')
      and (coalesce(p->>'payment','') = '' or o.payment_method = p->>'payment')
      and (needle is null or strpos(lower(o.external_id), needle) > 0
        or strpos(lower(c.name), needle) > 0 or strpos(lower(c.email), needle) > 0 or strpos(lower(c.phone), needle) > 0
        or exists (select 1 from public.tracking_order_items it
          where it.workspace_id = w and it.order_id = o.id and strpos(lower(it.name), needle) > 0))
  ), pagination as (
    select count(*) total, least(requested_page, greatest(1, ceil(count(*)::numeric / page_size)::integer)) page
    from matching
  ), page_rows as (
    select to_jsonb(o) || jsonb_build_object('channel',coalesce(m.channel,'unattributed'), 'evidence',m.evidence,
      'buyer_name',m.buyer_name, 'buyer_email',m.buyer_email) as row,
      case when oldest_first then m.created_at end as asc_date,
      case when not oldest_first then m.created_at end as desc_date, m.id
    from matching m join public.tracking_orders o on o.workspace_id = w and o.id = m.id
    order by asc_date asc, desc_date desc, m.id
    limit page_size offset ((select page from pagination) - 1) * page_size
  )
  select jsonb_build_object('rows', (select coalesce(jsonb_agg(row order by asc_date asc, desc_date desc, id), '[]'::jsonb) from page_rows),
    'total', total, 'page', page, 'size', page_size) into result from pagination;

  return result;
end $$;

revoke all on function public.tracking_list_workspace_orders(uuid,jsonb) from public,anon;
grant execute on function public.tracking_list_workspace_orders(uuid,jsonb) to authenticated;
