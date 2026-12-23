// story_worlds.js — 6 rich PBR stylized 3D worlds + 29 grounded hero props + contact AO, feathered puddles,
// high-res cutaway diagram boards, cel-shaded multi-layer clouds, and soft volumetric light beams.
// Every world keeps a flat central stage zone (x in [-5, 5], z in [-6, 6], y = 0) clear for smooth locomotion.
// Worlds & props use textured PBR materials (NO inverted-hull ink) so inked characters pop cleanly in front.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));

export const MOODS = {
  day: {
    skyTop: '#1f6fd6', skyMid: '#72bcff', skyHor: '#e4f2ff', fog: '#cde3f8', fogNear: 85, fogFar: 460,
    sun: '#fff2d8', si: 3.15, sunDir: V(-0.52, 0.72, 0.45), hemi: 1.15, hemiTop: '#d7ebff', hemiBot: '#8b9972',
    exp: 0.96, sat: 1.14, con: 1.07, warm: 0.05, teal: 0.03, vig: 0.86, glow: 0.15,
  },
  bright: {
    skyTop: '#2c82e8', skyMid: '#86ccff', skyHor: '#f2f8ff', fog: '#dceefb', fogNear: 105, fogFar: 520,
    sun: '#fff8ea', si: 3.35, sunDir: V(-0.42, 0.82, 0.42), hemi: 1.28, hemiTop: '#ebf5ff', hemiBot: '#b5a689',
    exp: 1.00, sat: 1.12, con: 1.06, warm: 0.04, teal: 0.0, vig: 0.88, glow: 0.06,
  },
  golden: {
    skyTop: '#3d4d8f', skyMid: '#d97b54', skyHor: '#ffd79f', fog: '#ebb58d', fogNear: 72, fogFar: 380,
    sun: '#ffba73', si: 3.25, sunDir: V(-0.78, 0.34, 0.52), hemi: 1.02, hemiTop: '#ffd1a8', hemiBot: '#735762',
    exp: 0.92, sat: 1.22, con: 1.12, warm: 0.14, teal: 0.12, vig: 0.80, glow: 0.85,
  },
  sunset: {
    skyTop: '#28265c', skyMid: '#9c466d', skyHor: '#ff9b66', fog: '#cc7c6e', fogNear: 68, fogFar: 350,
    sun: '#ff8e59', si: 2.85, sunDir: V(-0.80, 0.22, 0.55), hemi: 0.92, hemiTop: '#c296b4', hemiBot: '#5e4860',
    exp: 0.88, sat: 1.18, con: 1.14, warm: 0.15, teal: 0.22, vig: 0.78, glow: 1.35,
  },
  night: {
    skyTop: '#0c1636', skyMid: '#1a2d61', skyHor: '#324d86', fog: '#1e305e', fogNear: 52, fogFar: 300,
    sun: '#9cc2ff', si: 1.75, sunDir: V(0.55, 0.65, 0.52), hemi: 0.88, hemiTop: '#6d8fd1', hemiBot: '#2c3959',
    exp: 0.86, sat: 1.14, con: 1.14, warm: 0.0, teal: 0.30, vig: 0.78, glow: 2.2,
  },
  storm: {
    skyTop: '#232e3f', skyMid: '#405368', skyHor: '#718499', fog: '#58697c', fogNear: 44, fogFar: 250,
    sun: '#c9dbee', si: 1.85, sunDir: V(-0.42, 0.80, 0.38), hemi: 0.86, hemiTop: '#8aa0b8', hemiBot: '#394545',
    exp: 0.82, sat: 0.96, con: 1.16, warm: -0.02, teal: 0.22, vig: 0.76, glow: 1.5,
  },
};

const makeRand = (seed = 17) => {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
};
const pick = (R, arr) => arr[Math.floor(R() * arr.length) % arr.length];
const _jCol = new THREE.Color(), _hsl = { h: 0, s: 0, l: 0 };
const jitHex = (R, hex, dv = 0.09, dh = 5, ds = 0.12) => {
  _jCol.set(hex).getHSL(_hsl);
  const k = a => 1 + (R() * 2 - 1) * a;
  _jCol.setHSL((_hsl.h + ((R() * 2 - 1) * dh) / 360 + 1) % 1, clamp(_hsl.s * k(ds), 0, 1), clamp(_hsl.l * k(dv), 0.04, 0.97));
  return '#' + _jCol.getHexString();
};

const makeCanvasTex = (w, h, draw, repX = 1, repY = 1, isColor = true) => {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.wrapS = t.wrapT = (repX > 1 || repY > 1) ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  if (repX > 1 || repY > 1) t.repeat.set(repX, repY);
  t.anisotropy = 4;
  return t;
};

// Cached PBR material factory — NO inverted-hull ink on world/prop geometry!
function pbr(color, o = {}) {
  return new THREE.MeshStandardMaterial({
    color,
    map: o.map || null,
    bumpMap: o.bumpMap || null,
    bumpScale: o.bumpScale ?? 0.04,
    roughness: o.rough ?? 0.78,
    metalness: o.metal ?? 0.04,
    side: o.side || THREE.FrontSide,
    transparent: !!o.transparent,
    opacity: o.opacity ?? 1.0,
    depthWrite: o.depthWrite ?? !o.transparent,
    emissive: o.emissive ? new THREE.Color(o.emissive) : new THREE.Color(0x000000),
    emissiveIntensity: o.emissiveI ?? (o.emissive ? 1.0 : 0.0),
    vertexColors: !!o.vertexColors,
  });
}

// Ignore o.ink so worlds & props stay clean 3D PBR while inked characters pop forward.
const addMesh = (parent, geo, mat, x = 0, y = 0, z = 0, o = {}) => {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  if (o.rx) m.rotation.x = o.rx;
  if (o.ry) m.rotation.y = o.ry;
  if (o.rz) m.rotation.z = o.rz;
  if (o.sx != null) m.scale.set(o.sx, o.sy ?? o.sx, o.sz ?? o.sx);
  m.castShadow = o.cast ?? true;
  m.receiveShadow = o.recv ?? true;
  parent.add(m);
  return m;
};

function groundChildren(g) {
  g.updateMatrixWorld(true);
  const bb = new THREE.Box3().setFromObject(g);
  if (isFinite(bb.min.y) && Math.abs(bb.min.y) > 1e-4) {
    for (const ch of g.children) ch.position.y -= bb.min.y;
  }
  return g;
}

// ---------- Cached 512x512 hand-painted procedural PBR texture pairs ----------
const _TEX = {};
function getTexPair(name, repX = 1, repY = 1) {
  const key = `${name}_${repX}_${repY}`;
  if (_TEX[key]) return _TEX[key];
  const R = makeRand(name.split('').reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 91));
  let drawCol, drawBump;

  if (name === 'wood_planks') {
    const rows = 12, rh = 512 / rows;
    const baseCols = ['#ab7646', '#9b683d', '#b7814f', '#926036', '#a47142'];
    const cuts = Array.from({ length: rows }, () => 70 + R() * 370);
    const cols = Array.from({ length: rows }, () => jitHex(R, pick(R, baseCols), 0.12, 4, 0.1));
    drawCol = (g) => {
      g.fillStyle = '#472c18'; g.fillRect(0, 0, 512, 512);
      for (let i = 0; i < rows; i++) {
        const y0 = i * rh;
        g.fillStyle = cols[i]; g.fillRect(0, y0 + 2, 512, rh - 4);
        // Subtle bevel highlight top edge + darkening bottom edge
        g.fillStyle = 'rgba(255,232,198,0.12)'; g.fillRect(0, y0 + 2, 512, 4);
        g.fillStyle = 'rgba(40,22,10,0.16)'; g.fillRect(0, y0 + rh - 6, 512, 4);
        // Curved wood grain lines
        g.lineCap = 'round';
        for (let k = 0; k < 7; k++) {
          const gy = y0 + 6 + R() * (rh - 12);
          g.strokeStyle = k % 2 ? 'rgba(92,52,24,0.22)' : 'rgba(235,192,140,0.12)';
          g.lineWidth = 1.2 + R() * 1.4;
          g.beginPath(); g.moveTo(0, gy);
          g.bezierCurveTo(170, gy + (R() - 0.5) * 8, 340, gy + (R() - 0.5) * 8, 512, gy);
          g.stroke();
        }
        // Occasional wood knot
        if (R() > 0.55) {
          const kx = 60 + R() * 390, ky = y0 + rh * (0.3 + R() * 0.4);
          g.fillStyle = 'rgba(68,38,18,0.34)';
          g.beginPath(); g.ellipse(kx, ky, 10 + R() * 8, 4 + R() * 3, (R() - 0.5) * 0.2, 0, Math.PI * 2); g.fill();
        }
        // Dark seam + staggered cross-cut + nails
        g.fillStyle = '#362012'; g.fillRect(0, y0, 512, 3);
        const cx = cuts[i];
        g.fillRect(cx, y0, 3, rh);
        g.fillStyle = '#2d241f';
        for (const nx of [cx - 10, cx + 12, 18, 494]) {
          g.beginPath(); g.arc(nx, y0 + rh * 0.3, 2.3, 0, 7); g.fill();
          g.beginPath(); g.arc(nx, y0 + rh * 0.72, 2.3, 0, 7); g.fill();
        }
      }
    };
    drawBump = (g) => {
      g.fillStyle = '#909090'; g.fillRect(0, 0, 512, 512);
      for (let i = 0; i < rows; i++) {
        const y0 = i * rh;
        const lv = 155 + Math.floor((R() - 0.5) * 28);
        g.fillStyle = `rgb(${lv},${lv},${lv})`; g.fillRect(0, y0 + 2, 512, rh - 4);
        g.strokeStyle = 'rgba(105,105,105,0.45)'; g.lineWidth = 1.6;
        for (let k = 0; k < 5; k++) {
          const gy = y0 + 6 + R() * (rh - 12);
          g.beginPath(); g.moveTo(0, gy); g.bezierCurveTo(170, gy + 3, 340, gy - 3, 512, gy); g.stroke();
        }
        g.fillStyle = '#181818'; g.fillRect(0, y0, 512, 3); g.fillRect(cuts[i], y0, 3, rh);
      }
    };
  } else if (name === 'crate_wood') {
    drawCol = (g) => {
      g.fillStyle = '#b47b44'; g.fillRect(0, 0, 512, 512);
      for (let y = 0; y < 512; y += 64) {
        g.fillStyle = jitHex(R, '#b47b44', 0.1, 4, 0.1); g.fillRect(0, y + 3, 512, 58);
        g.strokeStyle = 'rgba(72,42,18,0.24)'; g.lineWidth = 2;
        for (let k = 0; k < 4; k++) { const gy = y + 10 + R() * 44; g.beginPath(); g.moveTo(0, gy); g.lineTo(512, gy + (R() - 0.5) * 5); g.stroke(); }
        g.fillStyle = '#4f3018'; g.fillRect(0, y, 512, 4);
      }
      // Diagonal brace + frame border
      g.strokeStyle = '#754925'; g.lineWidth = 42;
      g.strokeRect(21, 21, 470, 470);
      g.beginPath(); g.moveTo(36, 476); g.lineTo(476, 36); g.stroke();
      g.strokeStyle = '#533219'; g.lineWidth = 6;
      g.strokeRect(42, 42, 428, 428);
      // Corner nails
      g.fillStyle = '#2d2624';
      for (const [nx, ny] of [[24, 24], [488, 24], [24, 488], [488, 488], [256, 24], [256, 488]]) {
        g.beginPath(); g.arc(nx, ny, 5, 0, 7); g.fill();
      }
    };
    drawBump = (g) => {
      g.fillStyle = '#707070'; g.fillRect(0, 0, 512, 512);
      for (let y = 0; y < 512; y += 64) { g.fillStyle = '#b0b0b0'; g.fillRect(0, y + 4, 512, 56); }
      g.strokeStyle = '#eaeaea'; g.lineWidth = 42; g.strokeRect(21, 21, 470, 470);
      g.beginPath(); g.moveTo(36, 476); g.lineTo(476, 36); g.stroke();
    };
  } else if (name === 'cobble') {
    const stones = [];
    for (let y = 0; y < 12; y++) for (let x = 0; x < 12; x++) {
      const cx = ((x + 0.5 + (y % 2 ? 0.5 : 0)) / 12) * 512 + (R() - 0.5) * 9;
      const cy = ((y + 0.5) / 12) * 512 + (R() - 0.5) * 7;
      stones.push([cx % 512, cy, 17 + R() * 4, 15 + R() * 4, (R() - 0.5) * 0.4, jitHex(R, pick(R, ['#b5a58d', '#a29581', '#c1b299', '#998b78']), 0.1, 6, 0.12)]);
    }
    drawCol = (g) => {
      g.fillStyle = '#5e554a'; g.fillRect(0, 0, 512, 512);
      for (const [cx, cy, rx, ry, rot, col] of stones) {
        for (const ox of [-512, 0, 512]) {
          if (cx + ox < -30 || cx + ox > 542) continue;
          g.fillStyle = col; g.strokeStyle = 'rgba(54,46,38,0.75)'; g.lineWidth = 3;
          g.beginPath(); g.ellipse(cx + ox, cy, rx, ry, rot, 0, 7); g.fill(); g.stroke();
          g.fillStyle = 'rgba(255,248,232,0.18)';
          g.beginPath(); g.ellipse(cx + ox - 4, cy - 4, rx * 0.42, ry * 0.3, rot, 0, 7); g.fill();
        }
      }
    };
    drawBump = (g) => {
      g.fillStyle = '#252525'; g.fillRect(0, 0, 512, 512);
      for (const [cx, cy, rx, ry, rot] of stones) {
        for (const ox of [-512, 0, 512]) {
          if (cx + ox < -30 || cx + ox > 542) continue;
          g.fillStyle = '#dadada'; g.beginPath(); g.ellipse(cx + ox, cy, rx - 1, ry - 1, rot, 0, 7); g.fill();
        }
      }
    };
  } else if (name === 'sand_ripple') {
    drawCol = (g) => {
      g.fillStyle = '#e5be80'; g.fillRect(0, 0, 512, 512);
      for (let i = 0; i < 6500; i++) {
        const v = Math.floor(195 + R() * 58);
        g.fillStyle = `rgba(${v},${v - 26},${v - 70},0.35)`;
        g.fillRect(R() * 512, R() * 512, 2 + R() * 2, 2);
      }
      for (let y = 0; y < 512; y += 22) {
        g.strokeStyle = 'rgba(176,118,54,0.26)'; g.lineWidth = 6;
        g.beginPath(); for (let x = 0; x <= 512; x += 8) g.lineTo(x, y + Math.sin((x / 512) * Math.PI * 4 + y * 0.05) * 6); g.stroke();
        g.strokeStyle = 'rgba(255,238,198,0.24)'; g.lineWidth = 3;
        g.beginPath(); for (let x = 0; x <= 512; x += 8) g.lineTo(x, y - 4 + Math.sin((x / 512) * Math.PI * 4 + y * 0.05) * 6); g.stroke();
      }
      for (let i = 0; i < 120; i++) {
        g.fillStyle = pick(R, ['#c7975e', '#a97e4f', '#d9b583']);
        g.beginPath(); g.arc(R() * 512, R() * 512, 1.5 + R() * 2.5, 0, 7); g.fill();
      }
    };
    drawBump = (g) => {
      g.fillStyle = '#808080'; g.fillRect(0, 0, 512, 512);
      for (let y = 0; y < 512; y += 22) {
        g.strokeStyle = '#c8c8c8'; g.lineWidth = 7;
        g.beginPath(); for (let x = 0; x <= 512; x += 8) g.lineTo(x, y - 3 + Math.sin((x / 512) * Math.PI * 4 + y * 0.05) * 6); g.stroke();
        g.strokeStyle = '#484848'; g.lineWidth = 5;
        g.beginPath(); for (let x = 0; x <= 512; x += 8) g.lineTo(x, y + 4 + Math.sin((x / 512) * Math.PI * 4 + y * 0.05) * 6); g.stroke();
      }
    };
  } else if (name === 'rock_strata') {
    const strata = ['#b85e36', '#d17b47', '#9e4c2c', '#df9b62', '#ad5732', '#c76e3c', '#8f462b'];
    drawCol = (g) => {
      g.fillStyle = '#b85e36'; g.fillRect(0, 0, 512, 512);
      let y = 0;
      while (y < 512) {
        const h = 14 + R() * 34;
        g.fillStyle = jitHex(R, pick(R, strata), 0.1, 5, 0.1);
        g.beginPath(); g.moveTo(0, y);
        for (let x = 0; x <= 512; x += 32) g.lineTo(x, y + (R() - 0.5) * 7);
        g.lineTo(512, y + h); g.lineTo(0, y + h); g.closePath(); g.fill();
        g.fillStyle = 'rgba(42,18,8,0.22)'; g.fillRect(0, y + h - 3, 512, 3);
        y += h;
      }
      // Vertical erosion fissures
      for (let i = 0; i < 36; i++) {
        const x = R() * 512, y0 = R() * 400, len = 40 + R() * 130;
        g.strokeStyle = 'rgba(55,24,12,0.28)'; g.lineWidth = 2 + R() * 2;
        g.beginPath(); g.moveTo(x, y0); g.lineTo(x + (R() - 0.5) * 14, y0 + len); g.stroke();
      }
    };
    drawBump = (g) => {
      g.fillStyle = '#808080'; g.fillRect(0, 0, 512, 512);
      for (let y = 0; y < 512; y += 26) {
        const v = 90 + Math.floor(R() * 110);
        g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(0, y, 512, 22);
        g.fillStyle = '#2d2d2d'; g.fillRect(0, y + 22, 512, 4);
      }
    };
  } else if (name === 'water') {
    drawCol = (g) => {
      const gr = g.createLinearGradient(0, 0, 0, 512);
      gr.addColorStop(0, '#2283ba'); gr.addColorStop(0.5, '#1b6fa4'); gr.addColorStop(1, '#2283ba');
      g.fillStyle = gr; g.fillRect(0, 0, 512, 512);
      g.lineCap = 'round';
      for (let i = 0; i < 90; i++) {
        const x = R() * 512, y = R() * 512, w = 38 + R() * 68;
        g.strokeStyle = i % 3 === 0 ? 'rgba(182,235,255,0.40)' : 'rgba(12,62,102,0.28)';
        g.lineWidth = i % 3 === 0 ? 4 : 6;
        g.beginPath(); g.moveTo(x - w / 2, y); g.quadraticCurveTo(x, y - 8, x + w / 2, y); g.stroke();
      }
    };
    drawBump = (g) => {
      g.fillStyle = '#808080'; g.fillRect(0, 0, 512, 512);
      for (let i = 0; i < 110; i++) {
        const x = R() * 512, y = R() * 512, w = 36 + R() * 64;
        g.strokeStyle = i % 2 ? '#c4c4c4' : '#404040'; g.lineWidth = 7;
        g.beginPath(); g.moveTo(x - w / 2, y); g.quadraticCurveTo(x, y - 8, x + w / 2, y); g.stroke();
      }
    };
  } else if (name === 'concrete') {
    drawCol = (g) => {
      g.fillStyle = '#757982'; g.fillRect(0, 0, 512, 512);
      for (let i = 0; i < 4500; i++) {
        const v = 90 + Math.floor(R() * 60);
        g.fillStyle = `rgba(${v},${v},${v + 5},0.3)`; g.fillRect(R() * 512, R() * 512, 3, 3);
      }
      g.strokeStyle = 'rgba(35,38,44,0.45)'; g.lineWidth = 4;
      for (let i = 0; i <= 512; i += 128) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i, 512); g.stroke(); g.beginPath(); g.moveTo(0, i); g.lineTo(512, i); g.stroke(); }
    };
    drawBump = (g) => {
      g.fillStyle = '#a0a0a0'; g.fillRect(0, 0, 512, 512);
      g.strokeStyle = '#303030'; g.lineWidth = 5;
      for (let i = 0; i <= 512; i += 128) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i, 512); g.stroke(); g.beginPath(); g.moveTo(0, i); g.lineTo(512, i); g.stroke(); }
    };
  } else if (name === 'grass') {
    drawCol = (g) => {
      g.fillStyle = '#6ba845'; g.fillRect(0, 0, 512, 512);
      for (let i = 0; i < 65; i++) {
        g.fillStyle = pick(R, ['rgba(84,148,48,0.38)', 'rgba(138,198,88,0.32)']);
        g.beginPath(); g.ellipse(R() * 512, R() * 512, 28 + R() * 54, 16 + R() * 28, R() * 3, 0, 7); g.fill();
      }
      g.lineCap = 'round';
      for (let i = 0; i < 2200; i++) {
        const x = R() * 512, y = R() * 512, l = 6 + R() * 9;
        g.strokeStyle = pick(R, ['#528a32', '#82be53', '#5f993c', '#91ca61']); g.lineWidth = 2;
        g.beginPath(); g.moveTo(x, y); g.lineTo(x + (R() - 0.5) * 4, y - l); g.stroke();
      }
      for (let i = 0; i < 24; i++) { g.fillStyle = pick(R, ['#fff6cc', '#ffe066', '#ffc2d6']); g.beginPath(); g.arc(R() * 512, R() * 512, 3, 0, 7); g.fill(); }
    };
    drawBump = (g) => {
      g.fillStyle = '#707070'; g.fillRect(0, 0, 512, 512);
      for (let i = 0; i < 1600; i++) { g.fillStyle = R() > 0.5 ? '#c0c0c0' : '#404040'; g.fillRect(R() * 512, R() * 512, 2, 7); }
    };
  } else if (name === 'ice') {
    drawCol = (g) => {
      const gr = g.createLinearGradient(0, 0, 512, 512);
      gr.addColorStop(0, '#dff7ff'); gr.addColorStop(0.5, '#aee6fb'); gr.addColorStop(1, '#d3f4ff');
      g.fillStyle = gr; g.fillRect(0, 0, 512, 512);
      // Translucent internal frost planes & crystalline cracks
      for (let i = 0; i < 24; i++) {
        g.fillStyle = i % 2 ? 'rgba(255,255,255,0.28)' : 'rgba(110,200,242,0.18)';
        g.beginPath(); const x = R() * 512, y = R() * 512;
        g.moveTo(x, y); g.lineTo(x + 60 + R() * 90, y + (R() - 0.5) * 60); g.lineTo(x + 20 + R() * 60, y + 60 + R() * 80); g.closePath(); g.fill();
      }
      g.strokeStyle = 'rgba(255,255,255,0.75)'; g.lineWidth = 2.4;
      for (let i = 0; i < 18; i++) {
        let cx = R() * 512, cy = R() * 512;
        g.beginPath(); g.moveTo(cx, cy);
        for (let k = 0; k < 4; k++) { cx += (R() - 0.5) * 90; cy += (R() - 0.5) * 90; g.lineTo(cx, cy); }
        g.stroke();
      }
      // Subtle frost rim edge
      g.strokeStyle = 'rgba(255,255,255,0.45)'; g.lineWidth = 26; g.strokeRect(0, 0, 512, 512);
    };
    drawBump = (g) => {
      g.fillStyle = '#808080'; g.fillRect(0, 0, 512, 512);
      g.strokeStyle = '#ececec'; g.lineWidth = 3;
      for (let i = 0; i < 24; i++) {
        g.beginPath(); g.moveTo(R() * 512, R() * 512); g.lineTo(R() * 512, R() * 512); g.stroke();
      }
    };
  } else {
    // charcoal / ash gritty crust
    drawCol = (g) => {
      g.fillStyle = '#333640'; g.fillRect(0, 0, 512, 512);
      for (let i = 0; i < 5000; i++) {
        const v = 34 + Math.floor(R() * 44);
        g.fillStyle = `rgb(${v},${v + 2},${v + 6})`; g.fillRect(R() * 512, R() * 512, 3 + R() * 4, 3 + R() * 4);
      }
      g.strokeStyle = 'rgba(18,20,24,0.65)'; g.lineWidth = 2.2;
      for (let i = 0; i < 24; i++) {
        let cx = R() * 512, cy = R() * 512; g.beginPath(); g.moveTo(cx, cy);
        for (let k = 0; k < 3; k++) { cx += (R() - 0.5) * 65; cy += (R() - 0.5) * 65; g.lineTo(cx, cy); }
        g.stroke();
      }
    };
    drawBump = (g) => {
      g.fillStyle = '#808080'; g.fillRect(0, 0, 512, 512);
      for (let i = 0; i < 4000; i++) {
        const v = 40 + Math.floor(R() * 175);
        g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(R() * 512, R() * 512, 4, 4);
      }
    };
  }

  const map = makeCanvasTex(512, 512, drawCol, repX, repY, true);
  const bump = makeCanvasTex(512, 512, drawBump, repX, repY, false);
  return (_TEX[key] = { map, bump });
}

