/* =====================================================================
   Clay Clock — app logic
   Runs in a plain browser AND inside the Capacitor (Android) shell.
   All native features go through the global `Native` object, which is
   replaced with real implementations by native.js when available.
   ===================================================================== */

const pad = n => String(n).padStart(2, '0');
const DAYS = ["S", "M", "T", "W", "T", "F", "S"];

/* ---------- native bridge (default no-op fallbacks for the browser) ---------- */
window.Native = window.Native || {
  ready: Promise.resolve(),
  isNative: false,
  load: async () => { try { return JSON.parse(localStorage.getItem('clayclock') || 'null'); } catch { return null; } },
  save: async (s) => { try { localStorage.setItem('clayclock', JSON.stringify(s)); } catch {} },
  listRingtones: async () => ([{ title: 'Default alarm', uri: '' }]),
  playSound: async () => {},      // preview / ringing
  loopSound: async () => {},      // ring until stopped
  stopSound: async () => {},
  scheduleAlarms: async () => {},
  requestPermissions: async () => {}
};

/* ---------- state ---------- */
let chipOrder = ["all", "Wake up", "Work"];
const folderList = () => chipOrder.filter(x => x !== 'all');
let alarms = [
  { id: 1, h: 6,  m: 30, label: "Big day",   mode: "custom", days: [1,2,3,4,5], folder: "Wake up", rep: true,  every: 10, times: 5, on: true,  sound: null },
  { id: 2, h: 7,  m: 15, label: "Backup",    mode: "custom", days: [1,2,3,4,5], folder: "Wake up", rep: false, every: 10, times: 5, on: false, sound: null },
  { id: 3, h: 8,  m: 45, label: "Standup",   mode: "custom", days: [1,2,3,4,5], folder: "Work",    rep: false, every: 10, times: 5, on: true,  sound: null },
  { id: 4, h: 13, m: 0,  label: "Lunch",     mode: "once",   days: [],          folder: "Work",    rep: false, every: 10, times: 5, on: false, sound: null },
  { id: 5, h: 21, m: 0,  label: "Wind down", mode: "daily",  days: [],          folder: null,      rep: false, every: 10, times: 5, on: true,  sound: null }
];
let activeFolder = "all", editId = null, collapsed = {};
let ringtones = [{ title: 'Default alarm', uri: '' }];

/* ---------- persistence ---------- */
function snapshot() { return { chipOrder, alarms, collapsed, presets }; }
let saveTimer = null;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => Native.save(snapshot()), 150);
}
async function loadState() {
  const s = await Native.load();
  if (s && Array.isArray(s.alarms)) {
    chipOrder = s.chipOrder || chipOrder;
    alarms = s.alarms;
    collapsed = s.collapsed || {};
    if (Array.isArray(s.presets)) presets = s.presets;
  }
}

