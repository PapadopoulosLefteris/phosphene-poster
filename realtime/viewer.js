// Replay of one recorded scan with only the realtime layer: at every moment the 3D view holds the newest
// camera frame alone (its depth image as dots, placed by the frame's pose and coloured from its photo), with
// no scan built up underneath. Shared by room.html, navigation.html and moving.html. Each page loads its
// recording (window.REPLAY and window.LIVE, written by tools/build_live.py) and its settings (window.PAGE)
// before this module runs.
//
// PAGE: { start: seconds to begin the clip at (default 0),
//         line: draw the path line the server sent to the phone (default false),
//         autoplay: start playing once the scan is loaded and loop until paused (default true),
//         follow: true starts with "Follow the phone" on, for walks too long to frame whole (default off),
//         track: false hides the yellow track of the phone on the floor (default shown),
//         dot: how many depth pixels wide each dot is drawn (default 1.6, as the live Monitor's frame layer),
//         view: "fit" frames the whole finished scan from above (default), "phone" looks over the phone's shoulder at the clip start,
//         foot: optional (REPLAY, facts) => text for an element with id foot,
//         phos: optional { src: "data/phos/<recording>", modes: [[mode, button label], ...] }, phosphene videos
//               <src>_<mode>.mp4 (tools/phosphene_videos.py) shown in the #phos panel in step with the replay,
//         camVideo: optional "data/cam/<recording>.mp4" (tools/camera_video.py), the camera feed as a video instead of
//               REPLAY.photos, for recordings with too many frames to ship as pictures }
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

const D = window.REPLAY, P = Object.assign({ start: 0, line: false, autoplay: true, dot: 1.6 }, window.PAGE || {});
const F = D.frames, L = P.line ? (D.lines || []) : [], FY = D.floor_y, PH = D.photos || [];
const LV = window.LIVE, LF = LV.f;
const $ = id => document.getElementById(id);
if (P.follow) $("follow").checked = true;
const lastAtOrBefore = (arr, t) => { let lo = -1, hi = arr.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (arr[m][0] <= t) lo = m; else hi = m - 1; } return lo; };
const put = (id, text) => { const e = $(id); if (e) e.textContent = text; };
let pal = {};
const css = n => pal[n] ??= getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const T0 = Math.max(0, P.start), T1 = F[F.length - 1][0];
const dist = [0];
for (let i = 1; i < F.length; i++) dist.push(dist[i - 1] + Math.hypot(F[i][1] - F[i - 1][1], F[i][2] - F[i - 1][2]));
const [X0, X1, Z0, Z1] = D.view;
const COL = { person: "#ff2bd6", ok: "#39ff14", short: "#ff8a00", track: "#ffe600", edge: "#000000" };

const CV = $("camv");
if (P.camVideo && CV) { CV.src = P.camVideo; CV.hidden = false; $("cam").hidden = true;
  CV.addEventListener("loadedmetadata", () => syncVideos(), { once: true }); }
else if ($("cam") && !PH.length) $("cam").parentElement.hidden = true;
if (matchMedia("(pointer: coarse)").matches) put("hint", "Drag to turn, pinch to zoom, two fingers to move");

const cv = $("map");
THREE.ColorManagement.enabled = false;
const renderer = new THREE.WebGLRenderer({ canvas: cv, antialias: true, preserveDrawingBuffer: true });
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 200);
const controls = new OrbitControls(camera, cv);
controls.screenSpacePanning = true; controls.maxPolarAngle = Math.PI * 0.49;
// the box the default view frames: the floor rectangle until the scan is loaded, then the finished scan itself
let box = D.box ? new THREE.Box3(new THREE.Vector3(...D.box[0]), new THREE.Vector3(...D.box[1]))
                : new THREE.Box3(new THREE.Vector3(X0, FY, Z0), new THREE.Vector3(X1, FY + 0.5, Z1));
