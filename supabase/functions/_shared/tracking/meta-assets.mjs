import {metaRead} from './adapters.mjs';
import {MetaInputError,assertMetaItemAvailable,canAdjustMetaAdSet,metaPublisherPlatforms} from './meta-management.mjs';

const graphId=/^\d{1,40}$/;
const accountId=/^act_\d{1,24}$/;
const hashId=/^[a-f0-9]{32}$/i;
const text=(value,limit=180)=>typeof value==='string'?value.trim().slice(0,limit):'';
const permissionError=error=>[10,100,200,283,294].includes(Number(error?.providerCode));
const sameAccountFields={
  creatives:['adcreatives','id,name,title,body,thumbnail_url,object_type,status','Criativo'],
  images:['adimages','hash,name,url,url_128,width,height,status','Imagem'],
  videos:['advideos','id,title,description,picture,length,status','Vídeo'],
  pixels:['adspixels','id,name','Conjunto de dados'],
  apps:['advertisable_applications','id,name,logo_url','Aplicativo'],
  audiences:['saved_audiences','id,name','Público']
};
const richPageFields='id,name,picture{url}';
const pageNameFallback=id=>'Página · final '+id.slice(-6);
const mediaTypes={'image/jpeg':'image','image/png':'image','video/mp4':'video','video/quicktime':'video'};
export const mediaMaxBytes=20*1024*1024;
export const imageMaxBytes=10*1024*1024;

function providerImage(value){
  try {
    const url=new URL(value);
    const allowed=/(^|\.)(?:fbcdn\.net|cdninstagram\.com|facebook\.com|instagram\.com|fbsbx\.com)$/.test(url.hostname);
    if(url.protocol!=='https:'||!allowed||url.username||url.password||url.searchParams.has('access_token')||url.searchParams.has('appsecret_proof'))return null;
    return url.href;
  } catch { return null; }
}

function item(row,kind,fallback){
  const id=String(kind==='images'?row.hash??'':row.id??'');
  const valid=kind==='images'?hashId.test(id):kind==='facebook_posts'?/^\d{1,40}_\d{1,40}$/.test(id):graphId.test(id);
  if(!valid||['DELETED','ARCHIVED'].includes(row.status))return null;
  const content=text(row.message||row.caption||row.body||row.description,300);
  const label=text(row.name||row.title||row.username||content)||fallback;
  const thumbnail=providerImage(row.url_128||row.thumbnail_url||row.picture?.data?.url||row.picture?.url||row.picture||
    row.full_picture||row.profile_picture_url||row.profile_pic||row.logo_url||(row.media_type!=='VIDEO'?row.media_url:null)||row.url);
  return {id,label,thumbnail,detail:text(row.detail)||content&&content!==label&&content||null,
    kind:row.media_type||row.object_type||kind,date:text(row.timestamp||row.created_time,30)||null};
}

function result(page,kind,label){
  if(!Array.isArray(page?.data))throw new MetaInputError('A Meta não retornou uma lista válida para esta biblioteca.');
  const rows=page.data.map(row=>item(row,kind,label)).filter(Boolean);
  return {rows,next:page.paging?.next&&text(page.paging.cursors?.after,1024)||null};
}

async function variants(config,path,fields,after,fetcher){
  for(let i=0;i<fields.length;i++){
    try{return await metaRead(config,path,{fields:fields[i],limit:'50',...(after?{after}:{})},fetcher);}
    catch(error){if(i===fields.length-1||!permissionError(error))throw error;}
  }
  return {data:[]};
}

async function creativeSources(config,account,after,fetcher){
  const base='id,name,title,body,thumbnail_url,status,object_story_id,effective_object_story_id,actor_id,object_story_spec{page_id,instagram_user_id}';
  return variants(config,account+'/adcreatives',[
    base+',source_instagram_media_id,instagram_user_id',base,'id,name,object_story_id,effective_object_story_id,actor_id'
  ],after,fetcher);
}