/* ---------- alarm rendering ---------- */
function repText(a) {
  if (a.mode === 'once') return "Once";
  if (a.mode === 'daily') return "Every day";
  const d = a.days;
  if (d.join() === "1,2,3,4,5") return "Weekdays";
  if (d.join() === "0,6") return "Weekends";
  return d.map(i => DAYS[i]).join(" ");
}
function chipDrag(tok) {
  return `draggable="true" ondragstart="dragStart(event,'${tok}')" ondragover="dragOver(event,'${tok}')" ondragleave="dragLeave(event)" ondrop="dragDrop(event,'${tok}')" ondragend="dragEnd(event)"`;
}
function chipsHTML() {
  let h = '';
  chipOrder.forEach(tok => {
    if (tok === 'all') {
      h += `<div class="chip ${activeFolder === 'all' ? 'active' : ''}" ${chipDrag('all')} onclick="pickFolder('all')">All<span class="ct">${alarms.length}</span></div>`;
    } else {
      const f = tok, c = alarms.filter(a => a.folder === f).length, act = activeFolder === f;
      const dots = act ? `<span class="dots3" draggable="false" onclick="openChipMenu(event,'${esc(f)}')"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg></span>` : '';
      h += `<div class="chip ${act ? 'active' : ''}" ${chipDrag(esc(f))} onclick="pickFolder('${esc(f)}')">${esc(f)}<span class="ct">${c}</span>${dots}</div>`;
    }
  });
  const unc = alarms.filter(a => !a.folder).length;
  if (unc) h += `<div class="chip ${activeFolder === 'none' ? 'active' : ''}" onclick="pickFolder('none')">Ungrouped<span class="ct">${unc}</span></div>`;
  h += `<div class="chip add" onclick="openFolderCreate()">+ Folder</div>`;
  return h;
}
function alarmRow(a) {
  let tags = `<span class="tag">${repText(a)}</span>`;
  if (a.rep) tags += `<span class="tag rep"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M17 2l4 4-4 4M3 11V10a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v1a4 4 0 0 1-4 4H3"/></svg>×${a.times} · ${a.every}m</span>`;
  if (a.sound && a.sound.title) tags += `<span class="tag">${esc(a.sound.title)}</span>`;
  return `<div class="alarm ${a.on ? '' : 'off'}">
    <div class="meta" onclick="openEdit(${a.id})">
      <div class="time">${pad(a.h)}:${pad(a.m)}</div>
      <div class="label">${esc(a.label) || 'Alarm'}</div>
      <div class="tags">${tags}</div>
    </div>
    <div class="sw ${a.on ? 'on' : ''}" onclick="toggle(${a.id})"></div>
  </div>`;
}
function esc(s) { return (s || '').replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c])); }
function renderAlarms() {
  document.getElementById('chips').innerHTML = chipsHTML();
  if (!folderList().includes(activeFolder)) closeFolderMenu();

  const sc = document.getElementById('alarm-scroll');
  let html = "";
  if (activeFolder === 'all') {
    [...folderList(), null].forEach(f => {
      const items = alarms.filter(a => a.folder === f);
      if (!items.length) return;
      const name = f || "Ungrouped", col = collapsed[name];
      const more = f ? `<button class="more" onclick="openChipMenu(event,'${esc(f)}')"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg></button>` : '';
      html += `<div class="group"><div class="group-h ${col ? 'collapsed' : ''}" onclick="toggleGroup('${esc(name)}')">
        <span class="name">${esc(name)}</span><span class="ct">${items.length}</span>
        <span class="gh-right">${more}<svg class="caret" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 9l6 6 6-6"/></svg></span></div>`;
      if (!col) html += items.map(alarmRow).join("");
      html += `</div>`;
    });
  } else {
    const f = activeFolder === 'none' ? null : activeFolder;
    const items = alarms.filter(a => a.folder === f);
    html = items.length ? items.map(alarmRow).join("")
      : `<div class="empty">No alarms in this folder yet.<br>Tap + to add one.</div>`;
  }
  sc.innerHTML = html || `<div class="empty">No alarms yet. Tap + to create one.</div>`;
  const on = alarms.filter(a => a.on).length;
  document.getElementById('alarm-sub').textContent = on ? `${on} alarm${on > 1 ? 's' : ''} on` : "All alarms off";
  renderNextBar();
  persist();
  Native.scheduleAlarms(alarms);
}
function toggleGroup(n) { collapsed[n] = !collapsed[n]; renderAlarms(); }
function pickFolder(f) { activeFolder = f; closeFolderMenu(); renderAlarms(); }
function toggle(id) { const a = alarms.find(x => x.id === id); a.on = !a.on; renderAlarms(); }