function resetView() {
  if (P.view === "phone") {
    const f = F[Math.max(0, lastAtOrBefore(F, T0))], a = f[3] * Math.PI / 180, fx = -Math.sin(a), fz = -Math.cos(a);
    controls.target.set(f[1] + fx * 1.8, FY + 0.3, f[2] + fz * 1.8);
    camera.position.set(f[1] - fx * 2.4, f[4] + 2.2, f[2] - fz * 2.4);
  } else {
    const c = box.getCenter(new THREE.Vector3()), r = box.getSize(new THREE.Vector3()).length() / 2;
    const half = Math.min(camera.fov / 2, THREE.MathUtils.radToDeg(Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect)));
    const d = r / Math.sin(THREE.MathUtils.degToRad(half)) * (PHONE.matches ? 0.75 : 1);   // closer on a phone's small view
    controls.target.copy(c);
    camera.position.copy(c).add(new THREE.Vector3(0, 0.8, 0.6).multiplyScalar(d));
  }
  controls.update(); render();
}
// phones: one screen, the 3D view takes whatever height the layout leaves it (style.css), no scrolling
const PHONE = matchMedia("(max-width: 820px)");
function size() {
  const w = cv.parentElement.clientWidth || 760;
  const h = PHONE.matches ? Math.max(160, cv.parentElement.clientHeight) : Math.round(Math.max(300, Math.min(w * 0.8, 720)));
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2)); renderer.setSize(w, h, false);
  cv.style.height = PHONE.matches ? "100%" : h + "px";
  camera.aspect = w / h; camera.updateProjectionMatrix();
}

// the realtime layer: one dot per depth pixel of the newest frame, placed by the frame's pose in the vertex
// shader and coloured from the frame's photo (the live Monitor's LiveFrameLayer, without a scan under it)
let livePts = null;
const lu = { uDepth: { value: null }, uPhoto: { value: null }, uPose: { value: new THREE.Matrix4() },
             uK: { value: new THREE.Vector4() }, uSize: { value: new THREE.Vector2(LV.w, LV.h) }, uScale: { value: 1 }, uDot: { value: P.dot } };
