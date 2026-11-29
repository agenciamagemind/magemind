import { metaAttribution, metaPurchaseAmount, metaRead } from './adapters.mjs';
import { SCALES } from './contracts.mjs';

const ids = /^\d{1,40}$/;
const accountIds = /^act_\d{1,24}$/;
const levels = { campaign: 'campaigns', group: 'adsets', ad: 'ads' };
const copiedFields = { campaign: 'copied_campaign_id', group: 'copied_adset_id', ad: 'copied_ad_id' };
const objectives = ['OUTCOME_SALES', 'OUTCOME_TRAFFIC', 'OUTCOME_LEADS', 'OUTCOME_ENGAGEMENT', 'OUTCOME_AWARENESS', 'OUTCOME_APP_PROMOTION'];
const categories = ['CREDIT', 'EMPLOYMENT', 'HOUSING', 'ISSUES_ELECTIONS_POLITICS', 'FINANCIAL_PRODUCTS_SERVICES'];
const optimization = {
  OUTCOME_SALES: ['OFFSITE_CONVERSIONS', 'VALUE'], OUTCOME_TRAFFIC: ['LANDING_PAGE_VIEWS', 'LINK_CLICKS'],
  OUTCOME_LEADS: ['OFFSITE_CONVERSIONS'], OUTCOME_ENGAGEMENT: ['POST_ENGAGEMENT'], OUTCOME_AWARENESS: ['REACH', 'IMPRESSIONS']
};
const pixelGoals = ['OFFSITE_CONVERSIONS', 'VALUE'];
const campaignTags = 'utm_source={{site_source_name}}&utm_medium=paid_social&utm_campaign={{campaign.id}}&utm_term={{adset.id}}&utm_content={{ad.id}}';
const campaignFind = 'id,account_id,name,objective,status,daily_budget,lifetime_budget,special_ad_categories';
const groupFind = 'id,account_id,name,campaign_id,status,daily_budget,lifetime_budget,destination_type,optimization_goal,promoted_object';

export class MetaInputError extends Error {}

const label = (value, caption = 'nome') => {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 160 || /[\u0000-\u001f]/.test(name)) throw new MetaInputError('Informe um ' + caption + ' válido, com até 160 caracteres.');
  return name;
};
const id = (value, message = 'Selecione um item da conta de anúncios.') => {
  if (typeof value !== 'string' || !ids.test(value)) throw new MetaInputError(message);
  return value;
};
const date = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
};
const cash = amount => {
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0) throw new MetaInputError('Informe um orçamento válido na moeda da conta.');
  return amount;
};
const countryList = v => [...new Set(String(v ?? '').toUpperCase().split(/[\s,;]+/).filter(Boolean))];
const countries = value => {
  const items = countryList(value);
  if (!items.length || items.length > 30 || items.some(item => !/^[A-Z]{2}$/.test(item))) throw new MetaInputError('Informe países pelo código de duas letras, como BR, US ou PT.');
  return items;
};
const safeHttps = value => {
  if (typeof value !== 'string' || value.length > 2000) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url : null;
  } catch { return null; }
};

