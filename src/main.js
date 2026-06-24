import './style.css';
import { supabase } from './supabase.js';

// ---------- Uživatel ----------
let currentUser = localStorage.getItem('nastenka-user') || '';
if (!currentUser) {
  currentUser = prompt('Jak se jmenuješ? (zobrazí se u tvých lístků)') || 'Anonym';
  localStorage.setItem('nastenka-user', currentUser);
}

const canvas = document.getElementById('canvas');
const board = document.getElementById('board');
const emptyHint = document.getElementById('empty-hint');
const saveIndicator = document.getElementById('save-indicator');
const searchInput = document.getElementById('search-input');
const filterBtns = document.querySelectorAll('.filter-btn');

const CATEGORIES = {
  napady:    { label: 'Nápady',    color: '#F6D667' },
  ukoly:     { label: 'Úkoly',     color: '#A9D6D9' },
  prace:     { label: 'Práce',     color: '#C3D9A8' },
  osobni:    { label: 'Osobní',    color: '#F0B7B0' },
  dulezite:  { label: 'Důležité',  color: '#E8A87C' },
  pozdeji:   { label: 'Později',   color: '#D4C5E2' },
};

const PRIORITIES = {
  nizka:   { label: 'nízká',   color: '#A3C17E' },
  stredni: { label: 'střední', color: '#F6D667' },
  vysoka:  { label: 'vysoká',  color: '#E07B6A' },
};

let state = { notes: [], pan: { x: 0, y: 0 }, zoom: 1 };
let topZ = 1;
let ignoreIds = new Set();
let activeFilters = new Set(); // 'notes','lists','done','urgent'
let searchQuery = '';

// ---------- Pan/zoom (lokální) ----------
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
  emptyHint.style.display = state.notes.length === 0 ? 'block' : 'none';
}
function uid() {
  return 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

// ---------- Supabase ----------
async function loadNotes() {
  const { data, error } = await supabase.from('notes').select('*');
  if (error) { console.error('Chyba načítání:', error); return; }
  state.notes = data || [];
  state.notes.forEach(renderNote);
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
    created_by: data.created_by || currentUser,
    updated_by: currentUser,
  });
  if (error) console.error('Chyba uložení:', error);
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
        renderNote(row);
        updateEmptyHint();
        applyVisibility();
      }
    })
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'notes' }, ({ new: row }) => {
      if (ignoreIds.has(row.id)) return;
      const idx = state.notes.findIndex(n => n.id === row.id);
      if (idx !== -1) { state.notes[idx] = row; syncNoteEl(row); applyVisibility(); }
    })
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'notes' }, ({ old: row }) => {
      if (ignoreIds.has(row.id)) return;
      state.notes = state.notes.filter(n => n.id !== row.id);
      document.querySelector(`[data-id="${row.id}"]`)?.remove();
      updateEmptyHint();
    })
    .subscribe();
}

function syncNoteEl(data) {
  const el = document.querySelector(`[data-id="${data.id}"]`);
  if (!el) return;
  el.style.left = data.x + 'px';
  el.style.top = data.y + 'px';
  el.style.zIndex = data.z;
  el.style.transform = `rotate(${data.rotation}deg)`;
  el.dataset.color = data.color;
  el.dataset.category = data.category || '';
  el.dataset.priority = data.priority || '';

  const titleEl = el.querySelector('.note-title');
  if (titleEl && titleEl !== document.activeElement) titleEl.value = data.title;
  if (data.type === 'note') {
    const bodyEl = el.querySelector('.note-body');
    if (bodyEl && bodyEl !== document.activeElement) bodyEl.value = data.body || '';
  } else if (!el.contains(document.activeElement)) {
    const listEl = el.querySelector('.checklist');
    const noteData = state.notes.find(n => n.id === data.id);
    if (listEl && noteData) renderCheckItems(listEl, noteData);
  }
  updateNoteAccent(el, data);
}

