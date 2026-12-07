// episode.js — Data-driven 3D story player for claude-3d-animated-shorts.
// Reads /episodes/<ep>/storyboard.json and /episodes/<ep>/timing.json (optional).
// Exposes window.DUR, window.frame(t), window.ready for engine/render.cjs.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { makeStickRig } from './stickrig.js';
import { makePost } from './post.js';

const Q = new URLSearchParams(location.search);
const WW = +(Q.get('w') || 1080);
const HH = +(Q.get('h') || 1920);
const EP = Q.get('ep') || 'demo';

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const eio = x => { x = clamp(x); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
const lerp = (a, b, k) => a + (b - a) * k;
const V = (x, y, z) => new THREE.Vector3(x, y, z);

const getJSON = async u => {
  try {
    const r = await fetch(u);
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
};

const SB = await getJSON(`/episodes/${EP}/storyboard.json`);
if (!SB) throw new Error(`Missing /episodes/${EP}/storyboard.json`);
const TIMING = await getJSON(`/episodes/${EP}/timing.json`);

const LINES_MAP = new Map();
const ALL_WORDS = [];
if (TIMING && Array.isArray(TIMING.lines)) {
  for (const l of TIMING.lines) {
    LINES_MAP.set(l.id, l);
    for (const w of (l.words || [])) ALL_WORDS.push({ ...w, lineId: l.id });
  }
}
for (let i = 0; i < ALL_WORDS.length; i++) {
  const nx = ALL_WORDS[i + 1];
  ALL_WORDS[i].e = nx ? Math.min(ALL_WORDS[i].t + 0.5, nx.t) : ALL_WORDS[i].t + 0.45;
}

const isTalking = (lineId, t) => {
  if (!lineId) return false;
  const line = LINES_MAP.get(lineId);
  if (!line) return Math.sin(t * 14) > 0;
  return (line.words || []).some((w, idx, arr) => {
    const end = idx + 1 < arr.length ? Math.min(w.t + 0.42, arr[idx + 1].t) : line.end;
    return t >= w.t && t < w.t + Math.max(0.09, (end - w.t) * 0.65);
  });
};

// ---------- renderer, camera, lights, post ----------
const canvas = document.createElement('canvas');
canvas.width = WW;
canvas.height = HH;
document.body.appendChild(canvas);

const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true });
renderer.setSize(WW, HH, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, WW / HH, 0.03, 6000);
const hemi = new THREE.HemisphereLight('#cfe4ff', '#8fb86a', 1.25);
scene.add(hemi);
const sun = new THREE.DirectionalLight('#ffd29a', 2.6);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.0005;
sun.shadow.normalBias = 0.02;
scene.add(sun, sun.target);
const SUNDIR = V(0.35, 0.5, -0.75).normalize();

const SR = await makeStickRig(scene, './assets/rigs/Xbot.glb');
SR.setInkRes(WW, HH);

const SET_NAME = SB.set || 'office';
let W_OUTDOOR = null;
if (SET_NAME === 'outdoor') {
  const { buildWorld } = await import('./world.js');
  W_OUTDOOR = buildWorld(scene, SR);
}

const post = makePost({ renderer, scene, camera, W: WW, H: HH });
const U = post.grade.uniforms;
post.bloomPass.threshold = 0.95;
post.bloomPass.strength = 0.3;

const LOOKS = {
  cinematic: { exp: 0.42, sat: 1.20, warm: 0.07, teal: 0.0, con: 1.22, vig: 0.55, sun: '#ffd29a', si: 2.6, hemi: 0.32, hemiCol: '#9fb4e0', groundCol: '#7d6954', dir: V(0.35, 0.5, -0.75) },
  bright:    { exp: 0.72, sat: 1.15, warm: 0.03, teal: 0.0, con: 1.14, vig: 0.82, sun: '#fff0d8', si: 2.2, hemi: 0.55, hemiCol: '#fff3e2', groundCol: '#b89a78', dir: V(-0.45, 0.8, 0.45) },
  dusk:      { exp: 0.65, sat: 1.05, warm: 0.14, teal: 0.2, con: 1.12, vig: 0.65, sun: '#ffaf80', si: 2.6, hemi: 1.15, hemiCol: '#a08fa6', groundCol: '#8a6f62', dir: V(-0.72, 0.2, 0.62) },
  outdoor:   { exp: 1.00, sat: 1.12, warm: 0.02, teal: 0.0, con: 1.05, vig: 0.82, sun: '#fff7e6', si: 3.0, hemi: 1.45, hemiCol: '#cfe4ff', groundCol: '#8fb86a', dir: V(-0.45, 0.8, 0.45) },
};

function applyLook(name) {
  const l = LOOKS[name] || LOOKS[SET_NAME === 'outdoor' ? 'outdoor' : 'cinematic'];
  renderer.toneMappingExposure = l.exp;
  U.uSat.value = l.sat;
  U.uWarm.value = l.warm;
  U.uTeal.value = l.teal;
  U.uCon.value = l.con;
  U.uVig.value = l.vig;
  U.uMul.value.set(1, 1, 1);
  sun.color.set(l.sun);
  sun.intensity = l.si;
  hemi.intensity = l.hemi;
  hemi.color.set(l.hemiCol);
  hemi.groundColor.set(l.groundCol);
  SUNDIR.copy(l.dir).normalize();
}

