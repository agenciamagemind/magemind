-- Tone is explicit. A good day may celebrate achievements even after a stronger prior day.
alter table private.strategic_notification_templates add column tone text not null default 'caution'
  check(tone in ('celebration','positive','caution'));
update private.strategic_notification_templates set tone='positive' where id=any(array[
  'a05','p14','p15','p17','p18','m23','m26','h36','h37','h38','h39','h42','h43','h45','h47','g58','g59','n01','n02'
]);
update private.strategic_notification_templates set tone='celebration' where id=any(array[
  'a01','a02','a03','a04','s01','s02','s03','s04','s05','s06','s07','s08','s09','s10','s11','s12',
  'p11','p12','p13','p16','m25','g55'
]);
insert into private.strategic_notification_templates(id,topic,required,slots,priority,title,body,tone) values
  ('e01','roas',array['good_roas','positive'],array[1,2,3]::smallint[],91,'ROAS bonito pro story','ROAS de {ROAS}. Tem player que daria tudo por esse número.','celebration'),
  ('e02','roas',array['good_roas','positive'],array[1,2,3]::smallint[],90,'Já tem story pra hoje','ROAS de {ROAS}. Posta o print e marca a Magemind.','celebration'),
  ('e03','margin',array['healthy_margin','positive'],array[1,2,3]::smallint[],92,'Pode mostrar essa margem','Margem de {MARGEM}. Tem muita operação grande querendo esse número.','celebration'),
  ('e04','profit',array['positive'],array[1,2,3]::smallint[],90,'Tá ficando bom nisso','{lucro} de lucro. O mérito é seu, a Magemind só mostra os números.','celebration'),
  ('e05','roas',array['good_roas','positive'],array[1,2,3]::smallint[],90,'Isso aqui merece um story','ROAS de {ROAS}. Hoje você colocou o algoritmo pra trabalhar.','celebration'),
  ('e06','profit',array['positive','healthy_margin'],array[2,3]::smallint[],91,'Resultado de gente grande','{lucro} de lucro. É desse tipo de resultado que dá orgulho postar.','celebration'),
  ('e07','profit',array['positive','good_roas'],array[1,2,3]::smallint[],92,'Pode abrir o dashboard','{lucro} de lucro e ROAS de {ROAS}. Esse print merece ser mostrado.','celebration');

create function private.strategic_operation_state(p numeric,r numeric,m numeric)
returns text language sql immutable set search_path='' as $$
  select case
    when p is null then 'unknown'
    when p>0 and (m>=25 or (m>=15 and (r is null or r>=2)) or (m>=10 and r>=3) or (p>=1000000 and m>0)) then 'healthy'
    when p<=0 or (m<10 and (r is null or r<2)) then 'poor'
    when p>0 and m is not null then 'mixed'
    else 'unknown'
  end;
$$;

create function private.strategic_tone_allowed(state text,tone text,topic text,tight_margin boolean)
returns boolean language sql immutable set search_path='' as $$
  select case state
    when 'healthy' then tone in ('celebration','positive')
    when 'mixed' then tone in ('celebration','positive') or (tone='caution' and topic='margin' and tight_margin)
    when 'poor' then tone='caution'
    else false
  end;
$$;

-- Forecast under the counterfactual that pending Pix is approved, using actual
-- net receipts and variable-cost ratios from paid Pix. Fixed expenses and ad spend stay constant.
create function private.strategic_pix_outcome(metrics jsonb,net_ratio numeric,cost_ratio numeric)
returns jsonb language plpgsql immutable set search_path='' as $$
declare pending_amount numeric:=(metrics->>'pix_pending_minor')::numeric;
  net numeric:=(metrics->>'net')::numeric; profit numeric:=(metrics->>'profit')::numeric;
  spend numeric:=(metrics->>'spend')::numeric; new_net numeric; new_profit numeric; new_margin numeric; new_roas numeric;
