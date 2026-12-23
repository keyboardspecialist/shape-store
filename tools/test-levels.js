// Headless check of the level generator: plans a campaign and verifies every
// level's guarantees (reachability, exit, no pockets, every room has a door),
// then runs the level grammar over a few of them.
import { generateLayout, DIRS, VOID } from '../src/levels/layout.js';
import { planCampaign, layoutParams, THEMES } from '../src/levels/themes.js';
import { buildLevel } from '../src/levels/build.js';
import { installLevelRules } from '../src/levels/rules.js';
import { Grammar } from '../src/grammar.js';

const N = +(process.argv[2] || 60);
const campaigns = +(process.argv[3] || 5);
let fails = 0, total = 0;
const runs = {};
const t0 = Date.now();
for (let c = 0; c < campaigns; c++) {
  const plan = planCampaign(1000 + c, N);
  // act lengths
  let cur = null;
  for (const L of plan) { if (L.inAct === 0) { cur = L.actLength; runs[cur] = (runs[cur] || 0) + 1; } }
  for (let i = 1; i < plan.length; i++) if (plan[i].inAct === 0 && plan[i].theme === plan[i - 1].theme) { console.log('repeat theme across acts', c, i); fails++; }
  for (const L of plan) {
    total++;
    const lay = generateLayout(L.seed, layoutParams(L));
    const k = lay.checks;
    const problems = [];
    if (k.reachable < 1) problems.push('unreachable ' + (1 - k.reachable).toFixed(3));
    if (!k.exitReachable) problems.push('exit unreachable');
    if (k.roomsWithoutDoor) problems.push('rooms without door ' + k.roomsWithoutDoor);
    if (k.corridorsFailed) problems.push('corridors failed ' + k.corridorsFailed);
    if (k.rooms < 4) problems.push('few rooms ' + k.rooms);
    if (lay.entrance && lay.entrance.room === lay.exit.room) problems.push('entrance == exit');
    // the critical path must be a real trek: at least a third of the level's span
    if (k.pathTiles < lay.W * 0.5) problems.push('short path ' + k.pathTiles);
    // every slot sits on a room tile and not on a door tile
    for (const r of lay.live) for (const s of r.slots) if (lay.rid[s.z * lay.W + s.x] !== r.id) problems.push('slot off room');
    if (problems.length) { fails++; console.log(`campaign ${c} level ${L.index} (${L.theme}) seed ${L.seed}:`, problems.join(', '), JSON.stringify(k)); }
  }
}
console.log(`levels ${total} · failures ${fails} · act lengths ${JSON.stringify(runs)} · ${(Date.now() - t0)}ms`);

// grammar pass over one level of each theme
const G = new Grammar();
installLevelRules(G);
const plan = planCampaign(7, 40);
for (const th of THEMES) {
  const L = plan.find((l) => l.theme === th.id) || Object.assign({}, plan[0], { theme: th.id });
  const lay = generateLayout(L.seed, layoutParams(L));
  const t = Date.now();
  const out = buildLevel(lay, L, G, { showPath: true });
  let bad = 0;
  for (const p of out.prims) for (const v of [...(p.c || p.a), ...(p.h || p.b)]) if (!isFinite(v)) bad++;
  console.log(`${th.id.padEnd(9)} rooms ${lay.checks.rooms} slots ${lay.live.reduce((a, r) => a + r.slots.length, 0)} prims ${out.prims.length} lights ${out.lights.length} non-finite ${bad} warnings ${JSON.stringify(out.warnings)} ${Date.now() - t}ms`);
}