const depthTex = new THREE.DataTexture(new Float32Array(LV.w * LV.h), LV.w, LV.h, THREE.RedFormat, THREE.FloatType);
depthTex.minFilter = depthTex.magFilter = THREE.NearestFilter;
lu.uDepth.value = depthTex;
{
  const pos = new Float32Array(LV.w * LV.h * 3);
  for (let v = 0, i = 0; v < LV.h; v++) for (let u = 0; u < LV.w; u++, i += 3) { pos[i] = u; pos[i + 1] = v; }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  const pts = new THREE.Points(g, new THREE.ShaderMaterial({ uniforms: lu, vertexShader: `
    uniform sampler2D uDepth; uniform mat4 uPose; uniform vec4 uK; uniform vec2 uSize; uniform float uScale; uniform float uDot;
    varying vec2 vUv;
    void main() {
      vUv = (position.xy + 0.5) / uSize;
      float d = texture2D(uDepth, vUv).r;
      vec3 c = vec3((position.x - uK.z) / uK.x * d, (position.y - uK.w) / uK.y * d, d);
      vec4 mv = viewMatrix * (uPose * vec4(c.x, -c.y, -c.z, 1.0));
      gl_Position = d > 0.0 ? projectionMatrix * mv : vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = max(1.5, uDot * d / uK.x * uScale / -mv.z);
    }`, fragmentShader: `
    uniform sampler2D uPhoto; varying vec2 vUv;
    void main() { gl_FragColor = vec4(texture2D(uPhoto, vUv).rgb, 1.0); }` }));
  pts.frustumCulled = false;
  const sz = new THREE.Vector2();
  pts.onBeforeRender = r => { lu.uScale.value = r.getDrawingBufferSize(sz).y * 0.5 / Math.tan(camera.fov * Math.PI / 360); };
  scene.add(pts); livePts = pts;
}
// the stable layer, only on pages whose data carries REPLAY.cloud: per cell its index, colour, and the tenths
// of a second it appeared and was erased (65535 = kept), as the poster site's tools/build_replay.py writes it
const uT = { value: 0 };
let scanPts = null;
async function loadCloud() {
  const C = D.cloud, n = C.n, bin = Uint8Array.from(atob(C.gz), ch => ch.charCodeAt(0));
  const b = new Uint8Array(await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  const ki = new Int16Array(b.slice(0, 6 * n).buffer), rgb = b.slice(6 * n, 9 * n);
  const on = new Uint16Array(b.slice(9 * n, 11 * n).buffer), off = new Uint16Array(b.slice(11 * n, 13 * n).buffer);
  const pos = new Float32Array(3 * n), tOn = new Float32Array(n), tOff = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    for (let a = 0; a < 3; a++) pos[3 * i + a] = C.o[a] + (ki[3 * i + a] + 0.5) * D.vox;
    tOn[i] = on[i] / 10; tOff[i] = off[i] === 65535 ? 1e9 : off[i] / 10;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.BufferAttribute(rgb, 3, true));
  g.setAttribute("tOn", new THREE.BufferAttribute(tOn, 1));
  g.setAttribute("tOff", new THREE.BufferAttribute(tOff, 1));
  const mat = new THREE.PointsMaterial({ size: D.vox * 1.1 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)), sizeAttenuation: true, vertexColors: true });
  mat.onBeforeCompile = sh => {
    sh.uniforms.uT = uT;
    sh.vertexShader = "attribute float tOn; attribute float tOff; uniform float uT;\n" +
      sh.vertexShader.replace("#include <project_vertex>", `#include <project_vertex>
        if (uT < tOn || uT >= tOff) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);`);
  };
  scanPts = new THREE.Points(g, mat); scanPts.frustumCulled = false;
  scene.add(scanPts);
  for (const [id, obj] of [["show-scan", scanPts], ["show-frame", livePts]]) {
    const c = $(id); if (!c) continue;
    obj.visible = c.checked; c.addEventListener("change", () => { obj.visible = c.checked; render(); });
  }
}
let chunks = null, liveWant = -1, liveShown = -1, liveBusy = false, liveDots = 0;
async function loadLive() {
  let got = 0;
  chunks = await Promise.all(LV.files.map(async ([name, bytes]) => {
    const r = await fetch("data/live/" + name);
    if (!r.ok) throw new Error(name + " " + r.status);
    const b = await pngBytes(new Uint8Array(await r.arrayBuffer()), bytes);
    put("loading", `Loading the scan ${Math.round(++got / LV.files.length * 100)} %`);
    return b;
  }));
}
const inflate = (...parts) => new Response(new Blob(parts).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer();
// the first `n` pixels of a grey 8-bit PNG with unfiltered rows (tools/build_live.py), read from the file itself
async function pngBytes(file, n) {
  const dv = new DataView(file.buffer), idat = [];
  let w = 0;
  for (let o = 8; o < file.length;) {
    const len = dv.getUint32(o), type = String.fromCharCode(...file.subarray(o + 4, o + 8));
    if (type === "IHDR") w = dv.getUint32(o + 8);
    if (type === "IDAT") idat.push(file.subarray(o + 8, o + 8 + len));
    o += 12 + len;
  }
  const raw = new Uint8Array(await inflate(...idat)), out = new Uint8Array(n);
  for (let r = 0, k = 0; k < n; r++, k += w) out.set(raw.subarray(r * (w + 1) + 1, r * (w + 1) + 1 + Math.min(w, n - k)), k);
  return out.buffer;
}
async function decode(i) {
  const r = LF[i], buf = chunks[r[1]];
  const [raw, bmp] = await Promise.all([inflate(new Uint8Array(buf, r[2], r[3])),
    createImageBitmap(new Blob([new Uint8Array(buf, r[2] + r[3], r[4])], { type: "image/jpeg" }))]);
  const d = new Int16Array(raw), m = depthTex.image.data, s = LV.mm / 1000;
  let n = 0;
  for (let y = 0, k = 0; y < LV.h; y++) { let a = 0; for (let x = 0; x < LV.w; x++, k++) { a += d[k]; m[k] = a * s; if (a > 0) n++; } }
  depthTex.needsUpdate = true;
  const old = lu.uPhoto.value, tex = new THREE.Texture(bmp);
  tex.flipY = false; tex.minFilter = tex.magFilter = THREE.LinearFilter; tex.generateMipmaps = false; tex.needsUpdate = true;
  lu.uPhoto.value = tex;
  if (old) { old.image?.close?.(); old.dispose(); }
  lu.uK.value.set(r[5], r[6], r[7], r[8]);
  lu.uPose.value.set(r[9], r[10], r[11], r[12], r[13], r[14], r[15], r[16], r[17], r[18], r[19], r[20], 0, 0, 0, 1);
  liveShown = i; liveDots = n;
  render(); put("r-n", n.toLocaleString("en") + " dots");
}
// shows frame i as soon as it is decoded; while one decodes, only the newest request is kept
async function wantLive(i) {
  liveWant = i;
  if (liveBusy || !chunks) return;
  liveBusy = true;
  try { while (liveWant !== liveShown) await decode(liveWant); } finally { liveBusy = false; }
}

// a flat strip `w` wide over the floor through [x, y, z] points, with round joints
const DISC = 10, PER_SEG = 6 + DISC * 3;
function strip(pts, w, lift) {
  const out = new Float32Array(Math.max(0, pts.length - 1) * PER_SEG * 3);
  let k = 0; const h = w / 2;
  const add = (x, y, z) => { out[k++] = x; out[k++] = y + lift; out[k++] = z; };
  const disc = (x, y, z) => { for (let d = 0; d < DISC; d++) { const a0 = d / DISC * 2 * Math.PI, a1 = (d + 1) / DISC * 2 * Math.PI;
    add(x, y, z); add(x + h * Math.cos(a1), y, z + h * Math.sin(a1)); add(x + h * Math.cos(a0), y, z + h * Math.sin(a0)); } };
  for (let j = 0; j + 1 < pts.length; j++) {
    const [ax, ay, az] = pts[j], [bx, by, bz] = pts[j + 1], len = Math.hypot(bx - ax, bz - az) || 1;
    const nx = -(bz - az) / len * h, nz = (bx - ax) / len * h;
    add(ax + nx, ay, az + nz); add(ax - nx, ay, az - nz); add(bx + nx, by, bz + nz);
    add(bx + nx, by, bz + nz); add(ax - nx, ay, az - nz); add(bx - nx, by, bz - nz);
    disc(bx, by, bz);
  }
  return out;
}
const flat = (color, opacity = 1) => new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, side: THREE.DoubleSide, depthTest: false });
const onTop = (mesh, order) => { mesh.renderOrder = order; scene.add(mesh); return mesh; };
const edgeMat = flat(COL.edge);

