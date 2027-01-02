import { useEffect, useRef } from 'react';

/**
 * Fullscreen 3D Trader's Garage scene.
 * The WebGL renderer, GLB download/parse and shaders all run in a worker on an
 * OffscreenCanvas (garageScene.worker.js), so the dashboard's main thread stays
 * free for scrolling, clicks and typing while the model loads.
 * Props:
 *   paint      — hex colour applied to the "EXT_Carpaint" material (default Carmine Red #b0172a)
 *   resetNonce — increment to snap camera/pivot back to the home view
 */
export default function GarageScene({ paint = '#b0172a', resetNonce = 0 }) {
  const stageRef = useRef(null);
  const loaderRef = useRef(null);
  const loaderBarRef = useRef(null);
  const loaderPctRef = useRef(null);
  const workerRef = useRef(null);

  // Forward paint changes without restarting the scene.
  useEffect(() => {
    workerRef.current?.postMessage({ type: 'paint', color: paint });
  }, [paint]);

  useEffect(() => {
    if (resetNonce > 0) workerRef.current?.postMessage({ type: 'reset' });
  }, [resetNonce]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;

    const loaderEl = loaderRef.current;
    const fail = (message) => {
      if (!loaderEl) return;
      loaderEl.classList.add('error');
      const title = loaderEl.querySelector('strong');
      if (title) title.textContent = '3D viewer could not start';
      if (loaderPctRef.current) loaderPctRef.current.textContent = message;
      const bar = loaderEl.querySelector('.dashv2-loader-bar');
      if (bar) bar.style.display = 'none';
    };

    // Reset the loader overlay for every mount (React StrictMode mounts twice in dev).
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
    let worker = null;
    let canvas = null;
    let resizeObserver = null;
    let intersectionObserver = null;
    let doneTimer = null;
    let cleanupScene = null;
    let idleId = null;
    let idleTimer = null;

    const startScene = () => {
    try {
      if (typeof Worker === 'undefined') throw new Error('Web workers are not supported in this browser.');
      canvas = document.createElement('canvas');
      canvas.className = 'dashv2-canvas';
      canvas.setAttribute('aria-label', 'Interactive 3D Porsche 911 GT3 — drag to rotate');
      stage.appendChild(canvas);
      if (typeof canvas.transferControlToOffscreen !== 'function') throw new Error('Offscreen canvas is not supported in this browser.');
      const offscreen = canvas.transferControlToOffscreen();
      worker = new Worker(new URL('./garageScene.worker.js', import.meta.url), { type: 'module' });
      workerRef.current = worker;

      worker.onmessage = (event) => {
        if (disposed) return;
        const msg = event.data || {};
        if (msg.type === 'progress') {
          if (msg.pct != null) {
            if (loaderBarRef.current) {
              loaderBarRef.current.classList.remove('indeterminate');
              loaderBarRef.current.style.width = `${msg.pct}%`;
            }
            if (loaderPctRef.current) loaderPctRef.current.textContent = `Loading model · ${msg.pct}%`;
          } else if (msg.loadedMB != null) {
            if (loaderBarRef.current) loaderBarRef.current.classList.add('indeterminate');
            if (loaderPctRef.current) loaderPctRef.current.textContent = `Loading model · ${Number(msg.loadedMB).toFixed(1)} MB`;
          }
        } else if (msg.type === 'ready') {
          if (loaderBarRef.current) {
            loaderBarRef.current.classList.remove('indeterminate');
            loaderBarRef.current.style.width = '100%';
          }
          if (loaderPctRef.current) loaderPctRef.current.textContent = 'Ready';
          doneTimer = window.setTimeout(() => { if (!disposed && loaderEl) loaderEl.classList.add('done'); }, 250);
        } else if (msg.type === 'error') {
          console.error('Porsche model failed to load', msg.message);
          fail(msg.message || 'Could not load the 3D model');
        }
      };
      worker.onerror = (event) => {
        if (disposed) return;
        console.error('3D viewer worker error', event?.message);
        fail(event?.message || 'The 3D viewer could not start.');
      };

      const postSize = () => {
        if (!worker) return;
        const w = Math.max(1, stage.clientWidth || window.innerWidth);
        const h = Math.max(1, stage.clientHeight || window.innerHeight);
        worker.postMessage({ type: 'resize', width: w, height: h });
      };

      worker.postMessage({
        type: 'init',
        canvas: offscreen,
        width: Math.max(1, stage.clientWidth || window.innerWidth),
        height: Math.max(1, stage.clientHeight || window.innerHeight),
        dpr: window.devicePixelRatio || 1,
        paint,
      }, [offscreen]);

      window.addEventListener('resize', postSize);
      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(postSize);
        resizeObserver.observe(stage);
      }

      // Drag to rotate: forward pointer deltas to the worker.
      const onPointerDown = (e) => {
        if (e.button != null && e.button !== 0) return;
        try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
        worker.postMessage({ type: 'pointerdown', x: e.clientX, y: e.clientY });
      };
      const onPointerMove = (e) => {
        worker.postMessage({ type: 'pointermove', x: e.clientX, y: e.clientY });
      };
      const onPointerUp = (e) => {
        try { canvas.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
        worker.postMessage({ type: 'pointerup' });
      };
      canvas.addEventListener('pointerdown', onPointerDown);
      canvas.addEventListener('pointermove', onPointerMove);
      canvas.addEventListener('pointerup', onPointerUp);
      canvas.addEventListener('pointercancel', onPointerUp);

      const onScroll = () => worker.postMessage({ type: 'scroll' });
      window.addEventListener('scroll', onScroll, { passive: true });

      const onVisibility = () => worker.postMessage({ type: 'pause', paused: document.hidden });
      document.addEventListener('visibilitychange', onVisibility);

      if (typeof IntersectionObserver !== 'undefined') {
        intersectionObserver = new IntersectionObserver((entries) => {
          worker.postMessage({ type: 'visible', visible: Boolean(entries[0]?.isIntersecting) });
        }, { rootMargin: '80px' });
        intersectionObserver.observe(stage);
      }

      cleanupScene = () => {
        disposed = true;
        if (doneTimer) window.clearTimeout(doneTimer);
        if (resizeObserver) resizeObserver.disconnect();
        if (intersectionObserver) intersectionObserver.disconnect();
        window.removeEventListener('resize', postSize);
        window.removeEventListener('scroll', onScroll);
        document.removeEventListener('visibilitychange', onVisibility);
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('pointermove', onPointerMove);
        canvas.removeEventListener('pointerup', onPointerUp);
        canvas.removeEventListener('pointercancel', onPointerUp);
        try { worker.postMessage({ type: 'dispose' }); } catch (_) { /* ignore */ }
        try { worker.terminate(); } catch (_) { /* ignore */ }
        workerRef.current = null;
        if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
      };
    } catch (err) {
      console.error('3D viewer failed', err);
      if (canvas && canvas.parentNode) canvas.parentNode.removeChild(canvas);
      try { worker?.terminate(); } catch (_) { /* ignore */ }
      fail('WebGL is not available in this browser.');
    }
    };

    // Start on idle (1s cap) so dashboard data/first interaction win the
    // network and CPU first; the loader overlay covers the wait.
    if (typeof window.requestIdleCallback === 'function') {
      idleId = window.requestIdleCallback(startScene, { timeout: 1000 });
    } else {
      idleTimer = window.setTimeout(startScene, 0);
    }

    return () => {
      disposed = true;
      if (idleId != null && typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(idleId);
      if (idleTimer != null) window.clearTimeout(idleTimer);
      if (cleanupScene) cleanupScene();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
