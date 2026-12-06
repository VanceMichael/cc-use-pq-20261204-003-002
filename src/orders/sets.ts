import {
    assertVersion,compare,conflict,distinct,find,forbid,invalid,save,
    type Actor,type Photo,type SetCertificate,type SetCheck,type SetDeclaration,type Split,type State,
} from '../model.js';
import { usablePhotos } from './intake.js';
import {
    activeComponents,activeSerials,currentSetCheck,latestCheck,lockedClosure,splitsOf,
} from './combination.js';
import { fingerprint } from '../store/journal.js';

const APPEARANCE='pair_appearance';
const MATCHING_REMAINS='matching';

function ownedSet(state:State,id:string,actor:Actor) {
    const set=find(state.sets,id,'set');
    const order=find(state.orders,set.order,'order');
    if (order.merchant!==actor.id) {
        forbid('只有原商家可以声明或修改组合');
    }
    return {set,order};
}

/** Registers components and the boundaries within which the counter may separate them. */
export function declareSet(state:State,data:{
    id:string;order:string;label:string;components:string[];separable:string[];matching:string;
},actor:Actor,at:number) {
    if (Object.hasOwn(state.sets,data.id)) {
        conflict('existing_id','组合编号已经使用：'+data.id);
    }
    const order=find(state.orders,data.order,'order');
    if (order.merchant!==actor.id) {
        forbid('只有原商家可以声明组合');
    }
    if (order.items.some(key=>state.items[key].status!=='expected')) {
        conflict('set_order_started','组合须在实物入场前登记');
    }
    if (Object.values(state.sets).some(row=>row.order===order.id)) {
        conflict('order_has_set','订单已登记过组合，不能重复登记');
    }
    distinct(data.components,'duplicate_component','组合内实物编号重复');
    distinct(data.separable,'duplicate_separable','可拆范围重复');
    if (data.components.length<2) {
        invalid('set_size','组合至少包含两件实物');
    }
    if (data.components.some(key=>!order.items.includes(key))) {
        invalid('set_member','组合组件必须属于同一订单');
    }
    if (data.separable.some(key=>!data.components.includes(key))) {
        invalid('separable_member','可拆范围只能列出组合内实物');
    }
    if (data.components.length===data.separable.length) {
        invalid('fully_separable','不能把组合的全部组件都声明为可单独拆出');
    }
    const record:SetDeclaration={id:data.id,order:order.id,label:data.label,components:data.components,
        separable:data.separable,locked:[],matching:data.matching,createdBy:actor.id,createdAt:at,revision:1};
    save(state.sets,record.id,record);
    return record;
}

/** Records which components the merchant promised to travel together. */
export function amendSet(state:State,id:string,data:{
    expected:number;separable?:string[];locked?:{members:string[];reason:string}[];matching?:string;
},actor:Actor) {
    const {set}=ownedSet(state,id,actor);
    assertVersion(set.revision,data.expected);
    const started=set.components.some(key=>state.items[key].status!=='expected');
    if (started&&data.separable!==undefined) {
        conflict('set_started','实物开始办理后不能再改可拆范围');
    }
    if (data.separable!==undefined) {
        distinct(data.separable,'duplicate_separable','可拆范围重复');
        if (data.separable.some(key=>!set.components.includes(key))) {
            invalid('separable_member','可拆范围只能列出组合内实物');
        }
        if (data.separable.length===set.components.length) {
            invalid('fully_separable','不能把组合的全部组件都声明为可单独拆出');
        }
    }
    if (data.separable!==undefined) {
        set.separable=data.separable;
    }
    if (data.locked!==undefined) {
        set.locked=data.locked.map(group=>{
            distinct(group.members,'duplicate_locked','须同行组件重复');
            if (!group.members.length||group.members.some(key=>!set.components.includes(key))) {
                invalid('locked_member','须同行约定只能列出组合内实物');
            }
            return {...group};
        });
    }
    if (data.matching!==undefined) {
        set.matching=data.matching;
    }
    set.revision+=1;
    return set;
}

/** Compares the original components side by side; only that evidence supports matching. */
export function compareComponents(state:State,id:string,data:{
    id:string;expected:number;appearance:string;outcome:'pass'|'fail'|'uncertain';photos:Photo[];
},actor:Actor,at:number) {
    const set=find(state.sets,id,'set');
    assertVersion(set.revision,data.expected);
    if (Object.hasOwn(state.setChecks,data.id)) {
        conflict('existing_id','检验编号已经使用：'+data.id);
    }
    if (at<set.createdAt) {
        invalid('set_time','配对检验时间早于组合登记');
    }
    const active=activeComponents(state,set);
    if (active.length<2) {
        invalid('set_exhausted','组合已拆剩不足两件，无须再配对检验');
    }
    for (const key of active) {
        const item=find(state.items,key,'item');
        if (item.custodian!=='desk'||!item.intake) {
            conflict('set_not_desk','只有全部组件同在柜台保管时才能配对检验');
        }
    }
    usablePhotos(data.photos,active.length);
    const row:SetCheck={id:data.id,set:set.id,serials:activeSerials(state,set) as string[],
        appearance:data.appearance,photos:data.photos,outcome:data.outcome,at,by:actor.id};
    save(state.setChecks,row.id,row);
    set.revision+=1;
    return row;
}