/* ---------- next alarm countdown ---------- */
function msUntil(a, now) {
  const cand = new Date(now); cand.setHours(a.h, a.m, 0, 0);
  if (a.mode === 'once' || a.mode === 'daily') {
    if (cand.getTime() <= now.getTime()) cand.setDate(cand.getDate() + 1);
    return cand.getTime() - now.getTime();
  }
  for (let i = 0; i < 8; i++) {
    const c = new Date(now); c.setDate(now.getDate() + i); c.setHours(a.h, a.m, 0, 0);
    if (a.days.includes(c.getDay()) && c.getTime() > now.getTime()) return c.getTime() - now.getTime();
  }
  return Infinity;
}
function nextAlarmLabel() {
  const now = new Date(); let best = Infinity;
  alarms.forEach(a => { if (a.on) { const d = msUntil(a, now); if (d < best) best = d; } });
  if (!isFinite(best)) return null;
  const total = Math.floor(best / 60000), h = Math.floor(total / 60), m = total % 60;
  const hp = h === 1 ? 'hour' : 'hours', mp = m === 1 ? 'minute' : 'minutes';
  if (h === 0 && m === 0) return 'Alarm clock in less than a minute';
  if (h === 0) return `Alarm clock in ${m} ${mp}`;
  if (m === 0) return `Alarm clock in ${h} ${hp}`;
  return `Alarm clock in ${h} ${hp} and ${m} ${mp}`;
}
function renderNextBar() {
  const el = document.getElementById('nextbar'), label = nextAlarmLabel();
  if (!label) { el.classList.add('empty'); el.innerHTML = ''; return; }
  el.classList.remove('empty');
  el.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M5 3 2 6m20 0-3-3"/></svg><span>${label}</span>`;
}

/* ---------- chip reordering ---------- */
let dragTok = null;
function dragStart(e, tok) { dragTok = tok; e.dataTransfer.effectAllowed = 'move'; e.currentTarget.classList.add('dragging'); }
function dragOver(e, tok) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (tok !== dragTok) e.currentTarget.classList.add('drag-over'); }
function dragLeave(e) { e.currentTarget.classList.remove('drag-over'); }
function dragEnd() { document.querySelectorAll('.chip').forEach(c => c.classList.remove('dragging', 'drag-over')); dragTok = null; }
function dragDrop(e, target) {
  e.preventDefault();
  if (!dragTok || dragTok === target) { dragEnd(); return; }
  const from = chipOrder.indexOf(dragTok), to = chipOrder.indexOf(target);
  const arr = chipOrder.filter(x => x !== dragTok);
  const insertAt = (from < to) ? arr.indexOf(target) + 1 : arr.indexOf(target);
  arr.splice(insertAt, 0, dragTok);
  chipOrder = arr;
  dragEnd(); renderAlarms();
}

/* ---------- folder options menu ---------- */
let folderMenuTarget = null;
function openChipMenu(e, f) {
  e.stopPropagation();
  folderMenuTarget = f;
  const m = document.getElementById('fmenu'), b = document.getElementById('menu-back');
  const screen = document.querySelector('.screen');
  const r = e.currentTarget.getBoundingClientRect(), s = screen.getBoundingClientRect();
  const menuW = 178, menuH = 104;
  let left = r.left - s.left, top = r.bottom - s.top + 8;
  if (left + menuW > s.width - 12) left = s.width - 12 - menuW;
  if (left < 12) left = 12;
  if (top + menuH > s.height - 12) top = r.top - s.top - menuH - 8;
  if (top < 12) top = 12;
  m.style.left = left + 'px'; m.style.top = top + 'px';
  m.classList.add('show'); b.classList.add('show');
}
function closeFolderMenu() { document.getElementById('fmenu').classList.remove('show'); document.getElementById('menu-back').classList.remove('show'); }
function menuRename() { const t = folderMenuTarget; closeFolderMenu(); openFolderRename(t); }
function menuDelete() { const t = folderMenuTarget; closeFolderMenu(); openFolderDelete(t); }

