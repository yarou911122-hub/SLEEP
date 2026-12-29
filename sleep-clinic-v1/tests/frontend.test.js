'use strict';
// The UI runs in a small DOM/event harness and talks only to a mock API.
// No real Neon connection, account or patient data is used.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function harness(role='系統管理員') {
  const nodes = new Map(), events = {}, windowEvents = {}, ticks = [];
  let clock = Date.parse('2026-12-29T01:00:00Z'), hash = '#home', writes = 0, formValues={}, lastPut;
  class SimDate extends Date {
    constructor(...args) { super(...(args.length ? args : [clock])); }
    static now() { return clock; }
  }
  function element(selector) {
    if (nodes.has(selector)) return nodes.get(selector);
    const node = {
      innerHTML:'', textContent:'', value:'', open:false, isConnected:true,
      classList:{add(){},remove(){}}, listeners:{},
      addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); },
      querySelector:element, querySelectorAll:()=>[],
      focus(){this.focused=true;}, scrollIntoView(){this.scrolled=true;},
      showModal(){this.open=true;},
      close(){if (this.open){this.open=false; for(const fn of this.listeners.close||[]) fn();}},
      elements:{password:{value:''},namedItem:(name)=>element('field:'+name)}
    };
    nodes.set(selector,node); return node;
  }
  const document = {querySelector:element, documentElement:{hasAttribute:()=>false}, get activeElement(){return element('#main');},
    addEventListener(name,fn){(events[name] ||= []).push(fn);}};
  const location = {get hash(){return hash;},set hash(value){if(value===hash)return;hash=value;for(const fn of windowEvents.hashchange||[])fn();}};
  const context = vm.createContext({document,location,Date:SimDate,Intl,crypto:globalThis.crypto,console,
    setInterval(fn){ticks.push(fn);},setTimeout(){return 1;},clearTimeout(){},
    addEventListener(name,fn){(windowEvents[name] ||= []).push(fn);},
    FormData:class {constructor(form){return form===element('#edit-form')?Object.entries(formValues):[['account','demo_admin'],['password','virtual-test-only']];}},
    fetch:async (url,opts)=>{
      if (url==='/api/login') return {ok:true,json:async()=>({token:'mock',user:{name:'測試人員',role}})};
      if (opts?.method==='PUT') {writes++; lastPut=JSON.parse(opts.body); throw Error('Mock API blocked write');}
      return {ok:true,json:async()=>({revision:1,data:state})};
    }
  });
  context.window=context;
  function run(file) {vm.runInContext(fs.readFileSync(path.join(__dirname,'..','js',file),'utf8'),context);}
  run('model.js');run('mock-data.js');
  const state=context.makeClinicSeed();
  state.visits[0].date='2026-12-30';
  state.tasks[0].due='2026-12-29';
  state.tasks.push({id:'T6',caseId:'DEMO-003',type:'一般聯繫',title:'未來追蹤事項',due:'2027-01-05',status:'待聯繫',result:''});
  state.visits.push({id:'OLD1',caseId:'DEMO-001',date:'2026-11-01',time:'08:30',location:'已完成門診',status:'已完成'});
  state.visits.push({id:'OLD2',caseId:'DEMO-001',date:'2026-11-02',time:'08:30',location:'已取消門診',status:'已取消'});
  state.visits.push({id:'LATE1',caseId:'DEMO-001',date:'2026-11-03',time:'08:30',location:'逾期待處理門診',status:'已安排'});
  state.contacts.push({id:'LC1',caseId:'DEMO-001',date:'2026-11-15',channel:'官方 LINE（人工）',type:'測試舊聯繫',status:'已處理',note:'舊聯繫內容',createdAt:'2026-11-15T00:00:00Z',createdBy:'測試人員'});
  run('app.js');
  return {element,location,ticks, get writes(){return writes;},get lastPut(){return lastPut;},
    async submitEditor(values){formValues=values;const form=element('#edit-form');await form.listeners.submit.at(-1)({preventDefault(){},currentTarget:form});}, setTime(value){clock=Date.parse(value);},
    async login(){await element('#login-form').listeners.submit[0]({preventDefault(){},currentTarget:element('#login-form')});},
    async click({href,action,id,taskId}){
      let prevented=false;
      const target={closest(selector){
        if(((selector==='a[href^="#detail/"]'&&href?.startsWith('#detail/'))||(selector==='a[href^="#line/"]'&&href?.startsWith('#line/')))) return {getAttribute:name=>name==='href'?href:name==='data-case-task'?taskId:null};
        if(selector==='[data-action]'&&action) return {dataset:{action,id}};
        return null;
      }};
      for(const fn of events.click||[]) await fn({target,preventDefault(){prevented=true;}});
      if(href&&!prevented) location.hash=href;
    }};
}

