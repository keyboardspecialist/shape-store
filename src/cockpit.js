// Full-resolution 3D WebGPU Cyberpunk Cockpit Renderer for SHAPE//CITY Cruise Mode.
// Renders two richly modeled, interactive 3D vehicle interiors in vehicle-local space
// composited directly over the raymarched city at native display resolution:
//   mode 1: Street Coupe ("QUADRA // MK-IV") — low-slung angular hood, beveled A/B pillars,
//           rotating cyber-steering wheel, recessed holographic dash cluster (speed, RPM,
//           live blinking turn signals, audio EQ), angled center console, passenger seat,
//           side door cards with neon LED strips, rearview mirror, & rain-streaked windshield.
//   mode 2: Flying Spinner ("TYRELL // AV-9") — panoramic faceted glass canopy with downward
//           chin viewports, tilting dual-grip flight yoke, overhead switch panel, suspended
//           holographic HUD (altitude ladder, airspeed, artificial horizon), twin thrust
//           quadrants, and high-speed canopy rain streaks.

// Vertex layout: 12 floats (48 bytes) per vertex
//   pos(3), norm(3), uv(2), color(3), matId(1)
// matId encoding:
//   0 = matte carbon / leather / trim
//   1 = brushed dark titanium / metallic hood & frame
//   2 = solid neon emissive strip / LED accent
//   3 = main holographic gauge cluster (procedural animated speed / RPM / turn / horizon!)
//   4 = center console touchscreen (procedural radar / synthwave EQ / telemetry!)
//   5 = translucent windshield / canopy glass (drawn in alpha-blended pass with animated rain!)
//   6 = steering wheel / flight yoke (rotated dynamically in vertex shader by steer & pitch!)
//   7 = steering wheel / yoke neon accent (rotated dynamically + emissive!)
//   8 = overhead spinner HUD glass (translucent holographic pitch/altitude reticle!)

const VERT_FLOATS = 12;

