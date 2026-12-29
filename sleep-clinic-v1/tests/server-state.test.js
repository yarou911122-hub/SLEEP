'use strict';
// Run the actual /api/state handler against an isolated, in-memory database
// stub. No real Neon URL, network, login or persistent data is used.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function makeHandler() {
  const dir = path.join(__dirname,'..');
  const now=Date.parse('2026-12-29T08:00:00Z');
  class TestDate extends Date {
    constructor(...args){super(...(args.length?args:[now]));}
    static now(){return now;}
  }
  let state, revision=1, staged, commitCount=0;
  const clone=value=>JSON.parse(JSON.stringify(value));
  const client={
    async query(sql,params){
      if(sql==='BEGIN'||sql==='COMMIT'||sql==='ROLLBACK')return {};
      if(sql.startsWith('SELECT revision'))return {rowCount:params[0]===revision?1:0};
      if(sql.includes('INSERT INTO public.cases')) return {};
      if(sql.startsWith('UPDATE public.sleep_clinic_demo_state')) {
        state=clone(staged); revision++;
        commitCount++;
        return {rows:[{revision}]};
      }
      throw new Error('Unexpected SQL in test');
    }, release(){}
  };
  let readinessState=2, annotationState='complete';
  const pool={on(){},connect:async()=>client,query:async(sql)=>{
    assert.equal(sql,'SELECT schema_version FROM public.sleep_clinic_demo_state WHERE id=1');
    if(readinessState==='error') throw Error('connection failed');
    return {rows:readinessState===null?[]:[{schema_version:readinessState}]};
  }};
  const db={
    read:async()=>({revision,data:clone(state)}),
    sync:async (client,next)=>{staged=clone(next);},
    metadata:next=>next
  };
  const context=vm.createContext({Date:TestDate,Intl,Buffer,console,process:{env:{DATABASE_URL:'mock-not-a-url'}},__dirname:dir});
  context.require=(id)=>{
    if(id==='pg')return {Pool:class {constructor(){return pool;}}};
    if(id==='./database')return db;
    if(id==='./database-comments')return {status:async()=>{if(annotationState==='error')throw Error('catalog error'); return {status:annotationState};}};
    if(id==='./js/model'||id==='./js/mock-data')return vm.runInContext(fs.readFileSync(path.join(dir,id+'.js'),'utf8'),context);
    return require(id);
  };
  const code=fs.readFileSync(path.join(dir,'server.js'),'utf8');
  const start=code.lastIndexOf('\nstart().catch(');
  assert.ok(start>0);
  vm.runInContext(code.slice(0,start)+'\nglobalThis.testHandler = handleState; globalThis.testReadiness = readiness;',context);
  state=clone(context.makeClinicSeed());
  return {
    get state(){return clone(state);}, get writes(){return commitCount;},
    setReadiness(value){readinessState=value;},
    setAnnotations(value){annotationState=value;},
    async ready(){
      let status,body;
      await context.testReadiness({writeHead(code){status=code;},end(data){body=JSON.parse(data);}});
      return {status,body};
    },
    async request(method,input,admin=false){
      let status,body;
      const req={method,headers:{'content-type':'application/json'},iterator:()=>[Buffer.from(JSON.stringify(input))]};
      const res={writeHead(code){status=code;},end(data){body=JSON.parse(data);}};
      await context.testHandler(req,res,admin);
      return {status,body};
    }
  };
}

test('API GET reports actual Taipei date but does not modify stored history or metadata',async()=>{
  const h=makeHandler(),before=h.state;
  const result=await h.request('GET');
  assert.equal(result.status,200);
  assert.equal(result.body.data.referenceDate,'2026-12-29');
  assert.deepEqual(result.body.data.visits,before.visits);
  assert.deepEqual(h.state,before);
  assert.equal(h.writes,0);
});

test('API rejects new past visits even if client submits old date, without writing anything',async()=>{
  const h=makeHandler(), data=h.state;
  data.visits.push({...data.visits[0],id:'NEW',date:'2026-11-25'});
  const result=await h.request('PUT',{data,revision:1},false);
  assert.equal(result.status,400);
  assert.match(result.body.error,/早於今天/);
  assert.equal(h.writes,0);
});

test('API allows unrelated updates with existing overdue rows, normalizes date and allows recording completion',async()=>{
  const h=makeHandler(), data=h.state;
  data.cases[0].note='虛構的更新測試';
  const result=await h.request('PUT',{data,revision:1},false);
  assert.equal(result.status,200);
  assert.equal(result.body.referenceDate,'2026-12-29');
  assert.equal(h.state.referenceDate,'2026-12-29');
  assert.deepEqual(h.state.visits,data.visits);
  const next=h.state;
  next.visits[0].status='已完成';
  const completion=await h.request('PUT',{data:next,revision:2},false);
  assert.equal(completion.status,200);
  assert.equal(h.state.visits[0].status,'已完成');
  assert.equal(h.writes,2);
});