// ---------- face decals (matching SKILL.md RicksClips style) ----------
const IK = '#17141a', WH = '#fbf7ef', PU = '#17141a';
const EX = 82, LW = 26;
const dots = (g, px = 0, py = 0, r = 1) => {
  g.fillStyle = IK;
  for (const sd of [-1, 1]) {
    g.beginPath(); g.ellipse(sd * EX + px * 20, py * 20, 24 * r, 30 * r, 0, 0, 7); g.fill();
  }
};
const ringEyes = (g, pr = 20) => {
  for (const sd of [-1, 1]) {
    g.fillStyle = WH; g.strokeStyle = IK; g.lineWidth = 20;
    g.beginPath(); g.ellipse(sd * EX, -6, 68, 82, 0, 0, 7); g.fill(); g.stroke();
    g.fillStyle = PU; g.beginPath(); g.arc(sd * EX, 0, pr, 0, 7); g.fill();
  }
};
const lidEyes = g => {
  for (const sd of [-1, 1]) {
    g.save(); g.beginPath(); g.rect(sd * EX - 60, -78, 120, 120); g.clip();
    g.fillStyle = IK; g.beginPath(); g.ellipse(sd * EX + 3, -70, 27, 32, 0, 0, 7); g.fill(); g.restore();
    g.strokeStyle = IK; g.lineWidth = 14;
    g.beginPath(); g.moveTo(sd * EX - 36, -78); g.quadraticCurveTo(sd * EX, -84, sd * EX + 38, -76); g.stroke();
  }
};
const happyEyes = g => {
  g.strokeStyle = IK; g.lineWidth = 30;
  for (const sd of [-1, 1]) { g.beginPath(); g.moveTo(sd * EX - 55, 12); g.quadraticCurveTo(sd * EX, -58, sd * EX + 55, 12); g.stroke(); }
};
const brows = (g, tilt = 0, y = -112, lw = 34) => {
  g.strokeStyle = IK; g.lineWidth = lw; g.lineCap = 'round';
  for (const sd of [-1, 1]) {
    g.beginPath(); g.moveTo(sd * 125, y + tilt * 34); g.quadraticCurveTo(sd * 200, y - 16 - tilt * 2, sd * 275, y - tilt * 34); g.stroke();
  }
};
const mSmile = (g, w = 70, y = 205, d = 0.5) => { g.strokeStyle = IK; g.lineWidth = LW; g.beginPath(); g.moveTo(-w, y); g.quadraticCurveTo(0, y + w * d * 2, w, y); g.stroke(); };
const mFlat = (g, w = 55, y = 215) => { g.strokeStyle = IK; g.lineWidth = LW; g.beginPath(); g.moveTo(-w, y); g.quadraticCurveTo(0, y - 8, w, y); g.stroke(); };
const mFrownS = g => { g.strokeStyle = IK; g.lineWidth = 15; g.beginPath(); g.moveTo(-22, 100); g.quadraticCurveTo(2, 84, 26, 102); g.stroke(); };
const mFrown = (g, w = 60, y = 225) => { g.strokeStyle = IK; g.lineWidth = LW; g.beginPath(); g.moveTo(-w, y); g.quadraticCurveTo(0, y - 45, w, y); g.stroke(); };
const mOpen = (g, w = 80, h = 95, y = 185, tongue = true) => {
  w *= 0.75; h *= 0.8; g.fillStyle = '#5c1212'; g.strokeStyle = IK; g.lineWidth = 14;
  g.beginPath(); g.moveTo(-w, y - 10); g.quadraticCurveTo(0, y - 24, w, y - 10);
  g.quadraticCurveTo(w * 0.8, y + h, 0, y + h); g.quadraticCurveTo(-w * 0.8, y + h, -w, y - 10); g.fill(); g.stroke();
  if (tongue) { g.save(); g.clip(); g.fillStyle = '#ef3b3b'; g.beginPath(); g.ellipse(0, y + h, w * 0.55, h * 0.45, 0, 0, 7); g.fill(); g.restore(); }
};
const mO = (g, r = 28, y = 230) => { g.strokeStyle = IK; g.lineWidth = 24; g.beginPath(); g.ellipse(0, y, r, r * 1.2, 0, 0, 7); g.stroke(); };
const mWavy = (g, y = 225) => { g.strokeStyle = IK; g.lineWidth = 24; g.beginPath(); for (let i = 0; i <= 6; i++) g.lineTo(-72 + i * 24, y + (i % 2 ? -13 : 13)); g.stroke(); };
const sweat = g => { g.fillStyle = '#6cc3ff'; g.strokeStyle = IK; g.lineWidth = 8; g.beginPath(); g.moveTo(330, -200); g.quadraticCurveTo(372, -110, 330, -95); g.quadraticCurveTo(288, -110, 330, -200); g.fill(); g.stroke(); };
const moust = g => {
  g.fillStyle = IK;
  g.beginPath(); g.moveTo(-10, 150); g.quadraticCurveTo(-90, 140, -130, 215); g.quadraticCurveTo(-80, 175, -10, 182); g.closePath(); g.fill();
  g.beginPath(); g.moveTo(10, 150); g.quadraticCurveTo(90, 140, 130, 215); g.quadraticCurveTo(80, 175, 10, 182); g.closePath(); g.fill();
};
const FACES = {
  calm:     g => { lidEyes(g); mFrownS(g); },
  talk:     g => { dots(g); brows(g, 0.05); mOpen(g, 52, 62, 195, false); },
  wide:     g => { ringEyes(g, 20); brows(g, -0.5, -150, 34); mO(g, 26, 235); },
  shout:    g => { dots(g, 0, 0, 0.85); brows(g, 0.7, -108); mOpen(g, 95, 115, 175); },
  listen:   g => { lidEyes(g); brows(g, 0.5, -84); mFlat(g, 34); },
  serious:  g => { lidEyes(g); brows(g, 0.45, -88); mFlat(g, 50); },
  serioust: g => { lidEyes(g); brows(g, 0.45, -88); mOpen(g, 45, 48, 200, false); },
  laugh:    g => { happyEyes(g); brows(g, -0.25, -120, 34); mOpen(g, 90, 105, 165); },
  smug:     g => { lidEyes(g); brows(g, 0.2, -86); g.strokeStyle = IK; g.lineWidth = LW; g.beginPath(); g.moveTo(-55, 205); g.quadraticCurveTo(10, 240, 75, 180); g.stroke(); },
  smugt:    g => { lidEyes(g); brows(g, 0.2, -86); mOpen(g, 60, 70, 190, true); },
  flat:     g => { dots(g, 0, 0.2, 0.9); brows(g, -0.15); mFlat(g, 40); },
  pale:     g => { ringEyes(g, 18); brows(g, -0.55, -152, 32); mWavy(g); sweat(g); },
  palet:    g => { ringEyes(g, 18); brows(g, -0.55, -152, 32); mOpen(g, 55, 80, 190, false); sweat(g); },
  squint:   g => { g.strokeStyle = IK; g.lineWidth = 30; for (const sd of [-1, 1]) { g.beginPath(); g.moveTo(sd * EX - 55, 6); g.lineTo(sd * EX + 55, 0); g.stroke(); } brows(g, 0.4, -70); mFrown(g); },
  grin:     g => { dots(g); brows(g, -0.2, -125); mSmile(g, 85, 190, 0.6); },
};
const bigFace = fn => g => { g.translate(0, -24); g.scale(1.42, 1.22); fn(g); };
const FT = {}, FTC = {};
for (const k in FACES) {
  FT[k] = SR.faceTex(bigFace(FACES[k]), false, true);
  FTC[k] = SR.faceTex(bigFace(g => { FACES[k](g); moust(g); }), false, true);
}
const setFace = (c, mood) => {
  const T = c.opts.moust ? FTC : FT;
  c.faceMesh.material.map = T[mood] || T.calm;
};
const TALK_PAIR = { calm: 'talk', serious: 'serioust', smug: 'smugt', pale: 'palet', listen: 'talk', flat: 'talk', squint: 'serioust' };

