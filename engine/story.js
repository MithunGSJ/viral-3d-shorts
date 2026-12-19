// story.js — RicksClips3000-style cinematic 3D story engine.
// Reads /episodes/<ep>/story.json + optional /episodes/<ep>/timing.json.
// Supports multi-world transitions, dynamic day/sunset/night lighting, continuous distance-synced
// locomotion (walk/run/sneak), smooth pose blending, blinking, head tracking, animated props, and FX.
import * as THREE from 'three';
import { makeStickRig } from './stickrig.js';
import { makePost } from './post.js';
import { MOODS, WORLD_BUILDERS, createSkyRig, buildStoryProp } from './story_worlds.js';

const Q = new URLSearchParams(location.search);
const WW = +(Q.get('w') || 1080);
const HH = +(Q.get('h') || 1920);
const EP = Q.get('ep') || 'demo-ricks-lighthouse-bet';

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const lerp = (a, b, k) => a + (b - a) * k;
const eio = x => { x = clamp(x); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
const eout = x => { x = clamp(x); return 1 - Math.pow(1 - x, 3); };
const smooth = x => { x = clamp(x); return x * x * (3 - 2 * x); };
const wrapAng = a => Math.atan2(Math.sin(a), Math.cos(a));
const lerpAng = (a, b, k) => a + wrapAng(b - a) * k;
const V = (x, y, z) => new THREE.Vector3(x, y, z);

const getJSON = async u => {
  try {
    const r = await fetch(u);
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
};

const STORY = await getJSON(`/episodes/${EP}/story.json`);
if (!STORY) throw new Error(`Missing /episodes/${EP}/story.json`);
const TIMING = await getJSON(`/episodes/${EP}/timing.json`);

const LINES_MAP = new Map();
if (TIMING && Array.isArray(TIMING.lines)) {
  for (const l of TIMING.lines) LINES_MAP.set(l.id, l);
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

// ---------- renderer, scene, lights, sky, post ----------
const canvas = document.createElement('canvas');
canvas.width = WW; canvas.height = HH;
document.body.appendChild(canvas);

const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true });
renderer.setSize(WW, HH, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.fog = new THREE.Fog('#cfe6fa', 90, 520);
const camera = new THREE.PerspectiveCamera(44, WW / HH, 0.05, 1600);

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

const post = makePost({ renderer, scene, camera, W: WW, H: HH });
const U = post.grade.uniforms;
post.bloomPass.threshold = 0.92;
post.bloomPass.strength = 0.34;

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
};
const bigFace = fn => g => { g.translate(0, -24); g.scale(1.42, 1.22); fn(g); };
const FT = {}, FTC = {};
for (const k in FACES) {
  FT[k] = SR.faceTex(bigFace(FACES[k]), false, true);
  FTC[k] = SR.faceTex(bigFace(g => { FACES[k](g); moust(g); }), false, true);
}
const TALK_PAIR = { calm: 'talk', serious: 'serioust', smug: 'smugt', pale: 'palet', listen: 'talk', flat: 'talk', squint: 'serioust', grin: 'laugh' };
const setFace = (c, mood) => {
  const T = c.opts.moust ? FTC : FT;
  c.faceMesh.material.map = T[mood] || T.calm;
};

// ---------- cast & props ----------
const BASE_CHAR = {
  headCol: '#ffffff', headR: 0.3, bodyW: 0.82, headInk: 0.004, headInkClean: true,
  capBack: true, inkPx: 4.5, headLift: 0.78, headFwd: 0.55, flatHead: true,
  bodyInk: 0.02, headShape: 'rround', roundBottom: true, limbK: 0.6, head: 'ball',
  face: () => {}, rick: true, shoe: '#111', sole: '#111', armCol: '#3a2418',
  legCol: '#2b2230', shoeCol: '#3a2b26', flatCloth: true, noodle: true, mitten: true,
};

const ACTORS = new Map();
const ACTOR_LIST = [];
const DEFAULT_SLOTS = [-1.6, 1.6, -3.2, 3.2];
(STORY.cast || []).forEach((spec, idx) => {
  const c = SR.build({ ...BASE_CHAR, ...spec });
  c.root.scale.setScalar(0.84);
  c.root.rotation.order = 'YXZ';
  c.phase = idx * 0.61;
  c.id = spec.id;
  c.baseX = spec.x ?? DEFAULT_SLOTS[idx % DEFAULT_SLOTS.length];
  c.baseZ = spec.z ?? 0.0;
  c.baseRy = spec.ry ?? 0;
  c.lastPoseName = 'idle';
  c.lastPos = V(c.baseX, 0, c.baseZ);
  c.lastRy = c.baseRy;
  setFace(c, 'calm');
  ACTORS.set(spec.id, c);
  ACTOR_LIST.push(c);
});

const PROPS = new Map();
const _puddleGeo = new THREE.CircleGeometry(1.05, 24);
_puddleGeo.rotateX(-Math.PI / 2);
(STORY.props || []).forEach((ps) => {
  const obj = buildStoryProp(ps.kind || 'crate', SR.toon, ps.color || '#d98a38');
  obj.scale.setScalar(ps.scale ?? 1.0);
  obj.position.set(ps.x ?? 0, ps.y ?? 0, ps.z ?? -2.0);
  obj.rotation.y = ps.ry ?? 0;
  obj.visible = ps.visible !== false;
  scene.add(obj);
  const puddle = new THREE.Mesh(
    _puddleGeo,
    new THREE.MeshBasicMaterial({ color: '#58c0f0', transparent: true, opacity: 0.62, depthWrite: false })
  );
  puddle.position.set(ps.x ?? 0, 0.018, ps.z ?? -2.0);
  puddle.visible = false;
  scene.add(puddle);
  const tintMats = obj.userData.tintMats || [];
  const baseColor = (tintMats[0] && tintMats[0].color) ? tintMats[0].color.clone() : new THREE.Color(ps.color || '#d98a38');
  PROPS.set(ps.id, { obj, spec: ps, puddle, tintMats, baseColor });
});

// ---------- 2D cartoon FX sprites (bubbles, dust puffs, glow burst) ----------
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
    g.fillStyle = col; g.font = 'bold 72px Inter, sans-serif'; g.textAlign = 'center'; g.fillText(sym, 64, 86);
  }
}, 0.40);
const BUBBLES = {
  '!': badgeBubble('!', '#ef4444'),
  '?': badgeBubble('?', '#2563eb'),
  '*': badgeBubble('*', '#facc15'),
  'i': badgeBubble('i', '#10b981'),
};

