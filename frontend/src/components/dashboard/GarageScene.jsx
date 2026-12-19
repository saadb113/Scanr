import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

const CAR_MODEL = '/models/porsche-911-carrera-4s.glb?v=2';
const HOME = { pos: new THREE.Vector3(7.75, 3.45, 9.6), target: new THREE.Vector3(0, 0.6, 0) };
const CAR_YAW = 0.0;
const STAGE_R = 3.15;

// Realistic paint: moderate metalness keeps the colour rich under the clearcoat
// instead of washing the body out into white chrome highlights.
function stylePaint(mat, hex) {
  mat.color.set(hex);
  // Realistic metallic paint: a moderate metal base under a tight clearcoat
  // keeps the colour deep without going dark; the studio environment supplies glide highlights.
  mat.metalness = 0.32;
  mat.roughness = 0.3;
  mat.clearcoat = 1.0;
  mat.clearcoatRoughness = 0.07;
  mat.envMapIntensity = 1.0;
  mat.needsUpdate = true;
}

function tuneMaterial(m) {
  if (!m) return;
  const name = String(m.name || '').toLowerCase();
  if (m.name === 'paint') {
    m.envMapIntensity = 1.0;
    m.needsUpdate = true;
    return;
  }
  // KHR_materials_transmission forces three.js to render the whole opaque scene
  // into an extra full-resolution target every frame (a second 650k-triangle
  // pass) just for the tiny headlight lenses. Turn transmission into ordinary
  // alpha-blended glossy glass instead — looks the same, removes that whole pass.
  if (m.transmission && m.transmission > 0) {
    m.transmission = 0;
    m.transparent = true;
    if (!m.opacity || m.opacity >= 1) m.opacity = 0.72;
    m.depthWrite = false;
  }
  m.envMapIntensity = 0.4;
  if (name === 'glass' || name === 'window') {
    m.color.setRGB(0.012, 0.016, 0.02);
    m.metalness = 0.05;
    m.roughness = 0.14;
    if ('clearcoat' in m) { m.clearcoat = 1; m.clearcoatRoughness = 0.08; }
    m.opacity = Math.min(m.opacity ?? 1, 0.84);
    m.transparent = true;
    m.depthWrite = false;
    m.envMapIntensity = 0.42;
  } else if (name === 'silver') {
    m.metalness = 0.82;
    m.roughness = 0.38;
    if ('clearcoat' in m) { m.clearcoat = 0.3; m.clearcoatRoughness = 0.22; }
    m.envMapIntensity = 0.42;
  } else if (name === 'rubber' || name === 'full_black' || name === 'plastic') {
    m.metalness = name === 'plastic' ? 0.2 : 0;
    m.roughness = 0.82;
    if ('clearcoat' in m) m.clearcoat = 0;
    m.envMapIntensity = 0.3;
  } else if (name === 'tex_shiny') {
    m.roughness = Math.max(m.roughness ?? 0.4, 0.5);
    if ('clearcoat' in m) { m.clearcoat = 0.45; m.clearcoatRoughness = 0.18; }
    m.envMapIntensity = 0.38;
  } else if (name === 'lights') {
    m.opacity = 0.72;
    m.roughness = 0.08;
    m.metalness = 0.1;
    m.envMapIntensity = 1.1;
  } else {
    m.envMapIntensity = 0.36;
  }
  if (m.transparent) m.depthWrite = false;
  m.needsUpdate = true;
}

