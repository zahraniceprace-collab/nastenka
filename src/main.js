import './style.css';

const STORAGE_KEY = 'nastenka-data-v1';
const colors = ['yellow', 'blue', 'pink', 'green'];
const canvas = document.getElementById('canvas');
const board = document.getElementById('board');
const emptyHint = document.getElementById('empty-hint');
const saveIndicator = document.getElementById('save-indicator');

let state = { notes: [], pan: { x: 0, y: 0 }, zoom: 1 };
let topZ = 1;

// ---------- persistence ----------
function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.notes)) {
        state = Object.assign({ pan: { x: 0, y: 0 }, zoom: 1 }, parsed);
      }
    }
  } catch (e) { console.warn('Načtení dat selhalo', e); }
}

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      saveIndicator.classList.add('show');
      setTimeout(() => saveIndicator.classList.remove('show'), 900);
    } catch (e) { console.warn('Uložení selhalo', e); }
  }, 250);
}

function uid() {
  return 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

// ---------- canvas transform ----------
function applyTransform() {
  canvas.style.transform = `translate(${state.pan.x}px, ${state.pan.y}px) scale(${state.zoom})`;
}

function updateEmptyHint() {
  emptyHint.style.display = state.notes.length === 0 ? 'block' : 'none';
}

// ---------- note creation ----------
function createNoteData(type) {
  const color = colors[Math.floor(Math.random() * colors.length)];
  const rotation = (Math.random() * 6 - 3).toFixed(1);
  const vpCenterX = (board.clientWidth / 2 - state.pan.x) / state.zoom;
  const vpCenterY = (board.clientHeight / 2 - state.pan.y) / state.zoom;
  const jitterX = (Math.random() - 0.5) * 160;
  const jitterY = (Math.random() - 0.5) * 120;

  const base = {
    id: uid(),
    type: type,
    color: color,
    rotation: parseFloat(rotation),
    x: Math.round(vpCenterX - 110 + jitterX),
    y: Math.round(vpCenterY - 90 + jitterY),
    z: ++topZ,
    title: '',
  };
  if (type === 'note') {
    base.body = '';
  } else {
    base.items = [{ id: uid(), text: '', done: false }];
  }
  return base;
}

function addNote(type) {
  const data = createNoteData(type);
  state.notes.push(data);
  renderNote(data);
  updateEmptyHint();
  save();
  const el = document.querySelector(`[data-id="${data.id}"] .note-title`);
  if (el) setTimeout(() => el.focus(), 30);
}

// ---------- rendering ----------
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

  const del = document.createElement('button');
  del.className = 'note-delete';
  del.innerHTML = '✕';
  del.title = 'Smazat lístek';
  del.addEventListener('click', (e) => {
    e.stopPropagation();
    el.remove();
    state.notes = state.notes.filter(n => n.id !== data.id);
    updateEmptyHint();
    save();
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
    save();
  });
  title.addEventListener('mousedown', (e) => e.stopPropagation());
  el.appendChild(title);

  if (data.type === 'note') {
    const body = document.createElement('textarea');
    body.className = 'note-body';
    body.placeholder = 'Napiš nápad…';
    body.value = data.body;
    body.addEventListener('input', () => {
      data.body = body.value;
      save();
    });
    body.addEventListener('mousedown', (e) => e.stopPropagation());
    el.appendChild(body);
  } else {
    const list = document.createElement('div');
    list.className = 'checklist';

    function renderItems() {
      list.innerHTML = '';
      data.items.forEach(item => {
        const row = document.createElement('div');
        row.className = 'check-item' + (item.done ? ' done' : '');

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = item.done;
        cb.addEventListener('mousedown', (e) => e.stopPropagation());
        cb.addEventListener('change', () => {
          item.done = cb.checked;
          row.classList.toggle('done', item.done);
          save();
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
          save();
        });
        text.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            const idx = data.items.indexOf(item);
            const newItem = { id: uid(), text: '', done: false };
            data.items.splice(idx + 1, 0, newItem);
            renderItems();
            save();
            const inputs = list.querySelectorAll('.check-text');
            const newIdx = data.items.indexOf(newItem);
            if (inputs[newIdx]) inputs[newIdx].focus();
          }
        });
        row.appendChild(text);

        const remove = document.createElement('button');
        remove.className = 'check-remove';
        remove.innerHTML = '✕';
        remove.addEventListener('mousedown', (e) => e.stopPropagation());
        remove.addEventListener('click', () => {
          data.items = data.items.filter(i => i.id !== item.id);
          if (data.items.length === 0) {
            data.items.push({ id: uid(), text: '', done: false });
          }
          renderItems();
          save();
        });
        row.appendChild(remove);

        list.appendChild(row);
      });
    }
    renderItems();
    el.appendChild(list);

    const addRow = document.createElement('button');
    addRow.className = 'add-check-row';
    addRow.innerHTML = '+ další úkol';
    addRow.addEventListener('mousedown', (e) => e.stopPropagation());
    addRow.addEventListener('click', () => {
      data.items.push({ id: uid(), text: '', done: false });
      renderItems();
      save();
      const inputs = list.querySelectorAll('.check-text');
      inputs[inputs.length - 1].focus();
    });
    el.appendChild(addRow);
  }

  makeDraggable(el, data);
  canvas.appendChild(el);
}

