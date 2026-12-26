# SHAPE//CITY

A WebGPU raymarcher that renders a cyberpunk city made entirely of signed distance fields.
A CGA-style shape grammar generates the buildings, and you can edit the grammar live in the browser.

```
python3 tools/serve.py 8080     # (no-cache static server) then open http://localhost:8080 in Chrome/Edge (WebGPU)
```

No build step: plain ES modules.

## Controls

| input | action |
|---|---|
| drag | look |
| WASD / arrows, Q/E | fly, down/up (shift = fast) |
| wheel | dolly |
| `1` / `2` | select / emplace mode |
| click | select a building, or (emplace mode) drop a new lot of the chosen type |
| `G` | grab the selected lot (move it with the mouse, click to drop, Esc to cancel) |
| `R` / shift+`R` | rotate the selected lot ±15° |
| `N` | reseed the selected lot |
| `[` `]` | lower / raise the selected lot |
| `F` | focus camera on selection |
| Del | delete the selected lot |

### Brushes (painted structures)

| key | brush | what it does |
|---|---|---|
| `3` | raise | adds a floor to every column under the brush. Hold to keep growing; shift lowers |
| `4` | mass | paints columns to a target floor count; shift clears them |
| `5` | add | adds cells onto the clicked face. A drag stays on that plane, which gives you cantilevers, wings and slabs; shift erases |
| `6` | erase | carves cells away: gates, arches, overhangs |
| `7` / – / – | style / hue / detail | repaints the attributes of existing cells |
| `8` | sign | paints signage regions on walls. The grammar fits one sign (billboard, glyph, blade, neon, holo) to each region |
| `9` | roof | paints roof features (antenna, helipad, tanks, billboard, spire, garden, none) |
| `0` | bridge | click a wall that faces another building to span a skybridge, with doors carved into both |

The brush targets whatever is visible under the cursor. A 1-pixel GPU pick pass marches the same SDF
scene, and its result is reconciled with a voxel raycast of the painted cells. So you can paint onto the
roofs and walls of generated buildings too: raise on a roof stacks onto it, and raise on a wall grows a
wing out of it at that floor.
`[` `]` set the brush size, alt-click picks style/hue/detail from a cell, right-drag looks around, and
⌘Z / ⇧⌘Z undo/redo whole strokes. Editing brushes (erase, style, hue, detail, sign, roof, bridge) on a generated building convert it into painted cells that follow
its masses (setbacks and tiers) in the same stroke, then apply; one undo restores the original. Raise, mass and add
build new cells against a generated building without touching it.
"voxelize → paint" on a selected lot does the conversion explicitly. Plazas aren't convertible.

The brushes only paint *intent*: cells one bay wide (4 m) and one floor high (3.3 m), each with a style,
hue and detail level. `src/paint.js` decomposes the cells into context-aware pieces and hands each piece
to a grammar rule:

| rule | piece | context attrs |
|---|---|---|
| `PMass` | greedy-merged solid block | style, hue, detail, floor0 |
| `PFacade` | merged exterior wall rect (+z outward) | ground (street level), sign |
| `PRoof` | exposed roof rect | roof type, terrace (a wall rises beside it) |
| `PSoffit` | underside of an overhang | drop height, toGround (gets pillars) |
| `PCorner` | convex vertical corner run | outward diagonal |
| `PEdge` | parapet / style seam / eave strip | kind |
| `PBridge` | skybridge volume | span |

Each painted style has its own wall and window treatment and its own silhouette features.
**concrete** has light walls, punched windows, balconies and water tanks. **glass** has a tinted curtain
wall, fins and a glowing crown. **pods** has capsule pods with porthole windows. **shanty** has rusted
patchwork, container cladding, shacks and dishes. **industrial** has corrugated cladding, slit windows,
ducts, pipes, loading bays and smokestacks. The grammar options behind these are `windows:
'punched'|'curtain'|'slit'|'ribbon'|'porthole'` for facade/glass and `pattern:
'panels'|'corrugated'|'hazard'|'rust'` for metal.

