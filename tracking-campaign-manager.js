(() => {
 'use strict';
 const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const nouns={campaign:'campanha',group:'conjunto',ad:'anúncio'};
 const plurals={campaign:'campanhas',group:'conjuntos',ad:'anúncios'};
 const icon=(path,size=17)=>'<svg width="'+size+'" height="'+size+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+path+'</svg>';
 const icons={
  plus:icon('<path d="M12 5v14M5 12h14"/>'), copy:icon('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>'),
  edit:icon('<path d="m14 6 4 4m-13 9 1-4L16 5a2.8 2.8 0 0 1 4 4L10 19l-5 1z"/>'),
  pause:icon('<path d="M9 5v14M15 5v14"/>'),play:icon('<path d="m8 5 12 7-12 7V5Z"/>'),activity:icon('<path d="M3 12h4l3-7 4 14 3-7h4"/>'),
  image:icon('<rect x="3" y="3" width="18" height="18" rx="3"/><path d="m3 16 5-5 4 4 3-3 6 6"/><circle cx="15.5" cy="8.5" r="1.4"/>',26)
 };
 const select=(name,label,choices,optional='')=>'<label>'+esc(label)+'<select name="'+name+'">'+
  (optional?'<option value="">'+esc(optional)+'</option>':'')+
  choices.map(([value,text])=>'<option value="'+esc(value)+'">'+esc(text)+'</option>').join('')+'</select></label>';
 const field=(name,label,attrs='')=>'<label>'+esc(label)+'<input name="'+name+'" '+attrs+'></label>';
 const cancel='<button type="button" class="quiet" data-action="dialog-close">Cancelar</button>';
 const foot=(label)=>'<p class="mt-form-error wide" role="alert" hidden></p><div class="mt-manager-footer wide">'+cancel+'<button type="submit" class="primary">'+esc(label)+'</button></div>';
 const shown=(form,name)=>form.elements[name]?.value||'';
 const listOptions=(rows,level,account)=>rows.filter(row=>row.level===level&&row.account_id===account&&!['ARCHIVED','DELETED'].includes(row.provider_status));
 let context, dialogContext;
 const dialog=()=>document.getElementById('tracking-dialog');
 const current=form=>dialog().open&&form.isConnected;
 const driver=()=>window.MagemindTrackingBackend;
 const call=(scope,action,data={})=>driver().edge({workspace:scope.workspace,action,...data});
 const accountChoice=(accounts,id)=>accounts.find(item=>item.account_id===id);
 const changeButton=(key,label,id,primary=false)=>'<button class="'+(primary?'primary':'quiet')+'" type="button" data-action="'+key+'" '+(id?'data-level="'+id+'"':'')+'>'+label+'</button>';

 function localMinute(value){
  if(!value)return '';
  const date=new Date(value);
  return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16);
 }
 async function loadEditCreatives(draft,after=''){
  const {form,scope,params}=draft,select=form.elements.creative_id,more=form.querySelector('[data-edit-more]');
  const notice=form.querySelector('[data-edit-library]');
  more.disabled=true;
  notice.textContent='Consultando criativos da conta…';
  try{
   const result=await call(scope,'meta_asset_options',{integration:params.integration,kind:'creatives',after});
   if(!current(form)||!context.isCurrent(scope))return;
   for(const item of result.rows){
    if(![...select.options].some(option=>option.value===item.id)){
     select.add(new Option(item.label,item.id));
    }
   }
   notice.textContent=select.length>1?'':'A Meta não retornou outros criativos para esta conta.';
   select.disabled=select.length===1;
   more.hidden=!result.next;
   more.dataset.after=result.next||'';
  }catch(error){
   if(current(form))notice.textContent=error.message;
  }finally{
   if(more.isConnected)more.disabled=false;
  }
 }
 async function editForm(scope,row){
  const level=row.level,account=accountChoice(scope.accounts,row.account_id);
  if(!account)throw new Error('A conta de anúncios está indisponível para edição.');
  const title='Editar '+nouns[level];
  context.modal(title,'<div class="mt-manager-dialog" aria-busy="true"><p role="status">Carregando configuração da Meta…</p></div>');
  const loading=dialog().querySelector('.mt-manager-dialog');
  const params={integration:account.id,entity_id:row.entity_id,level};
  const settings=await call(scope,'meta_edit_options',params).catch(error=>{
   if(current(loading)&&context.isCurrent(scope)){loading.removeAttribute('aria-busy');loading.querySelector('p').textContent=error.message;}
   return null;
  });
  if(!settings||!current(loading)||!context.isCurrent(scope))return;
  const decimals=context.scale[account.currency]??2;
  const money=new Intl.NumberFormat('pt-BR',{minimumFractionDigits:decimals,maximumFractionDigits:decimals,useGrouping:false});
  const {budget_type,budget_minor,creative_name}=settings;
  context.modal(title,'<form class="mt-manager-dialog mt-manager-form-grid" data-form="meta-edit" autocomplete="off">'+
   '<div class="mt-manager-subject wide"><strong>'+esc(settings.name)+'</strong><span>'+esc(account.name||account.account_id)+'</span></div>'+
   '<div class="wide">'+field('name','Nome','value="'+esc(settings.name)+'" maxlength="160" required')+'</div>'+
   (budget_type?field('budget','Orçamento '+(budget_type==='daily'?'diário':'total')+' ('+(level==='campaign'?'CBO':'ABO')+' · '+account.currency+')','value="'+esc(money.format(budget_minor/10**decimals))+'" inputmode="decimal" required'):'')+
   (level==='group'?field('end','Término','type="datetime-local" value="'+esc(localMinute(settings.end))+'" '+(settings.end?'required':'')):'')+
   (level==='ad'?'<div class="mt-manager-edit-creative wide">'+select('creative_id','Criativo',[],creative_name?'Manter '+creative_name:'Manter criativo atual')+
    '<small data-edit-library role="status"></small><button type="button" class="quiet" data-edit-more hidden>Carregar mais criativos</button></div>':'')+
   foot('Salvar na Meta')+'</form>');
  const form=dialog().querySelector('[data-form="meta-edit"]');
  const draft={scope,form,params,settings,decimals,operationKeys:new Map()};
  dialogContext=draft;
  if(level==='ad'){
   form.elements.creative_id.disabled=true;
   const more=form.querySelector('[data-edit-more]');
   more.addEventListener('click',()=>loadEditCreatives(draft,more.dataset.after));
   void loadEditCreatives(draft);
  }
 }

 function duplicateForm(scope,rows){
  if(rows.length>20)throw new Error('Selecione até 20 itens por vez para duplicar.');
  const {level}=scope,noun=rows.length===1?nouns[level]:plurals[level];
  const sameAccount=rows.every(row=>row.account_id===rows[0].account_id),selectedAccount=rows[0].account_id;
  const parents=level!=='campaign'&&sameAccount?listOptions(scope.nodes,level==='group'?'campaign':'group',selectedAccount):[];
  context.modal('Duplicar '+noun,'<form class="mt-manager-dialog mt-manager-form-grid" data-form="meta-duplicate" autocomplete="off">'+
   '<div class="mt-manager-subject wide"><strong>'+esc(rows.length===1?rows[0].name:rows.length+' '+noun)+'</strong><span>As cópias serão criadas pausadas na conta original.</span></div>'+
   field('suffix','Sufixo das cópias','value="— Cópia" maxlength="60"')+
   (parents.length?select('parent',level==='group'?'Campanha de destino':'Conjunto de destino',parents.map(row=>[row.entity_id,row.name]),'Manter no destino original'):'')+
   (level!=='ad'?'<label class="mt-manager-check wide"><input type="checkbox" name="deep" checked><span>Incluir '+(level==='campaign'?'conjuntos e anúncios':'os anúncios do conjunto')+'</span></label>':'')+
   foot(rows.length===1?'Duplicar':'Duplicar '+rows.length+' itens')+'</form>');
  dialogContext={scope,rows,level,form:dialog().querySelector('[data-form="meta-duplicate"]'),operationKeys:new Map()};
 }

 function statusForm(scope,rows,target){
  const activate=target==='ACTIVE';
  context.modal(activate?'Ativar veiculação':'Pausar veiculação','<form class="mt-manager-dialog mt-manager-form-grid" data-form="meta-bulk-status">'+
   '<p class="mt-manager-intro wide">'+(activate?'A Meta pode começar a veicular e cobrar pelo orçamento configurado.':'A Meta vai interromper a veiculação destes itens.')+'</p>'+
   '<ul class="mt-manager-results wide">'+rows.slice(0,8).map(row=>'<li>'+esc(row.name)+'</li>').join('')+
   (rows.length>8?'<li>Mais '+(rows.length-8)+' itens</li>':'')+'</ul>'+foot((activate?'Ativar ':'Pausar ')+rows.length+(rows.length===1?' item':' itens'))+'</form>');
  dialogContext={scope,rows,target,form:dialog().querySelector('[data-form="meta-bulk-status"]')};
 }

 function requestId(draft,payload,key=''){
  const fingerprint=JSON.stringify(payload),previous=draft.operationKeys.get(key);
  const next=previous?.fingerprint===fingerprint&&previous.requestId?previous.requestId:crypto.randomUUID();
  draft.operationKeys.set(key,{fingerprint,requestId:next});
  return next;
 }
 async function batches(items,worker){
  const outcomes=[];
  for(let offset=0;offset<items.length;offset+=3){
   const settled=await Promise.allSettled(items.slice(offset,offset+3).map(worker));
   outcomes.push(...settled.map((outcome,index)=>({row:items[offset+index],
    ...(outcome.status==='fulfilled'?outcome.value:{state:'failed',message:outcome.reason?.message||'A Meta não confirmou a alteração.'})})));
  }
  return outcomes;
 }
 const resultLabel={done:'Concluído',pending:'Processando na Meta',running:'Processando',failed:'Confira os dados',uncertain:'Aguardando confirmação'};
 function resultPanel(title,outcomes){
  context.modal(title,'<div class="mt-manager-dialog"><ul class="mt-manager-results">'+outcomes.map(entry=>{
   const state=entry.state==='fresh'?'running':entry.state;
   return '<li><div><strong>'+esc(entry.row?.name||entry.result?.name||'Operação na Meta')+'</strong>'+
    (entry.message?'<small>'+esc(entry.message)+'</small>':'')+'</div><span data-result="'+esc(state)+'">'+esc(resultLabel[state]||'Em andamento')+'</span></li>';
  }).join('')+'</ul><div class="mt-manager-footer">'+
   (outcomes.some(item=>['pending','running'].includes(item.state))?changeButton('ad-changes','Atualizar andamento'):'')+
   changeButton('dialog-close','Fechar',null,true)+'</div></div>');
 }

 async function submit(form,type){
  const draft=dialogContext;
  if(draft?.form!==form||!context.isCurrent(draft.scope))throw new Error('A operação mudou. Reabra o formulário.');
  const {scope}=draft;
  if(type==='meta-edit'){
   const {params,settings,decimals}=draft,changes={};
   const name=shown(form,'name').trim();
   if(!name)throw new Error('Informe o nome do item.');
   if(name!==settings.name)changes.name=name;
   if(settings.budget_type){
    const budget=context.minorInput(shown(form,'budget').trim(),decimals);
    if(!budget)throw new Error('Informe um orçamento maior que zero.');
    if(budget!==settings.budget_minor)changes.budget_minor=budget;
   }
   const end=shown(form,'end'),creative=shown(form,'creative_id');
   if(end&&end!==localMinute(settings.end))changes.end=new Date(end).toISOString();
   if(creative&&creative!==settings.creative_id)changes.creative_id=creative;
   if(Object.keys(changes).length){
    const payload={...params,...changes,revision:settings.revision};
    const response=await call(scope,'meta_edit',{...payload,request_id:requestId(draft,payload)});
    if(response.state!=='done')throw new Error(response.message||'A Meta ainda não confirmou a edição. Confira o item antes de repetir.');
   }
   if(!current(form)||!context.isCurrent(scope))return;
   dialog().close();
   if(Object.keys(changes).length)await context.edited(scope);
   return;
  }
  let outcomes;
  if(type==='meta-duplicate'){
   outcomes=await batches(draft.rows,row=>{
    const account=accountChoice(scope.accounts,row.account_id);
    const text=shown(form,'suffix').trim(),suffix=text?' '+text:'';
    const payload={integration:account.id,entity_id:row.entity_id,level:draft.level,parent_id:shown(form,'parent'),deep:form.elements.deep?.checked===true,suffix};
    return call(scope,'meta_duplicate',{...payload,request_id:requestId(draft,payload,row.account_id+':'+row.entity_id)});
   });
  }else if(type==='meta-bulk-status'){
   outcomes=await batches(draft.rows,async row=>{
    await context.setStatus(row,draft.target);
    return {state:'done'};
   });
  }
  if(!current(form)||!context.isCurrent(scope)||!outcomes)return;
  await context.changed(scope,outcomes);
  if(current(form)&&context.isCurrent(scope))resultPanel(type==='meta-duplicate'?'Cópias solicitadas':'Resultado da veiculação',outcomes);
 }

 async function changes(scope){
  const response=await call(scope,'meta_recent_changes');
  if(!context.isCurrent(scope))return;
  const outcomes=response.rows||[];
  if(outcomes.length)resultPanel('Atividade de campanhas',outcomes);
  else context.modal('Atividade de campanhas','<div class="mt-manager-dialog"><p>Suas criações e cópias recentes aparecem aqui.</p><div class="mt-manager-footer">'+changeButton('dialog-close','Fechar')+'</div></div>');
 }

 const integer=value=>Number(value??0);
 function performance(row,peers,money){
  const spend=integer(row.spend_minor),purchases=integer(row.network_purchases),impressions=integer(row.impressions);
  const clicks=integer(row.link_clicks??row.clicks),cart=integer(row.add_to_cart);
  const relevant=peers.filter(peer=>peer.entity_id!==row.entity_id&&peer.account_id===row.account_id&&Number(peer.spend_minor)>0);
  const comparable=relevant.reduce((total,peer)=>({spend:total.spend+integer(peer.spend_minor),purchases:total.purchases+integer(peer.network_purchases)}),{spend:0,purchases:0});
  const reference=comparable.purchases>=5&&comparable.spend>0?comparable.spend/comparable.purchases:null;
  const cpa=purchases>0&&spend>0?spend/purchases:null;
  const cost=value=>money(Math.round(value),row.account_currency);
  if(!spend||impressions<300)return {tone:'neutral',title:'Ainda é cedo para avaliar',detail:'O anúncio precisa de mais veiculação no período para indicar uma tendência.'};
  if(reference&&purchases>=3&&cpa<=reference*.8)return {tone:'good',title:'O criativo está indo bem',
   detail:'Gerou '+purchases+' compras com CPA de '+cost(cpa)+'. A referência dos outros anúncios desta campanha é '+cost(reference)+'.'};
  if(reference&&purchases===0&&spend>=reference*2&&clicks>=20)return {tone:'attention',title:'Considere pausar e revisar',
   detail:'Gastou '+cost(spend)+' sem gerar compra. O gasto já passa de duas vezes o CPA de referência de '+cost(reference)+'. '+(cart>0?'Houve adições ao carrinho. Vale revisar o checkout.':'Revise o criativo e a página de destino.')};
  if(reference&&purchases>=3&&cpa>reference*1.35)return {tone:'attention',title:'CPA acima da referência',
   detail:'O CPA de '+cost(cpa)+' ficou acima de '+cost(reference)+' nos outros anúncios da campanha. Revise público, criativo e página de destino antes de aumentar o orçamento.'};
  if(purchases>=3)return {tone:'neutral',title:'Compras registradas',
   detail:'O criativo gerou '+purchases+' compras'+(cpa?' com CPA de '+cost(cpa):'')+'. '+(reference?'Acompanhe se o resultado se mantém no período.':'O volume de compras dos outros anúncios ainda é baixo para uma comparação.')};
  return {tone:'neutral',title:'Ainda é cedo para avaliar',
   detail:(purchases?'Já registrou '+purchases+(purchases===1?' compra.':' compras.'):'Até aqui, nenhuma compra foi atribuída.')+' O volume atual ainda é baixo para recomendar uma mudança.'};
 }

 function creativeCard(creative){
  if(!creative)return '';
  const details={Formato:creative.type,'Chamada para ação':creative.cta,'ID do criativo':creative.id,'ID da publicação':creative.post_id,
   'ID do vídeo':creative.video_id,Veiculação:creative.effective_status};
  return '<section class="mt-ad-detail-card mt-creative-card"><header><h3>Criativo</h3></header><div class="mt-creative-layout">'+
   '<div class="mt-creative-media">'+(creative.media?'<img src="'+esc(creative.media)+'" alt="Prévia do criativo" referrerpolicy="no-referrer">':icons.image+'<span>Prévia indisponível</span>')+'</div>'+
   '<div class="mt-creative-copy">'+(creative.title||creative.name?'<h4>'+esc(creative.title||creative.name)+'</h4>':'')+
   (creative.body?'<p>'+esc(creative.body)+'</p>':'')+
   (creative.url?'<a href="'+esc(creative.url)+'" target="_blank" rel="noopener noreferrer">Abrir página de destino ↗</a>':'')+'</div></div>'+
   '<dl class="mt-creative-data">'+Object.entries(details).filter(([,value])=>value).map(([label,value])=>'<div><dt>'+esc(label)+'</dt><dd>'+esc(value)+'</dd></div>').join('')+'</dl>'+
   (creative.tags?'<details><summary>Parâmetros de rastreamento</summary><p>'+esc(creative.tags)+'</p></details>':'')+
   (creative.variations?.length?'<details><summary>Variações de texto ('+creative.variations.length+')</summary>'+creative.variations.map(text=>'<p>'+esc(text)+'</p>').join('')+'</details>':'')+'</section>';
 }
 window.MagemindCampaignManager={configure(value){context=value;},editForm,duplicateForm,statusForm,changes,submit,
  creativeCard,performance,icons,nouns,plurals};
})();
