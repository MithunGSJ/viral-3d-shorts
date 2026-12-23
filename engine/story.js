// story.js — RicksClips3000-style cinematic 3D story engine (Director v2).
// Reads /episodes/<ep>/story.json + optional /episodes/<ep>/timing.json + optional /episodes/<ep>/cards.json.
// Supports v1 (1 shot/line) and v2 (beats[] sub-shots, word-synced triggers, diagram cutaways,
// chunky mitten-held props, contact AO, feathered puddles, ice_block coat/core FX, lingering smash debris,
// active-target framing, gated DOF, RoomEnvironment IBL, acting polish, and ?cap=1 baked 2D canvas captions).
import * as THREE from 'three';
import { makeStickRig } from './stickrig.js';
import { makePost } from './post.js';
import {
  MOODS,
  WORLD_BUILDERS,
  createSkyRig,
  buildStoryProp,
  makeContactAO,
  makeFeatheredPuddle,
  makeDiagramBoard,
} from './story_worlds.js';

const Q = new URLSearchParams(location.search);
const WW = +(Q.get('w') || 1080);
const HH = +(Q.get('h') || 1920);
const EP = Q.get('ep') || 'demo-ricks-lighthouse-bet';
const CAP_ON = Q.get('cap') === '1';
const CAP_Y = Math.min(0.84, Math.max(0.45, parseFloat(Q.get('capY') || '0.68') || 0.68));

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const lerp = (a, b, k) => a + (b - a) * k;
const eio = x => { x = clamp(x); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
const eout = x => { x = clamp(x); return 1 - Math.pow(1 - x, 3); };
const smooth = x => { x = clamp(x); return x * x * (3 - 2 * x); };
const glide = x => { x = clamp(x); return x * x * x * (x * (6 * x - 15) + 10); }; // symmetric smootherstep (bridge story.ts)
const pushK = (ageSec, rate = 0.0018) => Math.exp(-rate * Math.max(0, ageSec) * 30);
const impactKick = (ageSec, amp) => {
  // Smooth single downward thud settle (zero 15Hz +/- alternating jitter, FPS-independent!)
  if (!amp || ageSec < 0 || ageSec > 0.24) return [0, 0];
  const env = Math.exp(-16 * ageSec) * Math.sin(Math.min(Math.PI, ageSec * 19));
  const mag = Math.min(0.020, amp * 0.042) * env;
  return [mag * 0.22, -mag];
};
const dampedBounce = (ageSec, freq = 26, damp = 9.5) => ageSec < 0 ? 0 : Math.exp(-damp * ageSec) * Math.cos(freq * ageSec);
const overshoot = x => {
  x = clamp(x);
  const c1 = 1.70158, c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
};
const wrapAng = a => Math.atan2(Math.sin(a), Math.cos(a));
const lerpAng = (a, b, k) => a + wrapAng(b - a) * k;
// Continuous C-infinity front-facing 3/4 yaw clamp (no +/-pi flip discontinuity!)
const frontFaceYaw = rawYaw => clamp(Math.sin(rawYaw) * 0.68, -0.68, 0.68);
const V = (x, y, z) => new THREE.Vector3(x, y, z);

const getJSON = async u => {
  try {
    const r = await fetch(u);
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
};

const normWord = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

const STORY = await getJSON(`/episodes/${EP}/story.json`);
if (!STORY) throw new Error(`Missing /episodes/${EP}/story.json`);
const TIMING = await getJSON(`/episodes/${EP}/timing.json`);
const CARDS_RAW = (await getJSON(`/episodes/${EP}/cards.json`)) || [];

if (document.fonts && document.fonts.ready) {
  await Promise.race([
    document.fonts.ready.catch(() => {}),
    new Promise(r => setTimeout(r, 2500)),
  ]);
}

const LINES_MAP = new Map();
const LINE_SPEAKER = new Map();
if (TIMING && Array.isArray(TIMING.lines)) {
  for (const l of TIMING.lines) {
    LINES_MAP.set(l.id, l);
    if (l.speaker) LINE_SPEAKER.set(l.id, String(l.speaker).toLowerCase());
  }
}

const isTalking = (lineId, t) => {
  if (!lineId) return false;
  const line = LINES_MAP.get(lineId);
  if (!line) return Math.sin(t * 15) > 0.05;
  return (line.words || []).some((w, idx, arr) => {
    const end = idx + 1 < arr.length ? Math.min(w.t + 0.42, arr[idx + 1].t) : line.end;
    return t >= w.t && t < w.t + Math.max(0.08, (end - w.t) * 0.65);
  });
};

const findWordTime = (lineId, targetWord, minTime = -Infinity) => {
  if (!lineId || !targetWord) return null;
  const line = LINES_MAP.get(lineId);
  if (!line || !Array.isArray(line.words) || !line.words.length) return null;
  const words = line.words;
  const tokens = String(targetWord).split(/\s+/).map(normWord).filter(Boolean);
  if (!tokens.length) return null;
  const needle = tokens.join('');
  const searchSpan = (startCheck) => {
    // 1. Exact consecutive phrase match (handles multi-word atWord like "ice block")
    if (tokens.length > 1) {
      for (let i = 0; i <= words.length - tokens.length; i++) {
        if (Number(words[i].t) < startCheck) continue;
        let ok = true;
        for (let k = 0; k < tokens.length; k++) {
          if (normWord(words[i + k].w) !== tokens[k]) { ok = false; break; }
        }
        if (ok) return Number(words[i].t);
      }
    }
    // 2. Exact single-word match
    for (const w of words) {
      if (Number(w.t) < startCheck) continue;
      if (normWord(w.w) === needle) return Number(w.t);
    }
    // 3. Prefix/substring match ONLY for >= 3-char tokens (never match "a", "he", "in", "on", "to"!)
    if (needle.length >= 3) {
      for (const w of words) {
        if (Number(w.t) < startCheck) continue;
        const nw = normWord(w.w);
        if (nw.length >= 3 && (nw.startsWith(needle) || needle.startsWith(nw))) return Number(w.t);
      }
      for (const w of words) {
        if (Number(w.t) < startCheck) continue;
        const nw = normWord(w.w);
        if (nw.length >= 3 && (nw.includes(needle) || needle.includes(nw))) return Number(w.t);
      }
    }
    return null;
  };
  const after = searchSpan(minTime - 0.02);
  if (after != null) return after;
  return minTime > -Infinity ? searchSpan(-Infinity) : null;
};

// ---------- renderer, scene, lights, IBL, sky, post ----------
const canvas = document.createElement('canvas');
canvas.width = WW;
canvas.height = HH;
document.body.appendChild(canvas);

const outCanvas = CAP_ON ? document.createElement('canvas') : null;
if (outCanvas) { outCanvas.width = WW; outCanvas.height = HH; }
const outCtx = outCanvas ? outCanvas.getContext('2d') : null;

const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true });
renderer.setSize(WW, HH, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.fog = new THREE.Fog('#cfe6fa', 90, 520);
const camera = new THREE.PerspectiveCamera(42, WW / HH, 0.05, 1600);

// Subtle RoomEnvironment IBL so PBR worlds/props/ice catch realistic reflections without washing out night
let hasIBL = false;
try {
  const { RoomEnvironment } = await import('three/addons/environments/RoomEnvironment.js');
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = envTex;
  if ('environmentIntensity' in scene) scene.environmentIntensity = 0.42;
  pmrem.dispose();
  hasIBL = true;
} catch {
  hasIBL = false;
}

const hemi = new THREE.HemisphereLight('#d7ebff', '#8b9e6c', 1.15);
scene.add(hemi);
const sun = new THREE.DirectionalLight('#fff3db', 3.1);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.0005;
sun.shadow.normalBias = 0.025;
scene.add(sun, sun.target);
const SUNDIR = V(-0.48, 0.78, 0.42).normalize();

const SKY = createSkyRig(scene);
const SR = await makeStickRig(scene, './assets/rigs/Xbot.glb');
SR.setInkRes(WW, HH);

const post = makePost({ renderer, scene, camera, W: WW, H: HH, dofScale: 0.5 });
const U = post.grade.uniforms;
post.bloomPass.threshold = 0.94;
post.bloomPass.strength = 0.28;

// ---------- build only referenced worlds ----------
const WORLDS = new Map();
const defaultWorldName = WORLD_BUILDERS[STORY.world] ? STORY.world : 'town_street';
const neededWorlds = new Set([defaultWorldName]);
for (const s of (STORY.shots || [])) {
  if (s.world && WORLD_BUILDERS[s.world]) neededWorlds.add(s.world);
}
for (const wn of neededWorlds) {
  const built = WORLD_BUILDERS[wn](SR.toon);
  built.group.visible = false;
  scene.add(built.group);
  WORLDS.set(wn, built);
}

// ---------- diagram cutaway board (shared, lazily redrawn) ----------
const DIAG = makeDiagramBoard({
  title: '',
  subtitle: '',
  style: 'cross_section',
  labels: [],
  accent: '#38bdf8',
});
DIAG.visible = false;
scene.add(DIAG);
DIAG.updateMatrixWorld(true);
const _diagBox = new THREE.Box3().setFromObject(DIAG);
const _diagSize = _diagBox.getSize(V(0, 0, 0));
const _diagCenter = _diagBox.getCenter(V(0, 0, 0));
const DIAG_W = Math.max(1.2, _diagSize.x || 2.1);
const DIAG_H = Math.max(1.5, _diagSize.y || 2.6);
const DIAG_BASE_OFFSET_Y = isFinite(_diagBox.min.y) ? -_diagBox.min.y : 0;
const DIAG_LOCAL_CENTER_Y = (_diagCenter.y || DIAG_H * 0.5) + DIAG_BASE_OFFSET_Y;
let lastDiagSig = '';

// ---------- face decals (with natural blinks + expressive moods) ----------
const IK = '#17141a', WH = '#fbf7ef', PU = '#17141a';
const EX = 82, LW = 26;
const dots = (g, px = 0, py = 0, r = 1) => {
  g.fillStyle = IK;
  for (const sd of [-1, 1]) { g.beginPath(); g.ellipse(sd * EX + px * 20, py * 20, 24 * r, 30 * r, 0, 0, 7); g.fill(); }
};
const blinkEyes = g => {
  g.strokeStyle = IK; g.lineWidth = 22; g.lineCap = 'round';
  for (const sd of [-1, 1]) { g.beginPath(); g.moveTo(sd * EX - 34, -22); g.quadraticCurveTo(sd * EX, -8, sd * EX + 34, -22); g.stroke(); }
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
  for (const sd of [-1, 1]) { g.beginPath(); g.moveTo(sd * 125, y + tilt * 34); g.quadraticCurveTo(sd * 200, y - 16 - tilt * 2, sd * 275, y - tilt * 34); g.stroke(); }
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
  blink:    g => { blinkEyes(g); mFlat(g, 34); },
  blinkm:   g => { blinkEyes(g); mFrownS(g); },
  blinks:   g => { blinkEyes(g); brows(g, 0.42, -88); mFlat(g, 46); },
  blinkw:   g => { blinkEyes(g); brows(g, -0.45, -142, 32); mO(g, 20, 232); },
};
const bigFace = fn => g => { g.translate(0, -24); g.scale(1.42, 1.22); fn(g); };
const FT = {}, FTC = {};
for (const k in FACES) {
  FT[k] = SR.faceTex(bigFace(FACES[k]), false, true);
  FTC[k] = SR.faceTex(bigFace(g => { FACES[k](g); moust(g); }), false, true);
}
const TALK_PAIR = { calm: 'talk', serious: 'serioust', smug: 'smugt', pale: 'palet', listen: 'talk', flat: 'talk', squint: 'serioust', grin: 'laugh' };
const BLINK_PAIR = {
  calm: 'blinkm',
  listen: 'blinkm',
  flat: 'blink',
  serious: 'blinks',
  smug: 'blinkm',
  grin: 'blinkm',
  wide: 'blinkw',
  pale: 'blinkw',
};
const setFace = (c, mood) => {
  const T = c.opts.moust ? FTC : FT;
  c.faceMesh.material.map = T[mood] || T.calm;
};

// ---------- cast, hand-held props & contact AO ----------
const BASE_CHAR = {
  headCol: '#ffffff', headR: 0.3, bodyW: 0.82, headInk: 0.004, headInkClean: true,
  capBack: true, inkPx: 4.5, headLift: 0.78, headFwd: 0.55, flatHead: true,
  bodyInk: 0.02, headShape: 'rround', roundBottom: true, limbK: 0.6, head: 'ball',
  face: () => {}, rick: true, shoe: '#111', sole: '#111', armCol: '#3a2418',
  legCol: '#2b2230', shoeCol: '#3a2b26', flatCloth: true, noodle: true, mitten: true,
  noHatBadge: true,
};

const HOLD_PROP_TARGETS = {
  paintbrush: 0.48,
  hammer: 0.52,
  lantern: 0.42,
  teapot: 0.38,
  cup: 0.24,
  wallet: 0.26,
  book: 0.34,
  briefcase: 0.44,
  paint_bucket: 0.36,
  flask: 0.30,
  coin_stack: 0.22,
  wood_plank: 0.68,
};

function attachHoldProp(actor, kind) {
  if (!kind || kind === 'none') return null;
  if (!actor.hands || !actor.hands.Right) return null;
  if (actor.holdPropCache.has(kind)) return actor.holdPropCache.get(kind);

  const holder = new THREE.Group();
  const obj = buildStoryProp(kind, SR.toon, actor.opts.holdPropColor || '#d98a38');
  obj.updateMatrixWorld(true);
  const bb = new THREE.Box3().setFromObject(obj);
  const sz = bb.getSize(V(0, 0, 0));
  const maxDim = Math.max(0.05, sz.x, sz.y, sz.z);
  const targetDim = HOLD_PROP_TARGETS[kind] || 0.38;
  const handWS = actor.hands.Right.getWorldScale(V(1, 1, 1)).x || 1;
  const k = (targetDim / maxDim) / handWS;
  obj.scale.setScalar(k);
  const midX = (bb.min.x + bb.max.x) * 0.5;
  const midZ = (bb.min.z + bb.max.z) * 0.5;
  obj.position.set(-midX * k, -bb.min.y * k - (kind === 'paintbrush' || kind === 'hammer' ? 0.04 / handWS : 0.14 / handWS), -midZ * k + 0.04 / handWS);
  if (kind === 'paintbrush' || kind === 'hammer') {
    holder.rotation.set(0.55, 0.2, -0.15);
  } else if (kind === 'lantern' || kind === 'paint_bucket') {
    holder.rotation.set(0.15, 0, 0);
    obj.position.y -= 0.18 / handWS;
  } else if (kind === 'wallet' || kind === 'cup' || kind === 'teapot') {
    holder.rotation.set(0.1, 0.3, 0);
  }
  holder.add(obj);
  holder.visible = false;
  actor.hands.Right.add(holder);
  actor.holdPropCache.set(kind, holder);
  return holder;
}

const ACTORS = new Map();
const ACTOR_LIST = [];
const DEFAULT_SLOTS = [-1.5, 1.5, -3.0, 3.0];
const BASE_ACTOR_SCALE = 0.84;

(STORY.cast || []).forEach((spec, idx) => {
  const c = SR.build({ ...BASE_CHAR, ...spec, noHatBadge: true });
  c.root.scale.setScalar(BASE_ACTOR_SCALE);
  c.root.rotation.order = 'YXZ';
  c.phase = idx * 0.61;
  c.id = spec.id;
  c.baseX = spec.x ?? DEFAULT_SLOTS[idx % DEFAULT_SLOTS.length];
  c.baseZ = spec.z ?? 0.0;
  c.baseRy = spec.ry ?? 0;
  c.baseHoldProp = (spec.holdProp && spec.holdProp !== 'none') ? spec.holdProp : '';
  c.holdPropCache = new Map();
  c.lastPoseName = 'idle';
  c.lastPos = V(c.baseX, 0, c.baseZ);
  c.lastRy = c.baseRy;
  const ao = makeContactAO(0.58, 0.42);
  ao.position.set(c.baseX, 0.012, c.baseZ);
  scene.add(ao);
  c.contactAO = ao;
  c.root.updateMatrixWorld(true);
  if (c.baseHoldProp) attachHoldProp(c, c.baseHoldProp);
  setFace(c, 'calm');
  ACTORS.set(spec.id, c);
  ACTOR_LIST.push(c);
});

// Pre-build any additional holdProps referenced in shots/beats
for (const s of (STORY.shots || [])) {
  const scanCast = (cm) => {
    if (!cm) return;
    for (const [aid, st] of Object.entries(cm)) {
      if (st && st.holdProp && st.holdProp !== 'none' && ACTORS.has(aid)) {
        attachHoldProp(ACTORS.get(aid), st.holdProp);
      }
    }
  };
  scanCast(s.cast);
  if (Array.isArray(s.beats)) for (const b of s.beats) scanCast(b.cast);
}

// ---------- props, contact AO, feathered puddles, ice_block coat/core ----------
const HEAVY_PROPS = new Set([
  'crate', 'ice_block', 'barrel', 'anvil', 'coal_pile', 'scales',
  'chest', 'rock_boulder', 'pedestal', 'gold_pile', 'coin_stack', 'robe_figure', 'chart_board',
]);

function collectColorMats(target) {
  const out = [];
  if (!target) return out;
  const items = Array.isArray(target) ? target : [target];
  for (const it of items) {
    if (!it) continue;
    if (it.color && it.isMaterial) out.push(it);
    else if (it.isMesh && it.material) {
      if (Array.isArray(it.material)) for (const m of it.material) if (m && m.color) out.push(m);
      else if (it.material.color) out.push(it.material);
    } else if (it.traverse) {
      it.traverse(ch => {
        if (ch.isMesh && ch.material) {
          if (Array.isArray(ch.material)) for (const m of ch.material) if (m && m.color) out.push(m);
          else if (ch.material.color) out.push(ch.material);
        }
      });
    }
  }
  return out;
}

const SUPPORT_KINDS = new Set(['barrel', 'crate', 'pedestal', 'anvil', 'chest']);
const STACKABLE_KINDS = new Set([
  'coin_stack', 'gold_pile', 'cup', 'teapot', 'wallet', 'flask', 'lantern',
  'book', 'bomb_timer', 'briefcase', 'trophy', 'ice_block', 'paint_bucket',
  'paintbrush', 'hammer', 'scales', 'clock',
]);

const PROPS = new Map();
const PROP_LIST = [];
(STORY.props || []).forEach((ps, idx) => {
  const obj = buildStoryProp(ps.kind || 'crate', SR.toon, ps.color || '#d98a38');
  const baseScale = ps.scale ?? 1.0;
  obj.updateMatrixWorld(true);
  const bb = new THREE.Box3().setFromObject(obj);
  const sz = bb.getSize(V(0, 0, 0));
  const groundOffsetY = isFinite(bb.min.y) ? -bb.min.y : 0;
  const propHeight = obj.userData.closedHeight ?? Math.max(0.08, isFinite(sz.y) ? sz.y : 0.8);
  const horizR = Math.max(0.32, Math.hypot(sz.x, sz.z) * 0.5);

  obj.scale.setScalar(baseScale);
  obj.position.set(ps.x ?? 0, Math.max(0, ps.y ?? 0) + groundOffsetY * baseScale, ps.z ?? -2.0);
  obj.rotation.y = ps.ry ?? 0;
  obj.visible = ps.visible !== false;
  scene.add(obj);

  const ao = makeContactAO(clamp(horizR * baseScale * 1.18, 0.52, 1.55), 0.38);
  ao.position.set(ps.x ?? 0, 0.018, ps.z ?? -2.0);
  ao.visible = obj.visible;
  scene.add(ao);

  const puddle = makeFeatheredPuddle('#4eb8eb');
  puddle.position.set(ps.x ?? 0, 0.024 + idx * 0.0005, ps.z ?? -2.0);
  puddle.rotation.y = (ps.ry ?? 0) + idx * 1.13;
  puddle.visible = false;
  scene.add(puddle);

  const tintMats = Array.isArray(obj.userData.tintMats) ? obj.userData.tintMats : collectColorMats(obj);
  const coatNode = obj.userData.outerCoat || null;
  const coreNode = obj.userData.innerCore || null;
  const coatMats = collectColorMats(coatNode);
  const coreMats = collectColorMats(coreNode);
  const baseColor = (tintMats[0] && tintMats[0].color) ? tintMats[0].color.clone() : new THREE.Color(ps.color || '#d98a38');
  const baseCoatColor = (coatMats[0] && coatMats[0].color) ? coatMats[0].color.clone() : baseColor.clone();
  const baseCoatOpacity = (coatMats[0] && typeof coatMats[0].opacity === 'number') ? coatMats[0].opacity : 0.65;
  const baseCoreColor = (coreMats[0] && coreMats[0].color) ? coreMats[0].color.clone() : new THREE.Color('#8ee6ff');

  const entry = {
    id: ps.id, obj, spec: ps, ao, puddle,
    tintMats, coatNode, coreNode, coatMats, coreMats,
    baseColor, baseCoatColor, baseCoatOpacity, baseCoreColor,
    groundOffsetY, propHeight, horizR, idx,
    stackParent: (ps.onProp && ps.onProp !== ps.id) ? ps.onProp : '',
    baseWorldX: ps.x ?? 0,
    baseWorldZ: ps.z ?? -2.0,
    animX: ps.x ?? 0,
    animZ: ps.z ?? -2.0,
    topWorldY: propHeight * baseScale,
    waterParts: Array.isArray(obj.userData.waterParts) ? obj.userData.waterParts : null,
    waterLineY: obj.userData.waterLineY ?? propHeight,
    openWater: false,
    blocksActors: true,
    smashChunks: [],
  };
  PROPS.set(ps.id, entry);
  PROP_LIST.push(entry);
});

// Auto-stacking & prop-vs-prop anti-overlap safety pass (prevents coins hidden inside barrels & mid-range clipping!)
for (let i = 0; i < PROP_LIST.length; i++) {
  const a = PROP_LIST[i];
  if (a.stackParent && (!PROPS.has(a.stackParent) || (PROPS.get(a.stackParent).spec.world && PROPS.get(a.stackParent).spec.world !== a.spec.world))) {
    a.stackParent = '';
  }
}
for (let i = 0; i < PROP_LIST.length; i++) {
  for (let j = i + 1; j < PROP_LIST.length; j++) {
    const a = PROP_LIST[i], b = PROP_LIST[j];
    if (a.spec.world && b.spec.world && a.spec.world !== b.spec.world) continue;
    if (a.stackParent === b.id || b.stackParent === a.id) continue;
    const dx = b.baseWorldX - a.baseWorldX;
    const dz = b.baseWorldZ - a.baseWorldZ;
    const d = Math.hypot(dx, dz);
    const minR = (a.horizR * (a.spec.scale ?? 1) + b.horizR * (b.spec.scale ?? 1)) * 0.90;
    if (d < 0.48) {
      const aSup = SUPPORT_KINDS.has(a.spec.kind || '');
      const bSup = SUPPORT_KINDS.has(b.spec.kind || '');
      const aStk = STACKABLE_KINDS.has(a.spec.kind || '');
      const bStk = STACKABLE_KINDS.has(b.spec.kind || '');
      if (aSup && bStk && !b.stackParent) {
        b.stackParent = a.id;
      } else if (bSup && aStk && !a.stackParent) {
        a.stackParent = b.id;
      } else {
        const ux = d > 0.01 ? dx / d : 1, uz = d > 0.01 ? dz / d : 0;
        const push = Math.max(0.28, (minR - d) * 0.5);
        a.baseWorldX -= ux * push; a.baseWorldZ -= uz * push;
        b.baseWorldX += ux * push; b.baseWorldZ += uz * push;
      }
    } else if (d < minR) {
      // Prevent partial interpenetration when two non-stacked props are placed too close!
      const ux = dx / d, uz = dz / d;
      const push = (minR - d) * 0.5;
      a.baseWorldX -= ux * push; a.baseWorldZ -= uz * push;
      b.baseWorldX += ux * push; b.baseWorldZ += uz * push;
    }
  }
}

// ---------- 2D cartoon FX sprites (bubbles, soft backlight halo, dust, steam, lingering debris) ----------
function makeBubble(drawFn, scale = 0.42, depthTest = false, renderOrder = 10) {
  const cv = document.createElement('canvas'); cv.width = cv.height = 128;
  drawFn(cv.getContext('2d'));
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, transparent: true, depthTest, depthWrite: false }));
  s.scale.setScalar(scale); s.visible = false; s.renderOrder = renderOrder; scene.add(s);
  return s;
}
const badgeBubble = (sym, col) => makeBubble(g => {
  g.fillStyle = '#ffffff'; g.beginPath(); g.arc(64, 60, 48, 0, 7); g.fill();
  g.lineWidth = 7; g.strokeStyle = '#2a1612'; g.stroke();
  if (sym === '*') {
    g.fillStyle = col; g.strokeStyle = '#2a1612'; g.lineWidth = 5; g.lineJoin = 'round';
    g.beginPath();
    for (let i = 0; i < 10; i++) {
      const r = i % 2 === 0 ? 31 : 13;
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const px = 64 + Math.cos(a) * r, py = 60 + Math.sin(a) * r;
      if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
    }
    g.closePath(); g.fill(); g.stroke();
  } else {
    g.fillStyle = col; g.font = 'bold 72px InterBlack, Inter, sans-serif'; g.textAlign = 'center'; g.fillText(sym, 64, 86);
  }
}, 0.40);
const BUBBLES = {
  '!': badgeBubble('!', '#ef4444'),
  '?': badgeBubble('?', '#2563eb'),
  '*': badgeBubble('*', '#facc15'),
  'i': badgeBubble('i', '#10b981'),
};

