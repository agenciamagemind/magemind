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
  ['act_200/campaigns','PAUSED'],['act_200/adsets','PAUSED'],['act_200/adcreatives',undefined],['act_200/ads','PAUSED']
 ]);
 assert.equal(ad.parent,set.id);
 assert.deepEqual(JSON.parse(requests[1][1].promoted_object),{pixel_id:'701',custom_event_type:'PURCHASE'});
 assert.match(requests[2][1].url_tags,/utm_content=\{\{ad\.id\}\}/);
 assert.equal(JSON.parse(requests[3][1].creative).creative_id,'1003');
 await assert.rejects(metaCreate(config,'act_300',metaCreateInput({level:'ad',name:'Outro',parent_id:'1002',creative_id:'1003'}),fetcher),/não pertence à conta/);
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
