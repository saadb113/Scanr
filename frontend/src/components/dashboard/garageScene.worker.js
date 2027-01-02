// OffscreenCanvas worker for the dashboard 3D garage. Running three.js here
// keeps the GLB download/parse and shader compile off the page's main thread,
// so scrolling/clicking stays smooth while the car loads.
//
// Scene settings mirror the "Trader's Garage hero v2" prototype
// (porsche-toon-hero-v2/index.html): Type 2 realistic Porsche 911 GT3 model,
// custom studio environment, tuned physical materials and five paint finishes.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

// GLTFLoader probes WebP/AVIF texture support with `new Image()`; workers have
// no HTMLImageElement, so provide a tiny stub (the probe only checks height).
if (typeof self.Image === 'undefined') {
  self.Image = class ImageStub {
    constructor() { this.height = 1; this.width = 1; }
    set src(_value) { setTimeout(() => { if (typeof this.onload === 'function') this.onload(); }, 0); }
    get src() { return ''; }
  };
}

const CAR_MODEL = '/models/porsche-911-gt3-type2.glb?v=2';
const CAR_LENGTH = 5.15;
const HOME_POS = new THREE.Vector3(7.75, 3.45, 9.6);
const HOME_TARGET = new THREE.Vector3(0, 0.62, 0);
const STAGE_R = 3.2;

// Paint swatches change the body colour and pick a matching real-world finish
// (metallic vs. solid gloss). Clear-coat and the other materials stay as set in
// upgradeType2Material(). The car opens in Carmine Red metallic.
const PAINT_PRESETS = {
  '#b7bcc4': { metalness: 0.85, roughness: 0.29 }, // GT Silver metallic
  '#1657c4': { metalness: 0.68, roughness: 0.32 }, // Gentian Blue metallic
  '#b0172a': { metalness: 0.45, roughness: 0.34 }, // Carmine Red (default)
  '#f2c232': { metalness: 0.32, roughness: 0.36 }, // Racing Yellow solid
  '#171a21': { metalness: 0.55, roughness: 0.28 }, // Jet Black gloss
};

function stylePaint(mat, hex) {
  const key = String(hex || '').toLowerCase();
  const preset = PAINT_PRESETS[key];
  mat.color.set(key);
  if (preset) {
    mat.metalness = preset.metalness;
    mat.roughness = preset.roughness;
  }
  mat.needsUpdate = true;
}

// Studio environment for PMREM: a dark cyclorama with long overhead softboxes
// and tall side strips. The bright panels are what the clear coat reflects as
// crisp, stretched highlights; the dark gaps keep the paint looking deep
// instead of washed out.
function makeStudioEnvironment(renderer) {
  const env = new THREE.Scene();

  // Flat studio backdrop: a dark cyclorama lit by the overhead softbox strips.
  const c = new OffscreenCanvas(1024, 512);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#0e1016';
  ctx.fillRect(0, 0, 1024, 512);
  const tex = new THREE.CanvasTexture(c);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  env.background = tex;

  const panelGeo = new THREE.PlaneGeometry(1, 1);
  const panels = [];
  const addPanel = (w, h, rgb, pos, roll = 0) => {
    const m = new THREE.Mesh(panelGeo, new THREE.MeshBasicMaterial({
      color: new THREE.Color().setRGB(rgb[0], rgb[1], rgb[2]), side: THREE.DoubleSide, toneMapped: false,
    }));
    m.scale.set(w, h, 1);
    m.position.set(pos[0], pos[1], pos[2]);
    m.lookAt(0, 0.8, 0);
    m.rotateZ(roll);
    env.add(m);
    panels.push(m);
  };

  // Overhead strips â€” long streaks along the roof, bonnet and shoulders.
  addPanel(15, 0.62, [4.7, 5.0, 5.8], [0, 8.6, -2.7], 0.05);
  addPanel(10, 0.5, [3.5, 3.8, 4.4], [-1.6, 8.0, 3.4], -0.08);
  addPanel(5, 0.3, [3.0, 3.25, 3.7], [3.4, 7.4, 0.3], 0.32);
  // Side softboxes â€” warm on one flank, cool on the other.
  addPanel(3.0, 4.2, [4.6, 3.9, 3.3], [-9.6, 2.9, 2.6], 0.1);
  addPanel(2.4, 4.6, [3.2, 3.9, 5.1], [9.9, 3.1, 1.4], -0.08);
  // Front vertical strip and rear kicker for the nose, lamps and tail.
  addPanel(0.95, 4.6, [3.8, 3.9, 4.5], [3.9, 2.4, 10.5], 0.06);
  addPanel(6.0, 0.7, [2.8, 2.9, 3.8], [-4.5, 2.4, -10.5], -0.1);
  // Low horizontal lines for the bumpers and sills.
  addPanel(9, 0.26, [1.5, 1.6, 1.9], [0.5, 0.75, 11.8], 0);
  addPanel(7, 0.22, [1.1, 1.15, 1.4], [0, 0.65, -11.6], 0);

  env.updateMatrixWorld(true);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const target = pmrem.fromScene(env, 0.035, 0.1, 100);
  pmrem.dispose();
  panels.forEach((p) => p.material.dispose());
  panelGeo.dispose();
  tex.dispose();
  return target.texture;
}