export function metaCreateInput(input) {
  const { level } = input;
  if (!Object.hasOwn(levels, level)) throw new MetaInputError('Escolha o tipo de item que deseja criar.');
  const base = {level, name: label(input.name)};
  if (level === 'campaign') {
    if (!objectives.includes(input.objective)) throw new MetaInputError('Selecione um objetivo da Meta.');
    if (!Array.isArray(input.special_categories) || input.special_categories.some(item => !categories.includes(item))) {
      throw new MetaInputError('Selecione uma categoria especial da Meta.');
    }
    return {...base, objective:input.objective, special_categories:[...new Set(input.special_categories)],
      special_countries:input.special_categories.length ? countries(input.special_countries) : [],
      daily_budget:input.budget_minor == null ? null : cash(input.budget_minor)};
  }
  const parent = id(input.parent_id, 'Selecione o item pai nesta conta.');
  if (level === 'group') {
    const start = input.start ? date(input.start) : null, end = input.end ? date(input.end) : null;
    if ((input.start && !start) || (input.end && !end) || (end && Date.parse(end) <= Math.max(Date.now(), Date.parse(start) || 0))) {
      throw new MetaInputError('Confira as datas de início e término do conjunto.');
    }
    if (input.budget_type === 'lifetime' && !end) throw new MetaInputError('Informe o término para usar orçamento total.');
    return {...base,parent, countries:countries(input.countries), start, end,
      budget_type:input.budget_type==='lifetime'?'lifetime':'daily',
      budget_minor:input.budget_minor == null ? null : cash(input.budget_minor),
      optimization: typeof input.optimization === 'string' ? input.optimization : '',
      pixel_id:input.pixel_id ? id(input.pixel_id, 'Informe um ID de pixel válido para o conjunto.') : null};
  }
  if (input.creative_type === 'post') {
    if (typeof input.post_id !== 'string' || !/^\d{1,40}_\d{1,40}$/.test(input.post_id)) {
      throw new MetaInputError('Informe o ID da publicação no formato ID da Página_ID da publicação.');
    }
    return {...base,parent,post_id:input.post_id};
  }
  if (input.creative_type === 'image') {
    const destination = safeHttps(input.destination);
    if (!destination) throw new MetaInputError('Informe o endereço HTTPS da página de destino.');
    if (typeof input.image_hash !== 'string' || !/^[a-f0-9]{32}$/i.test(input.image_hash)) throw new MetaInputError('Selecione uma imagem da biblioteca da conta.');
    if (!['SHOP_NOW','LEARN_MORE','SIGN_UP','CONTACT_US','GET_OFFER','APPLY_NOW'].includes(input.cta)) throw new MetaInputError('Selecione uma chamada para ação.');
    return {...base,parent,page_id:id(input.page_id,'Informe o ID da Página do Facebook.'),image_hash:input.image_hash,
      destination:destination.href,headline:label(input.headline,'título'),message:String(input.message??'').trim().slice(0,5000),cta:input.cta};
  }
  return {...base,parent,creative_id:id(input.creative_id, 'Selecione um criativo existente na conta.')};
}

export function metaCopyInput(input) {
  if (!Object.hasOwn(levels,input.level)) throw new MetaInputError('Selecione o nível que deseja duplicar.');
  return {level:input.level,entity:id(input.entity_id),deep:input.level!=='ad'&&input.deep!==false,
    suffix:input.suffix ? ' '+label(input.suffix,'sufixo') : ' — Cópia',
    parent:input.parent_id && input.level!=='campaign' ? id(input.parent_id) : null};
}

export async function metaManagementPost(config,path,fields,fetcher=fetch) {
  if (!/^(?:act_\d{1,24}\/(?:campaigns|adsets|ads|adcreatives|async_batch_requests)|\d{1,40}\/copies)$/.test(path) ||
      !/^v\d+\.\d+$/.test(config.version) || !config.access_token) throw new MetaInputError('A operação solicitada está indisponível.');
  const body = new URLSearchParams(Object.entries(fields).map(([key,value])=>[key,typeof value==='object'?JSON.stringify(value):String(value)]));
  const response = await fetcher('https://graph.facebook.com/'+config.version+'/'+path,
    {method:'POST',headers:{Authorization:'Bearer '+config.access_token,'Content-Type':'application/x-www-form-urlencoded'},
      body,redirect:'error',signal:AbortSignal.timeout(17000)});
  const data = await response.json().catch(()=>null);
  if (response.ok&&!data?.error&&data) return data;
  const code = Number(data?.error?.code||0);
  const err = new Error(response.status===429||[4,17,32,613,80000,80004].includes(code)?'rate_limit':
    code===190||response.status===401?'token_revoked':'meta_management_failed');
  err.providerCode=code;err.providerStatus=response.status;err.providerSubcode=Number(data?.error?.error_subcode||0);
  err.providerDetail=String(data?.error?.message||'').replaceAll(config.access_token,'[redacted]').slice(0,240);
  const permittedMessage=String(data?.error?.error_user_msg||'').replaceAll(config.access_token,'[redacted]').replace(/(?:access_token|appsecret_proof)=[^&\s]+/gi,'[redacted]');
  err.publicDetail=permittedMessage.slice(0,260);
  throw err;
}

