import { metaAttribution, metaPurchaseAmount, metaRead, metaThumbnail } from './adapters.mjs';
import { SCALES } from './contracts.mjs';

const ids = /^\d{1,40}$/;
const accountIds = /^act_\d{1,24}$/;
const levels = { campaign: 'campaigns', group: 'adsets', ad: 'ads' };
const copiedFields = { campaign: 'copied_campaign_id', group: 'copied_adset_id', ad: 'copied_ad_id' };
const objectives = ['OUTCOME_SALES', 'OUTCOME_TRAFFIC', 'OUTCOME_LEADS', 'OUTCOME_ENGAGEMENT', 'OUTCOME_AWARENESS', 'OUTCOME_APP_PROMOTION'];
const categories = ['CREDIT', 'EMPLOYMENT', 'HOUSING', 'ISSUES_ELECTIONS_POLITICS', 'FINANCIAL_PRODUCTS_SERVICES'];
const siteGoals = ['LANDING_PAGE_VIEWS','LINK_CLICKS','IMPRESSIONS','REACH'];
const optimization = {
  OUTCOME_SALES: ['OFFSITE_CONVERSIONS','VALUE',...siteGoals], OUTCOME_TRAFFIC: siteGoals,
  OUTCOME_LEADS: ['OFFSITE_CONVERSIONS',...siteGoals], OUTCOME_ENGAGEMENT: ['POST_ENGAGEMENT','OFFSITE_CONVERSIONS',...siteGoals],
  OUTCOME_AWARENESS: ['REACH','IMPRESSIONS','AD_RECALL_LIFT']
};
const pixelGoals = ['OFFSITE_CONVERSIONS', 'VALUE'];
const messagingDestinations = ['MESSENGER','WHATSAPP','INSTAGRAM_DIRECT'];
const placements = ['facebook','instagram','messenger','audience_network'];
const eventTypes = ['PURCHASE','LEAD','ADD_TO_CART','INITIATED_CHECKOUT','CONTENT_VIEW','COMPLETE_REGISTRATION'];
const bidStrategies = ['LOWEST_COST_WITHOUT_CAP','LOWEST_COST_WITH_BID_CAP','COST_CAP'];
const callsToAction = ['SHOP_NOW','LEARN_MORE','SIGN_UP','CONTACT_US','GET_OFFER','APPLY_NOW','SEND_MESSAGE','WHATSAPP_MESSAGE','INSTALL_MOBILE_APP','DOWNLOAD'];
const campaignTags = 'utm_source={{site_source_name}}&utm_medium=paid_social&utm_campaign={{campaign.id}}&utm_term={{adset.id}}&utm_content={{ad.id}}';
const campaignFind = 'id,account_id,name,objective,status,daily_budget,lifetime_budget,special_ad_categories';
const groupFind = 'id,account_id,name,campaign_id,status,configured_status,daily_budget,lifetime_budget,destination_type,optimization_goal,promoted_object,targeting';
const editBase = 'id,account_id,name,status,configured_status';
const editFields = {
  campaign:editBase+',objective,daily_budget,lifetime_budget',
  group:editBase+',campaign_id,daily_budget,lifetime_budget,start_time,end_time',
  ad:editBase+',adset_id,creative{id,name}'
};

export class MetaInputError extends Error {}

export function metaAssetWriteFailure(error) {
  if(Number(error?.providerSubcode)===1815199){
    return error.pageGrantMissing?'meta_page_grant_missing':error.pageIdentityOnly?'meta_page_identity_denied':'meta_instagram_access';
  }
  if(![10,100,200,283,294].includes(Number(error?.providerCode)))return null;
  const detail=[error.providerDetail,error.publicDetail].filter(Boolean).join(' ');
  if(/instagram/i.test(detail))return 'meta_instagram_access';
  if(/\b(?:page|página)\b/i.test(detail)&&/permission|access|permiss|acesso|autoriza/i.test(detail))return 'meta_page_access';
  return null;
}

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
const optionalId=(value,caption)=>value?id(value,caption):null;
const imageHash=value=>{
  if(typeof value!=='string'||!/^[a-f0-9]{32}$/i.test(value))throw new MetaInputError('Selecione uma imagem da biblioteca da conta.');
  return value;
};
const optionalText=(value,length)=>typeof value==='string'?value.trim().slice(0,length):'';
const dateWindow=(input)=>{
  const start=input.start?date(input.start):null,end=input.end?date(input.end):null;
  if(input.start&&!start||input.end&&!end||end&&Date.parse(end)<=Math.max(Date.now(),Date.parse(start)||0)){
    throw new MetaInputError('Confira as datas de início e término.');
  }
  return {start,end};
};
function audienceInput(input) {
  const age_min=input.age_min==null?null:Number(input.age_min);
  const age_max=input.age_max==null?null:Number(input.age_max);
  const ages=[age_min,age_max].filter(value=>value!=null);
  if(ages.some(value=>!Number.isInteger(value)||value<18||value>65)||age_min&&age_max&&age_min>age_max){
    throw new MetaInputError('Confira o intervalo de idade, entre 18 e 65+.');
  }
  const platforms=input.publisher_platforms??[];
  if(!Array.isArray(platforms)||platforms.some(value=>!placements.includes(value)))throw new MetaInputError('Selecione posicionamentos disponibilizados pela Meta.');
  const gender=['male','female'].includes(input.gender)?input.gender:null;
  return {countries:countries(input.countries),age_min,age_max,gender,platforms:[...new Set(platforms)],
    advantage:input.advantage===true};
}

