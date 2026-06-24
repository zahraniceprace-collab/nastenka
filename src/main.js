import './style.css';
import { supabase } from './supabase.js';

// ---------- Uživatel ----------
let currentUser = localStorage.getItem('nastenka-user') || '';
if (!currentUser) {
  currentUser = prompt('Jak se jmenuješ?') || 'Anonym';
  localStorage.setItem('nastenka-user', currentUser);
}

const canvas = document.getElementById('canvas');
const board = document.getElementById('board');
const emptyHint = document.getElementById('empty-hint');
const saveIndicator = document.getElementById('save-indicator');
const searchInput = document.getElementById('search-input');
const filterBtns = document.querySelectorAll('.filter-btn');
const viewBtns = document.querySelectorAll('.view-btn');
const listView = document.getElementById('list-view');
const kanbanView = document.getElementById('kanban-view');
const archiveView = document.getElementById('archive-view');

const CATEGORIES = {
  napady:   { label: 'Nápady',   color: '#F6D667' },
  ukoly:    { label: 'Úkoly',    color: '#A9D6D9' },
  prace:    { label: 'Práce',    color: '#C3D9A8' },
  osobni:   { label: 'Osobní',   color: '#F0B7B0' },
  dulezite: { label: 'Důležité', color: '#E8A87C' },
  pozdeji:  { label: 'Později',  color: '#D4C5E2' },
};
const PRIORITIES = {
  nizka:   { label: 'nízká',   color: '#A3C17E' },
  stredni: { label: 'střední', color: '#F6D667' },
  vysoka:  { label: 'vysoká',  color: '#E07B6A' },
};
const STATUSES = {
  todo:       { label: 'To do',       color: '#e0e0e0' },
  inprogress: { label: 'In progress', color: '#A9D6D9' },
  done:       { label: 'Done',        color: '#C3D9A8' },
};

let state = { notes: [], pan: { x: 0, y: 0 }, zoom: 1 };
let topZ = 1;
let ignoreIds = new Set();
let activeFilters = new Set();
let searchQuery = '';
let currentView = 'board'; // board | list | kanban | archive

// ---------- Pan/zoom ----------
function loadPanZoom() {
  try {
    const v = JSON.parse(localStorage.getItem('nastenka-view') || '{}');
    state.pan = v.pan || { x: 0, y: 0 };
    state.zoom = v.zoom || 1;
  } catch (e) {}
}
function savePanZoom() {
  localStorage.setItem('nastenka-view', JSON.stringify({ pan: state.pan, zoom: state.zoom }));
}
function applyTransform() {
  canvas.style.transform = `translate(${state.pan.x}px, ${state.pan.y}px) scale(${state.zoom})`;
}
function updateEmptyHint() {
  emptyHint.style.display = (state.notes.filter(n => !n.archived).length === 0 && currentView === 'board') ? 'block' : 'none';
}
function uid() {
  return 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

// ---------- Supabase ----------
async function loadNotes() {
  const { data, error } = await supabase.from('notes').select('*');
  if (error) { console.error(error); return; }
  state.notes = data || [];
  state.notes.filter(n => !n.archived).forEach(renderNote);
  topZ = state.notes.reduce((m, n) => Math.max(m, n.z || 1), 1);
  updateEmptyHint();
  applyVisibility();
}

async function upsertNote(data) {
  ignoreIds.add(data.id);
  const { error } = await supabase.from('notes').upsert({
    id: data.id, type: data.type, title: data.title,
    body: data.body || '', items: data.items || [],
    color: data.color, x: data.x, y: data.y, z: data.z,
    rotation: data.rotation,
    category: data.category || null,
    priority: data.priority || null,
    deadline: data.deadline || null,
    pinned: data.pinned || false,
    status: data.status || 'todo',
    archived: data.archived || false,
    created_by: data.created_by || currentUser,
    updated_by: currentUser,
  });
  if (error) console.error(error);
  setTimeout(() => ignoreIds.delete(data.id), 2000);
  showSaved();
}

async function deleteNote(id) {
  ignoreIds.add(id);
  await supabase.from('notes').delete().eq('id', id);
  setTimeout(() => ignoreIds.delete(id), 2000);
}

function showSaved() {
  saveIndicator.textContent = 'Uloženo';
  saveIndicator.classList.add('show');
  setTimeout(() => saveIndicator.classList.remove('show'), 900);
}

const saveTimers = {};
function scheduleSave(data) {
  clearTimeout(saveTimers[data.id]);
  saveTimers[data.id] = setTimeout(() => upsertNote(data), 400);
}

// ---------- Real-time ----------
function subscribeRealtime() {
  supabase.channel('notes-channel')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notes' }, ({ new: row }) => {
      if (ignoreIds.has(row.id)) return;
      if (!state.notes.find(n => n.id === row.id)) {
        state.notes.push(row);
        if (!row.archived) renderNote(row);
        updateEmptyHint(); applyVisibility(); refreshAltViews();
      }
    })
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'notes' }, ({ new: row }) => {
      if (ignoreIds.has(row.id)) return;
      const idx = state.notes.findIndex(n => n.id === row.id);
      if (idx !== -1) {
        state.notes[idx] = row;
        if (row.archived) {
          document.querySelector(`[data-id="${row.id}"]`)?.remove();
        } else {
          syncNoteEl(row);
        }
        applyVisibility(); refreshAltViews();
      }
    })
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'notes' }, ({ old: row }) => {
      if (ignoreIds.has(row.id)) return;
      state.notes = state.notes.filter(n => n.id !== row.id);
      document.querySelector(`[data-id="${row.id}"]`)?.remove();
      updateEmptyHint(); refreshAltViews();
    })
    .subscribe();
}