const trackPts = F.map(f => [f[1], FY, f[2]]);
const trackGeom = new THREE.BufferGeometry(), trackEdge = new THREE.BufferGeometry();
trackGeom.setAttribute("position", new THREE.BufferAttribute(strip(trackPts, 0.06, 0.05), 3));
trackEdge.setAttribute("position", new THREE.BufferAttribute(strip(trackPts, 0.11, 0.05), 3));
onTop(new THREE.Mesh(trackEdge, edgeMat), 4);
onTop(new THREE.Mesh(trackGeom, flat(COL.track)), 6);
if (P.track === false)                    // no yellow track on this page: empty the strips, the lines above stay as they are
  for (const g of [trackGeom, trackEdge]) g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(0), 3));

const lineGeom = new THREE.BufferGeometry(), lineEdge = new THREE.BufferGeometry(), lineMat = flat(COL.ok);
onTop(new THREE.Mesh(lineEdge, edgeMat), 3);
onTop(new THREE.Mesh(lineGeom, lineMat), 5);
let lineIdx = -2;

const walker = new THREE.Group(); scene.add(walker);
walker.visible = P.view !== "phone";             // over the shoulder the camera is the phone, the marker would only block the view
const onFloor = geo => geo.rotateX(-Math.PI / 2);
const bodyMat = flat(COL.person), rimMat = flat("#ffffff"), fanMat = flat(COL.person, 0.3);
const part = (geo, mat, order) => { const m = new THREE.Mesh(geo, mat); m.renderOrder = order; walker.add(m); return m; };
part(onFloor(new THREE.CircleGeometry(1.6, 24, Math.PI / 2 - Math.PI / 6, Math.PI / 3)), fanMat, 7);
part(onFloor(new THREE.RingGeometry(D.body_r + 0.02, D.body_r + 0.045, 32)), edgeMat, 8);
part(onFloor(new THREE.RingGeometry(D.body_r, D.body_r + 0.02, 32)), rimMat, 9);
part(onFloor(new THREE.CircleGeometry(D.body_r, 32)), bodyMat, 9);
const pole = part(new THREE.CylinderGeometry(0.05, 0.05, 1, 10), edgeMat, 10);
const poleIn = part(new THREE.CylinderGeometry(0.03, 0.03, 1, 10), bodyMat, 11);
const head = part(new THREE.SphereGeometry(0.12, 16, 12), edgeMat, 10);
const headIn = part(new THREE.SphereGeometry(0.09, 16, 12), bodyMat, 11);

