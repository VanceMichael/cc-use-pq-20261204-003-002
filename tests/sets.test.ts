import assert from 'node:assert/strict';
import test from 'node:test';
import { findings,photo,system,today } from './support.js';

// The merchant sells one necklace plus a detachable pair of earrings. The
// desk registers the components and the boundaries within which they may be
// separated, then certifies the combination or the permitted separate pieces.

async function register(app:Awaited<ReturnType<typeof system>>) {
    await app.pearlOrder(['neck','left','right']);
    return app.doIt('/sets',{id:'pair',order:'sale',label:'珍珠项链与一对耳坠',
        components:['neck','left','right'],separable:['left','right'],matching:'耳坠与项链色泽相配'},
        {role:'merchant',actor:'seller'});
}

async function receiveAll(app:Awaited<ReturnType<typeof system>>) {
    for (const id of ['neck','left','right']) {
        await app.doIt('/items/'+id+'/receive',{expected:1,label:'tag-'+id,appearance:'浅白椭圆',
            weightMg:8198,seal:'seal-'+id,photos:[photo(id+'-a'),photo(id+'-b')]});
    }
}

/** Runs one item through the lab; returns the revision after the return (6). */
async function inspect(app:Awaited<ReturnType<typeof system>>,id:string,from=2) {
    await app.doIt('/items/'+id+'/assign',{id:'job-'+id,expected:from});
    await app.doIt('/assignments/job-'+id+'/sample',{expected:from+1,seal:'seal-'+id,photos:[photo('out-'+id)]});
    await app.doIt('/assignments/job-'+id+'/report',{id:'rep-'+id,expected:from+2,seal:'seal-'+id,
        measuredMg:8201,identifiedMaterial:'pearl',findings:findings()},{role:'lab'});
    await app.doIt('/assignments/job-'+id+'/return',{expected:from+3,seal:'seal-'+id,
        photos:[photo('back-'+id)]},{role:'lab'});
    return from+4;
}

test('组合须逐一检查组件，套件证书要有当时并排拍摄的配对依据',async t=>{
    const app=await system(t);
    await app.defaults({limit:4});
    await register(app);
    await receiveAll(app);
    const view=await app.query('/sets/pair');
    assert.deepEqual(view.set.components,['neck','left','right']);
    assert.deepEqual(view.set.separable,['left','right']);
    assert.equal(view.check.fresh,false);
    for (const id of ['neck','left','right']) {
        await inspect(app,id);
    }
    const before=await app.query('/sets/pair');
    assert.deepEqual(before.active,['neck','left','right']);
    assert.ok(before.components.every((row:{status:string})=>row.status==='inspected'));
    // No side-by-side check yet, so a set certificate is refused.
    const missing=await app.call('/sets/pair/certificate',{id:'set-cert',expected:before.set.revision},{expect:409});
    assert.equal(missing.code,'set_check_stale');
    const check=await app.doIt('/sets/pair/checks',{id:'side-by-side',expected:before.set.revision,
        appearance:'耳坠与项链并排色泽一致',outcome:'pass',
        photos:[photo('side-neck'),photo('side-left'),photo('side-right')]});
    assert.deepEqual(check.serials,['seal-neck','seal-left','seal-right']);
    const certificate=await app.doIt('/sets/pair/certificate',{id:'set-cert',expected:before.set.revision+1});
    assert.deepEqual(certificate.components,['neck','left','right']);
    assert.deepEqual(certificate.serials,['seal-neck','seal-left','seal-right']);
    const read=await app.query('/set-certificates/set-cert');
    assert.equal(read.effective,true);
    assert.ok(read.components.every((row:{active:boolean})=>row.active));
    for (const id of ['neck','left','right']) {
        assert.equal((await app.query('/items/'+id)).item.setCertificate,'set-cert');
    }
});