function allowedGoals(objective,destination){
  if(messagingDestinations.includes(destination)){
    if(objective==='OUTCOME_ENGAGEMENT'||objective==='OUTCOME_SALES'&&destination==='MESSENGER')return ['CONVERSATIONS','LINK_CLICKS'];
    return ['OUTCOME_TRAFFIC','OUTCOME_SALES'].includes(objective)?['LINK_CLICKS','IMPRESSIONS','REACH']:[];
  }
  if(destination==='ON_AD'&&objective==='OUTCOME_LEADS')return ['LEAD_GENERATION'];
  if(destination==='APP')return objective==='OUTCOME_APP_PROMOTION'?['APP_INSTALLS','LINK_CLICKS']:objective==='OUTCOME_TRAFFIC'?['LINK_CLICKS','REACH']:[];
  if(objective==='OUTCOME_ENGAGEMENT'&&destination==='ON_PAGE')return ['PAGE_LIKES'];
  if(objective==='OUTCOME_ENGAGEMENT'&&destination==='ON_VIDEO')return ['THRUPLAY'];
  if(objective==='OUTCOME_ENGAGEMENT'&&destination==='ON_POST')return ['POST_ENGAGEMENT','REACH'];
  return optimization[objective]||[];
}

function attributionWindow(input) {
  if(input.attribution_click==null&&input.attribution_view==null)return [];
  const windows=[];
  for(const [event_type,value] of [['IMPRESSION',input.attribution_view],['CLICK_THROUGH',input.attribution_click]]){
    const days=Number(value||0);
    if(!(event_type==='CLICK_THROUGH'?[0,1,7]:[0,1]).includes(days))throw new MetaInputError('Selecione uma janela de atribuição válida.');
    if(days)windows.push({event_type,window_days:days});
  }
  return windows;
}