async function ownedObject(config, account, entity, fields, fetcher) {
  const node=await metaRead(config,id(entity),{fields},fetcher);
  if (String(node.account_id)!==account.slice(4)) throw new MetaInputError('O item não pertence à conta selecionada.');
  if (['DELETED','ARCHIVED'].includes(node.status)) throw new MetaInputError('Selecione um item que esteja ativo ou pausado.');
  return node;
}

export async function metaCreationOptions(config,account,level,fetcher=fetch){
  const list=async(edge,fields)=>{
    try {
      const result=await metaRead(config,account+'/'+edge,{fields,limit:'100'},fetcher);
      return (Array.isArray(result.data)?result.data:[]).filter(item=>ids.test(item.id)||/^[a-f0-9]{32}$/i.test(item.hash))
        .map(item=>({id:item.id,name:String(item.name||item.id||item.hash).slice(0,160),hash:item.hash}));
    } catch (error) {
      if ([10,100,200].includes(error.providerCode)) return [];
      throw error;
    }
  };
  if (level==='group') return {pixels:await list('adspixels','id,name')};
  if (level==='ad') {
    const [creatives,images]=await Promise.all([list('adcreatives','id,name'),list('adimages','hash,name')]);
    return {creatives,images};
  }
  return {};
}

export async function metaCreate(config,account,request,fetcher=fetch) {
  const {level,name}=request;
  const fields={name,status:'PAUSED'};
  let creativeId=null;
  if (!accountIds.test(account)) throw new MetaInputError('Selecione uma conta de anúncios válida.');
  if (level==='campaign') {
    Object.assign(fields,{objective:request.objective,buying_type:'AUCTION',special_ad_categories:request.special_categories});
    if(request.special_countries.length)fields.special_ad_category_country=request.special_countries;
    if(request.daily_budget)Object.assign(fields,{daily_budget:request.daily_budget,bid_strategy:'LOWEST_COST_WITHOUT_CAP'});
    else fields.is_adset_budget_sharing_enabled=false;
  } else if (level==='group') {
    const campaign=await ownedObject(config,account,request.parent,campaignFind,fetcher);
    const supported=optimization[campaign.objective]||[];
    if(!supported.length)throw new MetaInputError('Este objetivo exige configuração adicional na Meta. Duplique um conjunto já configurado para reutilizá-lo.');
    const goal=request.optimization || supported[0];
    if(!supported.includes(goal))throw new MetaInputError('A otimização escolhida não combina com o objetivo desta campanha.');
    if(pixelGoals.includes(goal)&&!request.pixel_id)throw new MetaInputError('Selecione o pixel para otimizar conversões no site.');
    const campaignBudget=Number(campaign.daily_budget||campaign.lifetime_budget)>0;
    if(!campaignBudget&&!request.budget_minor)throw new MetaInputError('Informe o orçamento do conjunto. A campanha não tem orçamento próprio.');
    if(campaignBudget&&request.budget_minor)throw new MetaInputError('O orçamento já é definido na campanha. Deixe o orçamento do conjunto em branco.');
    Object.assign(fields,{campaign_id:request.parent,billing_event:'IMPRESSIONS',optimization_goal:goal,
      targeting:{geo_locations:{countries:request.countries},targeting_automation:{advantage_audience:0}}});
    if(!campaignBudget)Object.assign(fields,{[request.budget_type+'_budget']:request.budget_minor,bid_strategy:'LOWEST_COST_WITHOUT_CAP'});
    if (pixelGoals.includes(goal)) {
      fields.destination_type='WEBSITE';
      fields.promoted_object={pixel_id:request.pixel_id,custom_event_type:campaign.objective==='OUTCOME_LEADS'?'LEAD':'PURCHASE'};
    }
    if (campaign.objective==='OUTCOME_TRAFFIC') fields.destination_type='WEBSITE';
    if(request.start)fields.start_time=request.start;
    if(request.end)fields.end_time=request.end;
  } else {
    await ownedObject(config,account,request.parent,groupFind,fetcher);
    creativeId=request.creative_id;
    if(!creativeId){
      const creative={name,url_tags:campaignTags};
      if(request.post_id) creative.object_story_id=request.post_id;
      else creative.object_story_spec={page_id:request.page_id,link_data:{image_hash:request.image_hash,
        link:request.destination,name:request.headline,message:request.message,
        call_to_action:{type:request.cta,value:{link:request.destination}}}};
      creativeId=(await metaManagementPost(config,account+'/adcreatives',creative,fetcher)).id;
      if(!ids.test(creativeId))throw new Error('meta_update_unconfirmed');
    }
    Object.assign(fields,{adset_id:request.parent,creative:{creative_id:creativeId}});
  }
  try {
    const result=await metaManagementPost(config,account+'/'+levels[level],fields,fetcher);
    if(!ids.test(result.id))throw new Error('meta_update_unconfirmed');
    return {id:String(result.id),level,parent:request.parent||null,name,status:'PAUSED'};
  } catch(error) {
    if(creativeId&&!request.creative_id)error.savedCreativeId=String(creativeId);
    throw error;
  }
}

