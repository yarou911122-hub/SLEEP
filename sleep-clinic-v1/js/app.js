/* 畫面、導覽與表單事件。資料透過同源 API 保存。 */
(() => {
  'use strict';
  const M = window.ClinicModel;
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
  let taskRange = 'due';
  let taskState = 'pending';
  let assessmentFilter = '';
  let currentTask = '';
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
  const heading = (title, description, action = '') => `<div class="page-heading"><div><p class="eyebrow">睡眠門診個案管理</p><h1>${title}</h1><p>${description}</p></div>${action}</div>`;
  const person = id => data.cases.find(c => c.id === id);
  const lastMatch = (items, test) => {
    for (let i = items.length - 1; i >= 0; i--) if (test(items[i])) return items[i];
  };
  const personLink = id => `${link(esc(person(id)?.name || '找不到個案'), `#detail/${encodeURIComponent(id)}/overview`)}<small class="cell-sub">${esc(id)}</small>`;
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
  async function persist(next, reset = false) {
    if (!M.validate(next)) throw Error('資料檢核未通過，請確認日期與欄位。輸入內容已保留。');
    const result = await requestState({
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision, data: next, reset }),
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
        await persist(next);
        dialog.close();
        if (typeof after === 'string' && location.hash !== after) location.hash = after;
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
    app.innerHTML = `<main id="main" class="login-page"><div class="login-intro"><div class="brand"><span class="brand-mark">眠</span><div>睡眠門診<small>個案管理系統</small></div></div><p class="eyebrow">醫護工作台 / V1</p><h1>把每一次追蹤<br>接續得更清楚。</h1><p>從今天的待辦開始，集中管理個案、回診、評估與人工聯繫紀錄。</p><div class="login-note">Neon 資料庫示範<br>只使用虛構資料，未串接院內系統與 LINE。</div></div><section class="login-card"><h2>進入示範工作台</h2><p>請輸入系統管理員密碼</p><form id="login-form">${field('account', '帳號', 'demo_admin' , 'required autocomplete="off"')}${field('password', '密碼', '', 'type="password" required autocomplete="off"')}<p id="login-error" class="form-error" role="alert"></p><button class="primary" type="submit">登入示範</button></form><div class="credentials"><p>系統管理員：<code>demo_admin</code></p></div><p class="small">請使用管理者提供的密碼，僅限虛構資料。</p></section></main>`;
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
    const nav = [['home', '工作首頁'], ['cases', '個案管理'], ['visits', '回診管理'], ['assessments', '評估表單'], ['line','LINE 聯繫管理']];
    if (user.role === '系統管理員') nav.push(['settings', '系統設定']);
    app.innerHTML = `<div class="app-shell"><aside class="sidebar"><a class="brand" href="#home"><span class="brand-mark">眠</span><div>睡眠門診<small>個案管理系統</small></div></a><p class="nav-label">我的工作區</p><nav aria-label="主要導覽">${nav.map(([key, name]) => `<a href="#${key}" ${key === (page === 'detail' ? 'cases' : page) ? 'class="active" aria-current="page"' : ''}>${name}</a>`).join('')}</nav><div class="sidebar-bottom"><span class="version">V1 · 人工作業原型</span><p>查找個案、完成聯繫，<br>回系統留下處理紀錄。</p><div class="user-block"><strong>${user.name}</strong><span>${user.role}</span></div>${button('登出', 'logout', '', 'sidebar-button')}</div></aside><div class="workspace"><header class="topbar"><span>今日日期（台灣） <strong>${data.referenceDate}</strong></span><span class="demo-label">假資料 · Neon 保存</span></header><main id="main" tabindex="-1"></main><footer>僅供操作驗收。LINE 聯繫須在外部人工完成；「已處理」不代表已讀。<br>請勿輸入真實個資。</footer></div></div>`;
  }
  function taskRows(tasks) {
    return tasks.map(t => [personLink(t.caseId), `<strong class="row-title">${esc(t.visitId && t.type === '回診提醒' ? '提醒回診時間與地點' : t.title)}</strong><small class="cell-sub">${esc(t.type)}</small>`, `<span class="${t.due < data.referenceDate && t.status !== '已處理' ? 'overdue' : ''}">${t.due}</span>`, badge(t.status), button(t.status === '已處理' ? '查看結果' : '處理待辦', 'task', t.id, 'secondary compact')]);
  }
  function home(main) {
    const overdue = data.tasks.filter(t => t.status !== '已處理' && t.due < data.referenceDate).length;
    const forms = data.assessments.filter(a => a.status !== '已確認').length;
    const contacts = data.tasks.filter(t => t.status !== '已處理').length;
    const month = data.referenceDate.slice(0, 7);
    const monthVisits = data.visits.filter(v => v.date.startsWith(month) && v.status !== '已取消').length;
    const recent = data.visits.filter(v => v.date >= data.referenceDate && v.status === '已安排').sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`)).slice(0, 5);
    const counts = ['追蹤中', '待初診', '已結案'].map(status => data.cases.filter(c => c.status === status).length);
    const total = data.cases.length;
    const first = total ? counts[0] / total * 100 : 0;
    const second = total ? (counts[0] + counts[1]) / total * 100 : 0;
    const chart = `<div class="case-chart"><div class="donut" role="img" aria-label="個案共 ${total} 人：追蹤中 ${counts[0]} 人、待初診 ${counts[1]} 人、已結案 ${counts[2]} 人" style="--segment-one:${first}%;--segment-two:${second}%"><div><strong>${total}</strong><span>個案總數</span></div></div><ul class="chart-legend">${['追蹤中', '待初診', '已結案'].map((name, i) => `<li><span class="legend-name"><i class="legend-color color-${i}"></i>${name}</span><strong>${counts[i]}</strong></li>`).join('')}</ul></div><p class="chart-note">依目前個案狀態統計，每位個案僅計一次。</p>`;
    main.innerHTML = heading(`您好，${esc(user.name)}`, `今日日期 ${data.referenceDate} · ${user.role}`) + `<div class="stats dashboard-stats">${[['個案總數', total, '目前收案人數', '#cases'], ['本月回診', monthVisits, `${month}，不含取消`, '#visits'], ['待確認表單', forms, '尚未人工確認', '#assessments'], ['待辦事項', contacts, `逾期 ${overdue} 件 · 查看全部`, '#notifications']].map(([label, count, hint, href]) => `<a class="stat" href="${href}"><span>${label}</span><strong>${count}</strong><span class="stat-hint">${hint}</span></a>`).join('')}</div><div id="worklist"></div><div class="dashboard-grid">${panel('近期回診名單', table(['回診日期', '個案', '狀態', '備註'], recent.map(v => [v.date + `<small class="cell-sub">${v.time}</small>`, personLink(v.caseId), badge(M.visitStatus(v, data.referenceDate)), esc(v.location)])), link('查看全部', '#visits'))}${panel('個案狀態統計', chart)}</div>`;
    renderTasks();
  }
  function cases(main) {
    main.innerHTML = heading('個案管理', '可用姓名或模擬病歷號查詢既有個案，或直接新增個案。', '<div class="actions">' + button('＋ 新增個案', 'new-case', '', 'primary') + '</div>') + panel('個案清單', `<div class="filters case-query"><label class="search-field">姓名／模擬病歷號<input id="case-search" type="search" placeholder="姓名、100001 或 DEMO-001" value="${esc(search)}"></label><label>個案狀態<select id="case-status"><option value="">全部狀態</option>${options(['待初診', '追蹤中', '已結案'], caseStatus)}</select></label><div class="query-buttons">${button('查詢', 'query-cases', '', 'primary')}${button('清除', 'clear-cases', '', 'secondary')}</div></div><div class="list-summary"><span id="result-count" aria-live="polite"></span></div><div id="case-results"></div>`);
    function update() {
      search = document.querySelector('#case-search').value;
      caseStatus = document.querySelector('#case-status').value;
      const q = search.trim().toLowerCase();
      const found = data.cases.filter(c => `${c.id} ${c.name}`.toLowerCase().includes(q) && (!caseStatus || c.status === caseStatus));
      const matchesAny = data.cases.some(c => `${c.id} ${c.name}`.toLowerCase().includes(q));
      document.querySelector('#result-count').textContent = `共 ${found.length} 位個案`;
      document.querySelector('#case-results').innerHTML = table(['個案', '狀態', '下次回診', '未完成待辦', '操作'], found.map(c => {
        const visit = M.nextVisit(data, c.id);
        return [personLink(c.id), badge(c.status), visit ? `${visit.date}<small class="cell-sub">${visit.time} · ${esc(visit.location)}</small>` : '尚未安排', `${data.tasks.filter(t => t.caseId === c.id && t.status !== '已處理').length} 件`, link('查看個案', `#detail/${c.id}/overview`, 'button secondary compact')];
      }), q && !matchesAny ? '查無個案。請確認查詢條件，或按「新增個案」收案。' : '沒有符合條件的個案，請調整搜尋或狀態。');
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
  function detail(main, id, requestedTab) {
    const c = person(id);
    if (!c) { main.innerHTML = heading('找不到個案', '此識別碼不存在，請返回清單重新搜尋。') + link('返回個案清單', '#cases'); return; }
    const tabs = [['overview', '基本資料'], ['followup', '門診與追蹤紀錄'], ['visits', '回診紀錄'], ['assessment', '評估表單'], ['contact','LINE 聯繫紀錄']];

    const tab = tabs.some(([key]) => key === requestedTab) ? requestedTab : 'overview';
    main.innerHTML = `<div class="breadcrumbs">${link('個案管理', '#cases')}<span>／</span><span>個案詳細資料</span></div>` + heading('個案詳細資料', `${esc(c.name)} · ${esc(c.id)}`, '<div class="actions">' + button('編輯資料', 'edit-case', id, 'primary') + button('刪除個案', 'archive', id, 'danger') + '</div>') + `<nav class="tabs" aria-label="個案資料分頁">${tabs.map(([key, title]) => `<a href="#detail/${c.id}/${key}" ${key === tab ? 'class="active" aria-current="page"' : ''}>${title}</a>`).join('')}</nav><div id="detail-content"></div>`;
    const content = document.querySelector('#detail-content');
    if (tab === 'overview') {
      const visit = M.nextVisit(data, id);
      content.innerHTML = `<div class="patient-layout">${panel('基本資料', `<dl class="patient-facts"><div><dt>模擬病歷號</dt><dd>${esc(c.id.replace(/^DEMO-/,''))}</dd></div><div><dt>姓名</dt><dd>${esc(c.name)}</dd></div><div><dt>收案日期</dt><dd>${c.enrolled}</dd></div><div><dt>個案狀態</dt><dd>${badge(c.status)}</dd></div><div><dt>未完成待辦</dt><dd>${data.tasks.filter(t => t.caseId === id && t.status !== '已處理').length} 件</dd></div><div><dt>備註</dt><dd class="preserve">${esc(c.note || '尚無備註')}</dd></div></dl>`)}<div>${panel('下一次回診', visit ? `<div class="next-visit"><strong>${visit.date}</strong><p>${visit.time} · ${esc(visit.location)}</p>${button('登記回診紀錄', 'visit-record', id, 'primary')}</div>` : `<div class="next-visit"><p>尚未安排回診</p>${button('安排回診', 'new-visit', id, 'primary')}</div>`)}${panel('快速操作', `<div class='quick-links'>${button('新增追蹤紀錄', 'new-record', id, 'quiet')}${button('查看個案待辦', 'case-tasks', id, 'quiet')}</div>`)}</div></div>`;
    }
    if (tab === 'visits') content.innerHTML = panel('回診安排', visitTable(data.visits.filter(v => v.caseId === id)), button('安排回診', 'new-visit', id, 'secondary compact'));
    if (tab === 'assessment') content.innerHTML = `<p class="section-note">傳送連結不代表已填寫。請人工查閱回覆後，再登錄「已確認」。</p>` + panel('評估表單', assessmentTable(data.assessments.filter(a => a.caseId === id)), button('新增表單追蹤', 'new-assessment', id, 'secondary compact'));
    if (tab === 'contact') content.innerHTML = lineDetail(id);
    if (tab === 'followup') content.innerHTML = panel('追蹤紀錄', '<p class="section-note">門診與電話追蹤依日期排列，官方 LINE 請至「LINE 聯繫紀錄」登錄。</p>' + recordList(id), button('新增追蹤紀錄', 'new-record', id, 'primary compact'));
  }
  function visitCalendar(main, month = data.referenceDate.slice(0, 7), selected = '') {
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
    main.innerHTML = heading('回診管理', '點選日期查看當天安排。月曆數量不含已取消的回診。', link('選取個案安排回診', '#cases', 'button primary'))
      + panel(month + ' 回診行事曆', '<div class="visit-calendar">' + [...'日一二三四五六'].map(d => '<b>'+d+'</b>').join('') + days + '</div>', controls)
      + panel(selected || '所有回診安排', visitTable(rows), selected ? '<button class="secondary compact" data-date="">查看全部</button>' : '');
    main.querySelectorAll('[data-date]').forEach(el => el.onclick = () => visitCalendar(main, month, el.dataset.date));
    main.querySelectorAll('[data-step]').forEach(el => el.onclick = () => {
      const step = Number(el.dataset.step);
      visitCalendar(main, step ? new Date(Date.UTC(year, number-1+step, 1)).toISOString().slice(0,7) : undefined);
    });
  }
  function visitTable(items) {
    return table(['個案', '回診日期／時間', '地點', '狀態', '操作'], [...items].sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`)).map(v => [personLink(v.caseId), `${v.date}<small class="cell-sub">${v.time}</small>`, esc(v.location), badge(M.visitStatus(v, data.referenceDate)), button('修改安排', 'edit-visit', v.id, 'secondary compact')]));
  }
  function recordList(id, lineOnly = false) {
    const rows = [...data.records, ...data.contacts].filter(r => (!id || r.caseId === id) && (Boolean(r.channel?.includes('LINE') || r.kind?.includes('LINE')) === lineOnly)).sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
    return `<div class="timeline">${rows.length ? rows.map(r => r.channel ? `<article>${!id ? personLink(r.caseId) : ""}<div class="record-heading"><strong>${r.date} · ${esc(r.channel)}</strong>${badge(r.status)}</div><h3>${esc(r.type)}</h3><p class="preserve">${esc(r.note)}</p><small>${esc(r.createdBy)} · 登錄於 ${stamp(r.createdAt)}</small></article>` : `<article>${!id ? personLink(r.caseId) : ""}<div class="record-heading"><strong>${r.date}</strong><span>${esc(r.kind)}</span></div><p class="preserve">${esc(r.content)}</p>${r.nextDate ? `<p>下次追蹤：${r.nextDate}</p>` : ''}<small>${esc(r.createdBy)} · 登錄於 ${stamp(r.createdAt)}</small></article>`).join('') : '<p class="empty">尚無紀錄。</p>'}</div>`;
  }
  function assessmentTable(items) {
    return table(['個案／表單', '狀態', '傳送／確認日期', '操作'], items.map(a => [personLink(a.caseId) + `<span class="cell-sub">${esc(a.name)}</span>`, badge(a.status), `傳送：${a.sentDate || '—'}<small class="cell-sub">確認：${a.confirmedDate || '—'}</small>`, `<div class="actions">${button('查看內容與結果', 'view-form', a.id, 'secondary compact')}${button('連結尚未設定', 'form-link-info', a.id, 'quiet compact')}${button('登錄傳送與確認', 'edit-assessment', a.id, 'secondary compact')}</div>`]));
  }




  let taskCase = '';
  function renderTasks() {
    const main = document.querySelector('#worklist');
    const filtered = data.tasks.filter(t => (!taskCase || t.caseId === taskCase) && (taskState === 'all' || (taskState === 'done' ? t.status === '已處理' : t.status !== '已處理')) && (taskType === 'all' || (taskType === 'contact' ? !['表單確認', '回診提醒'].includes(t.type) : t.type === taskType)) && (taskRange === 'all' || (taskRange === 'overdue' ? t.due < data.referenceDate : taskRange === 'today' ? t.due === data.referenceDate : t.due <= data.referenceDate))).sort((a, b) => a.due.localeCompare(b.due));
    main.innerHTML = panel('工作待辦', `<div class="filters"><label>個案<select id="task-case"><option value="">全部個案</option>${data.cases.map(c => `<option value="${esc(c.id)}" ${taskCase === c.id ? "selected" : ""}>${esc(c.name)} · ${esc(c.id)}</option>`).join("")}</select></label><label>事項類型<select id="task-type"><option value="all">全部類型</option><option value="contact" ${taskType === 'contact' ? 'selected' : ''}>一般聯繫與回診確認</option>${options(['回診確認', '回診提醒', '表單確認', '一般聯繫'], taskType)}</select></label><label>日期範圍<select id="task-range"><option value="due" ${taskRange === 'due' ? 'selected' : ''}>已到期（含逾期）</option><option value="overdue" ${taskRange === "overdue" ? "selected" : ""}>早於今日</option><option value="today" ${taskRange === 'today' ? 'selected' : ''}>今日到期</option><option value="all" ${taskRange === 'all' ? 'selected' : ''}>全部日期</option></select></label><label>處理狀態<select id="task-state"><option value="pending" ${taskState === 'pending' ? 'selected' : ''}>未完成</option><option value="done" ${taskState === 'done' ? 'selected' : ''}>已處理</option><option value="all" ${taskState === 'all' ? 'selected' : ''}>全部狀態</option></select></label></div><p class="result-count">共 ${filtered.length} 件</p>` + table(['個案', '待辦事項', '到期日', '狀態', '操作'], taskRows(filtered)));
    for (const [id, set] of [['task-case', v => taskCase = v], ['task-type', v => taskType = v], ['task-range', v => taskRange = v], ['task-state', v => taskState = v]]) document.querySelector(`#${id}`).addEventListener('change', e => { set(e.target.value); renderTasks(); document.querySelector(`#${id}`).focus(); });
  }
  function settings(main) {
    if (user.role !== '系統管理員') { main.innerHTML = heading('此頁僅供管理員使用', '目前示範角色無法使用系統設定。') + link('返回工作首頁', '#home'); return; }
    main.innerHTML = heading('系統設定', '管理資料重設與操作紀錄；平台日期依台灣時間自動更新。') + panel('示範環境', `<div class="settings-copy"><p>今日日期（台灣）：<strong>${data.referenceDate}</strong></p><p>示範資料保存在 Neon PostgreSQL。登入角色和操作紀錄供示範使用。</p><div class="actions">${button('重設全部假資料', 'reset', '', 'danger')}</div></div>`) + panel('第二階段：尚未啟用', '<div class="panel-copy"><p>LINE API、身分綁定、院內介接、排程與重試均未啟用。</p></div>') + panel('示範操作紀錄', table(['時間（台北）', '示範角色', '操作', '個案'], data.audit.slice(0, 50).map(a => [stamp(a.at), esc(a.actor), esc(a.action), esc(a.caseId || '—')]), '尚無操作紀錄。'));
  }
  function render() {
    if (!user) { renderLogin(); return; }
    data.referenceDate = M.todayTaipei();
    const [raw, id, tab] = location.hash.slice(1).split('/');
    const page = ['home', 'cases', 'detail', 'visits', 'assessments', 'settings', 'trash','line'].includes(raw) ? raw : 'home';
    const titles = { line: 'LINE 聯繫管理', trash: '已刪除個案', home: '工作首頁', cases: '個案管理', detail: '個案詳細資料', visits: '回診管理', assessments: '評估表單', settings: '系統設定' };
    document.title = `${titles[page]}｜睡眠門診`;
    shell(page === 'trash' ? 'cases' : page);
    const main = document.querySelector('#main');
    if (page === 'home') home(main);
    if (page === 'line') linePage(main);
    if (page === 'cases') cases(main);
    if (page === 'trash') {
      const rows = fullState.cases.filter(c => data.trashedIds?.includes(c.id))
        .map(c => [esc(c.name), esc(c.id), button('復原個案', 'restore', c.id, 'primary compact')]);
      main.innerHTML = heading('已刪除個案', '復原後，個案與相關紀錄會一起回到工作台。', link('返回個案清單', '#cases', 'button secondary'))
        + panel('已移除個案', table(['姓名', '識別碼', '操作'], rows, '已刪除個案是空的。'));
    }
    if (page === 'detail') detail(main, id, tab);
    if (raw === 'notifications') document.querySelector('#worklist').scrollIntoView();
    if (page === 'settings') settings(main);
    if (page === "visits") visitCalendar(main);
    if (page === 'assessments') {
      main.innerHTML = heading('評估表單', '追蹤傳送與人工查閱結果，不自動匯入回覆或計分。') + panel('表單追蹤', `<div class="filters"><label>表單狀態<select id="assessment-filter"><option value="">全部狀態</option>${options(['待填寫', '待確認', '已確認'], assessmentFilter)}</select></label></div>` + assessmentTable(data.assessments.filter(a => !assessmentFilter || a.status === assessmentFilter)));
      document.querySelector('#assessment-filter').addEventListener('change', e => { assessmentFilter = e.target.value; render(); document.querySelector('#assessment-filter').focus(); });
    }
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

  const stages = ['確認加入官方 LINE','發送看診單','確認看診時間','傳送評估表單','確認表單回覆','回診前一天提醒'];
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
        note = forms.length ? done+' / '+forms.length+' 份' : '尚未建立表單';
        status = !forms.length ? '待建立' : done === forms.length ? '已處理' : i === 3 ? '待傳送' : '待確認';
        action = forms.length ? link('查看表單', '#detail/'+id+'/assessment', 'button secondary compact') : button('新增表單','new-assessment',id,'secondary compact');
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
  function linePage(main) {
    const rows = data.cases.filter(c => c.status !== '已結案').map(c => {
      const items = progress(c.id);
      const done = items.filter(s => s.status === '已處理').length;
      const todo = items.filter(s => s.status !== '已處理');
      return [personLink(c.id), `<progress max="6" value="${done}"></progress> ${done}/6`,
        todo.map(s => esc(s.title)).join('、') || '已全部處理',
        link('查看進度', '#detail/'+c.id+'/contact','button primary compact')];
    });
    main.innerHTML = heading('LINE 聯繫管理','請使用官方 LINE 人工聯繫，再回到系統登錄。這裡不會自動傳送訊息或判定已讀。')
      + panel('聯繫進度',table(['未結案個案','已完成','尚未完成的事項','操作'],rows))
      + panel('聯繫待辦',table(['個案','事項','到期日','狀態','操作'],taskRows(M.pending(data,'all','all'))))
      + panel('歷史聯繫紀錄',recordList(null,true));
  }
  function lineDetail(id) {
    const steps = progress(id);
    return panel('LINE 聯繫進度',table(['聯繫事項','處理狀態','相關資訊','操作'], steps.map((s,i) =>
      [(i+1)+'．'+s.title,badge(s.status),esc(s.note || '—'),s.action])))
      + panel('聯繫紀錄',recordList(id,true),button('登錄其他聯繫','new-contact',id,'secondary compact'));
  }
  function stageEditor(id,i) {
    const step = progress(id)[i];
    openEditor(step.title, `<p class="full form-context">${esc(person(id).name)} · ${esc(step.note)}<br>請在官方 LINE 人工操作後登錄。</p>`
      + dateField('date','聯繫日期') + select('status','處理狀態',['待聯繫','等待回覆','已處理'],step.status)
      + textarea('note','聯繫內容與結果（必填）','',true)
      + '<label class="checkbox full"><input type="checkbox" name="checked">我已實際完成此步驟（已處理時必勾）</label>',
      (next,v) => {
        M.addContact(next,{...v,caseId:id,type:step.title,channel:'官方 LINE（人工）',stage:i,scope:step.scope,taskId:step.taskId},user.name);
      });
  }

  const questions = ['近期平均每晚睡多久？','通常需要多久才能入睡？','白天精神狀況如何？'];
  function viewForm(id) {
    const a = data.assessments.find(item => item.id === id);
    const sample = a.id === 'A3' && a.status === '已確認' && !a.answers?.some(Boolean);
    const answers = sample ? ['約 6 小時','約 30 分鐘','午後容易疲倦'] : a.answers || [];
    previousFocus = document.activeElement;
    dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">${esc(a.name)}</h2>${button('關閉','close','','quiet')}</div>
      <div class="task-detail"><p>${esc(person(a.caseId).name)} · ${badge(a.status)}</p>
      <p>睡眠問卷示範題組 · ${sample ? '以下是範例答案，非實際回覆' : '人工登錄結果'}，不計分。</p>
      ${questions.map((q,i) => `<h3>${i+1}. ${q}</h3><p>${esc(answers[i] || '尚未登錄')}</p>`).join('')}
      <p>傳送日 ${esc(a.sentDate || '—')} · 確認日 ${esc(a.confirmedDate || '—')}</p>
      <p>備註：${esc(a.note || '無')}</p></div><div class="dialog-actions">${button('登錄結果','edit-assessment',id,'primary')}</div>`;
    dialog.showModal();
  }


  function caseEditor(id) {
    const c = id ? person(id) : { id: !fullState.cases.some(item => item.id === search.trim().toUpperCase().replace(/^(?!DEMO-)/,'DEMO-')) && /^(DEMO-[A-Z0-9-]{1,24}|[0-9]{1,24})$/.test(search.trim().toUpperCase()) ? search.trim().toUpperCase() : '', name: '', enrolled: M.todayTaipei(), status: '追蹤中', note: '' };
    const caseNameField = `<div class="case-name"><label for="case-name">姓名（必填）</label>
      <button type="button" data-action="clear-name">清空姓名</button>
      <input id="case-name" type="text" name="name" autocomplete="off" required maxlength="40" value="${esc(c.name)}" placeholder="請使用虛構姓名"></div>`;
    openEditor(id ? '編輯基本資料' : '新增個案', field('id', '模擬病歷號（必填）', c.id, `required maxlength="29" placeholder="例如 100001" ${id ? 'readonly' : ''}`) + caseNameField + (id ? '' : '<p id="lookup-note" class="full small" role="status"></p>') + dateField('enrolled', '收案日期', c.enrolled) + select('status', '個案狀態', ['待初診', '追蹤中', '已結案'], c.status) + textarea('note', '管理備註', c.note), (next, values) => {
      const raw = values.id.trim().toUpperCase();
      if (!id && !/^(?:[0-9]{1,24}|DEMO-[A-Z0-9-]{1,24})$/.test(raw)) throw Error('請填數字病歷號或 DEMO- 開頭的示範編號。');
      values.id = raw.startsWith('DEMO-') ? raw : 'DEMO-' + raw;
      return `#detail/${M.saveCase(next, values, user.name, id)}/overview`;
    });
    if (!id) bindChartLookup();
  }
  function recordEditor(id) {
    openEditor('新增追蹤紀錄', `<p class="full form-context">${esc(person(id).name)} · ${esc(id)}</p>` + dateField('date', '追蹤日期') + select('kind', '追蹤方式', ['門診諮詢', '電話追蹤', '其他'], '門診諮詢') + textarea('content', '追蹤內容與結果（必填）', '', true) + dateField('nextDate', '下次追蹤日期（選填）', '', false) + '<p class="small">填寫下次追蹤日期後，會建立一筆一般聯繫待辦。</p>', (next, values) => { M.addRecord(next, { ...values, caseId: id }, user.name); return `#detail/${id}/followup`; });
  }
  function visitEditor(caseId, visitId) {
    const v = visitId ? data.visits.find(item => item.id === visitId) : { date: M.todayTaipei(), time: '09:00', location: '', status: '已安排' };
    openEditor(visitId ? '修改回診安排' : '安排回診', `<p class="full form-context">${esc(person(caseId).name)} · ${esc(caseId)}</p>` + dateField('date', '回診日期', v.date) + field('time', '回診時間（必填）', v.time, 'type="time" required') + field('location', '回診地點（必填）', v.location, 'required maxlength="80"') + select('status', '回診狀態', ['已安排', '已完成', '已取消'], v.status) + '<p class="full small">已安排的回診不能新增或改到過去日期；補登歷史紀錄請選「已完成」或「已取消」。安排回診會建立前一天的提醒；時間或地點異動會重新開啟提醒。完成或取消回診會關閉對應提醒。</p>', (next, values) => { M.saveVisit(next, { ...values, caseId }, user.name, visitId); return `#detail/${caseId}/visits`; });
  }
  function assessmentEditor(id) {
    const a = data.assessments.find(item => item.id === id);
    openEditor('登錄表單人工確認', `<p class="full form-context">${esc(person(a.caseId).name)} · ${esc(a.name)}</p>` + select('status', '填寫／確認狀態', ['待填寫', '待確認', '已確認'], a.status) + dateField('sentDate', '人工傳送日期（選填）', a.sentDate, false) + dateField('confirmedDate', '人工確認日期（已確認時必填）', a.confirmedDate, false) + `<label class="checkbox full"><input type="checkbox" name="checked">我已人工查閱並核對回覆，才登錄為「已確認」</label>` + '<p class="full small">睡眠問卷示範題組 · 以下答案可選填，只限虛構資料。</p>' + questions.map((q,i) => field('answer'+i,q,a.answers?.[i] || '', 'maxlength="120"')).join('') + '<label class="checkbox full"><input type="checkbox" name="viaLine">本次新增或更改日期的傳送、確認作業透過官方 LINE 完成，同步登錄聯繫紀錄</label>' + textarea('note', '確認備註', a.note), (next, values) => { M.saveAssessment(next, id, values, user.name);
      const item = next.assessments.find(row => row.id === id);
      item.answers = questions.map((_,i) => values['answer'+i].trim());
      if (values.viaLine) for (const [key, type] of [['sentDate',stages[3]],['confirmedDate',stages[4]]]) {
        if (item[key] && item[key] !== a[key]) next.contacts.push({id:M.uid(),caseId:a.caseId,date:item[key],channel:'官方 LINE（人工）',type,status:'已處理',note:a.name,createdBy:user.name,createdAt:new Date().toISOString()});
      } return `#detail/${a.caseId}/assessment`; });
  }
  function newAssessment(id) {
    openEditor('新增表單追蹤', `<p class="full form-context">${esc(person(id).name)} · ${esc(id)}</p>` + field('name', '表單名稱（必填）', '睡眠評估（示意）', 'required maxlength="80"') + dateField('due', '追蹤到期日'), (next, values) => {
      const name = values.name.trim();
      if (!name) throw Error('請填寫表單名稱。');
      if (next.assessments.some(a => a.caseId === id && a.name === name && a.status !== '已確認')) throw Error('已有同名未完成表單，請先處理既有追蹤。');
      const assessmentId = M.uid();
      next.assessments.push({ id: assessmentId, caseId: id, name, status: '待填寫', sentDate: '', confirmedDate: '', note: '' });
      next.tasks.push({ id: M.uid(), caseId: id, type: '表單確認', title: `追蹤${name}回覆`, due: values.due, status: '待聯繫', result: '', assessmentId });
      next.audit.unshift({ id: M.uid(), actor: user.name, action: '新增表單追蹤', caseId: id, at: new Date().toISOString() });
      return `#detail/${id}/assessment`;
    });
  }
  function contactEditor(caseId, taskId) {
    const task = taskId && data.tasks.find(t => t.id === taskId);
    const tasks = data.tasks.filter(t => t.caseId === caseId && t.status !== '已處理');
    openEditor('登錄聯繫結果', `<p class="full form-context">${esc(person(caseId).name)} · ${esc(caseId)}</p><label class="full">對應待辦<select name="taskId"><option value="">僅新增聯繫紀錄</option>${tasks.map(t => `<option value="${esc(t.id)}" ${t.id === taskId ? 'selected' : ''}>${esc(t.title)}</option>`).join('')}</select></label>` + dateField('date', '聯繫日期') + select('channel', '聯繫管道', ['官方 LINE（人工）', '電話', '現場', '其他'], '官方 LINE（人工）') + select('type', '聯繫事項', ['回診確認', '回診提醒', '表單確認', '一般聯繫'], task?.type || '一般聯繫') + select('status', '處理結果', ['待聯繫', '等待回覆', '已處理'], task?.status || '待聯繫') + textarea('note', '聯繫內容與結果（必填）', '', true) + '<label class="checkbox full"><input type="checkbox" name="checked">我已完成實際聯繫與處理，才登錄為「已處理」</label><p class="full small">僅傳送訊息但仍需回覆時，請選「等待回覆」。表單待辦須至評估分頁人工確認後完成。</p>', (next, values) => { M.addContact(next, { ...values, caseId }, user.name); return '#detail/'+caseId+(values.channel.includes('LINE') ? '/contact' : '/followup'); });
  }
  function taskEditor(id) {
    const t = data.tasks.find(task => task.id === id);
    if (!t) return;
    currentTask = id;
    previousFocus = document.activeElement;
    const a = t.assessmentId && data.assessments.find(a => a.id === t.assessmentId);
    const visit = t.visitId && data.visits.find(v => v.id === t.visitId);
    dialog.innerHTML = `<div class="dialog-heading"><div><p class="eyebrow">${esc(person(t.caseId).name)} · ${esc(t.caseId)}</p><h2 id="dialog-title">${esc(t.visitId && t.type === '回診提醒' ? '提醒回診時間與地點' : t.title)}</h2></div>${button('關閉', 'close', '', 'quiet')}</div><div class="task-detail"><dl class="details"><div><dt>到期日</dt><dd>${t.due}</dd></div><div><dt>處理狀態</dt><dd>${badge(t.status)}</dd></div></dl>${visit ? `<div class="notice">回診：${visit.date} ${visit.time}<br>地點：${esc(visit.location)}</div>` : ''}<p class="preserve">${esc(t.result || '尚未登錄處理結果。')}</p><p class="small">請人工核對後登錄。此狀態由人工登錄。</p></div><div class="dialog-actions">${link('查看個案', `#detail/${t.caseId}/${a ? 'assessment' : 'contact'}`, 'button secondary')}${t.status === '已處理' ? (a ? button('調整表單狀態', 'task-assessment', a.id, 'secondary') : button('重新開啟', 'reopen', t.id, 'secondary')) : (a ? button('登錄表單確認', 'task-assessment', a.id, 'primary') : button('登錄聯繫結果', 'task-contact', t.caseId, 'primary'))}</div>`;
    dialog.showModal();
  }

  document.addEventListener('click', async event => {
    if (saving) return;
    const caseAnchor = event.target.closest('a[href^="#detail/"]');
    if (caseAnchor && user && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      const href = caseAnchor.getAttribute('href');
      if (dialog.open) dialog.close();
      if (location.hash === href) {
        render();
        document.querySelector('#main')?.focus();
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
    if (summary?.getAttribute('href') === '#assessments') assessmentFilter = '';
    if (event.target.closest('a[href="#home"]')) {
      taskCase = ''; taskRange = 'due'; taskState = 'pending'; taskType = 'all';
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
    if (action === 'new-record') recordEditor(id);
    if (action === 'visit-record') recordEditor(id);
    if (action === 'new-visit') visitEditor(id);
    if (action === 'edit-visit') { const v = data.visits.find(v => v.id === id); visitEditor(v.caseId, v.id); }
    if (action === 'new-assessment') newAssessment(id);
    if (action === 'view-form') viewForm(id);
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
      dialog.close();
      openEditor('重新開啟待辦', textarea('reason', '重新開啟原因（必填）', '', true), (next, values) => M.reopenTask(next, id, values.reason, user.name));
    }
    if (action === 'form-link-info') {
      const assessment = data.assessments.find(item => item.id === id);
      if (!assessment) { toast('找不到評估表單，請重新選取。'); return; }
      previousFocus = document.activeElement;
      dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">表單連結尚未設定</h2>${button('關閉', 'close', '', 'quiet')}</div><div class="task-detail"><p>${esc(assessment.name)}</p><p>此表單尚未提供正式填答網址。目前只支援人工登錄表單狀態與結果；正式連結須確認後才能提供。</p></div><div class="dialog-actions">${button('關閉', 'close', '', 'secondary')}</div>`;
      dialog.showModal();
      return;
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
      try { await persist(window.makeClinicSeed(),true); loadState((await requestState()).data); dialog.close(); render(); toast('已恢復預設假資料。'); }
      catch (error) { document.querySelector('#reset-error').textContent = error.message; }
      finally { saving = false; target.disabled = false; }
    }
  });
  window.addEventListener('hashchange', () => { if (saving) return; if (dialog.open) dialog.close(); render(); document.querySelector('#main')?.focus(); });
  // Refresh every 30 seconds and on returning to the tab. Avoid tearing down
  // an in-progress form; the save path validates against the current date too.
  function refreshDate() {
    if (!user || saving || dialog.open || data.referenceDate === M.todayTaipei()) return;
    render();
  }
  window.setInterval(refreshDate, 30000);
  window.addEventListener('focus', refreshDate);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshDate(); });
  dialog.addEventListener('close', refreshDate);
  render();
})();
