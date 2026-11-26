import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { BusinessDatabaseState, ModuleKey, UserAccount } from '../types';
import { erpClient } from '../services/database/client';

interface ToastMessage {
  id: string;
  type: 'success' | 'error' | 'info';
  text: string;
}

interface ErpContextValue {
  user: UserAccount | null;
  state: BusinessDatabaseState | null;
  loading: boolean;
  toasts: ToastMessage[];
  notify: (type: ToastMessage['type'], text: string) => void;
  dismissToast: (id: string) => void;
  login: (email: string, password: string) => Promise<void>;
  demoLogin: (role?: 'owner' | 'manager' | 'cashier' | 'accountant') => Promise<void>;
  logout: () => Promise<void>;
  refreshState: () => Promise<void>;
  setStateDirectly: (next: BusinessDatabaseState) => void;
  hasPermission: (mod: ModuleKey) => boolean;
}

const ErpContext = createContext<ErpContextValue | null>(null);

export function ErpProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserAccount | null>(null);
  const [state, setState] = useState<BusinessDatabaseState | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const notify = useCallback((type: ToastMessage['type'], text: string) => {
    const id = `t_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev, { id, type, text }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const refreshState = useCallback(async () => {
    const next = await erpClient.getState();
    setState(next);
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    setLoading(true);
    try {
      const res = await erpClient.login(email, password);
      setUser(res.user);
      const next = await erpClient.getState();
      setState(next);
      notify('success', `Signed in as ${res.user.name}`);
    } finally {
      setLoading(false);
    }
  }, [notify]);

  const demoLogin = useCallback(
    async (role: 'owner' | 'manager' | 'cashier' | 'accountant' = 'owner') => {
      setLoading(true);
      try {
        const res = await erpClient.demoLogin(role);
        setUser(res.user);
        const next = await erpClient.getState();
        setState(next);
        notify('info', `Signed into Preview Sandbox as ${res.user.name} (${res.user.role})`);
      } finally {
        setLoading(false);
      }
    },
    [notify]
  );

  const logout = useCallback(async () => {
    await erpClient.logout();
    setUser(null);
    setState(null);
    notify('info', 'Signed out safely.');
  }, [notify]);

  // Capture ?autostart=1 synchronously before React Router strips search params on redirect
  const autostartRef = React.useRef<boolean>(
    typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('autostart') === '1'
  );

  useEffect(() => {
    if (autostartRef.current && !user) {
      autostartRef.current = false;
      demoLogin('owner').catch(() => {});
    }
  }, [demoLogin, user]);

  // Subscribe to Firebase Realtime Database when live Firebase is configured
  useEffect(() => {
    if (!user || !erpClient.isFirebaseLive) return;
    const unsub = erpClient.subscribeFirebaseBusiness(
      (liveState) => setState(liveState),
      (err) => notify('error', `Realtime sync error: ${err.message}`)
    );
    return () => unsub();
  }, [user, notify]);

  const hasPermission = useCallback(
    (mod: ModuleKey): boolean => {
      if (!user) return false;
      if (user.role === 'owner') return true;
      return Boolean(user.permissions[mod]);
    },
    [user]
  );

  return (
    <ErpContext.Provider
      value={{
        user,
        state,
        loading,
        toasts,
        notify,
        dismissToast,
        login,
        demoLogin,
        logout,
        refreshState,
        setStateDirectly: setState,
        hasPermission,
      }}
    >
      {children}
      {/* Clean toast notifications */}
      <div
        aria-live="polite"
        className="fixed bottom-4 right-4 z-[60] flex flex-col gap-2 max-w-sm w-full pointer-events-none no-print"
      >
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`pointer-events-auto flex items-center justify-between gap-3 px-4 py-3 rounded-lg border text-sm shadow-md bg-white ${
              t.type === 'error'
                ? 'border-[#FCA5A5] text-[#991B1B]'
                : t.type === 'success'
                ? 'border-[#86EFAC] text-[#166534]'
                : 'border-[#E5E7EB] text-[#171717]'
            }`}
          >
            <span>{t.text}</span>
            <button
              type="button"
              onClick={() => dismissToast(t.id)}
              aria-label="Dismiss notification"
              className="text-xs opacity-70 hover:opacity-100 cursor-pointer"
            >
              ×
            </button>
          </div>
        ))}
      </div>
    </ErpContext.Provider>
  );
}

export function useErp(): ErpContextValue {
  const ctx = useContext(ErpContext);
  if (!ctx) throw new Error('useErp must be used inside ErpProvider');
  return ctx;
}
