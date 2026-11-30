const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');

const management = import('../supabase/functions/_shared/tracking/meta-management.mjs');
const config = {version:'v25.0',access_token:'synthetic-test-token'};
const account = 'act_200';
const json = data => Response.json(data);

test('Meta creation keeps the campaign, set and ad paused and tags a new creative', async () => {
 const {metaCreateInput,metaCreate}=await management;
 const requests=[];
 const fetcher=async(value,init)=>{
  const url=new URL(value),path=url.pathname.replace('/v25.0/','');
  if(init.method==='POST'){
   requests.push([path,Object.fromEntries(init.body)]);
   return json({id:String(1001+requests.length-1)});
  }
  if(path==='1001')return json({account_id:'200',objective:'OUTCOME_SALES',status:'PAUSED'});
  if(path==='1002')return json({account_id:'200',campaign_id:'1001',status:'PAUSED'});
  throw new Error(path);
 };
 const campaign=await metaCreate(config,account,metaCreateInput({level:'campaign',name:'Oferta',objective:'OUTCOME_SALES',special_categories:[]}),fetcher);
 assert.equal(campaign.id,'1001');
 const set=await metaCreate(config,account,metaCreateInput({level:'group',name:'Público BR',parent_id:campaign.id,countries:'BR',pixel_id:'701',budget_minor:1990}),fetcher);
 const ad=await metaCreate(config,account,metaCreateInput({level:'ad',name:'Criativo',parent_id:set.id,creative_type:'post',post_id:'50_297'}),fetcher);
 assert.deepEqual(requests.map(([path,body])=>[path,body.status]),[
  ['act_200/campaigns','PAUSED'],['act_200/adsets','PAUSED'],['act_200/ads','PAUSED']
 ]);
 assert.equal(ad.parent,set.id);
 assert.deepEqual(JSON.parse(requests[1][1].promoted_object),{pixel_id:'701',custom_event_type:'PURCHASE'});
 const creative=JSON.parse(requests[2][1].creative);
 assert.match(creative.url_tags,/utm_content=\{\{ad\.id\}\}/);
 assert.equal(creative.object_story_id,'50_297');
 await assert.rejects(metaCreate(config,'act_300',metaCreateInput({level:'ad',name:'Outro',parent_id:'1002',creative_id:'1003'}),fetcher),/não pertence à conta/);
});

test('Facebook Page ads are validated and created inline without an Instagram identity', async () => {
 const {metaCreateInput,metaCreate}=await management;
 const calls=[];
 const mock=async(input,init)=>{
  const path=new URL(input).pathname.replace('/v25.0/','');
  if(path==='1002')return json({id:'1002',account_id:'200',campaign_id:'1001',status:'PAUSED',destination_type:'WEBSITE'});
  assert.equal(path,'act_200/ads');
  const body=Object.fromEntries(init.body);
  calls.push(body);
  return json(body.execution_options?{success:true}:{id:'1025'});
 };
 const ad=metaCreateInput({level:'ad',name:'Imagem da Página',parent_id:'1002',creative_type:'image',facebook_only:true,
  page_id:'50',image_hash:'12'.repeat(16),headline:'Oferta',message:'Texto',cta:'LEARN_MORE',destination:'https://example.test/oferta'});
 assert.deepEqual(await metaCreate(config,account,ad,mock,{validateOnly:true}),{valid:true});
 const result=await metaCreate(config,account,ad,mock);
 assert.deepEqual(result,{level:'ad',id:'1025',parent:'1002',name:'Imagem da Página',status:'PAUSED'});
 assert.deepEqual(JSON.parse(calls[0].execution_options),['validate_only']);
 const creative=JSON.parse(calls[1].creative);
 assert.equal(creative.object_story_spec.page_id,'50');
 assert.equal(Object.hasOwn(creative.object_story_spec,'instagram_user_id'),false);
 assert.equal(creative.object_story_spec.link_data.image_hash,'12'.repeat(16));
});