function makeGlowTexture() {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 512;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(256, 256, 8, 256, 256, 250);
  g.addColorStop(0, 'rgba(139,124,255,0.50)');
  g.addColorStop(0.4, 'rgba(109,120,255,0.22)');
  g.addColorStop(0.72, 'rgba(84,214,255,0.08)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 512, 512);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Fullscreen 3D Trader's Garage scene.
 * Renders the Porsche 911 on a circular glowing platform on a fixed canvas
 * behind the dashboard UI. Controlled via props:
 *   paint      — hex colour applied to the "paint" material
 *   resetNonce — increment to snap camera/pivot back to the home view
 */
export default function GarageScene({ paint = '#b0172a', resetNonce = 0 }) {
  const stageRef = useRef(null);
  const loaderRef = useRef(null);
  const loaderBarRef = useRef(null);
  const loaderPctRef = useRef(null);
  const apiRef = useRef(null);
  const paintRef = useRef(paint);
  paintRef.current = paint;

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;

    const canvas = document.createElement('canvas');
    canvas.className = 'dashv2-canvas';
    canvas.setAttribute('aria-label', 'Interactive 3D Porsche 911 Carrera 4S — drag to rotate');
    stage.appendChild(canvas);

    // Reset the loader overlay for every mount (React StrictMode mounts twice in dev).
    const loaderEl = loaderRef.current;
    if (loaderEl) {
      loaderEl.classList.remove('done', 'error');
      const title = loaderEl.querySelector('strong');
      if (title) title.textContent = 'Warming up the 911…';
      const barWrap = loaderEl.querySelector('.dashv2-loader-bar');
      if (barWrap) barWrap.style.display = '';
    }
    if (loaderPctRef.current) loaderPctRef.current.textContent = 'Loading model · 0%';
    if (loaderBarRef.current) {
      loaderBarRef.current.style.width = '0%';
      loaderBarRef.current.classList.add('indeterminate');
    }

    let disposed = false;
    let renderer;
    let controls;
    let pivot;
    let rim = null;
    let glow = null;
    let resumeTimer = null;
    let resizeObserver = null;
    let cleanupVisibility = null;
    const paints = [];

    const fail = (message) => {
      if (!loaderEl) return;
      loaderEl.classList.add('error');
      const title = loaderEl.querySelector('strong');
      if (title) title.textContent = '3D viewer could not start';
      if (loaderPctRef.current) loaderPctRef.current.textContent = message;
      const bar = loaderEl.querySelector('.dashv2-loader-bar');
      if (bar) bar.style.display = 'none';
    };

    const onResize = () => {
      if (disposed || !renderer) return;
      const w = Math.max(1, stage.clientWidth || window.innerWidth);
      const h = Math.max(1, stage.clientHeight || window.innerHeight);
      renderer.setSize(w, h, false);
      const aspect = w / h;
      camera.aspect = aspect;
      // Narrow/short viewports: widen the FOV slightly so the full car + circle stay in frame.
      camera.fov = aspect < 1.4 ? Math.min(42, 30 * (1.4 / aspect)) : 30;
      camera.updateProjectionMatrix();
    };
    let camera;

    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
      // Cap the render resolution: a fullscreen 3D canvas at 2× DPR costs 4× the
      // pixels per frame and competes with page scrolling/typing on laptops.
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.25));
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.05;
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFShadowMap;
      // Shadow maps only need refreshing as the car turns — update them at half
      // rate instead of drawing a second 650k-triangle pass every frame.
      renderer.shadowMap.autoUpdate = false;

      const scene = new THREE.Scene();
      camera = new THREE.PerspectiveCamera(30, 1, 0.1, 120);
      camera.position.copy(HOME.pos);

      const pmrem = new THREE.PMREMGenerator(renderer);
      scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      if ('environmentIntensity' in scene) scene.environmentIntensity = 0.68;

      scene.add(new THREE.HemisphereLight(0xc7d4f2, 0x232738, 0.48));

      const key = new THREE.DirectionalLight(0xfff2e2, 2.1);
      key.position.set(5.5, 8.5, 6.5);
      key.castShadow = true;
      key.shadow.mapSize.set(1024, 1024);
      key.shadow.camera.left = -6; key.shadow.camera.right = 6;
      key.shadow.camera.top = 6; key.shadow.camera.bottom = -6;
      key.shadow.camera.near = 0.5; key.shadow.camera.far = 40;
      key.shadow.bias = -0.0004;
      key.shadow.radius = 3;
      scene.add(key);

      // Soft front fill so the camera-facing body stays bright in every paint.
      const fill = new THREE.DirectionalLight(0xfff4e6, 0.5);
      fill.position.set(2.5, 4.5, 9.5);
      scene.add(fill);

      const rimViolet = new THREE.DirectionalLight(0x8b7cff, 1.9);
      rimViolet.position.set(-7, 3, -6);
      scene.add(rimViolet);

      const rimCyan = new THREE.DirectionalLight(0x54d6ff, 1.3);
      rimCyan.position.set(7, 1.5, -6.5);
      scene.add(rimCyan);

      // Shadow catcher under everything
      const ground = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.ShadowMaterial({ opacity: 0.5 }));
      ground.rotation.x = -Math.PI / 2;
      ground.position.y = -0.002;
      ground.receiveShadow = true;
      scene.add(ground);

      // ── Circular stage / podium under the car ────────────────────────
      const stageGroup = new THREE.Group();
      scene.add(stageGroup);

      const deck = new THREE.Mesh(
        new THREE.CircleGeometry(STAGE_R, 96),
        new THREE.MeshPhysicalMaterial({
          color: 0x05050c,
          metalness: 0.25,
          roughness: 0.78,
          clearcoat: 0.18,
          clearcoatRoughness: 0.5,
          envMapIntensity: 0.15,
          transparent: true,
          opacity: 0.9,
        }),
      );
      deck.rotation.x = -Math.PI / 2;
      deck.position.y = 0.002;
      deck.receiveShadow = true;
      stageGroup.add(deck);

      // Primary rim — iris
      rim = new THREE.Mesh(
        new THREE.RingGeometry(STAGE_R * 0.985, STAGE_R, 160),
        new THREE.MeshBasicMaterial({ color: 0x8b7cff, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false }),
      );
      rim.rotation.x = -Math.PI / 2;
      rim.position.y = 0.008;
      stageGroup.add(rim);

      // Secondary inner ring — cyan
      const innerRim = new THREE.Mesh(
        new THREE.RingGeometry(STAGE_R * 0.84, STAGE_R * 0.848, 160),
        new THREE.MeshBasicMaterial({ color: 0x54d6ff, transparent: true, opacity: 0.32, blending: THREE.AdditiveBlending, depthWrite: false }),
      );
      innerRim.rotation.x = -Math.PI / 2;
      innerRim.position.y = 0.009;
      stageGroup.add(innerRim);

      // Soft circular glow — radial gradient texture, additive
      glow = new THREE.Mesh(
        new THREE.PlaneGeometry(1, 1),
        new THREE.MeshBasicMaterial({
          map: makeGlowTexture(),
          transparent: true,
          opacity: 0.5,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      );
      glow.rotation.x = -Math.PI / 2;
      glow.scale.set(7.6, 7.6, 1);
      glow.position.y = 0.012;
      stageGroup.add(glow);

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
      controls.target.copy(HOME.target);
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
        paints.forEach((m) => stylePaint(m, hex));
      };
      const resetView = () => {
        camera.position.copy(HOME.pos);
        controls.target.copy(HOME.target);
        pivot.rotation.y = CAR_YAW;
        controls.update();
      };
      apiRef.current = { applyPaint, resetView };

      onResize();
      window.addEventListener('resize', onResize);
      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(onResize);
        resizeObserver.observe(stage);
      }

      const loader = new GLTFLoader();
      loader.setMeshoptDecoder(MeshoptDecoder);
      loader.load(CAR_MODEL, (gltf) => {
        if (disposed) {
          gltf.scene.traverse((o) => {
            if (o.isMesh) {
              if (o.geometry) o.geometry.dispose();
              const mats = Array.isArray(o.material) ? o.material : [o.material];
              mats.forEach((m) => m && m.dispose());
            }
          });
          return;
        }
        const car = gltf.scene;

        // The GLB's "paint" material is a plain MeshStandardMaterial without
        // clearcoat — upgrade it to MeshPhysicalMaterial once per shared instance.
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

        // Normalise: centre the car, put the tyres on the deck, fixed length.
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
        pivot.rotation.y = CAR_YAW;

        applyPaint(paintRef.current);

        if (loaderBarRef.current) {
          loaderBarRef.current.classList.remove('indeterminate');
          loaderBarRef.current.style.width = '100%';
        }
        if (loaderPctRef.current) loaderPctRef.current.textContent = 'Ready';
        window.setTimeout(() => { if (!disposed && loaderEl) loaderEl.classList.add('done'); }, 250);
      }, (xhr) => {
        if (disposed) return;
        if (xhr && xhr.total) {
          if (loaderBarRef.current) {
            loaderBarRef.current.classList.remove('indeterminate');
            const pct = Math.min(99, Math.round((xhr.loaded / xhr.total) * 100));
            loaderBarRef.current.style.width = `${pct}%`;
            if (loaderPctRef.current) loaderPctRef.current.textContent = `Loading model · ${pct}%`;
          }
        } else if (xhr && xhr.loaded) {
          if (loaderBarRef.current) loaderBarRef.current.classList.add('indeterminate');
          if (loaderPctRef.current) loaderPctRef.current.textContent = `Loading model · ${(xhr.loaded / 1048576).toFixed(1)} MB`;
        }
      }, (err) => {
        if (disposed) return;
        console.error('Porsche model failed to load', err);
        fail('Could not load the 3D model');
      });

      // Pause rendering while the hero is off-screen or the tab is hidden.
      let inView = true;
      let visible = !document.hidden;
      const onVisibility = () => { visible = !document.hidden && inView; };
      let intersectionObserver = null;
      if (typeof IntersectionObserver !== 'undefined') {
        intersectionObserver = new IntersectionObserver((entries) => {
          inView = Boolean(entries[0]?.isIntersecting);
          visible = inView && !document.hidden;
        }, { rootMargin: '80px' });
        intersectionObserver.observe(stage);
      }
      document.addEventListener('visibilitychange', onVisibility);
      // While the user is actively scrolling this page, skip WebGL renders so
      // the scroll stays silky; the car resumes as soon as scrolling pauses.
      let lastScrollAt = -1e9;
      const onScroll = () => { lastScrollAt = performance.now(); };
      window.addEventListener('scroll', onScroll, { passive: true });
      cleanupVisibility = () => {
        document.removeEventListener('visibilitychange', onVisibility);
        window.removeEventListener('scroll', onScroll);
        if (intersectionObserver) intersectionObserver.disconnect();
      };

      const clock = new THREE.Clock();
      let lastFrame = clock.getElapsedTime();
      let shadowTick = 0;
      renderer.setAnimationLoop(() => {
        if (disposed) return;
        const t = clock.getElapsedTime();
        let dt = t - lastFrame;
        // While hidden/off-screen or actively scrolling, just keep the clock
        // synced so there is nothing to catch up on when rendering resumes.
        if (!visible || performance.now() - lastScrollAt < 90) {
          lastFrame = t;
          return;
        }
        // After the tab/window was hidden, rAF pauses, so the first frame back
        // reports a huge dt. Apply the missed auto-rotation in one clean step
        // without damping (otherwise the leftover delta makes the car spin fast
        // to catch up), then resume at the normal speed.
        if (dt > 0.25) {
          const damping = controls.enableDamping;
          controls.enableDamping = false;
          controls.update(dt);
          controls.enableDamping = damping;
          lastFrame = t;
          dt = 0;
        }
        // The car idles/auto-rotates slowly, so ~30 fps is indistinguishable from
        // 60 fps here and halves the GPU/CPU cost while the page stays interactive.
        // Do NOT advance lastFrame until a frame is actually rendered — otherwise
        // at 60 Hz every dt stays under 1/30 and the throttle skips forever.
        if (dt < 1 / 30) return;
        lastFrame = t;
        controls.update(Math.min(dt, 0.1)); // also clamp long frame drops so rotation never jumps
        if (rim) rim.material.opacity = 0.72 + Math.sin(t * 1.4) * 0.14;
        if (glow) glow.material.opacity = 0.46 + Math.sin(t * 1.4 + 0.6) * 0.06;
        shadowTick += 1;
        if (shadowTick < 3 || shadowTick % 2 === 0) renderer.shadowMap.needsUpdate = true;
        renderer.render(scene, camera);
      });
    } catch (err) {
      console.error('3D viewer failed', err);
      fail('WebGL is not available in this browser.');
    }

    return () => {
      disposed = true;
      window.removeEventListener('resize', onResize);
      if (resizeObserver) resizeObserver.disconnect();
      if (cleanupVisibility) cleanupVisibility();
      if (resumeTimer) window.clearTimeout(resumeTimer);
      if (controls) controls.dispose();
      if (renderer) {
        renderer.setAnimationLoop(null);
        renderer.dispose();
      }
      // Dispose geometries/materials/textures created for the scene and model.
      // (Traverse the scene root so the stage, rings and glow are cleaned too.)
      if (pivot) {
        pivot.parent?.traverse((o) => {
          if (!o.isMesh) return;
          if (o.geometry) o.geometry.dispose();
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          mats.forEach((m) => {
            if (!m) return;
            Object.values(m).forEach((v) => { if (v && v.isTexture) v.dispose(); });
            m.dispose();
          });
        });
      }
      if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
      apiRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (apiRef.current) apiRef.current.applyPaint(paint);
  }, [paint]);

  useEffect(() => {
    if (resetNonce > 0 && apiRef.current) apiRef.current.resetView();
  }, [resetNonce]);

  return (
    <div className="dashv2-scene" ref={stageRef} aria-hidden="true">
      <div className="dashv2-loader" ref={loaderRef} role="status" aria-label="Loading 3D model">
        <span className="dashv2-loader-icon"><i className="fa-solid fa-car-side" /></span>
        <strong>Warming up the 911…</strong>
        <small ref={loaderPctRef}>Loading model · 0%</small>
        <div className="dashv2-loader-bar"><i ref={loaderBarRef} /></div>
      </div>
    </div>
  );
}
