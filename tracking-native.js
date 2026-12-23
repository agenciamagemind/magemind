(() => {
 'use strict';
 const cfg=window.MAGEMIND_TRACKING_ENV;
 const pilot=cfg?.mode==='supabase-pilot';
 if(pilot){if(cfg.environmentId!=='magemind-tracking-pilot-v1'||cfg.supabaseUrl!=='https://tsawxmlfvnvepzgcztfc.supabase.co')throw new Error('Piloto inválido');}else if(!cfg||cfg.environment!=='test'||cfg.externalDelivery!==false||!/magemind-tracking-(local|test)-/.test(cfg.environmentId)||JSON.stringify(cfg).includes('tsawxmlfvnvepzgcztfc'))throw new Error('Configuração isolada de teste necessária');
 const $=id=>document.getElementById(id);
 const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const tabs=[['overview','Dashboard'],['ads','Campanhas'],['orders','Pedidos'],['products','Produtos'],['integrations','Integrações'],['settings','Configurações']];
 const routes={overview:'dashboard',ads:'campaigns',orders:'orders',products:'products',integrations:'integrations',settings:'settings'};
 const brand=window.MagemindTrackingBrands;
 const periods=window.MagemindTrackingPeriods;
 const connections=window.MagemindTrackingConnections;
 const fees=window.MagemindTrackingFees;
 const catalog=window.MagemindTrackingProducts;
 const campaignColumns=window.MagemindCampaignColumns;
 const campaignManager=window.MagemindCampaignManager;
 const metaEditor=window.MagemindMetaEditor;
 const checkoutProviders=Object.keys(window.MagemindWebhookConnectors);
 const adProviders=['meta','google','tiktok'];
 const adViews=new Map();
 const metaReports=new Map();

 const statusLabel={pending:'Pendente',paid:'Aprovado',refunded:'Devolvido',chargeback:'Chargeback',refused:'Recusado',cancelled:'Cancelado',disputed:'Em disputa'};
 const scale={BRL:2,USD:2,EUR:2,JPY:0,KWD:3};
 let user=null,workspaces=[],authMode='login',requestVersion=0,notificationIds=new Set(),notificationScope=null,notificationPollRunning=false;
 const notificationTitles={pending:'Venda pendente!',sale:'Venda aprovada!',renewal:'Renovação aprovada!',refused:'Venda recusada!',cancelled:'Venda cancelada!',refund:'Venda estornada!',chargeback:'Chargeback registrado!',disputed:'Venda em disputa!',failure:'Integração requer atenção'};
 const failureCopy=n=>window.MagemindIntegrationHealth.integrationNotification(n);
 const notificationTitle=n=>n.category==='failure'?failureCopy(n).title:notificationTitles[n.category]||'Atualização do pedido';
 const notificationBody=n=>n.category==='failure'?failureCopy(n).body:[n.hide_amount?'Valor oculto':n.gross_minor==null?'':'Valor: '+money(['refund','chargeback'].includes(n.category)?n.refund_minor:n.gross_minor,n.currency,n.amount_scale),n.order_integration_name].filter(Boolean).join(' · ');
 const notificationPreferences=[['pending','Pedidos pendentes'],['sales','Vendas aprovadas'],['renewals','Renovações'],['refusals','Pagamentos recusados'],['cancellations','Pedidos cancelados'],['refunds','Reembolsos'],['chargebacks','Chargebacks'],['disputes','Pagamentos em disputa'],['failures','Falhas de integração'],['hide_amount','Ocultar valores nos avisos']];
 let setup=null,costRules=[],costProducts=[],costHistory=false,celebrating=false,welcomePending=null,sessionStarted=Date.now(),onboardingExpanded=false;
 const day=timestamp=>new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'}).format(new Date(timestamp));
 const state={workspace:null,tab:'overview',preset:'week',...periods.range('week'),currency:'BRL',page:1,status:'',provider:'',integration:'',channel:'',payment:'',search:'',orderSort:'newest'};
 const creativePreview=window.MagemindCreativePreview?.create({scope:()=>state.workspace,safeUrl:adCreativeSource,
  load:input=>pilot&&!state.simulation_only&&window.MagemindTrackingBackend?.edge?
   window.MagemindTrackingBackend.edge({action:'meta_creative_preview',...input}):Promise.resolve(null)})||{hide(){},clear(){}};
 function campaignView(provider){
  const key=state.workspace+':'+provider;
  if(!adViews.has(key))adViews.set(key,{level:'campaign',sort:'spend_minor',direction:'desc',parent:'',account:'',accountIds:[],delivery:'',checked:new Set(),nodes:[],visible:[],accounts:[]});
  return adViews.get(key);
 }
 function campaignLayout(view){
  return view.layout ||= campaignColumns.load(DB.me.id,state.workspace);
 }
 async function campaignMetaReports(accounts,level,requested){
  if(!pilot||!window.MagemindTrackingBackend?.edge)return new Map();
  const scope=state.workspace, from=state.from, to=state.to;
  const active=accounts.filter(account=>account.mode!=='simulated');
  const reports=await Promise.all(active.map(async account=>{
   const key=JSON.stringify([scope,account.account_id,account.connection_generation,account.last_sync_at,level,from,to,requested]);
   let cached=metaReports.get(key);
   if(!cached||Date.now()>=cached.expires){
    const task=window.MagemindTrackingBackend.edge({action:'meta_column_report',workspace:scope,account_id:account.account_id,level,from,to,...requested})
     .then(report=>({rows:new Map(report.rows.map(row=>[row.entity_id,row])),conversions:report.conversions||[],error:false}))
     .catch(()=>({rows:new Map(),conversions:[],error:true}));
    cached={task,expires:Date.now()+120000};
    metaReports.set(key,cached);
    if(metaReports.size>60)metaReports.delete(metaReports.keys().next().value);
   }
   return [account.account_id,await cached.task];
  }));
  return new Map(reports);
 }
 let costFlow=null,filterTimer=0,adDetailRequest=0;
 connections.configure({modal,brand,state,render,toast,api,configureFee,dt:value=>dt(value),canManageCheckout:()=>!observer()&&['owner','admin'].includes(workspace()?.role)});
 const workspace=()=>workspaces.find(w=>w.id===state.workspace);
 const observer=()=>window.trackingObserver?.()===true;
 const money=(n,currency=state.currency,amountScale=scale[currency])=>n==null?'Indisponível':new Intl.NumberFormat('pt-BR',{style:'currency',currency}).format(Number(n)/10**amountScale);
 window.MagemindDashboard.configure({api,toast,modal,money,brand,chart:chartHTML,demandsOpen:()=>goTo('demands'),refresh:render});
 const dt=value=>value?new Date(value).toLocaleString('pt-BR',{timeZone:workspace()?.timezone||'America/Sao_Paulo',dateStyle:'short',timeStyle:'short'}):'Ainda não recebida';
 const dateLabel=value=>String(value||'').slice(0,10).split('-').reverse().join('/');
 function toast(message,type){window.toast(message,type);}
 function persist(){if(user){const {search,...safe}=state;localStorage.setItem('mm_tracking_state_'+user.user_id,JSON.stringify(safe));}}
 function clear(){creativePreview.clear();clearTimeout(filterTimer);filterTimer=0;adViews.clear();metaReports.clear();restoreTrackingToolbar();requestVersion++;renderedScope='';pendingData=false;syncFingerprint='';closePeriod();window.MagemindDashboard.clear();onboardingExpanded=false;window.MagemindTrackingBackend?.subscribe(null,()=>{});user=null;workspaces=[];setup=null;costRules=[];costProducts=[];costFlow=null;welcomePending=null;state.workspace=null;state.search='';state.provider='';state.integration='';state.status='';state.channel='';state.payment='';state.preset='week';Object.assign(state,periods.range('week'));notificationIds.clear();notificationScope=null;$('tracking-content').replaceChildren();$('tracking-notifications-mount')?.replaceChildren();$('tracking-module').hidden=true;$('dialog-content').replaceChildren();$('tracking-dialog').close();}
 async function api(route,data,params={}){
  if(window.MagemindTrackingBackend)return window.MagemindTrackingBackend.call(route,data,params,state);
  const u=new URL(cfg.apiBase+route,location.origin);
  if(state.workspace)u.searchParams.set('workspace',state.workspace);
  for(const key of ['from','to','currency','page'])u.searchParams.set(key,state[key]);
  for(const [k,v] of Object.entries(params))if(v!=null&&v!=='')u.searchParams.set(k,v);
  const res=await fetch(u,{credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','X-Magemind-Test':'1'},...(data?{method:'POST',body:JSON.stringify({...data,...(state.workspace?{workspace:state.workspace}:{})})}:{})});
  const body=await res.json();
  if(!res.ok){if(res.status===401&&user)clear();throw new Error(body.error||'Falha na solicitação');}return body;
 }
 const button=(label,action,attrs='',primary=false)=>'<button type="button" class="'+(primary?'primary':'quiet')+'" data-action="'+action+'" '+attrs+'>'+label+'</button>';
 const pill=status=>'<span class="pill '+esc(status)+'">'+esc(statusLabel[status]||status)+'</span>';
 const isPaymentReview=order=>order.status==='pending'&&order.money_components?.payment_review===true;
 const orderPill=order=>isPaymentReview(order)?'<span class="pill pending mt-payment-review">Em análise antifraude</span>':pill(order.status);
 function modal(title,html){
  creativePreview.hide();
  const dialog=$('tracking-dialog');
  $('dialog-title').textContent=title;
  $('dialog-content').innerHTML=html;
  dialog.classList.toggle('mm-glass',Boolean(dialog.querySelector('.mt-connections-panel,.mt-checkout-form,.mt-checkout-confirm,.mt-checkout-credential,.mt-payment-fee,.mt-account-picker,.mt-order-detail,.mt-ad-detail,.mt-column-editor,.mt-manager-dialog,.mm-meta-platform,.mm-meta-start,.mm-meta-editor,[data-form=cost]')));
  dialog.scrollTop=0;
  if(dialog.open)window.focusDialogSurface(dialog);
  else window.openAccessibleDialog(dialog);
 }
 function metric(label,value,note='',cls=''){return '<article class="metric '+cls+'"><span class="metric-label">'+label+'</span><strong>'+esc(value)+'</strong><small>'+esc(note)+'</small></article>';}
 function empty(title,text,action=''){return '<div class="empty"><span class="eyebrow">COMECE PELA SUA OPERAÇÃO</span><h2>'+title+'</h2><p>'+text+'</p><div class="actions">'+action+'</div></div>';}
 function panel(title,html){return '<section class="panel"><div class="panel-head"><h2>'+title+'</h2></div><div class="panel-body">'+html+'</div></section>';}
 function connectionGate(page,platforms,title,description,action){
  const canManage=['owner','admin'].includes(workspace()?.role),heading=page+'-connect-title';
  return '<div class="mt-connection-gate"><section class="mt-connect-message mm-glass" aria-labelledby="'+heading+'">'+
   '<div class="mt-connect-brands">'+platforms.map(p=>brand.logo(p)).join('')+'</div>'+
   '<h1 id="'+heading+'">'+title+'</h1><p>'+description+'</p>'+
   (canManage?button('Abrir Integrações',action,'',true):'<p>Peça ao responsável pela operação para configurar a conexão em Integrações.</p>')+
   '</section></div>';
 }
 function tutorialHTML(){
  if(!isClient()||setup?.completed_at)return '';
  const definitions={checkout:['Conecte seu checkout','Receba pedidos e faturamento de Kiwify, Hotmart ou da sua API.','setup-checkouts','Conectar checkout'],ads:['Conecte sua conta de anúncios','Acompanhe investimento, campanhas, CPA e ROAS.','setup-ads','Conectar anúncios'],costs:['Configure custos e taxas','Cadastre os custos e as taxas da operação, ou informe que você não tem custos.','setup-costs','Configurar custos'],order:['Receba seu primeiro pedido','Assim que o checkout enviar um pedido, ele aparecerá automaticamente.','setup-orders','Ver pedidos']};
  const tasks=setup.tasks.filter(t=>definitions[t.id]),done=tasks.filter(t=>t.done).length,percent=Math.round(done/tasks.length*100);
  return '<details class="mt-onboarding mt-compact-onboarding" '+(onboardingExpanded?'open':'')+'><summary><div class="mt-onboarding-head"><div><h2>Acompanhe sua operação em um só lugar</h2><p>'+done+' de '+tasks.length+' etapas concluídas</p></div><strong>'+percent+'%</strong><span class="mt-disclosure-button"><span class="mt-when-closed">Ver etapas</span><span class="mt-when-open">Ocultar etapas</span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="m7 10 5 5 5-5"/></svg></span></div><div class="mt-setup-progress" role="progressbar" aria-label="Configuração da conta" aria-valuemin="0" aria-valuemax="100" aria-valuenow="'+percent+'"><span style="width:'+percent+'%"></span></div></summary><ol class="mt-setup-steps">'+tasks.map((t,index)=>{const [title,description,action,label]=definitions[t.id];return '<li class="'+(t.done?'completed':'')+'"><span class="mt-step-index" aria-hidden="true">'+(t.done?'✓':index+1)+'</span><div><h3>'+title+'</h3><p>'+description+'</p></div><div class="mt-step-actions">'+(t.done?'<span class="mt-step-done">Concluído</span>':button(label,action)+(t.id==='costs'?button('Não tenho custos','setup-zero-cost'):'') )+'</div></li>';}).join('')+'</ol></details>';
 }
 document.addEventListener('toggle',e=>{if(e.target.matches?.('.mt-compact-onboarding')&&e.target.isConnected)onboardingExpanded=e.target.open;},true);
 function quietLock(html,label,mini=false,action=null){return '<section class="mt-passive-lock'+(mini?' mt-mini-passive':'')+'"><div class="mt-data-preview" inert aria-hidden="true">'+html+'</div><div class="mt-lock-content"><span class="mt-lock-caption"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>'+label+'</span>'+(action?button(action==='setup-costs'?'Configurar custos':action==='setup-journey'?'Configurar rastreamento':'Conectar integração',action):'')+'</div></section>';}
 async function maybeCelebrate(){
  const canShow=()=>state.tab==='overview'&&$('pg-dashboard').classList.contains('active')&&
   !window.MagemindDashboard.isEditing()&&!document.querySelector('dialog[open],.overlay.open,.sidebar.mobile-open');
  if(!isClient()||celebrating||Date.now()-sessionStarted<1800||!canShow())return;
  const uid=user?.user_id;if(!uid)return;
  if(welcomePending===uid){welcomePending=null;showWelcome();return;}
  if(!setup?.celebration_pending)return;
  celebrating=true;try{const r=await api('/onboarding/celebrate',{});if(DB.me?.id!==uid||!r.claimed)return;setup.celebration_pending=false;if(canShow())showWelcome();else welcomePending=uid;}catch{}finally{celebrating=false;}
 }
 function showWelcome(){modal('Tudo pronto','<div class="mt-welcome"><div class="mt-welcome-check" aria-hidden="true">✓</div><h2>Seu painel está pronto!</h2><p>Acompanhe pedidos, campanhas e resultados da sua operação em um só lugar.</p>'+button('Começar a acompanhar','welcome-close','',true)+'</div>');}
 function paginate(total,size=25){return '<div class="pagination"><span>'+total+' registros · Página '+state.page+' de '+Math.max(1,Math.ceil(total/size))+'</span><div class="actions">'+button('‹ Anterior','prev',''+(state.page===1?'disabled':''))+button('Próxima ›','next',state.page*size>=total?'disabled':'')+'</div></div>';}
 function table(headers,rows){return '<div class="table-scroll"><table><thead><tr>'+headers.map(x=>'<th>'+x+'</th>').join('')+'</tr></thead><tbody>'+rows.join('')+'</tbody></table></div>';}
 const select=(id,label,options,value='',attributes='')=>{
  const selected=Array.isArray(value)?value:[value];
  return '<label>'+label+'<select id="'+id+'" '+attributes+'>'+options.map(([k,v])=>'<option value="'+esc(k)+'" '+(selected.includes(k)?'selected':'')+'>'+esc(v)+'</option>').join('')+'</select></label>';
 };
 function ordersFilters(integrations=[]){
  const compact=!observer();
  const checkouts=[['','Todos'],...['custom',...checkoutProviders].flatMap(provider=>{
    const rows=compact?integrations.filter(row=>row.provider===provider):[];
    const label=provider==='custom'?'API própria':brand.name(provider);
    if(rows.length===1)return [[provider,label+' · '+rows[0].name]];
    return [[provider,label+(rows.length>1?' · todas':'' )],...rows.map(row=>['integration:'+row.id,label+' · '+row.name+(row.connected?'':' (histórico)')])];
  })];
  return '<div class="filters'+(compact?' mt-compact-filters mt-order-filters':'')+'">'+
   '<label class="search"><input id="tracking-search" type="search" inputmode="search" autocomplete="off" aria-label="Buscar pedidos" value="'+esc(state.search)+'" placeholder="Pedido, produto ou comprador"></label>'+
   select('filter-status','Status',[['','Todos'],...Object.entries(statusLabel)],state.status)+select('filter-provider','Checkout',checkouts,state.integration?'integration:'+state.integration:state.provider)+select('filter-channel','Origem',[['','Todas'],...Object.entries(brand.sourceNames)],state.channel)+select('filter-payment','Pagamento',[['','Todos'],['PIX','Pix'],['CREDIT_CARD','Cartão'],['DEBIT_CARD','Débito'],['BOLETO','Boleto']],state.payment)+
   (compact?'<div class="mt-filter-actions">'+button('Exportar pedidos','export')+'</div>':button('Filtrar','filter','',true))+'</div>';
 }
 const paymentLabel=method=>({CREDIT_CARD:'Cartão',DEBIT_CARD:'Débito',PIX:'Pix',BOLETO:'Boleto'}[method]||method||'—');
 const orderSource=o=>[brand.name(o.provider),o.integration_name].filter((value,index,values)=>value&&values.indexOf(value)===index).join(' · ');
 function orderCards(rows,admin=false){
  return '<ul class="mt-order-cards">'+rows.map(o=>{
   const created=o.created_at?dt(o.created_at):'Data indisponível';
   const attrs=' data-id="'+esc(o.id)+'"'+(admin?' data-workspace="'+esc(o.workspace_id)+'"':'');
   const buyer=o.buyer_name||'Comprador não informado';
   return '<li><button type="button" class="mt-order-card" data-action="'+(admin?'admin-order':'order')+'"'+attrs+' aria-label="'+esc('Abrir pedido '+o.external_id+', '+buyer+', '+orderSource(o))+'">'+
    '<span class="mt-order-card-main"><strong>'+esc(buyer)+'</strong><small title="'+esc(orderSource(o))+'">'+esc(orderSource(o))+' · #'+esc(o.external_id)+'</small></span>'+
    '<span class="mt-order-card-value"><strong>'+esc(money(o.gross_minor,o.currency,o.amount_scale))+'</strong>'+orderPill(o)+'</span>'+
    '<span class="mt-order-card-meta">'+esc([admin?o.client_name:null,o.payment_method?paymentLabel(o.payment_method):null,created,o.renewal?'Renovação':null].filter(Boolean).join(' · '))+'</span>'+
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg></button></li>';
  }).join('')+'</ul>';
 }
 function syncHeaderActions(){
  const active=!$('tracking-module').hidden&&!observer();
  $('mobile-track-export').hidden=!(active&&state.tab==='orders'&&setup?.checkout_ready);
  $('mobile-track-connections').hidden=!(active&&state.tab==='ads'&&['owner','admin'].includes(workspace()?.role));
 }
 async function loadWorkspaces(){
  if(observer()){workspaces=(await api('/admin/catalog')).rows;state.workspace=null;$('tracking-workspace-label').style.display='none';window.MagemindTrackingBackend?.subscribe('observer',()=>{if(user)markPending();});return;}
  workspaces=await api('/workspaces');if(!workspaces.some(w=>w.id===state.workspace))state.workspace=workspaces[0]?.id||null;
  if(!state.workspace){const created=await api('/workspaces',{name:'Minha operação',currency:'BRL',timezone:'America/Sao_Paulo'});state.workspace=created.id;workspaces=await api('/workspaces');}
  $('tracking-workspace-label').style.display='none';
  window.MagemindTrackingBackend?.subscribe(state.workspace,()=>{if(user){markPending();refreshOrdersWhenIdle();}});
 }
 let sessionReady=null;
 async function ready(){
  if(!DB.me||!window.trackingEnabled())return false;if(sessionReady)return sessionReady;
  if(user?.user_id===DB.me.id&&(state.workspace||observer()))return true;const uid=DB.me.id;
  sessionReady=(async()=>{sessionStarted=Date.now();onboardingExpanded=false;user={user_id:uid,email:DB.me.email};let saved={};try{saved=JSON.parse(localStorage.getItem('mm_tracking_state_'+uid)||'{}');for(const k of ['workspace','from','to'])if(saved[k])state[k]=saved[k];}catch{}
   state.orderSort=saved.orderSort==='oldest'?'oldest':'newest';
   await loadWorkspaces();if(observer())Object.assign(state,{admin_client:'',admin_sort:'newest',admin_workspace:null});if(DB.me?.id!==uid){clear();return false;}state.simulation_only=workspace()?.simulation_only===true;state.preset=periods.presets.some(p=>p.id===saved.preset)?saved.preset:periods.validRange(saved.from,saved.to)?periods.infer(saved.from,saved.to,Date.now(),workspace()?.timezone):'week';syncInputs();return true;
  })().finally(()=>sessionReady=null);return sessionReady;
 }
 function syncInputs(){state.currency='BRL';if(state.preset!=='custom')Object.assign(state,periods.range(state.preset,Date.now(),workspace()?.timezone||'America/Sao_Paulo'));for(const k of ['from','to','currency'])$('tracking-'+k).value=state[k];$('tracking-period-label').textContent=periods.presets.find(p=>p.id===state.preset)?.label||'Período personalizado';$('tracking-period-dates').textContent=state.from===state.to?dateLabel(state.from):dateLabel(state.from)+' — '+dateLabel(state.to);}
 let renderedScope='',pendingData=false,syncFingerprint='',dashboardQuoteRefreshAt=0;
 function markPending(){pendingData=true;const label=$('tracking-sync-status');if(label&&['overview','ads','orders'].includes(state.tab)){label.textContent='Novos dados disponíveis · clique em Atualizar';label.classList.remove('is-stale');}}
 function ordersIdle(){
  return !observer()&&state.tab==='orders'&&$('pg-orders').classList.contains('active')&&!document.hidden&&
   !$('tracking-dialog').open&&!filterTimer&&!document.activeElement?.closest('input,select,textarea,button,[contenteditable=true],.mm-filter-popover');
 }
 function refreshOrdersWhenIdle(){
  if(!pendingData||!ordersIdle())return false;
  void render({quiet:true,orderUpdate:true});
  return true;
 }
 function restoreTrackingToolbar(){
  const toolbar=$('tracking-toolbar'),content=$('tracking-content'),refresh=$('tracking-refresh');
  if(refresh.parentElement!==toolbar)$('tracking-sync-status').before(refresh);
  if(toolbar.parentElement!==$('tracking-module'))content.before(toolbar);
  toolbar.removeAttribute('data-inline-filters');
 }
 const campaignToolbar=document.createElement('div');
 campaignToolbar.className='filters mt-ad-filters mt-compact-filters mt-campaign-toolbar';
 campaignToolbar.hidden=true;
 $('tracking-content').before(campaignToolbar);
 campaignToolbar.innerHTML='<button type="button" class="primary mt-campaign-create" data-action="ad-create" aria-haspopup="dialog" hidden>'+
  (campaignManager?.icons.plus||'+')+'<span>Criar</span></button><span data-campaign-period></span>'+
  '<form class="search mt-campaign-search" role="search" autocomplete="off"><input id="campaign-search" name="campaign-query" type="search" inputmode="search" autocomplete="off" spellcheck="false" autocapitalize="none" data-lpignore="true" data-1p-ignore data-bwignore aria-label="Pesquisar campanha, conjunto ou anúncio" placeholder="Pesquisar campanha, conjunto ou anúncio"></form>'+
  '<div class="mt-filter-actions" data-campaign-actions></div>';
 let campaignToolbarScope='',campaignConnections=[];
 function mountCampaignToolbar(visible,scope){
  campaignToolbar.hidden=!visible;
  if(!visible){
   campaignToolbarScope='';
   campaignConnections=[];
   return;
  }
  const toolbar=$('tracking-toolbar'),periodSlot=campaignToolbar.querySelector('[data-campaign-period]');
  if(toolbar.parentElement!==periodSlot)periodSlot.append(toolbar);
  toolbar.setAttribute('data-inline-filters','');
  campaignToolbar.querySelector('.mt-campaign-create').hidden=!canManageAds()||!metaEditor;
  if(campaignToolbarScope!==scope){
   campaignConnections=[];
   $('campaign-search').value=state.search;
   campaignToolbar.querySelector('[data-campaign-actions]').replaceChildren();
   campaignToolbarScope=scope;
  }
 }
 function setCampaignQuery(value){
  state.search=value;
  $('campaign-search').value=value;
 }
 function replaceContent(el,html){
  creativePreview.hide();
  const scrolls=[...el.querySelectorAll('.mt-ad-table-scroll')].map(node=>({platform:node.closest('[data-platform]').dataset.platform,left:node.scrollLeft,top:node.scrollTop}));
  const filters=el.querySelector('.mt-compact-filters');
  const expanded=filters?.classList.contains('app-filter-expanded');
  const active=document.activeElement;
  const ordersScroll=el.querySelector('.mt-order-list .table-scroll')?.scrollLeft;
  const focus=el.contains(active)&&active.id&&(filters?.contains(active)||active.closest('.mt-platform-tools'))?{id:active.id,value:active.value,start:active.selectionStart,end:active.selectionEnd}:null;
  const toolbar=$('tracking-toolbar');
  if(el.contains(toolbar)||el.contains($('tracking-refresh'))){closePeriod();restoreTrackingToolbar();}
  el.innerHTML=html;
  const slot=el.querySelector('[data-tracking-toolbar]');
  toolbar.toggleAttribute('data-inline-filters',Boolean(slot));
  slot?.replaceWith(toolbar);
  el.querySelector('.mt-order-filters .mt-filter-actions')?.prepend($('tracking-refresh'));
  window.MagemindFilters?.enhanceSelects(el);
  if(state.tab==='ads')for(const group of el.querySelectorAll('.mt-ad-manager[data-platform]'))syncAdSelection(group);
  syncHeaderActions();
  if(expanded)el.querySelector('.mt-compact-filters')?.classList.add('app-filter-expanded');
  if(focus){
   const target=$(focus.id);
   target?.focus({preventScroll:true});
   if(target?.tagName==='INPUT'&&focus.start!=null){
    if(filterTimer)target.value=focus.value;
    target.setSelectionRange(focus.start,focus.end);
   }
  }
  for(const saved of scrolls){const node=el.querySelector('[data-platform="'+saved.platform+'"] .mt-ad-table-scroll');if(node){node.scrollLeft=saved.left;node.scrollTop=saved.top;}}
  const ordersTable=el.querySelector('.mt-order-list .table-scroll');
  if(ordersTable&&ordersScroll!=null)ordersTable.scrollLeft=ordersScroll;
 }
 async function render(options={}){
  if(state.tab==='overview'&&window.MagemindDashboard.isEditing())return;
  if(options.quiet&&(document.hidden||$('tracking-dialog').open||periodPopover.isOpen()||document.querySelector('.mt-column-resize.is-resizing')||document.activeElement?.closest('input,select,textarea,[contenteditable=true],.mm-filter-popover')))return;
  const version=++requestVersion;if(!await ready()||version!==requestVersion)return;syncInputs();persist();
  const nativePage=routes[state.tab],activePage=document.querySelector('.page.active')?.id;
  const subtitles=observer()?{campaigns:'Resultados e campanhas das operações dos clientes',orders:'Pedidos de todos os clientes e responsáveis',integrations:'Cobertura e situação das conexões dos clientes'}:{campaigns:'Desempenho e otimização dos seus anúncios',orders:'Vendas, pagamentos e informações dos compradores',integrations:'Contas de anúncios, checkouts e origem das vendas'};
  for(const [page,text] of Object.entries(subtitles)){const subtitle=$('pg-'+page)?.querySelector('.ph-sub');if(subtitle)subtitle.textContent=text;}
  if(activePage!=='pg-'+nativePage){$('tracking-module').hidden=true;return;}
  const mount=state.tab==='settings'?$('settings-panel-tracking'):$('tracking-'+nativePage+'-mount'),module=$('tracking-module');
  if(!mount)return;
  if(module.parentElement!==mount)mount.appendChild(module);
  module.hidden=false;
  const toolbar=$('tracking-toolbar'), el=$('tracking-content'), scope=[DB.me.id,state.tab,state.workspace].join(':');
  toolbar.hidden=['settings','integrations','products'].includes(state.tab)||state.tab==='orders'&&!observer();
  toolbar.querySelector('.period-label').textContent=state.tab==='overview'?'Visão geral da sua operação':'Período e filtros da operação';
  const campaignVisible=state.tab==='ads'&&(!observer()||Boolean(state.admin_workspace));
  if(renderedScope!==scope||!campaignVisible&&campaignToolbar.contains(toolbar))restoreTrackingToolbar();
  mountCampaignToolbar(campaignVisible,scope);
  if(state.tab==='overview'){
   if(toolbar.parentElement!==$('dashboard-toolbar-mount'))$('dashboard-toolbar-mount').append(toolbar);
  }else if(!campaignVisible&&(renderedScope!==scope||!el.contains(toolbar))){
   restoreTrackingToolbar();
  }
  if(!el.childElementCount||renderedScope!==scope)el.innerHTML='<div class="stats-grid">'+[1,2,3,4].map(()=>'<div class="skeleton" aria-label="Carregando"></div>').join('')+'</div>';
  renderedScope=scope;
  try{const uid=DB.me.id;if(observer()){
   $('tracking-workspace-label').style.display='none';$('tracking-toolbar').removeAttribute('inert');$('tracking-toolbar').querySelector('.period-label').textContent='Acompanhamento das operações';
   const html=await window.MagemindTrackingAdmin.render({state,api,esc,money,dt,brand,button,select,table,pill,paginate,ads,ordersFilters,orderCards,detail,modal,render,goTo,setCatalog:rows=>{workspaces=rows;},catalog:()=>workspaces,selectOperation:op=>{state.workspace=op?.id||null;state.admin_workspace=op?.id||null;state.simulation_only=op?.simulation_only===true;state.search='';state.status='';state.provider='';state.integration='';state.page=1;}});
   if(version===requestVersion&&DB.me?.id===uid){replaceContent(el,html);pendingData=false;syncFingerprint='';syncStatus(version).catch(()=>{});}return;
  }const status=(options.campaignSearch||options.orderUpdate)&&setup?setup:await api('/onboarding');if(version!==requestVersion||DB.me?.id!==uid)return;setup=status;const html=await ({overview,orders,products:productList,ads,integrations,settings})[state.tab]();if(version!==requestVersion||DB.me?.id!==uid||state.tab==='overview'&&window.MagemindDashboard.isEditing()||options.orderUpdate&&!ordersIdle())return;replaceContent(el,html);pendingData=false;syncFingerprint='';syncStatus(version).catch(()=>{});if(state.tab==='overview')window.MagemindDashboard.mount();$('tracking-toolbar').toggleAttribute('inert',Boolean(el.querySelector('.mt-connection-gate')));maybeCelebrate();}
  catch(e){if(version===requestVersion&&user&&!options.orderUpdate)replaceContent(el,'<div class="error-state"><h2>Não foi possível carregar</h2><p>'+esc(e.message)+'</p>'+button('Tentar novamente','refresh')+'</div>');if(options.propagate)throw e;}
 }
 async function syncStatus(version){
  const label=$('tracking-sync-status');if(!label)return;
  if(version!==requestVersion)return;
  if(!['overview','ads','orders'].includes(state.tab)){label.textContent='';return;}
  if(observer()){if(pendingData)markPending();else label.textContent='';return;}
  if(refreshOrdersWhenIdle())return;
  if(state.tab==='overview'&&dashboardQuoteRefreshAt&&Date.now()>=dashboardQuoteRefreshAt&&!document.hidden&&
     !$('tracking-dialog').open&&!periodPopover.isOpen()&&!window.MagemindDashboard.isEditing()&&
     !document.activeElement?.closest('input,select,textarea,[contenteditable=true],#md-dashboard-root button')){
   dashboardQuoteRefreshAt=Date.now()+60000;
   void render({quiet:true});return;
  }
  const rows=(await api('/integrations')).filter(i=>i.connected&&['meta','google','tiktok'].includes(i.provider)&&!i.account_id.startsWith('oauth:'));
  if(version!==requestVersion)return;
  const fingerprint=JSON.stringify(rows.map(i=>[i.id,i.last_sync_at,i.error_code,i.management_access]).sort());
  if(syncFingerprint&&syncFingerprint!==fingerprint){
   const focused=document.activeElement?.matches('input,select,textarea,button,[contenteditable=true]');
   if(state.tab==='ads'&&!document.hidden&&!focused&&!$('tracking-dialog').open&&!periodPopover.isOpen()&& !filterTimer){
    void render({quiet:true});
    return;
   }
   markPending();
  }
  syncFingerprint=fingerprint;
  if(!rows.length){if(pendingData)markPending();else label.textContent='';label.classList.remove('is-stale');return;}
  const issues=rows.map(i=>window.MagemindIntegrationHealth.integrationHealth(i)).filter(i=>['authorization','temporary','error'].includes(i.kind));
  const blocked=issues.some(i=>i.kind==='authorization'),failed=issues.length>0,queued=rows.some(i=>i.error_code==='sync_requested');
  const oldest=Math.min(...rows.map(i=>i.last_sync_at?new Date(i.last_sync_at).getTime():0));
  const stale=rows.some(i=>!i.last_sync_at||Date.now()-new Date(i.last_sync_at).getTime()>Math.max(180,(i.sync_interval_seconds||600)*2)*1000);
  label.classList.toggle('is-stale',blocked||failed||stale);
  const updated=oldest?'Atualizado às '+new Date(oldest).toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit',timeZone:workspace()?.timezone||'America/Sao_Paulo'}):'Aguardando sincronização';
  label.textContent=queued&&!failed?'Sincronização solicitada':failed&&state.tab!=='ads'?issues[0].label:stale?'Última sincronização · '+(oldest?dt(oldest):'aguardando dados'):updated;
  if(pendingData&&!blocked&&!failed&&!queued)markPending();
  label.title=failed?issues[0].action:updated;
 }
 let refreshingAds=false;
 async function refreshData(options={}){
  if(refreshingAds||window.MagemindDashboard.isEditing())return;
  if(state.tab==='ads')metaReports.clear();
  refreshingAds=true;$('tracking-refresh').setAttribute('aria-busy','true');$('tracking-refresh').disabled=true;
  try{if(await ready()&&!observer()&&['overview','ads'].includes(state.tab)&&state.workspace&&window.MagemindTrackingBackend?.edge)await window.MagemindTrackingBackend.edge({action:'queue_ads_sync',workspace:state.workspace});await render();}
  catch(e){if(options.propagate)throw e;toast(e.message);}finally{refreshingAds=false;$('tracking-refresh').removeAttribute('aria-busy');$('tracking-refresh').disabled=false;}
 }
 function route(page){creativePreview.hide();adDetailRequest++;$('mobile-track-export').hidden=true;$('mobile-track-connections').hidden=true;closePeriod();clearTimeout(filterTimer);filterTimer=0;if(page!=='dashboard'&&page!=='campaigns')restoreTrackingToolbar();if(page!=="dashboard")window.MagemindDashboard.leave();if(!window.trackingEnabled()||observer()&&['settings','dashboard','products'].includes(page)){$('tracking-module').hidden=true;return;}const tab=Object.keys(routes).find(k=>routes[k]===page);requestVersion++;if(!tab){$('tracking-module').hidden=true;return;}if(state.tab!==tab){campaignToolbarScope='';state.page=1;state.search='';state.provider='';state.integration='';state.status='';if(observer()){state.admin_workspace=null;state.workspace=null;state.admin_sort=tab==='ads'?'spend':'newest';}}state.tab=tab;render();}
 async function overview(){
  const uid=user.user_id,w=state.workspace,[data,series]=await Promise.all([api('/dashboard'),api('/revenue-series')]);data.revenue_series=series;
  if(user?.user_id!==uid||state.workspace!==w||window.MagemindDashboard.isEditing())return '';
  dashboardQuoteRefreshAt=data.ad_exchange_rates?.length?Date.now()+60000:0;
  return tutorialHTML()+await window.MagemindDashboard.render({data,demands:DB.demands,setup,userId:uid,workspace:w});
 }
 function chartHTML(rows){
  const width=600,height=180,max=Math.max(1,...rows.map(x=>Number(x.gross_minor)));
  const points=rows.map((r,i)=>[20+i*(560/Math.max(1,rows.length-1)),160-Number(r.gross_minor)/max*135]);
  rows=rows.map(r=>({...r,date:String(r.date).slice(0,10)}));
  const line=points.map(([x,y])=>x+','+y).join(' ');
  return '<svg class="chart" viewBox="0 0 '+width+' '+height+'" role="img" aria-label="Receita aprovada por dia"><defs><linearGradient id="tracking-chart-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="var(--accent)" stop-opacity=".25"/><stop offset="100%" stop-color="var(--accent)" stop-opacity="0"/></linearGradient></defs><path d="M20 160H580 M20 115H580 M20 70H580 M20 25H580" stroke="var(--border2)" fill="none"/><polygon points="20,160 '+line+' 580,160" fill="url(#tracking-chart-fill)"/><polyline points="'+line+'" stroke="var(--accent)" stroke-width="2.5" fill="none"/>'+points.map(([x,y],i)=>'<circle cx="'+x+'" cy="'+y+'" r="4" fill="var(--accent)"><title>'+esc(rows[i].date+': '+money(rows[i].gross_minor))+'</title></circle>').join('')+'</svg><div class="legend"><span>'+esc(rows[0].date)+'</span><span>Receita bruta de pedidos · '+esc(state.currency)+'</span><span>'+esc(rows.at(-1).date)+'</span></div>';
 }
 async function orders(){
  if(!setup.checkout_ready)return connectionGate('orders',['kiwify','hotmart','cartpanda'],
   'Conecte seu checkout','Receba seus pedidos e acompanhe vendas e pagamentos por aqui.','setup-checkouts');
  const version=requestVersion;
  const data=await api('/list/orders',null,orderQuery());
  if(version===requestVersion&&data.page)state.page=data.page;
  const order=select('orders-sort','<span class="sr-only">Ordenar pedidos</span>',
   [['newest','Mais recentes primeiro'],['oldest','Mais antigos primeiro']],state.orderSort,'data-trigger-label="Ordem"');
  const rows=data.rows.length?orderCards(data.rows)+table(['Pedido / checkout','Comprador','Status','Pagamento','Valor','Origem','Criado',''],data.rows.map(o=>
   '<tr><td>'+esc(o.external_id)+'<small>'+esc(orderSource(o))+'</small></td><td>'+esc(o.buyer_name||'Não informado')+'</td><td>'+orderPill(o)+(o.renewal?' <small>Renovação</small>':'')+'</td><td>'+esc(paymentLabel(o.payment_method))+'</td><td>'+money(o.gross_minor,o.currency,o.amount_scale)+'</td><td>'+esc(brand.source(o.channel))+'</td><td>'+dt(o.created_at)+'</td><td>'+button('Detalhes','order','data-id="'+esc(o.id)+'"')+'</td></tr>'))+paginate(data.total,36):
   '<p>Nenhum pedido encontrado. Ajuste a busca ou os filtros.</p>';
  return ordersFilters(data.integrations||[])+'<section class="panel mt-order-list"><div class="panel-head"><h2>Todos os pedidos</h2>'+order+'</div><div class="panel-body">'+rows+'</div></section>';
 }
 const orderQuery=()=>({search:state.search,status:state.status,provider:state.provider,integration:state.integration,channel:state.channel,payment:state.payment,sort:state.orderSort});

 const adLevels={campaign:['Campanhas','Campanha'],group:['Conjuntos / grupos','Conjunto / grupo'],ad:['Anúncios','Anúncio']};
 const adKey=row=>row.account_id+':'+row.entity_id;
 const canManageAds=()=>!observer()&&['owner','admin'].includes(workspace()?.role);
 const writableMeta=account=>Boolean(account?.connected&&account.mode!=='simulated'&&account.management_access!==false&&
  window.MagemindIntegrationHealth.integrationHealth(account).kind!=='authorization');
 const writableAdRow=(row,view)=>Boolean(row.provider==='meta'&&canManageAds()&&!state.simulation_only&&view.accounts.some(account=>account.account_id===row.account_id&&writableMeta(account))&&
   (!row.provider_status||['ACTIVE','PAUSED'].includes(row.provider_status)));
 const selectedAds=view=>view.visible.filter(row=>view.checked.has(adKey(row)));
 function syncAdSelection(section){
  const view=campaignView(section.dataset.platform);
  if(!section.querySelector('[data-ad-selection-count]'))return;
  const rows=selectedAds(view),total=view.visible.length,writable=rows.filter(row=>writableAdRow(row,view));
  for(const header of section.querySelectorAll('[data-ad-selection-all]')){
   header.checked=total>0&&rows.length===total;
   header.indeterminate=rows.length>0&&rows.length<total;
  }
  for(const checkbox of section.querySelectorAll('[data-ad-selection]')){
   checkbox.checked=view.checked.has(checkbox.dataset.adSelection);
   checkbox.closest('tr').classList.toggle('mt-ad-selected',checkbox.checked);
  }
  const bar=section.querySelector('.mt-ad-selection-bar');
  bar.hidden=!rows.length;
  bar.querySelector('[data-ad-selection-count]').textContent=rows.length+(rows.length===1?' selecionado':' selecionados');
  for(const [action,disabled] of [['ad-edit',rows.length!==1||writable.length!==1],['ad-duplicate',!writable.length],['ad-bulk-active',!writable.some(row=>row.status!=='ACTIVE')],['ad-bulk-pause',!writable.some(row=>row.status!=='PAUSED')]]){
   const button=bar.querySelector('[data-action="'+action+'"]');
   if(button)button.disabled=disabled;
  }
 }
 function adManagerScope(view){
  return {workspace:state.workspace,level:view.level,parentId:view.parent||null,
   accountId:view.account||view.accountIds[0]||null,availableAccounts:view.accounts.filter(row=>row.mode!=='simulated'),
   accounts:view.accounts.filter(writableMeta),nodes:view.nodes,view};
 }
 function setAdRowStatus(row,status){
  return api('/ad-status',{provider:row.provider,account_id:row.account_id,entity_id:row.entity_id,status,revision:Number(row.revision)});
 }
 campaignManager?.configure({
  modal,
  isCurrent:scope=>state.tab==='ads'&&state.workspace===scope.workspace,
  setStatus:setAdRowStatus,
  minorInput,
  scale,
  async edited(scope){
   metaReports.clear();await render();
   toast('Alterações salvas na Meta.');
  },
  async changed(scope,outcomes){
   for(const item of outcomes)if(['done','pending'].includes(item.state))scope.view.checked.delete(adKey(item.row));
   metaReports.clear();await render();
  }
 });
 metaEditor?.configure({
  modal,
  isCurrent:scope=>state.tab==='ads'&&state.workspace===scope.workspace,
  edge:input=>window.MagemindTrackingBackend.edge(input),
  showPlatforms:scope=>metaEditor.open(scope,adProviders,campaignConnections),
  async created(scope,results,integration){
   const account=scope.accounts.find(item=>item.id===integration)?.account_id;
   const view=scope.view,result=results.at(-1);
   view.accountIds=account?[account]:[];
   view.delivery='';setCampaignQuery('');view.checked.clear();
   view.level=result.level;
   view.parent=result.parent||'';view.account=account||'';
   metaReports.clear();
   await render();
   toast(results.length===1?'Item criado na Meta com veiculação pausada.':results.length+' itens criados na Meta com veiculação pausada.');
  }
 });
 const adMetrics=[['spend_minor','Valor gasto'],['checkout_purchases','Vendas'],['cpa','CPA'],['impressions','Impressões'],['clicks','Cliques'],['ctr','CTR']];
 const metricsFor=provider=>provider==='meta'?adMetrics.map(([key,label])=>key==='checkout_purchases'?['network_purchases','Vendas (Meta)']:[key,label]):adMetrics;
 function adToggle(r,account){
   const canManage=canManageAds();
   const health=window.MagemindIntegrationHealth.integrationHealth(account);
   const active=r.status==='ACTIVE',label=active?'Ativo':'Pausado';
   const unavailable=r.provider_status&&!['ACTIVE','PAUSED'].includes(r.provider_status);
   if(unavailable)return '<span class="pill">'+(r.provider_status==='ARCHIVED'?'Arquivado':r.provider_status==='DELETED'?'Excluído':'Indisponível')+'</span>';
   if(observer())return '<span class="pill '+(active?'paid':'pending')+'">'+label+'</span>';
   const disabled=!canManage||!r.connected||health.kind==='authorization'||account?.management_access===false||
    (r.mode!=='simulated'&&!(pilot&&r.provider==='meta'));
   const title=health.kind==='authorization'?health.action:account?.management_access===false?'Somente leitura. Confira as permissões em Conexões.':'';
   return '<button type="button" class="status-switch" role="switch" aria-label="'+(active?'Desativar ':'Ativar ')+esc(r.name)+'" aria-checked="'+active+'" data-action="ad-status" data-provider="'+esc(r.provider)+'" data-account="'+esc(r.account_id)+'" data-entity="'+esc(r.entity_id)+'" data-status="'+(active?'PAUSED':'ACTIVE')+'" data-revision="'+r.revision+'" '+(disabled?'disabled ':'')+(title?' title="'+esc(title)+'"':'')+'><span aria-hidden="true"></span>'+label+'</button>';
 }
  const number=n=>n==null?'—':Number(n).toLocaleString('pt-BR');
  const adCurrency=row=>row.account_currency||state.currency;
  const adMoneyMetric=key=>key==='spend_minor'||key==='cpa';
  const adValue=(r,k)=>{
   const purchases=r.provider==='meta'?r.network_purchases:r.checkout_purchases;
   return k==='cpa'?(purchases&&r.spend_minor!=null?r.spend_minor/purchases:null):k==='ctr'?(r.impressions&&r.clicks!=null?r.clicks/r.impressions*100:null):r[k];
  };
  function adFormat(row,key){
   const value=adValue(row,key);
   if(value==null)return '—';
   if(adMoneyMetric(key))return money(Math.round(value),adCurrency(row));
   if(key==='ctr')return value.toLocaleString('pt-BR',{maximumFractionDigits:2})+'%';
   return number(value);
  }
 function adDetailButton(row){
  return button(esc(row.name)+'<span aria-hidden="true"> ›</span>',row.level==='ad'?'ad-detail':'ad-drill',
   'data-provider="'+esc(row.provider)+'" data-account="'+esc(row.account_id)+'" data-entity="'+esc(row.entity_id)+'" data-level="'+esc(row.level)+'" title="'+esc(row.name)+'"');
 }
 function adCreativeSource(value){
  try{
   const url=new URL(value);
   if(url.protocol==='https:'&&!url.username&&!url.password&&url.href.length<=2048&&
    /(^|\.)(fbcdn\.net|cdninstagram\.com|facebook\.com|instagram\.com|fbsbx\.com)$/.test(url.hostname)&&
    ![...url.searchParams.keys()].some(key=>/^(access_token|appsecret_proof)$/i.test(key)))return url.href;
  }catch{}
  return null;
 }
 function adCreativeThumbnail(row){
  const source=adCreativeSource(row.creative_thumbnail_url),canPreview=Boolean(source||/^\d{1,40}$/.test(row.creative_id||''));
  const attributes=canPreview?' type="button" data-creative-preview data-account="'+esc(row.account_id)+'" data-entity="'+esc(row.entity_id)+'" data-creative="'+esc(row.creative_id||'')+'" data-ad-name="'+esc(row.name)+'" aria-label="Visualizar criativo de '+esc(row.name)+'" aria-expanded="false"':' aria-hidden="true" title="Prévia indisponível"';
  const tag=canPreview?'button':'span';
  return '<'+tag+' class="mt-ad-creative-thumb"'+attributes+'>'+
   '<svg class="mt-ad-creative-placeholder" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="3.5" width="17" height="17" rx="3"/><circle cx="9" cy="9" r="1.5"/><path d="m4 17 5-5 4 4 3-3 4 4"/></svg>'+
   (source?'<img src="'+esc(source)+'" width="42" height="42" alt="" loading="lazy" decoding="async" fetchpriority="low" referrerpolicy="no-referrer">':'')+
   (source&&row.creative_is_video?'<span class="mt-ad-creative-video" title="Vídeo" aria-hidden="true"><svg width="10" height="10" viewBox="0 0 12 12" fill="currentColor"><path d="M4 2.5v7L9 6z"/></svg></span>':'')+'</'+tag+'>';
 }
 function adNameCell(row,accountName){
  const label=adDetailButton(row)+'<small>'+esc(accountName)+'</small>';
  return '<td role="cell" class="mt-ad-name" data-ad-column="name">'+(row.provider==='meta'&&row.level==='ad'?
   '<div class="mt-ad-creative-name">'+adCreativeThumbnail(row)+'<div class="mt-ad-creative-label">'+label+'</div></div>':label)+'</td>';
 }
 document.addEventListener('error',event=>{
  const img=event.target;
  if(img.matches?.('.mt-ad-creative-thumb img')){
   const frame=img.parentElement;
   frame.title='Prévia indisponível';
   frame.querySelector('.mt-ad-creative-video')?.remove();
   img.remove();
  }
 },true);
 function metaEditorUrl(row){
  const account=/^act_(\d+)$/.exec(row.account_id);
  if(!account||row.provider!=='meta'||!/^\d+$/.test(row.entity_id))return null;
  const [tab,param]={campaign:['campaigns','selected_campaign_ids'],group:['adsets','selected_adset_ids'],ad:['ads','selected_ad_ids']}[row.level];
  const url=new URL('https://adsmanager.facebook.com/adsmanager/manage/'+tab);
  url.search=new URLSearchParams({act:account[1],[param]:row.entity_id});
  return url.href;
 }
 async function adDetail(provider,accountId,entityId){
  const w=state.workspace,request=++adDetailRequest;
  const view=campaignView(provider),{from,to}=state;
  const preview=view.visible.find(item=>item.account_id===accountId&&item.entity_id===entityId);
  modal(preview?.name||'Detalhes do anúncio','<div class="mt-ad-detail"><p role="status">Carregando resultados e criativo…</p></div>');
  const remote=provider==='meta'&&pilot&&window.MagemindTrackingBackend?.edge&&!state.simulation_only?
   window.MagemindTrackingBackend.edge({action:'meta_creative_detail',workspace:w,account_id:accountId,entity_id:entityId,from,to}).catch(()=>null):null;
  const [report,integrations,live]=await Promise.all([api('/ad-management'),api('/integrations'),remote]);
  if(request!==adDetailRequest||state.workspace!==w||state.tab!=='ads')return;
  const rows=report.rows.filter(r=>r.provider===provider&&r.account_id===accountId&&r.connected);
  const saved=rows.find(r=>r.entity_id===entityId);
  if(!saved){$('tracking-dialog').close();throw Error('Este item não está disponível na conta de anúncios conectada.');}
  const row={...saved,...Object.fromEntries(Object.entries(live?.metrics||{}).filter(([,value])=>Number.isFinite(value)))};
  const integration=integrations.find(i=>i.provider===provider&&i.account_id===accountId&&i.connected);
  const parent=rows.find(r=>r.entity_id===row.parent_id);
  const campaign=parent&&rows.find(item=>item.entity_id===parent.parent_id);
  const siblingGroups=new Set(rows.filter(item=>item.parent_id===campaign?.entity_id).map(item=>item.entity_id));
  const peers=rows.filter(item=>item.level==='ad'&&siblingGroups.has(item.parent_id));
  const assessment=provider==='meta'?campaignManager?.performance(row,peers,money):null;
  const editUrl=metaEditorUrl(row),metrics=metricsFor(provider).map(([key,label])=>[label,adFormat(row,key)]);
  if(live?.metrics){
   for(const [key,label] of [['reach','Alcance'],['link_clicks','Cliques no link'],['add_to_cart','Adições ao carrinho'],['checkout_start','Finalizações iniciadas'],
    ['video_plays','Reproduções de vídeo'],['video_half','Vídeos vistos até 50%'],['frequency','Frequência']]){
    if(row[key]!=null)metrics.push([label,number(row[key])]);
   }
   if(row.purchase_value_minor!=null){
    metrics.push(['Valor de conversão',money(row.purchase_value_minor,adCurrency(row))]);
    metrics.push(['ROAS (Meta)',row.spend_minor>0?number(row.purchase_value_minor/row.spend_minor)+'×':'—']);
   }
  }
  modal(row.name,'<div class="mt-ad-detail mt-manager-dialog"><div class="mt-ad-detail-lead"><div><strong>Anúncio</strong><small>'+esc(brand.name(provider))+' · '+esc(integration?.name||accountId)+'</small></div>'+adToggle(row,integration)+'</div>'+
   (parent?'<p class="mt-ad-parent">'+esc([campaign?.name,parent.name].filter(Boolean).join(' › '))+'</p>':'')+
   (assessment?'<section class="mt-ad-insight" data-tone="'+assessment.tone+'" aria-label="Leitura do desempenho">'+campaignManager.icons.activity+
    '<div><h3>'+esc(assessment.title)+'</h3><p>'+esc(assessment.detail)+'</p></div></section>':'')+
   '<section class="mt-ad-detail-card"><header><h3>Resultados</h3><small>'+esc(dateLabel(from)+' — '+dateLabel(to))+'</small></header>'+
   '<dl class="mt-ad-detail-metrics">'+metrics.map(([label,value])=>'<div><dt>'+esc(label)+'</dt><dd>'+esc(value)+'</dd></div>').join('')+'</dl></section>'+
   (live?.creative?campaignManager.creativeCard(live.creative):provider==='meta'?'<section class="mt-ad-detail-card"><h3>Criativo</h3><p>Os dados do criativo estão indisponíveis nesta conexão.</p></section>':'')+
   (editUrl?'<div class="mt-manager-footer"><a class="btn btn-ghost" href="'+esc(editUrl)+'" target="_blank" rel="noopener noreferrer">Abrir no Gerenciador de Anúncios ↗</a></div>':'')+'</div>');
 }
 async function ads(){
  const version=requestVersion;
  const [d,opts,integrations]=await Promise.all([api('/ad-management'),api('/ad-options',null,{accounts_only:true}),api('/integrations')]);
  if(version!==requestVersion)return '';
  const connected=integrations.filter(i=>adProviders.includes(i.provider)&&i.connected&&!i.account_id.startsWith('oauth:'));
  campaignConnections=connected;
  const canManage=canManageAds();
  const actions=campaignToolbar.querySelector('[data-campaign-actions]');
  const controls=canManage?connections.campaignControl(connected):'';
  if(actions.innerHTML!==controls)actions.innerHTML=controls;
  if(observer()&&!connected.length)return '<div class="mt-admin-empty"><div class="mt-connect-brands">'+adProviders.map(p=>brand.logo(p)).join('')+'</div><h3>Esta operação ainda não tem contas de anúncios conectadas</h3><p>As campanhas aparecerão aqui quando o responsável conectar uma conta.</p></div>';
  const platformHeading=p=>brand.logo(p)+'<h2>'+brand.name(p)+'</h2>';
  if(!connected.length)return connectionGate('campaign',adProviders,
   'Conecte sua conta de anúncios','Veja suas campanhas, acompanhe os resultados e gerencie os anúncios por aqui.','setup-ads');
  const query=state.search.toLocaleLowerCase('pt-BR');
  const rows=d.rows.filter(r=>r.connected&&(!query||r.name.toLocaleLowerCase('pt-BR').includes(query)||r.entity_id.includes(query)));
  const entityIndex=new Map(d.rows.map(row=>[[row.provider,row.account_id,row.entity_id].join(':'),row]));
  const lookup=(provider,account,id)=>entityIndex.get([provider,account,id].join(':'));
  const groups=(await Promise.all(adProviders.map(async p=>{
   const heading=platformHeading(p);
   if(!connected.some(i=>i.provider===p)){
    if(observer())return '';
    const cta=p==='meta'?(canManage?button('Conectar conta','campaign-link'):''):'<span class="mt-coming-soon">Em breve</span>';
    return '<section class="mt-platform-group mt-platform-'+p+' mt-ad-manager" data-platform="'+p+'">'+
     '<div class="mt-platform-heading">'+heading+cta+'</div></section>';
   }
   const view=campaignView(p);
   const {level}=view;
   const [plural,singular]=adLevels[level];
   const parent=d.rows.find(r=>r.provider===p&&r.entity_id===view.parent&&r.account_id===view.account);
   const accounts=connected.filter(item=>item.provider===p).map(item=>({...item,currency:opts.accounts.find(a=>a.provider===p&&a.account_id===item.account_id)?.currency||
    d.rows.find(row=>row.provider===p&&row.account_id===item.account_id)?.account_currency||state.currency}));
   view.accounts=accounts;
   view.nodes=d.rows.filter(row=>row.provider===p&&row.connected);
   const manager=p==='meta'&&pilot&&Boolean(campaignManager)&&canManage&&!state.simulation_only;
   const writable=manager&&accounts.some(writableMeta);
   const selected=view.accountIds.filter(id=>accounts.some(a=>a.account_id===id));
   const account=r=>opts.accounts.find(a=>a.provider===r.provider&&a.account_id===r.account_id)?.name||r.account_id;
   let entries=rows.filter(r=>r.provider===p&&r.level===level
    &&(!selected.length||selected.includes(r.account_id))
    &&(!view.delivery||(view.delivery==='ACTIVE'?r.effective_active:!r.effective_active))
    &&(!parent||(r.account_id===parent.account_id&&(r.parent_id===parent.entity_id||
     (parent.level==='campaign'&&level==='ad'&&lookup(p,r.account_id,r.parent_id)?.parent_id===parent.entity_id)))));
   const meta=p==='meta'&&campaignColumns;
   const customized=Boolean(meta&&campaignColumns.desktop.matches);
   let cols=[['status','Veiculação'],['name',singular],...metricsFor(p)].map(([key,label])=>({key,label}));
   let layout,reportUnavailable=false;
   if(meta){
    layout=campaignLayout(view);
    const initial=campaignColumns.catalog(singular,[],layout.order);
    const requested={...campaignColumns.reportFields(customized?campaignColumns.columns(layout,initial):[]),include_conversions:customized};
    const scopes=accounts.filter(account=>entries.some(row=>row.account_id===account.account_id));
    const reports=await campaignMetaReports(scopes,level,requested);
    if(version!==requestVersion)return '';
    reportUnavailable=[...reports.values()].some(report=>report.error);
    entries=entries.map(row=>{
     const ancestor=entityIndex.get([p,row.account_id,row.parent_id].join(':'));
     const campaign=row.level==='campaign'?row:row.level==='group'?ancestor:entityIndex.get([p,row.account_id,ancestor?.parent_id].join(':'));
     const set=row.level==='group'?row:row.level==='ad'?ancestor:null;
     return {...row,account_name:account(row),campaign_name:campaign?.name,group_name:set?.name,
      campaign_id:campaign?.entity_id,group_id:set?.entity_id,meta:reports.get(row.account_id)?.rows.get(row.entity_id)};
    });
    view.columnRegistry=campaignColumns.catalog(singular,entries,layout.order,[...reports.values()].flatMap(report=>report.conversions||[]));
    cols=customized?campaignColumns.columns(layout,view.columnRegistry):cols.map(col=>view.columnRegistry.get(col.key)||col);
   }
   if((!customized&&view.sort==='status')||!cols.some(column=>column.key===view.sort)){
    view.sort=cols.some(column=>column.key==='spend_minor')?'spend_minor':'name';
    view.direction=view.sort==='name'?'asc':'desc';
   }
   const {sort,direction}=view;
   const sortedColumn=cols.find(column=>column.key===sort);
   const compare=(a,b)=>{
    const x=meta?campaignColumns.value(a,sortedColumn):adValue(a,sort);
    const y=meta?campaignColumns.value(b,sortedColumn):adValue(b,sort);
    if(x==null||y==null)return x==null?(y==null?0:1):-1;
    if((meta?campaignColumns.usesCurrency(sortedColumn):adMoneyMetric(sort))&&adCurrency(a)!==adCurrency(b))return adCurrency(a).localeCompare(adCurrency(b));
    const delta=typeof x==='number'&&typeof y==='number'?x-y:String(x).localeCompare(String(y),'pt-BR',{numeric:true});
    return delta*(direction==='asc'?1:-1)||a.name.localeCompare(b.name,'pt-BR');
   };
   entries.sort(compare);
   view.visible=entries;
   const knownIds=new Set(view.nodes.map(adKey));
   for(const key of view.checked)if(!knownIds.has(key))view.checked.delete(key);
   const countLabel=level==='group'&&p==='meta'?(entries.length===1?'conjunto de anúncios':'conjuntos de anúncios'):(entries.length===1?singular:plural).toLowerCase();
   const totals={};
   for(const key of ['checkout_purchases','impressions','clicks'])totals[key]=entries.every(row=>row[key]==null)?null:entries.reduce((sum,row)=>sum+Number(row[key]??0),0);
   const totalsByCurrency=new Map();
   for(const row of entries){
    const currency=adCurrency(row);
    if(!totalsByCurrency.has(currency))totalsByCurrency.set(currency,{account_currency:currency,spend_minor:null,checkout_purchases:0});
    const subtotal=totalsByCurrency.get(currency);
    if(row.spend_minor!=null)subtotal.spend_minor=(subtotal.spend_minor??0)+Number(row.spend_minor);
    subtotal.checkout_purchases+=Number(row.checkout_purchases??0);
   }
   const currencyTotals=[...totalsByCurrency.values()].sort((a,b)=>adCurrency(a).localeCompare(adCurrency(b)));
   const formatTotal=column=>{
    const key=column.key;
    if(meta){const totals=campaignColumns.total(entries,column);return totals.map(item=>'<span class="mt-ad-money-total">'+esc(item)+'</span>').join('')||'—';}
    if(!adMoneyMetric(key))return esc(adFormat(totals,key));
    return currencyTotals.filter(row=>adValue(row,key)!=null)
     .map(row=>'<span class="mt-ad-money-total">'+esc(adFormat(row,key))+'</span>').join('')||'—';
   };
   const tabs='<div class="mt-level-tabs mt-manager-tabs" role="group" aria-label="Nível dos anúncios · '+brand.name(p)+'">'+
    Object.entries(adLevels).map(([key,[label]])=>'<button class="quiet" type="button" id="ad-level-'+p+'-'+key+'" data-action="ad-level" data-level="'+key+'" aria-pressed="'+(level===key)+'">'+label+'</button>').join('')+'</div>';
   const sortOptions=cols.filter(column=>column.key!=='status').flatMap(({key,label})=>[[key+':desc',label+' ↓'],[key+':asc',label+' ↑']]);
   const mobileSort='<div class="mt-ad-mobile-sort">'+select('ad-mobile-sort-'+p,'<span class="sr-only">Ordem</span>',sortOptions,sort+':'+direction,'data-trigger-label="Ordem"')+'</div>';
   const accountOptions=[['','Todas'],...accounts.map(item=>[item.account_id,item.name||item.account_id])];
   const accountFilter='<div class="mt-ad-accounts">'+select('ad-accounts-'+p,'<span class="sr-only">Contas</span>',accountOptions,selected.length?selected:'','multiple data-multi-filter')+'</div>';
   const filters='<div class="mt-ad-controls">'+mobileSort+accountFilter+
    '<div class="mt-ad-delivery">'+select('ad-delivery-'+p,'<span class="sr-only">Veiculação</span>',[['','Todas'],['ACTIVE','Ativa'],['PAUSED','Pausada']],view.delivery,'data-empty-label="Veiculação"')+'</div></div>';
   const columnsButton=customized?'<button type="button" class="quiet mt-columns-button" data-action="ad-columns" aria-haspopup="dialog" aria-label="Personalizar colunas">'+campaignColumns.adjustIcon+'<span>Colunas</span></button>':'';
   const ancestor=parent?.level==='group'?lookup(p,parent.account_id,parent.parent_id):null;
   const crumbAttrs=row=>'data-account="'+esc(row.account_id)+'" data-entity="'+esc(row.entity_id)+'" data-level="'+esc(row.level)+'"';
   const breadcrumb=parent?'<nav class="mt-ad-breadcrumb" aria-label="Hierarquia de anúncios">'+button('Campanhas','ad-root')+
    '<span aria-hidden="true">›</span>'+(ancestor?button(esc(ancestor.name),'ad-drill',crumbAttrs(ancestor))+'<span aria-hidden="true">›</span>':'')+
    '<span aria-current="page" title="'+esc(parent.name)+'">'+esc(parent.name)+'</span></nav>':'';
   const actions=manager&&!writable?'<div class="mt-manager-heading-actions">'+button('Permissões da conta','campaign-connections')+'</div>':'';
   const selectionBar='<div class="mt-ad-selection-bar" hidden><strong data-ad-selection-count></strong><div>'+(writable?
    button(campaignManager.icons.edit+'<span>Editar</span>','ad-edit','aria-haspopup="dialog" title="Editar o item selecionado"')+
    button(campaignManager.icons.copy+'<span>Duplicar</span>','ad-duplicate','aria-haspopup="dialog"')+
    button(campaignManager.icons.play+'<span>Ativar</span>','ad-bulk-active','aria-haspopup="dialog"')+
    button(campaignManager.icons.pause+'<span>Pausar</span>','ad-bulk-pause','aria-haspopup="dialog"'):'')+
    button('Limpar','ad-selection-clear','aria-label="Limpar seleção"')+'</div></div>';
   const selectAll='<input type="checkbox" data-ad-selection-all aria-label="Selecionar todos os itens visíveis">';
   const mobileSelection=entries.length?'<label class="mt-ad-mobile-selection">'+selectAll+'<span>Selecionar todos</span></label>':'';
   const widths=customized?cols.map(column=>campaignColumns.geometry(layout,column)):[];
   const tableWidth=widths.reduce((width,size)=>width+size,42);
   const colgroup=customized?'<colgroup><col style="width:42px">'+widths.map(size=>'<col style="width:'+size+'px">').join('')+'</colgroup>':'';
   const selectionHeader='<th class="mt-ad-selection-cell" scope="col">'+selectAll+'</th>';
   const selectionCell=row=>'<td class="mt-ad-selection-cell"><label class="mt-ad-select-target">'+
    '<input type="checkbox" data-ad-selection="'+esc(adKey(row))+'" aria-label="'+esc('Selecionar '+row.name)+'" '+(view.checked.has(adKey(row))?'checked':'')+'></label></td>';
   const header=(column,index)=>{
    const {key,label}=column;
    const sortLabel=sort===key?(direction==='asc'?'ascending':'descending'):'none';
    const control=key==='status'&&!customized?esc(label):'<button type="button" data-action="ad-sort" data-sort="'+esc(key)+'" title="'+esc(column.description||label)+'">'+esc(label)+' <span aria-hidden="true">'+(sort===key?(direction==='asc'?'↑':'↓'):'↕')+'</span></button>';
    const resizer=customized?'<span role="separator" tabindex="0" aria-orientation="vertical" aria-label="Largura da coluna '+esc(label)+'" aria-valuemin="'+campaignColumns.minWidth+'" aria-valuemax="'+campaignColumns.maxWidth+'" aria-valuenow="'+widths[index]+'" class="mt-column-resize" data-column-resize="'+esc(key)+'" data-column-index="'+(index+1)+'"></span>':'';
    return '<th scope="col" data-ad-column="'+esc(key)+'" aria-sort="'+sortLabel+'">'+control+resizer+'</th>';
   };
   const cell=(row,column)=>{
    const {key,label}=column;
    if(key==='status')return '<td role="cell" class="mt-ad-state" data-ad-column="status">'+adToggle(row,accounts.find(i=>i.account_id===row.account_id))+
     (row.status==='ACTIVE'&&!row.effective_active?'<small>Campanha ou conjunto pausado</small>':'')+'</td>';
    if(key==='name')return adNameCell(row,account(row));
    const value=meta?campaignColumns.formatted(row,column):{text:adFormat(row,key)};
    return '<td role="cell" data-ad-column="'+esc(key)+'" data-label="'+esc(label)+'" title="'+esc(value.text+(value.detail?' · '+value.detail:''))+'">'+esc(value.text)+(value.detail?'<small>'+esc(value.detail)+'</small>':'')+'</td>';
   };
   return '<section class="mt-platform-group mt-platform-'+p+' mt-ad-manager" data-platform="'+p+'">'+
    '<header class="mt-platform-heading">'+heading+actions+'<span class="mt-platform-count">'+entries.length.toLocaleString('pt-BR')+' '+countLabel+'</span></header>'+
    '<div class="mt-platform-tools">'+tabs+filters+columnsButton+breadcrumb+'</div>'+mobileSelection+selectionBar+
    (reportUnavailable?'<p class="mt-column-report-status" role="status">Usando os dados da última sincronização da Meta.</p>':'')+
    (entries.length?'<div class="mt-ad-table-scroll" tabindex="0" role="region" aria-label="'+plural+' · '+brand.name(p)+'">'+
    '<table class="mt-ad-table mt-ad-with-selection'+(customized?' mt-ad-custom-columns':'')+'" role="table" data-mobile-table="scroll"'+
     (customized?' style="width:'+tableWidth+'px;min-width:'+tableWidth+'px"':'')+'>'+colgroup+'<thead role="rowgroup"><tr role="row">'+selectionHeader+cols.map(header).join('')+
    '</tr></thead><tbody role="rowgroup">'+entries.map(row=>'<tr role="row" class="mt-ad-row" data-campaign-row>'+selectionCell(row)+cols.map(column=>cell(row,column)).join('')+'</tr>').join('')+
    '</tbody><tfoot role="rowgroup"><tr role="row"><td class="mt-ad-selection-cell"></td>'+cols.map(column=>column.key==='name'?'<th scope="row" data-ad-column="name" title="Totais das linhas filtradas, com valores monetários na moeda da conta.">Total · '+entries.length+'</th>':
     '<td role="cell" data-ad-column="'+esc(column.key)+'" data-label="'+esc(column.label)+'">'+(column.key==='status'?'':formatTotal(column))+'</td>').join('')+
    '</tr></tfoot></table></div>':'<p class="mt-platform-empty">Nenhum resultado para os filtros selecionados.</p>')+'</section>';
  }))).join('');
  return groups;
 }
 async function watchCheckoutSync(id,scope,initiatingUser){
  const active=()=>user===initiatingUser&&state.workspace===scope&&state.tab==='integrations'&&!$('tracking-module').hidden;
  const deadline=Date.now()+240000;
  while(active()&&Date.now()<deadline){
   await new Promise(resolve=>setTimeout(resolve,5000));
   if(!active())return;
   let current;
   try{current=(await api('/integrations')).find(i=>i.id===id);}catch{return;}
   if(!active())return;
   if(current&&window.MagemindIntegrationHealth.integrationHealth(current).kind==='queued')continue;
   await render();
   if(active()&&$('tracking-dialog').open&&$('dialog-content').querySelector('.mt-checkout-hub[data-provider="cartpanda"]'))await connections.checkoutHub('cartpanda');
   return;
  }
 }
 async function integrations(){
  const data=await api('/integrations');
  const card=p=>{
   const rows=data.filter(i=>i.provider===p),checkout=checkoutProviders.includes(p);
   const heading='<div class="mt-integration-brand">'+brand.logo(p)+'<h3>'+brand.name(p)+'</h3></div>';
   if(p==='meta')return '<article class="integration-card mt-integration-meta">'+heading+connections.metaIntegrationCard(rows,['owner','admin'].includes(workspace()?.role))+'</article>';
   if(!checkout&&p!=='custom')return '<article class="integration-card mt-integration-'+p+'">'+heading+'<div class="actions"><span class="mt-integration-soon">Em breve</span></div></article>';
   return '<article class="integration-card mt-checkout-card mt-integration-'+p+'">'+heading+
    connections.checkoutCard(p,rows,['owner','admin'].includes(workspace()?.role))+'</article>';
  };
  return brand.integrationSections(card)+panel('Origem das vendas','<div class="mt-sales-origin"><p>UTMs identificam o anúncio que originou cada pedido. O script próprio permite acompanhar também as visitas e etapas do funil.</p><div class="actions">'+button('Script e UTMs','sites')+button('Selecionar produtos','products')+'</div></div>');
 }
 const catalogContext=()=>({
  state,api,esc,money,dt,brand,button,select,paginate,modal,toast,render,
  costForm,minorInput,scale,hasCheckout:setup?.has_checkout,canWrite:['owner','admin'].includes(workspace()?.role),
  edge:(action,data)=>window.MagemindTrackingBackend.edge({action,workspace:state.workspace,...data})
 });
 const productList=()=>catalog.render(catalogContext());
 async function costs(){
  const [rules,integrations]=await Promise.all([api('/costs'),api('/integrations')]);costRules=rules;
  const labels={product:'Custo do produto',tax:'Imposto',fee:'Taxa de pagamento',expense:'Custo adicional'};
  const calculation=r=>r.fee_schedule?fees.description(r,money):r.calculation==='percentage'?Number(r.rate_bps)/100+'% sobre vendas aprovadas':r.calculation==='fixed_per_item'?money(r.amount_minor,r.currency)+' por unidade':r.calculation==='fixed_per_sale'?money(r.amount_minor,r.currency)+' por venda':r.calculation==='fixed_once'?money(r.amount_minor,r.currency)+' · despesa registrada':(r.amount_minor!=null?money(r.amount_minor,r.currency):'')+(r.rate_bps?' + '+Number(r.rate_bps)/100+'%':'');
  const rows=costRules.filter(r=>costHistory||!r.archived_at).map(r=>{
   const data='data-id="'+esc(r.id)+'"';
   const integration=integrations.find(i=>i.id===r.integration_id);
   return {name:esc(r.name),type:esc(labels[r.category]),value:esc(calculation(r)),scope:esc(r.product_id||'Todos os produtos'),
    checkout:esc([r.provider?brand.name(r.provider):'Todos os checkouts',integration?.name,r.currency].filter(Boolean).join(' · ')),
    status:pill(r.archived_at?'Encerrado':'Ativo'),
    actions:r.archived_at?'<small>Histórico preservado</small>':'<div class="actions">'+button('Editar','cost-edit',data)+button('Remover','cost-remove',data)+'</div>'};
  });
  const cards='<ul class="mt-cost-cards">'+rows.map(r=>'<li class="mt-cost-card"><div class="mt-cost-card-main"><strong>'+r.name+'</strong>'+r.status+'</div>'+
   '<div class="mt-cost-card-value">'+r.value+'</div><div class="mt-cost-card-foot"><div><small>'+r.type+' · '+r.checkout+'</small><small>'+r.scope+'</small></div>'+r.actions+'</div></li>').join('')+'</ul>';
  const desktop=table(['Custo','Tipo','Cálculo','Aplicado a','Status',''],rows.map(r=>'<tr><td>'+r.name+'</td><td>'+r.type+'</td><td>'+r.value+
   '</td><td>'+r.scope+'<small>'+r.checkout+'</small></td><td>'+r.status+'</td><td>'+r.actions+'</td></tr>'));
  return '<div class="mt-cost-toolbar"><p class="small">As alterações valem para as próximas aprovações. Os custos das vendas anteriores ficam preservados.</p>'+
   '<div class="mt-cost-toolbar-actions">'+button('Adicionar custo','cost-form','',true)+button(costHistory?'Mostrar apenas ativos':'Ver histórico','cost-history','aria-pressed="'+costHistory+'"')+'</div></div>'+
   panel(costHistory?'Histórico de custos':'Custos ativos',rows.length?cards+desktop:'<p>Adicione um custo para acompanhar seu lucro.</p>');
 }

 async function settings(){
  const uid=user.user_id,s=await api('/settings'),p=s.preferences;
  if(DB.me?.id!==uid)return '';
  $('tracking-notifications-mount').innerHTML=panel('Notificações de pedidos','<p>Escolha as atualizações da central. Os avisos no aparelho usam a ativação de notificações deste dispositivo.</p><form data-form="preferences" class="form-grid">'+notificationPreferences.map(([key,label])=>'<label class="checkbox"><input type="checkbox" name="'+key+'" '+(p[key]?'checked':'')+'>'+label+'</label>').join('')+'<button class="primary wide">Salvar preferências</button></form>');
  return costs();
 }
 async function detail(id,workspaceId=state.workspace){
  const d=await api(observer()?'/admin/order':'/order',null,{id,workspace_id:workspaceId}),o=d.order,a=d.attribution||{};
  const dt=value=>value?new Date(value).toLocaleString('pt-BR',{timeZone:workspaces.find(w=>w.id===o.workspace_id)?.timezone||'America/Sao_Paulo',dateStyle:'short',timeStyle:'short'}):'Ainda não recebida';
  const money=n=>n==null?'Indisponível':new Intl.NumberFormat('pt-BR',{style:'currency',currency:o.currency}).format(Number(n)/10**o.amount_scale);
  const origin=brand.source(a.channel);
  const evidence={click_id:'Clique registrado no site',platform_click_id:'Identificador de clique da plataforma',
   checkout_metadata:'Parâmetros recebidos do checkout',referrer:'Site de referência'}[a.evidence];
  const originDetails={Origem:origin,Evidência:a.channel&&a.channel!=='unattributed'&&evidence||'Sem dados de origem',
   Campanha:a.frozen_touch?.utm_campaign||'Indisponível',Anúncio:a.ad_id||'Indisponível'};
  const details={Checkout:brand.name(o.provider),...(o.integration_name?{'Integração':o.integration_name+(o.integration_connected===false?' (histórico)':'')}:{ }),Pagamento:paymentLabel(o.payment_method)+(o.installments&&o.payment_method==='CREDIT_CARD'?' · '+o.installments+'×':''),
   Bruto:money(o.gross_minor),'Receita do usuário':money(o.recipient_minor),Devolvido:money(o.refund_minor),
   Comprador:o.buyer_name||'Indisponível','E-mail':o.buyer_email||'Indisponível',Telefone:o.buyer_phone||'Indisponível',Criado:dt(o.created_at),Aprovado:dt(o.approved_at)};
  const grid=values=>'<dl class="detail-grid">'+Object.entries(values).map(([key,value])=>'<div><dt>'+esc(key)+'</dt><dd>'+esc(value)+'</dd></div>').join('')+'</dl>';
  modal('Pedido '+o.external_id,'<div class="mt-order-detail">'+orderPill(o)+
   (isPaymentReview(o)?'<p class="mt-cost-explanation">O cartão foi autorizado e o pagamento aguarda a conclusão da análise antifraude.</p>':'')+grid(details)+
   (o.money_components?.manual_fees?'<p class="mt-cost-explanation">A loja informou o valor bruto. O resultado é estimado com as taxas e os custos cadastrados na sua conta.</p>':'')+
   '<h3>Itens</h3>'+table(['Produto','Quantidade','Total da linha'],d.items.map(i=>'<tr><td>'+esc(i.name)+'</td><td>'+i.quantity+'</td><td>'+money(i.amount_minor)+'</td></tr>'))+
   '<h3>Origem da venda</h3>'+grid(originDetails)+'<h3>Histórico auditável</h3><ul class="timeline">'+d.history.map(e=>
    '<li>'+dt(e.occurred_at)+'<strong>'+esc(statusLabel[e.status])+' · '+esc(e.processing)+'</strong><small>'+esc(e.reason||e.event_key)+'</small></li>').join('')+'</ul></div>');
 }
 async function customerDetail(id){
  const d=await api('/customer',null,{id});modal(d.customer.name||'Comprador','<p>'+esc(d.customer.email||'E-mail não informado')+' · '+esc(d.customer.phone||'Telefone não informado')+'</p>'+table(['Pedido','Status','Moeda','Total',''],d.orders.map(o=>'<tr><td>'+esc(o.external_id)+'</td><td>'+orderPill(o)+'</td><td>'+esc(o.currency)+'</td><td>'+esc(Number(o.gross_minor)/10**o.amount_scale)+'</td><td>'+button('Abrir','order','data-id="'+esc(o.id)+'"')+'</td></tr>'))+'<p class="small">Até 25 compras recentes. Identidade canônica '+esc(d.customer.provider)+' / '+esc(d.customer.external_id)+'.</p>');
 }
 async function sitesForm(){
  const sites=await api('/sites');
  const endpoint=cfg.collectUrl||new URL(cfg.apiBase+'/collect',location.origin).href;
  const templates=[
   ['Meta Ads','utm_source={{site_source_name}}&utm_medium=paid_social&utm_campaign={{campaign.id}}&utm_term={{adset.id}}&utm_content={{ad.id}}'],
   ['Google Ads','utm_source=google&utm_medium=cpc&utm_campaign={campaignid}&utm_term={adgroupid}&utm_content={creative}'],
   ['TikTok Ads','utm_source=tiktok&utm_medium=paid_social&utm_campaign=__CAMPAIGN_ID__&utm_term=__AID__&utm_content=__CID__'],
   ['Taboola','utm_source=taboola&utm_medium=native']
  ];
  modal('Origem das vendas','<div class="mt-manager-dialog"><p>Use os parâmetros na URL do anúncio e preserve-os até o checkout. Para acompanhar visitas em uma página própria, adicione o script depois de cadastrar o domínio.</p>'+
   '<form data-form="site" class="form-grid" autocomplete="off"><label>Domínio do seu site<input name="domain" placeholder="www.sualoja.com.br" required></label><label>Domínios dos checkouts<input name="checkout_domains" placeholder="Separe os domínios por vírgulas"></label><button type="submit" class="primary wide">Cadastrar domínio</button></form>'+
   sites.map(site=>'<h3>'+esc(site.domain)+'</h3><pre class="code">'+esc('<script src="'+location.origin+'/magemind-collect-v1.js" data-endpoint="'+endpoint+'" data-site="'+site.public_key+'" data-checkouts="'+site.checkout_domains.join(',')+'" data-consent="denied"></script>')+
    '</pre><p>Após a autorização no seu gerenciador de consentimento, chame <code>MagemindCollect.consent(true)</code>.</p>').join('')+
   templates.map(([name,template])=>'<h3>'+esc(name)+'</h3><pre class="code">'+esc(template)+'</pre>').join('')+'</div>');
 }
 async function configureFee(integration,finish){
  const rules=await api('/costs');
  const row=rules.find(r=>r.integration_id===integration.id&&r.calculation==='fee_schedule'&&!r.archived_at);
  return costForm(row,{integration,finish});
 }
 function finishCostFlow(){
  const finish=costFlow?.finish;
  costFlow=null;
  $('tracking-dialog').close();
  return finish?.();
 }
 async function costForm(row=null,flow=null,product=null){
  costFlow=flow;
  costProducts=product?[product]:flow?[]:await api('/cost-products');
  const integration=flow?.integration;
  const category=row?.category||(integration?'fee':product?'product':'');
  const linkedFee=Boolean(integration||row?.category==='fee'&&row?.integration_id);
  const sourceId=integration?.id||row?.integration_id||product?.integration_id||null;
  const legacyFee=category==='fee'&&row&&!row.fee_schedule;
  const mode=row?.calculation==='legacy'?(category==='tax'?'percentage':category==='product'?'fixed_per_item':row.rate_bps?'percentage':'fixed_per_sale'):row?.calculation||'fixed_per_item';
  const known=costProducts.findIndex(p=>p.product_id===(product||row)?.product_id&&p.provider===(product||row)?.provider&&p.currency===(product||row)?.currency&&(p.integration_id||null)===sourceId);
  const currency=product?.currency||row?.currency||(integration?'BRL':workspace()?.currency||state.currency);
  const provider=product?.provider||integration?.provider||row?.provider||'';
  const decimal=(value,digits)=>value==null?'':(Number(value)/10**digits).toFixed(digits).replace('.',',');
  const productStore=product?.store||costProducts[known]?.store;
  const header=integration?'<div class="mt-fee-integration wide">'+brand.logo(provider)+'<div><strong>'+esc(integration.name)+'</strong><p>Revise as tarifas desta integração.</p></div></div>':
   category==='product'&&sourceId?'<div class="mt-fee-integration wide">'+brand.logo(provider)+'<div><strong>'+esc(productStore||'Custo vinculado à integração')+'</strong><p>Este custo será aplicado aos produtos desta loja.</p></div></div>':'';
  modal(product?'Configurar custo':integration?'Configurar taxa de pagamento':row?'Editar custo':'Adicionar custo',
   '<form data-form="cost" class="form-grid" data-linked-fee="'+linkedFee+'" data-provider="'+esc(provider)+'" data-currency="'+esc(currency)+'" data-fixed-product="'+Boolean(product||category==='product'&&row?.integration_id)+'">'+
   '<input type="hidden" name="id" value="'+esc(row?.id||'')+'"><input type="hidden" name="integration_id" value="'+esc(sourceId||'')+'">'+header+
   '<label '+(integration?'hidden':'')+'>Nome do custo<input name="name" required maxlength="120" value="'+esc(integration?.name||row?.name||product?.name?.slice(0,120)||'')+'" placeholder="Ex.: Produto, imposto ou embalagem" '+(linkedFee?'readonly':'')+'></label>'+
   (integration?'<input id="cost-category" type="hidden" value="fee">':select('cost-category','Tipo de custo',[['','Selecione o tipo de custo'],['product','Custo do produto'],['tax','Imposto'],['fee','Taxa de pagamento'],['expense','Custo adicional']],category))+
   (legacyFee?select('fee-mode','Tipo de tarifa',[['general','Mesma tarifa para todos'],['schedule','Pix e cartão']], 'general'):'')+
   select('cost-calculation','Como calcular',[['fixed_per_item','Valor fixo por unidade'],['fixed_per_sale','Valor fixo por venda aprovada'],['percentage','Porcentagem sobre vendas aprovadas'],['fixed_once','Valor fixo único']],mode)+
   '<input type="hidden" id="cost-currency" value="'+esc(currency)+'">'+
   '<label><span id="cost-amount-label">Valor em '+esc(currency)+'</span><input name="amount" inputmode="decimal" value="'+decimal(row?.amount_minor??(product?.cost_minor??null),scale[currency])+'" placeholder="0,00"></label>'+
   '<label>Percentual (%)<input name="rate" inputmode="decimal" value="'+decimal(row?.rate_bps,2)+'" placeholder="0,00"></label>'+
   select('cost-product','Produto',[['','Todos os produtos'],...costProducts.map((p,i)=>[String(i),[p.name,brand.name(p.provider),p.store,p.currency].filter(Boolean).join(' · ')]),['manual','Informar ID do produto']],known>=0?String(known):row?.product_id?'manual':'')+
   '<label id="cost-product-id-label">ID do produto<input name="product_id" value="'+esc(row?.product_id||'')+'" maxlength="200" placeholder="ID recebido pelo checkout"></label>'+
   select('cost-provider','Checkout',[['','Todos os checkouts'],...checkoutProviders.map(p=>[p,brand.name(p)]),['custom','API própria']],provider)+
   '<section class="mt-payment-fee wide" id="cost-payment-schedule" hidden></section>'+
   '<div class="mt-cost-explanation wide" id="cost-explanation" role="status"></div>'+
   '<p class="small wide" id="cost-effective-note">As alterações valem para as próximas aprovações.</p>'+
   '<div class="mt-fee-actions wide" id="cost-actions">'+(flow?'<button type="button" class="quiet mt-fee-danger" data-action="cost-skip">Não configurar agora</button>':'')+
   '<button type="submit" class="primary">'+(integration?'Salvar taxa':row?'Salvar alteração':'Adicionar custo')+'</button></div>'+
   '<p class="mt-form-error wide" role="alert" hidden></p></form>');
  const form=$('dialog-content').querySelector('[data-form="cost"]');
  const categoryField=$('cost-category');
  if(categoryField.tagName==='SELECT'){categoryField.options[0].disabled=true;categoryField.options[0].hidden=true;}
  if(product||row?.integration_id)categoryField.disabled=true;
  fees.fill($('cost-payment-schedule'),provider,currency,row?.fee_schedule,Boolean(integration&&!row));
  updateCostForm(form);
  window.MagemindFilters?.enhanceSelects(form);
 }
 function showCostField(field,visible,enabled=visible){
  field.closest('label').hidden=!visible;
  field.disabled=!enabled;
 }
 function updateCostForm(form){
  const cat=$('cost-category').value,c=$('cost-calculation'),product=cat==='product',tax=cat==='tax',fee=cat==='fee';
  const legacyMode=$('fee-mode'),schedule=fee&&legacyMode?.value!=='general';
  const selected=Boolean(cat),linked=form.dataset.linkedFee==='true';
  if(legacyMode)showCostField(legacyMode,fee);
  $('cost-payment-schedule').hidden=!schedule;

  const modes=product?['fixed_per_item']:tax?['percentage']:
   cat==='expense'?['fixed_per_sale','percentage','fixed_once']:['fixed_per_sale','percentage'];
  for(const option of c.options)option.hidden=!modes.includes(option.value);
  if(!modes.includes(c.value))c.value=modes[0];
  const showMode=selected&&!schedule&&!product&&!tax;
  showCostField(c,showMode);
  const percentage=c.value==='percentage';
  const showAmount=selected&&!schedule&&!percentage,showRate=selected&&!schedule&&percentage;
  showCostField(form.elements.amount,showAmount);
  showCostField(form.elements.rate,showRate);
  form.elements.amount.required=showAmount;
  form.elements.rate.required=showRate;

  const productField=$('cost-product');
  showCostField(productField,product,product&&form.dataset.fixedProduct!=='true');
  const value=productField.value,known=product&&/^\d+$/.test(value)?costProducts[Number(value)]:null;
  const manual=product&&value==='manual';
  showCostField(form.elements.product_id,manual);
  form.elements.product_id.required=manual;
  showCostField($('cost-provider'),selected&&!product&&!costFlow?.integration,!linked);
  const cur=known?.currency||form.dataset.currency;
  $('cost-currency').value=cur;
  $('cost-amount-label').textContent='Valor em '+cur+(product?' por unidade':c.value==='fixed_once'?'':' por venda');
  $('cost-effective-note').hidden=!selected;
  $('cost-actions').hidden=!selected;
  form.querySelector('[type=submit]').disabled=!selected;
  $('cost-explanation').hidden=!selected||schedule;
  if(!selected||schedule)return;
  $('cost-explanation').innerHTML='<strong>'+esc(tax?'Imposto sobre o faturamento aprovado':product?'Custo por unidade vendida':percentage?'Percentual sobre as vendas aprovadas':c.value==='fixed_once'?'Despesa única':'Valor aplicado a cada venda aprovada')+'</strong><p>'+esc(fee?'O valor informado pelo checkout tem prioridade.':product?'O custo é multiplicado pela quantidade vendida. A configuração do produto tem prioridade sobre o custo geral.':percentage?'O percentual será aplicado sobre o valor bruto do pedido aprovado.':c.value==='fixed_once'?'O valor será lançado uma vez.':'O valor fixo será descontado de cada venda aprovada.')+'</p>';
 }
 document.addEventListener('change',e=>{
  const form=e.target.closest('[data-form="cost"]');
  if(!form||!['cost-category','fee-mode','cost-calculation','cost-product'].includes(e.target.id))return;
  updateCostForm(form);
 });
 function minorInput(value,s){if(!value)return null;const parts=value.replace(',','.').split('.');if(parts.length>2||!/^\d+$/.test(parts[0])||!/^[0-9]*$/.test(parts[1]||'')||(parts[1]||'').length>s)throw new Error('Precisão do valor inválida');const n=Number(BigInt(parts[0])*10n**BigInt(s)+BigInt((parts[1]||'').padEnd(s,'0')||'0'));if(!Number.isSafeInteger(n))throw new Error('Valor acima do limite permitido');return n;}
 function saveColumnWidth(key,size){
  const layout=campaignLayout(campaignView('meta'));
  layout.sizes[key]=size;
  campaignColumns.save(layout);
 }
 document.addEventListener('pointerdown',event=>{
  const handle=event.target.closest('[data-column-resize]');
  if(handle)campaignColumns.pointerResize(event,handle,saveColumnWidth);
 });
 document.addEventListener('keydown',event=>{
  const handle=event.target.closest?.('[data-column-resize]');
  if(handle)campaignColumns.keyboardResize(event,handle,saveColumnWidth);
 });
 campaignColumns?.desktop.addEventListener('change',()=>{
  if(state.tab!=='ads'||!state.workspace)return;
  const dialog=$('tracking-dialog');
  if(dialog.open&&dialog.querySelector('.mt-column-editor'))dialog.close();
  void render();
 });
 async function action(name,el){
  if(observer()){if(name==='meta-platform')return connections.platform();if(name.startsWith('admin-'))return window.MagemindTrackingAdmin.action(name,el);if(!['filter','refresh','prev','next','ad-level','ad-sort','ad-drill','ad-root','ad-detail','ad-columns','ad-selection-clear','dialog-close','welcome-close'].includes(name))throw new Error('Este painel permite apenas visualizar as operações.');}
  if(name.startsWith('catalog-'))return catalog.action(name,el,catalogContext());
  if(name.startsWith('campaign-')){
   if(!['owner','admin'].includes(workspace()?.role))throw new Error('Somente os responsáveis pela operação podem gerenciar as conexões.');
   return connections.campaignAction(name,el.dataset.id);
  }
  if(['checkout-connection','checkout-add','checkout-reconnect','checkout-rename','checkout-remove','checkout-remove-confirm','checkout-token','checkout-token-confirm','checkout-token-copy'].includes(name))return connections.checkoutAction(name,el.dataset.provider,el.dataset.id);
  if(name==='checkout-catalog'){
   const id=el.dataset.id;goTo('products');await render();return catalog.action('catalog-connect',{dataset:{id}},catalogContext());
  }
  if(name==='webhook-details')return connections.details(el.dataset.id);
  if(name==='connection-copy')return connections.copy();
  if(name==='meta-platform')return connections.platform();
  if(name==='connect'&&window.MagemindTrackingBackend?.edge){const p=el.dataset.provider;if(p==='meta')return connections.hub();if(checkoutProviders.includes(p)||p==='custom')return connections.checkoutForm(p,el.dataset.id);throw new Error('Plataforma indisponível');}
  if(name==='welcome-close')return $('tracking-dialog').close();
  if(name==='setup-checkouts'||name==='setup-ads'||name==='ad-integrations'){goTo('integrations');await render();const heading=$(name==='setup-checkouts'?'integration-checkouts':'integration-ad-managers')?.querySelector('h2');heading?.scrollIntoView({block:'start',behavior:'smooth'});heading?.focus({preventScroll:true});return;}
  if(name==='setup-costs'){goTo('settings');selectSettingsTab('tracking');return;}
  if(name==='setup-orders')return goTo('orders');
  if(name==='setup-journey'){goTo('integrations');await render();return sitesForm();}
  if(name==='setup-zero-cost'){await api('/costs',{name:'Sem custos',category:'product',calculation:'fixed_per_item',currency:state.currency,amount_minor:0,rate_bps:null,product_id:null,provider:null});toast('Operação sem custos configurada.');return render();}
  if(name==='cost-history'){costHistory=!costHistory;return render();}
  if(name==='cost-skip')return finishCostFlow();
  if(name==='cost-integration'){
   const integration=(await api('/integrations')).find(i=>i.id===el.dataset.id);
   if(!integration)throw new Error('Integração indisponível.');
   return configureFee(integration,()=>connections.checkoutHub(integration.provider));
  }
  if(name==='cost-edit')return costForm(costRules.find(r=>r.id===el.dataset.id));
  if(name==='cost-remove')return modal('Remover custo','<p>O custo deixará de ser aplicado às próximas aprovações. As vendas anteriores e o histórico dos custos serão mantidos.</p><div class="actions">'+button('Cancelar','welcome-close')+button('Remover custo','cost-archive-confirm','data-id="'+esc(el.dataset.id)+'"',true)+'</div>');
  if(name==='cost-archive-confirm'){await api('/costs/archive',{id:el.dataset.id});$('tracking-dialog').close();toast('Custo removido. Histórico preservado.');return render();}
  if(name==='purchase-actions'){
   const rows=(await api('/integrations')).filter(i=>i.provider==='google'&&i.connected&&/^\d+$/.test(i.account_id));
   if(!rows.length)throw new Error('Selecione primeiro uma conta Google autorizada.');
   return modal('Conversões reportadas pelo Google',select('purchase-account','Conta',rows.map(i=>[i.id,i.name+' / '+i.account_id]))+button('Listar ações de compra','purchase-actions-list','',true));
  }
  if(name==='purchase-actions-list'){
   const id=$('purchase-account').value,r=await window.MagemindTrackingBackend.edge({workspace:state.workspace,integration:id,action:'purchase_actions'});
   return modal('Selecionar somente Purchase','<form data-form="purchase-actions"><input type="hidden" name="integration" value="'+esc(id)+'">'+r.actions.map(a=>'<label class="checkbox"><input type="checkbox" name="ids" value="'+esc(a.id)+'" '+(r.selected.includes(a.id)?'checked':'')+'>'+esc(a.name)+'</label>').join('')+'<button class="primary">Salvar ações de comparação</button><p class="small">Essas métricas seguem a atribuição da rede e data de interação; a receita própria continua vindo dos pedidos autenticados.</p></form>');
  }
  if(name==='products'){
   const integrations=(await api('/integrations')).filter(i=>i.connected&&['custom',...checkoutProviders].includes(i.provider));
   if(!integrations.length)throw new Error('Conecte uma integração para selecionar produtos.');
   return modal('Produtos acompanhados','<form data-form="products">'+select('products-integration','Integração',integrations.map(i=>[i.id,brand.name(i.provider)+' · '+i.name]))+'<label>IDs de produtos (vírgula; vazio = todos)<input name="ids" maxlength="2000" placeholder="ID recebido no pedido"></label><button class="primary">Salvar escopo de produtos</button><p class="small">Deixe vazio para acompanhar todos os produtos. O filtro considera o total do pedido que inclui os produtos selecionados, inclusive itens adicionais.</p></form>');
  }
  if(['oauth','accounts','select-account','checkout-credentials'].includes(name)&&!window.MagemindTrackingBackend)throw new Error('Conexões reais precisam do Supabase local configurado.');
  if(name==='oauth'){const r=await window.MagemindTrackingBackend.edge({action:'oauth_start',workspace:state.workspace,provider:el.dataset.provider});location.assign(r.url);return;}
  if(name==='accounts'){
   const r=await window.MagemindTrackingBackend.edge({action:'accounts',workspace:state.workspace,integration:el.dataset.id});
   return modal('Selecionar conta autorizada',table(['Conta','Moeda','Fuso',''],r.accounts.map(a=>'<tr><td>'+esc(a.name||a.account_id)+'<small>'+esc(a.account_id)+'</small></td><td>'+esc(a.currency||'Indisponível')+'</td><td>'+esc(a.timezone||'Indisponível')+'</td><td>'+(a.manager?'MCC — selecione cliente':button('Selecionar','select-account','data-id="'+esc(el.dataset.id)+'" data-account="'+esc(a.account_id)+'"'))+'</td></tr>')));
  }
  if(name==='select-account'){await window.MagemindTrackingBackend.edge({action:'select_account',workspace:state.workspace,integration:el.dataset.id,account_id:el.dataset.account});$('tracking-dialog').close();toast('Conta selecionada. Sincronização iniciada.');return render();}
  if(name==='checkout-credentials')return modal('Credenciais de checkout','<form data-form="checkout-credentials"><input type="hidden" name="integration" value="'+esc(el.dataset.id)+'"><input type="hidden" name="provider" value="'+esc(el.dataset.provider)+'"><label>Hottok Hotmart (quando aplicável)<input name="hottok" type="password" autocomplete="off"></label><label>Token OAuth de leitura (Kiwify ou conciliação Hotmart)<input name="access_token" type="password" autocomplete="off"></label><label>ID da conta Kiwify (quando aplicável)<input name="account_id"></label>'+select('recipient-source','Seu papel na receita',[['PRODUCER','Produtor'],['AFFILIATE','Afiliado'],['COPRODUCER','Coprodutor']])+'<button class="primary">Guardar credenciais no backend</button><p class="small">Campos privados são enviados à Edge Function autenticada, criptografados e removidos da tela ao fechar.</p></form>');
  if(name.startsWith('tab-')){const tab=name.slice(4);if(!routes[tab])return;goTo(routes[tab]);if(tab==='settings')selectSettingsTab('tracking');return;}
  if(name==='refresh')return render();
  if(name==='native-demands')return goTo('demands');
  if(name==='ad-integrations'){goTo('integrations');await render();const heading=$('integration-ad-managers')?.querySelector('h2');heading?.scrollIntoView({block:'start',behavior:'smooth'});heading?.focus({preventScroll:true});return;}
  if(name==='prev'||name==='next'){state.page+=name==='prev'?-1:1;return render();}
  if(name==='filter')return applyFilters();
  if(name==='order')return detail(el.dataset.id);
  if(name==='customer')return customerDetail(el.dataset.id);
  const platform=el.dataset.provider||el.closest('[data-platform]')?.dataset.platform;
  if(name==='ad-detail')return adDetail(platform,el.dataset.account,el.dataset.entity);
  if(name==='ad-selection-clear'){
   campaignView(platform).checked.clear();return syncAdSelection(el.closest('[data-platform]'));
  }
  if(['ad-create','ad-edit','ad-duplicate','ad-changes','ad-bulk-active','ad-bulk-pause'].includes(name)){
   if(!canManageAds()||!campaignManager)throw new Error('A operação permite apenas visualização.');
   const view=campaignView('meta'),scope=adManagerScope(view);
   if(name==='ad-create'){
    const selected=selectedAds(view);
    if(selected.length===1){
     const row=selected[0];
     scope.accountId=row.account_id;
     scope.parentId=row.level==='ad'?row.parent_id:row.entity_id;
    }
    const available=campaignConnections.filter(item=>item.provider==='meta'&&item.mode!=='simulated');
    if(!scope.availableAccounts.length){scope.availableAccounts=available;scope.accounts=available.filter(writableMeta);}
    return metaEditor.open(scope,adProviders,campaignConnections);
   }
   if(name==='ad-changes')return campaignManager.changes(scope);
   const selected=selectedAds(view),rows=selected.filter(row=>writableAdRow(row,view));
   if(name==='ad-edit')return selected.length===1&&rows.length===1?campaignManager.editForm(scope,rows[0]):undefined;
   if(!rows.length)return;
   if(name==='ad-duplicate')return campaignManager.duplicateForm(scope,rows);
   const target=name==='ad-bulk-active'?'ACTIVE':'PAUSED';
   return campaignManager.statusForm(scope,rows.filter(row=>row.status!==target),target);
  }
  if(name==='ad-columns'&&platform==='meta'&&campaignColumns?.desktop.matches){
   const view=campaignView(platform);
   if(!view.columnRegistry)return;
   return campaignColumns.editor(modal,$('tracking-dialog'),view.columnRegistry,campaignLayout(view),layout=>{
    view.layout=layout;
    campaignColumns.save(layout);
    void render();
   });
  }
  if(name==='dialog-close')return $('tracking-dialog').close();
  if(platform&&['ad-level','ad-sort','ad-drill','ad-root'].includes(name)){
   const view=campaignView(platform);
   if(name==='ad-sort'){
    view.direction=view.sort===el.dataset.sort&&view.direction==='desc'?'asc':'desc';
    view.sort=el.dataset.sort;
   }else if(name==='ad-drill'){
    view.account=el.dataset.account;
    view.parent=el.dataset.entity;
    view.level=el.dataset.level==='campaign'?'group':'ad';
    view.checked.clear();view.delivery='';setCampaignQuery('');
    if($('tracking-dialog').open)$('tracking-dialog').close();
   }else{
    const level=name==='ad-root'?'campaign':el.dataset.level;
    if(level===view.level&&name==='ad-level')return;
    const parent=view.nodes.find(row=>row.account_id===view.account&&row.entity_id===view.parent);
    if(level==='group'&&parent?.level==='group')view.parent=parent.parent_id||'';
    if(level==='campaign'){view.parent='';view.account='';}
    view.checked.clear();view.level=level;
   }
   return render();
  }
  if(name==='ad-status'){
   const w=state.workspace;
   try{
    await setAdRowStatus({provider:el.dataset.provider,account_id:el.dataset.account,entity_id:el.dataset.entity,revision:el.dataset.revision},el.dataset.status);
    metaReports.clear();
    toast(el.dataset.status==='ACTIVE'?'Veiculação ativada.':'Veiculação pausada.');
    if(el.closest('.mt-ad-detail')&&$('tracking-dialog').open&&state.tab==='ads'&&state.workspace===w){
     await adDetail(el.dataset.provider,el.dataset.account,el.dataset.entity);
    }
    return render();
   }catch(error){
    if(state.tab==='ads'&&state.workspace===w){
     await render();
     if(['meta_read_denied','meta_manage_denied','meta_platform_readonly','meta_confirmation_required','token_revoked'].includes(error.code))return connections.hub(error.message,true);
    }
    throw error;
   }
  }
  if(name==='sites')return sitesForm();
  if(name==='cost-form')return costForm();
  if(name==='token'){const r=await api('/integration/token',{id:el.dataset.id});modal('Credencial privada da API','<p>'+esc(r.notice)+'</p><textarea readonly aria-label="Token privado da API">'+esc(r.token)+'</textarea><p class="small">Endpoint: POST '+esc(pilot?cfg.supabaseUrl+'/functions/v1/tracking-webhook?provider=custom':location.origin+cfg.apiBase+'/orders')+' · Authorization: Bearer TOKEN</p>');return;}
  if(name==='sync'||name==='revoke'){await api('/integration/sync',{id:el.dataset.id,fail:name==='revoke'});toast('Integração atualizada.');return render();}
  if(name==='checkout-sync'){
   const scope=state.workspace,initiatingUser=user,detailOpen=!!el.closest('.mt-checkout-detail');
   const result=await api('/integration/sync',{id:el.dataset.id});
   if(user!==initiatingUser||state.workspace!==scope||state.tab!=='integrations')return;
   if(result?.status==='orders_access_required')throw Error('Autorize a leitura da loja Cartpanda em Produtos para sincronizar os pedidos.');
   if(result?.status==='rate_limit'){toast('A Cartpanda limitou as consultas por alguns instantes. A sincronização será retomada automaticamente.');return;}
   toast('Sincronização solicitada. A Magemind vai buscar pedidos na Cartpanda.');
   await render();
   if(detailOpen&&$('tracking-dialog').open&&$('dialog-content').querySelector('.mt-checkout-hub[data-provider="cartpanda"]')&&state.workspace===scope&&state.tab==='integrations')await connections.checkoutHub('cartpanda');
   if(result?.status==='queued')void watchCheckoutSync(el.dataset.id,scope,initiatingUser).catch(()=>{});
   return;
  }
  if(name==='disconnect'){await api('/integration/disconnect',{id:el.dataset.id});toast('Credencial revogada; histórico preservado.');if(el.closest('.mt-checkout-detail'))$('tracking-dialog').close();return render();}
  if(name==='retry'){await api('/retry',{id:el.dataset.id});toast('Reenvio auditado colocado na fila.');return render();}
  if(name==='export'){
   if(state.tab!=='orders'||!setup?.checkout_ready)return;
   if(window.MagemindTrackingBackend){
    const data=await api('/export',null,orderQuery());
    const cell=v=>'"'+String(/^[\s]*[=+@-]/.test(String(v??''))?"'"+v:v??'').replaceAll('"','""')+'"';
    const csv=[['pedido','status','comprador','email','moeda','valor_unidades_menores','origem','checkout','integracao'],...data.rows.map(x=>[x.external_id,x.status,x.buyer_name,x.buyer_email,x.currency,x.gross_minor,x.channel,brand.name(x.provider),x.integration_name])].map(row=>row.map(cell).join(',')).join('\r\n');
    const url=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download='pedidos-pagina-'+state.page+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);return;
   }
   const u=new URL(cfg.apiBase+'/export',location.origin);for(const [k,v] of Object.entries(state))if(v!==null&&k!=='tab')u.searchParams.set(k,v);location.assign(u);return;
  }
 }
 document.addEventListener('click',async e=>{
  if(!e.target.closest('.mt-root,.mobile-tracking-action'))return;
  const tab=e.target.closest('[data-tab]');if(tab){state.tab=tab.dataset.tab;state.page=1;return render();}
  const direct=e.target.closest('[data-action]');
  const target=direct||(!e.target.closest('button,input,a,label,select,[data-column-resize]')?
   e.target.closest('[data-campaign-row]')?.querySelector('.mt-ad-name [data-action]'):null);
  if(!target)return;
  if(!await ready())return;
  target.disabled=true;try{await action(target.dataset.action,target);}catch(err){toast(err.message,'err');}finally{if(target.isConnected)target.disabled=false;}
 });
 document.addEventListener('submit',async e=>{
  const form=e.target.closest('.mt-root [data-form]');if(!form)return;e.preventDefault();const btn=form.querySelector('button[type=submit],button.primary');btn.disabled=true;
  try{
   const data=Object.fromEntries(new FormData(form)),type=form.dataset.form;
   if(['meta-edit','meta-duplicate','meta-bulk-status'].includes(type))return await campaignManager.submit(form,type);
   if(type.startsWith('catalog-')){
    await catalog.submit(type,form,data,catalogContext());
    return;
   }
   if(await connections.submit(type,form))return;
   if(type==='connect-real'){
    const r=await window.MagemindTrackingBackend.edge({action:'connect_real',workspace:state.workspace,...data});form.reset();$('tracking-dialog').close();await render();
    if(r.webhook)modal('Kiwify conectada','<p>O histórico será sincronizado automaticamente. Para receber novos pedidos assim que ocorrerem, cadastre este endereço em Apps → Webhooks da Kiwify, nos eventos de pedido, aprovação, cancelamento e devolução.</p><textarea readonly aria-label="Endereço do webhook">'+esc(r.webhook)+'</textarea><p class="small">Este endereço é privado e pertence apenas à sua operação.</p>');else toast('Conta verificada. Sincronização automática iniciada.');return;
   }
   if(type==='products')await api('/integration/products',{id:$('products-integration').value,ids:data.ids.split(',').map(x=>x.trim()).filter(Boolean)});
   if(type==='purchase-actions')await window.MagemindTrackingBackend.edge({workspace:state.workspace,integration:data.integration,action:'select_purchase_actions',ids:new FormData(form).getAll('ids')});
   if(type==='site'){await api('/sites',data);await sitesForm();return;}
   if(type==='cost'){
    const category=$('cost-category').value,calculation=$('cost-calculation').value,currency=$('cost-currency').value,known=category==='product'&&/^\d+$/.test($('cost-product').value)?costProducts[Number($('cost-product').value)]:null;
    if(!category)throw new Error('Selecione o tipo de custo.');
    const scheduled=category==='fee'&&$('fee-mode')?.value!=='general';
    const payload={name:data.name,category,calculation:scheduled?'fee_schedule':calculation,currency,product_id:category==='product'?(known?.product_id||data.product_id||null):null,provider:(category==='product'?(known?.provider||form.dataset.provider):$('cost-provider').value)||null,amount_minor:scheduled||calculation==='percentage'?null:minorInput(data.amount,scale[currency]),rate_bps:!scheduled&&calculation==='percentage'?minorInput(data.rate,2):null};
    if(scheduled){
     payload.fee_schedule=fees.read(form,currency,minorInput);
     if(data.integration_id)payload.integration_id=data.integration_id;
    }
    if(category==='product'&&(known?.integration_id||data.integration_id))payload.integration_id=known?.integration_id||data.integration_id;
    if(payload.rate_bps>10000)throw new Error('O percentual deve estar entre 0 e 100%.');
    await api(data.id?'/costs/edit':'/costs',data.id?{id:data.id,...payload}:payload);
    if(costFlow){await finishCostFlow();toast('Taxa salva em Configurações → Custos.');return;}
   }
   if(type==='settings'){await api('/settings',{...data,attribution_days:Number(data.attribution_days),retention_days:Number(data.retention_days)});await loadWorkspaces();}
   if(type==='preferences'){const prefs={};for(const [k] of notificationPreferences)prefs[k]=form.elements[k].checked;await api('/preferences',prefs);}
   if(type==='checkout-credentials'){
    const secrets={hottok:data.hottok||undefined,access_token:data.access_token||undefined,account_id:data.account_id||undefined,recipientSource:$('recipient-source').value};
    const r=await window.MagemindTrackingBackend.edge({workspace:state.workspace,integration:data.integration,action:'checkout_credentials',secrets});
    modal('Webhook do checkout', '<p>Cadastre este endereço na sua integração. Na Kiwify a chave de ingresso identifica o endpoint; a aprovação continua dependendo da API de vendas.</p><textarea readonly>'+esc(r.webhook)+'</textarea><p class="small">A URL Kiwify é privada; não a compartilhe nem a inclua no script público.</p>');return;
   }
   $('tracking-dialog').close();toast('Alteração salva.');await render();
  }catch(err){
   const status=form.querySelector('.mt-form-error');
   if(status){status.hidden=false;status.textContent=err.message;status.scrollIntoView({block:'nearest'});}
   else toast(err.message,'err');
  }finally{if(btn.isConnected)btn.disabled=false;}
 });

 async function pollNotifications(){
  if(observer()||notificationPollRunning)return;
  notificationPollRunning=true;try{
  if(!await ready())return;
  const uid=user.user_id,notifications=await api('/notifications');if(DB.me?.id!==uid)return;
  const items=notifications.filter(n=>!window.MagemindIntegrationHealth.isCartpandaOrderReviewNotification(n));
  const scope=uid+':'+state.workspace,warmed=notificationScope===scope;
  if(!warmed){notificationScope=scope;notificationIds.clear();}
  const fresh=items.filter(n=>!notificationIds.has(n.id));if(warmed&&fresh.length)markPending();for(const n of items)notificationIds.add(n.id);
  const read=new Set(JSON.parse(localStorage.getItem('mm_tracking_read_'+uid)||'[]'));
  DB.notifications=DB.notifications.filter(n=>!n.trackingWorkspaceId);
  for(const n of items){DB.notifications.push({id:'tracking-'+n.id,to:uid,trackingCategory:n.category,icon:n.category==='pending'?'◷':['refund','chargeback'].includes(n.category)?'↩':['refused','cancelled','failure'].includes(n.category)?'!':'↗',iconBg:n.category==='pending'?'var(--amberbg)':['refused','cancelled','chargeback','failure'].includes(n.category)?'var(--rosebg)':'var(--emeraldbg)',title:notificationTitle(n),body:notificationBody(n),date:'',time:n.created_at||n.delivered_at||n.next_attempt_at?dt(n.created_at||n.delivered_at||n.next_attempt_at):'',read:read.has('tracking-'+n.id),createdAt:n.created_at||n.delivered_at||n.next_attempt_at,trackingOrderId:n.order_id,trackingWorkspaceId:state.workspace});}
  updateNotifBadge();if(window.isNotifPanelOpen())renderNotifPanel();
  if(warmed&&fresh.length)toast(fresh.length===1?[notificationTitle(fresh[0]),notificationBody(fresh[0])].filter(Boolean).join(' · '):fresh.length+' novas atualizações de pedidos');
  const status=await api('/onboarding');if(DB.me?.id!==uid)return;const changed=JSON.stringify(status)!==JSON.stringify(setup);setup=status;
  if(changed&&state.tab==='overview')markPending();else maybeCelebrate();
  }finally{notificationPollRunning=false;}
 }
 window.MagemindTrackingNative={route,open:()=>goTo('dashboard'),clear,renderDemandStatus(){const rows=[['Não iniciado','Pendentes','var(--text3)'],['Em andamento','Em produção','var(--amber)'],['Concluído','Concluídas','var(--emerald)']];const total=DB.demands.length;$('demand-status-bars').innerHTML=rows.map(([key,label,color])=>{const n=DB.demands.filter(d=>d.status===key).length;return '<div class="list-row" style="margin-bottom:12px;font-size:11px"><span>'+label+'</span><strong style="float:right;color:'+color+'">'+n+'</strong><div style="height:4px;background:var(--bg3);border-radius:4px;margin-top:6px"><div style="width:'+(total?n/total*100:0)+'%;height:4px;border-radius:4px;background:'+color+'"></div></div></div>';}).join('');}};
 window.MagemindTracking={open:()=>goTo('dashboard')};
 window.MagemindTrackingNative.refresh=async()=>{await pollNotifications();if(state.tab!=='settings')await refreshData({propagate:true});};
 const previousMyNotifs=window.myNotifs;
 window.myNotifs=()=>{const rows=previousMyNotifs();return window.trackingEnabled()?rows.slice().sort((a,b)=>new Date(b.createdAt||0)-new Date(a.createdAt||0)):rows;};
 const previousClickNotif=window.clickNotif;
 window.clickNotif=async(id,demandId)=>{const n=DB.notifications.find(x=>x.id===id);if(!n?.trackingWorkspaceId)return previousClickNotif(id,demandId);const key='mm_tracking_read_'+DB.me.id,read=new Set(JSON.parse(localStorage.getItem(key)||'[]'));read.add(id);localStorage.setItem(key,JSON.stringify([...read]));n.read=true;updateNotifBadge();closeNotifPanel();state.workspace=n.trackingWorkspaceId;goTo(n.trackingOrderId?'orders':'integrations');await render();if(n.trackingOrderId)await detail(n.trackingOrderId,n.trackingWorkspaceId);};
 const oldMarkAll=window.markAllRead;
 window.markAllRead=async()=>{if(!window.trackingEnabled())return oldMarkAll();const read=new Set(JSON.parse(localStorage.getItem('mm_tracking_read_'+DB.me.id)||'[]'));DB.notifications.filter(n=>n.trackingWorkspaceId).forEach(n=>{read.add(n.id);n.read=true;});localStorage.setItem('mm_tracking_read_'+DB.me.id,JSON.stringify([...read]));await oldMarkAll();updateNotifBadge();renderNotifPanel();};
 $('tracking-refresh').addEventListener('click',refreshData);
 function applyFilters(){
  clearTimeout(filterTimer);filterTimer=0;
  for(const name of ['status','channel','payment']){
   const field=$('filter-'+name);if(field)state[name]=field.value;
  }
  const checkout=$('filter-provider')?.value;
  if(checkout!==undefined){state.provider=checkout.startsWith('integration:')?'':checkout;state.integration=checkout.startsWith('integration:')?checkout.slice('integration:'.length):'';}
  state.search=$('tracking-search')?.value.trim()||'';state.page=1;
  return render();
 }
 function applyClientFilters(){applyFilters().catch(error=>toast(error.message,'err'));}
 function applyCampaignSearch(){
  clearTimeout(filterTimer);filterTimer=0;
  if(state.tab!=='ads'||campaignToolbar.hidden)return;
  const value=$('campaign-search').value.trim();
  if(state.search===value)return;
  state.search=value;
  void render({campaignSearch:true});
 }
 document.addEventListener('submit',event=>{
  if(!event.target.matches('.mt-campaign-search'))return;
  event.preventDefault();applyCampaignSearch();
 });
 document.addEventListener('keydown',event=>{
  if(event.target.id!=='tracking-search'||event.key!=='Enter'||event.isComposing)return;
  event.preventDefault();applyClientFilters();
 });
 document.addEventListener('input',event=>{
  if(event.target.id==='campaign-search'&&!event.isComposing){
   clearTimeout(filterTimer);
   filterTimer=setTimeout(applyCampaignSearch,220);
   return;
  }
  if(event.target.id!=='tracking-search'||!event.target.closest('.mt-compact-filters,.mt-catalog-toolbar')||event.isComposing)return;
  clearTimeout(filterTimer);
  filterTimer=setTimeout(applyClientFilters,260);
 });
 $('campaign-search').addEventListener('compositionstart',()=>{clearTimeout(filterTimer);filterTimer=0;});
 for(const event of ['search','compositionend'])$('campaign-search').addEventListener(event,applyCampaignSearch);
 $('tracking-currency').addEventListener('change',()=>{state.currency=$('tracking-currency').value;state.page=1;render();});
 const periodPopover=bindAnchoredPopover($('tracking-period-popover'),$('tracking-period-toggle'));
 function closePeriod(){periodPopover.close();}
 function periodOptions(selected=state.preset){$('tracking-period-options').innerHTML=periods.presets.map(p=>'<button type="button" class="mt-period-option" data-period="'+p.id+'" aria-pressed="'+(p.id===selected)+'"><span>'+p.label+(p.hint?'<small>'+p.hint+'</small>':'')+'</span><span class="mt-period-check" aria-hidden="true">✓</span></button>').join('');}
 function showPeriod(){
  const p=$('tracking-period-popover');if(periodPopover.isOpen())return periodPopover.close(true);
  periodOptions();$('tracking-custom-period').hidden=true;$('tracking-period-error').hidden=true;periodPopover.open();
  p.querySelector('[aria-pressed=true]')?.focus({preventScroll:true});
 }
 $('tracking-period-toggle').addEventListener('click',showPeriod);
 $('tracking-period-options').addEventListener('click',async e=>{
  const target=e.target.closest('[data-period]');if(!target)return;
  if(target.dataset.period==='custom'){periodOptions('custom');$('tracking-from').value=state.from;$('tracking-to').value=state.to;$('tracking-custom-period').hidden=false;$('tracking-period-error').hidden=true;periodPopover.position();$('tracking-from').focus();return;}
  state.preset=target.dataset.period;state.page=1;closePeriod();syncInputs();persist();await render();$('tracking-period-toggle').focus({preventScroll:true});
 });
 $('tracking-custom-period').addEventListener('submit',async e=>{
  e.preventDefault();const from=$('tracking-from').value,to=$('tracking-to').value;
  if(!periods.validRange(from,to)){$('tracking-period-error').textContent='A data final deve ser igual ou posterior à data inicial.';$('tracking-period-error').hidden=false;periodPopover.position();$('tracking-period-error').scrollIntoView({block:'nearest'});return;}
  Object.assign(state,{from,to,preset:'custom',page:1});closePeriod();syncInputs();persist();await render();$('tracking-period-toggle').focus({preventScroll:true});
 });
 $('tracking-period-cancel').addEventListener('click',()=>periodPopover.close(true));
 $('tracking-period-options').addEventListener('keydown',e=>{
  const buttons=[...e.currentTarget.querySelectorAll('button')],i=buttons.indexOf(document.activeElement);if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;
  e.preventDefault();buttons[e.key==='Home'?0:e.key==='End'?buttons.length-1:(i+(e.key==='ArrowDown'?1:buttons.length-1))%buttons.length].focus();
 });
 $('close-dialog').addEventListener('click',()=>finishCostFlow());
 $('tracking-dialog').addEventListener('cancel',event=>{
  if($('close-dialog').disabled){event.preventDefault();return;}
  if(!costFlow?.finish)return;
  event.preventDefault();
  finishCostFlow();
 });
 $('tracking-dialog').addEventListener('close',()=>{
  if(!$('tracking-dialog').open){adDetailRequest++;$('dialog-content').replaceChildren();costFlow=null;}
 });
 document.addEventListener('change',event=>{
  const checkbox=event.target;
  if(checkbox.matches('[data-ad-selection],[data-ad-selection-all]')&&state.tab==='ads'){
   const section=checkbox.closest('[data-platform]'),view=campaignView(section.dataset.platform);
   if(checkbox.matches('[data-ad-selection-all]')){
    for(const row of view.visible){
     if(checkbox.checked)view.checked.add(adKey(row));
     else view.checked.delete(adKey(row));
    }
   }else if(checkbox.checked)view.checked.add(checkbox.dataset.adSelection);
   else view.checked.delete(checkbox.dataset.adSelection);
   syncAdSelection(section);
   return;
  }
  if(event.target.id==='orders-sort'&&state.tab==='orders'&&!observer()){
   state.orderSort=event.target.value==='oldest'?'oldest':'newest';state.page=1;persist();void render();return;
  }
  if(event.target.matches('.mt-compact-filters select[id^="filter-"]')){applyClientFilters();return;}
  const filter=event.target;
  if(state.tab!=='ads'||!filter.matches('.mt-ad-controls select'))return;
  const view=campaignView(filter.closest('[data-platform]').dataset.platform);
  if(filter.multiple){
   view.accountIds=[...filter.selectedOptions].map(option=>option.value).filter(Boolean);
   if(view.accountIds.length&&!view.accountIds.includes(view.account)){view.parent='';view.account='';}
  }else if(filter.closest('.mt-ad-delivery'))view.delivery=filter.value;
  else [view.sort,view.direction]=filter.value.split(':');
  void render();
 });
 document.addEventListener('magemind:session-ready',async()=>{
  if(!window.trackingEnabled())return;
  const url=new URL(location.href),callback=url.searchParams;
  const grant=callback.get('tracking_oauth'),failed=callback.get('tracking_oauth_error'),w=callback.get('tracking_workspace');
  if(grant||failed){
   for(const key of ['tracking_oauth','tracking_oauth_error','tracking_workspace'])callback.delete(key);
   history.replaceState(null,'',url.pathname+url.search+url.hash);
   const returnPage=connections.returnPage();
   try{
    if(await ready()&&!observer()){
     if(grant&&workspaces.some(row=>row.id===w))state.workspace=w;
     goTo(returnPage);
     try{
      if(grant&&w===state.workspace)await connections.accounts(grant,{fromOAuth:true});
      else{
       const messages={
        token_revoked:'A Meta devolveu uma autorização inválida. Renove o acesso com o perfil responsável pela conta de anúncios.',
        meta_confirmation_required:'Abra sua conta na Meta e conclua a verificação de segurança. Depois, renove o acesso em Conexões.',
        meta_read_denied:'Confira o acesso do seu perfil à conta de anúncios na Meta e tente conectar novamente.',
        rate_limit:'A Meta limitou as consultas temporariamente. Aguarde alguns minutos e tente renovar o acesso.'
       };
       await connections.hub(messages[failed]||'A autorização da Meta não foi concluída. Tente novamente em Conexões.',true);
      }
     }catch(error){await connections.hub(error.message,true);}
    }
   }catch(error){toast(error.message,'err');}
  }else route('dashboard');
  pollNotifications().catch(()=>{});
  if(callback.get('order')){
   await ready();
   if(callback.get('workspace')&&workspaces.some(row=>row.id===callback.get('workspace')))state.workspace=callback.get('workspace');
   goTo('orders');
   await render();
   detail(callback.get('order'),callback.get('workspace')||state.workspace).catch(error=>toast(error.message,'err'));
  }
 });
 document.addEventListener('magemind:tracking-signed-out',clear);
 navigator.serviceWorker?.addEventListener('message',async e=>{if(e.data?.type!=='OPEN_TRACKING_ORDER'||!await ready())return;await loadWorkspaces();if(!workspaces.some(w=>w.id===e.data.workspaceId))return;state.workspace=e.data.workspaceId;goTo(e.data.orderId?'orders':'integrations');await render();if(e.data.orderId)detail(e.data.orderId,e.data.workspaceId).catch(err=>toast(err.message));});
 setInterval(()=>{if(DB.me)pollNotifications().catch(()=>{});},5000);
 setInterval(()=>{if(DB.me&&window.trackingEnabled()&&['overview','ads','orders'].includes(state.tab)&&document.querySelector('.page.active')?.id==='pg-'+routes[state.tab])syncStatus(requestVersion).catch(()=>{});},30000);
 document.addEventListener('visibilitychange',()=>{if(!document.hidden&&DB.me&&window.trackingEnabled()&&['overview','ads','orders'].includes(state.tab))syncStatus(requestVersion).catch(()=>{});});
 if(DB.me)route(document.querySelector('.page.active')?.id?.slice(3)||'dashboard');
})();