// ---------- Soft particle, AO contact disc, and feathered puddle textures ----------
let _softDotTex = null;
function getSoftDotTex() {
  if (_softDotTex) return _softDotTex;
  _softDotTex = makeCanvasTex(64, 64, (g) => {
    g.clearRect(0, 0, 64, 64);
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, 28);
    gr.addColorStop(0, 'rgba(255,255,255,1.0)');
    gr.addColorStop(0.35, 'rgba(255,255,255,0.68)');
    gr.addColorStop(0.72, 'rgba(255,255,255,0.18)');
    gr.addColorStop(1, 'rgba(255,255,255,0.0)');
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  });
  return _softDotTex;
}

let _aoTex = null, _aoGeo = null;
export function makeContactAO(radius = 0.75, opacity = 0.38) {
  if (!_aoTex) {
    _aoTex = makeCanvasTex(128, 128, (g) => {
      g.clearRect(0, 0, 128, 128);
      const gr = g.createRadialGradient(64, 64, 4, 64, 64, 60);
      gr.addColorStop(0, 'rgba(18,14,22,1.0)');
      gr.addColorStop(0.45, 'rgba(18,14,22,0.58)');
      gr.addColorStop(0.78, 'rgba(18,14,22,0.16)');
      gr.addColorStop(1, 'rgba(18,14,22,0.0)');
      g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
    });
  }
  if (!_aoGeo) { _aoGeo = new THREE.PlaneGeometry(2, 2); _aoGeo.rotateX(-Math.PI / 2); }
  const mat = new THREE.MeshBasicMaterial({
    map: _aoTex, transparent: true, opacity, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  const m = new THREE.Mesh(_aoGeo, mat);
  m.scale.setScalar(radius);
  m.position.y = 0.018;
  m.renderOrder = 1;
  m.userData.baseOpacity = opacity;
  return m;
}

let _puddleAlphaTex = null, _puddleRimTex = null, _puddleGeo = null;
export function makeFeatheredPuddle(color = '#4eb8eb') {
  if (!_puddleAlphaTex) {
    const lobes = [[128, 128, 66], [92, 118, 42], [164, 114, 40], [108, 160, 40], [156, 152, 44], [126, 90, 36], [76, 146, 26], [182, 138, 24]];
    _puddleAlphaTex = makeCanvasTex(256, 256, (g) => {
      g.fillStyle = '#000000'; g.fillRect(0, 0, 256, 256);
      for (const [lx, ly, lr] of lobes) {
        const gr = g.createRadialGradient(lx, ly, lr * 0.25, lx, ly, lr * 1.15);
        gr.addColorStop(0, 'rgba(255,255,255,0.92)');
        gr.addColorStop(0.68, 'rgba(255,255,255,0.72)');
        gr.addColorStop(0.92, 'rgba(255,255,255,0.18)');
        gr.addColorStop(1, 'rgba(255,255,255,0.0)');
        g.fillStyle = gr; g.beginPath(); g.arc(lx, ly, lr * 1.15, 0, 7); g.fill();
      }
    }, 1, 1, false);
    _puddleRimTex = makeCanvasTex(256, 256, (g) => {
      g.fillStyle = '#d4f2ff'; g.fillRect(0, 0, 256, 256);
      const gr = g.createRadialGradient(118, 112, 8, 128, 128, 110);
      gr.addColorStop(0, '#90dcfa'); gr.addColorStop(0.55, '#59bae8'); gr.addColorStop(1, '#3184b8');
      g.fillStyle = gr; g.fillRect(0, 0, 256, 256);
      // Soft glossy surface sheen crescent + faint ripple rings
      g.strokeStyle = 'rgba(255,255,255,0.45)'; g.lineWidth = 3;
      g.beginPath(); g.ellipse(112, 108, 28, 16, -0.35, 0, Math.PI * 2); g.stroke();
      g.strokeStyle = 'rgba(255,255,255,0.22)'; g.lineWidth = 2;
      g.beginPath(); g.ellipse(144, 146, 22, 12, 0.25, 0, Math.PI * 2); g.stroke();
      g.fillStyle = 'rgba(255,255,255,0.48)';
      g.beginPath(); g.ellipse(98, 96, 16, 7, -0.45, 0, 7); g.fill();
    });
  }
  if (!_puddleGeo) { _puddleGeo = new THREE.PlaneGeometry(2.35, 2.35); _puddleGeo.rotateX(-Math.PI / 2); }
  const mat = new THREE.MeshStandardMaterial({
    color, map: _puddleRimTex, alphaMap: _puddleAlphaTex,
    roughness: 0.14, metalness: 0.16,
    transparent: true, opacity: 0.78, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  });
  const m = new THREE.Mesh(_puddleGeo, mat);
  m.position.y = 0.024;
  m.renderOrder = 2;
  return m;
}

// ---------- High-res Cutaway / Diagram Board (512x640 CanvasTexture) ----------
function wrapCanvasText(g, text, x, y, maxW, lineH, maxLines = 2) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  let line = '', lines = 0;
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (g.measureText(test).width > maxW && line) {
      g.fillText(line, x, y + lines * lineH);
      lines++; line = w;
      if (lines >= maxLines - 1) break;
    } else line = test;
  }
  if (line && lines < maxLines) g.fillText(line, x, y + lines * lineH);
}

function drawVectorCheck(g, cx, cy, r, col) {
  g.save(); g.strokeStyle = col; g.lineWidth = 10; g.lineCap = 'round'; g.lineJoin = 'round';
  g.beginPath(); g.moveTo(cx - r * 0.65, cy + r * 0.05); g.lineTo(cx - r * 0.12, cy + r * 0.58); g.lineTo(cx + r * 0.72, cy - r * 0.52); g.stroke();
  g.restore();
}
function drawVectorCross(g, cx, cy, r, col) {
  g.save(); g.strokeStyle = col; g.lineWidth = 10; g.lineCap = 'round';
  g.beginPath(); g.moveTo(cx - r * 0.55, cy - r * 0.55); g.lineTo(cx + r * 0.55, cy + r * 0.55);
  g.moveTo(cx + r * 0.55, cy - r * 0.55); g.lineTo(cx - r * 0.55, cy + r * 0.55); g.stroke();
  g.restore();
}
function drawSketchTeapot(g, cx, cy, s, bodyCol, steamPower) {
  g.save(); g.translate(cx, cy); g.scale(s, s);
  // Spout
  g.strokeStyle = '#201812'; g.fillStyle = bodyCol; g.lineWidth = 5; g.lineCap = 'round'; g.lineJoin = 'round';
  g.beginPath(); g.moveTo(30, 8); g.quadraticCurveTo(64, 4, 62, -26); g.lineTo(50, -24); g.quadraticCurveTo(48, -6, 26, -8); g.closePath(); g.fill(); g.stroke();
  // D-handle
  g.strokeStyle = bodyCol; g.lineWidth = 13;
  g.beginPath(); g.arc(-32, 0, 22, Math.PI * 0.48, Math.PI * 1.52); g.stroke();
  g.strokeStyle = '#201812'; g.lineWidth = 3.5;
  g.beginPath(); g.arc(-32, 0, 28, Math.PI * 0.48, Math.PI * 1.52); g.stroke();
  // Kettle body
  g.fillStyle = bodyCol; g.strokeStyle = '#201812'; g.lineWidth = 5;
  g.beginPath(); g.ellipse(0, 8, 38, 30, 0, 0, Math.PI * 2); g.fill(); g.stroke();
  // Warm highlight crescent
  g.strokeStyle = 'rgba(255,248,225,0.45)'; g.lineWidth = 5;
  g.beginPath(); g.arc(-6, 4, 24, Math.PI * 1.05, Math.PI * 1.48); g.stroke();
  // Lid + knob
  g.fillStyle = bodyCol; g.strokeStyle = '#201812'; g.lineWidth = 4.5;
  g.beginPath(); g.ellipse(0, -18, 22, 9, 0, 0, Math.PI * 2); g.fill(); g.stroke();
  g.fillStyle = '#d4a24c'; g.beginPath(); g.arc(0, -28, 7, 0, Math.PI * 2); g.fill(); g.stroke();
  // Rising wavy steam chalk curls
  const nWaves = steamPower > 0.6 ? 3 : 1;
  g.strokeStyle = steamPower > 0.6 ? '#fef3c7' : 'rgba(248,242,226,0.55)';
  g.lineWidth = steamPower > 0.6 ? 6 : 4; g.lineCap = 'round';
  for (let i = 0; i < nWaves; i++) {
    const ox = (i - (nWaves - 1) / 2) * 18;
    const h = steamPower > 0.6 ? 48 : 26;
    g.beginPath(); g.moveTo(ox, -42); g.bezierCurveTo(ox - 10, -42 - h * 0.35, ox + 12, -42 - h * 0.65, ox, -42 - h); g.stroke();
  }
  g.restore();
}