function render() { renderer.render(scene, camera); }
let pending = false;
controls.addEventListener("change", () => { if (!pending) { pending = true; requestAnimationFrame(() => { pending = false; render(); }); } });
$("view-reset").addEventListener("click", () => { $("follow").checked = false; resetView(); });

const lenOf = w => { let s = 0; for (let j = 1; j < w.length; j++) s += Math.hypot(w[j][0] - w[j - 1][0], w[j][2] - w[j - 1][2]); return s; };

let cur = T0, playing = false, last = 0, prevW = null, camIdx = -1;
function show(t) {
  cur = Math.max(T0, Math.min(T1, t)); uT.value = cur;
  wantLive(Math.max(0, lastAtOrBefore(LF, cur)));
  const i = Math.max(0, lastAtOrBefore(F, cur)), f = F[i];
  trackGeom.setDrawRange(0, i * PER_SEG); trackEdge.setDrawRange(0, i * PER_SEG);
  const n = F[Math.min(i + 1, F.length - 1)], u = n[0] > f[0] ? Math.max(0, Math.min(1, (cur - f[0]) / (n[0] - f[0]))) : 0;
  const turn = ((n[3] - f[3] + 540) % 360) - 180;
  const wx = f[1] + u * (n[1] - f[1]), wz = f[2] + u * (n[2] - f[2]), wy = f[4] + u * (n[4] - f[4]);
  const h = Math.max(0.3, wy - FY);
  walker.position.set(wx, FY + 0.06, wz);
  walker.rotation.y = (f[3] + u * turn) * Math.PI / 180;
  for (const p of [pole, poleIn]) { p.scale.y = h; p.position.y = h / 2; }
  for (const p of [head, headIn]) p.position.y = h;
  const li = lastAtOrBefore(L, cur), ln = li >= 0 ? L[li] : null;
  if (li !== lineIdx) {
    lineIdx = li;
    const w = ln && ln[1] !== "no_floor" ? ln[2] : [];
    lineGeom.setAttribute("position", new THREE.BufferAttribute(strip(w, 2 * D.body_r, 0.03), 3));
    lineEdge.setAttribute("position", new THREE.BufferAttribute(strip(w, 2 * D.body_r + 0.06, 0.03), 3));
    lineGeom.computeBoundingSphere(); lineEdge.computeBoundingSphere();
    lineMat.color.set(ln && ln[1] === "ok" ? COL.ok : COL.short);
  }
  if ($("follow").checked) {
    if (!prevW) { controls.target.set(wx, FY, wz); camera.position.set(wx, FY + 4.5, wz + 3); }
    else { const off = new THREE.Vector3(wx - prevW.x, 0, wz - prevW.z); controls.target.add(off); camera.position.add(off); }
    controls.update();
  }
  prevW = $("follow").checked ? { x: wx, z: wz } : null;
  render();
  put("r-t", (cur - T0).toFixed(1) + " s");
  put("r-d", (dist[i] - dist[Math.max(0, lastAtOrBefore(F, T0))]).toFixed(1) + " m");
  put("r-h", (wy - FY).toFixed(2) + " m");
  const s = $("r-s");
  if (s) {
    if (!ln) { s.textContent = "none yet"; s.className = "state-off"; put("r-l", "-"); }
    else {
      s.textContent = { ok: "clear ahead", blocked: "cut short", no_floor: "no floor in view" }[ln[1]] || ln[1];
      s.className = ln[1] === "ok" ? "state-ok" : ln[1] === "blocked" ? "state-warn" : "state-off";
      put("r-l", ln[1] === "no_floor" ? "-" : lenOf(ln[2]).toFixed(2) + " m");
    }
  }
  if (PH.length && $("cam")) {
    const k = Math.max(0, lastAtOrBefore(PH, cur));
    if (k !== camIdx) { camIdx = k; $("cam").src = "data:image/jpeg;base64," + PH[k][1]; }
  }
  put("clock", `${(cur - T0).toFixed(1)} / ${(T1 - T0).toFixed(1)} s`);
  syncVideos();
  $("scrub").value = Math.round((cur - T0) / (T1 - T0) * 1000);
}