/** Separates allowed components from the combination at the counter. */
export function splitSet(state:State,id:string,data:{
    id:string;expected:number;components:string[];reason:string;retained:string[];recheck:string[];
    photos:Photo[];
},actor:Actor,at:number) {
    if (Object.hasOwn(state.splits,data.id)) {
        conflict('existing_id','拆分编号已经使用：'+data.id);
    }
    const set=find(state.sets,id,'set');
    assertVersion(set.revision,data.expected);
    distinct(data.components,'duplicate_split','拆分组件重复');
    if (!data.components.length) {
        invalid('split_size','拆分须列明组件');
    }
    const active=activeComponents(state,set);
    if (data.components.some(key=>!set.separable.includes(key)||!active.includes(key))) {
        conflict('split_scope','拆分组件不在声明的可拆范围或已拆出');
    }
    for (const key of data.components) {
        if (lockedClosure(state,set,key).length>1&&!lockedClosure(state,set,key)
            .every(member=>data.components.includes(member))) {
            conflict('locked_split','该组件与其余组件约定须同行，不能单独拆出');
        }
    }
    if (data.components.length>=active.length) {
        invalid('split_rest','不能一次拆出组合的全部剩余组件');
    }
    if (latestCheck(state,set.id)?.outcome==='fail') {
        conflict('set_failed','原组合配对检验未通过，拆出后不能据此单独出证');
    }
    for (const key of data.components) {
        const item=find(state.items,key,'item');
        if (item.setCertificate&&state.setCertificates[item.setCertificate]?.revokedAt===undefined) {
            conflict('split_certificate','该件仍由组合证书覆盖，须先撤销组合证书才能拆出');
        }
        if (item.custodian!=='desk'||!item.intake) {
            conflict('split_not_desk','拆分组件须在柜台保管');
        }
        if (item.certificate&&state.certificates[item.certificate]?.revokedAt===undefined) {
            conflict('split_certified','已单独出证的组件须先撤证，才能拆回组合状态');
        }
        if (!['received','held'].includes(item.status)) {
            conflict('split_state','拆分组件须尚未进入本次检测流程');
        }
    }
    usablePhotos(data.photos,1);
    const serialsBefore=activeSerials(state,set) as string[];
    const check=latestCheck(state,set.id);
    const split:Split={id:data.id,set:set.id,components:data.components,reason:data.reason,
        setRevision:set.revision,serialsBefore,retained:data.retained,
        recheck:data.recheck.length?data.recheck:[APPEARANCE,MATCHING_REMAINS],
        photos:data.photos,at,by:actor.id};
    save(state.splits,split.id,split);
    set.revision+=1;
    for (const key of data.components) {
        const item=find(state.items,key,'item');
        item.status='received';
        item.issue='由组合 '+set.id+' 拆出：'+data.reason;
        item.revision+=1;
    }
    const warning=check?undefined:'组合从未做过配对检验，拆出的组件不能引用套件外观结论';
    return {split,set,components:data.components.map(key=>({id:key,retained:split.retained,
        recheck:split.recheck,serialsBefore})),...(warning?{warning}:{})};
}

/** What still holds for each piece of an item that left its original set. */
export function splitHistory(state:State,itemId:string) {
    return splitsOf(state,itemId).map(split=>{
        const set=find(state.sets,split.set,'set');
        return {split,set:{id:set.id,label:set.label,matching:set.matching,components:set.components},
            stillActive:activeComponents(state,set)};
    });
}

/**
 * Set-level certificate. Only issued when every remaining component has its
 * own passing report gathered while the combination was whole, and the
 * side-by-side appearance check is fresh for the current composition.
 */