/* Type 2 model (realistic Porsche 911 GT3) already ships PBR values, so its
   materials are kept and tuned in place instead of being replaced: every
   surface is copied into a MeshPhysicalMaterial (so clear-coat and dielectric
   specular are available), then the exterior â€” paint, glass, lamps, wheels,
   brakes and brightwork â€” is refined for the studio. */
function upgradeType2Material(mat) {
  const name = String(mat.name || '').toLowerCase();
  const p = new THREE.MeshPhysicalMaterial();
  // Standard â†’ Physical via MeshStandardMaterial.copy (Physical.copy expects Physical-only fields).
  THREE.MeshStandardMaterial.prototype.copy.call(p, mat);
  p.name = mat.name;

  if (name === 'ext_carpaint.004') {
    // Body paint: metallic base coat under a deep, mirror-like clear coat.
    const preset = PAINT_PRESETS['#b0172a'];
    p.metalness = preset.metalness; p.roughness = preset.roughness;
    p.clearcoat = 1.0; p.clearcoatRoughness = 0.035;
    p.envMapIntensity = 1.55; p.ior = 1.5; p.specularIntensity = 1.0;
    p.userData.isCarPaint = true;
    return p;
  }

  switch (name) {
    case 'ext_carpaint_plastic.001':
      // Satin-black aero and trim plastics.
      p.metalness = 0.1; p.roughness = 0.36; p.clearcoat = 0.55; p.clearcoatRoughness = 0.12; p.envMapIntensity = 1.0;
      break;
    case 'ext_carpaint_aluminium.001':
      p.metalness = 0.55; p.roughness = 0.36; p.envMapIntensity = 1.05;
      break;
    case 'ext_grid.001':
      p.metalness = 0.15; p.roughness = 0.5; p.clearcoat = 0.25; p.clearcoatRoughness = 0.25; p.envMapIntensity = 0.85;
      break;
    case 'ext_rim.004':
      // Forged alloy wheels: bright machined silver under a thin clear finish.
      p.color.setRGB(0.5, 0.51, 0.53); p.metalness = 0.94; p.roughness = 0.26;
      p.clearcoat = 0.45; p.clearcoatRoughness = 0.08; p.envMapIntensity = 1.45;
      break;
    case 'ext_tyre.004':
      p.metalness = 0.0; p.roughness = 0.86; p.specularIntensity = 0.35; p.envMapIntensity = 0.45;
      break;
    case 'brake_caliper.001':
      p.metalness = 0.45; p.roughness = 0.28; p.clearcoat = 0.8; p.clearcoatRoughness = 0.06; p.envMapIntensity = 1.25;
      break;
    case 'ext_disc.001':
      p.metalness = 0.92; p.roughness = 0.3; p.envMapIntensity = 1.25;
      break;
    case 'ext_glass_windows.001':
      // Dark tinted glazing: smooth, mirror-flat, boosted reflection.
      p.metalness = 0.0; p.roughness = 0.025; p.clearcoat = 1.0; p.clearcoatRoughness = 0.02;
      p.envMapIntensity = 2.4; p.ior = 1.52; p.specularIntensity = 1.0; p.opacity = 0.74;
      break;
    case 'ext_glass_windows_black.001':
      p.metalness = 0.1; p.roughness = 0.16; p.clearcoat = 0.85; p.clearcoatRoughness = 0.05; p.envMapIntensity = 1.2;
      break;
    case 'ext_glass_light_ext.001':
      // Headlamp lens: clear-coated reflective cover over the lamp units.
      p.metalness = 0.0; p.roughness = 0.02; p.clearcoat = 1.0; p.clearcoatRoughness = 0.02;
      p.envMapIntensity = 2.2; p.ior = 1.5; p.specularIntensity = 1.0; p.opacity = 0.55;
      break;
    case 'ext_glass_light_int.001':
      p.metalness = 0.0; p.roughness = 0.12; p.clearcoat = 1.0; p.clearcoatRoughness = 0.03; p.envMapIntensity = 1.0;
      break;
    case 'ext_front_light.001':
      p.metalness = 0.9; p.roughness = 0.22; p.envMapIntensity = 1.35;
      break;
    case 'ext_front_light_chrome.001':
      p.color.setRGB(0.85, 0.87, 0.9); p.metalness = 0.95; p.roughness = 0.1; p.envMapIntensity = 1.7;
      break;
    case 'ext_mechanics_aluminium.001':
      p.roughness = 0.24; p.envMapIntensity = 1.35;
      break;
    case 'ext_logos.001':
      p.metalness = 1.0; p.roughness = 0.1; p.envMapIntensity = 1.6;
      break;
    case 'ext_at_light.001':
      p.envMapIntensity = 0.9;
      break;
    case 'ext_flat_light.001':
      p.envMapIntensity = 1.1;
      break;
    case 'material.001':
      p.roughness = 0.08; p.envMapIntensity = 1.2;
      break;
    case 'mirror.001':
      p.metalness = 1.0; p.roughness = 0.04; p.envMapIntensity = 1.6;
      break;
    case 'damage_glass.004':
      p.roughness = 0.2; p.clearcoat = 0.6; p.clearcoatRoughness = 0.08; p.envMapIntensity = 1.0;
      break;
    default:
      break;
  }
  return p;
}

