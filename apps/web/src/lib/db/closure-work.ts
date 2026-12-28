/**
 * Production.completed is manufacturing readiness, not order closure.
 * Legacy ProductionStage DOSTAVKA/MONTAZH are checklist entries, not
 * independent proof of shipment/installation. Never manufacture timestamps.
 * Actual applicable records remain authoritative; no visits/shipments are
 * invented for orders which do not require them. Cancelled work is terminal
 * under the existing cancellation policy.
 */
type Status={status:string};
export function summarizeOrderWork(order:{Production:Status[];Delivery:Status[];Installation:Status[]}){
 const production=order.Production.filter(p=>!['completed','cancelled'].includes(p.status)).length;
 const delivery=order.Delivery.filter(d=>!['delivered','cancelled'].includes(d.status)).length;
 const installation=order.Installation.filter(i=>!['completed','cancelled'].includes(i.status)).length;
 return {production,delivery,installation,ready:production===0&&delivery===0&&installation===0};
}