function copyResult(result,level){
  let payload=result;
  for(let i=0;i<3;i++){
    if(typeof payload==='string'){try{payload=JSON.parse(payload);}catch{return null;}}
    if(ids.test(payload?.[copiedFields[level]]))return String(payload[copiedFields[level]]);
    const entry=payload?.ad_object_ids?.find?.(item=>item.ad_object_type==={campaign:'campaign',group:'ad_set',ad:'ad'}[level]);
    if(ids.test(entry?.copied_id))return String(entry.copied_id);
    payload=payload?.body??payload?.data??payload?.response;
  }
  return null;
}

export async function metaCopy(config,account,request,fetcher=fetch){
  const {level,entity,deep,parent,suffix}=request;
  const entityFields={campaign:campaignFind,group:groupFind,ad:'id,account_id,name,status,adset_id'};
  const original=await ownedObject(config,account,entity,entityFields[level],fetcher);
  if(parent)await ownedObject(config,account,parent,level==='group'?campaignFind:groupFind,fetcher);
  const rename_options=suffix?{rename_strategy:'ONLY_TOP_LEVEL_RENAME',rename_suffix:suffix}:{rename_strategy:'NO_RENAME'};
  const fields={status_option:'PAUSED',rename_options};
  if (level!=='ad') fields.deep_copy=deep;
  if(parent)fields[level==='group'?'campaign_id':'adset_id']=parent;
  const result={level,name:String(original.name||'')+suffix,parent:parent||(level==='group'?original.campaign_id:level==='ad'?original.adset_id:null),status:'PAUSED'};
  if (deep) {
    const children=await metaRead(config,entity+'/ads',{fields:'id',limit:'52',summary:'true'},fetcher);
    const count=Number(children.summary?.total_count??children.data?.length??0);
    if(count>51 || children.paging?.next && !children.summary?.total_count){
      const kind=level==='campaign'?'group':'ad';
      const sources=await copyTreeItems(config,entity,kind,fetcher);
      const target=copyResult(await metaManagementPost(config,entity+'/copies',{...fields,deep_copy:false},fetcher),level);
      if(!target)throw new Error('meta_update_unconfirmed');
      return {...result,id:target,copy_plan:{tasks:sources.map(entity=>({entity,level:kind,parent:target,deep:kind==='group',suffix:''})),failed:0}};
    }
    if(count>3){
      return {...result,provider_request:await submitCopies(config,account,[{entity,fields}],fetcher)};
    }
  }
  const copied=copyResult(await metaManagementPost(config,entity+'/copies',fields,fetcher),level);
  if(!copied)throw new Error('meta_update_unconfirmed');
  return {...result,id:copied};
}