const storyId=creative=>String(creative.object_story_id||creative.effective_object_story_id||'');
const storyPage=story=>/^(\d{1,40})_\d{1,40}$/.exec(story)?.[1];
const pageFrom=creative=>String(creative.object_story_spec?.page_id||storyPage(storyId(creative))||creative.actor_id||'');

async function lookupPageNames(config,ids,fetcher){
  for(const fields of [richPageFields,'id,name']){
    try{return await metaRead(config,'',{ids:ids.join(','),fields},fetcher);}
    catch(error){if(!permissionError(error))throw error;}
  }
  return {};
}

function pageAsset(page){
  const id=String(page.id||'');
  return item({...page,detail:text(page.name)?null:page.detail||'Nome indisponível na autorização da Meta'},'pages',pageNameFallback(id));
}

async function pagesFromCreatives(config,account,after,fetcher){
  const sources=await creativeSources(config,account,after,fetcher);
  const pages=new Map();
  for(const creative of sources.data||[]){
    const id=pageFrom(creative);
    if(!graphId.test(id)||pages.has(id)||creative.status==='DELETED')continue;
    const story=storyId(creative);
    pages.set(id,{id,story:storyPage(story)===id?story:null,detail:text(creative.name,135)||null});
  }
  const ids=[...pages.keys()];
  if(ids.length){
    const details=await lookupPageNames(config,ids,fetcher);
    for(const id of ids)if(String(details[id]?.id)===id&&text(details[id]?.name))pages.set(id,details[id]);
  }
  const unresolved=[...pages.values()].filter(page=>!page.name&&page.story);
  if(unresolved.length){
    try{
      const posts=await metaRead(config,'',{ids:unresolved.map(page=>page.story).join(','),fields:'id,from{id,name,picture{url}}'},fetcher);
      for(const page of unresolved){
        const author=posts[page.story]?.from;
        if(String(author?.id)===page.id&&text(author.name))pages.set(page.id,author);
      }
    }catch(error){if(!permissionError(error))throw error;}
  }
  const rows=[...pages.values()].map(pageAsset).filter(Boolean);
  const next=sources.paging?.next&&text(sources.paging.cursors?.after,1024);
  return {rows,next:next?'creative:'+next:null};
}

function pagesAt(config,path,after,fetcher){
  return variants(config,path,[richPageFields,'id,name'],after,fetcher);
}

async function metaPages(config,account,cursor,fetcher){
  if(cursor){
    if(cursor.startsWith('creative:'))return pagesFromCreatives(config,account,cursor.slice('creative:'.length),fetcher);
    const [step,continuation]=cursor.split('~');
    const profile=step.startsWith('profile:'),after=step.slice(step.indexOf(':')+1);
    if(!/^(?:account|profile):.+/.test(step)||continuation&&!continuation.startsWith('profile:'))throw new MetaInputError('Atualize a seleção para carregar mais Páginas.');
    const page=await pagesAt(config,profile?'me/accounts':account+'/promote_pages',after,fetcher);
    const output=result(page,'pages','Página');
    const next=output.next?(profile?'profile:':'account:')+output.next:null;
    return {...output,next:[next,continuation].filter(Boolean).join('~')||null};
  }
  const [accountPages,profilePages]=await Promise.allSettled([
    pagesAt(config,account+'/promote_pages',null,fetcher),pagesAt(config,'me/accounts',null,fetcher)
  ]);
  for(const reply of [accountPages,profilePages])if(reply.status==='rejected'&&!permissionError(reply.reason))throw reply.reason;
  const associated=accountPages.status==='fulfilled'?result(accountPages.value,'pages','Página'):{rows:[],next:null};
  const profile=profilePages.status==='fulfilled'?result(profilePages.value,'pages','Página'):{rows:[],next:null};
  const rows=new Map();
  for(const row of [...associated.rows,...profile.rows])if(!rows.has(row.id))rows.set(row.id,row);
  const next=[associated.next&&'account:'+associated.next,profile.next&&'profile:'+profile.next].filter(Boolean).join('~')||null;
  if(!rows.size&&!next)return pagesFromCreatives(config,account,null,fetcher);
  return {rows:[...rows.values()],next};
}