function drawSketchCup(g, cx, cy, s, waterFrac, nCubes) {
  g.save(); g.translate(cx, cy); g.scale(s, s);
  // Glass cup silhouette
  const topY = -66, botY = 62, topW = 48, botW = 36;
  const wy = botY - (botY - topY) * waterFrac;
  const wAt = y => botW + ((topW - botW) * (botY - y)) / (botY - topY);
  const ww = wAt(wy);
  // Water fill
  g.fillStyle = 'rgba(56,189,248,0.62)';
  g.beginPath(); g.moveTo(-ww + 3, wy); g.lineTo(ww - 3, wy); g.lineTo(botW - 3, botY - 3); g.lineTo(-botW + 3, botY - 3); g.closePath(); g.fill();
  // Floating ice cubes straddling waterline
  for (let i = 0; i < nCubes; i++) {
    const ix = (i - (nCubes - 1) * 0.5) * 32;
    g.fillStyle = '#e0f7ff'; g.strokeStyle = '#172c26'; g.lineWidth = 3.5;
    g.beginPath(); g.roundRect(ix - 14, wy - 14, 28, 28, 4); g.fill(); g.stroke();
  }
  // Dashed waterline marker
  g.strokeStyle = '#fde68a'; g.lineWidth = 3.5; g.setLineDash([7, 5]);
  g.beginPath(); g.moveTo(-topW - 12, wy); g.lineTo(topW + 12, wy); g.stroke(); g.setLineDash([]);
  // Glass outline + rim
  g.strokeStyle = '#f8f5ec'; g.lineWidth = 5; g.lineJoin = 'round';
  g.beginPath(); g.moveTo(-topW, topY); g.lineTo(-botW, botY); g.lineTo(botW, botY); g.lineTo(topW, topY); g.stroke();
  g.strokeStyle = 'rgba(255,255,255,0.45)'; g.lineWidth = 3;
  g.beginPath(); g.moveTo(-topW + 10, topY + 12); g.lineTo(-botW + 8, botY - 12); g.stroke();
  g.restore();
}