async function copyTreeItems(config,entity,level,fetcher){
  const sources=new Set(),cursors=new Set();
  let after;
  do{
    const page=await metaRead(config,entity+'/'+levels[level],{fields:'id,status',limit:'100',...(after?{after}:{})},fetcher);
    if(!Array.isArray(page.data))throw new Error('Invalid Meta copy tree');
    for(const row of page.data)if(ids.test(row.id)&&!['DELETED','ARCHIVED'].includes(row.status)) sources.add(String(row.id));
    after=page.paging?.next&&page.paging?.cursors?.after;
    if(after&&cursors.has(after))throw new Error('Repeated Meta copy cursor');
    if(after)cursors.add(after);
  }while(after);
  return [...sources];
}

async function submitCopies(config,account,items,fetcher){
  const adbatch=items.map(({entity,fields},index)=>({method:'POST',name:'copy_'+index,relative_url:entity+'/copies',
    body:new URLSearchParams(Object.entries(fields).map(([key,value])=>[key,typeof value==='object'?JSON.stringify(value):String(value)])).toString()}));
  const batch=await metaManagementPost(config,account+'/async_batch_requests',{name:'Magemind - cópia pausada',adbatch},fetcher);
  if(!ids.test(batch.id))throw new Error('meta_update_unconfirmed');
  return String(batch.id);
}

const copyPending=new Set(['INITIAL','IN_PROGRESS','PENDING_DEPENDENCY','PROCESS_BY_AD_ASYNC_ENGINE','PROCESS_BY_EVENT_PROCESSOR']);
export async function metaCopyProgress(config, previous, fetcher=fetch){
  const status=await metaRead(config,id(previous.provider_request)+'/requests',{fields:'status,result',limit:'10'},fetcher);
  const row=status.data?.[0];
  if(!row || copyPending.has(row.status))return null;
  const copied=copyResult(row.result,previous.level);
  if(row.status!=='SUCCESS')throw new MetaInputError('A Meta recusou a cópia da estrutura. Confira os anúncios vinculados e tente uma cópia menor.');
  if(!copied)throw new Error('meta_update_unconfirmed');
  const {provider_request,...ready}=previous;
  return {...ready,id:copied};
}

export async function advanceMetaCopy(config,account,previous,fetcher=fetch){
  const {copy_plan:plan,...root}=previous;
  const tasks=[...plan.tasks];
  let failed=plan.failed,active=plan.active;
  if(active){
    const status=await metaRead(config,id(active.id)+'/requests',{fields:'status,result',limit:'50'},fetcher);
    const data=status.data||[];
    if(data.length<active.count||data.some(row=>copyPending.has(row.status)))return {state:'pending',result:previous};
    failed+=data.filter(row=>row.status!=='SUCCESS').length;
    if(data.some(row=>row.status==='SUCCESS'&&!copyResult(row.result,active.level)))throw new Error('meta_update_unconfirmed');
    active=null;
  }
  if(tasks.length && tasks[0].level==='ad'){
    const nextLevel=tasks.findIndex(task=>task.level!=='ad');
    const ads=tasks.splice(0,Math.min(20,nextLevel===-1?tasks.length:nextLevel));
    const adbatch=ads.map(task=>({entity:task.entity,fields:{adset_id:task.parent,status_option:'PAUSED',rename_options:{rename_strategy:'NO_RENAME'}}}));
    active={id:await submitCopies(config,account,adbatch,fetcher),count:ads.length,level:'ad'};
  }else if(tasks.length){
    const task=tasks.shift();
    try{
      const result=await metaCopy(config,account,task,fetcher);
      if(result.copy_plan)tasks.unshift(...result.copy_plan.tasks);
      if(result.provider_request)active={id:result.provider_request,count:1,level:'group'};
    }catch(error){
      if(error instanceof MetaInputError||error?.providerCode===100&&error?.providerStatus<500)failed++;
      else throw error;
    }
  }
  if(tasks.length||active)return {state:'pending',result:{...root,copy_plan:{tasks,active,failed}}};
  return {state:failed?'failed':'done',result:root,
    message:failed?'A estrutura foi criada pausada. A Meta recusou '+failed+(failed===1?' item vinculado.':' itens vinculados.'):null};
}