/* ---------- pickers (looping wheel) ---------- */
const COPIES = 11, MID = 5;
function fillCol(col, count) {
  col._n = count;
  const spacer = `<div class="it" style="height:88px"></div>`;
  let body = '';
  for (let c = 0; c < COPIES; c++) for (let v = 0; v < count; v++) body += `<div class="it">${pad(v)}</div>`;
  col.innerHTML = spacer + body + spacer;
  col.addEventListener('scroll', () => {
    markSel(col);
    clearTimeout(col._t);
    col._t = setTimeout(() => recenter(col), 90);
  }, { passive: true });
}
function realIdx(col) { return Math.round(col.scrollTop / 44); }
function markSel(col) {
  const idx = realIdx(col);
  [...col.querySelectorAll('.it')].forEach((it, i) => it.classList.toggle('sel', it.textContent !== '' && (i - 1) === idx));
}
function recenter(col) {
  const n = col._n, r = realIdx(col);
  if (r < n * 2 || r >= n * (COPIES - 2)) {
    const v = ((r % n) + n) % n;
    col.scrollTop = (MID * n + v) * 44;
    markSel(col);
  }
}
function setColValue(col, value) {
  const n = col._n, v = ((value % n) + n) % n;
  col.scrollTop = (MID * n + v) * 44;
  markSel(col);
}
function colVal(id) { const col = document.getElementById(id); return ((realIdx(col) % col._n) + col._n) % col._n; }

/* ---------- add / edit alarm ---------- */
let draft = {};
function setMode(mode) {
  draft.mode = mode;
  document.querySelectorAll('#f-mode button').forEach(b => b.classList.toggle('on', b.dataset.mode === mode));
  document.getElementById('f-days').classList.toggle('hide', mode !== 'custom');
  document.getElementById('f-dayhint').classList.toggle('hide', mode !== 'custom');
}
function soundLabel(s) { return (s && s.title) ? s.title : 'Default alarm'; }
function openSheet(a) {
  draft = { mode: a.mode, days: [...a.days], folder: a.folder, rep: a.rep, every: a.every, times: a.times, sound: a.sound ? { ...a.sound } : null };
  document.getElementById('sheet-ttl').textContent = editId ? 'Edit alarm' : 'Add alarm';
  document.getElementById('f-label').value = a.label || "";
  document.getElementById('f-soundname').textContent = soundLabel(a.sound);
  document.getElementById('f-days').innerHTML = DAYS.map((d, i) => `<button class="day ${a.days.includes(i) ? 'on' : ''}" onclick="togDay(${i},this)">${d}</button>`).join('');
  setMode(a.mode);
  document.getElementById('f-folders').innerHTML =
    `<div class="fchip ${!a.folder ? 'on' : ''}" onclick="pickDraftFolder(null,this)">None</div>` +
    folderList().map(f => `<div class="fchip ${a.folder === f ? 'on' : ''}" onclick="pickDraftFolder('${esc(f)}',this)">${esc(f)}</div>`).join('');
  document.getElementById('rep-sw').classList.toggle('on', a.rep);
  document.getElementById('rep-body').classList.toggle('open', a.rep);
  document.getElementById('n-every').textContent = a.every;
  document.getElementById('n-times').textContent = a.times;
  const dr = document.getElementById('del-alarm-row');
  dr.style.display = editId ? 'block' : 'none';
  delAlarmConfirm = false;
  document.getElementById('del-alarm-btn').innerHTML = DEL_ALARM_HTML;
  repSummary();
  show('sheet');
  setTimeout(() => { setColValue(document.getElementById('col-h'), a.h); setColValue(document.getElementById('col-m'), a.m); }, 60);
}
function openAdd() {
  editId = null;
  const now = new Date();
  const f = (activeFolder !== 'all' && activeFolder !== 'none') ? activeFolder : null;
  openSheet({ h: now.getHours(), m: 0, label: "", mode: "once", days: [], folder: f, rep: false, every: 10, times: 5, sound: null });
}
function openEdit(id) { editId = id; openSheet(alarms.find(a => a.id === id)); }
function togDay(i, el) {
  if (draft.days.includes(i)) { draft.days = draft.days.filter(d => d !== i); el.classList.remove('on'); }
  else { draft.days.push(i); draft.days.sort(); el.classList.add('on'); }
}
function pickDraftFolder(f, el) {
  draft.folder = f;
  document.querySelectorAll('#f-folders .fchip').forEach(c => c.classList.remove('on'));
  el.classList.add('on');
}
function toggleRep() {
  draft.rep = !draft.rep;
  document.getElementById('rep-sw').classList.toggle('on', draft.rep);
  document.getElementById('rep-body').classList.toggle('open', draft.rep);
  repSummary();
}
function step(k, dir) {
  if (k === 'every') { draft.every = Math.min(60, Math.max(1, draft.every + dir * (draft.every >= 15 ? 5 : 1))); document.getElementById('n-every').textContent = draft.every; }
  else { draft.times = Math.min(10, Math.max(2, draft.times + dir)); document.getElementById('n-times').textContent = draft.times; }
  repSummary();
}
function repSummary() {
  const el = document.getElementById('rep-sum');
  if (!draft.rep) { el.textContent = ''; return; }
  el.textContent = `Rings ${draft.times}× — last one ${(draft.times - 1) * draft.every} min after the first`;
}
function saveAlarm() {
  const h = colVal('col-h'), m = colVal('col-m');
  const baseOn = editId ? alarms.find(a => a.id === editId).on : true;
  let mode = draft.mode, days = mode === 'custom' ? [...draft.days].sort() : [], on = baseOn;
  if (mode === 'custom' && days.length === 0) { mode = 'once'; days = []; on = false; }
  const obj = { h, m, label: document.getElementById('f-label').value.trim(), mode, days, folder: draft.folder, rep: draft.rep, every: draft.every, times: draft.times, on, sound: draft.sound };
  if (editId) Object.assign(alarms.find(a => a.id === editId), obj);
  else { obj.id = Date.now(); alarms.push(obj); }
  Native.stopSound();
  closeAll(); renderAlarms();
}
const DEL_ALARM_HTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v5M14 11v5"/></svg>Delete alarm';
let delAlarmConfirm = false;
function deleteAlarm() {
  const b = document.getElementById('del-alarm-btn');
  if (!delAlarmConfirm) { delAlarmConfirm = true; b.textContent = 'Tap again to delete'; return; }
  alarms = alarms.filter(a => a.id !== editId);
  closeAll(); renderAlarms();
}

