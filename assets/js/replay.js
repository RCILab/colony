// Replay of two Gazebo runs of one seed, redrawn from their logs: the deliveries of Fig. 1 in the clinic and the campus
// building (assets/data/<map>_fig1.js, built by paper/project_page/build_page_data.py). Plan (x, y) in metres maps to
// three.js (x, 0, -y). startReplay can be called again with another map: the page destroys the running replay first.
// A classic script, not a module, that loads its data with script tags, not fetch: Anonymous GitHub serves the page in
// a sandbox with an opaque origin and no CORS headers, where module scripts and fetch from the page's own server are
// blocked (2026-12-08). three.js comes from the CDN in the page's import map, which sends CORS headers.
(() => {
let THREE, OrbitControls;                // imported on the first replay
async function loadThree() {
  if (THREE) return;
  const [three, controls] = await Promise.all([import("three"), import("three/addons/controls/OrbitControls.js")]);
  THREE = three; OrbitControls = controls.OrbitControls;
}
// a data file is a script that sets window.COLONY_DATA[name]; the page's tables load theirs the same way
const pending = {};
function loadColonyData(name) {
  const store = (window.COLONY_DATA = window.COLONY_DATA || {});
  if (store[name]) return Promise.resolve(store[name]);
  if (!pending[name]) {
    pending[name] = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = `assets/data/${name}.js`;
      s.onload = () => { s.remove(); if (store[name]) resolve(store[name]); else reject(new Error(`no data in ${name}.js`)); };
      s.onerror = () => { s.remove(); reject(new Error(`could not load the runs (${name}.js)`)); };
      document.head.appendChild(s);
    });
    pending[name].catch(() => { delete pending[name]; });
  }
  return pending[name];
}

const C = { colony: 0x1565c0, alone: 0xef6c00, shut: 0xc62828, wall: 0xcfd4db, floor: 0xfafaf8, yard: 0xe2eadb, edge: 0xa9b6c1,
  flag: 0xf4a300 };
const RUNS = ["colony", "alone"];
const RUN_NAME = { colony: "COLONY", alone: "w/o fleet learning" };
const WALL_H = 1.2, PANEL_H = 1.0;
const FOV_DEG = 38;                      // vertical field of view of both renderers
// camera distance at which the whole plan fits a view of this aspect, seen from above (with room for the chips)
const topDist = ([x0, y0, x1, y1], asp) => 1.18 * Math.max(y1 - y0, (x1 - x0) / asp) / (2 * Math.tan(FOV_DEG * Math.PI / 360));
// the angled view backs off on narrow (phone) viewers so that the building stays in the frame
const narrow = (asp) => Math.max(1, 1.5 / asp);
const MAPS = { clinic: "clinic_fig1", campus: "campus_fig1" };
const loadMap = (map) => loadColonyData(MAPS[map]);
// which of two robots at the same spot is drawn in front: the highlighted ones, then COLONY's
const front = (run, focus) => (focus ? 2 : 0) + (run === "colony" ? 1 : 0);
let hasGL = null;                        // probed once

const fmt = (t) => {
  t = Math.max(0, Math.round(t));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
};
const P = (x, y, h = 0) => new THREE.Vector3(x, h, -y);
// time in the shift, and near the scene the time of Fig. 1 (t = 0 when the robot finds the door shut)
const clock = (t, tEnd, tFig) => {
  const rel = Math.round(t - tFig);
  return `${fmt(t)} / ${fmt(tEnd)}` + (rel >= -120 && rel <= 1200 ? ` · Fig. 1: t = ${rel} s` : "");
};
// the view a new replay starts in: the one shown before the switch ("free" = dragged out of follow)
const firstView = (opts) => (["top", "angled", "follow"].includes(opts.view) ? opts.view : "angled");
const chipsShown = (el) => {
  const shown = { colony: true, alone: true, others: true };
  el.querySelectorAll("[data-show]").forEach((b) => { shown[b.dataset.show] = !b.classList.contains("off"); });
  return shown;
};

function lowerIndex(arr, t) {           // last i with arr[i] <= t
  let lo = 0, hi = arr.length - 1;
  if (t < arr[0]) return -1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (arr[mid] <= t) lo = mid; else hi = mid - 1; }
  return lo;
}

class Track {
  constructor(kf, off = null) {
    this.t = Float64Array.from(kf, (k) => k[0]);
    this.x = Float32Array.from(kf, (k) => k[1]);
    this.y = Float32Array.from(kf, (k) => k[2]);
    this.heading = 0;
    this.off = off;                      // offset of the drawn position from the logged one (drawnPaths), or null
  }
  at(t) {
    const n = this.t.length;
    if (!n) return null;
    const i = lowerIndex(this.t, t);
    let x, y;
    if (i < 0) { x = this.x[0]; y = this.y[0]; }
    else if (i >= n - 1) { x = this.x[n - 1]; y = this.y[n - 1]; }
    else {
      const u = (t - this.t[i]) / Math.max(1e-6, this.t[i + 1] - this.t[i]);
      x = this.x[i] + u * (this.x[i + 1] - this.x[i]); y = this.y[i] + u * (this.y[i + 1] - this.y[i]);
      // heading: direction of travel over the next metre of the path (kept when standing)
      for (let j = i + 1; j < Math.min(n, i + 12); j++) {
        const dx = this.x[j] - x, dy = this.y[j] - y;
        if (dx * dx + dy * dy > 0.04) { this.heading = Math.atan2(dy, dx); break; }
      }
    }
    const o = this.off;
    if (o) {                             // on the grid of drawnPaths, with the heading of the drawn path
      const f = Math.min(Math.max(t / DT, 0), o.dx.length - 1), a = Math.floor(f), b = Math.min(a + 1, o.dx.length - 1), u = f - a;
      x += o.dx[a] + u * (o.dx[b] - o.dx[a]); y += o.dy[a] + u * (o.dy[b] - o.dy[a]);
      this.heading = o.hd[a] + u * Math.atan2(Math.sin(o.hd[b] - o.hd[a]), Math.cos(o.hd[b] - o.hd[a]));
    }
    return { x, y };
  }
  trail(t, span) {                       // points of the drawn path in [t - span, t]
    const out = [];
    const i0 = Math.max(0, lowerIndex(this.t, t - span)), i1 = lowerIndex(this.t, t);
    if (!this.off) for (let i = i0; i <= i1 && i >= 0; i++) out.push(P(this.x[i], this.y[i], 0.04));
    else {                               // the logged corners and the grid of the offsets, in time order
      const ts = [];
      for (let i = i0; i <= i1 && i >= 0; i++) ts.push(this.t[i]);
      for (let g = Math.max(0, Math.ceil((t - span) / DT)); g * DT < t; g++) ts.push(g * DT);
      ts.sort((a, b) => a - b);
      for (const s of ts) { const p = this.at(s); out.push(P(p.x, p.y, 0.04)); }
    }
    const now = this.at(t);
    if (now) out.push(P(now.x, now.y, 0.04));
    return out;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Where the robots are drawn (2026-12-09). The logs give each robot's pose at the vertices it reaches, so robots of one
// run that pass each other on an edge, wait at the same vertex or idle at the depot would be drawn on one line or one
// spot. In the drawing, a robot that travels with another robot of its run in the same direction follows it one body
// behind, one that comes to where another waits waits one body behind it, and one about to run into another otherwise
// moves to its own left (to its right if a wall, a shut panel or a third robot is there), by half a body when the other
// also moves aside and by a body otherwise, and back after passing. The highlighted robots do the same; robots may
// overlap at the depot, where they start and wait for requests, and the two runs are not kept apart from each other.
// The result is an offset from the logged position on a grid of DT.
const DT = 0.25;                         // s
const BODY = 0.9;                        // m between the centres of two robots that touch (radius 0.45)
const TOUCH = 0.95;                      // m: centres closer than this are about to overlap
const GAP = 1.0;                         // m between the centres of two robots side by side
const SLOPE = 0.45;                      // m sideways per m travelled when moving aside (1.5 times this at the steepest)
const DEPOT_R = 1.5;                     // m: meetings closer than this to the depot are left as logged
const S_MIN = 0.4;                       // a robot falling behind another slows down to no less than this of its speed
const S_MAX = 1.5;                       // and catches up again at no more than this of its speed
const LAG = 2.5;                         // m along its path at most that it falls behind (else it moves aside instead)
const KEEP = BODY / 2;                   // m from a gate's panel within which a robot is drawn on it (gateSpans)
const smooth = (u) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));

