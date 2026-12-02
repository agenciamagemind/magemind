(() => {
 'use strict';
 const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const levels=['campaign','group','ad'];
 const title={campaign:'Campanha',group:'Conjunto de anúncios',ad:'Anúncio',review:'Revisão'};
 const objectiveList=[
  ['OUTCOME_AWARENESS','Reconhecimento','Alcance pessoas e aumente a lembrança da marca.', 'm3 11 14-5v12L3 14zm5 5 2 5'],
  ['OUTCOME_TRAFFIC','Tráfego','Leve pessoas para um site, app ou conversa.', 'm4 4 16 7-8 2-2 7z'],
  ['OUTCOME_ENGAGEMENT','Engajamento','Estimule interações, visualizações e conversas.', 'M4 5h16v11H9l-5 4z'],
  ['OUTCOME_LEADS','Cadastros','Receba contatos por formulário, site ou mensagens.', 'M4 5h16l-6 7v6l-4 2v-8z'],
  ['OUTCOME_APP_PROMOTION','Promoção do app','Incentive instalações do seu aplicativo.', 'M8 3h8a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm3 14h2'],
  ['OUTCOME_SALES','Vendas','Otimize compras ou valor de conversão.', 'M5 8h14l1 12H4zm4 2V6a3 3 0 0 1 6 0v4']
 ];
 const objectives=Object.fromEntries(objectiveList.map(([id,name])=>[id,name]));
 const destinations={WEBSITE:'Site',ON_AD:'Formulário instantâneo',ON_POST:'Na publicação',ON_VIDEO:'No vídeo',ON_PAGE:'Na Página',
  MESSENGER:'Messenger',WHATSAPP:'WhatsApp',INSTAGRAM_DIRECT:'Instagram Direct',APP:'Aplicativo'};
 const messaging=['MESSENGER','WHATSAPP','INSTAGRAM_DIRECT'];
 const conversionGoals={
  OFFSITE_CONVERSIONS:'Maximizar conversões',VALUE:'Maximizar o valor das compras',LANDING_PAGE_VIEWS:'Visualizações da página de destino',
  LINK_CLICKS:'Cliques no link',LEAD_GENERATION:'Cadastros pelo formulário',CONVERSATIONS:'Conversas iniciadas',
  POST_ENGAGEMENT:'Interações com a publicação',REACH:'Alcance',IMPRESSIONS:'Impressões',APP_INSTALLS:'Instalações do aplicativo',
  AD_RECALL_LIFT:'Lembrança do anúncio',THRUPLAY:'Reproduções ThruPlay',PAGE_LIKES:'Curtidas na Página'
 };
 const eventList=[['PURCHASE','Compra'],['LEAD','Cadastro'],['ADD_TO_CART','Adição ao carrinho'],['INITIATED_CHECKOUT','Finalização iniciada'],['CONTENT_VIEW','Visualização de conteúdo'],['COMPLETE_REGISTRATION','Registro concluído']];
 const placements=[['facebook','Facebook'],['instagram','Instagram'],['messenger','Messenger'],['audience_network','Audience Network']];
 const creativeModes=[['existing','Reutilizar criativo'],['image','Imagem única'],['video','Vídeo único'],['carousel','Carrossel de imagens'],['post','Publicação do Facebook'],['instagram_post','Publicação do Instagram']];
 const cta=[['LEARN_MORE','Saiba mais'],['SHOP_NOW','Comprar agora'],['SIGN_UP','Cadastre-se'],['CONTACT_US','Fale conosco'],['GET_OFFER','Obter oferta'],
  ['APPLY_NOW','Inscrever-se'],['SEND_MESSAGE','Enviar mensagem'],['WHATSAPP_MESSAGE','Enviar WhatsApp'],['INSTALL_MOBILE_APP','Instalar'],['DOWNLOAD','Baixar']];
 const currencies={BRL:2,USD:2,EUR:2,JPY:0,KWD:3};
 const defaultTags='utm_source={{site_source_name}}&utm_medium=paid_social&utm_campaign={{campaign.id}}&utm_term={{adset.id}}&utm_content={{ad.id}}';
 const dlg=()=>document.getElementById('tracking-dialog');
 const icon=(shape)=>'<svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="'+shape+'"/></svg>';
 const levelIcons={campaign:icon('M3 6h7l2 3h9v10H3z'),group:icon('M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm10 0h6v6h-6z'),ad:icon('M4 4h16v16H4zm0 5h16'),review:icon('m5 12 4 4L19 6')};
 const field=(key,name,value,attrs='')=>'<label>'+esc(name)+'<input data-edit="'+key+'" value="'+esc(value)+'" '+attrs+'></label>';
 const options=(items,selected)=>items.map(([id,name])=>'<option value="'+esc(id)+'" '+(id===selected?'selected':'')+'>'+esc(name)+'</option>').join('');
 const select=(key,name,items,selected)=>'<label>'+esc(name)+'<select data-edit="'+key+'">'+options(items,selected)+'</select></label>';
 const section=(name,html)=>'<section class="mm-meta-card"><h3>'+esc(name)+'</h3>'+html+'</section>';
 const grid=(html)=>'<div class="mm-meta-fields">'+html+'</div>';
 const control=(label,action,primary=false,attrs='')=>'<button type="button" class="'+(primary?'primary':'quiet')+'" data-wizard="'+action+'" '+attrs+'>'+label+'</button>';
 const formError='<p class="mm-meta-error" data-wizard-error role="alert" hidden></p>';
 const normalized=value=>String(value??'').normalize('NFD').replace(/\p{Diacritic}/gu,'').toLowerCase();
 let ctx,flow;

 function newDraft(scope){
  const account=scope.availableAccounts.find(row=>row.account_id===scope.accountId)||scope.accounts[0]||scope.availableAccounts[0];
  const parent=scope.nodes.find(row=>row.account_id===account.account_id&&row.entity_id===scope.parentId);
  const campaign=parent?.level==='campaign'?parent.entity_id:parent?.parent_id||'';
  return {scope,account,mode:parent?'existing':'new',campaignId:campaign,groupId:parent?.level==='group'?parent.entity_id:'',
   objective:'',plan:parent?.level==='group'?'ad':parent?.level==='campaign'?'group':'full',page:'start',assetLists:new Map(),saved:new Map(),requests:new Map(),
   campaign:{name:'',budgetLocation:'campaign',budgetType:'daily',budget:'',special:'',specialCountries:'BR',start:'',end:''},
   group:{name:'',destination:'',optimization:'',countries:'BR',budgetType:'daily',budget:'',start:'',end:'',
    event:'PURCHASE',bidding:'LOWEST_COST_WITHOUT_CAP',bid:'',ageMin:18,ageMax:65,gender:'',advantage:true,placementMode:'auto',platforms:[],clickWindow:'',viewWindow:''},
   ad:{name:'',creativeMode:'image',headline:'',message:'',destination:'',cta:'LEARN_MORE',tags:defaultTags,carousel:[]}};
 }
 const rows=level=>flow.scope.nodes.filter(r=>r.account_id===flow.account.account_id&&r.level===level&&!['ARCHIVED','DELETED'].includes(r.provider_status));
 const canCreateIn=account=>flow.scope.accounts.some(row=>row.id===account.id);
 const active=()=>Boolean(flow&&ctx.isCurrent(flow.scope)&&dlg().open);
 const assetScope=()=>({integration:flow.account.id,workspace:flow.scope.workspace});
 const edge=(action,input={})=>ctx.edge({action,...assetScope(),...input});
 const nextSteps=()=>{
  if(flow.mode==='new')return flow.plan==='campaign'?['campaign']:['campaign','group','ad'];
  return flow.plan==='ad'?['ad']:flow.plan==='group'?['group']:['group','ad'];
 };
 const objective=()=>flow.mode==='new'?flow.objective:flow.parentInfo?.objective;
 const campaignBudget=()=>flow.mode==='new'?flow.campaign.budgetLocation==='campaign':flow.parentInfo?.has_budget===true;
 const specialCategory=()=>flow.mode==='new'?Boolean(flow.campaign.special):Boolean(flow.parentInfo?.special_categories?.filter(value=>value!=='NONE').length);
 const destinationOptions=()=>{
  return {OUTCOME_APP_PROMOTION:['APP'],OUTCOME_AWARENESS:[],OUTCOME_LEADS:['WEBSITE','ON_AD'],
   OUTCOME_ENGAGEMENT:['ON_POST','ON_VIDEO','ON_PAGE',...messaging,'WEBSITE'],OUTCOME_TRAFFIC:['WEBSITE','APP','MESSENGER','WHATSAPP'],
   OUTCOME_SALES:['WEBSITE','MESSENGER','WHATSAPP']}[objective()]||['WEBSITE'];
 };
 const goalOptions=()=>{
  const dest=flow.group.destination,key=objective();
  if(messaging.includes(dest))return key==='OUTCOME_ENGAGEMENT'||key==='OUTCOME_SALES'&&dest==='MESSENGER'?['CONVERSATIONS','LINK_CLICKS']:['LINK_CLICKS','IMPRESSIONS','REACH'];
  if(dest==='APP')return key==='OUTCOME_APP_PROMOTION'?['APP_INSTALLS','LINK_CLICKS']:['LINK_CLICKS','REACH'];
  if(dest==='ON_AD'&&key==='OUTCOME_LEADS')return ['LEAD_GENERATION'];
  if(dest==='ON_PAGE')return ['PAGE_LIKES'];
  if(dest==='ON_VIDEO')return ['THRUPLAY'];
  if(dest==='ON_POST')return ['POST_ENGAGEMENT','REACH'];
  const site=['LANDING_PAGE_VIEWS','LINK_CLICKS','IMPRESSIONS','REACH'];
  return {OUTCOME_SALES:['OFFSITE_CONVERSIONS','VALUE',...site],OUTCOME_LEADS:['OFFSITE_CONVERSIONS',...site],
   OUTCOME_TRAFFIC:site,OUTCOME_ENGAGEMENT:['OFFSITE_CONVERSIONS',...site],OUTCOME_AWARENESS:['REACH','IMPRESSIONS','AD_RECALL_LIFT']}[key]||['LINK_CLICKS'];
 };
 const adDestination=()=>nextSteps().includes('group')?flow.group.destination:flow.groupInfo?.destination_type;
 const formLead=()=>nextSteps().includes('group')?flow.group.optimization==='LEAD_GENERATION':flow.groupInfo?.optimization_goal==='LEAD_GENERATION';
 const pageIdentityOnly=()=>!flow.ad.instagram&&['image','video','carousel','post'].includes(flow.ad.creativeMode)&&adDestination()!=='INSTAGRAM_DIRECT';
 const newGroupFacebook=()=>nextSteps().includes('group')&&nextSteps().includes('ad')&&pageIdentityOnly()&&flow.group.placementMode==='auto';
 const restrictExistingSet=()=>nextSteps().length===1&&flow.plan==='ad'&&pageIdentityOnly()&&flow.groupInfo?.can_restrict_to_facebook;
 const existingSetFacebook=()=>flow.groupInfo?.publisher_platforms?.length===1&&flow.groupInfo.publisher_platforms[0]==='facebook';
 const pixelNeeded=()=>['OFFSITE_CONVERSIONS','VALUE'].includes(flow.group.optimization);
 const groupPageNeeded=()=>messaging.includes(flow.group.destination)||['LEAD_GENERATION','PAGE_LIKES'].includes(flow.group.optimization);
 const labelAsset=asset=>asset?.label||'';
 const previewAsset=ad=>({existing:ad.creative,image:ad.image,video:ad.video,carousel:ad.carousel[0],post:ad.post,instagram_post:ad.igPost})[ad.creativeMode];
 const canEdit=level=>nextSteps().includes(level)&&!flow.saved.has(level)&&flow.unconfirmed!==level;
 function tuneGroup(){
  const destinations=destinationOptions();
  if(!destinations.includes(flow.group.destination))flow.group.destination=destinations[0]||'';
  const goals=goalOptions();
  if(!goals.includes(flow.group.optimization))flow.group.optimization=goals[0];
 }
 function open(scope,providers,connections){
  const brand=window.MagemindTrackingBrands;
  const cards=providers.map(provider=>{
   const connected=connections.some(account=>account.provider===provider);
   const enabled=connected&&provider==='meta'&&scope.availableAccounts.length>0;
   const status=enabled?'Conectada':connected?'Criação em breve':'Sem conexão';
   return '<button type="button" class="mm-meta-network" data-network="'+provider+'" '+(enabled?'':'disabled')+'>'+
    '<span class="mm-meta-network-logo" aria-hidden="true">'+brand.logo(provider)+'</span><strong>'+esc(brand.name(provider))+'</strong><small>'+status+'</small></button>';
  }).join('');
  ctx.modal('Criar anúncio ou campanha','<section class="mm-meta-platform"><p>Escolha a plataforma em que deseja criar.</p><div class="mm-meta-networks">'+cards+'</div></section>');
  const root=dlg().querySelector('.mm-meta-platform');
  root.addEventListener('click',event=>{
   const control=event.target.closest('[data-network]');
   if(!control||control.disabled)return;
   if(control.dataset.network!=='meta')return;
   if(!scope.availableAccounts.length)return;
   flow=newDraft(scope);renderStart();
  });
 }

 function renderStart(focus=''){
  flow.page='start';
  const accountName=row=>row.name?.trim()||'Conta Meta';
  const repeatedName=row=>flow.scope.availableAccounts.filter(account=>normalized(accountName(account))===normalized(accountName(row))).length>1;
  const accountItems=flow.scope.availableAccounts.map(row=>[row.account_id,accountName(row)+
   (repeatedName(row)?' · final '+row.account_id.replace(/^act_/,'').slice(-4):'')+(canCreateIn(row)?'':' · Somente leitura')]);
  const writable=canCreateIn(flow.account);
  const modes='<div class="mm-meta-start-modes" role="group" aria-label="Tipo de criação">'+
   control('Nova campanha','start-new',false,'aria-pressed="'+(flow.mode==='new')+'"')+
   control('Novo conjunto ou anúncio','start-existing',false,'aria-pressed="'+(flow.mode==='existing')+'"')+'</div>';
  const account=select('start-account','Conta de anúncios',accountItems,flow.account.account_id);
  let content;
  if(!writable){
   content=account+'<div class="mm-meta-access" role="status"><strong>Esta conta está em somente leitura.</strong><p>Para criar, autorize o gerenciamento de anúncios em Conexões ou selecione outra conta.</p>'+
    '<button type="button" class="quiet" data-action="campaign-connections">Ver conexões</button></div>';
  }else if(flow.mode==='new'){
   const objectiveCards=objectiveList.map(([id,name,desc,path])=>'<label class="mm-meta-objective"><input type="radio" name="meta-objective" data-edit="start-objective" value="'+id+'" '+(id===flow.objective?'checked':'')+'>'+
    '<span class="mm-meta-objective-icon">'+icon(path)+'</span><span><strong>'+esc(name)+'</strong><small>'+esc(desc)+'</small></span></label>').join('');
   content=grid(account+select('start-buy','Tipo de compra',[['AUCTION','Leilão']],'AUCTION'))+
    '<fieldset class="mm-meta-objectives"><legend>Objetivo da campanha</legend><div>'+objectiveCards+'</div></fieldset>'+
    select('start-plan','Itens a criar',[['full','Campanha, conjunto e anúncio'],['campaign','Só a campanha']],flow.plan);
  }else{
   const campaign=select('start-campaign','Campanha existente',[['','Selecione pelo nome'],...rows('campaign').map(r=>[r.entity_id,r.name])],flow.campaignId);
   const inside=select('start-plan','Itens a criar',[['full','Novo conjunto e anúncio'],['group','Só um conjunto'],['ad','Só um anúncio']],flow.plan);
   const groups=rows('group').filter(r=>r.parent_id===flow.campaignId);
   const group=flow.plan==='ad'?select('start-group','Conjunto existente',[['','Selecione pelo nome'],...groups.map(r=>[r.entity_id,r.name])],flow.groupId):'';
   content=grid(account+campaign+inside+group);
  }
  ctx.modal('Criar no Meta Ads','<section class="mm-meta-start" data-wizard-root><div class="mm-meta-start-scroll">'+modes+content+'</div>'+
   '<div class="mm-meta-start-footer">'+formError+'<div class="mm-meta-footer">'+control('Voltar','platform')+control('Continuar','start-continue',true,writable?'':'disabled')+'</div></div></section>');
  wire();
  if(focus)dlg().querySelector('[data-edit="'+focus+'"]')?.focus({preventScroll:true});
 }

 async function setupStart(){
  if(flow.mode==='new'){
   if(!flow.objective)throw new Error('Selecione um objetivo da campanha.');
  }else{
   if(!flow.campaignId)throw new Error('Selecione a campanha em que deseja criar.');
   if(flow.plan==='ad'&&!flow.groupId)throw new Error('Selecione um conjunto de anúncios.');
   const previous=flow;
   const settings=await Promise.all([
    edge('meta_parent_options',{entity_id:flow.campaignId}),
    flow.plan==='ad'?edge('meta_parent_options',{entity_id:flow.groupId,level:'group'}):null
   ]);
   if(flow!==previous||!active())return;
   [flow.parentInfo,flow.groupInfo]=settings;
  }
  flow.ad.adjustPlacements=false;
  tuneGroup();
  if(objective()==='OUTCOME_LEADS')flow.group.event='LEAD';
  flow.page=nextSteps()[0];renderEditor();
 }

 function nodeName(level){
  const existing=level==='campaign'?rows('campaign').find(r=>r.entity_id===flow.campaignId):rows('group').find(r=>r.entity_id===flow.groupId);
  return flow[level].name||existing?.name||title[level];
 }
 function levelLabel(level){
  if(flow.page===level)return 'Editando';
  if(flow.saved.has(level))return 'Criado na Meta';
  if(flow.unconfirmed===level)return 'Aguardando a Meta';
  if(!nextSteps().includes(level))return (level==='campaign'&&flow.campaignId||level==='group'&&flow.groupId)?'Existente':'Fora desta criação';
  return 'Rascunho';
 }
 function tree(){
  return '<nav class="mm-meta-tree" aria-label="Níveis da criação">'+levels.map((level,index)=>
   control(levelIcons[level]+'<span><strong>'+esc(nodeName(level))+'</strong><small>'+levelLabel(level)+'</small></span>',
    'step',false,'data-level="'+level+'" data-depth="'+index+'" aria-current="'+(flow.page===level?'step':'false')+'" '+(canEdit(level)?'':'disabled'))).join('')+
   control(levelIcons.review+'<span><strong>Revisar</strong></span>','step',false,'data-level="review" aria-current="'+(flow.page==='review'?'step':'false')+'"')+'</nav>';
 }
 function budgetMarkup(current,level){
  const c=flow.account.currency||'BRL';
  return grid(select(level+'.budgetType','Tipo de orçamento',[['daily','Diário'],['lifetime','Total']],current.budgetType)+
   field(level+'.budget','Valor ('+c+')',current.budget,'inputmode="decimal" placeholder="0,00"')+
   (level==='campaign'&&current.budgetType==='lifetime'?field(level+'.end','Término',current.end,'type="datetime-local"'):''));
 }
 function campaignFields(){
  const c=flow.campaign;
  return section('Configuração da campanha',grid(field('campaign.name','Nome da campanha',c.name,'maxlength="160" placeholder="Ex. Vendas · Novos clientes"')+
    '<div class="mm-meta-static"><span>Objetivo · Leilão</span><strong>'+esc(objectives[flow.objective])+'</strong></div>'))+
   section('Orçamento',select('campaign.budgetLocation','Onde definir o orçamento',[['campaign','Na campanha (CBO)'],['group','No conjunto de anúncios (ABO)']],c.budgetLocation)+
    (c.budgetLocation==='campaign'?budgetMarkup(c,'campaign'):''))+
   section('Categoria especial',grid(select('campaign.special','Categoria',[['','Nenhuma'],['CREDIT','Crédito'],['EMPLOYMENT','Emprego'],['HOUSING','Moradia'],
    ['ISSUES_ELECTIONS_POLITICS','Temas sociais, eleições ou política'],['FINANCIAL_PRODUCTS_SERVICES','Produtos e serviços financeiros']],c.special)+
    (c.special?field('campaign.specialCountries','Países da categoria',c.specialCountries,'placeholder="BR, PT"'):'') ));
 }
 function groupFields(){
  const g=flow.group;
  const goal=select('group.optimization','Meta de desempenho',goalOptions().map(key=>[key,conversionGoals[key]]),g.optimization);
  const src=destinationOptions().length?select('group.destination','Local da conversão',destinationOptions().map(key=>[key,destinations[key]]),g.destination):'';
  const conv=grid(src+goal+
   (groupPageNeeded()?picker('group.page','Página do Facebook','pages'):'' )+
   (pixelNeeded()?picker('group.pixel','Conjunto de dados','pixels')+select('group.event','Evento de conversão',eventList,g.event):'')+
   (g.destination==='APP'?picker('group.app','Aplicativo','apps')+field('group.appStore','URL da loja de aplicativos',g.appStore,'type="url" placeholder="https://"'):''));
  const bid=grid(select('group.bidding','Estratégia de lance',[['LOWEST_COST_WITHOUT_CAP','Maior volume'],['COST_CAP','Meta de custo por resultado'],['LOWEST_COST_WITH_BID_CAP','Limite de lance']],g.bidding)+
   (g.bidding==='LOWEST_COST_WITHOUT_CAP'?'':field('group.bid','Valor do lance',g.bid,'inputmode="decimal" placeholder="0,00"')));
  const schedule=grid(field('group.start','Início',g.start,'type="datetime-local"')+field('group.end','Término',g.end,'type="datetime-local"'))+
   '<p class="mm-meta-help">Os horários seguem o fuso do seu dispositivo.</p>';
  const audience=grid(field('group.countries','Países do público',g.countries,'placeholder="BR, PT"')+
   select('group.advantage','Público Advantage+',[['true','Oferecer sugestões à Meta'],['false','Controles manuais']],String(g.advantage))+
   (specialCategory()?'<p class="mm-meta-help">A categoria especial limita idade e gênero.</p>':
    field('group.ageMin','Idade mínima',g.ageMin,'type="number" min="18" max="65"')+field('group.ageMax','Idade máxima (65 = 65+)',g.ageMax,'type="number" min="18" max="65"')+
    select('group.gender','Gênero',[['','Todos'],['female','Mulheres'],['male','Homens']],g.gender)));
  const placement=select('group.placementMode','Veiculação',[['auto','Posicionamentos Advantage+'],['manual','Selecionar plataformas']],g.placementMode)+
   (g.placementMode==='manual'?'<div class="mm-meta-checks">'+placements.map(([id,name])=>'<label><input type="checkbox" data-placement="'+id+'" '+(g.platforms.includes(id)?'checked':'')+'>'+name+'</label>').join('')+'</div>':
    (nextSteps().includes('ad')?'<p class="mm-meta-help">Com apenas uma Página do Facebook no anúncio, o conjunto será criado com posicionamentos no Facebook.</p>':''));
  const attribution=grid(select('group.clickWindow','Após clique',[['','Padrão da Meta'],['1','1 dia'],['7','7 dias']],g.clickWindow)+
   select('group.viewWindow','Após visualização',[['','Padrão da Meta'],['0','Sem visualização'],['1','1 dia']],g.viewWindow));
  return section('Conjunto de anúncios',field('group.name','Nome do conjunto',g.name,'maxlength="160" placeholder="Ex. Público Brasil"'))+
   section('Conversão',conv)+section('Orçamento e calendário',(campaignBudget()?'<p class="mm-meta-help">O orçamento é definido na campanha.</p>':budgetMarkup(g,'group')+bid)+schedule)+
   section('Público',audience)+section('Posicionamentos',placement)+(pixelNeeded()?section('Janela de atribuição',attribution):'');
 }
 function avatar(asset){
  return asset?.thumbnail?'<img src="'+esc(asset.thumbnail)+'" alt="" loading="lazy" referrerpolicy="no-referrer">':
   '<span class="mm-meta-asset-fallback" aria-hidden="true">'+icon('M4 4h16v16H4zm0 13 5-5 3 3 3-4 5 5')+'</span>';
 }
 const get=(key)=>{const [zone,name]=key.split('.');return flow[zone][name];};
 const assign=(key,value)=>{const [zone,name]=key.split('.');flow[zone][name]=value;};
 function picker(key,name,kind,placeholder='Selecionar pelo nome'){
  const selected=get(key)||(key==='ad.page'?flow.group.page||flow.groupInfo?.page:null),item=Array.isArray(selected)?selected[0]:selected;
  return '<div class="mm-meta-picker" data-picker="'+esc(key)+'" data-kind="'+kind+'"><span class="mm-meta-label">'+esc(name)+'</span>'+
   '<button type="button" class="quiet mm-meta-pick" data-wizard="picker" aria-expanded="false" aria-label="'+esc(name)+'">'+
    (item&&kind!=='pixels'?avatar(item):'')+'<span>'+esc(Array.isArray(selected)&&selected.length?selected.length+' imagens escolhidas':item?.label||placeholder)+'</span><b aria-hidden="true">⌄</b></button>'+
   '<div class="mm-meta-asset-panel" hidden><input type="search" data-asset-search aria-label="Buscar '+esc(name.toLowerCase())+'" placeholder="Buscar pelo nome" autocomplete="off">'+
   '<div data-asset-results></div></div></div>';
 }
 function adFields(){
  const a=flow.ad,mode=a.creativeMode;
  const identity=grid(picker('ad.page','Página do Facebook','pages')+picker('ad.instagram','Perfil do Instagram','instagram','Sem perfil do Instagram'))+
   (a.instagram?'<div class="mm-meta-identity-actions">'+control('Remover perfil do Instagram','clear-instagram')+'</div>':'')+
   (restrictExistingSet()?'<div class="mm-meta-checks mm-meta-placement-option"><label><input type="checkbox" data-facebook-placements '+(a.adjustPlacements?'checked':'')+'><span>Limitar este conjunto pausado ao Facebook</span></label>'+
    '<p class="mm-meta-help">O conjunto está sem anúncios. Você pode ajustar e validar antes de criar.</p></div>':'');
  const optionsByMode={existing:['ad.creative','Criativo da conta','creatives'],image:['ad.image','Imagens da conta','images'],
   video:['ad.video','Vídeos da conta','videos'],carousel:['ad.carousel','Imagens do carrossel','images'],post:['ad.post','Publicações do Facebook','facebook_posts'],
   instagram_post:['ad.igPost','Publicações do Instagram','instagram_posts']};
  const selection=picker(...optionsByMode[mode]);
  const managed=['image','video','carousel'].includes(mode);
  const uploader=managed?'<div class="mm-meta-upload-row"><label class="quiet mm-meta-upload">'+icon('M12 16V4m-5 5 5-5 5 5M5 16v4h14v-4')+
   '<span>Enviar '+(mode==='video'?'vídeo':'imagem')+'</span><input type="file" data-media-file accept="'+(mode==='video'?'video/mp4,video/quicktime':'image/jpeg,image/png,image/webp')+'"></label>'+
   '<span data-upload-status role="status">'+(mode==='video'?'MP4 ou MOV · até 20 MB':'JPG, PNG ou WebP · até 10 MB')+'</span></div>':'';
  const carousel=mode==='carousel'&&a.carousel.length?'<ol class="mm-meta-carousel">'+a.carousel.map((item,index)=>'<li>'+avatar(item)+'<span>'+esc(item.label)+'</span>'+
   control('Remover','remove-card',false,'data-index="'+index+'"')+'</li>').join('')+'</ol>':'';
  const copy=managed?section('Texto e destino',grid(field('ad.headline','Título',a.headline,'maxlength="160"')+
   select('ad.cta','Chamada para ação',cta,a.cta)+
   '<label class="mm-meta-wide">Texto principal<textarea data-edit="ad.message" rows="3" maxlength="5000">'+esc(a.message)+'</textarea></label>'+
   (formLead()?picker('ad.form','Formulário instantâneo','lead_forms'):field('ad.destination','URL de destino',a.destination,'type="url" placeholder="https://"')))+
   '<details class="mm-meta-advanced"><summary>Parâmetros de rastreamento</summary>'+field('ad.tags','Parâmetros da URL',a.tags,'maxlength="1500"')+'</details>'):'';
  return section('Identidade do anúncio',field('ad.name','Nome do anúncio',a.name,'maxlength="160" placeholder="Ex. Vitrine · vídeo"')+identity)+
   section('Criativo',select('ad.creativeMode','Formato',creativeModes,mode)+selection+carousel+uploader)+copy;
 }

 function review(){
  return section('Pronto para enviar à Meta','<p>Os itens selecionados serão criados com veiculação pausada.</p><dl class="mm-meta-review">'+
   '<div><dt>Conta</dt><dd>'+esc(flow.account.name)+'</dd></div>'+
   levels.filter(level=>nextSteps().includes(level)||level==='campaign'&&flow.campaignId||level==='group'&&flow.groupId).map(level=>
    '<div><dt>'+title[level]+'</dt><dd>'+esc(nodeName(level))+'</dd></div>').join('')+
   '<div><dt>Orçamento</dt><dd>'+esc((campaignBudget()?flow.campaign.budget:flow.group.budget)||'Conforme configuração existente')+'</dd></div>'+
   (newGroupFacebook()||existingSetFacebook()||restrictExistingSet()&&flow.ad.adjustPlacements?'<div><dt>Posicionamentos</dt><dd>Somente Facebook</dd></div>':'')+'</dl>'+
   '<p class="mm-meta-validation" data-meta-validation role="status" hidden></p>');
 }
 function sidebar(){
  const a=flow.ad,preview=previewAsset(a);
  return '<aside class="mm-meta-aside">'+section(flow.page==='ad'?'Prévia do criativo':'Resumo da criação',
   (flow.page==='ad'?'<div class="mm-meta-preview">'+(preview?.thumbnail?avatar(preview):icon('M4 4h16v16H4zm0 13 5-5 3 3 3-4 5 5'))+'</div>':'')+
   '<strong data-preview-title>'+esc(a.headline||labelAsset(preview)||objectives[objective()]||'Meta Ads')+'</strong>'+
   '<p data-preview-body>'+esc(a.message||labelAsset(a.page)||flow.account.name)+'</p>'+
   '<small>'+esc(flow.saved.size?flow.saved.size+(flow.saved.size===1?' item criado':' itens criados')+' na Meta':'Rascunho · veiculação pausada ao criar')+'</small>')+'</aside>';
 }
 function renderEditor(focusKey=''){
  const level=flow.page,steps=nextSteps(),last=steps.at(-1);
  const inner=({campaign:campaignFields,group:groupFields,ad:adFields,review})[level]();
  const action=level==='review'?control('Criar pausado na Meta','publish',true):
   control(level===last?'Revisar':'Continuar','next',true);
  const validateAd=level==='review'&&(flow.groupId||flow.saved.get('group')?.id)&&last==='ad'?
   control(restrictExistingSet()&&flow.ad.adjustPlacements?'Ajustar conjunto e validar':'Validar na Meta','validate-ad'):'';
  const prior=steps.slice(0,level==='review'?steps.length:steps.indexOf(level));
  const canGoBack=prior.some(canEdit)||!flow.saved.size&&!flow.unconfirmed;
  ctx.modal('Criação no Meta Ads','<section class="mm-meta-editor" data-wizard-root>'+tree()+
   '<div class="mm-meta-editor-scroll" data-editor-scroll><section class="mm-meta-editor-fields" aria-label="'+title[level]+'">'+inner+'</section>'+sidebar()+'</div>'+
   '<div class="mm-meta-editor-bottom">'+formError+'<div class="mm-meta-footer"><div class="mm-meta-current">'+
   (levelIcons[level]||'')+'<span>'+title[level]+'</span></div>'+control('Voltar','previous',false,canGoBack?'':'disabled')+validateAd+action+'</div></div></section>');
  wire();
  if(focusKey){
   const field=dlg().querySelector('[data-edit="'+focusKey+'"]');
   field?.focus({preventScroll:true});
  }
 }

 const errors=()=>dlg().querySelector('[data-wizard-error]');
 function alert(message){
  const el=errors();
  if(el){el.hidden=!message;el.textContent=message||'';}
 }
 const amount=(value,required=false)=>{
  const scale=currencies[flow.account.currency]??2;
  const string=String(value??'').trim();
  if(!string&&!required)return null;
  if(!new RegExp(scale?'^\\d+(?:[.,]\\d{1,'+scale+'})?$':'^\\d+$').test(string))throw new Error('Informe o orçamento sem separador de milhar.');
  const valueMinor=Math.round(Number(string.replace(',','.'))*10**scale);
  if(!Number.isSafeInteger(valueMinor)||valueMinor<=0)throw new Error('Informe um valor maior que zero.');
  return valueMinor;
 };
 const instant=value=>value&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():null;
 function validate(level){
  const model=flow[level];
  if(!model.name.trim())throw new Error('Informe o nome de '+(level==='campaign'?'uma campanha':level==='group'?'um conjunto':'um anúncio')+'.');
  if(level==='campaign'&&campaignBudget()){
   amount(model.budget,true);
   if(model.budgetType==='lifetime'&&!model.end)throw new Error('Informe o término para usar orçamento total.');
  }
  if(level==='group'){
   if(!model.countries.trim())throw new Error('Informe pelo menos um país para o público.');
   if(!campaignBudget()){amount(model.budget,true);if(model.bidding!=='LOWEST_COST_WITHOUT_CAP')amount(model.bid,true);}
   if(!campaignBudget()&&model.budgetType==='lifetime'&&!model.end)throw new Error('Informe o término para usar orçamento total.');
   if(groupPageNeeded()&&!model.page)throw new Error('Selecione uma Página do Facebook para a conversão.');
   if(pixelNeeded()&&!model.pixel)throw new Error('Selecione um conjunto de dados.');
   if(model.destination==='APP'&&(!model.app||!model.appStore))throw new Error('Selecione um aplicativo e informe a URL da loja.');
   if(model.placementMode==='manual'&&!model.platforms.length)throw new Error('Selecione pelo menos uma plataforma de veiculação.');
  }
  if(level==='ad'){
   const mode=model.creativeMode;
   if((mode==='instagram_post'||adDestination()==='INSTAGRAM_DIRECT')&&!model.instagram){
    throw new Error('Selecione um perfil autorizado para usar o Instagram como destino ou publicação.');
   }
   const selected={existing:model.creative,image:model.image,video:model.video,carousel:model.carousel.length>=2,post:model.post,instagram_post:model.igPost};
   if(!selected[mode])throw new Error(mode==='carousel'?'Escolha pelo menos duas imagens para o carrossel.':'Selecione a mídia, criativo ou publicação.');
   if(['image','video','carousel'].includes(mode)){
    if(!identityPage())throw new Error('Selecione uma Página do Facebook.');
    if(!model.headline.trim())throw new Error('Informe o título do anúncio.');
    if(formLead()&&!model.form)throw new Error('Selecione um formulário instantâneo.');
    if(!formLead()&&adDestination()==='WEBSITE'&&!/^https:\/\//i.test(model.destination))throw new Error('Informe uma URL HTTPS de destino.');
    if(adDestination()==='ON_VIDEO'&&mode!=='video')throw new Error('Selecione um vídeo para o objetivo de visualizações.');
   }
  }
 }
 function requestFor(level){
  const model=flow[level],base={level,name:model.name.trim()};
  if(level==='campaign')return {...base,objective:flow.objective,budget_type:model.budgetType,budget_minor:campaignBudget()?amount(model.budget,true):null,
   special_categories:model.special?[model.special]:[],special_countries:model.specialCountries,end:instant(model.end)};
  if(level==='group')return {...base,parent_id:flow.saved.get('campaign')?.id||flow.campaignId,
   budget_type:campaignBudget()?'daily':model.budgetType,budget_minor:campaignBudget()?null:amount(model.budget,true),
   start:instant(model.start),end:instant(model.end),destination_type:model.destination,optimization:model.optimization,
   pixel_id:model.pixel?.id,conversion_event:model.event,page_id:model.page?.id,app_id:model.app?.id,app_store:model.appStore,
   countries:model.countries,age_min:specialCategory()?null:Number(model.ageMin),age_max:specialCategory()?null:Number(model.ageMax),
   gender:model.gender,advantage:model.advantage,publisher_platforms:newGroupFacebook()?['facebook']:model.placementMode==='manual'?model.platforms:[],
   bid_strategy:campaignBudget()?'LOWEST_COST_WITHOUT_CAP':model.bidding,bid_minor:!campaignBudget()&&model.bidding!=='LOWEST_COST_WITHOUT_CAP'?amount(model.bid,true):null,
   attribution_click:pixelNeeded()?model.clickWindow||null:null,attribution_view:pixelNeeded()?model.viewWindow||null:null};
  const mode=model.creativeMode;
  return {...base,parent_id:flow.saved.get('group')?.id||flow.groupId,creative_type:mode,
   creative_id:model.creative?.id,post_id:mode==='instagram_post'?model.igPost?.id:model.post?.id,
   page_id:identityPage(),instagram_id:model.instagram?.id,facebook_only:pageIdentityOnly(),adjust_empty_set:Boolean(restrictExistingSet()&&model.adjustPlacements),
   image_hash:model.image?.id,video_id:model.video?.id,
   carousel:model.carousel.map(row=>row.id),headline:model.headline,message:model.message,
   destination:formLead()?null:model.destination||null,lead_form:formLead()?model.form?.id:null,
   cta:adDestination()==='WHATSAPP'?'WHATSAPP_MESSAGE':messaging.includes(adDestination())?'SEND_MESSAGE':model.cta,url_tags:model.tags};
 }

 async function validateAdWithMeta(root){
  validate('ad');
  const status=root.querySelector('[data-meta-validation]');
  status.hidden=false;
  status.textContent='Validando a configuração na Meta…';
  root.inert=true;
  root.setAttribute('aria-busy','true');
  try{
   const result=await edge('meta_validate_ad',requestFor('ad'));
   if(result?.valid!==true)throw new Error('A Meta ainda não confirmou a validação do anúncio.');
   if(status.isConnected){
    if(result.facebook_placements){
     flow.ad.adjustPlacements=false;
     flow.groupInfo.publisher_platforms=['facebook'];
     flow.groupInfo.can_restrict_to_facebook=false;
     root.querySelector('[data-wizard="validate-ad"]').textContent='Validar na Meta';
    }
    status.textContent='Configuração validada pela Meta. Você pode criar o anúncio pausado.';
   }
  }catch(error){status.hidden=true;throw error;}
  finally{root.inert=false;root.removeAttribute('aria-busy');}
 }

 async function publish(){
  const draft=flow,steps=nextSteps();
  for(const level of steps){
   if(draft.saved.has(level)||draft.unconfirmed===level)continue;
   try{validate(level);}catch(error){draft.page=level;renderEditor();throw error;}
  }
  const closer=dlg().querySelector('#close-dialog');
  const busy=dlg().querySelector('[data-wizard-root]'),publishButton=busy.querySelector('[data-wizard="publish"]');
  busy.inert=true;
  busy.setAttribute('aria-busy','true');
  publishButton.textContent='Enviando à Meta…';
  if(closer)closer.disabled=true;
  try{
   for(const level of steps){
    if(draft.saved.has(level))continue;
    const payload=requestFor(level),fingerprint=JSON.stringify(payload);
    const previous=draft.requests.get(level);
    const key=previous?.fingerprint===fingerprint?previous.key:crypto.randomUUID();
    draft.requests.set(level,{key,fingerprint});
    let response;
    try{response=await edge('meta_create',{...payload,request_id:key});}
    catch(error){
     if(!error.httpStatus||error.httpStatus>=500){draft.unconfirmed=level;if(flow===draft&&active())renderEditor();}
     else if(flow===draft&&active()){draft.unconfirmed=null;draft.page=level;renderEditor();}
     throw error;
    }
    if(flow!==draft||!active())return;
    if(response.state!=='done'){
     if(response.state==='failed'){
      draft.unconfirmed=null;draft.requests.delete(level);draft.page=level;
      if(response.result?.creative_id){draft.ad.creative={id:response.result.creative_id,label:'Criativo já salvo nesta tentativa'};draft.ad.creativeMode='existing';}
     }else draft.unconfirmed=level;
     renderEditor();
     throw new Error(response.message||'A Meta ainda está confirmando o item. Confira a lista de campanhas antes de repetir a solicitação.');
    }
    draft.unconfirmed=null;
    draft.saved.set(level,response.result);
   }
   dlg().close();
   await ctx.created(draft.scope,[...draft.saved.values()],draft.account.id);
  }finally{
   if(closer)closer.disabled=false;
   if(busy.isConnected){busy.inert=false;busy.removeAttribute('aria-busy');publishButton.textContent='Criar pausado na Meta';}
  }
 }

 const identityPage=(key='ad.page')=>get(key)?.id||flow.group.page?.id||flow.groupInfo?.page_id||null;
 function assetContext(kind){
  if(['instagram','facebook_posts','lead_forms','instagram_posts'].includes(kind)){
   const page_id=identityPage();
   if(['facebook_posts','lead_forms'].includes(kind)&&!page_id)throw new Error('Selecione primeiro a Página do Facebook.');
   if(kind==='instagram_posts'&&!flow.ad.instagram)throw new Error('Selecione primeiro o perfil do Instagram.');
   return {page_id,instagram_id:flow.ad.instagram?.id||null};
  }
  return {};
 }
 function assetKey(kind,params){return [flow.account.id,kind,params.page_id,params.instagram_id].join(':');}
 async function loadAssets(root,more=false){
  const panel=root.querySelector('.mm-meta-asset-panel'),out=root.querySelector('[data-asset-results]'),kind=root.dataset.kind;
  let filters;
  try{filters=assetContext(kind);}catch(error){out.textContent=error.message;return;}
  const key=assetKey(kind,filters);
  root.dataset.assetList=key;
  if(flow.assetLists.has(key)&&!more){paintAssets(root);return;}
  const draft=flow,cached=draft.assetLists.get(key);
  out.textContent='Consultando a Meta…';
  try{
   const result=await edge('meta_asset_options',{kind,...filters,after:more?cached?.next:null});
   if(flow!==draft||!panel.isConnected)return;
   const rows=new Map(more?cached?.rows.map(row=>[row.id,row]):[]);
   for(const row of result.rows||[])rows.set(row.id,row);
   draft.assetLists.set(key,{rows:[...rows.values()],next:result.next});
   paintAssets(root);
  }catch(error){
   if(panel.isConnected)out.innerHTML='<p>'+esc(error.message)+'</p>'+control('Tentar novamente','asset-retry');
  }
 }
 function paintAssets(root){
  const out=root.querySelector('[data-asset-results]'),listing=flow.assetLists.get(root.dataset.assetList);
  if(!listing)return;
  const query=normalized(root.querySelector('[data-asset-search]').value.trim()),selected=get(root.dataset.picker)||(root.dataset.picker==='ad.page'?flow.group.page||flow.groupInfo?.page:null);
  const matches=listing.rows.filter(row=>!query||normalized(row.label+' '+(row.detail||'')).includes(query));
  out.innerHTML='<div class="mm-meta-assets">'+matches.map(row=>{
   const checked=Array.isArray(selected)?selected.some(item=>item.id===row.id):selected?.id===row.id;
   return '<button type="button" class="quiet mm-meta-asset" data-wizard="asset-select" data-id="'+esc(row.id)+'" aria-pressed="'+Boolean(checked)+'">'+
    (root.dataset.kind==='pixels'?'':avatar(row))+'<span><strong>'+esc(row.label)+'</strong>'+(row.detail?'<small>'+esc(row.detail)+'</small>':'')+'</span></button>';
  }).join('')+'</div>'+
   (matches.length?'':'<p>'+(query?'Nenhum resultado nesta página.':'A Meta não retornou itens. Confira as permissões desta biblioteca em Conexões.')+'</p>')+
   '<div class="mm-meta-asset-actions">'+(listing.next?control('Carregar mais','asset-more'):'')+
   (Array.isArray(selected)?control('Concluir seleção','asset-done'):'')+'</div>';
 }
 function closePickers(root,except=null){
  for(const picker of root.querySelectorAll('[data-picker]')){
   if(picker===except)continue;
   picker.querySelector('.mm-meta-asset-panel').hidden=true;
   picker.querySelector('.mm-meta-pick').setAttribute('aria-expanded','false');
  }
 }
 function rerenderField(key){
  const scroller=dlg().querySelector('[data-editor-scroll]'),scroll=scroller?.scrollTop||0;
  renderEditor(key);
  const next=dlg().querySelector('[data-editor-scroll]');
  if(next)next.scrollTop=scroll;
 }
 async function upload(file,status){
  if(!file)return;
  if(flow.uploading)throw new Error('Aguarde o envio da mídia atual.');
  if(flow.ad.creativeMode==='carousel'&&flow.ad.carousel.length>=10)throw new Error('Remova uma imagem para poder adicionar outra ao carrossel.');
  const draft=flow,source=draft.ad.creativeMode;
  const body=new FormData();
  for(const [key,value] of Object.entries(assetScope()))body.append(key,value);
  status.textContent='Verificando o arquivo…';
  draft.uploading=true;
  let asset;
  try{
   if(source==='video'&&file.size>20*1024*1024)throw new Error('O vídeo deve ter até 20 MB.');
   const media=source==='video'?file:await MagemindMedia.forMeta(file);
   if(flow!==draft||!active())return;
   body.append('file',media,source==='video'?file.name:file.name.replace(/\.[^.]+$/,'')+(media.type==='image/png'?'.png':'.jpg'));
   status.textContent='Enviando para a conta Meta…';
   ({asset}=await ctx.edge(body));
  }
  finally{draft.uploading=false;}
  if(flow!==draft||!active())return;
  const kind=asset.kind==='video'?'videos':'images',key=assetKey(kind,{});
  const previous=draft.assetLists.get(key);
  if(previous)previous.rows.unshift(asset);
  if(source==='carousel'){if(draft.ad.carousel.length<10)draft.ad.carousel.push(asset);}
  else draft.ad[asset.kind]=asset;
  if(draft.page!=='ad'||draft.ad.creativeMode!==source)return;
  rerenderField();
  const note=dlg().querySelector('[data-upload-status]');
  if(note)note.textContent=asset.processing?'Vídeo enviado. A Meta está preparando a miniatura.':asset.kind==='video'?'Vídeo enviado e selecionado.':'Imagem enviada e selecionada.';
 }

 function wire(){
  const root=dlg().querySelector('[data-wizard-root]');
  root.addEventListener('input',event=>{
   const control=event.target,key=control.dataset.edit;
   if(control.matches('[data-asset-search]'))return paintAssets(control.closest('[data-picker]'));
   if(!key||key.startsWith('start-')||control.matches('select'))return;
   assign(key,control.value);
   if(key.endsWith('.name')){
    const button=root.querySelector('[data-level="'+flow.page+'"] strong');
    if(button)button.textContent=nodeName(flow.page);
   }
   if(key==='ad.headline'||key==='ad.message'){
    const preview=root.querySelector(key==='ad.headline'?'[data-preview-title]':'[data-preview-body]');
    if(preview)preview.textContent=control.value;
   }
  });
  root.addEventListener('change',async event=>{
   const control=event.target,key=control.dataset.edit,value=control.value;
   if(control.matches('[data-media-file]')){
    control.disabled=true;alert('');
    try{await upload(control.files[0],root.querySelector('[data-upload-status]'));}
    catch(error){if(control.isConnected){alert(error.message);control.value='';root.querySelector('[data-upload-status]').textContent='';}}
    finally{if(control.isConnected)control.disabled=false;}
    return;
   }
   if(control.dataset.placement){
    flow.group.platforms=[...root.querySelectorAll('[data-placement]:checked')].map(input=>input.dataset.placement);return;
   }
   if(control.matches('[data-facebook-placements]')){flow.ad.adjustPlacements=control.checked;return;}
   if(!key)return;
   if(key.startsWith('start-')){
    if(key==='start-account'){
     flow.account=flow.scope.availableAccounts.find(a=>a.account_id===value);flow.campaignId='';flow.groupId='';
     flow.group.pixel=null;flow.group.page=null;flow.group.app=null;
     Object.assign(flow.ad,{page:null,instagram:null,creative:null,image:null,video:null,post:null,igPost:null,form:null,carousel:[]});
    }else if(key==='start-objective'){flow.objective=value;return;}
    else if(key==='start-plan')flow.plan=value;
    else if(key==='start-campaign'){flow.campaignId=value;flow.groupId='';}
    else if(key==='start-group'){flow.groupId=value;return;}
    renderStart(key);return;
   }
   if(!control.matches('select'))return;
   assign(key,key==='group.advantage'?value==='true':value);
   if(key==='group.destination')tuneGroup();
   if(['group.destination','group.optimization','group.placementMode','group.bidding','campaign.budgetLocation','campaign.budgetType','campaign.special','ad.creativeMode'].includes(key))rerenderField(key);
  });
  root.addEventListener('keydown',event=>{
   if(event.key!=='Escape'||!event.target.closest('.mm-meta-asset-panel'))return;
   event.preventDefault();event.stopPropagation();
   const picker=event.target.closest('[data-picker]');
   closePickers(root);picker.querySelector('.mm-meta-pick').focus();
  });
  root.addEventListener('click',async event=>{
   const button=event.target.closest('[data-wizard]');
   if(!button){if(!event.target.closest('[data-picker]'))closePickers(root);return;}
   if(button.disabled)return;
   const action=button.dataset.wizard;
   alert('');button.disabled=true;
   try{
    if(action==='start-new'||action==='start-existing'){
     const mode=action==='start-new'?'new':'existing';
     if(flow.mode!==mode){
      flow.mode=mode;
      flow.plan=mode==='new'?'full':flow.groupId?'ad':'group';
     }
     return renderStart();
    }
    if(action==='platform'){ctx.showPlatforms(flow.scope);return;}
    if(action==='start-continue'){
     root.inert=true;
     root.setAttribute('aria-busy','true');
     try{await setupStart();}finally{if(root.isConnected){root.inert=false;root.removeAttribute('aria-busy');}}
     return;
    }
    if(action==='previous'){
     const steps=[...nextSteps(),'review'],previous=steps.slice(0,steps.indexOf(flow.page)).findLast(canEdit);
     if(previous){flow.page=previous;renderEditor();}
     else if(!flow.saved.size&&!flow.unconfirmed)renderStart();
     return;
    }
    if(action==='step'||action==='next'){
     const steps=[...nextSteps(),'review'];
     if(action==='next')validate(flow.page);
     flow.page=action==='step'?button.dataset.level:steps[steps.indexOf(flow.page)+1];
     renderEditor();return;
    }
    if(action==='publish'){await publish();return;}
    if(action==='validate-ad'){await validateAdWithMeta(root);return;}
    if(action==='clear-instagram'){flow.ad.instagram=null;flow.ad.igPost=null;rerenderField();return;}
    if(action==='remove-card'){flow.ad.carousel.splice(Number(button.dataset.index),1);rerenderField();return;}
    const pickerRoot=button.closest('[data-picker]');
    if(!pickerRoot)return;
    if(action==='picker'){
     const panel=pickerRoot.querySelector('.mm-meta-asset-panel'),show=panel.hidden;
     closePickers(root,pickerRoot);
     panel.hidden=!show;button.setAttribute('aria-expanded',String(show));
     if(show){pickerRoot.querySelector('[data-asset-search]').focus();await loadAssets(pickerRoot);}
    }
    if(action==='asset-more'||action==='asset-retry')await loadAssets(pickerRoot,action==='asset-more');
    if(action==='asset-done'){
     rerenderField();
     dlg().querySelector('[data-picker="ad.carousel"] .mm-meta-pick')?.focus({preventScroll:true});
     return;
    }
    if(action==='asset-select'){
     const key=pickerRoot.dataset.picker,item=flow.assetLists.get(pickerRoot.dataset.assetList)?.rows.find(row=>row.id===button.dataset.id);
     if(!item)return;
     if(key==='ad.carousel'){
      const index=flow.ad.carousel.findIndex(row=>row.id===item.id);
      if(index>=0)flow.ad.carousel.splice(index,1);
      else if(flow.ad.carousel.length<10)flow.ad.carousel.push(item);
      else throw new Error('Selecione até 10 imagens para o carrossel.');
      paintAssets(pickerRoot);return;
     }
     assign(key,item);
     if(key==='ad.page'){flow.ad.instagram=null;flow.ad.igPost=null;flow.ad.post=null;flow.ad.form=null;}
     if(key==='ad.instagram')flow.ad.igPost=null;
     rerenderField();
     dlg().querySelector('[data-picker="'+key+'"] .mm-meta-pick')?.focus({preventScroll:true});
    }
   }catch(error){if(active())alert(error.message);}
   finally{if(button.isConnected)button.disabled=false;}
  });
 }
 window.MagemindMetaEditor={configure(config){ctx=config;},open};
})();