test('组合证书不能只签收项链，整组也必须按原证书一并发运',async t=>{
    const app=await system(t);
    await app.defaults({limit:4});
    await register(app);
    await receiveAll(app);
    for (const id of ['neck','left','right']) {
        await inspect(app,id);
    }
    // A set certificate bumps every active component from 6 to 7.
    const set=await app.query('/sets/pair');
    const checks=await app.doIt('/sets/pair/checks',{id:'side-by-side',expected:set.set.revision,
        appearance:'三件并排色泽一致',outcome:'pass',photos:[photo('a'),photo('b'),photo('c')]});
    assert.deepEqual(checks.serials,['seal-neck','seal-left','seal-right']);
    // Re-observing the same composition after a sealed return is allowed.
    const again=await app.doIt('/sets/pair/checks',{id:'side-by-side-again',expected:set.set.revision+1,
        appearance:'同一构成再次并排',outcome:'pass',photos:[photo('a2'),photo('b2'),photo('c2')]});
    assert.deepEqual(again.serials,checks.serials);
    await app.doIt('/sets/pair/certificate',{id:'set-cert',expected:set.set.revision+2});
    const check=await app.query('/sets/pair');
    assert.ok(check.components.every((row:{status:string})=>row.status==='certified'));
    const only=await app.call('/waybills',{id:'neck-only',carrier:'truck',items:[{item:'neck',
        seal:'seal-neck',expected:7,photos:[photo('load-neck')]}]},{expect:409});
    assert.equal(only.code,'set_incomplete');
    const mixed=await app.call('/waybills',{id:'mixed',carrier:'truck',items:[
        {item:'neck',seal:'seal-neck',expected:7,photos:[photo('m1')]},
        {item:'left',seal:'seal-left',expected:7,photos:[photo('m2')]},
    ]},{expect:409});
    assert.equal(mixed.code,'set_incomplete');
    const bill=await app.doIt('/waybills',{id:'whole',carrier:'truck',
        items:app.piecesOf(['neck','left','right'],7)});
    assert.deepEqual(bill.setCertificates,['set-cert','set-cert','set-cert']);
    assert.deepEqual(bill.certificates,['set-cert','set-cert','set-cert']);
    await app.doIt('/waybills/whole/accept',{seals:['seal-neck','seal-left','seal-right']},{role:'carrier'});
    const proof=await app.query('/waybills/whole/proof');
    assert.deepEqual(proof.pieces.map((row:{issues:string[]})=>row.issues),[[],[],[]]);
    await app.doIt('/waybills/whole/deliver',{id:'delivery',recipient:'buyer',
        seals:['seal-neck','seal-left','seal-right']},{role:'carrier'});
    const health=await app.query('/desk/orders/sale/status');
    assert.equal(health.complete,true);
    assert.deepEqual(health.outstanding,[]);
    assert.equal(health.sets[0].releasable,false);
    assert.deepEqual(await app.query('/items/left/splits'),[]);
    assert.equal((await app.query('/desk/reconcile')).ok,true);
    assert.equal((await app.query('/desk/check-ledger')).ok,true);
    void today;
});

test('拆分只能在可拆范围且须同行的一对不能拆散，拆出后仍可追溯原组合影像',async t=>{
    const app=await system(t);
    await app.defaults({limit:4});
    await app.pearlOrder(['neck','left','right']);
    await app.doIt('/sets',{id:'pair',order:'sale',label:'项链与耳坠',
        components:['neck','left','right'],separable:['left','right'],matching:'色泽相配'},{role:'merchant'});
    await app.doIt('/sets/pair/declare',{expected:1,
        locked:[{members:['left','right'],reason:'一对耳坠只可成对拆出'}]},{role:'merchant'});
    await receiveAll(app);
    await app.doIt('/sets/pair/checks',{id:'pair-check',expected:2,appearance:'三件并排色泽一致',
        outcome:'pass',photos:[photo('v1'),photo('v2'),photo('v3')]});
    const off=await app.call('/sets/pair/splits',{id:'off',expected:3,components:['neck'],
        reason:'项链先送',photos:[photo('split-off')]},{role:'merchant',expect:409});
    assert.equal(off.code,'split_scope');
    const lone=await app.call('/sets/pair/splits',{id:'half',expected:3,components:['left'],
        reason:'左耳坠先送',photos:[photo('split-half')]},{role:'merchant',expect:409});
    assert.equal(lone.code,'locked_split');
    const split=await app.doIt('/sets/pair/splits',{id:'pair-out',expected:3,components:['left','right'],
        reason:'买家接受项链后送、耳坠成对先送',retained:['pearl-tone-match'],
        photos:[photo('split-pair')]},{role:'merchant'});
    assert.deepEqual(split.split.serialsBefore,['seal-neck','seal-left','seal-right']);
    assert.deepEqual(split.components.map((row:{id:string})=>row.id),['left','right']);
    const after=await app.query('/sets/pair');
    assert.deepEqual(after.active,['neck']);
    const history=await app.query('/items/left/splits');
    assert.equal(history.length,1);
    assert.deepEqual(history[0].set.components,['neck','left','right']);
    assert.deepEqual(history[0].stillActive,['neck']);
    assert.ok(history[0].split.photos.length>=1);
    // Split bumped the earrings from 2 to 3; the necklace stayed at 2.
    const leftEnd=await inspect(app,'left',3);
    await inspect(app,'right',3);
    await app.doIt('/items/left/certificate',{id:'cert-left',report:'rep-left',expected:leftEnd});
    await app.doIt('/items/right/certificate',{id:'cert-right',report:'rep-right',expected:leftEnd});
    const cert=await app.query('/certificates/cert-left/split');
    assert.equal(cert.split.id,'pair-out');
    // One earring certificate never stands in for its similar partner.
    const swapped=await app.call('/waybills',{id:'swap',carrier:'truck',items:[
        {item:'left',seal:'seal-left',expected:leftEnd+1,photos:[photo('l')]},
        {item:'right',seal:'seal-left',expected:leftEnd+1,photos:[photo('r')]},
    ]},{expect:409});
    assert.equal(swapped.code,'seal_mismatch');
    const earringBill=await app.doIt('/waybills',{id:'earrings',carrier:'truck',items:[
        {item:'left',seal:'seal-left',expected:leftEnd+1,photos:[photo('send-left')]},
        {item:'right',seal:'seal-right',expected:leftEnd+1,photos:[photo('send-right')]},
    ]});
    assert.deepEqual(earringBill.certificates,['cert-left','cert-right']);
    // The carrier cannot use the earring waybill to sign for the necklace.
    const misread=await app.call('/waybills/earrings/deliver',{id:'wrong',recipient:'buyer',
        seals:['seal-neck']},{role:'carrier',expect:409});
    assert.equal(misread.status,409);
    const health=await app.query('/desk/orders/sale/status');
    // Earrings are on the waybill but not yet delivered; the necklace is still owed.
    assert.deepEqual(health.outstanding,['left','neck','right']);
    assert.deepEqual(health.dispatched,['left','right']);
    assert.equal((await app.query('/desk/reconcile')).ok,true);
    assert.equal((await app.query('/desk/check-ledger')).ok,true);
});

