/* Generated from tracking/integration-health.mjs. */
(()=>{
// Safe, actionable diagnostics: never render raw provider messages or credentials.
function integrationHealth(integration={}){
 const code=String(integration.error_code||''),provider=String(integration.provider||'');
 if(!integration.connected)return {kind:'disconnected',label:'Desconectado',reason:'A conexão está desativada.',action:'Reconecte quando quiser retomar as atualizações.'};
 if(provider==='cartpanda'){
  if(code==='cartpanda_duplicate_store')return {kind:'error',label:'Loja já conectada',reason:'Esta loja Cartpanda pertence a outra integração nesta operação.',action:'Abra Integrações e utilize a conexão original da loja.'};
  if(code==='cartpanda_store_mismatch')return {kind:'error',label:'Loja diferente',reason:'As credenciais indicam uma loja diferente desta integração.',action:'Autorize a loja correta em Produtos ou crie uma nova integração.'};
  if(integration.cartpanda_sync_requested_at&&!(Date.parse(integration.retry_after_at)>Date.now()))return {kind:'queued',label:'Sincronizando pedidos',reason:'',action:''};
  if(code==='payload_incomplete')return {kind:'temporary',label:'Pedidos em verificação',reason:'A Magemind recebeu dados incompletos de um ou mais pedidos.',action:'A integração segue conectada. A Magemind consulta a Cartpanda novamente e você também pode sincronizar os pedidos por aqui.'};
  if(code==='cartpanda_orders_access_required')return {kind:'error',label:'Leitura de pedidos pendente',reason:'A consulta de pedidos pela API da Cartpanda não está autorizada.',action:'Confira as credenciais da loja em Produtos. O recebimento pelo webhook continua ativo.'};
 }
 if(!code||code==='sync_requested')return {kind:code?'queued':'healthy',label:code?'Sincronizando':'Conectado',reason:'',action:''};
 if(code==='meta_confirmation_required')return {kind:'authorization',label:'Confirmação na Meta',reason:'A Meta bloqueou temporariamente o acesso à API.',action:'Conclua a confirmação da conta na Meta e sincronize novamente.'};
 if(code==='token_revoked')return {kind:'authorization',label:'Acesso precisa ser renovado',reason:'A autorização expirou ou foi revogada.',action:provider==='meta'?'Abra Conexões e selecione Renovar acesso.':'Reconecte a conta em Integrações.'};
 if(code==='rate_limit')return {kind:'temporary',label:'Limite de consultas',reason:'A plataforma limitou temporariamente as consultas.',action:'A atualização será retomada automaticamente. Não é necessário desconectar.'};
 if(code==='meta_read_denied'||/^provider_http_400_(200|10)$/.test(code))return {kind:'authorization',label:'Permissão de leitura ausente',reason:'A Meta não liberou a leitura da conta de anúncios.',action:'Peça acesso ao administrador da conta na Meta e renove a conexão.'};
 if(/^provider_http_5\d\d/.test(code)||code==='provider_http_400_2'||code==='sync_failed')return {kind:'temporary',label:'Atualização temporariamente indisponível',reason:'Não foi possível concluir a sincronização com a plataforma.',action:'Tentaremos novamente automaticamente. Se persistir, fale com o suporte.'};
 return {kind:'error',label:'Requer atenção',reason:'A plataforma não aceitou a última sincronização.',action:'Tente sincronizar novamente. Se persistir, acione o suporte com o código '+code.replace(/[^a-zA-Z0-9_]/g,'').slice(0,60)+'.'};
}
function integrationNotification(notification={}){
 const provider=notification.integration_provider||notification.provider||notification.order_snapshot?.provider||'';
 const name=notification.integration_name||notification.name||notification.order_snapshot?.integration_name||'';
 const prefix=({meta:'Meta Ads',google:'Google Ads',tiktok:'TikTok Ads',kiwify:'Kiwify',hotmart:'Hotmart',cartpanda:'Cartpanda'}[provider]||'Integração')+(name?' · '+name:'');
 if(notification.failure_resolved)return {title:'Conexão restabelecida',body:prefix+': a sincronização voltou a funcionar.'};
 const code=notification.integration_error_code&&notification.integration_error_code!=='sync_requested'?notification.integration_error_code:notification.incident_error_code||notification.order_snapshot?.error_code;
 const health=integrationHealth({connected:true,provider,error_code:code||'unknown'});
 return {title:'Integração requer atenção',body:prefix+': '+health.reason+' '+health.action};
}

function isCartpandaOrderReviewNotification(notification){
 const provider=notification.integration_provider||notification.order_snapshot?.provider;
 const code=notification.incident_error_code||notification.order_snapshot?.error_code;
 return notification.category==='failure'&&provider==='cartpanda'&&code==='payload_incomplete';
}

window.MagemindIntegrationHealth={integrationHealth,integrationNotification,isCartpandaOrderReviewNotification};
})();
