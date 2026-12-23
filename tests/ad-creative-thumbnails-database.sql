-- Run as the project database administrator. All fixtures are rolled back.
do $$
declare u uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); w uuid; i uuid; g uuid; c uuid;
  ad jsonb:='{"entity_id":"1234","level":"ad","name":"Regression","status":"ACTIVE","provider_status":"ACTIVE","parent_id":null,"creative_id":"444","creative_thumbnail_url":"https://scontent.test.fbcdn.net/preview.jpg","creative_is_video":true}';
  claims text; row_data jsonb;
begin
 begin
  insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data,raw_app_meta_data) values(u,'thumbnail-regression-'||u||'@example.invalid',now(),'{"name":"Thumbnail regression","phone":"5500000000000"}','{}');
  insert into auth.sessions(id,user_id,created_at,updated_at) values(s,u,now(),now());
  claims:=jsonb_build_object('sub',u,'session_id',s,'role','authenticated')::text;
  perform set_config('request.jwt.claims',claims,true);
  w:=public.tracking_create_workspace('Thumbnail regression');
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  insert into public.tracking_integrations(workspace_id,provider,account_id,name,mode) values(w,'meta','act_1234567890','Meta fixture','approved_test') returning id,connection_generation into i,g;
  insert into public.tracking_ad_accounts(workspace_id,provider,account_id,name,currency,timezone,selected) values(w,'meta','act_1234567890','Meta fixture','BRL','America/Sao_Paulo',true);
  c:=gen_random_uuid();
  update public.tracking_integrations set meta_sync_claim=c,meta_sync_started_at=clock_timestamp() where id=i;
  assert public.tracking_publish_meta_sync(i,g,c,'[]',jsonb_build_array(ad),null,0),'Publish thumbnails';
  assert (select creative_id='444' and creative_thumbnail_url=ad->>'creative_thumbnail_url' and creative_is_video from public.tracking_ad_entities where workspace_id=w and entity_id='1234'),'Persist creative';
  c:=gen_random_uuid();update public.tracking_integrations set meta_sync_claim=c,meta_sync_started_at=clock_timestamp() where id=i;
  assert public.tracking_publish_meta_sync(i,g,c,'[]',jsonb_build_array(ad-'creative_id'-'creative_thumbnail_url'-'creative_is_video'),null,0),'Original worker or optional metadata failure';
  assert (select creative_id='444' and creative_thumbnail_url=ad->>'creative_thumbnail_url' and creative_is_video from public.tracking_ad_entities where workspace_id=w and entity_id='1234'),'Keep previous successful thumbnail';
  c:=gen_random_uuid();update public.tracking_integrations set meta_sync_claim=c,meta_sync_started_at=clock_timestamp() where id=i;
  assert public.tracking_publish_meta_sync(i,g,c,'[]',jsonb_build_array(ad||'{"creative_id":"555","creative_thumbnail_url":null,"creative_is_video":false}'::jsonb),null,0),'Publish replacement';
  assert (select creative_id='555' and creative_thumbnail_url is null and not creative_is_video from public.tracking_ad_entities where workspace_id=w and entity_id='1234'),'Never show the previous creative for a replacement';
  assert not public.tracking_publish_meta_sync(i,g,c,'[]',jsonb_build_array(ad),null,0),'Stale claim cannot overwrite new creative';
  perform set_config('request.jwt.claims',claims,true);
  row_data:=public.tracking_ad_management(w,current_date-1,current_date,'BRL',true)->'rows'->0;
  assert row_data->>'creative_id'='555' and row_data->'creative_thumbnail_url'='null'::jsonb,'Normal application report exposes the creative for its own workspace';
  raise exception using errcode='ZT002',message='Rollback thumbnail regression';
 exception when sqlstate 'ZT002' then null;
 end;
end $$;
select 'ad creative database regression passed' as result;