test('home date ignores stored demo date and refreshes across Taipei midnight', async ()=>{
  const h=harness(); await h.login();
  assert.match(h.element('#app').innerHTML,/2026-12-29 09:00:00/);
  assert.doesNotMatch(h.element('#app').innerHTML,/今日日期（台灣）/);
  assert.doesNotMatch(h.element('#main').innerHTML,/今日回診/);
  h.setTime('2026-12-29T16:00:00Z');
  h.ticks[0]();
  assert.match(h.element('#app').innerHTML,/2026-12-30 00:00:00/);
  assert.match(h.element('#main').innerHTML,/今日回診/);
  h.location.hash='#visits';
  assert.match(h.element('#main').innerHTML,/已逾期/);
  assert.equal(h.writes,0,'date refresh must not write to database');
});

test('查看個案 link routes from list and closes modal on identical hash', async ()=>{
  const h=harness();await h.login();h.location.hash='#cases';
  const list=h.element('#case-results').innerHTML;
  const href=list.match(/href="(#detail\/DEMO-001\/overview)">查看個案/)[1];
  await h.click({href});
  assert.equal(h.location.hash,href);
  assert.match(h.element('#main').innerHTML,/個案詳細資料/);
  assert.match(h.element('#detail-content').innerHTML,/基本資料/);
  h.location.hash='#detail/DEMO-001/contact';
  assert.equal(h.location.hash,'#detail/DEMO-001/line');
  assert.match(h.element('#detail-content').innerHTML,/處理提醒/);
  assert.equal(h.element('#case-line').scrolled,true);
  h.location.hash='#detail/DEMO-001/visits';
  await h.click({action:'task',id:'T1'});
  const dialog=h.element('#editor');
  assert.equal(dialog.open,true);
  const sameRoute=dialog.innerHTML.match(/href="(#detail\/DEMO-001\/visits)">查看個案/)[1];
  await h.click({href:sameRoute});
  assert.equal(dialog.open,false);
  assert.equal(h.location.hash,sameRoute);
  assert.match(h.element('#detail-content').innerHTML,/回診安排/);
  assert.equal(h.element('#case-visits').scrolled,true);
});