// ---------- Viditelnost (filtry + search) ----------
function applyVisibility() {
  const query = searchQuery.toLowerCase();
  document.querySelectorAll('.note').forEach(el => {
    const id = el.dataset.id;
    const note = state.notes.find(n => n.id === id);
    if (!note) return;

    let visible = true;

    // Filtry
    if (activeFilters.has('notes') && note.type !== 'note') visible = false;
    if (activeFilters.has('lists') && note.type !== 'list') visible = false;
    if (activeFilters.has('urgent') && note.priority !== 'vysoka') visible = false;
    if (activeFilters.has('done')) {
      const allDone = note.type === 'list' && (note.items || []).length > 0 && (note.items || []).every(i => i.done);
      if (!allDone) visible = false;
    }

    // Vyhledávání
    if (query) {
      const text = [note.title, note.body, ...(note.items || []).map(i => i.text)].join(' ').toLowerCase();
      if (!text.includes(query)) visible = false;
      else el.classList.toggle('search-highlight', true);
    } else {
      el.classList.remove('search-highlight');
    }

    el.style.display = visible ? 'flex' : 'none';
  });
}

// ---------- Barevný akcent podle kategorie / priority ----------
function getCategoryColor(cat) {
  return CATEGORIES[cat]?.color || null;
}

function updateNoteAccent(el, data) {
  // Barva lístku = barva kategorie pokud je nastavena
  if (data.category && CATEGORIES[data.category]) {
    el.style.background = CATEGORIES[data.category].color;
  } else {
    el.style.background = '';
  }

  // Prioritní proužek
  let strip = el.querySelector('.priority-strip');
  if (data.priority && PRIORITIES[data.priority]) {
    if (!strip) {
      strip = document.createElement('div');
      strip.className = 'priority-strip';
      el.insertBefore(strip, el.firstChild);
    }
    strip.style.background = PRIORITIES[data.priority].color;
    strip.title = 'Priorita: ' + PRIORITIES[data.priority].label;
  } else {
    strip?.remove();
  }

  // Deadline badge
  let badge = el.querySelector('.deadline-badge');
  if (data.deadline) {
    const today = new Date(); today.setHours(0,0,0,0);
    const dl = new Date(data.deadline); dl.setHours(0,0,0,0);
    const diff = Math.round((dl - today) / 86400000);
    let cls = 'deadline-badge';
    let label = '';
    if (diff < 0) { cls += ' overdue'; label = 'Po termínu'; }
    else if (diff === 0) { cls += ' today'; label = 'Dnes!'; }
    else if (diff <= 7) { cls += ' soon'; label = `Za ${diff}d`; }
    else { label = dl.toLocaleDateString('cs-CZ', { day:'numeric', month:'short' }); }

    if (!badge) { badge = document.createElement('div'); el.appendChild(badge); }
    badge.className = cls;
    badge.textContent = label;
  } else {
    badge?.remove();
  }
}

