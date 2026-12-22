-- Private copy of the dashboard order cost calculation for server-side scheduled reports.
-- No customer session is fabricated, and this function is never exposed through the Data API.
CREATE OR REPLACE FUNCTION private.strategic_order_cost(w uuid, oid uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare o public.tracking_orders; tz text; first_config timestamptz; ref timestamptz; ref_day date; recorded bigint;
 product bigint:=0;tax bigint:=0;fee bigint:=0;extra bigint:=0; total bigint; r record; amount bigint; remaining bigint; scheduled_fee bigint;
begin
 select * into strict o from public.tracking_orders where workspace_id=w and id=oid;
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
  and(cr.product_id is null or cr.product_id=it.product_id) and cr.valid_from<=ref_day and(cr.valid_to is null or cr.valid_to>=ref_day)
  and(cr.effective_from is null or cr.effective_from<=ref) and(cr.effective_until is null or ref<cr.effective_until)
  order by(cr.product_id is not null) desc,(cr.provider is not null) desc,cr.valid_from desc,cr.effective_from desc nulls last,cr.created_at desc limit 1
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
end $function$

;
revoke all on function private.strategic_order_cost(uuid,uuid) from public, anon, authenticated, service_role;

create table private.strategic_notification_history (
  user_id uuid not null references public.profiles(id) on delete cascade,
  workspace_id uuid not null references public.tracking_workspaces(id) on delete cascade,
  local_day date not null,
  slot smallint not null check(slot between 1 and 3),
  scheduled_at timestamptz not null,
  metrics jsonb not null,
  template_id text,
  topic text,
  notification_id uuid references public.notifications(id) on delete set null,
  primary key(user_id,local_day,slot)
);
revoke all on private.strategic_notification_history from public, anon, authenticated, service_role;

-- Metrics follow the BRL tracking dashboard: ledger receipts, current order costing,
-- selected account spend (including currency conversion) and period expenses.
-- The order/ledger cutoff is explicit for a historical replay; ad spend is daily.
create function private.strategic_tracking_metrics(w uuid, cutoff timestamptz)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  d date := (cutoff at time zone 'America/Sao_Paulo')::date;
  start_at timestamptz := d::timestamp at time zone 'America/Sao_Paulo';
  net numeric; gross numeric; costs numeric; expenses numeric; spend numeric;
  profit numeric; roas numeric; margin numeric;
  missing_quote boolean; stale_ad boolean; has_checkout boolean; checkout_fresh boolean;
  ad_providers text[]; approved integer; pix_pending integer; pix_total integer;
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
    select o.payment_method,coalesce(e.status,case when o.last_occurred_at<cutoff then o.status end) status
    from public.tracking_orders o left join lateral (
      select ev.status from public.tracking_order_events ev
      where ev.order_id=o.id and ev.processing='processed' and ev.occurred_at<cutoff and ev.received_at<cutoff
      order by ev.occurred_at desc,ev.received_at desc limit 1) e on true
    where o.workspace_id=w and not o.is_test and o.created_at>=start_at and o.created_at<cutoff and o.received_at<cutoff
  ) select count(*) filter(where payment_method='PIX' and status='pending'),count(*) filter(where payment_method='PIX' and status is not null),
      count(*) filter(where payment_method='CREDIT_CARD' and status='refused'),count(*) filter(where payment_method='CREDIT_CARD' and status is not null)
  into pix_pending,pix_total,card_refused,card_total from scoped;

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
  return jsonb_build_object('profit',profit,'roas',roas,'margin',margin,'gross',gross,'spend',spend,
    'approved',approved,'attributed',attributed,'pix_pending',pix_pending,'pix_total',pix_total,'card_refused',card_refused,'card_total',card_total,
    'pix_baseline',pix_baseline,'card_baseline',card_baseline,'providers',to_jsonb(ad_providers),
    'has_checkout',has_checkout,'checkout_fresh',checkout_fresh);
