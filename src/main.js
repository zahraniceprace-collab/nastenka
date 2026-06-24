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

const colors = ['yellow', 'blue', 'pink', 'green'];
let state = { notes: [], pan: { x: 0, y: 0 }, zoom: 1 };
let topZ = 1;
let ignoreIds = new Set(); // IDs změn které jsme sami poslali, abychom nereagovali na vlastní broadcast

// ---------- canvas transform (pan/zoom se ukládá jen lokálně) ----------
function loadPanZoom() {
  try {
    const raw = localStorage.getItem('nastenka-view');
    if (raw) {
      const v = JSON.parse(raw);
      state.pan = v.pan || { x: 0, y: 0 };
      state.zoom = v.zoom || 1;
    }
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

// ---------- Supabase – načtení všech lístků ----------
async function loadNotes() {
  const { data, error } = await supabase.from('notes').select('*');
  if (error) { console.error('Chyba načítání:', error); return; }
  state.notes = data || [];
  state.notes.forEach(renderNote);
  topZ = state.notes.reduce((m, n) => Math.max(m, n.z || 1), 1);
  updateEmptyHint();
}

// ---------- Supabase – uložení lístku ----------
async function upsertNote(data) {
  ignoreIds.add(data.id);
  const { error } = await supabase.from('notes').upsert({
    id: data.id,
    type: data.type,
    title: data.title,
    body: data.body || '',
    items: data.items || [],
    color: data.color,
    x: data.x,
    y: data.y,
    z: data.z,
    rotation: data.rotation,
    created_by: data.created_by || currentUser,
    updated_by: currentUser,
  });
  if (error) console.error('Chyba uložení:', error);
  setTimeout(() => ignoreIds.delete(data.id), 2000);
  showSaved();
}

async function deleteNote(id) {
  ignoreIds.add(id);
  const { error } = await supabase.from('notes').delete().eq('id', id);
  if (error) console.error('Chyba mazání:', error);
  setTimeout(() => ignoreIds.delete(id), 2000);
}

function showSaved() {
  saveIndicator.textContent = 'Uloženo';
  saveIndicator.classList.add('show');
  setTimeout(() => saveIndicator.classList.remove('show'), 900);
}

// ---------- Debounce uložení při psaní ----------
const saveTimers = {};
function scheduleSave(data) {
  clearTimeout(saveTimers[data.id]);
  saveTimers[data.id] = setTimeout(() => upsertNote(data), 400);
}

// ---------- Real-time odběr ----------
function subscribeRealtime() {
  supabase.channel('notes-channel')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notes' }, ({ new: row }) => {
      if (ignoreIds.has(row.id)) return;
      if (!state.notes.find(n => n.id === row.id)) {
        state.notes.push(row);
        renderNote(row);
        updateEmptyHint();
      }
    })
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'notes' }, ({ new: row }) => {
      if (ignoreIds.has(row.id)) return;
      const idx = state.notes.findIndex(n => n.id === row.id);
      if (idx !== -1) {
        state.notes[idx] = row;
        syncNoteEl(row);
      }
    })
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'notes' }, ({ old: row }) => {
      if (ignoreIds.has(row.id)) return;
      state.notes = state.notes.filter(n => n.id !== row.id);
      document.querySelector(`[data-id="${row.id}"]`)?.remove();
      updateEmptyHint();
    })
    .subscribe();
}

// Aktualizuje existující DOM element podle nových dat (bez re-renderu)
function syncNoteEl(data) {
  const el = document.querySelector(`[data-id="${data.id}"]`);
  if (!el) return;
  el.style.left = data.x + 'px';
  el.style.top = data.y + 'px';
  el.style.zIndex = data.z;
  el.style.transform = `rotate(${data.rotation}deg)`;
  el.dataset.color = data.color;

  const titleEl = el.querySelector('.note-title');
  if (titleEl && titleEl !== document.activeElement) titleEl.value = data.title;

  if (data.type === 'note') {
    const bodyEl = el.querySelector('.note-body');
    if (bodyEl && bodyEl !== document.activeElement) bodyEl.value = data.body || '';
  } else {
    // pro checklist překreslit položky jen pokud uživatel aktivně nepíše
    const activeInEl = el.contains(document.activeElement);
    if (!activeInEl) {
      const listEl = el.querySelector('.checklist');
      if (listEl) {
        const noteData = state.notes.find(n => n.id === data.id);
        if (noteData) renderCheckItems(listEl, noteData);
      }
    }
  }
}