// ---------- Tvorba lístku ----------
function createNoteData(type) {
  const rotation = parseFloat((Math.random() * 6 - 3).toFixed(1));
  const vpCenterX = (board.clientWidth / 2 - state.pan.x) / state.zoom;
  const vpCenterY = (board.clientHeight / 2 - state.pan.y) / state.zoom;
  return {
    id: uid(), type,
    color: 'yellow', category: null, priority: null, deadline: null, pinned: false,
    rotation,
    x: Math.round(vpCenterX - 110 + (Math.random() - 0.5) * 160),
    y: Math.round(vpCenterY - 90 + (Math.random() - 0.5) * 120),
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

// ---------- Rendering ----------
function renderNote(data) {
  const el = document.createElement('div');
  el.className = 'note';
  el.dataset.id = data.id;
  el.dataset.color = data.color;
  el.dataset.category = data.category || '';
  el.dataset.priority = data.priority || '';
  el.style.left = data.x + 'px';
  el.style.top = data.y + 'px';
  el.style.zIndex = data.z;
  el.style.transform = `rotate(${data.rotation}deg)`;

  el.appendChild(Object.assign(document.createElement('div'), { className: 'pin' }));

  // Autor
  const author = Object.assign(document.createElement('div'), {
    className: 'note-author', textContent: data.created_by || ''
  });
  el.appendChild(author);

  // Smazat
  const del = document.createElement('button');
  del.className = 'note-delete'; del.innerHTML = '✕'; del.title = 'Smazat lístek';
  del.addEventListener('click', async (e) => {
    e.stopPropagation();
    el.remove();
    state.notes = state.notes.filter(n => n.id !== data.id);
    updateEmptyHint();
    await deleteNote(data.id);
  });
  el.appendChild(del);

  // Metadata panel (kategorie, priorita, deadline)
  el.appendChild(buildMetaPanel(el, data));

  // Titulek
  const title = document.createElement('textarea');
  title.className = 'note-title'; title.rows = 1;
  title.placeholder = data.type === 'list' ? 'Název úkolů…' : 'Nadpis…';
  title.value = data.title;
  autoGrow(title);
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
    const list = document.createElement('div');
    list.className = 'checklist';
    renderCheckItems(list, data);
    el.appendChild(list);

    const addRow = document.createElement('button');
    addRow.className = 'add-check-row'; addRow.innerHTML = '+ další úkol';
    addRow.addEventListener('mousedown', e => e.stopPropagation());
    addRow.addEventListener('click', () => {
      if (!data.items) data.items = [];
      data.items.push({ id: uid(), text: '', done: false });
      renderCheckItems(list, data);
      scheduleSave(data);
      list.querySelectorAll('.check-text')[data.items.length - 1]?.focus();
    });
    el.appendChild(addRow);
  }

  updateNoteAccent(el, data);
  makeDraggable(el, data);
  canvas.appendChild(el);
}

function buildMetaPanel(el, data) {
  const panel = document.createElement('div');
  panel.className = 'meta-panel';

  // Kategorie
  const catSel = document.createElement('select');
  catSel.className = 'meta-select';
  catSel.innerHTML = '<option value="">– kategorie –</option>' +
    Object.entries(CATEGORIES).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('');
  catSel.value = data.category || '';
  catSel.addEventListener('mousedown', e => e.stopPropagation());
  catSel.addEventListener('change', () => {
    data.category = catSel.value || null;
    updateNoteAccent(el, data);
    scheduleSave(data);
  });
  panel.appendChild(catSel);

  // Priorita
  const priSel = document.createElement('select');
  priSel.className = 'meta-select';
  priSel.innerHTML = '<option value="">– priorita –</option>' +
    Object.entries(PRIORITIES).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('');
  priSel.value = data.priority || '';
  priSel.addEventListener('mousedown', e => e.stopPropagation());
  priSel.addEventListener('change', () => {
    data.priority = priSel.value || null;
    updateNoteAccent(el, data);
    scheduleSave(data);
  });
  panel.appendChild(priSel);

  // Deadline
  const dl = document.createElement('input');
  dl.type = 'date'; dl.className = 'meta-date';
  dl.value = data.deadline || '';
  dl.addEventListener('mousedown', e => e.stopPropagation());
  dl.addEventListener('change', () => {
    data.deadline = dl.value || null;
    updateNoteAccent(el, data);
    scheduleSave(data);
  });
  panel.appendChild(dl);

  return panel;
}

function renderCheckItems(list, data) {
  list.innerHTML = '';
  (data.items || []).forEach(item => {
    const row = document.createElement('div');
    row.className = 'check-item' + (item.done ? ' done' : '');

    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = item.done;
    cb.addEventListener('mousedown', e => e.stopPropagation());
    cb.addEventListener('change', () => {
      item.done = cb.checked;
      row.classList.toggle('done', item.done);
      scheduleSave(data);
    });
    row.appendChild(cb);

    const text = document.createElement('input');
    text.type = 'text'; text.className = 'check-text';
    text.placeholder = 'Úkol…'; text.value = item.text;
    text.addEventListener('mousedown', e => e.stopPropagation());
    text.addEventListener('input', () => { item.text = text.value; scheduleSave(data); });
    text.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const idx = data.items.indexOf(item);
        const newItem = { id: uid(), text: '', done: false };
        data.items.splice(idx + 1, 0, newItem);
        renderCheckItems(list, data);
        scheduleSave(data);
        list.querySelectorAll('.check-text')[idx + 1]?.focus();
      }
    });
    row.appendChild(text);

    const remove = document.createElement('button');
    remove.className = 'check-remove'; remove.innerHTML = '✕';
    remove.addEventListener('mousedown', e => e.stopPropagation());
    remove.addEventListener('click', () => {
      data.items = data.items.filter(i => i.id !== item.id);
      if (!data.items.length) data.items.push({ id: uid(), text: '', done: false });
      renderCheckItems(list, data);
      scheduleSave(data);
    });
    row.appendChild(remove);
    list.appendChild(row);
  });
}

function autoGrow(ta) { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; }