// distance to the nearest wall and along a ray to the first wall, both up to R, from 2 m cells that list the walls
// within R of them; the panels of doors and obstacle zones count as walls while they are shut at the time t given
function wallIndex(walls, gates = []) {
  const C = 2, R = 3, cells = new Map(), key = (a, b) => a * 65536 + b;
  const segs = walls.concat(gates.map((g) => {
    const c = Math.cos(g.yaw) * g.w / 2, sn = Math.sin(g.yaw) * g.w / 2;
    return [g.x - c, g.y - sn, g.x + c, g.y + sn];
  }));
  const W = Float64Array.from(segs.flat()), nw = walls.length;
  const shutAt = gates.map((g) => { const st = g.shut.map((q) => q[0]); return (t) => { const i = lowerIndex(st, t); return i >= 0 && t < g.shut[i][1]; }; });
  segs.forEach((w, i) => {
    for (let a = Math.floor((Math.min(w[0], w[2]) - R) / C); a <= Math.floor((Math.max(w[0], w[2]) + R) / C); a++)
      for (let b = Math.floor((Math.min(w[1], w[3]) - R) / C); b <= Math.floor((Math.max(w[1], w[3]) + R) / C); b++) {
        const k = key(a, b);
        if (!cells.has(k)) cells.set(k, []);
        cells.get(k).push(i);
      }
  });
  for (const [k, v] of cells) cells.set(k, Int32Array.from(v));
  const none = new Int32Array(0), near = (x, y) => cells.get(key(Math.floor(x / C), Math.floor(y / C))) || none;
  const counts = (i, t) => i < nw || (t !== undefined && shutAt[i - nw](t));
  const dist = (x, y, t) => {
    let d2 = R * R;
    for (const i of near(x, y)) {
      if (!counts(i, t)) continue;
      const o = 4 * i, ax = W[o], ay = W[o + 1], ex = W[o + 2] - ax, ey = W[o + 3] - ay, L2 = ex * ex + ey * ey;
      const u = L2 ? Math.min(1, Math.max(0, ((x - ax) * ex + (y - ay) * ey) / L2)) : 0, dx = x - ax - u * ex, dy = y - ay - u * ey;
      if (dx * dx + dy * dy < d2) d2 = dx * dx + dy * dy;
    }
    return Math.sqrt(d2);
  };
  const ray = (x, y, ux, uy, t) => {     // along (ux, uy)
    let d = R;
    for (const i of near(x, y)) {
      if (!counts(i, t)) continue;
      const o = 4 * i, ax = W[o], ay = W[o + 1], ex = W[o + 2] - ax, ey = W[o + 3] - ay, den = ux * ey - uy * ex;
      if (den > -1e-12 && den < 1e-12) continue;
      const tt = ((ax - x) * ey - (ay - y) * ex) / den, v = ((ax - x) * uy - (ay - y) * ux) / den;
      if (tt > 0 && tt < d && v >= 0 && v <= 1) d = tt;
    }
    return d;
  };
  return { dist, ray };
}
function sampleTrack(kf, N) {            // logged positions at t = i DT
  const x = new Float32Array(N), y = new Float32Array(N), n = kf.length;
  for (let i = 0, j = 0; i < N; i++) {
    const t = i * DT;
    while (j + 1 < n && kf[j + 1][0] <= t) j++;
    const a = kf[j], b = kf[Math.min(j + 1, n - 1)];
    const u = t <= a[0] || b === a ? 0 : Math.min(1, (t - a[0]) / Math.max(1e-6, b[0] - a[0]));
    x[i] = a[1] + u * (b[1] - a[1]); y[i] = a[2] + u * (b[2] - a[2]);
  }
  return { x, y };
}
function arcOf(x, y) {                   // distance travelled up to each sample (steps under 2 mm, drift, not counted)
  const a = new Float64Array(x.length);
  for (let i = 0; i + 1 < x.length; i++) {
    const dx = x[i + 1] - x[i], dy = y[i + 1] - y[i], d = Math.sqrt(dx * dx + dy * dy);
    a[i + 1] = a[i] + (d > 0.002 ? d : 0);
  }
  return a;
}
// direction of the next 0.15 m of a path within 4 s at each sample, (0, 0) when standing
function headings(x, y, a) {
  const N = x.length, hx = new Float32Array(N), hy = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    if (a[Math.min(N - 1, i + 15)] - a[i] < 0.15) continue;
    for (let j = i + 1; j < Math.min(N, i + 16); j++) {
      const dx = x[j] - x[i], dy = y[j] - y[i], d2 = dx * dx + dy * dy;
      if (d2 > 0.0225) { const d = Math.sqrt(d2); hx[i] = dx / d; hy[i] = dy / d; break; }
    }
  }
  return [hx, hy];
}
// following: two robots of the run close together (away from the depot V) that move the same way for most of the time
// they are close, or one of which comes to where the other stands and waits there too; the one behind (if level, the
// higher-numbered, or the one not highlighted), or the one coming, is drawn where it was earlier on its own path, at
// least GAP from where the other is drawn, if that is no more than LAG back (a robot the other stands in the way of, for
// instance, passes it as below instead). It slows down beforehand (to no less than S_MIN of its speed) and catches up
// afterwards (at no more than S_MAX of its speed, or at once over a stop). Returns the drawn positions and which robots
// were held back.
function follow(bx, by, focus, V, N) {
  const n = bx.length, arc = [], hx = [], hy = [];
  for (let k = 0; k < n; k++) { const a = arcOf(bx[k], by[k]), [cx, cy] = headings(bx[k], by[k], a); arc.push(a); hx.push(cx); hy.push(cy); }
  const goes = (q, i) => hx[q][i] !== 0 || hy[q][i] !== 0;
  const rel = Array.from({ length: n }, () => []);        // per robot held back: [the one ahead, from, to]
  const T2 = TOUCH * TOUCH, R2 = DEPOT_R * DEPOT_R;
  for (let k = 0; k < n; k++)
    for (let j = k + 1; j < n; j++) {
      const xk = bx[k], yk = by[k], xj = bx[j], yj = by[j];
      const close = (i) => {
        const dx = xj[i] - xk[i], dy = yj[i] - yk[i], mx = (xk[i] + xj[i]) / 2 - V[0], my = (yk[i] + yj[i]) / 2 - V[1];
        return dx * dx + dy * dy < T2 && mx * mx + my * my >= R2;
      };
      for (let i = 0; i < N; i++) {
        if (Math.abs(xj[i] - xk[i]) > TOUCH || !close(i)) continue;
        let e = i;
        for (;;) {                                       // one meeting through gaps of up to 1 s
          while (e + 1 < N && close(e + 1)) e++;
          let f = e + 1;
          while (f < N && f <= e + 4 && !close(f)) f++;
          if (f < N && f <= e + 4) e = f; else break;
        }
        const cuts = [i];                                // apart where one of them turns back (within 2 s)
        for (let q = i + 8; q <= e; q++)
          if ([k, j].some((o) => goes(o, q) && goes(o, q - 8) && hx[o][q] * hx[o][q - 8] + hy[o][q] * hy[o][q - 8] < -0.35)
            && q - cuts[cuts.length - 1] >= 8) cuts.push(q);
        cuts.push(e + 1);
        for (let c = 0; c + 1 < cuts.length; c++) {
          const a0 = cuts[c], a1 = cuts[c + 1] - 1;
          let same = 0, first = -1;                      // both moving, headings within about 45 degrees
          for (let q = a0; q <= a1; q++)
            if (goes(k, q) && goes(j, q) && hx[k][q] * hx[j][q] + hy[k][q] * hy[j][q] > 0.7) { same++; if (first < 0) first = q; }
          if (first >= 0 && same >= 0.6 * (a1 - a0 + 1)) {
            const ux = hx[k][first] + hx[j][first], uy = hy[k][first] + hy[j][first];
            const ahead = (xk[first] - xj[first]) * ux + (yk[first] - yj[first]) * uy;      // > 0: k is ahead
            const lead = ahead > 0.1 ? k : ahead < -0.1 ? j : j === focus ? j : k, back = lead === k ? j : k;
            rel[back].push([lead, a0, a1]);
          } else if (goes(k, a0) !== goes(j, a0)) {      // one comes to where the other stands and waits there too: it
            const back = goes(k, a0) ? k : j;            // waits behind it
            let still = 0;
            for (let q = a0; q <= a1; q++) if (!goes(back, q)) still++;
            if (still >= 8) rel[back].push([back === k ? j : k, a0, a1]);
          }
        }
        i = e;
      }
    }
  const qx = bx.map((x) => x.slice()), qy = by.map((y) => y.slice()), held = new Uint8Array(n);
  let fresh = new Set(rel.keys());                       // robots with relations not yet worked out
  for (let round = 0; round < 4; round++) {              // a few rounds: one robot behind another behind a third, and
    const next = new Set();                              // the other way round where the first way cannot be
    for (let b = 0; b < n; b++) {
      if (!rel[b].length || !(fresh.has(b) || rel[b].some(([a]) => held[a]))) continue;
      const x = bx[b], y = by[b], A = arc[b], U = new Float64Array(N);
      for (let i = 0; i < N; i++) U[i] = i * DT;
      for (const r of rel[b]) {                          // the latest own position at least GAP from the one ahead
        const [a, i0, i1] = r, lo = Math.max(0, i0 - 8), hi = Math.min(N - 1, i1 + 8), need = new Float64Array(hi - lo + 1);
        let ok = true;
        for (let i = lo; i <= hi && ok; i++) {
          let m = i;
          while (m > 0 && A[i] - A[m] <= LAG && Math.hypot(x[m] - qx[a][i], y[m] - qy[a][i]) < GAP) {
            const s = A[m];
            while (m > 0 && A[m] === s) m--;             // back over a stop at once
          }
          if (A[i] - A[m] > LAG) ok = false;             // too far back: this one moves aside instead
          need[i - lo] = m * DT;
        }
        if (ok) for (let i = lo; i <= hi; i++) U[i] = Math.min(U[i], need[i - lo]);
        else if (!r[3] && a !== focus) { r[3] = 1; rel[a].push([b, i0, i1, 1]); next.add(a); }   // the other one behind
      }
      for (let i = N - 2; i >= 0; i--) U[i] = Math.min(U[i], U[i + 1] - S_MIN * DT);
      const Aat = (tau) => { const g = Math.min(N - 2, Math.floor(tau / DT)), u = tau / DT - g; return A[g] + u * (A[g + 1] - A[g]); };
      let tau = 0, behind = false;
      for (let i = 0; i < N; i++) {
        let hi = Math.max(tau, Math.min(U[i], i * DT));  // it cannot go back: it waits
        if (i && tau < (i - 1) * DT - 1e-9) {            // catching up: past the end of a stop it stands in, S_MAX DT
          const end = Math.max(tau, Math.max(0, lowerIndex(A, Aat(tau))) * DT);
          hi = Math.min(hi, end + S_MAX * DT);
        }
        const g0 = lowerIndex(A, A[i] - LAG - 1e-9);    // no more than LAG behind its logged position
        if (g0 >= 0 && A[g0 + 1] > A[g0]) hi = Math.max(hi, (g0 + (A[i] - LAG - A[g0]) / (A[g0 + 1] - A[g0])) * DT);
        tau = Math.min(hi, i * DT);
        if (tau < i * DT - 1e-6) behind = true;
        const g = Math.min(N - 2, Math.floor(tau / DT)), u = tau / DT - g;
        qx[b][i] = x[g] + u * (x[g + 1] - x[g]); qy[b][i] = y[g] + u * (y[g + 1] - y[g]);
      }
      if (behind) held[b] = 1;
    }
    fresh = next;
  }
  return { qx, qy, held };
}
// moving aside: for each meeting of two robots of the run that would overlap (away from the depot V), the robot that
// comes toward the other (or both) moves to its left far enough to pass (to its right where that side is taken), over
// the distance it travels in the meeting, ramping in before and out after it but not into a stop of 4 s or more outside
// its meetings; a robot standing in the way stays; offsets (ox, oy) per robot, or null
function passing(qx, qy, V, W, N) {
  const n = qx.length, arc = [], hx = [], hy = [];
  for (let k = 0; k < n; k++) { const a = arcOf(qx[k], qy[k]), [cx, cy] = headings(qx[k], qy[k], a); arc.push(a); hx.push(cx); hy.push(cy); }
  const goes = (q, i) => hx[q][i] !== 0 || hy[q][i] !== 0;
  const dirAt = (q, r) => {                               // the way robot q faces at sample r: last, else next direction
    for (let i = r; i >= 0; i--) if (goes(q, i)) return [hx[q][i], hy[q][i]];
    for (let i = r; i < N; i++) if (goes(q, i)) return [hx[q][i], hy[q][i]];
    return [1, 0];
  };
  const dem = Array.from({ length: n }, () => []);
  const MAXA = 1.6;
  const offAt = (o, i) => {                              // robot o's offset at sample i from its demands so far
    const s = arc[o][i];
    let sx = 0, sy = 0, mg = 0;
    for (const d of dem[o]) {
      const ramp = Math.abs(d.A) / SLOPE, dist = s < d.lo ? d.lo - s : s > d.hi ? s - d.hi : 0;
      if (dist >= ramp) continue;
      const w = Math.abs(d.A) * smooth(1 - dist / ramp);
      sx += w * d.nx; sy += w * d.ny; mg = Math.max(mg, w);
    }
    const L = Math.hypot(sx, sy);
    return L > mg ? [sx * mg / L, sy * mg / L] : [sx, sy];
  };
  // k and j closer than TOUCH from sample i0 to i1, closest at im; taken in time order, each against where the others
  // are drawn by then
  function meet(k, j, i0, i1, im) {
    // how they came toward each other: at the last sample before i0 at least 1.5 m apart, up to 3 s back
    let r = i0;
    for (let i = i0 - 1; i >= Math.max(0, i0 - 12); i--) {
      const dx = qx[j][i] - qx[k][i], dy = qy[j][i] - qy[k][i];
      if (dx * dx + dy * dy >= 2.25) { r = i; break; }
    }
    const rx = qx[j][r] - qx[k][r], ry = qy[j][r] - qy[k][r], rd = Math.hypot(rx, ry);
    const ahead = (q, sx, sy) => rd > 0.05 && hx[q][r] * sx + hy[q][r] * sy > 0.25 * rd;
    const fk = ahead(k, rx, ry), fj = ahead(j, -rx, -ry), t = im * DT;
    // the shift of robot q across the way h (left positive) nearest to none, left before right, that keeps GAP from the
    // robots beside it there (the others where they are drawn by then, except `skip`, and the points in `extra`); if
    // walls (0.5 m) leave no room for it but do for another such shift, that one (the walls cap the offsets later)
    const shift = (q, [ux, uy], skip, extra = []) => {
      const x0 = qx[q][im], y0 = qy[q][im], bad = [];
      const near = (px, py) => {
        const lon = ux * (px - x0) + uy * (py - y0), lat = ux * (py - y0) - uy * (px - x0);
        if (Math.abs(lon) < GAP) bad.push([lat - GAP, lat + GAP]);
      };
      for (let o = 0; o < n; o++) {
        if (o === q || o === skip || Math.abs(qx[o][im] - x0) > 3 || Math.abs(qy[o][im] - y0) > 3) continue;
        const [ex, ey] = offAt(o, im);
        near(qx[o][im] + ex, qy[o][im] + ey);
      }
      for (const [px, py] of extra) near(px, py);
      const reach = (sx, sy) => {                        // how far it can move that way
        let c = Math.min(MAXA, Math.max(0, W.ray(x0, y0, sx, sy, t) - 0.5));
        const room = Math.min(0.5, W.dist(x0, y0, t)) - 0.01;
        while (c > 0 && W.dist(x0 + c * sx, y0 + c * sy, t) < room) c = Math.max(0, c - 0.1);
        return c;
      };
      const clear = (c) => Math.abs(c) <= MAXA && bad.every(([lo, hi]) => c <= lo + 1e-6 || c >= hi - 1e-6);
      const cands = [0, ...bad.flat()].sort((a, b) => Math.abs(a) - Math.abs(b) || b - a);
      const first = cands.find(clear) ?? 0;
      if (!first) return 0;
      const L = reach(-uy, ux), R = -reach(uy, -ux), fits = (c) => c <= L + 1e-6 && c >= R - 1e-6;
      return fits(first) ? first : cands.find((c) => clear(c) && fits(c)) ?? first;
    };
    const push = (q, A, [ux, uy]) => {                   // A across the way (ux, uy), left positive
      if (Math.abs(A) > 0.02) dem[q].push({ lo: arc[q][i0], hi: arc[q][i1], A, nx: -Math.sign(A) * uy, ny: Math.sign(A) * ux });
    };
    const at = (q, A, [ux, uy]) => [qx[q][im] - A * uy, qy[q][im] + A * ux];
    if (fk && fj) {                                      // toward each other: both move left, as far as the angle needs
      const c = hx[k][r] * hx[j][r] + hy[k][r] * hy[j][r], A = Math.max(GAP / 2, GAP / 2 / Math.sqrt(Math.max(1e-6, (1 - c) / 2)));
      const hk = dirAt(k, r), hj = dirAt(j, r), Aj = shift(j, hj, k, [at(k, A, hk)]);
      push(j, Aj, hj);
      push(k, shift(k, hk, j, [at(j, Aj, hj)]), hk);
      return;
    }
    const q0 = fk ? k : fj ? j : -1;
    if (q0 >= 0) { const h = dirAt(q0, r); push(q0, shift(q0, h, -1), h); return; }
    // nobody comes toward the other: one that moves goes past; if both stand, the higher-numbered stands aside
    const q = goes(j, r) || !goes(k, r) ? j : k, h = dirAt(q, r);
    push(q, shift(q, h, -1), h);
  }
  const T2 = TOUCH * TOUCH, B2 = BODY * BODY, meetings = [];
  for (let k = 0; k < n; k++)
    for (let j = k + 1; j < n; j++) {
      const xk = qx[k], yk = qy[k], xj = qx[j], yj = qy[j];
      const d2 = (i) => { const dx = xj[i] - xk[i], dy = yj[i] - yk[i]; return dx * dx + dy * dy; };
      const close = (i) => {                             // closer than TOUCH, away from the depot
        const mx = (xk[i] + xj[i]) / 2 - V[0], my = (yk[i] + yj[i]) / 2 - V[1];
        return d2(i) < T2 && mx * mx + my * my >= DEPOT_R * DEPOT_R;
      };
      for (let i = 0; i < N; i++) {
        const ddx = xj[i] - xk[i];
        if (ddx > TOUCH || ddx < -TOUCH || !close(i)) continue;
        let e = i;
        for (;;) {                                       // one meeting through gaps of up to 1 s
          while (e + 1 < N && close(e + 1)) e++;
          let f = e + 1;
          while (f < N && f <= e + 4 && !close(f)) f++;
          if (f < N && f <= e + 4) e = f; else break;
        }
        let low = Infinity, im = i;
        for (let q = i; q <= e; q++) if (close(q)) { const v = d2(q); if (v < low) { low = v; im = q; } }
        if (low < B2) meetings.push([k, j, i, e, im]);    // only where the bodies would overlap
        i = e;
      }
    }
  meetings.sort((p, q) => p[2] - q[2]).forEach((mt) => meet(...mt));

  // the offsets depend on the distance travelled only, so they are worked out once per run of samples with the same
  // distance (a stop is one run) and then spread over its samples
  const ox = new Array(n).fill(null), oy = new Array(n).fill(null);
  for (let q = 0; q < n; q++) {
    if (!dem[q].length) continue;
    const a = arc[q], st = [0];
    for (let i = 1; i < N; i++) if (a[i] !== a[i - 1]) st.push(i);
    const m = st.length, at = Float64Array.from(st, (i) => a[i]), sx = new Float32Array(m), sy = new Float32Array(m), mag = new Float32Array(m);
    const inMeeting = new Uint8Array(m);
    for (const d of dem[q]) {
      const A = Math.abs(d.A), ramp = A / SLOPE;
      for (let r = Math.max(0, lowerIndex(at, d.lo - ramp)); r < m && at[r] <= d.hi + ramp; r++) {
        if (at[r] >= d.lo && at[r] <= d.hi) inMeeting[r] = 1;
        const dist = at[r] < d.lo ? d.lo - at[r] : at[r] > d.hi ? at[r] - d.hi : 0, w = A * smooth(1 - dist / ramp);
        if (!w) continue;
        sx[r] += w * d.nx; sy[r] += w * d.ny;
        if (w > mag[r]) mag[r] = w;
      }
    }
    // as far as the largest demand at that moment, 0.5 m from walls and shut panels, and nothing at the depot or in a
    // stop outside the meetings, shrinking ahead of such places
    const cap = new Float32Array(m).fill(Infinity);
    for (let r = 0; r < m; r++) {
      const vx = qx[q][st[r]] - V[0], vy = qy[q][st[r]] - V[1];
      if (vx * vx + vy * vy < DEPOT_R * DEPOT_R || (!inMeeting[r] && (r + 1 < m ? st[r + 1] : N) - st[r] >= 16)) { cap[r] = 0; continue; }
      const L = Math.hypot(sx[r], sy[r]), i = st[r];
      if (L < 1e-4) { sx[r] = sy[r] = 0; continue; }
      if (L > mag[r]) { sx[r] *= mag[r] / L; sy[r] *= mag[r] / L; }
      const M = Math.min(L, mag[r]), ux = sx[r] / M, uy = sy[r] / M;
      // up to 0.5 m short of the first wall that way, and 0.5 m (or as far as it is, if closer) from every wall on the
      // way there, checked every 0.1 m: the way may pass a wall end that the ray misses
      const x = qx[q][i], y = qy[q][i], t = i * DT;
      const top = Math.max(0, W.ray(x, y, ux, uy, t) - 0.5), need = Math.min(0.5, W.dist(x, y, t)) - 0.01;
      let c = top;
      for (let s = 0.1, prev = 0; prev < Math.min(top, M); prev = s, s += 0.1) {
        const e = Math.min(s, top, M);
        if (W.dist(x + e * ux, y + e * uy, t) >= need) continue;
        let lo = prev, hi = e;
        for (let it = 0; it < 5; it++) { const mid = (lo + hi) / 2; if (W.dist(x + mid * ux, y + mid * uy, t) < need) hi = mid; else lo = mid; }
        c = lo;
        break;
      }
      cap[r] = c;
    }
    for (let r = 1; r < m; r++) cap[r] = Math.min(cap[r], cap[r - 1] + SLOPE * (at[r] - at[r - 1]));
    for (let r = m - 2; r >= 0; r--) cap[r] = Math.min(cap[r], cap[r + 1] + SLOPE * (at[r + 1] - at[r]));
    const fx = new Float32Array(N), fy = new Float32Array(N);
    for (let r = 0; r < m; r++) {
      const L = Math.hypot(sx[r], sy[r]);
      if (!L) continue;
      const f = L > cap[r] ? cap[r] / L : 1, end = r + 1 < m ? st[r + 1] : N;
      fx.fill(sx[r] * f, st[r], end); fy.fill(sy[r] * f, st[r], end);
    }
    ox[q] = fx; oy[q] = fy;
  }
  return { ox, oy };
}
// offsets {dx, dy, hd} of the drawn positions from the logged ones (base), per robot of the run (null: none), from where
// the robots are drawn along their paths (follow) and their moves aside
function keepApart(base, { qx, qy, held }, V, W, N) {
  const { ox, oy } = passing(qx, qy, V, W, N);
  return base.map((b, k) => {
    if (!ox[k] && !held[k]) return null;
    const x = new Float32Array(N), y = new Float32Array(N), dx = new Float32Array(N), dy = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      x[i] = qx[k][i] + (ox[k] ? ox[k][i] : 0); y[i] = qy[k][i] + (oy[k] ? oy[k][i] : 0);
      dx[i] = x[i] - b.x[i]; dy[i] = y[i] - b.y[i];
    }
    // heading: along the drawn path; standing, toward where it moves next (as the logged robots), at the end the last
    const [hx, hy] = headings(x, y, arcOf(x, y)), hd = new Float32Array(N);
    let h = NaN;
    for (let i = N - 1; i >= 0; i--) { if (hx[i] || hy[i]) h = Math.atan2(hy[i], hx[i]); hd[i] = h; }
    for (let i = 0, last = 0; i < N; i++) if (Number.isNaN(hd[i])) hd[i] = last; else last = hd[i];
    return { dx, dy, hd };
  });
}
// When the panels are drawn shut (2026-12-10). The schedule shuts a door or an obstacle zone at once (the robots'
// knowledge is scored against it), but in the Gazebo runs a closing panel did not land on a robot (sim3d/bridge/
// blockers.py, closing_waits_for): it waited while a robot was under it or driving into it, and a closing door opened
// again for a robot that came into it, so that robot went through an open doorway. Drawn on the schedule, it went
// through the shut panel. A panel is drawn shut from the first moment of its shut span at which no robot (of either run,
// where it is drawn) is within KEEP of it and none goes through it later in the span. Returns, per gate, the spans
// [from, to) as drawn.
function gateSpans(gates, paths, N) {
  const C = 2, cells = new Map(), key = (a, b) => a * 65536 + b;    // 2 m cells that list the gates within KEEP
  gates.forEach((g, gi) => {
    const r = g.w / 2 + KEEP;
    for (let a = Math.floor((g.x - r) / C); a <= Math.floor((g.x + r) / C); a++)
      for (let b = Math.floor((g.y - r) / C); b <= Math.floor((g.y + r) / C); b++) {
        const k = key(a, b);
        if (!cells.has(k)) cells.set(k, []);
        cells.get(k).push(gi);
      }
  });
  const visits = gates.map(() => []);    // [from, to, through]: a robot within KEEP (s), and whether it went through
  for (const { x, y } of paths) {
    const at = gates.map(() => []);      // the samples in the cells of each gate
    for (let i = 0; i < N; i++) for (const gi of cells.get(key(Math.floor(x[i] / C), Math.floor(y[i] / C))) || []) at[gi].push(i);
    at.forEach((idx, gi) => {
      const g = gates[gi], c = Math.cos(g.yaw), s = Math.sin(g.yaw), h = g.w / 2;
      let v = null, pi = -2, plon = 0, plat = 0;
      for (const i of idx) {
        const px = x[i] - g.x, py = y[i] - g.y, lon = px * c + py * s, lat = py * c - px * s, dl = Math.max(0, Math.abs(lon) - h);
        // through: from one side to the other since the sample before, within the panel's length
        const step = pi === i - 1, through = step && (lat >= 0) !== (plat >= 0) && Math.abs(plon + (lon - plon) * plat / (plat - lat)) <= h;
        if (dl * dl + lat * lat < KEEP * KEEP || through) {
          if (v && step) { v[1] = (i + 1) * DT; v[2] = v[2] || through; }
          else { if (v) visits[gi].push(v); v = [(i - 1) * DT, (i + 1) * DT, through]; }
        } else if (v) { visits[gi].push(v); v = null; }
        pi = i; plon = lon; plat = lat;
      }
      if (v) visits[gi].push(v);
    });
  }
  return gates.map((g, gi) => {
    const out = [];
    for (const [s0, s1] of g.shut) {
      let c = s0;                        // the closing waits for a robot in the way, or one that goes through later
      for (let moved = true; moved && c < s1;) {
        moved = false;
        for (const [a, b, through] of visits[gi]) if (b > c && (a <= c || (through && a < s1))) { c = b; moved = true; }
      }
      if (c < s1) out.push([c, s1]);
    }
    return out;
  });
}
// per run, the offsets of the robots, and the gates' shut spans as drawn (data.drawnShut); computed once per building.
// The spans are worked out from where the robots are drawn along their paths, before the moves aside (which keep 0.5 m
// from the panels then shut), and again with them.
function drawnPaths(data) {
  if (data.drawn) return data.drawn;
  const N = Math.floor(data.t_end / DT) + 2, focus = data.focus.robot;
  const V = data.runs.colony.tracks[0][0].slice(1, 3);   // the depot, where every robot starts
  const base = {}, along = {}, paths = [];
  for (const run of RUNS) {
    base[run] = data.runs[run].tracks.map((kf) => sampleTrack(kf, N));
    along[run] = follow(base[run].map((b) => b.x), base[run].map((b) => b.y), focus, V, N);
    along[run].qx.forEach((x, k) => paths.push({ x, y: along[run].qy[k] }));
  }
  const first = gateSpans(data.gates, paths, N);
  const W = wallIndex(data.walls, data.gates.map((g, gi) => ({ ...g, shut: first[gi] })));
  const drawn = {};
  for (const run of RUNS) {
    drawn[run] = keepApart(base[run], along[run], V, W, N);
    drawn[run].forEach((o, k) => { if (o) paths.push({ x: base[run][k].x.map((v, i) => v + o.dx[i]), y: base[run][k].y.map((v, i) => v + o.dy[i]) }); });
  }
  data.drawnShut = gateSpans(data.gates, paths, N);
  data.drawn = drawn;
  return drawn;
}
function drawnOrLogged(data) {           // if the offsets fail, the robots are drawn where the logs put them
  try { return drawnPaths(data); } catch (err) { console.error("drawn paths:", err); return null; }
}
// the spans in which the gates' panels are drawn shut (g.shown, from gateSpans; the schedule if the drawn paths failed)
function shownSpans(data) {
  const spans = data.drawnShut || data.gates.map((g) => g.shut);
  data.gates.forEach((g, gi) => { g.shown = spans[gi]; g.starts = g.shown.map((q) => q[0]); });
}
const isShut = (g, t) => { const i = lowerIndex(g.starts, t); return i >= 0 && t < g.shown[i][1]; };