// ---------- Tvorba lístku ----------
function createNoteData(type) {
  const color = colors[Math.floor(Math.random() * colors.length)];
  const rotation = parseFloat((Math.random() * 6 - 3).toFixed(1));
  const vpCenterX = (board.clientWidth / 2 - state.pan.x) / state.zoom;
  const vpCenterY = (board.clientHeight / 2 - state.pan.y) / state.zoom;
  const jitterX = (Math.random() - 0.5) * 160;
  const jitterY = (Math.random() - 0.5) * 120;

  return {
    id: uid(),
    type,
    color,
    rotation,
    x: Math.round(vpCenterX - 110 + jitterX),
    y: Math.round(vpCenterY - 90 + jitterY),
    z: ++topZ,
    title: '',
    body: type === 'note' ? '' : undefined,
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
  const el = document.querySelector(`[data-id="${data.id}"] .note-title`);
  if (el) setTimeout(() => el.focus(), 30);
}

// ---------- Rendering ----------
function renderNote(data) {
  const el = document.createElement('div');
  el.className = 'note';
  el.dataset.id = data.id;
  el.dataset.color = data.color;
  el.style.left = data.x + 'px';
  el.style.top = data.y + 'px';
  el.style.zIndex = data.z;
  el.style.transform = `rotate(${data.rotation}deg)`;

  const pin = document.createElement('div');
  pin.className = 'pin';
  el.appendChild(pin);

  // Autor
  const author = document.createElement('div');
  author.className = 'note-author';
  author.textContent = data.created_by || '';
  el.appendChild(author);

  const del = document.createElement('button');
  del.className = 'note-delete';
  del.innerHTML = '✕';
  del.title = 'Smazat lístek';
  del.addEventListener('click', async (e) => {
    e.stopPropagation();
    el.remove();
    state.notes = state.notes.filter(n => n.id !== data.id);
    updateEmptyHint();
    await deleteNote(data.id);
  });
  el.appendChild(del);

  const title = document.createElement('textarea');
  title.className = 'note-title';
  title.rows = 1;
  title.placeholder = data.type === 'list' ? 'Název úkolů…' : 'Nadpis…';
  title.value = data.title;
  autoGrow(title);
  title.addEventListener('input', () => {
    data.title = title.value;
    autoGrow(title);
    scheduleSave(data);
  });
  title.addEventListener('mousedown', (e) => e.stopPropagation());
  el.appendChild(title);

  if (data.type === 'note') {
    const body = document.createElement('textarea');
    body.className = 'note-body';
    body.placeholder = 'Napiš nápad…';
    body.value = data.body || '';
    body.addEventListener('input', () => {
      data.body = body.value;
      scheduleSave(data);
    });
    body.addEventListener('mousedown', (e) => e.stopPropagation());
    el.appendChild(body);
  } else {
    const list = document.createElement('div');
    list.className = 'checklist';
    renderCheckItems(list, data);
    el.appendChild(list);

    const addRow = document.createElement('button');
    addRow.className = 'add-check-row';
    addRow.innerHTML = '+ další úkol';
    addRow.addEventListener('mousedown', (e) => e.stopPropagation());
    addRow.addEventListener('click', () => {
      if (!data.items) data.items = [];
      data.items.push({ id: uid(), text: '', done: false });
      renderCheckItems(list, data);
      scheduleSave(data);
      const inputs = list.querySelectorAll('.check-text');
      inputs[inputs.length - 1].focus();
    });
    el.appendChild(addRow);
  }

  makeDraggable(el, data);
  canvas.appendChild(el);
}

function renderCheckItems(list, data) {
  list.innerHTML = '';
  (data.items || []).forEach(item => {
    const row = document.createElement('div');
    row.className = 'check-item' + (item.done ? ' done' : '');

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = item.done;
    cb.addEventListener('mousedown', (e) => e.stopPropagation());
    cb.addEventListener('change', () => {
      item.done = cb.checked;
      row.classList.toggle('done', item.done);
      scheduleSave(data);
    });
    row.appendChild(cb);

    const text = document.createElement('input');
    text.type = 'text';
    text.className = 'check-text';
    text.placeholder = 'Úkol…';
    text.value = item.text;
    text.addEventListener('mousedown', (e) => e.stopPropagation());
    text.addEventListener('input', () => {
      item.text = text.value;
      scheduleSave(data);
    });
    text.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const idx = data.items.indexOf(item);
        const newItem = { id: uid(), text: '', done: false };
        data.items.splice(idx + 1, 0, newItem);
        renderCheckItems(list, data);
        scheduleSave(data);
        const inputs = list.querySelectorAll('.check-text');
        if (inputs[idx + 1]) inputs[idx + 1].focus();
      }
    });
    row.appendChild(text);

    const remove = document.createElement('button');
    remove.className = 'check-remove';
    remove.innerHTML = '✕';
    remove.addEventListener('mousedown', (e) => e.stopPropagation());
    remove.addEventListener('click', () => {
      data.items = data.items.filter(i => i.id !== item.id);
      if (data.items.length === 0) data.items.push({ id: uid(), text: '', done: false });
      renderCheckItems(list, data);
      scheduleSave(data);
    });
    row.appendChild(remove);

    list.appendChild(row);
  });
}