This is why the pieces fit together. Trims appear only on exposed edges, shopfronts only at street level,
support pillars only under low overhangs, and bridge doors are carved wherever a bridge lands. Windows,
wall colors and per-cell (`eachCell`) randomness are keyed to world position and painted attributes,
not to merge results or primitive order. So adjacent blocks match, and nothing reshuffles while you paint.
Edits regenerate only the affected 8×8-cell chunks.

The side panel exposes per-lot parameters (type, seed, height, footprint, rotation, neon hue, detail,
lit-window fraction), city layout parameters, render settings, and the rule editor
(⌘/Ctrl+Enter applies). Save/Load store the lots and rules in localStorage.

### Weapons (city destruction)

| key | weapon | what it does |
|---|---|---|
| `Z` | ion cannon | hold & drag to sweep an orbital plasma beam from space straight down through skyscrapers |
| `X` | hyper-railgun | punches a hypersonic plasma bore tunnel clean through buildings with sonic shockwaves |
| `C` | micro-missiles | launches a 6-warhead arcing salvo that detonates with fireballs, smoke, and debris |
| `V` | singularity | deploys a gravity well that pulls rubble into a vortex before imploding into a massive void |
| `B` | thermite | splashes burning thermite pools that keep melting downward through floors |
| `M` | tactical nuke | drops a reentry thermonuclear warhead that vaporizes a city block, triggers domino collapses, and raises a lit volumetric mushroom cloud |

Impacts support two toggles in the Weapons panel:
- **remove blocks** (on by default): converts hit generated buildings into painted voxel blocks within a single undoable stroke and physically removes destroyed blocks. Turn it off for pure SDF boolean crater-mask mode.
- **gravity collapse** (on by default): runs 3D structural connectivity and undercut-shear checks after block removal—any orphaned or severely undercut upper skyscraper section detaches, tilts, topples under gravity with real contact torque, crashes into the streets with dust/shockwaves, and shatters into tumbling architectural slabs.

All blasts also carve real 3D blast craters into the street ground plane (with molten magma cracks deep inside the pit), spawn tumbling rubble, flames, lit volumetric smoke, and dynamic point lights, and synthesize optional Web Audio sound effects. `⌘Z` restores demolished buildings and clears their collapsed chunks.

### Living city (physics props, traffic & crowd)

| key | brush | what it does |
|---|---|---|
| `P` | people | click/drag on sidewalks or streets to spawn animated cyberpunk pedestrians who walk avenues, turn at intersections, panic and flee from blasts, and launch into the air when caught in shockwaves |
| `K` | cars | click streets to spawn driving neon cars with headlights & taillights that navigate intersections (or click rooftops for parked physics cars); blasts or street craters flip them into tumbling 3D fireballs |
| `O` | props | click/drag to drop rigid-body street props (`trash`, `bench`, `vending`, `barrel`, `crate`, `kiosk`, `biopod`, `car`, or `mix`) onto streets or rooftops; explosive barrels chain-detonate |

Use **populate streets** in the side panel to fill surrounding avenues with cars, pedestrians, and street furniture at once. All props, cars, and debris physically fall into carved street craters and react to explosions, singularities, and collapsing skyscrapers.

## SHAPE//DESCENT (`levels.html`)
A small game built on the same renderer: you start in **the hub**, a low-rise neon district from the city generator
with a descent elevator in a cleared plaza. Its terminal lists every depth you've reached. Each level's entrance
lift takes you back up to the hub, and its exit stairwell takes you one level deeper.

- **Player:** an animated SDF figure evaluated in the shader every frame (it isn't in the grid, so moving costs
  nothing), with a personal light and an x-ray outline when walls or buildings hide it.
- **Movement:** click or hold to move (A* over a 1 m walkability grid, smoothed by line of sight), use WASD
  with wall sliding, or plug in an **Xbox / Nintendo Pro controller** (twin-stick move/aim, triggers & face
  buttons for combat, D-pad for stim/camera/map, plus full menu navigation and rumble). Z/C rotate the view,
  the wheel zooms, E interacts, M cycles the minimap (**corner → enlarged translucent center overlay → off**),
  and Esc opens the menu.
