const CACHE_NAME='magemind-shell-20261223-4';
const SHELL=['./media-upload.js?v=20261202-1','./supabase/functions/media-files/image-format.js?v=20261202-1','./tracking-products.css?v=20261122-4','./tracking-products.js?v=20261223-1','./dashboard-appearance.css?v=20261130-1','./dashboard-appearance.js?v=20261202-1','./demand-workspace.js?v=20261121-3','./filter-ui.js?v=20261129-1','./mobile-app.js?v=20261121-3','./referral-program.css?v=20261122-3','./referral-program.js?v=20261122-3','./tracking-connections.js?v=20261223-1','./tracking-dashboard.js?v=20261223-1','./tracking-campaign-columns.js?v=20261126-1','./tracking-campaign-manager.js?v=20261130-6','./tracking-meta-editor.css?v=20261130-5','./tracking-meta-editor.js?v=20261202-1','./tracking-creative-preview.js?v=20261223-1','./tracking-native.js?v=20261223-4','./filter-ui.css?v=20261122-8','./product-ui.css?v=20261122-3','./product-ui.js?v=20261122-6','./tracking-dashboard.css?v=20261122-3','./mobile-shell.css?v=20261122-2','./mobile.css?v=20261121-1','./support-whatsapp.js?v=20261122-1','./tracking-native.css?v=20261223-3','./tracking-revenue-chart.js?v=20261121-1','./tracking-fees.js?v=20261217-1','./tracking-supabase.js?v=20261223-2','./oraculo.js?v=20261109-1','./oraculo.css?v=20261111-1','./oracle-icon.png','./app-accessibility.js?v=20261103-1','./demand-touch.js?v=20261103-1','./demand-touch.css?v=20261103-1','./mobile-inputs.css?v=20261103-1','./solution-scheduling.js?v=20261103-1','./solution-scheduling.css?v=20261103-1','./demand-capacity.js?v=20261103-1','./creative-deliveries.js?v=20261122-2','./creative-deliveries.css?v=20261122-2','./document-library.js?v=20261202-1','./document-library.css?v=20261103-1','./tracking-integration-health.js?v=20261223-1','./referral-capture.js?v=20261103-1','./about.html','./privacy.html','./data-deletion.html','./legal.css?v=20261103-1','./tracking-pilot-access.js?v=20261103-1','./app-scrollbars.css?v=20261103-1','./demand-detail.js?v=20261103-1','./demand-detail.css?v=20261103-1','./demand-workspace.css?v=20261103-1','./desktop-sidebar.js?v=20261103-1','./desktop-sidebar.css?v=20261103-1','./mobile-shell.js?v=20261122-2','./tracking-brands.js?v=20261129-1','./tracking-admin.js?v=20261223-1','./','./index.html','./partner-workspace.js','./partners.js','./partners.css','./auth.css?v=20261122-7','./goals.css','./goals.js?v=20261103-1','./tasks.js','./firewall-sessions.js','./security-rich-text.css','./security-rich-text.js','./app-core.js','./app-accessibility.js','./push-notifications.js','./manifest.webmanifest','./magemind-logo-transparent.png','./magemind-logo-192.png','./magemind-logo-512.png','./default-profile-avatar.png','./magemind-auth-creatives.webp'];

self.addEventListener('install',event=>{
  event.waitUntil(caches.open(CACHE_NAME).then(cache=>cache.addAll(SHELL)).then(()=>self.skipWaiting()));
});

self.addEventListener('activate',event=>{
  event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key!==CACHE_NAME).map(key=>caches.delete(key)))).then(()=>self.clients.claim()));
});

self.addEventListener('fetch',event=>{
  const request=event.request;
  if(request.method!=='GET') return;
  const url=new URL(request.url);
  if(url.origin!==self.location.origin) return;
  if(request.mode==='navigate'){
    const key=url.pathname==='/'||url.pathname==='/index.html'?'./index.html':request;
    event.respondWith(fetch(request).then(async response=>{
      if(response.ok){const cache=await caches.open(CACHE_NAME);await cache.put(key,response.clone());}
      return response;
    }).catch(async()=>await caches.match(key)||Response.error()));
    return;
  }
  event.respondWith(caches.match(request).then(cached=>cached||fetch(request).then(response=>{
    if(response.ok) caches.open(CACHE_NAME).then(cache=>cache.put(request,response.clone()));
    return response;
  })));
});

self.addEventListener('push',event=>{
  let payload={};
  try{ payload=event.data?.json()||{}; }catch(_){ payload={body:event.data?.text()||''}; }
  const compact=(value,max,fallback='')=>{
    const normalized=String(value||fallback).replace(/\s+/g,' ').trim();
    if(normalized.length<=max) return normalized;
    const sentences=normalized.match(/[^.!?]+[.!?]+/g)||[];
    let complete='';
    for(const sentence of sentences){
      const candidate=(complete+' '+sentence.trim()).trim();
      if(candidate.length>max) break;
      complete=candidate;
    }
    if(complete.length>=Math.floor(max*.4)) return complete;
    const slice=normalized.slice(0,max-1).trimEnd();
    const boundary=slice.lastIndexOf(' ');
    const cut=boundary>=Math.floor(max*.58)?slice.slice(0,boundary):slice;
    return cut.replace(/[\s.,;:!?-]+$/,'')+'…';
  };
  const title=compact(payload.title,28,'Magemind');
  const body=compact(payload.body,72);
  const options={
    body,icon:'./magemind-logo-192.png',badge:'./magemind-logo-192.png',
    tag:payload.notificationId?`magemind-${payload.notificationId}`:'magemind-general',
    renotify:false,data:{url:payload.url||'./',demandId:payload.demandId||null,workspaceId:payload.workspaceId||null,orderId:payload.orderId||null,integrationId:payload.integrationId||null},
  };
  event.waitUntil(self.registration.showNotification(title,options));
});

self.addEventListener('notificationclick',event=>{
  event.notification.close();
  const data=event.notification.data||{};
  event.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(async clients=>{
    for(const client of clients){
      if('focus' in client){
        await client.focus();
        if(data.workspaceId) client.postMessage({type:'OPEN_TRACKING_ORDER',workspaceId:data.workspaceId,orderId:data.orderId,integrationId:data.integrationId});
        else if(data.demandId) client.postMessage({type:'OPEN_DEMAND',demandId:data.demandId});
        return;
      }
    }
    return self.clients.openWindow(data.url||'./');
  }));
});