function makeGlowTexture() {
  // Flat translucent under-glow disc.
  const c = new OffscreenCanvas(512, 512);
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'rgba(43,127,255,0.16)';
  ctx.beginPath();
  ctx.arc(256, 256, 190, 0, Math.PI * 2);
  ctx.fill();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

let renderer = null;
let scene = null;
let camera = null;
let pivot = null;
let rim = null;
let glow = null;
const paints = [];
let width = 1;
let height = 1;
let disposed = false;
let paused = false;
let visible = true;
let lastScrollAt = -1e9;
let lastInteractionAt = 0;
let dragging = false;
let lastX = 0;
let lastY = 0;
let paint = '#b0172a';
let loaded = false;
let readyPosted = false;

// Simple orbit replacement for OrbitControls (DOM-bound): spherical camera
// around HOME_TARGET with damping and slow idle auto-rotation.
const offset0 = HOME_POS.clone().sub(HOME_TARGET);
const HOME_RADIUS = offset0.length();
const HOME_THETA = Math.atan2(offset0.x, offset0.z);
const HOME_PHI = Math.acos(offset0.y / HOME_RADIUS);
let theta = HOME_THETA;
let phi = HOME_PHI;
let targetTheta = HOME_THETA;
let targetPhi = HOME_PHI;

function post(msg, transfer) {
  self.postMessage(msg, transfer || []);
}

function fail(message) {
  post({ type: 'error', message });
}

function setupScene(msg) {
  const canvas = msg.canvas;
  width = Math.max(1, msg.width || 1);
  height = Math.max(1, msg.height || 1);
  paint = msg.paint || paint;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(msg.dpr || 1, 1.25));
    renderer.setSize(width, height, false);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.524; // 1.06 * 1.2 * 1.2 — lighting +20% twice
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.shadowMap.autoUpdate = false;

    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(30, width / height, 0.1, 140);
    camera.position.copy(HOME_POS);

    // Studio environment: bright softbox strips over a dark floor. The paint
    // reflects these as crisp streaks; rougher surfaces pick up much softer,
    // darker reflections.
    scene.environment = makeStudioEnvironment(renderer);
    if ('environmentIntensity' in scene) scene.environmentIntensity = 1.0;

    // Neutral studio key + soft fill, with only a gentle tint from the hero's violet/cyan ambience.
    scene.add(new THREE.HemisphereLight(0xdfe6f5, 0x2c2a38, 0.42));
    const key = new THREE.DirectionalLight(0xfff7ee, 1.75);
    key.position.set(5.5, 8.5, 6.5);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -6; key.shadow.camera.right = 6;
    key.shadow.camera.top = 6; key.shadow.camera.bottom = -6;
    key.shadow.camera.near = 0.5; key.shadow.camera.far = 40;
    key.shadow.bias = -0.0004;
    key.shadow.radius = 3;
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xfff6ec, 0.35);
    fill.position.set(2.5, 4.5, 9.5);
    scene.add(fill);
    const rimViolet = new THREE.DirectionalLight(0x5598ff, 0.8);
    rimViolet.position.set(-7, 3, -6);
    scene.add(rimViolet);
    const rimCyan = new THREE.DirectionalLight(0x8abaff, 0.5);
    rimCyan.position.set(7, 1.5, -6.5);
    scene.add(rimCyan);

    const ground = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.ShadowMaterial({ opacity: 0.5 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.002;
    ground.receiveShadow = true;
    scene.add(ground);

    const stageGroup = new THREE.Group();
    scene.add(stageGroup);
    const deck = new THREE.Mesh(
      new THREE.CircleGeometry(STAGE_R, 96),
      new THREE.MeshPhysicalMaterial({
        color: 0x05050c, metalness: 0.25, roughness: 0.78, clearcoat: 0.18, clearcoatRoughness: 0.5,
        envMapIntensity: 0.15, transparent: true, opacity: 0.9,
      }),
    );
    deck.rotation.x = -Math.PI / 2;
    deck.position.y = 0.002;
    deck.receiveShadow = true;
    stageGroup.add(deck);
    rim = new THREE.Mesh(
      new THREE.RingGeometry(STAGE_R * 0.985, STAGE_R, 160),
      new THREE.MeshBasicMaterial({ color: 0x2b7fff, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    rim.rotation.x = -Math.PI / 2;
    rim.position.y = 0.008;
    stageGroup.add(rim);
    const innerRim = new THREE.Mesh(
      new THREE.RingGeometry(STAGE_R * 0.84, STAGE_R * 0.848, 160),
      new THREE.MeshBasicMaterial({ color: 0x5598ff, transparent: true, opacity: 0.32, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    innerRim.rotation.x = -Math.PI / 2;
    innerRim.position.y = 0.009;
    stageGroup.add(innerRim);
    glow = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({
        map: makeGlowTexture(), transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false,
      }),
    );
    glow.rotation.x = -Math.PI / 2;
    glow.scale.set(7.8, 7.8, 1);
    glow.position.y = 0.012;
    stageGroup.add(glow);

    pivot = new THREE.Group();
    pivot.rotation.y = 0;
    scene.add(pivot);

    applyCamera();

    // The Type 2 GLB is texture-free (56 materials, 227 meshes) and
    // meshopt-compressed with 16-bit position / 12-bit normal quantization
    // (max world error ~0.00006 units on a 4.55-unit car — visually lossless;
    // 8.59 MB -> 2.54 MB). MeshoptDecoder is required to load it.
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    loader.load(CAR_MODEL, (gltf) => {
      if (disposed) return;
      const car = gltf.scene;
      const upgraded = new Map();
      let meshCount = 0;
      car.traverse((o) => {
        if (!o.isMesh) return;
        meshCount++;
        o.castShadow = true;
        o.receiveShadow = true;
        if (!o.material) return;
        // Glass panes and lamp covers must not throw solid shadows onto the body or cabin.
        const transparentMat = Array.isArray(o.material)
          ? o.material.some((m) => m && m.transparent)
          : o.material.transparent;
        if (transparentMat) o.castShadow = false;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        const tuned = mats.map((mat) => {
          if (!mat) return mat;
          if (!upgraded.has(mat)) {
            const next = upgradeType2Material(mat);
            upgraded.set(mat, next);
            if (next.userData.isCarPaint) paints.push(next);
          }
          return upgraded.get(mat);
        });
        o.material = Array.isArray(o.material) ? tuned : tuned[0];
      });
      // The imported originals are no longer referenced; the tuned copies are all that is rendered.
      upgraded.forEach((_, oldMat) => { if (oldMat && oldMat.dispose) oldMat.dispose(); });

      // Orient the Type 2 car into the front-three-quarter hero stance.
      car.rotation.y = Math.PI / 2 + 0.72;
      pivot.add(car);
      car.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(car);
      const size = box.getSize(new THREE.Vector3());
      const length = Math.max(size.x, size.z);
      car.scale.setScalar(CAR_LENGTH / (length || 1));
      car.updateMatrixWorld(true);
      const box2 = new THREE.Box3().setFromObject(car);
      const center = box2.getCenter(new THREE.Vector3());
      car.position.x -= center.x;
      car.position.z -= center.z;
      car.position.y -= box2.min.y;
      pivot.rotation.y = 0;
      applyPaint(paint);
      loaded = true;
      console.info('[Garage] Type 2 model ready:', meshCount, 'meshes,', paints.length, 'paint material(s)');
      // 'ready' is posted from the loop once the first frame is actually on
      // the GPU (see tick): the loader then fades out as the car appears,
      // instead of leaving a blank hero during shader compile.
      startLoop();
    }, (xhr) => {
      if (disposed) return;
      if (xhr && xhr.total) post({ type: 'progress', pct: Math.min(99, Math.round((xhr.loaded / xhr.total) * 100)) });
      else if (xhr && xhr.loaded) post({ type: 'progress', loadedMB: xhr.loaded / 1048576 });
    }, (err) => {
      if (disposed) return;
      fail(err?.message || 'Could not load the 3D model');
    });
  } catch (err) {
    fail(err?.message || 'WebGL is not available');
  }
}

function applyPaint(hex) {
  paint = hex || paint;
  paints.forEach((m) => stylePaint(m, paint));
}

function applyCamera() {
  if (!camera) return;
  const sinPhi = Math.sin(phi);
  camera.position.set(
    HOME_TARGET.x + HOME_RADIUS * sinPhi * Math.sin(theta),
    HOME_TARGET.y + HOME_RADIUS * Math.cos(phi),
    HOME_TARGET.z + HOME_RADIUS * sinPhi * Math.cos(theta),
  );
  camera.lookAt(HOME_TARGET);
}

let frameTimer = null;
let lastFrame = 0;
let shadowTick = 0;

// setTimeout rather than rAF: worker rAF can be throttled or never fire for
// offscreen canvases in some Chromium builds/background tabs. The timer is
// only kept alive while the canvas is loaded, visible and the tab is open â€”
// it is cleared (not merely skipped) when scrolled offscreen or hidden, and
// restarted when the canvas comes back into view.
function stopLoop() {
  if (frameTimer != null) { clearTimeout(frameTimer); frameTimer = null; }
  lastFrame = 0;
}

function scheduleNext(delay = 16) {
  if (disposed || !loaded || paused || !visible || frameTimer != null) return;
  frameTimer = setTimeout(() => { frameTimer = null; tick(); }, delay);
}

function syncLoop() {
  if (disposed || !loaded || paused || !visible) { stopLoop(); return; }
  scheduleNext(0);
}

function startLoop() {
  scheduleNext(0);
}

function tick() {
  if (disposed) return;
  if (!loaded || paused || !visible) { stopLoop(); return; }
  const now = performance.now();
  // While actively scrolling, skip rendering so the page keeps the CPU/GPU
  // it needs for smooth scrolling; the loop resumes once scrolling settles.
  if (now - lastScrollAt < 110) {
    lastFrame = now;
    scheduleNext(16);
    return;
  }
  const dtMs = lastFrame ? now - lastFrame : 0;
  // ~30 fps cap: skip this wake-up (and render call) until enough time passed.
  if (lastFrame && dtMs < 32) {
    scheduleNext(Math.max(4, Math.ceil(32 - dtMs)));
    return;
  }
  lastFrame = now;
  try {
    const dt = Math.min(dtMs, 100) / 1000;
    if (!dragging && now - lastInteractionAt > 3200) targetTheta += 0.07 * dt;
    const k = 1 - Math.exp(-dt * 10);
    theta += (targetTheta - theta) * k;
    phi += (targetPhi - phi) * k;
    applyCamera();
    const t = now / 1000;
    if (rim) rim.material.opacity = 0.72 + Math.sin(t * 1.4) * 0.14;
    if (glow) glow.material.opacity = 0.46 + Math.sin(t * 1.4 + 0.6) * 0.06;
    shadowTick += 1;
    if (shadowTick < 3 || shadowTick % 2 === 0) renderer.shadowMap.needsUpdate = true;
    renderer.render(scene, camera);
    if (!readyPosted) {
      readyPosted = true;
      // Block this worker (not the page) until the first frame's shaders have
      // really finished, so the loader hides on cue.
      try { renderer.getContext().finish(); } catch (_) { /* ignore */ }
      post({ type: 'ready' });
    }
  } catch (err) {
    post({ type: 'error', message: err?.message || 'Render failed' });
  }
  scheduleNext(16);
}

self.onmessage = (event) => {
  const msg = event.data || {};
  switch (msg.type) {
    case 'init':
      setupScene(msg);
      break;
    case 'resize':
      if (!renderer || !camera) break;
      width = Math.max(1, msg.width || 1);
      height = Math.max(1, msg.height || 1);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.fov = camera.aspect < 1.4 ? Math.min(60, 30 * (1.4 / camera.aspect)) : 30;
      camera.updateProjectionMatrix();
      break;
    case 'paint':
      applyPaint(msg.color);
      break;
    case 'reset':
      targetTheta = HOME_THETA;
      targetPhi = HOME_PHI;
      theta = HOME_THETA;
      phi = HOME_PHI;
      break;
    case 'pointerdown':
      dragging = true;
      lastX = Number(msg.x) || 0;
      lastY = Number(msg.y) || 0;
      lastInteractionAt = performance.now();
      break;
    case 'pointermove':
      if (!dragging) break;
      targetTheta -= ((Number(msg.x) || 0) - lastX) * 0.0055;
      targetPhi = Math.min(1.47, Math.max(0.55, targetPhi - ((Number(msg.y) || 0) - lastY) * 0.0045));
      lastX = Number(msg.x) || 0;
      lastY = Number(msg.y) || 0;
      lastInteractionAt = performance.now();
      break;
    case 'pointerup':
      dragging = false;
      lastInteractionAt = performance.now();
      break;
    case 'scroll':
      lastScrollAt = performance.now();
      break;
    case 'pause':
      paused = Boolean(msg.paused);
      syncLoop();
      break;
    case 'visible':
      visible = Boolean(msg.visible);
      syncLoop();
      break;
    case 'dispose':
      disposed = true;
      stopLoop();
      try { renderer?.dispose(); } catch (_) { /* ignore */ }
      break;
    default:
      break;
  }
};