- **Menus:** title (Continue / New descent / Options), pause (Resume / Return to the hub / Options / Level
  inspector / Save & quit), options (render scale, lighting, text size, cutaway walls, path markers, minimap
  mode & overlay opacity, rain, cursor style/size/color/visualization, audio SFX & ambient volume, and
  controller layout/rumble), and the descent terminal. Progress and options are saved in localStorage.
- **Audio:** procedural Web Audio SFX (`src/levels/audio.js`) with spatial stereo panning and dynamics
  compression — blade swings, gunshots, cyberdeck bolts, all 9 class skills, hits/crits, explosions, loot
  chimes scaled by rarity, downed/revive cues, UI feedback, and subtle hub rain + dark-synth ambience.

### Gameplay
An action-RPG loop: fight down through the acts, pick up gear, sell it in the hub, go deeper.

- **Classes:** a new descent starts with a choice of three archetypes (see *Classes and skill trees* below):
  the **Ronin** (street samurai, melee), the **Netrunner** (combat hacker, skills) and the **Gunslinger**
  (corporate solo, guns and grenades). The class sets the starting kit, a few base stats, the three skills on
  the skill bar and the three skill trees. Old saves load as a Ronin with all their levels' points unspent.
- **Combat:** click an enemy to walk up and attack it (hold to keep attacking, shift+click to attack in place).
  The **weapon** decides the basic attack: blades and batons swing in an arc, guns shoot from range (the hero
  stops at range with a clear line of sight), cyberdecks fire homing data bolts. Right-click, **1** and **2** are
  the class's three skills (e.g. the Gunslinger's Scattershot, Frag Grenade and Combat Roll), and **Q** uses a
  **stim** (heals half your integrity over 1.5 s). Skills cost energy, which regenerates.
- **Enemies:** each theme has its own roster built from five bodies: humanoids, hover drones, six-legged crawlers,
  brutes and gunners. They sleep in packs until they see you, then chase along a flow field toward the player,
  telegraph melee swings with a flash, and strafe while shooting. Elites (gold, named) hit harder and drop more.
  The last level of every act has a **boss** in the exit room, and the stairwell stays sealed until it dies.
- **Loot:** credits, stims and gear for **eight slots**: head, body, arms, legs, weapon, off-hand, neural implant
  and chassis implant. Gear comes in four rarities (common, tuned, prototype, relic). Every base has a look
  (it shows on the paper doll and on the character in the world), base armor / damage, and often an implicit
  stat (a Cyberdeck adds skill damage, Runner greaves add move speed). Rarer items roll more affixes from 16
  (damage, crit chance and damage, attack speed, leech, integrity, armor, regen, energy, energy regen, move
  speed, dodge, skill damage, cooldown reduction, thorns, loot find). Weapons drop as blades, batons, guns or
  cyberdecks, leaning toward your class. Shields add block chance. Vault rooms hold a cache you can crack with
  E. Hold Alt to label every drop.
- **Character panel:** **I** (or Tab) opens it on **Gear**: a paper doll with the eight slots around it, the bag
  (30 slots) and a stat summary. Click to equip, shift-click or right-click to drop, click a worn slot to take it
  off. **P** opens the **Stat sheet** and **K** the **Skill trees** (both are also tabs).
- **Hub:** walking back to the city restores you. Mags, the fixer at the market stalls, buys and sells gear and
  stims.
- **Controls:** left-click moves / attacks / picks up, WASD / arrows move, right-click or F skill 1, 1 skill 2,
  2 / Space skill 3, Q stim, E interact, I gear, P stat sheet, K skill trees, Alt shows loot labels, Z / C rotate
  the view, M minimap.
  Everything, mouse buttons included, is rebindable under Options → Controls (two bindings per action, any key or
  mouse button, e.g. left-click to attack in place and right-click to move). Bindings are saved in the browser
  (`src/levels/keys.js`).