function syncNoteEl(data) {
  const el = document.querySelector(`#canvas [data-id="${data.id}"]`);
  if (!el) return;
  el.style.left = data.x + 'px'; el.style.top = data.y + 'px';
  el.style.zIndex = data.z;
  el.style.transform = `rotate(${data.rotation}deg)`;
  const titleEl = el.querySelector('.note-title');
  if (titleEl && titleEl !== document.activeElement) titleEl.value = data.title;
  if (data.type === 'note') {
    const bodyEl = el.querySelector('.note-body');
    if (bodyEl && bodyEl !== document.activeElement) bodyEl.value = data.body || '';
  } else if (!el.contains(document.activeElement)) {
    const listEl = el.querySelector('.checklist');
    const nd = state.notes.find(n => n.id === data.id);
    if (listEl && nd) renderCheckItems(listEl, nd);
  }
  updateNoteAccent(el, data);
}

// ---------- Filtry & viditelnost ----------
function matchesFilters(note) {
  if (note.archived) return false;
  if (activeFilters.has('notes') && note.type !== 'note') return false;
  if (activeFilters.has('lists') && note.type !== 'list') return false;
  if (activeFilters.has('urgent') && note.priority !== 'vysoka') return false;
  if (activeFilters.has('done') && note.status !== 'done') return false;
  if (searchQuery) {
    const text = [note.title, note.body, ...(note.items||[]).map(i=>i.text)].join(' ').toLowerCase();
    if (!text.includes(searchQuery.toLowerCase())) return false;
  }
  return true;
}

function applyVisibility() {
  if (currentView !== 'board') return;
  document.querySelectorAll('#canvas .note').forEach(el => {
    const note = state.notes.find(n => n.id === el.dataset.id);
    if (!note) return;
    const vis = matchesFilters(note);
    el.style.display = vis ? 'flex' : 'none';
    el.classList.toggle('search-highlight', vis && !!searchQuery);
  });
}

