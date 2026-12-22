
alter table private.strategic_notification_history enable row level security;
alter table private.strategic_notification_templates enable row level security;
update private.strategic_notification_templates set body='Zero vendas aprovadas até agora. Bora olhar o funil?' where id='a12';
insert into private.strategic_notification_templates(id,topic,required,slots,priority,title,body) values
('s12','roas',array['exceptional_roas'],array[1,2,3]::smallint[],93,'ROAS bonito pro story','ROAS de {ROAS}. Esse print já vale o story de hoje.'),
('h47','profit',array['record_month'],array[3]::smallint[],98,'O melhor dia dos últimos 30','{lucro} de lucro. Hoje você superou os últimos 30 dias.'),
('h48','profit',array['formerly_profitable'],array[3]::smallint[],92,'Você já fez melhor','{lucro} de prejuízo hoje. A operação já mostrou que consegue mais.');

create or replace function private.strategic_notification_for(w uuid,u uuid,scheduled timestamptz,send_notification boolean default false)
returns jsonb language plpgsql set search_path = '' as $$
declare
  local_time timestamp:=scheduled at time zone 'America/Sao_Paulo';
  d date:=local_time::date;
  slot_no smallint:=case local_time::time when time '11:11' then 1 when time '18:18' then 2 when time '23:23' then 3 end;
  m jsonb; yesterday jsonb; previous_full jsonb; previous_two jsonb; historic jsonb;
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
  if allow_pending and (m->>'pix_pending')::int>=5 and (m->>'pix_pending')::numeric>=greatest(5,(m->>'pix_total')::numeric*.4,(m->>'pix_baseline')::numeric*1.2) then
    flags:=array_append(flags,'pix_high'); end if;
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
    and (not has_hidden_amount or (t.topic='payments' and t.body not like '%{%'))
    and (t.body not like '%{lucro}%' or p is not null)
    and (t.body not like '%{ROAS}%' or r is not null)
    and (t.body not like '%{MARGEM}%' or margin is not null)
    and not exists(select 1 from private.strategic_notification_history h where h.user_id=u and h.local_day=d and h.template_id=t.id)
    and (select count(*) from private.strategic_notification_history h where h.user_id=u and h.local_day=d and h.topic=t.topic)<2
  order by (select count(*) from private.strategic_notification_history h where h.user_id=u and h.local_day=d and h.topic=t.topic),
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