function createMeshBuilder() {
  const verts = [];

  function pushTri(a, b, c, n, uvA, uvB, uvC, col, mat) {
    verts.push(
      a[0], a[1], a[2], n[0], n[1], n[2], uvA[0], uvA[1], col[0], col[1], col[2], mat,
      b[0], b[1], b[2], n[0], n[1], n[2], uvB[0], uvB[1], col[0], col[1], col[2], mat,
      c[0], c[1], c[2], n[0], n[1], n[2], uvC[0], uvC[1], col[0], col[1], col[2], mat,
    );
  }

  function quad(p0, p1, p2, p3, col, mat = 0) {
    const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
    const vx = p3[0] - p0[0], vy = p3[1] - p0[1], vz = p3[2] - p0[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    const n = [nx, ny, nz];
    pushTri(p0, p1, p2, n, [0, 0], [1, 0], [1, 1], col, mat);
    pushTri(p0, p2, p3, n, [0, 0], [1, 1], [0, 1], col, mat);
  }

  // Oriented box at center c, half-extents h, Euler rotation [rx, ry, rz]
  function box(c, h, col, mat = 0, rot = [0, 0, 0]) {
    const [cx, cy, cz] = c;
    const [hx, hy, hz] = h;
    const [rx, ry, rz] = rot;
    const sx = Math.sin(rx), cxr = Math.cos(rx);
    const sy = Math.sin(ry), cyr = Math.cos(ry);
    const sz = Math.sin(rz), czr = Math.cos(rz);
    const xf = (x, y, z) => {
      // Rz -> Rx -> Ry
      let x1 = x * czr - y * sz, y1 = x * sz + y * czr, z1 = z;
      let y2 = y1 * cxr - z1 * sx, z2 = y1 * sx + z1 * cxr, x2 = x1;
      let x3 = x2 * cyr + z2 * sy, z3 = -x2 * sy + z2 * cyr, y3 = y2;
      return [cx + x3, cy + y3, cz + z3];
    };
    const p = [
      xf(-hx, -hy, -hz), xf( hx, -hy, -hz), xf( hx,  hy, -hz), xf(-hx,  hy, -hz),
      xf(-hx, -hy,  hz), xf( hx, -hy,  hz), xf( hx,  hy,  hz), xf(-hx,  hy,  hz),
    ];
    // 6 outward faces
    quad(p[0], p[3], p[2], p[1], col, mat); // -Z (facing driver)
    quad(p[4], p[5], p[6], p[7], col, mat); // +Z (front)
    quad(p[0], p[4], p[7], p[3], col, mat); // -X (left)
    quad(p[1], p[2], p[6], p[5], col, mat); // +X (right)
    quad(p[3], p[7], p[6], p[2], col, mat); // +Y (top)
    quad(p[0], p[1], p[5], p[4], col, mat); // -Y (bottom)
  }

  // Thick structural strut/pillar between points a and b with half-thickness (rx, ry)
  function strut(a, b, r0, r1, col, mat = 0) {
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
    const len = Math.hypot(dx, dy, dz) || 1;
    const fx = dx / len, fy = dy / len, fz = dz / len;
    // Pick stable perpendicular basis
    const up = Math.abs(fy) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    let ux = fy * up[2] - fz * up[1];
    let uy = fz * up[0] - fx * up[2];
    let uz = fx * up[1] - fy * up[0];
    const ul = Math.hypot(ux, uy, uz) || 1;
    ux /= ul; uy /= ul; uz /= ul;
    const vx = fy * uz - fz * uy;
    const vy = fz * ux - fx * uz;
    const vz = fx * uy - fy * ux;
    const ring = (o, rx, ry) => [
      [o[0] - ux * rx - vx * ry, o[1] - uy * rx - vy * ry, o[2] - uz * rx - vz * ry],
      [o[0] + ux * rx - vx * ry, o[1] + uy * rx - vy * ry, o[2] + uz * rx - vz * ry],
      [o[0] + ux * rx + vx * ry, o[1] + uy * rx + vy * ry, o[2] + uz * rx + vz * ry],
      [o[0] - ux * rx + vx * ry, o[1] - uy * rx + vy * ry, o[2] - uz * rx + vz * ry],
    ];
    const A = ring(a, r0, r1);
    const B = ring(b, r0, r1);
    for (let i = 0; i < 4; i++) {
      const ni = (i + 1) & 3;
      quad(A[i], A[ni], B[ni], B[i], col, mat);
    }
    quad(A[3], A[2], A[1], A[0], col, mat);
    quad(B[0], B[1], B[2], B[3], col, mat);
  }

  return {
    quad, box, strut,
    finish: () => new Float32Array(verts),
  };
}

// Colors
const C_CARBON = [0.055, 0.065, 0.085];
const C_DARK   = [0.032, 0.038, 0.052];
const C_METAL  = [0.11, 0.13, 0.165];
const C_HOOD   = [0.065, 0.075, 0.11];
const C_LEATH  = [0.08, 0.055, 0.075];
const C_CYAN   = [0.04, 0.88, 0.98];
const C_HOT    = [1.0, 0.16, 0.44];
const C_AMBER  = [1.0, 0.64, 0.10];
const C_GLASS  = [0.08, 0.22, 0.30];

// ------------------------------------------------------------------ Model 1: Cyberpunk Street Coupe Interior
function buildCarCockpit() {
  const op = createMeshBuilder();
  const gl = createMeshBuilder();

  // ---- Angular armored coupe hood visible outside front windshield (z = +1.18 .. +2.55)
  op.box([0.32, -0.36, 1.85], [0.88, 0.06, 0.72], C_HOOD, 1, [0.06, 0, 0]);
  // Raised power bulge & dual intake vents on hood
  op.box([0.32, -0.29, 1.72], [0.34, 0.045, 0.48], C_METAL, 1, [0.08, 0, 0]);
  op.box([-0.04, -0.30, 1.75], [0.06, 0.02, 0.36], C_DARK, 0, [0.08, 0, 0]);
  op.box([ 0.68, -0.30, 1.75], [0.06, 0.02, 0.36], C_DARK, 0, [0.08, 0, 0]);
  // Fender creases + subtle glowing cyan hood edge markers
  op.box([-0.46, -0.30, 1.78], [0.12, 0.05, 0.66], C_HOOD, 1, [0.05, 0, -0.14]);
  op.box([ 1.10, -0.30, 1.78], [0.12, 0.05, 0.66], C_HOOD, 1, [0.05, 0,  0.14]);
  op.box([-0.50, -0.25, 2.38], [0.06, 0.012, 0.08], C_CYAN, 2, [0, 0, 0]);
  op.box([ 1.14, -0.25, 2.38], [0.06, 0.012, 0.08], C_CYAN, 2, [0, 0, 0]);

  // ---- Main Sculpted Dashboard (spans driver x=-0.62 to passenger x=+1.26)
  // Front face sits at z ~ 0.84 so recessed gauges & angled center touchscreen sit cleanly in front!
  op.box([0.32, -0.35, 1.02], [0.96, 0.14, 0.18], C_CARBON, 0, [0.06, 0, 0]);
  // Upper anti-glare dash shelf
  op.box([0.32, -0.21, 1.08], [0.95, 0.030, 0.22], C_DARK, 0, [0.05, 0, 0]);
  // Sculpted passenger dash tray + air vent louvers
  op.box([0.86, -0.28, 0.84], [0.24, 0.045, 0.018], C_METAL, 1);
  op.box([0.86, -0.28, 0.826], [0.20, 0.006, 0.006], C_CYAN, 2);
  op.box([-0.44, -0.28, 0.84], [0.11, 0.045, 0.018], C_METAL, 1);
  op.box([-0.44, -0.28, 0.826], [0.08, 0.006, 0.006], C_CYAN, 2);
  // Glowing cyan LED horizon trim strip running across the entire dashboard!
  op.box([0.32, -0.232, 0.835], [0.92, 0.007, 0.010], C_CYAN, 2);
  // Secondary hot-pink lower ambient strip under dash
  op.box([0.32, -0.45, 0.78], [0.88, 0.007, 0.012], C_HOT, 2);

  // ---- Recessed Driver Instrument Binnacle Hood (centered at x = 0.0)
  op.box([0.0, -0.145, 0.82], [0.28, 0.018, 0.13], C_METAL, 1, [0.06, 0, 0]);
  op.box([-0.27, -0.22, 0.81], [0.018, 0.075, 0.11], C_METAL, 1, [0, 0, 0.16]);
  op.box([ 0.27, -0.22, 0.81], [0.018, 0.075, 0.11], C_METAL, 1, [0, 0, -0.16]);
  // Main Holographic Gauge Screen (matId = 3: clearly in front of dash at z = 0.78..0.81!)
  op.quad(
    [-0.24, -0.285, 0.79],
    [ 0.24, -0.285, 0.79],
    [ 0.24, -0.160, 0.82],
    [-0.24, -0.160, 0.82],
    C_CYAN, 3,
  );

  // ---- Center Console & Angled Cyber Touchscreen (x = +0.28 .. +0.62)
  op.box([0.44, -0.48, 0.56], [0.16, 0.15, 0.36], C_CARBON, 0, [0.14, 0, 0]);
  // Bezel housing cleanly BEHIND center touchscreen (never occludes radar upper half!)
  op.box([0.43, -0.285, 0.785], [0.155, 0.098, 0.018], C_METAL, 1, [-0.12, -0.22, 0]);
  // Angled telemetry / city-radar / EQ touchscreen facing cleanly toward driver (matId = 4, z = 0.69..0.74!)
  op.quad(
    [0.28, -0.365, 0.69],
    [0.54, -0.365, 0.745],
    [0.54, -0.205, 0.765],
    [0.28, -0.205, 0.71],
    C_HOT, 4,
  );
  // Center console glowing edge rails + cyber shifter stalk & illuminated gate
  op.box([0.29, -0.41, 0.48], [0.008, 0.008, 0.32], C_HOT, 2, [0.14, 0, 0]);
  op.box([0.59, -0.41, 0.48], [0.008, 0.008, 0.32], C_HOT, 2, [0.14, 0, 0]);
  op.box([0.42, -0.39, 0.50], [0.065, 0.010, 0.09], C_METAL, 1, [0.14, 0, 0]);
  op.box([0.42, -0.378, 0.50], [0.008, 0.004, 0.065], C_CYAN, 2, [0.14, 0, 0]);
  op.strut([0.42, -0.38, 0.52], [0.42, -0.27, 0.48], 0.013, 0.013, C_METAL, 1);
  op.box([0.42, -0.26, 0.47], [0.038, 0.022, 0.026], C_DARK, 0);
  op.box([0.42, -0.254, 0.448], [0.024, 0.007, 0.006], C_CYAN, 2);
  // Row of glowing cockpit toggle buttons under center screen (clearly in front!)
  for (let i = 0; i < 5; i++) {
    const bx = 0.30 + i * 0.052;
    op.box([bx, -0.39, 0.66 + i * 0.010], [0.014, 0.009, 0.010], i % 2 === 0 ? C_CYAN : C_AMBER, 2);
  }

  // ---- Rotating Cyberpunk Octagonal Steering Wheel (pivot at [0, -0.26, 0.52], matId 6 & 7!)
  // Positioned slightly lower so the full glowing holographic gauge cluster shines right through the top opening!
  const wPivot = [0.0, -0.265, 0.52];
  const wR = 0.16;
  // Steering column stalk (non-rotating)
  op.strut([0.0, -0.27, 0.80], [0.0, -0.24, 0.55], 0.032, 0.032, C_DARK, 0);
  // 8-segment flat-bottom futuristic wheel rim (matId = 6 -> rotated around pivot in VS!)
  const segs = 12;
  const wheelPt = (i) => {
    const a = (i / segs) * Math.PI * 2;
    let x = Math.cos(a) * wR;
    let y = Math.sin(a) * wR;
    // Flat bottom & slightly squared racing top
    if (y < -wR * 0.76) y = -wR * 0.76;
    if (y >  wR * 0.86) y =  wR * 0.86;
    // Slight tilt back toward driver
    const z = wPivot[2] + y * 0.22;
    return [wPivot[0] + x, wPivot[1] + y, z];
  };
  for (let i = 0; i < segs; i++) {
    const pA = wheelPt(i), pB = wheelPt((i + 1) % segs);
    const isGrip = (i === 0 || i === 5 || i === 6 || i === 11);
    op.strut(pA, pB, isGrip ? 0.019 : 0.015, isGrip ? 0.019 : 0.015, isGrip ? C_LEATH : C_METAL, 6);
  }
  // Top center glowing alignment marker + neon thumb accents (matId = 7: rotating emissive!)
  op.box([0.0, wPivot[1] + wR * 0.86, wPivot[2] + wR * 0.19], [0.022, 0.008, 0.018], C_HOT, 7);
  op.box([-0.145, wPivot[1] + 0.02, wPivot[2]], [0.008, 0.024, 0.014], C_CYAN, 7);
  op.box([ 0.145, wPivot[1] + 0.02, wPivot[2]], [0.008, 0.024, 0.014], C_CYAN, 7);
  // 3 Sculpted spokes + central hub pad
  op.strut(wPivot, [-0.15, wPivot[1] - 0.01, wPivot[2]], 0.016, 0.012, C_METAL, 6);
  op.strut(wPivot, [ 0.15, wPivot[1] - 0.01, wPivot[2]], 0.016, 0.012, C_METAL, 6);
  op.strut(wPivot, [ 0.0,  wPivot[1] - 0.125, wPivot[2] - 0.02], 0.020, 0.012, C_METAL, 6);
  op.box(wPivot, [0.058, 0.044, 0.024], C_CARBON, 6, [0.22, 0, 0]);
  op.box([0.0, wPivot[1], wPivot[2] - 0.025], [0.036, 0.008, 0.004], C_CYAN, 7, [0.22, 0, 0]);

  // ---- A-Pillars, Roof Header, Side Rails, B-Pillars & Door Cards (full 360° free-look!)
  // Left & right A-pillars sloping back from dash corners to roof header
  op.strut([-0.64, -0.22, 1.06], [-0.56, 0.42, 0.42], 0.042, 0.045, C_CARBON, 0);
  op.strut([ 1.28, -0.22, 1.06], [ 1.20, 0.42, 0.42], 0.042, 0.045, C_CARBON, 0);
  // Thin inner cyan strip along A-pillars
  op.strut([-0.60, -0.18, 1.03], [-0.53, 0.39, 0.44], 0.004, 0.004, C_CYAN, 2);
  op.strut([ 1.24, -0.18, 1.03], [ 1.17, 0.39, 0.44], 0.004, 0.004, C_CYAN, 2);

  // Roof header visor + roof canopy + B-pillars
  op.box([0.32, 0.44, 0.36], [0.92, 0.042, 0.14], C_DARK, 0, [-0.15, 0, 0]);
  op.box([0.32, 0.48, -0.28], [0.94, 0.035, 0.62], C_DARK, 0);
  // Side roof rails
  op.strut([-0.56, 0.42, 0.42], [-0.58, 0.44, -0.78], 0.036, 0.036, C_CARBON, 0);
  op.strut([ 1.20, 0.42, 0.42], [ 1.22, 0.44, -0.78], 0.036, 0.036, C_CARBON, 0);
  // B-pillars behind shoulders
  op.strut([-0.62, -0.35, -0.42], [-0.58, 0.44, -0.38], 0.055, 0.06, C_CARBON, 0);
  op.strut([ 1.26, -0.35, -0.42], [ 1.22, 0.44, -0.38], 0.055, 0.06, C_CARBON, 0);

  // Overhead Rearview Mirror + glowing status dot
  op.strut([0.32, 0.41, 0.44], [0.32, 0.31, 0.56], 0.010, 0.010, C_METAL, 1);
  op.box([0.32, 0.29, 0.57], [0.13, 0.034, 0.016], C_DARK, 1);
  op.box([0.32, 0.29, 0.553], [0.118, 0.024, 0.004], [0.16, 0.24, 0.36], 1);
  op.box([0.41, 0.265, 0.554], [0.008, 0.005, 0.004], C_HOT, 2);

  // Left (Driver) & Right (Passenger) Side Door Sills + Door Panels + Neon Ambient Strips
  op.box([-0.64, -0.32, 0.22], [0.055, 0.20, 0.88], C_CARBON, 0);
  op.box([-0.60, -0.14, 0.22], [0.032, 0.025, 0.88], C_METAL, 1);
  op.box([-0.585, -0.22, 0.20], [0.006, 0.008, 0.72], C_CYAN, 2);
  op.box([-0.57, -0.36, 0.16], [0.035, 0.028, 0.32], C_LEATH, 0); // armrest

  op.box([1.28, -0.32, 0.22], [0.055, 0.20, 0.88], C_CARBON, 0);
  op.box([1.24, -0.14, 0.22], [0.032, 0.025, 0.88], C_METAL, 1);
  op.box([1.225, -0.22, 0.20], [0.006, 0.008, 0.72], C_CYAN, 2);

  // Sculpted Passenger Bucket Seat (visible when you free-look right!)
  op.box([0.82, -0.52, 0.10], [0.24, 0.08, 0.28], C_LEATH, 0);
  op.box([0.82, -0.18, -0.16], [0.23, 0.30, 0.07], C_LEATH, 0, [-0.18, 0, 0]);
  op.box([0.62, -0.20, -0.10], [0.05, 0.26, 0.08], C_CARBON, 0, [-0.18, 0.25, 0]);
  op.box([1.02, -0.20, -0.10], [0.05, 0.26, 0.08], C_CARBON, 0, [-0.18, -0.25, 0]);
  op.box([0.82, 0.14, -0.23], [0.14, 0.10, 0.05], C_CARBON, 0, [-0.1, 0, 0]);
  op.box([0.82, 0.03, -0.19], [0.12, 0.010, 0.012], C_HOT, 2);

  // Floor pan + front firewall bulkhead (seals footwell cleanly beneath dash)
  op.box([0.32, -0.68, 0.30], [0.96, 0.04, 1.0], C_DARK, 0);
  op.box([0.32, -0.52, 0.96], [0.98, 0.24, 0.04], C_DARK, 0);

  // ---- Translucent Rain-Streaked Windshield & Side Glass (glass buffer, matId = 5)
  gl.quad(
    [-0.63, -0.20, 1.06],
    [ 1.27, -0.20, 1.06],
    [ 1.20,  0.42, 0.43],
    [-0.56,  0.42, 0.43],
    C_GLASS, 5,
  );
  // Left & right side window panes (light tint + rain droplets)
  gl.quad(
    [-0.62, -0.14, 1.00],
    [-0.56,  0.41, 0.42],
    [-0.58,  0.43, -0.40],
    [-0.62, -0.14, -0.42],
    C_GLASS, 5,
  );
  gl.quad(
    [1.26, -0.14, -0.42],
    [1.22,  0.43, -0.40],
    [1.20,  0.41, 0.42],
    [1.26, -0.14, 1.00],
    C_GLASS, 5,
  );

  return { opaque: op.finish(), glass: gl.finish(), pivot: wPivot };
}

// ------------------------------------------------------------------ Model 2: Cyberpunk Flying Spinner Interior
function buildFlyerCockpit() {
  const op = createMeshBuilder();
  const gl = createMeshBuilder();

  // ---- Wide low-profile avionics nose dash (leaves lower chin windows open so you see the city BELOW!)
  // Dash body front face sits at z ~ 0.84 so all 3 glowing OLED avionics screens sit cleanly in front!
  op.box([0.0, -0.34, 1.00], [0.60, 0.11, 0.16], C_CARBON, 0, [0.10, 0, 0]);
  op.box([0.0, -0.23, 1.02], [0.58, 0.024, 0.18], C_METAL, 1, [0.06, 0, 0]);
  // Cyan & amber avionics edge glow strips
  op.box([0.0, -0.242, 0.835], [0.56, 0.007, 0.010], C_CYAN, 2);
  op.box([-0.40, -0.355, 0.81], [0.10, 0.007, 0.010], C_AMBER, 2);
  op.box([ 0.40, -0.355, 0.81], [0.10, 0.007, 0.010], C_AMBER, 2);

  // ---- Main Central Flight Avionics Screen (matId = 3: airspeed / altitude / horizon, cleanly at z = 0.78..0.82!)
  op.quad(
    [-0.25, -0.355, 0.78],
    [ 0.25, -0.355, 0.78],
    [ 0.25, -0.245, 0.82],
    [-0.25, -0.245, 0.82],
    C_CYAN, 3,
  );
  // Left & Right Secondary Wing Avionics Screens (matId = 4: radar / thruster EQ, angled toward pilot!)
  op.quad(
    [-0.57, -0.355, 0.73],
    [-0.28, -0.355, 0.78],
    [-0.28, -0.248, 0.82],
    [-0.57, -0.248, 0.77],
    C_AMBER, 4,
  );
  op.quad(
    [0.28, -0.355, 0.78],
    [0.57, -0.355, 0.73],
    [0.57, -0.248, 0.77],
    [0.28, -0.248, 0.82],
    C_HOT, 4,
  );

  // ---- Dual-Grip Cyber Flight Yoke (pivot at [0, -0.31, 0.54], tilts live with bank & pitch!)
  const yPivot = [0.0, -0.315, 0.54];
  op.strut([0.0, -0.36, 0.84], [0.0, -0.29, 0.56], 0.032, 0.032, C_DARK, 0);
  // Crossbar + ergonomic wing grips (matId = 6 & 7)
  op.box(yPivot, [0.19, 0.024, 0.024], C_METAL, 6);
  op.box([0.0, yPivot[1], yPivot[2] - 0.025], [0.055, 0.012, 0.005], C_CYAN, 7);
  op.strut([-0.18, yPivot[1] - 0.06, yPivot[2]], [-0.21, yPivot[1] + 0.09, yPivot[2] + 0.02], 0.022, 0.020, C_LEATH, 6);
  op.strut([ 0.18, yPivot[1] - 0.06, yPivot[2]], [ 0.21, yPivot[1] + 0.09, yPivot[2] + 0.02], 0.022, 0.020, C_LEATH, 6);
  // Illuminated thumb trigger caps on flight grips
  op.box([-0.205, yPivot[1] + 0.08, yPivot[2] - 0.005], [0.014, 0.014, 0.014], C_HOT, 7);
  op.box([ 0.205, yPivot[1] + 0.08, yPivot[2] - 0.005], [0.014, 0.014, 0.014], C_CYAN, 7);

  // ---- Twin Side Thruster Quadrants & Armrests (left & right of pilot)
  op.box([-0.58, -0.38, 0.34], [0.10, 0.12, 0.52], C_CARBON, 0);
  op.box([ 0.58, -0.38, 0.34], [0.10, 0.12, 0.52], C_CARBON, 0);
  op.box([-0.54, -0.26, 0.44], [0.055, 0.024, 0.045], C_METAL, 1); // throttle handle
  op.box([-0.54, -0.245, 0.41], [0.042, 0.006, 0.006], C_AMBER, 2);
  op.box([-0.50, -0.32, 0.36], [0.006, 0.008, 0.46], C_CYAN, 2);
  op.box([ 0.50, -0.32, 0.36], [0.006, 0.008, 0.46], C_CYAN, 2);

  // ---- Faceted Panoramic Canopy Struts + Overhead Avionics Switch Console (wide open sky view!)
  // Forward angled canopy spars
  op.strut([-0.68, -0.28, 1.05], [-0.52, 0.44, 0.44], 0.030, 0.032, C_METAL, 1);
  op.strut([ 0.68, -0.28, 1.05], [ 0.52, 0.44, 0.44], 0.030, 0.032, C_METAL, 1);
  // Lower chin window frame (lets you look DOWN through glass at the street canyons 80m below!)
  op.strut([-0.68, -0.28, 1.05], [-0.66, -0.52, 0.80], 0.028, 0.028, C_METAL, 1);
  op.strut([ 0.68, -0.28, 1.05], [ 0.66, -0.52, 0.80], 0.028, 0.028, C_METAL, 1);
  op.strut([-0.66, -0.52, 0.80], [ 0.66, -0.52, 0.80], 0.024, 0.024, C_CARBON, 0);
  // Side gullwing door spars + rear hoop
  op.strut([-0.52, 0.44, 0.44], [-0.64, 0.44, -0.60], 0.030, 0.030, C_METAL, 1);
  op.strut([ 0.52, 0.44, 0.44], [ 0.64, 0.44, -0.60], 0.030, 0.030, C_METAL, 1);
  op.strut([-0.68, -0.28, 1.05], [-0.74, -0.24, -0.46], 0.026, 0.026, C_CARBON, 0);
  op.strut([ 0.68, -0.28, 1.05], [ 0.74, -0.24, -0.46], 0.026, 0.026, C_CARBON, 0);
  op.strut([-0.74, -0.24, -0.46], [-0.64, 0.44, -0.60], 0.042, 0.042, C_CARBON, 0);
  op.strut([ 0.74, -0.24, -0.46], [ 0.64, 0.44, -0.60], 0.042, 0.042, C_CARBON, 0);

  // Overhead central avionics console spine with glowing LED switch bank!
  op.box([0.0, 0.46, 0.34], [0.54, 0.034, 0.14], C_DARK, 0, [-0.14, 0, 0]);
  op.box([0.0, 0.48, -0.10], [0.16, 0.038, 0.48], C_CARBON, 0);
  for (let i = 0; i < 6; i++) {
    const sx = -0.22 + i * 0.088;
    op.box([sx, 0.422, 0.34], [0.016, 0.008, 0.014], i === 2 || i === 3 ? C_CYAN : C_AMBER, 2);
  }
  // Forward exterior spinner nose prongs (visible at bottom-left/right edges!)
  op.box([-0.76, -0.34, 1.65], [0.12, 0.06, 0.65], C_HOOD, 1, [0.04, 0.08, 0]);
  op.box([ 0.76, -0.34, 1.65], [0.12, 0.06, 0.65], C_HOOD, 1, [0.04, -0.08, 0]);
  op.box([-0.76, -0.31, 2.26], [0.05, 0.014, 0.06], C_CYAN, 2);
  op.box([ 0.76, -0.31, 2.26], [0.05, 0.014, 0.06], C_CYAN, 2);

  // ---- Translucent Canopy Glass + Suspended Holographic Flight HUD (matId = 5 & 8)
  gl.quad(
    [-0.68, -0.27, 1.05],
    [ 0.68, -0.27, 1.05],
    [ 0.52,  0.44, 0.45],
    [-0.52,  0.44, 0.45],
    C_GLASS, 5,
  );
  // Side panoramic canopy panes
  gl.quad(
    [-0.68, -0.27, 1.04],
    [-0.52,  0.43, 0.44],
    [-0.64,  0.43, -0.58],
    [-0.73, -0.23, -0.45],
    C_GLASS, 5,
  );
  gl.quad(
    [0.73, -0.23, -0.45],
    [0.64,  0.43, -0.58],
    [0.52,  0.43, 0.44],
    [0.68, -0.27, 1.04],
    C_GLASS, 5,
  );
  // Suspended translucent Holographic Flight HUD combiner right above the dash (matId = 8!)
  gl.quad(
    [-0.24, -0.17, 0.80],
    [ 0.24, -0.17, 0.80],
    [ 0.24,  0.07, 0.80],
    [-0.24,  0.07, 0.80],
    C_CYAN, 8,
  );

  return { opaque: op.finish(), glass: gl.finish(), pivot: yPivot };
}

// ------------------------------------------------------------------ WGSL Shaders
const COCKPIT_WGSL = /* wgsl */ `
struct CockpitU {
  lookFwd: vec4f,   // xyz = look forward in vehicle space, w = tan(fov/2)
  lookRight: vec4f, // xyz = look right, w = aspect
  lookUp: vec4f,    // xyz = look up, w = time
  pivot: vec4f,     // xyz = wheel/yoke pivot, w = steerAngle (rad)
  state0: vec4f,    // x = speed01 (0..1), y = altitude01 (0..1), z = turnSignal (-1,0,+1), w = mode (1=car, 2=flyer)
  state1: vec4f,    // x = daytime (0..1), y = rain (0..1), z = bankRad, w = pitchRad
};

@group(0) @binding(0) var<uniform> u: CockpitU;

struct VIn {
  @location(0) pos: vec3f,
  @location(1) norm: vec3f,
  @location(2) uv: vec2f,
  @location(3) col: vec3f,
  @location(4) mat: f32,
};

struct VOut {
  @builtin(position) clip: vec4f,
  @location(0) lpos: vec3f,
  @location(1) lnorm: vec3f,
  @location(2) uv: vec2f,
  @location(3) col: vec3f,
  @location(4) @interpolate(flat) mat: f32,
};

@vertex fn vsMain(v: VIn) -> VOut {
  var p = v.pos;
  var n = v.norm;
  let m = i32(round(v.mat));
  // Dynamically rotate steering wheel (car) or tilt flight yoke (flyer) around pivot!
  if (m == 6 || m == 7) {
    let piv = u.pivot.xyz;
    var q = p - piv;
    let ang = u.pivot.w;
    let ca = cos(ang); let sa = sin(ang);
    // Roll/steer around Z axis
    q = vec3f(q.x * ca - q.y * sa, q.x * sa + q.y * ca, q.z);
    n = vec3f(n.x * ca - n.y * sa, n.x * sa + n.y * ca, n.z);
    // Pitch yoke slightly in flyer mode
    if (u.state0.w > 1.5) {
      let pa = clamp(u.state1.w * 0.6, -0.25, 0.25);
      let cp = cos(pa); let sp = sin(pa);
      q = vec3f(q.x, q.y * cp - q.z * sp, q.y * sp + q.z * cp);
      n = vec3f(n.x, n.y * cp - n.z * sp, n.y * sp + n.z * cp);
    }
    p = piv + q;
  }

  let z = dot(p, u.lookFwd.xyz);
  let x = dot(p, u.lookRight.xyz);
  let y = dot(p, u.lookUp.xyz);
  let tf = max(u.lookFwd.w, 1e-5);
  let asp = max(u.lookRight.w, 1e-5);
  let zNear = 0.05;
  let zFar = 20.0;
  let clipX = x / (tf * asp);
  let clipY = y / tf;
  let clipZ = (zFar * (z - zNear)) / (zFar - zNear);

  var o: VOut;
  o.clip = vec4f(clipX, clipY, clipZ, z);
  o.lpos = p;
  o.lnorm = normalize(n);
  o.uv = v.uv;
  o.col = v.col;
  o.mat = v.mat;
  return o;
}

fn hash21(p: vec2f) -> f32 {
  var q = fract(p * vec2f(123.34, 456.21));
  q += dot(q, q + 45.32);
  return fract(q.x * q.y);
}

// Procedural animated cyberpunk instrument cluster (speed bar, RPM arc, turn chevrons, horizon!)
fn evalGaugeCluster(uv: vec2f) -> vec3f {
  let t = u.lookUp.w;
  let spd = clamp(u.state0.x, 0.0, 1.0);
  let alt = clamp(u.state0.y, 0.0, 1.0);
  let turn = u.state0.z;
  let isFlyer = u.state0.w > 1.5;

  // Deep recessed OLED panel background + subtle scanlines
  let scan = 0.88 + 0.12 * sin(uv.y * 95.0);
  var c = vec3f(0.012, 0.025, 0.042) * scan;

  // Crisp glowing outer frame bezel
  let bdr = step(uv.x, 0.02) + step(0.98, uv.x) + step(uv.y, 0.05) + step(0.95, uv.y);
  c += vec3f(0.04, 0.88, 0.98) * min(bdr, 1.0) * 0.55;

  // Segmented RPM / Speedometer bar across top half
  if (uv.y > 0.52 && uv.y < 0.82 && uv.x > 0.08 && uv.x < 0.92) {
    let bx = (uv.x - 0.08) / 0.84;
    let seg = fract(bx * 24.0);
    if (seg > 0.18 && seg < 0.84) {
      let lit = step(bx, 0.08 + spd * 0.90);
      let barCol = mix(vec3f(0.04, 0.92, 1.0), vec3f(1.0, 0.18, 0.48), smoothstep(0.55, 0.95, bx));
      c += barCol * mix(0.08, 1.35, lit);
    }
  }

  // Lower left: animated digital speed ticks / altitude indicator
  if (uv.y > 0.14 && uv.y < 0.42 && uv.x > 0.08 && uv.x < 0.44) {
    let lx = (uv.x - 0.08) / 0.36;
    let ly = (uv.y - 0.14) / 0.28;
    let wave = 0.5 + 0.38 * sin(lx * 14.0 - t * (3.0 + spd * 9.0)) * (0.35 + spd * 0.65);
    let line = smoothstep(0.14, 0.02, abs(ly - wave));
    c += vec3f(0.05, 0.95, 0.85) * line * 1.1;
  }

  // Lower right: artificial horizon (flyer) or engine boost bar (car)
  if (uv.y > 0.14 && uv.y < 0.42 && uv.x > 0.56 && uv.x < 0.92) {
    let rx = (uv.x - 0.74) / 0.18;
    let ry = (uv.y - 0.28) / 0.14;
    if (isFlyer) {
      let hor = ry - rx * u.state1.z * 1.4 - u.state1.w * 1.2;
      let hLine = smoothstep(0.16, 0.03, abs(hor));
      c += vec3f(1.0, 0.68, 0.14) * hLine * 1.2;
      let altBar = step(0.84, (uv.x - 0.56) / 0.36) * step((uv.y - 0.14) / 0.28, alt);
      c += vec3f(0.04, 0.9, 1.0) * altBar * 1.1;
    } else {
      let eqCol = floor(((uv.x - 0.56) / 0.36) * 8.0);
      let eqH = 0.25 + 0.70 * fract(sin(eqCol * 17.3 + floor(t * 7.0) * 3.1) * 43758.5);
      let barOn = step((uv.y - 0.14) / 0.28, eqH) * step(0.2, fract(((uv.x - 0.56) / 0.36) * 8.0));
      c += vec3f(1.0, 0.18, 0.48) * barOn * 0.95;
    }
  }

  // Blinking turn-signal chevrons (top left / top right!)
  let blink = step(0.45, fract(t * 2.2));
  if (turn < -0.5 && uv.x > 0.03 && uv.x < 0.13 && uv.y > 0.80 && uv.y < 0.94) {
    c += vec3f(0.2, 1.0, 0.45) * blink * 1.8;
  }
  if (turn > 0.5 && uv.x > 0.87 && uv.x < 0.97 && uv.y > 0.80 && uv.y < 0.94) {
    c += vec3f(0.2, 1.0, 0.45) * blink * 1.8;
  }

  return c;
}

// Procedural center console / wing screen (city radar grid + animated telemetry)
fn evalConsoleScreen(uv: vec2f, accent: vec3f) -> vec3f {
  let t = u.lookUp.w;
  let spd = clamp(u.state0.x, 0.0, 1.0);
  var c = vec3f(0.015, 0.018, 0.032);
  let bdr = step(uv.x, 0.03) + step(0.97, uv.x) + step(uv.y, 0.04) + step(0.96, uv.y);
  c += accent * min(bdr, 1.0) * 0.65;

  // Scrolling cyberpunk city-grid radar in upper 62%
  if (uv.y > 0.34 && uv.y < 0.92 && uv.x > 0.06 && uv.x < 0.94) {
    let gx = fract(uv.x * 7.0);
    let gy = fract(uv.y * 6.0 - t * (0.4 + spd * 1.8));
    let grid = max(smoothstep(0.07, 0.01, abs(gx - 0.5)), smoothstep(0.07, 0.01, abs(gy - 0.5)));
    c += vec3f(0.04, 0.82, 0.95) * grid * 0.45;
    // Center player chevron blip
    let d = length((uv - vec2f(0.5, 0.56)) * vec2f(1.0, 1.2));
    c += accent * smoothstep(0.08, 0.02, d) * 1.4;
  }
  // Bottom synthwave waveform / status bars
  if (uv.y > 0.08 && uv.y < 0.28 && uv.x > 0.08 && uv.x < 0.92) {
    let colIdx = floor(((uv.x - 0.08) / 0.84) * 14.0);
    let h = 0.2 + 0.75 * abs(sin(colIdx * 0.85 + t * 4.2));
    let ly = (uv.y - 0.08) / 0.20;
    let on = step(ly, h) * step(0.22, fract(((uv.x - 0.08) / 0.84) * 14.0));
    c += mix(accent, vec3f(0.05, 0.95, 1.0), ly) * on * 0.95;
  }
  return c;
}

@fragment fn fsOpaque(v: VOut) -> @location(0) vec4f {
  let m = i32(round(v.mat));
  if (m == 2 || m == 7) {
    // Crisp glowing neon LED accent strips
    return vec4f(v.col * 1.25, 1.0);
  }
  if (m == 3) {
    return vec4f(evalGaugeCluster(v.uv), 1.0);
  }
  if (m == 4) {
    return vec4f(evalConsoleScreen(v.uv, v.col), 1.0);
  }

  let n = normalize(v.lnorm);
  let viewDir = normalize(-v.lpos);
  let day = u.state1.x;
  let t = u.lookUp.w;

  // Dynamic city neon rim lights sweeping across the cabin & hood as you cruise!
  let sweep = sin(t * 1.35 + v.lpos.z * 1.2) * 0.5 + 0.5;
  let keyDir = normalize(vec3f(-0.35 + (sweep - 0.5) * 0.8, 0.72, 0.55));
  let rimDir = normalize(vec3f( 0.65, 0.45, 0.35));
  let dashDir = normalize(vec3f(0.0, -0.35, 0.85));

  let ndl1 = max(dot(n, keyDir), 0.0);
  let ndl2 = max(dot(n, rimDir), 0.0);
  let ndlDash = max(dot(n, dashDir), 0.0);

  let cityCyan = mix(vec3f(0.12, 0.84, 1.0), vec3f(0.95, 0.92, 0.85), day);
  let cityHot  = mix(vec3f(1.0, 0.22, 0.58), vec3f(0.65, 0.78, 0.98), day);
  let amb = mix(vec3f(0.085, 0.11, 0.165), vec3f(0.28, 0.32, 0.38), day);

  // Subtle carbon-fiber / brushed alloy micro-texture
  var base = v.col * 1.45;
  if (m == 0) {
    let weave = step(0.5, fract((v.lpos.x + v.lpos.z) * 44.0)) * 0.022;
    base += vec3f(weave, weave * 1.1, weave * 1.25);
  }
  let rough = select(0.42, 0.16, m == 1);
  let h1 = normalize(keyDir + viewDir);
  let h2 = normalize(rimDir + viewDir);
  let spExp = select(16.0, 56.0, m == 1);
  let spec1 = pow(max(dot(n, h1), 0.0), spExp) * select(0.26, 0.72, m == 1);
  let spec2 = pow(max(dot(n, h2), 0.0), spExp * 0.7) * select(0.20, 0.52, m == 1);
  let fres = pow(1.0 - max(dot(n, viewDir), 0.0), 2.6) * select(0.14, 0.34, m == 1);

  // Soft neon cabin bounce from the glowing instrument screens & door LEDs
  let cabinGlow = max(dot(n, normalize(vec3f(0.0, 0.35, -0.94))), 0.0);
  var col = base * (amb + cityCyan * ndl1 * (0.62 + day * 0.55) + cityHot * ndl2 * 0.45 + vec3f(0.08, 0.58, 0.72) * ndlDash * 0.42 + vec3f(0.08, 0.42, 0.58) * cabinGlow * 0.48);
  col += cityCyan * (spec1 + fres * 0.55) + cityHot * (spec2 + fres * 0.20);
  // Subtle wet sheen on the exterior hood during rain
  if (v.lpos.z > 1.12 && u.state1.y > 0.5) {
    let rip = 0.5 + 0.5 * sin(v.lpos.x * 28.0 + t * 5.0) * cos(v.lpos.z * 22.0 - t * 6.0);
    col += (cityCyan * 0.07 + cityHot * 0.05) * rip * (1.0 - rough);
  }
  // Tone-mapped soft clamp matching the display swapchain
  col = col / (col + vec3f(0.85)) * 1.35;
  return vec4f(col, 1.0);
}

@fragment fn fsGlass(v: VOut) -> @location(0) vec4f {
  let m = i32(round(v.mat));
  let t = u.lookUp.w;
  let spd = clamp(u.state0.x, 0.0, 1.0);
  let rainOn = u.state1.y;

  if (m == 8) {
    // Suspended Holographic Spinner Flight HUD Combiner (altitude ticks, pitch ladder, airspeed!)
    let uv = v.uv;
    let p = uv * 2.0 - 1.0;
    var alpha = 0.05;
    var hcol = vec3f(0.04, 0.92, 1.0);

    // Subtle corner framing brackets
    let cx = abs(p.x); let cy = abs(p.y);
    if ((cx > 0.88 && cy > 0.65) || (cy > 0.88 && cx > 0.65)) {
      if (cx > 0.93 || cy > 0.93) { alpha = max(alpha, 0.72); }
    }
    // Artificial horizon tilted by bank & shifted by pitch
    let horY = p.y - p.x * u.state1.z * 1.5 - u.state1.w * 1.8;
    if (abs(p.x) > 0.14 && abs(p.x) < 0.62 && abs(horY) < 0.022) {
      alpha = max(alpha, 0.78);
    }
    // Center flight vector reticle
    let rC = length(p * vec2f(1.3, 1.0));
    if (abs(rC - 0.11) < 0.018) { alpha = max(alpha, 0.82); hcol = vec3f(1.0, 0.72, 0.14); }
    // Right altitude ladder scrolling smoothly with altitude!
    if (p.x > 0.68 && p.x < 0.84) {
      let tick = fract((uv.y + u.state0.y * 3.0) * 8.0);
      if (tick < 0.14) { alpha = max(alpha, 0.65); }
    }
    // Left speed ladder scrolling with airspeed!
    if (p.x < -0.68 && p.x > -0.84) {
      let tick = fract((uv.y - t * (0.3 + spd * 1.6)) * 8.0);
      if (tick < 0.14) { alpha = max(alpha, 0.65); }
    }
    return vec4f(hcol, alpha * 0.85);
  }

  // Windshield & side glass: subtle edge tint + animated cyberpunk rain streaks!
  let uv = v.uv;
  let edge = max(abs(uv.x - 0.5), abs(uv.y - 0.5)) * 2.0;
  var alpha = 0.02 + smoothstep(0.76, 1.0, edge) * 0.10;
  var col = mix(vec3f(0.06, 0.22, 0.30), vec3f(0.35, 0.42, 0.50), u.state1.x);

  if (rainOn > 0.5) {
    // 2 layers of sliding rain droplets & velocity-stretched streaks on the glass
    for (var l = 0; l < 2; l++) {
      let fl = f32(l);
      let grid = vec2f(22.0 + fl * 16.0, 7.0 + fl * 5.0);
      let st = vec2f(uv.x * grid.x, uv.y * grid.y - t * (1.2 + spd * 3.6 + fl * 1.4));
      let id = floor(st);
      let f = fract(st);
      let rnd = hash21(id + fl * 19.7);
      if (rnd > 0.62) {
        let dropX = 0.2 + 0.6 * fract(rnd * 17.3);
        let dropY = fract(rnd * 41.7 + sin(t * 1.2 + rnd * 6.28) * 0.15);
        let d = length(vec2f((f.x - dropX) * 2.8, (f.y - dropY) * (1.1 - spd * 0.45)));
        let drop = smoothstep(0.24, 0.05, d);
        let trail = smoothstep(0.11, 0.02, abs(f.x - dropX)) * smoothstep(0.0, 0.55, f.y - dropY) * smoothstep(0.95, 0.45, f.y - dropY) * 0.45;
        let wet = max(drop, trail);
        let tint = mix(vec3f(0.25, 0.90, 1.0), vec3f(1.0, 0.32, 0.68), fract(rnd * 7.1));
        col = mix(col, tint, wet * 0.8);
        alpha = max(alpha, wet * (0.28 - fl * 0.08));
      }
    }
  }
  return vec4f(col, clamp(alpha, 0.0, 0.55));
}
`;

export function createCockpitRenderer(device, format) {
  const mod = device.createShaderModule({ code: COCKPIT_WGSL, label: 'cockpit-3d' });
  if (mod.getCompilationInfo) {
    mod.getCompilationInfo().then((info) => {
      const errs = info.messages.filter((m) => m.type === 'error');
      if (errs.length) console.error('WGSL compile errors (cockpit):\n' + errs.map((e) => `${e.lineNum}:${e.linePos} ${e.message}`).join('\n'));
    });
  }

  const bgl = device.createBindGroupLayout({
    entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }],
  });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });

  const vbufLayout = [{
    arrayStride: VERT_FLOATS * 4,
    attributes: [
      { shaderLocation: 0, offset: 0,  format: 'float32x3' }, // pos
      { shaderLocation: 1, offset: 12, format: 'float32x3' }, // norm
      { shaderLocation: 2, offset: 24, format: 'float32x2' }, // uv
      { shaderLocation: 3, offset: 32, format: 'float32x3' }, // col
      { shaderLocation: 4, offset: 44, format: 'float32' },   // mat
    ],
  }];

  const opaquePipe = device.createRenderPipeline({
    label: 'cockpit-opaque',
    layout,
    vertex: { module: mod, entryPoint: 'vsMain', buffers: vbufLayout },
    fragment: { module: mod, entryPoint: 'fsOpaque', targets: [{ format }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
  });

  const glassPipe = device.createRenderPipeline({
    label: 'cockpit-glass',
    layout,
    vertex: { module: mod, entryPoint: 'vsMain', buffers: vbufLayout },
    fragment: {
      module: mod,
      entryPoint: 'fsGlass',
      targets: [{
        format,
        blend: {
          color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        },
      }],
    },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'less' },
  });

  const uBuf = device.createBuffer({ size: 24 * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const uF32 = new Float32Array(24);
  const bg = device.createBindGroup({ layout: bgl, entries: [{ binding: 0, resource: { buffer: uBuf } }] });

  const upload = (arr) => {
    const buf = device.createBuffer({ size: Math.max(48, arr.byteLength), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    if (arr.byteLength) device.queue.writeBuffer(buf, 0, arr);
    return { buf, count: arr.length / VERT_FLOATS };
  };

  const carRaw = buildCarCockpit();
  const flyerRaw = buildFlyerCockpit();
  const models = {
    1: { opaque: upload(carRaw.opaque), glass: upload(carRaw.glass), pivot: carRaw.pivot },
    2: { opaque: upload(flyerRaw.opaque), glass: upload(flyerRaw.glass), pivot: flyerRaw.pivot },
  };

  let depthTex = null;
  let depthView = null;
  let depthW = 0, depthH = 0;

  function ensureDepth(w, h) {
    if (depthTex && depthW === w && depthH === h) return;
    if (depthTex) depthTex.destroy();
    depthTex = device.createTexture({ size: [w, h], format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT });
    depthView = depthTex.createView();
    depthW = w; depthH = h;
  }

  function render(enc, targetView, w, h, params) {
    if (!params || !params.mode) return;
    const mdl = models[params.mode];
    if (!mdl) return;
    ensureDepth(w, h);

    // Build head look basis in vehicle-local space (+X right, +Y up, +Z forward)
    const hy = params.headYaw || 0;
    const hp = params.headPitch || 0;
    const cy = Math.cos(hy), sy = Math.sin(hy);
    const cp = Math.cos(hp), sp = Math.sin(hp);
    const fx = sy * cp, fy = sp, fz = cy * cp;
    const rx = cy, ry = 0, rz = -sy;
    const ux = -sy * sp, uy = cp, uz = -cy * sp;
    const tf = Math.tan(((params.fov || 66) * Math.PI) / 360);
    const asp = w / Math.max(1, h);

    uF32[0] = fx; uF32[1] = fy; uF32[2] = fz; uF32[3] = tf;
    uF32[4] = rx; uF32[5] = ry; uF32[6] = rz; uF32[7] = asp;
    uF32[8] = ux; uF32[9] = uy; uF32[10] = uz; uF32[11] = params.time || 0;
    uF32[12] = mdl.pivot[0]; uF32[13] = mdl.pivot[1]; uF32[14] = mdl.pivot[2]; uF32[15] = params.steerAngle || 0;
    uF32[16] = params.speed01 || 0; uF32[17] = params.alt01 || 0; uF32[18] = params.turnSignal || 0; uF32[19] = params.mode;
    uF32[20] = params.daytime || 0; uF32[21] = params.rain ? 1 : 0; uF32[22] = params.bank || 0; uF32[23] = params.pitch || 0;
    device.queue.writeBuffer(uBuf, 0, uF32);

    const rp = enc.beginRenderPass({
      colorAttachments: [{ view: targetView, loadOp: 'load', storeOp: 'store' }],
      depthStencilAttachment: { view: depthView, depthClearValue: 1.0, depthLoadOp: 'clear', depthStoreOp: 'discard' },
    });
    rp.setBindGroup(0, bg);
    if (mdl.opaque.count > 0) {
      rp.setPipeline(opaquePipe);
      rp.setVertexBuffer(0, mdl.opaque.buf);
      rp.draw(mdl.opaque.count);
    }
    if (mdl.glass.count > 0) {
      rp.setPipeline(glassPipe);
      rp.setVertexBuffer(0, mdl.glass.buf);
      rp.draw(mdl.glass.count);
    }
    rp.end();
  }

  return { render };
}