async function allowedPage(config,account,page,fetcher){
  if(!graphId.test(page))throw new MetaInputError('Selecione uma Página disponível nesta conexão.');
  let listing=await metaPages(config,account,null,fetcher),count=1;
  while(!listing.rows.some(row=>row.id===page)){
    if(!listing.next||count++>=8)throw new MetaInputError('A Página selecionada não aparece entre as identidades disponíveis nesta conexão.');
    listing=await metaPages(config,account,listing.next,fetcher);
  }
  return page;
}

async function linkedInstagram(config,page,fetcher){
  const fields=['instagram_business_account{id,username,profile_picture_url}','connected_instagram_account{id,username}'];
  const profiles=await Promise.allSettled(fields.map(value=>metaRead(config,page,{fields:value},fetcher)));
  return profiles.flatMap((entry,index)=>{
    if(entry.status==='fulfilled')return Object.values(entry.value).filter(value=>value?.id);
    if(!permissionError(entry.reason)&&profiles[1-index].status==='rejected')throw entry.reason;
    return [];
  });
}

async function instagramAccounts(config,account,page,after,fetcher){
  if(page)await allowedPage(config,account,page,fetcher);
  const [linked,advertisable]=await Promise.allSettled([
    page&&!after?linkedInstagram(config,page,fetcher):[],
    accountInstagram(config,account,after,fetcher)
  ]);
  if(advertisable.status==='rejected'&&(linked.status!=='fulfilled'||!linked.value.length))throw advertisable.reason;
  const own=advertisable.status==='fulfilled'?result(advertisable.value,'instagram','Instagram'):{rows:[],next:null};
  const rows=new Map();
  const key=row=>row.label==='Instagram'?row.id:row.label.toLowerCase();
  for(const raw of linked.status==='fulfilled'?linked.value:[]){
    const row=item(raw,'instagram','Instagram');
    if(row)rows.set(key(row),row);
  }
  for(const row of own.rows)if(!rows.has(key(row)))rows.set(key(row),row);
  return {rows:[...rows.values()],next:own.next};
}

async function accountInstagram(config,account,after,fetcher){
  const fields=['id,username,profile_pic','id,username'];
  const alternate=after?.startsWith('connected:');
  if(!alternate){
    try {
      const profiles=await variants(config,account+'/instagram_accounts',fields,after,fetcher);
      if(after||profiles.data?.length||profiles.paging?.next)return profiles;
    }catch(error){if(after||!permissionError(error))throw error;}
  }
  const profiles=await variants(config,account+'/connected_instagram_accounts',fields,alternate?after.slice('connected:'.length):null,fetcher);
  const next=profiles.paging?.next&&profiles.paging.cursors?.after;
  return {...profiles,paging:next?{next:true,cursors:{after:'connected:'+next}}:undefined};
}

async function postsFromCreatives(config,account,kind,identity,after,fetcher){
  const sources=await creativeSources(config,account,after,fetcher);
  const rows=new Map();
  for(const creative of sources.data||[]){
    if(creative.status==='DELETED')continue;
    const fb=kind==='facebook_posts';
    const id=fb?storyId(creative):String(creative.source_instagram_media_id||'');
    const owner=fb?pageFrom(creative):String(creative.instagram_user_id||creative.object_story_spec?.instagram_user_id||'');
    if(!id||owner!==identity||fb&&!id.startsWith(identity+'_')||rows.has(id))continue;
    const row=item({...creative,id},kind,fb?'Publicação do Facebook':'Publicação do Instagram');
    if(row)rows.set(id,row);
  }
  const next=sources.paging?.next&&text(sources.paging.cursors?.after,1024);
  return {rows:[...rows.values()],next:next?'creative:'+next:null};
}

async function pageCredential(config,page,fetcher){
  try{
    const node=await metaRead(config,page,{fields:'access_token'},fetcher);
    if(typeof node.access_token==='string'&&node.access_token)return {...config,access_token:node.access_token};
  }catch(error){if(!permissionError(error))throw error;}
  return config;
}

