import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { api } from '../../api/client';
import './PorscheGarage.css';

const CAR_PRICE = 164500; // 2026 Porsche 911 Carrera 4S Coupe â€” US MSRP (excl. $2,350 delivery)
const SAMPLE_PNL = 41250;
const CAR_MODEL = '/models/porsche-911-carrera-4s.glb?v=2';
const PAINTS = [
  { name: 'GT Silver', hex: '#b7bcc4' },
  { name: 'Gentian Blue', hex: '#1657c4' },
  { name: 'Carmine Red', hex: '#b0172a' },
  { name: 'Racing Yellow', hex: '#f2c232' },
  { name: 'Jet Black', hex: '#171a21' },
];
const HOME_POS = new THREE.Vector3(5.5, 2.05, 6.75);
const HOME_TARGET = new THREE.Vector3(0, 0.82, 0);

function money(n) {
  return `$${Math.round(Math.abs(n)).toLocaleString('en-US')}`;
}
function signedMoney(n) {
  return `${n >= 0 ? '+$' : '-$'}${Math.round(Math.abs(n)).toLocaleString('en-US')}`;
}

export default function PorscheGarage() {
  const stageRef = useRef(null);
  const loaderRef = useRef(null);
  const loaderBarRef = useRef(null);
  const loaderPctRef = useRef(null);
  const paintApiRef = useRef(null);
  const visibleRef = useRef(true);

  const [pnl, setPnl] = useState(null);
  const [hasReal, setHasReal] = useState(false);
  const [sample, setSample] = useState(false);
  const [paint, setPaint] = useState(PAINTS[0].hex);

  // Real closed-trade net P&L for this account (same figure the Bots history uses).
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      api.get('/api/strategy/bot/trades')
        .then((data) => {
          if (cancelled) return;
          const closed = (data?.trades || []).filter((t) => t.status !== 'open');
          const net = closed.reduce((sum, t) => sum + (Number(t.pnl) || 0), 0);
          setPnl(net);
          setHasReal(closed.length > 0);
        })
        .catch(() => { if (!cancelled) setPnl((v) => (v == null ? 0 : v)); });
    };
    load();
    const id = setInterval(load, 60000);
    return () => { cancelled = true; clearInterval(id); };
  }, []);

  // â”€â”€ 3D car â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;

    const canvas = document.createElement('canvas');
    canvas.className = 'dash-garage-canvas';
    canvas.setAttribute('aria-label', 'Interactive 3D Porsche 911 Carrera 4S â€” drag to rotate');
    stage.appendChild(canvas);

    let disposed = false;
    let frame = 0;
    let renderer;
    let controls;
    let pivot;
    let paints = [];
    let resizeObserver;
    let intersectionObserver;
    let resumeTimer = null;

    const hideLoader = () => {
      if (loaderBarRef.current) {
        loaderBarRef.current.classList.remove('indeterminate');
        loaderBarRef.current.style.width = '100%';
      }
      if (loaderPctRef.current) loaderPctRef.current.textContent = 'Ready';
      window.setTimeout(() => { if (loaderRef.current) loaderRef.current.classList.add('done'); }, 200);
    };
    const fail = (message) => {
      if (!loaderRef.current) return;
      loaderRef.current.classList.add('error');
      const title = loaderRef.current.querySelector('strong');
      if (title) title.textContent = '3D viewer could not start';
      if (loaderPctRef.current) loaderPctRef.current.textContent = message;
      const bar = loaderRef.current.querySelector('.dash-garage-loader-bar');
      if (bar) bar.style.display = 'none';
    };

    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.368; // 0.95 * 1.2 * 1.2 — lighting +20% twice
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;

      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 120);
      camera.position.copy(HOME_POS);

      const pmrem = new THREE.PMREMGenerator(renderer);
      scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      // A much dimmer environment: the default RoomEnvironment is a bright
      // white light-box studio, which blew the paint out into white sheen.
      if ('environmentIntensity' in scene) scene.environmentIntensity = 0.38;

      scene.add(new THREE.HemisphereLight(0x9fb2d8, 0x05050a, 0.34));

      const key = new THREE.DirectionalLight(0xfff2e2, 1.9);
      key.position.set(5.5, 8.5, 6.5);
      key.castShadow = true;
      key.shadow.mapSize.set(2048, 2048);
      key.shadow.camera.left = -6; key.shadow.camera.right = 6;
      key.shadow.camera.top = 6; key.shadow.camera.bottom = -6;
      key.shadow.camera.near = 0.5; key.shadow.camera.far = 40;
      key.shadow.bias = -0.0004;
      key.shadow.radius = 3;
      scene.add(key);

      const rimViolet = new THREE.DirectionalLight(0x2b7fff, 2.1);
      rimViolet.position.set(-7, 3, -6);
      scene.add(rimViolet);

      const rimCyan = new THREE.DirectionalLight(0x5598ff, 1.4);
      rimCyan.position.set(7, 1.5, -6.5);
      scene.add(rimCyan);

      const ground = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), new THREE.ShadowMaterial({ opacity: 0.55 }));
      ground.rotation.x = -Math.PI / 2;
      ground.receiveShadow = true;
      scene.add(ground);

      pivot = new THREE.Group();
      scene.add(pivot);

      controls = new OrbitControls(camera, canvas);
      controls.enableDamping = true;
      controls.dampingFactor = 0.07;
      controls.enablePan = false;
      controls.enableZoom = false;
      controls.autoRotate = true;
      controls.autoRotateSpeed = 0.65;
      controls.minPolarAngle = 0.55;
      controls.maxPolarAngle = 1.47;
      controls.target.copy(HOME_TARGET);
      controls.update();

      controls.addEventListener('start', () => {
        controls.autoRotate = false;
        if (resumeTimer) window.clearTimeout(resumeTimer);
      });
      controls.addEventListener('end', () => {
        if (resumeTimer) window.clearTimeout(resumeTimer);
        resumeTimer = window.setTimeout(() => { if (!disposed) controls.autoRotate = true; }, 3200);
      });

      const applyPaint = (hex) => {
        paints.forEach((m) => {
          m.color.set(hex);
          // Realistic metallic car paint: a moderately metallic base coat
          // (keeps the colour rich instead of washing it to chrome) under a
          // softer clearcoat with a broader highlight.
          m.metalness = 0.42;
          m.roughness = 0.46;
          m.clearcoat = 0.85;
          m.clearcoatRoughness = 0.13;
          m.envMapIntensity = 0.55;
          m.needsUpdate = true;
        });
      };
      const resetView = () => {
        camera.position.copy(HOME_POS);
        controls.target.copy(HOME_TARGET);
        pivot.rotation.y = 0;
        controls.update();
      };
      paintApiRef.current = { applyPaint, resetView };

      const resize = () => {
        if (disposed) return;
        const w = Math.max(1, stage.clientWidth);
        const h = Math.max(1, stage.clientHeight);
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      };
      resizeObserver = new ResizeObserver(resize);
      resizeObserver.observe(stage);
      resize();

      intersectionObserver = new IntersectionObserver((entries) => {
        visibleRef.current = entries[0].isIntersecting;
      }, { threshold: 0.01 });
      intersectionObserver.observe(stage);

      const loader = new GLTFLoader();
      loader.setMeshoptDecoder(MeshoptDecoder);
      // The Carrera GLB's textures are KTX2/Basis (KHR_texture_basisu);
      // without this the model cannot load at all. Transcoder ships in
      // frontend/public/basis/.
      const ktx2Loader = new KTX2Loader();
      ktx2Loader.setTranscoderPath('/basis/');
      ktx2Loader.detectSupport(renderer);
      loader.setKTX2Loader(ktx2Loader);
      if (loaderBarRef.current) loaderBarRef.current.classList.add('indeterminate');
      loader.load(CAR_MODEL, (gltf) => {
        if (disposed) return;
        const car = gltf.scene;
        // The GLB's "paint" material is a plain MeshStandardMaterial, so it
        // has no clearcoat. Upgrade it to MeshPhysicalMaterial (preserving its
        // metalness/roughness maps) once per shared material instance.
        const paintUpgrades = new Map();
        const toPhysicalPaint = (mat) => {
          if (mat.isMeshPhysicalMaterial) return mat;
          if (paintUpgrades.has(mat)) return paintUpgrades.get(mat);
          const physical = new THREE.MeshPhysicalMaterial({
            name: 'paint',
            color: mat.color ? mat.color.clone() : new THREE.Color(0xffffff),
            map: mat.map || null,
            metalnessMap: mat.metalnessMap || null,
            roughnessMap: mat.roughnessMap || null,
            normalMap: mat.normalMap || null,
            aoMap: mat.aoMap || null,
            aoMapIntensity: mat.aoMapIntensity ?? 1,
            emissive: mat.emissive ? mat.emissive.clone() : new THREE.Color(0x000000),
            emissiveMap: mat.emissiveMap || null,
            transparent: mat.transparent,
            opacity: mat.opacity,
            side: mat.side,
          });
          paintUpgrades.set(mat, physical);
          return physical;
        };
        const tuneMaterial = (m) => {
          if (!m) return;
          const name = String(m.name || '').toLowerCase();
          if (m.name === 'paint') {
            m.envMapIntensity = 0.55;
            m.needsUpdate = true;
            return;
          }
          // Calm every non-paint surface: the model ships with very glossy
          // glass, silver and chrome that turned white under the studio env.
          m.envMapIntensity = 0.4;
          if (name === 'glass' || name === 'window') {
            m.color.setRGB(0.012, 0.016, 0.02);
            m.metalness = 0.05;
            m.roughness = 0.14;
            if ('clearcoat' in m) {
              m.clearcoat = 1;
              m.clearcoatRoughness = 0.08;
            }
            m.opacity = Math.min(m.opacity ?? 1, 0.84);
            m.transparent = true;
            m.depthWrite = false;
            m.envMapIntensity = 0.42;
          } else if (name === 'silver') {
            m.metalness = 0.82;
            m.roughness = 0.38;
            if ('clearcoat' in m) {
              m.clearcoat = 0.3;
              m.clearcoatRoughness = 0.22;
            }
            m.envMapIntensity = 0.42;
          } else if (name === 'rubber' || name === 'full_black' || name === 'plastic') {
            m.metalness = name === 'plastic' ? 0.2 : 0;
            m.roughness = 0.82;
            if ('clearcoat' in m) m.clearcoat = 0;
            m.envMapIntensity = 0.3;
          } else if (name === 'tex_shiny') {
            m.roughness = Math.max(m.roughness ?? 0.4, 0.5);
            if ('clearcoat' in m) {
              m.clearcoat = 0.45;
              m.clearcoatRoughness = 0.18;
            }
            m.envMapIntensity = 0.38;
          } else if (name === 'lights') {
            m.envMapIntensity = 0.35;
          } else {
            m.envMapIntensity = 0.36;
          }
          if (m.transparent) m.depthWrite = false;
          m.needsUpdate = true;
        };
        car.traverse((o) => {
          if (!o.isMesh) return;
          o.castShadow = true;
          o.receiveShadow = true;
          if (!o.material) return;
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          const tuned = mats.map((mat) => {
            if (!mat) return mat;
            const next = mat.name === 'paint' ? toPhysicalPaint(mat) : mat;
            tuneMaterial(next);
            if (next.name === 'paint' && !paints.includes(next)) paints.push(next);
            return next;
          });
          o.material = Array.isArray(o.material) ? tuned : tuned[0];
        });
        pivot.add(car);
        car.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(car);
        const size = box.getSize(new THREE.Vector3());
        const length = Math.max(size.x, size.z);
        car.scale.setScalar(5.15 / (length || 1));
        car.updateMatrixWorld(true);
        const box2 = new THREE.Box3().setFromObject(car);
        const center = box2.getCenter(new THREE.Vector3());
        car.position.x -= center.x;
        car.position.z -= center.z;
        car.position.y -= box2.min.y;
        applyPaint(PAINTS[0].hex);
        hideLoader();
      }, (xhr) => {
        if (disposed) return;
        if (xhr && xhr.total) {
          if (loaderBarRef.current) {
            loaderBarRef.current.classList.remove('indeterminate');
            const pct = Math.min(99, Math.round((xhr.loaded / xhr.total) * 100));
            loaderBarRef.current.style.width = `${pct}%`;
            if (loaderPctRef.current) loaderPctRef.current.textContent = `Loading model Â· ${pct}%`;
          }
        } else if (xhr && xhr.loaded) {
          if (loaderBarRef.current) loaderBarRef.current.classList.add('indeterminate');
          if (loaderPctRef.current) loaderPctRef.current.textContent = `Loading model Â· ${(xhr.loaded / 1048576).toFixed(1)} MB`;
        }
      }, (err) => {
        console.error('Porsche model failed to load', err);
        fail('Could not load the 3D model');
      });

      const animate = () => {
        frame = requestAnimationFrame(animate);
        if (!visibleRef.current) return;
        controls.update();
        renderer.render(scene, camera);
      };
      animate();
    } catch (err) {
      console.error('3D viewer failed', err);
      fail('WebGL is not available in this browser.');
    }

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      if (resumeTimer) window.clearTimeout(resumeTimer);
      if (resizeObserver) resizeObserver.disconnect();
      if (intersectionObserver) intersectionObserver.disconnect();
      if (controls) controls.dispose();
      if (pivot) {
        pivot.traverse((o) => {
          if (o.isMesh) {
            if (o.geometry) o.geometry.dispose();
            const mats = Array.isArray(o.material) ? o.material : [o.material];
            mats.forEach((m) => {
              if (!m) return;
              Object.values(m).forEach((v) => { if (v && v.isTexture) v.dispose(); });
              m.dispose();
            });
          }
        });
      }
      if (renderer) {
        renderer.setAnimationLoop(null);
        renderer.dispose();
      }
      if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
      paintApiRef.current = null;
    };
  }, []);

  const choosePaint = (hex) => {
    setPaint(hex);
    if (paintApiRef.current) paintApiRef.current.applyPaint(hex);
  };

  // â”€â”€ Progress maths â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  const hasPnl = pnl != null;
  const useSample = sample && hasReal;
  const activePnl = useSample ? SAMPLE_PNL : (hasPnl ? pnl : 0);
  const progress = Math.max(0, Math.min(1, activePnl / CAR_PRICE));
  const pct = progress * 100;
  const remaining = Math.max(0, CAR_PRICE - Math.max(0, activePnl));
  const red = activePnl < 0;

  let headline;
  if (activePnl >= CAR_PRICE) {
    headline = <>You&apos;ve made it â€” <em>the keys are yours.</em></>;
  } else if (activePnl <= 0) {
    headline = <>You need <em>{money(CAR_PRICE)}</em> to get this 911. Let&apos;s get back to green.</>;
  } else {
    headline = <>You&apos;re <em>{money(remaining)}</em> away from the keys.</>;
  }

  const scopeLabel = useSample ? 'Sample preview' : (hasReal ? 'Your P&L' : (hasPnl ? 'No closed trades yet' : 'Loading P&Lâ€¦'));
  const scopeClass = useSample ? 'info' : (hasReal ? (red ? 'down' : 'up') : 'info');

  return (
    <section className="card dash-garage" aria-label="Trader's Garage â€” Porsche 911 progress">
      <div className="card-head">
        <div>
          <div className="card-title">Trader&apos;s Garage</div>
          <div className="card-sub">Your realized P&amp;L toward a 2026 Porsche 911 Carrera 4S</div>
        </div>
        <div className="dash-garage-head-right">
          <span className={`pill dot ${scopeClass}`}>{scopeLabel}</span>
          {hasReal && activePnl <= 0 && (
            <button
              type="button"
              className="dash-garage-toggle"
              onClick={() => setSample((v) => !v)}
            >
              {sample ? 'Use my P&L' : 'Preview sample'}
            </button>
          )}
          {hasReal && activePnl > 0 && sample && (
            <button type="button" className="dash-garage-toggle" onClick={() => setSample(false)}>Use my P&amp;L</button>
          )}
        </div>
      </div>

      <div className="dash-garage-body">
        <div className="dash-garage-stage" ref={stageRef}>
          <div className="dash-garage-paint" role="group" aria-label="Paint colour">
            <span>Paint</span>
            {PAINTS.map((p) => (
              <button
                key={p.hex}
                type="button"
                className={`dash-garage-swatch${paint === p.hex ? ' active' : ''}`}
                style={{ background: p.hex }}
                aria-label={p.name}
                title={p.name}
                onClick={() => choosePaint(p.hex)}
              />
            ))}
          </div>
          <button
            type="button"
            className="dash-garage-reset"
            title="Reset the view"
            onClick={() => paintApiRef.current?.resetView()}
          >
            <i className="fa-solid fa-rotate-left" />Reset
          </button>
          <div className="dash-garage-hint"><i className="fa-solid fa-arrows-rotate" />Drag to rotate</div>
          <div className="dash-garage-loader" ref={loaderRef}>
            <span className="dash-garage-loader-icon"><i className="fa-solid fa-car-side" /></span>
            <strong>Warming up the 911â€¦</strong>
            <small ref={loaderPctRef}>Loading model Â· 0%</small>
            <div className="dash-garage-loader-bar"><i ref={loaderBarRef} /></div>
          </div>
        </div>

        <div className="dash-garage-progress">
          <span className="dash-garage-eyebrow">2026 Porsche 911 Carrera 4S</span>
          <h3 className="dash-garage-headline">{hasPnl ? headline : 'Calculating your P&Lâ€¦'}</h3>

          <div
            className="dash-garage-bar"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Number(pct.toFixed(1))}
            aria-label="Realized profit toward the car"
          >
            <i style={{ width: `${pct.toFixed(2)}%` }} />
          </div>
          <div className="dash-garage-meta">
            <span>Realized profit toward the car Â· <b>{pct.toFixed(1)}%</b></span>
            <span>Goal Â· <b>$164,500</b></span>
          </div>

          <div className="dash-garage-stats">
            <div>
              <span>Realized P&amp;L</span>
              <strong className={red ? 'down' : 'up'}>{hasPnl ? signedMoney(activePnl) : 'â€”'}</strong>
            </div>
            <div>
              <span>911 Carrera 4S</span>
              <strong>$164,500</strong>
            </div>
            <div>
              <span>Still needed</span>
              <strong className="iris">{hasPnl ? money(remaining) : 'â€”'}</strong>
            </div>
          </div>

          <p className="dash-garage-note">
            {useSample
              ? 'Sample preview â€” '
              : 'Net realized P&L across closed bot trades, fees included. '}
            2026 Porsche 911 Carrera 4S Coupe Â· US MSRP before taxes, options and delivery.
          </p>
        </div>
      </div>
    </section>
  );
}