begin
  if private.strategic_operation_state(profit,(metrics->>'roas')::numeric,(metrics->>'margin')::numeric)<>'poor'
    or coalesce(pending_amount,0)<=0 or net is null or spend is null or coalesce(net_ratio,0)<=0
    or cost_ratio is null or cost_ratio<0 or cost_ratio>=net_ratio then
    return jsonb_build_object('eligible',false);
  end if;
  new_net:=net+pending_amount*least(net_ratio,1);
  new_profit:=profit+pending_amount*(least(net_ratio,1)-cost_ratio);
  if new_net>0 then new_margin:=round(new_profit/new_net*100,2); end if;
  if spend>0 then new_roas:=round(new_net/spend,2); end if;
  return jsonb_build_object('eligible',coalesce(new_profit>0 and new_margin>=15 and (spend=0 or new_roas>=3),false),
    'estimated_profit',round(new_profit), 'estimated_margin',new_margin,'estimated_roas',new_roas);
end $$;

create function private.strategic_pix_projection(w uuid,cutoff timestamptz,metrics jsonb)
returns jsonb language plpgsql stable set search_path='' as $$
declare sample_count integer; gross numeric; net numeric; costs numeric;
begin
  select count(*),sum(o.gross_minor),sum(o.recipient_minor),sum((c.data->>'total')::numeric)
  into sample_count,gross,net,costs
  from public.tracking_orders o cross join lateral (select private.strategic_order_cost(w,o.id) data) c
  where o.workspace_id=w and o.currency='BRL' and o.payment_method='PIX' and not o.is_test
    and o.status='paid' and o.gross_minor>0 and o.recipient_minor is not null and o.refund_minor=0
    and o.approved_at>=cutoff-interval '14 days' and o.approved_at<cutoff and c.data->>'total' is not null;
  if sample_count<3 or gross is null or gross<=0 then return jsonb_build_object('eligible',false,'sample_count',sample_count); end if;
  return private.strategic_pix_outcome(metrics,net/gross,costs/gross)||jsonb_build_object('sample_count',sample_count);
end $$;
revoke all on function private.strategic_operation_state(numeric,numeric,numeric),private.strategic_tone_allowed(text,text,text,boolean),
  private.strategic_pix_outcome(jsonb,numeric,numeric),private.strategic_pix_projection(uuid,timestamptz,jsonb)
  from public,anon,authenticated,service_role;

create or replace function private.strategic_tracking_metrics(w uuid, cutoff timestamptz)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  d date := (cutoff at time zone 'America/Sao_Paulo')::date;
  start_at timestamptz := d::timestamp at time zone 'America/Sao_Paulo';
  net numeric; gross numeric; costs numeric; expenses numeric; spend numeric;
  profit numeric; roas numeric; margin numeric;
  missing_quote boolean; stale_ad boolean; has_checkout boolean; checkout_fresh boolean;
  ad_providers text[]; approved integer; pix_pending integer; pix_total integer; pix_pending_minor numeric;
  card_refused integer; card_total integer; pix_baseline numeric; card_baseline numeric; attributed integer;