export async function metaAssets(config,account,input,fetcher=fetch){
  if(!accountId.test(account))throw new MetaInputError('Selecione uma conta de anúncios válida.');
  const kind=String(input.kind||''),page=text(input.page_id,40),instagram=text(input.instagram_id,40);
  const cursor=text(input.after,2200);
  if(cursor&&!/^[\w.:+/-]+={0,3}(?:~[\w.:+/-]+={0,3})?$/.test(cursor))throw new MetaInputError('Atualize a seleção para carregar mais resultados.');
  if(kind==='pages')return metaPages(config,account,cursor,fetcher);
  if(kind==='instagram')return instagramAccounts(config,account,page,cursor,fetcher);
  if(Object.hasOwn(sameAccountFields,kind)){
    const [edge,fields,label]=sameAccountFields[kind];
    const simple={creatives:'id,name,thumbnail_url',images:'hash,name,url',videos:'id,title',apps:'id,name'}[kind];
    const response=await variants(config,account+'/'+edge,[fields,...(simple?[simple]:[])],cursor,fetcher);
    return result(response,kind,label);
  }
  if(kind==='instagram_posts'){
    if(!graphId.test(instagram))throw new MetaInputError('Selecione o perfil do Instagram.');
    let profiles=await instagramAccounts(config,account,page,null,fetcher),scanned=1;
    while(!profiles.rows.some(row=>row.id===instagram)){
      if(!profiles.next||scanned++>=6)throw new MetaInputError('O perfil não está disponível nesta conexão.');
      profiles=await instagramAccounts(config,account,page,profiles.next,fetcher);
    }
    if(!cursor.startsWith('creative:')){
      try{
        const media=await variants(config,instagram+'/media',['id,caption,media_type,media_url,thumbnail_url,timestamp'],cursor,fetcher);
        const listing=result(media,kind,'Publicação do Instagram');
        if(cursor||listing.rows.length||listing.next)return listing;
      }catch(error){if(cursor||!permissionError(error))throw error;}
    }
    return postsFromCreatives(config,account,kind,instagram,cursor.replace(/^creative:/,''),fetcher);
  }
  if(['facebook_posts','lead_forms'].includes(kind)){
    await allowedPage(config,account,page,fetcher);
    const pageConfig=await pageCredential(config,page,fetcher);
    const edge=kind==='lead_forms'?'leadgen_forms':'promotable_posts';
    const fields=kind==='lead_forms'?['id,name,status,created_time']:['id,message,created_time,full_picture','id,message,created_time'];
    if(!cursor.startsWith('creative:')){
      try{
        const response=await variants(pageConfig,page+'/'+edge,fields,cursor,fetcher);
        const listing=result(response,kind,kind==='lead_forms'?'Formulário':'Publicação do Facebook');
        if(kind==='lead_forms'||cursor||listing.rows.length||listing.next)return listing;
      }catch(error){if(kind==='lead_forms'||cursor||!permissionError(error))throw error;}
    }
    if(kind==='facebook_posts')return postsFromCreatives(config,account,kind,page,cursor.replace(/^creative:/,''),fetcher);
  }
  throw new MetaInputError('Selecione uma opção da biblioteca da conta.');
}