end $$;
revoke all on function private.strategic_tracking_metrics(uuid,timestamptz) from public, anon, authenticated, service_role;

create table private.strategic_notification_templates (
  id text primary key, topic text not null, required text[] not null,
  slots smallint[] not null, priority smallint not null default 50,
  title text not null, body text not null
);
revoke all on private.strategic_notification_templates from public, anon, authenticated, service_role;

insert into private.strategic_notification_templates(id,topic,required,slots,priority,title,body) values
  ('a01','profit',array['high_profit'],array[2]::smallint[],85,'Sem cupom hoje','{lucro} de lucro. Hoje nem precisa procurar cupom no iFood.'),
  ('a02','profit',array['high_profit'],array[2]::smallint[],84,'Rodízio autorizado','{lucro} de lucro até agora. A única dúvida é onde jantar.'),
  ('a03','profit',array['high_profit','ads'],array[3]::smallint[],84,'O pixel quer comissão','{lucro} de lucro hoje. Daqui a pouco ele pede participação.'),
  ('a04','profit',array['high_profit'],array[3]::smallint[],84,'Dormir ficou mais fácil','{lucro} de lucro hoje. O travesseiro tá até mais macio.'),
  ('a05','profit',array['positive','ads'],array[3]::smallint[],55,'O dia rendeu','{lucro} de lucro. Hoje o pixel merece um boa-noite.'),
  ('a06','margin',array['tight_margin'],array[1,2,3]::smallint[],78,'Quem tá ficando com a grana?','Margem de {MARGEM}. Tem alguém comendo demais nessa conta.'),
  ('a07','profit',array['near_zero'],array[3]::smallint[],80,'Quase no zero','Saldo de {lucro}. O lucro ficou em cima do muro hoje.'),
  ('a08','margin',array['tight_margin'],array[3]::smallint[],80,'Faturou, mas e aí?','Margem de {MARGEM}. Amanhã o desafio é fazer sobrar mais.'),
  ('a09','profit',array['loss','high_cpa'],array[1,2]::smallint[],80,'Cachê de famoso','{lucro} de prejuízo. O CPA tá se achando celebridade.'),
  ('a10','profit',array['loss','ads'],array[1,2]::smallint[],78,'Ainda tem jogo','{lucro} no vermelho. Ainda dá tempo de revisar as campanhas.'),
  ('a11','roas',array['bad_roas','high_cpa'],array[3]::smallint[],82,'Amanhã o CPA passa no RH','ROAS de {ROAS}. Vamos precisar conversar sobre esse custo por compra.'),
  ('a12','payments',array['no_sales','ads'],array[2,3]::smallint[],73,'Cadê a conversão?','Zero vendas aprovadas até agora. Bora olhar os números?'),
  ('s01','roas',array['good_roas'],array[1,2,3]::smallint[],82,'ROAS bonito pro story','ROAS de {ROAS}. Hoje o número fala por si.'),
  ('s02','roas',array['good_roas'],array[1,2,3]::smallint[],82,'ROAS bonito pro story','ROAS de {ROAS}. Nem precisa colocar música motivacional.'),
  ('s03','profit',array['high_profit'],array[1,2,3]::smallint[],82,'Pode marcar a Magemind','{lucro} de lucro hoje. Posta o print e marca a gente.'),
  ('s04','profit',array['high_profit'],array[1,2,3]::smallint[],81,'Hoje pode postar o lucro','{lucro} de lucro. Tem gente que vai achar que foi sorte.'),
  ('s05','roas',array['good_roas'],array[1,2,3]::smallint[],82,'Esse merece ir pro story','ROAS de {ROAS}. Hoje tem conteúdo sem precisar inventar assunto.'),
  ('s06','margin',array['healthy_margin','positive'],array[1,2,3]::smallint[],80,'Print sem cortar a margem','Margem de {MARGEM}. Hoje dá pra mostrar o dashboard inteiro.'),
  ('s07','roas',array['excellent_roas','positive'],array[1,2,3]::smallint[],83,'Já pode vender mentoria?','ROAS de {ROAS}. Tem gente abrindo turma com bem menos.'),
  ('s08','profit',array['high_profit'],array[1,2,3]::smallint[],81,'Posta o resultado de hoje','{lucro} de lucro. Esse print já é conteúdo pra hoje.'),
  ('s09','profit',array['high_profit'],array[1,2,3]::smallint[],81,'Story sem frase de coach','{lucro} de lucro. Hoje o resultado já faz a legenda.'),
  ('s10','margin',array['healthy_margin','positive'],array[1,2,3]::smallint[],81,'Story de respeito','Margem de {MARGEM} e {lucro} de lucro. Isso aqui merece ser mostrado.'),
  ('s11','roas',array['good_roas'],array[1,2,3]::smallint[],82,'ROAS bonito pro story','ROAS de {ROAS}. Se postar o print, marca a Magemind.'),
  ('p11','profit',array['high_profit'],array[1,2]::smallint[],78,'Já fez o dia','{lucro} de lucro. E ainda tem algumas horas pela frente.'),
  ('p12','profit',array['high_profit'],array[1]::smallint[],77,'A manhã rendeu','{lucro} de lucro e ainda são 11:11 da manhã.'),
  ('p13','profit',array['high_profit'],array[2]::smallint[],76,'Hoje a conta tá tranquila','{lucro} de lucro. Até o adicional do iFood tá liberado.'),
  ('p14','profit',array['positive'],array[3]::smallint[],55,'Mais um dia desses, por favor','{lucro} de lucro hoje. Amanhã a gente aceita o mesmo resultado.'),
  ('p15','profit',array['positive'],array[3]::smallint[],55,'Hoje valeu abrir o notebook','{lucro} de lucro. Tem dias que fazem os outros valerem a pena.'),
  ('p16','profit',array['past_week_surpassed'],array[2,3]::smallint[],95,'Tá dando pra viver disso','{lucro} de lucro. Você já fez mais hoje que na semana passada inteira.'),
  ('p17','roas',array['stable','good_roas','positive'],array[1,2]::smallint[],79,'Pode deixar rodando','ROAS de {ROAS} e {lucro} de lucro. Deixa o que tá funcionando trabalhar.'),
  ('p18','profit',array['stable','positive'],array[2,3]::smallint[],79,'É disso que eu tô falando','{lucro} de lucro. Tem gente que daria tudo pra repetir seus últimos dias.'),
  ('m19','margin',array['tight_margin'],array[1,2,3]::smallint[],75,'A conta que ninguém posta','Margem de {MARGEM}. O faturamento foi bom, mas quanto ficou com você?'),
  ('m20','margin',array['tight_margin','strong_sales'],array[1,2,3]::smallint[],78,'Faturou pra quem?','Margem de {MARGEM}. A operação vendeu bem e mesmo assim sobrou pouco.'),
  ('m21','margin',array['loss','strong_sales','margin_known'],array[2,3]::smallint[],83,'Você trabalha pra quem?','Margem de {MARGEM}. Todo mundo tá recebendo, menos você.'),
  ('m22','margin',array['tight_margin'],array[1,2,3]::smallint[],75,'Faturar virou hobby?','Margem de {MARGEM}. É bastante trabalho pra sobrar tão pouco.'),
  ('m23','margin',array['healthy_margin','positive'],array[1,2,3]::smallint[],80,'Isso é operação saudável','Margem de {MARGEM}. O melhor desse resultado é quanto ficou pra você.'),
  ('m24','margin',array['margin_known'],array[1,2,3]::smallint[],48,'Quanto disso é seu?','Margem de {MARGEM}. O número que importa tá aqui.'),
  ('m25','margin',array['healthy_margin','positive'],array[1,2,3]::smallint[],79,'Isso sim merece um print','Margem de {MARGEM}. Tem muito player faturando alto e sonhando com isso.'),
  ('m26','margin',array['healthy_margin','positive'],array[1,2,3]::smallint[],79,'Margem de gente grande','Margem de {MARGEM}. Agora estamos falando de uma operação saudável.'),
  ('m27','margin',array['tight_margin'],array[1,2,3]::smallint[],76,'Você vende ou faz caridade?','Margem de {MARGEM}. Bora fazer essa operação remunerar seu trabalho.'),
  ('r28','roas',array['bad_roas'],array[1,2]::smallint[],79,'Dubai pode esperar','ROAS de {ROAS}. Hoje seria um bom dia pra rever as campanhas.'),
  ('r29','profit',array['loss','bad_roas'],array[2]::smallint[],82,'Pensando em escalar isso?','{lucro} de prejuízo. Escalar prejuízo também é escala, né?'),
  ('r30','profit',array['scale_loss'],array[2,3]::smallint[],94,'A escala foi pro lado errado','{lucro} de prejuízo. Aumentou o orçamento, aumentou o problema.'),
  ('r31','profit',array['loss'],array[1,2,3]::smallint[],78,'Tá pagando pra trabalhar?','{lucro} de prejuízo. A operação precisa começar a pagar você.'),
  ('r32','roas',array['roas_declining','bad_roas'],array[1,2,3]::smallint[],90,'Já tivemos ROAS melhores','ROAS de {ROAS}. Você sabe que essa operação consegue entregar mais.'),
  ('r33','profit',array['loss'],array[3]::smallint[],79,'A viagem foi adiada','{lucro} de prejuízo hoje. Vamos recuperar isso antes de comprar a passagem.'),
  ('r34','roas',array['bad_roas'],array[1,2]::smallint[],78,'Calma, emocionado','ROAS de {ROAS}. Vamos resolver isso antes de dobrar o orçamento.'),
  ('r35','roas',array['bad_roas'],array[3]::smallint[],78,'O print de hoje fica privado','ROAS de {ROAS}. Amanhã a gente tenta um que dê vontade de postar.'),
  ('h36','profit',array['recovered_week'],array[1,2,3]::smallint[],95,'Quem te viu semana passada...','{lucro} de lucro hoje. No começo da semana você ainda tava no prejuízo.'),
  ('h37','profit',array['recovered_streak'],array[1,2,3]::smallint[],95,'Voltou a fazer dinheiro','{lucro} de lucro. Primeiro dia no positivo depois de uma sequência difícil.'),
  ('h38','roas',array['roas_improving'],array[1,2,3]::smallint[],91,'O jogo virou rápido','ROAS de {ROAS}. Bem diferente daquele desempenho de poucos dias atrás.'),
  ('h39','profit',array['yesterday_surpassed'],array[1,2,3]::smallint[],93,'Ontem ficou pra trás','Já são {lucro} de lucro. Você superou o resultado de ontem inteiro.'),
  ('h40','profit',array['profit_declining'],array[1,2]::smallint[],91,'Vai deixar ontem ganhar?','Ontem, neste horário, seu lucro era maior. Hoje tá em {lucro}.'),
  ('h41r','roas',array['roas_declining'],array[2,3]::smallint[],91,'Já teve dias melhores','ROAS de {ROAS}. O desempenho vem caindo nos últimos dias. Vale investigar.'),
  ('h41p','profit',array['profit_trend_down'],array[2,3]::smallint[],91,'Já teve dias melhores','Lucro de {lucro}. O desempenho vem caindo nos últimos dias. Vale investigar.'),
  ('h41m','margin',array['margin_declining'],array[2,3]::smallint[],90,'Já teve dias melhores','Margem de {MARGEM}. O desempenho vem caindo nos últimos dias. Vale investigar.'),
  ('h42','profit',array['recovered_streak'],array[2,3]::smallint[],94,'Finalmente valeu a insistência','{lucro} de lucro. Agora é manter a operação desse lado do saldo.'),
  ('h43','profit',array['record_week'],array[3]::smallint[],95,'Melhor resultado da semana','{lucro} de lucro. Seu maior resultado dos últimos sete dias.'),
  ('h44','profit',array['profit_declining'],array[2,3]::smallint[],89,'Ontem rendeu mais','Lucro de {lucro}. Ontem neste horário o resultado era melhor.'),
  ('h45','margin',array['margin_improving'],array[1,2,3]::smallint[],90,'Agora tá sobrando mais','Margem de {MARGEM}. Melhor que ontem neste mesmo horário.'),
  ('x44','payments',array['pix_high'],array[1,2,3]::smallint[],96,'Pix pendente não conta','Se Pix pendente contasse, você tava rico.'),
  ('x45','payments',array['pix_high'],array[1,2,3]::smallint[],95,'Pix gerado é de graça, né?','Tem bastante gente gerando Pix hoje. Bora fazer essa turma pagar?'),
  ('x46','payments',array['pix_high'],array[1,2,3]::smallint[],95,'QR Code não paga boleto','Muito Pix gerado e pouco Pix pago. Hora de recuperar essas vendas.'),
  ('x47','payments',array['pix_high'],array[2,3]::smallint[],95,'Se promessa fosse dinheiro','Com a quantidade de Pix pendentes de hoje, você tava em Dubai.'),
  ('x48','payments',array['pix_high'],array[1,2,3]::smallint[],95,'Tem venda esperando por você','Seus Pix pendentes estão acima do normal. Já acionou a recuperação?'),
  ('x49','payments',array['pix_high'],array[1,2,3]::smallint[],95,'Pix gerado não compra Porsche','Muito Pix gerado hoje. Só falta a parte principal, o pagamento.'),
  ('c50','payments',array['card_high'],array[1,2,3]::smallint[],96,'O gateway tá exigente hoje','Compras no cartão foram recusadas acima do normal. Confira o gateway.'),
  ('c51','payments',array['card_high'],array[1,2,3]::smallint[],95,'O cartão tá dando trabalho','Hoje tem mais pagamentos recusados que de costume. Vale investigar o gateway.'),
  ('c52','payments',array['card_high'],array[1,2,3]::smallint[],95,'A venda quase veio','Tem bastante cartão recusado hoje. Confira a taxa de aprovação do gateway.'),
  ('g55','roas',array['meta','good_roas'],array[1,2,3]::smallint[],83,'Tio Zuck colaborou hoje','ROAS de {ROAS} no Meta. Hoje até deu vontade de esquecer a fatura.'),
  ('g56','roas',array['meta','bad_roas'],array[1,2,3]::smallint[],85,'Tio Zuck tá de Porsche','ROAS de {ROAS} no Meta. Pelo visto, hoje quem escalou foi ele.'),
  ('g57','margin',array['meta','loss','margin_known'],array[1,2,3]::smallint[],84,'Você virou sócio do Zuck?','Margem de {MARGEM}. Hoje parece que o Meta ficou com a melhor parte.'),
  ('g58','roas',array['google','good_roas'],array[1,2,3]::smallint[],80,'Hoje o Google fez a diferença','ROAS de {ROAS} no Google. Hoje as campanhas deram uma boa resposta.'),
  ('g59','roas',array['tiktok','roas_improving'],array[1,2,3]::smallint[],88,'TikTok merece atenção','ROAS de {ROAS} no TikTok. Seu resultado tá melhorando.'),
  ('g60','roas',array['taboola','bad_roas'],array[1,2,3]::smallint[],81,'Vale olhar essa campanha','ROAS de {ROAS} na Taboola. Hoje vale conferir as campanhas.'),
  ('n01','profit',array['positive'],array[1,2,3]::smallint[],42,'Lucro até agora','Já são {lucro} de lucro hoje. Bora manter esse resultado.'),
  ('n02','roas',array['ok_roas'],array[1,2,3]::smallint[],45,'Ainda dá pra melhorar','ROAS de {ROAS}. Vale acompanhar o retorno antes de mexer na escala.'),
  ('n03','payments',array['no_sales','ads'],array[1,2,3]::smallint[],73,'Cadê a venda?','Até agora nenhuma venda aprovada. Vale acompanhar o desempenho dos anúncios.'),
  ('n04','profit',array['loss'],array[3]::smallint[],47,'Amanhã tem outra rodada','{lucro} de prejuízo hoje. Amanhã vale começar pela revisão dos custos.');