begin
  select case when coalesce(bool_or(o.recipient_minor is null or (o.refund_minor>0 and o.recipient_refund_minor is null)),false)
      then null else coalesce(sum(l.recipient_delta_minor),0) end,
    coalesce(sum(l.gross_delta_minor-l.refund_delta_minor),0)
  into net,gross
  from public.tracking_ledger l join public.tracking_orders o on o.id=l.order_id
  where l.workspace_id=w and l.currency='BRL' and not o.is_test and l.occurred_at>=start_at and l.occurred_at<cutoff;

  select case when count(*) filter(where c->>'total' is null)>0 then null else coalesce(sum((c->>'total')::numeric),0) end,
    count(*) into costs,approved
  from (select private.strategic_order_cost(w,o.id) c from public.tracking_orders o
    where o.workspace_id=w and o.currency='BRL' and not o.is_test and o.approved_at>=start_at and o.approved_at<cutoff) calculated;
  expenses:=public.tracking_period_expenses(w,d,d,'BRL');

  select coalesce(sum(case when s.currency='BRL' then s.spend_minor::numeric / power(10::numeric,s.amount_scale)*100
    else s.spend_minor::numeric / power(10::numeric,s.amount_scale)*r.brl_rate*100 end),0),
    coalesce(bool_or(s.currency<>'BRL' and (r.brl_rate is null or r.checked_at<now()-interval '1 hour') and s.spend_minor>0),false)
  into spend,missing_quote
  from public.tracking_ad_stats_daily s join public.tracking_ad_accounts a using(workspace_id,provider,account_id)
  left join public.tracking_ad_exchange_rates r on r.currency=s.currency
  where s.workspace_id=w and s.date=d and a.selected and s.breakdown='';

  select coalesce(array_agg(distinct a.provider) filter(where i.connected),array[]::text[]),
    coalesce(bool_or(i.connected and (i.last_sync_at is null or i.last_sync_at<now()-interval '2 hours' or i.error_code is not null)),false)
  into ad_providers,stale_ad
  from public.tracking_ad_accounts a join public.tracking_integrations i using(workspace_id,provider,account_id)
  where a.workspace_id=w and a.selected;
  select count(*) into attributed from public.tracking_orders o join public.tracking_attributions a on a.order_id=o.id
  where o.workspace_id=w and not o.is_test and o.approved_at>=start_at and o.approved_at<cutoff and a.channel=any(ad_providers);
  select count(*)>0,coalesce(bool_or(error_code is null and greatest(last_received_at,last_sync_at,created_at)>now()-interval '2 days'),false)
  into has_checkout,checkout_fresh from public.tracking_integrations
  where workspace_id=w and connected and provider not in ('meta','google','tiktok','taboola');

  -- Prefer the state known at the requested time, rather than today's state of a historical order.
  with scoped as (
    select o.payment_method,o.gross_minor,o.currency,coalesce(e.status,case when o.last_occurred_at<cutoff then o.status end) status
    from public.tracking_orders o left join lateral (
      select ev.status from public.tracking_order_events ev
      where ev.order_id=o.id and ev.processing='processed' and ev.occurred_at<cutoff and ev.received_at<cutoff
      order by ev.occurred_at desc,ev.received_at desc limit 1) e on true
    where o.workspace_id=w and not o.is_test and o.created_at>=start_at and o.created_at<cutoff and o.received_at<cutoff
  ) select count(*) filter(where payment_method='PIX' and status='pending'),count(*) filter(where payment_method='PIX' and status is not null),
      count(*) filter(where payment_method='CREDIT_CARD' and status='refused'),count(*) filter(where payment_method='CREDIT_CARD' and status is not null),
      coalesce(sum(gross_minor) filter(where payment_method='PIX' and status='pending' and currency='BRL'),0)
  into pix_pending,pix_total,card_refused,card_total,pix_pending_minor from scoped;

  select count(*) filter(where payment_method='PIX' and status='pending')/7.0,
    count(*) filter(where payment_method='CREDIT_CARD' and status='refused')/7.0
  into pix_baseline,card_baseline from public.tracking_orders
  where workspace_id=w and not is_test and created_at>=start_at-interval '7 days' and created_at<start_at;

  -- A stale/missing advertising connection must never produce a reassuring or accusatory financial claim.
  if missing_quote or (cutoff>now()-interval '30 minutes' and (stale_ad or not checkout_fresh)) then
    net:=null; costs:=null; spend:=null;
  end if;
  profit:=net-costs-expenses-spend;
  if spend>0 and cardinality(ad_providers)>0 then roas:=round(net/spend,2); end if;
  if net>0 then margin:=round(profit/net*100,2); end if;
  return jsonb_build_object('profit',profit,'roas',roas,'margin',margin,'gross',gross,'spend',spend,'net',net,'costs',costs,'pix_pending_minor',pix_pending_minor,
    'approved',approved,'attributed',attributed,'pix_pending',pix_pending,'pix_total',pix_total,'card_refused',card_refused,'card_total',card_total,
    'pix_baseline',pix_baseline,'card_baseline',card_baseline,'providers',to_jsonb(ad_providers),
    'has_checkout',has_checkout,'checkout_fresh',checkout_fresh);
