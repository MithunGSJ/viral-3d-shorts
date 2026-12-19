// story_worlds.js — 6 stylized RicksClips3000-style 3D worlds + spawnable animated story props + sky/mood system.
// Every world keeps a flat central stage zone (x in [-5, 5], z in [-6, 6], y = 0) clear for smooth character locomotion.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);

export const MOODS = {
  day: {
    skyTop: '#2474db', skyMid: '#7bc0ff', skyHor: '#e8f4ff', fog: '#cfe6fa', fogNear: 90, fogFar: 520,
    sun: '#fff3db', si: 3.1, sunDir: V(-0.48, 0.78, 0.42), hemi: 1.15, hemiTop: '#d7ebff', hemiBot: '#8b9e6c',
    exp: 0.92, sat: 1.16, con: 1.08, warm: 0.04, teal: 0.0, vig: 0.76, glow: 0.15,
  },
  bright: {
    skyTop: '#3388ee', skyMid: '#8ad0ff', skyHor: '#f4f9ff', fog: '#e0f0fc', fogNear: 110, fogFar: 580,
    sun: '#fff9ed', si: 3.3, sunDir: V(-0.38, 0.85, 0.45), hemi: 1.35, hemiTop: '#eef6ff', hemiBot: '#b6a88c',
    exp: 0.98, sat: 1.14, con: 1.06, warm: 0.03, teal: 0.0, vig: 0.82, glow: 0.05,
  },
  golden: {
    skyTop: '#3a4c8c', skyMid: '#d97852', skyHor: '#ffd59c', fog: '#f0b88e', fogNear: 75, fogFar: 420,
    sun: '#ffb973', si: 3.2, sunDir: V(-0.78, 0.34, 0.52), hemi: 0.92, hemiTop: '#ffd1a8', hemiBot: '#6b4d56',
    exp: 0.86, sat: 1.24, con: 1.14, warm: 0.14, teal: 0.12, vig: 0.68, glow: 0.85,
  },
  sunset: {
    skyTop: '#242352', skyMid: '#9a4369', skyHor: '#ff9661', fog: '#c9786a', fogNear: 65, fogFar: 380,
    sun: '#ff8a54', si: 2.7, sunDir: V(-0.82, 0.18, 0.54), hemi: 0.78, hemiTop: '#b88ca8', hemiBot: '#4d3a4e',
    exp: 0.78, sat: 1.2, con: 1.18, warm: 0.16, teal: 0.25, vig: 0.60, glow: 1.4,
  },
  night: {
    skyTop: '#070b1e', skyMid: '#121d42', skyHor: '#263a6b', fog: '#162447', fogNear: 45, fogFar: 280,
    sun: '#8ab4ff', si: 1.35, sunDir: V(0.55, 0.65, 0.52), hemi: 0.58, hemiTop: '#4a6ba8', hemiBot: '#1b2236',
    exp: 0.72, sat: 1.15, con: 1.2, warm: -0.02, teal: 0.38, vig: 0.50, glow: 2.4,
  },
  storm: {
    skyTop: '#1c2430', skyMid: '#374759', skyHor: '#67788a', fog: '#526273', fogNear: 38, fogFar: 240,
    sun: '#c5d7ea', si: 1.5, sunDir: V(-0.4, 0.82, 0.35), hemi: 0.66, hemiTop: '#768ca3', hemiBot: '#2e3836',
    exp: 0.66, sat: 0.90, con: 1.24, warm: -0.04, teal: 0.28, vig: 0.52, glow: 1.6,
  },
};

