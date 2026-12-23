// Rebindable keyboard controls for SHAPE//DESCENT. Every action has two slots
// (primary, secondary), stored in localStorage. Keys are KeyboardEvent.key,
// lowercased ('w', 'arrowup', ' ', 'shift', ...). Escape is never rebindable:
// it always backs out of menus.

const STORE = 'shape.descent.keys.v1';

export const ACTIONS = [
  { id: 'up', label: 'Move up', def: ['w', 'arrowup'] },
  { id: 'down', label: 'Move down', def: ['s', 'arrowdown'] },
  { id: 'left', label: 'Move left', def: ['a', 'arrowleft'] },
  { id: 'right', label: 'Move right', def: ['d', 'arrowright'] },
  { id: 'pulse', label: 'Pulse (also right mouse)', def: ['f', ''] },
  { id: 'nova', label: 'Nova', def: ['1', ''] },
  { id: 'dash', label: 'Dash (toward the cursor)', def: ['2', ' '] },
  { id: 'stim', label: 'Stim', def: ['q', ''] },
  { id: 'interact', label: 'Interact', def: ['e', 'enter'] },
  { id: 'inventory', label: 'Inventory', def: ['i', 'tab'] },
  { id: 'labels', label: 'Show loot labels (hold)', def: ['alt', ''] },
  { id: 'rotL', label: 'Rotate view left', def: ['z', '['] },
  { id: 'rotR', label: 'Rotate view right', def: ['c', ']'] },
  { id: 'map', label: 'Toggle minimap', def: ['m', ''] },
];

export function defaultBinds() {
  const b = {};
  for (const a of ACTIONS) b[a.id] = a.def.slice();
  return b;
}
export function loadBinds() {
  const b = defaultBinds();
  try {
    const s = JSON.parse(localStorage.getItem(STORE) || 'null');
    if (s) for (const a of ACTIONS) if (Array.isArray(s[a.id])) b[a.id] = [String(s[a.id][0] || ''), String(s[a.id][1] || '')];
  } catch (e) { /* corrupt: defaults */ }
  return b;
}
export function saveBinds(b) { try { localStorage.setItem(STORE, JSON.stringify(b)); } catch (e) { /* private mode */ } }

// bind key to action slot; a key belongs to one action only, so it's taken off any other
export function assign(b, id, slot, key) {
  if (key) for (const a of ACTIONS) for (let i = 0; i < 2; i++) if (b[a.id][i] === key && !(a.id === id && i === slot)) b[a.id][i] = '';
  b[id][slot] = key;
  // keep primary slots filled: a lone secondary key moves up (also for an action that lost its key)
  for (const a of ACTIONS) if (!b[a.id][0] && b[a.id][1]) { b[a.id][0] = b[a.id][1]; b[a.id][1] = ''; }
}
export function actionsFor(b, key) {
  const out = [];
  for (const a of ACTIONS) if (key && (b[a.id][0] === key || b[a.id][1] === key)) out.push(a.id);
  return out;
}
const NAMES = {
  ' ': 'Space', arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→', enter: 'Enter', tab: 'Tab',
  shift: 'Shift', control: 'Ctrl', alt: 'Alt', meta: 'Cmd', backspace: 'Bksp', capslock: 'Caps',
};
export function keyName(k) {
  if (!k) return '';
  return NAMES[k] || (k.length === 1 ? k.toUpperCase() : k.charAt(0).toUpperCase() + k.slice(1));
}
// "W / ↑" style label for an action
export function bindLabel(b, id, both) {
  const [p, s] = b[id];
  if (!p) return '—';
  return both && s ? `${keyName(p)} / ${keyName(s)}` : keyName(p);
}