- **Touch:** on phones and tablets (or on the first touch) the HUD switches to touch controls. The left stick
  moves, and tapping the world still moves you or attacks. Hold the big blade button to lock onto the nearest
  enemy and keep swinging. Pulse, nova, dash and stim are round buttons that aim along the stick or at the nearest
  enemy. Pinch to zoom. The top buttons open the menu and inventory and rotate the view. Tapping an item opens a
  card with Equip / Drop / Sell / Buy, and the interaction prompt is tappable.
- **Death:** you flatline, wake up in the hub and lose 10% of your credits. Level, XP, gear and credits are saved.
- **Physics props:** crates, barrels, glass and the rest are rigid bodies (below). Walk into them to shove them,
  and hit them with anything to break them. Some drop loot, some explode, and tall ones stop enemy bolts.
- **Deformable floors:** explosions, Seismic Slam and Frag Grenades blow craters into the level: scorched
  bowls with glowing cracks while they're fresh (see *Craters* below).
- **Local co-op (1–4 players):** choose 1–4 players in **New descent** or drop in/out mid-run from
  **Pause → Local co-op party** (or press Start/A on an unassigned controller to hot-join). Up to 4 Xbox /
  Nintendo Pro controllers are supported simultaneously (or KB+M for P1 plus 1–3 controllers). The shared camera
  tracks the party centroid and zooms dynamically; downed teammates can be revived by standing near them;
  enemies scale in count, HP, damage, elite rate and boss escorts, and loot drops, credits, stims and rarity
  luck scale up with class-biased drops across the whole party.

### Classes and skill trees
`src/levels/classes.js` holds the classes, their skills and the trees. Each class has three trees of six nodes
in three tiers. A tier opens once the tree has 0, 3 or 6 points in it. You get one point per level. A node grants,
per rank, flat stats, percent increases, or modifiers to one of the class's skills. **Reset all** in the trees
refunds every point for 25 ¢ per level.

| class | skills (RMB / 1 / 2) | trees |
|---|---|---|
| **Ronin** · +25 integrity, +8 armor, +0.4 regen | Rending Wave (piercing crescent), Seismic Slam (stun ring, craters the floor), Blink Step (damaging dash) | **Blade** (melee damage, crit, wider arcs, leech, wave pierce, crit damage) · **Chrome** (armor %, integrity %, thorns, regen, last stand) · **Kinetics** (move, cooldowns, slam radius and damage, dash damage, kill resets) |
| **Netrunner** · +45 energy, +4 energy/s, +15% skill damage | Short Circuit (homing bolt that chains), System Crash (big stun ring), Ghost Protocol (long untouchable dash) | **Quickhacks** (skill damage, crit, extra chains, cheaper bolts, no chain falloff) · **Daemons** (burn damage over time, stun length, crash radius and damage, contagion) · **ICE** (energy %, energy regen %, energy shield, armor, longer Ghost, crash on Ghost) |
| **Gunslinger** · +4% crit, +6% move, +3% dodge | Scattershot (pellet fan), Frag Grenade (thrown, explodes, craters), Combat Roll (resets the gun) | **Marksman** (gun damage, crit, piercing rounds, range, attack speed, crit damage) · **Demolitions** (grenade radius, damage and count, extra pellets, burn) · **Tactics** (move, dodge, armor %, stims, crit after a roll, energy on kill) |

**Stats** are a pipeline (`heroStats` in `src/levels/items.js`). Every source (base, class, level, each item's
base / implicit / affixes, each skill node) adds a flat amount or a percent increase to a stat. A stat is
`sum(flat) × (1 + sum(increases))`, capped where it has a cap (dodge 40%, block 50%, crit 75%, cooldown
reduction 40%). Every contribution is recorded with its source, and the **Stat sheet** prints all of them under
each stat with the formula. Weapon damage shows the weapon's range and every damage increase that applies to it.
The sheet ends with an **Abilities** section: the live numbers of the basic attack and each skill (energy,
cooldown after reduction, damage range as a % of weapon damage, radius, chains, stun...). Under each one it lists
the general stats that scaled it and every tree node that modified it. Combat reads the same numbers
(`abilityStats`), so the sheet is what the game uses.