function media(value){
  const url=safeHttps(value);
  return url&&/(^|\.)(fbcdn\.net|cdninstagram\.com|facebook\.com)$/.test(url.hostname)?url.href:null;
}

export async function metaCreativeDetail(config,account,entity,range,currency,fetcher=fetch){
  const ad=await ownedObject(config,account,entity,
    'id,account_id,name,configured_status,status,effective_status,campaign_id,adset_id,created_time,updated_time,creative{id,name,title,body,thumbnail_url,image_url,object_type,object_story_id,effective_object_story_id,link_url,video_id,url_tags,call_to_action_type,object_story_spec,asset_feed_spec}',fetcher);
  const c=ad.creative||{},spec=c.object_story_spec||{},story=spec.link_data||spec.video_data||spec.photo_data||spec.template_data||{};
  const text=value=>typeof value==='string'?value.slice(0,2000):null;
  const details={id:c.id||null,name:text(c.name),type:text(c.object_type),title:text(c.title||story.name||story.title),
    body:text(c.body||story.message),media:media(c.image_url)||media(c.thumbnail_url)||media(story.image_url),
    url:safeHttps(c.link_url||story.link||story.call_to_action?.value?.link)?.href||null,cta:text(c.call_to_action_type||story.call_to_action?.type),
    video_id:text(c.video_id||story.video_id),post_id:text(c.effective_object_story_id||c.object_story_id),tags:text(c.url_tags),
    created_at:text(ad.created_time),updated_at:text(ad.updated_time),effective_status:text(ad.effective_status),
    variations:(c.asset_feed_spec?.bodies||[]).slice(0,12).map(item=>text(item.text)).filter(Boolean)};
  if(!range)return {creative:details};
  const params={time_range:JSON.stringify({since:range.from,until:range.to}),...metaAttribution,
    fields:'spend,impressions,clicks,inline_link_clicks,reach,frequency,actions,action_values,video_play_actions,video_p50_watched_actions',limit:'1'};
  try{
    const report=(await metaRead(config,entity+'/insights',params,fetcher)).data?.[0];
    if(!report)return {creative:details};
    const action=key=>Number((report.actions||[]).find(item=>item.action_type===key)?.value||0);
    const spend=Math.round(Number(report.spend)*10**(SCALES[currency]??2));
    return {creative:details,metrics:{spend_minor:spend,impressions:Number(report.impressions),clicks:Number(report.clicks),
      reach:Number(report.reach),link_clicks:Number(report.inline_link_clicks),frequency:Number(report.frequency),
      network_purchases:metaPurchaseAmount(report.actions)??0,purchase_value_minor:Math.round((metaPurchaseAmount(report.action_values)??0)*10**(SCALES[currency]??2)),
      add_to_cart:Math.max(action('omni_add_to_cart'),action('add_to_cart'),action('offsite_conversion.fb_pixel_add_to_cart')),
      checkout_start:Math.max(action('omni_initiated_checkout'),action('initiate_checkout'),action('offsite_conversion.fb_pixel_initiate_checkout')),
      video_plays:Number(report.video_play_actions?.[0]?.value||0),video_half:Number(report.video_p50_watched_actions?.[0]?.value||0)}};
  }catch{return {creative:details};}
}