end $$;
revoke all on function private.strategic_tracking_metrics(uuid,timestamptz) from public, anon, authenticated, service_role;

create or replace function private.strategic_notification_for(w uuid,u uuid,scheduled timestamptz,send_notification boolean default false)
returns jsonb language plpgsql set search_path = '' as $$
declare
  local_time timestamp:=scheduled at time zone 'America/Sao_Paulo';
  d date:=local_time::date;
  slot_no smallint:=case local_time::time when time '11:11' then 1 when time '18:18' then 2 when time '23:23' then 3 end;
  m jsonb; operation_state text; pix_projection jsonb; yesterday jsonb; previous_full jsonb; previous_two jsonb; historic jsonb;
  p numeric; r numeric; margin numeric; spend numeric; old_p numeric; old_r numeric; old_margin numeric; old_spend numeric;
  cpa numeric; old_cpa numeric; day_count integer; hist_profit numeric; hist_max numeric; hist_positive integer; hist_days integer; hist30_positive integer; hist30_max numeric;
  flags text[]:=array[]::text[]; selected private.strategic_notification_templates%rowtype; pk record;
  body_text text; title_text text; profit_text text; roas_text text; margin_text text; notification uuid;
  has_hidden_amount boolean; allow_general boolean; allow_pending boolean; allow_refused boolean;
  icon_event text; icon text; icon_bg text; result jsonb; prior private.strategic_notification_history%rowtype;
