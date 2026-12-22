// Headless test of painted structures: builds a few shapes, decomposes them, prints piece stats.
import fs from 'fs';
import { compileRules } from '../src/grammar.js';
import { Scene } from '../src/city.js';
import { buildGrid } from '../src/accel.js';

const g = compileRules(fs.readFileSync(new URL('../src/rules.js', import.meta.url), 'utf8'));
const counts = {};
for (const r of ['PMass', 'PFacade', 'PRoof', 'PSoffit', 'PCorner', 'PEdge', 'PBridge', 'PSign']) {
  const fn = g.rules[r];
  g.rules[r] = (s) => { counts[r] = (counts[r] || 0) + 1; fn(s); };
}
const scene = new Scene();
scene.setGrammar(g);
const L = scene.paint;
L.begin();
const V = (s, h) => ({ s, h, d: 1 });
// L-shaped tower with a setback
for (let x = 0; x < 6; x++) for (let z = 0; z < 4; z++) for (let y = 0; y < (x < 3 ? 20 : 8); y++) L.setVox(x, y, z, V('concrete', 0));
for (let x = 0; x < 3; x++) for (let z = 4; z < 7; z++) for (let y = 0; y < 12; y++) L.setVox(x, y, z, V('glass', 1));
// second tower + cantilever overhang + style seam
for (let x = 10; x < 14; x++) for (let z = 0; z < 4; z++) for (let y = 0; y < 15; y++) L.setVox(x, y, z, V(y > 9 ? 'pods' : 'shanty', 2));
for (let x = 14; x < 17; x++) for (let z = 0; z < 4; z++) for (let y = 4; y < 7; y++) L.setVox(x, y, z, V('industrial', 3));
L.setFace(5, 3, 0, 3, { sign: 'billboard', h: 1 });
L.setFace(5, 4, 0, 3, { sign: 'billboard', h: 1 });
L.setFace(2, 19, 1, 4, { roof: 'helipad' });
L.setBridges([{ x: 5, y: 6, z: 1, dir: 0, len: 4, w: 1, s: 'concrete', h: 0 }]);
L.end();
console.log('voxels', L.count, 'chunks', L.chunks.size, 'undo', L.undoStack.length);
let t = Date.now();
const { prims, lights } = scene.assemble();
console.log('prims', prims.length, 'lights', lights.length, 'ms', Date.now() - t, 'warnings', scene.warnings);
console.log('pieces', counts);
const grid = buildGrid(prims, lights, 4);
let bad = 0;
for (const v of grid.primF) if (!isFinite(v)) bad++;
console.log('non-finite', bad);
// raycast down onto the tower
const hit = L.raycast([2 * 4 + 2, 200, 1 * 4 + 2], [0, -1, 0], 4, 3.3);
console.log('raycast top', JSON.stringify(hit));
const hit2 = L.raycast([-30, 10, 6], [1, 0, 0], 4, 3.3);
console.log('raycast side', JSON.stringify(hit2));
// undo / redo
L.undo(); console.log('after undo voxels', L.count, 'bridges', L.bridges.length);
L.redo(); console.log('after redo voxels', L.count, 'bridges', L.bridges.length);
// incremental: touching one voxel only regenerates nearby chunks
L.begin(); L.setVox(20, 0, 20, V('concrete', 0)); L.end();
t = Date.now(); scene.assemble(); console.log('incremental assemble ms', Date.now() - t);
const ser = JSON.stringify(L.serialize());
L.load(JSON.parse(ser));
console.log('roundtrip voxels', L.count, 'faces', L.faces.size, 'bytes', ser.length);
