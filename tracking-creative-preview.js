(() => {
 'use strict';
 const selector='[data-creative-preview]';
 const delay=180,cacheTime=5*60*1000;
 const clamp=(value,min,max)=>Math.min(Math.max(value,min),max);

 function placement(anchor,viewport,ratio=1){
  const margin=12,gap=12;
  const left=viewport.left+margin,top=viewport.top+margin;
  const right=viewport.left+viewport.width-margin,bottom=viewport.top+viewport.height-margin;
  const maxWidth=Math.min(430,right-left),maxHeight=Math.min(500,bottom-top);
  const aspect=clamp(ratio||1,.25,4),frame=14;
  const fit=(width,height)=>{
   const contentWidth=Math.min(width-frame,(height-frame)*aspect);
   return {width:contentWidth+frame,height:contentWidth/aspect+frame};
  };
  const desired=fit(maxWidth,maxHeight);
  const spaceRight=right-anchor.right-gap,spaceLeft=anchor.left-gap-left;
  const side=spaceRight>=desired.width?'right':spaceLeft>=desired.width?'left':null;
  if(side){
   return {left:side==='right'?anchor.right+gap:anchor.left-gap-desired.width,
    top:clamp(anchor.top,top,bottom-desired.height),...desired};
  }
  // A narrow viewport has more space above or below the anchor than beside it.
  const spaceBelow=bottom-anchor.bottom-gap,spaceAbove=anchor.top-gap-top;
  const below=spaceBelow>=spaceAbove;
  const available=Math.max(spaceBelow,spaceAbove);
  const size=fit(maxWidth,Math.min(maxHeight,Math.max(Math.min(180,maxHeight),available)));
  return {left:clamp(anchor.left+(anchor.width-size.width)/2,left,right-size.width),
   top:clamp(below?anchor.bottom+gap:anchor.top-gap-size.height,top,bottom-size.height),...size};
 }

 function create({scope,load,safeUrl}){
  const cache=new Map();
  let active=null,panel=null,timer=0,pointerType='';
  const targetOf=node=>node?.closest?.(selector)||null;
  const viewport=()=>({left:window.visualViewport?.offsetLeft||0,top:window.visualViewport?.offsetTop||0,
   width:window.visualViewport?.width||window.innerWidth,height:window.visualViewport?.height||window.innerHeight});
  const isCurrent=request=>active===request&&request.anchor.isConnected&&scope()===request.scope;

  function hide(){
   clearTimeout(timer);timer=0;
   if(active){active.anchor.removeAttribute('aria-describedby');active.anchor.setAttribute('aria-expanded','false');}
   active=null;
   if(panel){panel.hidden=true;panel.replaceChildren();panel.removeAttribute('data-loading');}
  }
  function ensurePanel(){
   if(panel)return panel;
   panel=document.createElement('div');
   panel.id='mt-creative-preview';panel.className='mt-creative-preview';panel.setAttribute('role','tooltip');panel.hidden=true;
   document.body.append(panel);
   return panel;
  }
  function positionPanel(request,ratio){
   const geometry=placement(request.anchor.getBoundingClientRect(),viewport(),ratio);
   for(const [property,value] of Object.entries(geometry))panel.style[property]=value+'px';
  }
  function displayImage(url,request){
   return new Promise(resolve=>{
    const img=new Image();
    img.alt='Prévia de '+request.anchor.dataset.adName;
    img.decoding='async';img.referrerPolicy='no-referrer';
    const timeout=setTimeout(()=>{img.onload=img.onerror=null;img.removeAttribute('src');resolve(false);},8000);
    img.onload=()=>{clearTimeout(timeout);if(isCurrent(request)){positionPanel(request,img.naturalWidth/img.naturalHeight);panel.replaceChildren(img);resolve(true);}else resolve(false);};
    img.onerror=()=>{clearTimeout(timeout);resolve(false);};
    img.src=url;
   });
  }
  function candidates(request){
   const {account,entity,creative}=request.anchor.dataset;
   if(!creative)return Promise.resolve([]);
   const key=JSON.stringify([request.scope,account,creative]);
   let entry=cache.get(key);
   if(!entry||entry.expires<=Date.now()){
    entry={expires:Date.now()+cacheTime};
    entry.task=Promise.resolve().then(()=>load({workspace:request.scope,account_id:account,entity_id:entity,creative_id:creative}))
     .then(result=>{
      const urls=result?.creative_id===creative&&Array.isArray(result.urls)?[...new Set(result.urls.map(safeUrl).filter(Boolean))]:[];
      if(!urls.length)entry.expires=Date.now()+30000;
      return urls;
     }).catch(()=>{entry.expires=Date.now()+30000;return [];});
    cache.set(key,entry);
    if(cache.size>80)cache.delete(cache.keys().next().value);
   }
   return entry.task;
  }
  async function show(request){
   if(!isCurrent(request)){if(active===request)hide();return;}
   const rect=request.anchor.getBoundingClientRect(),view=viewport();
   if(rect.width===0||rect.height===0||rect.right<=view.left||rect.bottom<=view.top||
    rect.left>=view.left+view.width||rect.top>=view.top+view.height){hide();return;}
   ensurePanel();
   const thumbnail=request.anchor.querySelector('img');
   positionPanel(request,thumbnail?.naturalWidth/thumbnail?.naturalHeight);
   panel.hidden=false;panel.dataset.loading='true';panel.dataset.mode=request.mode;
   request.anchor.setAttribute('aria-describedby',panel.id);request.anchor.setAttribute('aria-expanded','true');
   const fallback=safeUrl(thumbnail?.src);
   if(fallback){
    // The table thumbnail is already in the browser cache. Keep it visible
    // while loading and only replace it after the larger image is ready.
    const small=document.createElement('img');small.alt='Prévia de '+request.anchor.dataset.adName;
    small.referrerPolicy='no-referrer';small.decoding='async';
    small.onerror=()=>{if(isCurrent(request)&&panel.contains(small))panel.textContent=panel.hasAttribute('data-loading')?'Carregando prévia…':'Prévia indisponível';};
    small.src=fallback;panel.replaceChildren(small);
   }else panel.textContent='Carregando prévia…';
   const urls=await candidates(request);
   for(const url of urls){
    if(!isCurrent(request))return;
    if(url!==fallback&&await displayImage(url,request))break;
   }
   if(!isCurrent(request))return;
   if(!panel.querySelector('img'))panel.textContent='Prévia indisponível';
   panel.removeAttribute('data-loading');
  }
  function open(anchor,mode){
   if(active?.anchor===anchor)return;
   hide();
   const request={anchor,mode,scope:scope()};
   active=request;
   timer=setTimeout(()=>{timer=0;void show(request);},mode==='hover'?delay:0);
  }

  document.addEventListener('pointerover',event=>{
   if(event.pointerType==='touch')return;
   const anchor=targetOf(event.target);
   if(anchor&&!anchor.contains(event.relatedTarget))open(anchor,'hover');
  });
  document.addEventListener('pointerout',event=>{
   const anchor=targetOf(event.target);
   if(anchor&&active?.anchor===anchor&&active.mode==='hover'&&!anchor.contains(event.relatedTarget))hide();
  });
  document.addEventListener('pointerdown',event=>{
   pointerType=event.pointerType;
   if(active?.mode==='touch'&&panel?.contains(event.target))return;
   if(active&&active.anchor!==targetOf(event.target))hide();
  },true);
  document.addEventListener('click',event=>{
   if(active?.mode==='touch'&&panel?.contains(event.target)){hide();event.preventDefault();event.stopPropagation();return;}
   const anchor=targetOf(event.target);
   if(!anchor)return;
   const touch=event.pointerType==='touch'||pointerType==='touch'&&event.detail!==0;
   if(touch){
    if(active?.anchor===anchor&&active.mode==='touch')hide();else{hide();open(anchor,'touch');}
   }else if(!active)open(anchor,event.detail===0?'keyboard':'hover');
  });
  document.addEventListener('focusin',event=>{
   const anchor=targetOf(event.target);
   if(anchor?.matches(':focus-visible'))open(anchor,'keyboard');
  });
  document.addEventListener('focusout',event=>{
   if(active&&active.mode==='keyboard'&&targetOf(event.target)===active.anchor)hide();
  });
  document.addEventListener('keydown',event=>{if(event.key==='Escape')hide();});
  document.addEventListener('scroll',hide,true);
  document.addEventListener('pointercancel',hide,true);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)hide();});
  window.addEventListener('resize',hide);
  window.addEventListener('blur',hide);
  window.visualViewport?.addEventListener('resize',hide);
  window.visualViewport?.addEventListener('scroll',hide);
  return {hide,clear(){hide();cache.clear();}};
 }
 window.MagemindCreativePreview={create,placement};
})();
