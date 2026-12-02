const assert = require('node:assert/strict');
const test = require('node:test');

const assets = import('../supabase/functions/_shared/tracking/meta-assets.mjs');
const config = {version:'v25.0',access_token:'fixture-only'};
const reply = rows => Response.json({data:rows});
const pagination = (id, name, after) => Response.json({data:[{id,name}],...(after?{paging:{next:'https://graph.facebook.com/fixture',cursors:{after}}}:{})});

test('Meta page picker combines both sources, keeps their cursors and excludes credential fields', async () => {
 const {metaAssets}=await assets;
 const mock=async input=>{
  const url=new URL(input),after=url.searchParams.get('after');
  if(url.pathname.endsWith('/promote_pages'))return after?pagination('102','Página 2'):pagination('101','Página 1','accountNext');
  assert.ok(url.pathname.endsWith('/me/accounts'));
  return after?pagination('103','Página 3'):Response.json({data:[{id:'101',name:'Página repetida',access_token:'private',picture:{data:{url:'https://fbcdn.net/image?access_token=private'}}}],
   paging:{next:'https://graph.facebook.com/fixture',cursors:{after:'profileNext'}}});
 };
 const initial=await metaAssets(config,'act_200',{kind:'pages'},mock);
 assert.deepEqual(initial.rows.map(row=>row.label),['Página 1']);
 assert.ok(!JSON.stringify(initial).includes('access_token'));
 const next=await metaAssets(config,'act_200',{kind:'pages',after:initial.next},mock);
 assert.deepEqual(next.rows.map(row=>row.id),['102']);
 const last=await metaAssets(config,'act_200',{kind:'pages',after:next.next},mock);
 assert.deepEqual(last.rows.map(row=>row.id),['103']);
 assert.equal(last.next,null);
});

test('Meta post picker requests only an identity available through the selected account', async () => {
 const {metaAssets}=await assets;
 const media=[];
 const mock=async input=>{
  const url=new URL(input);
  if(url.pathname.endsWith('/instagram_accounts'))return reply([{id:'740',username:'marca'}]);
  if(url.pathname.endsWith('/740/media')){
   media.push(url.pathname);
   return reply([{id:'760',caption:'Anúncio de teste',media_type:'VIDEO',thumbnail_url:'https://scontent.cdninstagram.com/fixture.jpg'}]);
  }
  throw new Error('unexpected path '+url.pathname);
 };
 await assert.rejects(metaAssets(config,'act_200',{kind:'instagram_posts',instagram_id:'999'},mock),/perfil não está disponível/);
 assert.equal(media.length,0);
 const result=await metaAssets(config,'act_200',{kind:'instagram_posts',instagram_id:'740'},mock);
 assert.equal(result.rows[0].label,'Anúncio de teste');
 assert.equal(result.rows[0].thumbnail,'https://scontent.cdninstagram.com/fixture.jpg');
});

test('the fallback can reuse page identities and posts exposed by creatives of the selected account', async () => {
 const {metaAssets}=await assets;
 const seen=[];
 const denied=()=>Response.json({error:{code:200,message:'Permission denied'}},{status:400});
 const mock=async input=>{
  const url=new URL(input),path=url.pathname.replace('/v25.0/','');
  seen.push(path);
  if(path==='act_200/promote_pages'||path==='me/accounts')return reply([]);
  if(path==='act_200/adcreatives')return reply([
   {id:'800',name:'Anúncio autorizado',object_story_spec:{page_id:'101'},effective_object_story_id:'101_200'},
   {id:'801',name:'Anúncio excluído',actor_id:'102',effective_object_story_id:'102_201',status:'DELETED'}
  ]);
  if(path===''||path==='101'||path==='101/promotable_posts')return denied();
  throw new Error('unexpected path '+path);
 };
 const pages=await metaAssets(config,'act_200',{kind:'pages'},mock);
 assert.deepEqual(pages.rows.map(row=>[row.id,row.label]),[['101','Página · final 101']]);
 await assert.rejects(metaAssets(config,'act_200',{kind:'facebook_posts',page_id:'102'},mock),/não aparece entre as identidades/);
 assert.ok(!seen.includes('102/promotable_posts'));
 const posts=await metaAssets(config,'act_200',{kind:'facebook_posts',page_id:'101'},mock);
 assert.deepEqual(posts.rows.map(row=>[row.id,row.label]),[['101_200','Anúncio autorizado']]);
});