// ---------- build office / home set + dynamic screen/whiteboard ----------
const Z = -20, FY = SET_NAME === 'outdoor' ? 0 : 0.4, ZD = Z - 2.9, ZB = Z - 6;
let boardTex = null, boardCtx = null, boardCanvas = null, boardTarget = V(2.1, FY + 0.95, ZD);
let screenTex = null, screenCtx = null, screenCanvas = null;

function drawDisplay(ctx, tex, W, H, data = {}) {
  ctx.fillStyle = '#111827';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = data.accent || '#ef4444';
  ctx.fillRect(0, 0, W, 68);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 34px Inter, system-ui, sans-serif';
  ctx.fillText((data.badge || 'LIVE UPDATE').slice(0, 28), 26, 46);

  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 46px Inter, system-ui, sans-serif';
  const words = (data.title || '').split(' ');
  let line = '', y = 140;
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > W - 56) {
      ctx.fillText(line, 28, y); y += 56; line = w;
    } else {
      line = test;
    }
  }
  if (line) ctx.fillText(line, 28, y);

  if (data.stat) {
    ctx.fillStyle = data.accent || '#facc15';
    ctx.font = 'bold 68px Inter, system-ui, sans-serif';
    ctx.fillText(String(data.stat).slice(0, 18), 28, H - 82);
  }
  if (data.subtitle) {
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '28px Inter, system-ui, sans-serif';
    ctx.fillText(String(data.subtitle).slice(0, 42), 28, H - 30);
  }
  tex.needsUpdate = true;
}

