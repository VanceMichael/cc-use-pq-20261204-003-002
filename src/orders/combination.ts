import {
    find,type Item,type SetCertificate,type SetCheck,type SetDeclaration,type State,
} from '../model.js';

/** Components still attached to the declared combination. */
export function activeComponents(state:State,set:SetDeclaration) {
    return set.components.filter(key=>!Object.values(state.splits).some(row=>row.set===set.id&&row.components.includes(key)));
}

/** The combination an item currently belongs to, if any. */
export function setOf(state:State,itemId:string):SetDeclaration|undefined {
    if (Object.values(state.splits).some(row=>row.components.includes(itemId))) {
        return undefined;
    }
    return Object.values(state.sets).find(row=>row.components.includes(itemId));
}

/** Every split that removed the given item, newest first. */
export function splitsOf(state:State,itemId:string) {
    return Object.values(state.splits).filter(row=>row.components.includes(itemId))
        .sort((a,b)=>b.at-a.at||(a.id<b.id?-1:a.id>b.id?1:0));
}

/** Whether the item was separated from a set before its current report was gathered. */
export function reportDescribedSplit(state:State,itemId:string,reportAt:number) {
    return splitsOf(state,itemId).find(split=>split.at<=reportAt);
}

/** Ordered physical fingerprints of the components still attached to a set. */
export function activeSerials(state:State,set:SetDeclaration) {
    return activeComponents(state,set).map(key=>find(state.items,key,'item').intake?.seal??null);
}

/** Seals as they stood just before a component left the set. */
export function serialsAtSplit(state:State,itemId:string) {
    const split=splitsOf(state,itemId)[0];
    if (!split) {
        return undefined;
    }
    const members=find(state.sets,split.set,'set').components;
    return {split,own:split.serialsBefore[members.indexOf(itemId)]??null};
}

export function latestSplit(state:State,setId:string) {
    const rows=Object.values(state.splits).filter(row=>row.set===setId);
    return rows.length?Math.max(...rows.map(row=>row.at)):undefined;
}

export function latestCheck(state:State,setId:string):SetCheck|undefined {
    return Object.values(state.setChecks).filter(row=>row.set===setId)
        .sort((a,b)=>a.at-b.at||(a.id<b.id?-1:a.id>b.id?1:0)).at(-1);
}

/** The active members that must leave the combination together with a component. */
export function lockedClosure(state:State,set:SetDeclaration,component:string) {
    const groups=set.locked.filter(group=>group.members.includes(component));
    if (!groups.length) {
        return [component];
    }
    const members=[...new Set(groups.flatMap(group=>group.members))];
    return activeComponents(state,set).filter(key=>members.includes(key));
}

/** Set certificate currently covering a component, when still effective. */
export function setCertificateOf(state:State,item:Item) {
    if (!item.setCertificate) {
        return undefined;
    }
    const document=state.setCertificates[item.setCertificate];
    return document&&document.revokedAt===undefined?document:undefined;
}

export function effectiveSetCertificate(state:State,id:string):SetCertificate|undefined {
    const document=state.setCertificates[id];
    return document&&document.revokedAt===undefined?document:undefined;
}

/** Whether every active component of a set is present in the given list. */
export function coversWholeSet(state:State,id:string,items:string[]) {
    const document=state.setCertificates[id];
    if (!document) {
        return false;
    }
    const active=activeComponents(state,find(state.sets,id===''?'':document.set,'set'));
    return active.length===document.components.length&&
        active.every((key,index)=>items.includes(key)&&document.components[index]===key);
}

export function currentSetCheck(state:State,set:SetDeclaration) {
    const check=latestCheck(state,set.id);
    const split=latestSplit(state,set.id);
    if (!check) {
        return {check:undefined,fresh:false};
    }
    const serials=activeSerials(state,set);
    const assembled=Math.max(split??0,...activeComponents(state,set)
        .map(key=>find(state.items,key,'item').transfers.at(-1)?.at??0),0);
    const fresh=check.outcome==='pass'&&check.serials.length===serials.length
        &&check.serials.every((seal,index)=>serials[index]===seal)&&check.at>=assembled;
    return {check,fresh};
}

/** Remaining work and releasable groups for a declared combination. */
export function setStatus(state:State,set:SetDeclaration) {
    const active=activeComponents(state,set);
    const members=active.map(key=>{
        const item=find(state.items,key,'item');
        const released=item.custodian?.startsWith('carrier:')||item.status==='shipped';
        return {id:key,seal:item.intake?.seal,status:item.status,custodian:item.custodian,
            certificate:item.certificate,released};
    });
    const {check,fresh}=currentSetCheck(state,set);
    const releasable=active.length>1&&fresh&&active.every(key=>{
        const item=find(state.items,key,'item');
        if (item.custodian!=='desk') {
            return false;
        }
        if (item.setCertificate) {
            const document=state.setCertificates[item.setCertificate];
            return document?.revokedAt===undefined;
        }
        const certificate=item.certificate?state.certificates[item.certificate]:undefined;
        return item.status==='certified'&&certificate?.revokedAt===undefined;
    });
    return {id:set.id,order:set.order,label:set.label,active:members,locked:set.locked,
        matching:set.matching,check:{latest:check??null,fresh},
        pending:members.filter(row=>!row.released).map(row=>row.id),
        releasable};
}