test('form operations are paused in LINE and existing data is read-only without fake links',async()=>{
  const h=harness();await h.login();h.location.hash='#assessments';
  assert.equal(h.location.hash,'#cases');
  assert.doesNotMatch(h.element('#app').innerHTML,/href="#assessments"/);
  h.location.hash='#detail/DEMO-001/assessment';
  assert.equal(h.location.hash,'#detail/DEMO-001/line');
  const html=h.element('#detail-content').innerHTML;
  assert.match(html,/通知填寫表單/);
  assert.match(html,/確認表單回覆/);
  assert.match(html,/待串接/);
  assert.doesNotMatch(html,/data-action="(?:new-assessment|notify-assessment|edit-assessment)"|https?:\/\//);
  await h.click({action:'new-assessment',id:'DEMO-001'});
  assert.equal(h.element('#editor').open,false);
  await h.click({action:'view-assessment',id:'A1'});
  assert.match(h.element('#editor').innerHTML,/表單紀錄（唯讀）/);
  assert.doesNotMatch(h.element('#editor').innerHTML,/<form|<input|<textarea|儲存/);
  h.element('#editor').close();
  await h.click({action:'notify-assessment',id:'A1'});
  assert.match(h.element('#editor').innerHTML,/表單紀錄（唯讀）/);
  assert.equal(h.writes,0);
});

test('manual intake entry and confirmation use the requested wording', async ()=>{
  const h=harness(); await h.login(); h.location.hash='#cases';
  assert.match(h.element('#main').innerHTML,/手動收案/);
  assert.doesNotMatch(h.element('#main').innerHTML,/新增個案/);
  await h.click({action:'new-case',id:''});
  const editor=h.element('#editor');
  assert.equal(editor.open,true);
  assert.match(editor.innerHTML,/手動收案/);
  assert.match(editor.innerHTML,/確認收案/);
  assert.match(editor.innerHTML,/模擬病歷號/);
  assert.match(editor.innerHTML,/收案日期/);
  for(const label of ['個案類別','睡眠健康 SHE','負責個管師','諮詢日期'])assert.match(editor.innerHTML,new RegExp(label));
  assert.equal(h.writes,0);
});

test('one case page shows basic info, active visits and LINE before collapsed history',async()=>{
  const h=harness();await h.login();h.location.hash='#detail/DEMO-001/overview';
  const main=h.element('#main').innerHTML;
  const html=h.element('#detail-content').innerHTML;
  assert.doesNotMatch(main,/class="tabs"|個案資料分頁/);
  assert.match(html,/負責個管師/);
  const positions=['基本資料','回診安排','LINE 聯繫進度','<details id="case-history"'].map(label=>html.indexOf(label));
  assert.ok(positions.every(i=>i>=0));
  assert.deepEqual(positions,[...positions].sort((a,b)=>a-b));
  const history=html.slice(positions[3]);
  const active=html.slice(0,positions[3]);
  assert.match(history,/^<details id="case-history" class="panel history-disclosure">/);
  assert.match(history,/已完成門診/);
  assert.match(history,/已取消門診/);
  assert.match(history,/既有諮詢紀錄/);
  assert.match(history,/舊聯繫內容/);
  assert.doesNotMatch(active,/已完成門診|已取消門診|舊聯繫內容|既有諮詢紀錄/);
  assert.match(active,/逾期待處理門診/);
  assert.match(active,/已逾期/);
  assert.match(active,/修改安排/);
  assert.match(active,/加入官方 LINE 並發送看診單/);
  assert.match(active,/回診前一天提醒/);
  const expected=html;
  h.location.hash='#detail/DEMO-001/followup';
  assert.equal(h.location.hash,'#detail/DEMO-001/overview');
  h.location.hash='#line/DEMO-001';
  assert.equal(h.location.hash,'#detail/DEMO-001/line');
  assert.equal(h.element('#detail-content').innerHTML,expected);
  h.location.hash='#detail/DEMO-001/visits';
  assert.equal(h.element('#detail-content').innerHTML,expected);
  assert.equal(h.writes,0);
});
test('existing confirmed form remains visible and read-only in LINE without invented questions',async()=>{
  const h=harness();await h.login();h.location.hash='#line/DEMO-004';
  assert.match(h.element('#detail-content').innerHTML,/已確認/);
  await h.click({action:'view-assessment',id:'A3'});
  assert.match(h.element('#editor').innerHTML,/表單紀錄（唯讀）/);
  assert.match(h.element('#editor').innerHTML,/2026-11-14/);
  assert.doesNotMatch(h.element('#editor').innerHTML,/<form|儲存/);
  assert.doesNotMatch(h.element('#editor').innerHTML,/近期平均每晚睡多久|約 6 小時/);
  assert.equal(h.writes,0);
});

test('form task opens the same LINE workflow',async()=>{
  const h=harness();await h.login();await h.click({action:'task',id:'T4'});
  const modal=h.element('#editor');
  const href=modal.innerHTML.match(/href="(#detail\/DEMO-001\/line)">查看聯繫進度/)[1];
  await h.click({href});
  assert.equal(h.location.hash,href);
  assert.equal(modal.open,false);
  assert.match(h.element('#detail-content').innerHTML,/通知填寫表單/);
  assert.equal(h.writes,0);
});

test('only three daily navigation pages and an admin-only settings entry remain',async()=>{
  for (const [role,expected] of [['系統管理員',['#home','#cases','#visits','#settings']],['個案管理員',['#home','#cases','#visits']]]) {
    const h=harness(role);await h.login();
    const nav=h.element('#app').innerHTML.match(/<nav aria-label="主要導覽">([\s\S]*?)<\/nav>/)[1];
    assert.deepEqual([...nav.matchAll(/href="([^"]+)"/g)].map(m=>m[1]),expected);
    assert.doesNotMatch(nav,/LINE 聯繫管理|#line/);
    h.location.hash='#line';
    assert.equal(h.location.hash,'#cases');
    const cases=h.element('#case-results').innerHTML;
    assert.match(cases,/下一步聯繫／待辦/);
    assert.match(cases,/聯繫 \d+ \/ 3 · 待辦 \d+ 件/);
    assert.match(cases,/逾期回診/);
    const href=cases.match(/href="(#detail\/DEMO-001\/line)">加入官方 LINE 並發送看診單/)[1];
    await h.click({href});
    assert.equal(h.location.hash,'#detail/DEMO-001/line');
    assert.match(h.element('#detail-content').innerHTML,/LINE 聯繫進度/);
    assert.equal(h.element('#case-line').scrolled,true);
    assert.match(h.element('#detail-content').innerHTML,/舊聯繫內容/);
    assert.equal(h.writes,0);
  }
});

test('homepage task link opens correct case section and existing task dialog in one click',async()=>{
  const h=harness();await h.login();
  const work=h.element('#worklist').innerHTML;
  const href=work.match(/href="(#detail\/DEMO-001\/line)" data-case-task="T4">查看紀錄/)[1];
  await h.click({href,taskId:'T4'});
  assert.equal(h.location.hash,href);
  assert.equal(h.element('#case-line').scrolled,true);
  assert.match(h.element('#detail-content').innerHTML,/LINE 聯繫進度/);
  assert.equal(h.element('#editor').open,true);
  assert.match(h.element('#editor').innerHTML,/追蹤睡眠評估填寫情況/);
  assert.match(h.element('#editor').innerHTML,/待正式表單串接/);
  assert.doesNotMatch(h.element('#editor').innerHTML,/data-action="task-assessment"|data-action="reopen"/);
  h.element('#editor').close();
  h.location.hash='#cases';
  h.location.hash=href;
  assert.equal(h.element('#editor').open,false,'a later plain case link must not reopen the task');
  assert.equal(h.writes,0);
});

test('clock ticks each second with Taipei time without rebuilding the active form',async()=>{
  const h=harness();await h.login();
  assert.match(h.element('#app').innerHTML,/今日日期 <strong><time id="header-clock"[^>]*>2026-12-29 09:00:00<\/time>/);
  h.location.hash='#cases';await h.click({action:'new-case',id:''});
  const editor=h.element('#editor'), before=editor.innerHTML, appBefore=h.element('#app').innerHTML;
  h.setTime('2026-12-29T01:00:01Z');h.ticks[0]();
  assert.equal(h.element('#header-clock').textContent,'2026-12-29 09:00:01');
  assert.equal(h.element('#header-clock').dateTime,'2026-12-29T01:00:01.000Z');
  assert.equal(h.element('#app').innerHTML,appBefore,'ordinary clock tick does not rebuild app');
  assert.equal(editor.open,true);
  assert.equal(editor.innerHTML,before);
  h.setTime('2026-12-29T16:00:00Z');h.ticks[0]();
  assert.equal(h.element('#header-clock').textContent,'2026-12-30 00:00:00');
  assert.equal(editor.innerHTML,before,'midnight must not discard unsaved form');
  assert.equal(h.element('#app').innerHTML,appBefore);
  editor.close();
  assert.match(h.element('#app').innerHTML,/2026-12-30 00:00:00/);
  assert.equal(h.writes,0);
});


test('top bar shows the live clock without the demo storage badge on all pages',async()=>{
  const h=harness();await h.login();
  for(const route of ['#home','#cases','#visits','#settings','#detail/DEMO-001/line']){
    h.location.hash=route;
    const header=h.element('#app').innerHTML.match(/<header class="topbar">([\s\S]*?)<\/header>/)[1];
    assert.match(header,/id="header-clock"/);
    assert.doesNotMatch(header,/假資料|Neon 保存|demo-label/);
  }
  assert.equal(h.writes,0);
  assert.match(h.element('#app').innerHTML,/僅供虛構資料操作驗收/);
});


test('home defaults to all incomplete tasks and orders actionable urgency before existing paused forms',async()=>{
  const h=harness();await h.login();
  const html=h.element('#worklist').innerHTML;
  assert.match(h.element('#main').innerHTML,/未完成待辦<\/span><strong>5<\/strong>/);
  assert.match(html,/class="count-label">5 件/);
  assert.match(html,/value="all" selected>全部日期/);
  assert.match(html,/已逾期/);
  assert.match(html,/今日到期/);
  assert.match(html,/尚未到期/);
  assert.match(html,/待串接/);
  const ids=[...html.matchAll(/data-case-task="([^"]+)"/g)].map(m=>m[1]);
  assert.deepEqual(ids,['T3','T1','T6','T2','T4']);
  assert.match(h.element('#main').innerHTML,/含暫停 2 件/);
  const filter=h.element('#task-range');
  for(const [value,wanted] of [['due',['T3','T1']],['today',['T1']],['future',['T6']],['all',ids]]){
    filter.listeners.change.at(-1)({target:{value}});
    const listed=[...h.element('#worklist').innerHTML.matchAll(/data-case-task="([^"]+)"/g)].map(m=>m[1]);
    assert.deepEqual(listed,wanted);
  }
  assert.equal(h.writes,0);
});


test('case editor warns only when closing unfinished work, preserves input and sends explicit confirmation',async()=>{
  const h=harness();await h.login();h.location.hash='#detail/DEMO-001/overview';
  await h.click({action:'edit-case',id:'DEMO-001'});
  const form=h.element('#edit-form'), field=form.elements.namedItem('status'), checkbox=form.elements.namedItem('confirmClose'), warning=h.element('#closure-warning');
  assert.equal(warning.hidden,true);
  assert.equal(checkbox.disabled,true);
  field.value='已結案';field.listeners.change.at(-1)();
  assert.equal(warning.hidden,false);
  assert.equal(checkbox.required,true);
  assert.match(h.element('#editor').innerHTML,/仍有 2 筆未完成回診、2 件未完成待辦（含 1 件待串接）/);
  const values={id:'DEMO-001',name:'測試個案 A',enrolled:'2026-11-14',status:'已結案',note:'保留輸入'};
  await h.submitEditor(values);
  assert.match(h.element('#form-error').textContent,/請確認結案/);
  assert.equal(h.writes,0);
  assert.equal(h.element('#editor').open,true);
  await h.submitEditor({...values,confirmClose:'on'});
  assert.equal(h.writes,1);
  assert.deepEqual(h.lastPut.confirmedClosures,['DEMO-001']);
  assert.equal(h.lastPut.data.cases[0].status,'已結案');
  assert.equal(h.lastPut.data.tasks.find(t=>t.id==='T1').status,'待聯繫');
  assert.equal(h.lastPut.data.visits.find(v=>v.id==='V1').status,'已安排');
  field.value='追蹤中';field.listeners.change.at(-1)();
  assert.equal(warning.hidden,true);
  assert.equal(checkbox.required,false);
});

test('duplicate visit error is shown in the same editor without saving or losing the form',async()=>{
  const h=harness();await h.login();h.location.hash='#detail/DEMO-001/visits';
  await h.click({action:'new-visit',id:'DEMO-001'});
  const dialog=h.element('#editor'), content=dialog.innerHTML;
  await h.submitEditor({date:'2026-12-30',time:'09:00',location:'示範門診一',status:'已安排'});
  assert.match(h.element('#form-error').textContent,/相同日期及時間/);
  assert.equal(h.writes,0);
  assert.equal(dialog.open,true);
  assert.equal(dialog.innerHTML,content);
});
