import { compare,find,type State } from './model.js';
import { openHolds } from './release/certificate.js';
import { activeComponents,currentSetCheck,setStatus,splitsOf } from './orders/combination.js';

interface Action {item:string;action:string;source?:string;since:number}

/**
 * Set-level work. A combination whose members are all still attached must be
 * handled as a whole; once a member leaves (split) that member is ordinary.
 */
function setActions(state:State,id:string):Action[] {
    return Object.values(state.sets).filter(row=>row.order===id).flatMap(set=>{
        const active=activeComponents(state,set);
        if (active.length<2) {
            return [];
        }
        const rows:Action[]=[];
        const {fresh}=currentSetCheck(state,set);
        const members=active.map(key=>find(state.items,key,'item'));
        const coverage=active.map(key=>{
            const id=state.items[key].setCertificate;
            const document=id?state.setCertificates[id]:undefined;
            return document?.revokedAt===undefined?document?.id:undefined;
        });
        for (const bill of Object.values(state.waybills)) {
            const onBill=active.filter(key=>bill.items.includes(key));
            if (onBill.length&&onBill.length<active.length) {
                rows.push({item:onBill[0],action:'recall_partial_delivery',source:bill.id,since:bill.at});
            }
        }
        const atDesk=members.filter(item=>item.custodian==='desk'&&!splitsOf(state,item.definition.id).length);
        if (atDesk.length===members.length&&members.every(item=>item.status==='certified')&&
            coverage.some(value=>value===undefined)) {
            rows.push({item:members[0].definition.id,action:fresh?'issue_set_certificate':'repeat_pair_check',
                source:set.id,since:Math.max(...members.map(item=>item.transfers.at(-1)?.at??set.createdAt))});
        } else if (atDesk.length===members.length&&members.every(item=>item.status==='received')) {
            rows.push({item:atDesk[0].definition.id,action:'reattach_or_split',source:set.id,
                since:Math.max(...members.map(item=>item.transfers.at(-1)?.at??set.createdAt))});
        } else if (members.every(item=>!splitsOf(state,item.definition.id).length)&&
            members.some(item=>['assigned','inspected','held'].includes(item.status)||
                item.custodian?.startsWith('lab:'))) {
            rows.push({item:members[0].definition.id,action:'finish_member_checks',source:set.id,
                since:Math.max(...members.map(item=>item.transfers.at(-1)?.at??set.createdAt))});
        }
        return rows;
    });
}

function parts(state:State,id:string,now:number) {
    const order=find(state.orders,id,'order');
    const items=order.items.map(key=>{
        const item=find(state.items,key,'item');
        return {key,item,holds:openHolds(state,key),cert:item.certificate?state.certificates[item.certificate]:undefined};
    });
    const actions=items.flatMap(({key,item,cert,holds})=>{
        const labId=item.assignments.at(-1);
        const latest=labId?state.assignments[labId]:undefined;
        const incident=Object.values(state.incidents).find(row=>row.item===key&&row.state!=='closed');
        const bill=Object.values(state.waybills).find(row=>row.items.includes(key)&&row.rejectedAt===undefined);
        const receipt=bill?Object.values(state.deliveries).find(row=>row.waybill===bill.id):undefined;
        const rows:{item:string;action:string;source?:string;since:number}[]=[];
        if (cert?.revokedAt!==undefined&&bill){
            rows.push({item:key,action:receipt?'review_delivered':'stop_unconfirmed_delivery',source:cert.id,since:cert.revokedAt});
        }
        if (incident) {
            rows.push({item:key,action:incident.state==='reported'?'collect_incident_sample':'adjudicate_returned_sample',
                source:incident.id,since:incident.observedAt});
        }
        for (const hold of holds) {
            rows.push({item:key,action:'resolve_hold',source:hold.id,since:hold.openedAt});
        }
        if (latest&&['created','working'].includes(latest.state)&&latest.due<=now&&!incident) {
            rows.push({item:key,action:latest.state==='created'?'replace_unclaimed_assignment':'contact_lab',
                source:latest.id,since:latest.due});
        }
        if (!rows.length&&item.status==='held'&&item.custodian==='desk') {
            rows.push({item:key,action:'evaluate_return',source:item.reports.at(-1),since:item.transfers.at(-1)!.at});
        }
        return rows;
    });
    return {order,items,actions,setActions:setActions(state,id)};
}

export function orderHealth(state:State,id:string,now:number) {
    const {order,items,actions,setActions:setRows}=parts(state,id,now);
    const lookup=new Set(order.items);
    const activeWaybills=Object.values(state.waybills).filter(row=>row.rejectedAt===undefined&&row.items.some(key=>lookup.has(key)));
    const delivered=Object.values(state.deliveries).flatMap(row=>row.items.filter(entry=>lookup.has(entry.item)));
    const returned=items.filter(value=>value.item.status==='returned').map(value=>value.key);
    const incidents=[...actions,...setRows].sort((a,b)=>a.since-b.since||compare(a.item,b.item)||compare(a.action,b.action));
    const sets=Object.values(state.sets).filter(row=>row.order===id).map(set=>setStatus(state,set));
    const outstanding=items.filter(value=>!delivered.some(row=>row.item===value.key)
        &&!returned.includes(value.key)).map(value=>value.key);
    return {
        order:id,
        merchant:order.merchant,
        openedAt:order.openedAt,
        items:items.length,
        delivered:delivered.map(row=>row.item).sort(compare),
        returned,
        dispatched:activeWaybills.flatMap(row=>row.items.filter(key=>lookup.has(key))).sort(compare),
        outstanding:outstanding.sort(compare),
        sets,
        complete:delivered.length+returned.length===items.length&&!incidents.length,
        actions:incidents,
    };
}

export function operations(state:State,at:number,after:string|undefined,limit:number) {
    const results=Object.values(state.orders).filter(order=>!after||order.id>after)
        .sort((a,b)=>compare(a.id,b.id)).flatMap(order=>{
            const row=orderHealth(state,order.id,at);
            return row.actions.length?[row]:[];
        });
    return {results:results.slice(0,limit),next:results.length>limit?results[limit-1].order:null,
        issueOrders:results.length};
}
