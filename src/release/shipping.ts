import {
    assertVersion,conflict,distinct,find,forbid,invalid,save,
    type Actor,type Item,type Photo,type State,type Waybill,
} from '../model.js';
import { transfer,usablePhotos } from '../orders/intake.js';
import { reportBasisDrift } from '../lab/reports.js';
import {
    activeComponents,currentSetCheck,effectiveSetCertificate,setCertificateOf,setOf,
} from '../orders/combination.js';
import { activeCertificate,openHolds } from './certificate.js';

interface Piece {
    item:string;
    expected:number;
    seal:string;
    photos:Photo[];
}

export function papersForDispatch(state:State,item:Item,seal?:string) {
    const id=item.definition.id;
    if (item.setCertificate&&setCertificateOf(state,item)) {
        conflict('set_certificate_active','该件仍由组合证书覆盖，须与组合一同出库');
    }
    if (item.status!=='certified'||item.custodian!=='desk') {
        conflict('release_state','出库需要柜台保管且有现行证书的货品');
    }
    if (openHolds(state,id).length) {
        conflict('active_hold','货品处于复核冻结');
    }
    if (seal!==undefined&&item.intake?.seal!==seal) {
        conflict('seal_mismatch','出库扫描封条与原始封样不一致');
    }
    const certificate=activeCertificate(state,item);
    const report=state.reports[certificate.report];
    if (report&&reportBasisDrift(state,report).stale) {
        conflict('report_configuration','证书依据的组合状态已变化，须重新核对');
    }
    return certificate;
}

/**
 * Checks a dispatch line covered by a set certificate. The whole active
 * combination must be on the same waybill and the side-by-side appearance
 * check must still describe the present composition.
 */
function setLine(state:State,key:string,seal:string,ids:string[]) {
    const item=find(state.items,key,'item');
    const certificate=setCertificateOf(state,item);
    if (!certificate) {
        return undefined;
    }
    if (item.status!=='certified'||item.custodian!=='desk'||openHolds(state,key).length) {
        conflict('release_state','组合出库需要柜台保管且无冻结的组件');
    }
    const set=find(state.sets,certificate.set,'set');
    const active=activeComponents(state,set);
    if (!active.every(member=>ids.includes(member))) {
        conflict('set_incomplete','组合证书覆盖的全部组件须在同一运单发出');
    }
    const index=certificate.components.indexOf(key);
    if (index<0||certificate.serials[index]!==seal) {
        conflict('seal_mismatch','组合证书所列封条与出库扫描不符');
    }
    const {check,fresh}=currentSetCheck(state,set);
    if (!check||check.id!==certificate.check||!fresh) {
        conflict('set_check_stale','组合外观结论已被后续变动取代，须重新拍摄');
    }
    return certificate;
}

export function dispatch(state:State,id:string,carrier:string,pieces:Piece[],actor:Actor,at:number) {
    const ids=distinct(pieces.map(row=>row.item),'item_repeated','不能重复发放同一件货品');
    const selected=pieces.map(data=>{
        const item=find(state.items,data.item,'item');
        assertVersion(item.revision,data.expected);
        usablePhotos(data.photos,1);
        const destination=find(state.orders,item.order,'order').destination;
        const set=setCertificateOf(state,item);
        if (set) {
            return {data,item,destination,setCertificate:set,certificate:undefined};
        }
        if (setOf(state,data.item)) {
            conflict('set_member_separate','组合组件不能凭单件证书单独出库');
        }
        return {data,item,destination,setCertificate:undefined,
            certificate:papersForDispatch(state,item,data.seal)};    });
    const destination=selected[0].destination;
    if (selected.some(row=>row.destination!==destination)) {
        invalid('destination','同一个运单只支持送往同一个目的地');
    }
    for (const row of selected.filter(entry=>entry.setCertificate)) {
        setLine(state,row.data.item,row.data.seal,ids);
    }
    const waybill:Waybill={id,carrier,items:ids,
        certificates:selected.map(row=>(row.setCertificate??row.certificate!).id),
        seals:selected.map(row=>row.data.seal),destination,at};
    if (selected.some(row=>row.setCertificate)) {
        waybill.setCertificates=selected.map(row=>row.setCertificate?.id??null);
    }
    save(state.waybills,id,waybill);
    for (const row of selected) {
        transfer(row.item,'carrier:'+carrier,row.data.seal,row.data.photos,'released',actor,at);
        row.item.status='shipped';
    }
    return waybill;
}

export function accept(state:State,id:string,seals:string[],actor:Actor,at:number) {
    const row=find(state.waybills,id,'waybill');
    if (row.carrier!==actor.id) {
        forbid('承运人不同于柜台选择');
    }
    if (row.acceptedAt!==undefined||row.rejectedAt!==undefined||row.at>at) {
        conflict('waybill_state','运单已接收或业务时间无效');
    }
    if (distinct(seals,'seals_repeated','扫描封条重复').length!==row.seals.length
        || row.seals.some(seal=>!seals.includes(seal))) {
        conflict('waybill_seals','承运扫描不覆盖运单的全部封条');
    }
    const audited=new Set<string>();
    for (const [i,key] of row.items.entries()) {
        const item=find(state.items,key,'item');
        const setId=row.setCertificates?.[i]??null;
        const expected=setId??row.certificates[i];
        const matches=setId?item.setCertificate===setId:item.certificate===expected;
        if (item.status!=='shipped'||item.custodian!=='carrier:'+actor.id||!matches) {
            conflict('release_changed','运单中的实物状态已变更');
        }
        if (setId) {
            const document=effectiveSetCertificate(state,setId);
            if (!document||document.components[i]!==key) {
                conflict('set_certificate_inactive','组合证书已撤销或与运单实物不符');
            }
            if (!audited.has(setId)) {
                audited.add(setId);
                const {check,fresh}=currentSetCheck(state,find(state.sets,state.setCertificates[setId].set,'set'));
                if (!check||check.id!==document.check||!fresh) {
                    conflict('set_check_stale','组合外观结论已被后续变动取代');
                }
            }
        } else {
            activeCertificate(state,item);
        }
        if (openHolds(state,key).length) {
            conflict('active_hold','承运确认时出现冻结');
        }
    }
    row.acceptedAt=at;
    row.acceptedBy=actor.id;
    return row;
}

export function waybillView(state:State,id:string,actor:Actor) {
    const row=find(state.waybills,id,'waybill');
    if (actor.role!=='desk'&&(actor.role!=='carrier'||actor.id!==row.carrier)) {
        forbid('只有柜台和指定承运人可查阅该运单');
    }
    return {waybill:row,delivery:Object.values(state.deliveries).find(proof=>proof.waybill===id),
        certificates:row.certificates.map((key,index)=>{
            const setId=row.setCertificates?.[index]??null;
            if (setId) {
                const document=state.setCertificates[setId];
                return {id:key,set:setId,active:document?.revokedAt===undefined};
            }
            const document=find(state.certificates,key,'certificate');
            return {id:key,active:document.revokedAt===undefined};
        })};
}