test('placement repair is limited to the selected empty, paused set and preserves its audience', async () => {
 const {metaCreateInput,metaCreate}=await management;
 const calls=[];
 let hasAd=false,status='PAUSED';
 let targeting={publisher_platforms:['facebook','instagram'],instagram_positions:['stream'],facebook_positions:['feed'],geo_locations:{countries:['BR']},age_min:25};
 const mock=async(input,init)=>{
  const path=new URL(input).pathname.replace('/v25.0/','');
  if(path==='1002'&&init.method!=='POST')return json({id:'1002',account_id:'200',campaign_id:'1001',status,destination_type:'WEBSITE',targeting});
  if(path==='1002/ads')return json({data:hasAd?[{id:'1050'}]:[]});
  const payload=Object.fromEntries(init.body);
  calls.push([path,payload]);
  if(path==='1002'){targeting=JSON.parse(payload.targeting);return json({success:true});}
  return json(payload.execution_options?{success:true}:{id:'1025'});
 };
 const ad=metaCreateInput({level:'ad',name:'Imagem da Página',parent_id:'1002',creative_type:'image',facebook_only:true,adjust_empty_set:true,
  page_id:'50',image_hash:'12'.repeat(16),headline:'Oferta',cta:'LEARN_MORE',destination:'https://example.test/oferta'});
 hasAd=true;
 await assert.rejects(metaCreate(config,account,ad,mock),/pausado sem anúncios/);
 hasAd=false;status='ACTIVE';
 await assert.rejects(metaCreate(config,account,ad,mock),/pausado sem anúncios/);
 assert.equal(calls.length,0);
 status='PAUSED';
 assert.deepEqual(await metaCreate(config,account,ad,mock,{validateOnly:true}),{valid:true});
 assert.deepEqual(calls.map(([path])=>path),['act_200/ads']);
 assert.deepEqual(await metaCreate(config,account,ad,mock,{validateOnly:true,applyPlacements:true}),{valid:true,facebook_placements:true});
 assert.deepEqual(calls.map(([path])=>path),['act_200/ads','1002','act_200/ads']);
 assert.deepEqual(JSON.parse(calls[1][1].targeting),{publisher_platforms:['facebook'],facebook_positions:['feed'],geo_locations:{countries:['BR']},age_min:25});
 assert.deepEqual(JSON.parse(calls[2][1].execution_options),['validate_only']);
 assert.equal((await metaCreate(config,account,ad,mock)).id,'1025');
 assert.equal(calls.filter(([path])=>path==='1002').length,1);
});

test('Meta asset errors are recognized even when the provider used a generic permissions code', async () => {
 const {metaAssetWriteFailure}=await management;
 assert.equal(metaAssetWriteFailure({providerCode:200,publicDetail:'A conta de anúncios não tem acesso a esta conta do Instagram.'}),'meta_instagram_access');
 assert.equal(metaAssetWriteFailure({providerCode:200,providerSubcode:1815199}),'meta_instagram_access');
 assert.equal(metaAssetWriteFailure({providerCode:10,providerDetail:'The advertiser has no access to the Facebook Page.'}),'meta_page_access');
 assert.equal(metaAssetWriteFailure({providerCode:200,providerDetail:'Permission denied'}),null);
 assert.equal(metaAssetWriteFailure({providerCode:190,providerDetail:'Instagram access token is invalid'}),null);
});

test('when Meta requires an actor for a Facebook-only ad, retry only with the identity of its own Page', async () => {
 const {metaCreateInput,metaCreate,metaAssetWriteFailure}=await management;
 const posts=[];
 let matchingPage=true;
 const mock=async(input,init)=>{
  const url=new URL(input),path=url.pathname.replace('/v25.0/','');
  if(path==='1002')return json({id:'1002',account_id:'200',campaign_id:'1001',destination_type:'WEBSITE',targeting:{publisher_platforms:['facebook']}});
  if(path==='50')return json({id:matchingPage?'50':'51',connected_page_backed_instagram_account:{id:'440'}});
  if(path==='me/permissions')return json({data:[{permission:'ads_management',status:'granted'}]});
  const post=Object.fromEntries(init.body);
  assert.deepEqual(JSON.parse(post.execution_options),['validate_only']);
  if(path==='act_200/adcreatives')return Response.json({error:{code:200,error_subcode:1815199}},{status:400});
  assert.equal(path,'act_200/ads');
  const payload=JSON.parse(post.creative),spec=payload.object_story_spec;
  posts.push(payload);
  if(spec.instagram_user_id==='440')return json({success:true});
  return Response.json({error:{code:200,error_subcode:1815199,message:'Instagram access denied'}},{status:400});
 };
 const ad=metaCreateInput({level:'ad',name:'Anúncio',parent_id:'1002',page_id:'50',facebook_only:true,creative_type:'image',
  image_hash:'12'.repeat(16),headline:'Oferta',cta:'LEARN_MORE',destination:'https://example.test'});
 assert.deepEqual(await metaCreate(config,account,ad,mock,{validateOnly:true}),{valid:true});
 assert.equal(posts.length,3);
 assert.equal(posts[0].object_story_spec.instagram_user_id,undefined);
 assert.equal(posts[1].actor_id,'50');
 assert.equal(posts[1].object_story_spec.instagram_user_id,undefined);
 assert.equal(posts[2].object_story_spec.page_id,'50');
 assert.equal(posts[2].object_story_spec.instagram_user_id,'440');
 matchingPage=false;
 await assert.rejects(metaCreate(config,account,ad,mock,{validateOnly:true}),error=>metaAssetWriteFailure(error)==='meta_page_grant_missing');
 assert.equal(posts.length,5);
 assert.equal(posts[4].object_story_spec.instagram_user_id,undefined);
});