export function metaCreateInput(input) {
  const { level } = input;
  if (!Object.hasOwn(levels, level)) throw new MetaInputError('Escolha o tipo de item que deseja criar.');
  const base = {level, name: label(input.name)};
  if (level === 'campaign') {
    if (!objectives.includes(input.objective)) throw new MetaInputError('Selecione um objetivo da Meta.');
    if (!Array.isArray(input.special_categories) || input.special_categories.some(item => !categories.includes(item))) {
      throw new MetaInputError('Selecione uma categoria especial da Meta.');
    }
    const budgetType=input.budget_type==='lifetime'?'lifetime':'daily';
    const budget=input.budget_minor==null?null:cash(input.budget_minor);
    const dateRange=budget&&budgetType==='lifetime'?dateWindow(input):{};
    if(budget&&budgetType==='lifetime'&&!dateRange.end)throw new MetaInputError('Informe o término para usar orçamento total.');
    return {...base, objective:input.objective, special_categories:[...new Set(input.special_categories)],
      special_countries:input.special_categories.length ? countries(input.special_countries) : [],
      budget_type:budgetType,budget_minor:budget, ...dateRange};
  }
  const parent = id(input.parent_id, 'Selecione o item pai nesta conta.');
  if (level === 'group') {
    const {start,end}=dateWindow(input);
    if (input.budget_type === 'lifetime' && !end) throw new MetaInputError('Informe o término para usar orçamento total.');
    const dest=input.destination_type||null;
    if(dest&&!['WEBSITE','ON_AD','ON_POST','ON_VIDEO','ON_PAGE','APP',...messagingDestinations].includes(dest))throw new MetaInputError('Selecione um local de conversão disponível.');
    const bidding=input.bid_strategy||bidStrategies[0];
    if(!bidStrategies.includes(bidding))throw new MetaInputError('Selecione uma estratégia de lance válida.');
    const bid=bidding===bidStrategies[0]?null:cash(input.bid_minor);
    return {...base,parent,audience:audienceInput(input),start,end,destination:dest,bidding,bid,
      budget_type:input.budget_type==='lifetime'?'lifetime':'daily',
      budget_minor:input.budget_minor == null ? null : cash(input.budget_minor),
      optimization: typeof input.optimization === 'string' ? input.optimization : '',
      pixel_id:optionalId(input.pixel_id,'Selecione um conjunto de dados.'),
      conversion_event:eventTypes.includes(input.conversion_event)?input.conversion_event:null,
      page_id:optionalId(input.page_id,'Selecione a Página do conjunto.'),
      app_id:optionalId(input.app_id,'Selecione um aplicativo da conta.'),
      app_store:safeHttps(input.app_store)?.href||null,
      attribution:attributionWindow(input)};
  }
  const instagram_user_id=optionalId(input.instagram_id,'Selecione um perfil do Instagram.');
  const facebookOnly=input.facebook_only===true;
  const adjustPlacements=input.adjust_empty_set===true;
  if(facebookOnly&&(instagram_user_id||input.creative_type==='instagram_post')||adjustPlacements&&!facebookOnly){
    throw new MetaInputError('Confira a identidade do Instagram e os posicionamentos antes de criar.');
  }
  const placementSelection={...(facebookOnly?{facebookOnly:true}:{}),...(adjustPlacements?{adjustPlacements:true}:{})};
  if (input.creative_type === 'post') {
    if (typeof input.post_id !== 'string' || !/^\d{1,40}_\d{1,40}$/.test(input.post_id)) {
      throw new MetaInputError('Selecione uma publicação disponível da Página.');
    }
    if(input.page_id&&input.post_id.split('_')[0]!==input.page_id)throw new MetaInputError('Selecione uma publicação da Página escolhida.');
    return {...base,parent,post_id:input.post_id,...(instagram_user_id?{instagram_user_id}:{}),...placementSelection};
  }
  if(input.creative_type==='instagram_post'){
    if(!instagram_user_id)throw new MetaInputError('Selecione um perfil do Instagram.');
    return {...base,parent,instagram_user_id,page_id:optionalId(input.page_id,'Selecione uma Página válida.'),source_instagram_media_id:id(input.post_id,'Selecione uma publicação do Instagram.')};
  }
  if (['image','video','carousel'].includes(input.creative_type)) {
    const destination = safeHttps(input.destination);
    const leadForm=optionalId(input.lead_form,'Selecione um formulário instantâneo.');
    if(input.destination&&!destination)throw new MetaInputError('Informe o endereço HTTPS da página de destino.');
    if (!callsToAction.includes(input.cta)) throw new MetaInputError('Selecione uma chamada para ação.');
    const asset=input.creative_type==='video'?{video_id:id(input.video_id,'Selecione um vídeo da biblioteca da conta.')}:
     input.creative_type==='carousel'?{carousel:carouselInput(input.carousel)}:{image_hash:imageHash(input.image_hash)};
    const url_tags=optionalText(input.url_tags,1500).replace(/^\?/, '');
    if(/[\r\n<>]|(?:access_token|appsecret_proof)=/i.test(url_tags))throw new MetaInputError('Confira os parâmetros de rastreamento da URL.');
    return {...base,parent,page_id:id(input.page_id,'Selecione a Página do Facebook.'),instagram_user_id,...asset,
      destination:destination?.href||null,headline:label(input.headline,'título'),message:optionalText(input.message,5000),cta:input.cta,leadForm,url_tags,...placementSelection};
  }
  if(adjustPlacements)throw new MetaInputError('Selecione uma Página ou publicação para criar apenas no Facebook.');
  return {...base,parent,creative_id:id(input.creative_id, 'Selecione um criativo existente na conta.')};
}

function carouselInput(entries){
  if(!Array.isArray(entries)||entries.length<2||entries.length>10)throw new MetaInputError('Selecione entre 2 e 10 imagens para o carrossel.');
  const result=[...new Set(entries.map(imageHash))];
  if(result.length!==entries.length)throw new MetaInputError('Escolha uma imagem diferente para cada cartão do carrossel.');
  return result;
}

export function metaCopyInput(input) {
  if (!Object.hasOwn(levels,input.level)) throw new MetaInputError('Selecione o nível que deseja duplicar.');
  return {level:input.level,entity:id(input.entity_id),deep:input.level!=='ad'&&input.deep!==false,
    suffix:input.suffix ? ' '+label(input.suffix,'sufixo') : ' — Cópia',
    parent:input.parent_id && input.level!=='campaign' ? id(input.parent_id) : null};
}