create function private.strategic_notification_for(w uuid,u uuid,scheduled timestamptz,send_notification boolean default false)
returns jsonb language plpgsql set search_path = '' as $$
declare
  local_time timestamp:=scheduled at time zone 'America/Sao_Paulo';
  d date:=local_time::date;
  slot_no smallint:=case local_time::time when time '11:11' then 1 when time '18:18' then 2 when time '23:23' then 3 end;
  m jsonb; yesterday jsonb; previous_full jsonb; previous_two jsonb; historic jsonb;
  p numeric; r numeric; margin numeric; spend numeric; old_p numeric; old_r numeric; old_margin numeric; old_spend numeric;
  cpa numeric; old_cpa numeric; day_count integer; hist_profit numeric; hist_max numeric; hist_positive integer; hist_days integer;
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
    select count(*) filter(where profit is not null and (approved>0 or spend>0)),
      coalesce(sum(profit),0),max(profit) filter(where approved>0 or spend>0),
      count(*) filter(where profit>0 and (approved>0 or spend>0)),count(*) filter(where profit<0)
    into hist_days,hist_profit,hist_max,hist_positive,day_count
    from (select (j->>'profit')::numeric profit,(j->>'approved')::int approved,(j->>'spend')::numeric spend
      from (select coalesce(h.metrics,private.strategic_tracking_metrics(w,(d-i+time '23:23') at time zone 'America/Sao_Paulo')) j
        from generate_series(1,7) i left join private.strategic_notification_history h on h.user_id=u and h.workspace_id=w and h.local_day=d-i and h.slot=3) q) q2;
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

  -- Measure variety per recipient and day, then select the most specific eligible copy.
  -- Avoid repeating a title or topic when a meaningful alternative exists.
  select t.* into selected from private.strategic_notification_templates t
  where t.required<@flags and slot_no=any(t.slots)
    and (not has_hidden_amount or (t.topic='payments' and t.body not like '%{%'))
    and (t.body not like '%{lucro}%' or p is not null)
    and (t.body not like '%{ROAS}%' or r is not null)
    and (t.body not like '%{MARGEM}%' or margin is not null)
    and not exists(select 1 from private.strategic_notification_history h where h.user_id=u and h.local_day=d and h.template_id=t.id)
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