// ---------- Akcent ----------
function updateNoteAccent(el, data) {
  if (data.category && CATEGORIES[data.category]) {
    el.style.background = CATEGORIES[data.category].color;
  } else {
    el.style.background = '#F6D667';
  }
  let strip = el.querySelector('.priority-strip');
  if (data.priority && PRIORITIES[data.priority]) {
    if (!strip) { strip = document.createElement('div'); strip.className = 'priority-strip'; el.insertBefore(strip, el.firstChild); }
    strip.style.background = PRIORITIES[data.priority].color;
  } else strip?.remove();

  let badge = el.querySelector('.deadline-badge');
  if (data.deadline) {
    const today = new Date(); today.setHours(0,0,0,0);
    const dl = new Date(data.deadline); dl.setHours(0,0,0,0);
    const diff = Math.round((dl - today) / 86400000);
    let cls = 'deadline-badge', label = '';
    if (diff < 0) { cls += ' overdue'; label = 'Po termínu'; }
    else if (diff === 0) { cls += ' today'; label = 'Dnes!'; }
    else if (diff <= 7) { cls += ' soon'; label = `Za ${diff}d`; }
    else label = dl.toLocaleDateString('cs-CZ', { day:'numeric', month:'short' });
    if (!badge) { badge = document.createElement('div'); el.appendChild(badge); }
    badge.className = cls; badge.textContent = label;
  } else badge?.remove();

  // Status badge na lístku
  let sbadge = el.querySelector('.status-badge');
  if (data.status && data.status !== 'todo') {
    if (!sbadge) { sbadge = document.createElement('div'); sbadge.className = 'status-badge'; el.appendChild(sbadge); }
    sbadge.textContent = STATUSES[data.status]?.label || data.status;
    sbadge.style.background = STATUSES[data.status]?.color || '#eee';
  } else sbadge?.remove();
}

// ---------- Tvorba ----------
function createNoteData(type) {
  const rotation = parseFloat((Math.random() * 6 - 3).toFixed(1));
  const vpCenterX = (board.clientWidth / 2 - state.pan.x) / state.zoom;
  const vpCenterY = (board.clientHeight / 2 - state.pan.y) / state.zoom;
  return {
    id: uid(), type, color: 'yellow',
    category: null, priority: null, deadline: null, pinned: false,
    status: 'todo', archived: false,
    rotation,
    x: Math.round(vpCenterX - 110 + (Math.random() - 0.5) * 160),
    y: Math.round(Math.max(80, vpCenterY - 90 + (Math.random() - 0.5) * 120)),
    z: ++topZ,
    title: '', body: type === 'note' ? '' : undefined,
    items: type === 'list' ? [{ id: uid(), text: '', done: false }] : undefined,
    created_by: currentUser,
  };
}

async function addNote(type) {
  const data = createNoteData(type);
  state.notes.push(data);
  renderNote(data);
  updateEmptyHint();
  await upsertNote(data);
  document.querySelector(`[data-id="${data.id}"] .note-title`)?.focus();
}

// ---------- Render lístku ----------
function renderNote(data) {
  const el = document.createElement('div');
  el.className = 'note'; el.dataset.id = data.id;
  el.style.left = data.x + 'px'; el.style.top = data.y + 'px';
  el.style.zIndex = data.z;
  el.style.transform = `rotate(${data.rotation}deg)`;

  el.appendChild(Object.assign(document.createElement('div'), { className: 'pin' }));
  el.appendChild(Object.assign(document.createElement('div'), { className: 'note-author', textContent: data.created_by || '' }));

  const del = document.createElement('button');
  del.className = 'note-delete'; del.innerHTML = '✕';
  del.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (!confirm('Smazat lístek?')) return;
    el.remove(); state.notes = state.notes.filter(n => n.id !== data.id);
    updateEmptyHint(); await deleteNote(data.id); refreshAltViews();
  });
  el.appendChild(del);

  // Archivovat
  const arch = document.createElement('button');
  arch.className = 'note-archive'; arch.innerHTML = '📦'; arch.title = 'Archivovat';
  arch.addEventListener('click', async (e) => {
    e.stopPropagation();
    data.archived = true;
    el.remove();
    const idx = state.notes.findIndex(n => n.id === data.id);
    if (idx !== -1) state.notes[idx].archived = true;
    updateEmptyHint(); await upsertNote(data); refreshAltViews();
  });
  el.appendChild(arch);

  el.appendChild(buildMetaPanel(el, data));

  const title = document.createElement('textarea');
  title.className = 'note-title'; title.rows = 1;
  title.placeholder = data.type === 'list' ? 'Název úkolů…' : 'Nadpis…';
  title.value = data.title; autoGrow(title);
  title.addEventListener('input', () => { data.title = title.value; autoGrow(title); scheduleSave(data); });
  title.addEventListener('mousedown', e => e.stopPropagation());
  el.appendChild(title);

  if (data.type === 'note') {
    const body = document.createElement('textarea');
    body.className = 'note-body'; body.placeholder = 'Napiš nápad…'; body.value = data.body || '';
    body.addEventListener('input', () => { data.body = body.value; scheduleSave(data); });
    body.addEventListener('mousedown', e => e.stopPropagation());
    el.appendChild(body);
  } else {
    const list = document.createElement('div'); list.className = 'checklist';
    renderCheckItems(list, data); el.appendChild(list);
    const addRow = document.createElement('button');
    addRow.className = 'add-check-row'; addRow.innerHTML = '+ další úkol';
    addRow.addEventListener('mousedown', e => e.stopPropagation());
    addRow.addEventListener('click', () => {
      if (!data.items) data.items = [];
      data.items.push({ id: uid(), text: '', done: false });
      renderCheckItems(list, data); scheduleSave(data);
      list.querySelectorAll('.check-text')[data.items.length - 1]?.focus();
    });
    el.appendChild(addRow);
  }

  updateNoteAccent(el, data);
  makeDraggable(el, data);
  canvas.appendChild(el);
}

