import fs from 'fs';
import { compileRules } from '../src/grammar.js';
import { Scene, layoutCity } from '../src/city.js';
import { buildGrid } from '../src/accel.js';

const src = fs.readFileSync(new URL('../src/rules.js', import.meta.url), 'utf8');
const g = compileRules(src);
const scene = new Scene();
scene.setGrammar(g);
let t = Date.now();
scene.lots = layoutCity({ seed: 1337 }, g.types);
const { prims, lights } = scene.assemble();
const t1 = Date.now();
const grid = buildGrid(prims, lights, 6);
console.log('lots', scene.lots.length, 'prims', prims.length, 'lights', lights.length, 'assemble ms', t1 - t, 'grid ms', Date.now() - t1);
console.log('grid', grid.grid, grid.stats);
console.log('warnings', scene.warnings);
const byType = {};
for (const l of scene.lots) { byType[l.type] = (byType[l.type] || 0) + 1; }
console.log('types', byType);
// per-type prim counts
for (const ty of g.types) {
  const em = g.run({ id: 1, x: 0, z: 0, w: 20, d: 20, rot: 0, type: ty, seed: 42, height: 120, hue: -1, detail: 1, lit: 0.4 });
  console.log(ty.padEnd(10), 'prims', em.prims.length, 'lights', em.lights.length, 'anchors', em.anchors.length, 'warn', g.warnings);
}
// sanity: NaNs
let bad = 0;
for (let i = 0; i < grid.primF.length; i++) if (!isFinite(grid.primF[i])) bad++;
console.log('non-finite floats', bad);
// histogram of cell loads
const loads = [];
for (let i = 0; i < grid.cells.length / 4; i++) loads.push(grid.cells[i * 4 + 1]);
loads.sort((a, b) => a - b);
console.log('cell load p50', loads[loads.length >> 1], 'p90', loads[Math.floor(loads.length * 0.9)], 'p99', loads[Math.floor(loads.length * 0.99)]);
