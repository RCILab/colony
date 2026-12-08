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
  constructor(kf) {
    this.t = Float64Array.from(kf, (k) => k[0]);
    this.x = Float32Array.from(kf, (k) => k[1]);
    this.y = Float32Array.from(kf, (k) => k[2]);
    this.heading = 0;
  }
  at(t) {
    const n = this.t.length;
    if (!n) return null;
    let i = lowerIndex(this.t, t);
    if (i < 0) return { x: this.x[0], y: this.y[0] };
    if (i >= n - 1) return { x: this.x[n - 1], y: this.y[n - 1] };
    const u = (t - this.t[i]) / Math.max(1e-6, this.t[i + 1] - this.t[i]);
    const x = this.x[i] + u * (this.x[i + 1] - this.x[i]), y = this.y[i] + u * (this.y[i + 1] - this.y[i]);
    // heading: direction of travel over the next metre of the path (kept when standing)
    for (let j = i + 1; j < Math.min(n, i + 12); j++) {
      const dx = this.x[j] - x, dy = this.y[j] - y;
      if (dx * dx + dy * dy > 0.04) { this.heading = Math.atan2(dy, dx); break; }
    }
    return { x, y };
  }
  trail(t, span) {                       // points of the path in [t - span, t]
    const out = [];
    const i0 = Math.max(0, lowerIndex(this.t, t - span)), i1 = lowerIndex(this.t, t);
    for (let i = i0; i <= i1 && i >= 0; i++) out.push(P(this.x[i], this.y[i], 0.04));
    const now = this.at(t);
    if (now) out.push(P(now.x, now.y, 0.04));
    return out;
  }
}

async function startReplay(el, opts = {}) {
  const $ = (s) => el.querySelector(s);
  const loading = $(".loading");
  loading.textContent = "Loading the runs…";
  loading.style.display = "flex";
  const [data] = await Promise.all([loadMap(MAPS[opts.map] ? opts.map : "clinic"), loadThree()]);
  if (opts.isCurrent && !opts.isCurrent()) return null;         // another building was chosen meanwhile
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
  for (const g of data.gates) {
    const mat = new THREE.MeshStandardMaterial({ color: C.shut, transparent: true, opacity: .92 });
    const m = new THREE.Mesh(panelGeo, mat);
    m.position.copy(P(g.x, g.y, PANEL_H / 2));
    m.rotation.y = g.yaw;
    m.scale.x = g.w;
    m.userData.gate = g;
    g.starts = g.shut.map((s) => s[0]);
    gateMeshes.push(m);
    scene.add(m);
  }
  const isShut = (g, t) => { const i = lowerIndex(g.starts, t); return i >= 0 && t < g.shut[i][1]; };

  // robots
  const robots = {}, labels = {};
  const bodyGeo = new THREE.CylinderGeometry(.45, .45, .5, 24), noseGeo = new THREE.BoxGeometry(.36, .12, .16);
  const ringGeo = new THREE.RingGeometry(.7, .9, 32);
  for (const run of RUNS) {
    robots[run] = data.runs[run].tracks.map((kf, k) => {
      const focus = k === data.focus.robot;
      const grp = new THREE.Group();
      const col = new THREE.Color(C[run]);
      const mat = new THREE.MeshStandardMaterial({ color: focus ? col : col.clone().lerp(new THREE.Color(0xffffff), .55), roughness: .5 });
      const body = new THREE.Mesh(bodyGeo, mat);
      body.position.y = .25;
      const nose = new THREE.Mesh(noseGeo, new THREE.MeshStandardMaterial({ color: 0xffffff }));
      nose.position.set(.28, .52, 0);
      grp.add(body, nose);
      if (focus) {
        const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: C[run], side: THREE.DoubleSide }));
        ring.rotation.x = -Math.PI / 2;
        ring.position.y = .03;
        grp.add(ring);
      }
      scene.add(grp);
      return { grp, track: new Track(kf), focus };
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
  for (const g of data.gates) { g.starts = g.shut.map((q) => q[0]); g.faces = box(g.x, g.y, g.w, .08, PANEL_H, g.yaw, rgb(C.shut)); }
  const isShut = (g, t) => { const i = lowerIndex(g.starts, t); return i >= 0 && t < g.shut[i][1]; };
  const floors = data.floors.map((poly) => poly.map(([x, y]) => [x, 0, -y]));
  const yards = (data.yards || []).map((poly) => poly.map(([x, y]) => [x, 0, -y]));
  const yardStyle = `#${C.yard.toString(16).padStart(6, "0")}`;
  const edgeLines = data.edges.map((pl) => pl.map(([x, y]) => [x, .02, -y]));
  const tracks = {};
  for (const run of RUNS) tracks[run] = data.runs[run].tracks.map((kf) => new Track(kf));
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
        items.push({ z, draw: () => drawRobot(run, p, focus, tracks[run][r].heading) });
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