export async function metaParentSettings(config,account,entity,level='campaign',fetcher=fetch){
  if(!accountId.test(account)||!graphId.test(entity))throw new MetaInputError('Selecione um item existente na conta.');
  const group=level==='group';
  const fields=group?'id,account_id,campaign_id,destination_type,optimization_goal,promoted_object,status,configured_status,targeting':
    'id,account_id,objective,buying_type,daily_budget,lifetime_budget,special_ad_categories,status';
  const parent=await metaRead(config,entity,{fields},fetcher);
  if(String(parent.account_id)!==account.slice(4)||group&&!parent.campaign_id||!group&&!parent.objective){
    throw new MetaInputError('O item não pertence a este nível na conta selecionada.');
  }
  assertMetaItemAvailable(parent);
  if(group){
    const pageId=String(parent.promoted_object?.page_id||'');
    const publisherPlatforms=metaPublisherPlatforms(parent);
    const includesInstagram=!publisherPlatforms.length||publisherPlatforms.includes('instagram');
    const [canRestrict,names]=await Promise.all([
      includesInstagram&&canAdjustMetaAdSet(config,parent,fetcher).catch(()=>false),
      graphId.test(pageId)?lookupPageNames(config,[pageId],fetcher).catch(()=>({})):{}
    ]);
    const page=graphId.test(pageId)?pageAsset(String(names[pageId]?.id)===pageId?names[pageId]:{id:pageId}):null;
    return {destination_type:parent.destination_type,optimization_goal:parent.optimization_goal,page_id:page?.id||null,page,
      publisher_platforms:publisherPlatforms,can_restrict_to_facebook:canRestrict};
  }
  return {objective:parent.objective,buying_type:parent.buying_type,has_budget:Number(parent.daily_budget||parent.lifetime_budget)>0,
    special_categories:Array.isArray(parent.special_ad_categories)?parent.special_ad_categories:[]};
}

async function validateUpload(file){
  if(!file||typeof file.arrayBuffer!=='function'||!Object.hasOwn(mediaTypes,file.type))throw new MetaInputError('Selecione uma imagem JPG ou PNG, ou um vídeo MP4 ou MOV.');
  const kind=mediaTypes[file.type];
  if(file.size<=0||file.size>(kind==='image'?imageMaxBytes:mediaMaxBytes))throw new MetaInputError('O tamanho máximo é de 10 MB para imagens e 20 MB para vídeos.');
  const bytes=new Uint8Array(await file.slice(0,16).arrayBuffer());
  const magic=new TextDecoder().decode(bytes.slice(4,8));
  const valid=file.type==='image/jpeg'?bytes[0]===255&&bytes[1]===216&&bytes[2]===255:
    file.type==='image/png'?bytes[0]===137&&bytes[1]===80&&bytes[2]===78&&bytes[3]===71:
      ['ftyp','moov','mdat','wide','free'].includes(magic);
  if(!valid)throw new MetaInputError('O conteúdo do arquivo não corresponde ao formato escolhido.');
  return kind;
}

export async function metaUpload(config,account,file,fetcher=fetch){
  if(!accountId.test(account)||!/^v\d+\.\d+$/.test(config.version)||!config.access_token)throw new MetaInputError('Conta Meta indisponível para upload.');
  const kind=await validateUpload(file);
  const label=text(file.name?.replace(/[^\p{L}\p{N}(). _-]/gu,'_'),140)||'Arquivo da Magemind';
  const body=new FormData();
  body.append(kind==='image'?'filename':'source',file,label);
  if(kind==='video')body.append('title',label);
  const host=kind==='image'?'graph.facebook.com':'graph-video.facebook.com';
  const url='https://'+host+'/'+config.version+'/'+account+(kind==='image'?'/adimages':'/advideos');
  const response=await fetcher(url,{method:'POST',headers:{Authorization:'Bearer '+config.access_token},body,redirect:'error',signal:AbortSignal.timeout(65000)});
  const data=await response.json().catch(()=>null);
  if(!response.ok||data?.error){
    const providerCode=Number(data?.error?.code||0);
    const error=new Error(response.status===429||[4,17,32,613,80004].includes(providerCode)?'rate_limit':'meta_upload_failed');
    error.providerCode=providerCode;
    error.providerStatus=response.status;
    throw error;
  }
  const entry=kind==='image'?Object.values(data?.images||{})[0]:data;
  const id=String(kind==='image'?entry?.hash??'':entry?.id??entry?.video_id??'');
  if(!(kind==='image'?hashId:graphId).test(id))throw new MetaInputError('A Meta ainda não confirmou o arquivo. Atualize a biblioteca antes de reenviar.');
  return {id,label,kind,thumbnail:providerImage(entry?.url),processing:kind==='video'};
}