const GLOW_BURST = makeBubble(g => {
  const gr = g.createRadialGradient(64, 64, 8, 64, 64, 62);
  gr.addColorStop(0, 'rgba(255,244,176,0.72)');
  gr.addColorStop(0.45, 'rgba(255,204,90,0.32)');
  gr.addColorStop(1, 'rgba(255,204,90,0.0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
}, 1.85, true, 1);

const DUST_POOL = [];
const dustTex = (() => {
  const cv = document.createElement('canvas'); cv.width = cv.height = 64;
  const g = cv.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 2, 32, 32, 28);
  gr.addColorStop(0, 'rgba(246,242,234,0.92)');
  gr.addColorStop(0.6, 'rgba(246,242,234,0.52)');
  gr.addColorStop(1, 'rgba(246,242,234,0.0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
})();
for (let i = 0; i < 24; i++) {
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: dustTex, transparent: true, opacity: 0.7, depthWrite: false }));
  sp.visible = false; scene.add(sp); DUST_POOL.push(sp);
}

const STEAM_POOL = [];
for (let i = 0; i < 18; i++) {
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: dustTex, color: '#f5fbff', transparent: true, opacity: 0.55, depthWrite: false }));
  sp.visible = false; scene.add(sp); STEAM_POOL.push(sp);
}

