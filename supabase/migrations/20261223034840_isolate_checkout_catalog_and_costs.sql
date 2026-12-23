-- Product IDs are local to a store. Product costs can be scoped to that
-- integration, while existing operation-wide and provider-wide rules stay valid.
alter table public.tracking_cost_rules drop constraint tracking_cost_mode_check;
alter table public.tracking_cost_rules add constraint tracking_cost_mode_check check(
  case when calculation='fee_schedule' then category='fee' and product_id is null and amount_minor is null and rate_bps is null
    and fee_schedule is not null and jsonb_typeof(fee_schedule)='object'
  else fee_schedule is null and (integration_id is null or category='product') and (amount_minor is not null or rate_bps is not null)
    and (
      calculation='legacy'
      or (calculation='fixed_per_item' and category='product' and amount_minor is not null and rate_bps is null)
      or (calculation='percentage' and category in ('tax','fee','expense') and rate_bps is not null and amount_minor is null)
      or (calculation='fixed_per_sale' and category in ('fee','expense') and amount_minor is not null and rate_bps is null)
      or (calculation='fixed_once' and category='expense' and amount_minor is not null and rate_bps is null)
    )
  end
);

create or replace function public.tracking_catalog(w uuid,q text default '',p integer default 1)
returns jsonb language sql stable set search_path='' as $$
  with operation as (
    select currency from public.tracking_workspaces where id=w and private.tracking_access(w)
  ),
  sources as (
    select i.id,i.account_id,i.name,i.provider,i.connected,s.synced_at,s.currency,
      coalesce(s.credential_ready,false) authorized,
      coalesce(s.allow_edit,false) and coalesce(s.credential_ready,false) and i.connected allow_edit,s.products
    from public.tracking_integrations i left join public.tracking_catalog_snapshots s
      on s.workspace_id=i.workspace_id and s.integration_id=i.id
    where i.workspace_id=w and i.provider='cartpanda' and (i.connected or s.integration_id is not null)
      and exists(select 1 from operation)
  ),
  observed as (
    select distinct on(o.provider,o.account_id,it.product_id,o.currency)
      o.provider,o.account_id,it.product_id,o.currency,it.name,i.name store,i.id integration_id,i.connected
    from public.tracking_orders o
    join public.tracking_order_items it on it.workspace_id=o.workspace_id and it.order_id=o.id
    left join public.tracking_integrations i on i.workspace_id=o.workspace_id and i.provider=o.provider and i.account_id=o.account_id
    where o.workspace_id=w and exists(select 1 from operation) and btrim(it.product_id)<>'' and length(it.product_id)<=200
    order by o.provider,o.account_id,it.product_id,o.currency,o.created_at desc,o.id desc,it.line
  ),
  imported as (
    select x.product_id,x.name,x.image_url,x.price_minor,x.compare_minor,x.sku,x.has_variants,x.version,
      s.provider,s.name store,s.currency,s.id integration_id,s.account_id,s.connected,
      s.allow_edit and x.version is not null editable
    from sources s cross join lateral jsonb_to_recordset(s.products) x(
      product_id text,name text,image_url text,price_minor bigint,compare_minor bigint,
      sku text,has_variants boolean,version text
    )
  ),
  catalog as (
    select * from imported
    union all
    select h.product_id,h.name,null,null,null,null,false,null,h.provider,h.store,h.currency,h.integration_id,h.account_id,h.connected,false
    from observed h where not exists(select 1 from imported s where s.provider=h.provider and s.account_id=h.account_id
      and s.product_id=h.product_id and s.currency=h.currency)
  ),
  matches as (
    select * from catalog where strpos(lower(concat_ws(' ',name,sku,product_id,store)),lower(left(coalesce(q,''),120)))>0
      or btrim(coalesce(q,''))=''
  ),
  page as (
    select * from matches order by lower(name),provider,product_id,currency,account_id
    limit 24 offset (greatest(1,least(coalesce(p,1),1000000))-1)*24
  )
  select jsonb_build_object(
    'rows',coalesce((select jsonb_agg(to_jsonb(c)||jsonb_build_object('cost_minor',r.amount_minor,'cost_rule_id',r.id)
      order by lower(c.name),c.provider,c.product_id,c.currency,c.account_id)
      from page c left join lateral (
        select id,amount_minor from public.tracking_cost_rules cr where cr.workspace_id=w and cr.category='product'
          and cr.archived_at is null and cr.effective_until is null and cr.product_id=c.product_id and cr.currency=c.currency
          and (cr.provider=c.provider or cr.provider is null) and (cr.integration_id is null or cr.integration_id=c.integration_id)
        order by (cr.integration_id is not null) desc,(cr.provider is not null) desc,cr.effective_from desc,cr.created_at desc limit 1
      )r on true),'[]'::jsonb),
    'total',(select count(*) from matches),
    'sources',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'synced_at',synced_at,'authorized',authorized,'allow_edit',allow_edit)
      order by lower(name),id) from sources where connected),'[]'::jsonb)
  );