/* ---------- ringtone picker ---------- */
let ringDraft = null;   // sound being chosen inside the picker
async function openRingtones() {
  ringDraft = draft.sound ? { ...draft.sound } : null;
  const list = document.getElementById('ring-list');
  list.innerHTML = `<div class="empty">Loading sounds…</div>`;
  show('ring-sheet');
  try { ringtones = await Native.listRingtones(); } catch { ringtones = [{ title: 'Default alarm', uri: '' }]; }
  renderRingtones();
}
function renderRingtones() {
  const cur = ringDraft ? ringDraft.uri : '';
  document.getElementById('ring-list').innerHTML = ringtones.map(r => {
    const on = (r.uri || '') === (cur || '');
    return `<div class="ring-item ${on ? 'on' : ''}" onclick="pickRingtone('${esc(r.uri)}','${esc(r.title)}')">
      <span class="play" onclick="event.stopPropagation();previewRingtone('${esc(r.uri)}')"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg></span>
      <span class="rname">${esc(r.title)}</span>
      <span class="rcheck"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M5 13l4 4L19 7"/></svg></span>
    </div>`;
  }).join('');
}
function pickRingtone(uri, title) {
  ringDraft = uri ? { uri, title } : null;
  renderRingtones();
}
function previewRingtone(uri) { Native.playSound(uri); }
function closeRingtones(commit) {
  Native.stopSound();
  if (commit) {
    draft.sound = ringDraft;
    document.getElementById('f-soundname').textContent = soundLabel(draft.sound);
  }
  document.getElementById('ring-sheet').classList.remove('show');
  // keep the alarm sheet + scrim open underneath
}

