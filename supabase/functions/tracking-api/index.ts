import {catalogAction,CatalogError} from '../_shared/tracking-catalog.ts';
import {service,userClient,checkDatabase,guard,json,body,credential,encrypt,decrypt,env,sha256,requireMember,allowReads} from '../_shared/tracking-runtime.ts';
import {oauthStart,exchangeOAuth,listAccounts,setMetaStatus,metaFailure,metaProfile,metaAccountManagement,verifyMetaRead,metaRead} from '../_shared/tracking/adapters.mjs';
import {connector,validateWebhookSetup,webhookEndpoint,checkoutInstallRequest} from '../_shared/tracking/connectors.mjs';
import {metaConfig,sessionId} from '../_shared/tracking-oauth.ts';
import {metaColumnReport,metaColumnRequest} from '../_shared/tracking/meta-column-report.mjs';
import {MetaInputError,metaAssetWriteFailure,metaCreateInput,metaCopyInput,metaCreate,metaCopy,metaCreationOptions,metaCreativeDetail,metaCreativePreview,metaEditInput,metaEditSettings,metaEditTarget,metaEdit} from '../_shared/tracking/meta-management.mjs';
import {metaAssets,metaParentSettings,metaUpload,mediaMaxBytes} from '../_shared/tracking/meta-assets.mjs';
import {BodyLimitError,boundedBlob} from '../media-files/request-body.mjs';
const rpc=async(db:any,name:string,args:any={})=>{const r=await db.rpc(name,args);if(r.error)throw r.error;return r.data;};
const supported=(a:any)=>/^act_\d+$/.test(a.account_id)&&['BRL','USD','EUR','JPY','KWD'].includes(a.currency)&&!!a.timezone_name;
const authorizationCodes=new Set(['token_revoked','meta_confirmation_required','meta_read_denied','provider_http_400_200','provider_http_400_10']);
const metaMessages:Record<string,string>={
 token_revoked:'A autorização da Meta expirou ou foi revogada. Renove o acesso em Conexões.',
 meta_confirmation_required:'A Meta solicitou uma confirmação. Abra sua conta Meta, conclua a verificação e teste a conexão.',
 meta_read_denied:'A Meta não liberou a leitura da conta de anúncios. Peça acesso ao administrador da conta e renove a conexão.',
 meta_account_not_authorized:'A conta que você tentou renovar ficou de fora da autorização. Tente novamente com o perfil que tem acesso à conta e selecione-a quando a Meta pedir.',
 meta_grant_expired:'Esta autorização não está disponível para esta sessão. Inicie a conexão novamente e conclua o acesso na mesma aba do painel.',
 meta_connection_changed:'A conta foi alterada enquanto você autorizava o acesso. Confira o estado atual em Conexões.',
 meta_manage_denied:'A conexão está em modo somente leitura. Peça acesso para gerenciar campanhas na Meta e renove a conexão.',
 meta_instagram_access:'A Meta recusou o perfil do Instagram selecionado neste anúncio. Confira se ele está autorizado na conta de anúncios.',
 meta_page_grant_missing:'A autorização atual não inclui gerenciamento de anúncios da Página do Facebook. Em Conexões, renove o acesso selecionando a Página. Se a permissão não aparecer, o administrador precisa habilitá-la no aplicativo da Meta.',
 meta_page_identity_denied:'A Meta recusou a identidade da Página do Facebook nesta conta de anúncios. Confira se o perfil conectado tem a tarefa Anunciar na Página. O perfil do Instagram é opcional.',
 meta_page_access:'A Meta não autorizou esta Página do Facebook para o anúncio. Confira as permissões da Página ou selecione outra identidade.',
 meta_item_permission:'A Meta recusou a permissão para este item. Confira o acesso à Página, ao criativo ou ao recurso selecionado.',
 meta_platform_readonly:'O aplicativo da Magemind está habilitado somente para leitura. Fale com o suporte para liberar o gerenciamento.',
 rate_limit:'A Meta limitou as consultas por alguns instantes. Tente novamente em breve.',
 sync_failed:'A Meta está indisponível para esta conexão. Se persistir, fale com o suporte.',
 ad_status_conflict:'A veiculação mudou ou já está sendo atualizada. Aguarde e atualize a lista.',
 meta_update_unconfirmed:'A Meta ainda não confirmou a alteração. Confira a veiculação após sincronizar a conta.'
};
class MetaError extends Error{
 code: string;
 constructor(code:string){super(metaMessages[code]);this.code=code;}
}
const metaSecrets=(secrets:any)=>({...secrets,version:secrets.version||env('TRACKING_META_VERSION')||'v25.0'});
const isRateLimited=(i:any)=>i.error_code==='rate_limit'&&i.retry_after_at&&new Date(i.retry_after_at)>new Date();
const metaAuthorization=(integration:any)=>{
 if(integration.provider!=='meta'||integration.mode==='simulated'||!integration.connected)throw new Error('Conta Meta real necessária');
 if(authorizationCodes.has(integration.error_code))throw new MetaError(/^provider_http/.test(integration.error_code)?'meta_read_denied':integration.error_code);
 if(isRateLimited(integration))throw new MetaError('rate_limit');
};
async function metaCredentials(db:any,integration:any){
 const {row,secrets}=await credential(db,integration.id);
 if(row.integration.workspace_id!==integration.workspace_id||row.integration.connection_generation!==integration.connection_generation)throw new MetaError('meta_connection_changed');
 return metaSecrets(secrets);
}
async function operationLimit(db:any,key:string,limit:number){
 const result=await rpc(db,'consume_security_rate_limit',{p_bucket_key:key,p_limit:limit,p_window_seconds:60});
 if(result?.[0]?.allowed!==true)throw new MetaError('rate_limit');
}
async function verifyMetaManagement(db:any,integration:any,config:any){
 const [profile,accounts]=await Promise.all([metaProfile(config),listAccounts('meta',config)]);
 const account=accounts.find((item:any)=>item.account_id===integration.account_id);
 if(!account)return null;
 const allowed=metaAccountManagement(profile,account);
 const saved=await rpc(db,'tracking_record_meta_check',{i:integration.id,g:integration.connection_generation,
  profile_id:profile.id,profile_name:profile.name,can_manage:allowed,failure:null});
 if(!saved)throw new MetaError('meta_connection_changed');
 return allowed;
}
async function managementFailure(db:any,integration:any,config:any,error:any){
 const code=error instanceof MetaError?error.code:metaFailure(error,'write');
 if(code==='token_revoked'||code==='meta_confirmation_required'){
  await rpc(db,'tracking_record_meta_check',{i:integration.id,g:integration.connection_generation,
   profile_id:null,profile_name:null,can_manage:null,failure:code});
  return code;
 }
 if(error instanceof MetaError||code==='rate_limit')return code;
 const asset=metaAssetWriteFailure(error);
 if(asset)return asset;
 if(code==='meta_manage_denied'){
  try{return (await verifyMetaManagement(db,integration,config))===false?'meta_manage_denied':'meta_item_permission';}
  catch{return 'meta_item_permission';}
 }
 return code;
}
async function uploadRequest(req:Request){
 const max=mediaMaxBytes+128*1024;
 try{
  const payload=await boundedBlob(req,max,'O arquivo ultrapassa o limite de 20 MB.');
  const form=await new Response(payload,{headers:{'Content-Type':req.headers.get('content-type')||''}}).formData();
  return {action:'meta_upload',workspace:String(form.get('workspace')||''),integration:String(form.get('integration')||''),file:form.get('file')};
 }catch(error){
  throw new MetaInputError(error instanceof BodyLimitError?error.message:'Selecione um arquivo válido para enviar à Meta.');
 }
}
async function installMetaAccounts(db:any,grant:string,userId:string,sid:string,accounts:any[]){
 try{return await rpc(db,'tracking_install_oauth_accounts',{g:grant,u:userId,s:sid,accounts});}
 catch(error){
  if(error?.code==='P0002')throw new MetaError('meta_grant_expired');
  if(error?.code==='40001')throw new MetaError('meta_connection_changed');
  throw error;
 }
}
async function installCheckout(db:any,client:any,input:any,w:string,userId:string,sid:string,provider:string,name:string,secrets:any,hash:string|null=null){
 const request=checkoutInstallRequest(input);
 // A cached panel predating the store picker cannot identify a particular connection.
 if(!input.request_id&&!request.existing){
  const {data,error}=await client.from('tracking_integrations').select('id,name,connected,connection_generation').eq('workspace_id',w).eq('provider',provider);
  if(error)throw error;
  const rows=data||[];
  if(rows.some((row:any)=>row.connected))throw new Error('Atualize o painel para adicionar ou renovar uma integração.');
  const matches=rows.filter((row:any)=>!row.connected&&row.name.trim().toLocaleLowerCase('pt-BR')===name.toLocaleLowerCase('pt-BR'));
  if(matches.length===1){request.existing=matches[0].id;request.generation=matches[0].connection_generation;}
 }
 return rpc(db,'tracking_install_checkout',{w,u:userId,s:sid,p:provider,n:name,c:await encrypt(secrets),k:request.requestId,
  existing:request.existing,expected_generation:request.generation,h:hash});
}
Deno.serve(async(req)=>{
 try{
  guard();if(req.method==='OPTIONS')return json(req,{},204);
  const url=new URL(req.url),db=service();await checkDatabase(db);
  if(url.searchParams.has('callback')){
   const destination=new URL('/',env('TRACKING_FRONTEND_ORIGIN'));
   try{
    allowReads();if(url.searchParams.get('callback')!=='meta')throw new Error('Invalid provider');
    const hash=await sha256(url.searchParams.get('state')||''),state=await rpc(db,'tracking_oauth_consume',{h:hash});
    if(state.provider!=='meta'||url.searchParams.has('error')||!url.searchParams.get('code'))throw new Error('OAuth cancelled');
    const config=await metaConfig(db),tokens=await exchangeOAuth('meta',config,url.searchParams.get('code'));
    const grant=await rpc(db,'tracking_oauth_finish',{h:hash,c:await encrypt({...tokens,version:config.version,allowManagement:config.allowManagement})});
    destination.search=new URLSearchParams({tracking_oauth:grant,tracking_workspace:state.workspace_id});
   }catch(error){const code=metaFailure(error);destination.searchParams.set('tracking_oauth_error',code==='sync_failed'?'authorization':code);}
   return new Response(null,{status:303,headers:{Location:destination.href,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});
  }
  if(req.method!=='POST')return json(req,{error:'POST required'},405);
  const {client,user}=await userClient(req),sid=sessionId(req);
  const input=req.headers.get('content-type')?.startsWith('multipart/form-data')?await uploadRequest(req):await body(req);
  if(input.action==='platform_status')return json(req,await rpc(client,'tracking_platform_status'));
  if(input.action==='platform_save'){
   const safe=await rpc(client,'tracking_platform_status');if(!safe.can_configure)throw new Error('Forbidden');
   const secret=String(input.client_secret||'').trim();if(secret&&!/^[a-f0-9]{32}$/i.test(secret))throw new Error('Informe o segredo válido do aplicativo da Meta');
   await rpc(client,'tracking_platform_save',{p:{app_id:String(input.app_id||''),config_id:String(input.config_id||''),api_version:'v25.0',allow_management:input.allow_management===true},c:secret?await encrypt({clientSecret:secret}):null});return json(req,{saved:true});
  }
  const w=String(input.workspace||'');
  if(input.action==='meta_creative_preview'){
   allowReads();
   const accountId=String(input.account_id||''),entityId=String(input.entity_id||'');
   if(!/^act_\d{1,24}$/.test(accountId)||!/^\d{1,40}$/.test(entityId))throw new MetaInputError('Selecione um anúncio da conta selecionada.');
   const [account,connection,ad]=await Promise.all([
    client.from('tracking_ad_accounts').select('account_id').eq('workspace_id',w).eq('provider','meta').eq('account_id',accountId).eq('selected',true).maybeSingle(),
    client.from('tracking_integrations').select('*').eq('workspace_id',w).eq('provider','meta').eq('account_id',accountId).eq('connected',true).maybeSingle(),
    client.from('tracking_ad_entities').select('creative_id').eq('workspace_id',w).eq('provider','meta').eq('account_id',accountId).eq('entity_id',entityId).eq('level','ad').maybeSingle()
   ]);
   if(account.error||connection.error||ad.error||!account.data||!connection.data||!ad.data)throw new Error('Forbidden');
   const creativeId=ad.data.creative_id;
   if(!creativeId||creativeId!==input.creative_id)return json(req,{creative_id:creativeId,urls:[]});
   metaAuthorization(connection.data);
   await operationLimit(db,'tracking-meta-preview:'+user.id,45);
   try{return json(req,await metaCreativePreview(await metaCredentials(db,connection.data),creativeId));}
   catch(error){if(error instanceof MetaInputError||error instanceof MetaError)throw error;throw new MetaError(metaFailure(error));}
  }
  if(input.action==='meta_creative_detail'){
   allowReads();
   const report=metaColumnRequest({...input,level:'ad',fields:[],settings:[]});
   if(!/^\d{1,40}$/.test(input.entity_id))throw new MetaInputError('Selecione um anúncio da conta selecionada.');
   const [account,connection]=await Promise.all([
    client.from('tracking_ad_accounts').select('currency').eq('workspace_id',w).eq('provider','meta').eq('account_id',report.accountId).eq('selected',true).maybeSingle(),
    client.from('tracking_integrations').select('*').eq('workspace_id',w).eq('provider','meta').eq('account_id',report.accountId).eq('connected',true).maybeSingle()
   ]);
   if(account.error||connection.error||!account.data||!connection.data)throw new Error('Forbidden');
   metaAuthorization(connection.data);
   await operationLimit(db,'tracking-meta-creative:'+user.id,40);
   try{
    return json(req,await metaCreativeDetail(await metaCredentials(db,connection.data),report.accountId,input.entity_id,report,account.data.currency));
   }catch(error){if(error instanceof MetaInputError||error instanceof MetaError)throw error;throw new MetaError(metaFailure(error));}
  }
  if(input.action==='meta_column_report'){
   allowReads();
   const request=metaColumnRequest(input);
   const [account,integration]=await Promise.all([
    client.from('tracking_ad_accounts').select('account_id').eq('workspace_id',w).eq('provider','meta').eq('account_id',request.accountId).eq('selected',true).maybeSingle(),
    client.from('tracking_integrations').select('id,error_code,retry_after_at,connection_generation').eq('workspace_id',w).eq('provider','meta').eq('account_id',request.accountId).eq('connected',true).neq('mode','simulated').maybeSingle()
   ]);
   if(account.error||integration.error||!account.data||!integration.data)throw new Error('Forbidden');
   const active=integration.data;
   if(authorizationCodes.has(active.error_code))throw new MetaError(active.error_code.startsWith('provider_http_')?'meta_read_denied':active.error_code);
   if(isRateLimited(active))throw new MetaError('rate_limit');
   const limit=await rpc(db,'consume_security_rate_limit',{p_bucket_key:'tracking-meta-columns:'+user.id,p_limit:45,p_window_seconds:60});
   if(limit?.[0]?.allowed!==true)throw new MetaError('rate_limit');
   const {row,secrets}=await credential(db,active.id);
   if(row.integration.workspace_id!==w||row.integration.connection_generation!==active.connection_generation)throw new MetaError('meta_connection_changed');
   try{return json(req,await metaColumnReport(metaSecrets(secrets),request));}
   catch(error){throw new MetaError(metaFailure(error));}
  }
  await requireMember(client,w,user.id,true);
  if(input.action==='meta_recent_changes')return json(req,{rows:await rpc(db,'tracking_meta_recent',{w,u:user.id})});
  if(input.action==='queue_ads_sync'){
   allowReads();const {data:rows,error}=await client.from('tracking_integrations').select('id,provider,error_code,retry_after_at').eq('workspace_id',w).eq('connected',true).in('provider',['meta','google']);if(error)throw error;
   let requested=0;for(const i of rows||[]){
    if(authorizationCodes.has(i.error_code)||isRateLimited(i))continue;
    const query=db.from('tracking_integrations').update({error_code:'sync_requested',retry_after_at:null}).eq('id',i.id).eq('workspace_id',w).eq('connected',true);
    const saved=await (i.error_code?query.eq('error_code',i.error_code):query.is('error_code',null)).select('id');if(saved.error)throw saved.error;
    requested+=saved.data.length;
   }
   return json(req,{requested,status:'queued'});
  }
  if(input.action==='oauth_start'){
   allowReads();if(input.provider!=='meta')throw new Error('Plataforma indisponível');
   const config=await metaConfig(db),state=crypto.randomUUID()+crypto.randomUUID();
   const args={h:await sha256(state),w,u:user.id,s:sid};
   if(input.integration){
    try{await rpc(db,'tracking_begin_meta_renewal',{...args,i:input.integration});}
    catch(error){if(error?.code==='P0002')throw new MetaError('meta_connection_changed');throw error;}
   }else await rpc(db,'tracking_oauth_begin',{...args,p:'meta'});
   return json(req,{url:await oauthStart('meta',{...config,state,reconnect:!!input.integration||input.reconnect===true})});
  }
  if(['oauth_accounts','oauth_select'].includes(input.action)){
   allowReads();
   let grant;
   try{grant=await rpc(db,'tracking_oauth_grant',{g:input.grant,u:user.id,s:sid});}
   catch(error){if(error?.code==='P0002')throw new MetaError('meta_grant_expired');throw error;}
   if(grant.workspace_id!==w)throw new Error('Forbidden');
   const renewalId=grant.renewal_integration_id;
   if(renewalId&&input.action!=='oauth_accounts')throw new MetaError('meta_connection_changed');
   const secrets=metaSecrets(await decrypt(grant.cipher));
   let accounts,profile;
   try{
    profile=await metaProfile(secrets);
    accounts=(await listAccounts('meta',secrets)).filter(supported).map((a:any)=>({
     account_id:a.account_id,name:a.name,currency:a.currency,timezone:a.timezone_name,
     profile_id:profile.id,profile_name:profile.name,management_access:metaAccountManagement(profile,a)
    }));
   }catch(error){throw new MetaError(metaFailure(error));}
   if(renewalId){
    const {data:target,error}=await client.from('tracking_integrations').select('account_id')
      .eq('workspace_id',w).eq('provider','meta').eq('id',renewalId).maybeSingle();
    if(error)throw error;
    if(!target)throw new MetaError('meta_connection_changed');
    const selected=accounts.find((a:any)=>a.account_id===target.account_id);
    if(!selected)throw new MetaError('meta_account_not_authorized');
    try{await verifyMetaRead(secrets,selected.account_id);}
    catch(error){throw new MetaError(metaFailure(error));}
    await installMetaAccounts(db,input.grant,user.id,sid,[selected]);
    return json(req,{renewed:{name:selected.name,management_access:selected.management_access}});
   }
   if(input.action==='oauth_accounts'){
    const linked=await client.from('tracking_integrations').select('account_id,provider_profile_id,error_code')
     .eq('workspace_id',w).eq('provider','meta').eq('connected',true);
    if(linked.error)throw linked.error;
    const current=new Map((linked.data||[]).map((a:any)=>[a.account_id,a]));
    return json(req,{profile:profile.name,accounts:accounts.map((a:any)=>{
     const previous:any=current.get(a.account_id);
     return {...a,connected:Boolean(previous),needs_access:Boolean(previous&&authorizationCodes.has(previous.error_code))};
    })});
   }
   const ids=input.accounts;if(!Array.isArray(ids)||ids.length<1||ids.length>20||new Set(ids).size!==ids.length||ids.some((id:string)=>!accounts.some((a:any)=>a.account_id===id)))throw new Error('Selecione as contas autorizadas');
   const count=await installMetaAccounts(db,input.grant,user.id,sid,accounts.filter((a:any)=>ids.includes(a.account_id)));return json(req,{connected:count});
  }
  if(input.action==='create_api'){
   const name=String(input.name||'').trim();if(!name||name.length>120)throw new Error('Informe o nome da conexão');
   const proposed=crypto.randomUUID()+crypto.randomUUID();
   const installed=await installCheckout(db,client,input,w,user.id,sid,'custom',name,{apiToken:proposed},await sha256(proposed));
   const token=installed.reused?(await credential(db,installed.integration)).secrets.apiToken:proposed;
   if(!token)throw new Error('Atualize as integrações e gere uma nova credencial.');
   return json(req,{integration:installed.integration,name:installed.name,reused:installed.reused,token,endpoint:env('TRACKING_CALLBACK_ORIGIN')+'/functions/v1/tracking-webhook?provider=custom'});
  }
  if(input.action==='create_webhook'){
   const setup=validateWebhookSetup(input.provider,input),recipientSource=String(input.recipientSource||'PRODUCER');
   if(!['PRODUCER','AFFILIATE','COPRODUCER'].includes(recipientSource))throw new Error('Selecione seu papel na venda');
   if(connector(input.provider).manualFees&&(input.manual_fees!==true||recipientSource!=='PRODUCER'))throw new Error('Confirme a configuração de taxas e custos da loja');
   const secrets={...setup.secrets,ingressToken:crypto.randomUUID()+crypto.randomUUID(),webhook_only:true,recipientSource,manual_fees:connector(input.provider).manualFees===true,timezone:input.provider==='kiwify'?'UTC':'America/Sao_Paulo'};
   const installed=await installCheckout(db,client,input,w,user.id,sid,input.provider,setup.name,secrets);
   const token=installed.reused?(await credential(db,installed.integration)).secrets.ingressToken:secrets.ingressToken;
   if(!token)throw new Error('Reconecte a plataforma para gerar o endereço privado.');
   return json(req,{integration:installed.integration,name:installed.name,reused:installed.reused,webhook:webhookEndpoint(env('TRACKING_CALLBACK_ORIGIN'),input.provider,installed.integration,token)});
  }
  const {data:integration,error}=await client.from('tracking_integrations').select('*').eq('workspace_id',w).eq('id',input.integration).single();if(error||!integration)throw new Error('Integration inaccessible');
  if(['meta_create_options','meta_asset_options','meta_parent_options','meta_edit_options','meta_upload','meta_validate_ad','meta_create','meta_edit','meta_duplicate'].includes(input.action)){
   allowReads();metaAuthorization(integration);
   if(!(await metaConfig(db)).allowManagement)throw new MetaError('meta_platform_readonly');
   const {data:selected,error:selectedError}=await client.from('tracking_ad_accounts').select('account_id').eq('workspace_id',w)
    .eq('provider','meta').eq('account_id',integration.account_id).eq('selected',true).maybeSingle();
   if(selectedError||!selected)throw new Error('Forbidden');
   const config=await metaCredentials(db,integration);
   if(config.allowManagement===false)throw new MetaError('meta_manage_denied');
   if(integration.management_access===false){
    if(!['meta_create','meta_validate_ad'].includes(input.action))throw new MetaError('meta_manage_denied');
    await operationLimit(db,'tracking-meta-recheck:'+user.id,6);
    if((await verifyMetaManagement(db,integration,config))!==true)throw new MetaError('meta_manage_denied');
   }
   const ownedLevel=async(entityId:string,level:string)=>{
    const found=await client.from('tracking_ad_entities').select('entity_id').eq('workspace_id',w).eq('provider','meta')
     .eq('account_id',integration.account_id).eq('entity_id',entityId).eq('level',level).maybeSingle();
    if(found.error||!found.data)throw new MetaInputError('Selecione um item deste nível na conta escolhida.');
   };
   if(input.action==='meta_create_options'){
    await operationLimit(db,'tracking-meta-library:'+user.id,25);
    return json(req,await metaCreationOptions(config,integration.account_id,input.level));
   }
   if(['meta_asset_options','meta_parent_options','meta_edit_options','meta_upload'].includes(input.action)){
    const uploading=input.action==='meta_upload';
    await operationLimit(db,(uploading?'tracking-meta-upload:':'tracking-meta-assets:')+user.id,uploading?6:45);
    try{
     if(uploading)return json(req,{asset:await metaUpload(config,integration.account_id,input.file)});
     if(input.action==='meta_edit_options'){
      const target=metaEditTarget(input);
      await ownedLevel(target.entity,target.level);
      const settings=await metaEditSettings(config,integration.account_id,target);
      return json(req,{...settings,revision:await sha256(JSON.stringify(settings))});
     }
     if(input.action==='meta_parent_options')return json(req,await metaParentSettings(config,integration.account_id,input.entity_id,input.level==='group'?'group':'campaign'));
     return json(req,await metaAssets(config,integration.account_id,input));
    }catch(error){
     if(error instanceof MetaInputError)throw error;
     const code=metaFailure(error,uploading?'write':'read');
     if(['token_revoked','meta_confirmation_required','rate_limit'].includes(code))throw new MetaError(code);
     if(uploading){
      const status=Number((error as any)?.providerCode);
      throw new MetaInputError([10,200,294].includes(status)?'A Meta não permitiu adicionar mídia nesta conta. Confira o acesso em Conexões.':
       'O arquivo não foi confirmado pela Meta. Confira a biblioteca antes de reenviar.');
     }
     throw new MetaInputError(input.action==='meta_edit_options'?'A Meta não disponibilizou as configurações deste item. Confira a conexão da conta.':
      'A Meta não disponibilizou esta seção da biblioteca. Confira o acesso à Página, ao perfil ou à conta em Conexões.');
    }
   }
   const validateAd=input.action==='meta_validate_ad';
   if(!validateAd&&(typeof input.request_id!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input.request_id))){
    throw new MetaInputError('Reabra o formulário para solicitar esta alteração.');
   }
   const create=validateAd||input.action==='meta_create',edit=input.action==='meta_edit';
   const request:any=create?metaCreateInput(input):edit?metaEditInput(input):metaCopyInput(input);
   if(validateAd&&request.level!=='ad')throw new MetaInputError('Selecione um anúncio para validar.');
   const parentLevel=request.level==='group'?'campaign':'group';
   if(request.parent)await ownedLevel(request.parent,parentLevel);
   if(!create)await ownedLevel((request as any).entity,request.level);
   if(validateAd){
    await operationLimit(db,'tracking-meta-validate:'+user.id,15);
    try{return json(req,await metaCreate(config,integration.account_id,request,fetch,{validateOnly:true,applyPlacements:input.adjust_empty_set===true}));}
    catch(error:any){
     if(error instanceof MetaInputError)throw error;
     const code=await managementFailure(db,integration,config,error);
     if(error.providerCode)console.warn('Meta validation rejected',error.providerStage,code,error.providerCode,error.providerSubcode);
     if(code==='meta_update_unconfirmed'&&error.providerCode&&error.providerStatus<500){
      throw new MetaInputError(error.publicDetail||error.providerDetail||'A Meta recusou a configuração do anúncio.');
     }
     throw new MetaError(code);
    }
   }
   await operationLimit(db,'tracking-meta-write:'+user.id,24);
   const i=integration.id,g=integration.connection_generation,r=input.request_id;
   const change=await rpc(db,'tracking_begin_meta_change',{i,g,r,u:user.id,a:input.action,h:await sha256(JSON.stringify(request))});
   if(!change.fresh)return json(req,change);
   try{
    let result:any;
    if(edit){
     const current=await metaEditSettings(config,integration.account_id,request);
     if(request.revision!==await sha256(JSON.stringify(current)))throw new MetaInputError('Este item mudou na Meta. Reabra o editor para carregar a configuração atual.');
     result=await metaEdit(config,integration.account_id,request,current);
    }else result=await (create?metaCreate:metaCopy)(config,integration.account_id,request);
    const status=result.provider_request||result.copy_plan?'pending':'done';
    if(!await rpc(db,'tracking_finish_meta_change',{i,g,r,s:status,p:result,m:null}))throw new MetaError('meta_update_unconfirmed');
    const {provider_request,copy_plan,...safe}=result;
    return json(req,{state:status,result:safe});
   }catch(error:any){
    const code=await managementFailure(db,integration,config,error);
    const rejected=error instanceof MetaInputError||Number(error.providerCode)>0&&error.providerStatus<500||authorizationCodes.has(code)||code==='rate_limit';
    const message=error instanceof MetaInputError?error.message:rejected?
     (code.startsWith('meta_page_')?metaMessages[code]:null)||error.publicDetail||metaMessages[code]&&code!=='meta_update_unconfirmed'&&metaMessages[code]||'A Meta recusou a configuração. Confira os dados informados.':
     'A Meta ainda não confirmou a operação. Confira a lista de campanhas antes de tentar de novo.';
    const result=error.savedCreativeId?{creative_id:error.savedCreativeId}:null;
    await rpc(db,'tracking_finish_meta_change',{i,g,r,s:rejected?'failed':'uncertain',p:result,m:message});
    if(error.providerCode)console.warn('Meta operation rejected',input.action,request.level,error.providerStage,code,error.providerCode,error.providerSubcode);
    return json(req,{state:rejected?'failed':'uncertain',result,message,code});
   }
  }
  if(['meta_test','meta_profile_add'].includes(input.action)){
   allowReads();
   if(integration.provider!=='meta'||!integration.connected||integration.mode==='simulated')throw new Error('Conta Meta real necessária');
   const record=(profile_id:any,profile_name:any,can_manage:any,failure:any)=>rpc(db,'tracking_record_meta_check',{
    i:integration.id,g:integration.connection_generation,profile_id,profile_name,can_manage,failure
   });
   let secrets,profile,accounts;
   try{
    secrets=metaSecrets((await credential(db,integration.id)).secrets);
    profile=await metaProfile(secrets);
    accounts=await listAccounts('meta',secrets);
    const account=accounts.find((a:any)=>a.account_id===integration.account_id);
    if(!account){const error=new Error('meta_read_denied');throw Object.assign(error,{providerCode:200});}
    await verifyMetaRead(secrets,integration.account_id);
    if(!await record(profile.id,profile.name,metaAccountManagement(profile,account),null))throw new MetaError('ad_status_conflict');
    if(input.action==='meta_test')return json(req,{ok:true,management_access:metaAccountManagement(profile,account)});
   }catch(error){
    if(error instanceof MetaError)throw error;
    const code=metaFailure(error);
    await record(null,null,null,authorizationCodes.has(code)?code:null);
    throw new MetaError(code);
   }
   const h=await sha256(crypto.randomUUID()+crypto.randomUUID());
   await rpc(db,'tracking_oauth_begin',{h,w,u:user.id,p:'meta',s:sid});
   await rpc(db,'tracking_oauth_consume',{h});
   const grant=await rpc(db,'tracking_oauth_finish',{h,c:await encrypt(secrets)});
   return json(req,{grant});
  }
  if(['catalog_connect','catalog_sync','catalog_detail','catalog_update'].includes(input.action))return json(req,await catalogAction(db,integration,input));
  if(input.action==='webhook_details'){
   connector(integration.provider);const {secrets}=await credential(db,integration.id);if(!secrets.ingressToken)throw new Error('Reconecte a plataforma para gerar o endereço privado');return json(req,{provider:integration.provider,name:integration.name,webhook:webhookEndpoint(env('TRACKING_CALLBACK_ORIGIN'),integration.provider,integration.id,secrets.ingressToken)});
  }
  if(input.action==='ad_status'){
   allowReads();
   if(integration.provider!=='meta'||integration.mode==='simulated'||!integration.connected)throw new Error('Conta Meta real necessária');
   if(!['ACTIVE','PAUSED'].includes(input.status)||!/^\d{1,40}$/.test(input.entity_id)||!Number.isInteger(input.revision))throw new Error('Informe um estado de anúncio válido.');
   const platform=await metaConfig(db);
   if(!platform.allowManagement)throw new MetaError('meta_platform_readonly');
   if(authorizationCodes.has(integration.error_code))throw new MetaError(/^provider_http/.test(integration.error_code)?'meta_read_denied':integration.error_code);
   if(isRateLimited(integration))throw new MetaError('rate_limit');
   if(integration.management_access===false)throw new MetaError('meta_manage_denied');
   const i=integration.id,g=integration.connection_generation,e=input.entity_id;
   const claim=await rpc(db,'tracking_claim_ad_status',{i,g,e,v:input.revision});
   if(!claim)throw new MetaError('ad_status_conflict');
   const finish=(target:string|null,resync:boolean)=>rpc(db,'tracking_finish_ad_status',{i,g,e,claim,target,actor:user.id,resync});
   let config;
   try{
    const {row,secrets}=await credential(db,i);
    if(row.integration.connection_generation!==g)throw new MetaError('ad_status_conflict');
    if(secrets.allowManagement===false)throw new MetaError('meta_manage_denied');
    config=metaSecrets(secrets);
    try{await setMetaStatus(config,e,input.status);}
    catch(error){
     if(metaFailure(error,'write')!=='meta_update_unconfirmed')throw error;
     const current=await metaRead(config,e,{fields:'configured_status,status'}).catch(()=>null);
     if((current?.configured_status||current?.status)!==input.status)throw error;
    }
   }catch(error){
    const code=config?await managementFailure(db,integration,config,error):error instanceof MetaError?error.code:metaFailure(error,'write');
    await finish(null,code==='meta_update_unconfirmed');
    throw new MetaError(code);
   }
   if(!await finish(input.status,true))throw new MetaError('meta_update_unconfirmed');
   return json(req,{status:input.status});
  }
  if(input.action==='api_token'){
   if(integration.provider!=='custom'||!integration.connected)throw new Error('Reconecte a API de pedidos para gerar uma credencial.');
   const proposed=crypto.randomUUID()+crypto.randomUUID();
   const installed=await installCheckout(db,client,{request_id:input.request_id||crypto.randomUUID(),integration:integration.id,generation:input.generation||integration.connection_generation},w,user.id,sid,'custom',integration.name,{apiToken:proposed},await sha256(proposed));
   const token=installed.reused?(await credential(db,installed.integration)).secrets.apiToken:proposed;
   if(!token)throw new Error('Atualize as integrações e gere uma nova credencial.');
   return json(req,{integration:installed.integration,name:installed.name,token,endpoint:env('TRACKING_CALLBACK_ORIGIN')+'/functions/v1/tracking-webhook?provider=custom',notice:'Exibido uma vez; mantenha em local privado.'});
  }
  if(input.action==='queue_sync'){
   allowReads();
   if(!integration.connected)throw new Error('Reconecte a plataforma para sincronizar.');
   if(integration.provider==='meta'&&authorizationCodes.has(integration.error_code))throw new MetaError(/^provider_http/.test(integration.error_code)?'meta_read_denied':integration.error_code);
   if(isRateLimited(integration))return json(req,{status:'rate_limit'});
   if(integration.provider==='cartpanda'){
    const status=await rpc(db,'tracking_request_cartpanda_sync',{i:integration.id,g:integration.connection_generation});
    if(status==='orders_access_required')return json(req,{status});
    if(status!=='queued')throw new Error('Atualize a lista de integrações e tente novamente.');
    return json(req,{status});
   }
   const saved=await db.from('tracking_integrations').update({error_code:'sync_requested',retry_after_at:null})
    .eq('id',integration.id).eq('connected',true).eq('connection_generation',integration.connection_generation);
   if(saved.error)throw saved.error;
   return json(req,{status:'queued'});
  }
  throw new Error('Ação indisponível');
 }catch(error){
  if(error instanceof CatalogError||error instanceof MetaInputError)return json(req,{error:error.message},422);
  if(error instanceof MetaError)return json(req,{error:error.message,code:error.code},error.code==='rate_limit'?429:error.code==='ad_status_conflict'?409:422);
  console.error('tracking-api rejected:',error?.code||'validation');
  const msg=String(error?.message||'');
  const safe=/^(Informe|Conta não|Conta Meta|Selecione|Confirme|Reconecte|O login da Meta|A Meta|Atualize|Forbidden|Unauthorized|Plataforma|Limite de 10|Integração indisponível)/.test(msg)?msg:'Não foi possível concluir. Confira a conexão e as permissões da plataforma.';
  return json(req,{error:safe},msg==='Unauthorized'?401:error?.code==='54000'?409:400);
 }
});