if (SET_NAME !== 'outdoor') {
  const O = new THREE.Group();
  scene.add(O);
  const tm = c => new THREE.MeshStandardMaterial({ color: c, roughness: 0.75, metalness: 0 });
  const ob = (w, h, d, c, x, y, z, o = {}) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), o.mat || tm(c));
    m.position.set(x, y, z);
    m.castShadow = !!o.cast;
    m.receiveShadow = true;
    O.add(m);
    return m;
  };
  const W0 = 18, ZF = Z + 9;
  const fc = document.createElement('canvas'); fc.width = fc.height = 256;
  const fg = fc.getContext('2d');
  for (let i = 0; i < 8; i++) {
    fg.fillStyle = ['#b98552', '#a8754a', '#c08e5c', '#a36f43'][i % 4];
    fg.fillRect(0, i * 32, 256, 32);
    fg.fillStyle = 'rgba(90,60,30,0.25)';
    fg.fillRect(0, i * 32, 256, 2);
  }
  const ft = new THREE.CanvasTexture(fc); ft.wrapS = ft.wrapT = THREE.RepeatWrapping; ft.repeat.set(6, 5); ft.colorSpace = THREE.SRGBColorSpace;
  ob(W0, 0.1, ZF - ZB, '#ffffff', 0, FY - 0.05, (ZB + ZF) / 2, { mat: new THREE.MeshStandardMaterial({ map: ft, roughness: 0.45, metalness: 0 }) });
  ob(W0, 4.2, 0.2, '#5f9a8c', 0, FY + 2.1, ZB);
  for (const sx of [-1, 1]) ob(0.2, 4.2, ZF - ZB, '#c9a77c', sx * W0 / 2, FY + 2.1, (ZB + ZF) / 2);
  ob(W0, 0.1, ZF - ZB, '#fbf8f2', 0, FY + 4.25, (ZB + ZF) / 2);
  scene.background = new THREE.Color('#f3e9d6');
  scene.fog = new THREE.Fog('#f3e9d6', 400, 4000);
  for (const x of [-5, 0, 5]) ob(2.6, 0.06, 0.4, '#ffffff', x, FY + 4.15, Z - 1, { mat: new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 1.6, 1.5) }) });

  // Windows + sunlight shafts
  const gradT = (() => {
    const c = document.createElement('canvas'); c.width = 4; c.height = 256; const g = c.getContext('2d');
    const gr = g.createLinearGradient(0, 0, 0, 256);
    gr.addColorStop(0, 'rgba(255,236,200,0.55)'); gr.addColorStop(0.6, 'rgba(255,226,180,0.22)'); gr.addColorStop(1, 'rgba(255,220,170,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 4, 256);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  })();
  const shaftM = new THREE.MeshBasicMaterial({ map: gradT, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
  for (const x of [-6.2, -3.2]) {
    const yT = FY + 3.2, yB = FY + 1.4, zW = ZB + 0.2, zF = ZB + 5.6, g = new THREE.BufferGeometry();
    const v = [x - 1.15, yT, zW, x + 1.15, yT, zW, x + 1.5, FY + 0.02, zF, x - 1.5, FY + 0.02, zF, x - 1.15, yB, zW, x + 1.15, yB, zW, x + 1.5, FY + 0.02, zF - 2.6, x - 1.5, FY + 0.02, zF - 2.6];
    g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 1, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0], 2));
    g.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7, 0, 4, 7, 0, 7, 3, 1, 5, 6, 1, 6, 2]);
    const sh = new THREE.Mesh(g, shaftM); sh.renderOrder = 5; O.add(sh);
    ob(2.4, 1.8, 0.05, '#ffffff', x, FY + 2.3, ZB + 0.12, { mat: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.55, 0.75, 0.95) }) });
    ob(2.6, 0.1, 0.12, '#f7f5f0', x, FY + 3.25, ZB + 0.15);
    ob(2.6, 0.1, 0.12, '#f7f5f0', x, FY + 1.35, ZB + 0.15);
    ob(0.08, 1.9, 0.12, '#f7f5f0', x, FY + 2.3, ZB + 0.15);
  }

  // Dynamic Whiteboard + Hero Screen
  boardCanvas = document.createElement('canvas'); boardCanvas.width = 800; boardCanvas.height = 420;
  boardCtx = boardCanvas.getContext('2d'); boardTex = new THREE.CanvasTexture(boardCanvas); boardTex.colorSpace = THREE.SRGBColorSpace;
  ob(3.5, 1.75, 0.08, '#2a1612', 2.2, FY + 2.4, ZB + 0.13);
  const wb = new THREE.Mesh(new THREE.PlaneGeometry(3.3, 1.58), new THREE.MeshBasicMaterial({ map: boardTex, toneMapped: false }));
  wb.position.set(2.2, FY + 2.4, ZB + 0.18); O.add(wb);

  screenCanvas = document.createElement('canvas'); screenCanvas.width = 640; screenCanvas.height = 400;
  screenCtx = screenCanvas.getContext('2d'); screenTex = new THREE.CanvasTexture(screenCanvas); screenTex.colorSpace = THREE.SRGBColorSpace;

  const pm = new THREE.PMREMGenerator(renderer);
  scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.55;
  for (const x of [-5, 0, 5]) { const pl = new THREE.PointLight('#ffe2b8', 6, 9, 1.6); pl.position.set(x, FY + 3.6, Z - 1); scene.add(pl); }
  await post.addAO();

  const GL = new GLTFLoader(), CACHE = {}, kScale = {};
  const load = async src => (CACHE[src] ||= GL.loadAsync(src));
  const kitScale = async kit => {
    if (kScale[kit]) return kScale[kit];
    const ref = kit === 'kenney' ? 'kenney/desk.glb' : kit === 'polyhaven' ? 'polyhaven/metal_office_desk/metal_office_desk.gltf' : 'kaykit/table_medium.gltf';
    const g = await load('./assets/props/' + ref);
    const b = new THREE.Box3().setFromObject(g.scene);
    return (kScale[kit] = (kit === 'kaykit' ? 0.62 : 0.66) / (b.max.y - b.min.y));
  };
  const put = async (kit, name, x, z, ry = 0, o = {}) => {
    const g = await load(kit === 'polyhaven' ? `./assets/props/polyhaven/${name}/${name}.gltf` : `./assets/props/${kit}/${name}.${kit === 'kenney' ? 'glb' : 'gltf'}`);
    const k = (await kitScale(kit)) * (o.k || 1);
    const obj = g.scene.clone(true);
    obj.traverse(m => {
      if (!m.isMesh) return;
      const src = m.material;
      if (kit === 'polyhaven') { m.castShadow = m.receiveShadow = true; if (src.map) src.map.anisotropy = 8; return; }
      m.material = new THREE.MeshStandardMaterial({ color: src.color ? src.color.clone() : new THREE.Color('#ffffff'), map: src.map || null, roughness: Math.max(0.45, src.roughness ?? 0.7), metalness: Math.min(0.2, src.metalness ?? 0) });
      m.castShadow = m.receiveShadow = true;
    });
    obj.scale.setScalar(k); obj.rotation.y = ry; obj.position.set(x, o.y ?? FY, z); O.add(obj);
    if (kit === 'polyhaven') {
      obj.updateMatrixWorld(true);
      const bb = new THREE.Box3().setFromObject(obj), c2 = bb.getCenter(V(0, 0, 0));
      obj.position.x += x - c2.x; obj.position.z += z - c2.z; obj.position.y += (o.y ?? FY) - bb.min.y;
    }
    return obj;
  };

  if (SET_NAME === 'home') {
    await put('kaykit', 'couch_pillows', -1.2, ZB + 1.1, 0, { k: 1.25 });
    await put('kaykit', 'armchair_pillows', -4.6, Z - 2.6, 0.7, { k: 1.25 });
    await put('kaykit', 'table_low', -1.2, Z - 2.4, 0, { k: 1.2 });
    await put('kaykit', 'rug_rectangle_stripes_B', -1.2, Z - 2.4, 0, { k: 2.6, y: FY + 0.005 });
    await put('kaykit', 'lamp_standing', -3.6, ZB + 0.8, 0, { k: 1.3 });
    await put('kaykit', 'shelf_B_large_decorated', 1.9, ZB + 0.5, 0, { k: 1.2 });
    await put('kenney', 'cabinetTelevision', -8.5, Z - 2.4, Math.PI / 2);
    await put('kenney', 'televisionModern', -8.5, Z - 2.4, Math.PI / 2, { y: FY + 0.5 });
    await put('kenney', 'kitchenFridge', 4.4, ZB + 0.55, 0);
    await put('kenney', 'kitchenCabinet', 5.4, ZB + 0.55, 0);
    await put('kenney', 'kitchenStove', 6.3, ZB + 0.55, 0);
    await put('kenney', 'kitchenSink', 7.2, ZB + 0.55, 0);
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.95, 0.55), new THREE.MeshBasicMaterial({ map: screenTex, toneMapped: false }));
    scr.position.set(2.2, FY + 2.4, ZB + 0.19); O.add(scr);
    boardTarget = V(2.2, FY + 2.4, ZB + 0.19);
  } else {
    const DESKS = [-6.2, -2.1, 2.1, 6.2];
    for (const [i, x] of DESKS.entries()) {
      await put('polyhaven', 'metal_office_desk', x, ZD, 0);
      const scrObj = await put('kenney', i === 1 ? 'laptop' : 'computerScreen', x, ZD, 0, { y: FY + 0.66 });
      if (x === 2.1) scrObj.rotation.y = Math.PI;
      if (i !== 1) {
        await put('kenney', 'computerKeyboard', x, ZD + 0.12, 0, { y: FY + 0.66 });
        await put('kenney', 'computerMouse', x + 0.35, ZD + 0.12, 0, { y: FY + 0.66 });
      }
      await put('polyhaven', i % 2 ? 'office_notepads' : 'clipboard', x - 0.55, ZD + 0.05, 0.4, { y: FY + 0.66 });
    }
    await put('polyhaven', 'desk_lamp_arm_01', -6.75, ZD - 0.15, 0.6, { y: FY + 0.66 });
    await put('polyhaven', 'desk_lamp_arm_01', 6.75, ZD - 0.15, -0.6, { y: FY + 0.66 });
    await put('polyhaven', 'potted_plant_04', -1.6, ZD - 0.2, 0, { y: FY + 0.66 });
    await put('polyhaven', 'Shelf_01', 7.6, ZB + 0.35, 0);
    await put('polyhaven', 'drawer_cabinet', -7.7, ZB + 0.45, 0);
    await put('polyhaven', 'pachira_aquatica_01', -8.5, Z + 2.8, 0);
    await put('kaykit', 'rug_rectangle_stripes_A', 0, Z + 0.4, 0, { k: 2.2, y: FY + 0.005 });
    const myScr = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.31), new THREE.MeshBasicMaterial({ map: screenTex, toneMapped: false }));
    myScr.rotation.y = Math.PI;
    myScr.position.set(2.1, FY + 0.95, ZD - 0.045);
    O.add(myScr);
    boardTarget = V(2.1, FY + 0.95, ZD - 0.045);
  }
}

