import {
    assertVersion,compare,conflict,distinct,find,forbid,save,
    type Actor,type Finding,type Material,type Report,type State,
} from '../model.js';
import { usablePhotos } from '../orders/intake.js';
import { activeSerials,setOf,splitsOf } from '../orders/combination.js';

interface EvidenceInput {
    id:string;
    seal:string;
    measuredMg:number;
    identifiedMaterial:Material;
    findings:Finding[];
}

export function submitReport(state:State,id:string,expected:number,data:EvidenceInput,actor:Actor,at:number) {
    const assigned=find(state.assignments,id,'assignment');
    const item=find(state.items,assigned.item,'item');
    const order=find(state.orders,item.order,'order');
    assertVersion(item.revision,expected);
    if (assigned.lab!==actor.id) {
        forbid('报告须由获指派机构提供');
    }
    if (assigned.state!=='working'||item.custodian!=='lab:'+actor.id||item.transfers.at(-1)!.at>at) {
        conflict('report_state','机构尚未领样或已提交报告');
    }
    if (item.intake?.seal!==data.seal) {
        conflict('seal_mismatch','检测报告的封条与入仓凭证不符');
    }
    if (Object.values(state.incidents).some(incident=>incident.assignment===id&&incident.state!=='closed')) {
        conflict('lab_incident','该次送检正在处理现场异常');
    }
    const unique=distinct(data.findings.map(r=>r.check),'duplicate_finding','检查项重复登记');
    const lab=find(state.labs,actor.id,'lab');
    if (unique.some(value=>!lab.checks.includes(value))) {
        forbid('超出机构登记的检测范围');
    }
    for (const row of data.findings) {
        usablePhotos(row.photos,order.policy.evidencePerFinding);
    }
    const reasons:string[]=[];
    const byCheck=new Map(data.findings.map(row=>[row.check,row]));
    for (const check of order.policy.required) {
        const result=byCheck.get(check);
        if (!result) {
            reasons.push('missing:'+check);
        } else if (result.outcome!=='pass') {
            reasons.push(result.outcome+':'+check);
        }
    }
    if (item.definition.material!==data.identifiedMaterial) {
        reasons.push('material_mismatch');
    }
    if (Math.abs(item.intake.weightMg-data.measuredMg)>order.policy.toleranceMg ||
        Math.abs(item.definition.weightMg-data.measuredMg)>order.policy.toleranceMg) {
        reasons.push('weight_mismatch');
    }
    const basis=assigned.basis;
    const split=basis?.membership==='separate'?basis.split:undefined;
    const report:Report={...data,item:assigned.item,assignment:id,lab:actor.id,at,
        conforms:!reasons.length,reasons,basis,split};
    save(state.reports,report.id,report);
    assigned.state='completed';
    assigned.reported=report.id;
    assigned.closedAt=at;
    item.reports.push(report.id);
    item.status=report.conforms?'inspected':'held';
    item.issue=report.conforms?undefined:reasons.join(',');
    item.revision+=1;
    return report;
}

/** Whether a returned report still matches the item's present configuration. */
export function reportBasisDrift(state:State,report:Report) {
    const split=splitsOf(state,report.item)[0];
    const set=setOf(state,report.item);
    const live=split?'separate':set?'set':'none';
    const basis=report.basis;
    if (!basis) {
        return {stale:false,basis:undefined,current:{membership:live}};
    }
    let stale=basis.membership!==live;
    if (!stale&&basis.membership==='separate'&&basis.split!==split?.id) {
        stale=true;
    }
    if (!stale&&basis.membership==='set') {
        const serials=set?activeSerials(state,set) as string[]:[];
        stale=!set||set.id!==basis.set||(basis.serials??[]).length!==serials.length
            ||(basis.serials??[]).some((seal,index)=>serials[index]!==seal);
    }
    return {stale,basis,current:{membership:live,set:set?.id,split:split?.id,
        serials:set?activeSerials(state,set) as string[]:undefined}};
}

export function labDesk(state:State,id:string,at:number,includeClosed:boolean) {
    const lab=find(state.labs,id,'lab');
    const entries=Object.values(state.assignments).filter(row=>row.lab===lab.id)
        .filter(row=>includeClosed||['working','created'].includes(row.state))
        .sort((a,b)=>a.due-b.due||compare(a.id,b.id));
    return {lab:lab.id,limit:lab.limit,assignments:entries.map(row=>{
        const item=find(state.items,row.item,'item');
        return {id:row.id,item:row.item,material:item.definition.material,state:row.state,
            seal:item.intake?.seal,overdue:row.due<=at&&['created','working'].includes(row.state),
            due:row.due,report:row.reported,revision:item.revision};
    })};
}