**Gear on the character:** the shader's player figure (`playerParts` / `playerSurf` in `src/shader.js`) builds
itself from what's equipped. That means five helmets, five body pieces (long coat, plates, a stealth suit with
circuit lines), gauntlets, wraps and gloves, greaves, servo legs and boots, ten weapon models (katana, machete,
shock baton, thermal axe, chain-blade, pistol, SMG, rail rifle, forearm deck, data lash) and off-hands (shields,
buckler, smart-link, a capacitor pack, a bandolier, a floating holo-orb). Trims glow in the item's rarity color,
blades swing in an arc, and guns come up to aim when firing. The paper doll in the panel is an SVG version of the
same gear.

### Craters
Terrain deformation is SDF subtraction. A crater is a sphere `(center, radius)` whose center sits a little above
the floor. Every static-scene distance is clamped with `max(d, radius − |p − center|)`, which carves a bowl out of
the floor slab, or a bite out of a wall if it's close enough. Carving only removes material, so the result is
still a safe distance bound and the march, shadows, reflections and GI all see the hole with no other changes. The
Sim keeps up to 48 craters (merging repeated hits on one spot) and packs them after the dynamic lights in the actor
buffer. Each ray gathers the few craters it crosses, as it does for actors. Shading adds scorch and a rubble lip
around each hole, darkens it toward the bottom, and draws molten cracks that cool over a few seconds. Explosive
canisters, Seismic Slam and Frag Grenades make craters. The nav grid and physics still treat the floor as flat,
so you walk across a crater as if it were level.

### Physics props
The level grammar places dynamic objects with the `body(kind, opts)` terminal instead of static geometry. The
scope's box becomes the body (center, half extents, yaw). The `Barrels`, `Crates` and `Drums` slot props are now
all bodies, so their tiles stay walkable once you clear them. A themed `Clutter_<theme>` rule also puts breakables
along room walls, never next to a door, a prop slot or the lifts:

| theme | clutter |
|---|---|
| Drowned Undercity | rusted barrels, leaking toxic drums, a few explosive canisters, crates |
| Lantern Bazaar | crates, hand carts, glazed urns, paper lanterns |
| Data Crypt | terminals, glass vitrines with something glowing inside, metal crates |
| Chrome Foundry | explosive canisters, drums, metal crates |
| Arcology Atrium | glass vitrines, freestanding glass panes, porcelain urns |
| Chapel of the Signal | urns, brass candelabras, old crates |

`src/levels/physics.js` simulates them. Each body is an oriented box with a quaternion and angular velocity. It has
corner contact points, or two rings of them for round things so barrels roll. Floor contacts are solved with
sequential impulses and friction. Walls come from the nav grid, overlapping bodies are pushed apart along their
AABBs so crates stack, and resting bodies go to sleep. The player and enemies shove bodies by mass ratio. A body
pinned against a wall pushes back. Blade swings, pulses, novas, dashes, enemy bolts, explosions and hard landings
all deal damage and apply impulses. Each kind breaks its own way:

- **wood** (crates, carts) splinters into planks and dust and may spill credits or gear; it burns
- **metal** (crates, barrels) bursts into chunks, sparks and smoke
- **glass** (panes, vitrines) shatters into shards; vitrines usually hold an item
- **ceramic** (urns) bursts into pieces and dust, sometimes with credits inside
- **toxic drums** leak a glowing gas cloud that hurts anything inside it
- **explosive canisters** blink, hiss and blow up: a fireball, shock ring, hot debris, a smoke column, fires, camera
  shake, radial damage and knockback to enemies, the player and other props. Canisters set each other off, so a
  stack of them chains.
- **terminals** short out: arcs zap anyone close for a few seconds, the screen dies, and smoke rises
- **lanterns and candelabras** start fires that burn whoever stands in them and spread to anything flammable

