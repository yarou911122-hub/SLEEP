'use strict';
// The UI runs in a small DOM/event harness and talks only to a mock API.
// No real Neon connection, account or patient data is used.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function harness() {
  const nodes = new Map(), events = {}, windowEvents = {}, ticks = [];
  let clock = Date.parse('2026-12-29T01:00:00Z'), hash = '#home', writes = 0;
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
      focus(){}, scrollIntoView(){},
      showModal(){this.open=true;},
      close(){if (this.open){this.open=false; for(const fn of this.listeners.close||[]) fn();}},
      elements:{password:{value:''}}
    };
    nodes.set(selector,node); return node;
  }
  const document = {querySelector:element, documentElement:{hasAttribute:()=>false}, get activeElement(){return element('#main');},
    addEventListener(name,fn){(events[name] ||= []).push(fn);}};
  const location = {get hash(){return hash;},set hash(value){if(value===hash)return;hash=value;for(const fn of windowEvents.hashchange||[])fn();}};
  const context = vm.createContext({document,location,Date:SimDate,Intl,crypto:globalThis.crypto,console,
    setInterval(fn){ticks.push(fn);},setTimeout(){return 1;},clearTimeout(){},
    addEventListener(name,fn){(windowEvents[name] ||= []).push(fn);},
    FormData:class {constructor(){return [['account','demo_admin'],['password','virtual-test-only']];}},
    fetch:async (url,opts)=>{
      if (url==='/api/login') return {ok:true,json:async()=>({token:'mock',user:{name:'測試人員',role:'系統管理員'}})};
      if (opts?.method==='PUT') {writes++; throw Error('Unexpected API write');}
      return {ok:true,json:async()=>({revision:1,data:state})};
    }
  });
  context.window=context;
  function run(file) {vm.runInContext(fs.readFileSync(path.join(__dirname,'..','js',file),'utf8'),context);}
  run('model.js');run('mock-data.js');
  const state=context.makeClinicSeed();
  state.visits[0].date='2026-12-30';
  state.tasks[0].due='2026-12-29';
  run('app.js');
  return {element,location,ticks, get writes(){return writes;}, setTime(value){clock=Date.parse(value);},
    async login(){await element('#login-form').listeners.submit[0]({preventDefault(){},currentTarget:element('#login-form')});},
    async click({href,action,id}){
      let prevented=false;
      const target={closest(selector){
        if(selector==='a[href^="#detail/"]'&&href) return {getAttribute:()=>href};
        if(selector==='[data-action]'&&action) return {dataset:{action,id}};
        return null;
      }};
      for(const fn of events.click||[]) await fn({target,preventDefault(){prevented=true;}});
      if(href&&!prevented) location.hash=href;
    }};
}

test('home date ignores stored demo date and refreshes across Taipei midnight', async ()=>{
  const h=harness(); await h.login();
  assert.match(h.element('#app').innerHTML,/2026-12-29/);
  assert.doesNotMatch(h.element('#main').innerHTML,/今日回診/);
  h.setTime('2026-12-29T16:00:00Z');
  h.ticks[0]();
  assert.match(h.element('#app').innerHTML,/2026-12-30/);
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
  assert.match(h.element('#detail-content').innerHTML,/處理提醒/);
  await h.click({action:'task',id:'T1'});
  const dialog=h.element('#editor');
  assert.equal(dialog.open,true);
  const sameRoute=dialog.innerHTML.match(/href="(#detail\/DEMO-001\/contact)">查看個案/)[1];
  await h.click({href:sameRoute});
  assert.equal(dialog.open,false);
  assert.equal(h.location.hash,sameRoute);
  assert.match(h.element('#detail-content').innerHTML,/LINE 聯繫進度/);
});

test('unconfigured assessment gives notice, never generates a false URL or saves data', async ()=>{
  const h=harness();await h.login();h.location.hash='#assessments';
  assert.match(h.element('#main').innerHTML,/連結尚未設定/);
  await h.click({action:'form-link-info',id:'A1'});
  const dialog=h.element('#editor');
  assert.equal(dialog.open,true);
  assert.match(dialog.innerHTML,/表單連結尚未設定/);
  assert.doesNotMatch(dialog.innerHTML,/https?:\/\/|copy-url|example\.invalid/);
  assert.equal(h.writes,0);
});
