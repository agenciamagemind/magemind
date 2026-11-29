(() => {
 'use strict';
 const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const nouns={campaign:'campanha',group:'conjunto',ad:'anúncio'};
 const plurals={campaign:'campanhas',group:'conjuntos',ad:'anúncios'};
 const objectives={OUTCOME_SALES:'Vendas',OUTCOME_TRAFFIC:'Tráfego',OUTCOME_LEADS:'Cadastros',OUTCOME_ENGAGEMENT:'Engajamento',
  OUTCOME_AWARENESS:'Reconhecimento',OUTCOME_APP_PROMOTION:'Promoção de aplicativo'};
 const optimizations={OFFSITE_CONVERSIONS:'Conversões no site',VALUE:'Valor das compras',LANDING_PAGE_VIEWS:'Visualizações da página',
  LINK_CLICKS:'Cliques no link',POST_ENGAGEMENT:'Engajamento com a publicação',REACH:'Alcance',IMPRESSIONS:'Impressões'};
 const categories={CREDIT:'Crédito',EMPLOYMENT:'Emprego',HOUSING:'Moradia',ISSUES_ELECTIONS_POLITICS:'Temas sociais, eleições ou política',
  FINANCIAL_PRODUCTS_SERVICES:'Produtos e serviços financeiros'};
 const currencyScale={BRL:2,USD:2,EUR:2,JPY:0,KWD:3};
 const icon=(path,size=17)=>'<svg width="'+size+'" height="'+size+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+path+'</svg>';
 const icons={
  plus:icon('<path d="M12 5v14M5 12h14"/>'), copy:icon('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>'),
  pause:icon('<path d="M9 5v14M15 5v14"/>'),play:icon('<path d="m8 5 12 7-12 7V5Z"/>'),activity:icon('<path d="M3 12h4l3-7 4 14 3-7h4"/>'),
  image:icon('<rect x="3" y="3" width="18" height="18" rx="3"/><path d="m3 16 5-5 4 4 3-3 6 6"/><circle cx="15.5" cy="8.5" r="1.4"/>',26)
 };
 const select=(name,label,choices,optional='')=>'<label>'+esc(label)+'<select name="'+name+'">'+
  (optional?'<option value="">'+esc(optional)+'</option>':'')+
  choices.map(([value,text])=>'<option value="'+esc(value)+'">'+esc(text)+'</option>').join('')+'</select></label>';
 const field=(name,label,attrs='')=>'<label>'+esc(label)+'<input name="'+name+'" '+attrs+'></label>';
 const cancel='<button type="button" class="quiet" data-action="dialog-close">Cancelar</button>';
 const foot=(label)=>'<p class="mt-form-error wide" role="alert" hidden></p><div class="mt-manager-footer wide">'+cancel+'<button type="submit" class="primary">'+esc(label)+'</button></div>';
 const moneyValue=(raw,scale)=>{
  const text=String(raw??'').trim();
  if(!text)return null;
  if(!new RegExp(scale?'^\\d+(?:[.,]\\d{1,'+scale+'})?$':'^\\d+$').test(text))throw new Error('Confira o orçamento. Use um valor sem separador de milhar.');
  const amount=Math.round(Number(text.replace(',','.'))*10**scale);
  if(!Number.isSafeInteger(amount)||amount<=0)throw new Error('Informe um orçamento maior que zero.');
  return amount;
 };
 const shown=(form,name)=>form.elements[name]?.value||'';
 const setting=(form,name,visible)=>{
  const block=form.querySelector('[data-meta-field="'+name+'"]');
  block.hidden=!visible;
  for(const el of block.querySelectorAll('input,select,textarea'))el.disabled=!visible;
 };
 const listOptions=(rows,level,account)=>rows.filter(row=>row.level===level&&row.account_id===account&&!['ARCHIVED','DELETED'].includes(row.provider_status));
 let context, dialogContext;
 const dialog=()=>document.getElementById('tracking-dialog');
 const current=form=>dialog().open&&form.isConnected;
 const driver=()=>window.MagemindTrackingBackend;
 const call=(scope,action,data={})=>driver().edge({workspace:scope.workspace,action,...data});
 const accountChoice=(accounts,id)=>accounts.find(item=>item.account_id===id);
 const changeButton=(key,label,id,primary=false)=>'<button class="'+(primary?'primary':'quiet')+'" type="button" data-action="'+key+'" '+(id?'data-level="'+id+'"':'')+'>'+label+'</button>';

 function createForm(scope){
  const {level,accounts}=scope;
  if(!accounts.length)throw new Error('Conecte uma conta Meta com permissão para gerenciar anúncios.');
  const singular=nouns[level];
  const common=select('account','Conta de anúncios',accounts.map(account=>[account.account_id,account.name||account.account_id]))+
   field('name','Nome '+({campaign:'da campanha',group:'do conjunto',ad:'do anúncio'}[level]),'required maxlength="160" autocomplete="off"');
  const runway='<p class="mt-manager-note wide">A veiculação começa pausada. Ative '+(level==='campaign'?'a campanha':'o '+singular)+' quando estiver '+(level==='campaign'?'pronta':'pronto')+'.</p>';
  let fields;
  if(level==='campaign'){
   fields=select('objective','Objetivo',Object.entries(objectives))+select('special','Categoria especial',Object.entries(categories),'Sem categoria especial')+
    '<div class="mt-manager-inline wide" data-meta-field="special" hidden>'+field('special_countries','Países da categoria','placeholder="BR, US" maxlength="140"')+'</div>'+
    select('budget_location','Onde definir o orçamento',[['set','Nos conjuntos'],['campaign','Na campanha']])+
    '<div class="mt-manager-inline" data-meta-field="budget" hidden>'+field('budget','Orçamento diário','inputmode="decimal"')+'</div>';
  }else if(level==='group'){
   fields=select('parent','Campanha',[],'Selecione uma campanha')+field('countries','Países do público','required value="BR" maxlength="140" placeholder="BR, US"')+
    select('optimization','Otimização',Object.entries(optimizations),'Usar o objetivo da campanha')+
    '<div class="mt-manager-inline" data-meta-field="pixel">'+field('pixel_id','Pixel de conversão','inputmode="numeric" autocomplete="off" list="mt-meta-pixels" placeholder="Nome cadastrado ou ID"')+'<datalist id="mt-meta-pixels"></datalist></div>'+
    select('budget_type','Tipo de orçamento',[['daily','Diário'],['lifetime','Total']])+field('budget','Orçamento do conjunto','inputmode="decimal" placeholder="Se o orçamento ficar no conjunto"')+
    field('start','Início (opcional)','type="datetime-local"')+field('end','Término (opcional)','type="datetime-local"');
  }else{
   fields=select('parent','Conjunto de anúncios',[],'Selecione um conjunto')+
    select('creative_mode','Criativo',[['existing','Reutilizar criativo'],['post','Usar publicação existente'],['image','Criar anúncio de imagem']])+
    '<div class="mt-manager-inline wide" data-meta-field="existing">'+field('creative_id','Criativo da conta','inputmode="numeric" autocomplete="off" list="mt-meta-creatives" placeholder="Escolha na lista ou informe o ID"')+
    '<datalist id="mt-meta-creatives"></datalist></div>'+
    '<div class="mt-manager-inline wide" data-meta-field="post" hidden>'+field('post_id','ID da publicação','placeholder="ID da Página_ID da publicação" autocomplete="off"')+'</div>'+
    '<div class="mt-manager-inline wide" data-meta-field="image" hidden><div class="mt-manager-form-grid">'+field('page_id','ID da Página do Facebook','inputmode="numeric" autocomplete="off"')+
    field('image_hash','Imagem da conta','list="mt-meta-images" autocomplete="off" placeholder="Escolha na biblioteca ou informe o hash"')+'<datalist id="mt-meta-images"></datalist>'+
    field('destination','Link de destino','type="url" placeholder="https://"')+field('headline','Título','maxlength="160"')+
    '<label>Texto principal<textarea name="message" maxlength="5000" rows="2"></textarea></label>'+
    select('cta','Chamada para ação',[['SHOP_NOW','Comprar agora'],['LEARN_MORE','Saiba mais'],['SIGN_UP','Cadastre-se'],['CONTACT_US','Fale conosco'],['GET_OFFER','Obter oferta'],['APPLY_NOW','Inscrever-se']])+'</div></div>';
  }
  const description={campaign:'Escolha o objetivo e onde definir o orçamento. Depois você poderá montar os conjuntos e anúncios.',
   group:'Defina público, otimização, orçamento e calendário do conjunto.',ad:'Use um criativo da conta, uma publicação ou monte um anúncio com uma imagem da biblioteca.'};
  context.modal('Criar '+singular,'<form class="mt-manager-dialog mt-manager-form-grid" data-form="meta-creation" autocomplete="off">'+
   '<p class="mt-manager-intro wide">'+esc(description[level])+'</p>'+common+fields+
   '<p class="mt-manager-library wide" role="status" hidden></p>'+runway+foot('Criar '+singular)+'</form>');
  const form=dialog().querySelector('[data-form="meta-creation"]');
  dialogContext={form,scope,level,requestId:null,fingerprint:null};
  form.elements.account.value=accountChoice(accounts,scope.accountId)?.account_id||accounts[0].account_id;
  const update=async(resetParent=false)=>{
   const account=accountChoice(accounts,shown(form,'account'));
   if(form.elements.budget)form.elements.budget.closest('label').firstChild.textContent=
    (level==='campaign'?'Orçamento diário':'Orçamento do conjunto')+' ('+(account.currency||'BRL')+')';
   if(level==='campaign'){
    setting(form,'special',Boolean(shown(form,'special')));
    setting(form,'budget',shown(form,'budget_location')==='campaign');
    return;
   }
   if(!resetParent)return;
   const parent=form.elements.parent,previous=parent.value||scope.parentId;
   parent.replaceChildren(new Option('Selecione '+(level==='group'?'uma campanha':'um conjunto'),''));
   for(const row of listOptions(scope.nodes,level==='group'?'campaign':'group',account.account_id))parent.add(new Option(row.name,row.entity_id));
   parent.value=[...parent.options].some(option=>option.value===previous)?previous:'';
   parent.required=true;
   const report=form.querySelector('.mt-manager-library'),source=account.account_id;
   for(const list of form.querySelectorAll('datalist'))list.replaceChildren();
   report.hidden=false;report.textContent='Consultando a biblioteca da conta…';
   try{
    const library=await call(scope,'meta_create_options',{integration:account.id,level});
    if(!current(form)||shown(form,'account')!==source)return;
    for(const [id,items] of [['pixels',library.pixels],['creatives',library.creatives],['images',library.images]]){
     const list=form.querySelector('#mt-meta-'+id);
     if(list)list.replaceChildren(...(items||[]).map(item=>new Option(item.name,item.hash||item.id)));
    }
    report.hidden=true;
   }catch(error){if(current(form)&&shown(form,'account')===source)report.textContent='Biblioteca indisponível. Você pode informar um ID da conta.';}
  };
  const tune=()=>{
   if(level==='ad')for(const type of ['existing','post','image'])setting(form,type,shown(form,'creative_mode')===type);
   if(level==='group')form.elements.end.required=shown(form,'budget_type')==='lifetime';
  };
  form.addEventListener('change',event=>{tune();void update(event.target.name==='account');});
  tune();void update(true);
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
  const fingerprint=JSON.stringify(payload),previous=draft.operationKeys?.get(key)||draft;
  const next=previous.fingerprint===fingerprint&&previous.requestId?previous.requestId:crypto.randomUUID();
  if(draft.operationKeys)draft.operationKeys.set(key,{fingerprint,requestId:next});
  else Object.assign(draft,{fingerprint,requestId:next});
  return next;
 }
 function creationPayload(form,draft){
  const {scope,level}=draft,v=key=>shown(form,key),account=accountChoice(scope.accounts,v('account'));
  if(!account)throw new Error('Selecione uma conta de anúncios.');
  const scale=currencyScale[account.currency]??2;
  const base={integration:account.id,level,name:v('name').trim()};
  if(level==='campaign')return {...base,objective:v('objective'),special_categories:v('special')?[v('special')]:[],
   special_countries:v('special_countries'),budget_minor:v('budget_location')==='campaign'?moneyValue(v('budget'),scale):null};
  if(level==='group')return {...base,parent_id:v('parent'),countries:v('countries'),optimization:v('optimization'),pixel_id:v('pixel_id').trim(),
   budget_type:v('budget_type'),budget_minor:moneyValue(v('budget'),scale),start:v('start')?new Date(v('start')).toISOString():null,end:v('end')?new Date(v('end')).toISOString():null};
  return {...base,parent_id:v('parent'),creative_type:v('creative_mode'),creative_id:v('creative_id').trim(),post_id:v('post_id').trim(),
   page_id:v('page_id').trim(),image_hash:v('image_hash').trim(),destination:v('destination'),headline:v('headline'),message:v('message'),cta:v('cta')};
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
  if(type==='meta-creation'){
   const payload=creationPayload(form,draft);
   const result=await call(scope,'meta_create',{...payload,request_id:requestId(draft,payload)});
   if(!current(form)||!context.isCurrent(scope))return;
   if(result.state==='failed'){
    if(result.result?.creative_id){
     form.elements.creative_mode.value='existing';form.elements.creative_id.value=result.result.creative_id;
     form.elements.creative_mode.dispatchEvent(new Event('change',{bubbles:true}));
    }
    draft.requestId=null;
    throw new Error(result.message||'A Meta não aceitou esta configuração.');
   }
   if(result.state==='done'){
    dialog().close();
    await context.created(scope,result.result,payload.integration);
    return;
   }
   resultPanel('Confirmação da Meta',[{...result,row:{name:payload.name}}]);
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
 window.MagemindCampaignManager={configure(value){context=value;},createForm,duplicateForm,statusForm,changes,submit,
  creativeCard,performance,icons,nouns,plurals};
})();
