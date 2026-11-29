(() => {
 const brands={meta:{name:'Meta Ads',logo:'meta.svg'},google:{name:'Google Ads',logo:'google.svg'},tiktok:{name:'TikTok Ads',logo:'tiktok.svg'},kiwify:{name:'Kiwify',logo:'kiwify.svg'},hotmart:{name:'Hotmart',logo:'hotmart.png'},cartpanda:{name:'Cartpanda',logo:'cartpanda.png'},perfectpay:{name:'PerfectPay',logo:'perfectpay.png'},kirvano:{name:'Kirvano',logo:'kirvano.png'},cakto:{name:'Cakto',logo:'cakto.svg'},appmax:{name:'Appmax',logo:'appmax.png'},yampi:{name:'Yampi',logo:'yampi.png'},custom:{name:'API de pedidos',logo:null}};
 const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 window.MagemindTrackingBrands={
  sourceNames:{meta:'Meta (Facebook e Instagram)',google:'Google',tiktok:'TikTok',taboola:'Taboola',outbrain:'Outbrain',microsoft:'Microsoft Ads',pinterest:'Pinterest',linkedin:'LinkedIn',x:'X',snapchat:'Snapchat',reddit:'Reddit',kwai:'Kwai',whatsapp:'WhatsApp',email:'E-mail',affiliate:'Afiliados',organic:'Orgânico',unattributed:'Não atribuída'},
  source(value){return Object.hasOwn(this.sourceNames,value)?this.sourceNames[value]:value||this.sourceNames.unattributed;},
  integrationSections(card){
   const section=(id,title,providers,classes='')=>'<section id="'+id+'" class="mt-integration-section '+classes+'"><div class="mt-integration-section-head"><h2 tabindex="-1">'+title+'</h2></div><div class="cards-grid">'+providers.map(card).join('')+'</div></section>';
   return section('integration-ad-managers','Gerenciadores de anúncios',['meta','google','tiktok'],'mt-ad-managers')+section('integration-checkouts','Checkouts e Gateways',Object.keys(window.MagemindWebhookConnectors),'mt-compact-checkouts')+section('integration-other','Outras integrações',['custom']);
  },
  name:p=>brands[p]?.name||p,
  logo(p){const brand=brands[p];if(!brand?.logo)return '<span class="mt-brand-mark mt-brand-custom" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m8 6-6 6 6 6m8-12 6 6-6 6M14 4l-4 16"/></svg></span>';return '<span class="mt-brand-mark mt-brand-'+p+'"><img src="assets/integrations/'+brand.logo+'" alt="'+esc(brand.name)+'" width="32" height="32"></span>';}
 };
})();