function buildMetaPanel(el, data) {
  const panel = document.createElement('div'); panel.className = 'meta-panel';

  const catSel = document.createElement('select'); catSel.className = 'meta-select';
  catSel.innerHTML = '<option value="">– kat. –</option>' +
    Object.entries(CATEGORIES).map(([k,v]) => `<option value="${k}">${v.label}</option>`).join('');
  catSel.value = data.category || '';
  catSel.addEventListener('mousedown', e => e.stopPropagation());
  catSel.addEventListener('change', () => { data.category = catSel.value||null; updateNoteAccent(el,data); scheduleSave(data); });
  panel.appendChild(catSel);

  const priSel = document.createElement('select'); priSel.className = 'meta-select';
  priSel.innerHTML = '<option value="">– prior. –</option>' +
    Object.entries(PRIORITIES).map(([k,v]) => `<option value="${k}">${v.label}</option>`).join('');
  priSel.value = data.priority || '';
  priSel.addEventListener('mousedown', e => e.stopPropagation());
  priSel.addEventListener('change', () => { data.priority = priSel.value||null; updateNoteAccent(el,data); scheduleSave(data); });
  panel.appendChild(priSel);

  const statSel = document.createElement('select'); statSel.className = 'meta-select';
  statSel.innerHTML = Object.entries(STATUSES).map(([k,v]) => `<option value="${k}">${v.label}</option>`).join('');
  statSel.value = data.status || 'todo';
  statSel.addEventListener('mousedown', e => e.stopPropagation());
  statSel.addEventListener('change', () => { data.status = statSel.value; updateNoteAccent(el,data); scheduleSave(data); refreshAltViews(); });
  panel.appendChild(statSel);

  const dl = document.createElement('input'); dl.type = 'date'; dl.className = 'meta-date';
  dl.value = data.deadline || '';
  dl.addEventListener('mousedown', e => e.stopPropagation());
  dl.addEventListener('change', () => { data.deadline = dl.value||null; updateNoteAccent(el,data); scheduleSave(data); });
  panel.appendChild(dl);

  return panel;
}

