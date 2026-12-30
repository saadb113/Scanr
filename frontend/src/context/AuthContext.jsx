import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api } from '../api/client';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  const refreshUser = useCallback(async () => {
    try {
      // One round trip instead of two: the profile and the single-session check
      // run in parallel. If the session was replaced/ended (check fails) the user
      // is signed out even though /me itself would still answer.
      const [meRes, checkRes] = await Promise.allSettled([
        api.get('/api/auth/me'),
        api.get('/api/auth/session-check'),
      ]);
      if (checkRes.status === 'rejected') { setUser(null); return; }
      const me = meRes.status === 'fulfilled' ? meRes.value : null;
      setUser(me && me._id ? { ...me, activeMode: me.activeMode === 'forex' ? 'forex' : 'crypto' } : null);
    } catch {
      setUser(null);
    }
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

  const login = useCallback(async (email, password, deviceFingerprint) => {
    const result = await api.post('/api/auth/login', { email, password, deviceFingerprint });
    await refreshUser();
    return result;
  }, [refreshUser]);

  const register = useCallback(async (payload) => {
    const result = await api.post('/api/auth/register', payload);
    await refreshUser();
    return result;
  }, [refreshUser]);

  const logout = useCallback(async () => {
    // AFF-02: saved promo code never survives logout/account change.
    try { localStorage.removeItem('scanr_promo_code'); } catch { /* ignore */ }
    await api.post('/api/auth/logout');
    setUser(null);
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
