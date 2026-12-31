import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api } from '../api/client';

const AuthContext = createContext(null);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function shapeUser(me) {
  return me && me._id ? { ...me, activeMode: me.activeMode === 'forex' ? 'forex' : 'crypto' } : null;
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const userRef = useRef(null);
  userRef.current = user;

  // SYS-21: a transient 5xx/network failure on the session check must NOT sign the
  // user out. Only an explicit 401 (ended/no session) clears the user. Transient
  // failures retry with backoff; after the last retry the previous user is kept
  // (or /me is used if it succeeded) while the next refresh can recover.
  const refreshUser = useCallback(async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        // One round trip instead of two: the profile and the single-session check
        // run in parallel. If the session was replaced/ended (check fails) the user
        // is signed out even though /me itself would still answer.
        const [meRes, checkRes] = await Promise.allSettled([
          api.get('/api/auth/me'),
          api.get('/api/auth/session-check'),
        ]);
        if (checkRes.status === 'fulfilled') {
          const me = meRes.status === 'fulfilled' ? meRes.value : null;
          setUser(shapeUser(me));
          return;
        }
        const status = checkRes.reason?.status;
        if (status === 401 || status === 403) { setUser(null); return; }
        // Transient (500/network/timeout): retry.
        if (attempt < 2) { await wait(400 * (attempt + 1)); continue; }
        // Still transient after retries: keep the signed-in user when we already have one.
        const me = meRes.status === 'fulfilled' ? meRes.value : null;
        if (shapeUser(me)) setUser(shapeUser(me));
        else if (userRef.current) setUser(userRef.current);
        return;
      } catch {
        if (attempt < 2) { await wait(400 * (attempt + 1)); continue; }
        // Unexpected error: never drop a signed-in user because of a transient failure.
        return;
      }
    }
  }, []);

  // Global 401 from any authenticated API call (expired/replaced session) signs out;
  // ProtectedRoute then redirects to /login with the current path as ?next=.
  useEffect(() => {
    const onUnauthorized = () => { setUser(null); };
    window.addEventListener('scanr:unauthorized', onUnauthorized);
    return () => window.removeEventListener('scanr:unauthorized', onUnauthorized);
  }, []);

  const setActiveMode = useCallback(async (mode) => {
    const next = mode === 'forex' ? 'forex' : 'crypto';
    await api.post('/api/settings', { activeMode: next });
    setUser((prev) => (prev ? { ...prev, activeMode: next } : prev));
    return next;
  }, []);

  useEffect(() => {
    refreshUser().finally(() => setLoading(false));
  }, [refreshUser]);

  const login = useCallback(async (email, password, deviceFingerprint, totpCode) => {
    const result = await api.post('/api/auth/login', { email, password, deviceFingerprint, totpCode });
    api.reset(); // new auth generation: never share cached GETs from the previous session
    await refreshUser();
    return result;
  }, [refreshUser]);

  const register = useCallback(async (payload) => {
    const result = await api.post('/api/auth/register', payload);
    api.reset();
    await refreshUser();
    return result;
  }, [refreshUser]);

  const logout = useCallback(async () => {
    try { await api.post('/api/auth/logout'); } finally {
      api.reset();
      setUser(null);
    }
  }, []);

  const activeMode = user?.activeMode === 'forex' ? 'forex' : 'crypto';

  return (
    <AuthContext.Provider value={{ user, loading, login, register, logout, refreshUser, activeMode, setActiveMode }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
