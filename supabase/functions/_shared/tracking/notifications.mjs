import {integrationNotification} from './integration-health.mjs';
export const notificationTitles=Object.freeze({pending:'Venda pendente!',sale:'Venda aprovada!',renewal:'Renovação aprovada!',refused:'Venda recusada!',cancelled:'Venda cancelada!',refund:'Venda estornada!',chargeback:'Chargeback registrado!',disputed:'Venda em disputa!',failure:'Integração requer atenção'});
export function notificationMessage(category,order={},hidden=false){
 if(category==='failure')return integrationNotification(order);
 const title=notificationTitles[category]||'Atualização do pedido';
 const value=['refund','chargeback'].includes(category)?order.refund_minor:order.gross_minor;
 const amount=!hidden&&value!=null&&order.currency?new Intl.NumberFormat('pt-BR',{style:'currency',currency:order.currency}).format(Number(value)/10**Number(order.amount_scale??2)):null;
 const body=hidden?'Valor oculto':amount?'Valor: '+amount:'';
 return {title,body:[body,order.integration_name].filter(Boolean).join(' · ')};
}
export function notificationPush(delivery,origin){
 const url=new URL('/',origin);url.searchParams.set('workspace',delivery.workspace_id);
 if(delivery.order_id)url.searchParams.set('order',delivery.order_id);else url.searchParams.set('tab','integrations');
 const order=Object.keys(delivery.order_snapshot||{}).length?delivery.order_snapshot:delivery.order;
 return {...notificationMessage(delivery.category,delivery.category==='failure'?{...delivery,...(order||{})}:order||{},delivery.preference?.hide_amount===true),notificationId:'tracking-'+delivery.id,workspaceId:delivery.workspace_id,orderId:delivery.order_id,integrationId:delivery.integration_id,url:url.href};
}