// ---------- build cast ----------
const BASE_CHAR = {
  headCol: '#ffffff', headR: 0.3, bodyW: 0.82, headInk: 0.004, headInkClean: true,
  capBack: true, inkPx: 4.5, headLift: 0.78, headFwd: 0.55, flatHead: true,
  bodyInk: 0.02, headShape: 'rround', roundBottom: true, limbK: 0.6, head: 'ball',
  face: () => {}, rick: true, shoe: '#111', sole: '#111', armCol: '#3a2418',
  legCol: '#2b2230', shoeCol: '#3a2b26', flatCloth: true, noodle: true, mitten: true
};

const ACTORS = new Map();
const ACTOR_LIST = [];
const DEFAULT_SLOTS = [-2.1, 2.1, -6.2, 6.2];

(SB.cast || []).forEach((spec, idx) => {
  const c = SR.build({ ...BASE_CHAR, ...spec });
  c.root.scale.setScalar(0.8);
  c.root.rotation.order = 'YXZ';
  c.phase = idx * 0.43;
  c.homeX = spec.x ?? DEFAULT_SLOTS[idx % DEFAULT_SLOTS.length];
  c.homeZ = spec.z ?? (SET_NAME === 'outdoor' ? 0 : ZD - 0.55);
  c.homeRy = spec.ry ?? 0;
  setFace(c, 'calm');
  ACTORS.set(spec.id, c);
  ACTOR_LIST.push(c);
});