// Subtle soft backlight halo placed BEHIND head/shoulders (never slapped on chest!)
const BACK_HALO = makeBubble(g => {
  const gr = g.createRadialGradient(64, 64, 14, 64, 64, 62);
  gr.addColorStop(0, 'rgba(255,244,196,0.40)');
  gr.addColorStop(0.45, 'rgba(255,214,120,0.18)');
  gr.addColorStop(1, 'rgba(255,204,90,0.0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
}, 1.45, true, 0);

const DUST_POOL = [];
const dustTex = (() => {
  const cv = document.createElement('canvas'); cv.width = cv.height = 64;
  const g = cv.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 2, 32, 32, 28);
  gr.addColorStop(0, 'rgba(246,242,234,0.88)');
  gr.addColorStop(0.55, 'rgba(246,242,234,0.46)');
  gr.addColorStop(1, 'rgba(246,242,234,0.0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
})();
for (let i = 0; i < 26; i++) {
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: dustTex, transparent: true, opacity: 0.68, depthWrite: false }));
  sp.visible = false; sp.renderOrder = 3; scene.add(sp); DUST_POOL.push(sp);
}

const STEAM_POOL = [];
for (let i = 0; i < 22; i++) {
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: dustTex, color: '#f5fbff', transparent: true, opacity: 0.52, depthWrite: false }));
  sp.visible = false; sp.renderOrder = 3; scene.add(sp); STEAM_POOL.push(sp);
}

const DEBRIS_POOL = [];
const _debrisGeo = new THREE.BoxGeometry(0.18, 0.12, 0.16);
for (let i = 0; i < 24; i++) {
  const m = new THREE.Mesh(_debrisGeo, new THREE.MeshStandardMaterial({ color: '#2b303a', roughness: 0.85, metalness: 0.05 }));
  m.visible = false;
  m.castShadow = true;
  m.receiveShadow = true;
  scene.add(m);
  DEBRIS_POOL.push(m);
}

// ---------- pose & locomotion helpers ----------
const UP = V(0, 1, 0);
const Lw = (c, x, y, z) => { c.root.updateMatrixWorld(true); return c.root.localToWorld(V(x, y, z)); };
const dirW = (c, x, y, z) => V(x, y, z).applyQuaternion(c.root.quaternion).normalize();
const LEFT = c => dirW(c, 1, 0, 0);
const armIK = (c, s, target, hint) => SR.limb(c, s + 'Arm', s + 'ForeArm', s + 'Hand', target, hint || dirW(c, (s === 'Left' ? 1 : -1) * 0.7, -0.6, -0.3));
const headC = c => c.head.getWorldPosition(new THREE.Vector3());
const yawTo = (x, z, tx, tz) => Math.atan2(tx - x, tz - z);

function safeClipAt(c, clipName, t) {
  const valid = (SR.CLIPS && SR.CLIPS[clipName]) ? clipName : 'idle';
  SR.clipAt(c, valid, t);
}