function drawDiagramCanvas(g, W, H, opts = {}) {
  const accent = opts.accent || '#fbbf24';
  const style = opts.style || 'cross_section';
  const labels = Array.isArray(opts.labels) ? opts.labels : [];
  const allTxt = `${opts.title || ''} ${opts.subtitle || ''} ${labels.join(' ')}`.toLowerCase();
  const isTeapot = /\btea(pot|kettle)?\b|\bkettle\b/.test(allTxt);
  const isCupWater = /\b(cup|glass|iced|drink|mug|soda|cubes?)\b/.test(allTxt);
  const isFloatIce = /\b(float|floating|displac|buoy|overflow|waterline|barrel)\b/.test(allTxt);
  const isCoatShell = /\b(coat|paint|charcoal|insulat|black|shell|crust|core|wrapped)\b/.test(allTxt);
  const isSkyHeat = /\b(sun|moon|day|night|solar|radiat|sky|cool|heat)\b/.test(allTxt);
  const hasContrast = /\b(wrong|bad|lose|fail|slow|guess|bare|before|old|myth|vs)\b/.test(allTxt)
    && /\b(right|good|win|fast|straight|after|new|fact|real|coat|dark)\b/.test(allTxt);
  const isEqual = /\b(same|equal|never\s+rises?|dead\s+even|flat|unchanged|exact)\b/.test(allTxt);

  // Warm classroom chalkboard slate-green with soft chalk dust (NO dark AI neon SaaS card!)
  const bg = g.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#224139'); bg.addColorStop(0.55, '#1d3730'); bg.addColorStop(1, '#172c26');
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  // Subtle chalk smudge patches
  const sm = [[0.22, 0.30, 140], [0.74, 0.42, 165], [0.46, 0.72, 180]];
  for (const [fx, fy, rad] of sm) {
    const rg = g.createRadialGradient(W * fx, H * fy, 10, W * fx, H * fy, rad);
    rg.addColorStop(0, 'rgba(255,250,235,0.065)'); rg.addColorStop(1, 'rgba(255,250,235,0)');
    g.fillStyle = rg; g.fillRect(0, 0, W, H);
  }
  // Wooden chalkboard outer border (no stray chalk dashes near caption zone!)
  g.strokeStyle = '#6f4526'; g.lineWidth = 22; g.strokeRect(11, 11, W - 22, H - 22);
  g.strokeStyle = '#2d1a0d'; g.lineWidth = 5; g.strokeRect(22, 22, W - 44, H - 44);

  // Hand-lettered chalk title
  g.fillStyle = '#fff9ec'; g.font = 'bold 40px Anton, InterBlack, sans-serif'; g.textAlign = 'center';
  wrapCanvasText(g, (opts.title || 'HOW IT WORKS').toUpperCase(), W * 0.5, 86, W - 92, 44, 2);
  // Hand-drawn chalk underline squiggle
  g.strokeStyle = '#fde68a'; g.lineWidth = 5; g.lineCap = 'round';
  g.beginPath(); g.moveTo(W * 0.18, 114); g.quadraticCurveTo(W * 0.5, 122, W * 0.82, 112); g.stroke();
  if (opts.subtitle) {
    g.fillStyle = '#d9eadf'; g.font = '600 22px Inter, sans-serif';
    wrapCanvasText(g, opts.subtitle, W * 0.5, 152, W - 88, 28, 2);
  }

  const cx = W * 0.5, cy = 352;
  if (style === 'cross_section') {
    if (isFloatIce) {
      // Water-tank displacement cutaway (NOT the coated ice crate!)
      const tw = 240, th = 210, x0 = cx - tw * 0.5, y0 = cy - 95;
      const wl = y0 + 52;
      g.fillStyle = 'rgba(56,189,248,0.52)';
      g.fillRect(x0 + 6, wl, tw - 12, th - (wl - y0) - 6);
      // Floating ice straddling waterline
      g.fillStyle = '#e0f7ff'; g.strokeStyle = '#f8f5ec'; g.lineWidth = 4;
      g.beginPath(); g.roundRect(cx - 56, wl - 42, 112, 118, 10); g.fill(); g.stroke();
      // Dashed submerged displaced zone + arrows
      g.strokeStyle = '#fde68a'; g.lineWidth = 4; g.setLineDash([8, 6]);
      g.strokeRect(cx - 52, wl + 2, 104, 70); g.setLineDash([]);
      g.beginPath(); g.moveTo(x0 - 20, wl); g.lineTo(x0 + tw + 20, wl); g.stroke();
      // Tank walls
      g.strokeStyle = '#f8f5ec'; g.lineWidth = 7;
      g.beginPath(); g.moveTo(x0, y0); g.lineTo(x0, y0 + th); g.lineTo(x0 + tw, y0 + th); g.lineTo(x0 + tw, y0); g.stroke();
      const l0 = labels[0] || 'WATER LEVEL', l1 = labels[1] || 'DISPLACED VOLUME';
      g.font = 'bold 21px InterBlack, sans-serif'; g.textAlign = 'center';
      g.fillStyle = '#fde68a'; wrapCanvasText(g, l0, cx, y0 - 24, W - 96, 24, 1);
      g.fillStyle = '#172c26'; wrapCanvasText(g, l1, cx, wl + 44, 102, 22, 2);
      g.fillStyle = '#fff9ec'; wrapCanvasText(g, labels[2] || 'EXACT SAME LEVEL', cx, y0 + th + 36, W - 96, 24, 1);
    } else if (isCoatShell) {
      g.fillStyle = '#3b424c'; g.strokeStyle = '#f7f1de'; g.lineWidth = 6;
      g.beginPath(); g.roundRect(cx - 140, cy - 116, 280, 232, 22); g.fill(); g.stroke();
      const ig = g.createRadialGradient(cx - 18, cy - 18, 10, cx, cy, 86);
      ig.addColorStop(0, '#e6f9ff'); ig.addColorStop(1, '#38bdf8');
      g.fillStyle = ig; g.strokeStyle = '#f7f1de'; g.lineWidth = 4;
      g.beginPath(); g.roundRect(cx - 82, cy - 68, 164, 136, 14); g.fill(); g.stroke();
      g.strokeStyle = '#fbbf24'; g.lineWidth = 7; g.lineCap = 'round';
      for (const sx of [-1, 1]) {
        g.beginPath(); g.moveTo(cx + sx * 192, cy - 38); g.lineTo(cx + sx * 150, cy); g.lineTo(cx + sx * 192, cy + 38); g.stroke();
      }
      const l0 = labels[0] || 'OUTER LAYER', l1 = labels[1] || 'INNER PART';
      g.font = 'bold 22px InterBlack, sans-serif'; g.textAlign = 'center';
      g.fillStyle = '#fde68a'; g.fillText(l0, cx, cy - 134);
      g.fillStyle = '#172c26'; g.fillText(l1, cx, cy + 8);
    } else {
      // Generic circular cutaway diagram (zero dark-crate recycling!)
      g.fillStyle = 'rgba(253,230,138,0.18)'; g.strokeStyle = accent; g.lineWidth = 7;
      g.beginPath(); g.arc(cx, cy, 128, 0, Math.PI * 2); g.fill(); g.stroke();
      g.fillStyle = '#2d5a4f'; g.strokeStyle = '#f8f5ec'; g.lineWidth = 5;
      g.beginPath(); g.arc(cx, cy, 74, 0, Math.PI * 2); g.fill(); g.stroke();
      const l0 = labels[0] || 'OUTER LAYER', l1 = labels[1] || 'CORE';
      g.font = 'bold 22px InterBlack, sans-serif'; g.textAlign = 'center';
      g.fillStyle = '#fde68a'; wrapCanvasText(g, l0, cx, cy - 144, W - 96, 24, 1);
      g.fillStyle = '#fff9ec'; wrapCanvasText(g, l1, cx, cy + 8, 130, 24, 2);
      if (labels[2]) {
        g.fillStyle = '#bae6fd'; wrapCanvasText(g, labels[2], cx, cy + 162, W - 96, 24, 1);
      }
    }
  } else if (style === 'compare') {
    const l0 = labels[0] || 'BEFORE', l1 = labels[1] || 'AFTER';
    // Vertical chalk divider line
    g.strokeStyle = 'rgba(255,249,236,0.38)'; g.lineWidth = 4; g.setLineDash([12, 10]);
    g.beginPath(); g.moveTo(cx, cy - 132); g.lineTo(cx, cy + 124); g.stroke(); g.setLineDash([]);
    if (isTeapot) {
      drawSketchTeapot(g, cx - 112, cy - 18, 1.05, '#e8e5dc', 0.25);
      drawSketchTeapot(g, cx + 112, cy - 18, 1.05, '#2b3847', 1.0);
    } else if (isCupWater) {
      drawSketchCup(g, cx - 112, cy - 20, 1.0, 0.72, 2);
      drawSketchCup(g, cx + 112, cy - 20, 1.0, 0.72, 0);
    } else {
      g.fillStyle = 'rgba(248,245,236,0.16)'; g.strokeStyle = '#f8f5ec'; g.lineWidth = 5;
      g.beginPath(); g.roundRect(cx - 168, cy - 78, 112, 96, 14); g.fill(); g.stroke();
      g.fillStyle = 'rgba(253,230,138,0.22)'; g.strokeStyle = accent; g.lineWidth = 5;
      g.beginPath(); g.roundRect(cx + 56, cy - 78, 112, 96, 14); g.fill(); g.stroke();
      g.fillStyle = '#fff9ec'; g.font = 'bold 40px Anton, InterBlack, sans-serif'; g.textAlign = 'center';
      g.fillText('1', cx - 112, cy - 16);
      g.fillText('2', cx + 112, cy - 16);
    }
    if (hasContrast && !isEqual) {
      drawVectorCross(g, cx - 112, cy + 62, 18, '#f87171');
      drawVectorCheck(g, cx + 112, cy + 62, 20, '#4ade80');
    } else {
      g.fillStyle = '#fde68a'; g.font = 'bold 42px Anton, InterBlack, sans-serif'; g.textAlign = 'center';
      g.fillText(isEqual ? '=' : '→', cx, cy + 12);
    }
    g.fillStyle = '#fff9ec'; g.font = 'bold 23px InterBlack, sans-serif'; g.textAlign = 'center';
    wrapCanvasText(g, l0, cx - 112, cy + 108, 174, 26, 2);
    wrapCanvasText(g, l1, cx + 112, cy + 108, 174, 26, 2);
  } else if (style === 'bars') {
    const barLabels = labels.length ? labels.slice(0, 4) : ['LOW', 'HIGH'];
    const barCols = ['#f87171', '#fde68a', '#7dd3fc', '#4ade80'];
    const vals = barLabels.length === 2 ? [0.34, 0.90] : [0.35, 0.62, 0.88, 0.48];
    const bw = Math.min(92, (W - 140) / barLabels.length - 18);
    const startX = cx - (barLabels.length * (bw + 22) - 22) / 2;
    g.strokeStyle = '#f8f5ec'; g.lineWidth = 5;
    g.beginPath(); g.moveTo(56, cy + 116); g.lineTo(W - 56, cy + 116); g.stroke();
    barLabels.forEach((lbl, idx) => {
      const h = Math.round(vals[idx % vals.length] * 210);
      const bx = startX + idx * (bw + 22);
      g.fillStyle = barCols[idx % barCols.length]; g.strokeStyle = '#142620'; g.lineWidth = 4;
      g.beginPath(); g.roundRect(bx, cy + 116 - h, bw, h, [10, 10, 0, 0]); g.fill(); g.stroke();
      g.fillStyle = '#fff9ec'; g.font = 'bold 20px InterBlack, sans-serif'; g.textAlign = 'center';
      wrapCanvasText(g, lbl, bx + bw / 2, cy + 150, bw + 18, 24, 2);
    });
  } else {
    // Clean illustrated chalk flow steps (sun/moon icons only when text is about sky/heat!)
    const nodes = labels.length >= 2 ? labels.slice(0, 3) : ['STEP ONE', 'STEP TWO', 'RESULT'];
    const ys = [cy - 102, cy + 6, cy + 114];
    const cols = ['#fb923c', '#7dd3fc', '#fde68a'];
    if (isSkyHeat) {
      g.fillStyle = '#facc15'; g.beginPath(); g.arc(cx - 166, ys[0], 20, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#bae6fd'; g.beginPath(); g.arc(cx + 164, ys[1], 19, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#1d3730'; g.beginPath(); g.arc(cx + 172, ys[1] - 6, 15, 0, Math.PI * 2); g.fill();
    }
    nodes.forEach((lbl, idx) => {
      const ny = ys[idx];
      if (!isSkyHeat) {
        g.fillStyle = cols[idx % cols.length];
        g.beginPath(); g.arc(cx - 156, ny - 2, 20, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#172c26'; g.font = 'bold 24px Anton, InterBlack, sans-serif'; g.textAlign = 'center';
        g.fillText(String(idx + 1), cx - 156, ny + 6);
      }
      g.strokeStyle = cols[idx % cols.length]; g.lineWidth = 5; g.lineCap = 'round';
      g.beginPath(); g.moveTo(cx - 118, ny + 22); g.quadraticCurveTo(cx, ny + 28, cx + 118, ny + 20); g.stroke();
      g.fillStyle = '#fff9ec'; g.font = 'bold 28px Anton, InterBlack, sans-serif'; g.textAlign = 'center';
      wrapCanvasText(g, lbl.toUpperCase(), cx + (isSkyHeat ? 0 : 12), ny + 8, 268, 30, 1);
      if (idx + 1 < nodes.length) {
        g.strokeStyle = '#fde68a'; g.lineWidth = 5;
        g.beginPath(); g.moveTo(cx, ny + 30); g.quadraticCurveTo(cx + 12, ny + 44, cx - 6, ny + 56); g.quadraticCurveTo(cx - 14, ny + 64, cx, ny + 74); g.stroke();
        g.fillStyle = '#fde68a'; g.beginPath(); g.moveTo(cx - 11, ny + 64); g.lineTo(cx + 11, ny + 64); g.lineTo(cx, ny + 80); g.closePath(); g.fill();
      }
    });
  }
}

export function makeDiagramBoard(opts = {}) {
  const g = new THREE.Group();
  const cv = document.createElement('canvas'); cv.width = 512; cv.height = 640;
  const ctx = cv.getContext('2d');
  drawDiagramCanvas(ctx, 512, 640, opts);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  const frameM = pbr('#2a2320', { rough: 0.65, metal: 0.25 });
  const woodM = pbr('#7a4f2d', { map: getTexPair('wood_planks', 1, 1).map, rough: 0.78 });
  // Compact portrait easel grounded at y=0
  addMesh(g, new THREE.BoxGeometry(1.94, 2.38, 0.09), frameM, 0, 1.56, 0);
  const screen = new THREE.Mesh(
    new THREE.PlaneGeometry(1.78, 2.22),
    new THREE.MeshBasicMaterial({ map: tex, toneMapped: false })
  );
  screen.position.set(0, 1.56, 0.052);
  g.add(screen);
  for (const sx of [-0.74, 0.74]) {
    addMesh(g, new THREE.CylinderGeometry(0.045, 0.055, 1.25, 8), woodM, sx, 0.58, -0.02, { rz: sx * 0.09 });
  }
  addMesh(g, new THREE.CylinderGeometry(0.045, 0.055, 1.58, 8), woodM, 0, 0.68, -0.34, { rx: 0.42 });
  g.userData.canvas = cv;
  g.userData.texture = tex;
  g.userData.update = (newOpts = {}) => {
    drawDiagramCanvas(ctx, 512, 640, newOpts);
    tex.needsUpdate = true;
  };
  return groundChildren(g);
}

// ---------- Sky Rig with 3-Tone Cel-Shaded Multi-Layer Clouds ----------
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
          vec3 c = mix(uHor, uMid, smoothstep(0.0, 0.24, h));
          c = mix(c, uTop, smoothstep(0.18, 0.78, h));
          vec3 sunDir = normalize(vec3(-0.55, 0.22, -0.8));
          float sg = pow(max(0.0, dot(normalize(vP), sunDir)), 12.0);
          c += uHor * sg * 0.22 * (1.0 - smoothstep(0.35, 0.85, h));
          gl_FragColor = vec4(c, 1.0);
        }`,
    })
  );
  sky.renderOrder = -2;
  scene.add(sky);

  const cloudTint = new THREE.Color('#ffffff');
  const makeCloudMat = (fade) => {
    const m = new THREE.ShaderMaterial({
      fog: false,
      uniforms: { uTint: { value: cloudTint }, uFade: { value: fade } },
      vertexShader: 'varying vec3 vN; void main(){ vN = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `uniform vec3 uTint; uniform float uFade; varying vec3 vN;
        void main(){
          float l = dot(normalize(vN), normalize(vec3(-0.6, 0.55, 0.45)));
          vec3 top = uTint;
          vec3 mid = uTint * vec3(0.92, 0.94, 0.98);
          vec3 bot = uTint * vec3(0.70, 0.76, 0.88);
          vec3 c = l > 0.32 ? top : (l > -0.08 ? mid : bot);
          c = mix(c, bot * 0.9, smoothstep(0.2, -0.7, vN.y) * 0.45);
          c = mix(c, uTint * 0.95, uFade);
          gl_FragColor = vec4(c, 1.0);
        }`,
    });
    m.color = cloudTint; // compatibility shim for story.js SKY.cloudMat.color.copy(...)
    return m;
  };
  const cloudMat = makeCloudMat(0.0);
  const cloudMatFar = makeCloudMat(0.32);

  const cloudGroup = new THREE.Group();
  const R = makeRand(42);
  for (const [count, d0, d1, scaleK, mat] of [[10, 150, 240, 1.0, cloudMat], [10, 280, 410, 1.45, cloudMatFar]]) {
    for (let i = 0; i < count; i++) {
      const cg = new THREE.Group();
      const ang = (i / count) * Math.PI * 2 + R() * 0.25;
      const dist = d0 + R() * (d1 - d0);
      cg.position.set(Math.cos(ang) * dist, (42 + R() * 44) * scaleK, Math.sin(ang) * dist - 20);
      const w = (13 + R() * 14) * scaleK;
      const puffs = 7 + Math.floor(R() * 4);
      for (let k = 0; k < puffs; k++) {
        const u = (k / (puffs - 1)) * 2 - 1;
        const r = w * (0.24 + R() * 0.16) * (1 - Math.abs(u) * 0.4);
        const puff = new THREE.Mesh(new THREE.IcosahedronGeometry(r, 2), mat);
        puff.position.set(u * w * 0.95, Math.max(0, r * 0.55 - Math.abs(u) * w * 0.1) + R() * r * 0.35, (R() - 0.5) * w * 0.26);
        puff.scale.set(1.22, 0.85, 0.78);
        cg.add(puff);
      }
      const flatBase = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 2), mat);
      flatBase.scale.set(w * 1.15, w * 0.14, w * 0.32);
      cg.add(flatBase);
      cg.lookAt(0, cg.position.y, 0);
      cloudGroup.add(cg);
    }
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

// Smooth round motes with alphaTest: 0 (fixes square white pixel artifacts!)
function addAmbientDust(group, R, color = '#fff0d0', count = 150, area = 26, h = 6.5) {
  const pg = new THREE.BufferGeometry();
  const arr = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    arr[i * 3] = (R() - 0.5) * area;
    arr[i * 3 + 1] = 0.3 + R() * h;
    arr[i * 3 + 2] = (R() - 0.5) * area;
  }
  pg.setAttribute('position', new THREE.BufferAttribute(arr, 3));
  const mat = new THREE.PointsMaterial({
    color, map: getSoftDotTex(), size: 0.085,
    transparent: true, opacity: 0.44, depthWrite: false, alphaTest: 0,
    blending: THREE.AdditiveBlending,
  });
  const pts = new THREE.Points(pg, mat);
  group.add(pts);
  return pts;
}

function makePineTree(group, x, z, h = 5.5, tint = '#2e6b44') {
  const g = new THREE.Group();
  g.position.set(x, 0, z);
  const tx = getTexPair('wood_planks', 1, 2);
  addMesh(g, new THREE.CylinderGeometry(0.14, 0.22, h * 0.36, 7), pbr('#6e4a34', { map: tx.map, rough: 0.9 }), 0, h * 0.18, 0);
  const fm = pbr(tint, { rough: 0.85 });
  for (let i = 0; i < 4; i++) {
    const rad = (1.6 - i * 0.32) * (h / 5.5);
    const ch = h * 0.28;
    addMesh(g, new THREE.ConeGeometry(rad, ch, 9), fm, 0, h * (0.36 + i * 0.17), 0);
  }
  group.add(g);
  return g;
}

function scatterMesh(group, geo, mat, list) {
  if (!list.length) return null;
  const im = new THREE.InstancedMesh(geo, mat, list.length);
  const mm = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), p = new THREE.Vector3(), s = new THREE.Vector3();
  list.forEach((it, i) => {
    e.set(it.rx || 0, it.ry || 0, it.rz || 0); q.setFromEuler(e);
    p.set(it.x, it.y, it.z); s.set(it.sx ?? it.s ?? 1, it.sy ?? it.s ?? 1, it.sz ?? it.s ?? 1);
    mm.compose(p, q, s); im.setMatrixAt(i, mm);
  });
  im.castShadow = true; im.receiveShadow = true;
  group.add(im);
  return im;
}

// ---------- WORLD 1: town_street ----------
function buildTownStreet() {
  const g = new THREE.Group();
  const R = makeRand(101);
  const glowMats = [];
  const grassTx = getTexPair('grass', 18, 18);
  const cobTx = getTexPair('cobble', 8, 16);
  const plankTx = getTexPair('wood_planks', 2, 1);

  const hillMat = pbr('#5c9d48', { map: grassTx.map, rough: 0.92 });
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const d = 62 + (i % 3) * 18;
    addMesh(g, new THREE.SphereGeometry(1, 16, 10), hillMat, Math.sin(a) * d, -2.2, Math.cos(a) * d, { sx: 24 + R() * 14, sy: 8 + R() * 9, sz: 15, cast: false });
  }
  addMesh(g, new THREE.PlaneGeometry(180, 180), pbr('#ffffff', { map: grassTx.map, bumpMap: grassTx.bump, bumpScale: 0.03, rough: 0.94 }), 0, -0.02, 0, { rx: -Math.PI / 2, cast: false });
  addMesh(g, new THREE.PlaneGeometry(12, 120), pbr('#ffffff', { map: cobTx.map, bumpMap: cobTx.bump, bumpScale: 0.06, rough: 0.86 }), 0, 0.0, -4, { rx: -Math.PI / 2, cast: false });
  for (const sx of [-1, 1]) {
    addMesh(g, new THREE.BoxGeometry(5.5, 0.16, 110), pbr('#d5cbbd', { map: getTexPair('concrete', 4, 14).map, rough: 0.88 }), sx * 8.6, 0.06, -4, { cast: false });
  }

  const palettes = [
    ['#d96c4d', '#f2dec4', '#c9382b'], ['#4c86b5', '#eaf0f6', '#f2c138'],
    ['#e0b34c', '#fff3d4', '#2e7d63'], ['#7c6496', '#f2e8f7', '#e85d75'],
    ['#529e7e', '#e7f5ee', '#d97236'], ['#c95b68', '#f9e6e8', '#306694'],
  ];
  const concTx = getTexPair('concrete', 2, 2);
  const makeShop = (x, z, ry, p, w = 5.4, h = 6.2) => {
    const sg = new THREE.Group();
    sg.position.set(x, 0, z); sg.rotation.y = ry;
    addMesh(sg, new RoundedBoxGeometry(w, h, 4.6, 2, 0.08), pbr(p[0], { bumpMap: concTx.bump, bumpScale: 0.02, rough: 0.84 }), 0, h / 2, 0);
    addMesh(sg, new THREE.BoxGeometry(w + 0.36, 0.45, 4.95), pbr(p[1], { rough: 0.78 }), 0, h + 0.18, 0);
    addMesh(sg, new THREE.BoxGeometry(w * 0.96, 1.0, 4.4), pbr(p[2], { rough: 0.82 }), 0, h + 0.82, 0, { sx: 1, sy: 0.9, sz: 0.85 });
    // Door with panel & brass knob
    addMesh(sg, new THREE.BoxGeometry(1.15, 2.15, 0.12), pbr('#523421', { map: plankTx.map, rough: 0.74 }), -1.1, 1.07, 2.31, { cast: false });
    addMesh(sg, new THREE.SphereGeometry(0.055, 8, 6), pbr('#e5b945', { rough: 0.3, metal: 0.8 }), -0.68, 1.02, 2.39, { cast: false });
    // Glowing framed windows + mullions
    const wm = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.0, 0.86, 0.56) });
    glowMats.push(wm);
    addMesh(sg, new THREE.BoxGeometry(2.15, 1.55, 0.06), wm, 0.9, 1.45, 2.31, { cast: false });
    addMesh(sg, new THREE.BoxGeometry(0.08, 1.55, 0.12), pbr(p[1]), 0.9, 1.45, 2.33, { cast: false });
    for (const wx of [-1.2, 1.2]) {
      addMesh(sg, new THREE.BoxGeometry(1.2, 1.2, 0.06), wm, wx, 4.1, 2.31, { cast: false });
      addMesh(sg, new THREE.BoxGeometry(1.42, 0.14, 0.28), pbr(p[1]), wx, 3.45, 2.39, { cast: false });
      addMesh(sg, new THREE.BoxGeometry(0.06, 1.2, 0.1), pbr(p[1]), wx, 4.1, 2.33, { cast: false });
      addMesh(sg, new THREE.BoxGeometry(1.2, 0.06, 0.1), pbr(p[1]), wx, 4.1, 2.33, { cast: false });
    }
    const awTex = makeCanvasTex(128, 32, (c) => {
      for (let i = 0; i < 8; i++) { c.fillStyle = i % 2 ? '#faf5ea' : p[2]; c.fillRect(i * 16, 0, 16, 32); }
    });
    addMesh(sg, new THREE.BoxGeometry(w * 0.88, 0.08, 1.4), pbr('#ffffff', { map: awTex, rough: 0.88 }), 0, 2.55, 2.86, { rx: 0.38 });
    g.add(sg);
  };
  for (let i = 0; i < 4; i++) {
    makeShop(-8.9, 4 - i * 7.2, Math.PI / 2, palettes[i % palettes.length], 5.6, 5.8 + (i % 2) * 1.4);
    makeShop(8.9, 4 - i * 7.2, -Math.PI / 2, palettes[(i + 3) % palettes.length], 5.6, 6.2 + ((i + 1) % 2) * 1.2);
  }
  makeShop(0, -24, 0, ['#c46243', '#f5e6cf', '#2f5f8f'], 8.6, 9.2);
  const clockTex = makeCanvasTex(256, 256, (c) => {
    c.fillStyle = '#fff9eb'; c.beginPath(); c.arc(128, 128, 118, 0, 7); c.fill();
    c.lineWidth = 14; c.strokeStyle = '#2a1c16'; c.stroke();
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      c.lineWidth = i % 3 === 0 ? 8 : 4;
      c.beginPath(); c.moveTo(128 + Math.cos(a) * 86, 128 + Math.sin(a) * 86); c.lineTo(128 + Math.cos(a) * 102, 128 + Math.sin(a) * 102); c.stroke();
    }
    c.lineWidth = 10; c.beginPath(); c.moveTo(128, 128); c.lineTo(128, 56); c.stroke();
    c.lineWidth = 8; c.beginPath(); c.moveTo(128, 128); c.lineTo(186, 128); c.stroke();
  });
  addMesh(g, new THREE.CircleGeometry(1.18, 28), new THREE.MeshBasicMaterial({ map: clockTex }), 0, 7.6, -21.62, { cast: false });

  const bulbMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.4, 1.15, 0.72) });
  glowMats.push(bulbMat);
  const ironM = pbr('#26282e', { rough: 0.45, metal: 0.65 });
  for (const sx of [-5.8, 5.8]) {
    for (const zz of [2, -8, -17]) {
      const lp = new THREE.Group(); lp.position.set(sx, 0, zz);
      addMesh(lp, new THREE.CylinderGeometry(0.18, 0.24, 0.35, 10), ironM, 0, 0.17, 0);
      addMesh(lp, new THREE.CylinderGeometry(0.075, 0.12, 3.6, 8), ironM, 0, 1.95, 0);
      addMesh(lp, new THREE.SphereGeometry(0.24, 14, 10), bulbMat, 0, 3.95, 0, { cast: false });
      addMesh(lp, new THREE.ConeGeometry(0.32, 0.22, 10), ironM, 0, 4.2, 0);
      g.add(lp);
    }
    const bench = new THREE.Group(); bench.position.set(sx * 1.15, 0.14, -3.5); bench.rotation.y = sx > 0 ? -Math.PI / 2 : Math.PI / 2;
    addMesh(bench, new THREE.BoxGeometry(1.85, 0.1, 0.55), pbr('#8f5932', { map: plankTx.map, rough: 0.76 }), 0, 0.45, 0);
    addMesh(bench, new THREE.BoxGeometry(1.85, 0.46, 0.08), pbr('#8f5932', { map: plankTx.map, rough: 0.76 }), 0, 0.78, -0.24);
    for (const lx of [-0.75, 0.75]) addMesh(bench, new THREE.BoxGeometry(0.09, 0.46, 0.5), ironM, lx, 0.23, 0);
    g.add(bench);
  }
  const car = new THREE.Group(); car.position.set(-4.0, 0, -13); car.rotation.y = 0.06;
  addMesh(car, new RoundedBoxGeometry(1.8, 0.72, 3.6, 3, 0.18), pbr('#d94b36', { rough: 0.35, metal: 0.32 }), 0, 0.65, 0);
  addMesh(car, new RoundedBoxGeometry(1.5, 0.62, 1.9, 3, 0.15), pbr('#dcebf7', { rough: 0.25, metal: 0.2 }), 0, 1.24, -0.2);
  for (const [wx, wz] of [[-0.9, 1.1], [0.9, 1.1], [-0.9, -1.1], [0.9, -1.1]]) {
    addMesh(car, new THREE.CylinderGeometry(0.35, 0.35, 0.22, 14), pbr('#1f2126', { rough: 0.85 }), wx, 0.35, wz, { rz: Math.PI / 2 });
  }
  g.add(car);

  for (const [tx, tz] of [[-6.5, -13.5], [6.8, -12.5], [-10, -22], [10, -22], [-5.8, 8.2]]) {
    makePineTree(g, tx, tz, 4.6 + R() * 1.4, '#42864b');
  }
  // Subtle FG framing bollards outside center sightline
  for (const [fx, fz] of [[-4.4, 6.4], [4.6, 6.7]]) {
    addMesh(g, new THREE.CylinderGeometry(0.14, 0.17, 1.05, 10), ironM, fx, 0.52, fz);
  }
  const birds = addBirds(g, R, 7, 17, 28);
  const dust = addAmbientDust(g, R, '#fff4da', 130, 24, 6);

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

// ---------- WORLD 2: desert_rail (dunes, stratified buttes, rounded cacti, instanced scatter) ----------
function buildDesertRail() {
  const g = new THREE.Group();
  const R = makeRand(202);
  const glowMats = [];
  const sandTx = getTexPair('sand_ripple', 22, 22);
  const rockTx = getTexPair('rock_strata', 2, 1);
  const woodTx = getTexPair('wood_planks', 1, 2);

  // Sculpted dune ground (completely flat in central stage r < 8!)
  const duneH = (x, z) => {
    const d = Math.hypot(x, z);
    const flat = clamp((d - 8.5) / 14.0);
    const k = flat * flat * (3 - 2 * flat);
    const railCut = clamp((Math.abs(z + 11.5) - 2.6) / 4.0);
    return k * railCut * (1.8 * Math.sin(x * 0.045 + z * 0.03) + 1.2 * Math.cos(x * 0.09 - z * 0.06) + 0.65 * Math.sin(z * 0.14));
  };
  const dGeo = new THREE.PlaneGeometry(300, 300, 72, 72);
  dGeo.rotateX(-Math.PI / 2);
  const dp = dGeo.attributes.position;
  const dCol = new Float32Array(dp.count * 3);
  const cLo = new THREE.Color('#d8a86a'), cHi = new THREE.Color('#f0ce92'), cTmp = new THREE.Color();
  for (let i = 0; i < dp.count; i++) {
    const x = dp.getX(i), z = dp.getZ(i) - 25;
    const y = duneH(x, z);
    dp.setXYZ(i, x, y, z);
    cTmp.copy(cLo).lerp(cHi, clamp((y + 1.5) / 5.0));
    dCol[i * 3] = cTmp.r; dCol[i * 3 + 1] = cTmp.g; dCol[i * 3 + 2] = cTmp.b;
  }
  dGeo.setAttribute('color', new THREE.BufferAttribute(dCol, 3));
  dGeo.computeVertexNormals();
  addMesh(g, dGeo, pbr('#ffffff', { map: sandTx.map, bumpMap: sandTx.bump, bumpScale: 0.055, rough: 0.92, vertexColors: true }), 0, 0, 0, { cast: false });

  // Multi-tier vertex-displaced stratified sandstone buttes/mesas (replaces flat orange cones!)
  const mesaMat = pbr('#ffffff', { map: rockTx.map, bumpMap: rockTx.bump, bumpScale: 0.12, rough: 0.88 });
  const makeButte = (mx, mz, mr, mh, seed) => {
    const bR = makeRand(seed);
    const bg = new THREE.Group(); bg.position.set(mx, 0, mz);
    const tiers = [
      [mr * 1.18, mr * 1.48, mh * 0.28, mh * 0.12],
      [mr * 0.78, mr * 1.10, mh * 0.56, mh * 0.42],
      [mr * 0.68, mr * 0.80, mh * 0.24, mh * 0.78],
    ];
    for (const [rt, rb, th, ty] of tiers) {
      const cg = new THREE.CylinderGeometry(rt, rb, th, 16, 4);
      const cp = cg.attributes.position;
      for (let i = 0; i < cp.count; i++) {
        const vx = cp.getX(i), vy = cp.getY(i), vz = cp.getZ(i);
        const ang = Math.atan2(vz, vx);
        const jag = 1 + 0.14 * Math.sin(ang * 3 + seed) + 0.08 * Math.cos(ang * 5 - vy * 0.4 + seed);
        cp.setX(i, vx * jag); cp.setZ(i, vz * jag);
      }
      cg.computeVertexNormals();
      addMesh(bg, cg, mesaMat, (bR() - 0.5) * mr * 0.12, ty - 0.3, (bR() - 0.5) * mr * 0.1, { cast: false });
    }
    // Base talus boulders
    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * Math.PI * 2 + bR() * 0.5;
      addMesh(bg, new THREE.DodecahedronGeometry(mr * (0.22 + bR() * 0.14), 1), mesaMat, Math.cos(a) * mr * 1.28, mr * 0.14, Math.sin(a) * mr * 1.1, { sy: 0.65, cast: false });
    }
    g.add(bg);
  };
  makeButte(-34, -64, 10, 17, 301);
  makeButte(32, -72, 12, 22, 307);
  makeButte(-58, -98, 19, 27, 313);
  makeButte(62, -112, 21, 29, 317);
  makeButte(-4, -124, 24, 21, 331);

  // Railroad set farther back at z = -11.5 so horizon stays open & cinematic
  const railZ = -11.5;
  addMesh(g, new THREE.BoxGeometry(220, 0.14, 2.8), pbr('#8a7e72', { map: getTexPair('cobble', 24, 2).map, rough: 0.94 }), 0, 0.06, railZ, { cast: false });
  const ties = [];
  for (let i = 0; i < 140; i++) ties.push({ x: -70 + i * 1.0, y: 0.14, z: railZ });
  scatterMesh(g, new THREE.BoxGeometry(0.24, 0.1, 2.1), pbr('#664024', { map: woodTx.map, rough: 0.9 }), ties);
  for (const rz of [-0.62, 0.62]) {
    addMesh(g, new THREE.BoxGeometry(220, 0.08, 0.09), pbr('#9ca3af', { rough: 0.35, metal: 0.72 }), 0, 0.22, railZ + rz, { cast: false });
  }

  // Telegraph poles behind rail
  const tops = [];
  const poleM = pbr('#5c3d28', { map: woodTx.map, rough: 0.88 });
  for (const x of [-42, -28, -14, 14, 28, 42]) {
    addMesh(g, new THREE.CylinderGeometry(0.08, 0.11, 5.2, 7), poleM, x, 2.6, railZ - 2.6);
    addMesh(g, new THREE.BoxGeometry(0.1, 0.12, 1.3), poleM, x, 4.95, railZ - 2.6);
    tops.push(V(x, 5.0, railZ - 2.6));
  }
  const wirePts = [];
  for (let i = 0; i + 1 < tops.length; i++) {
    for (let k = 0; k <= 6; k++) {
      const f = k / 6;
      wirePts.push(V(THREE.MathUtils.lerp(tops[i].x, tops[i + 1].x, f), tops[i].y - Math.sin(f * Math.PI) * 0.42, tops[i].z));
    }
  }
  g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(wirePts), new THREE.LineBasicMaterial({ color: '#3b2b22', transparent: true, opacity: 0.55 })));

  // Water tower
  const wt = new THREE.Group(); wt.position.set(13, 0, -17.5);
  for (const [lx, lz] of [[-0.9, -0.9], [0.9, -0.9], [-0.9, 0.9], [0.9, 0.9]]) {
    addMesh(wt, new THREE.CylinderGeometry(0.09, 0.11, 4.2, 6), poleM, lx, 2.1, lz);
  }
  addMesh(wt, new THREE.CylinderGeometry(1.42, 1.42, 2.15, 18), pbr('#966c48', { map: woodTx.map, rough: 0.84 }), 0, 5.0, 0);
  addMesh(wt, new THREE.ConeGeometry(1.58, 0.92, 18), pbr('#4e4038', { rough: 0.78, metal: 0.2 }), 0, 6.5, 0);
  g.add(wt);

  // Instanced rocks, scrub bushes, and dry grass tufts
  const rockList = [], scrubList = [], tuftList = [];
  for (let i = 0; i < 160; i++) {
    const x = (R() - 0.5) * 76, z = 12 - R() * 68;
    if (Math.abs(x) < 6.2 && z > -7.5 && z < 7.5) continue;
    if (Math.abs(z - railZ) < 2.4) continue;
    const s = 0.18 + Math.pow(R(), 2.2) * 0.9;
    rockList.push({ x, y: duneH(x, z) + s * 0.28, z, sx: s * 1.25, sy: s * 0.7, sz: s, ry: R() * 6.28, rx: R() * 0.5 });
  }
  scatterMesh(g, new THREE.DodecahedronGeometry(0.7, 0), pbr('#a87049', { map: rockTx.map, rough: 0.92 }), rockList);
  for (let i = 0; i < 140; i++) {
    const x = (R() - 0.5) * 66, z = 10 - R() * 58;
    if (Math.abs(x) < 6.0 && z > -7.0 && z < 7.0) continue;
    if (Math.abs(z - railZ) < 2.4) continue;
    const s = 0.35 + R() * 0.55;
    scrubList.push({ x, y: duneH(x, z) + s * 0.22, z, sx: s * 1.25, sy: s * 0.7, sz: s, ry: R() * 6.28 });
  }
  scatterMesh(g, new THREE.IcosahedronGeometry(0.55, 1), pbr('#6b8544', { rough: 0.95 }), scrubList);
  for (let i = 0; i < 200; i++) {
    const x = (R() - 0.5) * 44, z = 10 - R() * 44;
    if (Math.abs(x) < 5.5 && z > -6.5 && z < 6.5) continue;
    if (Math.abs(z - railZ) < 2.2) continue;
    const s = 0.65 + R() * 0.75;
    tuftList.push({ x, y: duneH(x, z) + 0.14 * s, z, sx: s, sy: s, sz: s, ry: R() * 6.28 });
  }
  scatterMesh(g, new THREE.ConeGeometry(0.14, 0.42, 4), pbr('#a49b55', { rough: 0.96 }), tuftList);

  // Rounded multi-arm saguaro cacti (with dome caps — NO flat-cut stubs!)
  const cactMat = pbr('#4b7d3e', { rough: 0.86 });
  for (let i = 0; i < 18; i++) {
    const cx = (R() - 0.5) * 58, cz = -15.5 - R() * 34;
    const cg = new THREE.Group(); cg.position.set(cx, duneH(cx, cz), cz);
    const ch = 1.7 + R() * 1.5;
    addMesh(cg, new THREE.CylinderGeometry(0.18, 0.22, ch, 10), cactMat, 0, ch / 2, 0);
    addMesh(cg, new THREE.SphereGeometry(0.18, 10, 8), cactMat, 0, ch, 0);
    for (const sd of (i % 3 === 0 ? [-1, 1] : [i % 2 ? 1 : -1])) {
      const ay = ch * (0.48 + 0.12 * (sd > 0 ? 1 : 0));
      addMesh(cg, new THREE.CylinderGeometry(0.11, 0.12, 0.58, 8), cactMat, sd * 0.34, ay, 0, { rz: -sd * Math.PI / 2 });
      addMesh(cg, new THREE.SphereGeometry(0.12, 8, 6), cactMat, sd * 0.58, ay, 0);
      addMesh(cg, new THREE.CylinderGeometry(0.11, 0.11, 0.72, 8), cactMat, sd * 0.58, ay + 0.36, 0);
      addMesh(cg, new THREE.SphereGeometry(0.11, 8, 6), cactMat, sd * 0.58, ay + 0.72, 0);
    }
    g.add(cg);
  }

  // Rolling vintage frontier steam train
  const train = new THREE.Group();
  train.position.set(-45, 0.26, railZ);
  const locoRed = pbr('#c4352b', { rough: 0.42, metal: 0.25 }), darkIron = pbr('#262a33', { rough: 0.38, metal: 0.65 }), brass = pbr('#e5b43c', { rough: 0.28, metal: 0.85 });
  addMesh(train, new RoundedBoxGeometry(6.8, 2.0, 2.5, 2, 0.16), darkIron, 0, 1.5, 0);
  addMesh(train, new RoundedBoxGeometry(2.6, 2.9, 2.6, 2, 0.12), locoRed, -2.5, 2.2, 0);
  addMesh(train, new THREE.CylinderGeometry(0.32, 0.24, 1.3, 12), darkIron, 2.3, 3.0, 0);
  const lampM = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 1.9, 1.0) });
  glowMats.push(lampM);
  addMesh(train, new THREE.CylinderGeometry(0.28, 0.28, 0.14, 14), lampM, 3.44, 2.1, 0, { rz: Math.PI / 2 });
  const wheels = [];
  for (const wx of [-2.4, -0.6, 1.1, 2.5]) {
    for (const wz of [-1.2, 1.2]) {
      const w = addMesh(train, new THREE.CylinderGeometry(0.5, 0.5, 0.18, 16), brass, wx, 0.5, wz, { rx: Math.PI / 2 });
      wheels.push(w);
    }
  }
  for (let c = 0; c < 3; c++) {
    const cx = -8.6 - c * 7.6;
    addMesh(train, new RoundedBoxGeometry(6.8, 2.45, 2.45, 2, 0.12), locoRed, cx, 1.95, 0);
    addMesh(train, new RoundedBoxGeometry(7.0, 0.25, 2.6, 2, 0.06), darkIron, cx, 3.25, 0);
    for (let wi = -2; wi <= 2; wi++) {
      addMesh(train, new THREE.BoxGeometry(0.85, 0.72, 2.5), new THREE.MeshBasicMaterial({ color: '#ffefbf' }), cx + wi * 1.25, 2.15, 0, { cast: false });
    }
  }
  const puffs = [];
  const pBaseMat = new THREE.MeshBasicMaterial({ color: '#f4eee4', transparent: true, opacity: 0.65, depthWrite: false });
  for (let k = 0; k < 14; k++) {
    const p = new THREE.Mesh(new THREE.IcosahedronGeometry(0.62, 1), pBaseMat.clone());
    p.visible = false; g.add(p); puffs.push(p);
  }
  g.add(train);

  // Foreground framing weathered fence post & rounded desert boulder outside center sightline
  addMesh(g, new THREE.CylinderGeometry(0.11, 0.14, 1.35, 8), poleM, -4.6, 0.67, 6.2);
  addMesh(g, new THREE.DodecahedronGeometry(0.62, 1), pbr('#a87049', { map: rockTx.map, rough: 0.92 }), 4.6, 0.34, 6.4, { sx: 1.2, sy: 0.72, sz: 0.9 });

  const birds = addBirds(g, R, 6, 18, 34);
  const dust = addAmbientDust(g, R, '#ffdca8', 140, 24, 6);

  return {
    group: g, glowMats, train,
    update(t, opts = {}) {
      const tx = opts.trainX != null ? opts.trainX : (((t * 7.5) % 120) - 60);
      train.visible = opts.showTrain !== false;
      train.position.x = tx;
      wheels.forEach(w => { w.rotation.y = -tx * 2.0; });
      puffs.forEach((p, i) => {
        const ph = ((t * 1.1 + i / 14) % 1);
        p.visible = train.visible;
        p.position.set(tx + 2.3 - ph * 9.5, 3.85 + ph * 4.2, railZ + Math.sin(t * 2 + i) * 0.35);
        p.scale.setScalar(0.45 + ph * 1.85);
        p.material.opacity = 0.6 * (1 - ph);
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

// ---------- WORLD 3: harbor_dock (textured waves, solid pier, bollards, soft feathered beam!) ----------
function buildHarborDock() {
  const g = new THREE.Group();
  const R = makeRand(303);
  const glowMats = [];
  const plankTx = getTexPair('wood_planks', 4, 6);
  const crateTx = getTexPair('crate_wood', 1, 1);
  const waterTx = getTexPair('water', 16, 16);
  const rockTx = getTexPair('rock_strata', 2, 1);

  // Scrolling textured ocean plane + shoreline surf foam
  const seaMat = pbr('#ffffff', { map: waterTx.map, bumpMap: waterTx.bump, bumpScale: 0.08, rough: 0.24, metal: 0.18 });
  addMesh(g, new THREE.PlaneGeometry(360, 360), seaMat, 0, -0.95, -35, { rx: -Math.PI / 2, cast: false });
  const surfTex = makeCanvasTex(256, 64, (c) => {
    c.clearRect(0, 0, 256, 64);
    const gr = c.createLinearGradient(0, 0, 0, 64);
    gr.addColorStop(0, 'rgba(235,248,255,0.0)'); gr.addColorStop(0.5, 'rgba(235,248,255,0.68)'); gr.addColorStop(1, 'rgba(235,248,255,0.0)');
    c.fillStyle = gr; c.fillRect(0, 0, 256, 64);
  });
  const surf = addMesh(g, new THREE.PlaneGeometry(38, 4.5), new THREE.MeshBasicMaterial({ map: surfTex, transparent: true, opacity: 0.72, depthWrite: false }), 0, -0.90, -11.8, { rx: -Math.PI / 2, cast: false });

  // Solid wooden plank pier with thick structural skirt + pilings plunging into sea
  const pierMat = pbr('#ffffff', { map: plankTx.map, bumpMap: plankTx.bump, bumpScale: 0.045, rough: 0.80 });
  addMesh(g, new RoundedBoxGeometry(15.6, 0.42, 22.4, 2, 0.05), pierMat, 0, -0.21, 1.0, { cast: false });
  const beamM = pbr('#4a311e', { map: plankTx.map, rough: 0.88 });
  addMesh(g, new THREE.BoxGeometry(15.2, 0.82, 22.0), beamM, 0, -0.78, 1.0, { cast: false });
  for (const px of [-7.1, 7.1]) {
    for (const pz of [9.5, 4.5, -0.5, -5.5, -9.2]) {
      addMesh(g, new THREE.CylinderGeometry(0.28, 0.30, 3.0, 12), beamM, px, 0.02, pz);
      addMesh(g, new THREE.TorusGeometry(0.30, 0.05, 6, 16), pbr('#c9a66b', { rough: 0.92 }), px, 0.65, pz, { rx: Math.PI / 2 });
    }
    // Side cap rails
    addMesh(g, new THREE.BoxGeometry(0.18, 0.14, 19.0), pbr('#6e482b', { map: plankTx.map, rough: 0.82 }), px, 1.02, 0.2);
  }
  // Stacked slatted cargo crates + iron-hooped barrels + coiled rope on outer deck (center clear!)
  const crates = [
    [-5.3, -7.2, 1.25, '#c98842', 0.12], [-4.5, -8.6, 0.96, '#487ea6', -0.2],
    [5.2, -7.6, 1.18, '#b55042', 0.18], [-6.0, -5.6, 0.85, '#c98842', 0.35],
  ];
  for (const [cx, cz, s, col, ry] of crates) {
    addMesh(g, new RoundedBoxGeometry(s, s * 0.88, s, 2, 0.04), pbr(col, { map: crateTx.map, bumpMap: crateTx.bump, bumpScale: 0.045, rough: 0.80 }), cx, s * 0.44, cz, { ry });
  }
  const barrelM = pbr('#7a4b29', { map: plankTx.map, rough: 0.78 });
  const ironM = pbr('#2d3138', { rough: 0.42, metal: 0.72 });
  for (const [bx, bz] of [[5.6, -5.8], [6.2, -4.9], [-5.8, -3.2]]) {
    const bg = new THREE.Group(); bg.position.set(bx, 0, bz);
    addMesh(bg, new THREE.CylinderGeometry(0.42, 0.38, 1.08, 14), barrelM, 0, 0.54, 0);
    for (const ry of [0.22, 0.86]) addMesh(bg, new THREE.TorusGeometry(0.41, 0.032, 6, 16), ironM, 0, ry, 0, { rx: Math.PI / 2 });
    g.add(bg);
  }
  // Dock lantern post (back-left) for moody night/sunset warm bounce
  const postG = new THREE.Group(); postG.position.set(-5.6, 0, -5.2);
  addMesh(postG, new THREE.CylinderGeometry(0.08, 0.11, 3.6, 8), ironM, 0, 1.8, 0);
  addMesh(postG, new THREE.BoxGeometry(0.8, 0.08, 0.08), ironM, 0.35, 3.45, 0);
  const dBulbM = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 1.85, 1.0) });
  glowMats.push(dBulbM);
  addMesh(postG, new THREE.SphereGeometry(0.18, 12, 8), dBulbM, 0.68, 3.18, 0, { cast: false });
  const dLight = new THREE.PointLight('#ffca78', 3.4, 14, 1.6);
  dLight.position.set(0.68, 3.0, 0); postG.add(dLight);
  g.add(postG);

  // Foreground framing bollards + rope coil (outside center sightline!)
  addMesh(g, new THREE.CylinderGeometry(0.24, 0.28, 1.15, 12), beamM, -4.4, 0.55, 6.4);
  addMesh(g, new THREE.TorusGeometry(0.32, 0.06, 8, 18), pbr('#c9a66b', { rough: 0.92 }), -4.4, 0.14, 6.4, { rx: Math.PI / 2 });
  addMesh(g, new THREE.CylinderGeometry(0.24, 0.28, 1.15, 12), beamM, 4.6, 0.55, 6.6);
  // Life ring leaning on right bollard
  addMesh(g, new THREE.TorusGeometry(0.34, 0.09, 10, 20), pbr('#e04638', { rough: 0.6 }), 4.35, 0.42, 6.5, { ry: -0.55 });

  // Distant coastal headlands along horizon so ocean isn't a bare horizontal stripe
  const headlandM = pbr('#4a6e7c', { bumpMap: rockTx.bump, bumpScale: 0.04, rough: 0.94 });
  for (const [hx, hz, sx, sy, sz] of [[-58, -110, 38, 14, 18], [52, -125, 42, 16, 20], [-14, -145, 50, 10, 16]]) {
    addMesh(g, new THREE.SphereGeometry(1, 16, 10), headlandM, hx, -1.8, hz, { sx, sy, sz, cast: false });
  }

  // Upgraded red & white lighthouse + rocky outcrop + SOFT FEATHERED volumetric beam cone!
  const lh = new THREE.Group(); lh.position.set(14, -0.75, -24);
  addMesh(lh, new THREE.CylinderGeometry(4.4, 5.8, 2.2, 14), pbr('#7a7267', { map: rockTx.map, bumpMap: rockTx.bump, bumpScale: 0.09, rough: 0.92 }), 0, 0.6, 0);
  for (let i = 0; i < 6; i++) {
    const col = i % 2 ? '#c9382e' : '#f5f1e8';
    addMesh(lh, new THREE.CylinderGeometry(2.05 - i * 0.16, 2.22 - i * 0.16, 1.95, 22), pbr(col, { rough: 0.72 }), 0, 2.55 + i * 1.92, 0);
  }
  addMesh(lh, new THREE.CylinderGeometry(1.62, 1.55, 0.25, 20), ironM, 0, 13.3, 0);
  const lanternMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 2.2, 1.3) });
  glowMats.push(lanternMat);
  addMesh(lh, new THREE.CylinderGeometry(1.08, 1.08, 1.45, 16), lanternMat, 0, 14.1, 0, { cast: false });
  addMesh(lh, new THREE.ConeGeometry(1.52, 1.45, 18), ironM, 0, 15.45, 0);
  const beamGroup = new THREE.Group(); beamGroup.position.set(0, 14.1, 0);
  // Custom feathered volumetric cone shader (replaces razor-sharp triangle!)
  const beamMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    uniforms: { uColor: { value: new THREE.Color('#fff2ab') }, uOpacity: { value: 0.0 } },
    vertexShader: `varying vec2 vUv; varying vec3 vN; varying vec3 vV;
      void main(){ vUv = uv; vN = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform vec3 uColor; uniform float uOpacity; varying vec2 vUv; varying vec3 vN; varying vec3 vV;
      void main(){
        float distFade = pow(max(0.0, vUv.y), 1.8) * smoothstep(1.0, 0.93, vUv.y);
        float edgeFade = pow(abs(dot(normalize(vN), normalize(vV))), 1.9);
        float a = uOpacity * distFade * edgeFade * 2.1;
        gl_FragColor = vec4(uColor, a);
      }`,
  });
  Object.defineProperty(beamMat, 'opacity', {
    get: () => beamMat.uniforms.uOpacity.value,
    set: (v) => { beamMat.uniforms.uOpacity.value = v; },
    configurable: true,
  });
  beamMat.userData = { beamFade: true };
  glowMats.push(beamMat);
  const beam = new THREE.Mesh(new THREE.ConeGeometry(4.2, 28, 24, 1, true), beamMat);
  beam.rotation.z = -Math.PI / 2; beam.position.x = -14; beamGroup.add(beam);
  lh.add(beamGroup);
  g.add(lh);

  // Upgraded fishing boat bobbing gently beside pier
  const boat = new THREE.Group(); boat.position.set(-9.0, -0.32, -13.5); boat.rotation.y = 0.28;
  addMesh(boat, new RoundedBoxGeometry(2.5, 0.95, 5.6, 3, 0.28), pbr('#d44935', { rough: 0.56 }), 0, 0.22, 0);
  addMesh(boat, new RoundedBoxGeometry(2.62, 0.16, 5.72, 2, 0.05), pbr('#f5f1e8', { rough: 0.72 }), 0, 0.65, 0);
  addMesh(boat, new RoundedBoxGeometry(1.65, 1.4, 1.8, 2, 0.1), pbr('#f5f1e8', { rough: 0.74 }), 0, 1.32, -0.55);
  addMesh(boat, new THREE.BoxGeometry(1.25, 0.58, 0.08), pbr('#2b4a62', { rough: 0.15, metal: 0.4 }), 0, 1.48, 0.36);
  addMesh(boat, new THREE.CylinderGeometry(0.08, 0.11, 4.1, 8), pbr('#6e482b', { map: plankTx.map, rough: 0.84 }), 0, 2.55, 0.85);
  addMesh(boat, new THREE.CylinderGeometry(0.05, 0.05, 2.8, 7), pbr('#6e482b', { rough: 0.84 }), 0, 3.0, 2.0, { rx: 1.25 });
  g.add(boat);

  const birds = addBirds(g, R, 9, 13, 24);
  const dust = addAmbientDust(g, R, '#e0f4ff', 100, 22, 5);
  return {
    group: g, glowMats,
    update(t) {
      waterTx.map.offset.x = t * 0.018;
      waterTx.map.offset.y = Math.sin(t * 0.35) * 0.012;
      waterTx.bump.offset.x = t * 0.018;
      boat.position.y = -0.32 + Math.sin(t * 1.9) * 0.14;
      boat.rotation.z = Math.sin(t * 1.3) * 0.05;
      beamGroup.rotation.y = t * 0.72;
      surf.position.z = -11.8 + Math.sin(t * 1.5) * 0.65;
      dLight.intensity = 3.2 + Math.sin(t * 4.5) * 0.25;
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
function buildForestCamp() {
  const g = new THREE.Group();
  const R = makeRand(404);
  const glowMats = [];
  const grassTx = getTexPair('grass', 20, 20);
  const sandTx = getTexPair('sand_ripple', 4, 4);
  const woodTx = getTexPair('wood_planks', 2, 1);

  addMesh(g, new THREE.PlaneGeometry(240, 240), pbr('#ffffff', { map: grassTx.map, bumpMap: grassTx.bump, bumpScale: 0.04, rough: 0.94 }), 0, 0, -10, { rx: -Math.PI / 2, cast: false });
  addMesh(g, new THREE.CircleGeometry(6.8, 32), pbr('#b38f62', { map: sandTx.map, rough: 0.96 }), 0, 0.004, -1.2, { rx: -Math.PI / 2, cast: false });

  const trees = [];
  for (let i = 0; i < 42; i++) {
    const a = (i / 42) * Math.PI * 2 + R() * 0.14;
    const dist = 10.5 + R() * 24;
    const tx = Math.sin(a) * dist, tz = -2 + Math.cos(a) * dist;
    if (tz > 7 && Math.abs(tx) < 7) continue;
    trees.push(makePineTree(g, tx, tz, 5.2 + R() * 3.8, ['#2c6b42', '#357848', '#23593a', '#42854d'][i % 4]));
  }

  // Instanced mossy rocks & fern/grass tufts
  const rockList = [], tuftList = [];
  for (let i = 0; i < 120; i++) {
    const a = R() * Math.PI * 2, d = 7.4 + R() * 22;
    const s = 0.18 + R() * 0.55;
    rockList.push({ x: Math.sin(a) * d, y: s * 0.25, z: Math.cos(a) * d - 2, sx: s * 1.2, sy: s * 0.72, sz: s, ry: R() * 6.28 });
  }
  scatterMesh(g, new THREE.DodecahedronGeometry(0.65, 0), pbr('#7c7872', { rough: 0.92 }), rockList);
  for (let i = 0; i < 180; i++) {
    const a = R() * Math.PI * 2, d = 6.8 + R() * 18;
    const s = 0.6 + R() * 0.85;
    tuftList.push({ x: Math.sin(a) * d, y: 0.18 * s, z: Math.cos(a) * d - 2, sx: s, sy: s, sz: s, ry: R() * 6.28 });
  }
  scatterMesh(g, new THREE.ConeGeometry(0.18, 0.48, 4), pbr('#3e7a40', { rough: 0.95 }), tuftList);

  const tent = new THREE.Group(); tent.position.set(-4.8, 0, -6.2); tent.rotation.y = 0.55;
  addMesh(tent, new THREE.ConeGeometry(2.35, 2.55, 4), pbr('#de8435', { rough: 0.88 }), 0, 1.27, 0, { ry: Math.PI / 4 });
  addMesh(tent, new THREE.BoxGeometry(0.9, 1.25, 0.12), pbr('#261a12', { rough: 0.95 }), 0, 0.62, 1.35, { cast: false });
  g.add(tent);

  const fire = new THREE.Group(); fire.position.set(-2.9, 0, -7.8);
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    addMesh(fire, new THREE.DodecahedronGeometry(0.19), pbr('#736f69', { rough: 0.92 }), Math.cos(a) * 0.46, 0.12, Math.sin(a) * 0.46);
  }
  const flames = [];
  for (let k = 0; k < 4; k++) {
    const fm = new THREE.MeshBasicMaterial({ color: new THREE.Color(k % 2 ? 2.4 : 2.0, k % 2 ? 1.15 : 0.6, 0.18) });
    glowMats.push(fm);
    flames.push(addMesh(fire, new THREE.ConeGeometry(0.16, 0.65 + k * 0.08, 7), fm, (k - 1.5) * 0.08, 0.36, 0, { cast: false }));
  }
  const fireLight = new THREE.PointLight('#ff9b42', 4.6, 15, 1.6);
  fireLight.position.set(0, 1.2, 0); fire.add(fireLight);
  g.add(fire);

  addMesh(g, new THREE.CylinderGeometry(0.22, 0.22, 2.25, 10), pbr('#6e492e', { map: woodTx.map, rough: 0.86 }), 4.1, 0.22, -8.8, { rz: Math.PI / 2, ry: 0.22 });
  // Foreground framing trunk edge
  addMesh(g, new THREE.CylinderGeometry(0.32, 0.42, 4.5, 9), pbr('#5b3b24', { map: woodTx.map, rough: 0.92 }), -4.9, 2.2, 6.5);

  const smokes = [];
  const smokeBase = new THREE.MeshBasicMaterial({ color: '#ece7df', transparent: true, opacity: 0.4, depthWrite: false });
  for (let i = 0; i < 8; i++) {
    const s = new THREE.Mesh(new THREE.IcosahedronGeometry(0.25, 1), smokeBase.clone());
    g.add(s); smokes.push(s);
  }
  const fireflies = addAmbientDust(g, R, '#ffe866', 120, 22, 5.5);

  return {
    group: g, glowMats,
    update(t) {
      flames.forEach((f, i) => { f.scale.y = 0.8 + Math.sin(t * 14 + i * 1.9) * 0.25; f.rotation.z = Math.sin(t * 9 + i) * 0.15; });
      fireLight.intensity = 4.2 + Math.sin(t * 11) * 0.8;
      smokes.forEach((s, i) => {
        const ph = ((t * 0.45 + i / 8) % 1);
        s.position.set(-2.9 + Math.sin(t + i) * 0.28, 0.8 + ph * 4.5, -7.8);
        s.scale.setScalar(0.6 + ph * 2.2);
        s.material.opacity = 0.38 * (1 - ph);
      });
      trees.forEach((tr, i) => { tr.rotation.z = Math.sin(t * 1.1 + i * 0.7) * 0.014; });
      fireflies.rotation.y = t * 0.06;
    },
  };
}

// ---------- WORLD 5: city_rooftop ----------
function buildCityRooftop() {
  const g = new THREE.Group();
  const R = makeRand(505);
  const glowMats = [];
  const concTx = getTexPair('concrete', 6, 6);
  const woodTx = getTexPair('wood_planks', 1, 2);

  addMesh(g, new THREE.BoxGeometry(16, 28, 16), pbr('#ffffff', { map: concTx.map, bumpMap: concTx.bump, bumpScale: 0.05, rough: 0.88 }), 0, -14, -1.5, { cast: false });
  const parM = pbr('#8e4636', { bumpMap: concTx.bump, bumpScale: 0.04, rough: 0.86 });
  const capM = pbr('#bdb6aa', { rough: 0.78 });
  addMesh(g, new THREE.BoxGeometry(16.6, 0.9, 0.55), parM, 0, 0.45, -9.2);
  addMesh(g, new THREE.BoxGeometry(16.8, 0.14, 0.72), capM, 0, 0.94, -9.2);
  for (const sx of [-8.0, 8.0]) {
    addMesh(g, new THREE.BoxGeometry(0.55, 0.9, 16.4), parM, sx, 0.45, -1.5);
    addMesh(g, new THREE.BoxGeometry(0.72, 0.14, 16.6), capM, sx, 0.94, -1.5);
  }

  addMesh(g, new RoundedBoxGeometry(1.9, 1.3, 1.5, 2, 0.08), pbr('#98a0ac', { rough: 0.48, metal: 0.55 }), -5.4, 0.65, -6.2);
  // Water tower silhouette behind parapet
  const wt = new THREE.Group(); wt.position.set(5.4, 0, -7.2);
  for (const [lx, lz] of [[-0.6, -0.6], [0.6, -0.6], [-0.6, 0.6], [0.6, 0.6]]) addMesh(wt, new THREE.CylinderGeometry(0.06, 0.07, 2.2, 6), pbr('#343840', { metal: 0.6 }), lx, 1.1, lz);
  addMesh(wt, new THREE.CylinderGeometry(1.05, 1.05, 1.7, 16), pbr('#7d5a3e', { map: woodTx.map, rough: 0.84 }), 0, 2.95, 0);
  addMesh(wt, new THREE.ConeGeometry(1.18, 0.75, 16), pbr('#3a3e46', { rough: 0.65, metal: 0.4 }), 0, 4.15, 0);
  g.add(wt);

  const bulbMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.9, 1.45, 0.85) });
  glowMats.push(bulbMat);
  const wirePts = [];
  for (let i = -5; i <= 5; i++) {
    const wy = 3.5 + (i * i) * 0.032;
    wirePts.push(V(i * 1.4, wy + 0.08, -8.8));
    addMesh(g, new THREE.SphereGeometry(0.11, 10, 8), bulbMat, i * 1.4, wy, -8.8, { cast: false });
  }
  g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(wirePts), new THREE.LineBasicMaterial({ color: '#1e1f26' })));

  const winTex = makeCanvasTex(256, 512, (c) => {
    c.fillStyle = '#20283a'; c.fillRect(0, 0, 256, 512);
    for (let y = 18; y < 496; y += 36) {
      for (let x = 16; x < 240; x += 38) {
        if (R() > 0.30) { c.fillStyle = R() > 0.3 ? '#ffd98a' : '#9cd2ff'; c.fillRect(x, y, 22, 22); }
      }
    }
  });
  const bMat = new THREE.MeshBasicMaterial({ map: winTex });
  glowMats.push(bMat);
  for (let i = 0; i < 26; i++) {
    const a = (i / 26) * Math.PI * 2;
    if (a > -0.4 && a < 0.4) continue;
    const dist = 28 + R() * 34;
    const h = 24 + R() * 44, w = 6 + R() * 6;
    const bx = Math.sin(a) * dist, bz = -10 + Math.cos(a) * dist;
    if (bz > 12) continue;
    addMesh(g, new THREE.BoxGeometry(w, h, w), pbr(['#2e374b', '#384359', '#424e66'][i % 3], { rough: 0.72 }), bx, h / 2 - 22, bz, { cast: false });
    addMesh(g, new THREE.PlaneGeometry(w * 0.92, h * 0.9), bMat, bx, h / 2 - 22, bz + w / 2 + 0.05, { cast: false });
  }

  // Foreground vent box silhouette outside center sightline
  addMesh(g, new RoundedBoxGeometry(1.1, 0.72, 1.0, 2, 0.06), pbr('#646b77', { rough: 0.55, metal: 0.5 }), 4.7, 0.36, 6.4);

  const traffics = [];
  for (let i = 0; i < 12; i++) {
    const tm = new THREE.MeshBasicMaterial({ color: i % 2 ? '#ff5555' : '#fff0a0' });
    const car = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.22, 1.4), tm);
    car.position.set((i - 6) * 4.5, -14, -18 - (i % 3) * 4);
    g.add(car); traffics.push(car);
  }
  const dust = addAmbientDust(g, R, '#c7e3ff', 110, 24, 7);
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
function buildWorkshopLab() {
  const g = new THREE.Group();
  const R = makeRand(606);
  const glowMats = [];
  const floorTx = getTexPair('wood_planks', 5, 5);
  const wallBump = getTexPair('concrete', 3, 2).bump;

  addMesh(g, new THREE.PlaneGeometry(32, 26), pbr('#ffffff', { map: floorTx.map, bumpMap: floorTx.bump, bumpScale: 0.04, rough: 0.68 }), 0, 0, -3, { rx: -Math.PI / 2, cast: false });
  addMesh(g, new THREE.BoxGeometry(26, 9, 0.4), pbr('#446f6a', { bumpMap: wallBump, bumpScale: 0.02, rough: 0.88 }), 0, 4.5, -11, { cast: false });
  addMesh(g, new THREE.BoxGeometry(26, 1.25, 0.48), pbr('#6e482b', { map: floorTx.map, rough: 0.78 }), 0, 0.62, -10.9, { cast: false });
  for (const sx of [-13, 13]) {
    addMesh(g, new THREE.BoxGeometry(0.4, 9, 24), pbr('#a37f59', { rough: 0.86 }), sx, 4.5, -1, { cast: false });
  }
  addMesh(g, new THREE.BoxGeometry(26, 0.3, 24), pbr('#ece5d8', { rough: 0.92 }), 0, 9, -1, { cast: false });

  // Windows + soft feathered additive light shafts
  const winMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.0, 0.94, 0.82) });
  glowMats.push(winMat);
  const shaftTex = makeCanvasTex(64, 256, (c) => {
    const gr = c.createLinearGradient(0, 0, 0, 256);
    gr.addColorStop(0, 'rgba(255,232,182,0.52)'); gr.addColorStop(0.55, 'rgba(255,222,165,0.18)'); gr.addColorStop(1, 'rgba(255,216,155,0.0)');
    c.fillStyle = gr; c.fillRect(0, 0, 64, 256);
  });
  const shaftMat = new THREE.MeshBasicMaterial({ map: shaftTex, transparent: true, opacity: 0.36, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
  for (const wx of [-5.2, 5.2]) {
    addMesh(g, new THREE.BoxGeometry(2.8, 4.0, 0.08), winMat, wx, 4.4, -10.75, { cast: false });
    addMesh(g, new THREE.BoxGeometry(3.1, 0.22, 0.18), pbr('#f2ece1'), wx, 6.4, -10.7, { cast: false });
    addMesh(g, new THREE.BoxGeometry(0.1, 4.0, 0.14), pbr('#f2ece1'), wx, 4.4, -10.7, { cast: false });
    addMesh(g, new THREE.BoxGeometry(2.8, 0.1, 0.14), pbr('#f2ece1'), wx, 4.4, -10.7, { cast: false });
    const sh = new THREE.Mesh(new THREE.PlaneGeometry(3.0, 8.5), shaftMat);
    sh.position.set(wx + 0.8, 3.0, -7.2); sh.rotation.set(-0.55, 0.15, -0.2); g.add(sh);
  }

  const bulbM = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.0, 1.65, 1.0) });
  glowMats.push(bulbM);
  for (const lx of [-3.6, 0, 3.6]) {
    addMesh(g, new THREE.CylinderGeometry(0.03, 0.03, 2.2, 6), pbr('#262220', { metal: 0.6 }), lx, 7.8, -4.5, { cast: false });
    addMesh(g, new THREE.ConeGeometry(0.55, 0.4, 16), pbr('#2e363c', { rough: 0.42, metal: 0.65 }), lx, 6.6, -4.5);
    addMesh(g, new THREE.SphereGeometry(0.16, 10, 8), bulbM, lx, 6.38, -4.5, { cast: false });
  }

  const bench = new THREE.Group(); bench.position.set(0, 0, -7.8);
  addMesh(bench, new RoundedBoxGeometry(5.8, 0.22, 1.7, 2, 0.04), pbr('#8f5d38', { map: floorTx.map, bumpMap: floorTx.bump, bumpScale: 0.03, rough: 0.72 }), 0, 1.05, 0);
  for (const bx of [-2.5, 2.5]) addMesh(bench, new THREE.BoxGeometry(0.24, 1.05, 1.4), pbr('#3a3028', { rough: 0.78 }), bx, 0.52, 0);
  const orbMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 1.75, 2.4) });
  glowMats.push(orbMat);
  const orb = addMesh(bench, new THREE.IcosahedronGeometry(0.42, 2), orbMat, 0, 2.0, 0, { cast: false });
  const ring = addMesh(bench, new THREE.TorusGeometry(0.72, 0.048, 8, 28), pbr('#eab638', { rough: 0.28, metal: 0.85 }), 0, 2.0, 0);
  g.add(bench);

  for (const bx of [-8.8, 8.8]) {
    addMesh(g, new RoundedBoxGeometry(2.8, 4.6, 0.9, 2, 0.05), pbr('#6b472d', { map: floorTx.map, rough: 0.82 }), bx, 2.3, -10.3);
    for (let r = 0; r < 4; r++) for (let b = 0; b < 5; b++) {
      addMesh(g, new THREE.BoxGeometry(0.35, 0.65, 0.5), pbr(['#c94038', '#3870a8', '#e0b03c', '#3c8a58', '#8052a8'][(r + b) % 5], { rough: 0.78 }), bx - 0.9 + b * 0.45, 0.8 + r * 1.05, -10.1, { cast: false });
    }
  }
  const dust = addAmbientDust(g, R, '#ffe8b8', 130, 18, 6);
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

// ---------- 29 Grounded Composite PBR Story Props (16 legacy + 13 hero recipes) ----------
export function buildStoryProp(kind, toon, color = '#d98a38') {
  const g = new THREE.Group();
  const c = pbr(color, { rough: 0.62, metal: 0.08 });
  g.userData.tintMats = [c];
  const ironM = pbr('#2d3138', { rough: 0.40, metal: 0.76 });
  const goldM = pbr('#facc15', { rough: 0.24, metal: 0.86 });
  const woodTx = getTexPair('wood_planks', 1, 1);
  const crateTx = getTexPair('crate_wood', 1, 1);

  if (kind === 'crate') {
    const cm = pbr(color, { map: crateTx.map, bumpMap: crateTx.bump, bumpScale: 0.05, rough: 0.82 });
    g.userData.tintMats = [cm];
    addMesh(g, new RoundedBoxGeometry(0.86, 0.76, 0.86, 2, 0.04), cm, 0, 0.38, 0);
  } else if (kind === 'barrel') {
    const bm = pbr(color, { map: woodTx.map, bumpMap: woodTx.bump, bumpScale: 0.03, rough: 0.78 });
    g.userData.tintMats = [bm];
    addMesh(g, new THREE.CylinderGeometry(0.42, 0.39, 1.12, 16), bm, 0, 0.56, 0);
    for (const ry of [0.20, 0.90]) addMesh(g, new THREE.TorusGeometry(0.42, 0.035, 8, 20), ironM, 0, ry, 0, { rx: Math.PI / 2 });
    // Optional open water-barrel collar & surface (hidden unless an ice_block floats in this barrel!)
    const collarMat = pbr(color, { map: woodTx.map, rough: 0.78, side: THREE.DoubleSide });
    const rimCollar = addMesh(g, new THREE.CylinderGeometry(0.425, 0.42, 0.16, 18, 1, true), collarMat, 0, 1.18, 0);
    const rimLip = addMesh(g, new THREE.TorusGeometry(0.415, 0.026, 8, 22), ironM, 0, 1.255, 0, { rx: Math.PI / 2 });
    const innerWell = addMesh(g, new THREE.CircleGeometry(0.405, 22), pbr('#1c3c52', { rough: 0.9 }), 0, 1.132, 0, { rx: -Math.PI / 2, cast: false });
    const waterMat = new THREE.MeshStandardMaterial({
      color: '#4eb8eb', map: getTexPair('water', 1, 1).map,
      roughness: 0.10, metalness: 0.14, transparent: true, opacity: 0.80,
      depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    });
    const waterTop = addMesh(g, new THREE.CircleGeometry(0.40, 22), waterMat, 0, 1.21, 0, { rx: -Math.PI / 2, cast: false });
    waterTop.renderOrder = 2;
    const waterParts = [rimCollar, rimLip, innerWell, waterTop];
    waterParts.forEach(m => { m.visible = false; });
    g.userData.waterParts = waterParts;
    g.userData.waterLineY = 1.21;
    g.userData.closedHeight = 1.12;
    g.userData.tintMats.push(collarMat);
  } else if (kind === 'coin_stack') {
    g.userData.tintMats = [goldM];
    const stacks = [[-0.24, -0.06, 5], [0.2, -0.14, 3], [0.06, 0.2, 4]];
    for (const [sx, sz, n] of stacks) {
      for (let i = 0; i < n; i++) addMesh(g, new THREE.CylinderGeometry(0.17, 0.17, 0.062, 20), goldM, sx, 0.031 + i * 0.065, sz);
    }
  } else if (kind === 'gold_pile') {
    g.userData.tintMats = [goldM];
    for (let i = 0; i < 6; i++) addMesh(g, new RoundedBoxGeometry(0.55, 0.20, 0.28, 2, 0.03), goldM, (i % 3 - 1) * 0.32, 0.10 + Math.floor(i / 3) * 0.21, (i % 2 - 0.5) * 0.25);
  } else if (kind === 'sack') {
    addMesh(g, new THREE.SphereGeometry(0.46, 16, 12), c, 0, 0.40, 0, { sx: 1, sy: 0.86, sz: 0.95 });
    addMesh(g, new THREE.TorusGeometry(0.18, 0.038, 8, 16), pbr('#6e4a2b', { rough: 0.92 }), 0, 0.72, 0, { rx: Math.PI / 2 });
    addMesh(g, new THREE.ConeGeometry(0.24, 0.32, 12), c, 0, 0.86, 0, { rx: Math.PI });
  } else if (kind === 'trophy') {
    g.userData.tintMats = [goldM];
    addMesh(g, new THREE.BoxGeometry(0.58, 0.22, 0.58), pbr('#2a1d14', { rough: 0.65 }), 0, 0.11, 0);
    addMesh(g, new THREE.CylinderGeometry(0.10, 0.18, 0.36, 14), goldM, 0, 0.40, 0);
    addMesh(g, new THREE.CylinderGeometry(0.42, 0.20, 0.58, 18), goldM, 0, 0.86, 0);
    for (const sd of [-1, 1]) addMesh(g, new THREE.TorusGeometry(0.16, 0.032, 8, 16, Math.PI), goldM, sd * 0.36, 0.90, 0, { rz: sd * Math.PI / 2 });
  } else if (kind === 'bomb_timer') {
    addMesh(g, new THREE.SphereGeometry(0.45, 18, 14), ironM, 0, 0.45, 0);
    addMesh(g, new THREE.CylinderGeometry(0.10, 0.12, 0.22, 10), ironM, 0, 0.90, 0);
    addMesh(g, new THREE.CylinderGeometry(0.035, 0.035, 0.24, 8), pbr('#d9b67e', { rough: 0.9 }), 0, 1.08, 0, { rz: 0.35 });
    addMesh(g, new THREE.SphereGeometry(0.10, 10, 8), new THREE.MeshBasicMaterial({ color: '#ffdf48' }), 0.06, 1.22, 0, { cast: false });
  } else if (kind === 'chest') {
    const wm = pbr('#7c4a26', { map: woodTx.map, rough: 0.76 });
    addMesh(g, new RoundedBoxGeometry(1.16, 0.68, 0.76, 2, 0.05), wm, 0, 0.34, 0);
    addMesh(g, new THREE.CylinderGeometry(0.38, 0.38, 1.16, 14, 1, false, 0, Math.PI), wm, 0, 0.64, 0, { rz: Math.PI / 2 });
    addMesh(g, new THREE.BoxGeometry(1.20, 0.12, 0.80), goldM, 0, 0.64, 0);
    addMesh(g, new THREE.BoxGeometry(0.16, 0.18, 0.08), goldM, 0, 0.56, 0.40);
  } else if (kind === 'flask') {
    const glassM = pbr('#d9f3ff', { rough: 0.08, metal: 0.05, transparent: true, opacity: 0.45, depthWrite: false });
    addMesh(g, new THREE.SphereGeometry(0.34, 18, 14), c, 0, 0.36, 0);
    addMesh(g, new THREE.SphereGeometry(0.43, 18, 14), glassM, 0, 0.43, 0, { cast: false });
    addMesh(g, new THREE.CylinderGeometry(0.12, 0.16, 0.48, 14), glassM, 0, 0.94, 0, { cast: false });
    addMesh(g, new THREE.CylinderGeometry(0.11, 0.09, 0.14, 12), pbr('#a8794b', { rough: 0.9 }), 0, 1.22, 0);
  } else if (kind === 'anvil') {
    addMesh(g, new THREE.BoxGeometry(0.86, 0.28, 0.52), ironM, 0, 0.14, 0);
    addMesh(g, new THREE.BoxGeometry(0.56, 0.22, 0.38), ironM, 0, 0.38, 0);
    addMesh(g, new THREE.BoxGeometry(1.12, 0.30, 0.42), ironM, 0.06, 0.62, 0);
    addMesh(g, new THREE.ConeGeometry(0.18, 0.48, 10), ironM, 0.78, 0.64, 0, { rz: -Math.PI / 2 });
  } else if (kind === 'rock_boulder') {
    const rtx = getTexPair('rock_strata', 1, 1);
    addMesh(g, new THREE.DodecahedronGeometry(0.68, 1), pbr('#8e857a', { map: rtx.map, bumpMap: rtx.bump, bumpScale: 0.08, rough: 0.92 }), 0, 0.56, 0, { sy: 0.85 });
  } else if (kind === 'signpost') {
    addMesh(g, new THREE.CylinderGeometry(0.08, 0.10, 2.2, 10), pbr('#6e482b', { map: woodTx.map, rough: 0.86 }), 0, 1.1, 0);
    addMesh(g, new RoundedBoxGeometry(1.62, 0.72, 0.12, 2, 0.03), pbr('#f2ead4', { rough: 0.80 }), 0, 1.85, 0);
  } else if (kind === 'pedestal') {
    const conc = pbr('#e6dfd5', { map: getTexPair('concrete', 1, 1).map, rough: 0.74 });
    addMesh(g, new THREE.BoxGeometry(1.06, 0.18, 1.06), conc, 0, 0.09, 0);
    addMesh(g, new THREE.CylinderGeometry(0.36, 0.40, 0.92, 16), conc, 0, 0.62, 0);
    addMesh(g, new THREE.BoxGeometry(1.02, 0.16, 1.02), conc, 0, 1.14, 0);
    addMesh(g, new THREE.SphereGeometry(0.32, 18, 14), c, 0, 1.56, 0);
  } else if (kind === 'briefcase') {
    const lm = pbr('#57351e', { rough: 0.55 });
    g.userData.tintMats = [lm];
    addMesh(g, new RoundedBoxGeometry(0.86, 0.60, 0.26, 2, 0.04), lm, 0, 0.30, 0);
    addMesh(g, new THREE.TorusGeometry(0.14, 0.032, 8, 16, Math.PI), ironM, 0, 0.60, 0);
    for (const sx of [-0.24, 0.24]) addMesh(g, new THREE.BoxGeometry(0.10, 0.09, 0.29), goldM, sx, 0.50, 0);
  } else if (kind === 'book') {
    addMesh(g, new RoundedBoxGeometry(0.68, 0.18, 0.86, 2, 0.03), c, 0, 0.09, 0);
    addMesh(g, new THREE.BoxGeometry(0.62, 0.13, 0.80), pbr('#f5efde', { rough: 0.9 }), 0.03, 0.09, 0);
  } else if (kind === 'ice_block') {
    // Crystalline translucent ice block (NO transmission pass!) + innerCore + toggleable outerCoat!
    const iceTx = getTexPair('ice', 1, 1);
    const charTx = getTexPair('charcoal', 1, 1);
    const blockMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(color && color !== '#d98a38' ? color : '#bceeff'),
      map: iceTx.map, bumpMap: iceTx.bump, bumpScale: 0.03,
      roughness: 0.14, metalness: 0.08,
      transparent: true, opacity: 0.78, depthWrite: true,
    });
    // Subtle Fresnel rim highlight for icy depth at zero extra render passes
    blockMat.onBeforeCompile = sh => {
      sh.fragmentShader = sh.fragmentShader.replace(
        '#include <opaque_fragment>',
        `{ float fr = pow(1.0 - max(dot(normalize(normal), normalize(vViewPosition)), 0.0), 2.4);
           outgoingLight += vec3(0.55, 0.88, 1.0) * fr * 0.45; }
         #include <opaque_fragment>`
      );
    };
    blockMat.customProgramCacheKey = () => 'ice_fresnel_v1';
    const outerMesh = addMesh(g, new RoundedBoxGeometry(0.92, 0.84, 0.92, 3, 0.09), blockMat, 0, 0.42, 0);
    outerMesh.renderOrder = 1;
    const coreMat = pbr('#d8f7ff', { map: iceTx.map, rough: 0.18, emissive: '#62c8f5', emissiveI: 0.24 });
    const innerCore = addMesh(g, new RoundedBoxGeometry(0.56, 0.50, 0.56, 2, 0.06), coreMat, 0, 0.42, 0, { cast: false });
    const coatMat = pbr('#2d313b', { map: charTx.map, bumpMap: charTx.bump, bumpScale: 0.06, rough: 0.90, transparent: true, opacity: 0.96 });
    const outerCoat = addMesh(g, new RoundedBoxGeometry(0.96, 0.88, 0.96, 3, 0.09), coatMat, 0, 0.42, 0);
    outerCoat.renderOrder = 2;
    outerCoat.visible = false;
    g.userData.tintMats = [blockMat];
    g.userData.outerBlock = outerMesh;
    g.userData.innerCore = innerCore;
    g.userData.outerCoat = outerCoat;
  } else if (kind === 'paint_bucket') {
    const tinM = pbr('#b8c2cc', { rough: 0.34, metal: 0.72 });
    const paintM = pbr(color, { rough: 0.20, metal: 0.05 });
    g.userData.tintMats = [paintM];
    addMesh(g, new THREE.CylinderGeometry(0.32, 0.25, 0.58, 18), tinM, 0, 0.29, 0);
    addMesh(g, new THREE.TorusGeometry(0.325, 0.02, 6, 20), tinM, 0, 0.57, 0, { rx: Math.PI / 2 });
    addMesh(g, new THREE.CircleGeometry(0.29, 18), paintM, 0, 0.54, 0, { rx: -Math.PI / 2 });
    addMesh(g, new THREE.TorusGeometry(0.34, 0.018, 6, 18, Math.PI), ironM, 0, 0.56, 0);
  } else if (kind === 'paintbrush') {
    const woodM = pbr('#b67f48', { map: woodTx.map, rough: 0.74 });
    const tipM = pbr(color, { rough: 0.45 });
    g.userData.tintMats = [tipM];
    addMesh(g, new THREE.CylinderGeometry(0.032, 0.042, 0.52, 10), woodM, 0, 0.26, 0);
    addMesh(g, new THREE.BoxGeometry(0.16, 0.10, 0.055), pbr('#c5cdd6', { rough: 0.26, metal: 0.85 }), 0, 0.55, 0);
    addMesh(g, new THREE.BoxGeometry(0.19, 0.18, 0.05), tipM, 0, 0.68, 0);
  } else if (kind === 'hammer') {
    const hWood = pbr('#a87442', { map: woodTx.map, rough: 0.78 });
    g.userData.tintMats = [ironM];
    addMesh(g, new THREE.CylinderGeometry(0.036, 0.046, 0.76, 10), hWood, 0, 0.38, 0);
    addMesh(g, new RoundedBoxGeometry(0.42, 0.18, 0.18, 2, 0.03), ironM, 0, 0.76, 0);
  } else if (kind === 'teapot') {
    // Charming enameled cartoon kettle: curved S-spout, solid joined D-handle, brass collar & lid knob!
    const potHex = (!color || color === '#1e293b' || color === '#0f172a') ? '#34495e' : color;
    const potM = pbr(potHex, { rough: 0.34, metal: 0.16 });
    const brassM = pbr('#d4a24c', { rough: 0.30, metal: 0.72 });
    const knobM = pbr('#8c5a30', { rough: 0.65, metal: 0.05 });
    g.userData.tintMats = [potM];
    const prof = [
      [0, 0], [0.24, 0.0], [0.28, 0.04], [0.36, 0.17], [0.37, 0.27],
      [0.32, 0.38], [0.22, 0.45], [0.19, 0.47], [0, 0.47],
    ].map(([r, y]) => new THREE.Vector2(r, y));
    addMesh(g, new THREE.LatheGeometry(prof, 28), potM, 0, 0, 0);
    // Brass foot ring + lid collar
    addMesh(g, new THREE.TorusGeometry(0.25, 0.018, 10, 26), brassM, 0, 0.025, 0, { rx: Math.PI / 2 });
    addMesh(g, new THREE.TorusGeometry(0.20, 0.020, 10, 26), brassM, 0, 0.465, 0, { rx: Math.PI / 2 });
    // Domed enameled lid + wood/brass finial knob
    const lidProf = [[0, 0.56], [0.06, 0.555], [0.14, 0.525], [0.195, 0.475], [0.195, 0.465]].map(([r, y]) => new THREE.Vector2(r, y));
    addMesh(g, new THREE.LatheGeometry(lidProf, 24), potM, 0, 0, 0);
    addMesh(g, new THREE.CylinderGeometry(0.026, 0.032, 0.05, 10), brassM, 0, 0.57, 0);
    addMesh(g, new THREE.SphereGeometry(0.052, 14, 12), knobM, 0, 0.615, 0);
    // Curved S-bend spout joining smoothly into body
    const spoutCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.28, 0.16, 0),
      new THREE.Vector3(0.45, 0.21, 0),
      new THREE.Vector3(0.50, 0.36, 0),
      new THREE.Vector3(0.57, 0.43, 0),
    ]);
    addMesh(g, new THREE.TubeGeometry(spoutCurve, 18, 0.048, 12, false), potM, 0, 0, 0);
    addMesh(g, new THREE.TorusGeometry(0.050, 0.010, 8, 16), brassM, 0.57, 0.43, 0, { rz: 0.72, ry: Math.PI / 2 });
    // Solid curved D-handle joined cleanly at upper shoulder and lower belly
    const handleCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.27, 0.40, 0),
      new THREE.Vector3(-0.48, 0.42, 0),
      new THREE.Vector3(-0.52, 0.25, 0),
      new THREE.Vector3(-0.46, 0.11, 0),
      new THREE.Vector3(-0.29, 0.12, 0),
    ]);
    addMesh(g, new THREE.TubeGeometry(handleCurve, 20, 0.030, 10, false), knobM, 0, 0, 0);
  } else if (kind === 'cup') {
    const cupM = pbr(color, { rough: 0.28 });
    g.userData.tintMats = [cupM];
    addMesh(g, new THREE.CylinderGeometry(0.17, 0.14, 0.34, 18), cupM, 0, 0.17, 0);
    addMesh(g, new THREE.CircleGeometry(0.145, 16), pbr('#6e3f1c', { rough: 0.15 }), 0, 0.325, 0, { rx: -Math.PI / 2 });
    addMesh(g, new THREE.TorusGeometry(0.09, 0.024, 8, 14, Math.PI), cupM, 0.16, 0.17, 0, { rz: -Math.PI / 2 });
  } else if (kind === 'wallet') {
    const wMat = pbr('#5c3820', { rough: 0.64 });
    g.userData.tintMats = [wMat];
    addMesh(g, new RoundedBoxGeometry(0.46, 0.30, 0.11, 2, 0.025), wMat, 0, 0.15, 0);
    addMesh(g, new THREE.BoxGeometry(0.32, 0.14, 0.04), pbr('#4da358', { rough: 0.85 }), 0.04, 0.29, 0, { rz: 0.08 });
  } else if (kind === 'scales') {
    g.userData.tintMats = [goldM];
    addMesh(g, new THREE.BoxGeometry(0.56, 0.12, 0.42), ironM, 0, 0.06, 0);
    addMesh(g, new THREE.CylinderGeometry(0.045, 0.065, 1.05, 10), goldM, 0, 0.62, 0);
    addMesh(g, new THREE.BoxGeometry(1.18, 0.06, 0.06), goldM, 0, 1.12, 0);
    for (const sx of [-0.52, 0.52]) {
      addMesh(g, new THREE.CylinderGeometry(0.015, 0.015, 0.44, 6), ironM, sx, 0.88, 0);
      addMesh(g, new THREE.CylinderGeometry(0.24, 0.14, 0.08, 16), goldM, sx, 0.64, 0);
    }
  } else if (kind === 'clock') {
    g.userData.tintMats = [goldM];
    const dialTex = makeCanvasTex(192, 192, (cv) => {
      cv.fillStyle = '#fff9eb'; cv.beginPath(); cv.arc(96, 96, 90, 0, 7); cv.fill();
      cv.strokeStyle = '#2a1c16'; cv.lineWidth = 8; cv.stroke();
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        cv.lineWidth = i % 3 === 0 ? 6 : 3;
        cv.beginPath(); cv.moveTo(96 + Math.cos(a) * 66, 96 + Math.sin(a) * 66); cv.lineTo(96 + Math.cos(a) * 80, 96 + Math.sin(a) * 80); cv.stroke();
      }
      cv.lineWidth = 7; cv.beginPath(); cv.moveTo(96, 96); cv.lineTo(96, 40); cv.stroke();
      cv.lineWidth = 5; cv.beginPath(); cv.moveTo(96, 96); cv.lineTo(142, 96); cv.stroke();
    });
    addMesh(g, new THREE.BoxGeometry(0.56, 0.12, 0.28), ironM, 0, 0.06, 0);
    addMesh(g, new THREE.CylinderGeometry(0.42, 0.42, 0.18, 22), goldM, 0, 0.54, 0, { rx: Math.PI / 2 });
    addMesh(g, new THREE.CircleGeometry(0.36, 22), new THREE.MeshBasicMaterial({ map: dialTex }), 0, 0.54, 0.095, { cast: false });
    for (const sx of [-0.28, 0.28]) addMesh(g, new THREE.SphereGeometry(0.11, 10, 8), goldM, sx, 0.96, 0);
  } else if (kind === 'chart_board') {
    const mini = makeDiagramBoard({ title: 'DATA', style: 'bars', labels: ['LOW', 'HIGH'], accent: color });
    mini.scale.setScalar(0.72);
    g.add(mini);
    g.userData.tintMats = [];
    g.userData.update = mini.userData.update;
  } else if (kind === 'robe_figure') {
    // Stylized desert nomad in flowing dark robe (cool air-gap inner tunic visible at collar!)
    const robeCol = (color && color !== '#d98a38') ? color : '#222633';
    const robeM = pbr(robeCol, { bumpMap: getTexPair('charcoal', 1, 1).bump, bumpScale: 0.025, rough: 0.92 });
    g.userData.tintMats = [robeM];
    const robeProf = [[0, 0], [0.56, 0.02], [0.50, 0.48], [0.36, 1.05], [0.28, 1.38], [0.16, 1.50]].map(([r, y]) => new THREE.Vector2(r, y));
    addMesh(g, new THREE.LatheGeometry(robeProf, 20), robeM, 0, 0, 0);
    // Cool inner tunic glint
    addMesh(g, new THREE.CylinderGeometry(0.16, 0.20, 0.36, 14), pbr('#bfefff', { rough: 0.72 }), 0, 1.32, 0.14, { sz: 0.7 });
    // Head + tan headwrap/hood
    addMesh(g, new THREE.SphereGeometry(0.24, 16, 12), pbr('#e6cfa8', { rough: 0.8 }), 0, 1.66, 0.04);
    addMesh(g, new THREE.SphereGeometry(0.28, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.68), robeM, 0, 1.68, -0.02);
    addMesh(g, new THREE.TorusGeometry(0.22, 0.045, 8, 18), pbr('#e8d5ab', { rough: 0.85 }), 0, 1.82, 0.02, { rx: Math.PI / 2 - 0.12 });
    // Wooden walking staff
    addMesh(g, new THREE.CylinderGeometry(0.032, 0.038, 1.95, 8), pbr('#7a4f2d', { map: woodTx.map, rough: 0.85 }), 0.56, 0.97, 0.18, { rz: -0.08 });
  } else if (kind === 'coal_pile') {
    const charTx = getTexPair('charcoal', 1, 1);
    const cm = pbr('#2d313b', { map: charTx.map, bumpMap: charTx.bump, bumpScale: 0.07, rough: 0.92 });
    g.userData.tintMats = [cm];
    const pR = makeRand(77);
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2 + pR() * 0.4;
      const rad = i < 4 ? 0.14 * pR() : 0.28 + pR() * 0.22;
      const py = i < 4 ? 0.34 + pR() * 0.12 : 0.16 + (i % 2) * 0.08;
      const s = 0.16 + pR() * 0.11;
      addMesh(g, new THREE.DodecahedronGeometry(s, 0), cm, Math.cos(a) * rad, py, Math.sin(a) * rad, { rx: pR() * 3, ry: pR() * 3 });
    }
  } else if (kind === 'wood_plank') {
    const pm = pbr(color && color !== '#d98a38' ? color : '#b6804c', { map: woodTx.map, bumpMap: woodTx.bump, bumpScale: 0.04, rough: 0.82 });
    g.userData.tintMats = [pm];
    addMesh(g, new RoundedBoxGeometry(1.65, 0.10, 0.36, 2, 0.02), pm, 0, 0.05, 0);
  } else {
    // 'lantern' default fallback
    const glassM = new THREE.MeshBasicMaterial({ color: '#ffdf78' });
    g.userData.tintMats = [glassM];
    addMesh(g, new THREE.CylinderGeometry(0.30, 0.34, 0.10, 14), ironM, 0, 0.05, 0);
    addMesh(g, new THREE.CylinderGeometry(0.24, 0.24, 0.50, 14), glassM, 0, 0.35, 0, { cast: false });
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      addMesh(g, new THREE.CylinderGeometry(0.022, 0.022, 0.52, 6), ironM, Math.cos(a) * 0.25, 0.35, Math.sin(a) * 0.25);
    }
    addMesh(g, new THREE.ConeGeometry(0.36, 0.24, 14), ironM, 0, 0.72, 0);
    addMesh(g, new THREE.TorusGeometry(0.18, 0.022, 6, 16, Math.PI), ironM, 0, 0.84, 0);
  }
  return groundChildren(g);
}