// ---------- pose helpers ----------
const UP = V(0, 1, 0);
const Lw = (c, x, y, z) => { c.root.updateMatrixWorld(true); return c.root.localToWorld(V(x, y, z)); };
const dirW = (c, x, y, z) => V(x, y, z).applyQuaternion(c.root.quaternion).normalize();
const LEFT = c => dirW(c, 1, 0, 0);
const arm = (c, s, target, hint) => SR.limb(c, s + 'Arm', s + 'ForeArm', s + 'Hand', target, hint || dirW(c, (s === 'Left' ? 1 : -1) * 0.7, -0.6, -0.3));
const headC = c => c.head.getWorldPosition(new THREE.Vector3());
const yawTo = (x, z, tx, tz) => Math.atan2(tx - x, tz - z);

function place(c, x, z, ry = 0, y = FY) {
  c.root.visible = true;
  c.root.rotation.set(0, ry, 0);
  c.root.position.set(x, y, z);
  c.root.updateMatrixWorld(true);
}
function idlePose(c, t, clip = 'idle') {
  SR.clipAt(c, clip, t + c.phase * 2.7);
  if (clip === 'idle') {
    const f = dirW(c, 0, 0, 1);
    SR.rotWorld(c.bone('LeftArm'), f, 0.5);
    SR.rotWorld(c.bone('RightArm'), f, -0.5);
    SR.rotWorld(c.bone('LeftForeArm'), f, -0.3);
    SR.rotWorld(c.bone('RightForeArm'), f, 0.3);
  }
}
function applyPose(c, pose, t, targetPos) {
  if (pose === 'walk' || pose === 'run') {
    idlePose(c, t, pose);
    return;
  }
  idlePose(c, t, 'idle');
  if (pose === 'talk') {
    const g = Math.sin(t * 7 + c.phase);
    arm(c, 'Right', Lw(c, -0.34, 1.3 + 0.08 * g, 0.25), dirW(c, -1, -0.2, -0.2));
  } else if (pose === 'point') {
    const tp = targetPos || Lw(c, 0, 1.4, 2.5);
    const sh = SR.wp(c.bone('RightArm'));
    arm(c, 'Right', sh.clone().add(tp.clone().sub(sh).normalize().multiplyScalar(0.62)), dirW(c, -1, -0.3, 0));
  } else if (pose === 'shrug') {
    arm(c, 'Left', Lw(c, 0.45, 1.45, 0.2), dirW(c, 1, -0.3, -0.2));
    arm(c, 'Right', Lw(c, -0.45, 1.45, 0.2), dirW(c, -1, -0.3, -0.2));
  } else if (pose === 'panic' || pose === 'wave') {
    const s = Math.sin(t * 10);
    arm(c, 'Left', Lw(c, 0.72 + 0.1 * s, 2.05 + 0.06 * s, 0.12), dirW(c, 1, 0.2, -0.5));
    arm(c, 'Right', Lw(c, -0.72 + 0.1 * s, 2.05 - 0.06 * s, 0.12), dirW(c, -1, 0.2, -0.5));
  } else if (pose === 'laugh') {
    const s = Math.abs(Math.sin((t + c.phase) * 11));
    SR.rotWorld(c.bone('Spine1'), LEFT(c), -0.12 - 0.1 * s);
    SR.rotWorld(c.bone('Head'), LEFT(c), -0.16 - 0.1 * s);
    arm(c, 'Left', Lw(c, 0.1, 1.02, 0.2), dirW(c, 1, 0, -0.2));
    arm(c, 'Right', Lw(c, -0.08, 1.0 + 0.03 * s, 0.22), dirW(c, -1, 0, -0.2));
  } else if (pose === 'type') {
    const a = 0.03 * Math.sin(t * 28), b = 0.03 * Math.sin(t * 31 + 1);
    arm(c, 'Left', Lw(c, 0.16, 0.97 + a, 0.52));
    arm(c, 'Right', Lw(c, -0.16, 0.97 + b, 0.52));
  } else if (pose === 'facepalm') {
    const hc = headC(c);
    arm(c, 'Right', hc.clone().add(dirW(c, 0, 0, 1).multiplyScalar(0.24)).add(V(0, 0.02, 0)), dirW(c, -1, 0.2, 0));
  }
}

// Reaction bubble sprites ('!' and '?')
function makeBubbleSprite(symbol, col) {
  const cv = document.createElement('canvas'); cv.width = cv.height = 128;
  const g = cv.getContext('2d');
  g.fillStyle = '#fff'; g.beginPath(); g.arc(64, 60, 50, 0, 7); g.fill();
  g.lineWidth = 6; g.strokeStyle = '#2a1612'; g.stroke();
  g.fillStyle = col; g.font = 'bold 72px Inter, sans-serif'; g.textAlign = 'center'; g.fillText(symbol, 64, 86);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, transparent: true, depthTest: false }));
  s.scale.setScalar(0.38); s.visible = false; scene.add(s);
  return s;
}
const BUBBLE_BANG = makeBubbleSprite('!', '#e8442a');
const BUBBLE_Q = makeBubbleSprite('?', '#2563eb');