async function startReplay(el, opts = {}) {
  const $ = (s) => el.querySelector(s);
  const loading = $(".loading");
  loading.textContent = "Loading the runs…";
  loading.style.display = "flex";
  const [data] = await Promise.all([loadMap(MAPS[opts.map] ? opts.map : "clinic"), loadThree()]);
  if (opts.isCurrent && !opts.isCurrent()) return null;         // another building was chosen meanwhile
  const drawn = drawnOrLogged(data);
  if (opts.onReady) opts.onReady();                               // the page stops the replay shown so far
  const viewer = $(".viewer"), canvas = $("canvas.scene");
  if (hasGL === null) { const probe = document.createElement("canvas"); hasGL = !!(probe.getContext("webgl2") || probe.getContext("webgl")); }
  if (!hasGL) return startCanvas3D(el, data, opts);              // no WebGL: the same 3D scene drawn on a 2D canvas
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  const ac = new AbortController(), sig = { signal: ac.signal };
  loading.style.display = "none";
  $(".poster")?.remove();
  el.querySelectorAll(".needs-replay").forEach((n) => (n.hidden = false));
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xeef0f3);
  scene.add(new THREE.HemisphereLight(0xffffff, 0xc9ced6, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.3);
  sun.position.set(-30, 60, 25);
  scene.add(sun);

  const [x0, y0, x1, y1] = data.bounds;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, span = Math.max(x1 - x0, y1 - y0);
  const center = P(cx, cy);

  // floor
  for (const poly of data.floors) {
    const shape = new THREE.Shape(poly.map(([x, y]) => new THREE.Vector2(x, y)));
    const g = new THREE.ShapeGeometry(shape);
    g.rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: C.floor, roughness: 1 }));
    scene.add(m);
  }
  for (const poly of data.yards || []) {                  // courtyard
    const g = new THREE.ShapeGeometry(new THREE.Shape(poly.map(([x, y]) => new THREE.Vector2(x, y))));
    g.rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: C.yard, roughness: 1 }));
    m.position.y = .01;
    scene.add(m);
  }
  // walls (one instanced mesh)
  const wallGeo = new THREE.BoxGeometry(1, 1, 1);
  const walls = new THREE.InstancedMesh(wallGeo, new THREE.MeshStandardMaterial({ color: C.wall, roughness: .9 }), data.walls.length);
  const tmp = new THREE.Object3D();
  data.walls.forEach(([ax, ay, bx, by], i) => {
    const len = Math.hypot(bx - ax, by - ay);
    tmp.position.copy(P((ax + bx) / 2, (ay + by) / 2, WALL_H / 2));
    tmp.rotation.set(0, Math.atan2(by - ay, bx - ax), 0);
    tmp.scale.set(len + 0.12, WALL_H, 0.12);
    tmp.updateMatrix();
    walls.setMatrixAt(i, tmp.matrix);
  });
  scene.add(walls);
  // route graph
  const pts = [];
  for (const pl of data.edges) for (let i = 0; i + 1 < pl.length; i++) pts.push(P(pl[i][0], pl[i][1], 0.02), P(pl[i + 1][0], pl[i + 1][1], 0.02));
  scene.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts),
    new THREE.LineBasicMaterial({ color: C.edge, transparent: true, opacity: .7 })));
  // goal flag
  const flag = new THREE.Group();
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(.04, .04, 2.2), new THREE.MeshStandardMaterial({ color: 0x444a52 }));
  pole.position.y = 1.1;
  const cloth = new THREE.Mesh(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 2.2, 0), new THREE.Vector3(0, 1.55, 0), new THREE.Vector3(1.0, 1.875, 0)]),
    new THREE.MeshBasicMaterial({ color: C.flag, side: THREE.DoubleSide }));
  flag.add(pole, cloth);
  flag.position.copy(P(data.focus.goal[0], data.focus.goal[1]));
  scene.add(flag);

  // gates: a panel across the edge, red while shut
  const gateMeshes = [];
  const panelGeo = new THREE.BoxGeometry(1, PANEL_H, 0.08);
  shownSpans(data);
  for (const g of data.gates) {
    const mat = new THREE.MeshStandardMaterial({ color: C.shut, transparent: true, opacity: .92 });
    const m = new THREE.Mesh(panelGeo, mat);
    m.position.copy(P(g.x, g.y, PANEL_H / 2));
    m.rotation.y = g.yaw;
    m.scale.x = g.w;
    m.userData.gate = g;
    gateMeshes.push(m);
    scene.add(m);
  }

  // robots
  const robots = {}, labels = {};
  const bodyGeo = new THREE.CylinderGeometry(.45, .45, .5, 24), noseGeo = new THREE.BoxGeometry(.36, .12, .16);
  const ringGeo = new THREE.RingGeometry(.7, .9, 32);
  for (const run of RUNS) {
    robots[run] = data.runs[run].tracks.map((kf, k) => {
      const focus = k === data.focus.robot;
      const grp = new THREE.Group();
      const col = new THREE.Color(C[run]), f = front(run, focus);
      // robots at the same spot (at the depot, or of the two runs) are drawn one in front, not both in stripes
      const ahead = f ? { polygonOffset: true, polygonOffsetFactor: -f, polygonOffsetUnits: -f } : {};
      const mat = new THREE.MeshStandardMaterial({ color: focus ? col : col.clone().lerp(new THREE.Color(0xffffff), .55), roughness: .5, ...ahead });
      const body = new THREE.Mesh(bodyGeo, mat);
      body.position.y = .25;
      const nose = new THREE.Mesh(noseGeo, new THREE.MeshStandardMaterial({ color: 0xffffff, ...ahead }));
      nose.position.set(.28, .52, 0);
      grp.add(body, nose);
      if (focus) {
        const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: C[run], side: THREE.DoubleSide, ...ahead }));
        ring.rotation.x = -Math.PI / 2;
        ring.position.y = .03;
        grp.add(ring);
      }
      scene.add(grp);
      return { grp, track: new Track(kf, drawn && drawn[run][k]), focus };
    });
    const lab = document.createElement("div");
    lab.className = "label3d " + run;
    lab.style.background = run === "colony" ? "var(--colony)" : "var(--alone)";
    lab.textContent = `${RUN_NAME[run]} · robot ${data.focus.robot}`;
    viewer.appendChild(lab);
    labels[run] = lab;
  }
  const trails = {};
  for (const run of RUNS) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(3 * 4096), 3));
    geo.setDrawRange(0, 0);
    const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: C[run], linewidth: 2 }));
    scene.add(line);
    trails[run] = line;
  }

  // records per edge, for the door panel
  const recs = {};
  for (const run of RUNS) {
    recs[run] = new Map();
    for (const r of data.runs[run].records) {
      if (!recs[run].has(r[2])) recs[run].set(r[2], []);
      recs[run].get(r[2]).push(r);
    }
  }

  // camera and views
  const camera = new THREE.PerspectiveCamera(FOV_DEG, 16 / 9, .1, 800);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI * .47;
  let view = "angled", followRun = "colony";
  const camGoal = { pos: new THREE.Vector3(), tgt: new THREE.Vector3(), active: false };
  function setView(v, run) {
    view = v;
    if (run) followRun = run;
    el.querySelectorAll("[data-view]").forEach((b) => b.classList.toggle("on", b.dataset.view === v && (!b.dataset.run || b.dataset.run === followRun)));
    controls.enabled = v !== "follow";
    const asp = viewer.clientWidth / Math.max(1, viewer.clientHeight), d = span * 1.02 * narrow(asp);
    if (v === "top") {                                   // 1 degree off vertical, as the 2D canvas view: north stays up
      const h = topDist(data.bounds, asp);
      camGoal.pos.copy(center).add(new THREE.Vector3(0, h, h * .0175)); camGoal.tgt.copy(center);
    }
    if (v === "angled") { camGoal.pos.copy(center).add(new THREE.Vector3(-d * .18, d * .62, d * .72)); camGoal.tgt.copy(center); }
    camGoal.active = v !== "follow";
  }
  camera.position.copy(center).add(new THREE.Vector3(-span * .18, span * .62, span * .72));
  controls.target.copy(center);
  setView(firstView(opts), opts.run);
  controls.addEventListener("start", () => { camGoal.active = false; });

  // time
  const tEnd = data.t_end;
  const bar = $(".timebar"), tlabel = $(".tlabel"), playBtn = $(".play"), speedSel = $(".speed");
  let t = data.focus.t_take - 5, playing = false, speed = +speedSel.value || 5, lastFrame = performance.now();
  bar.max = tEnd;
  bar.step = .5;
  const setPlaying = (p) => { playing = p; playBtn.textContent = p ? "❚❚ Pause" : "▶ Play"; };
  playBtn.onclick = () => setPlaying(!playing);
  bar.oninput = () => { t = +bar.value; };
  speedSel.onchange = () => { speed = +speedSel.value; };
  $(".jump").onclick = () => { t = data.focus.t_take - 5; setView("angled"); setPlaying(true); };
  el.querySelectorAll("[data-view]").forEach((b) => (b.onclick = () => setView(b.dataset.view, b.dataset.run)));
  const shown = chipsShown(el);
  el.querySelectorAll("[data-show]").forEach((b) => (b.onclick = () => {
    const k = b.dataset.show; shown[k] = !shown[k]; b.classList.toggle("off", !shown[k]);
  }));
  document.addEventListener("keydown", (e) => {
    if (e.target.closest && e.target.closest("input, select, textarea")) return;
    const r = viewer.getBoundingClientRect();
    if (r.bottom < 0 || r.top > window.innerHeight) return;
    if (e.code === "Space") { e.preventDefault(); setPlaying(!playing); }
    if (e.key === "1") setView("top");
    if (e.key === "2") setView("angled");
    if (e.key === "3") setView("follow", "colony");
    if (e.key === "4") setView("follow", "alone");
    if (e.key === "ArrowRight") t = Math.min(tEnd, t + 10);
    if (e.key === "ArrowLeft") t = Math.max(0, t - 10);
  }, sig);

  // door panel
  const panel = $(".door-panel"), strip = panel.querySelector("canvas");
  let picked = null;
  const ray = new THREE.Raycaster(), mouse = new THREE.Vector2();
  let downAt = null;
  canvas.addEventListener("pointerdown", (e) => { downAt = [e.clientX, e.clientY]; }, sig);
  canvas.addEventListener("pointerup", (e) => {
    if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
    const r = canvas.getBoundingClientRect();
    mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(mouse, camera);
    const hit = ray.intersectObjects(gateMeshes.filter((m) => m.visible), false)[0];
    if (hit) { picked = hit.object.userData.gate; panel.hidden = false; drawPanel(); }
  }, sig);
  panel.querySelector(".x").onclick = () => { panel.hidden = true; picked = null; };
  function drawPanel() {
    if (!picked) return;
    const g = picked, fleet = (recs.colony.get(g.edge) || []).filter((r) => r[0] < t);
    const own = (recs.alone.get(g.edge) || []).filter((r) => r[0] < t && r[1] === data.focus.robot);
    const shutN = (a) => a.filter((r) => r[3]).length;
    panel.querySelector("h4").textContent = `${g.kind === "door" ? "Door" : "Obstacle zone"} (edge ${g.edge})`;
    panel.querySelector(".counts").innerHTML =
      `<b style="color:var(--colony)">Shared log</b> (COLONY run): ${fleet.length} readings, ${shutN(fleet)} shut<br>` +
      `<b style="color:var(--alone)">Robot ${data.focus.robot}'s own</b> (w/o fleet learning run): ${own.length} readings, ${shutN(own)} shut`;
    const dpr = Math.min(window.devicePixelRatio, 2), W = strip.clientWidth, H = strip.clientHeight;
    strip.width = W * dpr; strip.height = H * dpr;
    const c = strip.getContext("2d");
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, W, H);
    const L = 62, X = (s) => L + (W - L - 4) * (s / tEnd);
    c.font = "600 10.5px Inter, sans-serif"; c.textBaseline = "middle";
    const rows = [["Shared log", 14, "#1565c0"], ["Truth", 38, "#c62828"], [`Robot ${data.focus.robot} own`, 62, "#ef6c00"]];
    for (const [name, y, col] of rows) { c.fillStyle = col; c.fillText(name, 0, y); c.fillStyle = "#eceef1"; c.fillRect(L, y - 7, W - L - 4, 14); }
    c.fillStyle = "#c62828";
    for (const [a, b] of g.shut) if (a < t) c.fillRect(X(a), 32, Math.max(1, X(Math.min(b, t)) - X(a)), 12);
    const ticks = (arr, y) => { for (const r of arr) { c.fillStyle = r[3] ? "#1d1d1f" : "#a9adb3"; c.fillRect(X(r[0]) - .5, y - 7, 1.5, 14); } };
    ticks(fleet, 14); ticks(own, 62);
    c.fillStyle = "#1d1d1f"; c.fillRect(X(t) - .5, 4, 1.5, 68);
    c.fillStyle = "#86868b"; c.font = "500 10px Inter, sans-serif"; c.textBaseline = "alphabetic";
    for (let h = 0; h * 1800 <= tEnd; h++) { const s = h * 1800; c.fillText(h % 2 ? "" : `${s / 3600} h`, X(s) - 6, H - 2); }
  }

  function resize() {
    const w = viewer.clientWidth, h = viewer.clientHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(viewer);
  resize();

  const v3 = new THREE.Vector3();
  let lastPanel = 0;
  let failed = false, alive = true;
  function frame(now) {
    if (!alive) return;
    try { step(now); } catch (err) { if (!failed) { failed = true; window.dispatchEvent(new CustomEvent("replay-error", { detail: err })); } }
    requestAnimationFrame(frame);
  }
  function step(now) {
    const dt = Math.min(.1, (now - lastFrame) / 1000);
    lastFrame = now;
    if (playing) { t += dt * speed; if (t >= tEnd) { t = tEnd; setPlaying(false); } }
    bar.value = t;
    tlabel.textContent = clock(t, tEnd, data.focus.t_fig);
    for (const m of gateMeshes) m.visible = isShut(m.userData.gate, t);
    for (const run of RUNS) {
      for (const r of robots[run]) {
        const p = r.track.at(t);
        r.grp.visible = !!p && shown[run] && (r.focus || shown.others);
        if (!p) continue;
        r.grp.position.copy(P(p.x, p.y));
        r.grp.rotation.y = r.track.heading;
      }
      const f = robots[run][data.focus.robot];
      trails[run].visible = shown[run];
      const tp = f.track.trail(t, 240).slice(-4096), attr = trails[run].geometry.getAttribute("position");
      tp.forEach((q, i) => attr.setXYZ(i, q.x, q.y, q.z));
      attr.needsUpdate = true;
      trails[run].geometry.setDrawRange(0, tp.length);
      trails[run].geometry.computeBoundingSphere();
      const lab = labels[run];
      v3.copy(f.grp.position).setY(.9).project(camera);
      const vis = shown[run] && v3.z < 1;
      lab.style.display = vis ? "block" : "none";
      if (vis) { lab.style.left = `${(v3.x + 1) / 2 * viewer.clientWidth}px`; lab.style.top = `${(1 - v3.y) / 2 * viewer.clientHeight}px`; }
    }
    if (view === "follow") {
      const f = robots[followRun][data.focus.robot], h = f.track.heading;
      const back = new THREE.Vector3(-Math.cos(h), 0, Math.sin(h));
      camGoal.tgt.copy(f.grp.position).setY(.5);
      camGoal.pos.copy(f.grp.position).addScaledVector(back, 7).setY(5.2);
      camera.position.lerp(camGoal.pos, .08);
      controls.target.lerp(camGoal.tgt, .15);
      camera.lookAt(controls.target);
    } else if (camGoal.active) {
      camera.position.lerp(camGoal.pos, .1);
      controls.target.lerp(camGoal.tgt, .1);
      if (camera.position.distanceTo(camGoal.pos) < .05) { camera.position.copy(camGoal.pos); controls.target.copy(camGoal.tgt); camGoal.active = false; }
      controls.update();
    } else controls.update();
    if (picked && now - lastPanel > 150) { drawPanel(); lastPanel = now; }
    renderer.render(scene, camera);
  }
  requestAnimationFrame(frame);
  setPlaying(!opts.paused);
  return {
    map: data.map, seek: (s) => { t = s; }, setView, setPlaying,
    pick: (edge) => { picked = data.gates.find((g) => g.edge === edge) || null; panel.hidden = !picked; drawPanel(); },
    state: () => ({ view, run: followRun }),
    destroy() {                                            // stop drawing, drop the listeners, free the GPU context
      alive = false; ac.abort(); ro.disconnect(); controls.dispose();
      Object.values(labels).forEach((l) => l.remove());
      panel.hidden = true;
      renderer.dispose(); renderer.forceContextLoss();
      canvas.replaceWith(canvas.cloneNode(false));
    },
  };
}