function autoGrow(textarea) {
  textarea.style.height = 'auto';
  textarea.style.height = textarea.scrollHeight + 'px';
}

// ---------- dragging notes ----------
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
    const dx = (e.clientX - startX) / state.zoom;
    const dy = (e.clientY - startY) / state.zoom;
    data.x = Math.round(startLeft + dx);
    data.y = Math.round(startTop + dy);
    el.style.left = data.x + 'px';
    el.style.top = data.y + 'px';
  });

  window.addEventListener('mouseup', () => {
    if (dragging) {
      dragging = false;
      el.classList.remove('dragging');
      save();
    }
  });

  el.addEventListener('touchstart', (e) => {
    if (e.target.closest('textarea, input, button')) return;
    const t = e.touches[0];
    dragging = true;
    el.classList.add('dragging');
    data.z = ++topZ;
    el.style.zIndex = data.z;
    startX = t.clientX;
    startY = t.clientY;
    startLeft = data.x;
    startTop = data.y;
  }, { passive: true });

  el.addEventListener('touchmove', (e) => {
    if (!dragging) return;
    const t = e.touches[0];
    const dx = (t.clientX - startX) / state.zoom;
    const dy = (t.clientY - startY) / state.zoom;
    data.x = Math.round(startLeft + dx);
    data.y = Math.round(startTop + dy);
    el.style.left = data.x + 'px';
    el.style.top = data.y + 'px';
  }, { passive: true });

  el.addEventListener('touchend', () => {
    if (dragging) {
      dragging = false;
      el.classList.remove('dragging');
      save();
    }
  });
}

// ---------- board panning ----------
let panning = false, panStartX, panStartY, panOriginX, panOriginY;

board.addEventListener('mousedown', (e) => {
  if (e.target !== board && e.target !== canvas && e.target !== emptyHint) return;
  panning = true;
  board.classList.add('panning');
  panStartX = e.clientX;
  panStartY = e.clientY;
  panOriginX = state.pan.x;
  panOriginY = state.pan.y;
});
window.addEventListener('mousemove', (e) => {
  if (!panning) return;
  state.pan.x = panOriginX + (e.clientX - panStartX);
  state.pan.y = panOriginY + (e.clientY - panStartY);
  applyTransform();
});
window.addEventListener('mouseup', () => {
  if (panning) {
    panning = false;
    board.classList.remove('panning');
    save();
  }
});

let touchPanning = false;
board.addEventListener('touchstart', (e) => {
  if (e.target !== board && e.target !== canvas && e.target !== emptyHint) return;
  if (e.touches.length !== 1) return;
  touchPanning = true;
  const t = e.touches[0];
  panStartX = t.clientX;
  panStartY = t.clientY;
  panOriginX = state.pan.x;
  panOriginY = state.pan.y;
}, { passive: true });
board.addEventListener('touchmove', (e) => {
  if (!touchPanning) return;
  const t = e.touches[0];
  state.pan.x = panOriginX + (t.clientX - panStartX);
  state.pan.y = panOriginY + (t.clientY - panStartY);
  applyTransform();
}, { passive: true });
board.addEventListener('touchend', () => {
  if (touchPanning) { touchPanning = false; save(); }
});

// ---------- zoom ----------
function setZoom(newZoom, anchorX, anchorY) {
  newZoom = Math.min(2, Math.max(0.4, newZoom));
  const ax = anchorX !== undefined ? anchorX : board.clientWidth / 2;
  const ay = anchorY !== undefined ? anchorY : board.clientHeight / 2;
  const worldX = (ax - state.pan.x) / state.zoom;
  const worldY = (ay - state.pan.y) / state.zoom;
  state.zoom = newZoom;
  state.pan.x = ax - worldX * state.zoom;
  state.pan.y = ay - worldY * state.zoom;
  applyTransform();
  save();
}

board.addEventListener('wheel', (e) => {
  if (!(e.ctrlKey || e.metaKey)) return;
  e.preventDefault();
  const delta = e.deltaY > 0 ? -0.08 : 0.08;
  setZoom(state.zoom + delta, e.clientX, e.clientY);
}, { passive: false });

document.getElementById('zoom-in').addEventListener('click', () => setZoom(state.zoom + 0.15));
document.getElementById('zoom-out').addEventListener('click', () => setZoom(state.zoom - 0.15));
document.getElementById('zoom-reset').addEventListener('click', () => {
  state.zoom = 1; state.pan = { x: 0, y: 0 }; applyTransform(); save();
});

// ---------- toolbar ----------
document.getElementById('add-note').addEventListener('click', () => addNote('note'));
document.getElementById('add-list').addEventListener('click', () => addNote('list'));
document.getElementById('clear-all').addEventListener('click', () => {
  if (state.notes.length === 0) return;
  if (confirm('Smazat všechny lístky z nástěnky? Tuto akci nelze vrátit.')) {
    state.notes = [];
    document.querySelectorAll('.note').forEach(n => n.remove());
    updateEmptyHint();
    save();
  }
});

// ---------- init ----------
load();
applyTransform();
state.notes.forEach(renderNote);
updateEmptyHint();