test('Meta edits only the chosen fields and rejects a replacement creative from another account', async () => {
 const {metaEditInput,metaEditSettings,metaEdit}=await management;
 const revision='f'.repeat(64);
 const sent=[];
 const mock=async(input,init)=>{
  const path=new URL(input).pathname.replace('/v25.0/','');
  if(init.method==='POST'){
   sent.push([path,Object.fromEntries(init.body)]);
   return json({success:true});
  }
  if(path==='1001')return json({id:path,account_id:'200',objective:'OUTCOME_SALES',name:'Campanha',lifetime_budget:'55000'});
  if(path==='1002')return json({id:path,account_id:'200',campaign_id:'1001',name:'Conjunto',start_time:'2030-10-01T06:00:00-0300',daily_budget:'11000'});
  if(path==='1003')return json({id:path,account_id:'200',adset_id:'1002',name:'Anúncio',creative:{id:'2200',name:'Imagem atual'}});
  if(path==='2201')return json({id:path,account_id:'200',status:'ACTIVE'});
  if(path==='2202')return json({id:path,account_id:'201',status:'ACTIVE'});
  throw new Error('unexpected path '+path);
 };
 for(const [level,entity_id,changes] of [
  ['campaign','1001',{name:'Venda',budget_minor:61000}],
  ['group','1002',{end:'2030-10-02T09:00:00.000Z'}],
  ['ad','1003',{creative_id:'2201'}]
 ]){
  const update=metaEditInput({level,entity_id,revision,...changes});
  const settings=await metaEditSettings(config,account,update,mock);
  assert.equal((await metaEdit(config,account,update,settings,mock)).id,entity_id);
 }
 const removed=metaEditInput({level:'ad',entity_id:'1003',revision,creative_id:'2202'});
 await assert.rejects(metaEdit(config,account,removed,await metaEditSettings(config,account,removed,mock),mock),/criativo disponível nesta conta/);
 await assert.rejects(metaEditSettings(config,'act_201',removed,mock),/não pertence à conta/);
 assert.deepEqual(sent,[
  ['1001',{name:'Venda',lifetime_budget:'61000'}],
  ['1002',{end_time:'2030-10-02T09:00:00.000Z'}],
  ['1003',{creative:'{"creative_id":"2201"}'}]
 ]);
});