Everything renders through the actor buffer. Props are actor type 8: an analytic SDF per shape (crate, barrel,
canister, pane, terminal, urn, lantern, cart, vitrine, candelabra, debris, shard) with a per-material surface,
scorch marks and a hit flash. Effects add flame tongues (9), fireballs (11), and ballistic spark (12) and debris
(13) bursts. A burst is one actor whose particles are evaluated in closed form from a seed and their age. Smoke and
gas (10) are soft density spheres, composited analytically along the primary ray and lit by the dynamic lights.
Fires, fuses, explosions, lanterns, terminals and toxic drums all add dynamic lights. The renderer's actor records
are 6 vec4 (up to 160 actors), with 48 dynamic lights packed three per slot after them.

Enemies, projectiles, effects, props and loot are **actors**: up to 160 records in a storage buffer that the shader
draws as analytic SDFs (`actorShape` in `src/shader.js`). They aren't in the grid. Each ray first collects the few
actors whose bounding spheres it crosses (at most 16), and only those are evaluated while it marches, so a crowded fight
costs about the same as an empty room. The simulation is in `src/levels/combat.js`, items and stats in
`src/levels/items.js`, classes and skill trees in `src/levels/classes.js`, and the HUD, character panel (paper doll,
stat sheet, trees), class select and vendor in `src/levels/hud.js`.

### Levels
The levels form a campaign of generated top-down dungeon levels. Each act keeps one theme for 4–6 levels
(5 on average), then the last level's exit descends into the next theme. Themes don't repeat until all six have
been used: The Drowned Undercity, Lantern Bazaar, The Data Crypt, Chrome Foundry, Arcology Atrium, Chapel of the Signal.
Deeper levels are larger, with more rooms and more loops.

Two stages:
1. **Layout** (`src/levels/layout.js`) is the logic. It places rooms (rect, octagon, L, cross), connects them with a
   minimum spanning tree plus a few loops between rooms that are far apart in the graph, and routes corridors with
   A* so they don't brush past unrelated rooms. It prunes corridor stubs and puts the entrance and exit at the two
   ends of the level's longest path. Dead ends off the critical path become vaults. Prop slots are only accepted if
   the room stays fully connected and no door or the entrance/exit is blocked, and a final flood fill checks that
   every walkable tile is reachable.
2. **Grammar** (`src/levels/rules.js`) is the look. `Floor`, `Wall` (cut low when it faces the camera), `Pillar`,
   `Door`, `Room`, the `Entrance` lift, and the `Exit` stairwell (carved into the floor). `WallDeco_<theme>` and
   prop rules (`ServerRack`, `Stall`, `Furnace`, `Pew`, `Cache`...) only draw inside the slot tile they're given.
   Themes live in `src/levels/themes.js`.

`node --experimental-modules tools/test-levels.js [levels] [campaigns]`
generates campaigns headlessly and checks every guarantee.

## Architecture

| file | role |
|---|---|
| `src/grammar.js` | Shape grammar engine: oriented scopes, transforms, split/repeat/comp, terminals → primitive list |
| `src/rules.js` | The cyberpunk rule set (a function body, loaded as text so it can be edited live) |
| `src/city.js` | Block/lot layout, per-lot and per-chunk caches, cross-street cables between rule-placed anchors |
| `src/paint.js` | Painted voxel layer (undo/redo, chunk versions, DDA raycast) and its decomposition into grammar pieces |
| `src/brush.js` | Brush tools: dab planning, application, cursor preview |
| `src/accel.js` | Uniform XZ grid split into 8 m height bands: per-band primitive lists, per-column light lists, fine and 8×8 macro max-height fields, GPU packing |
| `src/shader.js` | WGSL: SDF primitives with CSG, grid-traversing sphere tracer, materials, lighting, reflections, glow |
| `src/renderer.js` | WebGPU device, pipelines, render targets and the per-frame pass sequence |
| `src/post.js` | WGSL for the passes after the raymarch: temporal accumulation, denoise/composite, bloom, final upscale + tonemap |
| `src/main.js` | Camera, picking, tools, UI |