/* ---------- folders: create / rename / delete ---------- */
let folderMode = 'create', folderTarget = null;
function setMiniInput(s) { document.getElementById('mini-name').style.display = s ? 'block' : 'none'; }
function openFolderCreate() {
  folderMode = 'create'; folderTarget = null;
  document.getElementById('mini-ttl').textContent = "New folder";
  document.getElementById('mini-desc').textContent = "Group alarms that belong together — like “Wake up”, “Work”, or “Meds”.";
  document.getElementById('mini-name').value = ""; setMiniInput(true);
  document.getElementById('mini-row').innerHTML = `<button class="no" onclick="closeAll()">Cancel</button><button class="ok" onclick="commitFolder()">Create</button>`;
  show('mini'); setTimeout(() => document.getElementById('mini-name').focus(), 120);
}
function openFolderRename(name) {
  folderMode = 'rename'; folderTarget = name;
  document.getElementById('mini-ttl').textContent = "Rename folder";
  document.getElementById('mini-desc').textContent = "Give this folder a new name.";
  document.getElementById('mini-name').value = name; setMiniInput(true);
  document.getElementById('mini-row').innerHTML = `<button class="no" onclick="closeAll()">Cancel</button><button class="ok" onclick="commitFolder()">Save</button>`;
  show('mini'); setTimeout(() => { const i = document.getElementById('mini-name'); i.focus(); i.select(); }, 120);
}
function openFolderDelete(name) {
  folderMode = 'delete'; folderTarget = name;
  document.getElementById('mini-ttl').textContent = `Delete “${name}”?`;
  document.getElementById('mini-desc').textContent = "The folder is removed. Alarms inside it move to Ungrouped — they’re not deleted.";
  setMiniInput(false);
  document.getElementById('mini-row').innerHTML = `<button class="no" onclick="closeAll()">Cancel</button><button class="danger" onclick="deleteFolder()">Delete</button>`;
  show('mini');
}
function commitFolder() {
  const n = document.getElementById('mini-name').value.trim();
  if (folderMode === 'create') {
    if (n && !folderList().includes(n)) { chipOrder.push(n); activeFolder = n; }
  } else if (folderMode === 'rename') {
    if (n && n !== folderTarget && !folderList().includes(n)) {
      chipOrder = chipOrder.map(x => x === folderTarget ? n : x);
      alarms.forEach(a => { if (a.folder === folderTarget) a.folder = n; });
      if (activeFolder === folderTarget) activeFolder = n;
      if (collapsed[folderTarget]) { collapsed[n] = true; delete collapsed[folderTarget]; }
    }
  }
  closeAll(); renderAlarms();
}
function deleteFolder() {
  alarms.forEach(a => { if (a.folder === folderTarget) a.folder = null; });
  chipOrder = chipOrder.filter(x => x !== folderTarget);
  if (activeFolder === folderTarget) activeFolder = 'all';
  closeAll(); renderAlarms();
}

/* ---------- sheet helpers ---------- */
function show(id) { document.getElementById('scrim').classList.add('show'); document.getElementById(id).classList.add('show'); }
function closeAll() {
  closeFolderMenu();
  Native.stopSound();
  document.getElementById('scrim').classList.remove('show');
  ['sheet', 'timer-sheet', 'mini', 'ring-sheet'].forEach(i => document.getElementById(i).classList.remove('show'));
}

/* ---------- tabs ---------- */
function go(p) {
  document.querySelectorAll('.page').forEach(x => x.classList.remove('active'));
  document.getElementById('page-' + p).classList.add('active');
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.page === p));
  document.getElementById('fab').style.display = p === 'alarm' ? 'flex' : 'none';
}

/* ---------- clock + world (24h) ---------- */
const zones = [["Cupertino", "America/Los_Angeles"], ["New York", "America/New_York"], ["London", "Europe/London"], ["Tokyo", "Asia/Tokyo"]];
function tick() {
  const now = new Date();
  const t = `${now.getHours()}:${pad(now.getMinutes())}`;
  document.getElementById('wc-time').textContent = `${t}:${pad(now.getSeconds())}`;
  renderNextBar();
  document.getElementById('wc-date').textContent = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' }).format(now);
  document.getElementById('world').innerHTML = zones.map(([c, tz]) => {
    const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz }).format(now);
    const off = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short', timeZone: tz }).format(now).split(' ').pop();
    return `<div class="wrow"><div class="c"><b>${c}</b><span>${off}</span></div><div class="wt">${time}</div></div>`;
  }).join('');
  checkAlarmsForeground(now);
}
setInterval(tick, 1000);

/* ---------- foreground alarm firing ---------- */
/* Fires the in-app ringing screen when the app is open at the alarm minute.
   Background firing is handled by scheduled notifications in native.js. */