function getLocalArmTargets(pose, t, phase) {
  const g = Math.sin(t * 7.2 + phase);
  const b = Math.sin(t * 2.1 + phase) * 0.025;
  switch (pose) {
    case 'talk':     return { L: [0.34, 0.94 + b, 0.14], R: [-0.34, 1.32 + 0.09 * g, 0.28], spine: -0.04 };
    case 'point':    return { L: [0.32, 0.95 + b, 0.1], R: [-0.14, 1.48, 0.62], spine: -0.05 };
    case 'shrug':    return { L: [0.46, 1.46 + b, 0.22], R: [-0.46, 1.46 + b, 0.22], spine: -0.02 };
    case 'panic':    return { L: [0.68 + 0.1 * Math.sin(t * 13), 2.02 + 0.06 * Math.sin(t * 13), 0.1], R: [-0.68 + 0.1 * Math.sin(t * 13), 2.02 - 0.06 * Math.sin(t * 13), 0.1], spine: 0.06 };
    case 'wave':     return { L: [0.32, 0.92 + b, 0.1], R: [-0.48 + 0.16 * Math.sin(t * 10), 1.94, 0.14], spine: -0.02 };
    case 'cheer':    return { L: [0.56, 2.08 + 0.08 * Math.abs(Math.sin(t * 9)), 0.12], R: [-0.56, 2.08 + 0.08 * Math.abs(Math.sin(t * 9)), 0.12], spine: -0.08 };
    case 'laugh':    return { L: [0.22, 1.06 + 0.03 * Math.sin(t * 7.5), 0.24], R: [-0.22, 1.06 + 0.03 * Math.sin(t * 7.5 + 0.4), 0.24], spine: -0.04 };
    case 'facepalm': return { L: [0.3, 0.92 + b, 0.08], R: [-0.04, 1.62, 0.3], spine: 0.14 };
    case 'think':    return { L: [0.22, 1.15, 0.24], R: [-0.08, 1.56, 0.26], spine: 0.06 };
    case 'lean_in':  return { L: [0.34, 1.02, 0.28], R: [-0.34, 1.02, 0.28], spine: 0.22 };
    case 'cower':    return { L: [0.26, 1.48, 0.32], R: [-0.26, 1.48, 0.32], spine: 0.26 };
    case 'hero':     return { L: [0.38, 0.98, 0.12], R: [-0.38, 0.98, 0.12], spine: -0.1 };
    case 'salute':   return { L: [0.3, 0.92 + b, 0.08], R: [-0.18, 1.72, 0.2], spine: -0.06 };
    case 'carry':    return { L: [0.26, 1.18, 0.44], R: [-0.26, 1.18, 0.44], spine: -0.05 };
    case 'type':     return { L: [0.18, 1.02 + 0.03 * Math.sin(t * 26), 0.48], R: [-0.18, 1.02 + 0.03 * Math.sin(t * 29 + 1), 0.48], spine: 0.08 };
    default:         return null;
  }
}

function applySmoothPose(c, curPose, prevPose, blendK, t, locoClip, locoPhase, pointWorldTarget, lookWorldTarget, shotRelT, activeHold, actionInfo) {
  const isMoving = locoClip === 'walk' || locoClip === 'run' || locoClip === 'sneak_pose';
  const actName = actionInfo?.action || '';
  const actU = actionInfo?.u ?? 0;
  const actWorldTarget = actionInfo?.targetPos || null;

  if (isMoving) {
    safeClipAt(c, locoClip, locoPhase);
    if (actName === 'pick_up' && actWorldTarget) {
      // Allow scooping gesture even as actor steps up to the barrel!
      const scoop = actU < 0.32 ? eio(actU / 0.32) : 1.0;
      const sx = actU >= 0.30 && actU < 0.56 ? lerp(0.18, -0.18, (actU - 0.30) / 0.26) : 0;
      const sh = SR.wp(c.bone('RightArm'));
      const tgt = actWorldTarget.clone().add(V(sx, actU >= 0.56 ? 0.22 * eout((actU - 0.56) / 0.25) : 0, 0));
      const reach = sh.clone().add(tgt.sub(sh).clampLength(0.28, 0.94));
      armIK(c, 'Right', Lw(c, -0.30, 1.05, 0.24).lerp(reach, scoop), dirW(c, -1, -0.25, 0.05));
    } else if (curPose === 'carry' || activeHold === 'lantern' || activeHold === 'paint_bucket' || activeHold === 'briefcase') {
      armIK(c, 'Right', Lw(c, -0.26, 1.16 + Math.sin(t * 6.5 + c.phase) * 0.03, 0.40), dirW(c, -1, -0.25, -0.15));
      if (curPose === 'carry') {
        armIK(c, 'Left', Lw(c, 0.26, 1.16 + Math.sin(t * 6.5 + c.phase) * 0.03, 0.40), dirW(c, 1, -0.25, -0.15));
      }
    } else if (curPose === 'point' && pointWorldTarget) {
      const sh = SR.wp(c.bone('RightArm'));
      const pt = sh.clone().add(pointWorldTarget.clone().sub(sh).normalize().multiplyScalar(0.64));
      armIK(c, 'Right', pt, dirW(c, -1, -0.25, 0));
    } else if (curPose === 'wave') {
      armIK(c, 'Right', Lw(c, -0.46 + 0.14 * Math.sin(t * 10), 1.92, 0.14), dirW(c, -1, -0.25, -0.2));
    }
  } else {
    safeClipAt(c, 'idle', t * 0.85 + c.phase * 2.3);
    const f = dirW(c, 0, 0, 1);
    SR.rotWorld(c.bone('LeftArm'), f, 0.46 + 0.035 * Math.sin(t * 1.9 + c.phase));
    SR.rotWorld(c.bone('RightArm'), f, -0.46 - 0.035 * Math.sin(t * 1.9 + c.phase));
    SR.rotWorld(c.bone('LeftForeArm'), f, -0.26);
    SR.rotWorld(c.bone('RightForeArm'), f, 0.26);

    const tgtCur = getLocalArmTargets(curPose, t, c.phase);
    const tgtPrev = getLocalArmTargets(prevPose, t, c.phase);
    if (tgtCur || tgtPrev) {
      const a = tgtPrev || { L: [0.34, 0.9, 0.05], R: [-0.34, 0.9, 0.05], spine: 0 };
      const b = tgtCur || { L: [0.34, 0.9, 0.05], R: [-0.34, 0.9, 0.05], spine: 0 };
      const k = smooth(blendK);
      const lx = lerp(a.L[0], b.L[0], k), ly = lerp(a.L[1], b.L[1], k), lz = lerp(a.L[2], b.L[2], k);
      let rx = lerp(a.R[0], b.R[0], k), ry = lerp(a.R[1], b.R[1], k), rz = lerp(a.R[2], b.R[2], k);
      if (activeHold && curPose === 'idle') {
        rx = -0.28; ry = 1.12 + 0.02 * Math.sin(t * 2.1 + c.phase); rz = 0.34;
      } else if (activeHold && curPose === 'cheer') {
        // Keep held props (e.g. coin_stack) out to the side so they NEVER cover the actor's face!
        rx = -0.62; ry = 1.56 + 0.06 * Math.abs(Math.sin(t * 8)); rz = 0.26;
      }
      const sp = lerp(a.spine, b.spine, k);
      if (Math.abs(sp) > 0.005) SR.rotWorld(c.bone('Spine1'), LEFT(c), sp);
      armIK(c, 'Left', Lw(c, lx, ly, lz), dirW(c, 1, -0.25, -0.2));
      if (actName && actName !== 'none' && actWorldTarget) {
        // Physical verb choreography synced to the prop surface (smoothly eased from resting pose!)
        const sh = SR.wp(c.bone('RightArm'));
        const restR = Lw(c, rx, ry, rz);
        const restL = Lw(c, lx, ly, lz);
        const actIn = smooth(clamp(actU / 0.16));
        let reach = null;
        let leftReach = null;
        let actSpine = 0;
        if (actName === 'paint_stroke') {
          const sweepX = Math.sin(t * 9.5) * 0.22;
          const sweepY = Math.cos(t * 6.0) * 0.16;
          const strokePos = actWorldTarget.clone().add(V(sweepX, sweepY, 0));
          reach = sh.clone().add(strokePos.sub(sh).clampLength(0.28, 0.72));
          actSpine = 0.12 * actIn;
        } else if (actName === 'slam_onto') {
          if (actU < 0.34) {
            const lift = eout(actU / 0.34);
            reach = Lw(c, -0.22, lerp(1.18, 2.08, lift), lerp(0.26, 0.34, lift));
            actSpine = -0.10 * lift;
          } else if (actU < 0.46) {
            const slam = Math.pow((actU - 0.34) / 0.12, 2);
            const highP = Lw(c, -0.22, 2.08, 0.34);
            const lowP = sh.clone().add(actWorldTarget.clone().sub(sh).clampLength(0.25, 0.76));
            reach = highP.lerp(lowP, slam);
            actSpine = lerp(-0.10, 0.24, slam);
          } else {
            const rec = eout(clamp((actU - 0.46) / 0.35));
            const lowP = sh.clone().add(actWorldTarget.clone().sub(sh).clampLength(0.25, 0.76));
            reach = lowP.lerp(Lw(c, -0.34, 1.05, 0.26), rec);
            actSpine = lerp(0.24, 0.0, rec);
          }
        } else if (actName === 'pick_up') {
          // Two-handed barrel-top SCOOP sweep!
          const shR = SR.wp(c.bone('RightArm'));
          const downBase = shR.clone().add(actWorldTarget.clone().sub(shR).clampLength(0.25, 0.94));
          if (actU < 0.28) {
            const grab = eio(actU / 0.28);
            reach = restR.clone().lerp(downBase.clone().add(V(0.16, 0.08, 0)), grab);
            leftReach = restL.clone().lerp(downBase.clone().add(V(-0.18, 0.05, 0)), grab);
            actSpine = 0.14 * grab;
          } else if (actU < 0.56) {
            const sw = (actU - 0.28) / 0.28;
            const arcX = lerp(0.18, -0.18, eio(sw));
            const arcY = Math.sin(sw * Math.PI) * 0.05;
            reach = downBase.clone().add(V(arcX, arcY, 0));
            leftReach = downBase.clone().add(V(-arcX * 0.55 - 0.12, arcY, 0));
            actSpine = 0.14;
          } else {
            const lift = eout(clamp((actU - 0.56) / 0.26));
            reach = downBase.clone().lerp(Lw(c, -0.52, 1.48, 0.30), lift);
            leftReach = downBase.clone().lerp(Lw(c, 0.38, 1.18, 0.24), lift);
            actSpine = lerp(0.14, -0.04, lift);
          }
        } else if (actName === 'drop') {
          if (actU < 0.36) {
            const dropK = eout(actU / 0.36);
            reach = Lw(c, -0.28, lerp(1.32, 0.96, dropK), 0.44);
          } else {
            reach = Lw(c, -0.34, 1.02, 0.18);
          }
        }
        if (Math.abs(actSpine) > 0.005) SR.rotWorld(c.bone('Spine1'), LEFT(c), actSpine);
        if (leftReach) armIK(c, 'Left', restL.clone().lerp(leftReach, actIn), dirW(c, 1, -0.25, 0.05));
        if (reach) {
          armIK(c, 'Right', restR.clone().lerp(reach, actIn), dirW(c, -1, -0.25, 0.05));
        }
      } else if (curPose === 'point' && pointWorldTarget && k > 0.0) {
        const sh = SR.wp(c.bone('RightArm'));
        const pt = sh.clone().add(pointWorldTarget.clone().sub(sh).normalize().multiplyScalar(0.64));
        armIK(c, 'Right', Lw(c, rx, ry, rz).lerp(pt, k), dirW(c, -1, -0.25, 0));
      } else {
        armIK(c, 'Right', Lw(c, rx, ry, rz), dirW(c, -1, -0.25, -0.2));
      }
    } else if (activeHold) {
      armIK(c, 'Right', Lw(c, -0.28, 1.12 + 0.025 * Math.sin(t * 2.1 + c.phase), 0.34), dirW(c, -1, -0.25, -0.2));
    }
    if (curPose === 'nod') {
      SR.rotWorld(c.bone('Head'), LEFT(c), Math.sin(shotRelT * 8.5) * 0.24);
    } else if (curPose === 'shake_head') {
      SR.rotWorld(c.bone('Head'), UP, Math.sin(shotRelT * 10.5) * 0.30);
    }
  }

  // Keep eyes & front face clearly readable toward the +Z camera!
  if (lookWorldTarget) {
    const hc = headC(c);
    const desiredYaw = yawTo(hc.x, hc.z, lookWorldTarget.x, lookWorldTarget.z);
    const maxYaw = isMoving ? 0.34 : 0.48;
    const microDart = Math.sin(t * 0.9 + c.phase * 4.1) * 0.035;
    let relYaw = clamp(wrapAng(desiredYaw - c.root.rotation.y) + microDart, -maxYaw, maxYaw);
    // Clamp total head orientation within ±46° of camera so faces are NEVER turned away!
    const totalYaw = clamp(wrapAng(c.root.rotation.y + relYaw), -0.80, 0.80);
    relYaw = totalYaw - c.root.rotation.y;
    SR.rotWorld(c.bone('Head'), UP, relYaw * (isMoving ? 0.70 : 0.85));
    const hDist = Math.max(0.5, Math.hypot(lookWorldTarget.x - hc.x, lookWorldTarget.z - hc.z));
    const pitch = clamp(Math.atan2(hc.y - lookWorldTarget.y, hDist), -0.14, 0.18);
    if (Math.abs(pitch) > 0.015 && curPose !== 'nod') {
      SR.rotWorld(c.bone('Head'), LEFT(c), pitch * 0.65);
    }
  }
}

// ---------- build expanded Director v2 segment timeline (v1 & v2 compatible) ----------
const SEGMENTS = [];
let cursor = 0;
let lastWorld = defaultWorldName;
let lastMood = STORY.mood || 'day';
const runningActorState = new Map();
for (const [id, c] of ACTORS.entries()) {
  runningActorState.set(id, {
    x: c.baseX, z: c.baseZ, ry: c.baseRy,
    pose: 'idle', mood: 'calm', holdProp: c.baseHoldProp,
  });
}

