// Rebindable controls for SHAPE//DESCENT. Every action has two slots (primary,
// secondary), stored in localStorage. A binding is a KeyboardEvent.key, lowercased
// ('w', 'arrowup', ' ', 'shift', ...), or a mouse button: 'mouse0' (left),
// 'mouse1' (middle), 'mouse2' (right), 'mouse3' / 'mouse4' (side buttons).
// Escape is never rebindable: it always backs out of menus.

const STORE = 'shape.descent.keys.v1';

export const ACTIONS = [
  { id: 'click', label: 'Move / attack / pick up (at the cursor)', def: ['mouse0', ''] },
  { id: 'attack', label: 'Attack in place (hold, toward the cursor)', def: ['', ''] },
  { id: 'up', label: 'Move up', def: ['w', 'arrowup'] },
  { id: 'down', label: 'Move down', def: ['s', 'arrowdown'] },
  { id: 'left', label: 'Move left', def: ['a', 'arrowleft'] },
  { id: 'right', label: 'Move right', def: ['d', 'arrowright'] },
  { id: 'pulse', label: 'Skill 1 · Primary (at cursor)', def: ['mouse2', 'f'] },
  { id: 'nova', label: 'Skill 2 · Heavy / AoE', def: ['1', ''] },
  { id: 'dash', label: 'Skill 3 · Tactical (Ronin dash)', def: ['2', ' '] },
  { id: 'lan', label: 'Skill 4 · LAN Packet aura', def: ['3', 'r'] },
  { id: 'stim', label: 'Stim', def: ['q', ''] },
  { id: 'interact', label: 'Interact', def: ['e', 'enter'] },
  { id: 'inventory', label: 'Inventory & paper doll', def: ['i', 'tab'] },
  { id: 'sheet', label: 'Character stat sheet', def: ['p', ''] },
  { id: 'skills', label: 'Skill trees', def: ['k', ''] },
  { id: 'labels', label: 'Show loot labels (hold)', def: ['alt', ''] },
  { id: 'rotL', label: 'Rotate view left', def: ['z', '['] },
  { id: 'rotR', label: 'Rotate view right', def: ['c', ']'] },
  { id: 'map', label: 'Cycle minimap (corner / overlay / off)', def: ['m', ''] },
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
    // saved before mouse buttons were bindable: right-click still pulses
    if (s && !s.click) { b.pulse = ['mouse2', b.pulse[0] && b.pulse[0] !== 'mouse2' ? b.pulse[0] : 'f']; }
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
  mouse0: 'LMB', mouse1: 'MMB', mouse2: 'RMB', mouse3: 'Mouse 4', mouse4: 'Mouse 5',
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