const DEBRIS_POOL = [];
const _debrisGeo = new THREE.BoxGeometry(0.18, 0.14, 0.16);
for (let i = 0; i < 14; i++) {
  const m = new THREE.Mesh(_debrisGeo, SR.toon('#2b303a', { rim: 0.45 }));
  m.visible = false;
  m.castShadow = true;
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
    case 'laugh':    return { L: [0.14, 1.04, 0.24], R: [-0.12, 1.02 + 0.03 * Math.abs(Math.sin(t * 12)), 0.25], spine: -0.14 - 0.08 * Math.abs(Math.sin(t * 11)) };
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

function applySmoothPose(c, curPose, prevPose, blendK, t, locoClip, locoPhase, pointWorldTarget, lookWorldTarget, shotRelT) {
  const isMoving = locoClip === 'walk' || locoClip === 'run' || locoClip === 'sneak_pose';
  if (isMoving) {
    safeClipAt(c, locoClip, locoPhase);
  } else {
    safeClipAt(c, 'idle', t * 0.85 + c.phase * 2.3);
    // Subtle natural arm rest offset + breathing
    const f = dirW(c, 0, 0, 1);
    SR.rotWorld(c.bone('LeftArm'), f, 0.46 + 0.03 * Math.sin(t * 1.9 + c.phase));
    SR.rotWorld(c.bone('RightArm'), f, -0.46 - 0.03 * Math.sin(t * 1.9 + c.phase));
    SR.rotWorld(c.bone('LeftForeArm'), f, -0.26);
    SR.rotWorld(c.bone('RightForeArm'), f, 0.26);

    const tgtCur = getLocalArmTargets(curPose, t, c.phase);
    const tgtPrev = getLocalArmTargets(prevPose, t, c.phase);
    if (tgtCur || tgtPrev) {
      const a = tgtPrev || { L: [0.34, 0.9, 0.05], R: [-0.34, 0.9, 0.05], spine: 0 };
      const b = tgtCur || { L: [0.34, 0.9, 0.05], R: [-0.34, 0.9, 0.05], spine: 0 };
      const k = smooth(blendK);
      const lx = lerp(a.L[0], b.L[0], k), ly = lerp(a.L[1], b.L[1], k), lz = lerp(a.L[2], b.L[2], k);
      const rx = lerp(a.R[0], b.R[0], k), ry = lerp(a.R[1], b.R[1], k), rz = lerp(a.R[2], b.R[2], k);
      const sp = lerp(a.spine, b.spine, k);
      if (Math.abs(sp) > 0.005) SR.rotWorld(c.bone('Spine1'), LEFT(c), sp);
      armIK(c, 'Left', Lw(c, lx, ly, lz), dirW(c, 1, -0.25, -0.2));
      if (curPose === 'point' && pointWorldTarget && k > 0.35) {
        const sh = SR.wp(c.bone('RightArm'));
        const pt = sh.clone().add(pointWorldTarget.clone().sub(sh).normalize().multiplyScalar(0.64));
        armIK(c, 'Right', Lw(c, rx, ry, rz).lerp(pt, k), dirW(c, -1, -0.25, 0));
      } else {
        armIK(c, 'Right', Lw(c, rx, ry, rz), dirW(c, -1, -0.25, -0.2));
      }
    }
    if (curPose === 'nod') {
      SR.rotWorld(c.bone('Head'), LEFT(c), Math.sin(shotRelT * 8.5) * 0.22);
    } else if (curPose === 'shake_head') {
      SR.rotWorld(c.bone('Head'), UP, Math.sin(shotRelT * 10.5) * 0.28);
    }
  }

  // Smooth clamped head tracking toward speaker/prop
  if (lookWorldTarget && !isMoving) {
    const hc = headC(c);
    const desiredYaw = yawTo(hc.x, hc.z, lookWorldTarget.x, lookWorldTarget.z);
    const relYaw = clamp(wrapAng(desiredYaw - c.root.rotation.y), -0.44, 0.44);
    SR.rotWorld(c.bone('Head'), UP, relYaw * 0.65);
  }
}

// ---------- build shot timeline + continuous actor states ----------
const SHOTS = [];
let cursor = 0;
let lastWorld = defaultWorldName;
let lastMood = STORY.mood || 'day';
const runningActorState = new Map();
for (const [id, c] of ACTORS.entries()) {
  runningActorState.set(id, { x: c.baseX, z: c.baseZ, ry: c.baseRy, pose: 'idle' });
}

for (let i = 0; i < (STORY.shots || []).length; i++) {
  const s = STORY.shots[i];
  const line = s.lineId ? LINES_MAP.get(s.lineId) : null;
  const t0 = s.t0 ?? (line ? Math.max(0, line.start - 0.08) : cursor);
  let dur = s.dur;
  if (!dur) {
    const next = STORY.shots[i + 1];
    const nextLine = next?.lineId ? LINES_MAP.get(next.lineId) : null;
    if (next && (next.t0 != null || nextLine)) {
      dur = Math.max(1.2, (next.t0 ?? Math.max(0, nextLine.start - 0.08)) - t0);
    } else if (line) {
      dur = Math.max(1.8, line.end - t0 + 0.4);
    } else {
      dur = 3.2;
    }
  }
  const worldName = (s.world && WORLD_BUILDERS[s.world]) ? s.world : lastWorld;
  const moodName = (s.mood && MOODS[s.mood]) ? s.mood : lastMood;
  const prevMood = lastMood;
  const worldChanged = i > 0 && worldName !== lastWorld;

  const actorPlans = {};
  for (const [id] of ACTORS.entries()) {
    const prev = runningActorState.get(id);
    const st = (s.cast && s.cast[id]) || {};
    const startX = st.fromX ?? prev.x;
    const startZ = st.fromZ ?? prev.z;
    const endX = st.moveTo ? st.moveTo[0] : (st.x ?? startX);
    const endZ = st.moveTo ? st.moveTo[1] : (st.z ?? startZ);
    const dist = Math.hypot(endX - startX, endZ - startZ);
    const endRy = st.ry ?? prev.ry;
    const pose = st.pose || (dist > 0.35 ? (st.moveMode === 'run' ? 'run' : 'walk') : 'idle');
    actorPlans[id] = {
      startX, startZ, endX, endZ, dist,
      startRy: prev.ry, endRy,
      prevPose: worldChanged ? pose : prev.pose,
      pose,
      mood: st.mood || 'calm',
      moveMode: st.moveMode || (dist > 3.2 ? 'run' : dist > 0.25 ? 'walk' : 'stay'),
      faceAt: st.faceAt || '',
      pointAt: st.pointAt || '',
      lipSyncLine: st.lipSyncLine || (pose === 'talk' ? s.lineId : ''),
      bubble: st.bubble || '',
      hop: !!st.hop,
      glow: !!st.glow,
    };
    runningActorState.set(id, { x: endX, z: endZ, ry: endRy, pose });
  }

  SHOTS.push({ ...s, t0, dur, worldName, moodName, prevMood, worldChanged, actorPlans });
  lastWorld = worldName;
  lastMood = moodName;
  cursor = t0 + dur;
}
SHOTS.sort((a, b) => a.t0 - b.t0);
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

// ---------- RicksClips3000 camera choreography ----------
let focus = V(0, 1.2, 0), dofOn = null;
function look(pos, tgt, fov = 44, roll = 0) {
  camera.position.copy(pos);
  camera.up.set(0, 1, 0);
  camera.lookAt(tgt);
  if (roll) camera.rotateZ(roll);
  camera.fov = fov;
  camera.aspect = WW / HH;
  camera.updateProjectionMatrix();
  focus.copy(tgt);
}

function applyCamera(shot, t) {
  dofOn = null;
  const rawU = clamp((t - shot.t0) / Math.max(0.25, shot.dur));
  const uBurst = eout(clamp(rawU * 1.85));
  const uDrift = eio(rawU);
  const midBeat = shot.dur >= 4.4 ? smooth(clamp((rawU - 0.48) / 0.18)) : 0;
  const cam = shot.cam || {};
  const preset = typeof cam === 'string' ? cam : (cam.preset || 'hero_low');
  // Speaker lock: prefer explicitly speaking actor when whip_pan targets someone else
  let speakerId = null;
  for (const [aid, pl] of Object.entries(shot.actorPlans || {})) {
    if (pl.lipSyncLine && pl.lipSyncLine === shot.lineId) { speakerId = aid; break; }
  }
  const actorA = ACTORS.get(cam.target) || ACTORS.get(speakerId) || ACTOR_LIST[0];
  const actorB = ACTORS.get(cam.toTarget) || (speakerId && speakerId !== actorA?.id ? ACTORS.get(speakerId) : null) || ACTOR_LIST[1] || actorA;
  const hcA = actorA ? headC(actorA) : V(0, 1.4, 0);
  const hcB = actorB ? headC(actorB) : V(1.5, 1.4, 0);
  const propEntry = cam.propTarget ? PROPS.get(cam.propTarget) : null;
  const propPos = propEntry ? propEntry.obj.position.clone().add(V(0, 0.45, 0)) : hcA;
  const aspect = WW / HH;
  const breatheX = Math.sin(t * 0.9) * 0.04;
  const breatheY = Math.cos(t * 1.1) * 0.03;

  // Keep actor framing cleanly on viewer (+Z) hemisphere with portrait-safe distance
  const visibleXs = ACTOR_LIST.map(a => headC(a).x);
  const spanAll = Math.max(3.6, Math.max(...visibleXs) - Math.min(...visibleXs) + 2.0);
  const cxAll = (Math.max(...visibleXs) + Math.min(...visibleXs)) * 0.5;
  const fitDist = (span, fovDeg) => Math.max(4.6, span / (2 * Math.tan(THREE.MathUtils.degToRad(fovDeg / 2)) * aspect));

  if (preset === 'establish_crane') {
    const mid = V(cxAll, 1.05, hcA.z * 0.35);
    const fov = 50;
    const d = fitDist(spanAll * 0.92, fov);
    const p0 = V(mid.x - 2.2, 4.4, mid.z + d + 1.8);
    const p1 = V(mid.x + 0.5, 1.95, mid.z + d - 0.8 - midBeat * 0.9);
    look(p0.lerp(p1, uBurst).add(V(breatheX, breatheY, 0)), V(mid.x, 0.95, mid.z - 0.35), fov);
  } else if (preset === 'hero_low') {
    const d = lerp(4.5, 3.4, uDrift) - midBeat * 0.35;
    const pos = V(hcA.x + lerp(-0.8, 0.45, uDrift) + breatheX, lerp(1.08, 1.32, uBurst) + breatheY, hcA.z + d);
    look(pos, hcA.clone().add(V(0, -0.25, 0)), 44);
    dofOn = [pos.distanceTo(hcA), 0.0038];
  } else if (preset === 'track_follow') {
    const pos = V(hcA.x + lerp(1.5, -0.7, uDrift), 1.6 + breatheY, hcA.z + 5.2 - midBeat * 0.55);
    look(pos, hcA.clone().add(V(0, -0.25, 0)), 46);
    dofOn = [pos.distanceTo(hcA), 0.0032];
  } else if (preset === 'two_shot') {
    const mid = hcA.clone().lerp(hcB, 0.5);
    const span = Math.max(2.6, hcA.distanceTo(hcB) + 1.9);
    const fov = 46;
    const dist = fitDist(span, fov) - midBeat * 0.65;
    const pos = V(mid.x + lerp(0.85, -0.75, uDrift) + breatheX, 1.62 + breatheY, mid.z + dist);
    look(pos, mid.clone().add(V(0, -0.2, 0)), fov);
  } else if (preset === 'ots_actor') {
    const pos = V((hcA.x + hcB.x) * 0.5 + (hcB.x >= hcA.x ? 1.4 : -1.4), 1.62, Math.max(hcA.z, hcB.z) + 4.7 - midBeat * 0.4);
    look(pos, hcA.clone().add(V(0, -0.15, 0)), 42);
    dofOn = [pos.distanceTo(hcA), 0.004];
  } else if (preset === 'ots_prop') {
    const pos = V(propPos.x + lerp(1.2, 0.25, uBurst), propPos.y + 1.25, propPos.z + lerp(4.6, 3.5, uDrift) - midBeat * 0.35);
    look(pos, propPos.clone().add(V(0, 0.15, 0)), 44);
    dofOn = [pos.distanceTo(propPos), 0.004];
  } else if (preset === 'whip_pan') {
    const w = eio(clamp((rawU - 0.12) / 0.22));
    const mid = hcA.clone().lerp(hcB, 0.5);
    const dist = Math.max(5.2, fitDist(Math.max(2.6, hcA.distanceTo(hcB) + 1.6), 44));
    const tgt = hcA.clone().lerp(hcB, w).add(V(0, -0.18, 0));
    const pos = V(lerp(mid.x, tgt.x, w * 0.45), 1.62 + breatheY, Math.max(hcA.z, hcB.z) + lerp(dist, dist - 0.7, w) - midBeat * 0.35);
    look(pos, tgt, 44, (w > 0.05 && w < 0.95) ? 0.06 : 0);
    dofOn = [pos.distanceTo(tgt), 0.0032];
  } else if (preset === 'dolly_zoom') {
    const dz = lerp(3.4, 5.4, uDrift);
    const fov = 2 * Math.atan(1.38 / dz) * 180 / Math.PI;
    const targetP = cam.propTarget && propEntry ? hcA.clone().lerp(propPos, 0.55) : hcA.clone().add(V(0, -0.18, 0));
    const pos = V(targetP.x + 0.3, 1.56, targetP.z + dz);
    look(pos, targetP, clamp(fov, 26, 54), -0.045 * uDrift);
    dofOn = [dz, 0.004];
  } else if (preset === 'orbit_reveal') {
    const ang = lerp(-0.52, 0.52, uDrift);
    const r = lerp(5.9, 5.1, uDrift) - midBeat * 0.4;
    const pos = V(hcA.x + Math.sin(ang) * r, 2.05 + 0.2 * Math.cos(ang), Math.max(hcA.z, 0.9) + Math.cos(ang) * r);
    look(pos, hcA.clone().add(V(0, -0.18, 0)), 46);
  } else if (preset === 'dramatic_push') {
    const focusP = cam.propTarget && propEntry ? hcA.clone().lerp(propPos, 0.45) : hcA.clone().add(V(0, -0.18, 0));
    const pos = V(focusP.x + lerp(-0.7, 0.25, uBurst), 1.56, focusP.z + lerp(5.4, 3.6, uBurst) - midBeat * 0.3);
    look(pos, focusP, 43, 0.022 * uDrift);
    dofOn = [pos.distanceTo(focusP), 0.0038];
  } else if (preset === 'action_tilt') {
    const mid = hcA.clone().lerp(hcB, 0.5);
    const dist = fitDist(Math.max(3.2, hcA.distanceTo(hcB) + 1.8), 46);
    const pos = V(mid.x - 0.8 + uDrift * 1.2, 1.35, mid.z + dist);
    look(pos, mid.clone().add(V(0, -0.08, 0)), 46, 0.08 * Math.sin(rawU * Math.PI));
  } else {
    // wide_pullback
    const mid = V(cxAll, 1.05, hcA.z * 0.35);
    const fov = 48;
    const d = fitDist(spanAll * 0.92, fov);
    const pos = V(mid.x + lerp(-0.5, 0.7, uDrift), lerp(1.9, 3.2, uDrift), mid.z + lerp(d - 0.9, d + 1.4, uDrift));
    look(pos, V(mid.x, 0.95, mid.z - 0.35), fov);
  }
}

// ---------- frame render ----------
function frame(t) {
  let active = SHOTS[0];
  for (const s of SHOTS) if (t >= s.t0) active = s;
  const shotRelT = Math.max(0, t - active.t0);
  const uShot = clamp(shotRelT / Math.max(0.2, active.dur));

  // Switch active world visibility
  for (const [wn, obj] of WORLDS.entries()) obj.group.visible = (wn === active.worldName);
  const curWorld = WORLDS.get(active.worldName);
  if (curWorld) {
    const trainOpts = active.train || {};
    curWorld.update(t, {
      trainX: trainOpts.z0 != null ? lerp(trainOpts.z0, trainOpts.z1 ?? trainOpts.z0, uShot) : (trainOpts.x0 != null ? lerp(trainOpts.x0, trainOpts.x1 ?? trainOpts.x0, uShot) : undefined),
      showTrain: trainOpts.visible !== false,
    });
  }
  SKY.cloudGroup.rotation.y = t * 0.008;

  // Smooth world transition crossfade + lighting mood lerp
  let fadeVal = 0;
  if (active.worldChanged && shotRelT < 0.22) fadeVal = 1.0 - smooth(shotRelT / 0.22);
  if (t > TOTAL_DUR - 0.35) fadeVal = Math.max(fadeVal, smooth((t - (TOTAL_DUR - 0.35)) / 0.35));
  U.uFade.value = fadeVal;

  const moodK = smooth(clamp(shotRelT / 0.75));
  applyInterpolatedMood(active.prevMood, active.moodName, moodK, curWorld?.glowMats);

  // Reset FX sprites & debris
  Object.values(BUBBLES).forEach(b => { b.visible = false; });
  GLOW_BURST.visible = false;
  DUST_POOL.forEach(d => { d.visible = false; });
  STEAM_POOL.forEach(s => { s.visible = false; });
  DEBRIS_POOL.forEach(m => { m.visible = false; });
  let dustIdx = 0, steamIdx = 0, debrisIdx = 0;
  const spawnDust = (x, y, z, scale, opacity = 0.55) => {
    if (dustIdx >= DUST_POOL.length) return;
    const sp = DUST_POOL[dustIdx++];
    sp.visible = true;
    sp.position.set(x, y, z);
    sp.scale.setScalar(scale);
    sp.material.opacity = opacity;
  };
  const spawnSteam = (x, y, z, count = 4) => {
    for (let k = 0; k < count; k++) {
      if (steamIdx >= STEAM_POOL.length) return;
      const ph = ((t * 0.72 + k / count) % 1);
      const sp = STEAM_POOL[steamIdx++];
      sp.visible = true;
      sp.position.set(x + Math.sin(t * 2.1 + k * 1.7) * 0.22, y + ph * 1.25, z + Math.cos(t * 1.7 + k) * 0.14);
      sp.scale.setScalar(0.35 + ph * 0.65);
      sp.material.opacity = 0.56 * (1 - ph);
    }
  };
  const spawnBurst = (x, y, z, u, colHex = '#1e293b') => {
    if (u <= 0 || u >= 1.2) return;
    for (let k = 0; k < 10; k++) {
      if (debrisIdx >= DEBRIS_POOL.length) return;
      const m = DEBRIS_POOL[debrisIdx++];
      const ang = (k / 10) * Math.PI * 2 + 0.3;
      const spd = 1.6 + (k % 3) * 0.65;
      const h = Math.max(0.08, y + (2.4 + (k % 2) * 0.9) * u - 4.8 * u * u);
      m.visible = true;
      m.material.color.set(colHex);
      m.position.set(x + Math.cos(ang) * spd * u, h, z + Math.sin(ang) * spd * u);
      m.rotation.set(u * (5 + k), u * (4 + k * 0.7), u * 3);
      m.scale.setScalar(Math.max(0.15, 1.0 - u * 0.72));
    }
    spawnDust(x, y + 0.35, z, 0.9 + u * 1.1, Math.max(0, 0.65 * (1 - u)));
  };

  // Seek-safe prop update: compute persistent state from shot 0..active
  const activeIdx = SHOTS.indexOf(active);
  for (const [, { obj, spec, puddle, tintMats, baseColor }] of PROPS.entries()) {
    if (spec.world && spec.world !== active.worldName) {
      obj.visible = false;
      puddle.visible = false;
      continue;
    }
    let curCol = baseColor.clone();
    let curSY = 1.0;
    let curSX = 1.0;
    let curSZ = 1.0;
    let curPuddle = 0.0;
    let vis = spec.visible !== false;
    let px = spec.x ?? 0, py = spec.y ?? 0, pz = spec.z ?? -2.0;

    for (let si = 0; si <= activeIdx; si++) {
      const sh = SHOTS[si];
      const pa = (sh.propAnims && sh.propAnims[spec.id]) || null;
      if (!pa) continue;
      const isCur = (si === activeIdx);
      const k = isCur ? eio(clamp(shotRelT / Math.max(0.25, sh.dur * 0.75))) : 1.0;
      if (pa.visible != null) vis = !!pa.visible;
      if (pa.moveTo) { px = lerp(px, pa.moveTo[0], k); pz = lerp(pz, pa.moveTo[1], k); }
      if (pa.colorTo) {
        const tgtC = new THREE.Color(pa.colorTo);
        curCol.lerp(tgtC, isCur ? eio(clamp(shotRelT / 0.95)) : 1.0);
      }
      if (Array.isArray(pa.scaleY)) curSY = lerp(pa.scaleY[0], pa.scaleY[1], k);
      else if (typeof pa.scaleY === 'number') curSY = lerp(curSY, pa.scaleY, k);
      else if (pa.effect === 'melt') curSY = lerp(curSY, 0.42, k);
      if (Array.isArray(pa.scaleTo)) { const s = lerp(pa.scaleTo[0], pa.scaleTo[1], k); curSX = curSY = curSZ = s; }
      if (typeof pa.puddle === 'number') curPuddle = lerp(curPuddle, pa.puddle, k);
      else if (pa.puddle === true || pa.effect === 'melt') curPuddle = lerp(curPuddle, 1.0, k);
      else if (pa.puddle === false) curPuddle = 0.0;
    }

    const anim = (active.propAnims && active.propAnims[spec.id]) || {};
    obj.visible = vis;
    if (!obj.visible) { puddle.visible = false; continue; }
    for (const tm of tintMats) { if (tm && tm.color) tm.color.copy(curCol); }

    const baseS = spec.scale ?? 1;
    let sPop = 1.0;
    if (anim.effect === 'bob') py += Math.sin(t * 3.0) * 0.14;
    if (anim.effect === 'spin') obj.rotation.y = t * 1.9;
    else obj.rotation.y = spec.ry ?? 0;
    if (anim.effect === 'shake') px += Math.sin(t * 38) * 0.045;
    if (anim.effect === 'pop_in') sPop = 0.2 + 0.8 * eout(clamp(shotRelT / 0.35));
    obj.scale.set(baseS * curSX * sPop, baseS * curSY * sPop, baseS * curSZ * sPop);
    obj.position.set(px, py, pz);

    puddle.visible = curPuddle > 0.03;
    if (puddle.visible) {
      puddle.position.set(px, 0.018, pz);
      puddle.scale.setScalar((0.35 + curPuddle * 0.95) * baseS);
    }
    if (anim.steam || anim.effect === 'steam') {
      spawnSteam(px, py + Math.max(0.45, 0.78 * baseS * curSY), pz, 4);
    }
    if (anim.burst || anim.effect === 'smash') {
      const bu = (shotRelT - 0.35) / 0.95;
      spawnBurst(px, py + 0.45 * baseS * curSY, pz, bu, anim.burstColor || '#1e2430');
    }
  }

  // First pass: position & orientation for all actors
  const posMap = new Map();
  for (const [id, c] of ACTORS.entries()) {
    const pl = active.actorPlans[id];
    const moveU = eio(clamp(uShot * (pl.moveMode === 'run' ? 1.15 : 1.0)));
    let x = lerp(pl.startX, pl.endX, moveU);
    let z = lerp(pl.startZ, pl.endZ, moveU);
    const distNow = Math.hypot(x - pl.startX, z - pl.startZ);
    const isMovingNow = pl.dist > 0.25 && moveU < 0.96 && pl.moveMode !== 'stay';

    // Gentle radial pushout so actors never clip inside visible props
    for (const [, { obj: pObj, spec: pSpec }] of PROPS.entries()) {
      if (!pObj.visible) continue;
      if (pSpec.world && pSpec.world !== active.worldName) continue;
      const minR = 0.56 * (pSpec.scale ?? 1) + 0.44;
      const dx = x - pObj.position.x;
      const dz = z - pObj.position.z;
      const d = Math.hypot(dx, dz);
      if (d < minR) {
        if (d < 0.01) { z = pObj.position.z + minR; }
        else { const push = minR / d; x = pObj.position.x + dx * push; z = pObj.position.z + dz * push; }
      }
    }

    // Reaction hop parabola
    let y = 0;
    if (pl.hop && shotRelT < 0.55) {
      const hu = shotRelT / 0.55;
      y = Math.sin(hu * Math.PI) * 0.26;
      if (hu > 0.82) spawnDust(x, 0.18, z, 0.48 * (1 - hu) * 4, 0.5);
    }

    // Auto face travel vector while moving, then turn smoothly to target
    let ry = lerpAng(pl.startRy, pl.endRy, smooth(clamp(shotRelT / 0.45)));
    if (isMovingNow) {
      const moveYaw = yawTo(pl.startX, pl.startZ, pl.endX, pl.endZ);
      ry = lerpAng(pl.startRy, moveYaw, smooth(clamp(shotRelT / 0.22)));
      // Footstep dust puffs behind moving character
      const puffPh = (distNow * 1.4) % 1;
      spawnDust(x - Math.sin(moveYaw) * 0.35, 0.16 + puffPh * 0.18, z - Math.cos(moveYaw) * 0.35, 0.22 + puffPh * 0.38, 0.48 * (1 - puffPh));
    }

    c.root.visible = true;
    c.root.position.set(x, y, z);
    c.root.rotation.set(0, ry, 0);
    c.root.updateMatrixWorld(true);
    posMap.set(id, { x, z, y, ry, pl, distNow, isMovingNow });
  }

  // Soft actor-vs-actor separation so background characters don't overlap
  const idsArr = Array.from(posMap.keys());
  for (let i = 0; i < idsArr.length; i++) {
    for (let j = i + 1; j < idsArr.length; j++) {
      const a = posMap.get(idsArr[i]), b = posMap.get(idsArr[j]);
      const dx = b.x - a.x, dz = b.z - a.z;
      const d = Math.hypot(dx, dz);
      if (d < 0.92 && d > 0.001) {
        const push = (0.92 - d) * 0.5;
        a.x -= (dx / d) * push; a.z -= (dz / d) * push;
        b.x += (dx / d) * push; b.z += (dz / d) * push;
        ACTORS.get(idsArr[i]).root.position.set(a.x, a.y, a.z);
        ACTORS.get(idsArr[j]).root.position.set(b.x, b.y, b.z);
      }
    }
  }

  // Optional facing override toward another actor or prop (biased 3/4 toward camera)
  for (const [id, c] of ACTORS.entries()) {
    const info = posMap.get(id);
    if (!info.isMovingNow && info.pl.faceAt) {
      let tx = null, tz = null;
      if (ACTORS.has(info.pl.faceAt)) {
        const o = posMap.get(info.pl.faceAt); tx = o.x; tz = o.z;
      } else if (PROPS.has(info.pl.faceAt)) {
        const o = PROPS.get(info.pl.faceAt).obj.position; tx = o.x; tz = o.z;
      }
      if (tx != null) {
        let dest = yawTo(info.x, info.z, tx, tz);
        // Prevent characters turning completely backwards away from viewer (+Z)
        if (Math.abs(dest) > 2.2) dest = Math.sign(dest || 1) * 1.65;
        info.ry = lerpAng(info.ry, dest, smooth(clamp(shotRelT / 0.38)));
        c.root.rotation.y = info.ry;
        c.root.updateMatrixWorld(true);
      }
    }
  }

  // Second pass: distance-synced locomotion, smooth IK pose blending, blink, lip sync, bubbles
  for (const [id, c] of ACTORS.entries()) {
    const { pl, distNow, isMovingNow } = posMap.get(id);
    const locoClip = isMovingNow ? (pl.moveMode === 'run' ? 'run' : pl.moveMode === 'sneak' ? 'sneak_pose' : 'walk') : 'idle';
    const strideLen = locoClip === 'run' ? 2.4 : locoClip === 'sneak_pose' ? 0.9 : 1.35;
    const locoPhase = distNow / strideLen;

    let ptTarget = null;
    if (pl.pointAt) {
      if (ACTORS.has(pl.pointAt)) ptTarget = headC(ACTORS.get(pl.pointAt));
      else if (PROPS.has(pl.pointAt)) ptTarget = PROPS.get(pl.pointAt).obj.position.clone().add(V(0, 0.7, 0));
    }
    let lookTarget = null;
    if (pl.faceAt && ACTORS.has(pl.faceAt)) lookTarget = headC(ACTORS.get(pl.faceAt));
    else if (active.cam?.target && active.cam.target !== id && ACTORS.has(active.cam.target)) {
      lookTarget = headC(ACTORS.get(active.cam.target));
    }

    const blendK = clamp(shotRelT / 0.28);
    applySmoothPose(c, pl.pose, pl.prevPose, blendK, t, locoClip, locoPhase, ptTarget, lookTarget, shotRelT);

    // Blink + lip sync
    const blinkCycle = (t + c.phase * 1.9) % 3.7;
    const isBlink = blinkCycle > 3.55;
    const speaking = isTalking(pl.lipSyncLine, t);
    const mood = speaking ? (TALK_PAIR[pl.mood] || 'talk') : (isBlink && (pl.mood === 'calm' || pl.mood === 'listen') ? 'blinkm' : pl.mood);
    setFace(c, mood);

    // Reaction bubble pop-in spring
    if (pl.bubble && BUBBLES[pl.bubble]) {
      const sp = BUBBLES[pl.bubble];
      const hc = headC(c);
      const pop = Math.min(1.0, eout(clamp(shotRelT / 0.2)));
      sp.visible = true;
      sp.scale.setScalar(0.40 * pop);
      sp.position.set(hc.x + 0.32, hc.y + 0.52 + 0.04 * Math.sin(t * 9 + c.phase), hc.z);
    }
    if (pl.glow) {
      const hc = headC(c);
      GLOW_BURST.visible = true;
      GLOW_BURST.position.set(hc.x, hc.y - 0.15, hc.z - 0.55);
      GLOW_BURST.scale.setScalar(1.85 + 0.18 * Math.sin(t * 5));
    }
  }

  ACTOR_LIST.forEach(c => SR.updateLimbs(c));
  applyCamera(active, t);

  // Follow camera focus with crisp sun shadow frustum
  sun.target.position.copy(focus);
  sun.position.copy(focus).addScaledVector(SUNDIR, 55);
  const sc = sun.shadow.camera;
  sc.left = sc.bottom = -16; sc.right = sc.top = 16; sc.near = 2; sc.far = 120; sc.updateProjectionMatrix();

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