let lastFiredKey = null;
function checkAlarmsForeground(now) {
  if (document.getElementById('ringing').classList.contains('show')) return;
  const key = `${now.getHours()}:${now.getMinutes()}`;
  if (now.getSeconds() !== 0 && lastFiredKey !== key) { /* allow late open within the minute */ }
  for (const a of alarms) {
    if (!a.on) continue;
    if (a.h !== now.getHours() || a.m !== now.getMinutes()) continue;
    const day = now.getDay();
    const due = a.mode === 'once' || a.mode === 'daily' || (a.mode === 'custom' && a.days.includes(day));
    if (!due) continue;
    const fireKey = `${a.id}@${now.toDateString()}@${key}`;
    if (lastFiredKey === fireKey) continue;
    lastFiredKey = fireKey;
    startRinging(a);
    return;
  }
}

/* ---------- alarm ringing overlay ---------- */
let ringingAlarm = null;
function startRinging(a) {
  ringingAlarm = a;
  document.getElementById('ringing-time').textContent = `${pad(a.h)}:${pad(a.m)}`;
  document.getElementById('ringing-label').textContent = a.label || 'Alarm';
  document.getElementById('ringing-snooze').style.display = 'block';
  document.getElementById('ringing').classList.add('show');
  Native.loopSound(a.sound ? a.sound.uri : '');
}
function dismissRinging() {
  document.getElementById('ringing').classList.remove('show');
  Native.stopSound();
  if (ringingAlarm && ringingAlarm.mode === 'once') { ringingAlarm.on = false; renderAlarms(); }
  ringingAlarm = null;
}
function snoozeRinging() {
  const a = ringingAlarm;
  document.getElementById('ringing').classList.remove('show');
  Native.stopSound();
  if (a) {
    const t = new Date(Date.now() + 9 * 60000);
    const snooze = { id: -Date.now(), h: t.getHours(), m: t.getMinutes(), label: (a.label || 'Alarm') + ' (snooze)', mode: 'once', days: [], folder: a.folder, rep: false, every: 10, times: 5, on: true, sound: a.sound, _snooze: true };
    alarms.push(snooze);
    renderAlarms();
  }
  ringingAlarm = null;
}
// called by native.js when a scheduled notification fires / is tapped
window.fireAlarmById = function (id) {
  const a = alarms.find(x => x.id === id) || alarms.find(x => x.id === Number(id));
  if (a) startRinging(a);
};
// called by native.js when the app returns to the foreground
window.rescheduleAll = function () { Native.scheduleAlarms(alarms); };

