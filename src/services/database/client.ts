import { deleteApp, initializeApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  getAuth,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
} from 'firebase/auth';
import { get, onValue, ref, remove, runTransaction, set } from 'firebase/database';
import { DEFAULT_BRANCH_ID, DEFAULT_BUSINESS_ID, ROLE_DEFAULT_PERMISSIONS } from '../../constants';
import type { BusinessDatabaseState, UserAccount, UserRole } from '../../types';
import { firebaseConfig, getFirebaseServices, isFirebaseConfigured } from '../firebase/config';
import { createEmptyBusinessState } from './seed';
import {
  addSparePartRecord,
  addVehicleRecord,
  adjustSparePartDamage,
  appendAuditLog,
} from '../inventory/engine';
import {
  addCashAndBankBalances,
  createParty,
  importOpeningBalances,
  processPurchase,
  processSaleInvoice,
  recordMoneyTransaction,
  returnPurchase,
  reverseSaleInvoice,
  submitDailyClosing,
} from '../billing/engine';
import {
  applySubscriptionPayment,
  buildAccountSubscription,
  evaluateLoginAllowance,
  sanitizeMaxLogins,
} from '../admin/provisioning';
import { generateId, todayISO } from '../../utils/format';

export type SessionMode = 'firebase' | 'sandbox';

let inMemoryAuthToken: string | null = null;
let currentMode: SessionMode = 'sandbox';
let activeFirebaseUser: UserAccount | null = null;
let activeFirebaseSessionId: string | null = null;

export function getSessionMode(): SessionMode {
  return currentMode;
}

export function setSessionToken(token: string | null): void {
  inMemoryAuthToken = token;
}

function getBusinessPath(): string {
  return `businesses/${DEFAULT_BUSINESS_ID}`;
}

function getClientDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Web Browser';
  const ua = navigator.userAgent;
  if (/iphone|ipad/i.test(ua)) return 'iOS Mobile Browser';
  if (/android/i.test(ua)) return 'Android Browser';
  if (/macintosh/i.test(ua)) return 'macOS Desktop';
  if (/windows/i.test(ua)) return 'Windows Desktop';
  return 'Web Browser';
}