test('组合配对未通过时不能拆出，报告早于拆分时拆出件不能沿用原结论',async t=>{
    const app=await system(t);
    await app.defaults({limit:4});
    await app.pearlOrder(['neck','left','right']);
    await app.doIt('/sets',{id:'pair',order:'sale',label:'项链与耳坠',
        components:['neck','left','right'],separable:['left','right'],matching:'色泽相配'},{role:'merchant'});
    await receiveAll(app);
    await app.doIt('/sets/pair/checks',{id:'failed',expected:1,appearance:'耳坠与项链色泽不一',
        outcome:'fail',photos:[photo('f1'),photo('f2'),photo('f3')]});
    const split=await app.call('/sets/pair/splits',{id:'split',expected:2,components:['left','right'],
        reason:'改作单只出售',photos:[photo('split')]},{role:'merchant',expect:409});
    assert.equal(split.code,'set_failed');
    await app.doIt('/sets/pair/checks',{id:'passed',expected:2,appearance:'重新并排比对一致',
        outcome:'pass',photos:[photo('p1'),photo('p2'),photo('p3')]});
    // The necklace is checked while all three components are still together.
    const end=await inspect(app,'neck');
    await app.doIt('/sets/pair/splits',{id:'split',expected:3,components:['left','right'],
        reason:'改作单只出售',photos:[photo('split')]},{role:'merchant'});
    const stage=await app.query('/items/neck');
    assert.equal(stage.item.status,'inspected');
    assert.equal(stage.reports[0].basis.membership,'set');
    assert.equal(stage.reports[0].basis.set,'pair');
    assert.equal(stage.reports[0].configuration.stale,true);
    assert.equal(stage.set,'pair');
    assert.equal(stage.reports[0].configuration.current.membership,'set');
    assert.deepEqual(stage.reports[0].configuration.current.serials,['seal-neck']);
    assert.equal(stage.item.revision,end);
    // Certifying it as a separate piece must wait for a fresh configuration.
    const late=await app.call('/items/neck/certificate',{id:'late',report:'rep-neck',expected:end},{expect:409});
    assert.equal(late.code,'report_configuration');
    // The counter sees the order still owes pieces.
    const health=await app.query('/desk/orders/sale/status');
    assert.deepEqual(health.outstanding,['left','neck','right']);
    assert.deepEqual(health.sets[0].active.map((row:{id:string})=>row.id),['neck']);
});