const rawShots = Array.isArray(STORY.shots) ? STORY.shots : [];
for (let i = 0; i < rawShots.length; i++) {
  const s = rawShots[i];
  const line = s.lineId ? LINES_MAP.get(s.lineId) : null;
  const t0 = s.t0 != null ? Number(s.t0) : (line ? Math.max(0, line.start - 0.06) : cursor);
  let dur = s.dur != null ? Number(s.dur) : 0;
  if (!dur) {
    const next = rawShots[i + 1];
    const nextLine = next?.lineId ? LINES_MAP.get(next.lineId) : null;
    if (next && (next.t0 != null || nextLine)) {
      const nextT0 = next.t0 != null ? Number(next.t0) : Math.max(0, nextLine.start - 0.06);
      dur = Math.max(0.9, nextT0 - t0);
    } else if (line) {
      dur = Math.max(1.6, line.end - t0 + 0.35);
    } else {
      dur = 3.0;
    }
  }

  const worldName = (s.world && WORLD_BUILDERS[s.world]) ? s.world : lastWorld;
  const moodName = (s.mood && MOODS[s.mood]) ? s.mood : lastMood;
  const prevMood = lastMood;
  const worldChanged = i > 0 && worldName !== lastWorld;

  // Build sorted beat list inside parent shot [0, dur)
  const mergeBeatDeep = (a, b) => {
    const out = { ...a, ...b };
    if (a.cam || b.cam) {
      const ca = typeof a.cam === 'object' ? a.cam : (a.cam ? { preset: a.cam } : {});
      const cb = typeof b.cam === 'object' ? b.cam : (b.cam ? { preset: b.cam } : {});
      out.cam = { ...ca, ...cb };
    }
    if (a.propAnims || b.propAnims) {
      const mp = { ...(a.propAnims || {}) };
      for (const [pid, pa] of Object.entries(b.propAnims || {})) {
        mp[pid] = { ...(mp[pid] || {}), ...pa };
      }
      out.propAnims = mp;
    }
    if (a.cast || b.cast) {
      const mc = { ...(a.cast || {}) };
      for (const [cid, cs] of Object.entries(b.cast || {})) {
        mc[cid] = { ...(mc[cid] || {}), ...cs };
      }
      out.cast = mc;
    }
    out.diagram = b.diagram || a.diagram;
    out.flash = !!(a.flash || b.flash);
    out.shake = Math.max(Number(a.shake || 0), Number(b.shake || 0));
    return out;
  };
  const rawBeats = Array.isArray(s.beats) && s.beats.length > 0 ? s.beats : null;
  let subSpecs;
  if (rawBeats) {
    let lastWordT = -Infinity;
    const resolved = rawBeats.map((b, bi) => {
      let relT = null;
      if (b.atWord) {
        const wt = findWordTime(s.lineId, b.atWord, lastWordT);
        if (wt != null) {
          relT = clamp(wt - t0 - 0.04, 0, Math.max(0, dur - 0.22));
          lastWordT = Math.max(lastWordT, wt + 0.04);
        }
      }
      if (relT == null && b.atFrac != null) {
        relT = clamp(Number(b.atFrac) * dur, 0, Math.max(0, dur - 0.22));
      }
      if (relT == null) {
        relT = clamp((bi / rawBeats.length) * dur, 0, Math.max(0, dur - 0.22));
      }
      return { relT, beat: b, bi };
    }).sort((a, b) => a.relT - b.relT || a.bi - b.bi);

    // Ensure coverage from relT = 0
    if (resolved[0].relT > 0.16) {
      resolved.unshift({ relT: 0, beat: {}, bi: -1 });
    } else {
      resolved[0].relT = 0;
    }

    // Deep-merge near-duplicate timestamps (< 0.24s apart) so no actor/prop overrides are wiped!
    const pruned = [];
    for (const item of resolved) {
      if (pruned.length > 0 && item.relT - pruned[pruned.length - 1].relT < 0.24) {
        pruned[pruned.length - 1].beat = mergeBeatDeep(pruned[pruned.length - 1].beat, item.beat);
      } else {
        pruned.push(item);
      }
    }
    subSpecs = pruned.map((item, idx) => {
      const endRel = idx + 1 < pruned.length ? pruned[idx + 1].relT : dur;
      return {
        segT0: t0 + item.relT,
        segDur: Math.max(0.24, endRel - item.relT),
        isFirstBeat: idx === 0,
        beat: item.beat,
      };
    });
  } else {
    subSpecs = [{ segT0: t0, segDur: dur, isFirstBeat: true, beat: null }];
  }

  const baseCamObj = typeof s.cam === 'object' && s.cam ? s.cam : (s.cam ? { preset: s.cam } : {});
  for (let bi = 0; bi < subSpecs.length; bi++) {
    const { segT0, segDur, isFirstBeat, beat } = subSpecs[bi];
    const b = beat || {};
    let mergedCam = baseCamObj;
    if (b.cam) {
      const bCamObj = typeof b.cam === 'object' ? b.cam : { preset: b.cam };
      const switchPreset = bCamObj.preset && bCamObj.preset !== baseCamObj.preset;
      mergedCam = { ...baseCamObj, ...bCamObj };
      // Do not leak a parent shot's propTarget onto an actor-focused beat preset!
      if (switchPreset && !Object.prototype.hasOwnProperty.call(bCamObj, 'propTarget')
          && bCamObj.preset !== 'ecu_prop' && bCamObj.preset !== 'ots_prop') {
        delete mergedCam.propTarget;
      }
    }
    const mergedPropAnims = {};
    const shotPropAnims = {};
    if (s.propAnims) {
      for (const [pid, pa] of Object.entries(s.propAnims)) {
        shotPropAnims[pid] = { ...pa };
        // Keep continuous shot-level prop effects (melt/steam/bob/spin/shake/colorTo/scaleY/moveTo) alive across sub-beats
        if (isFirstBeat) {
          mergedPropAnims[pid] = { ...pa, _spanT0: t0, _spanDur: dur, _fromShot: false };
        } else {
          const cont = {};
          for (const ck of ['effect', 'steam', 'puddle', 'colorTo', 'coatColorTo', 'innerColorTo', 'coatOpacity', 'scaleY', 'scaleTo', 'moveTo', 'visible']) {
            if (pa[ck] !== undefined) cont[ck] = pa[ck];
          }
          if (cont.effect === 'pop_in' || cont.effect === 'slam' || cont.effect === 'smash') delete cont.effect;
          if (Object.keys(cont).length) mergedPropAnims[pid] = { ...cont, _spanT0: t0, _spanDur: dur, _fromShot: true };
        }
      }
    }
    if (b.propAnims) {
      for (const [pid, pa] of Object.entries(b.propAnims)) {
        mergedPropAnims[pid] = { ...(mergedPropAnims[pid] || {}), ...pa, _spanT0: segT0, _spanDur: segDur, _fromShot: false };
      }
    }
    const diagSpec = b.diagram || (isFirstBeat ? s.diagram : (mergedCam.preset === 'diagram_board' ? s.diagram : null)) || null;
    const isSubBeat = !isFirstBeat;
    const actorPlans = {};

    for (const [id] of ACTORS.entries()) {
      const prev = runningActorState.get(id);
      const baseSt = (s.cast && s.cast[id]) || {};
      const beatSt = (b.cast && b.cast[id]) || {};
      // Fix: merge beat[0].cast ON TOP of baseSt instead of discarding beat[0].cast!
      const st = isFirstBeat ? { ...baseSt, ...beatSt } : { ...beatSt };

      const hasMoveInBeat = !!(beatSt.moveTo || beatSt.x != null || beatSt.z != null);
      const baseEndX = baseSt.moveTo ? baseSt.moveTo[0] : (baseSt.x ?? null);
      const baseEndZ = baseSt.moveTo ? baseSt.moveTo[1] : (baseSt.z ?? null);
      const moveFromBase = isFirstBeat ? (baseSt.moveTo || baseSt.x != null || baseSt.z != null) : (!hasMoveInBeat && (baseSt.moveTo != null));

      const startX = st.fromX ?? prev.x;
      const startZ = st.fromZ ?? prev.z;
      const endX = st.moveTo ? st.moveTo[0] : (st.x ?? (moveFromBase && baseEndX != null ? baseEndX : startX));
      const endZ = st.moveTo ? st.moveTo[1] : (st.z ?? (moveFromBase && baseEndZ != null ? baseEndZ : startZ));
      const dist = Math.hypot(endX - startX, endZ - startZ);
      const endRy = st.ry ?? prev.ry;
      const pose = st.pose || (isFirstBeat ? (dist > 0.35 ? (st.moveMode === 'run' ? 'run' : 'walk') : 'idle') : prev.pose);
      const mood = st.mood || (isFirstBeat ? 'calm' : prev.mood);
      let holdProp = prev.holdProp;
      if (Object.prototype.hasOwnProperty.call(st, 'holdProp')) {
        holdProp = (st.holdProp && st.holdProp !== 'none') ? st.holdProp : '';
      }
      const beatHasAction = Object.prototype.hasOwnProperty.call(beatSt, 'action');
      const baseAction = (baseSt.action && baseSt.action !== 'none') ? baseSt.action : '';
      const resolvedAction = beatHasAction
        ? ((beatSt.action && beatSt.action !== 'none') ? beatSt.action : '')
        : ((isFirstBeat || baseAction) ? baseAction : '');
      const actionFromBase = !beatHasAction && !!baseAction;
      const resolvedActionTarget = beatHasAction
        ? (beatSt.actionTarget || beatSt.targetProp || (resolvedAction ? (beatSt.faceAt || beatSt.pointAt || baseSt.actionTarget || baseSt.targetProp || '') : ''))
        : (baseSt.actionTarget || baseSt.targetProp || (resolvedAction ? (baseSt.faceAt || baseSt.pointAt || '') : ''));
      const baseSpeakerLine = baseSt.lipSyncLine || (baseSt.pose === 'talk' ? s.lineId : '');
      const resolvedLipSync = Object.prototype.hasOwnProperty.call(beatSt, 'lipSyncLine')
        ? beatSt.lipSyncLine
        : (st.lipSyncLine || (pose === 'talk' ? s.lineId : baseSpeakerLine));

      // Preserve parent-shot walk timing across sub-beats when a move belongs to baseSt
      const planStartX = isFirstBeat ? startX : ((moveFromBase && !hasMoveInBeat) ? (baseSt.fromX ?? prev.shotStartX ?? startX) : startX);
      const planStartZ = isFirstBeat ? startZ : ((moveFromBase && !hasMoveInBeat) ? (baseSt.fromZ ?? prev.shotStartZ ?? startZ) : startZ);
      const planEndX = (moveFromBase && !hasMoveInBeat && baseEndX != null) ? baseEndX : endX;
      const planEndZ = (moveFromBase && !hasMoveInBeat && baseEndZ != null) ? baseEndZ : endZ;
      const planMoveT0 = (moveFromBase && !hasMoveInBeat) ? t0 : segT0;
      const planMoveDur = (moveFromBase && !hasMoveInBeat) ? dur : segDur;
      const beatEndMoveU = eio(clamp(((segT0 + segDur - planMoveT0) / Math.max(0.24, planMoveDur)) * ((st.moveMode || baseSt.moveMode) === 'run' ? 1.15 : 1.0)));
      const nextStepStart = (moveFromBase && !hasMoveInBeat) ? lerp(planStartX, planEndX, beatEndMoveU) : planEndX;
      const nextStepZ = (moveFromBase && !hasMoveInBeat) ? lerp(planStartZ, planEndZ, beatEndMoveU) : planEndZ;
      actorPlans[id] = {
        startX: planStartX,
        startZ: planStartZ,
        endX: planEndX,
        endZ: planEndZ,
        moveT0: planMoveT0,
        moveDur: planMoveDur,
        dist: Math.hypot(planEndX - planStartX, planEndZ - planStartZ),
        startRy: prev.ry, endRy,
        prevPose: (worldChanged && isFirstBeat) ? pose : prev.pose,
        pose,
        mood,
        holdProp,
        moveMode: st.moveMode || baseSt.moveMode || (dist > 3.2 ? 'run' : dist > 0.25 ? 'walk' : 'stay'),
        faceAt: st.faceAt ?? (isFirstBeat ? '' : (baseSt.faceAt || '')),
        pointAt: st.pointAt ?? (isFirstBeat ? '' : (baseSt.pointAt || '')),
        action: resolvedAction,
        actionTarget: resolvedActionTarget,
        actionStartT: actionFromBase ? t0 : segT0,
        actionDur: actionFromBase ? dur : segDur,
        lipSyncLine: resolvedLipSync,
        bubble: st.bubble !== undefined ? st.bubble : (isFirstBeat ? '' : ''),
        hop: !!st.hop,
        glow: st.glow !== undefined ? !!st.glow : (isFirstBeat ? false : !!baseSt.glow),
      };
      const finalEndX = (bi === subSpecs.length - 1) ? actorPlans[id].endX : nextStepStart;
      const finalEndZ = (bi === subSpecs.length - 1) ? actorPlans[id].endZ : nextStepZ;
      runningActorState.set(id, {
        x: finalEndX, z: finalEndZ, ry: endRy, pose, mood, holdProp,
        shotStartX: isFirstBeat ? startX : (prev.shotStartX ?? startX),
        shotStartZ: isFirstBeat ? startZ : (prev.shotStartZ ?? startZ),
      });
    }

    SEGMENTS.push({
      lineId: s.lineId,
      worldName,
      moodName,
      prevMood,
      worldChanged: worldChanged && isFirstBeat,
      parentT0: t0,
      parentDur: dur,
      t0: segT0,
      dur: segDur,
      isSubBeat,
      train: s.train || {},
      cam: mergedCam,
      propAnims: mergedPropAnims,
      diagram: diagSpec,
      flash: !!b.flash || (worldChanged && isFirstBeat && b.flash !== false),
      shake: Number(b.shake || 0),
      actorPlans,
    });
  }

  lastWorld = worldName;
  lastMood = moodName;
  cursor = t0 + dur;
}
SEGMENTS.sort((a, b) => a.t0 - b.t0);
const TOTAL_DUR = TIMING?.duration || STORY.duration || Math.max(10, cursor);

// ---------- smooth mood & lighting interpolation ----------
const _cTmp1 = new THREE.Color(), _cTmp2 = new THREE.Color();
function applyInterpolatedMood(prevName, curName, k, glowMats) {
  const a = MOODS[prevName] || MOODS.day;
  const b = MOODS[curName] || MOODS.day;
  SKY.skyUniforms.uTop.value.copy(_cTmp1.set(a.skyTop)).lerp(_cTmp2.set(b.skyTop), k);
  SKY.skyUniforms.uMid.value.copy(_cTmp1.set(a.skyMid)).lerp(_cTmp2.set(b.skyMid), k);
  SKY.skyUniforms.uHor.value.copy(_cTmp1.set(a.skyHor)).lerp(_cTmp2.set(b.skyHor), k);
  SKY.cloudMat.color.copy(_cTmp1.set(a.skyHor)).lerp(_cTmp2.set(b.skyHor), k).lerp(_cTmp2.set('#ffffff'), 0.55);

  scene.fog.color.copy(_cTmp1.set(a.fog)).lerp(_cTmp2.set(b.fog), k);
  scene.fog.near = lerp(a.fogNear, b.fogNear, k);
  scene.fog.far = lerp(a.fogFar, b.fogFar, k);

  sun.color.copy(_cTmp1.set(a.sun)).lerp(_cTmp2.set(b.sun), k);
  sun.intensity = lerp(a.si, b.si, k);
  SUNDIR.copy(a.sunDir).lerp(b.sunDir, k).normalize();

  hemi.color.copy(_cTmp1.set(a.hemiTop)).lerp(_cTmp2.set(b.hemiTop), k);
  hemi.groundColor.copy(_cTmp1.set(a.hemiBot)).lerp(_cTmp2.set(b.hemiBot), k);
  hemi.intensity = lerp(a.hemi, b.hemi, k);

  if (hasIBL && 'environmentIntensity' in scene) {
    const envTarget = (name) => (name === 'night' || name === 'storm') ? 0.14 : (name === 'sunset' || name === 'golden') ? 0.36 : 0.48;
    scene.environmentIntensity = lerp(envTarget(prevName), envTarget(curName), k);
  }

  renderer.toneMappingExposure = lerp(a.exp, b.exp, k);
  U.uSat.value = lerp(a.sat, b.sat, k);
  U.uCon.value = lerp(a.con, b.con, k);
  U.uWarm.value = lerp(a.warm, b.warm, k);
  U.uTeal.value = lerp(a.teal, b.teal, k);
  U.uVig.value = lerp(a.vig, b.vig, k);

  const glowAmt = lerp(a.glow, b.glow, k);
  if (glowMats) {
    for (const gm of glowMats) {
      if (gm && gm.color) {
        if (!gm.userData.baseCol) gm.userData.baseCol = gm.color.clone();
        gm.color.copy(gm.userData.baseCol).multiplyScalar(0.55 + glowAmt * 0.55);
      }
      if (gm && gm.userData && gm.userData.beamFade) {
        gm.opacity = clamp((glowAmt - 0.55) * 0.10, 0.0, 0.13);
      }
    }
  }
}