$$;

create or replace function public.tracking_cost_products(w uuid)
returns jsonb language plpgsql set search_path='' as $$
begin
  if not private.tracking_access(w) then raise exception 'Forbidden'; end if;
  return coalesce((select jsonb_agg(to_jsonb(r)) from(
    select o.provider,it.product_id,max(it.name) name,o.currency,i.id integration_id,i.name store
    from public.tracking_order_items it join public.tracking_orders o on o.id=it.order_id
    left join public.tracking_integrations i on i.workspace_id=o.workspace_id and i.provider=o.provider and i.account_id=o.account_id
    where it.workspace_id=w
    group by o.provider,o.account_id,it.product_id,o.currency,i.id,i.name
    order by max(it.name),o.provider,o.account_id,it.product_id limit 500
  )r),'[]');
end $$;

CREATE OR REPLACE FUNCTION public.tracking_save_cost(w uuid, p jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v uuid; mode text := coalesce(p->>'calculation','legacy'); cat text := p->>'category';
  label text := trim(p->>'name'); amount bigint := (p->>'amount_minor')::bigint;
  rate integer := (p->>'rate_bps')::integer; cur text := p->>'currency';
  product text := nullif(p->>'product_id',''); prov text := nullif(p->>'provider',''); tz text; integration_label text;
  schedule jsonb := nullif(p->'fee_schedule','null');
  integration uuid := (nullif(p->>'integration_id',''))::uuid;
begin
  if not private.tracking_access(w,'write') then raise exception 'Forbidden'; end if;
  perform pg_advisory_xact_lock(hashtextextended(w::text || ':costs',0));
  if integration is not null then
    select i.name, i.provider into integration_label, prov from public.tracking_integrations i
      where i.workspace_id=w and i.id=integration and private.tracking_is_checkout_provider(i.provider) and length(i.name) between 1 and 120;
    if not found then raise exception 'Integração indisponível nesta operação.'; end if;
    if mode='fee_schedule' and cat='fee' then label:=integration_label; end if;
  end if;
  if label is null or length(label) not between 1 and 120 or cur is null
    or cur not in ('BRL','USD','EUR','JPY','KWD')
    or cat is null or cat not in ('product','tax','fee','expense')
    or amount < 0 or amount > 9007199254740991 or rate < 0 or rate > 10000 or length(product) > 200
    or prov not in ('custom','kiwify','hotmart','cartpanda','perfectpay','kirvano','appmax','yampi','cakto') then
    raise exception 'Dados de custo inválidos';
  end if;
  if mode = 'fee_schedule' then
    if cat <> 'fee' or product is not null or rate is not null or amount is not null then
      raise exception 'Selecione uma taxa de pagamento válida.';
    end if;
    perform private.tracking_validate_fee(schedule);
    if exists (select 1 from public.tracking_cost_rules r
      where r.workspace_id = w and r.archived_at is null and r.currency = cur and r.calculation = 'fee_schedule'
        and r.provider is not distinct from prov and r.integration_id is not distinct from integration
        and (integration is not null or lower(trim(r.name)) = lower(label))) then
      if integration is not null then
        raise exception 'Já existe uma taxa vinculada a esta integração. Edite a taxa existente.';
      end if;
      raise exception 'Já existe uma taxa com esse nome para este checkout. Use outro nome ou edite a taxa existente.';
    end if;
  else
    if (integration is not null and cat<>'product') or schedule is not null then raise exception 'Configuração de custo inválida.'; end if;
    if mode <> 'legacy' then
      if not (
        (cat = 'product' and mode = 'fixed_per_item' and amount is not null and rate is null)
        or (cat in ('tax','fee','expense') and mode = 'percentage' and rate is not null and amount is null)
        or (cat in ('fee','expense') and mode = 'fixed_per_sale' and amount is not null and rate is null)
        or (cat = 'expense' and mode = 'fixed_once' and amount is not null and rate is null)
      ) then raise exception 'Selecione apenas valor fixo ou percentual compatível com o tipo'; end if;
      if exists (select 1 from public.tracking_cost_rules r
        where r.workspace_id = w and r.archived_at is null and r.currency = cur and r.category = cat
          and r.calculation <> 'fee_schedule'
          and r.integration_id is not distinct from integration
          and (r.name = label or (cat = 'product' and r.product_id is not distinct from product and r.provider is not distinct from prov))) then
        raise exception 'Já existe um custo ativo para essa configuração. Edite o custo existente';
      end if;
    end if;
  end if;
  select timezone into tz from public.tracking_workspaces where id = w;
  insert into public.tracking_cost_rules (
    workspace_id, name, product_id, provider, category, calculation, amount_minor, rate_bps, currency,
    valid_from, valid_to, effective_from, fee_schedule, integration_id
  ) values (
    w, label, product, prov, cat, mode, amount, rate, cur,
    case when mode = 'legacy' then (p->>'valid_from')::date else (now() at time zone tz)::date end,
    case when mode = 'legacy' then (p->>'valid_to')::date end,
    case when mode <> 'legacy' then now() end, schedule, integration
  ) returning id into v;
  insert into public.tracking_audit(workspace_id,actor_id,action,entity_id) values(w,auth.uid(),'cost.create',v::text);
  return v;
end $function$;

CREATE OR REPLACE FUNCTION public.tracking_order_costs(w uuid, oid uuid)
 RETURNS bigint
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare o public.tracking_orders; approval_date date; base bigint; extra bigint; scheduled_fee bigint; source_id uuid;
begin
 select * into strict o from public.tracking_orders where workspace_id=w and id=oid;
 select i.id into source_id from public.tracking_integrations i where i.workspace_id=w and i.provider=o.provider and i.account_id=o.account_id;
 select(o.approved_at at time zone timezone)::date into approval_date from public.tracking_workspaces where id=w;
 scheduled_fee := private.tracking_scheduled_fee(o, approval_date);
 select case when bool_or(cr.id is null and not exists(select 1 from public.tracking_cost_rules prior where prior.workspace_id=w and prior.category='product' and prior.currency=o.currency and(prior.provider is null or prior.provider=o.provider) and(prior.integration_id is null or prior.integration_id=source_id) and(prior.product_id is null or prior.product_id=it.product_id) and prior.effective_until<=o.approved_at)) and scheduled_fee is null and not exists(select 1 from public.tracking_cost_rules configured where configured.workspace_id=w and configured.category<>'product' and configured.calculation<>'fee_schedule' and configured.currency=o.currency and(configured.provider is null or configured.provider=o.provider) and configured.valid_from<=approval_date and(configured.effective_from is null or configured.effective_from<=o.approved_at)) then null
 else coalesce(sum(coalesce(cr.amount_minor,0)*it.quantity+(it.amount_minor*coalesce(cr.rate_bps,0)+5000)/10000),0) end into base
 from public.tracking_order_items it left join lateral (
  select r.* from public.tracking_cost_rules r where r.workspace_id=w and r.category='product' and r.currency=o.currency and(r.provider is null or r.provider=o.provider)
  and(r.integration_id is null or r.integration_id=source_id)
  and(r.product_id=it.product_id or r.product_id is null) and r.valid_from<=approval_date and(r.valid_to is null or r.valid_to>=approval_date)
  and(r.effective_from is null or r.effective_from<=o.approved_at) and(r.effective_until is null or o.approved_at<r.effective_until)
  order by(r.product_id is not null) desc,(r.integration_id is not null) desc,(r.provider is not null) desc,r.valid_from desc,r.effective_from desc nulls last,r.created_at desc limit 1
 ) cr on true where it.order_id=oid;
 select coalesce(sum(coalesce(r.amount_minor,0)+(o.gross_minor*coalesce(r.rate_bps,0)+5000)/10000),0) into extra from(
  select distinct on(name,category) * from public.tracking_cost_rules r where r.workspace_id=w and r.currency=o.currency and(r.provider is null or r.provider=o.provider)
  and(r.category in ('tax','fee') or(r.category='expense' and r.calculation in ('percentage','fixed_per_sale')))
  and r.valid_from<=approval_date and(r.valid_to is null or r.valid_to>=approval_date) and(r.effective_from is null or r.effective_from<=o.approved_at) and(r.effective_until is null or o.approved_at<r.effective_until)
  and r.calculation <> 'fee_schedule'
  and (r.category <> 'fee' or (scheduled_fee is null and (o.recipient_minor is null or o.money_components->>'manual_fees'='true') and o.gateway_fee_minor is null))
  order by name,category,r.valid_from desc,r.effective_from desc nulls last,r.created_at desc
 )r;
 return base + extra + coalesce(scheduled_fee, 0);
end $function$;

CREATE OR REPLACE FUNCTION public.tracking_dashboard_order_cost(w uuid, oid uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare o public.tracking_orders; tz text; first_config timestamptz; ref timestamptz; ref_day date; recorded bigint;
 product bigint:=0;tax bigint:=0;fee bigint:=0;extra bigint:=0; total bigint; r record; amount bigint; remaining bigint; scheduled_fee bigint; source_id uuid;
begin
 if not private.tracking_access(w) then raise exception 'Forbidden';end if;
 select * into strict o from public.tracking_orders where workspace_id=w and id=oid;
 select i.id into source_id from public.tracking_integrations i where i.workspace_id=w and i.provider=o.provider and i.account_id=o.account_id;
 select timezone into tz from public.tracking_workspaces where id=w;
 scheduled_fee := private.tracking_scheduled_fee(o, (o.approved_at at time zone tz)::date);
 fee := coalesce(scheduled_fee, 0);
 select case when bool_or(cost_delta_minor is null) then null else coalesce(sum(cost_delta_minor),0) end into recorded from public.tracking_ledger where order_id=oid;
 select min(coalesce(effective_from,valid_from::timestamp at time zone tz)) into first_config from public.tracking_cost_rules where workspace_id=w and currency=o.currency and calculation <> 'fee_schedule';
 if recorded is null and first_config is null and scheduled_fee is null then return jsonb_build_object('total',null,'estimated',false);end if;
 ref:=case when recorded is null then greatest(o.approved_at,first_config) else o.approved_at end;
 ref_day:=(ref at time zone tz)::date;
 select coalesce(sum(coalesce(c.amount_minor,0)*it.quantity+(it.amount_minor*coalesce(c.rate_bps,0)+5000)/10000),0) into product
 from public.tracking_order_items it left join lateral(
  select cr.* from public.tracking_cost_rules cr where cr.workspace_id=w and cr.category='product' and cr.currency=o.currency and(cr.provider is null or cr.provider=o.provider)
  and(cr.integration_id is null or cr.integration_id=source_id)
  and(cr.product_id is null or cr.product_id=it.product_id) and cr.valid_from<=ref_day and(cr.valid_to is null or cr.valid_to>=ref_day)
  and(cr.effective_from is null or cr.effective_from<=ref) and(cr.effective_until is null or ref<cr.effective_until)
  order by(cr.product_id is not null) desc,(cr.integration_id is not null) desc,(cr.provider is not null) desc,cr.valid_from desc,cr.effective_from desc nulls last,cr.created_at desc limit 1
 ) c on true where it.order_id=oid;
 for r in select distinct on(name,category) * from public.tracking_cost_rules c where c.workspace_id=w and c.currency=o.currency and(c.provider is null or c.provider=o.provider)
  and(c.category in('tax','fee') or(c.category='expense' and c.calculation in('percentage','fixed_per_sale')))
  and c.valid_from<=ref_day and(c.valid_to is null or c.valid_to>=ref_day) and(c.effective_from is null or c.effective_from<=ref) and(c.effective_until is null or ref<c.effective_until)
  and c.calculation <> 'fee_schedule'
  and (c.category <> 'fee' or (scheduled_fee is null and (o.recipient_minor is null or o.money_components->>'manual_fees'='true') and o.gateway_fee_minor is null))
  order by name,category,valid_from desc,effective_from desc nulls last,created_at desc
 loop
  amount:=coalesce(r.amount_minor,0)+(o.gross_minor*coalesce(r.rate_bps,0)+5000)/10000;
  if r.category='tax' then tax:=tax+amount;elsif r.category='fee' then fee:=fee+amount;else extra:=extra+amount;end if;
 end loop;
 total:=coalesce(recorded,product+tax+fee+extra);
 if recorded is not null and recorded<>product+tax+fee+extra then
  remaining:=greatest(recorded,0);product:=least(product,remaining);remaining:=remaining-product;
  tax:=least(tax,remaining);remaining:=remaining-tax;fee:=least(fee,remaining);extra:=remaining-fee;
 end if;
 return jsonb_build_object('total',total,'product',product,'tax',tax,'manual_fees',fee,'extra',extra,'estimated',recorded is null,'reference_at',ref);
end $function$;

CREATE OR REPLACE FUNCTION private.strategic_order_cost(w uuid, oid uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare o public.tracking_orders; tz text; first_config timestamptz; ref timestamptz; ref_day date; recorded bigint;
 product bigint:=0;tax bigint:=0;fee bigint:=0;extra bigint:=0; total bigint; r record; amount bigint; remaining bigint; scheduled_fee bigint; source_id uuid;
begin
 select * into strict o from public.tracking_orders where workspace_id=w and id=oid;
 select i.id into source_id from public.tracking_integrations i where i.workspace_id=w and i.provider=o.provider and i.account_id=o.account_id;
 select timezone into tz from public.tracking_workspaces where id=w;
 scheduled_fee := private.tracking_scheduled_fee(o, (o.approved_at at time zone tz)::date);
 fee := coalesce(scheduled_fee, 0);
 select case when bool_or(cost_delta_minor is null) then null else coalesce(sum(cost_delta_minor),0) end into recorded from public.tracking_ledger where order_id=oid;
 select min(coalesce(effective_from,valid_from::timestamp at time zone tz)) into first_config from public.tracking_cost_rules where workspace_id=w and currency=o.currency and calculation <> 'fee_schedule';
 if recorded is null and first_config is null and scheduled_fee is null then return jsonb_build_object('total',null,'estimated',false);end if;
 ref:=case when recorded is null then greatest(o.approved_at,first_config) else o.approved_at end;
 ref_day:=(ref at time zone tz)::date;
 select coalesce(sum(coalesce(c.amount_minor,0)*it.quantity+(it.amount_minor*coalesce(c.rate_bps,0)+5000)/10000),0) into product
 from public.tracking_order_items it left join lateral(
  select cr.* from public.tracking_cost_rules cr where cr.workspace_id=w and cr.category='product' and cr.currency=o.currency and(cr.provider is null or cr.provider=o.provider)
  and(cr.integration_id is null or cr.integration_id=source_id)
  and(cr.product_id is null or cr.product_id=it.product_id) and cr.valid_from<=ref_day and(cr.valid_to is null or cr.valid_to>=ref_day)
  and(cr.effective_from is null or cr.effective_from<=ref) and(cr.effective_until is null or ref<cr.effective_until)
  order by(cr.product_id is not null) desc,(cr.integration_id is not null) desc,(cr.provider is not null) desc,cr.valid_from desc,cr.effective_from desc nulls last,cr.created_at desc limit 1
 ) c on true where it.order_id=oid;
 for r in select distinct on(name,category) * from public.tracking_cost_rules c where c.workspace_id=w and c.currency=o.currency and(c.provider is null or c.provider=o.provider)
  and(c.category in('tax','fee') or(c.category='expense' and c.calculation in('percentage','fixed_per_sale')))
  and c.valid_from<=ref_day and(c.valid_to is null or c.valid_to>=ref_day) and(c.effective_from is null or c.effective_from<=ref) and(c.effective_until is null or ref<c.effective_until)
  and c.calculation <> 'fee_schedule'
  and (c.category <> 'fee' or (scheduled_fee is null and (o.recipient_minor is null or o.money_components->>'manual_fees'='true') and o.gateway_fee_minor is null))
  order by name,category,valid_from desc,effective_from desc nulls last,created_at desc
 loop
  amount:=coalesce(r.amount_minor,0)+(o.gross_minor*coalesce(r.rate_bps,0)+5000)/10000;
  if r.category='tax' then tax:=tax+amount;elsif r.category='fee' then fee:=fee+amount;else extra:=extra+amount;end if;
 end loop;
 total:=coalesce(recorded,product+tax+fee+extra);
 if recorded is not null and recorded<>product+tax+fee+extra then
  remaining:=greatest(recorded,0);product:=least(product,remaining);remaining:=remaining-product;
  tax:=least(tax,remaining);remaining:=remaining-tax;fee:=least(fee,remaining);extra:=remaining-fee;
 end if;
 return jsonb_build_object('total',total,'product',product,'tax',tax,'manual_fees',fee,'extra',extra,'estimated',recorded is null,'reference_at',ref);
end $function$;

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
 select coalesce(jsonb_agg(to_jsonb(r) order by r.amount_minor desc),'[]') into products
 from(select max(it.name) label,sum(it.quantity) count,sum(it.amount_minor) amount_minor,
   case when exists(select 1 from public.tracking_integrations other where other.workspace_id=w and private.tracking_is_checkout_provider(other.provider) and other.id is distinct from i.id) then i.name end store
   from public.tracking_order_items it join public.tracking_orders o on o.id=it.order_id
   left join public.tracking_integrations i on i.workspace_id=o.workspace_id and i.provider=o.provider and i.account_id=o.account_id
   where o.workspace_id=w and o.currency=cur and(o.approved_at at time zone tz)::date between f and t
   group by o.provider,o.account_id,it.product_id,i.id,i.name order by sum(it.amount_minor) desc limit 30)r;
 select coalesce(jsonb_agg(to_jsonb(r) order by r.amount_minor desc),'[]') into sources from(select coalesce(a.channel,'unattributed') label,count(*) count,sum(o.gross_minor) amount_minor from public.tracking_orders o left join public.tracking_attributions a on a.order_id=o.id where o.workspace_id=w and o.currency=cur and(o.approved_at at time zone tz)::date between f and t group by a.channel)r;
 select coalesce(jsonb_agg(to_jsonb(r)),'[]') into approvals from(select coalesce(payment_method,'OTHER') label,count(*) total,count(*) filter(where approved_at is not null) approved from public.tracking_orders where workspace_id=w and currency=cur and(created_at at time zone tz)::date between f and t group by payment_method)r;
 return base||jsonb_build_object('net_minor',net,'profit_minor',profit,'costs_minor',costs,'product_minor',product,'tax_minor',tax,'manual_fees_minor',manual_fees,'native_fees_minor',native_fees,'fees_minor',manual_fees+native_fees,'extra_minor',extra+(base->>'expense_minor')::bigint,'estimated_orders',estimated_count,'unresolved_cost_orders',unresolved,'counts',counts,'refunds_minor',refunds,'chargebacks_minor',chargebacks,'payments',payments,'products',products,'sources',sources,'approval',approvals,
 'roas',case when(base->>'spend_minor')::bigint>0 then round(net::numeric/(base->>'spend_minor')::numeric,4) end,
 'roi',case when net-profit>0 then round(profit::numeric/(net-profit)*100,2) end,
 'margin',case when net>0 then round(profit::numeric/net*100,2) end);
end $function$;