// ---------------------------------------------------------------------------------------------------------------
// Without WebGL (2026-12-08: a Chrome running without GPU acceleration): the same 3D scene drawn by this page on a 2D
// canvas, flat-shaded boxes in back-to-front order, with the same views, controls and door panel.
function startCanvas3D(el, data, opts = {}) {
  const $ = (s) => el.querySelector(s);
  const viewer = $(".viewer"), canvas = $("canvas.scene"), loading = $(".loading");
  const ctx = canvas.getContext("2d");
  const ac = new AbortController(), sig = { signal: ac.signal };
  loading.style.display = "none";
  $(".poster")?.remove();
  el.querySelectorAll(".needs-replay").forEach((n) => (n.hidden = false));

  const rgb = (c) => [(c >> 16) & 255, (c >> 8) & 255, c & 255];
  const LIGHT = (() => { const v = [-0.4, 0.85, 0.35], n = Math.hypot(...v); return v.map((a) => a / n); })();
  const shade = (col, n, a = 1) => {
    const k = 0.62 + 0.38 * Math.max(0, n[0] * LIGHT[0] + n[1] * LIGHT[1] + n[2] * LIGHT[2]);
    return `rgba(${Math.round(col[0] * k)},${Math.round(col[1] * k)},${Math.round(col[2] * k)},${a})`;
  };
  // a box standing on the floor, plan centre (x, y), length along angle, thickness, height -> faces in world (x, h, -y)
  function box(x, y, len, thick, h, ang, col) {
    const c = Math.cos(ang), s = Math.sin(ang), hx = len / 2, hy = thick / 2;
    const q = [[-hx, -hy], [hx, -hy], [hx, hy], [-hx, hy]].map(([u, v]) => [x + u * c - v * s, y + u * s + v * c]);
    const bot = q.map(([a, b]) => [a, 0, -b]), top = q.map(([a, b]) => [a, h, -b]);
    const faces = [{ pts: top, n: [0, 1, 0] }];
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4, ex = q[j][0] - q[i][0], ey = q[j][1] - q[i][1], L = Math.hypot(ex, ey) || 1;
      faces.push({ pts: [bot[i], bot[j], top[j], top[i]], n: [ey / L, 0, ex / L] });
    }
    for (const f of faces) { f.col = col; f.c = [0, 1, 2].map((k) => f.pts.reduce((a, p) => a + p[k], 0) / f.pts.length); }
    return faces;
  }
  const wallFaces = [];
  for (const [ax, ay, bx, by] of data.walls) {
    const len = Math.hypot(bx - ax, by - ay), n = Math.max(1, Math.ceil(len / 2.5)), ang = Math.atan2(by - ay, bx - ax);
    for (let k = 0; k < n; k++) {
      const u = (k + .5) / n;
      wallFaces.push(...box(ax + u * (bx - ax), ay + u * (by - ay), len / n + (k === n - 1 || k === 0 ? .06 : 0), .12, WALL_H, ang, rgb(C.wall)));
    }
  }
  const tracks = {}, drawn = drawnOrLogged(data);
  shownSpans(data);
  for (const g of data.gates) g.faces = box(g.x, g.y, g.w, .08, PANEL_H, g.yaw, rgb(C.shut));
  const floors = data.floors.map((poly) => poly.map(([x, y]) => [x, 0, -y]));
  const yards = (data.yards || []).map((poly) => poly.map(([x, y]) => [x, 0, -y]));
  const yardStyle = `#${C.yard.toString(16).padStart(6, "0")}`;
  const edgeLines = data.edges.map((pl) => pl.map(([x, y]) => [x, .02, -y]));
  for (const run of RUNS) tracks[run] = data.runs[run].tracks.map((kf, k) => new Track(kf, drawn && drawn[run][k]));
  const recs = {};
  for (const run of RUNS) {
    recs[run] = new Map();
    for (const r of data.runs[run].records) { if (!recs[run].has(r[2])) recs[run].set(r[2], []); recs[run].get(r[2]).push(r); }
  }
  const labels = {};
  for (const run of RUNS) {
    const lab = document.createElement("div");
    lab.className = "label3d " + run;
    lab.style.background = run === "colony" ? "var(--colony)" : "var(--alone)";
    lab.textContent = `${RUN_NAME[run]} · robot ${data.focus.robot}`;
    viewer.appendChild(lab);
    labels[run] = lab;
  }

  // camera: target, yaw (0 = from the south, north up), pitch, distance
  const [x0, y0, x1, y1] = data.bounds, span = Math.max(x1 - x0, y1 - y0);
  const home = [(x0 + x1) / 2, 0, -(y0 + y1) / 2];
  const cam = { tx: home[0], tz: home[2], yaw: -.245, pitch: .70, d: span * .97 }, goal = { ...cam };
  let view = "angled", followRun = "colony", W = 1, H = 1, dpr = 1, F = 1;
  const FOV = FOV_DEG * Math.PI / 180;
  function resize() {
    dpr = Math.min(window.devicePixelRatio, 2); W = viewer.clientWidth; H = viewer.clientHeight;
    canvas.width = W * dpr; canvas.height = H * dpr; F = H / (2 * Math.tan(FOV / 2));
  }
  const ro = new ResizeObserver(resize);
  ro.observe(viewer);
  resize();
  function setView(v, run) {
    view = v; if (run) followRun = run;
    el.querySelectorAll("[data-view]").forEach((b) => b.classList.toggle("on", b.dataset.view === v && (!b.dataset.run || b.dataset.run === followRun)));
    const asp = viewer.clientWidth / Math.max(1, viewer.clientHeight);
    if (v === "top") Object.assign(goal, { tx: home[0], tz: home[2], yaw: 0, pitch: 1.553, d: topDist(data.bounds, asp) });
    if (v === "angled") Object.assign(goal, { tx: home[0], tz: home[2], yaw: -.245, pitch: .70, d: span * .97 * narrow(asp) });
    if (v === "follow") Object.assign(goal, { pitch: .62, d: 8.5 });
  }
  setView(firstView(opts), opts.run);
  Object.assign(cam, goal);
  el.querySelectorAll("[data-view]").forEach((b) => (b.onclick = () => setView(b.dataset.view, b.dataset.run)));

  let C0 = [0, 0, 0], fw = [0, 0, -1], rt = [1, 0, 0], up = [0, 1, 0];
  function basis() {
    const cp = Math.cos(cam.pitch);
    C0 = [cam.tx + cam.d * cp * Math.sin(cam.yaw), cam.d * Math.sin(cam.pitch), cam.tz + cam.d * cp * Math.cos(cam.yaw)];
    fw = [cam.tx - C0[0], -C0[1], cam.tz - C0[2]];
    const n = Math.hypot(...fw); fw = fw.map((a) => a / n);
    rt = [-fw[2], 0, fw[0]]; const m = Math.hypot(...rt) || 1; rt = rt.map((a) => a / m);    // fw x (0, 1, 0)
    up = [rt[1] * fw[2] - rt[2] * fw[1], rt[2] * fw[0] - rt[0] * fw[2], rt[0] * fw[1] - rt[1] * fw[0]];
  }
  const NEAR = .15;
  const toCam = (p) => { const v = [p[0] - C0[0], p[1] - C0[1], p[2] - C0[2]]; return [v[0] * rt[0] + v[1] * rt[1] + v[2] * rt[2], v[0] * up[0] + v[1] * up[1] + v[2] * up[2], v[0] * fw[0] + v[1] * fw[1] + v[2] * fw[2]]; };
  const scr = (q) => [W / 2 + F * q[0] / q[2], H / 2 - F * q[1] / q[2]];
  function clip(poly) {                                    // camera-space polygon against the near plane
    const out = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length], ina = a[2] >= NEAR, inb = b[2] >= NEAR;
      if (ina) out.push(a);
      if (ina !== inb) { const u = (NEAR - a[2]) / (b[2] - a[2]); out.push([a[0] + u * (b[0] - a[0]), a[1] + u * (b[1] - a[1]), NEAR]); }
    }
    return out;
  }
  function fillPoly(worldPts, style) {
    const q = clip(worldPts.map(toCam));
    if (q.length < 3) return;
    ctx.beginPath(); q.forEach((p, i) => { const [x, y] = scr(p); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.closePath();
    ctx.fillStyle = style; ctx.fill();
  }
  function strokeLine(worldPts) {
    let pen = false;
    for (let i = 0; i + 1 < worldPts.length; i++) {
      let a = toCam(worldPts[i]), b = toCam(worldPts[i + 1]);
      if (a[2] < NEAR && b[2] < NEAR) { pen = false; continue; }
      if (a[2] < NEAR) { const u = (NEAR - a[2]) / (b[2] - a[2]); a = [a[0] + u * (b[0] - a[0]), a[1] + u * (b[1] - a[1]), NEAR]; pen = false; }
      if (b[2] < NEAR) { const u = (NEAR - b[2]) / (a[2] - b[2]); b = [b[0] + u * (a[0] - b[0]), b[1] + u * (a[1] - b[1]), NEAR]; }
      const [ax, ay] = scr(a), [bx, by] = scr(b);
      if (!pen) ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by); pen = b[2] > NEAR;
    }
  }

  // pointer: drag rotates, right-drag (or shift) pans, wheel zooms, a click picks a shut door
  let drag = null;
  canvas.addEventListener("contextmenu", (e) => e.preventDefault(), sig);
  canvas.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, y: e.clientY, pan: e.button === 2 || e.shiftKey, moved: false }; canvas.setPointerCapture(e.pointerId); }, sig);
  canvas.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    if (!drag.moved) { drag.moved = true; if (view === "follow") { view = "free"; el.querySelectorAll("[data-view]").forEach((b) => b.classList.remove("on")); } }
    drag.x = e.clientX; drag.y = e.clientY;
    if (drag.pan) {
      const s = cam.d / F, fx = -Math.sin(cam.yaw), fz = -Math.cos(cam.yaw);
      goal.tx = cam.tx -= dx * s * Math.cos(cam.yaw) - dy * s * fx;
      goal.tz = cam.tz -= -dx * s * Math.sin(cam.yaw) - dy * s * fz;
    } else {
      goal.yaw = cam.yaw -= dx * .006;
      goal.pitch = cam.pitch = Math.min(1.553, Math.max(.18, cam.pitch + dy * .005));
    }
  }, sig);
  canvas.addEventListener("pointerup", (e) => {
    const d = drag; drag = null;
    if (!d || d.moved) return;
    const r = canvas.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
    let best = null, bd = 18;
    for (const g of data.gates) {
      if (!isShut(g, t)) continue;
      const q = toCam([g.x, PANEL_H / 2, -g.y]);
      if (q[2] < NEAR) continue;
      const [sx, sy] = scr(q), dd = Math.hypot(sx - mx, sy - my);
      if (dd < bd) { bd = dd; best = g; }
    }
    if (best) { picked = best; panel.hidden = false; drawPanel(); }
  }, sig);
  canvas.addEventListener("wheel", (e) => { e.preventDefault(); goal.d = cam.d = Math.min(span * 3, Math.max(3, cam.d * Math.exp(e.deltaY * .0012))); }, { passive: false, ...sig });

  // time
  const tEnd = data.t_end;
  const bar = $(".timebar"), tlabel = $(".tlabel"), playBtn = $(".play"), speedSel = $(".speed");
  let t = data.focus.t_take - 5, playing = false, speed = +speedSel.value || 5, last = performance.now();
  bar.max = tEnd; bar.step = .5;
  const setPlaying = (p) => { playing = p; playBtn.textContent = p ? "❚❚ Pause" : "▶ Play"; };
  playBtn.onclick = () => setPlaying(!playing);
  bar.oninput = () => { t = +bar.value; };
  speedSel.onchange = () => { speed = +speedSel.value; };
  $(".jump").onclick = () => { t = data.focus.t_take - 5; setView("angled"); setPlaying(true); };
  const shown = chipsShown(el);
  el.querySelectorAll("[data-show]").forEach((b) => (b.onclick = () => { const q = b.dataset.show; shown[q] = !shown[q]; b.classList.toggle("off", !shown[q]); }));
  document.addEventListener("keydown", (e) => {
    if (e.target.closest && e.target.closest("input, select, textarea")) return;
    const r = viewer.getBoundingClientRect();
    if (r.bottom < 0 || r.top > window.innerHeight) return;
    if (e.code === "Space") { e.preventDefault(); setPlaying(!playing); }
    if (e.key === "1") setView("top");
    if (e.key === "2") setView("angled");
    if (e.key === "3") setView("follow", "colony");
    if (e.key === "4") setView("follow", "alone");
    if (e.key === "ArrowRight") t = Math.min(tEnd, t + 10);
    if (e.key === "ArrowLeft") t = Math.max(0, t - 10);
  }, sig);

  // door panel (as in the WebGL view)
  const panel = $(".door-panel"), strip = panel.querySelector("canvas");
  let picked = null;
  panel.querySelector(".x").onclick = () => { panel.hidden = true; picked = null; };
  function drawPanel() {
    if (!picked) return;
    const g = picked, fleet = (recs.colony.get(g.edge) || []).filter((r) => r[0] < t);
    const own = (recs.alone.get(g.edge) || []).filter((r) => r[0] < t && r[1] === data.focus.robot);
    const shutN = (a) => a.filter((r) => r[3]).length;
    panel.querySelector("h4").textContent = `${g.kind === "door" ? "Door" : "Obstacle zone"} (edge ${g.edge})`;
    panel.querySelector(".counts").innerHTML =
      `<b style="color:var(--colony)">Shared log</b> (COLONY run): ${fleet.length} readings, ${shutN(fleet)} shut<br>` +
      `<b style="color:var(--alone)">Robot ${data.focus.robot}'s own</b> (w/o fleet learning run): ${own.length} readings, ${shutN(own)} shut`;
    const d = Math.min(window.devicePixelRatio, 2), Wp = strip.clientWidth, Hp = strip.clientHeight;
    strip.width = Wp * d; strip.height = Hp * d;
    const c = strip.getContext("2d");
    c.setTransform(d, 0, 0, d, 0, 0); c.clearRect(0, 0, Wp, Hp);
    const L = 62, X = (q) => L + (Wp - L - 4) * (q / tEnd);
    c.font = "600 10.5px Inter, sans-serif"; c.textBaseline = "middle";
    const rows = [["Shared log", 14, "#1565c0"], ["Truth", 38, "#c62828"], [`Robot ${data.focus.robot} own`, 62, "#ef6c00"]];
    for (const [name, y, col] of rows) { c.fillStyle = col; c.fillText(name, 0, y); c.fillStyle = "#eceef1"; c.fillRect(L, y - 7, Wp - L - 4, 14); }
    c.fillStyle = "#c62828";
    for (const [a, b] of g.shut) if (a < t) c.fillRect(X(a), 32, Math.max(1, X(Math.min(b, t)) - X(a)), 12);
    const ticks = (arr, y) => { for (const r of arr) { c.fillStyle = r[3] ? "#1d1d1f" : "#a9adb3"; c.fillRect(X(r[0]) - .5, y - 7, 1.5, 14); } };
    ticks(fleet, 14); ticks(own, 62);
    c.fillStyle = "#1d1d1f"; c.fillRect(X(t) - .5, 4, 1.5, 68);
    c.fillStyle = "#86868b"; c.font = "500 10px Inter, sans-serif"; c.textBaseline = "alphabetic";
    for (let h = 0; h * 1800 <= tEnd; h++) { const q = h * 1800; c.fillText(h % 2 ? "" : `${q / 3600} h`, X(q) - 6, Hp - 2); }
  }

  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  let lastPanel = 0, alive = true;
  function frame(now) {
    if (!alive) return;
    try { step(now); } catch (err) { window.dispatchEvent(new CustomEvent("replay-error", { detail: err })); return; }
    requestAnimationFrame(frame);
  }
  function step(now) {
    const dt = Math.min(.1, (now - last) / 1000); last = now;
    if (playing) { t += dt * speed; if (t >= tEnd) { t = tEnd; setPlaying(false); } }
    bar.value = t; tlabel.textContent = clock(t, tEnd, data.focus.t_fig);
    const pos = {};
    for (const run of RUNS) pos[run] = tracks[run].map((tr) => tr.at(t));
    if (view === "follow") {
      const p = pos[followRun][data.focus.robot], h = tracks[followRun][data.focus.robot].heading;
      if (p) { goal.tx = p.x; goal.tz = -p.y; goal.yaw = Math.atan2(-Math.cos(h), Math.sin(h)); }
    }
    for (const k of ["tx", "tz", "pitch", "d"]) cam[k] += (goal[k] - cam[k]) * .12;
    cam.yaw += wrap(goal.yaw - cam.yaw) * .12;
    basis();

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#eef0f3"; ctx.fillRect(0, 0, W, H);
    for (const f of floors) fillPoly(f, "#fafaf8");
    for (const f of yards) fillPoly(f, yardStyle);
    ctx.lineWidth = 1; ctx.strokeStyle = "rgba(169,182,193,.75)"; ctx.beginPath();
    for (const pl of edgeLines) strokeLine(pl);
    ctx.stroke();
    ctx.lineWidth = 2.2; ctx.lineCap = "round"; ctx.lineJoin = "round";
    for (const run of RUNS) {
      if (!shown[run]) continue;
      ctx.strokeStyle = `#${C[run].toString(16).padStart(6, "0")}`; ctx.beginPath();
      strokeLine(tracks[run][data.focus.robot].trail(t, 240).map((v) => [v.x, .04, v.z]));
      ctx.stroke();
    }
    // everything that stands up, back to front
    const items = [];
    const faces = wallFaces.concat(...data.gates.filter((g) => isShut(g, t)).map((g) => g.faces));
    for (const f of faces) {
      const v = [C0[0] - f.c[0], C0[1] - f.c[1], C0[2] - f.c[2]];
      if (v[0] * f.n[0] + v[1] * f.n[1] + v[2] * f.n[2] <= 0) continue;          // facing away
      const z = toCam(f.c)[2];
      if (z < NEAR) continue;
      items.push({ z, draw: () => fillPoly(f.pts, shade(f.col, f.n, f.col === C.shut ? .95 : 1)) });
    }
    for (const run of RUNS) {
      if (!shown[run]) continue;
      pos[run].forEach((p, r) => {
        if (!p) return;
        const focus = r === data.focus.robot;
        if (!focus && !shown.others) return;
        const z = toCam([p.x, .25, -p.y])[2];
        if (z < NEAR) return;
        // at equal depth the robot in front (as in the WebGL view) is drawn last
        items.push({ z: z - 1e-3 * front(run, focus), draw: () => drawRobot(run, p, focus, tracks[run][r].heading) });
      });
    }
    const [gx, gy] = data.focus.goal, fz = toCam([gx, 1.1, -gy])[2];
    if (fz > NEAR) items.push({ z: fz, draw: () => drawFlag(gx, gy) });
    items.sort((a, b) => b.z - a.z);
    for (const it of items) it.draw();

    for (const run of RUNS) {
      const p = pos[run][data.focus.robot], lab = labels[run];
      const q = p && toCam([p.x, .9, -p.y]);
      const vis = shown[run] && q && q[2] > NEAR;
      lab.style.display = vis ? "block" : "none";
      if (vis) { const [sx, sy] = scr(q); lab.style.left = `${sx}px`; lab.style.top = `${sy}px`; }
    }
    if (picked && now - lastPanel > 150) { drawPanel(); lastPanel = now; }
  }
  function ellipseAt(x, y, h, rad, style, stroke) {
    const q = toCam([x, h, -y]);
    if (q[2] < NEAR) return;
    const [sx, sy] = scr(q), r = rad * F / q[2], sq = Math.max(.25, Math.abs(Math.sin(cam.pitch)));
    ctx.beginPath(); ctx.ellipse(sx, sy, r, r * sq, 0, 0, 2 * Math.PI);
    if (style) { ctx.fillStyle = style; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 2; ctx.stroke(); }
  }
  function drawRobot(run, p, focus, heading) {
    const col = rgb(C[run]), base = focus ? col : col.map((a) => Math.round(a + (255 - a) * .55)), R = .45;
    if (focus) ellipseAt(p.x, p.y, .03, .8, null, `rgb(${col})`);
    const b = toCam([p.x, 0, -p.y]), tp = toCam([p.x, .5, -p.y]);
    if (b[2] > NEAR && tp[2] > NEAR) {
      const [bx, by] = scr(b), [tx, ty] = scr(tp), r = R * F / tp[2];
      ctx.fillStyle = shade(base, [1, 0, 0]); ctx.fillRect(Math.min(bx, tx) - r, Math.min(by, ty), 2 * r, Math.abs(by - ty));
      ellipseAt(p.x, p.y, 0, R, shade(base, [1, 0, 0]));
    }
    ellipseAt(p.x, p.y, .5, R, `rgb(${base})`, "rgba(255,255,255,.9)");
    ellipseAt(p.x + .3 * Math.cos(heading), p.y + .3 * Math.sin(heading), .52, .09, "#ffffff");
  }
  function drawFlag(x, y) {
    const a = toCam([x, 0, -y]), b = toCam([x, 2.2, -y]), c = toCam([x, 1.55, -y]), d = toCam([x + 1, 1.875, -y]);
    if ([a, b, c, d].some((q) => q[2] < NEAR)) return;
    const [ax, ay] = scr(a), [bx, by] = scr(b), [cx, cy] = scr(c), [dx, dy] = scr(d);
    ctx.strokeStyle = "#444a52"; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
    ctx.fillStyle = `#${C.flag.toString(16)}`; ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(cx, cy); ctx.lineTo(dx, dy); ctx.closePath(); ctx.fill();
  }
  requestAnimationFrame(frame);
  setPlaying(!opts.paused);
  return {
    map: data.map, seek: (q) => { t = q; }, setView, setPlaying,
    pick: (edge) => { picked = data.gates.find((g) => g.edge === edge) || null; panel.hidden = !picked; drawPanel(); },
    state: () => ({ view, run: followRun }),
    destroy() {
      alive = false; ac.abort(); ro.disconnect();
      Object.values(labels).forEach((l) => l.remove());
      panel.hidden = true;
      canvas.replaceWith(canvas.cloneNode(false));
    },
  };
}

window.startReplay = startReplay;
window.loadColonyData = loadColonyData;
})();
