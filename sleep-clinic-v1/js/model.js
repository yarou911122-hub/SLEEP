/* 資料操作集中在此；所有異動先做於副本，保存成功後才更新畫面。 */
(() => {
  'use strict';
  const clone = value => JSON.parse(JSON.stringify(value));
  const statuses = ['待聯繫', '等待回覆', '已處理'];
  const visitStates = ['已安排', '已完成', '已取消'];
  const taipeiFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit'
  });
  function todayTaipei(now = new Date()) {
    const parts = Object.fromEntries(taipeiFormatter.formatToParts(now).map(({type, value}) => [type, value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  }
  function visitStatus(visit, today = todayTaipei()) {
    if (visit.status !== '已安排') return visit.status;
    if (visit.date < today) return '已逾期';
    return visit.date === today ? '今日回診' : '即將回診';
  }

  // Existing overdue rows must survive unrelated edits. New or changed
  // appointments may not be scheduled in the past; historical records can
  // still be entered as completed/cancelled.
  function checkVisitSchedule(visit, original, today = todayTaipei()) {
    if (original && ['caseId', 'date', 'time', 'location', 'status'].every(key => visit[key] === original[key])) return;
    if (!validDate(visit.date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(visit.time) ||
        !visitStates.includes(visit.status) || typeof visit.location !== 'string' || !visit.location.trim()) {
      throw Error('請確認回診日期、時間、地點及狀態。');
    }
    if (visit.status === '已安排' && visit.date < today) {
      throw Error('回診日期早於今天，請改選今日或未來日期；若為歷史紀錄，請選擇已完成或已取消。');
    }
  }
  // Stop new duplicate appointments, but do not invalidate existing legacy
  // rows, cancelled history or a legitimate reschedule after cancellation.
  function checkVisitDuplicate(visit, original, visits) {
    if (visit.status==='已取消') return;
    const sameSlot=v=>v.caseId===visit.caseId && v.date===visit.date && v.time===visit.time;
    if(original && original.status!=='已取消' && sameSlot(original)) return;
    if(visits.some(v=>v.id!==visit.id && v.status!=='已取消' && sameSlot(v))) {
      throw Error('此個案已有相同日期及時間的回診紀錄，請修改既有安排，勿重複建立。');
    }
  }

  function closurePending(data, id) {
    const visits=data.visits.filter(v=>v.caseId===id && v.status==='已安排').length;
    const tasks=data.tasks.filter(t=>t.caseId===id && t.status!=='已處理');
    return {visits,tasks:tasks.length,paused:tasks.filter(formTaskPaused).length};
  }
  function checkCaseClosure(data,id,oldStatus,newStatus,confirmed) {
    if(newStatus!=='已結案'||oldStatus==='已結案') return false;
    const remaining=closurePending(data,id);
    if(!(remaining.visits||remaining.tasks)) return false;
    if(confirmed!==true) throw Error(`此個案仍有 ${remaining.visits} 筆未完成回診、${remaining.tasks} 件未完成待辦，請確認結案後仍保留這些事項。`);
    return true;
  }

  const validDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  const requireText = (value, label) => { if (typeof value !== 'string' || !value.trim()) throw Error(`請填寫${label}。`); return value.trim(); };
  const uid = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const caseExists = (data, id) => { if (!data.cases.some(c => c.id === id)) throw Error('找不到個案，請重新選取。'); };
  const audit = (data, actor, action, caseId) => data.audit.unshift({ id: uid(), actor, action, caseId, at: new Date().toISOString() });

  // Additional intake fields are kept in the existing JSONB state metadata.
  // Missing values are allowed for legacy cases; no names or dates are inferred.
  function validCaseDetails(data) {
    if (!Object.hasOwn(data,'caseDetails')) return true;
    const profiles=data.caseDetails;
    if (!profiles || typeof profiles !== 'object' || Array.isArray(profiles)) return false;
    return Object.entries(profiles).every(([id,p]) =>
      data.cases.some(c => c.id===id) && p && typeof p==='object' && !Array.isArray(p) &&
      ['', '睡眠健康 SHE'].includes(p.caseType) &&
      typeof p.caseManager==='string' && p.caseManager.length<=80 &&
      typeof p.consultationDate==='string' && (!p.consultationDate || validDate(p.consultationDate)));
  }

  function validate(data) {
    if (!data || data.version !== 1 || !validDate(data.referenceDate)) return false;
    const arrays = ['cases', 'visits', 'tasks', 'assessments', 'records', 'contacts', 'audit'];
    if (!arrays.every(key => Array.isArray(data[key]) && data[key].every(item => item && typeof item === 'object' && typeof item.id === 'string'))) return false;
    if (!arrays.every(key => new Set(data[key].map(x => x.id)).size === data[key].length)) return false;
    if (!data.cases.every(c => /^DEMO-[A-Z0-9-]{1,24}$/.test(c.id) && typeof c.name === 'string' && validDate(c.enrolled) && ['待初診', '追蹤中', '已結案'].includes(c.status))) return false;
    if (!['visits', 'tasks', 'assessments', 'records', 'contacts'].every(key => data[key].every(x => data.cases.some(c => c.id === x.caseId)))) return false;
    if (!validCaseDetails(data)) return false;
    return data.tasks.every(t => statuses.includes(t.status) && validDate(t.due) && typeof t.title === 'string') && data.visits.every(v => validDate(v.date) && /^\d{2}:\d{2}$/.test(v.time)) && data.assessments.every(a => ['待填寫', '待確認', '已確認'].includes(a.status)) && data.records.every(r => validDate(r.date) && typeof r.content === 'string');
  }
  const pending = (data, filter = 'all', range = 'due') => data.tasks.filter(t => t.status !== '已處理' && (filter === 'all' || t.type === filter) && (range === 'all' || (range === 'today' ? t.due === data.referenceDate : t.due <= data.referenceDate))).sort((a, b) => a.due.localeCompare(b.due));
  const nextVisit = (data, caseId) => data.visits.filter(v => v.caseId === caseId && v.status === '已安排' && v.date >= data.referenceDate).sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`))[0];

  function saveCase(data, values, actor, existingId) {
    const id = existingId || requireText(values.id, '示範識別碼').toUpperCase();
    if (!/^DEMO-[A-Z0-9-]{1,24}$/.test(id)) throw Error('識別碼請使用 DEMO- 開頭及英文字母、數字或連字號。');
    const name = requireText(values.name, '姓名');
    if (!validDate(values.enrolled)) throw Error('請填寫有效的收案日期。');
    if (!['待初診', '追蹤中', '已結案'].includes(values.status)) throw Error('請選擇有效的個案狀態。');
    if (!existingId && data.cases.some(c => c.id.toUpperCase() === id)) throw Error('這個識別碼已存在，請取消並開啟既有個案。');
    const acknowledged=checkCaseClosure(data,id,data.cases.find(c=>c.id===id)?.status,values.status,values.confirmClose==='on');
    const previous = data.caseDetails?.[id] || {};
    const profile = {
      caseType: values.caseType ?? (previous.caseType || (existingId ? '' : '睡眠健康 SHE')),
      caseManager: values.caseManager ?? previous.caseManager ?? '',
      consultationDate: values.consultationDate ?? previous.consultationDate ?? ''
    };
    if (!['','睡眠健康 SHE'].includes(profile.caseType)) throw Error('請確認個案類別。');
    if (typeof profile.caseManager!=='string' || profile.caseManager.length>80) throw Error('請確認負責個管師。');
    if (typeof profile.consultationDate!=='string' || (profile.consultationDate && !validDate(profile.consultationDate))) throw Error('請確認諮詢日期。');
    profile.caseManager=profile.caseManager.trim();
    const item = { id, name, enrolled: values.enrolled, status: values.status, note: values.note || '' };
    if (existingId) { caseExists(data, existingId); Object.assign(data.cases.find(c => c.id === id), item); }
    else data.cases.push(item);
    data.caseDetails = { ...(data.caseDetails || {}), [id]: profile };
    audit(data, actor, acknowledged ? '確認結案（保留未完成事項）' : existingId ? '編輯基本資料' : '建立個案', id);
    return id;
  }
  function addRecord(data, values, actor) {
    caseExists(data, values.caseId);
    if (!validDate(values.date) || (values.nextDate && !validDate(values.nextDate))) throw Error('請確認紀錄與追蹤日期。');
    if (values.nextDate && values.nextDate < values.date) throw Error('下次追蹤日期不能早於本次紀錄日期。');
    const content = requireText(values.content, '諮詢內容');
    data.records.push({ ...values, content, id: uid(), createdBy: actor, createdAt: new Date().toISOString() });
    if (values.nextDate) data.tasks.push({ id: uid(), caseId: values.caseId, type: '一般聯繫', title: '依諮詢紀錄進行後續追蹤', due: values.nextDate, status: '待聯繫', result: '' });
    audit(data, actor, '新增追蹤紀錄', values.caseId);
  }
  function saveVisit(data, values, actor, existingId) {
    caseExists(data, values.caseId);
    if (!validDate(values.date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(values.time)) throw Error('請填寫有效的回診日期與時間。');
    const location = requireText(values.location, '回診地點');
    if (!visitStates.includes(values.status)) throw Error('請選擇回診狀態。');
    const item = { ...values, location, id: existingId || uid() };
    const old = existingId && data.visits.find(v => v.id === existingId && v.caseId === values.caseId);
    if (existingId && !old) throw Error('找不到回診安排。');
    checkVisitSchedule(item, old, todayTaipei());
    checkVisitDuplicate(item,old,data.visits);
    if (existingId) {
      const changed = old.date !== item.date || old.time !== item.time || old.location !== item.location || old.status !== '已安排';
      Object.assign(old, item);
      data.tasks.filter(t => t.visitId === old.id).forEach(t => {
        if (item.status !== '已安排') { t.status = '已處理'; t.result = `回診${item.status.slice(1)}，關閉提醒`; }
        else {
          t.due = dayBefore(item.date);
          if (changed) { t.status = '待聯繫'; t.result = ''; }
        }
      });
      if (item.status === '已安排' && !data.tasks.some(t => t.visitId === item.id)) addReminder(data, item);
    } else { data.visits.push(item); if (item.status === '已安排') addReminder(data, item); }
    audit(data, actor, existingId ? '修改回診安排' : '新增回診安排', values.caseId);
  }
  function dayBefore(date) { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); }
  function addReminder(data, visit) { data.tasks.push({ id: uid(), caseId: visit.caseId, type: '回診提醒', title: '提醒回診時間與地點', due: dayBefore(visit.date), status: '待聯繫', result: '', visitId: visit.id }); }
  function saveAssessment(data, id, values, actor) {
    const item = data.assessments.find(a => a.id === id);
    if (!item) throw Error('找不到評估表單。');
    if (!['待填寫', '待確認', '已確認'].includes(values.status)) throw Error('請選擇表單狀態。');
    if (values.sentDate && !validDate(values.sentDate)) throw Error('請確認傳送日期。');
    if (values.status === '已確認' && (!validDate(values.confirmedDate) || values.checked !== 'on')) throw Error('請先人工查閱回覆、勾選確認並填寫確認日期。');
    if (values.status === '已確認' && values.sentDate && values.confirmedDate < values.sentDate) throw Error('確認日期不能早於傳送日期。');
    Object.assign(item, { status: values.status, sentDate: values.sentDate, confirmedDate: values.status === '已確認' ? values.confirmedDate : '', note: values.note || '' });
    data.tasks.filter(t => t.assessmentId === id).forEach(t => { t.status = values.status === '已確認' ? '已處理' : values.status === '待確認' ? '等待回覆' : '待聯繫'; t.result = values.status === '已確認' ? '已人工查閱並確認表單' : ''; });
    audit(data, actor, '更新表單人工確認狀態', item.caseId);
  }
  function addContact(data, values, actor) {
    caseExists(data, values.caseId);
    if (!validDate(values.date) || !statuses.includes(values.status)) throw Error('請確認聯繫日期與處理狀態。');
    const note = requireText(values.note, '聯繫內容與結果');
    const task = values.taskId ? data.tasks.find(t => t.id === values.taskId && t.caseId === values.caseId) : null;
    if (values.taskId && !task) throw Error('找不到對應待辦。');
    if (task?.assessmentId && values.status === '已處理') throw Error('表單待辦請至 LINE 聯繫進度，人工查閱回覆後儲存確認。');
    if (values.status === '已處理' && values.checked !== 'on') throw Error('請確認已實際完成聯繫與處理。');
    data.contacts.push({ ...values, note, id: uid(), createdBy: actor, createdAt: new Date().toISOString() });
    if (task) { task.status = values.status; task.result = note; }
    audit(data, actor, '登錄人工聯繫結果', values.caseId);
  }
  function reopenTask(data, id, reason, actor) {
    const task = data.tasks.find(t => t.id === id);
    if (!task || task.status !== '已處理') throw Error('此待辦無法重新開啟。');
    if (task.assessmentId) throw Error('表單待辦請從 LINE 聯繫進度調整確認狀態。');
    const visit = task.visitId && data.visits.find(v => v.id === task.visitId);
    if (visit && visit.status !== '已安排') throw Error('請先將對應回診恢復為已安排。');
    task.status = '待聯繫'; task.result = `重新開啟：${requireText(reason, '重新開啟原因')}`;
    audit(data, actor, task.result, task.caseId);
  }
  // Until the official LINE/form interface is available, existing form data
  // is read-only. Keep the original editing logic for the future integration.
  const formOperationsEnabled = false;
  const isFormTask = t => Boolean(t && (t.assessmentId || t.type==='表單確認'));
  const formTaskPaused = t => !formOperationsEnabled && isFormTask(t) && t.status!=='已處理';
  function taskTiming(t,today=todayTaipei()) {
    if(t.status==='已處理') return '已處理';
    if(formTaskPaused(t)) return '待串接';
    return t.due<today?'已逾期':t.due===today?'今日到期':'尚未到期';
  }
  globalThis.ClinicModel = { formOperationsEnabled, isFormTask, formTaskPaused, taskTiming, clone, validate, uid, pending, nextVisit, saveCase, addRecord, saveVisit, saveAssessment, addContact, reopenTask, todayTaipei, visitStatus, checkVisitSchedule, checkVisitDuplicate, closurePending, checkCaseClosure };
})();