// ---------- Drag ----------
function makeDraggable(el, data) {
  let sx, sy, sl, st, dragging = false;

  el.addEventListener('mousedown', (e) => {
    if (e.target.closest('textarea, input, button, select')) return;
    dragging = true; el.classList.add('dragging');
    data.z = ++topZ; el.style.zIndex = data.z;
    sx = e.clientX; sy = e.clientY; sl = data.x; st = data.y;
    e.stopPropagation(); e.preventDefault();
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    data.x = Math.round(sl + (e.clientX - sx) / state.zoom);
    data.y = Math.round(st + (e.clientY - sy) / state.zoom);
    el.style.left = data.x + 'px'; el.style.top = data.y + 'px';
  });
  window.addEventListener('mouseup', () => {
    if (dragging) { dragging = false; el.classList.remove('dragging'); upsertNote(data); }
  });

  el.addEventListener('touchstart', (e) => {
    if (e.target.closest('textarea, input, button, select')) return;
    const t = e.touches[0]; dragging = true; el.classList.add('dragging');
    data.z = ++topZ; el.style.zIndex = data.z;
    sx = t.clientX; sy = t.clientY; sl = data.x; st = data.y;
  }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    if (!dragging) return;
    const t = e.touches[0];
    data.x = Math.round(sl + (t.clientX - sx) / state.zoom);
    data.y = Math.round(st + (t.clientY - sy) / state.zoom);
    el.style.left = data.x + 'px'; el.style.top = data.y + 'px';
  }, { passive: true });
  el.addEventListener('touchend', () => {
    if (dragging) { dragging = false; el.classList.remove('dragging'); upsertNote(data); }
  });
}

// ---------- Pan ----------
let panning = false, psx, psy, pox, poy;
board.addEventListener('mousedown', (e) => {
  if (e.target !== board && e.target !== canvas && e.target !== emptyHint) return;
  panning = true; board.classList.add('panning');
  psx = e.clientX; psy = e.clientY; pox = state.pan.x; poy = state.pan.y;
});
window.addEventListener('mousemove', (e) => {
  if (!panning) return;
  state.pan.x = pox + (e.clientX - psx);
  state.pan.y = poy + (e.clientY - psy);
  applyTransform();
});
window.addEventListener('mouseup', () => {
  if (panning) { panning = false; board.classList.remove('panning'); savePanZoom(); }
});

// ---------- Zoom ----------
function setZoom(z, ax, ay) {
  z = Math.min(2, Math.max(0.4, z));
  ax = ax ?? board.clientWidth / 2; ay = ay ?? board.clientHeight / 2;
  const wx = (ax - state.pan.x) / state.zoom;
  const wy = (ay - state.pan.y) / state.zoom;
  state.zoom = z;
  state.pan.x = ax - wx * z; state.pan.y = ay - wy * z;
  applyTransform(); savePanZoom();
}
board.addEventListener('wheel', (e) => {
  if (!(e.ctrlKey || e.metaKey)) return;
  e.preventDefault();
  setZoom(state.zoom + (e.deltaY > 0 ? -0.08 : 0.08), e.clientX, e.clientY);
}, { passive: false });
document.getElementById('zoom-in').addEventListener('click', () => setZoom(state.zoom + 0.15));
document.getElementById('zoom-out').addEventListener('click', () => setZoom(state.zoom - 0.15));
document.getElementById('zoom-reset').addEventListener('click', () => { state.zoom = 1; state.pan = { x:0,y:0 }; applyTransform(); savePanZoom(); });

// ---------- Toolbar & filtry ----------
document.getElementById('add-note').addEventListener('click', () => addNote('note'));
document.getElementById('add-list').addEventListener('click', () => addNote('list'));
document.getElementById('clear-all').addEventListener('click', async () => {
  if (!state.notes.length) return;
  if (confirm('Smazat všechny lístky? Tuto akci nelze vrátit.')) {
    const ids = state.notes.map(n => n.id);
    state.notes = []; document.querySelectorAll('.note').forEach(n => n.remove());
    updateEmptyHint();
    for (const id of ids) await deleteNote(id);
  }
});

searchInput.addEventListener('input', () => {
  searchQuery = searchInput.value;
  applyVisibility();
});

filterBtns.forEach(btn => {
  btn.addEventListener('click', () => {
    const f = btn.dataset.filter;
    if (activeFilters.has(f)) { activeFilters.delete(f); btn.classList.remove('active'); }
    else { activeFilters.add(f); btn.classList.add('active'); }
    applyVisibility();
  });
});

// ---------- Start ----------
loadPanZoom();
applyTransform();
await loadNotes();
subscribeRealtime();