/* ---------- timer ---------- */
const DEFAULT_PRESETS = [60, 300, 600, 900];
let presets = [...DEFAULT_PRESETS];
let tTotal = 300, tLeft = 300, tRun = false, tInt = null;
function fmtTimer(s) { const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), sec = s % 60; return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`; }
function ptLabel(s) {
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), sec = s % 60;
  if (h) return `${h}h${m ? ` ${m}m` : ''}`; if (sec === 0) return `${m}m`; if (m === 0) return `${sec}s`; return `${m}:${pad(sec)}`;
}
function renderPresets() {
  const c = document.getElementById('presets');
  c.innerHTML = presets.map(s => {
    const custom = !DEFAULT_PRESETS.includes(s);
    return `<button class="${tTotal === s ? 'on' : ''} ${custom ? 'custom' : ''}" onclick="setTimer(${s})">${ptLabel(s)}${custom ? `<span class="x" onclick="event.stopPropagation();removePreset(${s})">×</span>` : ''}</button>`;
  }).join('') + `<button class="addp" onclick="openTimerSheet()">+ Custom</button>`;
}
function setTimer(s) { tTotal = s; tLeft = s; tRun = false; clearInterval(tInt); document.getElementById('t-go').textContent = 'Start'; drawTimer(); renderPresets(); }
function drawTimer() { document.getElementById('t-val').textContent = fmtTimer(tLeft); document.getElementById('t-arc').style.strokeDashoffset = 729 * (1 - tLeft / tTotal); }
function toggleTimer() {
  const b = document.getElementById('t-go');
  if (tRun) { tRun = false; clearInterval(tInt); b.textContent = 'Resume'; }
  else {
    tRun = true; b.textContent = 'Pause';
    tInt = setInterval(() => { tLeft--; if (tLeft <= 0) { tLeft = 0; clearInterval(tInt); tRun = false; b.textContent = 'Start'; timerDone(); } drawTimer(); }, 1000);
  }
}
function timerDone() {
  document.getElementById('ringing-time').textContent = "0:00";
  document.getElementById('ringing-label').textContent = "Timer finished";
  document.getElementById('ringing-snooze').style.display = 'none';
  document.getElementById('ringing').classList.add('show');
  ringingAlarm = null;
  Native.loopSound('');
}
function resetTimer() { setTimer(tTotal); }
function removePreset(s) { presets = presets.filter(p => p !== s); renderPresets(); persist(); }
function openTimerSheet() {
  show('timer-sheet');
  const h = Math.floor(tTotal / 3600), m = Math.floor(tTotal % 3600 / 60), s = tTotal % 60;
  setTimeout(() => { setColValue(document.getElementById('col-th'), h); setColValue(document.getElementById('col-tm'), m); setColValue(document.getElementById('col-ts'), s); }, 60);
}
function addCustomTimer() {
  const secs = colVal('col-th') * 3600 + colVal('col-tm') * 60 + colVal('col-ts');
  if (secs > 0) { if (!presets.includes(secs)) { presets.push(secs); presets.sort((a, b) => a - b); persist(); } setTimer(secs); }
  closeAll();
}

/* ---------- stopwatch ---------- */
let swT = 0, swRun = false, swInt = null, laps = [];
function fmtSW(ms) { const t = ms / 1000, m = Math.floor(t / 60), s = (t % 60).toFixed(1); return `${m}:${s.padStart(4, '0')}`; }
function toggleSW() {
  const b = document.getElementById('sw-go');
  if (swRun) { swRun = false; clearInterval(swInt); b.textContent = 'Resume'; b.className = 'rbtn go'; document.getElementById('sw-lapbtn').textContent = 'Reset'; document.getElementById('sw-lapbtn').onclick = resetSW; }
  else {
    swRun = true; b.textContent = 'Stop'; b.className = 'rbtn stop'; document.getElementById('sw-lapbtn').textContent = 'Lap'; document.getElementById('sw-lapbtn').onclick = lapSW;
    const start = Date.now() - swT; swInt = setInterval(() => { swT = Date.now() - start; document.getElementById('sw-val').textContent = fmtSW(swT); }, 100);
  }
}
function lapSW() { if (!swRun) return; laps.unshift(swT); renderLaps(); }
function resetSW() { swT = 0; laps = []; swRun = false; clearInterval(swInt); document.getElementById('sw-val').textContent = '0:00.0'; document.getElementById('sw-lap').textContent = ''; document.getElementById('sw-laps').innerHTML = ''; const b = document.getElementById('sw-go'); b.textContent = 'Start'; b.className = 'rbtn go'; document.getElementById('sw-lapbtn').textContent = 'Lap'; }
function renderLaps() {
  document.getElementById('sw-lap').textContent = laps.length ? `Lap ${laps.length}` : '';
  document.getElementById('sw-laps').innerHTML = laps.map((l, i) => { const prev = laps[i + 1] || 0; return `<div class="lr"><span>Lap ${laps.length - i}</span><b>${fmtSW(l - prev)}</b></div>`; }).join('');
}

/* ---------- init ---------- */
async function boot() {
  fillCol(document.getElementById('col-h'), 24);
  fillCol(document.getElementById('col-m'), 60);
  fillCol(document.getElementById('col-th'), 24);
  fillCol(document.getElementById('col-tm'), 60);
  fillCol(document.getElementById('col-ts'), 60);
  await Native.ready;
  await loadState();
  await Native.requestPermissions();
  renderPresets();
  drawTimer();
  renderAlarms();
  tick();
}
boot();