function renderCheckItems(list, data) {
  list.innerHTML = '';
  (data.items||[]).forEach(item => {
    const row = document.createElement('div'); row.className = 'check-item' + (item.done?' done':'');
    const cb = document.createElement('input'); cb.type='checkbox'; cb.checked=item.done;
    cb.addEventListener('mousedown', e=>e.stopPropagation());
    cb.addEventListener('change', ()=>{ item.done=cb.checked; row.classList.toggle('done',item.done); scheduleSave(data); });
    row.appendChild(cb);
    const text = document.createElement('input'); text.type='text'; text.className='check-text';
    text.placeholder='Úkol…'; text.value=item.text;
    text.addEventListener('mousedown', e=>e.stopPropagation());
    text.addEventListener('input', ()=>{ item.text=text.value; scheduleSave(data); });
    text.addEventListener('keydown', e=>{
      if (e.key==='Enter') {
        e.preventDefault();
        const idx=data.items.indexOf(item);
        const ni={id:uid(),text:'',done:false};
        data.items.splice(idx+1,0,ni);
        renderCheckItems(list,data); scheduleSave(data);
        list.querySelectorAll('.check-text')[idx+1]?.focus();
      }
    });
    row.appendChild(text);
    const rm=document.createElement('button'); rm.className='check-remove'; rm.innerHTML='✕';
    rm.addEventListener('mousedown', e=>e.stopPropagation());
    rm.addEventListener('click', ()=>{
      data.items=data.items.filter(i=>i.id!==item.id);
      if (!data.items.length) data.items.push({id:uid(),text:'',done:false});
      renderCheckItems(list,data); scheduleSave(data);
    });
    row.appendChild(rm); list.appendChild(row);
  });
}

function autoGrow(ta) { ta.style.height='auto'; ta.style.height=ta.scrollHeight+'px'; }

// ---------- Drag ----------
function makeDraggable(el, data) {
  let sx,sy,sl,st,dragging=false;
  el.addEventListener('mousedown', e=>{
    if (e.target.closest('textarea,input,button,select')) return;
    dragging=true; el.classList.add('dragging');
    data.z=++topZ; el.style.zIndex=data.z;
    sx=e.clientX; sy=e.clientY; sl=data.x; st=data.y;
    e.stopPropagation(); e.preventDefault();
  });
  window.addEventListener('mousemove', e=>{
    if (!dragging) return;
    data.x=Math.round(sl+(e.clientX-sx)/state.zoom);
    data.y=Math.round(st+(e.clientY-sy)/state.zoom);
    el.style.left=data.x+'px'; el.style.top=data.y+'px';
  });
  window.addEventListener('mouseup', ()=>{
    if (dragging) { dragging=false; el.classList.remove('dragging'); upsertNote(data); }
  });
  el.addEventListener('touchstart', e=>{
    if (e.target.closest('textarea,input,button,select')) return;
    const t=e.touches[0]; dragging=true; el.classList.add('dragging');
    data.z=++topZ; el.style.zIndex=data.z;
    sx=t.clientX; sy=t.clientY; sl=data.x; st=data.y;
  },{passive:true});
  el.addEventListener('touchmove', e=>{
    if (!dragging) return; const t=e.touches[0];
    data.x=Math.round(sl+(t.clientX-sx)/state.zoom);
    data.y=Math.round(st+(t.clientY-sy)/state.zoom);
    el.style.left=data.x+'px'; el.style.top=data.y+'px';
  },{passive:true});
  el.addEventListener('touchend', ()=>{
    if (dragging){dragging=false;el.classList.remove('dragging');upsertNote(data);}
  });
}

// ---------- Pan ----------
let panning=false,psx,psy,pox,poy;
board.addEventListener('mousedown', e=>{
  if (e.target!==board&&e.target!==canvas&&e.target!==emptyHint) return;
  panning=true; board.classList.add('panning');
  psx=e.clientX;psy=e.clientY;pox=state.pan.x;poy=state.pan.y;
});
window.addEventListener('mousemove', e=>{
  if (!panning) return;
  state.pan.x=pox+(e.clientX-psx); state.pan.y=poy+(e.clientY-psy);
  applyTransform();
});
window.addEventListener('mouseup', ()=>{
  if (panning){panning=false;board.classList.remove('panning');savePanZoom();}
});

