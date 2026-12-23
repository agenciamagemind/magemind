-- Run as the project database administrator. All fixtures and deliveries are
-- rolled back in the subtransaction, including when an assertion fails.
do $$
declare
  u uuid := gen_random_uuid(); session_id uuid := gen_random_uuid(); w uuid;
  first_id uuid; second_id uuid; other_id uuid; removed_id uuid; reconnect_id uuid;
  first_generation uuid; second_generation uuid; removed_generation uuid; new_generation uuid; other_generation uuid;
  custom_a uuid; custom_b uuid; custom_gen uuid;
  request_id uuid := gen_random_uuid(); result jsonb; first_receipt uuid; second_receipt uuid;
  first_order uuid; second_order uuid; other_order uuid; event jsonb; paid jsonb; item jsonb;
  owner_claims text; service_claims text := '{"role":"service_role"}';
  day date := (now() at time zone 'America/Sao_Paulo')::date;
  before_report jsonb; after_report jsonb; catalog jsonb; rule uuid; n integer;
begin
  begin
    insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data,raw_app_meta_data)
      values(u,'multi-checkout-'||u||'@example.invalid',now(),'{"name":"Checkout regression","phone":"5500000000000"}','{}');
    insert into auth.sessions(id,user_id,created_at,updated_at) values(session_id,u,now(),now());
    owner_claims:=jsonb_build_object('sub',u,'session_id',session_id,'role','authenticated')::text;
    perform set_config('request.jwt.claims',owner_claims,true);
    w:=public.tracking_create_workspace('Checkout regression');
    perform set_config('request.jwt.claims',service_claims,true);

    result:=public.tracking_install_checkout(w,u,session_id,'cartpanda',' Loja A ','fixture-a',request_id);
    first_id:=(result->>'integration')::uuid;
    first_generation:=(result->>'generation')::uuid;
    assert result->>'name'='Loja A' and not (result->>'reused')::boolean, 'Create and trim the required name';
    result:=public.tracking_install_checkout(w,u,session_id,'cartpanda','Loja A','fixture-retry',request_id);
    assert (result->>'integration')::uuid=first_id and (result->>'reused')::boolean, 'Retry must reuse the same connection';
    assert (select cipher='fixture-a' and revision=1 from private.tracking_credentials where integration_id=first_id), 'Retry cannot rotate credentials';
    result:=public.tracking_install_checkout(w,u,session_id,'cartpanda','Loja B','fixture-b',gen_random_uuid());
    second_id:=(result->>'integration')::uuid;
    second_generation:=(result->>'generation')::uuid;
    result:=public.tracking_install_checkout(w,u,session_id,'kiwify','Outro checkout','fixture-kiwify',gen_random_uuid());
    other_id:=(result->>'integration')::uuid;
    other_generation:=(result->>'generation')::uuid;
    assert first_id<>second_id and second_id<>other_id, 'Each source has its own identity';
    assert (select count(distinct account_id)=3 from public.tracking_integrations where workspace_id=w), 'Each source has its own order namespace';
    assert public.tracking_refresh_checkout_credential(other_id,other_generation,1,'fixture-refresh'), 'Current Kiwify credentials may be refreshed';
    assert not public.tracking_refresh_checkout_credential(other_id,other_generation,1,'stale-refresh'), 'A stale refresh revision cannot overwrite credentials';
    result:=public.tracking_install_checkout(w,u,session_id,'custom','API A','fixture-token-a',gen_random_uuid(),null,null,repeat('e',64));
    custom_a:=(result->>'integration')::uuid;
    custom_gen:=(result->>'generation')::uuid;
    result:=public.tracking_install_checkout(w,u,session_id,'custom','API B','fixture-token-b',gen_random_uuid(),null,null,repeat('f',64));
    custom_b:=(result->>'integration')::uuid;
    assert (public.tracking_resolve_api_credential(repeat('e',64))->>'id')::uuid=custom_a, 'Custom API token identifies only A';
    assert (public.tracking_resolve_api_credential(repeat('f',64))->>'id')::uuid=custom_b, 'Custom API token identifies only B';
    result:=public.tracking_install_checkout(w,u,session_id,'custom','API A','fixture-token-new',gen_random_uuid(),custom_a,custom_gen,repeat('9',64));
    assert public.tracking_resolve_api_credential(repeat('e',64)) is null and (public.tracking_resolve_api_credential(repeat('9',64))->>'id')::uuid=custom_a, 'Rotating a token revokes only the targeted API credential';
    begin
      perform public.tracking_install_checkout(w,u,session_id,'cartpanda','   ','fixture',gen_random_uuid());
      raise exception 'Blank name permitted' using errcode='ZT001';
    exception when raise_exception then null;
    end;
    begin
      perform public.tracking_install_webhook(w,u,session_id,'cartpanda','Legacy overwrite','fixture');
      raise exception 'Legacy client overwrote an active connection' using errcode='ZT001';
    exception when raise_exception then null;
    end;

    item:='[{"product_id":"42","name":"Produto repetido","price_minor":10000,"has_variants":false,"version":"fixture"}]';
    assert public.tracking_publish_cartpanda_catalog(first_id,first_generation,null,item,'BRL',false,'catalog-a',repeat('a',64)), 'Authorize store A';
    assert public.tracking_publish_cartpanda_catalog(second_id,second_generation,null,item,'BRL',false,'catalog-b',repeat('b',64)), 'Authorize store B';
    begin
      perform public.tracking_publish_cartpanda_catalog(second_id,second_generation,(select revision from public.tracking_catalog_snapshots where integration_id=second_id),item,'BRL',false,'wrong-store',repeat('a',64));
      raise exception 'A different store replaced the catalog' using errcode='ZT001';
    exception when raise_exception then null;
    end;

    perform set_config('request.jwt.claims',owner_claims,true);
    rule:=public.tracking_save_cost(w,jsonb_build_object('name','Custo geral','category','product','calculation','fixed_per_item','product_id','42','provider','cartpanda','currency','BRL','amount_minor',50));
    rule:=public.tracking_save_cost(w,jsonb_build_object('name','Custo por loja','category','product','calculation','fixed_per_item','product_id','42','integration_id',first_id,'currency','BRL','amount_minor',100));
    rule:=public.tracking_save_cost(w,jsonb_build_object('name','Custo por loja','category','product','calculation','fixed_per_item','product_id','42','integration_id',second_id,'currency','BRL','amount_minor',200));
    rule:=public.tracking_save_cost(w,jsonb_build_object('name','Custo Kiwify','category','product','calculation','fixed_per_item','product_id','42','provider','kiwify','currency','BRL','amount_minor',300));
    rule:=public.tracking_save_cost(w,jsonb_build_object('name','Taxa A','category','fee','calculation','fee_schedule','integration_id',first_id,'currency','BRL','fee_schedule','{"pix":{"amount_minor":25,"rate_bps":0}}'::jsonb));
    rule:=public.tracking_save_cost(w,jsonb_build_object('name','Taxa B','category','fee','calculation','fee_schedule','integration_id',second_id,'currency','BRL','fee_schedule','{"pix":{"amount_minor":75,"rate_bps":0}}'::jsonb));
    catalog:=public.tracking_catalog(w);
    assert (catalog->>'total')::integer=2 and jsonb_array_length(catalog->'sources')=2, 'Same product ID must appear separately by store';
    assert exists(select 1 from jsonb_array_elements(catalog->'rows') p where p->>'integration_id'=first_id::text and (p->>'cost_minor')::integer=100), 'Store A has its own product cost';
    assert exists(select 1 from jsonb_array_elements(catalog->'rows') p where p->>'integration_id'=second_id::text and (p->>'cost_minor')::integer=200), 'Store B has its own product cost';

    perform set_config('request.jwt.claims',service_claims,true);
    event:=jsonb_build_object('schema_version',1,'event_id','same-pending','order_id','same-order','status','pending','currency','BRL','amount_scale',2,'gross_amount_minor',10000,'recipient_revenue_minor',10000,'refunded_amount_minor',0,'payment_method','PIX','is_test',false,'created_at',now(),'occurred_at',now(),'money_components','{"manual_fees":true}'::jsonb,'items','[{"external_product_id":"42","name":"Produto repetido","quantity":1,"amount_minor":10000}]'::jsonb,'customer','{"external_id":"same-buyer","name":"Fixture"}'::jsonb);
    first_receipt:=public.tracking_ingest_checkout_event(first_id,first_generation,event,repeat('c',64),false);
    second_receipt:=(public.tracking_ingest_checkout_batch(second_id,second_generation,jsonb_build_array(jsonb_build_object('event',event,'hash',repeat('c',64)))))[1];
    assert first_receipt is distinct from second_receipt, 'Identical external event IDs must not conflict';
    assert public.tracking_ingest_checkout_event(first_id,first_generation,event,repeat('c',64),false)=first_receipt, 'Repeated delivery is idempotent within a source';
    first_order:=public.tracking_process_receipt(first_receipt);
    second_order:=public.tracking_process_receipt(second_receipt);
    assert first_order is distinct from second_order, 'Identical order IDs must not conflict';
    assert (select count(*)=2 from public.tracking_customers where workspace_id=w and external_id='same-buyer'), 'Customer identities are store-specific';
    assert (select count(*)=2 and count(distinct integration_id)=2 from public.tracking_deliveries where workspace_id=w and category='pending' and channel='in_app'), 'Both pending notifications are independently queued';
    paid:=event||jsonb_build_object('event_id','same-approved','status','paid','approved_at',now()+interval '1 second','occurred_at',now()+interval '1 second');
    assert public.tracking_process_receipt(public.tracking_ingest_checkout_event(first_id,first_generation,paid,repeat('d',64),false))=first_order, 'Approval updates store A order';
    assert public.tracking_process_receipt(public.tracking_ingest_checkout_event(second_id,second_generation,paid,repeat('d',64),false))=second_order, 'Approval updates store B order';
    assert (select sum(cost_delta_minor)=125 from public.tracking_ledger where order_id=first_order), 'Store A cost and fee isolated';
    assert (select sum(cost_delta_minor)=275 from public.tracking_ledger where order_id=second_order), 'Store B cost and fee isolated';
    assert (select count(*)=2 from public.tracking_deliveries where workspace_id=w and category='sale' and channel='in_app'), 'Both approvals generate notifications';
    other_order:=public.tracking_process_receipt(public.tracking_ingest_checkout_event(other_id,other_generation,paid,repeat('d',64),true));
    assert other_order not in (first_order,second_order), 'Another checkout can record the same external order ID independently';
    assert (select sum(cost_delta_minor)=300 from public.tracking_ledger where order_id=other_order), 'Other checkout uses its own provider-wide product cost';

    -- Use different sources up to the same-platform limit.
    for n in 3..10 loop
      result:=public.tracking_install_checkout(w,u,session_id,'cartpanda','Loja '||n,'fixture-'||n,gen_random_uuid());
      reconnect_id:=(result->>'integration')::uuid;
    end loop;
    begin
      perform public.tracking_publish_cartpanda_catalog(reconnect_id,(select connection_generation from public.tracking_integrations where id=reconnect_id),null,item,'BRL',false,'duplicate-store',repeat('a',64));
      raise exception 'A single Cartpanda store was bound twice' using errcode='ZT001';
    exception when unique_violation then null;
    end;
    begin
      perform public.tracking_install_checkout(w,u,session_id,'cartpanda','Loja 11','fixture-11',gen_random_uuid());
      raise exception 'Eleventh active connection permitted' using errcode='ZT001';
    exception when sqlstate '54000' then null;
    end;
    perform public.tracking_install_checkout(w,u,session_id,'kiwify','Outro checkout 2','fixture-kiwify-2',gen_random_uuid());
    assert (select count(*)=10 from public.tracking_integrations where workspace_id=w and provider='cartpanda' and connected), 'Only ten active stores per provider';

    perform set_config('request.jwt.claims',owner_claims,true);
    assert public.tracking_rename_checkout(w,first_id,'Loja A renomeada')='Loja A renomeada', 'Rename one integration';
    result:=public.tracking_list_workspace_orders(w,'{}');
    assert (result->>'total')::integer=3 and exists(select 1 from jsonb_array_elements(result->'rows') r where r->>'integration_name'='Loja A renomeada'), 'Orders list all connected checkout sources and current label';
    assert (public.tracking_list_workspace_orders(w,jsonb_build_object('integration',first_id))->>'total')::integer=1, 'Filter orders by a single store';
    assert (public.tracking_list_workspace_orders(w,'{"provider":"cartpanda"}')->>'total')::integer=2, 'Filter orders by checkout platform';
    before_report:=public.tracking_dashboard_report(w,day,day+1,'BRL');
    assert (before_report->>'gross_minor')::integer=30000 and (before_report->>'costs_minor')::integer=700 and (before_report->>'profit_minor')::integer=29300, 'Dashboard sums orders across platforms and stores with independent costs';
    assert jsonb_array_length(before_report->'products')=3, 'Dashboard product ranking retains each source';
    assert (private.strategic_order_cost(w,first_order)->>'total')::integer=125, 'Strategic costs use the matching integration';
    perform public.tracking_disconnect(w,first_id);
    select connection_generation into removed_generation from public.tracking_integrations where id=first_id;
    assert removed_generation<>first_generation and not exists(select 1 from private.tracking_credentials where integration_id=first_id), 'Removal rotates generation and revokes ingress';
    assert (select not credential_ready and jsonb_array_length(products)=1 from public.tracking_catalog_snapshots where integration_id=first_id), 'Removal revokes catalog API but preserves data';
    assert (select connected from public.tracking_integrations where id=second_id), 'Other store remains connected';
    after_report:=public.tracking_dashboard_report(w,day,day+1,'BRL');
    assert after_report->'gross_minor'=before_report->'gross_minor' and after_report->'costs_minor'=before_report->'costs_minor' and after_report->'profit_minor'=before_report->'profit_minor', 'Removal never removes historical financials';
    assert (public.tracking_list_workspace_orders(w,jsonb_build_object('integration',first_id))->>'total')::integer=1, 'Removed source remains in order history and filters';
    assert (public.tracking_catalog(w)->>'total')::integer=3, 'Removed source remains in product history';
    perform public.tracking_disconnect(w,other_id);
    perform public.tracking_disconnect(w,custom_a);

    perform set_config('request.jwt.claims',service_claims,true);
    assert not public.tracking_refresh_checkout_credential(other_id,other_generation,2,'late-refresh'), 'A removed Kiwify connection cannot restore its refresh credential';
    assert public.tracking_resolve_api_credential(repeat('9',64)) is null and (public.tracking_resolve_api_credential(repeat('f',64))->>'id')::uuid=custom_b, 'Removal revokes only the selected custom API token';
    assert public.tracking_ingest_checkout_event(first_id,first_generation,event,repeat('c',64),false) is null, 'Revoked webhook cannot ingest';
    result:=public.tracking_install_checkout(w,u,session_id,'cartpanda','Loja nova','fixture-new',gen_random_uuid());
    removed_id:=(result->>'integration')::uuid;
    assert removed_id<>first_id, 'Free slot can be used by another store';
    perform set_config('request.jwt.claims',owner_claims,true);
    perform public.tracking_disconnect(w,reconnect_id);
    perform set_config('request.jwt.claims',service_claims,true);
    result:=public.tracking_install_checkout(w,u,session_id,'cartpanda','Loja A renomeada','fixture-renew',gen_random_uuid(),first_id,removed_generation);
    new_generation:=(result->>'generation')::uuid;
    assert (result->>'integration')::uuid=first_id and new_generation<>removed_generation, 'Reconnect restores the original namespace with fresh credentials';
    assert public.tracking_ingest_checkout_event(first_id,first_generation,event,repeat('c',64),false) is null, 'Old webhook still invalid after reconnect';
    assert public.tracking_ingest_checkout_event(first_id,new_generation,event,repeat('c',64),false)=first_receipt, 'Reconnected store keeps order and receipt idempotency';
    assert (select not credential_ready from public.tracking_catalog_snapshots where integration_id=first_id), 'Reconnect needs renewed catalog authorization';
    assert public.tracking_publish_cartpanda_catalog(first_id,new_generation,(select revision from public.tracking_catalog_snapshots where integration_id=first_id),item,'BRL',false,'catalog-renew',repeat('a',64)), 'Reauthorize original store';

    raise exception using errcode='ZT002',message='Rollback checkout regression fixtures';
  exception when sqlstate 'ZT002' then
    raise notice 'Multiple checkout database regression passed; fixtures rolled back.';
  end;
end $$;
select 'Multiple checkout database regression passed' as result;