create function private.run_strategic_notifications()
returns integer language plpgsql set search_path = '' as $$
declare local_now timestamp:=now() at time zone 'America/Sao_Paulo'; slot_time time; scheduled timestamptz; row record; result jsonb; sent integer:=0;
begin
  select t into slot_time from unnest(array[time '11:11',time '18:18',time '23:23']) t
  where local_now::time>=t and local_now::time<t+interval '5 minutes';
  if slot_time is null then return 0; end if;
  scheduled:=(local_now::date+slot_time) at time zone 'America/Sao_Paulo';
  for row in select w.id,w.owner_id from public.tracking_workspaces w join public.profiles p on p.id=w.owner_id
    where p.active and p.role='client' and p.tracking_access and p.archived_at is null
      and exists(select 1 from public.tracking_integrations i where i.workspace_id=w.id and i.connected and i.provider not in ('meta','google','tiktok','taboola'))
  loop
    begin
      result:=private.strategic_notification_for(row.id,row.owner_id,scheduled,true);
      if result->>'status'='sent' then sent:=sent+1; end if;
    exception when others then
      raise warning 'Strategic notification failed for workspace %: %',row.id,sqlerrm;
    end;
  end loop;
  return sent;
end $$;
revoke all on function private.run_strategic_notifications() from public, anon, authenticated, service_role;

select cron.schedule('magemind-strategic-notifications','* * * * *','select private.run_strategic_notifications();');

