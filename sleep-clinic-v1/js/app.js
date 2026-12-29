/* 畫面、導覽與表單事件。資料透過同源 API 保存。 */
(() => {
  'use strict';
  const M = window.ClinicModel;
  const clockFormatter = new Intl.DateTimeFormat('en-GB', {
    timeZone:'Asia/Taipei', hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23'
  });
  function formatClock(now = new Date()) {
    return M.todayTaipei(now) + ' ' + clockFormatter.format(now);
  }
  let data, fullState;
  // Keep archived records in every save, but exclude them from active views.
  function loadState(state) {
    fullState = state;
    const hidden = new Set(state.trashedIds || []);
    data = { ...state, referenceDate: M.todayTaipei(), cases: state.cases.filter(c => !hidden.has(c.id)) };
    for (const key of ['tasks', 'visits', 'assessments', 'records', 'contacts']) {
      data[key] = state[key].filter(item => !hidden.has(item.caseId));
    }
  }
  let revision;
  let saving = false;
  let user = null, token = '';
  let search = '';
  let caseStatus = '';
  let taskType = 'all';
  let taskRange = 'all';
  let taskState = 'pending';
  let filtersOpen = false;
  let currentTask = '';
  let pendingCaseTask = '';
  let toastTimer;
  let previousFocus;
  const app = document.querySelector('#app');
  const dialog = document.querySelector('#editor');
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const button = (label, action, id = '', style = '') => `<button type="button" class="${style}" data-action="${action}" data-id="${esc(id)}">${label}</button>`;
  const link = (label, href, style = 'text-link') => `<a class="${style}" href="${href}">${label}</a>`;
  const badge = status => `<span class="badge ${['已處理', '已確認', '已完成', '追蹤中'].includes(status) ? 'positive' : ['待聯繫', '待填寫', '待初診', '已逾期', '今日回診'].includes(status) ? 'pending' : ''}">${esc(status)}</span>`;
  const options = (values, selected) => values.map(v => `<option value="${esc(v)}" ${v === selected ? 'selected' : ''}>${esc(v)}</option>`).join('');
  const dateField = (name, title, value = M.todayTaipei(), required = true) => `<label>${title}${required ? ' <span class="required">必填</span>' : ''}<input type="date" name="${name}" value="${esc(value)}" ${required ? 'required' : ''}></label>`;
  const field = (name, title, value = '', extra = '') => `<label>${title}<input name="${name}" value="${esc(value)}" ${extra}></label>`;
  const textarea = (name, title, value = '', required = false) => `<label class="full">${title}<textarea name="${name}" rows="4" maxlength="2000" ${required ? 'required' : ''}>${esc(value)}</textarea></label>`;
  const select = (name, title, values, value) => `<label>${title}<select name="${name}">${options(values, value)}</select></label>`;
  const table = (headers, rows, empty = '目前沒有符合條件的資料。') => `<div class="table-wrap"><table><thead><tr>${headers.map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.length ? rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('') : `<tr><td class="empty" colspan="${headers.length}">${empty}</td></tr>`}</tbody></table></div>`;
  const panel = (title, content, action = '') => `<section class="panel"><div class="panel-heading"><h2>${title}</h2>${action}</div>${content}</section>`;
  const heading = (title, description, action = '') => `<div class="page-heading"><div><h1>${title}</h1>${description ? '<p>'+description+'</p>' : ''}</div>${action}</div>`;
  const person = id => data.cases.find(c => c.id === id);
  const lastMatch = (items, test) => {
    for (let i = items.length - 1; i >= 0; i--) if (test(items[i])) return items[i];
  };
  const personLink = (id,section='overview') => `${link(esc(person(id)?.name || '找不到個案'), `#detail/${encodeURIComponent(id)}/${section}`)}<small class="cell-sub">${esc(id)}</small>`;
  const stamp = value => { const d = new Date(value); return Number.isNaN(+d) ? '—' : d.toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false }); };

  function toast(text) {
    const box = document.querySelector('#message');
    clearTimeout(toastTimer); box.textContent = text; box.classList.add('visible');
    toastTimer = setTimeout(() => box.classList.remove('visible'), 5500);
  }
  async function requestState(options) {
    const response = await fetch('/api/state', { ...options, headers: {...options?.headers, Authorization: 'Bearer '+token}, cache: 'no-store' });
    const result = await response.json();
    if (!response.ok) throw Error(result.error);
    return result;
  }
  async function persist(next, reset = false, confirmedClosures = []) {
    if (!M.validate(next)) throw Error('資料檢核未通過，請確認日期與欄位。輸入內容已保留。');
    const result = await requestState({
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision, data: next, reset, confirmedClosures }),
    });
    revision = result.revision;
    loadState({ ...next, referenceDate: result.referenceDate || M.todayTaipei() });
  }
  function openEditor(title, content, onSave, saveLabel = '儲存') {
    previousFocus = document.activeElement;
    dialog.innerHTML = `<form id="edit-form"><div class="dialog-heading"><div><p class="eyebrow">僅限虛構資料</p><h2 id="dialog-title">${title}</h2></div>${button('關閉', 'close', '', 'quiet')}</div><div class="form-grid">${content}</div><p class="form-error" id="form-error" role="alert"></p><div class="dialog-actions">${button('取消', 'close', '', 'secondary')}<button type="submit" class="primary">${saveLabel}</button></div></form>`;
    dialog.showModal();
    document.querySelector('#edit-form').addEventListener('submit', async event => {
      event.preventDefault();
      if (saving) return;
      const form = event.currentTarget;
      const submit = form.querySelector('[type="submit"]');
      const values = Object.fromEntries(new FormData(form));
      saving = true;
      submit.disabled = true;
      try {
        const next = M.clone(fullState);
        next.referenceDate = M.todayTaipei();
        const after = onSave(next, values);
        const route=typeof after==='string'?after:after?.route;
        await persist(next,false,after?.confirmedClosures||[]);
        dialog.close();
        // The save has completed; allow the destination route to render.
        saving = false;
        if (typeof route === 'string' && location.hash !== route) location.hash = route;
        else render();
        toast('已儲存至 Neon，相關清單與摘要已更新。');
      } catch (error) {
        const target = document.querySelector('#form-error'); target.textContent = error.message; target.scrollIntoView({ block: 'nearest' });
      } finally {
        saving = false;
        submit.disabled = false;
      }
    });
  }
  dialog.addEventListener('close', () => { if (previousFocus?.isConnected) previousFocus.focus(); else document.querySelector('#main')?.focus(); });
  dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });

  function renderLogin() {
    const privateMode = document.documentElement.hasAttribute('data-private');
    app.innerHTML = `<main id="main" class="login-page"><section class="login-card"><h1>睡眠門診個案管理</h1><p>請使用系統管理員帳號登入。</p><form id="login-form">${field('account', '帳號', 'demo_admin', 'required autocomplete="off"')}${field('password', '密碼', '', 'type="password" required autocomplete="off"')}<p id="login-error" class="form-error" role="alert"></p><button class="primary" type="submit">登入</button></form><p class="small">示範環境，請勿輸入真實個資。</p></section></main>`;
    document.querySelector('#login-form').addEventListener('submit', async e => {
      e.preventDefault();
      const form = e.currentTarget;
      const values = Object.fromEntries(new FormData(form));
      const submit = form.querySelector('[type="submit"]');
      if (submit.disabled) return;
      submit.disabled = true;
      try {
        const auth = await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({account:values.account.trim(),password:values.password})});
        if (auth.status === 401) {
          form.querySelector('#login-error').textContent='請確認示範帳號與密碼。';
          form.elements.password.value='';
          return;
        }
        if (!auth.ok) throw Error('Login failed');
        const session=await auth.json();
        token=session.token;
        const result = await requestState();
        if (!M.validate(result.data)) throw Error('資料檢核未通過。');
        revision = result.revision;
        loadState(result.data);
        user = session.user;
        render();
      } catch {
        form.querySelector('#login-error').textContent = '無法載入 Neon 資料，請確認本機服務及資料庫連線後重試。';
      } finally {
        submit.disabled = false;
      }
    });
  }
  function shell(page) {
    const now = new Date();
    const nav = [['home', '工作首頁'], ['cases', '個案管理'], ['visits', '回診管理']];
    if (user.role === '系統管理員') nav.push(['settings', '系統設定']);
    app.innerHTML = `<div class="app-shell"><aside class="sidebar"><a class="brand" href="#home"><div>睡眠門診<small>個案管理</small></div></a><nav aria-label="主要導覽">${nav.map(([key, name]) => `<a href="#${key}" ${key === (page === 'detail' ? 'cases' : page) ? 'class="active" aria-current="page"' : ''}>${name}</a>`).join('')}</nav><div class="sidebar-bottom"><div class="user-block"><strong>${esc(user.name)}</strong><span>${esc(user.role)}</span></div>${button('登出', 'logout', '', 'sidebar-button')}</div></aside><div class="workspace"><header class="topbar"><span>今日日期 <strong><time id="header-clock" datetime="${now.toISOString()}">${formatClock(now)}</time></strong></span></header><main id="main" tabindex="-1"></main><footer>僅供虛構資料操作驗收；LINE 由人工聯繫。</footer></div></div>`;

  }
  const formPausedMessage = '待正式表單串接，既有紀錄僅供查閱。';
  function taskRows(tasks) {
    return tasks.map(t => {
      const href=`#detail/${encodeURIComponent(t.caseId)}/line`;
      const timing=M.taskTiming(t,data.referenceDate);
      const paused=M.formTaskPaused(t);
      const dateLabel=timing==='待串接'?'原到期日':timing==='已處理'?'':timing;
      const dateStyle=timing==='已逾期'?'overdue':timing==='今日到期'?'task-today':'';
      return [personLink(t.caseId,'line'), `<strong class="row-title">${esc(t.visitId && t.type === '回診提醒' ? '提醒回診時間與地點' : t.title)}</strong><small class="cell-sub">${esc(t.type)}</small>`, `<span class="${dateStyle}">${esc(t.due)}</span>${dateLabel?'<small class="cell-sub '+dateStyle+'">'+esc(dateLabel)+'</small>':''}`, badge(paused?'待串接':t.status),
        `<a class="button secondary compact" href="${href}" data-case-task="${esc(t.id)}">${paused?'查看紀錄':t.status === '已處理' ? '查看結果' : '處理待辦'}</a>`];
    });
  }
  function home(main) {
    const overdue = data.tasks.filter(t => M.taskTiming(t,data.referenceDate)==='已逾期').length;
    const paused = data.tasks.filter(M.formTaskPaused).length;
    const unfinished = data.tasks.filter(t => t.status !== '已處理').length;
    const today = data.visits.filter(v => v.date === data.referenceDate && v.status === '已安排').length;
    const recent = data.visits.filter(v => v.date >= data.referenceDate && v.status === '已安排').sort((a,b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`)).slice(0,5);
    main.innerHTML = heading('工作首頁', '') + `<div class="summary-line dashboard-stats" aria-label="工作摘要">${[['個案總數',data.cases.length,'','#cases'],['未完成待辦',unfinished,[overdue?`逾期 ${overdue} 件`:'',paused?`含暫停 ${paused} 件`:''].filter(Boolean).join(' · '), '#notifications'],['今日門診',today,'','#visits']].map(([label,count,hint,href]) => `<a class="summary-item" href="${href}"><span>${label}</span><strong>${count}</strong>${hint ? '<small>'+hint+'</small>' : ''}</a>`).join('')}</div><div id="worklist"></div>` + panel('近期回診',table(['回診日期／時間','個案','狀態','地點'],recent.map(v => [v.date + ' ' + v.time,personLink(v.caseId),badge(M.visitStatus(v,data.referenceDate)),esc(v.location)])),link('全部回診','#visits'));
    renderTasks();
  }
  function cases(main) {
    main.innerHTML = heading('個案管理', '', '<div class="actions">' + link('已刪除個案','#trash') + button('手動收案', 'new-case', '', 'primary') + '</div>') + panel('個案清單', `<div class="filters case-query"><label class="search-field">姓名／模擬病歷號<input id="case-search" type="search" placeholder="姓名、100001 或 DEMO-001" value="${esc(search)}"></label><label>個案狀態<select id="case-status"><option value="">全部狀態</option>${options(['待初診', '追蹤中', '已結案'], caseStatus)}</select></label><div class="query-buttons">${button('查詢', 'query-cases', '', 'primary')}${button('清除', 'clear-cases', '', 'secondary')}</div></div><div class="list-summary"><span id="result-count" aria-live="polite"></span></div><div id="case-results"></div>`);
    function update() {
      search = document.querySelector('#case-search').value;
      caseStatus = document.querySelector('#case-status').value;
      const q = search.trim().toLowerCase();
      const found = data.cases.filter(c => `${c.id} ${c.name}`.toLowerCase().includes(q) && (!caseStatus || c.status === caseStatus));
      const matchesAny = data.cases.some(c => `${c.id} ${c.name}`.toLowerCase().includes(q));
      document.querySelector('#result-count').textContent = `共 ${found.length} 位個案`;
      document.querySelector('#case-results').innerHTML = table(['個案', '狀態', '下次回診', '下一步聯繫／待辦', '操作'], found.map(c => {
        const visit = M.nextVisit(data, c.id);
        const overdue = data.visits.filter(v=>v.caseId===c.id && v.status==='已安排' && v.date<data.referenceDate).length;
        const visitInfo = visit ? `${esc(visit.date)}<small class="cell-sub">${esc(visit.time)} · ${esc(visit.location)}</small>` : (overdue ? '無未來回診' : '尚未安排');
        const lateInfo = overdue ? `<small class="cell-sub overdue">另有 ${overdue} 筆逾期回診</small>` : '';
        return [personLink(c.id), badge(c.status), visitInfo+lateInfo, caseNextStep(c), link('查看個案', `#detail/${c.id}/overview`, 'button secondary compact')];
      }), q && !matchesAny ? '查無個案。請確認查詢條件，或按「手動收案」建立個案。' : '沒有符合條件的個案，請調整搜尋或狀態。');
    }
    document.querySelector('#case-search').addEventListener('input', update);
    document.querySelector('#case-status').addEventListener('change', update);
    document.querySelector('[data-action="query-cases"]').addEventListener('click', update);
    document.querySelector('[data-action="clear-cases"]').addEventListener('click', () => {
      document.querySelector('#case-search').value = '';
      document.querySelector('#case-status').value = '';
      update();
      document.querySelector('#case-search').focus();
    });
    update();
  }
  function detail(main, id) {
    const c = person(id);
    if (!c) { main.innerHTML = heading('找不到個案', '此識別碼不存在，請返回清單重新搜尋。') + link('返回個案清單', '#cases'); return; }
    main.classList.add('case-compact');
    const p = data.caseDetails?.[id] || {};
    const visits = data.visits.filter(v=>v.caseId===id);
    // Unresolved overdue appointments are still active work, not history.
    const active = visits.filter(v=>v.status==='已安排');
    const past = visits.filter(v=>v.status!=='已安排');
    const records = [...data.records,...data.contacts].filter(r=>r.caseId===id);
    const isLine = r=>Boolean(r.channel?.includes('LINE') || r.kind?.includes('LINE'));
    const lineCount=records.filter(isLine).length;
    const consultationCount=records.length-lineCount;
    const historyCount=past.length+records.length;
    main.innerHTML = `<div class="breadcrumbs">${link('個案管理', '#cases')}<span>／</span><span>個案詳細資料</span></div>`
      + heading('個案詳細資料', `${esc(c.name)} · ${esc(c.id)}`, '<div class="actions">' + button('編輯資料','edit-case',id,'primary') + button('刪除個案','archive',id,'danger-outline') + '</div>')
      + '<div id="detail-content" class="case-detail-flow"></div>';
    const content=document.querySelector('#detail-content');
    const basic=panel('基本資料',`<dl class="patient-facts case-summary">
        <div><dt>模擬病歷號</dt><dd>${esc(c.id.replace(/^DEMO-/,''))}</dd></div>
        <div><dt>姓名</dt><dd>${esc(c.name)}</dd></div>
        <div><dt>收案日期</dt><dd>${esc(c.enrolled)}</dd></div>
        <div><dt>個案類別</dt><dd>${esc(p.caseType || '尚未設定')}</dd></div>
        <div><dt>負責個管師</dt><dd>${esc(p.caseManager || '尚未登錄')}</dd></div>
        <div><dt>諮詢日期</dt><dd>${esc(p.consultationDate || '尚未登錄')}</dd></div>
        <div><dt>個案狀態</dt><dd>${badge(c.status)}</dd></div>
        <div><dt>備註</dt><dd class="preserve">${esc(c.note || '—')}</dd></div></dl>`);
    const currentVisits=panel('回診安排',visitTable(active,false,'尚無待回診安排。'),button('安排回診','new-visit',id,'primary compact'));
    const history=[
      past.length ? `<section class="case-history-group"><h3>歷史回診紀錄</h3>${visitTable(past,false)}</section>` : '',
      consultationCount ? `<section class="case-history-group"><h3>既有諮詢紀錄</h3>${recordList(id)}</section>` : '',
      lineCount ? `<section class="case-history-group"><h3>歷史聯繫紀錄</h3>${recordList(id,true)}</section>` : ''
    ].join('');
    content.innerHTML = basic
      + `<div id="case-visits" class="case-section" tabindex="-1">${currentVisits}</div>`
      + `<div id="case-line" class="case-section" tabindex="-1">${lineDetail(id)}</div>`
      + `<details id="case-history" class="panel history-disclosure"><summary>歷史紀錄（${historyCount} 筆）</summary>${history || '<p class="panel-copy small">尚無歷史紀錄。</p>'}</details>`;
  }
  function visitCalendar(main, month = data.referenceDate.slice(0, 7), selected = '', expanded = false) {
    const [year, number] = month.split('-').map(Number);
    const first = new Date(year, number - 1, 1).getDay();
    const length = new Date(year, number, 0).getDate();
    const days = Array.from({ length }, (_, i) => {
      const date = month + '-' + String(i + 1).padStart(2, '0');
      const n = data.visits.filter(v => v.date === date && v.status !== '已取消').length;
      return `<button type="button" data-date="${date}" style="grid-column:${(first+i)%7+1}" aria-pressed="${date === selected}" class="${date === data.referenceDate ? 'today' : ''}">${i+1}<small>${n ? n+'診' : ''}</small></button>`;
    }).join('');
    const controls = '<div class="actions"><button class="secondary compact" data-step="-1">上月</button><button class="secondary compact" data-step="0">本月</button><button class="secondary compact" data-step="1">下月</button></div>';
    const rows = data.visits.filter(v => !selected || v.date === selected);
    main.innerHTML = heading('回診管理', '', link('選取個案安排回診', '#cases', 'button primary'))
      + `<details class="calendar-disclosure panel" ${expanded || selected || month !== data.referenceDate.slice(0,7) ? 'open' : ''}><summary>${month} 月曆查詢</summary><div class="calendar-toolbar">${controls}</div><div class="visit-calendar">${[...'日一二三四五六'].map(d => '<b>'+d+'</b>').join('')}${days}</div></details>`
      + panel(selected || '所有回診安排', visitTable(rows), selected ? '<button class="secondary compact" data-date="">查看全部</button>' : '');
    main.querySelectorAll('[data-date]').forEach(el => el.onclick = () => visitCalendar(main, month, el.dataset.date, true));
    main.querySelectorAll('[data-step]').forEach(el => el.onclick = () => {
      const step = Number(el.dataset.step);
      visitCalendar(main, step ? new Date(Date.UTC(year, number-1+step, 1)).toISOString().slice(0,7) : undefined, '', true);
    });
  }
  function visitTable(items,includePerson=true,empty='目前沒有符合條件的資料。') {
    const headers=['回診日期／時間','地點','狀態','回診提醒','操作'];
    if(includePerson)headers.unshift('個案');
    return table(headers,
      [...items].sort((a,b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`)).map(v => {
        const reminder=data.tasks.find(t => t.visitId===v.id && t.type==='回診提醒');
        const reminderText=reminder ? esc(reminder.due) + '<small class="cell-sub">'+esc(reminder.status)+'</small>' : '—';
        const row=[`${esc(v.date)}<small class="cell-sub">${esc(v.time)}</small>`,esc(v.location),badge(M.visitStatus(v,data.referenceDate)),reminderText,button('修改安排','edit-visit',v.id,'secondary compact')];
        if(includePerson)row.unshift(personLink(v.caseId));
        return row;
      }),empty);
  }
  function recordList(id, lineOnly = false) {
    const rows = [...data.records, ...data.contacts].filter(r => (!id || r.caseId === id) && (Boolean(r.channel?.includes('LINE') || r.kind?.includes('LINE')) === lineOnly)).sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
    return `<div class="timeline">${rows.length ? rows.map(r => r.channel ? `<article>${!id ? personLink(r.caseId) : ""}<div class="record-heading"><strong>${r.date} · ${esc(r.channel)}</strong>${badge(r.status)}</div><h3>${esc(r.type)}</h3><p class="preserve">${esc(r.note)}</p><small>${esc(r.createdBy)} · 登錄於 ${stamp(r.createdAt)}</small></article>` : `<article>${!id ? personLink(r.caseId) : ""}<div class="record-heading"><strong>${r.date}</strong><span>${esc(r.kind)}</span></div><p class="preserve">${esc(r.content)}</p>${r.nextDate ? `<p>下次追蹤：${r.nextDate}</p>` : ''}<small>${esc(r.createdBy)} · 登錄於 ${stamp(r.createdAt)}</small></article>`).join('') : '<p class="empty">尚無紀錄。</p>'}</div>`;
  }
  let taskCase = '';
  function renderTasks() {
    const main = document.querySelector('#worklist');
    const filtered = data.tasks.filter(t => (!taskCase || t.caseId === taskCase) && (taskState === 'all' || (taskState === 'done' ? t.status === '已處理' : t.status !== '已處理')) && (taskType === 'all' || (taskType === 'contact' ? !['表單確認', '回診提醒'].includes(t.type) : t.type === taskType)) && (taskRange === 'all' || (!M.formTaskPaused(t) && (taskRange === 'overdue' ? t.due < data.referenceDate : taskRange === 'today' ? t.due === data.referenceDate : taskRange === 'future' ? t.due > data.referenceDate : t.due <= data.referenceDate)))).sort((a, b) => Number(M.formTaskPaused(a))-Number(M.formTaskPaused(b)) || a.due.localeCompare(b.due));
    main.innerHTML = panel('工作待辦', `<details class="task-filter-disclosure" ${filtersOpen || taskCase || taskType !== 'all' || taskRange !== 'all' || taskState !== 'pending' ? 'open' : ''}><summary>篩選待辦</summary><div class="filters"><label>個案<select id="task-case"><option value="">全部個案</option>${data.cases.map(c => `<option value="${esc(c.id)}" ${taskCase === c.id ? "selected" : ""}>${esc(c.name)} · ${esc(c.id)}</option>`).join("")}</select></label><label>事項類型<select id="task-type"><option value="all">全部類型</option><option value="contact" ${taskType === 'contact' ? 'selected' : ''}>一般聯繫與回診確認</option>${options(['回診確認', '回診提醒', '表單確認', '一般聯繫'], taskType)}</select></label><label>日期範圍<select id="task-range"><option value="due" ${taskRange === 'due' ? 'selected' : ''}>已到期（含逾期）</option><option value="overdue" ${taskRange === "overdue" ? "selected" : ""}>早於今日</option><option value="today" ${taskRange === 'today' ? 'selected' : ''}>今日到期</option><option value="future" ${taskRange === 'future' ? 'selected' : ''}>尚未到期</option><option value="all" ${taskRange === 'all' ? 'selected' : ''}>全部日期</option></select></label><label>處理狀態<select id="task-state"><option value="pending" ${taskState === 'pending' ? 'selected' : ''}>未完成</option><option value="done" ${taskState === 'done' ? 'selected' : ''}>已處理</option><option value="all" ${taskState === 'all' ? 'selected' : ''}>全部狀態</option></select></label></div></details>` + table(['個案', '待辦事項', '到期日', '狀態', '操作'], taskRows(filtered)), `<span class="count-label">${filtered.length} 件</span>`);
    document.querySelector('.task-filter-disclosure').addEventListener('toggle', e => { filtersOpen = e.currentTarget.open; });
    for (const [id, set] of [['task-case', v => taskCase = v], ['task-type', v => taskType = v], ['task-range', v => taskRange = v], ['task-state', v => taskState = v]]) document.querySelector(`#${id}`).addEventListener('change', e => { set(e.target.value); renderTasks(); document.querySelector(`#${id}`).focus(); });
  }
  function settings(main) {
    if (user.role !== '系統管理員') { main.innerHTML = heading('此頁僅供管理員使用', '目前示範角色無法使用系統設定。') + link('返回工作首頁', '#home'); return; }
    main.innerHTML = heading('系統設定', '管理資料重設與操作紀錄；平台日期依台灣時間自動更新。') + panel('示範環境', `<div class="settings-copy"><p>今日日期：<strong>${data.referenceDate}</strong></p><p>示範資料保存在 Neon PostgreSQL。登入角色和操作紀錄供示範使用。</p><div class="actions">${button('重設全部假資料', 'reset', '', 'danger')}</div></div>`) + panel('第二階段：尚未啟用', '<div class="panel-copy"><p>LINE API、身分綁定、院內介接、排程與重試均未啟用。</p></div>') + panel('示範操作紀錄', table(['時間（台北）', '示範角色', '操作', '個案'], data.audit.slice(0, 50).map(a => [stamp(a.at), esc(a.actor), esc(a.action), esc(a.caseId || '—')]), '尚無操作紀錄。'));
  }
  function render() {
    if (!user) { renderLogin(); return; }
    data.referenceDate = M.todayTaipei();
    const [raw, id, tab] = location.hash.slice(1).split('/');
    // All individual-case routes now resolve to one page; suffixes only select scroll targets.
    // Retain bookmarks to removed collection pages and to individual LINE records.
    if (raw==='assessments' || (raw==='line' && !id)) { location.hash='#cases'; return; }
    if (raw==='line' && id) { location.hash='#detail/'+id+'/line'; return; }
    if (raw==='detail' && ['contact','assessment'].includes(tab)) { location.hash='#detail/'+id+'/line'; return; }
    if (raw==='detail' && tab==='followup') { location.hash='#detail/'+id+'/overview'; return; }
    const page = ['home', 'cases', 'detail', 'visits', 'settings', 'trash'].includes(raw) ? raw : 'home';
    const titles = { trash: '已刪除個案', home: '工作首頁', cases: '個案管理', detail: '個案詳細資料', visits: '回診管理', settings: '系統設定' };
    document.title = `${titles[page]}｜睡眠門診`;
    shell(page === 'trash' ? 'cases' : page);
    const main = document.querySelector('#main');
    if (page === 'home') home(main);
    if (page === 'cases') cases(main);
    if (page === 'trash') {
      const rows = fullState.cases.filter(c => data.trashedIds?.includes(c.id))
        .map(c => [esc(c.name), esc(c.id), button('復原個案', 'restore', c.id, 'primary compact')]);
      main.innerHTML = heading('已刪除個案', '復原後，個案與相關紀錄會一起回到工作台。', link('返回個案清單', '#cases', 'button secondary'))
        + panel('已移除個案', table(['姓名', '識別碼', '操作'], rows, '已刪除個案是空的。'));
    }
    const requestedTask = pendingCaseTask;
    pendingCaseTask = '';
    if (page === 'detail') {
      detail(main,id);
      if (tab==='visits' || tab==='line') document.querySelector('#case-'+tab)?.scrollIntoView({block:'start'});
      // One click from the worklist opens the exact case and its existing task dialog.
      if(tab==='line' && requestedTask && data.tasks.some(t=>t.id===requestedTask && t.caseId===id)) taskEditor(requestedTask);
    }
    if (raw === 'notifications') document.querySelector('#worklist').scrollIntoView();
    if (page === 'settings') settings(main);
    if (page === "visits") visitCalendar(main);

  }
  const registry = new Map([['100001','林晴安'],['100002','陳晨宇'],['100003','張曉禾']]);
  function bindChartLookup() {
    const form = dialog.querySelector('form');
    const chart = form.elements.namedItem('id');
    const name = form.elements.namedItem('name');
    const hint = form.querySelector('#lookup-note');
    let autoName = '';
    function lookup() {
      const key = chart.value.trim().toUpperCase().replace(/^DEMO-/, '');
      const existing = fullState.cases.find(c => c.id === 'DEMO-' + key);
      if (autoName && name.value === autoName) name.value = '';
      autoName = existing?.name || registry.get(key) || '';
      if (autoName && !name.value) name.value = autoName;
      hint.textContent = existing ? '此病歷號已收案，請勿重複新增。' :
        autoName && name.value === autoName ? '已從模擬名冊帶入姓名，可修改。' : autoName ? '名冊姓名為 ' + autoName + '，已保留手動輸入。' : '試用病歷號 100001、100002、100003。名冊外請手動輸入虛構姓名。';
    }
    chart.addEventListener('input', lookup);
    name.addEventListener('input', () => { autoName = ''; });
    lookup();
  }

  const stages = ['確認加入官方 LINE','發送看診單','確認看診時間','通知填寫表單','確認表單回覆','回診前一天提醒'];
  function progress(id) {
    const visit = M.nextVisit(data, id);
    const slot = visit ? JSON.stringify([visit.id,visit.date,visit.time,visit.location]) : '';
    const forms = data.assessments.filter(a => a.caseId === id);
    const tasks = data.tasks.filter(t => t.caseId === id);
    const reminder = visit && tasks.find(t => t.visitId === visit.id && t.type === '回診提醒');
    const confirmation = tasks.find(t => t.type === '回診確認' && t.status !== '已處理') || (!visit && lastMatch(tasks, t => t.type === '回診確認'));
    const appointment = visit ? visit.date + ' ' + visit.time + ' · ' + visit.location : '';
    return stages.map((title,i) => {
      const scope = i === 0 ? '' : slot;
      const last = lastMatch(data.contacts, c => c.caseId === id && c.stage === i && c.scope === scope);
      let status = last?.status || '待聯繫';
      let note = last?.date || '';
      let action = button('登錄', 'stage-'+i, id, 'secondary compact');
      if (i === 1 || i === 2) note = appointment || '尚未安排回診';
      if (i === 2 && confirmation && (!last || confirmation.status !== '已處理')) status = confirmation.status;
      if (i === 3 || i === 4) {
        const done = forms.filter(a => i === 3 ? a.sentDate : a.status === '已確認').length;
        note = forms.length ? done+' / '+forms.length+' 份' : '尚未登錄通知';
        status = !M.formOperationsEnabled ? '待串接' : !forms.length ? '待通知' : done === forms.length ? '已處理' : i === 3 ? '待通知' : '待確認';
        // Form operations live on the same LINE page, not a separate route.
        action = !M.formOperationsEnabled ? '<span class="small">待串接</span>' : i===3 ? button('登錄表單通知','new-assessment',id,'secondary compact') : '<span class="small">先登錄通知</span>';
        if(!M.formOperationsEnabled && !forms.length) note='正式表單尚未串接';
      }
      if (i === 5) {
        note = appointment;
        if (!visit) {
          status = '待安排';
          action = button('安排回診','new-visit',id,'secondary compact');
        } else if (reminder) {
          note = '提醒日 '+ reminder.due + ' · ' + appointment;
          status = reminder.status === '待聯繫' && reminder.due > data.referenceDate ? '尚未到期' : reminder.status;
          action = button(status === '已處理' ? '查看結果' : '處理提醒','task',reminder.id,'secondary compact');
        }
      }
      return { title, status, note, action, scope, taskId: i === 2 ? confirmation?.id : undefined };
    });
  }
  function workflowProgress(id) {
    const steps=progress(id);
    return [{...steps[1], title:'加入官方 LINE 並發送看診單'}, ...steps.slice(2)];
  }
  function caseNextStep(c) {
    const taskCount=data.tasks.filter(t=>t.caseId===c.id && t.status!=='已處理').length;
    if(c.status==='已結案') {
      return taskCount ? link(`尚有 ${taskCount} 件未完成待辦`, '#detail/'+c.id+'/line')
        + '<small class="cell-sub">已結案，請確認剩餘事項</small>' : '<span class="small">已結案</span>';
    }
    const steps=workflowProgress(c.id).filter(step=>step.status!=='待串接');
    const next=steps.find(step=>step.status!=='已處理');
    const done=steps.filter(step=>step.status==='已處理').length;
    const title=next?.title || '聯繫步驟已完成';
    return link(esc(title),'#detail/'+c.id+'/line')
      + `<small class="cell-sub">聯繫 ${done} / ${steps.length} · 待辦 ${taskCount} 件</small>`;
  }
  function lineDetail(id) {
    const steps = workflowProgress(id);
    const forms = data.assessments.filter(a=>a.caseId===id);
    // Keep the five SOP steps. Each form is operated directly from the relevant step.
    const rows = steps.map((step,index)=>{
      if ((index===2 || index===3) && forms.length) {
        const sent = index===2;
        const result = forms.map(a=>[
          esc(step.title),
          badge(!M.formOperationsEnabled && !(sent?a.sentDate:a.status==='已確認') ? '待串接' : sent ? (a.sentDate?'已處理':'待通知') : a.status),
          `<span>${esc(a.name)}</span><small class="cell-sub">${sent?'通知':'確認'}：${esc((sent?a.sentDate:a.confirmedDate)||'尚未登錄')}</small>`,
          !M.formOperationsEnabled ? button('查看紀錄','view-assessment',a.id,'secondary compact') : button(sent ? (a.sentDate?'修改通知':'登錄通知') : (a.status==='已確認'?'查看／修改':'確認回覆'), sent?'notify-assessment':'edit-assessment',a.id,'secondary compact')
        ]);
        if (sent && M.formOperationsEnabled) result[result.length-1][3] = '<div class="actions">'+result[result.length-1][3]+button('新增表單通知','new-assessment',id,'quiet compact')+'</div>';
        return result;
      }
      return [[esc(step.title),badge(step.status),esc(step.note || '—'),step.action]];
    }).flat();
    return panel('LINE 聯繫進度',table(['聯繫事項','處理狀態','相關資訊','操作'],rows)
      + '<p class="panel-copy small">表單通知及確認暫停，待正式 LINE／表單串接後啟用；既有紀錄仍可查看。</p>');
  }
  function stageEditor(id,i) {
    if(!M.formOperationsEnabled && (i===3||i===4)) {toast(formPausedMessage);return;}
    const step = progress(id)[i];
    openEditor(i===1 ? '加入官方 LINE 並發送看診單' : step.title, `<p class="full form-context">${esc(person(id).name)} · ${esc(step.note)}<br>請在官方 LINE 人工操作後登錄。</p>`
      + dateField('date','聯繫日期') + select('status','處理狀態',['待聯繫','等待回覆','已處理'],step.status)
      + textarea('note','聯繫內容與結果（必填）','',true)
      + '<label class="checkbox full"><input type="checkbox" name="checked">我已實際完成此步驟（已處理時必勾）</label>',
      (next,v) => {
        M.addContact(next,{...v,caseId:id,type:i===1 ? '加入官方 LINE 並發送看診單' : step.title,channel:'官方 LINE（人工）',stage:i,scope:step.scope,taskId:step.taskId},user.name);
        return '#detail/'+id+'/line';
      });
  }

  function caseEditor(id) {
    const c = id ? person(id) : { id: !fullState.cases.some(item => item.id === search.trim().toUpperCase().replace(/^(?!DEMO-)/,'DEMO-')) && /^(DEMO-[A-Z0-9-]{1,24}|[0-9]{1,24})$/.test(search.trim().toUpperCase()) ? search.trim().toUpperCase() : '', name: '', enrolled: M.todayTaipei(), status: '追蹤中', note: '' };
    const p = id ? data.caseDetails?.[id] || {} : {caseType:'睡眠健康 SHE'};
    const remaining=id?M.closurePending(fullState,id):{visits:0,tasks:0,paused:0};
    const warnClosure=id && c.status!=='已結案' && (remaining.visits||remaining.tasks);
    const closureWarning=warnClosure?`<div id="closure-warning" class="full notice closure-warning" hidden><strong>結案前請確認</strong><p>仍有 ${remaining.visits} 筆未完成回診、${remaining.tasks} 件未完成待辦${remaining.paused?'（含 '+remaining.paused+' 件待串接）':''}。</p><p>結案不會取消回診、關閉待辦或刪除資料。</p><label class="checkbox"><input type="checkbox" name="confirmClose" disabled>我已確認並保留上述未完成事項</label></div>`:'';
    const caseNameField = `<div class="case-name"><label for="case-name">姓名（必填）</label>
      <button type="button" data-action="clear-name">清空姓名</button>
      <input id="case-name" type="text" name="name" autocomplete="off" required maxlength="40" value="${esc(c.name)}" placeholder="請使用虛構姓名"></div>`;
    openEditor(id ? '編輯基本資料' : '手動收案', field('id', '模擬病歷號（必填）', c.id, `required maxlength="29" placeholder="例如 100001" ${id ? 'readonly' : ''}`) + caseNameField + (id ? '' : '<p id="lookup-note" class="full small" role="status"></p>') + dateField('enrolled', '收案日期', c.enrolled) + `<label>個案類別<select name="caseType"><option value="" ${p.caseType ? '' : 'selected'}>尚未設定</option><option value="睡眠健康 SHE" ${p.caseType==='睡眠健康 SHE' ? 'selected' : ''}>睡眠健康 SHE</option></select></label>` + field('caseManager','負責個管師（選填）',p.caseManager || '', 'maxlength="80" placeholder="請輸入虛構姓名"') + dateField('consultationDate','諮詢日期（選填）',p.consultationDate || '',false) + select('status', '個案狀態', ['待初診', '追蹤中', '已結案'], c.status) + closureWarning + textarea('note', '管理備註', c.note), (next, values) => {
      const raw = values.id.trim().toUpperCase();
      if (!id && !/^(?:[0-9]{1,24}|DEMO-[A-Z0-9-]{1,24})$/.test(raw)) throw Error('請填數字病歷號或 DEMO- 開頭的示範編號。');
      values.id = raw.startsWith('DEMO-') ? raw : 'DEMO-' + raw;
      const savedId=M.saveCase(next,values,user.name,id);
      return {route:`#detail/${savedId}/overview`,confirmedClosures:warnClosure&&values.status==='已結案'&&values.confirmClose==='on'?[savedId]:[]};
    }, id ? '儲存' : '確認收案');
    if (!id) bindChartLookup();
    if(warnClosure){
      const form=document.querySelector('#edit-form');
      const status=form.elements.namedItem('status');
      const confirm=form.elements.namedItem('confirmClose');
      const warning=form.querySelector('#closure-warning');
      function updateClosure(){
        const closing=status.value==='已結案';
        warning.hidden=!closing;
        confirm.disabled=!closing;
        confirm.required=closing;
        if(!closing) confirm.checked=false;
      }
      status.addEventListener('change',updateClosure);
      updateClosure();
    }
  }
  function visitEditor(caseId, visitId) {
    const v = visitId ? data.visits.find(item => item.id === visitId) : { date: M.todayTaipei(), time: '09:00', location: '', status: '已安排' };
    openEditor(visitId ? '修改回診安排' : '安排回診', `<p class="full form-context">${esc(person(caseId).name)} · ${esc(caseId)}</p>` + dateField('date', '回診日期', v.date) + field('time', '回診時間（必填）', v.time, 'type="time" required') + field('location', '回診地點（必填）', v.location, 'required maxlength="80"') + select('status', '回診狀態', ['已安排', '已完成', '已取消'], v.status) + '<p class="full small">已安排的回診不能新增或改到過去日期；補登歷史紀錄請選「已完成」或「已取消」。安排回診會建立前一天的提醒；時間或地點異動會重新開啟提醒。完成或取消回診會關閉對應提醒。相同個案、日期及時間的未取消回診不可重複建立。</p>', (next, values) => { M.saveVisit(next, { ...values, caseId }, user.name, visitId); return `#detail/${caseId}/visits`; });
  }
  function recordFormContact(next, item, key, actor) {
    if (!item[key]) return;
    const stage = key==='sentDate' ? 3 : 4;
    next.contacts.push({id:M.uid(),caseId:item.caseId,date:item[key],channel:'官方 LINE（人工）',
      type:stages[stage],status:'已處理',note:item.name,createdBy:actor,createdAt:new Date().toISOString()});
  }
  function assessmentView(id) {
    const a=data.assessments.find(item=>item.id===id);
    if(!a){toast('找不到表單紀錄。');return;}
    if(dialog.open) dialog.close();
    previousFocus=document.activeElement;
    const answers=(a.answers||[]).filter(Boolean);
    dialog.innerHTML=`<div class="dialog-heading"><h2 id="dialog-title">表單紀錄（唯讀）</h2>${button('關閉','close','','quiet')}</div><div class="task-detail"><p class="form-context">${esc(person(a.caseId)?.name)} · ${esc(a.name)}</p><p class="notice">${formPausedMessage}</p><dl class="details"><div><dt>原表單狀態</dt><dd>${badge(a.status)}</dd></div><div><dt>通知日期</dt><dd>${esc(a.sentDate||'尚未登錄')}</dd></div><div><dt>確認日期</dt><dd>${esc(a.confirmedDate||'尚未登錄')}</dd></div></dl><p class="preserve">${esc(a.note||'無備註')}</p>${answers.length?'<details><summary>既有示範答案</summary>'+answers.map(a=>'<p>'+esc(a)+'</p>').join('')+'</details>':''}</div><div class="dialog-actions">${button('關閉','close','','secondary')}</div>`;
    dialog.showModal();
  }
  function assessmentEditor(id, mode='confirm') {
    if(!M.formOperationsEnabled) {assessmentView(id);return;}
    const a = data.assessments.find(item => item.id === id);
    if (!a) { toast('找不到表單紀錄。'); return; }
    const notifying = mode==='notify';
    const oldAnswers=(a.answers || []).filter(Boolean);
    const legacy=oldAnswers.length ? `<details class="full"><summary>既有示範答案（非正式表單）</summary>${oldAnswers.map(v=>'<p>'+esc(v)+'</p>').join('')}</details>` : '';
    const context=`<p class="full form-context">${esc(person(a.caseId).name)} · ${esc(a.name)}<br>請在官方 LINE 實際操作後登錄。</p>`;
    if (notifying) {
      openEditor('登錄表單通知',context
        + dateField('sentDate','通知日期',a.sentDate||M.todayTaipei())
        + '<label class="checkbox full"><input type="checkbox" name="checked" required>已實際通知個案填寫表單</label>'
        + textarea('note','備註',a.note), (next,values)=>{
          if (values.checked!=='on' || !values.sentDate || values.sentDate>M.todayTaipei()) throw Error('請確認已實際通知個案及通知日期。');
          M.saveAssessment(next,id,{status:a.status==='已確認'?'已確認':'待確認',sentDate:values.sentDate,
            confirmedDate:a.confirmedDate,note:values.note,checked:a.status==='已確認'?'on':undefined},user.name);
          const item=next.assessments.find(row=>row.id===id);
          if (item.sentDate!==a.sentDate) recordFormContact(next,item,'sentDate',user.name);
          return '#detail/'+a.caseId+'/line';
        },'確認通知');
      return;
    }
    openEditor('確認表單回覆',context
      + `<p class="full small">通知日期：${esc(a.sentDate||'尚未登錄')}</p>`
      + select('status','表單狀態',['待填寫','待確認','已確認'],a.sentDate?'已確認':a.status)
      + dateField('confirmedDate','確認日期（已確認時必填）',a.confirmedDate||M.todayTaipei(),false)
      + '<label class="checkbox full"><input type="checkbox" name="checked">已人工查閱並核對回覆（登錄為已確認時必勾）</label>'
      + textarea('note','備註',a.note)
      + legacy, (next,values)=>{
        if (values.status==='已確認' && !a.sentDate && a.status!=='已確認') throw Error('請先登錄表單通知。');
        if (values.status==='已確認' && values.confirmedDate>M.todayTaipei()) throw Error('確認日期不能晚於今天。');
        M.saveAssessment(next,id,{...values,sentDate:a.sentDate},user.name);
        const item=next.assessments.find(row=>row.id===id);
        if (item.confirmedDate && item.confirmedDate!==a.confirmedDate) recordFormContact(next,item,'confirmedDate',user.name);
        return '#detail/'+a.caseId+'/line';
      });
  }
  function newAssessment(id) {
    if(!M.formOperationsEnabled) {toast(formPausedMessage);return;}
    openEditor('登錄表單通知', `<p class="full form-context">${esc(person(id).name)} · ${esc(id)}<br>完成官方 LINE 通知後再登錄。</p>`
      + field('name','表單名稱（必填）','','required maxlength="80"')
      + dateField('sentDate','通知日期')
      + dateField('due','回覆追蹤日')
      + '<label class="checkbox full"><input type="checkbox" name="checked" required>已實際通知個案填寫表單</label>'
      + textarea('note','備註',''),
      (next,values)=>{
        const name=values.name.trim();
        if (!name) throw Error('請填寫表單名稱。');
        if (values.checked!=='on') throw Error('請確認已實際通知個案填寫表單。');
        if (next.assessments.some(a=>a.caseId===id && a.name===name && a.status!=='已確認')) throw Error('已有同名未完成表單，請直接登錄既有表單。');
        if (!values.sentDate || values.sentDate>M.todayTaipei() || !values.due || values.due<values.sentDate) throw Error('請確認通知日期及回覆追蹤日。');
        const item={id:M.uid(),caseId:id,name,status:'待確認',sentDate:values.sentDate,confirmedDate:'',note:values.note||''};
        next.assessments.push(item);
        // Reuse the existing validation, including real calendar dates.
        M.saveAssessment(next,item.id,item,user.name);
        next.tasks.push({id:M.uid(),caseId:id,type:'表單確認',title:`追蹤${name}回覆`,due:values.due,status:'等待回覆',result:'',assessmentId:item.id});
        recordFormContact(next,item,'sentDate',user.name);
        next.audit.unshift({id:M.uid(),actor:user.name,action:'登錄表單通知',caseId:id,at:new Date().toISOString()});
        return '#detail/'+id+'/line';
      },'確認通知');
  }
  function contactEditor(caseId, taskId) {
    const task = taskId && data.tasks.find(t => t.id === taskId);
    if(!M.formOperationsEnabled && M.isFormTask(task)){toast(formPausedMessage);return;}
    const tasks = data.tasks.filter(t => t.caseId === caseId && t.status !== '已處理' && (M.formOperationsEnabled || !M.isFormTask(t)));
    openEditor('登錄聯繫結果', `<p class="full form-context">${esc(person(caseId).name)} · ${esc(caseId)}</p><label class="full">對應待辦<select name="taskId"><option value="">僅新增聯繫紀錄</option>${tasks.map(t => `<option value="${esc(t.id)}" ${t.id === taskId ? 'selected' : ''}>${esc(t.title)}</option>`).join('')}</select></label>` + dateField('date', '聯繫日期') + select('channel', '聯繫管道', ['官方 LINE（人工）', '電話', '現場', '其他'], '官方 LINE（人工）') + select('type', '聯繫事項', (M.formOperationsEnabled?['回診確認', '回診提醒', '表單確認', '一般聯繫']:['回診確認', '回診提醒', '一般聯繫']), task?.type || '一般聯繫') + select('status', '處理結果', ['待聯繫', '等待回覆', '已處理'], task?.status || '待聯繫') + textarea('note', '聯繫內容與結果（必填）', '', true) + '<label class="checkbox full"><input type="checkbox" name="checked">我已完成實際聯繫與處理，才登錄為「已處理」</label><p class="full small">僅傳送訊息但仍需回覆時，請選「等待回覆」。表單待辦暫停，待正式串接後啟用。</p>', (next, values) => { M.addContact(next, { ...values, caseId }, user.name); return '#detail/'+caseId+'/line'; });
  }
  function taskEditor(id) {
    const t = data.tasks.find(task => task.id === id);
    if (!t) return;
    currentTask = id;
    previousFocus = document.activeElement;
    const a = t.assessmentId && data.assessments.find(a => a.id === t.assessmentId);
    const visit = t.visitId && data.visits.find(v => v.id === t.visitId);
    if(!M.formOperationsEnabled && M.isFormTask(t)) {
      dialog.innerHTML=`<div class="dialog-heading"><div><p class="eyebrow">${esc(person(t.caseId)?.name)} · ${esc(t.caseId)}</p><h2 id="dialog-title">${esc(t.title)}</h2></div>${button('關閉','close','','quiet')}</div><div class="task-detail"><p class="notice">${formPausedMessage}</p><dl class="details"><div><dt>原到期日</dt><dd>${esc(t.due)}</dd></div><div><dt>原處理狀態</dt><dd>${badge(t.status)}</dd></div></dl><p class="preserve">${esc(t.result||'尚未登錄處理結果。')}</p></div><div class="dialog-actions">${link('查看聯繫進度','#detail/'+t.caseId+'/line','button secondary')}${a?button('查看表單紀錄','view-assessment',a.id,'secondary'):''}</div>`;
      dialog.showModal();
      return;
    }
    dialog.innerHTML = `<div class="dialog-heading"><div><p class="eyebrow">${esc(person(t.caseId).name)} · ${esc(t.caseId)}</p><h2 id="dialog-title">${esc(t.visitId && t.type === '回診提醒' ? '提醒回診時間與地點' : t.title)}</h2></div>${button('關閉', 'close', '', 'quiet')}</div><div class="task-detail"><dl class="details"><div><dt>到期日</dt><dd>${t.due}</dd></div><div><dt>處理狀態</dt><dd>${badge(t.status)}</dd></div></dl>${visit ? `<div class="notice">回診：${visit.date} ${visit.time}<br>地點：${esc(visit.location)}</div>` : ''}<p class="preserve">${esc(t.result || '尚未登錄處理結果。')}</p><p class="small">請人工核對後登錄。此狀態由人工登錄。</p></div><div class="dialog-actions">${link(a ? '查看聯繫進度' : '查看個案', a ? '#detail/'+t.caseId+'/line' : `#detail/${t.caseId}/${visit ? 'visits' : 'overview'}`, 'button secondary')}${t.status === '已處理' ? (a ? button('調整表單狀態', 'task-assessment', a.id, 'secondary') : button('重新開啟', 'reopen', t.id, 'secondary')) : (a ? button('登錄表單確認', 'task-assessment', a.id, 'primary') : button('登錄聯繫結果', 'task-contact', t.caseId, 'primary'))}</div>`;
    dialog.showModal();
  }

  function focusCurrentView() {
    if(dialog.open) return;
    const [page,,section] = location.hash.slice(1).split('/');
    const chosen = page==='detail' && ['visits','line'].includes(section) ? document.querySelector('#case-'+section) : null;
    if(chosen) chosen.focus({preventScroll:true});
    else document.querySelector('#main')?.focus();
  }
  document.addEventListener('click', async event => {
    if (saving) return;
    const caseAnchor = event.target.closest('a[href^="#detail/"]') || event.target.closest('a[href^="#line/"]');
    if (caseAnchor && user && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      const href = caseAnchor.getAttribute('href');
      if (dialog.open) dialog.close();
      const taskId = caseAnchor.getAttribute('data-case-task');
      const task = data.tasks.find(t=>t.id===taskId);
      pendingCaseTask = task && href===`#detail/${encodeURIComponent(task.caseId)}/line` ? task.id : '';
      if (location.hash === href) {
        render();
        focusCurrentView();
      } else {
        location.hash = href;
      }
      return;
    }
    // 首頁摘要顯示所有未完成待辦，進入時同步清除舊篩選。
    const summary = event.target.closest('.dashboard-stats a');
    if (summary?.getAttribute('href') === '#notifications') {
      event.preventDefault(); taskCase = ''; taskType = 'all'; taskRange = 'all'; taskState = 'pending'; renderTasks(); document.querySelector('#worklist').scrollIntoView();
    }
    if (event.target.closest('a[href="#home"]')) {
      taskCase = ''; taskRange = 'all'; taskState = 'pending'; taskType = 'all'; filtersOpen = false;
      if (location.hash === '#home') renderTasks();
    }
    const target = event.target.closest('[data-action]');
    if (!target) return;
    const { action, id } = target.dataset;
    if (action === 'close') { dialog.close(); return; }
    if (!user) return;
    if (action === 'logout') { dialog.close(); void fetch('/api/logout',{method:'POST',headers:{Authorization:'Bearer '+token}}).catch(()=>{}); token=''; user = null; render(); return; }
    if (action === 'clear-name') {
      const input = dialog.querySelector('#case-name');
      input.value = '';
      input.focus();
      return;
    }
    if (action === 'archive' || action === 'restore') {
      const restore = action === 'restore';
      const c = fullState.cases.find(item => item.id === id);
      const title = restore ? '復原個案' : '刪除個案';
      const message = restore ? '相關紀錄與待辦將重新顯示。' : '確認刪除後，個案與相關待辦將從工作台移除。資料仍保存在 Neon，可復原。';
      openEditor(title, '<p class="full">' + esc(c.name) + '（' + esc(id) + '）<br>' + message + '</p>', next => {
        const hidden = new Set(next.trashedIds || []);
        if (restore) hidden.delete(id);
        else hidden.add(id);
        next.trashedIds = [...hidden];
        next.audit.unshift({ id: M.uid(), actor: user.name, action: title, caseId: id, at: new Date().toISOString() });
        search = caseStatus = '';
        return restore ? '#detail/' + id + '/overview' : '#cases';
      }, '確認' + title);
      return;
    }
    if (action === 'new-case') caseEditor();
    if (action === 'edit-case') caseEditor(id);
    if (action === 'new-visit') visitEditor(id);
    if (action === 'edit-visit') { const v = data.visits.find(v => v.id === id); visitEditor(v.caseId, v.id); }
    if (action === 'new-assessment') newAssessment(id);
    if (action === 'view-assessment') assessmentView(id);
    if (action === 'notify-assessment') assessmentEditor(id,'notify');
    if (action.startsWith('stage-')) stageEditor(id,Number(action.slice(6)));
    if (action === 'edit-assessment') {
      if (dialog.open) dialog.close();
      assessmentEditor(id);
    }
    if (action === 'new-contact') contactEditor(id);
    if (action === 'task') taskEditor(id);
    if (action === 'task-contact') { dialog.close(); contactEditor(id, currentTask); }
    if (action === 'task-assessment') { dialog.close(); assessmentEditor(id); }
    if (action === 'case-tasks') {
      taskCase = id; taskType = 'all'; taskRange = 'all'; taskState = 'pending';
      location.hash = '#notifications';
    }
    if (action === 'reopen') {
      if(!M.formOperationsEnabled && M.isFormTask(data.tasks.find(t=>t.id===id))){toast(formPausedMessage);return;}
      dialog.close();
      openEditor('重新開啟待辦', textarea('reason', '重新開啟原因（必填）', '', true), (next, values) => M.reopenTask(next, id, values.reason, user.name));
    }
    if (user.role === '系統管理員' && action === 'reset') {
      previousFocus = document.activeElement;
      dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">重設全部假資料？</h2></div><div class="task-detail"><p>此操作會重設四位示範個案及所有追蹤、回診、表單、待辦和聯繫紀錄。額外新增的個案基本資料仍保留。其他網站資料不受影響。</p><p id="reset-error" class="form-error" role="alert"></p></div><div class="dialog-actions">${button('取消', 'close', '', 'secondary')}${button('確認重設', 'confirm-reset', '', 'danger')}</div>`;
      dialog.showModal();
    }
    if (user.role === '系統管理員' && action === 'confirm-reset') {
      if (fullState.trashedIds?.length) {
        document.querySelector('#reset-error').textContent = '請先前往 #trash 復原已刪除的個案，再重設資料。';
        return;
      }
      saving = true;
      target.disabled = true;
      try {
        const resetState = window.makeClinicSeed();
        const seedIds = new Set(resetState.cases.map(c => c.id));
        const retained = fullState.cases.filter(c => !seedIds.has(c.id));
        resetState.cases.push(...retained);
        for (const c of retained) {
          if (fullState.caseDetails?.[c.id]) {
            resetState.caseDetails ||= {};
            resetState.caseDetails[c.id] = M.clone(fullState.caseDetails[c.id]);
          }
        }
        await persist(resetState,true); loadState((await requestState()).data); dialog.close(); render(); toast('已恢復預設假資料。'); }
      catch (error) { document.querySelector('#reset-error').textContent = error.message; }
      finally { saving = false; target.disabled = false; }
    }
  });
  window.addEventListener('hashchange', () => { if (saving) return; if (dialog.open) dialog.close(); render(); focusCurrentView(); });
  // Tick only the clock element once per second. Re-render the worklists only
  // when the Taipei calendar date changes and no form is being edited.
  function refreshDate() {
    if (!user) return;
    const now = new Date();
    const clock = document.querySelector('#header-clock');
    if (clock) {
      const display = formatClock(now);
      if (clock.textContent !== display) clock.textContent = display;
      clock.dateTime = now.toISOString();
    }
    if (saving || dialog.open || data.referenceDate === M.todayTaipei(now)) return;
    render();
  }
  window.setInterval(refreshDate, 1000);
  window.addEventListener('focus', refreshDate);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshDate(); });
  dialog.addEventListener('close', refreshDate);
  render();
})();
