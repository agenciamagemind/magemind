(() => {
 'use strict';
 const specs=window.MagemindWebhookConnectors;
 const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
 const edge=data=>window.MagemindTrackingBackend.edge({workspace:c.state.workspace,...data});
 const api=window.MAGEMIND_TRACKING_ENV.supabaseUrl+'/functions/v1/tracking-api?callback=meta';
 const adPlatforms=['meta','google','tiktok'];
 const metaId=id=>/^act_\d+$/.test(id||'');
 const authKey='magemind-meta-return';
 const reconnectKey='magemind-meta-reconnect';
 const checkoutLimit=10;
 const linkIcon='<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M10 13a4 4 0 0 0 6 .3l3.1-3.1a4 4 0 0 0-5.7-5.7l-1.7 1.7M14 11a4 4 0 0 0-6-.3l-3.1 3.1a4 4 0 0 0 5.7 5.7l1.7-1.7" stroke-linecap="round"/></svg>';
 let c;
 const configure=context=>{c=context;};
 const status=i=>window.MagemindIntegrationHealth.integrationHealth(i);
 const action=(label,name,id='',style='quiet')=>'<button type="button" class="'+style+'" data-action="'+name+'"'+(id?' data-id="'+esc(id)+'"':'')+'>'+label+'</button>';
 const support=(message='Olá! Preciso de ajuda com a conexão de anúncios na Magemind.')=>{
  const phone=(typeof getAgencyPhone==='function'?String(getAgencyPhone()||'').replace(/\D/g,''):'')||'554899391390';
  return '<a class="mt-support-link" href="https://wa.me/'+phone+'?text='+encodeURIComponent(message)+'" target="_blank" rel="noopener noreferrer">Suporte pelo WhatsApp</a>';
 };
 const accessHelp='Confira sua função na conta de anúncios da Meta. Peça ao administrador acesso para gerenciar campanhas e renove a conexão.';
 const checkoutProvider=p=>p==='custom'||Object.hasOwn(specs,p);
 const checkoutButton=(label,name,provider,id='',primary=false,disabled=false)=>'<button type="button" class="'+(primary?'primary':'quiet')+'" data-action="'+name+'" data-provider="'+esc(provider)+'"'+(id?' data-id="'+esc(id)+'"':'')+(disabled?' disabled':'')+'>'+esc(label)+'</button>';
 const checkoutName=row=>row.name||c.brand.name(row.provider);
 const activeCheckouts=rows=>rows.filter(row=>row.connected);
 const checkoutScope=()=>c.state.workspace;
 const checkoutPage=scope=>scope===c.state.workspace&&c.state.tab==='integrations';
 const checkoutCount=rows=>activeCheckouts(rows).length;
 async function checkoutRows(provider){
  if(!checkoutProvider(provider))throw new Error('Plataforma indisponível');
  return (await c.api('/integrations')).filter(row=>row.provider===provider).sort((a,b)=>checkoutName(a).localeCompare(checkoutName(b),'pt-BR'));
 }
 function checkoutCard(provider,rows,canManage){
  const active=activeCheckouts(rows),count=active.length;
  if(!rows.length)return canManage?'<div class="mt-checkout-actions">'+checkoutButton('Conectar','checkout-add',provider,'',true)+'</div>':'<p class="small">Sem integrações</p>';
  const summary=count?(count===1?'1 integração ativa':count+' integrações ativas'):'Nenhuma integração ativa';
  const names=active.slice(0,2).map(row=>'<span title="'+esc(checkoutName(row))+'" class="mt-checkout-preview-name"><i data-kind="'+esc(status(row).kind)+'" aria-hidden="true"></i><span>'+esc(checkoutName(row))+'</span></span>').join('');
  return '<div class="mt-checkout-summary"><span>'+summary+'</span><span class="mt-checkout-count'+(count>=checkoutLimit?' is-full':'')+'">'+count+'/'+checkoutLimit+'</span></div>'+
   (names?'<div class="mt-checkout-preview">'+names+(count>2?'<span class="mt-checkout-more-count">+'+(count-2)+'</span>':'')+'</div>':'<p class="mt-checkout-history-hint">'+(rows.length===1?'1 integração no histórico':rows.length+' integrações no histórico')+'</p>')+
   '<div class="mt-checkout-actions">'+checkoutButton('Gerenciar','checkout-connection',provider)+
   (canManage?checkoutButton('Adicionar','checkout-add',provider,'',true,count>=checkoutLimit):'')+'</div>';
 }
 function checkoutRecord(row,canManage,count){
  const name=checkoutName(row),p=row.provider,health=status(row),active=row.connected;
  const label=active&&health.kind==='healthy'&&!row.last_received_at?'Aguardando pedidos':health.label;
  const issue=active&&!['healthy','queued'].includes(health.kind);
  const recordId=esc(row.id);
  return '<article class="mt-checkout-record"><header><div><strong>'+esc(name)+'</strong><small>'+esc(row.last_received_at?'Último pedido '+c.dt(row.last_received_at):active?'Aguardando o primeiro pedido':'Histórico preservado')+'</small></div>'+
   '<span class="mt-connection-chip" data-kind="'+esc(health.kind)+'">'+esc(label)+'</span></header>'+
   (issue?'<div class="mt-integration-diagnostic" role="status"><strong>'+esc(health.reason)+'</strong><p>'+esc(health.action)+'</p></div>':'')+
   (canManage?'<div class="mt-checkout-record-actions">'+(active?
      (p==='custom'?checkoutButton('Gerar credencial','checkout-token',p,row.id):checkoutButton('Ver webhook','webhook-details',p,row.id))+
      (p==='cartpanda'?checkoutButton(health.kind==='queued'?'Sincronizando…':'Sincronizar pedidos','checkout-sync',p,row.id,false,health.kind==='queued'):'')+
      checkoutButton('Editar nome','checkout-rename',p,row.id)+
      (health.kind==='authorization'?checkoutButton('Renovar acesso','checkout-reconnect',p,row.id):'')+
      '<button type="button" class="quiet mt-fee-danger" data-action="checkout-remove" data-provider="'+esc(p)+'" data-id="'+recordId+'">Remover</button>'
      :checkoutButton('Reconectar','checkout-reconnect',p,row.id,false,count>=checkoutLimit)+checkoutButton('Editar nome','checkout-rename',p,row.id))+'</div>':'')+
   (active&&canManage&&p!=='custom'?'<details class="mt-checkout-options"><summary>Mais opções</summary><div class="mt-checkout-record-actions">'+
     checkoutButton('Configurar taxas','cost-integration',p,row.id)+
     (p==='cartpanda'?checkoutButton('Autorizar API e catálogo','checkout-catalog',p,row.id):'')+
     checkoutButton('Renovar webhook','checkout-reconnect',p,row.id)+'</div></details>':'')+'</article>';
 }
 async function checkoutHub(provider,note=''){
  const scope=checkoutScope(),rows=await checkoutRows(provider);if(!checkoutPage(scope))return;
  const active=activeCheckouts(rows),history=rows.filter(row=>!row.connected),count=active.length,canManage=c.canManageCheckout();
  c.modal(c.brand.name(provider),'<div class="mt-connections-panel mt-checkout-detail mt-checkout-hub" data-provider="'+esc(provider)+'">'+
   '<header class="mt-checkout-hub-head"><div><strong>'+count+(count===1?' integração ativa':' integrações ativas')+'</strong><p>Limite de '+checkoutLimit+' por plataforma.</p></div>'+
   (canManage?checkoutButton('Adicionar integração','checkout-add',provider,'',true,count>=checkoutLimit):'')+'</header>'+
   (note?'<p class="mt-connection-feedback" role="status">'+esc(note)+'</p>':'')+
   (count>=checkoutLimit?'<p class="mt-checkout-limit-note">Remova uma integração ativa para adicionar outra.</p>':'')+
   (active.length?'<div class="mt-checkout-records">'+active.map(row=>checkoutRecord(row,canManage,count)).join('')+'</div>':'<p class="mt-connection-empty">Nenhuma integração ativa nesta plataforma.</p>')+
   (history.length?'<details class="mt-checkout-history"><summary>Histórico de integrações <span>'+history.length+'</span></summary><div class="mt-checkout-records">'+history.map(row=>checkoutRecord(row,canManage,count)).join('')+'</div></details>':'')+'</div>');
 }
 function checkoutSetupFields(provider,row){
  return '<input type="hidden" name="provider" value="'+esc(provider)+'"><input type="hidden" name="request_id" value="'+esc(crypto.randomUUID())+'">'+
   (row?'<input type="hidden" name="integration" value="'+esc(row.id)+'"><input type="hidden" name="generation" value="'+esc(row.connection_generation)+'">':'')+
   '<label class="wide">Nome da integração<input name="name" required maxlength="120" value="'+esc(row?.name||'')+'" placeholder="Ex.: Loja Vivaz" autocomplete="off"></label>';
 }
 async function checkoutForm(provider,id=''){
  if(!c.canManageCheckout())throw new Error('Somente os responsáveis pela operação podem gerenciar as integrações.');
  const scope=checkoutScope(),rows=await checkoutRows(provider);if(!checkoutPage(scope))return;
  const row=id?rows.find(item=>item.id===id):null;
  if(id&&!row)throw new Error('Integração indisponível. Atualize a lista.');
  if((!row||!row.connected)&&checkoutCount(rows)>=checkoutLimit)throw new Error('Limite de 10 integrações ativas por plataforma. Remova uma integração para continuar.');
  return provider==='custom'?custom(row):webhook(provider,row);
 }
 function webhook(provider,row=null){
  const s=specs[provider];
  if(!s)throw new Error('Plataforma indisponível');
  const roles={PRODUCER:'Produtor',AFFILIATE:'Afiliado',COPRODUCER:'Coprodutor'};
  const fields=s.fields.map(f=>'<label class="wide">'+esc(f.label)+'<input type="'+f.type+'" name="'+f.name+'" '+(f.required?'required':'')+' autocomplete="off" '+(f.type==='password'?'minlength="16" maxlength="2000"':'maxlength="254"')+'></label>').join('');
  const participation=s.manualFees?'<input type="hidden" name="recipientSource" value="PRODUCER">':
   '<label class="wide">Minha participação na venda<select name="recipientSource">'+(s.roles||Object.keys(roles)).map(role=>'<option value="'+role+'">'+roles[role]+'</option>').join('')+'</select></label>';
  c.modal(row?(row.connected?'Renovar ':'Reconectar ')+s.name:'Conectar '+s.name,'<div class="mt-webhook-heading">'+c.brand.logo(provider)+'<p>'+(row?'Use a mesma loja para preservar a origem dos seus pedidos.':'Cada loja recebe seu próprio endereço de webhook.')+'</p></div>'+
   '<form data-form="webhook-create" class="form-grid mt-checkout-form">'+checkoutSetupFields(provider,row)+
   fields+participation+'<a class="small wide" href="'+s.docs+'" target="_blank" rel="noopener noreferrer">Instruções oficiais da '+s.name+' ↗</a>'+
   (row?'<p class="small wide">Atualize o endereço do webhook na própria loja. As vendas já recebidas continuam no histórico.</p>':'')+
   '<div class="mt-fee-actions wide">'+checkoutButton('Voltar','checkout-connection',provider)+'<button type="submit" class="primary">'+(row?'Renovar webhook':'Criar integração')+'</button></div><p class="mt-form-error wide" role="alert" hidden></p></form>');
 }
 function showWebhook(provider,url,id,name){
  const s=specs[provider];
  c.modal('Webhook · '+s.name,
   '<div class="mt-checkout-credential"><div class="mt-webhook-heading">'+c.brand.logo(provider)+'<div><strong>'+esc(name||s.name)+'</strong><p>Cadastre este endereço na loja para começar a receber pedidos.</p></div></div>'+
   '<p>'+esc(s.instructions)+'</p><label>URL privada<textarea id="mt-webhook-url" readonly rows="3">'+esc(url)+'</textarea></label>'+
   '<div class="actions">'+action('Copiar URL','connection-copy','','primary')+
   '<a href="'+s.docs+'" target="_blank" rel="noopener noreferrer">Abrir instruções ↗</a></div>'+
   '<div class="mt-webhook-events"><strong>Eventos recomendados</strong><p>'+s.events.map(esc).join(' · ')+'</p></div>'+
   '<p class="small">Mantenha este endereço em sigilo. O painel mostra a conexão como ativa ao receber o primeiro evento válido.</p>'+
   '<div class="mt-fee-actions">'+checkoutButton('Voltar às integrações','checkout-connection',provider)+(id?action('Configurar taxa','cost-integration',id):'')+
   (id&&provider==='cartpanda'?checkoutButton('Autorizar API e catálogo','checkout-catalog',provider,id):'')+'</div></div>');
 }
 function custom(row=null){
  c.modal(row?'Reconectar API de pedidos':'Conectar API de pedidos','<form data-form="api-create" class="form-grid mt-checkout-form">'+checkoutSetupFields('custom',row)+
   '<p class="small wide">Integração para desenvolvedores que envia pedidos no contrato padronizado da Magemind.</p><div class="mt-fee-actions wide">'+checkoutButton('Voltar','checkout-connection','custom')+'<button type="submit" class="primary">Gerar credencial</button></div><p class="mt-form-error wide" role="alert" hidden></p></form>');
 }
 function showApi(result){
  c.modal('API de pedidos · '+(result.name||'Integração'),'<div class="mt-checkout-credential"><p>Envie os pedidos desta integração por POST.</p><label>Endpoint<textarea readonly>'+esc(result.endpoint)+'</textarea></label><label>Credencial privada (exibida uma vez)<textarea id="mt-api-token" readonly>'+esc(result.token)+'</textarea></label><p>Use o cabeçalho Authorization: Bearer TOKEN. O corpo segue o contrato de pedido versão 1: valores inteiros em centavos, identidade do pedido, itens, status e datas.</p><div class="mt-fee-actions">'+checkoutButton('Voltar às integrações','checkout-connection','custom')+action('Copiar credencial','checkout-token-copy','','primary')+'</div></div>');
 }
 async function checkoutAction(name,provider,id){
  if(name==='checkout-connection')return checkoutHub(provider);
  if(name==='checkout-add'||name==='checkout-reconnect')return checkoutForm(provider,name==='checkout-add'?'':id);
  if(name==='checkout-token-copy'){await navigator.clipboard.writeText(document.getElementById('mt-api-token').value);c.toast('Credencial copiada.');return;}
  if(!c.canManageCheckout())throw new Error('Somente os responsáveis pela operação podem gerenciar as integrações.');
  const scope=checkoutScope(),rows=await checkoutRows(provider);if(!checkoutPage(scope))return;
  const row=rows.find(item=>item.id===id);if(!row)throw new Error('Integração indisponível. Atualize a lista.');
  if(name==='checkout-rename')return c.modal('Editar nome da integração','<form data-form="checkout-rename" class="form-grid mt-checkout-form"><input type="hidden" name="integration" value="'+esc(id)+'"><input type="hidden" name="provider" value="'+esc(provider)+'"><label class="wide">Nome da integração<input name="name" required maxlength="120" value="'+esc(checkoutName(row))+'"></label><div class="mt-fee-actions wide">'+checkoutButton('Voltar','checkout-connection',provider)+'<button type="submit" class="primary">Salvar nome</button></div><p class="mt-form-error wide" role="alert" hidden></p></form>');
  if(name==='checkout-remove')return c.modal('Remover '+checkoutName(row)+'?','<div class="mt-checkout-confirm"><p>Ela deixará de receber novos pedidos. As vendas, o faturamento, os produtos e os custos já registrados continuarão disponíveis.</p><p>Você poderá reconectar essa mesma loja no histórico.</p><div class="mt-fee-actions">'+checkoutButton('Cancelar','checkout-connection',provider)+'<button type="button" class="quiet mt-fee-danger" data-action="checkout-remove-confirm" data-provider="'+esc(provider)+'" data-id="'+esc(id)+'">Remover integração</button></div></div>');
  if(name==='checkout-remove-confirm'){
   await c.api('/integration/disconnect',{id});if(!checkoutPage(scope))return;
   await c.render();return checkoutHub(provider,'Integração removida. Histórico preservado.');
  }
  if(name==='checkout-token')return c.modal('Gerar nova credencial?','<p>A credencial anterior da integração '+esc(checkoutName(row))+' deixará de funcionar. Atualize o token no sistema que envia os pedidos.</p><div class="mt-fee-actions">'+checkoutButton('Cancelar','checkout-connection',provider)+checkoutButton('Gerar credencial','checkout-token-confirm',provider,id,true)+'</div>');
  if(name==='checkout-token-confirm'){
   const result=await edge({action:'api_token',integration:id,generation:row.connection_generation,request_id:crypto.randomUUID()});
   if(checkoutPage(scope))showApi(result);
  }
 }
 async function meta(integration=null,profileAccount=null){
  const r=await edge({action:'oauth_start',provider:'meta',...(integration?{integration}:{}),...(profileAccount?{reconnect:true}:{})});
  try{
   sessionStorage.setItem(authKey,c.state.tab==='ads'?'campaigns':'integrations');
   if(profileAccount)sessionStorage.setItem(reconnectKey,JSON.stringify({workspace:c.state.workspace,id:profileAccount}));
   else sessionStorage.removeItem(reconnectKey);
  }catch{if(profileAccount)throw new Error('Permita armazenamento nesta aba para reconectar o perfil.');}
  location.assign(r.url);
 }
 function returnPage(){
  let route;
  try{route=sessionStorage.getItem(authKey);sessionStorage.removeItem(authKey);}catch{}
  return route==='campaigns'?'campaigns':'integrations';
 }
 function campaignControl(rows){
  const problem=rows.map(status).find(item=>item.kind==='authorization')||rows.map(status).find(item=>['temporary','error'].includes(item.kind));
  return '<button type="button" class="quiet mt-connection-trigger" data-action="campaign-connections"'+
   (problem?' title="'+esc(problem.label+' · '+problem.action)+'"':'')+'>'+linkIcon+' Conexões'+
   (problem?'<span class="mt-connection-dot" aria-hidden="true"></span><span class="sr-only"> · requer atenção</span>':'')+'</button>';
 }
 const profileKey=a=>a.provider+':'+(a.provider_profile_id||a.id);
 const accountName=a=>a.name||a.account_id;
 const profileName=a=>a.provider_profile_name||(a.provider==='meta'?'Perfil Meta':c.brand.name(a.provider));
 const adAccounts=rows=>rows.filter(a=>adPlatforms.includes(a.provider)&&!a.account_id.startsWith('oauth:'));
 function profiles(rows){
  const groups=new Map();
  for(const account of rows){
   const key=profileKey(account);
   if(!groups.has(key))groups.set(key,[]);
   groups.get(key).push(account);
  }
  return [...groups.values()];
 }
 function metaIntegrationCard(rows,canManage){
  const accounts=adAccounts(rows);
  const active=accounts.filter(a=>a.connected);
  const history=profiles(accounts.filter(a=>!a.connected));
  const count=profiles(active).length;
  const summary=active.length
   ?'<p>'+count+(count===1?' perfil conectado':' perfis conectados')+' · '+active.length+(active.length===1?' conta de anúncios':' contas de anúncios')+'</p>'
   :history.length?'<p>'+history.length+(history.length===1?' perfil disponível':' perfis disponíveis')+' para reconectar.</p>'
   :'<p>Conecte seu perfil Meta e selecione as contas de anúncios que deseja acompanhar.</p>';
  if(!canManage)return summary;
  return summary+'<div class="actions mt-meta-integration-actions">'+(active.length
   ?action('Testar conexão','campaign-check')+action('Gerenciar','campaign-connections','','primary')
   :(history.length?action('Reconectar perfil',history.length===1?'campaign-profile-reconnect':'campaign-connections',history.length===1?history[0][0].id:''):'')+
    action('Conectar perfil','campaign-link','','primary'))+'</div>';
 }
 function accountCard(account){
  const health=status(account);
  const readonly=account.management_access===false&&account.connected;
  const real=account.provider==='meta'&&metaId(account.account_id)&&account.mode!=='simulated';
  const date=account.last_sync_at?new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short'}).format(new Date(account.last_sync_at)):null;
  return '<article class="mt-account-card"><header><div><strong>'+esc(account.name||account.account_id)+'</strong><small>'+esc(account.account_id)+'</small></div>'+
   '<span class="mt-connection-chip" data-kind="'+esc(readonly&&health.kind==='healthy'?'authorization':health.kind)+'">'+esc(readonly&&health.kind==='healthy'?'Somente leitura':health.label)+'</span></header>'+
   (date?'<p class="small">Dados de '+esc(date)+'</p>':'')+
   (health.action&&account.connected?'<p>'+esc(health.action)+'</p>':readonly?'<p>'+accessHelp+'</p>':'')+
   '<div class="mt-account-actions">'+
    (account.connected&&health.kind!=='authorization'?action('Sincronizar','campaign-sync',account.id):'')+
    (real&&account.connected&&(health.kind==='authorization'||readonly)?action('Renovar acesso','campaign-renew',account.id):'')+
    (account.connected?action('Desconectar conta','campaign-disconnect',account.id,'quiet mt-fee-danger'):'')+
   '</div></article>';
 }
 async function hub(note='',problem=false){
  const rows=adAccounts(await c.api('/integrations'));
  const active=rows.filter(i=>i.connected);
  const blocks=profiles(rows).map(list=>{
   const first=list[0],profile=first.provider_profile_id,connected=list.filter(a=>a.connected),inactive=list.filter(a=>!a.connected);
   const isMeta=first.provider==='meta';
   const canAdd=connected.find(i=>isMeta&&i.mode!=='simulated'&&status(i).kind!=='authorization');
   return '<section class="mt-meta-profile"><div class="mt-meta-profile-heading">'+c.brand.logo(first.provider)+
    '<div><h3>'+esc(profileName(first))+'</h3>'+
    '<p>'+connected.length+(connected.length===1?' conta conectada':' contas conectadas')+
    (inactive.length?' · '+inactive.length+(inactive.length===1?' desconectada':' desconectadas'):'')+'</p></div></div>'+
    '<div class="mt-profile-actions">'+
     (canAdd?action('Adicionar contas','campaign-add',canAdd.id):'')+
     (isMeta&&connected.length?(profile?action('Desconectar perfil','campaign-profile-disconnect',profile,'quiet mt-fee-danger'):
      action('Desconectar perfil','campaign-legacy-disconnect',connected[0].id,'quiet mt-fee-danger')):'')+
     (isMeta&&inactive.length?action('Reconectar perfil','campaign-profile-reconnect',inactive[0].id):'')+
     (isMeta&&!connected.length?'<a class="mt-support-link" href="https://www.facebook.com/settings?tab=business_tools" target="_blank" rel="noopener noreferrer">Remover acesso na Meta</a>':'')+
    '</div><div class="mt-connection-accounts">'+list.map(accountCard).join('')+'</div></section>';
  }).join('');
  c.modal('Conexões de anúncios',
   '<div class="mt-connections-panel"><header><p>Gerencie o acesso e a sincronização das contas que aparecem em Campanhas.</p>'+
   action(linkIcon+(active.length?' Conectar outro perfil Meta':' Conectar perfil Meta'),'campaign-link','','primary')+'</header>'+
   (note?'<p class="mt-connection-feedback'+(problem?' is-error':'')+'" role="status">'+esc(note)+'</p>':'')+
   (blocks||'<p class="mt-connection-empty">Assim que você conectar um perfil, suas contas de anúncios aparecerão aqui.</p>')+
   '<footer>'+support()+'</footer></div>');
 }
 function normalizeSearch(text){return text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('pt-BR');}
 function updateSelection(form){
  const boxes=[...form.querySelectorAll('[name="accounts"]')];
  const total=boxes.filter(box=>box.checked).length;
  form.querySelector('[data-account-count]').textContent=total+' de 20 selecionadas';
  form.querySelector('[type="submit"]').disabled=total<1||total>20;
 }
 async function accounts(grant,{addOnly=false,fromOAuth=false}={}){
  let reconnect;
  if(fromOAuth){
   try{reconnect=JSON.parse(sessionStorage.getItem(reconnectKey));sessionStorage.removeItem(reconnectKey);}catch{}
  }
  const r=await edge({action:'oauth_accounts',grant});
  if(r.renewed){
   const note='Acesso renovado para '+r.renewed.name+'. Sincronização solicitada.';
   await c.render();
   return hub(note+(r.renewed.management_access===false?' '+accessHelp:''));
  }
  if(reconnect?.workspace===c.state.workspace){
   const rows=adAccounts(await c.api('/integrations'));
   const target=rows.find(a=>a.id===reconnect.id&&a.provider==='meta');
   if(!target)throw new Error('O perfil não está mais disponível. Abra Conexões para conferir os perfis atuais.');
   const linked=rows.filter(a=>!a.connected&&profileKey(a)===profileKey(target));
   const allowed=r.accounts.filter(a=>!target.provider_profile_id||a.profile_id===target.provider_profile_id);
   const restored=linked.filter(a=>allowed.some(option=>option.account_id===a.account_id)).slice(0,20);
   if(!restored.length)throw new Error('A Meta não autorizou as contas deste perfil. Entre com o perfil certo e confirme o acesso às contas de anúncios.');
   await edge({action:'oauth_select',grant,accounts:restored.map(a=>a.account_id)});
   const remaining=linked.filter(a=>!restored.includes(a));
   await c.render();
   return hub('Perfil reconectado. '+(remaining.length
    ?'Ainda falta acesso a '+remaining.map(accountName).join(', ')+'. Confira as permissões na Meta e reconecte o perfil novamente.'
    :'As contas foram enviadas para sincronização.'),Boolean(remaining.length));
  }
  const items=r.accounts.filter(a=>!addOnly||!a.connected).sort((a,b)=>Number(b.needs_access)-Number(a.needs_access)||a.name.localeCompare(b.name,'pt-BR'));
  const choices=items.map((a,index)=>'<label class="mt-account-option" data-account-query="'+esc(normalizeSearch(a.name+' '+a.account_id+' '+a.currency))+'">'+
   '<input type="checkbox" name="accounts" value="'+esc(a.account_id)+'"'+(a.needs_access&&index<20?' checked':'')+'><span><strong>'+esc(a.name)+'</strong>'+
   '<small>'+esc(a.account_id)+' · '+esc(a.currency)+' · '+esc(a.timezone)+'</small>'+
   (a.connected?'<small class="mt-account-caption">'+(a.needs_access?'Renovação necessária':'Já conectada')+'</small>':a.management_access===false?'<small class="mt-account-caption">Somente leitura</small>':'')+'</span></label>').join('');
  c.modal('Selecionar contas Meta Ads','<div class="mt-webhook-heading">'+c.brand.logo('meta')+
   '<div><strong>'+esc(r.profile||'Seu perfil Meta')+'</strong><p>Selecione as contas que deseja acompanhar.</p></div></div>'+
   (items.length?'<form data-form="oauth-accounts"><input type="hidden" name="grant" value="'+esc(grant)+'">'+
    '<div class="mt-account-picker-head"><label>Buscar conta<input type="search" name="account_search" placeholder="Nome ou número"></label>'+
    '<span class="small" data-account-count role="status"></span></div>'+
    '<div class="mt-connection-accounts mt-account-picker">'+choices+'<p data-empty-accounts class="small" hidden>Nenhuma conta encontrada.</p></div>'+
    '<p class="mt-form-error" role="alert" hidden></p>'+
    '<div class="mt-fee-actions">'+action('Voltar para conexões','campaign-connections')+'<button type="submit" class="primary">Conectar contas</button></div></form>':
    '<p>'+(addOnly?'As contas autorizadas deste perfil já estão conectadas.':'Nenhuma conta compatível. Confira as permissões de anúncios no Gerenciador de Negócios da Meta.')+'</p>'+
    '<div class="mt-fee-actions">'+action('Voltar para conexões','campaign-connections')+support()+'</div>'));
  const form=document.querySelector('[data-form="oauth-accounts"]');
  if(!form)return;
  updateSelection(form);
  form.addEventListener('change',()=>updateSelection(form));
  form.elements.account_search.addEventListener('input',()=>{
   const search=normalizeSearch(form.elements.account_search.value.trim());
   const options=[...form.querySelectorAll('[data-account-query]')];
   for(const item of options)item.hidden=!item.dataset.accountQuery.includes(search);
   form.querySelector('[data-empty-accounts]').hidden=options.some(item=>!item.hidden);
  });
 }
 function connectionIssue(code){
  if(code==='meta_manage_denied')return ['A conta pode ser lida, mas o perfil não pode gerenciar campanhas.',[
   'Na Meta, peça ao administrador da conta permissão para gerenciar campanhas.','Em Conexões de anúncios, escolha Renovar acesso e teste de novo.']];
  if(code==='meta_platform_readonly')return ['A Magemind está habilitada para leitura nesta plataforma.',['Fale com o suporte para revisar a permissão de gerenciamento.']];
  if(code==='token_revoked')return ['A autorização do perfil expirou ou foi revogada.',[
   'Abra Gerenciar e escolha Renovar acesso na conta indicada.','Entre na Meta com o perfil responsável e confirme as permissões.']];
  if(code==='meta_confirmation_required')return ['A Meta pediu uma confirmação de segurança.',[
   'Entre na Meta com o perfil indicado e conclua a confirmação.','Volte à Magemind e teste a conexão novamente.']];
  if(code==='meta_read_denied'||/^provider_http_400_(200|10)$/.test(code||''))return ['O perfil perdeu acesso à conta de anúncios.',[
   'Peça ao administrador da conta na Meta para liberar o acesso a esse perfil.','Em Gerenciar, renove o acesso e teste novamente.']];
  if(code==='rate_limit')return ['A Meta limitou as consultas temporariamente.',['Aguarde alguns minutos e tente de novo.']];
  return ['Não foi possível confirmar a atualização com a Meta.',[
   'Confira se a conta de anúncios abre no Gerenciador de Anúncios.','Tente de novo na Magemind. Se continuar, fale com o suporte.']];
 }
 function issueMarkup(code){
  const [reason,steps]=connectionIssue(code);
  return '<p>'+esc(reason)+'</p><ol>'+steps.map(step=>'<li>'+esc(step)+'</li>').join('')+'</ol>';
 }
 function connectionProgress(title){
  const workspace=c.state.workspace;
  c.modal(title,'<div class="mt-connections-panel"><p class="mt-connection-feedback" role="status"></p><div class="mt-connection-results"></div></div>');
  const dialog=document.getElementById('tracking-dialog'), panel=dialog.querySelector('.mt-connections-panel');
  return {
   live:()=>dialog.open&&panel.isConnected&&c.state.workspace===workspace,
   status:(text,problem=false)=>{
    const message=panel.querySelector('[role="status"]');
    message.textContent=text;message.classList.toggle('is-error',problem);
   },
   results:panel.querySelector('.mt-connection-results')
  };
 }
 async function checkMetaConnections(){
  const progress=connectionProgress('Testar conexão com a Meta');
  progress.status('Localizando os perfis e suas contas de anúncios…');
  try{
   const accounts=adAccounts(await c.api('/integrations')).filter(a=>a.provider==='meta'&&a.connected);
   let checked=0,issues=0;
   for(const account of accounts){
    if(!progress.live())return;
    progress.status('Verificando '+(++checked)+' de '+accounts.length+' · '+profileName(account)+' / '+accountName(account));
    let code=null;
    try{
     const result=await edge({action:'meta_test',integration:account.id});
     if(!result?.ok)code='sync_failed';
     else if(result.management_access===false)code='meta_manage_denied';
    }catch(error){code=error.code||'sync_failed';}
    if(!progress.live())return;
    if(code)issues++;
    progress.results.insertAdjacentHTML('beforeend','<article class="mt-meta-profile"><header><strong>'+esc(accountName(account))+
     '</strong><small>'+esc(profileName(account))+' · '+esc(account.account_id)+'</small></header>'+
     (code?issueMarkup(code):'<p>Autorização e acesso à conta confirmados.</p>')+'</article>');
   }
   const message=!accounts.length?'Nenhuma conta Meta está conectada.':issues
    ?issues+' de '+accounts.length+(accounts.length===1?' conta precisa':' contas precisam')+' de atenção.'
    :'Tudo certo. Todas as contas conectadas passaram na verificação.';
   progress.status(message,Boolean(issues));
   progress.results.insertAdjacentHTML('beforeend','<footer>'+action('Gerenciar','campaign-connections')+(issues?support():'')+'</footer>');
   if(progress.live())await c.render();
  }catch{
   if(!progress.live())return;
   progress.status('Não foi possível consultar os perfis. Tente novamente.',true);
   progress.results.innerHTML='<footer>'+action('Tentar novamente','campaign-check')+support()+'</footer>';
  }
 }
 async function syncAccount(id){
  const progress=connectionProgress('Sincronizar conta de anúncios');
  progress.status('Solicitando a atualização…');
  let account;
  try{
   account=adAccounts(await c.api('/integrations')).find(a=>a.id===id&&a.connected);
   if(!progress.live())return;
   if(!account)throw new Error('Conta desconectada');
   const result=await c.api('/integration/sync',{id});
   if(result?.status==='rate_limit')throw Object.assign(new Error('Limite de consultas'),{code:'rate_limit'});
   const deadline=Date.now()+125000;
   progress.status('Sincronizando '+accountName(account)+' · aguardando os dados da plataforma…');
   while(progress.live()&&Date.now()<deadline){
    await new Promise(resolve=>setTimeout(resolve,3000));
    if(!progress.live())return;
    const current=(await c.api('/integrations')).find(a=>a.id===id);
    if(!progress.live())return;
    if(!current?.connected||current.connection_generation!==account.connection_generation)throw new Error('Conta desconectada');
    if(current.error_code&&current.error_code!=='sync_requested')throw Object.assign(new Error('Falha de sincronização'),{code:current.error_code});
    if(!current.error_code&&current.last_sync_at&&current.last_sync_at!==account.last_sync_at){
     await c.render();
     if(progress.live())return hub(accountName(account)+' foi sincronizada. Os dados da conta estão atualizados.');
     return;
    }
   }
   if(progress.live()){
    progress.status('A atualização ainda está na fila para '+accountName(account)+'. Você pode acompanhar o estado em Conexões.');
    progress.results.innerHTML='<footer>'+action('Voltar para conexões','campaign-connections')+'</footer>';
   }
  }catch(error){
   if(!progress.live())return;
   progress.status(account?'Não foi possível sincronizar '+accountName(account)+'.':'A conta de anúncios não está mais conectada.',true);
   progress.results.innerHTML=issueMarkup(error.code)+'<footer>'+action('Voltar para conexões','campaign-connections')+support()+'</footer>';
   await c.render();
  }
 }
 async function campaignAction(name,id){
  if(name==='campaign-connections')return hub();
  if(['campaign-link','campaign-renew','campaign-profile-reconnect'].includes(name)){
   try{return await meta(name==='campaign-renew'?id:null,name==='campaign-profile-reconnect'?id:null);}
   catch(error){return hub(error.message,true);}
  }
  if(name==='campaign-add'){
   try{const r=await edge({action:'meta_profile_add',integration:id});return await accounts(r.grant,{addOnly:true});}
   catch(error){await c.render();return hub(error.message,true);}
  }
  if(name==='campaign-check')return checkMetaConnections();
  if(name==='campaign-sync')return syncAccount(id);
  if(['campaign-disconnect','campaign-profile-disconnect','campaign-legacy-disconnect'].includes(name)){
   const profile=name!=='campaign-disconnect';
   return c.modal(profile?'Desconectar perfil Meta?':'Desconectar conta de anúncios?',
    '<p>'+(profile?'As contas deste perfil':'Esta conta')+' sairão da visualização atual. Você pode reconectar para voltar a sincronizar. O histórico permanece na Magemind.</p>'+
    '<div class="mt-fee-actions">'+action('Cancelar','campaign-connections')+
    action('Desconectar',name==='campaign-profile-disconnect'?'campaign-profile-confirm':'campaign-disconnect-confirm',id,'quiet mt-fee-danger')+'</div>');
  }
  if(name==='campaign-profile-confirm'||name==='campaign-disconnect-confirm'){
   await c.api(name==='campaign-profile-confirm'?'/meta/disconnect-profile':'/integration/disconnect',{id});
   await c.render();
   return hub('Conexão desconectada.');
  }
 }
 async function platform(){
  const s=await edge({action:'platform_status'});if(!s.can_configure)throw new Error('Configuração exclusiva do administrador master');
  c.modal('Login da Meta · configuração do aplicativo','<p>Cadastre o aplicativo da Magemind no Meta for Developers e configure o login para empresas. Este cadastro é feito uma vez para a plataforma.</p><label>URI de redirecionamento OAuth<textarea readonly rows="2">'+esc(api)+'</textarea></label><form data-form="meta-platform" class="form-grid"><label>App ID<input name="app_id" required inputmode="numeric" pattern="[0-9]{5,30}" value="'+esc(s.app_id)+'" autocomplete="off"></label><label>Config ID (Login para Empresas)<input name="config_id" inputmode="numeric" pattern="[0-9]{5,30}" value="'+esc(s.config_id)+'" autocomplete="off"></label><label class="wide">Segredo do aplicativo<input type="password" name="client_secret" '+(s.configured?'':'required')+' minlength="32" maxlength="32" autocomplete="off" placeholder="'+(s.configured?'Deixe vazio para manter o segredo atual':'Informe o segredo gerado pela Meta')+'"></label><label class="checkbox wide"><input type="checkbox" name="allow_management" '+(s.allow_management?'checked':'')+'>Permitir que o cliente ative ou pause seus próprios anúncios (ads_management).</label><button class="primary wide">Salvar configuração privada</button><p class="small wide">O segredo é cifrado no servidor e nunca volta para o navegador. Em modo de desenvolvimento, a Meta só permite usuários com função no aplicativo. Acesso de outros usuários depende da aprovação das permissões pela Meta.</p></form>');
 }
 async function submit(type,form){
  const p=Object.fromEntries(new FormData(form));
  const scope=checkoutScope();
  if(['api-create','webhook-create','checkout-rename'].includes(type)){
   p.name=String(p.name||'').trim();
   if(!p.name||p.name.length>120)throw new Error('Informe o nome da integração (até 120 caracteres).');
  }
  if(type==='checkout-rename'){
   await c.api('/integration/rename',{id:p.integration,name:p.name});
   if(checkoutPage(scope)){await c.render();await checkoutHub(p.provider,'Nome atualizado.');}
   return true;
  }
  if(type==='api-create'){
   const r=await edge({...p,action:'create_api'});
   if(checkoutPage(scope)){await c.render();if(checkoutPage(scope))showApi(r);}
   return true;
  }
  if(type==='webhook-create'){
   const r=await edge({...p,action:'create_webhook',manual_fees:specs[p.provider].manualFees===true});
   form.reset();
   if(!checkoutPage(scope))return true;
   const finish=()=>{if(checkoutPage(scope))showWebhook(p.provider,r.webhook,r.integration,r.name||p.name);};
   try{
    await c.render();
    if(p.integration||r.reused)finish();
    else if(checkoutPage(scope))await c.configureFee({id:r.integration,name:r.name||p.name,provider:p.provider},finish);
   }catch{
    finish();
    c.toast('Webhook criado. Abra Configurações → Custos para revisar a tarifa.','err');
   }
   return true;
  }
  if(type==='oauth-accounts'){
   const ids=new FormData(form).getAll('accounts');
   if(!ids.length||ids.length>20)throw new Error('Selecione de uma a vinte contas.');
   const result=await edge({action:'oauth_select',grant:p.grant,accounts:ids});
   await c.render();
   await hub(result.connected===1?'Conta conectada. Sincronização na fila.':'Contas conectadas. Sincronização na fila.');
   return true;
  }
  if(type==='meta-platform'){
   await edge({...p,action:'platform_save',allow_management:form.elements.allow_management.checked});
   form.reset();
   document.getElementById('tracking-dialog').close();
   await c.render();
   c.toast('Configuração privada salva.');
   return true;
  }
  return false;
 }
 window.MagemindTrackingConnections={
  configure,webhook,showWebhook,meta,accounts,platform,submit,metaIntegrationCard,campaignControl,campaignAction,returnPage,hub,support,
  checkoutCard,checkoutHub,checkoutForm,checkoutAction,custom,
  async details(id){const scope=checkoutScope(),r=await edge({action:'webhook_details',integration:id});if(checkoutPage(scope))showWebhook(r.provider,r.webhook,id,r.name);},
  async copy(){await navigator.clipboard.writeText(document.getElementById('mt-webhook-url').value);c.toast('URL copiada.');}
 };
})();