// ---------- Director v3 smooth camera choreography (glides + pushK + 7-frame micro kicks, ZERO wobble!) ----------
let focus = V(0, 1.2, 0), dofOn = null, shadowRadius = 10;

function computeCamPose(seg, t, diagCenterWorld) {
  const relT = Math.max(0, t - seg.t0);
  const dur = Math.max(0.24, seg.dur);
  const rawU = clamp(relT / dur);
  const uDrift = glide(rawU);
  const pk = pushK(relT, 0.0016);
  const cam = seg.cam || {};
  const preset = typeof cam === 'string' ? cam : (cam.preset || 'hero_low');

  let speakerId = null;
  for (const [aid, pl] of Object.entries(seg.actorPlans || {})) {
    if (pl.lipSyncLine && pl.lipSyncLine === seg.lineId) { speakerId = aid; break; }
  }
  const actorA = ACTORS.get(cam.target) || ACTORS.get(speakerId) || ACTOR_LIST[0];
  const actorB = ACTORS.get(cam.toTarget)
    || (speakerId && speakerId !== actorA?.id ? ACTORS.get(speakerId) : null)
    || ACTOR_LIST.find(a => a.id !== actorA?.id)
    || actorA;
  const hcA = actorA ? headC(actorA) : V(0, 1.35, 0);
  const hcB = actorB ? headC(actorB) : V(1.4, 1.35, 0);
  const propEntry = cam.propTarget ? PROPS.get(cam.propTarget) : null;
  // Center on stacked prop + top rim of its support so "coins ON barrel" reads clearly!
  const propPos = propEntry
    ? V(
        propEntry.obj.position.x,
        propEntry.stackParent
          ? Math.max(0.55, propEntry.obj.position.y + 0.06)
          : Math.max(0.32, propEntry.obj.position.y + propEntry.propHeight * (propEntry.spec.scale ?? 1) * 0.42),
        propEntry.obj.position.z
      )
    : hcA;

  const aspect = WW / HH;
  const fitDist = (span, fovDeg) => Math.max(2.9, span / (2 * Math.tan(THREE.MathUtils.degToRad(fovDeg / 2)) * aspect));
  const activeSpan = Math.max(2.1, hcA.distanceTo(hcB) + 1.15);
  const activeMid = hcA.clone().lerp(hcB, 0.5);

  let pos, tgt, fov = 42, roll = 0, dof = null, shRad = 10;

  if (preset === 'diagram_board' && diagCenterWorld) {
    fov = 42;
    const distH = (DIAG_H * 1.66) / (2 * Math.tan(THREE.MathUtils.degToRad(fov / 2)));
    const distW = (DIAG_W * 1.28) / (2 * Math.tan(THREE.MathUtils.degToRad(fov / 2)) * aspect);
    // Gentle continuous drift on diagram boards so swapping boards never snaps from 0.78x to 1.0x!
    const d = Math.max(distH, distW, 3.65) * pushK(relT, 0.0004);
    // Lift board slightly in 9:16 frame so bottom tray stays clear of Shorts captions!
    tgt = diagCenterWorld.clone().add(V(0, -0.54, 0));
    pos = V(diagCenterWorld.x, diagCenterWorld.y - 0.36, diagCenterWorld.z + d);
  } else if (preset === 'ecu_prop') {
    fov = 38;
    const pScale = propEntry ? (propEntry.spec.scale ?? 1) : 1;
    const pWidth = propEntry ? Math.max(0.95, propEntry.horizR * pScale * 2.95) : 1.0;
    const baseD = Math.min(6.2, Math.max(2.75, fitDist(pWidth, fov))) * pk;
    let actorNearLow = false;
    if (propEntry && propPos.y < 0.75) {
      for (const a of ACTOR_LIST) {
        if (Math.hypot(a.root.position.x - propPos.x, a.root.position.z - propPos.z) < 1.9) { actorNearLow = true; break; }
      }
    }
    tgt = propPos.clone().add(V(0, propEntry?.stackParent ? -0.10 : (actorNearLow ? -0.02 : 0.04), 0));
    pos = V(propPos.x + (actorNearLow ? 0.58 : 0.34), propPos.y + (actorNearLow ? 1.08 : 0.58), propPos.z + (actorNearLow ? Math.max(baseD, 3.05) : baseD));
    dof = [pos.distanceTo(tgt), 0.0072];
  } else if (preset === 'ecu_face') {
    const side = (actorA?.id === 'doubter' ? -0.24 : 0.24);
    tgt = hcA.clone().add(V(0, 0.02, 0));
    pos = V(hcA.x + side, hcA.y + 0.02, hcA.z + 2.38 * pk);
    fov = 33;
    dof = [pos.distanceTo(hcA), 0.009];
  } else if (preset === 'low_dutch') {
    const d = 3.25 * pk;
    const tilt = (actorA?.id === 'doubter' ? -0.075 : 0.075);
    tgt = hcA.clone().add(V(0, -0.18, 0));
    pos = V(hcA.x + lerp(-0.32, 0.22, uDrift), 0.76, hcA.z + d);
    fov = 38; roll = tilt;
    dof = [pos.distanceTo(hcA), 0.008];
  } else if (preset === 'top_down') {
    shRad = 14;
    fov = 44;
    const cx = propEntry ? lerp(activeMid.x, propPos.x, 0.5) : activeMid.x;
    const cz = propEntry ? lerp(activeMid.z, propPos.z, 0.5) : activeMid.z;
    const topD = Math.max(7.1, fitDist(activeSpan * 1.15, fov)) * pk;
    tgt = V(cx, 0.22, cz - 0.30);
    pos = V(cx + lerp(-0.45, 0.45, uDrift), topD, cz + Math.max(3.4 * pk, topD * 0.44));
  } else if (preset === 'establish_crane') {
    shRad = 14;
    fov = 46;
    const d = Math.max(4.4, fitDist(activeSpan * 1.15, fov)) * pk;
    tgt = V(activeMid.x, 0.90, activeMid.z - 0.35);
    pos = V(activeMid.x + lerp(-0.85, 0.32, uDrift), lerp(2.85, 1.88, uDrift), activeMid.z + d);
  } else if (preset === 'hero_low') {
    const d = 3.25 * pk;
    tgt = hcA.clone().add(V(0, -0.22, 0));
    pos = V(hcA.x + lerp(-0.24, 0.20, uDrift), 1.18, hcA.z + d);
    fov = 38;
    dof = [pos.distanceTo(hcA), 0.0082];
  } else if (preset === 'track_follow') {
    tgt = hcA.clone().add(V(0, -0.22, 0));
    pos = V(hcA.x + lerp(0.85, -0.45, uDrift), 1.48, hcA.z + 3.85 * pk);
    fov = 42;
    dof = [pos.distanceTo(hcA), 0.0065];
  } else if (preset === 'two_shot') {
    fov = 44;
    const dist = Math.min(10.4, fitDist(activeSpan * 1.15, fov)) * pk;
    tgt = activeMid.clone().add(V(0, -0.22, 0));
    pos = V(activeMid.x + lerp(0.45, -0.42, uDrift), 1.56, activeMid.z + dist);
  } else if (preset === 'ots_actor') {
    // Keep 3/4 front bias so the target actor's face stays clear & readable (never side-profiled!)
    const sideSign = hcB.x >= hcA.x ? 1 : -1;
    const dist = 3.35 * pk;
    tgt = hcA.clone().add(V(0, -0.14, 0));
    pos = V(hcA.x + sideSign * 0.58, hcA.y + 0.06, hcA.z + dist);
    fov = 38;
    dof = [pos.distanceTo(hcA), 0.009];
  } else if (preset === 'ots_prop') {
    let nearActor = actorA;
    let bestD = Infinity;
    for (const a of ACTOR_LIST) {
      const dd = headC(a).distanceTo(propPos);
      if (dd < bestD) { bestD = dd; nearActor = a; }
    }
    const nearH = nearActor ? headC(nearActor) : propPos;
    const usePair = bestD < 4.0;
    const frameTgt = usePair ? propPos.clone().lerp(nearH, 0.42) : propPos.clone().add(V(0, 0.25, 0));
    const pairSpan = usePair ? Math.max(2.0, propPos.distanceTo(nearH) + 1.15) : 2.1;
    const dist = Math.min(9.8, fitDist(pairSpan, 40)) * pk;
    const sideBias = usePair ? (nearH.x <= propPos.x ? 0.65 : -0.65) : 0.55;
    tgt = frameTgt.clone().add(V(0, -0.12, 0));
    pos = V(frameTgt.x + sideBias, Math.max(1.38, frameTgt.y + 0.52), Math.max(propPos.z, nearH.z) + dist);
    fov = 40;
    dof = [pos.distanceTo(propPos), 0.0080];
  } else if (preset === 'whip_pan') {
    const w = glide(clamp(relT / Math.min(0.45, dur * 0.8)));
    const dist = Math.min(10.4, Math.max(4.0, fitDist(activeSpan * 1.10, 44))) * pk;
    tgt = hcA.clone().lerp(hcB, w).add(V(0, -0.16, 0));
    pos = V(lerp(activeMid.x, tgt.x, w * 0.42), 1.56, Math.max(hcA.z, hcB.z) + dist);
    const whipPulse = (w > 0.04 && w < 0.94) ? Math.sin(w * Math.PI) : 0;
    fov = 44 + whipPulse * 3.0;
    roll = whipPulse * 0.04;
    dof = [pos.distanceTo(tgt), 0.0062];
  } else if (preset === 'dolly_zoom') {
    const hasProp = !!(cam.propTarget && propEntry);
    const spanH = hasProp ? Math.max(1.18, (hcA.distanceTo(propPos) + 1.05) * 0.92) : 1.18;
    const dz = lerp(2.95, 4.45, uDrift) * (spanH / 1.18);
    fov = clamp(2 * Math.atan(spanH / Math.max(1.5, dz)) * 180 / Math.PI, 28, 52);
    tgt = hasProp ? hcA.clone().lerp(propPos, 0.48) : hcA.clone().add(V(0, -0.14, 0));
    pos = V(tgt.x + 0.20, 1.48, tgt.z + dz);
    roll = -0.032 * uDrift;
    dof = [dz, 0.0085];
  } else if (preset === 'orbit_reveal') {
    const ang = lerp(-0.42, 0.42, uDrift);
    const r = 4.15 * pk;
    tgt = hcA.clone().add(V(0, -0.18, 0));
    pos = V(hcA.x + Math.sin(ang) * r, 1.76 + 0.12 * Math.cos(ang), Math.max(hcA.z, 0.5) + Math.cos(ang) * r);
    fov = 42;
  } else if (preset === 'dramatic_push') {
    const hasProp = !!(cam.propTarget && propEntry);
    const pushSpan = hasProp ? Math.max(1.3, hcA.distanceTo(propPos) + 1.05) : 1.3;
    const d = Math.min(9.6, Math.max(3.35, hasProp ? fitDist(pushSpan, 39) : 3.35)) * pk;
    tgt = hasProp ? hcA.clone().lerp(propPos, 0.45) : hcA.clone().add(V(0, -0.16, 0));
    pos = V(tgt.x + lerp(-0.28, 0.18, uDrift), 1.46, tgt.z + d);
    fov = 39; roll = 0.015 * uDrift;
    dof = [pos.distanceTo(tgt), 0.0082];
  } else if (preset === 'action_tilt') {
    const dist = Math.min(9.8, fitDist(activeSpan * 1.08, 42)) * pk;
    tgt = activeMid.clone().add(V(0, -0.10, 0));
    pos = V(activeMid.x + lerp(-0.42, 0.48, uDrift), 1.28, activeMid.z + dist);
    fov = 42; roll = 0.055 * Math.sin(rawU * Math.PI);
  } else {
    // wide_pullback
    shRad = 14;
    fov = 46;
    const d = Math.max(4.4, fitDist(activeSpan * 1.15, fov));
    tgt = V(activeMid.x, 0.86, activeMid.z - 0.35);
    pos = V(activeMid.x + lerp(-0.3, 0.45, uDrift), lerp(1.78, 2.75, uDrift), activeMid.z + lerp(d - 0.4, d + 1.0, uDrift));
  }
  return { pos, tgt, fov, roll, dofOn: dof, shadowRadius: shRad };
}

function applyCamera(activeIdx, t, kickAgeSec, kickAmp, diagCenterWorld) {
  const seg = SEGMENTS[activeIdx];
  const relT = Math.max(0, t - seg.t0);
  const cur = computeCamPose(seg, t, diagCenterWorld);

  let pos = cur.pos.clone();
  let tgt = cur.tgt.clone();
  let fov = cur.fov;
  let roll = cur.roll;
  dofOn = cur.dofOn;
  shadowRadius = cur.shadowRadius;

  // Symmetric smootherstep glide across consecutive beats in the same world (no jarring snaps!)
  if (activeIdx > 0 && !seg.worldChanged && !seg.flash && seg.cam?.preset !== 'diagram_board') {
    const prevSeg = SEGMENTS[activeIdx - 1];
    const prevWasDiag = !!(prevSeg.diagram && (prevSeg.cam?.preset === 'diagram_board' || prevSeg.diagram.forceVisible));
    const curIsDiag = !!(seg.diagram && (seg.cam?.preset === 'diagram_board' || seg.diagram.forceVisible));
    const glideDur = seg.cam?.preset === 'whip_pan' ? 0.38 : 0.62;
    if (!prevWasDiag && !curIsDiag && relT < glideDur) {
      const prevPose = computeCamPose(prevSeg, seg.t0 - 0.001, null);
      if (prevPose.pos.distanceTo(cur.pos) < 12.0) {
        const g = glide(relT / glideDur);
        pos.lerpVectors(prevPose.pos, cur.pos, g);
        tgt.lerpVectors(prevPose.tgt, cur.tgt, g);
        fov = lerp(prevPose.fov, cur.fov, g);
        roll = lerp(prevPose.roll, cur.roll, g);
      }
    }
  }

  // Crisp 7-frame (0.23s) micro impact kick ONLY (zero sinusoidal shake, zero roll wobble!)
  const [kx, ky] = impactKick(kickAgeSec, kickAmp);
  if (kx !== 0 || ky !== 0) {
    pos.x += kx; pos.y += ky;
    tgt.x += kx * 0.25; tgt.y += ky * 0.25;
  }

  camera.position.copy(pos);
  camera.up.set(0, 1, 0);
  camera.lookAt(tgt);
  if (roll) camera.rotateZ(roll);
  camera.fov = fov;
  camera.aspect = WW / HH;
  camera.updateProjectionMatrix();
  focus.copy(tgt);
}