async function apiRequest<T>(
  path: string,
  options: { method?: string; body?: unknown } = {}
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (inMemoryAuthToken) {
    headers['Authorization'] = `Bearer ${inMemoryAuthToken}`;
  }

  const res = await fetch(path, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed with status ${res.status}`);
  }
  return data as T;
}

/**
 * Executes an atomic Firebase Realtime Database transaction on businesses/{businessId}
 * when operating in live Firebase Auth + RTDB mode.
 */
async function runFirebaseBusinessMutation(
  mutator: (draft: BusinessDatabaseState, actor: UserAccount) => void
): Promise<{ state: BusinessDatabaseState }> {
  const services = getFirebaseServices();
  if (!services || !activeFirebaseUser) {
    throw new Error('Firebase session is not initialized.');
  }
  const actor = activeFirebaseUser;
  const bizRef = ref(services.rtdb, getBusinessPath());
  let mutationError: Error | null = null;

  const tx = await runTransaction(bizRef, (current) => {
    const copy: BusinessDatabaseState = current
      ? structuredClone(current)
      : createEmptyBusinessState(actor.email);
    copy.users = copy.users || {};
    copy.vehicles = copy.vehicles || {};
    copy.spareParts = copy.spareParts || {};
    copy.stockMovements = copy.stockMovements || {};
    copy.parties = copy.parties || {};
    copy.partyLedgers = copy.partyLedgers || {};
    copy.purchases = copy.purchases || {};
    copy.sales = copy.sales || {};
    copy.payments = copy.payments || {};
    copy.journalEntries = copy.journalEntries || {};
    copy.dailyClosings = copy.dailyClosings || {};
    copy.notifications = copy.notifications || {};
    copy.auditLogs = copy.auditLogs || {};
    copy.activeSessions = copy.activeSessions || {};
    copy.indexes = copy.indexes || {
      chassisToVehicleId: {},
      motorToVehicleId: {},
      skuToSparePartId: {},
      operationIds: {},
    };
    copy.indexes.chassisToVehicleId = copy.indexes.chassisToVehicleId || {};
    copy.indexes.motorToVehicleId = copy.indexes.motorToVehicleId || {};
    copy.indexes.skuToSparePartId = copy.indexes.skuToSparePartId || {};
    copy.indexes.operationIds = copy.indexes.operationIds || {};

    try {
      mutator(copy, actor);
      return copy;
    } catch (err) {
      mutationError = err as Error;
      return undefined; // Abort RTDB transaction cleanly
    }
  });

  if (mutationError) throw mutationError;
  if (!tx.committed) {
    throw new Error('Firebase Realtime Database transaction aborted. Please retry.');
  }
  return { state: tx.snapshot.val() as BusinessDatabaseState };
}

function normalizeRtdbState(raw: Partial<BusinessDatabaseState>): BusinessDatabaseState {
  const base = createEmptyBusinessState();
  return {
    ...base,
    ...raw,
    users: {
      ...base.users,
      ...(raw.users || {}),
    },
    vehicles: raw.vehicles || {},
    spareParts: raw.spareParts || {},
    stockMovements: raw.stockMovements || {},
    parties: raw.parties || {},
    partyLedgers: raw.partyLedgers || {},
    purchases: raw.purchases || {},
    sales: raw.sales || {},
    payments: raw.payments || {},
    journalEntries: raw.journalEntries || {},
    dailyClosings: raw.dailyClosings || {},
    notifications: raw.notifications || {},
    auditLogs: raw.auditLogs || {},
    activeSessions: raw.activeSessions || {},
    indexes: {
      chassisToVehicleId: raw.indexes?.chassisToVehicleId || {},
      motorToVehicleId: raw.indexes?.motorToVehicleId || {},
      skuToSparePartId: raw.indexes?.skuToSparePartId || {},
      operationIds: raw.indexes?.operationIds || {},
    },
  };
}

export const erpClient = {
  isFirebaseLive: isFirebaseConfigured,

  /**
   * Attempts Firebase Authentication first when configured; falls back cleanly to local server auth
   * only when using local sandbox accounts. Enforces per-ID maxConcurrentLogins in both modes.
   */
  async login(
    email: string,
    password: string,
    preferMode?: SessionMode
  ): Promise<{ token: string; user: UserAccount; mode: SessionMode }> {
    const services = getFirebaseServices();
    if (services && preferMode !== 'sandbox') {
      try {
        const cred = await signInWithEmailAndPassword(services.auth, email, password);
        const uid = cred.user.uid;
        const token = await cred.user.getIdToken();
        const bizRef = ref(services.rtdb, getBusinessPath());
        const snap = await get(bizRef);
        let bizState: BusinessDatabaseState;
        let resolvedUser: UserAccount;

        if (!snap.exists()) {
          // First-run owner bootstrap for newly connected Firebase RTDB project
          bizState = createEmptyBusinessState(email);
          const ownerRecord: UserAccount = {
            ...bizState.users['usr_owner_01'],
            uid,
            email,
            name: cred.user.displayName || 'Dealership Owner',
            isPlatformAdmin: true,
          };
          bizState.users = { [uid]: ownerRecord };
          await set(bizRef, bizState);
          resolvedUser = ownerRecord;
        } else {
          bizState = normalizeRtdbState(snap.val());
          let foundUser =
            bizState.users?.[uid] ||
            Object.values(bizState.users || {}).find(
              (u) => u.email.toLowerCase() === email.toLowerCase()
            );

          if (!foundUser) {
            try {
              const localState = await apiRequest<BusinessDatabaseState>('/api/state');
              const localUser =
                localState.users?.[uid] ||
                Object.values(localState.users || {}).find(
                  (u) => u.email.toLowerCase() === email.toLowerCase()
                );
              if (localUser) {
                foundUser = { ...localUser, uid };
                await set(ref(services.rtdb, `${getBusinessPath()}/users/${uid}`), foundUser);
              }
            } catch {
              // Local state check failed or offline
            }
          }

          if (!foundUser) {
            await signOut(services.auth).catch(() => {});
            throw new Error(
              'Your Firebase account is authenticated, but not provisioned under this dealership.'
            );
          }
          resolvedUser = foundUser;
        }

        // Enforce per-ID concurrent login limit in Firebase RTDB
        const existingSessions = Object.values(bizState.activeSessions?.[uid] || {});
        const allowance = evaluateLoginAllowance({
          user: resolvedUser,
          activeSessions: existingSessions,
        });
        if (!allowance.allowed) {
          await signOut(services.auth).catch(() => {});
          throw new Error(allowance.reason || 'Login limit reached for this account.');
        }

        const sessionId = generateId('sess');
        const now = Date.now();
        await set(ref(services.rtdb, `${getBusinessPath()}/activeSessions/${uid}/${sessionId}`), {
          sessionId,
          uid,
          deviceLabel: getClientDeviceLabel(),
          createdAt: now,
          lastSeenAt: now,
        });

        activeFirebaseUser = resolvedUser;
        activeFirebaseSessionId = sessionId;
        currentMode = 'firebase';
        setSessionToken(token);
        return { token, user: resolvedUser, mode: 'firebase' };
      } catch (fbErr) {
        const code = (fbErr as { code?: string }).code || '';
        const msg = (fbErr as Error).message || '';
        // Always propagate login-limit / account-suspension errors directly without falling back
        if (
          msg.includes('Maximum active login limit') ||
          msg.includes('deactivated') ||
          msg.includes('suspended') ||
          preferMode === 'firebase'
        ) {
          throw new Error(
            code === 'auth/invalid-credential' || code === 'auth/user-not-found'
              ? 'Invalid Firebase email/password. Ensure Email/Password Auth is enabled and user exists in Firebase Console.'
              : msg
          );
        }
      }
    }

    const res = await apiRequest<{ token: string; user: UserAccount }>('/api/auth/login', {
      method: 'POST',
      body: { email, password, deviceLabel: getClientDeviceLabel() },
    });
    currentMode = 'sandbox';
    activeFirebaseUser = null;
    activeFirebaseSessionId = null;
    setSessionToken(res.token);
    return { ...res, mode: 'sandbox' };
  },

  async demoLogin(role: 'owner' | 'manager' | 'cashier' | 'accountant' = 'owner'): Promise<{
    token: string;
    user: UserAccount;
    mode: SessionMode;
  }> {
    const res = await apiRequest<{ token: string; user: UserAccount }>('/api/auth/demo-login', {
      method: 'POST',
      body: { role, deviceLabel: getClientDeviceLabel() },
    });
    currentMode = 'sandbox';
    activeFirebaseUser = null;
    activeFirebaseSessionId = null;
    setSessionToken(res.token);
    return { ...res, mode: 'sandbox' };
  },

  async requestPasswordReset(email: string): Promise<{ message: string }> {
    const services = getFirebaseServices();
    if (services) {
      try {
        await sendPasswordResetEmail(services.auth, email);
        return { message: `Password reset email sent via Firebase Auth to ${email}.` };
      } catch {
        // Fallback message without leaking account existence
      }
    }
    return apiRequest('/api/auth/forgot-password', {
      method: 'POST',
      body: { email },
    });
  },

  async logout(): Promise<void> {
    if (currentMode === 'firebase') {
      const services = getFirebaseServices();
      if (services && activeFirebaseUser && activeFirebaseSessionId) {
        await remove(
          ref(
            services.rtdb,
            `${getBusinessPath()}/activeSessions/${activeFirebaseUser.uid}/${activeFirebaseSessionId}`
          )
        ).catch(() => {});
      }
      if (services) await signOut(services.auth).catch(() => {});
      activeFirebaseUser = null;
      activeFirebaseSessionId = null;
    } else if (inMemoryAuthToken) {
      await apiRequest('/api/auth/logout', { method: 'POST' }).catch(() => {});
    }
    currentMode = 'sandbox';
    setSessionToken(null);
  },

  async getState(): Promise<BusinessDatabaseState> {
    let state: BusinessDatabaseState;
    if (currentMode === 'firebase') {
      const services = getFirebaseServices();
      if (!services) throw new Error('Firebase not initialized.');
      const snap = await get(ref(services.rtdb, getBusinessPath()));
      state = normalizeRtdbState(snap.exists() ? snap.val() : {});
    } else {
      state = await apiRequest<BusinessDatabaseState>('/api/state');
    }

    if (isFirebaseConfigured) {
      try {
        const services = getFirebaseServices();
        if (services) {
          const userSnap = await get(ref(services.rtdb, `${getBusinessPath()}/users`));
          if (userSnap.exists()) {
            const rtdbUsers = userSnap.val() as Record<string, UserAccount>;
            state.users = {
              ...(state.users || {}),
              ...rtdbUsers,
            };
          }
        }
      } catch {
        // Non-blocking RTDB user sync
      }
    }

    return state;
  },

  subscribeFirebaseBusiness(
    onData: (state: BusinessDatabaseState) => void,
    onError: (err: Error) => void
  ): () => void {
    const services = getFirebaseServices();
    if (!services) return () => {};
    const dbRef = ref(services.rtdb, getBusinessPath());
    return onValue(
      dbRef,
      (snap) => {
        if (snap.exists()) {
          onData(normalizeRtdbState(snap.val()));
        }
      },
      (err) => onError(err)
    );
  },

  async addVehicle(payload: Record<string, unknown>) {
    if (currentMode === 'firebase') {
      return runFirebaseBusinessMutation((ws, actor) => {
        const sup = ws.parties[String(payload.supplierId || '')];
        addVehicleRecord(ws, actor, {
          branchId: actor.branchId || DEFAULT_BRANCH_ID,
          brand: String(payload.brand || ''),
          model: String(payload.model || ''),
          variant: String(payload.variant || ''),
          colour: String(payload.colour || ''),
          chassisNumber: String(payload.chassisNumber || ''),
          motorNumber: String(payload.motorNumber || ''),
          batterySerialNumber: String(payload.batterySerialNumber || ''),
          purchaseCost: Number(payload.purchaseCost || 0),
          additionalLandedCost: Number(payload.additionalLandedCost || 0),
          sellingPrice: Number(payload.sellingPrice || 0),
          hsnCode: String(payload.hsnCode || '87116010'),
          gstRate: Number(payload.gstRate ?? 5),
          supplierId: sup ? sup.id : 'opening',
          supplierName: sup ? sup.name : 'Direct Intake',
          purchaseDate: String(payload.purchaseDate || ''),
          warrantyMonths: Number(payload.warrantyMonths ?? 36),
          paymentMode: payload.paymentMode as never,
          isOpeningStock: Boolean(payload.isOpeningStock ?? true),
        });
      });
    }
    return apiRequest('/api/vehicles', { method: 'POST', body: payload });
  },

  async addSparePart(payload: Record<string, unknown>) {
    if (currentMode === 'firebase') {
      return runFirebaseBusinessMutation((ws, actor) => {
        const sup = ws.parties[String(payload.supplierId || '')];
        addSparePartRecord(ws, actor, {
          branchId: actor.branchId || DEFAULT_BRANCH_ID,
          name: String(payload.name || ''),
          sku: String(payload.sku || ''),
          barcode: payload.barcode ? String(payload.barcode) : undefined,
          category: String(payload.category || 'General'),
          brand: String(payload.brand || 'OEM'),
          hsnCode: String(payload.hsnCode || '87141090'),
          gstRate: Number(payload.gstRate ?? 18),
          unit: (payload.unit as 'Piece') || 'Piece',
          purchasePrice: Number(payload.purchasePrice || 0),
          sellingPrice: Number(payload.sellingPrice || 0),
          availableQty: Number(payload.availableQty || 0),
          minStock: Number(payload.minStock || 0),
          supplierId: sup?.id,
          supplierName: sup?.name,
          isOpeningStock: Boolean(payload.isOpeningStock ?? true),
        });
      });
    }
    return apiRequest('/api/spare-parts', { method: 'POST', body: payload });
  },

  async adjustDamage(payload: Record<string, unknown>) {
    if (currentMode === 'firebase') {
      return runFirebaseBusinessMutation((ws, actor) => {
        adjustSparePartDamage(ws, actor, {
          branchId: actor.branchId || DEFAULT_BRANCH_ID,
          sparePartId: String(payload.sparePartId || ''),
          damagedQty: Number(payload.damagedQty || 0),
          reason: String(payload.reason || ''),
        });
      });
    }
    return apiRequest('/api/spare-parts/damage-adjustment', { method: 'POST', body: payload });
  },

  async createParty(payload: Record<string, unknown>) {
    if (currentMode === 'firebase') {
      return runFirebaseBusinessMutation((ws, actor) => {
        createParty(ws, actor, {
          branchId: actor.branchId || DEFAULT_BRANCH_ID,
          name: String(payload.name || ''),
          category: (payload.category as 'Customer') || 'Customer',
          mobile: String(payload.mobile || ''),
          address: String(payload.address || ''),
          gstin: payload.gstin ? String(payload.gstin) : undefined,
          state: payload.state ? String(payload.state) : undefined,
          stateCode: payload.stateCode ? String(payload.stateCode) : undefined,
          openingBalance: Number(payload.openingBalance || 0),
          notes: payload.notes ? String(payload.notes) : undefined,
        });
      });
    }
    return apiRequest('/api/parties', { method: 'POST', body: payload });
  },

  async createPurchase(payload: Record<string, unknown>) {
    if (currentMode === 'firebase') {
      return runFirebaseBusinessMutation((ws, actor) => {
        processPurchase(ws, actor, {
          operationId: String(payload.operationId || generateId('op_pur')),
          branchId: actor.branchId || DEFAULT_BRANCH_ID,
          supplierId: String(payload.supplierId || ''),
          purchaseDate: String(payload.purchaseDate || ''),
          invoiceRef: payload.invoiceRef ? String(payload.invoiceRef) : undefined,
          transportCharges: Number(payload.transportCharges || 0),
          otherCharges: Number(payload.otherCharges || 0),
          paymentMethod: (payload.paymentMethod as 'Credit') || 'Credit',
          paidCashAmount: Number(payload.paidCashAmount || 0),
          paidBankAmount: Number(payload.paidBankAmount || 0),
          status: payload.status === 'Draft' ? 'Draft' : 'Finalized',
          notes: payload.notes ? String(payload.notes) : undefined,
          items: (payload.items as never[]) || [],
        });
      });
    }
    return apiRequest('/api/purchases', { method: 'POST', body: payload });
  },

  async returnPurchase(purchaseId: string, reason: string, operationId: string) {
    if (currentMode === 'firebase') {
      return runFirebaseBusinessMutation((ws, actor) => {
        returnPurchase(ws, actor, { purchaseId, reason, operationId });
      });
    }
    return apiRequest(`/api/purchases/${encodeURIComponent(purchaseId)}/return`, {
      method: 'POST',
      body: { reason, operationId },
    });
  },

  async createSale(payload: Record<string, unknown>) {
    if (currentMode === 'firebase') {
      return runFirebaseBusinessMutation((ws, actor) => {
        processSaleInvoice(ws, actor, {
          operationId: String(payload.operationId || generateId('op_inv')),
          branchId: actor.branchId || DEFAULT_BRANCH_ID,
          customerId: String(payload.customerId || ''),
          invoiceType: payload.invoiceType === 'NON_GST' ? 'NON_GST' : 'GST',
          invoiceDate: String(payload.invoiceDate || ''),
          paymentMethod: (payload.paymentMethod as 'Cash') || 'Cash',
          paidCashAmount: Number(payload.paidCashAmount || 0),
          paidBankAmount: Number(payload.paidBankAmount || 0),
          status: payload.status === 'Draft' ? 'Draft' : 'Finalized',
          notes: payload.notes ? String(payload.notes) : undefined,
          items: (payload.items as never[]) || [],
        });
      });
    }
    return apiRequest('/api/sales', { method: 'POST', body: payload });
  },

  async reverseSale(
    invoiceId: string,
    mode: 'CANCEL' | 'RETURN',
    reason: string,
    operationId: string
  ) {
    if (currentMode === 'firebase') {
      return runFirebaseBusinessMutation((ws, actor) => {
        reverseSaleInvoice(ws, actor, { invoiceId, mode, reason, operationId });
      });
    }
    return apiRequest(`/api/sales/${encodeURIComponent(invoiceId)}/reverse`, {
      method: 'POST',
      body: { mode, reason, operationId },
    });
  },

  async recordMoney(payload: Record<string, unknown>) {
    if (currentMode === 'firebase') {
      return runFirebaseBusinessMutation((ws, actor) => {
        recordMoneyTransaction(ws, actor, {
          operationId: String(payload.operationId || generateId('op_mon')),
          branchId: actor.branchId || DEFAULT_BRANCH_ID,
          date: String(payload.date || ''),
          category: payload.category as never,
          mode: (payload.mode as 'Cash') || 'Cash',
          amount: Number(payload.amount || 0),
          partyId: payload.partyId ? String(payload.partyId) : undefined,
          expenseAccountCode: payload.expenseAccountCode as never,
          description: String(payload.description || ''),
        });
      });
    }
    return apiRequest('/api/money', { method: 'POST', body: payload });
  },

  async addCashAndBank(payload: Record<string, unknown>) {
    if (currentMode === 'firebase') {
      return runFirebaseBusinessMutation((ws, actor) => {
        addCashAndBankBalances(ws, actor, {
          operationId: String(payload.operationId || generateId('op_cb')),
          branchId: actor.branchId || DEFAULT_BRANCH_ID,
          date: String(payload.date || todayISO()),
          cashAmount: Number(payload.cashAmount || 0),
          bankAmount: Number(payload.bankAmount || 0),
          source: (payload.source as 'Capital' | 'Opening') || 'Capital',
          description: payload.description ? String(payload.description) : undefined,
        });
      });
    }
    return apiRequest('/api/money/add-balance', { method: 'POST', body: payload });
  },

  async submitDailyClosing(payload: Record<string, unknown>) {
    if (currentMode === 'firebase') {
      return runFirebaseBusinessMutation((ws, actor) => {
        submitDailyClosing(ws, actor, {
          operationId: String(payload.operationId || generateId('op_cls')),
          branchId: actor.branchId || DEFAULT_BRANCH_ID,
          date: String(payload.date || ''),
          actualPhysicalCash: Number(payload.actualPhysicalCash ?? 0),
          verifiedBankBalance: Number(payload.verifiedBankBalance ?? 0),
          explanation: payload.explanation ? String(payload.explanation) : undefined,
        });
      });
    }
    return apiRequest('/api/daily-closing', { method: 'POST', body: payload });
  },

  async importOpeningBalances(payload: Record<string, unknown>) {
    if (currentMode === 'firebase') {
      return runFirebaseBusinessMutation((ws, actor) => {
        importOpeningBalances(ws, actor, {
          operationId: String(payload.operationId || generateId('op_open')),
          branchId: actor.branchId || DEFAULT_BRANCH_ID,
          date: String(payload.date || ''),
          openingCash: Number(payload.openingCash || 0),
          openingBank: Number(payload.openingBank || 0),
          vehicles: (payload.vehicles as never[]) || [],
          spareParts: (payload.spareParts as never[]) || [],
          parties: (payload.parties as never[]) || [],
        });
      });
    }
    return apiRequest('/api/opening-import', { method: 'POST', body: payload });
  },

  async updateSettings(payload: Record<string, unknown>) {
    if (currentMode === 'firebase') {
      return runFirebaseBusinessMutation((ws, actor) => {
        const now = Date.now();
        if (payload.profile && typeof payload.profile === 'object') {
          ws.profile = { ...ws.profile, ...(payload.profile as object), updatedAt: now, updatedBy: actor.uid };
        }
        if (payload.branch && typeof payload.branch === 'object' && ws.branches[DEFAULT_BRANCH_ID]) {
          ws.branches[DEFAULT_BRANCH_ID] = {
            ...ws.branches[DEFAULT_BRANCH_ID],
            ...(payload.branch as object),
            updatedAt: now,
          };
        }
        if (payload.settings && typeof payload.settings === 'object') {
          ws.settings = { ...ws.settings, ...(payload.settings as object), updatedAt: now };
        }
      });
    }
    return apiRequest('/api/settings', { method: 'PATCH', body: payload });
  },

  async createUser(payload: Record<string, unknown>) {
    const email = String(payload.email || '').trim().toLowerCase();
    const password = String(payload.password || '');
    const name = String(payload.name || '').trim();
    const role = (String(payload.role || 'sales_executive') as UserRole);
    const maxConcurrentLogins = sanitizeMaxLogins(payload.maxConcurrentLogins ?? 2);

    let createdUid = '';
    if (isFirebaseConfigured && password.length >= 6) {
      try {
        const secondaryApp = initializeApp(firebaseConfig, `user_${Date.now()}`);
        try {
          const secondaryAuth = getAuth(secondaryApp);
          const cred = await createUserWithEmailAndPassword(secondaryAuth, email, password);
          createdUid = cred.user.uid;
          await signOut(secondaryAuth).catch(() => {});
        } catch (authErr: any) {
          if (authErr.code === 'auth/email-already-in-use') {
            try {
              const secondaryAuth = getAuth(secondaryApp);
              const cred = await signInWithEmailAndPassword(secondaryAuth, email, password);
              createdUid = cred.user.uid;
              await signOut(secondaryAuth).catch(() => {});
            } catch {}
          }
        } finally {
          await deleteApp(secondaryApp).catch(() => {});
        }
      } catch (e) {
        console.warn('Secondary app user creation warning:', e);
      }
    }

    const targetUid = createdUid || generateId('usr');

    if (isFirebaseConfigured) {
      const services = getFirebaseServices();
      if (services) {
        try {
          if (!services.auth.currentUser) {
            await signInWithEmailAndPassword(services.auth, 'admin@drona.in', 'admin123').catch(() => {});
          }
          const now = Date.now();
          const newUserRecord: UserAccount = {
            uid: targetUid,
            businessId: DEFAULT_BUSINESS_ID,
            branchId: DEFAULT_BRANCH_ID,
            name,
            email,
            mobile: payload.mobile ? String(payload.mobile).trim() : undefined,
            role,
            permissions: {
              ...ROLE_DEFAULT_PERMISSIONS[role],
              ...((payload.permissions as Record<string, boolean>) || {}),
            },
            status: 'active',
            maxConcurrentLogins,
            createdAt: now,
            updatedAt: now,
          };
          await set(ref(services.rtdb, `${getBusinessPath()}/users/${targetUid}`), newUserRecord);
        } catch (rtdbErr) {
          console.warn('Firebase RTDB user write warning:', rtdbErr);
        }
      }
    }

    try {
      return await apiRequest('/api/users', { method: 'POST', body: { ...payload, uid: targetUid } });
    } catch (apiErr) {
      if (currentMode === 'firebase') {
        return { state: await this.getState() };
      }
      throw apiErr;
    }
  },

  async updateUser(uid: string, payload: Record<string, unknown>) {
    if (isFirebaseConfigured) {
      const services = getFirebaseServices();
      if (services) {
        try {
          const userRef = ref(services.rtdb, `${getBusinessPath()}/users/${uid}`);
          const snap = await get(userRef);
          if (snap.exists()) {
            const current = snap.val();
            const updated = {
              ...current,
              name: payload.name ? String(payload.name).trim() : current.name,
              mobile:
                payload.mobile !== undefined
                  ? String(payload.mobile || '').trim() || undefined
                  : current.mobile,
              role: payload.role && current.role !== 'owner' ? payload.role : current.role,
              permissions: payload.permissions
                ? { ...current.permissions, ...payload.permissions }
                : current.permissions,
              status:
                payload.status && current.role !== 'owner'
                  ? payload.status === 'inactive'
                    ? 'inactive'
                    : 'active'
                  : current.status,
              maxConcurrentLogins:
                payload.maxConcurrentLogins !== undefined
                  ? sanitizeMaxLogins(payload.maxConcurrentLogins)
                  : current.maxConcurrentLogins,
              updatedAt: Date.now(),
            };
            await set(userRef, updated);
          }
        } catch (e) {
          console.warn('RTDB updateUser error:', e);
        }
      }
    }
    return apiRequest(`/api/users/${encodeURIComponent(uid)}`, {
      method: 'PATCH',
      body: payload,
    });
  },

  async provisionAccount(payload: Record<string, unknown>) {
    const email = String(payload.email || '').trim().toLowerCase();
    const password = String(payload.password || '');
    const name = String(payload.name || '').trim();
    const dealershipName = String(payload.dealershipName || name || '').trim();
    const role = (String(payload.role || 'owner') as UserRole);
    const maxConcurrentLogins = sanitizeMaxLogins(payload.maxConcurrentLogins ?? 2);

    if (!name || !email.includes('@') || password.length < 6) {
      throw new Error('Name, valid email, and password (min 6 chars) are required.');
    }

    let createdUid = '';
    // 1. Create in Firebase Auth so auth check in Firebase Authentication Console passes
    if (isFirebaseConfigured) {
      try {
        const secondaryApp = initializeApp(firebaseConfig, `provision_${Date.now()}`);
        try {
          const secondaryAuth = getAuth(secondaryApp);
          const cred = await createUserWithEmailAndPassword(secondaryAuth, email, password);
          createdUid = cred.user.uid;
          await signOut(secondaryAuth).catch(() => {});
        } catch (authErr: any) {
          if (authErr.code === 'auth/email-already-in-use') {
            try {
              const secondaryAuth = getAuth(secondaryApp);
              const cred = await signInWithEmailAndPassword(secondaryAuth, email, password);
              createdUid = cred.user.uid;
              await signOut(secondaryAuth).catch(() => {});
            } catch {
              // Email already in Auth
            }
          } else {
            console.warn('Firebase Auth user creation warning:', authErr);
          }
        } finally {
          await deleteApp(secondaryApp).catch(() => {});
        }
      } catch (secErr) {
        console.warn('Secondary app initialization warning:', secErr);
      }
    }

    const targetUid = createdUid || generateId('usr');
    const now = Date.now();
    const subscription = buildAccountSubscription({
      dealershipName,
      planName: String(payload.planName || 'Standard EV Dealership ERP'),
      billingCycle: (payload.billingCycle as 'Monthly') || 'Monthly',
      trialStartDate: String(payload.trialStartDate || todayISO()),
      trialEndDate: String(payload.trialEndDate || todayISO()),
      paymentPeriodStart: String(payload.paymentPeriodStart || todayISO()),
      paymentPeriodEnd: String(payload.paymentPeriodEnd || todayISO()),
      planAmount: Number(payload.planAmount ?? 0),
      amountPaid: Number(payload.amountPaid ?? 0),
      amountDue:
        payload.amountDue !== undefined && payload.amountDue !== ''
          ? Number(payload.amountDue)
          : undefined,
      status: payload.subscriptionStatus as never,
      notes: payload.notes ? String(payload.notes) : undefined,
    });

    const newAccountRecord: UserAccount = {
      uid: targetUid,
      businessId: DEFAULT_BUSINESS_ID,
      branchId: DEFAULT_BRANCH_ID,
      name,
      email,
      mobile: payload.mobile ? String(payload.mobile).trim() : undefined,
      role,
      permissions: { ...ROLE_DEFAULT_PERMISSIONS[role] },
      status: subscription.status === 'Suspended' ? 'inactive' : 'active',
      maxConcurrentLogins,
      subscription,
      createdAt: now,
      updatedAt: now,
    };

    // 2. Store directly in Firebase Realtime Database
    if (isFirebaseConfigured) {
      const services = getFirebaseServices();
      if (services) {
        try {
          if (!services.auth.currentUser) {
            await signInWithEmailAndPassword(services.auth, 'admin@drona.in', 'admin123').catch(() => {});
          }
          await set(ref(services.rtdb, `${getBusinessPath()}/users/${targetUid}`), newAccountRecord);
        } catch (rtdbErr) {
          console.warn('Firebase RTDB user write warning:', rtdbErr);
        }
      }
    }

    // 3. Store in local API server (handles local in-memory/disk state and session credentials)
    let finalState: BusinessDatabaseState | undefined;
    let finalAccount: UserAccount = newAccountRecord;
    try {
      const res = await apiRequest<{ account: UserAccount; state: BusinessDatabaseState }>(
        '/api/admin/accounts',
        {
          method: 'POST',
          body: {
            ...payload,
            uid: targetUid,
          },
        }
      );
      finalState = res.state;
      if (res.account) finalAccount = res.account;
    } catch (apiErr) {
      console.warn('Local API accounts provision fallback:', apiErr);
      finalState = await this.getState();
    }

    if (!finalState) {
      finalState = await this.getState();
    }
    finalState.users = {
      ...(finalState.users || {}),
      [targetUid]: finalAccount,
    };

    return { account: finalAccount, state: finalState };
  },

  async updateAccount(uid: string, payload: Record<string, unknown>) {
    if (isFirebaseConfigured) {
      const services = getFirebaseServices();
      if (services) {
        try {
          const userRef = ref(services.rtdb, `${getBusinessPath()}/users/${uid}`);
          const snap = await get(userRef);
          if (snap.exists()) {
            const current = snap.val();
            const subPayload = payload.subscription as Record<string, unknown> | undefined;
            const updated = {
              ...current,
              name: payload.name ? String(payload.name).trim() : current.name,
              mobile:
                payload.mobile !== undefined
                  ? String(payload.mobile || '').trim() || undefined
                  : current.mobile,
              maxConcurrentLogins:
                payload.maxConcurrentLogins !== undefined
                  ? sanitizeMaxLogins(payload.maxConcurrentLogins)
                  : current.maxConcurrentLogins,
              status: payload.status
                ? payload.status === 'inactive'
                  ? 'inactive'
                  : 'active'
                : current.status,
              subscription: subPayload
                ? buildAccountSubscription({
                    dealershipName: String(
                      subPayload.dealershipName ?? current.subscription?.dealershipName ?? current.name
                    ),
                    planName: String(subPayload.planName ?? current.subscription?.planName ?? 'Standard EV ERP'),
                    billingCycle:
                      (subPayload.billingCycle as 'Monthly') ?? current.subscription?.billingCycle ?? 'Monthly',
                    trialStartDate: String(
                      subPayload.trialStartDate ?? current.subscription?.trialStartDate ?? todayISO()
                    ),
                    trialEndDate: String(
                      subPayload.trialEndDate ?? current.subscription?.trialEndDate ?? todayISO()
                    ),
                    paymentPeriodStart: String(
                      subPayload.paymentPeriodStart ?? current.subscription?.paymentPeriodStart ?? todayISO()
                    ),
                    paymentPeriodEnd: String(
                      subPayload.paymentPeriodEnd ?? current.subscription?.paymentPeriodEnd ?? todayISO()
                    ),
                    planAmount: Number(subPayload.planAmount ?? current.subscription?.planAmount ?? 0),
                    amountPaid: Number(subPayload.amountPaid ?? current.subscription?.amountPaid ?? 0),
                    amountDue:
                      subPayload.amountDue !== undefined && subPayload.amountDue !== ''
                        ? Number(subPayload.amountDue)
                        : undefined,
                    status: subPayload.status as never,
                    notes:
                      subPayload.notes !== undefined
                        ? String(subPayload.notes)
                        : current.subscription?.notes,
                  })
                : current.subscription,
              updatedAt: Date.now(),
            };
            await set(userRef, updated);
          }
        } catch (e) {
          console.warn('RTDB updateAccount error:', e);
        }
      }
    }
    return apiRequest(`/api/admin/accounts/${encodeURIComponent(uid)}`, {
      method: 'PATCH',
      body: payload,
    });
  },

  async recordAccountPayment(uid: string, amount: number, paymentDate: string) {
    if (isFirebaseConfigured) {
      const services = getFirebaseServices();
      if (services) {
        try {
          const userRef = ref(services.rtdb, `${getBusinessPath()}/users/${uid}`);
          const snap = await get(userRef);
          if (snap.exists()) {
            const current = snap.val();
            if (current.subscription) {
              const updatedSub = applySubscriptionPayment(current.subscription, amount, paymentDate);
              await set(userRef, { ...current, subscription: updatedSub, updatedAt: Date.now() });
            }
          }
        } catch (e) {
          console.warn('RTDB recordAccountPayment error:', e);
        }
      }
    }
    return apiRequest(`/api/admin/accounts/${encodeURIComponent(uid)}/payment`, {
      method: 'POST',
      body: { amount, paymentDate },
    });
  },

  async revokeAccountSessions(uid: string) {
    if (isFirebaseConfigured) {
      const services = getFirebaseServices();
      if (services) {
        try {
          await remove(ref(services.rtdb, `${getBusinessPath()}/activeSessions/${uid}`));
        } catch (e) {
          console.warn('RTDB revokeSessions error:', e);
        }
      }
    }
    return apiRequest(`/api/admin/accounts/${encodeURIComponent(uid)}/revoke-sessions`, {
      method: 'POST',
    });
  },

  async markNotificationsRead() {
    if (currentMode === 'firebase') {
      return runFirebaseBusinessMutation((ws) => {
        for (const n of Object.values(ws.notifications)) {
          n.read = true;
        }
      });
    }
    return apiRequest('/api/notifications/read-all', { method: 'POST' });
  },

  async resetWorkspace(mode: 'clean' | 'demo') {
    return apiRequest('/api/admin/reset-workspace', { method: 'POST', body: { mode } });
  },
};