test('API accepts intake metadata but preserves historical records', async()=>{
  const h=makeHandler(),data=h.state;
  data.caseDetails={'DEMO-001':{caseType:'睡眠健康 SHE',caseManager:'示範個管師',consultationDate:'2026-12-29'}};
  const result=await h.request('PUT',{data,revision:1});
  assert.equal(result.status,200);
  assert.deepEqual(h.state.caseDetails,data.caseDetails);
  assert.deepEqual(h.state.records,data.records);
  const invalid=h.state;invalid.caseDetails['DEMO-001'].consultationDate='2026-02-30';
  assert.equal((await h.request('PUT',{data:invalid,revision:2})).status,400);
  assert.equal(h.writes,1);
});


test('readiness verifies existing database schema and reports only a non-sensitive status',async()=>{
  const h=makeHandler(), before=h.state;
  assert.deepEqual(await h.ready(),{status:200,body:{ok:true,version:'2.7.4',database:'connected',annotations:{status:'complete'}}});
  h.setAnnotations('error');
  assert.deepEqual(await h.ready(),{status:200,body:{ok:true,version:'2.7.4',database:'connected',annotations:{status:'unverified'}}});
  for(const state of [null,1,'error']){
    h.setReadiness(state);
    assert.equal((await h.ready()).status,503);
  }
  assert.deepEqual(h.state,before);
  assert.equal(h.writes,0);
});
test('API saves existing archive metadata with original case and related records intact',async()=>{
  const h=makeHandler(), data=h.state;
  data.trashedIds=[data.cases[0].id];
  const result=await h.request('PUT',{data,revision:1});
  assert.equal(result.status,200);
  const next=h.state;
  next.cases.at(-1).note='虛構的更新測試';
  assert.equal((await h.request('PUT',{data:next,revision:2})).status,200);
  assert.deepEqual(h.state.trashedIds,data.trashedIds);
  assert.deepEqual(h.state.cases[0],data.cases[0]);
  assert.deepEqual(h.state.records,data.records);
});

test('paused forms reject direct API edits to assessments, associated tasks and contact records without writes',async()=>{
  const h=makeHandler(), original=h.state;
  for(const edit of [
    d=>{d.assessments[0].note='修改表單';},
    d=>{d.tasks.find(t=>t.assessmentId).status='已處理';},
    d=>{d.assessments.push({...d.assessments[0],id:'new-form'});},
    d=>{d.contacts.push({id:'FC1',caseId:d.cases[0].id,stage:3,type:'通知填寫表單',date:'2026-12-29',status:'已處理',note:'不應接受'});}
  ]){
    const data=h.state;edit(data);
    const result=await h.request('PUT',{data,revision:1});
    assert.equal(result.status,403);
    assert.match(result.body.error,/表單功能暫停/);
  }
  assert.deepEqual(h.state,original);
  assert.equal(h.writes,0);
  const data=h.state;data.cases[0].note='一般個案修改';
  const result=await h.request('PUT',{data,revision:1});
  assert.equal(result.status,200);
  assert.deepEqual(h.state.assessments,original.assessments);
  assert.deepEqual(h.state.tasks,original.tasks);
  assert.deepEqual(h.state.contacts,original.contacts);
});

test('API requires closure acknowledgement where work remains and leaves visits and tasks intact',async()=>{
  const h=makeHandler(),before=h.state,data=h.state,c=data.cases[0];
  c.status='已結案';
  let result=await h.request('PUT',{revision:1,data});
  assert.equal(result.status,400);
  assert.match(result.body.error,/請確認結案/);
  assert.deepEqual(h.state,before);
  assert.equal(h.writes,0);
  result=await h.request('PUT',{revision:1,data,confirmedClosures:[c.id]});
  assert.equal(result.status,200);
  assert.equal(h.state.cases[0].status,'已結案');
  assert.deepEqual(h.state.visits,before.visits);
  assert.deepEqual(h.state.tasks,before.tasks);
});

test('API rejects duplicate newly scheduled same-case visits even if requests bypass the form',async()=>{
  const h=makeHandler(),data=h.state;
  const slot={caseId:data.cases[0].id,date:'2027-01-05',time:'08:00',location:'虛構門診',status:'已安排'};
  data.visits.push({...slot,id:'NEW-1'},{...slot,id:'NEW-2'});
  const result=await h.request('PUT',{revision:1,data});
  assert.equal(result.status,400);
  assert.match(result.body.error,/相同日期及時間/);
  assert.equal(h.writes,0);
  data.visits.at(-1).caseId=data.cases[1].id;
  assert.equal((await h.request('PUT',{revision:1,data})).status,200);
});

test('API accepts a new booking in a formerly cancelled slot and rejects re-opening a conflicting cancellation',async()=>{
  const h=makeHandler(),data=h.state;
  const slot={caseId:data.cases[0].id,date:'2027-01-05',time:'09:00',location:'虛構門診',status:'已安排'};
  data.visits.push({...slot,id:'CANCELLED',status:'已取消'},{...slot,id:'BOOKED'});
  assert.equal((await h.request('PUT',{revision:1,data})).status,200);
  const next=h.state;next.visits.find(v=>v.id==='CANCELLED').status='已安排';
  const result=await h.request('PUT',{revision:2,data:next});
  assert.equal(result.status,400);
  assert.match(result.body.error,/相同日期及時間/);
  assert.equal(h.writes,1);
});