test('a creative reference resolves the real Page name from the author of its Facebook post', async () => {
 const {metaAssets}=await assets;
 const mock=async input=>{
  const url=new URL(input),path=url.pathname.replace('/v25.0/','');
  if(path==='act_200/adcreatives')return reply([{id:'800',name:'Título do anúncio',effective_object_story_id:'101_200'}]);
  if(path==='act_200/promote_pages'||path==='me/accounts')return reply([]);
  if(url.searchParams.get('ids')==='101')return Response.json({'101':{error:{code:100}}});
  if(url.searchParams.get('ids')==='101_200')return Response.json({'101_200':{from:{id:'101',name:'Loja Exemplo'}}});
  throw new Error('unexpected path '+path);
 };
 const {rows}=await metaAssets(config,'act_200',{kind:'pages'},mock);
 assert.equal(rows[0].label,'Loja Exemplo');
 assert.equal(rows[0].detail,null);
});

test('existing set settings expose the conversion and reject items from other ad accounts', async () => {
 const {metaParentSettings}=await assets;
 const mock=async()=>Response.json({id:'301',account_id:'200',campaign_id:'300',promotion:'private',destination_type:'ON_AD',optimization_goal:'LEAD_GENERATION',promoted_object:{page_id:'101'}});
 const settings=await metaParentSettings(config,'act_200','301','group',mock);
 assert.equal(settings.page.label,'Página · final 101');
 assert.deepEqual({...settings,page:undefined},{destination_type:'ON_AD',optimization_goal:'LEAD_GENERATION',page_id:'101',page:undefined,publisher_platforms:[],can_restrict_to_facebook:false});
 await assert.rejects(metaParentSettings(config,'act_201','301','group',mock),/conta selecionada/);
 const deleted=async()=>Response.json({id:'301',account_id:'200',campaign_id:'300',configured_status:'DELETED',status:'PAUSED'});
 await assert.rejects(metaParentSettings(config,'act_200','301','group',deleted),/conjunto de anúncios foi excluído na Meta/);
});

test('upload rejects mismatched data and sends image and video to the documented account edges', async () => {
 const {metaUpload}=await assets;
 const requests=[];
 const hash='01'.repeat(16);
 const mock=async(input,init)=>{
  const url=new URL(input),isImage=url.pathname.endsWith('/adimages'),file=init.body.get(isImage?'filename':'source');
  requests.push([url.hostname,url.pathname,file.name,init.redirect]);
  return Response.json(isImage?{images:{'banner.png':{hash,url:'https://scontent.fbcdn.net/fixture.png'}}}:{id:'400'});
 };
 const fixtures=require('./upload-fixtures.cjs');
 const {crc32}=await import('../supabase/functions/media-files/image-format.js');
 const png=new File([fixtures.png(1920,1080,crc32)],'banner.png',{type:'image/png'});
 const video=new File([fixtures.video(1920,1080)],'video.mp4',{type:'video/mp4'});
 await assert.rejects(metaUpload(config,'act_200',new File(['plain text'],'fake.png',{type:'image/png'}),mock),/não corresponde/);
 await assert.rejects(metaUpload(config,'act_200',new File([fixtures.video(8192,2160)],'oversize.mp4',{type:'video/mp4'}),mock),/4096 px/);
 assert.equal(requests.length,0);
 assert.equal((await metaUpload(config,'act_200',png,mock)).id,hash);
 assert.equal((await metaUpload(config,'act_200',video,mock)).processing,true);
 assert.deepEqual(requests,[['graph.facebook.com','/v25.0/act_200/adimages','banner.png','error'],['graph-video.facebook.com','/v25.0/act_200/advideos','video.mp4','error']]);
});
