import {service,checkDatabase,guard,json,body,credential,sha256,allowReads,decrypt} from '../_shared/tracking-runtime.ts';
import {checkoutAdapters} from '../_shared/tracking/adapters.mjs';
import {normalizeCustom,normalizeHotmart,normalizeKiwify,bridgeClick,constantEqual} from '../_shared/tracking/contracts.mjs';
import {checkoutProviders} from '../_shared/tracking/connectors.mjs';
import {normalizeWebhook,verifyWebhook,canonicalJSON,cartpandaWebhookNeedsConfirmation,cartpandaWebhookOrderId} from '../_shared/tracking/webhooks.mjs';
import {cartpandaOrderById,cartpandaOrderSnapshot,queueCartpandaConfirmation} from '../_shared/tracking/cartpanda-orders.mjs';

async function confirmCartpandaOrder(db:any,integration:any,orderId:string,manualFees:boolean){
 const {data,error}=await db.from('tracking_catalog_snapshots').select('cipher')
  .eq('integration_id',integration.id).eq('workspace_id',integration.workspace_id).maybeSingle();
 if(error||!data?.cipher)throw error||new Error('Cartpanda API credentials unavailable');
 const order=await cartpandaOrderById(await decrypt(data.cipher),orderId);
 const event=await cartpandaOrderSnapshot(order,{manual_fees:manualFees});
 if(!event)return;
 const receipt=await db.rpc('tracking_ingest_cartpanda_snapshot',{
  i:integration.id,g:integration.connection_generation,e:event,h:event.reconciliation_hash,historical:false
 });
 if(receipt.error)throw receipt.error;
 if(receipt.data){
  const result=await db.rpc('tracking_process_receipt',{r:receipt.data});
  if(result.error)throw result.error;
 }
}
Deno.serve(async(req)=>{
 let source:{db:any,id:string,provider:string,generation:string}|undefined;
 let persisting=false;
 try{
  guard();
  if(req.method==='OPTIONS'&&new URL(req.url).searchParams.get('provider')==='collector'){
   const origin=req.headers.get('origin');if(!origin)return json(req,{error:'Origin required'},403);
   const db=service();await checkDatabase(db);const sites=await db.from('tracking_sites').select('id').eq('domain',new URL(origin).hostname).eq('enabled',true).limit(1);
   if(!sites.data?.length)return json(req,{error:'Origin not registered'},403);
   return new Response(null,{status:204,headers:{'Access-Control-Allow-Origin':origin,'Vary':'Origin','Access-Control-Allow-Headers':'content-type','Access-Control-Allow-Methods':'POST,OPTIONS'}});
  }
  if(req.method==='OPTIONS')return json(req,{},204);
  if(req.method!=='POST')return json(req,{error:'POST required'},405);
  const signedRequest=req.clone(),db=service();await checkDatabase(db);const url=new URL(req.url),payload=await body(req),provider=url.searchParams.get('provider');
  let customIntegration:any=null;
  if(provider==='custom'){
   const bearer=req.headers.get('authorization')?.match(/^Bearer (.{1,300})$/)?.[1];
   if(bearer){
    const {data,error}=await db.rpc('tracking_resolve_api_credential',{h:await sha256(bearer)});
    if(!error)customIntegration=data;
   }
  }
  const bucket=provider==='custom'?customIntegration?.id||'custom-invalid':url.searchParams.get('integration')||'custom';
  const limit=await db.rpc('consume_security_rate_limit',{p_bucket_key:'tracking-webhook:'+String(bucket).slice(0,100),p_limit:100,p_window_seconds:60});
  if(limit.error||limit.data?.[0]?.allowed!==true)return json(req,{error:'rate_limit'},429);
  if(provider==='collector'){
   const origin=req.headers.get('origin');if(!origin)return json(req,{error:'Origin required'},403);
   if(!['page_view','view_content','add_to_cart','checkout_click','initiate_checkout'].includes(payload.event_name))return json(req,{error:'Financial events forbidden'},400);
   const tracking=bridgeClick(payload.tracking);const cleaned={event_id:String(payload.event_id||'').slice(0,100),session_id:String(payload.session_id||'').slice(0,100),click_id:String(payload.click_id||'').slice(0,100),event_name:payload.event_name,occurred_at:payload.occurred_at,tracking,persisted:payload.persisted===true};
   const r=await db.rpc('tracking_collect',{p_key:payload.site_key,p_origin:new URL(origin).hostname,p:cleaned});if(r.error)throw r.error;
   return new Response(JSON.stringify({accepted:true}),{status:202,headers:{'Content-Type':'application/json','Access-Control-Allow-Origin':origin,'Vary':'Origin','Cache-Control':'no-store'}});
  }
  let id=url.searchParams.get('integration'),event,generation:string;
  if(provider==='custom'){
   if(!customIntegration)return json(req,{error:'Invalid credential'},401);
   id=customIntegration.id;generation=customIntegration.connection_generation;source={db,id:customIntegration.id,provider,generation};event=normalizeCustom(payload);
  }else{
   if(!id||!checkoutProviders.includes(provider||''))return json(req,{error:'Invalid integration'},400);
   const {row,secrets}=await credential(db,id);if(row.integration.provider!==provider)return json(req,{error:'Provider mismatch'},403);generation=row.integration.connection_generation;
   if(secrets.webhook_only===true){
    if(!await verifyWebhook(provider,signedRequest,payload,secrets))return json(req,{error:'Invalid webhook credential'},401);
    // Private delivery verification never creates a receipt, buyer or order.
    if(url.searchParams.get('verification')==='1'){
     let validation='valid';try{const sample=provider==='kiwify'?{...payload,is_test:false,test:false}:payload;const event=await normalizeWebhook(provider,sample,{...secrets,receivedAt:new Date().toISOString()});if(!event)validation='non_financial';}catch(error){validation=String(error?.message||'invalid').slice(0,100);}
     const keys=(o:any)=>o&&typeof o==='object'?Object.keys(o):[];
     const dates=Object.fromEntries(['created_at','updated_at','approved_date','refunded_at'].map(k=>[k,/^[0-9TZ: .+\-]+$/.test(String(payload[k]))?String(payload[k]).slice(0,40):null]));
     const report={received:true,at:new Date().toISOString(),financial_event_recorded:false,validation,dates,fields:keys(payload),commissions:keys(payload.Commissions),product:keys(payload.Product),tracking:keys(payload.TrackingParameters),provider_headers:Array.from(req.headers.keys()).filter(k=>/kiwify/i.test(k))};
     await db.from('tracking_integrations').update({sync_cursor:{...(row.integration.sync_cursor||{}),webhook_verification:report}}).eq('id',id).eq('connection_generation',generation).eq('connected',true);return json(req,report,200);
    }
    source={db,id,provider,generation};
    const confirmCartpanda=async()=>{
     persisting=true;
     allowReads();
     const status=await queueCartpandaConfirmation(db,row.integration,payload);
     if(status==='orders_access_required'){
      persisting=false;
      const missing=await db.rpc('tracking_checkout_status',{i:id,g:generation,p_code:'cartpanda_orders_access_required'});
      if(missing.error)throw missing.error;
      return json(req,{error:'Cartpanda order API credentials required'},422);
     }
     if(status!=='queued')throw new Error('Cartpanda connection changed');
     const orderId=cartpandaWebhookOrderId(payload);
     if(orderId){
      const confirmation=confirmCartpandaOrder(db,row.integration,orderId,secrets.manual_fees===true).catch(()=>{
       // The periodic review was saved first and can retry a transient failure.
       console.info('tracking-webhook Cartpanda order confirmation deferred:',id);
      });
      const background=(globalThis as any).EdgeRuntime;
      if(background?.waitUntil)background.waitUntil(confirmation);else await confirmation;
     }
     console.info('tracking-webhook queued Cartpanda payment confirmation:',id);
     return json(req,{accepted:true,processing:'confirmation_queued'},202);
    };
    if(provider==='cartpanda'&&cartpandaWebhookNeedsConfirmation(payload))return await confirmCartpanda();
    persisting=true;
    const hash=await sha256(canonicalJSON(payload)),clock=await db.rpc('tracking_webhook_clock',{i:id,h:hash});if(clock.error)throw clock.error;
    persisting=false;
    try{event=await normalizeWebhook(provider,payload,{...secrets,receivedAt:clock.data});}
    catch(error){
     if(error?.message!=='Synthetic events are unavailable'){
      if(provider==='cartpanda')return await confirmCartpanda();
      throw error;
     }
     console.info('tracking-webhook ignored test event:',provider,id);
     return json(req,{accepted:true,processing:'ignored_test'},200);
    }
    if(!event){
     console.info('tracking-webhook ignored non-financial event:',provider,id);
     return json(req,{accepted:true,processing:'ignored'},200);
    }
   }else if(provider==='hotmart'){
    if(!await checkoutAdapters.hotmart.verifyRequest(req,secrets))return json(req,{error:'Invalid Hottok'},401);
    source={db,id,provider,generation};
    event=normalizeHotmart(payload,{...secrets,isTest:false});
   }else{
    allowReads();if(!await constantEqual(url.searchParams.get('ingress_key'),secrets.ingressToken)&&!await checkoutAdapters.custom.verifyRequest(req,{token:secrets.ingressToken}))return json(req,{error:'Ingress credential required'},401);
    const orderId=String(payload.order_id||payload.id||'');if(!orderId||orderId.length>200)throw new Error('Order ID required');
    source={db,id,provider,generation};
    persisting=true;
    const verified=await checkoutAdapters.kiwify.fetchOrder(orderId,secrets);
    persisting=false;
    if(String(verified.id)!==orderId)throw new Error('Authoritative order mismatch');
    // Origin and monetary changes come exclusively from the authenticated API response.
    const eventId='kiwify:'+orderId+':'+String(verified.updated_at)+':'+String(verified.status);
    event=normalizeKiwify(verified,{...secrets,authoritative:true,eventId,isTest:false});
   }
  }
  const events=Array.isArray(event)?event:[event];
  if(!events.length)return json(req,{accepted:true,processing:'ignored'},200);
  // Persist the complete delivery atomically before acknowledging it. The
  // existing durable jobs retry processing if this worker is interrupted.
  const batch=await Promise.all(events.map(async e=>({event:e,hash:await sha256(JSON.stringify(e))})));
  persisting=true;
  const ingested=await db.rpc('tracking_ingest_checkout_batch',{i:id,g:generation,events:batch});if(ingested.error)throw ingested.error;
  const receipts=ingested.data;
  if(!receipts)return json(req,{error:'Connection changed or removed'},409);
  const process=async()=>{for(const r of receipts){const result=await db.rpc('tracking_process_receipt',{r});if(result.error)console.error('tracking-webhook processing queued:',result.error.code||'retry');}};
  const background=(globalThis as any).EdgeRuntime;
  if(background?.waitUntil)background.waitUntil(process().catch(()=>console.error('tracking-webhook processing queued')));else await process();
  if(provider!=='cartpanda')await db.from('tracking_integrations').update({error_code:null}).eq('id',id).eq('connection_generation',generation).eq('connected',true).in('error_code',['payload_incomplete','sync_failed']);
  return json(req,{receipt_id:receipts[0],...(receipts.length>1?{receipt_ids:receipts}:{}),processing:'queued'},202);
 }catch(error){
  const code=persisting?'sync_failed':'payload_incomplete';
  console.error('tracking-webhook rejected:',source?.provider||'request',source?.id||'',persisting?'retryable':error?.code||'validation');
  if(source){
   try{
    const problem=await source.db.rpc('tracking_checkout_status',{i:source.id,g:source.generation,p_code:code});
    if(problem.error)console.error('tracking-webhook incident unavailable:',problem.error.code||'failure');
   }catch{console.error('tracking-webhook incident unavailable');}
  }
  return json(req,{error:persisting?'Temporary order processing failure':'Event rejected; validate authentication and connector diagnostics'},persisting?503:400);
 }
});
