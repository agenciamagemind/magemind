const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const adapters = import('../supabase/functions/_shared/tracking/adapters.mjs');
const config = {version:'v25.0', access_token:'test-token'};
const account = 'act_100';
const image = 'https://scontent.example.fbcdn.net/creative.jpg?oh=abc&oe=123';

test('Meta entity sync requests thumbnails in the paginated ads list only', async () => {
  const {metaEntities} = await adapters;
  const requests = [];
  const entities = await metaEntities(config, account, async url => {
    const edge = url.pathname.split('/').at(-1);
    requests.push([edge,url.searchParams.get('fields'),url.searchParams.get('after')]);
    if(edge==='campaigns') return Response.json({data:[{id:'1',name:'Campaign',status:'ACTIVE'}]});
    if(edge==='adsets') return Response.json({data:[{id:'2',name:'Set',campaign_id:'1',status:'ACTIVE'}]});
    if(!url.searchParams.has('after')) return Response.json({data:[{id:'3',name:'Video',adset_id:'2',status:'ACTIVE',creative:{id:'31',thumbnail_url:image,video_id:'44'}}],paging:{next:'next',cursors:{after:'page2'}}});
    return Response.json({data:[
      {id:'4',name:'Image',adset_id:'2',status:'PAUSED',creative:{id:'32',thumbnail_url:image,object_type:'PHOTO'}},
      {id:'5',name:'Unsafe',adset_id:'2',creative:{id:'33',thumbnail_url:'https://evil.example/creative.jpg'}},
      {id:'6',name:'Private',adset_id:'2',creative:{id:'34',thumbnail_url:image+'&access_token=secret'}},
      {id:'7',name:'Missing creative',adset_id:'2'}]});
  });
  assert.equal(requests.length,4);
  assert.ok(requests.slice(0,2).every(([_,fields])=>!fields.includes('creative')));
  assert.ok(requests.slice(2).every(([_,fields])=>fields.includes('creative{id,thumbnail_url,object_type,video_id}')));
  assert.equal(entities[2].creative_id,'31');
  assert.equal(entities[2].creative_thumbnail_url,image);
  assert.equal(entities[2].creative_is_video,true);
  assert.equal(entities[3].creative_is_video,false);
  assert.equal(entities[4].creative_thumbnail_url,null);
  assert.equal(entities[5].creative_thumbnail_url,null);
  assert.equal(entities[6].creative_id,undefined);
});

test('an unavailable optional creative field does not prevent entity sync', async () => {
  const {metaEntities} = await adapters;
  let adsRequests=0;
  const result=await metaEntities(config,account,async url=>{
    if(!url.pathname.endsWith('/ads'))return Response.json({data:[]});
    adsRequests++;
    if(url.searchParams.get('fields').includes('creative'))return Response.json({error:{code:100,message:'Field unavailable'}},{status:400});
    return Response.json({data:[{id:'3',name:'Existing ad',adset_id:'2',status:'ACTIVE'}]});
  });
  assert.equal(adsRequests,2);
  assert.equal(result[0].status,'ACTIVE');
  assert.equal(result[0].creative_id,undefined);
});

test('thumbnail markup is lazy, safe, confined to Meta ads and retains a fallback', () => {
  const source=fs.readFileSync(path.join(__dirname,'../tracking-native.js'),'utf8');
  const functions=source.slice(source.indexOf(' function adDetailButton('),source.indexOf(' document.addEventListener(\'error\',event=>{',source.indexOf(' function adDetailButton(')));
  const ctx=vm.createContext({URL,esc:s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;'),button:(label,action)=>`<button data-action="${action}">${label}</button>`});
  vm.runInContext(functions,ctx);
  const ad={provider:'meta',level:'ad',name:'Criativo 1',creative_thumbnail_url:image,creative_is_video:true};
  const html=ctx.adNameCell(ad,'Conta 1');
  assert.match(html,/loading="lazy" decoding="async" fetchpriority="low"/);
  assert.match(html,/referrerpolicy="no-referrer"/);
  assert.match(html,/mt-ad-creative-video/);
  assert.match(html,/<button class="mt-ad-creative-thumb" type="button" data-creative-preview/);
  assert.match(html,/data-action="ad-detail"/);
  assert.match(html,/mt-ad-creative-placeholder/);
  assert.doesNotMatch(ctx.adNameCell({...ad,level:'campaign'},'Conta 1'),/mt-ad-creative-thumb/);
  assert.doesNotMatch(ctx.adNameCell({...ad,provider:'google'},'Conta 1'),/mt-ad-creative-thumb/);
  const failed=ctx.adNameCell({...ad,creative_thumbnail_url:'https://evil.example/creative.jpg'},'Conta 1');
  assert.doesNotMatch(failed,/<img/);
  assert.match(failed,/Prévia indisponível/);
});

test('Meta hover preview requests a larger rendition and returns only safe media URLs', async () => {
  const {metaCreativePreview}=await import('../supabase/functions/_shared/tracking/meta-management.mjs');
  const original='https://scontent.test.fbcdn.net/original.jpg',large='https://external.test.fbcdn.net/large.jpg';
  let calls=0;
  const result=await metaCreativePreview(config,'123',async url=>{
    calls++;
    assert.equal(url.pathname,'/v25.0/123');
    assert.equal(url.searchParams.get('thumbnail_width'),'640');
    assert.equal(url.searchParams.get('thumbnail_height'),'640');
    return Response.json({id:'123',image_url:original,thumbnail_url:large});
  });
  assert.deepEqual(result,{creative_id:'123',urls:[original,large]});
  assert.equal(calls,1);
  assert.deepEqual(await metaCreativePreview(config,'123',async()=>Response.json({id:'123',image_url:'https://example.test/unsafe',thumbnail_url:large+'?access_token=secret'})),{creative_id:'123',urls:[]});
  await assert.rejects(metaCreativePreview(config,'123',async()=>Response.json({id:'999',thumbnail_url:large})),/indisponível/);
  const fallback=await metaCreativePreview(config,'123',async url=>url.searchParams.get('fields').includes('image_url')?
    Response.json({error:{code:100,message:'Field unavailable'}},{status:400}):Response.json({id:'123',thumbnail_url:large}));
  assert.deepEqual(fallback,{creative_id:'123',urls:[large]});
});

test('preview geometry stays inside wide, narrow and zoomed viewports at every edge', () => {
  const context=vm.createContext({window:{}});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../tracking-creative-preview.js'),'utf8'),context);
  const {placement}=context.window.MagemindCreativePreview;
  for(const size of [{left:0,top:0,width:1440,height:900},{left:0,top:0,width:390,height:844},{left:40,top:30,width:320,height:520}]){
    for(const [x,y] of [[size.left+4,size.top+8],[size.left+size.width-46,size.top+8],[size.left+4,size.top+size.height-48],[size.left+size.width-46,size.top+size.height-48],[size.left+size.width/2-20,size.top+size.height/2-20]]){
      const anchor={left:x,top:y,right:x+42,bottom:y+42,width:42,height:42};
      const result=placement(anchor,size);
      assert.ok(result.left>=size.left+12&&result.top>=size.top+12);
      assert.ok(result.left+result.width<=size.left+size.width-12&&result.top+result.height<=size.top+size.height-12);
      const overlaps=result.left<anchor.right&&result.left+result.width>anchor.left&&result.top<anchor.bottom&&result.top+result.height>anchor.top;
      assert.equal(overlaps,false);
    }
  }
});