function autoGrow(textarea) {
  textarea.style.height = 'auto';
  textarea.style.height = textarea.scrollHeight + 'px';
}

// ---------- Drag & drop ----------
function makeDraggable(el, data) {
  let startX, startY, startLeft, startTop, dragging = false;

  el.addEventListener('mousedown', (e) => {
    if (e.target.closest('textarea, input, button')) return;
    dragging = true;
    el.classList.add('dragging');
    data.z = ++topZ;
    el.style.zIndex = data.z;
    startX = e.clientX;
    startY = e.clientY;
    startLeft = data.x;
    startTop = data.y;
    e.stopPropagation();
    e.preventDefault();
  });

  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    data.x = Math.round(startLeft + (e.clientX - startX) / state.zoom);
    data.y = Math.round(startTop + (e.clientY - startY) / state.zoom);
    el.style.left = data.x + 'px';
    el.style.top = data.y + 'px';
  });

  window.addEventListener('mouseup', () => {
    if (dragging) {
      dragging = false;
      el.classList.remove('dragging');
      upsertNote(data);
    }
  });

  el.addEventListener('touchstart', (e) => {
    if (e.target.closest('textarea, input, button')) return;
    const t = e.touches[0];
    dragging = true;
    el.classList.add('dragging');
    data.z = ++topZ;
    el.style.zIndex = data.z;
    startX = t.clientX; startY = t.clientY;
    startLeft = data.x; startTop = data.y;
  }, { passive: true });

  el.addEventListener('touchmove', (e) => {
    if (!dragging) return;
    const t = e.touches[0];
    data.x = Math.round(startLeft + (t.clientX - startX) / state.zoom);
    data.y = Math.round(startTop + (t.clientY - startY) / state.zoom);
    el.style.left = data.x + 'px';
    el.style.top = data.y + 'px';
  }, { passive: true });

  el.addEventListener('touchend', () => {
    if (dragging) { dragging = false; el.classList.remove('dragging'); upsertNote(data); }
  });
}

// ---------- Pan ----------
let panning = false, panStartX, panStartY, panOriginX, panOriginY;

board.addEventListener('mousedown', (e) => {
  if (e.target !== board && e.target !== canvas && e.target !== emptyHint) return;
  panning = true;
  board.classList.add('panning');
  panStartX = e.clientX; panStartY = e.clientY;
  panOriginX = state.pan.x; panOriginY = state.pan.y;
});
window.addEventListener('mousemove', (e) => {
  if (!panning) return;
  state.pan.x = panOriginX + (e.clientX - panStartX);
  state.pan.y = panOriginY + (e.clientY - panStartY);
  applyTransform();
});
window.addEventListener('mouseup', () => {
  if (panning) { panning = false; board.classList.remove('panning'); savePanZoom(); }
});

// ---------- Zoom ----------
function setZoom(newZoom, anchorX, anchorY) {
  newZoom = Math.min(2, Math.max(0.4, newZoom));
  const ax = anchorX ?? board.clientWidth / 2;
  const ay = anchorY ?? board.clientHeight / 2;
  const worldX = (ax - state.pan.x) / state.zoom;
  const worldY = (ay - state.pan.y) / state.zoom;
  state.zoom = newZoom;
  state.pan.x = ax - worldX * state.zoom;
  state.pan.y = ay - worldY * state.zoom;
  applyTransform();
  savePanZoom();
}

board.addEventListener('wheel', (e) => {
  if (!(e.ctrlKey || e.metaKey)) return;
  e.preventDefault();
  setZoom(state.zoom + (e.deltaY > 0 ? -0.08 : 0.08), e.clientX, e.clientY);
}, { passive: false });

document.getElementById('zoom-in').addEventListener('click', () => setZoom(state.zoom + 0.15));
document.getElementById('zoom-out').addEventListener('click', () => setZoom(state.zoom - 0.15));
document.getElementById('zoom-reset').addEventListener('click', () => {
  state.zoom = 1; state.pan = { x: 0, y: 0 }; applyTransform(); savePanZoom();
});

// ---------- Toolbar ----------
document.getElementById('add-note').addEventListener('click', () => addNote('note'));
document.getElementById('add-list').addEventListener('click', () => addNote('list'));
document.getElementById('clear-all').addEventListener('click', async () => {
  if (state.notes.length === 0) return;
  if (confirm('Smazat všechny lístky z nástěnky? Tuto akci nelze vrátit.')) {
    const ids = state.notes.map(n => n.id);
    state.notes = [];
    document.querySelectorAll('.note').forEach(n => n.remove());
    updateEmptyHint();
    for (const id of ids) await deleteNote(id);
  }
});

// ---------- Start ----------
loadPanZoom();
applyTransform();
await loadNotes();
subscribeRealtime();