test('买家接受项链先送时，只把项链拆出并重新检查，耳坠仍属原组合待整对交付',async t=>{
    const app=await system(t);
    await app.defaults({limit:4});
    await app.pearlOrder(['neck','left','right']);
    // Necklace is explicitly in the separable range; the earrings are not.
    await app.doIt('/sets',{id:'pair',order:'sale',label:'项链与耳坠',
        components:['neck','left','right'],separable:['neck'],matching:'耳坠与项链色泽相配'},{role:'merchant'});
    await receiveAll(app);
    await app.doIt('/sets/pair/checks',{id:'whole',expected:1,appearance:'三件并排色泽一致',
        outcome:'pass',photos:[photo('w1'),photo('w2'),photo('w3')]});
    const split=await app.doIt('/sets/pair/splits',{id:'neck-out',expected:2,components:['neck'],
        reason:'买家接受项链先送',retained:['pearl-tone'],photos:[photo('split-neck')]},{role:'merchant'});
    assert.deepEqual(split.split.serialsBefore,['seal-neck','seal-left','seal-right']);
    const set=await app.query('/sets/pair');
    assert.deepEqual(set.active,['left','right']);
    // The necklace is now an ordinary piece; its old set-era pairing fact does
    // not certify it, so it is checked afresh and certified on its own.
    const end=await inspect(app,'neck',3);
    await app.doIt('/items/neck/certificate',{id:'cert-neck',report:'rep-neck',expected:end});
    const bill=await app.doIt('/waybills',{id:'neck-load',carrier:'truck',items:[
        {item:'neck',seal:'seal-neck',expected:end+1,photos:[photo('send-neck')]}]});
    assert.deepEqual(bill.certificates,['cert-neck']);
    assert.equal(bill.setCertificates,undefined);
    // The earrings remain a combination and cannot travel on the necklace's certificate.
    const mixed=await app.call('/waybills',{id:'mixed',carrier:'truck',items:[
        {item:'left',seal:'seal-left',expected:2,photos:[photo('s2')]},
    ]},{expect:409});
    assert.equal(mixed.code,'set_member_separate');
    const health=await app.query('/desk/orders/sale/status');
    // Necklace is in transit; the set still owes the pair.
    assert.deepEqual(health.outstanding,['left','neck','right']);
    assert.deepEqual(health.dispatched,['neck']);
    assert.deepEqual(health.sets[0].active.map((row:{id:string})=>row.id),['left','right']);
    // The original pairing photographs remain traceable after the split.
    const history=await app.query('/items/neck/splits');
    assert.equal(history[0].set.id,'pair');
    assert.deepEqual(history[0].stillActive,['left','right']);
    assert.equal(history[0].split.serialsBefore.includes('seal-left'),true);
});

test('撤销组合证书后组件回到已检状态，不能再凭组合证书出库',async t=>{
    const app=await system(t);
    await app.defaults({limit:4});
    await register(app);
    await receiveAll(app);
    for (const id of ['neck','left','right']) {
        await inspect(app,id);
    }
    const set=await app.query('/sets/pair');
    await app.doIt('/sets/pair/checks',{id:'whole',expected:set.set.revision,appearance:'三件并排一致',
        outcome:'pass',photos:[photo('r1'),photo('r2'),photo('r3')]});
    await app.doIt('/sets/pair/certificate',{id:'set-cert',expected:set.set.revision+1});
    app.set(today+1);
    await app.doIt('/set-certificates/set-cert/revoke',{expected:set.set.revision+2,reason:'配对影像待复核'});
    const revoke=await app.query('/set-certificates/set-cert');
    assert.equal(revoke.effective,false);
    for (const id of ['neck','left','right']) {
        const item=await app.query('/items/'+id);
        assert.equal(item.item.status,'inspected');
        assert.equal(item.item.setCertificate,undefined);
        assert.equal(item.item.revision,8);
    }
    const blocked=await app.call('/waybills',{id:'after',carrier:'truck',items:[
        {item:'neck',seal:'seal-neck',expected:8,photos:[photo('n')]},
        {item:'left',seal:'seal-left',expected:8,photos:[photo('l')]},
        {item:'right',seal:'seal-right',expected:8,photos:[photo('r')]},
    ]},{expect:409});
    assert.equal(blocked.code,'set_member_separate');
    assert.equal((await app.query('/desk/reconcile')).ok,true);
    // Attached members can only be certified through the combination.
    const attached=await app.call('/items/neck/certificate',{id:'cert-neck',report:'rep-neck',expected:8},{expect:409});
    assert.equal(attached.code,'set_member_certificate');
    assert.equal((await app.query('/items/neck')).item.status,'inspected');
});