begin
  if slot_no is null or scheduled>now() then raise exception 'Invalid strategic notification time'; end if;
  if not exists(select 1 from public.tracking_workspaces ws join public.tracking_members mem on mem.workspace_id=ws.id
    join public.profiles prof on prof.id=mem.user_id where ws.id=w and ws.owner_id=u and mem.user_id=u and mem.role='owner'
    and prof.role='client' and prof.active and prof.archived_at is null and prof.tracking_access and coalesce(prof.notification_since,prof.created_at)<=scheduled)
    or not private.tracking_account_enabled(u) then return jsonb_build_object('status','ineligible'); end if;

  if send_notification then
    perform pg_advisory_xact_lock(hashtextextended(u::text||d::text,0));
    select * into prior from private.strategic_notification_history where user_id=u and local_day=d and slot=slot_no;
    if found then return jsonb_build_object('status','already_processed','notification_id',prior.notification_id,'template',prior.template_id); end if;
  end if;
  select coalesce((select general from public.notification_preferences where user_id=u),true),
    coalesce((select hide_amount from public.tracking_notification_preferences where user_id=u and workspace_id=w),false),
    coalesce((select pending from public.tracking_notification_preferences where user_id=u and workspace_id=w),true),
    coalesce((select refusals from public.tracking_notification_preferences where user_id=u and workspace_id=w),true)
  into allow_general,has_hidden_amount,allow_pending,allow_refused;
  if not allow_general then return jsonb_build_object('status','disabled'); end if;
  m:=private.strategic_tracking_metrics(w,scheduled);
  if not coalesce((m->>'has_checkout')::boolean,false) or not coalesce((m->>'checkout_fresh')::boolean,false) then
    return jsonb_build_object('status','no_active_checkout');
  end if;
  p:=(m->>'profit')::numeric; r:=(m->>'roas')::numeric; margin:=(m->>'margin')::numeric; spend:=(m->>'spend')::numeric;
  operation_state:=private.strategic_operation_state(p,r,margin);
  m:=m||jsonb_build_object('operation_state',operation_state);
  if spend>0 and (m->>'attributed')::int>0 then cpa:=spend/(m->>'attributed')::int; end if;

  select metrics into yesterday from private.strategic_notification_history where user_id=u and workspace_id=w and local_day=d-1 and slot=slot_no;
  select metrics into previous_two from private.strategic_notification_history where user_id=u and workspace_id=w and local_day=d-2 and slot=slot_no;
  -- Intraday financial comparisons require the stored same-hour snapshot. At the evening close,
  -- historical daily advertising totals support a baseline even before this scheduler existed.
  if slot_no=3 then
    if yesterday is null then yesterday:=private.strategic_tracking_metrics(w,(d-1+time '23:23') at time zone 'America/Sao_Paulo'); end if;
    if previous_two is null then previous_two:=private.strategic_tracking_metrics(w,(d-2+time '23:23') at time zone 'America/Sao_Paulo'); end if;
    select count(*) filter(where q2.days_back<=7 and q2.profit is not null and (q2.approved>0 or q2.spend>0)),
      coalesce(sum(q2.profit) filter(where q2.days_back<=7),0),max(q2.profit) filter(where q2.days_back<=7 and (q2.approved>0 or q2.spend>0)),
      count(*) filter(where q2.days_back<=7 and q2.profit>0 and (q2.approved>0 or q2.spend>0)),count(*) filter(where q2.days_back<=7 and q2.profit<0),
      count(*) filter(where q2.profit>0),max(q2.profit)
    into hist_days,hist_profit,hist_max,hist_positive,day_count,hist30_positive,hist30_max
    from (select days_back,(j->>'profit')::numeric profit,(j->>'approved')::int approved,(j->>'spend')::numeric spend
      from (select i days_back,coalesce(h.metrics,private.strategic_tracking_metrics(w,(d-i+time '23:23') at time zone 'America/Sao_Paulo')) j
        from generate_series(1,30) i left join private.strategic_notification_history h on h.user_id=u and h.workspace_id=w and h.local_day=d-i and h.slot=3) q) q2;
  end if;
  old_p:=(yesterday->>'profit')::numeric; old_r:=(yesterday->>'roas')::numeric; old_margin:=(yesterday->>'margin')::numeric; old_spend:=(yesterday->>'spend')::numeric;
  if old_spend>0 and (yesterday->>'attributed')::int>0 then old_cpa:=old_spend/(yesterday->>'attributed')::int; end if;

  if p>0 then flags:=array_append(flags,'positive'); end if;
  if p>=1000000 then flags:=array_append(flags,'high_profit'); end if;
  if p<0 then flags:=array_append(flags,'loss'); end if;
  if p>=0 and p<=5000 and (m->>'approved')::int>0 then flags:=array_append(flags,'near_zero'); end if;
  if margin is not null then flags:=array_append(flags,'margin_known'); end if;
  if margin>=0 and margin<10 and (m->>'approved')::int>0 then flags:=array_append(flags,'tight_margin'); end if;
  if margin>=25 and p>0 and (m->>'approved')::int>=2 then flags:=array_append(flags,'healthy_margin'); end if;
  if (m->>'gross')::numeric>=100000 and (m->>'approved')::int>=3 then flags:=array_append(flags,'strong_sales'); end if;
  if jsonb_array_length(m->'providers')>0 then flags:=array_append(flags,'ads'); end if;
  if jsonb_array_length(m->'providers')=1 then flags:=array_append(flags,m->'providers'->>0); end if;
  if r is not null and r<2 and spend>=2500 then flags:=array_append(flags,'bad_roas'); end if;
  if r>=2 and r<3 then flags:=array_append(flags,'ok_roas'); end if;
  if r>=3 and spend>=2500 and (m->>'approved')::int>=2 then flags:=array_append(flags,'good_roas'); end if;
  if r>=5 and spend>=2500 and (m->>'approved')::int>=2 then flags:=array_append(flags,'excellent_roas'); end if;
  if r>=8 and spend>=2500 and (m->>'approved')::int>=2 then flags:=array_append(flags,'exceptional_roas'); end if;
  if (m->>'approved')::int=0 and spend>=2500 then flags:=array_append(flags,'no_sales'); end if;
  if operation_state='poor' and allow_pending and (m->>'pix_pending')::int>=5
    and (m->>'pix_pending')::numeric>=greatest(5,(m->>'pix_total')::numeric*.4,(m->>'pix_baseline')::numeric*1.2) then
    pix_projection:=private.strategic_pix_projection(w,scheduled,m);
    m:=m||jsonb_build_object('pix_projection',pix_projection);
    if coalesce((pix_projection->>'eligible')::boolean,false) then flags:=array_append(flags,'pix_high'); end if;
  end if;
  if allow_refused and (m->>'card_refused')::int>=3 and (m->>'card_refused')::numeric>=greatest(3,(m->>'card_total')::numeric*.2,(m->>'card_baseline')::numeric*1.5) then
    flags:=array_append(flags,'card_high'); end if;
  if old_cpa>0 and cpa>old_cpa*1.3 then flags:=array_append(flags,'high_cpa'); end if;
  if old_spend>0 and spend>old_spend*1.25 and p<0 and p<old_p then flags:=array_append(flags,'scale_loss'); end if;
  if p>=0 and old_p>0 and p<old_p*.8 and old_p-p>=2000 then flags:=array_append(flags,'profit_declining'); end if;
  if p>=0 and old_p>0 and p<old_p*.85 and old_p<(previous_two->>'profit')::numeric*.95 then flags:=array_append(flags,'profit_trend_down'); end if;
  if r is not null and old_r>0 and r<old_r*.8 and r<(previous_two->>'roas')::numeric then flags:=array_append(flags,'roas_declining'); end if;
  if r>=2 and old_r is not null and r>old_r*1.25 and r>=old_r+.5 then flags:=array_append(flags,'roas_improving'); end if;
  if margin is not null and old_margin is not null and margin<old_margin-5 and old_margin<(previous_two->>'margin')::numeric then flags:=array_append(flags,'margin_declining'); end if;
  if margin is not null and old_margin is not null and margin>=old_margin+5 and p>0 then flags:=array_append(flags,'margin_improving'); end if;
  if p>0 and old_p>0 and (previous_two->>'profit')::numeric>0 and abs(p-old_p)<=old_p*.25 then flags:=array_append(flags,'stable'); end if;
  if p>=5000 then
    previous_full:=private.strategic_tracking_metrics(w,(d::timestamp at time zone 'America/Sao_Paulo')-interval '1 second');
    if (previous_full->>'profit')::numeric>0 and p>(previous_full->>'profit')::numeric*1.05 then flags:=array_append(flags,'yesterday_surpassed'); end if;
  end if;
  if p>0 and old_p<0 and (previous_two->>'profit')::numeric<0 then flags:=array_append(flags,'recovered_streak'); end if;
  if slot_no=3 and p>0 and hist_days>=3 and day_count>=3 and old_p<0 then flags:=array_append(flags,'recovered_week'); end if;
  if slot_no=3 and p>0 and hist_days>=4 and p>hist_max then flags:=array_append(flags,'record_week'); end if;
  if slot_no=3 and p>0 and hist_days=7 and hist_profit>0 and p>hist_profit then flags:=array_append(flags,'past_week_surpassed'); end if;
  if slot_no=3 and p<0 and hist30_positive>=4 and hist30_max>=100000 then flags:=array_append(flags,'formerly_profitable'); end if;
  if slot_no=3 and p>0 and hist30_positive>=7 and p>hist30_max then flags:=array_append(flags,'record_month'); end if;

  -- Measure variety per recipient and day, then select the most specific eligible copy.
  -- Avoid repeating a title or topic when a meaningful alternative exists.
  select t.* into selected from private.strategic_notification_templates t
  where t.required<@flags and slot_no=any(t.slots)
    and private.strategic_tone_allowed(operation_state,t.tone,t.topic,'tight_margin'=any(flags))
    and (not has_hidden_amount or (t.topic='payments' and t.body not like '%{%'))
    and (t.body not like '%{lucro}%' or p is not null)
    and (t.body not like '%{ROAS}%' or r is not null)
    and (t.body not like '%{MARGEM}%' or margin is not null)
    and not exists(select 1 from private.strategic_notification_history h where h.user_id=u and h.local_day=d and h.template_id=t.id)
    and (select count(*) from private.strategic_notification_history h where h.user_id=u and h.local_day=d and h.topic=t.topic)<2
  order by case when operation_state='mixed' and t.tone='caution' then 1 else 0 end,
    (select count(*) from private.strategic_notification_history h where h.user_id=u and h.local_day=d and h.topic=t.topic),
    case when operation_state in ('healthy','mixed') and t.tone='celebration' then 0 else 1 end,
    case when exists(select 1 from private.strategic_notification_history h join private.strategic_notification_templates prev on prev.id=h.template_id
      where h.user_id=u and h.local_day>=d-3 and prev.title=t.title) then 1 else 0 end,
    t.priority desc, md5(u::text||d::text||slot_no::text||t.id)
  limit 1;
  if selected.id is null then
    if send_notification then insert into private.strategic_notification_history(user_id,workspace_id,local_day,slot,scheduled_at,metrics) values(u,w,d,slot_no,scheduled,m); end if;
    return jsonb_build_object('status','no_relevant_message','flags',flags,'metrics',m);
  end if;

  profit_text:=(case when p<0 and selected.body not like '%de prejuízo%' and selected.body not like '%no vermelho%' then '-' else '' end)
    ||'R$ '||translate(to_char(abs(p)/100,'FM999,999,999,990.00'),',.','.,');
  roas_text:=replace(to_char(r,'FM999990.00'),'.',',');
  margin_text:=replace(to_char(margin,'FM999990.00'),'.',',')||'%';
  title_text:=selected.title;
  body_text:=replace(replace(replace(selected.body,'{lucro}',coalesce(profit_text,'')),'{ROAS}',coalesce(roas_text,'')),'{MARGEM}',coalesce(margin_text,''));
  icon_event:=case selected.topic when 'profit' then case when p<0 then 'strategic_loss' else 'strategic_profit' end
    when 'roas' then 'strategic_roas' when 'margin' then 'strategic_margin' else 'strategic_payments' end;
  icon:=case selected.topic when 'payments' then '◷' else '💰' end;
  icon_bg:=case when selected.topic='payments' then 'var(--amberbg)' when p<0 then 'var(--rosebg)' else 'var(--emeraldbg)' end;
  if send_notification then
    insert into public.notifications(to_user_id,icon,icon_bg,title,body,event_type,dedupe_key,created_at,read)
    values(u,icon,icon_bg,title_text,body_text,icon_event,'strategic:'||w::text||':'||d::text||':'||slot_no::text,scheduled,false)
    returning id into notification;
    insert into private.strategic_notification_history(user_id,workspace_id,local_day,slot,scheduled_at,metrics,template_id,topic,notification_id)
    values(u,w,d,slot_no,scheduled,m,selected.id,selected.topic,notification);
  end if;
  return jsonb_build_object('status',case when send_notification then 'sent' else 'preview' end,'notification_id',notification,
    'template',selected.id,'topic',selected.topic,'title',title_text,'body',body_text,'scheduled_at',scheduled,'flags',flags,'metrics',m);
end $$;
revoke all on function private.strategic_notification_for(uuid,uuid,timestamptz,boolean) from public, anon, authenticated, service_role;