test('a rejected deep copy keeps the destination campaign and reuses the original approved creative', async () => {
 const {metaCopyInput,metaCopy,advanceMetaCopy}=await management;
 const posts=[];
 const denied=()=>Response.json({error:{code:200,error_subcode:1815199}},{status:400});
 const fetcher=async(url,init)=>{
  const path=new URL(url).pathname.replace('/v25.0/','');
  if(init.method==='POST'){
   const data=Object.fromEntries(init.body);
   posts.push([path,data]);
   if(path==='1002/copies')return data.deep_copy==='true'?denied():json({copied_adset_id:'2002'});
   if(path==='1003/copies')return denied();
   if(path==='act_200/ads')return json({id:'2003'});
  }
  if(path==='1001')return json({id:path,account_id:'200',objective:'OUTCOME_SALES'});
  if(path==='1002'||path==='2002')return json({id:path,account_id:'200',campaign_id:'1001',name:'Conjunto'});
  if(path==='1002/ads')return json({data:[{id:'1003',status:'ACTIVE'},{id:'1004',status:'ARCHIVED'}],summary:{total_count:2}});
  if(path==='1003')return json({id:path,account_id:'200',adset_id:'1002',name:'Anúncio',creative:{id:'3001'},tracking_specs:[{action_type:['offsite_conversion']}],conversion_domain:'example.test'});
  throw new Error(path);
 };
 const group=await metaCopy(config,account,metaCopyInput({level:'group',entity_id:'1002',parent_id:'1001',deep:true}),fetcher);
 assert.equal(group.parent,'1001');
 assert.equal(group.copy_plan.tasks.length,1);
 assert.deepEqual(posts.map(([path,body])=>[path,body.deep_copy,body.campaign_id]),[['1002/copies','true','1001'],['1002/copies','false','1001']]);
 const completed=await advanceMetaCopy(config,account,group,fetcher);
 assert.equal(completed.state,'done');
 assert.deepEqual(posts[2],['act_200/ads',{name:'Anúncio',adset_id:'2002',creative:'{"creative_id":"3001"}',status:'PAUSED',tracking_specs:'[{"action_type":["offsite_conversion"]}]',conversion_domain:'example.test'}]);
 const single=await metaCopy(config,account,metaCopyInput({level:'ad',entity_id:'1003'}),fetcher);
 assert.equal(single.parent,'1002');
 assert.equal(posts.at(-1)[1].name,'Anúncio — Cópia');
 assert.equal(posts.at(-1)[1].status,'PAUSED');
 const ambiguous=async(url,init)=>init.method==='POST'?Response.json({error:{code:200,error_subcode:1815199}},{status:503}):fetcher(url,init);
 await assert.rejects(metaCopy(config,account,metaCopyInput({level:'group',entity_id:'1002',deep:true}),ambiguous),error=>error.providerStatus===503);
 assert.equal(posts.length,5);
});

test('a large paused copy plans child sets and keeps asynchronous status scoped to the copy', async () => {
 const {metaCopyInput,metaCopy,advanceMetaCopy}=await management;
 const writes=[];
 const fetcher=async(input,init)=>{
  const path=new URL(input).pathname.replace('/v25.0/','');
  if(init.method==='POST'){
   const body=Object.fromEntries(init.body);writes.push([path,body]);
   if(path==='1001/copies')return json({copied_campaign_id:'5001'});
   if(path==='act_200/async_batch_requests')return json({id:'9001'});
  }
  if(path==='1001/ads')return json({data:[],summary:{total_count:91}});
  if(path==='1001/adsets')return json({data:[{id:'1002',status:'PAUSED'},{id:'1003',status:'ARCHIVED'}]});
  if(['1001','5001','1002'].includes(path))return json({account_id:'200',name:'Origem',status:'ACTIVE'});
  if(path==='1002/ads')return json({data:[],summary:{total_count:12}});
  if(path==='9001/requests')return json({data:[{status:'SUCCESS',result:{copied_adset_id:'5002'}}]});
  throw new Error(path);
 };
 const root=await metaCopy(config,account,metaCopyInput({level:'campaign',entity_id:'1001'}),fetcher);
 assert.equal(root.id,'5001');
 assert.equal(writes[0][1].deep_copy,'false');
 assert.equal(writes[0][1].status_option,'PAUSED');
 assert.equal(root.copy_plan.tasks.length,1);
 const pending=await advanceMetaCopy(config,account,root,fetcher);
 assert.equal(pending.state,'pending');
 const child=new URLSearchParams(JSON.parse(writes[1][1].adbatch)[0].body);
 assert.equal(child.get('campaign_id'),'5001');
 assert.equal(child.get('status_option'),'PAUSED');
 const done=await advanceMetaCopy(config,account,pending.result,fetcher);
 assert.equal(done.state,'done');
 assert.equal(done.result.id,'5001');
 assert.equal(writes.length,2);
});

test('creative assessment requires compatible benchmarks and samples before recommending a change', () => {
 const window={};
 vm.runInNewContext(fs.readFileSync(require.resolve('../tracking-campaign-manager.js'),'utf8'),{window});
 const {performance}=window.MagemindCampaignManager;
 const ad={entity_id:'1',account_id:'act_200',account_currency:'BRL',network_purchases:0,spend_minor:4000,impressions:1000,link_clicks:28};
 const peers=[{entity_id:'2',account_id:'act_200',network_purchases:5,spend_minor:8000},{entity_id:'3',account_id:'act_900',network_purchases:1000,spend_minor:100}];
 assert.equal(performance(ad,peers,String).tone,'attention');
 assert.equal(performance({...ad,impressions:30},peers,String).tone,'neutral');
 assert.equal(performance({...ad,network_purchases:4},peers,String).tone,'good');
 assert.equal(performance(ad,[peers[1]],String).tone,'neutral');
});