// ---------- offscreen 2D-canvas animated safe-zone captions (?cap=1) ----------
const WEAK_END_WORDS = new Set([
  'of', 'a', 'an', 'in', 'on', 'at', 'to', 'for', 'the', 'and', 'but', 'or',
  'by', 'with', 'from', 'into', 'his', 'her', 'its', 'my', 'your', 'our', 'their',
  'was', 'is', 'are', 'were', 'as', 'if', 'so', 'no', 'not',
]);
const SPEAKER_TINTS = {
  narrator: '#ffffff',
  hero: '#7dd3fc',
  doubter: '#fca5a5',
};

const stripEdgeQuotes = s => String(s || '').replace(/^["'“”‘’]+|["'“”‘’]+$/g, '');

const CAP_CHUNKS = [];
if (CAP_ON && TIMING && Array.isArray(TIMING.lines)) {
  for (const l of TIMING.lines) {
    const lw = l.words || [];
    if (!lw.length) continue;
    const speaker = String(l.speaker || LINE_SPEAKER.get(l.id) || 'narrator').toLowerCase();
    const chunks = [];
    let cur = [];
    for (let i = 0; i < lw.length; i++) {
      const w = lw[i];
      cur.push(w);
      const rawClean = stripEdgeQuotes(w.w);
      const bare = rawClean.toLowerCase().replace(/[^a-z']/g, '');
      const endPunct = /[.!?,;:—–]$/.test(rawClean);
      const nextW = lw[i + 1];
      const charLen = cur.reduce((acc, x) => acc + stripEdgeQuotes(x.w).length, 0) + Math.max(0, cur.length - 1);
      const nextLen = nextW ? stripEdgeQuotes(nextW.w).length + 1 : 0;
      const isWeakEnd = nextW && WEAK_END_WORDS.has(bare);
      const shouldBreak = !nextW
        || endPunct
        || (cur.length >= 4 && !isWeakEnd)
        || (cur.length >= 3 && (!isWeakEnd || charLen + nextLen > 24))
        || (cur.length >= 2 && !isWeakEnd && charLen + nextLen > 20);
      if (shouldBreak) {
        chunks.push(cur);
        cur = [];
      }
    }
    for (let ci = 0; ci < chunks.length; ci++) {
      const ch = chunks[ci];
      const tStart = ch[0].t;
      const tEnd = ci + 1 < chunks.length ? Math.min(chunks[ci + 1][0].t, ch[ch.length - 1].t + 0.95) : Math.min(l.end + 0.22, ch[ch.length - 1].t + 0.95);
      CAP_CHUNKS.push({
        t0: tStart,
        t1: Math.max(tStart + 0.08, tEnd),
        speaker,
        words: ch.map((w, wi) => ({
          txt: stripEdgeQuotes(w.w).toUpperCase(),
          t0: w.t,
          t1: wi + 1 < ch.length ? ch[wi + 1].t : tEnd,
        })),
      });
    }
  }
}

const CAP_CARDS = [];
if (CAP_ON && Array.isArray(CARDS_RAW)) {
  const resolveCardT = (val, plus) => {
    let base = 0;
    if (val === 'end') base = TOTAL_DUR;
    else if (typeof val === 'string' && LINES_MAP.has(val)) base = LINES_MAP.get(val).start;
    else base = Number(val) || 0;
    return base + (Number(plus) || 0);
  };
  for (const c of CARDS_RAW) {
    const t0 = resolveCardT(c.from, c.plus);
    const rawT1 = resolveCardT(c.to ?? 'end', c.toPlus);
    // Keep cards snappy (max 2.2s visible!)
    const t1 = Math.min(rawT1, t0 + 2.2);
    if (t1 > t0 + 0.25 && c.text) {
      CAP_CARDS.push({
        text: String(c.text).toUpperCase(),
        t0,
        t1,
        y: 0.145,
        color: c.color || '#facc15',
      });
    }
  }
}

function drawCaptions2D(ctx, t) {
  ctx.drawImage(canvas, 0, 0, WW, HH);
  const scaleFactor = HH / 1920;

  // 1. Animated top stamp cards (no ugly flat grey pill box!)
  for (const card of CAP_CARDS) {
    if (t < card.t0 || t >= card.t1) continue;
    const inU = clamp((t - card.t0) / 0.20);
    const outU = clamp((card.t1 - t) / 0.18);
    const s = inU < 1 ? (0.72 + 0.28 * overshoot(inU)) : (outU < 1 ? lerp(0.88, 1.0, outU) : 1.0);
    const alpha = Math.min(1, inU * 3.0) * outU;
    const slideY = (1 - eout(inU)) * (-22 * scaleFactor);

    let fontSize = Math.round(64 * scaleFactor);
    ctx.save();
    ctx.translate(WW * 0.5, HH * card.y + slideY);
    ctx.scale(s, s);
    ctx.globalAlpha = alpha;
    ctx.font = `400 ${fontSize}px Anton, InterBlack, Impact, "Arial Black", sans-serif`;
    const maxW = WW * 0.78;
    while (ctx.measureText(card.text).width > maxW && fontSize > Math.round(34 * scaleFactor)) {
      fontSize -= 2;
      ctx.font = `400 ${fontSize}px Anton, InterBlack, Impact, "Arial Black", sans-serif`;
    }
    const tw = ctx.measureText(card.text).width;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;
    ctx.shadowColor = 'rgba(0,0,0,0.72)';
    ctx.shadowBlur = 16 * scaleFactor;
    ctx.shadowOffsetY = 5 * scaleFactor;
    ctx.lineWidth = Math.max(8, fontSize * 0.20);
    ctx.strokeStyle = '#09090b';
    ctx.strokeText(card.text, 0, 0);
    ctx.shadowColor = 'transparent';
    ctx.fillStyle = card.color;
    ctx.fillText(card.text, 0, 0);
    // Crisp accent underline
    ctx.fillStyle = card.color;
    ctx.fillRect(-tw * 0.42, fontSize * 0.52, tw * 0.84, Math.max(4, Math.round(7 * scaleFactor)));
    ctx.restore();
  }

  // 2. Clause-aware 2-4 word animated safe-zone captions (NO pill box!)
  const chunk = CAP_CHUNKS.find(c => t >= c.t0 && t < c.t1);
  if (!chunk) return;
  const chAge = t - chunk.t0;
  // Pop-scale overshoot 0.86 -> 1.10 -> 1.00 in ~3 frames (0.10s)
  const chScale = chAge < 0.055 ? lerp(0.86, 1.10, eout(chAge / 0.055))
    : chAge < 0.11 ? lerp(1.10, 1.0, (chAge - 0.055) / 0.055) : 1.0;

  let fontSize = Math.round(82 * scaleFactor);
  const maxW = WW - Math.round(240 * (WW / 1080)); // Clear right Shorts icon rail
  ctx.font = `900 ${fontSize}px InterBlack, Anton, "Arial Black", sans-serif`;
  const spaceW = () => ctx.measureText(' ').width;
  const measureLine = () => {
    const sw = spaceW();
    return chunk.words.reduce((acc, w) => acc + ctx.measureText(w.txt).width, 0) + sw * Math.max(0, chunk.words.length - 1);
  };
  while (measureLine() > maxW && fontSize > Math.round(46 * scaleFactor)) {
    fontSize -= 3;
    ctx.font = `900 ${fontSize}px InterBlack, Anton, "Arial Black", sans-serif`;
  }

  const sw = spaceW();
  const widths = chunk.words.map(w => ctx.measureText(w.txt).width);
  const totalW = widths.reduce((a, b) => a + b, 0) + sw * Math.max(0, widths.length - 1);
  const baseCol = SPEAKER_TINTS[chunk.speaker] || '#ffffff';

  ctx.save();
  ctx.translate(WW * 0.5, HH * CAP_Y);
  ctx.scale(chScale, chScale);
  ctx.font = `900 ${fontSize}px InterBlack, Anton, "Arial Black", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;

  let cx = -totalW * 0.5;
  for (let i = 0; i < chunk.words.length; i++) {
    const w = chunk.words[i];
    const ww = widths[i];
    const isActive = t >= w.t0 && t < w.t1;
    const wAge = t - w.t0;
    const wScale = isActive ? (wAge < 0.05 ? lerp(1.0, 1.12, wAge / 0.05) : wAge < 0.12 ? lerp(1.12, 1.04, (wAge - 0.05) / 0.07) : 1.04) : 1.0;
    const wLift = isActive ? -5 * scaleFactor : 0;

    ctx.save();
    ctx.translate(cx + ww * 0.5, wLift);
    ctx.scale(wScale, wScale);
    ctx.shadowColor = 'rgba(0,0,0,0.78)';
    ctx.shadowBlur = 14 * scaleFactor;
    ctx.shadowOffsetY = 6 * scaleFactor;
    ctx.lineWidth = Math.max(10, fontSize * 0.22);
    ctx.strokeStyle = '#07070a';
    ctx.strokeText(w.txt, 0, 0);
    ctx.shadowColor = 'transparent';
    ctx.fillStyle = isActive ? '#facc15' : baseCol;
    ctx.fillText(w.txt, 0, 0);
    ctx.restore();
    cx += ww + sw;
  }
  ctx.restore();
}

// ---------- frame render (100% seek-safe) ----------
function frame(t) {
  let activeIdx = 0;
  for (let i = 0; i < SEGMENTS.length; i++) {
    if (t >= SEGMENTS[i].t0) activeIdx = i;
  }
  const active = SEGMENTS[activeIdx];
  const segRelT = Math.max(0, t - active.t0);
  const parentRelT = Math.max(0, t - active.parentT0);
  const uSeg = clamp(segRelT / Math.max(0.2, active.dur));
  const uParent = clamp(parentRelT / Math.max(0.2, active.parentDur));

  // Switch active world visibility
  for (const [wn, obj] of WORLDS.entries()) obj.group.visible = (wn === active.worldName);
  const curWorld = WORLDS.get(active.worldName);
  if (curWorld) {
    const trainOpts = active.train || {};
    curWorld.update(t, {
      trainX: trainOpts.z0 != null
        ? lerp(trainOpts.z0, trainOpts.z1 ?? trainOpts.z0, uParent)
        : (trainOpts.x0 != null ? lerp(trainOpts.x0, trainOpts.x1 ?? trainOpts.x0, uParent) : undefined),
      showTrain: trainOpts.visible !== false,
    });
  }
  SKY.cloudGroup.rotation.y = t * 0.008;

  // Brief 4-frame white flash on key transitions/world changes (no jarring black dip!)
  let flashLift = 0;
  if (active.flash && segRelT < 0.14) {
    flashLift = Math.pow(1 - segRelT / 0.14, 2) * (active.worldChanged ? 0.55 : 0.72);
  }
  U.uLift.value.setScalar(flashLift);

  // Keep Shorts loops seamless (no black fade-out at end)
  U.uFade.value = 0;

  const moodK = smooth(clamp(parentRelT / 0.75));
  applyInterpolatedMood(active.prevMood, active.moodName, moodK, curWorld?.glowMats);

  // Reset FX sprites & debris pools
  Object.values(BUBBLES).forEach(b => { b.visible = false; });
  BACK_HALO.visible = false;
  DUST_POOL.forEach(d => { d.visible = false; });
  STEAM_POOL.forEach(s => { s.visible = false; });
  DEBRIS_POOL.forEach(m => { m.visible = false; });
  let dustIdx = 0, steamIdx = 0, debrisIdx = 0, smashShake = 0;

  const spawnDust = (x, y, z, scale, opacity = 0.55) => {
    if (dustIdx >= DUST_POOL.length) return;
    const sp = DUST_POOL[dustIdx++];
    sp.visible = true;
    sp.position.set(x, y, z);
    sp.scale.setScalar(scale);
    sp.material.opacity = opacity;
  };
  const spawnSteam = (x, y, z, count = 5) => {
    for (let k = 0; k < count; k++) {
      if (steamIdx >= STEAM_POOL.length) return;
      const ph = ((t * 0.72 + k / count) % 1);
      const sp = STEAM_POOL[steamIdx++];
      sp.visible = true;
      sp.position.set(x + Math.sin(t * 2.1 + k * 1.7) * 0.24, y + ph * 1.35, z + Math.cos(t * 1.7 + k) * 0.16);
      sp.scale.setScalar(0.32 + ph * 0.68);
      sp.material.opacity = 0.52 * (1 - ph);
    }
  };
  const spawnBurstOrRubble = (x, y, z, ageSec, colHex = '#1e2430', count = 10) => {
    if (ageSec < 0) return;
    const burstDur = 0.90;
    const u = Math.min(1.0, ageSec / burstDur);
    for (let k = 0; k < count; k++) {
      if (debrisIdx >= DEBRIS_POOL.length) return;
      const m = DEBRIS_POOL[debrisIdx++];
      const ang = (k / count) * Math.PI * 2 + 0.37;
      const spd = 1.4 + (k % 3) * 0.55;
      const settled = ageSec >= burstDur;
      const h = settled ? 0.06 : Math.max(0.06, y + (2.35 + (k % 2) * 0.85) * u - 4.75 * u * u);
      const distR = spd * (settled ? 0.92 + (k % 3) * 0.14 : u);
      m.visible = true;
      m.material.color.set(colHex);
      m.position.set(x + Math.cos(ang) * distR, h, z + Math.sin(ang) * distR);
      if (settled) {
        m.rotation.set((k % 2) * 0.35, ang + 0.6, (k % 3 - 1) * 0.22);
        m.scale.setScalar(0.65 + (k % 3) * 0.15);
      } else {
        m.rotation.set(u * (5 + k), u * (4 + k * 0.7), u * 3);
        m.scale.setScalar(Math.max(0.55, 1.0 - u * 0.32));
      }
    }
    if (ageSec < burstDur) {
      spawnDust(x, y + 0.32, z, 0.95 + u * 1.15, Math.max(0, 0.62 * (1 - u)));
    }
  };

  // Diagram cutaway board visibility & lazy redraw (no shrink-pop reset when swapping consecutive boards!)
  const diagActive = !!(active.diagram && (active.cam?.preset === 'diagram_board' || active.diagram.forceVisible));
  const prevSegDiag = activeIdx > 0 ? SEGMENTS[activeIdx - 1] : null;
  const prevWasDiag = !!(prevSegDiag && prevSegDiag.diagram && (prevSegDiag.cam?.preset === 'diagram_board' || prevSegDiag.diagram.forceVisible));
  let diagCenterWorld = null;
  if (diagActive) {
    const sig = JSON.stringify(active.diagram);
    if (sig !== lastDiagSig) {
      if (DIAG.userData && typeof DIAG.userData.update === 'function') DIAG.userData.update(active.diagram);
      lastDiagSig = sig;
    }
    const popK = (!prevWasDiag && segRelT < 0.24) ? (0.76 + 0.24 * overshoot(segRelT / 0.24)) : 1.0;
    DIAG.visible = true;
    DIAG.position.set(0, DIAG_BASE_OFFSET_Y * popK + 0.24, -0.6);
    DIAG.rotation.set(0, 0, 0);
    DIAG.scale.setScalar(popK);
    diagCenterWorld = V(0, DIAG_LOCAL_CENTER_Y * popK + 0.24, -0.6);
  } else {
    DIAG.visible = false;
  }

  let kickAgeSec = -1, kickAmp = 0;
  if (active.shake >= 0.32 && segRelT < 0.24) {
    kickAgeSec = segRelT;
    kickAmp = active.shake;
  }

  // Detect any barrel carrying a visible ice_block so it opens into a water-filled floating barrel!
  const waterBarrelIds = new Set();
  for (const pp of PROP_LIST) {
    if (pp.stackParent && (pp.spec.kind || '') === 'ice_block' && PROPS.has(pp.stackParent)) {
      const par = PROPS.get(pp.stackParent);
      if ((par.spec.kind || '') === 'barrel' && (!pp.spec.world || pp.spec.world === active.worldName)) {
        waterBarrelIds.add(par.id);
      }
    }
  }

  // Seek-safe 2-pass prop update: base props first, then stacked (onProp) props cleanly ON TOP (or floating in water!)
  const updateProp = (p) => {
    const {
      obj, spec, ao, puddle,
      tintMats, coatNode, coreNode, coatMats, coreMats,
      baseColor, baseCoatColor, baseCoatOpacity, baseCoreColor,
      groundOffsetY, propHeight,
    } = p;
    if (spec.world && spec.world !== active.worldName) {
      obj.visible = false; ao.visible = false; puddle.visible = false;
      return;
    }
    let curCol = baseColor.clone();
    let curCoatCol = baseCoatColor.clone();
    let curCoreCol = baseCoreColor.clone();
    let curCoatOp = baseCoatOpacity;
    let hasCoatOverride = false;
    let curSY = 1.0, curSX = 1.0, curSZ = 1.0;
    let curPuddle = 0.0;
    let vis = spec.visible !== false;
    let px = p.baseWorldX, py = Math.max(0, spec.y ?? 0), pz = p.baseWorldZ;
    let smashT = null, smashCol = '#1e2430';
    let slamStartT = null, slamDur = 1.0;
    let isScoopingNow = false, isDroppingNow = false;

    // Resolve stacking on top of parent prop (or floating inside open water barrel for ice_block!)
    let stackedOn = false;
    let floatingInBarrel = false;
    if (p.stackParent && PROPS.has(p.stackParent)) {
      const parent = PROPS.get(p.stackParent);
      if (parent.obj.visible) {
        px = parent.obj.position.x;
        pz = parent.obj.position.z;
        if ((spec.kind || '') === 'ice_block' && parent.openWater) {
          floatingInBarrel = true;
          py = parent.waterLineWorldY;
        } else {
          py = parent.topWorldY;
        }
        stackedOn = true;
      }
    }

    for (let si = 0; si <= activeIdx; si++) {
      const sh = SEGMENTS[si];
      const pa = (sh.propAnims && sh.propAnims[spec.id]) || null;
      if (pa && !pa._fromShot) {
        const isCur = (si === activeIdx);
        const spanT0 = pa._spanT0 ?? sh.t0;
        const spanDur = Math.max(0.25, pa._spanDur ?? sh.dur);
        const spanRelT = Math.max(0, t - spanT0);
        const k = (isCur || t < spanT0 + spanDur) ? eio(clamp(spanRelT / Math.max(0.25, spanDur * 0.72))) : 1.0;
        if (pa.visible != null) vis = !!pa.visible;
        if (pa.moveTo && !stackedOn) { px = lerp(px, pa.moveTo[0], k); pz = lerp(pz, pa.moveTo[1], k); }
        if (pa.colorTo) {
          const tgtC = new THREE.Color(pa.colorTo);
          const ck = (isCur || t < spanT0 + 0.85) ? eio(clamp(spanRelT / 0.85)) : 1.0;
          curCol.lerp(tgtC, ck);
          curCoatCol.lerp(tgtC, ck);
          if (coatMats.length && pa.coatOpacity == null) {
            curCoatOp = lerp(curCoatOp, 0.90, ck);
            hasCoatOverride = true;
          }
        }
        if (pa.coatColorTo) {
          curCoatCol.lerp(new THREE.Color(pa.coatColorTo), (isCur || t < spanT0 + 0.85) ? eio(clamp(spanRelT / 0.85)) : 1.0);
          hasCoatOverride = true;
        }
        if (pa.innerColorTo) {
          curCoreCol.lerp(new THREE.Color(pa.innerColorTo), (isCur || t < spanT0 + 0.85) ? eio(clamp(spanRelT / 0.85)) : 1.0);
        }
        if (typeof pa.coatOpacity === 'number') {
          curCoatOp = lerp(curCoatOp, clamp(pa.coatOpacity, 0, 1), (isCur || t < spanT0 + 0.7) ? eio(clamp(spanRelT / 0.7)) : 1.0);
          hasCoatOverride = true;
        }
        if (Array.isArray(pa.scaleY)) curSY = lerp(pa.scaleY[0], pa.scaleY[1], k);
        else if (typeof pa.scaleY === 'number') curSY = lerp(curSY, pa.scaleY, k);
        else if (pa.effect === 'melt') curSY = lerp(curSY, 0.42, k);
        if (Array.isArray(pa.scaleTo)) { const s = lerp(pa.scaleTo[0], pa.scaleTo[1], k); curSX = curSY = curSZ = s; }
        if (typeof pa.puddle === 'number') curPuddle = lerp(curPuddle, pa.puddle, k);
        else if (pa.puddle === true || pa.effect === 'melt') curPuddle = lerp(curPuddle, 1.0, k);
        else if (pa.puddle === false) curPuddle = 0.0;
        if (pa.effect === 'slam') { slamStartT = spanT0; slamDur = Math.max(0.5, spanDur); }
        if ((pa.burst || pa.effect === 'smash') && smashT == null) {
          smashT = spanT0 + 0.25;
          if (pa.burstColor) smashCol = pa.burstColor;
          else if (curCoatCol) smashCol = '#' + curCoatCol.getHexString();
        }
      }
      // Persistent pick_up SCOOP: slide coins horizontally toward actor hand before hiding cleanly!
      for (const [aid, apl] of Object.entries(sh.actorPlans || {})) {
        const aT0 = apl.actionStartT ?? sh.t0;
        const aDur = Math.max(0.5, apl.actionDur ?? sh.dur);
        if (apl.action === 'pick_up' && apl.actionTarget === spec.id) {
          const scoopStart = aT0 + Math.max(0.14, aDur * 0.28);
          const grabT = aT0 + Math.max(0.32, aDur * 0.56);
          if (t >= grabT) vis = false;
          else if (t >= scoopStart && si === activeIdx && ACTORS.has(aid)) {
            isScoopingNow = true;
            const sk = eio((t - scoopStart) / Math.max(0.12, grabT - scoopStart));
            const heroObj = ACTORS.get(aid).root;
            px = lerp(px, heroObj.position.x, sk * 0.85);
            pz = lerp(pz, heroObj.position.z, sk * 0.85);
            py += Math.sin(sk * Math.PI) * 0.16;
          }
        }
        if (apl.action === 'slam_onto' && stackedOn && apl.actionTarget === p.stackParent) {
          slamStartT = aT0; slamDur = aDur;
        }
        if (apl.action === 'drop' && apl.actionTarget === spec.id && si === activeIdx) {
          const dropT = aT0 + Math.max(0.18, aDur * 0.34);
          if (t < dropT) vis = false;
          else {
            isDroppingNow = true;
            const age = t - dropT;
            py += Math.max(0, 0.38 * Math.exp(-age * 7.5) * Math.abs(Math.cos(age * 14)));
          }
        }
      }
    }

    const anim = (active.propAnims && active.propAnims[spec.id]) || {};
    obj.visible = vis && !diagActive;
    if (!obj.visible) {
      ao.visible = false; puddle.visible = false;
      p.blocksActors = false;
      return;
    }

    for (const tm of tintMats) { if (tm && tm.color) tm.color.copy(curCol); }
    for (const cm of coatMats) {
      if (cm && cm.color) cm.color.copy(curCoatCol);
      if (cm && typeof cm.opacity === 'number' && cm.transparent) cm.opacity = curCoatOp;
    }
    for (const km of coreMats) { if (km && km.color) km.color.copy(curCoreCol); }

    const baseS = spec.scale ?? 1;
    let sPopX = 1.0, sPopY = 1.0, sPopZ = 1.0;
    const isHeavy = HEAVY_PROPS.has(spec.kind || 'crate');

    // Toggle open water-barrel visual when carrying an ice_block!
    p.openWater = !!(p.waterParts && waterBarrelIds.has(spec.id));
    if (p.waterParts) p.waterParts.forEach(wp => { wp.visible = p.openWater; });

    // Save pre-shake anchor so actors never jitter against a shaking/scooping prop
    p.animX = px; p.animZ = pz;
    p.blocksActors = !stackedOn && !isScoopingNow && !isDroppingNow && py < 0.85;

    if (floatingInBarrel) {
      // Submerge ~55% of floating ice block below the water line with gentle buoyancy bob!
      const hNow = propHeight * baseS * curSY;
      py -= hNow * 0.56;
      py += Math.sin(t * 2.1 + p.idx) * 0.018;
    }

    // Slam downward onto surface with spring squash/stretch + dust ring + smooth settle impulse!
    if (slamStartT != null) {
      const slamU = (t - slamStartT) / Math.max(0.5, slamDur);
      if (slamU < 0.34) {
        obj.visible = false; ao.visible = false; puddle.visible = false; p.blocksActors = false;
        return;
      } else if (slamU < 0.46) {
        const dropK = Math.pow((slamU - 0.34) / 0.12, 2);
        py += lerp(0.56, 0.0, dropK);
        sPopY = lerp(1.14, 0.92, dropK);
        sPopX = sPopZ = 1.0 / Math.sqrt(sPopY);
      } else {
        const age = t - (slamStartT + 0.46 * Math.max(0.5, slamDur));
        if (age < 0.24 && (kickAgeSec < 0 || age < kickAgeSec)) {
          kickAgeSec = age;
          kickAmp = Math.max(kickAmp, 0.40);
        }
        const bounce = dampedBounce(age, 26, 10.5);
        sPopY = 1.0 - 0.18 * bounce;
        sPopX = sPopZ = 1.0 + 0.10 * bounce;
        if (age < 0.55) spawnDust(px, Math.max(0.08, py + 0.08), pz, 0.42 + age * 1.4, 0.65 * (1 - age / 0.55));
      }
    }

    if (anim.effect === 'bob' && !floatingInBarrel) {
      py += (isHeavy || stackedOn) ? 0 : (0.04 + Math.sin(t * 2.8) * 0.035);
    }
    if (anim.effect === 'spin') obj.rotation.y = t * 1.9;
    else obj.rotation.y = spec.ry ?? 0;
    if (anim.effect === 'shake') px += Math.sin(t * 20) * 0.014;
    if (anim.effect === 'pop_in' && slamStartT == null) {
      const sp = 0.15 + 0.85 * overshoot(clamp(segRelT / 0.34));
      sPopX = sPopZ = sp;
      sPopY = sp * lerp(1.12, 1.0, smooth(clamp(segRelT / 0.24)));
    }

    const smashAge = smashT != null ? (t - smashT) : -1;
    if (smashAge >= 0) {
      if (smashAge < 0.24 && (kickAgeSec < 0 || smashAge < kickAgeSec)) {
        kickAgeSec = smashAge;
        kickAmp = Math.max(kickAmp, 0.45);
      }
      if (coatNode && coreNode) {
        if (coatNode.isMesh || coatNode.isGroup) coatNode.visible = smashAge < 0.20;
        if (coreNode.isMesh || coreNode.isGroup) coreNode.visible = true;
      } else if (smashAge > 0.28) {
        curSY = Math.min(curSY, 0.26);
      }
      spawnBurstOrRubble(px, Math.max(0.32, py + 0.42 * baseS * curSY), pz, smashAge, smashCol, 10);
    } else if (coatNode && (coatNode.isMesh || coatNode.isGroup)) {
      // Only reveal charcoal outerCoat on ice_block when explicitly painted/coated (keeps ice bright & crystalline!)
      coatNode.visible = hasCoatOverride && curCoatOp > 0.05;
    }

    py = Math.max(0, py);
    obj.scale.set(baseS * curSX * sPopX, baseS * curSY * sPopY, baseS * curSZ * sPopZ);
    obj.position.set(px, py + groundOffsetY * baseS * curSY * sPopY, pz);
    p.topWorldY = py + propHeight * baseS * curSY * sPopY;
    p.waterLineWorldY = py + (p.waterLineY ?? propHeight) * baseS * curSY * sPopY;

    // Ground AO disc only when sitting on the ground (never floating underneath a stacked prop!)
    ao.visible = !stackedOn;
    if (ao.visible) {
      ao.position.set(px, 0.018, pz);
      ao.scale.setScalar(clamp((curSX + curSZ) * 0.5, 0.65, 1.4));
    }

    puddle.visible = curPuddle > 0.03 && !stackedOn;
    if (puddle.visible) {
      puddle.position.set(px, 0.024 + p.idx * 0.0005, pz);
      puddle.scale.setScalar((0.35 + curPuddle * 1.05) * baseS);
    }
    if (anim.steam || anim.effect === 'steam') {
      spawnSteam(px, py + Math.max(0.45, 0.78 * baseS * curSY), pz, 5);
    }
  };
  for (const p of PROP_LIST) if (!p.stackParent) updateProp(p);
  for (const p of PROP_LIST) if (p.stackParent) updateProp(p);

  // First pass: position, squash/stretch, orientation & ground contact AO for actors
  const posMap = new Map();
  const pushFromProps = (x, z, actorSeed = 0) => {
    let rx = x, rz = z;
    for (const [, p] of PROPS.entries()) {
      if (!p.obj.visible || !p.blocksActors) continue;
      if (p.spec.world && p.spec.world !== active.worldName) continue;
      const minR = Math.max(0.56, p.horizR) * (p.spec.scale ?? 1) + 0.46;
      const ox = p.animX ?? p.obj.position.x;
      const oz = p.animZ ?? p.obj.position.z;
      const dx = rx - ox;
      const dz = rz - oz;
      const d = Math.hypot(dx, dz);
      if (d < minR) {
        if (d < 0.05) {
          const ang = 1.57 + actorSeed * 0.65;
          rx = ox + Math.cos(ang) * minR;
          rz = oz + Math.sin(ang) * minR;
        } else {
          const push = minR / d;
          rx = ox + dx * push;
          rz = oz + dz * push;
        }
      }
    }
    return [rx, rz];
  };

  for (const [id, c] of ACTORS.entries()) {
    const pl = active.actorPlans[id];
    const mRelT = Math.max(0, t - (pl.moveT0 ?? active.t0));
    const mDur = Math.max(0.24, pl.moveDur ?? active.dur);
    const uMove = clamp(mRelT / mDur);
    const moveU = eio(clamp(uMove * (pl.moveMode === 'run' ? 1.15 : 1.0)));
    let x = lerp(pl.startX, pl.endX, moveU);
    let z = lerp(pl.startZ, pl.endZ, moveU);
    const distNow = Math.hypot(x - pl.startX, z - pl.startZ);
    const isMovingNow = pl.dist > 0.25 && moveU < 0.96 && pl.moveMode !== 'stay';
    const moveStopBlend = pl.dist > 0.25 && pl.moveMode !== 'stay' ? smooth(clamp((moveU - 0.78) / 0.18)) : 1.0;

    [x, z] = pushFromProps(x, z, c.phase);

    // Reaction hop + squash & stretch
    let y = 0, sqY = 1.0, sqXZ = 1.0;
    if (pl.hop && segRelT < 0.65) {
      const hu = segRelT / 0.52;
      if (hu < 1.0) {
        y = Math.sin(hu * Math.PI) * 0.28;
        const vel = Math.cos(hu * Math.PI);
        sqY = 1.0 + 0.09 * Math.abs(vel) - 0.05 * Math.sin(hu * Math.PI);
        sqXZ = 1.0 / Math.sqrt(sqY);
        if (hu > 0.80) spawnDust(x, 0.16, z, 0.45 * (1 - hu) * 4, 0.48);
      } else {
        const landU = (segRelT - 0.52) / 0.13;
        sqY = lerp(0.88, 1.0, eout(landU));
        sqXZ = lerp(1.07, 1.0, eout(landU));
      }
    } else if (smashShake > 0.02) {
      sqY = 1.0 - smashShake * 0.35;
      sqXZ = 1.0 + smashShake * 0.20;
    } else {
      const breath = Math.sin(t * 2.1 + c.phase * 2.0) * 0.008;
      sqY = 1.0 + breath;
      sqXZ = 1.0 - breath * 0.5;
    }

    let ry = lerpAng(pl.startRy, frontFaceYaw(pl.endRy), smooth(clamp(segRelT / 0.42)));
    let moveYaw = ry;
    if (pl.dist > 0.25 && pl.moveMode !== 'stay') {
      moveYaw = yawTo(pl.startX, pl.startZ, pl.endX, pl.endZ);
      if (isMovingNow) {
        ry = lerpAng(pl.startRy, moveYaw, smooth(clamp(mRelT / 0.22)));
        const puffPh = (distNow * 1.4) % 1;
        spawnDust(x - Math.sin(moveYaw) * 0.35, 0.14 + puffPh * 0.18, z - Math.cos(moveYaw) * 0.35, 0.22 + puffPh * 0.36, 0.45 * (1 - puffPh));
      }
    }

    c.root.visible = !diagActive;
    c.root.position.set(x, y, z);
    c.root.scale.set(BASE_ACTOR_SCALE * sqXZ, BASE_ACTOR_SCALE * sqY, BASE_ACTOR_SCALE * sqXZ);
    c.root.rotation.set(0, ry, 0);
    c.contactAO.visible = !diagActive;
    c.contactAO.position.set(x, 0.018, z);
    c.contactAO.scale.setScalar(clamp(1.0 - y * 0.65, 0.55, 1.0));
    if (c.contactAO.material) c.contactAO.material.opacity = clamp(0.42 - y * 0.65, 0.14, 0.42);
    posMap.set(id, { x, z, y, ry, moveYaw, moveStopBlend, pl, distNow, isMovingNow, phase: c.phase });
  }

  // Actor-vs-actor separation (widened to 1.06m so hats/ears never clip in CUs, deterministic fallback!)
  const idsArr = Array.from(posMap.keys());
  for (let i = 0; i < idsArr.length; i++) {
    for (let j = i + 1; j < idsArr.length; j++) {
      const a = posMap.get(idsArr[i]), b = posMap.get(idsArr[j]);
      const dx = b.x - a.x, dz = b.z - a.z;
      const d = Math.hypot(dx, dz);
      const minSep = 1.06;
      if (d < minSep) {
        const ux = d > 0.01 ? dx / d : 1;
        const uz = d > 0.01 ? dz / d : 0;
        const push = (minSep - d) * 0.5;
        a.x -= ux * push; a.z -= uz * push;
        b.x += ux * push; b.z += uz * push;
      }
    }
  }

  // SECOND prop-pushout pass AFTER actor-actor separation (prevents leg-in-prop clipping like still-46.0!)
  for (const [id, c] of ACTORS.entries()) {
    const info = posMap.get(id);
    [info.x, info.z] = pushFromProps(info.x, info.z, info.phase);
    c.root.position.set(info.x, info.y, info.z);
    c.contactAO.position.set(info.x, 0.018, info.z);
    c.root.updateMatrixWorld(true);
  }

  // Continuous cartoon 3/4 staging: smoothly turn toward +Z camera without +/-pi flips or end-of-walk snaps!
  for (const [id, c] of ACTORS.entries()) {
    const info = posMap.get(id);
    let dest = frontFaceYaw(info.pl.endRy);
    if (info.pl.faceAt) {
      let tx = null, tz = null;
      if (ACTORS.has(info.pl.faceAt)) {
        const o = posMap.get(info.pl.faceAt); tx = o.x; tz = o.z;
      } else if (PROPS.has(info.pl.faceAt)) {
        const o = PROPS.get(info.pl.faceAt); tx = o.animX ?? o.obj.position.x; tz = o.animZ ?? o.obj.position.z;
      }
      if (tx != null) {
        dest = frontFaceYaw(yawTo(info.x, info.z, tx, tz));
      }
    }
    if (info.isMovingNow) {
      // Gently blend from walk heading into front-facing target during the final 18% of the walk!
      info.ry = lerpAng(info.ry, dest, info.moveStopBlend * 0.85);
    } else if (info.pl.faceAt || Math.abs(frontFaceYaw(info.ry) - info.ry) > 0.02) {
      info.ry = lerpAng(info.ry, dest, smooth(clamp(segRelT / 0.36)));
    }
    c.root.rotation.y = info.ry;
    c.root.updateMatrixWorld(true);
  }

  // Second pass: locomotion, pose IK, holdProps, blinking on ALL moods, lip sync, bubbles, backlight halo
  for (const [id, c] of ACTORS.entries()) {
    const { pl, distNow, isMovingNow, moveStopBlend, y: actorY } = posMap.get(id);
    const locoClip = isMovingNow ? (pl.moveMode === 'run' ? 'run' : pl.moveMode === 'sneak' ? 'sneak_pose' : 'walk') : 'idle';
    const strideLen = locoClip === 'run' ? 2.4 : locoClip === 'sneak_pose' ? 0.9 : 1.35;
    const locoPhase = distNow / strideLen;

    // Toggle chunky mitten-held prop
    const activeHold = pl.holdProp || '';
    for (const [hk, hm] of c.holdPropCache.entries()) {
      hm.visible = (!diagActive && hk === activeHold);
    }

    // 100% seek-safe actor anchor lookup from posMap (never reads mutable bone rotations mid-loop!)
    const actorAnchor = aid => {
      const o = posMap.get(aid);
      return o ? V(o.x, o.y + 1.32, o.z) : null;
    };
    let ptTarget = null;
    if (pl.pointAt) {
      if (ACTORS.has(pl.pointAt)) ptTarget = actorAnchor(pl.pointAt);
      else if (PROPS.has(pl.pointAt)) ptTarget = PROPS.get(pl.pointAt).obj.position.clone().add(V(0, 0.55, 0));
    }
    let lookTarget = null;
    if (pl.faceAt && ACTORS.has(pl.faceAt)) lookTarget = actorAnchor(pl.faceAt);
    else if (pl.faceAt && PROPS.has(pl.faceAt)) lookTarget = PROPS.get(pl.faceAt).obj.position.clone().add(V(0, 0.55, 0));
    else if (active.cam?.target && active.cam.target !== id && ACTORS.has(active.cam.target)) {
      lookTarget = actorAnchor(active.cam.target);
    }

    // Smooth pose blend starts cleanly after walk stops instead of snapping instantaneously at moveU=0.96
    const blendK = (pl.dist > 0.25 && pl.moveMode !== 'stay')
      ? Math.min(clamp(segRelT / 0.26), smooth(clamp((moveStopBlend - 0.55) / 0.45)))
      : clamp(segRelT / 0.26);
    let actionInfo = null;
    if (pl.action && pl.action !== 'none' && pl.actionTarget && PROPS.has(pl.actionTarget)) {
      const tp = PROPS.get(pl.actionTarget);
      const aT0 = pl.actionStartT ?? active.t0;
      const aDur = Math.max(0.5, pl.actionDur ?? active.dur);
      const tPos = V(tp.animX ?? tp.obj.position.x, tp.topWorldY, tp.animZ ?? tp.obj.position.z);
      if (pl.action === 'paint_stroke') tPos.y = tp.obj.position.y + tp.propHeight * (tp.spec.scale ?? 1) * 0.48;
      else if (pl.action === 'pick_up') tPos.y = Math.max(0.55, tp.obj.position.y + 0.14);
      actionInfo = { action: pl.action, u: clamp((t - aT0) / aDur), targetPos: tPos };
      if (pl.action === 'paint_stroke' && !diagActive) {
        spawnDust(tPos.x + Math.sin(t * 9.5) * 0.18, tPos.y + Math.cos(t * 6.0) * 0.10, tPos.z + 0.22, 0.22, 0.32);
      }
      // Hide ANY duplicate held prop right as slam_onto / drop releases it onto the world prop!
      const sameKindChild = PROP_LIST.some(cp => cp.stackParent === tp.id && (cp.spec.kind || '') === activeHold);
      const sameKindTarget = (tp.spec.kind || '') === activeHold;
      if (pl.action === 'slam_onto' && activeHold && (activeHold === 'coin_stack' || sameKindChild || sameKindTarget) && actionInfo.u >= 0.34) {
        for (const [hk, hm] of c.holdPropCache.entries()) if (hk === activeHold) hm.visible = false;
      }
      if (pl.action === 'drop' && activeHold && (sameKindTarget || sameKindChild) && actionInfo.u >= 0.34) {
        for (const [hk, hm] of c.holdPropCache.entries()) if (hk === activeHold) hm.visible = false;
      }
      if (pl.action === 'pick_up' && activeHold && actionInfo.u < 0.56) {
        // Hide held prop until the actor's scooping sweep actually collects it off the barrel/ground!
        for (const [hk, hm] of c.holdPropCache.entries()) if (hk === activeHold) hm.visible = false;
      }
    }
    applySmoothPose(c, pl.pose, pl.prevPose, blendK, t, locoClip, locoPhase, ptTarget, lookTarget, segRelT, activeHold, actionInfo);

    // Blink unlocked on ALL moods (except closed-eye laugh/squint or while speaking)
    const blinkPeriod = 3.3 + (c.phase % 0.8);
    const blinkCycle = (t + c.phase * 1.9) % blinkPeriod;
    const isBlink = blinkCycle > (blinkPeriod - 0.13);
    const speaking = isTalking(pl.lipSyncLine, t);
    const mood = speaking
      ? (TALK_PAIR[pl.mood] || 'talk')
      : (isBlink && pl.mood !== 'laugh' && pl.mood !== 'squint' ? (BLINK_PAIR[pl.mood] || 'blinkm') : pl.mood);
    setFace(c, mood);

    if (!diagActive && pl.bubble && BUBBLES[pl.bubble]) {
      const sp = BUBBLES[pl.bubble];
      const hc = actorAnchor(id) || headC(c);
      const pop = segRelT < 0.22 ? overshoot(segRelT / 0.22) : 1.0;
      sp.visible = true;
      sp.scale.setScalar(0.40 * pop);
      sp.position.set(hc.x + 0.34, hc.y + 0.56 + 0.035 * Math.sin(t * 9 + c.phase), hc.z);
    }
    if (!diagActive && pl.glow) {
      const hc = actorAnchor(id) || headC(c);
      BACK_HALO.visible = true;
      BACK_HALO.position.set(hc.x, hc.y + 0.05, hc.z - 0.90);
      BACK_HALO.scale.setScalar(1.42 + 0.14 * Math.sin(t * 4.5));
    }
  }

  ACTOR_LIST.forEach(c => SR.updateLimbs(c));
  applyCamera(activeIdx, t, kickAgeSec, kickAmp, diagCenterWorld);

  // Tightened crisp shadow frustum (±10 close/mid, ±14 wide/crane/top_down)
  sun.target.position.copy(focus);
  sun.position.copy(focus).addScaledVector(SUNDIR, 55);
  const sc = sun.shadow.camera;
  sc.left = sc.bottom = -shadowRadius;
  sc.right = sc.top = shadowRadius;
  sc.near = 2;
  sc.far = 110;
  sc.updateProjectionMatrix();

  post.bokeh.enabled = !!dofOn;
  if (dofOn) {
    post.bokeh.uniforms.focus.value = dofOn[0];
    post.bokeh.uniforms.aperture.value = dofOn[1];
  }
  U.uTime.value = t;
  post.render();
  // Flush WebGL pipeline before canvas readback/drawImage so EGL/SwiftShader never drops a black frame!
  const gl = renderer.getContext();
  if (gl && typeof gl.finish === 'function') gl.finish();

  if (CAP_ON && outCanvas && outCtx) {
    drawCaptions2D(outCtx, t);
    return outCanvas.toDataURL('image/jpeg', 0.92);
  }
  return canvas.toDataURL('image/jpeg', 0.92);
}

window.DUR = TOTAL_DUR;
window.frame = frame;
window.ready = true;