// ---------- resolve shot timeline ----------
const SHOTS = [];
let cursor = 0;
for (let idx = 0; idx < (SB.shots || []).length; idx++) {
  const s = SB.shots[idx];
  const line = s.lineId ? LINES_MAP.get(s.lineId) : null;
  const t0 = s.t0 ?? (line ? Math.max(0, line.start - 0.1) : cursor);
  let dur = s.dur;
  if (!dur) {
    const next = SB.shots[idx + 1];
    const nextLine = next?.lineId ? LINES_MAP.get(next.lineId) : null;
    if (next && (next.t0 != null || nextLine)) {
      const tNext = next.t0 ?? Math.max(0, nextLine.start - 0.1);
      dur = Math.max(1.2, tNext - t0);
    } else if (line) {
      dur = Math.max(2.0, line.end - t0 + 0.5);
    } else {
      dur = 3.0;
    }
  }
  SHOTS.push({ ...s, t0, dur });
  cursor = t0 + dur;
}
SHOTS.sort((a, b) => a.t0 - b.t0);
const TOTAL_DUR = TIMING?.duration || SB.duration || Math.max(10, cursor);

// ---------- camera presets ----------
let focus = V(0, 1, Z), shadowR = 10, dofOn = null;
function look(p, tg, fov = 45, roll = 0) {
  camera.position.copy(p);
  camera.up.set(0, 1, 0);
  camera.lookAt(tg);
  if (roll) camera.rotateZ(roll);
  camera.fov = fov;
  camera.aspect = WW / HH;
  camera.updateProjectionMatrix();
  focus = tg.clone();
}

function applyCamera(shot, t) {
  const u = eio(clamp((t - shot.t0) / Math.max(0.2, shot.dur)));
  const cam = shot.cam || {};
  const preset = typeof cam === 'string' ? cam : (cam.preset || 'hero_push');
  const actorA = ACTORS.get(cam.target || shot.focusActor) || ACTOR_LIST[0];
  const actorB = ACTORS.get(cam.toTarget) || ACTOR_LIST[1] || actorA;
  const hcA = actorA ? headC(actorA) : V(0, FY + 1.15, ZD);
  const hcB = actorB ? headC(actorB) : V(1.5, FY + 1.15, ZD);
  const fwdA = actorA ? dirW(actorA, 0, 0, 1) : V(0, 0, 1);
  const rightA = actorA ? dirW(actorA, 1, 0, 0) : V(1, 0, 0);
  const fwdB = actorB ? dirW(actorB, 0, 0, 1) : V(0, 0, 1);
  const aspect = WW / HH;

  if (cam.fromPos && cam.toPos) {
    look(V(...cam.fromPos).lerp(V(...cam.toPos), u), V(...cam.fromTarget).lerp(V(...cam.toTarget), u), lerp(cam.fromFov || 40, cam.toFov || 40, u), lerp(0, cam.roll || 0, u));
    if (cam.dof) dofOn = cam.dof;
    return;
  }

  if (preset === 'establish') {
    const mid = hcA.clone().lerp(hcB, 0.5);
    const p0 = V(mid.x - 2.6, FY + 3.2, mid.z + 6.4);
    const p1 = V(mid.x + 0.6, FY + 2.2, mid.z + 5.2);
    look(p0.lerp(p1, u), V(mid.x, FY + 1.25, mid.z - 0.6), 48);
  } else if (preset === 'hero_push') {
    const d0 = 2.4, d1 = 1.75;
    const dir = fwdA.clone().multiplyScalar(0.92).addScaledVector(rightA, 0.35).normalize();
    const camPos = hcA.clone().addScaledVector(dir, lerp(d0, d1, u)).add(V(0, lerp(-0.1, 0.02, u), 0));
    look(camPos, hcA.clone().add(V(0, -0.06, 0)), 36);
    dofOn = [camPos.distanceTo(hcA), 0.01];
  } else if (preset === 'reaction') {
    const d0 = 2.1, d1 = 1.6;
    const dir = fwdA.clone().multiplyScalar(0.92).addScaledVector(rightA, -0.35).normalize();
    const camPos = hcA.clone().addScaledVector(dir, lerp(d0, d1, u)).add(V(0, 0.02, 0));
    look(camPos, hcA.clone().add(V(0, -0.05, 0)), 34);
    dofOn = [camPos.distanceTo(hcA), 0.012];
  } else if (preset === 'two_shot') {
    const mid = hcA.clone().lerp(hcB, 0.5);
    const span = Math.max(1.6, hcA.distanceTo(hcB));
    const fov = 44;
    const dist = Math.max(3.6, (span + 1.3) / (2 * Math.tan(THREE.MathUtils.degToRad(fov / 2)) * aspect));
    const avgFwd = fwdA.clone().add(fwdB).setY(0);
    if (avgFwd.lengthSq() < 0.05) avgFwd.set(0, 0, 1);
    avgFwd.normalize();
    const side = V(-avgFwd.z, 0, avgFwd.x);
    const camPos = mid.clone().addScaledVector(avgFwd, dist).addScaledVector(side, lerp(0.5, -0.4, u)).add(V(0, 0.15, 0));
    look(camPos, mid.clone().add(V(0, -0.1, 0)), fov);
  } else if (preset === 'ots_screen' || preset === 'ots_board') {
    const isBoard = preset === 'ots_board' && SET_NAME !== 'outdoor';
    const tgt = isBoard ? V(2.2, FY + 2.35, ZB + 0.18) : boardTarget;
    if (isBoard) {
      const fov = 44;
      const dist = Math.max(6.8, 3.6 / (2 * Math.tan(THREE.MathUtils.degToRad(fov / 2)) * aspect));
      const camPos = V(2.2 - 0.5 + u * 0.4, FY + 2.1, ZB + 0.18 + dist - u * 0.5);
      look(camPos, tgt, fov);
    } else {
      const camPos = V(hcA.x + 0.7 - u * 0.15, hcA.y + 0.1, hcA.z + 1.45 - u * 0.15);
      look(camPos, tgt, 38);
      dofOn = [camPos.distanceTo(tgt), 0.008];
    }
  } else if (preset === 'whip_pan') {
    const w = eio(clamp((t - shot.t0 - shot.dur * 0.35) / 0.3));
    const mid = hcA.clone().lerp(hcB, 0.5);
    const avgFwd = fwdA.clone().add(fwdB).setY(0);
    if (avgFwd.lengthSq() < 0.05) avgFwd.set(0, 0, 1);
    avgFwd.normalize();
    const camP = mid.clone().addScaledVector(avgFwd, 3.1 - 0.25 * u).add(V(0, 0.08, 0));
    const lookT = hcA.clone().lerp(hcB, w).add(V(0, -0.06, 0));
    look(camP, lookT, 38, (w > 0 && w < 1) ? 0.06 : 0);
    dofOn = [camP.distanceTo(lookT), 0.01];
  } else if (preset === 'dolly_zoom') {
    const dz = lerp(1.5, 3.2, u);
    const fov = 2 * Math.atan(0.45 / dz) * 180 / Math.PI;
    const dir = fwdA.clone().setY(0).normalize();
    const camPos = hcA.clone().addScaledVector(dir, dz).add(V(0, 0.04, 0));
    look(camPos, hcA.clone().add(V(0, -0.06 * u, 0)), fov, -0.08 * u);
    dofOn = [dz, 0.014];
  } else {
    const mid = hcA.clone().lerp(hcB, 0.5);
    look(V(mid.x + lerp(0.4, -0.6, u), FY + 1.85, mid.z + lerp(4.2, 5.6, u)), V(mid.x, FY + 1.1, mid.z), 46);
  }
}