export async function metaManagementPost(config,path,fields,fetcher=fetch) {
  const keys=Object.keys(fields);
  const targetingUpdate=keys.length===1&&keys[0]==='targeting';
  const entityUpdate=ids.test(path)&&(targetingUpdate||keys.length>0&&keys.every(key=>['name','daily_budget','lifetime_budget','end_time','creative'].includes(key)));
  if ((!entityUpdate&&!/^(?:act_\d{1,24}\/(?:campaigns|adsets|ads|adcreatives|async_batch_requests)|\d{1,40}\/copies)$/.test(path)) ||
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
  err.providerStage=targetingUpdate?'placement':entityUpdate?'edit':path.split('/').at(-1);
  const redact=value=>String(value||'').replaceAll(config.access_token,'[redacted]').replace(/(?:access_token|appsecret_proof)=[^&\s]+/gi,'[redacted]');
  err.providerDetail=redact(data?.error?.message).slice(0,240);
  err.publicDetail=redact(data?.error?.error_user_msg).slice(0,260);
  throw err;
}

export function metaPublisherPlatforms(adSet){
  return Array.isArray(adSet.targeting?.publisher_platforms)?adSet.targeting.publisher_platforms.filter(value=>typeof value==='string'):[];
}

export async function canAdjustMetaAdSet(config,adSet,fetcher=fetch){
  if((adSet.configured_status||adSet.status)!=='PAUSED'||!adSet.targeting?.geo_locations)return false;
  const ads=await metaRead(config,id(adSet.id)+'/ads',{fields:'id',limit:'1'},fetcher);
  return Array.isArray(ads.data)&&ads.data.length===0;
}

async function useFacebookPlacements(config,account,adSet,fetcher){
  const current=metaPublisherPlatforms(adSet);
  if(current.length===1&&current[0]==='facebook')return;
  if(!await canAdjustMetaAdSet(config,adSet,fetcher))throw new MetaInputError('Use um conjunto pausado sem anúncios para ajustar os posicionamentos para Facebook.');
  const targeting={...adSet.targeting,publisher_platforms:['facebook']};
  for(const key of Object.keys(targeting)){
    if(key.startsWith('effective_')||key.endsWith('_positions')&&key!=='facebook_positions')delete targeting[key];
  }
  const result=await metaManagementPost(config,adSet.id,{targeting},fetcher);
  if(result.success!==true)throw new Error('meta_update_unconfirmed');
  const observed=await ownedObject(config,account,adSet.id,'id,account_id,status,targeting',fetcher);
  const selected=metaPublisherPlatforms(observed);
  if(selected.length!==1||selected[0]!=='facebook')throw new MetaInputError('A Meta ainda está aplicando os posicionamentos. Valide novamente em instantes.');
}

async function pageBackedIdentity(config,page,fetcher){
  const fields='id,connected_page_backed_instagram_account{id}';
  const pick=node=>String(node?.id)===page&&ids.test(node.connected_page_backed_instagram_account?.id)?String(node.connected_page_backed_instagram_account.id):null;
  const identity=pick(await metaRead(config,page,{fields},fetcher).catch(()=>null));
  if(identity)return {id:identity};
  const [pageNode,permissions]=await Promise.all([
    metaRead(config,page,{fields:'id,access_token'},fetcher).catch(()=>null),
    metaRead(config,'me/permissions',{limit:'100'},fetcher).catch(()=>null)
  ]);
  const grants=Array.isArray(permissions?.data)?permissions.data.filter(row=>row.status==='granted').map(row=>row.permission):null;
  if(String(pageNode?.id)===page&&typeof pageNode.access_token==='string'&&pageNode.access_token){
    const pageConfig={...config,access_token:pageNode.access_token};
    const connected=pick(await metaRead(pageConfig,page,{fields},fetcher).catch(()=>null));
    if(connected)return {id:connected};
    const result=await metaRead(pageConfig,page+'/page_backed_instagram_accounts',{fields:'id',limit:'2'},fetcher).catch(()=>null);
    const idsFromPage=[...new Set((Array.isArray(result?.data)?result.data:[]).map(row=>String(row.id)).filter(id=>ids.test(id)))];
    if(idsFromPage.length===1&&!result.paging?.next)return {id:idsFromPage[0]};
  }
  return {grantMissing:Boolean(grants?.includes('ads_management')&&!grants.includes('pages_manage_ads'))};
}

async function postFacebookPageAd(config,account,fields,page,fetcher){
  const path=account+'/ads';
  try{return await metaManagementPost(config,path,fields,fetcher);}
  catch(error){
    if(Number(error?.providerSubcode)!==1815199||error.providerStatus>=500)throw error;
    const request={...fields,creative:{...fields.creative,actor_id:page}};
    try{return await metaManagementPost(config,path,request,fetcher);}
    catch(retry){
      if(retry.providerStatus>=500||Number(retry.providerSubcode)!==1815199&&Number(retry.providerCode)!==100)throw retry;
    }
    const identity=await pageBackedIdentity(config,page,fetcher);
    if(identity.id){
      const creative=request.creative.object_story_spec
        ?{...request.creative,object_story_spec:{...request.creative.object_story_spec,instagram_user_id:identity.id}}
        :{...request.creative,instagram_user_id:identity.id};
      try{return await metaManagementPost(config,path,{...request,creative},fetcher);}
      catch(retry){
        if(Number(retry?.providerSubcode)!==1815199)throw retry;
      }
    }
    error.pageIdentityOnly=true;
    error.pageGrantMissing=identity.grantMissing===true;
    if(fields.execution_options?.includes('validate_only')){
      const result=await metaManagementPost(config,account+'/adcreatives',{...request.creative,execution_options:['validate_only']},fetcher)
        .catch(failure=>({failed:true,code:Number(failure?.providerCode||0),subcode:Number(failure?.providerSubcode||0)}));
      console.info('Meta Page creative validation',result.success===true,Number(result.code||0),Number(result.subcode||0),error.pageGrantMissing);
    }
    throw error;
  }
}

async function ownedObject(config, account, entity, fields, fetcher) {
  const node=await metaRead(config,id(entity),{fields},fetcher);
  if (String(node.account_id)!==account.slice(4)) throw new MetaInputError('O item não pertence à conta selecionada.');
  assertMetaItemAvailable(node);
  return node;
}

export function assertMetaItemAvailable(node){
  const subject=node.campaign_id?'O conjunto de anúncios':node.adset_id?'O anúncio':'O item';
  const statuses=[node.configured_status,node.status];
  if(statuses.includes('DELETED'))throw new MetaInputError(subject+' foi excluído na Meta. Selecione outro item para continuar.');
  if(statuses.includes('ARCHIVED'))throw new MetaInputError(subject+' foi arquivado na Meta. Selecione outro item para continuar.');
}

export function metaEditTarget(input) {
  if(!Object.hasOwn(editFields,input.level))throw new MetaInputError('Selecione uma campanha, um conjunto ou um anúncio.');
  return {level:input.level,entity:id(input.entity_id)};
}

export function metaEditInput(input) {
  const target=metaEditTarget(input);
  const changes={};
  if(Object.hasOwn(input,'name'))changes.name=label(input.name);
  if(Object.hasOwn(input,'budget_minor')){
    if(target.level==='ad')throw new MetaInputError('O orçamento é definido na campanha ou no conjunto de anúncios.');
    changes.budget_minor=cash(input.budget_minor);
  }
  if(Object.hasOwn(input,'end')){
    const end=date(input.end);
    if(target.level!=='group'||!end||Date.parse(end)<=Date.now())throw new MetaInputError('Informe uma data de término futura para o conjunto.');
    changes.end=end;
  }
  if(Object.hasOwn(input,'creative_id')){
    if(target.level!=='ad')throw new MetaInputError('Selecione um anúncio para trocar o criativo.');
    changes.creative_id=id(input.creative_id,'Selecione um criativo da conta.');
  }
  if(!Object.keys(changes).length||typeof input.revision!=='string'||!/^[a-f0-9]{64}$/.test(input.revision)){
    throw new MetaInputError('Reabra o editor para carregar a configuração atual da Meta.');
  }
  return {...target,revision:input.revision,changes};
}

export async function metaEditSettings(config,account,{level,entity},fetcher=fetch){
  if(!accountIds.test(account)||!Object.hasOwn(editFields,level))throw new MetaInputError('Selecione um item desta conta de anúncios.');
  const row=await ownedObject(config,account,entity,editFields[level],fetcher);
  const belongsToLevel=level==='campaign'?Boolean(row.objective):ids.test(level==='group'?row.campaign_id:row.adset_id);
  if(!belongsToLevel)throw new MetaInputError('Selecione um item deste nível na conta escolhida.');
  const budget=level!=='ad'?['daily','lifetime'].find(type=>Number(row[type+'_budget'])>0):null;
  return {name:String(row.name||''),budget_type:budget||null,budget_minor:budget?Number(row[budget+'_budget']):null,
    start:date(row.start_time),end:date(row.end_time),creative_id:level==='ad'&&ids.test(row.creative?.id)?String(row.creative.id):null,
    creative_name:level==='ad'?String(row.creative?.name||'').slice(0,180):null};
}

export async function metaEdit(config,account,request,current,fetcher=fetch) {
  const {level,entity,changes}=request;
  const fields={};
  if(changes.name&&changes.name!==current.name)fields.name=changes.name;
  if(changes.budget_minor&&changes.budget_minor!==current.budget_minor){
    if(!current.budget_type)throw new MetaInputError('O orçamento não é definido neste item. Abra o nível em que ele foi configurado.');
    fields[current.budget_type+'_budget']=changes.budget_minor;
  }
  if(changes.end&&changes.end!==current.end){
    if(current.start&&Date.parse(changes.end)<=Date.parse(current.start))throw new MetaInputError('O término deve ser posterior ao início do conjunto.');
    fields.end_time=changes.end;
  }
  if(changes.creative_id&&changes.creative_id!==current.creative_id){
    const creative=await metaRead(config,changes.creative_id,{fields:'id,account_id,status'},fetcher);
    if(String(creative.id)!==changes.creative_id||String(creative.account_id).replace(/^act_/,'')!==account.slice(4)||['ARCHIVED','DELETED'].includes(creative.status)){
      throw new MetaInputError('Selecione um criativo disponível nesta conta.');
    }
    fields.creative={creative_id:changes.creative_id};
  }
  if(Object.keys(fields).length){
    try{
      const result=await metaManagementPost(config,entity,fields,fetcher);
      if(result.success!==true)throw new Error('meta_update_unconfirmed');
    }catch(error){
      if(error.providerStatus<500&&error.providerCode)throw error;
      const observed=await metaEditSettings(config,account,request,fetcher).catch(()=>null);
      if(!observed||!Object.entries(changes).every(([key,value])=>observed[key]===value))throw error;
    }
  }
  return {id:entity,level,name:changes.name||current.name};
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

export async function metaCreate(config,account,request,fetcher=fetch,{validateOnly=false,applyPlacements=false}={}) {
  const {level,name}=request;
  const fields={name,status:'PAUSED'};
  let creativeId=null;
  let pageWithoutInstagram=null;
  if (!accountIds.test(account)) throw new MetaInputError('Selecione uma conta de anúncios válida.');
  if (level==='campaign') {
    Object.assign(fields,{objective:request.objective,buying_type:'AUCTION',special_ad_categories:request.special_categories});
    if(request.special_countries.length)fields.special_ad_category_country=request.special_countries;
    if(request.budget_minor){
      Object.assign(fields,{[request.budget_type+'_budget']:request.budget_minor,bid_strategy:'LOWEST_COST_WITHOUT_CAP'});
      if(request.start)fields.start_time=request.start;
      if(request.end)fields.stop_time=request.end;
    }
    else fields.is_adset_budget_sharing_enabled=false;
  } else if (level==='group') {
    const campaign=await ownedObject(config,account,request.parent,campaignFind,fetcher);
    const destination=request.destination||
      (['OUTCOME_SALES','OUTCOME_TRAFFIC','OUTCOME_LEADS'].includes(campaign.objective)?'WEBSITE':null);
    const supported=allowedGoals(campaign.objective,destination);
    if(!supported.length)throw new MetaInputError('Este objetivo exige configuração adicional na Meta. Duplique um conjunto já configurado para reutilizá-lo.');
    const goal=request.optimization || supported[0];
    if(!supported.includes(goal))throw new MetaInputError('A otimização escolhida não combina com o objetivo desta campanha.');
    if(pixelGoals.includes(goal)&&!request.pixel_id)throw new MetaInputError('Selecione o conjunto de dados para otimizar conversões no site.');
    const campaignBudget=Number(campaign.daily_budget||campaign.lifetime_budget)>0;
    if(!campaignBudget&&!request.budget_minor)throw new MetaInputError('Informe o orçamento do conjunto. A campanha não tem orçamento próprio.');
    if(campaignBudget&&request.budget_minor)throw new MetaInputError('O orçamento já é definido na campanha. Deixe o orçamento do conjunto em branco.');
    const {countries,age_min,age_max,gender,platforms,advantage}=request.audience;
    const targeting={geo_locations:{countries},targeting_automation:{advantage_audience:advantage?1:0}};
    if(!campaign.special_ad_categories?.length){
      if(age_min!=null)targeting.age_min=age_min;
      if(age_max!=null)targeting.age_max=age_max;
      if(gender)targeting.genders=[gender==='male'?1:2];
    }
    if(platforms.length)targeting.publisher_platforms=platforms;
    Object.assign(fields,{campaign_id:request.parent,billing_event:'IMPRESSIONS',optimization_goal:goal,targeting});
    if(destination)fields.destination_type=destination;
    if(!campaignBudget){
      Object.assign(fields,{[request.budget_type+'_budget']:request.budget_minor,bid_strategy:request.bidding});
      if(request.bid)fields.bid_amount=request.bid;
    }
    if (pixelGoals.includes(goal)) {
      fields.destination_type='WEBSITE';
      fields.promoted_object={pixel_id:request.pixel_id,custom_event_type:request.conversion_event||(campaign.objective==='OUTCOME_LEADS'?'LEAD':'PURCHASE')};
      if(request.attribution.length)fields.attribution_spec=request.attribution;
    }
    if(['LEAD_GENERATION','PAGE_LIKES'].includes(goal)||messagingDestinations.includes(destination)){
      if(!request.page_id)throw new MetaInputError('Selecione a Página para este local de conversão.');
      fields.promoted_object={page_id:request.page_id};
    }
    if(destination==='APP'){
      if(!request.app_id||!request.app_store)throw new MetaInputError('Selecione o aplicativo e informe o endereço na loja de apps.');
      fields.promoted_object={application_id:request.app_id,object_store_url:request.app_store};
    }
    if(request.start)fields.start_time=request.start;
    if(request.end)fields.end_time=request.end;
  } else {
    const adSet=await ownedObject(config,account,request.parent,groupFind,fetcher);
    if(!request.instagram_user_id&&!request.creative_id&&adSet.destination_type==='INSTAGRAM_DIRECT'){
      throw new MetaInputError('O destino Instagram Direct exige um perfil autorizado do Instagram.');
    }
    const restrict=request.adjustPlacements&&(!validateOnly||applyPlacements);
    creativeId=request.creative_id;
    let inlineCreative;
    if(!creativeId){
      const creative={name,url_tags:request.url_tags||campaignTags};
      if(request.post_id){
        creative.object_story_id=request.post_id;
        if(request.instagram_user_id)creative.instagram_user_id=request.instagram_user_id;
      }
      else if(request.source_instagram_media_id){
        creative.source_instagram_media_id=request.source_instagram_media_id;
        creative.instagram_user_id=request.instagram_user_id;
        if(request.page_id)creative.actor_id=request.page_id;
      }else{
        const page=request.page_id;
        if(adSet.destination_type==='WEBSITE'&&!request.destination)throw new MetaInputError('Informe o endereço HTTPS da página de destino.');
        const destination=request.destination||adSet.promoted_object?.object_store_url||'https://www.facebook.com/'+page;
        const value=request.leadForm?{link:destination,lead_gen_form_id:request.leadForm}:{link:destination};
        if(adSet.destination_type==='WHATSAPP')value.app_destination='WHATSAPP';
        const call_to_action={type:request.cta,value};
        const spec={page_id:page,...(request.instagram_user_id?{instagram_user_id:request.instagram_user_id}:{})};
        if(request.video_id){
          const thumbs=await metaRead(config,request.video_id+'/thumbnails',{fields:'uri,is_preferred',limit:'10'},fetcher);
          const thumbnail=(thumbs.data||[]).find(x=>x.is_preferred)?.uri||thumbs.data?.[0]?.uri;
          const image=safeHttps(thumbnail);
          if(!image)throw new MetaInputError('O vídeo ainda está sendo processado. Aguarde a miniatura aparecer na Meta.');
          spec.video_data={video_id:request.video_id,image_url:image.href,title:request.headline,message:request.message,call_to_action};
        }else{
          const media=request.carousel?{child_attachments:request.carousel.map(image_hash=>({image_hash,link:destination,name:request.headline}))}:{image_hash:request.image_hash};
          spec.link_data={...media,link:destination,name:request.headline,message:request.message,call_to_action};
        }
        creative.object_story_spec=spec;
      }
      if(validateOnly||request.facebookOnly||!request.instagram_user_id)inlineCreative=creative;
      else{
        creativeId=(await metaManagementPost(config,account+'/adcreatives',creative,fetcher)).id;
        if(!ids.test(creativeId))throw new Error('meta_update_unconfirmed');
      }
    }
    Object.assign(fields,{adset_id:request.parent,creative:inlineCreative||{creative_id:creativeId}});
    if(restrict)await useFacebookPlacements(config,account,adSet,fetcher);
    if(inlineCreative&&!request.instagram_user_id)pageWithoutInstagram=inlineCreative.object_story_spec?.page_id||request.post_id?.split('_')[0]||null;
    if(validateOnly){
      const validationFields={...fields,execution_options:['validate_only']};
      const validation=await (pageWithoutInstagram?postFacebookPageAd(config,account,validationFields,pageWithoutInstagram,fetcher):metaManagementPost(config,account+'/ads',validationFields,fetcher));
      if(validation.success!==true)throw new Error('meta_update_unconfirmed');
      return {valid:true,...(restrict?{facebook_placements:true}:{})};
    }
  }
  try {
    const result=await (pageWithoutInstagram?postFacebookPageAd(config,account,fields,pageWithoutInstagram,fetcher):metaManagementPost(config,account+'/'+levels[level],fields,fetcher));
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

const copyIdentityRejected=error=>Number(error?.providerSubcode)===1815199&&error.providerStatus<500;

async function copyAdWithCreative(config,account,request,fetcher){
  const ad=await ownedObject(config,account,request.entity,
    'id,account_id,name,status,configured_status,adset_id,creative{id},tracking_specs,conversion_domain,ad_schedule_start_time,ad_schedule_end_time',fetcher);
  if(!ids.test(ad.creative?.id))throw new MetaInputError('A Meta não disponibilizou o criativo original para a cópia.');
  const parent=request.parent||ad.adset_id;
  const target=await ownedObject(config,account,parent,groupFind,fetcher);
  if(!ids.test(target.campaign_id))throw new MetaInputError('Selecione um conjunto de anúncios nesta conta.');
  const name=String(ad.name||'')+request.suffix;
  const payload={name,adset_id:parent,creative:{creative_id:String(ad.creative.id)},status:'PAUSED'};
  for(const field of ['tracking_specs','conversion_domain','ad_schedule_start_time','ad_schedule_end_time']){
    if(ad[field]!=null)payload[field]=ad[field];
  }
  const response=await metaManagementPost(config,account+'/ads',payload,fetcher);
  if(!ids.test(response.id))throw new Error('meta_update_unconfirmed');
  return {id:String(response.id),level:'ad',name,parent,status:'PAUSED'};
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
  const copyStructure=async(reuseCreatives)=>{
    const kind=level==='campaign'?'group':'ad';
    const sources=await copyTreeItems(config,entity,kind,fetcher);
    const target=copyResult(await metaManagementPost(config,entity+'/copies',{...fields,deep_copy:false},fetcher),level);
    if(!target)throw new Error('meta_update_unconfirmed');
    if(!sources.length)return {...result,id:target};
    return {...result,id:target,copy_plan:{tasks:sources.map(entity=>({entity,level:kind,parent:target,deep:kind==='group',suffix:''})),
      failed:0,...(reuseCreatives?{reuseCreatives:true}:{})}};
  };
  if (deep) {
    const children=await metaRead(config,entity+'/ads',{fields:'id',limit:'52',summary:'true'},fetcher);
    const count=Number(children.summary?.total_count??children.data?.length??0);
    if(level==='group'&&count>3){
      const platforms=metaPublisherPlatforms(original);
      if(platforms.length===1&&platforms[0]==='facebook')return copyStructure(true);
    }
    if(count>51 || children.paging?.next && !children.summary?.total_count)return copyStructure(level==='group');
    if(count>3){
      return {...result,provider_request:await submitCopies(config,account,[{entity,fields}],fetcher)};
    }
  }
  try{
    const copied=copyResult(await metaManagementPost(config,entity+'/copies',fields,fetcher),level);
    if(!copied)throw new Error('meta_update_unconfirmed');
    return {...result,id:copied};
  }catch(error){
    if(!copyIdentityRejected(error))throw error;
    if(level==='ad')return copyAdWithCreative(config,account,{...request,parent:result.parent},fetcher);
    if(level==='group'&&deep)return copyStructure(true);
    throw error;
  }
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
  let reuseCreatives=plan.reuseCreatives===true;
  if(active){
    const status=await metaRead(config,id(active.id)+'/requests',{fields:'status,result',limit:'50'},fetcher);
    const data=status.data||[];
    if(data.length<active.count||data.some(row=>copyPending.has(row.status)))return {state:'pending',result:previous};
    failed+=data.filter(row=>row.status!=='SUCCESS').length;
    if(data.some(row=>row.status==='SUCCESS'&&!copyResult(row.result,active.level)))throw new Error('meta_update_unconfirmed');
    active=null;
  }
  if(tasks.length && tasks[0].level==='ad'&&!reuseCreatives){
    const nextLevel=tasks.findIndex(task=>task.level!=='ad');
    const ads=tasks.splice(0,Math.min(20,nextLevel===-1?tasks.length:nextLevel));
    const adbatch=ads.map(task=>({entity:task.entity,fields:{adset_id:task.parent,status_option:'PAUSED',rename_options:{rename_strategy:'NO_RENAME'}}}));
    active={id:await submitCopies(config,account,adbatch,fetcher),count:ads.length,level:'ad'};
  }else if(tasks.length){
    const task=tasks.shift();
    try{
      const result=task.level==='ad'?await copyAdWithCreative(config,account,task,fetcher):await metaCopy(config,account,task,fetcher);
      if(result.copy_plan){
        tasks.unshift(...result.copy_plan.tasks);
        if(result.copy_plan.reuseCreatives)reuseCreatives=true;
      }
      if(result.provider_request)active={id:result.provider_request,count:1,level:'group'};
    }catch(error){
      if(error instanceof MetaInputError||copyIdentityRejected(error)||error?.providerCode===100&&error?.providerStatus<500)failed++;
      else throw error;
    }
  }
  if(tasks.length||active)return {state:'pending',result:{...root,copy_plan:{tasks,active,failed,...(reuseCreatives?{reuseCreatives:true}:{})}}};
  return {state:failed?'failed':'done',result:root,
    message:failed?'A estrutura foi criada pausada. A Meta recusou '+failed+(failed===1?' item vinculado.':' itens vinculados.'):null};
}

function media(value){
  const url=safeHttps(value);
  return url&&/(^|\.)(fbcdn\.net|cdninstagram\.com|facebook\.com)$/.test(url.hostname)?url.href:null;
}

export async function metaCreativePreview(config,creativeId,fetcher=fetch){
  const requested=id(creativeId,'Selecione um criativo válido.');
  const params={fields:'id,image_url,thumbnail_url',thumbnail_width:'640',thumbnail_height:'640'};
  let creative;
  try{creative=await metaRead(config,requested,params,fetcher);}
  catch(error){
    if(Number(error?.providerCode)!==100)throw error;
    // Some creative formats expose the rendered thumbnail but omit image_url.
    creative=await metaRead(config,requested,{fields:'id,thumbnail_url',thumbnail_width:'512',thumbnail_height:'512'},fetcher);
  }
  if(String(creative.id)!==requested)throw new MetaInputError('Prévia do criativo indisponível.');
  return {creative_id:requested,urls:[...new Set([metaThumbnail(creative.image_url),metaThumbnail(creative.thumbnail_url)].filter(Boolean))]};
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