export function issueSetCertificate(state:State,id:string,expected:number,certificateId:string,actor:Actor,at:number) {
    const set=find(state.sets,id,'set');
    const order=find(state.orders,set.order,'order');
    assertVersion(set.revision,expected);
    if (Object.hasOwn(state.setCertificates,certificateId)) {
        conflict('existing_id','组合证书编号已经使用：'+certificateId);
    }
    const active=activeComponents(state,set);
    if (active.length<2) {
        invalid('set_exhausted','已无两个以上组件，组合证书须逐件办理');
    }
    for (const key of active) {
        const item=find(state.items,key,'item');
        if (item.custodian!=='desk'||!['inspected','certified'].includes(item.status)) {
            conflict('set_component_state','组合组件须各自归仓且最新报告合格');
        }
        const report=find(state.reports,item.reports.at(-1)!,'report');
        const certificate=item.certificate?find(state.certificates,item.certificate,'certificate'):undefined;
        if (!report||!report.conforms||report.seal!==item.intake?.seal
            ||(certificate&&(certificate.revokedAt!==undefined||certificate.serial!==item.intake?.seal))) {
            conflict('set_component_certificate','组合组件报告未通过、封条不符或证书已撤销');
        }
        if (report.split!==undefined||report.basis?.membership==='separate') {
            conflict('set_component_separate','组件报告依据拆出状态，不能组成原组合证书');
        }
        if (report.basis?.membership==='set'&&report.basis.set!==set.id) {
            conflict('set_component_foreign','组件报告依据另一组合');
        }
    }
    const {check,fresh}=currentSetCheck(state,set);
    if (!check||!fresh) {
        conflict('set_check_stale','须在组件齐全时重新拍摄配对外观');
    }
    const serials=activeSerials(state,set) as string[];
    const document:SetCertificate={id:certificateId,set:set.id,order:order.id,policy:order.policy.id,
        components:active,serials,check:check.id,
        evidenceDigest:fingerprint({set:set.id,serials,check,
            reports:active.map(key=>state.items[key].reports.at(-1)),
            certificates:active.map(key=>state.items[key].certificate)}),
        issuedAt:at,issuedBy:actor.id};
    save(state.setCertificates,document.id,document);
    for (const key of active) {
        const item=state.items[key];
        item.setCertificate=document.id;
        if (item.status==='inspected') {
            item.status='certified';
        }
        item.revision+=1;
    }
    set.revision+=1;
    return document;
}

export function revokeSetCertificate(state:State,id:string,expected:number,reason:string,at:number) {
    const document=find(state.setCertificates,id,'set_certificate');
    const set=find(state.sets,document.set,'set');
    assertVersion(set.revision,expected);
    if (document.revokedAt!==undefined) {
        conflict('set_certificate_revoked','组合证书已撤销');
    }
    document.revokedAt=at;
    document.revokeReason=reason;
    for (const key of document.components) {
        const item=state.items[key];
        if (item.setCertificate===id) {
            item.setCertificate=undefined;
            item.issue=reason;
            if (item.status==='certified') {
                const own=item.certificate?state.certificates[item.certificate]:undefined;
                item.status=own&&own.revokedAt===undefined?'certified':'inspected';
            }
            item.revision+=1;
        }
    }
    set.revision+=1;
    return document;
}

export function setView(state:State,id:string,actor:Actor) {
    const set=find(state.sets,id,'set');
    const order=find(state.orders,set.order,'order');
    if (actor.role==='merchant'&&order.merchant!==actor.id) {
        forbid('不能读取其他商家的组合');
    }
    if (!['merchant','desk'].includes(actor.role)) {
        forbid('组合资料仅供原商家与柜台查看');
    }
    const {check,fresh}=currentSetCheck(state,set);
    return {set,order:order.id,components:set.components.map(key=>{
        const item=find(state.items,key,'item');
        const split=splitsOf(state,key)[0];
        return {id:key,seal:item.intake?.seal,status:item.status,revision:item.revision,custodian:item.custodian,
            attached:!split,split:split?.id,setCertificate:item.setCertificate};
    }),active:activeComponents(state,set),locked:set.locked,check:{latest:check??null,fresh},
        splits:Object.values(state.splits).filter(row=>row.set===set.id)
            .sort((a,b)=>a.at-b.at||compare(a.id,b.id)),
        certificates:Object.values(state.setCertificates).filter(row=>row.set===set.id)
            .sort((a,b)=>a.issuedAt-b.issuedAt||compare(a.id,b.id))};
}

export function setIndex(state:State,actor:Actor) {
    if (actor.role!=='desk'&&actor.role!=='merchant') {
        forbid('仅柜台或商家可查询组合');
    }
    return Object.values(state.sets).filter(row=>actor.role==='desk'||state.orders[row.order].merchant===actor.id)
        .sort((a,b)=>a.createdAt-b.createdAt||compare(a.id,b.id)).map(row=>({
            id:row.id,order:row.order,label:row.label,components:row.components,separable:row.separable,
            active:activeComponents(state,row).length,
        }));
}