### Rendering
- Primitives: box (rounded), Y/X/Z cylinders, sphere, gable prism, capsule segment. Ops: union, subtract (`carve`), smooth union.
- The grid is XZ columns split into 8 m height bands. Each march step evaluates only the primitives registered
  in the current band, and the step is clamped to the band's exit. Empty bands (open air under a skybridge, the
  gap above a podium) are skipped without evaluating anything. A bounding-sphere test skips primitives that
  can't change the result.
- Height-field skipping: when the ray is above a cell's (or 8×8 macro cell's) tallest primitive, it jumps
  straight to the cell exit, or to the point where it sinks to that height.
- Materials are procedural: windowed facades (lit and flickering windows, blinds), glass curtain walls, neon,
  animated billboard screens, glyph signs, holograms, wet asphalt with lane markings and puddles.
- Shading is PBR (metal/roughness, GGX specular, split-sum environment BRDF). Wetness smooths surfaces
  toward a mirror and lifts their reflectance.
- Lighting: per-cell point lights emitted by the grammar (signs, lamps, shops), a moon, and per-frame
  **dynamic lights** (attacks, effects, loot). The light contributing most at each pixel casts a **shadow
  ray**; the others light it unshadowed. Shiny surfaces trace a **reflection** ray along the mirror direction,
  and the composite blurs it over a footprint that grows with roughness. Both are deterministic, so direct
  light and reflections are stable from the first frame: no grain, nothing to settle when the camera stops.
  **One-bounce diffuse GI** is traced at quarter resolution (normals rebuilt from the depth buffer), so neon
  and lit windows spill colored light onto nearby walls and floors.
- The GI bounce is the only Monte Carlo part. The renderer splits the image into a small G-buffer (direct
  light, diffuse irradiance, specular, albedo), reprojects last frame's lighting through the depth buffer
  (rejecting disocclusions) and accumulates the diffuse light over up to 64 frames, then runs an edge-aware
  spatial filter. Moving things (player, enemies, props, effects) keep no history and don't emit into the
  bounce. Albedo is multiplied back in afterward, so textures stay sharp. Nothing non-finite is ever let
  into the history.
- HDR post: a 6-level bloom chain (13-tap downsample with a Karis-weighted first level, tent upsample), then a
  Catmull-Rom upscale from the render resolution to the full-resolution canvas, exposure, ACES and grain.
  The old ray-accumulated "neon glow" survives only as a faint airborne haze.
- Lighting quality (View → lighting, or Options in DESCENT): *classic* (no shadows, reflection rays or GI), *shadows*
  (shadows + reflections), *full GI*.
- Debug views (View → debug): step heatmap, per-band primitive load, and primitive evaluations per pixel.

### Grammar cheat sheet
```js
G.rule('Mass', s => {
  if (s.h > 34 && s.chance(0.75)) {
    const h1 = s.h * s.rand(0.4, 0.65);
    s.extrude(h1).to('Section');                                  // lower block
    s.translate(0, h1, 0).extrude(s.h - h1).shrink(2, 2).to('Mass'); // recursive setback
  } else { s.to('Section'); s.top().to('Crown'); }
});
G.rule('Section', s => {
  s.box('facade', { color: s.attr.wall, win: 1.8 });
  s.repeat('y', 13.2, 'Band');
  s.comp({ sides: 'Facade' });     // face scopes: x along wall, +z outward
});
```
Transforms return new shapes: `translate resize at extrude deep grow shrink centered rotate top with`.
Invocations: `to pick split(axis,[S.abs|S.rel|S.rep]) repeat comp`.
Terminals: `box cyl sphere prism seg carve neon light anchor body` (`body` = a physics prop, levels only).
Randomness (`rand randi chance choose`) is deterministic per lot seed and per derivation path.

## Tools
- `node --experimental-modules tools/test-grammar.js` runs the grammar, layout, and grid builder headlessly and prints stats.
- `node --experimental-modules tools/test-paint.js` paints a test composition headlessly and checks decomposition, raycast, undo and serialization.
- `tools/cdp.py URL out.png [wait] [js...]` drives headless Chrome over the DevTools protocol: console output,
  JS eval, screenshot. It needs `websocket-client`.