// ---------- Zoom ----------
function setZoom(z,ax,ay){
  z=Math.min(2,Math.max(0.4,z));
  ax=ax??board.clientWidth/2; ay=ay??board.clientHeight/2;
  const wx=(ax-state.pan.x)/state.zoom, wy=(ay-state.pan.y)/state.zoom;
  state.zoom=z; state.pan.x=ax-wx*z; state.pan.y=ay-wy*z;
  applyTransform(); savePanZoom();
}
board.addEventListener('wheel', e=>{
  if (!(e.ctrlKey||e.metaKey)) return; e.preventDefault();
  setZoom(state.zoom+(e.deltaY>0?-0.08:0.08),e.clientX,e.clientY);
},{passive:false});
document.getElementById('zoom-in').addEventListener('click', ()=>setZoom(state.zoom+0.15));
document.getElementById('zoom-out').addEventListener('click', ()=>setZoom(state.zoom-0.15));
document.getElementById('zoom-reset').addEventListener('click', ()=>{state.zoom=1;state.pan={x:0,y:0};applyTransform();savePanZoom();});

// ---------- Pohledy ----------
function switchView(view) {
  currentView = view;
  viewBtns.forEach(b => b.classList.toggle('active', b.dataset.view === view));

  const isBoardVisible = view === 'board';
  board.style.display = isBoardVisible ? 'block' : 'none';
  document.getElementById('zoom-controls').style.display = isBoardVisible ? 'flex' : 'none';
  listView.style.display = view === 'list' ? 'block' : 'none';
  kanbanView.style.display = view === 'kanban' ? 'flex' : 'none';
  archiveView.style.display = view === 'archive' ? 'block' : 'none';

  if (view !== 'board') renderAltView(view);
  if (view === 'board') applyVisibility();
  updateEmptyHint();
}

function renderAltView(view) {
  if (view === 'list') renderListView();
  if (view === 'kanban') renderKanbanView();
  if (view === 'archive') renderArchiveView();
}
function refreshAltViews() {
  if (currentView !== 'board') renderAltView(currentView);
}

function renderListView() {
  const active = state.notes.filter(n => !n.archived && matchesFilters(n));
  listView.innerHTML = `<div class="alt-view-inner"><h2>Seznam lístků</h2>` +
    (active.length === 0 ? '<p class="empty-alt">Žádné lístky.</p>' :
      active.map(n => `
        <div class="list-row" data-id="${n.id}">
          <span class="list-row-status" style="background:${STATUSES[n.status||'todo']?.color}">${STATUSES[n.status||'todo']?.label}</span>
          <span class="list-row-title">${n.title || '<em>bez názvu</em>'}</span>
          ${n.category ? `<span class="list-row-cat">${CATEGORIES[n.category]?.label}</span>` : ''}
          ${n.priority ? `<span class="list-row-pri" style="background:${PRIORITIES[n.priority]?.color}">${PRIORITIES[n.priority]?.label}</span>` : ''}
          ${n.deadline ? `<span class="list-row-dl">${new Date(n.deadline).toLocaleDateString('cs-CZ')}</span>` : ''}
        </div>`).join(''))
    + '</div>';
}

function renderKanbanView() {
  const cols = Object.entries(STATUSES);
  kanbanView.innerHTML = cols.map(([key, s]) => {
    const notes = state.notes.filter(n => !n.archived && (n.status||'todo') === key);
    return `<div class="kanban-col" data-status="${key}">
      <div class="kanban-col-header" style="background:${s.color}">${s.label} <span class="kanban-count">${notes.length}</span></div>
      <div class="kanban-col-body">
        ${notes.map(n => `
          <div class="kanban-card" data-id="${n.id}">
            <div class="kanban-card-title">${n.title || '<em>bez názvu</em>'}</div>
            ${n.priority?`<span class="kanban-pri" style="background:${PRIORITIES[n.priority]?.color}">${PRIORITIES[n.priority]?.label}</span>`:''}
            ${n.deadline?`<span class="kanban-dl">${new Date(n.deadline).toLocaleDateString('cs-CZ')}</span>`:''}
            <div class="kanban-card-actions">
              ${key !== 'todo' ? `<button class="kanban-btn" data-id="${n.id}" data-to="${prevStatus(key)}">◀</button>` : ''}
              ${key !== 'done' ? `<button class="kanban-btn" data-id="${n.id}" data-to="${nextStatus(key)}">▶</button>` : ''}
            </div>
          </div>`).join('')}
      </div>
    </div>`;
  }).join('');

  kanbanView.querySelectorAll('.kanban-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const note = state.notes.find(n => n.id === btn.dataset.id);
      if (!note) return;
      note.status = btn.dataset.to;
      await upsertNote(note);
      renderKanbanView();
    });
  });
}

