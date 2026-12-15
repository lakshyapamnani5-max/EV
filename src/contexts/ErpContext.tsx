import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { BusinessDatabaseState, ModuleKey, UserAccount } from '../types';
import { erpClient, isImpersonatingSession } from '../services/database/client';

interface ToastMessage {
  id: string;
  type: 'success' | 'error' | 'info';
  text: string;
}

interface ErpContextValue {
  user: UserAccount | null;
  state: BusinessDatabaseState | null;
  loading: boolean;
  impersonatingFromAdmin: boolean;
  toasts: ToastMessage[];
  notify: (type: ToastMessage['type'], text: string) => void;
  dismissToast: (id: string) => void;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  loginAsCustomer: (account: UserAccount) => Promise<void>;
  returnToAdmin: () => Promise<void>;
  refreshState: () => Promise<void>;
  setStateDirectly: (next: BusinessDatabaseState) => void;
  updateCurrentUser: (nextUser: UserAccount) => void;
  hasPermission: (mod: ModuleKey) => boolean;
}

const ErpContext = createContext<ErpContextValue | null>(null);

export function ErpProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserAccount | null>(null);
  const [state, setState] = useState<BusinessDatabaseState | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [impersonatingFromAdmin, setImpersonatingFromAdmin] = useState<boolean>(false);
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
    if (!user) return;
    const next = await erpClient.getState();
    setState(next);
  }, [user]);

  const login = useCallback(async (email: string, password: string) => {
    setLoading(true);
    try {
      const res = await erpClient.login(email, password);
      setUser(res.user);
      setImpersonatingFromAdmin(false);
      const next = await erpClient.getState();
      setState(next);
      notify('success', `Signed in as ${res.user.name}`);
    } finally {
      setLoading(false);
    }
  }, [notify]);

  const logout = useCallback(async () => {
    await erpClient.logout();
    setUser(null);
    setState(null);
    setImpersonatingFromAdmin(false);
    notify('info', 'Signed out safely.');
  }, [notify]);

  const loginAsCustomer = useCallback(
    async (target: UserAccount) => {
      if (!user) throw new Error('Please sign in as Platform Admin first.');
      setLoading(true);
      try {
        const res = await erpClient.impersonateAccount(target, user);
        setUser(res.user);
        setState(res.state);
        setImpersonatingFromAdmin(isImpersonatingSession());
        notify(
          'success',
          `Signed in as ${res.user.subscription?.dealershipName || res.user.name} (${res.user.email})`
        );
      } finally {
        setLoading(false);
      }
    },
    [user, notify]
  );

  const returnToAdmin = useCallback(async () => {
    setLoading(true);
    try {
      const res = await erpClient.restoreAdminSession();
      setUser(res.user);
      setState(res.state);
      setImpersonatingFromAdmin(false);
      notify('info', 'Returned to Admin Provisioning Console.');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    let active = true;
    erpClient
      .restoreFirebaseSession()
      .then((res) => {
        if (!active) return;
        if (res) {
          setUser(res.user);
          setState(res.state);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Keep signed-in user record synced when their own business users map updates
  useEffect(() => {
    if (!user || !state?.users) return;
    if (user.isPlatformAdmin && !impersonatingFromAdmin) return;
    if (state.profile?.id && user.businessId && state.profile.id !== user.businessId) return;
    const latest =
      state.users[user.uid] ||
      Object.values(state.users).find(
        (u) => u.email.toLowerCase() === user.email.toLowerCase()
      );
    if (latest && latest.updatedAt && latest.updatedAt !== user.updatedAt) {
      setUser((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          ...latest,
          isPlatformAdmin: prev.isPlatformAdmin,
        };
      });
    }
  }, [state, user, impersonatingFromAdmin]);

  // Subscribe to Firebase Realtime Database for the active user's isolated businessId
  useEffect(() => {
    if (!user || !erpClient.isFirebaseLive) return;
    const isAdminHome = Boolean(user.isPlatformAdmin && !impersonatingFromAdmin);
    const unsub = erpClient.subscribeFirebaseBusiness(
      (liveState) => {
        setState((prev) => {
          if (!prev || prev.profile?.id !== liveState.profile?.id) {
            return liveState;
          }
          if (isAdminHome) {
            return {
              ...liveState,
              users: erpClient.mergeUsers(prev.users, liveState.users),
            };
          }
          return liveState;
        });
      },
      (err) => notify('error', `Realtime sync error: ${err.message}`),
      user.businessId
    );
    return () => unsub();
  }, [user?.uid, user?.businessId, user?.isPlatformAdmin, impersonatingFromAdmin, notify]);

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
        impersonatingFromAdmin,
        toasts,
        notify,
        dismissToast,
        login,
        logout,
        loginAsCustomer,
        returnToAdmin,
        refreshState,
        setStateDirectly: setState,
        updateCurrentUser: setUser,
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