// ---------- frame render ----------
let lastBoardKey = '';
function frame(t) {
  let active = SHOTS[0];
  for (const s of SHOTS) if (t >= s.t0) active = s;

  dofOn = null;
  shadowR = 10;
  BUBBLE_BANG.visible = false;
  BUBBLE_Q.visible = false;

  applyLook(active.look || SB.look);

  const bData = active.board || SB.defaultBoard;
  const bKey = bData ? JSON.stringify(bData) : '';
  if (bKey && bKey !== lastBoardKey && boardCtx && screenCtx) {
    lastBoardKey = bKey;
    drawDisplay(boardCtx, boardTex, boardCanvas.width, boardCanvas.height, bData);
    drawDisplay(screenCtx, screenTex, screenCanvas.width, screenCanvas.height, bData);
  }

  const uShot = clamp((t - active.t0) / Math.max(0.2, active.dur));
  const actorEntries = [...ACTORS.entries()];
  const posMap = new Map();
  for (const [id, c] of actorEntries) {
    const st = (active.cast && active.cast[id]) || {};
    const x = st.walkTo ? lerp(st.x ?? c.homeX, st.walkTo[0], eio(uShot)) : (st.x ?? c.homeX);
    const z = st.walkTo ? lerp(st.z ?? c.homeZ, st.walkTo[1], eio(uShot)) : (st.z ?? c.homeZ);
    posMap.set(id, { x, z, y: st.y ?? FY, st });
  }
  for (const [id, c] of actorEntries) {
    const { x, z, y, st } = posMap.get(id);
    let ry = st.ry ?? c.homeRy;
    if (st.faceTo && posMap.has(st.faceTo)) {
      const other = posMap.get(st.faceTo);
      ry = yawTo(x, z, other.x, other.z);
    }
    place(c, x, z, ry, y);
  }
  for (const [id, c] of actorEntries) {
    const { st } = posMap.get(id);
    const tgt = st.pointAt && ACTORS.has(st.pointAt) ? headC(ACTORS.get(st.pointAt)) : null;
    applyPose(c, st.pose || 'idle', t, tgt);

    const baseMood = st.mood || 'calm';
    const speaking = isTalking(st.lipSyncLine || (st.pose === 'talk' ? active.lineId : null), t);
    setFace(c, speaking ? (TALK_PAIR[baseMood] || 'talk') : baseMood);

    if (st.bubble === '!' || st.bubble === '?') {
      const sp = st.bubble === '!' ? BUBBLE_BANG : BUBBLE_Q;
      const hc = headC(c);
      sp.visible = true;
      sp.position.set(hc.x + 0.25, hc.y + 0.42 + 0.04 * Math.sin(t * 9), hc.z);
    }
  }

  ACTOR_LIST.forEach(c => SR.updateLimbs(c));
  if (W_OUTDOOR) W_OUTDOOR.update(t, focus);
  applyCamera(active, t);

  sun.target.position.copy(focus);
  sun.position.copy(focus).addScaledVector(SUNDIR, 60);
  const sc = sun.shadow.camera;
  sc.left = sc.bottom = -shadowR; sc.right = sc.top = shadowR; sc.near = 1; sc.far = 140; sc.updateProjectionMatrix();

  post.bokeh.enabled = !!dofOn;
  if (dofOn) {
    post.bokeh.uniforms.focus.value = dofOn[0];
    post.bokeh.uniforms.aperture.value = dofOn[1];
  }
  U.uTime.value = t;
  post.render();
  return canvas.toDataURL('image/jpeg', 0.92);
}

window.DUR = TOTAL_DUR;
window.frame = frame;
window.ready = true;