function prevStatus(s) { const keys=Object.keys(STATUSES); return keys[keys.indexOf(s)-1]; }
function nextStatus(s) { const keys=Object.keys(STATUSES); return keys[keys.indexOf(s)+1]; }

function renderArchiveView() {
  const archived = state.notes.filter(n => n.archived);
  archiveView.innerHTML = `<div class="alt-view-inner"><h2>Archiv</h2>` +
    (archived.length === 0 ? '<p class="empty-alt">Archiv je prázdný.</p>' :
      archived.map(n => `
        <div class="list-row" data-id="${n.id}">
          <span class="list-row-title">${n.title || '<em>bez názvu</em>'}</span>
          <button class="restore-btn" data-id="${n.id}">Obnovit</button>
          <button class="delete-btn" data-id="${n.id}">Smazat</button>
        </div>`).join(''))
    + '</div>';

  archiveView.querySelectorAll('.restore-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const note = state.notes.find(n => n.id === btn.dataset.id);
      if (!note) return;
      note.archived = false;
      await upsertNote(note);
      renderNote(note);
      updateEmptyHint();
      renderArchiveView();
    });
  });
  archiveView.querySelectorAll('.delete-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!confirm('Trvale smazat?')) return;
      state.notes = state.notes.filter(n => n.id !== btn.dataset.id);
      await deleteNote(btn.dataset.id);
      renderArchiveView();
    });
  });
}

// ---------- Toolbar ----------
document.getElementById('add-note').addEventListener('click', () => addNote('note'));
document.getElementById('add-list').addEventListener('click', () => addNote('list'));
document.getElementById('clear-all').addEventListener('click', async () => {
  if (!state.notes.filter(n=>!n.archived).length) return;
  if (confirm('Smazat všechny lístky? Tuto akci nelze vrátit.')) {
    const ids = state.notes.filter(n=>!n.archived).map(n=>n.id);
    state.notes = state.notes.filter(n=>n.archived);
    document.querySelectorAll('#canvas .note').forEach(n=>n.remove());
    updateEmptyHint();
    for (const id of ids) await deleteNote(id);
  }
});

searchInput.addEventListener('input', () => { searchQuery = searchInput.value; applyVisibility(); if(currentView!=='board') refreshAltViews(); });

filterBtns.forEach(btn => {
  btn.addEventListener('click', () => {
    const f = btn.dataset.filter;
    if (activeFilters.has(f)) { activeFilters.delete(f); btn.classList.remove('active'); }
    else { activeFilters.add(f); btn.classList.add('active'); }
    applyVisibility();
  });
});

viewBtns.forEach(btn => {
  btn.addEventListener('click', () => switchView(btn.dataset.view));
});

// ---------- Export / Import ----------
document.getElementById('export-btn').addEventListener('click', () => {
  const data = { exported: new Date().toISOString(), notes: state.notes };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `nastenka-${new Date().toISOString().slice(0,10)}.json`;
  a.click();
});

document.getElementById('import-input').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    const notes = Array.isArray(data) ? data : data.notes;
    if (!Array.isArray(notes)) throw new Error('Neplatný formát');
    if (!confirm(`Importovat ${notes.length} lístků? Stávající lístky zůstanou.`)) return;
    for (const note of notes) {
      const exists = state.notes.find(n => n.id === note.id);
      if (!exists) {
        state.notes.push(note);
        if (!note.archived) renderNote(note);
      }
      await upsertNote(note);
    }
    updateEmptyHint();
    showSaved();
  } catch (err) {
    alert('Chyba při importu: ' + err.message);
  }
  e.target.value = '';
});

// ---------- Start ----------
loadPanZoom(); applyTransform();
await loadNotes();
subscribeRealtime();
switchView('board');