// phosphene view: one video per mode, frame k at k / fps s of the recording; kept in step with the replay clock
const PV = $("phos");
if (PV && !P.phos) PV.closest(".phos").hidden = true;
if (PV && P.phos) {
  const box = $("phos-modes");
  P.phos.modes.forEach(([mode, label], i) => {
    const b = document.createElement("button"); b.type = "button"; b.textContent = label; b.dataset.mode = mode;
    b.addEventListener("click", () => setMode(mode));
    box.appendChild(b);
  });
  setMode(P.phos.modes[0][0]);
}
function setMode(mode) {
  for (const b of $("phos-modes").children) b.setAttribute("aria-pressed", b.dataset.mode === mode);
  PV.src = `${P.phos.src}_${mode}.mp4`;
  PV.addEventListener("loadedmetadata", () => { PV.currentTime = cur; syncVideos(); }, { once: true });
}
// keeps the camera and phosphene videos on the replay clock (their time 0 is the recording's first pose)
function syncVideos() {
  for (const v of [P.phos ? PV : null, P.camVideo ? CV : null]) {
    if (!v || v.readyState < 1) continue;
    const want = Math.min(cur, v.duration || cur);
    if (playing) {
      v.playbackRate = +$("rate").value;
      if (v.paused) v.play().catch(() => {});
      if (Math.abs(v.currentTime - want) > 0.25) v.currentTime = want;
    } else {
      if (!v.paused) v.pause();
      if (Math.abs(v.currentTime - want) > 0.03) v.currentTime = want;
    }
  }
}
function loop(now) {
  if (!playing) return;
  const dt = last ? (now - last) / 1000 : 0; last = now;
  const next = cur + dt * +$("rate").value;
  show(next > T1 ? T0 + (next - T1) : next);          // loops back to the start, so the replay runs on its own
  requestAnimationFrame(loop);
}
function play() {
  if (cur >= T1) cur = T0;
  playing = true; last = 0; put("play", "Pause"); requestAnimationFrame(loop);
}
$("play").addEventListener("click", () => { if (playing) { playing = false; put("play", "Play"); syncVideos(); } else play(); });
$("scrub").addEventListener("input", e => { playing = false; put("play", "Play"); show(T0 + (T1 - T0) * e.target.value / 1000); });
$("follow").addEventListener("change", () => { prevW = null; show(cur); });

// marks over the timeline where the line started being cut short
const tk = $("ticks"); let wasShort = false;
if (tk) L.forEach(l => { const sh = l[1] !== "ok"; if (sh && !wasShort && l[0] >= T0) { const m = document.createElement("i"); m.style.left = ((l[0] - T0) / (T1 - T0) * 100) + "%"; tk.appendChild(m); } wasShort = sh; });

scene.background = new THREE.Color(css("--panel"));
size(); resetView(); show(T0);
let rt; window.addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(() => { size(); show(cur); }, 120); });
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { pal = {}; scene.background = new THREE.Color(css("--panel")); render(); });

Promise.all([loadLive(), D.cloud ? loadCloud() : null]).then(() => {
  $("loading").hidden = true;
  show(cur);
  if (P.autoplay && !matchMedia("(prefers-reduced-motion: reduce)").matches) play();
}).catch(err => { put("loading", "This browser could not open the scan (" + err.message + ")"); });

// inside the overview page's frame, links to the other pages are handed to it
if (window.parent !== window) document.addEventListener("click", e => {
  const a = e.target.closest("a[href]");
  if (a) { e.preventDefault(); window.parent.postMessage({ go: a.getAttribute("href") }, "*"); }
});
