import {imageLimits, MediaError} from '../media-files/image-format.js';
import {BodyLimitError, boundedBlob} from '../media-files/request-body.mjs';
import {validateDocument} from './document-format.mjs';

const MAX_FILE=imageLimits.document.bytes,MAX_BODY=MAX_FILE+64*1024;
const uuid=value=>/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value||'');
class Rejected extends Error{constructor(message,status=400,code='invalid_request',limit){super(message);Object.assign(this,{status,code,limit});}}
export async function handleDocumentRequest(req,config){
 const headers={'Content-Type':'application/json','Cache-Control':'no-store','Vary':'Origin','Access-Control-Allow-Origin':config.origin,'Access-Control-Allow-Headers':'authorization,apikey,content-type,x-client-info','Access-Control-Allow-Methods':'POST,OPTIONS'};
 const json=(data,status=200)=>new Response(status===204?null:JSON.stringify(data),{status,headers});
 let db,call,reservedPath=null,deletePath=null,deleteId=null,committed=false;
 try{
  if(req.headers.get('origin')&&req.headers.get('origin')!==config.origin)throw new Rejected('Origem não autorizada.',403);
  if(req.method==='OPTIONS')return json({},204);
  if(req.method!=='POST')throw new Rejected('Método não permitido.',405);
  const bearer=req.headers.get('authorization')||'';if(!bearer.startsWith('Bearer '))throw new Rejected('Sessão expirada. Entre novamente.',401);
  const userClient=config.createClient(config.url,config.anonKey,{global:{headers:{Authorization:bearer}},auth:{persistSession:false}});
  const{data,error}=await userClient.auth.getUser();if(error||!data?.user)throw new Rejected('Sessão expirada. Entre novamente.',401);
  let claims;try{const payload=bearer.slice(7).split('.')[1].replace(/-/g,'+').replace(/_/g,'/');claims=JSON.parse(atob(payload));}catch{throw new Rejected('Sessão inválida.',401);}
  if(!uuid(claims.session_id))throw new Rejected('Sessão expirada. Entre novamente.',401);
  db=config.createClient(config.url,config.serviceKey,{auth:{persistSession:false}});
  call=async input=>{const{data:result,error}=await db.rpc('document_file_action',{p:{...input,actor:data.user.id,session:claims.session_id}});if(error)throw error;return result;};
  const {data:rate,error:rateError}=await db.rpc('consume_security_rate_limit',{p_bucket_key:'document-file:'+data.user.id,p_limit:20,p_window_seconds:60});
  if(rateError)throw rateError;
  if(!rate?.[0]?.allowed)throw new Rejected('Muitos envios seguidos. Aguarde um minuto e tente novamente.',429);
  const multipart=(req.headers.get('content-type')||'').startsWith('multipart/form-data');
  const payload=await boundedBlob(req,multipart?MAX_BODY:64*1024,'Selecione um arquivo de até 5 MB.');
  const input=multipart?await new Response(payload,{headers:{'Content-Type':req.headers.get('content-type')}}).formData():JSON.parse(await payload.text());
  const value=key=>multipart?input.get(key):input[key];
  const action=value('action'),id=value('id')||null;
  if(id!==null&&!uuid(id))throw new Rejected('Documento inválido.');
  // Retry cleanup from a previous successful replacement without touching
  // historical unlinked files or files still referenced by any document.
  const cleanup=await call({action:'cleanup'});
  if(cleanup.paths?.length){const removed=await db.storage.from('magemind-docs').remove(cleanup.paths);if(removed.error)console.error('document-files: previous cleanup deferred');}
  if(action==='delete'){
   if(!id)throw new Rejected('Documento inválido.');deleteId=id;
   const info=await call({action:'delete_begin',id});deletePath=info.path;
   if(deletePath){const removed=await db.storage.from('magemind-docs').remove([deletePath]);if(removed.error)throw new Rejected('Não foi possível remover o arquivo. Tente novamente.',503);}
   const removed=await call({action:'delete_commit',id,path:deletePath});committed=true;return json(removed);
  }
  if(action!=='save')throw new Rejected('Ação indisponível.');
  const fields={id,name:String(value('name')||'').trim(),category:String(value('category')||''),client:value('client')||null,visibility:value('visibility')||'internal'};
  if(!fields.name||fields.name.length>180)throw new Rejected('Digite um nome de até 180 caracteres.');
  const file=multipart?input.get('file'):null;
  if(file&&typeof file.arrayBuffer==='function'){
   if(file.size<1||file.size>MAX_FILE)throw new Rejected('Selecione um arquivo de até 5 MB.',413);
   const contentType=await validateDocument(file);
   const reservation=await call({...fields,action:'begin',bytes:file.size,file_name:file.name});reservedPath=reservation.path;
   const uploaded=await db.storage.from('magemind-docs').upload(reservedPath,file.slice(0,file.size,contentType),{upsert:false,contentType});
   if(uploaded.error)throw new Rejected('Não foi possível enviar o arquivo. Tente novamente.',503);
   const result=await call({...fields,action:'commit',path:reservedPath});committed=true;
   try{const cleanup=await call({action:'cleanup'});if(cleanup.paths?.length){const old=await db.storage.from('magemind-docs').remove(cleanup.paths);if(old.error)console.error('document-files: previous object cleanup pending');}}catch{console.error('document-files: previous object cleanup pending');}
   return json({document:result.document});
  }
  if(!id)throw new Rejected('Selecione um arquivo.');
  const updated=await call({...fields,action:'update'});return json({document:updated.document});
 }catch(error){
  if(error instanceof BodyLimitError||error instanceof MediaError)return json({error:error.message,code:'invalid_file'},error instanceof BodyLimitError?413:400);
  if(!committed&&reservedPath&&db&&call){
   try{await db.storage.from('magemind-docs').remove([reservedPath]);await call({action:'abort',path:reservedPath});}catch{console.error('document-files: upload cleanup pending');}
  }
  if(!committed&&deletePath&&call){try{await call({action:'delete_abort',id:deleteId,path:deletePath});}catch{console.error('document-files: delete retry pending');}}
  let detail;try{detail=JSON.parse(error.details);}catch{}
  if(detail?.code==='document_quota_exceeded'){
   const limit=Number(detail.limit_bytes),mb=Math.round(limit/1024/1024);
   return json({error:`O limite de armazenamento desta conta é de ${mb} MB. Exclua arquivos que não usa mais ou substitua-os por versões comprimidas para adicionar novos documentos.`,code:detail.code,limit_bytes:limit},409);
  }
  const message=String(error.message||'');
  const safe=error instanceof Rejected||/^(Sessão|Sem permissão|Sua conta|Selecione|Somente a equipe|Cliente indisponível|Este documento|O envio|O arquivo enviado|Preencha|Documento indisponível|Não foi possível remover|O armazenamento)/.test(message);
  if(!safe)console.error('document-files rejected:',error.code||'validation');
  return json({error:safe?message:'Não foi possível salvar o documento. Tente novamente.',code:error instanceof Rejected?error.code:'document_operation_failed'},error.status||(error.code==='42501'?403:400));
 }
}