const makeInkM = (w = 0.012, col = '#1c120e') => {
  const m = new THREE.MeshBasicMaterial({ color: col, side: THREE.BackSide });
  m.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>\n transformed += normalize(normal) * ${w.toFixed(4)};`
    );
  };
  m.customProgramCacheKey = () => `swink_${w}_${col}`;
  return m;
};

const addMesh = (parent, geo, mat, x = 0, y = 0, z = 0, o = {}) => {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  if (o.rx) m.rotation.x = o.rx;
  if (o.ry) m.rotation.y = o.ry;
  if (o.rz) m.rotation.z = o.rz;
  if (o.sx != null) m.scale.set(o.sx, o.sy ?? o.sx, o.sz ?? o.sx);
  m.castShadow = o.cast ?? true;
  m.receiveShadow = o.recv ?? true;
  if (o.ink) {
    const h = new THREE.Mesh(geo, makeInkM(o.ink));
    h.castShadow = false;
    m.add(h);
  }
  parent.add(m);
  return m;
};

const makeRand = (seed = 17) => {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
};

const makeCanvasTex = (w, h, draw, repX = 1, repY = 1) => {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  if (repX > 1 || repY > 1) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(repX, repY);
  }
  t.anisotropy = 4;
  return t;
};

export function createSkyRig(scene) {
  const skyUniforms = {
    uTop: { value: new THREE.Color(MOODS.day.skyTop) },
    uMid: { value: new THREE.Color(MOODS.day.skyMid) },
    uHor: { value: new THREE.Color(MOODS.day.skyHor) },
  };
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(950, 32, 16),
    new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false, uniforms: skyUniforms,
      vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `uniform vec3 uTop, uMid, uHor; varying vec3 vP;
        void main(){
          float h = max(0.0, vP.y);
          vec3 c = mix(uHor, uMid, smoothstep(0.0, 0.22, h));
          c = mix(c, uTop, smoothstep(0.18, 0.78, h));
          gl_FragColor = vec4(c, 1.0);
        }`,
    })
  );
  sky.renderOrder = -2;
  scene.add(sky);

  const cloudGroup = new THREE.Group();
  const R = makeRand(42);
  const cloudMat = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.92, fog: false });
  for (let i = 0; i < 16; i++) {
    const cg = new THREE.Group();
    const ang = (i / 16) * Math.PI * 2 + R() * 0.25;
    const dist = 160 + R() * 200;
    cg.position.set(Math.cos(ang) * dist, 52 + R() * 48, Math.sin(ang) * dist - 20);
    const w = 14 + R() * 14;
    for (let k = 0; k < 5; k++) {
      const r = w * (0.28 + R() * 0.18);
      const puff = new THREE.Mesh(new THREE.IcosahedronGeometry(r, 1), cloudMat);
      puff.position.set((k - 2) * w * 0.34, R() * r * 0.45, (R() - 0.5) * 4);
      puff.scale.set(1.25, 0.78, 0.75);
      cg.add(puff);
    }
    cg.lookAt(0, cg.position.y, 0);
    cloudGroup.add(cg);
  }
  scene.add(cloudGroup);
  return { sky, skyUniforms, cloudGroup, cloudMat };
}

function addBirds(group, R, count = 7, yBase = 16, radius = 32) {
  const birds = [];
  const bm = new THREE.MeshBasicMaterial({ color: '#241a18', side: THREE.DoubleSide });
  for (let i = 0; i < count; i++) {
    const b = new THREE.Group();
    for (const sx of [-1, 1]) {
      const wing = new THREE.Mesh(new THREE.PlaneGeometry(0.65, 0.11), bm);
      wing.geometry.translate(sx * 0.32, 0, 0);
      wing.userData.sx = sx;
      b.add(wing);
    }
    b.userData = { a0: R() * Math.PI * 2, spd: 0.22 + R() * 0.12, rr: radius * (0.6 + R() * 0.55), yb: yBase + R() * 8 };
    group.add(b);
    birds.push(b);
  }
  return birds;
}

let _softDotTex = null;
function getSoftDotTex() {
  if (_softDotTex) return _softDotTex;
  _softDotTex = makeCanvasTex(64, 64, (c) => {
    const gr = c.createRadialGradient(32, 32, 2, 32, 32, 30);
    gr.addColorStop(0, 'rgba(255,255,255,1.0)');
    gr.addColorStop(0.55, 'rgba(255,255,255,0.72)');
    gr.addColorStop(1, 'rgba(255,255,255,0.0)');
    c.fillStyle = gr; c.fillRect(0, 0, 64, 64);
  });
  return _softDotTex;
}

function addAmbientDust(group, R, color = '#fff0d0', count = 220, area = 28, h = 7) {
  const pg = new THREE.BufferGeometry();
  const arr = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    arr[i * 3] = (R() - 0.5) * area;
    arr[i * 3 + 1] = 0.2 + R() * h;
    arr[i * 3 + 2] = (R() - 0.5) * area;
  }
  pg.setAttribute('position', new THREE.BufferAttribute(arr, 3));
  const mat = new THREE.PointsMaterial({ color, map: getSoftDotTex(), size: 0.14, transparent: true, opacity: 0.62, depthWrite: false, alphaTest: 0.02 });
  const pts = new THREE.Points(pg, mat);
  group.add(pts);
  return pts;
}

function makePineTree(group, toon, x, z, h = 5.5, tint = '#2e6b44') {
  const g = new THREE.Group();
  g.position.set(x, 0, z);
  addMesh(g, new THREE.CylinderGeometry(0.14, 0.22, h * 0.36, 7), toon('#694732', { rim: 0.2 }), 0, h * 0.18, 0, { ink: 0.014 });
  const fm = toon(tint, { rim: 0.45, kick: 0.18 });
  for (let i = 0; i < 4; i++) {
    const rad = (1.6 - i * 0.32) * (h / 5.5);
    const ch = h * 0.28;
    addMesh(g, new THREE.ConeGeometry(rad, ch, 9), fm, 0, h * (0.36 + i * 0.17), 0, { ink: 0.016 });
  }
  group.add(g);
  return g;
}

// ---------- WORLD 1: town_street ----------
function buildTownStreet(toon) {
  const g = new THREE.Group();
  const R = makeRand(101);
  const glowMats = [];

  // Rolling distant green hills
  const hillMat = toon('#5c9d48', { rim: 0.15 });
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const d = 62 + (i % 3) * 18;
    addMesh(g, new THREE.SphereGeometry(1, 16, 10), hillMat, Math.sin(a) * d, -2, Math.cos(a) * d, { sx: 22 + R() * 14, sy: 8 + R() * 9, sz: 14, cast: false });
  }

  // Cobblestone road + sidewalks
  const cobTex = makeCanvasTex(256, 256, (c) => {
    c.fillStyle = '#7e7874'; c.fillRect(0, 0, 256, 256);
    for (let y = 0; y < 256; y += 32) {
      const off = (y / 32) % 2 ? 16 : 0;
      for (let x = -16; x < 272; x += 32) {
        c.fillStyle = ['#928b85', '#837c77', '#9b948e', '#76706b'][Math.floor(R() * 4)];
        c.fillRect(x + off + 2, y + 2, 28, 28);
      }
    }
  }, 16, 16);
  addMesh(g, new THREE.PlaneGeometry(180, 180), toon('#68a649', { rim: 0 }), 0, -0.02, 0, { rx: -Math.PI / 2, cast: false });
  addMesh(g, new THREE.PlaneGeometry(12, 120), toon('#ffffff', { rim: 0, map: cobTex }), 0, 0.0, -4, { rx: -Math.PI / 2, cast: false });
  for (const sx of [-1, 1]) {
    addMesh(g, new THREE.BoxGeometry(5.5, 0.14, 110), toon('#d5cbbd', { rim: 0.2 }), sx * 8.6, 0.06, -4, { ink: 0.008, cast: false });
  }

  // Colorful European/small-town shops lining both sides & back corner
  const palettes = [
    ['#d96c4d', '#f2dec4', '#c9382b'], ['#4c86b5', '#eaf0f6', '#f2c138'],
    ['#e0b34c', '#fff3d4', '#2e7d63'], ['#7c6496', '#f2e8f7', '#e85d75'],
    ['#529e7e', '#e7f5ee', '#d97236'], ['#c95b68', '#f9e6e8', '#306694'],
  ];
  const makeShop = (x, z, ry, p, w = 5.4, h = 6.2) => {
    const sg = new THREE.Group();
    sg.position.set(x, 0, z); sg.rotation.y = ry;
    addMesh(sg, new RoundedBoxGeometry(w, h, 4.6, 2, 0.08), toon(p[0], { rim: 0.3 }), 0, h / 2, 0, { ink: 0.02 });
    addMesh(sg, new THREE.BoxGeometry(w + 0.3, 0.45, 4.9), toon(p[1], { rim: 0.25 }), 0, h + 0.18, 0, { ink: 0.015 });
    // Door
    addMesh(sg, new THREE.BoxGeometry(1.1, 2.1, 0.08), toon('#4e3322', { rim: 0.2 }), -1.1, 1.05, 2.31, { ink: 0.008, cast: false });
    // Lit windows
    const wm = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.0, 0.85, 0.55) });
    glowMats.push(wm);
    addMesh(sg, new THREE.BoxGeometry(2.1, 1.5, 0.06), wm, 0.9, 1.45, 2.31, { cast: false });
    for (const wx of [-1.2, 1.2]) {
      addMesh(sg, new THREE.BoxGeometry(1.2, 1.2, 0.06), wm, wx, 4.1, 2.31, { cast: false });
      addMesh(sg, new THREE.BoxGeometry(1.4, 0.14, 0.25), toon(p[1], { rim: 0.2 }), wx, 3.45, 2.38, { cast: false });
    }
    // Striped awning
    const awTex = makeCanvasTex(128, 32, (c) => {
      for (let i = 0; i < 8; i++) { c.fillStyle = i % 2 ? '#faf5ea' : p[2]; c.fillRect(i * 16, 0, 16, 32); }
    });
    addMesh(sg, new THREE.BoxGeometry(w * 0.88, 0.08, 1.35), toon('#ffffff', { rim: 0.3, map: awTex }), 0, 2.55, 2.85, { rx: 0.38, ink: 0.01 });
    g.add(sg);
  };
  for (let i = 0; i < 4; i++) {
    makeShop(-8.9, 4 - i * 7.2, Math.PI / 2, palettes[i % palettes.length], 5.6, 5.8 + (i % 2) * 1.4);
    makeShop(8.9, 4 - i * 7.2, -Math.PI / 2, palettes[(i + 3) % palettes.length], 5.6, 6.2 + ((i + 1) % 2) * 1.2);
  }
  // Background focal clock-tower building
  makeShop(0, -24, 0, ['#c46243', '#f5e6cf', '#2f5f8f'], 8.5, 9.2);
  const clockTex = makeCanvasTex(128, 128, (c) => {
    c.fillStyle = '#fff9eb'; c.beginPath(); c.arc(64, 64, 58, 0, 7); c.fill();
    c.lineWidth = 8; c.strokeStyle = '#2a1c16'; c.stroke();
    c.lineWidth = 7; c.beginPath(); c.moveTo(64, 64); c.lineTo(64, 28); c.stroke();
    c.beginPath(); c.moveTo(64, 64); c.lineTo(92, 64); c.stroke();
  });
  addMesh(g, new THREE.CircleGeometry(1.15, 24), new THREE.MeshBasicMaterial({ map: clockTex }), 0, 7.6, -21.62, { cast: false });

  // Streetlamps + warm light pools + wooden benches
  const bulbMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.4, 1.15, 0.7) });
  glowMats.push(bulbMat);
  for (const sx of [-5.8, 5.8]) {
    for (const zz of [2, -8, -17]) {
      const lp = new THREE.Group(); lp.position.set(sx, 0, zz);
      addMesh(lp, new THREE.CylinderGeometry(0.08, 0.13, 3.8, 8), toon('#26282e', { rim: 0.4 }), 0, 1.9, 0, { ink: 0.008 });
      addMesh(lp, new THREE.SphereGeometry(0.24, 12, 8), bulbMat, 0, 3.95, 0, { cast: false });
      g.add(lp);
    }
    const bench = new THREE.Group(); bench.position.set(sx * 1.15, 0.14, -3.5); bench.rotation.y = sx > 0 ? -Math.PI / 2 : Math.PI / 2;
    addMesh(bench, new THREE.BoxGeometry(1.8, 0.1, 0.55), toon('#8f5932', { rim: 0.3 }), 0, 0.45, 0, { ink: 0.008 });
    addMesh(bench, new THREE.BoxGeometry(1.8, 0.48, 0.08), toon('#8f5932', { rim: 0.3 }), 0, 0.78, -0.24, { ink: 0.008 });
    g.add(bench);
  }
  // Vintage parked cartoon car (off-stage left background)
  const car = new THREE.Group(); car.position.set(-4.0, 0, -13); car.rotation.y = 0.06;
  addMesh(car, new RoundedBoxGeometry(1.8, 0.72, 3.6, 3, 0.18), toon('#e04f3a', { rim: 0.5 }), 0, 0.65, 0, { ink: 0.015 });
  addMesh(car, new RoundedBoxGeometry(1.5, 0.62, 1.9, 3, 0.15), toon('#e8f4ff', { rim: 0.4 }), 0, 1.24, -0.2, { ink: 0.012 });
  for (const [wx, wz] of [[-0.9, 1.1], [0.9, 1.1], [-0.9, -1.1], [0.9, -1.1]]) {
    addMesh(car, new THREE.CylinderGeometry(0.35, 0.35, 0.22, 14), toon('#222226', { rim: 0.2 }), wx, 0.35, wz, { rz: Math.PI / 2, ink: 0.006 });
  }
  g.add(car);

  for (const [tx, tz] of [[-6.5, -13.5], [6.8, -12.5], [-10, -22], [10, -22], [-5.6, 8]]) {
    makePineTree(g, toon, tx, tz, 4.6 + R() * 1.4, '#478c4f');
  }
  const birds = addBirds(g, R, 7, 17, 28);
  const dust = addAmbientDust(g, R, '#fff4da', 160, 26, 6);

  return {
    group: g, glowMats,
    update(t) {
      birds.forEach((b) => {
        const u = b.userData; const a = u.a0 + t * u.spd;
        b.position.set(Math.sin(a) * u.rr, u.yb + Math.sin(t * 1.2 + u.a0) * 1.2, -10 + Math.cos(a) * u.rr * 0.7);
        b.rotation.y = -a;
        b.children.forEach(w => { w.rotation.z = w.userData.sx * Math.sin(t * 9 + u.a0) * 0.55; });
      });
      dust.rotation.y = t * 0.04;
      car.position.y = Math.sin(t * 4.5) * 0.006;
    },
  };
}

// ---------- WORLD 2: desert_rail ----------
function buildDesertRail(toon) {
  const g = new THREE.Group();
  const R = makeRand(202);
  const glowMats = [];

  // Sand ground + sweeping red-ochre mesas
  const sandTex = makeCanvasTex(256, 256, (c) => {
    c.fillStyle = '#e8c488'; c.fillRect(0, 0, 256, 256);
    c.strokeStyle = 'rgba(176,120,58,0.18)'; c.lineWidth = 6;
    for (let y = 0; y < 256; y += 24) {
      c.beginPath(); for (let x = 0; x <= 256; x += 8) c.lineTo(x, y + Math.sin(x / 256 * Math.PI * 4) * 5); c.stroke();
    }
  }, 24, 24);
  addMesh(g, new THREE.PlaneGeometry(320, 320), toon('#ffffff', { rim: 0, map: sandTex }), 0, 0, -20, { rx: -Math.PI / 2, cast: false });
  const mesaMat = toon('#c77242', { rim: 0.25 });
  for (const [mx, mz, mr, mh] of [[-28, -58, 12, 16], [30, -68, 14, 21], [-52, -95, 22, 26], [56, -110, 26, 28], [4, -128, 34, 24]]) {
    addMesh(g, new THREE.CylinderGeometry(mr * 0.65, mr * 1.1, mh, 10), mesaMat, mx, mh / 2 - 0.5, mz, { ink: 0.03, cast: false });
  }

  // Railroad running safely behind the actors at z = -9.5 along X axis!
  const railZ = -9.5;
  addMesh(g, new THREE.BoxGeometry(220, 0.14, 2.8), toon('#8f8479', { rim: 0 }), 0, 0.06, railZ, { cast: false });
  const tieGeo = new THREE.BoxGeometry(0.24, 0.1, 2.1);
  const tieMat = toon('#6b4426', { rim: 0.1 });
  const ties = new THREE.InstancedMesh(tieGeo, tieMat, 140);
  const mm = new THREE.Matrix4();
  for (let i = 0; i < 140; i++) { mm.makeTranslation(-70 + i * 1.0, 0.14, railZ); ties.setMatrixAt(i, mm); }
  ties.receiveShadow = true; g.add(ties);
  for (const rz of [-0.62, 0.62]) {
    addMesh(g, new THREE.BoxGeometry(220, 0.08, 0.09), toon('#9ca3af', { rim: 0.5 }), 0, 0.22, railZ + rz, { cast: false });
  }

  // Telegraph poles along railroad
  const tops = [];
  for (let x = -48; x <= 48; x += 14) {
    addMesh(g, new THREE.CylinderGeometry(0.08, 0.11, 5.4, 7), toon('#5c3d28', { rim: 0.25 }), x, 2.7, railZ - 2.2, { ink: 0.01 });
    addMesh(g, new THREE.BoxGeometry(0.1, 0.12, 1.3), toon('#5c3d28', { rim: 0.25 }), x, 5.1, railZ - 2.2);
    tops.push(V(x, 5.15, railZ - 2.2));
  }
  const wirePts = [];
  for (let i = 0; i + 1 < tops.length; i++) {
    for (let k = 0; k <= 6; k++) {
      const f = k / 6;
      wirePts.push(V(THREE.MathUtils.lerp(tops[i].x, tops[i + 1].x, f), tops[i].y - Math.sin(f * Math.PI) * 0.45, tops[i].z));
    }
  }
  g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(wirePts), new THREE.LineBasicMaterial({ color: '#2b201b' })));

  // Water tower + cacti + roadside crates + camp lean-to
  const wt = new THREE.Group(); wt.position.set(11, 0, -15);
  for (const [lx, lz] of [[-0.9, -0.9], [0.9, -0.9], [-0.9, 0.9], [0.9, 0.9]]) {
    addMesh(wt, new THREE.CylinderGeometry(0.09, 0.11, 4.2, 6), toon('#523c2a', { rim: 0.2 }), lx, 2.1, lz, { ink: 0.01 });
  }
  addMesh(wt, new THREE.CylinderGeometry(1.4, 1.4, 2.1, 18), toon('#966c48', { rim: 0.4 }), 0, 5.0, 0, { ink: 0.02 });
  addMesh(wt, new THREE.ConeGeometry(1.55, 0.9, 18), toon('#4e4038', { rim: 0.3 }), 0, 6.45, 0, { ink: 0.018 });
  g.add(wt);

  const cactMat = toon('#4f8242', { rim: 0.35 });
  for (let i = 0; i < 20; i++) {
    const cx = (R() - 0.5) * 60, cz = -14 - R() * 34;
    const cg = new THREE.Group(); cg.position.set(cx, 0, cz);
    const ch = 1.6 + R() * 1.4;
    addMesh(cg, new THREE.CylinderGeometry(0.18, 0.22, ch, 8), cactMat, 0, ch / 2, 0, { ink: 0.014 });
    addMesh(cg, new THREE.CylinderGeometry(0.11, 0.12, 0.65, 7), cactMat, 0.35, ch * 0.62, 0, { rz: -Math.PI / 2, ink: 0.01 });
    addMesh(cg, new THREE.CylinderGeometry(0.11, 0.12, 0.75, 7), cactMat, 0.62, ch * 0.62 + 0.32, 0, { ink: 0.01 });
    g.add(cg);
  }

  // Rolling vintage steam/frontier train
  const train = new THREE.Group();
  train.position.set(-45, 0.26, railZ);
  const locoRed = toon('#c9342a', { rim: 0.45 }), darkIron = toon('#24262e', { rim: 0.5 }), brass = toon('#e8b83a', { rim: 0.6 });
  addMesh(train, new RoundedBoxGeometry(6.8, 2.0, 2.5, 2, 0.16), darkIron, 0, 1.5, 0, { ink: 0.018 });
  addMesh(train, new RoundedBoxGeometry(2.6, 2.9, 2.6, 2, 0.12), locoRed, -2.5, 2.2, 0, { ink: 0.018 });
  addMesh(train, new THREE.CylinderGeometry(0.32, 0.24, 1.3, 12), darkIron, 2.3, 3.0, 0, { ink: 0.014 });
  const lampM = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 2.0, 1.0) });
  glowMats.push(lampM);
  addMesh(train, new THREE.CylinderGeometry(0.28, 0.28, 0.14, 14), lampM, 3.44, 2.1, 0, { rz: Math.PI / 2 });
  const wheels = [];
  for (const wx of [-2.4, -0.6, 1.1, 2.5]) {
    for (const wz of [-1.2, 1.2]) {
      const w = addMesh(train, new THREE.CylinderGeometry(0.5, 0.5, 0.18, 16), brass, wx, 0.5, wz, { rx: Math.PI / 2, ink: 0.01 });
      wheels.push(w);
    }
  }
  for (let c = 0; c < 3; c++) {
    const cx = -8.6 - c * 7.6;
    addMesh(train, new RoundedBoxGeometry(6.8, 2.45, 2.45, 2, 0.12), locoRed, cx, 1.95, 0, { ink: 0.018 });
    addMesh(train, new RoundedBoxGeometry(7.0, 0.25, 2.6, 2, 0.06), darkIron, cx, 3.25, 0, { ink: 0.01 });
    for (let wi = -2; wi <= 2; wi++) {
      addMesh(train, new THREE.BoxGeometry(0.85, 0.72, 2.5), new THREE.MeshBasicMaterial({ color: '#ffefbf' }), cx + wi * 1.25, 2.15, 0, { cast: false });
    }
  }
  const puffs = [];
  const pMat = new THREE.MeshBasicMaterial({ color: '#f2ece1', transparent: true, opacity: 0.72 });
  for (let k = 0; k < 18; k++) {
    const p = new THREE.Mesh(new THREE.IcosahedronGeometry(0.65, 1), pMat.clone());
    p.visible = false; g.add(p); puffs.push(p);
  }
  g.add(train);

  const birds = addBirds(g, R, 6, 18, 34);
  const dust = addAmbientDust(g, R, '#ffdca8', 180, 26, 6);

  return {
    group: g, glowMats, train,
    update(t, opts = {}) {
      const tx = opts.trainX != null ? opts.trainX : (((t * 7.5) % 120) - 60);
      train.visible = opts.showTrain !== false;
      train.position.x = tx;
      wheels.forEach(w => { w.rotation.y = -tx * 2.0; });
      puffs.forEach((p, i) => {
        const ph = ((t * 1.1 + i / 18) % 1);
        p.visible = train.visible;
        p.position.set(tx + 2.3 - ph * 9.5, 3.85 + ph * 4.2, railZ + Math.sin(t * 2 + i) * 0.35);
        p.scale.setScalar(0.45 + ph * 1.85);
        p.material.opacity = 0.65 * (1 - ph);
      });
      birds.forEach((b) => {
        const u = b.userData; const a = u.a0 + t * u.spd;
        b.position.set(Math.sin(a) * u.rr, u.yb + Math.sin(t + u.a0) * 1.2, -16 + Math.cos(a) * u.rr * 0.6);
        b.rotation.y = -a;
        b.children.forEach(w => { w.rotation.z = w.userData.sx * Math.sin(t * 8 + u.a0) * 0.5; });
      });
      dust.rotation.y = t * 0.03;
    },
  };
}

// ---------- WORLD 3: harbor_dock ----------
function buildHarborDock(toon) {
  const g = new THREE.Group();
  const R = makeRand(303);
  const glowMats = [];

  // Ocean plane
  const sea = addMesh(g, new THREE.PlaneGeometry(360, 360, 24, 24), toon('#287db5', { rim: 0.1, kick: 0.2 }), 0, -0.55, -30, { rx: -Math.PI / 2, cast: false });
  const surf = addMesh(g, new THREE.PlaneGeometry(30, 6), new THREE.MeshBasicMaterial({ color: '#ebf6ff', transparent: true, opacity: 0.55 }), 0, -0.5, -14, { rx: -Math.PI / 2, cast: false });

  // Wooden plank pier
  const plankTex = makeCanvasTex(256, 256, (c) => {
    c.fillStyle = '#8b623f'; c.fillRect(0, 0, 256, 256);
    for (let y = 0; y < 256; y += 32) {
      c.fillStyle = ['#9c7049', '#825836', '#a87a52', '#7a5230'][Math.floor(R() * 4)];
      c.fillRect(0, y + 2, 256, 28);
    }
  }, 4, 6);
  addMesh(g, new RoundedBoxGeometry(15, 0.36, 22, 2, 0.06), toon('#ffffff', { rim: 0.25, map: plankTex }), 0, -0.18, 1.0, { ink: 0.014, cast: false });
  for (const px of [-6.9, 6.9]) {
    for (const pz of [8, 3, -2, -7.5]) {
      addMesh(g, new THREE.CylinderGeometry(0.26, 0.28, 2.2, 10), toon('#593b24', { rim: 0.25 }), px, 0.35, pz, { ink: 0.012 });
    }
  }
  // Stacked shipping crates on pier side
  for (const [cx, cz, s, col] of [[-5.0, -7.2, 1.15, '#c97e38'], [-4.2, -8.3, 0.9, '#3d749c'], [4.9, -7.6, 1.1, '#a8453a']]) {
    addMesh(g, new RoundedBoxGeometry(s, s * 0.9, s, 2, 0.05), toon(col, { rim: 0.3 }), cx, s * 0.45, cz, { ink: 0.012 });
  }

  // Red & white lighthouse + rotating light beam
  const lh = new THREE.Group(); lh.position.set(13, -0.5, -24);
  addMesh(lh, new THREE.CylinderGeometry(4.2, 5.2, 1.8, 12), toon('#78736c', { rim: 0.2 }), 0, 0.5, 0, { ink: 0.02 });
  for (let i = 0; i < 5; i++) {
    const col = i % 2 ? '#c9382e' : '#f7f4ed';
    addMesh(lh, new THREE.CylinderGeometry(2.1 - i * 0.16, 2.26 - i * 0.16, 2.2, 18), toon(col, { rim: 0.35 }), 0, 2.4 + i * 2.15, 0, { ink: 0.018 });
  }
  const lanternMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 2.2, 1.3) });
  glowMats.push(lanternMat);
  addMesh(lh, new THREE.CylinderGeometry(1.15, 1.15, 1.5, 14), lanternMat, 0, 12.9, 0, { cast: false });
  addMesh(lh, new THREE.ConeGeometry(1.65, 1.5, 16), toon('#282b33', { rim: 0.4 }), 0, 14.3, 0, { ink: 0.014 });
  const beamGroup = new THREE.Group(); beamGroup.position.set(0, 12.9, 0);
  const beamMat = new THREE.MeshBasicMaterial({ color: '#fff3a8', transparent: true, opacity: 0.0, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
  beamMat.userData = { beamFade: true };
  glowMats.push(beamMat);
  const beam = new THREE.Mesh(new THREE.ConeGeometry(4.5, 32, 16, 1, true), beamMat);
  beam.rotation.z = Math.PI / 2; beam.position.x = -16; beamGroup.add(beam);
  lh.add(beamGroup);
  g.add(lh);

  // Fishing boat gently bobbing beside pier
  const boat = new THREE.Group(); boat.position.set(-7.5, -0.1, -13.5); boat.rotation.y = 0.28;
  addMesh(boat, new RoundedBoxGeometry(2.4, 0.9, 5.4, 3, 0.22), toon('#d9503b', { rim: 0.4 }), 0, 0.2, 0, { ink: 0.016 });
  addMesh(boat, new RoundedBoxGeometry(1.6, 1.4, 1.7, 2, 0.1), toon('#f4f1ea', { rim: 0.35 }), 0, 1.25, -0.6, { ink: 0.012 });
  addMesh(boat, new THREE.CylinderGeometry(0.08, 0.1, 3.8, 8), toon('#6e482b', { rim: 0.2 }), 0, 2.3, 0.8, { ink: 0.008 });
  g.add(boat);

  const birds = addBirds(g, R, 9, 13, 24);
  const dust = addAmbientDust(g, R, '#e0f4ff', 120, 24, 5);
  return {
    group: g, glowMats,
    update(t) {
      boat.position.y = -0.12 + Math.sin(t * 1.9) * 0.14;
      boat.rotation.z = Math.sin(t * 1.3) * 0.05;
      beamGroup.rotation.y = t * 0.75;
      surf.position.z = -14 + Math.sin(t * 1.5) * 0.8;
      birds.forEach((b) => {
        const u = b.userData; const a = u.a0 + t * u.spd;
        b.position.set(Math.sin(a) * u.rr, u.yb + Math.sin(t * 1.6 + u.a0) * 1.1, -14 + Math.cos(a) * u.rr * 0.6);
        b.rotation.y = -a;
        b.children.forEach(w => { w.rotation.z = w.userData.sx * Math.sin(t * 9 + u.a0) * 0.6; });
      });
      dust.rotation.y = t * 0.05;
    },
  };
}

// ---------- WORLD 4: forest_camp ----------
function buildForestCamp(toon) {
  const g = new THREE.Group();
  const R = makeRand(404);
  const glowMats = [];

  addMesh(g, new THREE.PlaneGeometry(240, 240), toon('#4b853c', { rim: 0.05 }), 0, 0, -10, { rx: -Math.PI / 2, cast: false });
  addMesh(g, new THREE.CircleGeometry(6.8, 28), toon('#b89566', { rim: 0 }), 0, 0.012, -1.2, { rx: -Math.PI / 2, cast: false });

  // Dense ring of alpine pine trees leaving central stage wide open
  const trees = [];
  for (let i = 0; i < 42; i++) {
    const a = (i / 42) * Math.PI * 2 + R() * 0.14;
    const dist = 10.5 + R() * 24;
    const tx = Math.sin(a) * dist, tz = -2 + Math.cos(a) * dist;
    if (tz > 7 && Math.abs(tx) < 7) continue; // leave camera sightline open
    const tCol = ['#2c6b42', '#357848', '#23593a', '#42854d'][i % 4];
    trees.push(makePineTree(g, toon, tx, tz, 5.2 + R() * 3.8, tCol));
  }

  // A-frame canvas tent + log bench + glowing campfire
  const tent = new THREE.Group(); tent.position.set(-4.6, 0, -6.2); tent.rotation.y = 0.55;
  addMesh(tent, new THREE.ConeGeometry(2.3, 2.5, 4), toon('#e38b3e', { rim: 0.35 }), 0, 1.25, 0, { ry: Math.PI / 4, ink: 0.018 });
  addMesh(tent, new THREE.BoxGeometry(0.9, 1.25, 0.12), toon('#2b1e16', { rim: 0 }), 0, 0.62, 1.35, { cast: false });
  g.add(tent);

  // Campfire
  const fire = new THREE.Group(); fire.position.set(0, 0, -5.2);
  for (let k = 0; k < 7; k++) {
    const a = (k / 7) * Math.PI * 2;
    addMesh(fire, new THREE.DodecahedronGeometry(0.18), toon('#7a7570', { rim: 0.25 }), Math.cos(a) * 0.45, 0.12, Math.sin(a) * 0.45, { ink: 0.008 });
  }
  const flames = [];
  for (let k = 0; k < 4; k++) {
    const fm = new THREE.MeshBasicMaterial({ color: new THREE.Color(k % 2 ? 2.4 : 2.0, k % 2 ? 1.15 : 0.6, 0.18) });
    glowMats.push(fm);
    const fl = addMesh(fire, new THREE.ConeGeometry(0.16, 0.65 + k * 0.08, 7), fm, (k - 1.5) * 0.08, 0.36, 0, { cast: false });
    flames.push(fl);
  }
  const fireLight = new THREE.PointLight('#ff9b42', 4.5, 14, 1.6);
  fireLight.position.set(0, 1.2, 0); fire.add(fireLight);
  g.add(fire);

  // Log benches flanking fire
  addMesh(g, new THREE.CylinderGeometry(0.24, 0.24, 2.2, 9), toon('#6e492e', { rim: 0.25 }), 2.8, 0.24, -6.1, { rz: Math.PI / 2, ry: 0.4, ink: 0.01 });

  const smokeMat = new THREE.MeshBasicMaterial({ color: '#ece7df', transparent: true, opacity: 0.45 });
  const smokes = [];
  for (let i = 0; i < 8; i++) {
    const s = new THREE.Mesh(new THREE.IcosahedronGeometry(0.25, 1), smokeMat.clone());
    g.add(s); smokes.push(s);
  }
  const fireflies = addAmbientDust(g, R, '#ffe866', 140, 22, 5.5);

  return {
    group: g, glowMats,
    update(t) {
      flames.forEach((f, i) => { f.scale.y = 0.8 + Math.sin(t * 14 + i * 1.9) * 0.25; f.rotation.z = Math.sin(t * 9 + i) * 0.15; });
      fireLight.intensity = 4.2 + Math.sin(t * 11) * 0.8;
      smokes.forEach((s, i) => {
        const ph = ((t * 0.45 + i / 8) % 1);
        s.position.set(Math.sin(t + i) * 0.28, 0.8 + ph * 4.5, -5.2);
        s.scale.setScalar(0.6 + ph * 2.2);
        s.material.opacity = 0.42 * (1 - ph);
      });
      trees.forEach((tr, i) => { tr.rotation.z = Math.sin(t * 1.1 + i * 0.7) * 0.016; });
      fireflies.rotation.y = t * 0.06;
    },
  };
}

// ---------- WORLD 5: city_rooftop ----------
function buildCityRooftop(toon) {
  const g = new THREE.Group();
  const R = makeRand(505);
  const glowMats = [];

  // Concrete rooftop slab + brick parapet
  const roofTex = makeCanvasTex(256, 256, (c) => {
    c.fillStyle = '#70747d'; c.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 64; i++) {
      c.fillStyle = i % 2 ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.05)';
      c.fillRect((i % 8) * 32, Math.floor(i / 8) * 32, 32, 32);
    }
  }, 6, 6);
  addMesh(g, new THREE.BoxGeometry(16, 28, 16), toon('#ffffff', { rim: 0.2, map: roofTex }), 0, -14, -1.5, { ink: 0.02, cast: false });
  addMesh(g, new THREE.BoxGeometry(16.6, 0.9, 0.55), toon('#964b3b', { rim: 0.3 }), 0, 0.45, -9.2, { ink: 0.014 });
  for (const sx of [-8.0, 8.0]) {
    addMesh(g, new THREE.BoxGeometry(0.55, 0.9, 16.4), toon('#964b3b', { rim: 0.3 }), sx, 0.45, -1.5, { ink: 0.014 });
  }

  // Rooftop props (AC units + wooden water tower + string lights)
  addMesh(g, new RoundedBoxGeometry(1.9, 1.3, 1.5, 2, 0.08), toon('#9da4b0', { rim: 0.35 }), -5.4, 0.65, -6.2, { ink: 0.012 });
  const neonMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.4, 0.45, 0.85) });
  glowMats.push(neonMat);
  const bulbMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.8, 1.4, 0.8) });
  glowMats.push(bulbMat);
  for (let i = -5; i <= 5; i++) {
    addMesh(g, new THREE.SphereGeometry(0.11, 8, 6), bulbMat, i * 1.4, 3.6 + Math.abs(i) * 0.07, -8.8, { cast: false });
  }

  // Stylized skyscrapers encircling the skyline with glowing window grids
  const winTex = makeCanvasTex(128, 256, (c) => {
    c.fillStyle = '#242c40'; c.fillRect(0, 0, 128, 256);
    for (let y = 12; y < 248; y += 22) {
      for (let x = 10; x < 120; x += 22) {
        if (R() > 0.32) { c.fillStyle = R() > 0.3 ? '#ffd885' : '#9ed4ff'; c.fillRect(x, y, 13, 14); }
      }
    }
  });
  const bMat = new THREE.MeshBasicMaterial({ map: winTex });
  glowMats.push(bMat);
  for (let i = 0; i < 26; i++) {
    const a = (i / 26) * Math.PI * 2;
    if (a > -0.4 && a < 0.4) continue;
    const dist = 28 + R() * 34;
    const h = 24 + R() * 44;
    const w = 6 + R() * 6;
    const bx = Math.sin(a) * dist, bz = -10 + Math.cos(a) * dist;
    if (bz > 12) continue;
    addMesh(g, new THREE.BoxGeometry(w, h, w), toon(['#323b4f', '#3d485e', '#465169'][i % 3], { rim: 0.25 }), bx, h / 2 - 22, bz, { ink: 0.03, cast: false });
    addMesh(g, new THREE.PlaneGeometry(w * 0.92, h * 0.9), bMat, bx, h / 2 - 22, bz + w / 2 + 0.05, { cast: false });
  }

  // Glowing traffic streams below
  const traffics = [];
  for (let i = 0; i < 12; i++) {
    const tm = new THREE.MeshBasicMaterial({ color: i % 2 ? '#ff5555' : '#fff0a0' });
    const car = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.22, 1.4), tm);
    car.position.set((i - 6) * 4.5, -14, -18 - (i % 3) * 4);
    g.add(car); traffics.push(car);
  }
  const dust = addAmbientDust(g, R, '#c7e3ff', 130, 24, 7);
  return {
    group: g, glowMats,
    update(t) {
      traffics.forEach((c, i) => {
        const dir = i % 2 ? 1 : -1;
        c.position.x = ((t * 9 * dir + i * 7) % 64) - 32;
      });
      dust.rotation.y = t * 0.04;
    },
  };
}

// ---------- WORLD 6: workshop_lab ----------
function buildWorkshopLab(toon) {
  const g = new THREE.Group();
  const R = makeRand(606);
  const glowMats = [];

  const floorTex = makeCanvasTex(256, 256, (c) => {
    for (let i = 0; i < 8; i++) {
      c.fillStyle = ['#b3804e', '#9c6d41', '#bc8a58', '#a37345'][i % 4];
      c.fillRect(0, i * 32, 256, 32);
      c.fillStyle = 'rgba(50,30,15,0.22)'; c.fillRect(0, i * 32, 256, 2);
    }
  }, 6, 6);
  addMesh(g, new THREE.PlaneGeometry(32, 26), toon('#ffffff', { rim: 0, map: floorTex }), 0, 0, -3, { rx: -Math.PI / 2, cast: false });
  // Walls
  addMesh(g, new THREE.BoxGeometry(26, 9, 0.4), toon('#46736d', { rim: 0.15 }), 0, 4.5, -11, { cast: false });
  for (const sx of [-13, 13]) {
    addMesh(g, new THREE.BoxGeometry(0.4, 9, 24), toon('#a6825b', { rim: 0.1 }), sx, 4.5, -1, { cast: false });
  }
  addMesh(g, new THREE.BoxGeometry(26, 0.3, 24), toon('#ece5d8', { rim: 0 }), 0, 9, -1, { cast: false });

  // Tall glowing windows + volumetric light shafts
  const winMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.0, 0.94, 0.8) });
  glowMats.push(winMat);
  const shaftMat = new THREE.MeshBasicMaterial({ color: '#ffe5b0', transparent: true, opacity: 0.14, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
  for (const wx of [-5.2, 5.2]) {
    addMesh(g, new THREE.BoxGeometry(2.8, 4.0, 0.08), winMat, wx, 4.4, -10.75, { cast: false });
    addMesh(g, new THREE.BoxGeometry(3.1, 0.22, 0.18), toon('#f2ece1', { rim: 0.2 }), wx, 6.4, -10.7, { cast: false });
    const sh = new THREE.Mesh(new THREE.PlaneGeometry(3.0, 8.5), shaftMat);
    sh.position.set(wx + 0.8, 3.0, -7.2); sh.rotation.set(-0.55, 0.15, -0.2); g.add(sh);
  }

  // Hanging pendant lamps
  const bulbM = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.0, 1.65, 1.0) });
  glowMats.push(bulbM);
  for (const lx of [-3.6, 0, 3.6]) {
    addMesh(g, new THREE.CylinderGeometry(0.03, 0.03, 2.2, 6), toon('#262220', { rim: 0 }), lx, 7.8, -4.5, { cast: false });
    addMesh(g, new THREE.ConeGeometry(0.55, 0.4, 14), toon('#2f353b', { rim: 0.4 }), lx, 6.6, -4.5, { ink: 0.008 });
    addMesh(g, new THREE.SphereGeometry(0.16, 10, 8), bulbM, lx, 6.38, -4.5, { cast: false });
  }

  // Centerpiece workbench + floating rotating energy orb / gears
  const bench = new THREE.Group(); bench.position.set(0, 0, -7.8);
  addMesh(bench, new RoundedBoxGeometry(5.8, 0.22, 1.7, 2, 0.04), toon('#8f5d38', { rim: 0.35 }), 0, 1.05, 0, { ink: 0.012 });
  for (const bx of [-2.5, 2.5]) {
    addMesh(bench, new THREE.BoxGeometry(0.24, 1.05, 1.4), toon('#3c3026', { rim: 0.2 }), bx, 0.52, 0, { ink: 0.008 });
  }
  const orbMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 1.8, 2.5) });
  glowMats.push(orbMat);
  const orb = addMesh(bench, new THREE.IcosahedronGeometry(0.45, 2), orbMat, 0, 2.0, 0, { cast: false });
  const ring = addMesh(bench, new THREE.TorusGeometry(0.75, 0.05, 8, 28), toon('#f0be38', { rim: 0.5 }), 0, 2.0, 0, { ink: 0.006 });
  g.add(bench);

  // Side bookshelves
  for (const bx of [-8.8, 8.8]) {
    addMesh(g, new RoundedBoxGeometry(2.8, 4.6, 0.9, 2, 0.05), toon('#6b472d', { rim: 0.25 }), bx, 2.3, -10.3, { ink: 0.016 });
    for (let r = 0; r < 4; r++) {
      for (let b = 0; b < 5; b++) {
        addMesh(g, new THREE.BoxGeometry(0.35, 0.65, 0.5), toon(['#c94038', '#3870a8', '#e0b03c', '#3c8a58', '#8052a8'][(r + b) % 5], { rim: 0.2 }), bx - 0.9 + b * 0.45, 0.8 + r * 1.05, -10.1, { cast: false });
      }
    }
  }
  const dust = addAmbientDust(g, R, '#ffe8b8', 160, 18, 6);
  return {
    group: g, glowMats,
    update(t) {
      orb.position.y = 2.0 + Math.sin(t * 2.2) * 0.14;
      orb.rotation.y = t * 0.9;
      ring.rotation.x = t * 1.1; ring.rotation.z = t * 0.65;
      dust.rotation.y = t * 0.03;
    },
  };
}

export const WORLD_BUILDERS = {
  town_street: buildTownStreet,
  desert_rail: buildDesertRail,
  harbor_dock: buildHarborDock,
  forest_camp: buildForestCamp,
  city_rooftop: buildCityRooftop,
  workshop_lab: buildWorkshopLab,
};

// ---------- Spawnable Story Props ----------
export function buildStoryProp(kind, toon, color = '#d98a38') {
  const g = new THREE.Group();
  const c = toon(color, { rim: 0.45 });
  g.userData.tintMats = [c];
  if (kind === 'crate') {
    addMesh(g, new RoundedBoxGeometry(0.84, 0.74, 0.84, 2, 0.05), c, 0, 0.37, 0, { ink: 0.013 });
  } else if (kind === 'barrel') {
    addMesh(g, new THREE.CylinderGeometry(0.45, 0.45, 1.15, 14), c, 0, 0.58, 0, { ink: 0.014 });
    for (const ry of [0.22, 0.94]) addMesh(g, new THREE.TorusGeometry(0.46, 0.04, 6, 18), toon('#2e2b2a', { rim: 0.3 }), 0, ry, 0, { rx: Math.PI / 2 });
  } else if (kind === 'coin_stack') {
    const gm = toon('#facc15', { rim: 0.85 });
    const stacks = [[-0.24, -0.06, 5], [0.2, -0.14, 3], [0.06, 0.2, 4]];
    for (const [sx, sz, n] of stacks) {
      for (let i = 0; i < n; i++) {
        addMesh(g, new THREE.CylinderGeometry(0.18, 0.18, 0.065, 18), gm, sx, 0.035 + i * 0.068, sz, { ink: 0.008 });
      }
    }
  } else if (kind === 'gold_pile') {
    const gm = toon('#facc15', { rim: 0.8 });
    for (let i = 0; i < 6; i++) addMesh(g, new RoundedBoxGeometry(0.55, 0.22, 0.28, 2, 0.03), gm, (i % 3 - 1) * 0.32, 0.12 + Math.floor(i / 3) * 0.22, (i % 2 - 0.5) * 0.25, { ink: 0.01 });
  } else if (kind === 'sack') {
    addMesh(g, new THREE.SphereGeometry(0.48, 14, 10), c, 0, 0.42, 0, { sx: 1, sy: 0.85, sz: 0.95, ink: 0.014 });
    addMesh(g, new THREE.ConeGeometry(0.24, 0.38, 10), c, 0, 0.88, 0, { rx: Math.PI, ink: 0.01 });
  } else if (kind === 'trophy') {
    const gm = toon('#facc15', { rim: 0.85 });
    addMesh(g, new THREE.BoxGeometry(0.55, 0.25, 0.55), toon('#2a1d14', { rim: 0.2 }), 0, 0.12, 0, { ink: 0.01 });
    addMesh(g, new THREE.CylinderGeometry(0.1, 0.18, 0.38, 10), gm, 0, 0.42, 0, { ink: 0.01 });
    addMesh(g, new THREE.CylinderGeometry(0.42, 0.2, 0.58, 14), gm, 0, 0.88, 0, { ink: 0.014 });
  } else if (kind === 'bomb_timer') {
    addMesh(g, new THREE.SphereGeometry(0.46, 16, 12), toon('#22242a', { rim: 0.6 }), 0, 0.46, 0, { ink: 0.016 });
    addMesh(g, new THREE.CylinderGeometry(0.08, 0.08, 0.28, 8), toon('#c9382e', { rim: 0.4 }), 0, 0.95, 0, { ink: 0.008 });
    addMesh(g, new THREE.SphereGeometry(0.12, 8, 6), new THREE.MeshBasicMaterial({ color: '#ffdd44' }), 0, 1.15, 0, { cast: false });
  } else if (kind === 'chest') {
    addMesh(g, new RoundedBoxGeometry(1.15, 0.72, 0.75, 2, 0.06), toon('#7c4a26', { rim: 0.35 }), 0, 0.36, 0, { ink: 0.014 });
    addMesh(g, new THREE.BoxGeometry(1.2, 0.14, 0.8), toon('#f0be38', { rim: 0.6 }), 0, 0.65, 0, { ink: 0.008 });
  } else if (kind === 'flask') {
    addMesh(g, new THREE.SphereGeometry(0.42, 16, 12), new THREE.MeshBasicMaterial({ color: color }), 0, 0.42, 0, { ink: 0.014 });
    addMesh(g, new THREE.CylinderGeometry(0.12, 0.16, 0.52, 10), toon('#e2f2ff', { rim: 0.5 }), 0, 0.95, 0, { ink: 0.01 });
  } else if (kind === 'anvil') {
    addMesh(g, new THREE.BoxGeometry(0.85, 0.4, 0.48), toon('#2c3038', { rim: 0.5 }), 0, 0.2, 0, { ink: 0.014 });
    addMesh(g, new THREE.BoxGeometry(1.25, 0.35, 0.42), toon('#3a3f4a', { rim: 0.5 }), 0.1, 0.56, 0, { ink: 0.014 });
  } else if (kind === 'rock_boulder') {
    addMesh(g, new THREE.DodecahedronGeometry(0.68, 0), toon('#847f78', { rim: 0.3 }), 0, 0.58, 0, { ink: 0.016 });
  } else if (kind === 'signpost') {
    addMesh(g, new THREE.CylinderGeometry(0.08, 0.1, 2.2, 8), toon('#6e482b', { rim: 0.25 }), 0, 1.1, 0, { ink: 0.01 });
    addMesh(g, new THREE.BoxGeometry(1.6, 0.72, 0.1), toon('#f4ecd8', { rim: 0.3 }), 0, 1.85, 0, { ink: 0.012 });
  } else if (kind === 'pedestal') {
    addMesh(g, new THREE.BoxGeometry(0.95, 1.15, 0.95), toon('#e8e2d8', { rim: 0.3 }), 0, 0.58, 0, { ink: 0.014 });
    addMesh(g, new THREE.SphereGeometry(0.32, 16, 12), new THREE.MeshBasicMaterial({ color: color }), 0, 1.55, 0, { cast: false });
  } else if (kind === 'briefcase') {
    addMesh(g, new RoundedBoxGeometry(0.85, 0.62, 0.26, 2, 0.04), toon('#4f311c', { rim: 0.35 }), 0, 0.34, 0, { ink: 0.012 });
  } else if (kind === 'book') {
    addMesh(g, new RoundedBoxGeometry(0.65, 0.18, 0.85, 2, 0.03), c, 0, 0.12, 0, { ink: 0.012 });
  } else {
    // lantern / orb default
    addMesh(g, new THREE.CylinderGeometry(0.26, 0.26, 0.58, 10), new THREE.MeshBasicMaterial({ color: '#ffdf78' }), 0, 0.35, 0, { ink: 0.01 });
    addMesh(g, new THREE.ConeGeometry(0.36, 0.25, 10), toon('#26282e', { rim: 0.3 }), 0, 0.72, 0);
  }
  return g;
}
