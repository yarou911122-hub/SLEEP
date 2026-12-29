'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
require('../js/model');
require('../js/mock-data');
const M = globalThis.ClinicModel;
const seed = globalThis.makeClinicSeed;

test('Taipei midnight: UTC afternoon changes date even on a UTC host', () => {
  assert.equal(M.todayTaipei(new Date('2026-12-28T15:59:59Z')), '2026-12-28');
  assert.equal(M.todayTaipei(new Date('2026-12-28T16:00:00Z')), '2026-12-29');
  assert.equal(M.todayTaipei(new Date('2026-12-31T16:00:00Z')), '2027-01-01');
});

test('reported 11/25 appointment is overdue on 12/29, not today', () => {
  const state = seed();
  const visit = state.visits.find(v => v.id === 'V2');
  const today = '2026-12-29';
  assert.equal(M.visitStatus(visit, today), '已逾期');
  assert.equal(M.visitStatus({...visit, date: today}, today), '今日回診');
  assert.equal(M.visitStatus({...visit, date: '2026-12-30'}, today), '即將回診');
  assert.equal(M.visitStatus({...visit, status: '已完成'}, today), '已完成');
  assert.equal(M.visitStatus({...visit, status: '已取消'}, today), '已取消');
  state.referenceDate = today;
  assert.equal(M.nextVisit(state, visit.caseId), undefined);
  assert.ok(M.validate(state));
  assert.ok(state.visits.some(v => v.id === 'V2'));
  assert.ok(M.pending(state, 'all', 'due').some(t => t.id === 'T2'));
});

test('new and changed past scheduled visits rejected; existing history retained', () => {
  const original = seed().visits[1];
  const today = '2026-12-29';
  assert.throws(() => M.checkVisitSchedule(original, undefined, today), /早於今天/);
  assert.throws(() => M.checkVisitSchedule({...original, time: '10:45'}, original, today), /早於今天/);
  assert.doesNotThrow(() => M.checkVisitSchedule(original, {...original}, today));
  assert.doesNotThrow(() => M.checkVisitSchedule({...original, status: '已完成'}, undefined, today));
  assert.doesNotThrow(() => M.checkVisitSchedule({...original, status: '已取消'}, original, today));
  assert.doesNotThrow(() => M.checkVisitSchedule({...original, date: today}, original, today));
  assert.throws(() => M.checkVisitSchedule({...original, status:'其他'}, undefined, today), /確認回診/);
  assert.throws(() => M.checkVisitSchedule({...original, time:'99:00'}, undefined, today), /確認回診/);
});

test('saving historical records and upcoming appointments preserves reminder rules', () => {
  const state = seed();
  const today = M.todayTaipei();
  const yesterday = new Date(today + 'T12:00:00Z');
  yesterday.setUTCDate(yesterday.getUTCDate()-1);
  const past = yesterday.toISOString().slice(0,10);
  const values = {caseId:'DEMO-001', date:past, time:'10:00', location:'虛構門診', status:'已安排'};
  const before = M.clone(state);
  assert.throws(() => M.saveVisit(state, values, '測試'), /早於今天/);
  assert.deepEqual(state, before);
  M.saveVisit(state, {...values,status:'已完成'}, '測試');
  assert.equal(state.tasks.length, before.tasks.length);
  M.saveVisit(state, {...values,date:today}, '測試');
  const visit = state.visits.at(-1);
  const task = state.tasks.find(t => t.visitId === visit.id);
  assert.equal(task.due, past);
  M.saveVisit(state, {...visit,status:'已取消'}, '測試', visit.id);
  assert.equal(task.status, '已處理');
});

test('intake profiles preserve old records and validate added fields',()=>{
  const state=seed();
  const records=M.clone(state.records);
  const category='睡眠健康 SHE';
  const existing=state.cases[0];
  assert.ok(M.validate(state),'legacy state is valid');
  M.saveCase(state,{...existing,caseType:category,caseManager:' 虛構個管師 ',consultationDate:'2026-12-29'},'測試',existing.id);
  assert.deepEqual(state.caseDetails[existing.id],{caseType:category,caseManager:'虛構個管師',consultationDate:'2026-12-29'});
  assert.deepEqual(state.records,records);
  assert.ok(M.validate(state));
  M.saveCase(state,{...existing,note:'更新'},'測試',existing.id);
  assert.equal(state.caseDetails[existing.id].caseManager,'虛構個管師');
  const before=M.clone(state);
  assert.throws(()=>M.saveCase(state,{...existing,consultationDate:'2026-02-30'},'測試',existing.id),/諮詢日期/);
  assert.deepEqual(state,before);
  const newId=M.saveCase(state,{id:'DEMO-NEW',name:'新虛構個案',enrolled:'2026-12-29',status:'待初診'},'測試');
  assert.equal(state.caseDetails[newId].caseType,category);
  assert.equal(state.caseDetails[newId].caseManager,'');
  assert.ok(M.validate(state));
  const invalid=M.clone(state);invalid.caseDetails['DEMO-UNKNOWN']={caseType:category,caseManager:'',consultationDate:''};
  assert.equal(M.validate(invalid),false);
});
test('metadata retains intake profiles without a schema migration',()=>{
  const db=require('../database');
  const state=seed();
  M.saveCase(state,{...state.cases[0],caseType:'睡眠健康 SHE',caseManager:'示範個管',consultationDate:'2026-12-29'},'測試',state.cases[0].id);
  assert.deepEqual(db.metadata(state).caseDetails,state.caseDetails);
  assert.equal(Object.hasOwn(db.metadata(state),'cases'),false);
});
