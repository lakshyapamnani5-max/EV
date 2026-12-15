import { deleteApp, initializeApp } from 'firebase/app';
import {
  EmailAuthProvider,
  createUserWithEmailAndPassword,
  getAuth,
  onAuthStateChanged,
  reauthenticateWithCredential,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
} from 'firebase/auth';
import { get, onDisconnect, onValue, ref, remove, runTransaction, set } from 'firebase/database';
import { getDownloadURL, ref as storageRef, uploadBytes } from 'firebase/storage';
import { DEFAULT_BRANCH_ID, DEFAULT_BUSINESS_ID, ROLE_DEFAULT_PERMISSIONS } from '../../constants';
import type {
  BusinessDatabaseState,
  InvoiceSeriesType,
  PurchaseAttachmentRecord,
  UserAccount,
  UserRole,
} from '../../types';
import { firebaseConfig, getFirebaseServices, isFirebaseConfigured } from '../firebase/config';
import { createCustomerBusinessState, createEmptyBusinessState } from './seed';
import {
  addSparePartRecord,
  addVehicleRecord,
  adjustSparePartDamage,
  appendAuditLog,
  removeStockWithAuthorization,
} from '../inventory/engine';
import {
  addCashAndBankBalances,
  attachOrReplacePurchasePdf,
  createCreditNote,
  createParty,
  deletePartyWithAuthorization,
  deleteSaleInvoiceWithAuthorization,
  dispatchStockToDealer,
  getNextInvoiceNumberPreview,
  importOpeningBalances,
  processPurchase,
  processSaleInvoice,
  recordMoneyTransaction,
  returnDealerStock,
  returnPurchase,
  reverseSaleInvoice,
  submitDailyClosing,
  updatePartyKycOrDetails,
} from '../billing/engine';
import {
  applySubscriptionPayment,
  approveSubscriptionPaymentRequest,
  buildAccountSubscription,
  createSubscriptionPaymentRequest,
  evaluateLoginAllowance,
  rejectSubscriptionPaymentRequest,
  sanitizeMaxLogins,
  selectCustomerSubscriptionPlan,
  validateUpiId,
} from '../admin/provisioning';
import type {
  AdminUpiConfig,
  SubscriptionCycle,
  SubscriptionPaymentRequest,
} from '../../types';
import { generateId, sanitizeUserAccount, todayISO } from '../../utils/format';

export type SessionMode = 'firebase' | 'sandbox';

interface ImpersonationBackup {
  token: string | null;
  mode: SessionMode;
  businessId: string;
  adminUser: UserAccount;
  firebaseUser: UserAccount | null;
  firebaseSessionId: string | null;
}

let inMemoryAuthToken: string | null = null;
let currentMode: SessionMode = 'sandbox';
let activeBusinessId: string = DEFAULT_BUSINESS_ID;
let activeFirebaseUser: UserAccount | null = null;
let activeFirebaseSessionId: string | null = null;
let impersonationBackup: ImpersonationBackup | null = null;

export function getSessionMode(): SessionMode {
  return currentMode;
}

export function isImpersonatingSession(): boolean {
  return impersonationBackup !== null;
}

export function setSessionToken(token: string | null): void {
  inMemoryAuthToken = token;
}

function getBusinessPath(businessId: string = activeBusinessId): string {
  return `businesses/${businessId || DEFAULT_BUSINESS_ID}`;
}

function makeIsolatedBusinessId(uid: string): string {
  const clean = uid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 18);
  return `biz_${clean || generateId('t')}`;
}

function isLegacyDefaultBusinessId(bizId?: string): boolean {
  return !bizId || bizId === DEFAULT_BUSINESS_ID || bizId === 'biz_voltedge_main';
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

class StaticHostApiError extends Error {
  status: number;
  constructor(status: number) {
    super(`API unavailable on static host (status ${status})`);
    this.name = 'StaticHostApiError';
    this.status = status;
  }
}

const isKnownStaticHost =
  typeof window !== 'undefined' &&
  /\.(vercel\.app|netlify\.app|web\.app|firebaseapp\.com|pages\.dev)$/i.test(
    window.location.hostname
  );

let staticHostDetected = isKnownStaticHost;

function isStaticApiUnavailable(err: unknown): boolean {
  return (
    err instanceof StaticHostApiError ||
    (err instanceof Error && err.message.includes('API unavailable on static host'))
  );
}

function formatFirebaseAuthError(err: unknown): string {
  const code = (err as { code?: string })?.code || '';
  const msg = (err as Error)?.message || '';
  if (
    code === 'auth/invalid-credential' ||
    code === 'auth/wrong-password' ||
    code === 'auth/user-not-found'
  ) {
    return 'Invalid email or password. Please check your credentials and try again.';
  }
  if (code === 'auth/invalid-email') {
    return 'Please enter a valid email address.';
  }
  if (code === 'auth/too-many-requests') {
    return 'Too many failed sign-in attempts. Please wait a few minutes and try again.';
  }
  if (code === 'auth/user-disabled') {
    return 'This account has been disabled in Firebase Authentication.';
  }
  if (code === 'auth/network-request-failed') {
    return 'Network error while connecting to Firebase. Please check your internet connection.';
  }
  if (msg.includes('PERMISSION_DENIED') || code === 'PERMISSION_DENIED') {
    return 'Firebase Realtime Database denied access. Please verify your RTDB rules.';
  }
  return msg || 'Unable to sign in. Please verify your email and password.';
}

async function apiRequest<T>(
  path: string,
  options: { method?: string; body?: unknown } = {}
): Promise<T> {
  if (staticHostDetected) {
    throw new StaticHostApiError(404);
  }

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

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    staticHostDetected = true;
    throw new StaticHostApiError(res.status);
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed with status ${res.status}`);
  }
  return data as T;
}

async function writeCustomerBusinessNodesToRtdb(
  services: NonNullable<ReturnType<typeof getFirebaseServices>>,
  businessId: string,
  bizState: BusinessDatabaseState
): Promise<void> {
  const pathPrefix = getBusinessPath(businessId);
  await set(ref(services.rtdb, `${pathPrefix}/profile`), stripUndefinedDeep(bizState.profile));
  await set(ref(services.rtdb, `${pathPrefix}/settings`), stripUndefinedDeep(bizState.settings));
  await set(ref(services.rtdb, `${pathPrefix}/branches`), stripUndefinedDeep(bizState.branches));
  for (const [uKey, uVal] of Object.entries(bizState.users || {})) {
    await set(ref(services.rtdb, `${pathPrefix}/users/${uKey}`), stripUndefinedDeep(uVal));
  }
}

async function resolveUserBusinessIdInRtdb(
  services: NonNullable<ReturnType<typeof getFirebaseServices>>,
  uid: string,
  email?: string
): Promise<{ businessId: string; platformAccount?: UserAccount } | null> {
  const dirSnap = await get(ref(services.rtdb, `userDirectory/${uid}`)).catch(() => null);
  if (dirSnap?.exists()) {
    const dir = dirSnap.val() as { businessId?: string };
    if (dir?.businessId) {
      const pSnap = await get(ref(services.rtdb, `platformAccounts/${uid}`)).catch(() => null);
      return {
        businessId: dir.businessId,
        platformAccount: pSnap?.exists() ? (pSnap.val() as UserAccount) : undefined,
      };
    }
  }

  const pSnap = await get(ref(services.rtdb, `platformAccounts/${uid}`)).catch(() => null);
  if (pSnap?.exists()) {
    const acc = pSnap.val() as UserAccount;
    if (acc?.businessId) return { businessId: acc.businessId, platformAccount: acc };
  }

  const normalizedEmail = (email || '').trim().toLowerCase();
  if (normalizedEmail) {
    const allPlatformSnap = await get(ref(services.rtdb, 'platformAccounts')).catch(() => null);
    if (allPlatformSnap?.exists()) {
      const map = allPlatformSnap.val() as Record<string, UserAccount>;
      const match = Object.values(map).find(
        (u) => u?.email?.trim().toLowerCase() === normalizedEmail
      );
      if (match?.businessId) {
        return { businessId: match.businessId, platformAccount: match };
      }
    }
  }

  return null;
}

async function findRtdbUserRecord(
  uid: string,
  email?: string,
  explicitBusinessId?: string
): Promise<{ key: string; user: UserAccount; businessId: string } | null> {
  const services = getFirebaseServices();
  if (!services || !services.auth.currentUser) return null;

  const resolved = await resolveUserBusinessIdInRtdb(services, uid, email);
  const candidateBizId = explicitBusinessId || resolved?.businessId || activeBusinessId;

  const directSnap = await get(
    ref(services.rtdb, `${getBusinessPath(candidateBizId)}/users/${uid}`)
  ).catch(() => null);
  if (directSnap?.exists()) {
    return { key: uid, user: directSnap.val() as UserAccount, businessId: candidateBizId };
  }

  if (resolved?.platformAccount) {
    return {
      key: resolved.platformAccount.uid,
      user: resolved.platformAccount,
      businessId: candidateBizId,
    };
  }

  const targetEmail = (email || '').trim().toLowerCase();
  if (!targetEmail) return null;

  const allSnap = await get(ref(services.rtdb, `${getBusinessPath(candidateBizId)}/users`)).catch(
    () => null
  );
  if (!allSnap?.exists()) return null;
  const allUsers = allSnap.val() as Record<string, UserAccount>;
  for (const [key, acc] of Object.entries(allUsers)) {
    if (acc?.email?.trim().toLowerCase() === targetEmail) {
      return { key, user: acc, businessId: candidateBizId };
    }
  }
  return null;
}

/**
 * Firebase Realtime Database rejects any payload containing `undefined` anywhere
 * in the object tree. Strip all undefined keys recursively before writing.
 */
function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

/**
 * Merges two user maps while deduplicating records that share the same email
 * (preferring real Firebase Auth UIDs over local bootstrap placeholder IDs).
 */
function mergeUsersMap(
  baseUsers?: Record<string, UserAccount>,
  incomingUsers?: Record<string, UserAccount>
): Record<string, UserAccount> {
  const combined: UserAccount[] = [
    ...Object.values(baseUsers || {}),
    ...Object.values(incomingUsers || {}),
  ].filter((u): u is UserAccount => Boolean(u && u.uid && u.email));

  const byEmail = new Map<string, UserAccount>();
  for (const user of combined) {
    const key = user.email.trim().toLowerCase();
    const existing = byEmail.get(key);
    if (!existing) {
      byEmail.set(key, user);
      continue;
    }
    const existingIsLocalPlaceholder = existing.uid.startsWith('usr_');
    const candidateIsLocalPlaceholder = user.uid.startsWith('usr_');
    if (existingIsLocalPlaceholder && !candidateIsLocalPlaceholder) {
      byEmail.set(key, sanitizeUserAccount({
        ...existing,
        ...user,
        subscription: user.subscription || existing.subscription,
      }));
    } else if (!existingIsLocalPlaceholder && candidateIsLocalPlaceholder) {
      byEmail.set(key, sanitizeUserAccount({
        ...user,
        ...existing,
        subscription: existing.subscription || user.subscription,
      }));
    } else if ((user.updatedAt || 0) >= (existing.updatedAt || 0)) {
      byEmail.set(key, sanitizeUserAccount({
        ...existing,
        ...user,
        subscription: user.subscription || existing.subscription,
      }));
    } else {
      byEmail.set(key, sanitizeUserAccount({
        ...user,
        ...existing,
        subscription: existing.subscription || user.subscription,
      }));
    }
  }

  const result: Record<string, UserAccount> = {};
  for (const user of byEmail.values()) {
    result[user.uid] = user;
  }
  return result;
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
  const targetBizId = actor.businessId || activeBusinessId;
  const bizRef = ref(services.rtdb, getBusinessPath(targetBizId));
  let mutationError: Error | null = null;

  const tx = await runTransaction(bizRef, (current) => {
    const copy: BusinessDatabaseState = current
      ? structuredClone(current)
      : targetBizId === DEFAULT_BUSINESS_ID
      ? createEmptyBusinessState(actor.email)
      : createCustomerBusinessState({
          businessId: targetBizId,
          dealershipName: actor.subscription?.dealershipName || actor.name,
          ownerUser: actor,
        });
    copy.users = copy.users || {};
    copy.vehicles = copy.vehicles || {};
    copy.spareParts = copy.spareParts || {};
    copy.stockLots = copy.stockLots || {};
    copy.stockMovements = copy.stockMovements || {};
    copy.stockAdjustments = copy.stockAdjustments || {};
    copy.parties = copy.parties || {};
    copy.customerKyc = copy.customerKyc || {};
    copy.partyLedgers = copy.partyLedgers || {};
    copy.purchases = copy.purchases || {};
    copy.sales = copy.sales || {};
    copy.creditNotes = copy.creditNotes || {};
    copy.dealerAssignments = copy.dealerAssignments || {};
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
      invoiceNumbers: {},
      operationIds: {},
    };
    copy.indexes.chassisToVehicleId = copy.indexes.chassisToVehicleId || {};
    copy.indexes.motorToVehicleId = copy.indexes.motorToVehicleId || {};
    copy.indexes.skuToSparePartId = copy.indexes.skuToSparePartId || {};
    copy.indexes.invoiceNumbers = copy.indexes.invoiceNumbers || {};
    copy.indexes.operationIds = copy.indexes.operationIds || {};

    try {
      mutator(copy, actor);
      return stripUndefinedDeep(copy);
    } catch (err) {
      mutationError = err as Error;
      return undefined; // Abort RTDB transaction cleanly
    }
  });

  if (mutationError) throw mutationError;
  if (!tx.committed) {
    throw new Error('Firebase Realtime Database transaction aborted. Please retry.');
  }
  return { state: normalizeRtdbState(tx.snapshot.val() || {}) };
}

function normalizeRtdbState(raw: Partial<BusinessDatabaseState>): BusinessDatabaseState {
  const base = createEmptyBusinessState();
  const hasRawUsers = raw.users && Object.keys(raw.users).length > 0;
  return {
    ...base,
    ...raw,
    users: hasRawUsers ? (raw.users as Record<string, UserAccount>) : base.users,
    vehicles: raw.vehicles || {},
    spareParts: raw.spareParts || {},
    stockLots: raw.stockLots || {},
    stockMovements: raw.stockMovements || {},
    stockAdjustments: raw.stockAdjustments || {},
    parties: raw.parties || {},
    customerKyc: raw.customerKyc || {},
    partyLedgers: raw.partyLedgers || {},
    purchases: raw.purchases || {},
    sales: raw.sales || {},
    creditNotes: raw.creditNotes || {},
    dealerAssignments: raw.dealerAssignments || {},
    payments: raw.payments || {},
    journalEntries: raw.journalEntries || {},
    dailyClosings: raw.dailyClosings || {},
    notifications: raw.notifications || {},
    auditLogs: raw.auditLogs || {},
    activeSessions: raw.activeSessions || {},
    adminUpiConfig: raw.adminUpiConfig,
    subscriptionPaymentRequests: raw.subscriptionPaymentRequests || {},
    indexes: {
      chassisToVehicleId: raw.indexes?.chassisToVehicleId || {},
      motorToVehicleId: raw.indexes?.motorToVehicleId || {},
      skuToSparePartId: raw.indexes?.skuToSparePartId || {},
      invoiceNumbers: raw.indexes?.invoiceNumbers || {},
      operationIds: raw.indexes?.operationIds || {},
    },
  };
}

/**
 * Reauthenticates against Firebase Auth using owner email & password without storing plain-text credentials.
 */
async function verifyFirebaseOwnerCredential(
  ownerEmail: string,
  ownerPassword: string
): Promise<{ uid: string; email: string }> {
  const services = getFirebaseServices();
  if (!services) throw new Error('Firebase Auth is not configured.');
  const cleanEmail = ownerEmail.trim().toLowerCase();
  const cleanPass = String(ownerPassword || '');
  if (!cleanEmail || !cleanPass) {
    throw new Error('Owner email and password are required for authorization.');
  }

  if (
    services.auth.currentUser &&
    services.auth.currentUser.email?.toLowerCase() === cleanEmail
  ) {
    const credential = EmailAuthProvider.credential(cleanEmail, cleanPass);
    await reauthenticateWithCredential(services.auth.currentUser, credential);
    return { uid: services.auth.currentUser.uid, email: cleanEmail };
  }

  const secondaryApp = initializeApp(firebaseConfig, `owner_auth_${Date.now()}`);
  try {
    const secondaryAuth = getAuth(secondaryApp);
    const cred = await signInWithEmailAndPassword(secondaryAuth, cleanEmail, cleanPass);
    const uid = cred.user.uid;
    await signOut(secondaryAuth).catch(() => {});
    return { uid, email: cleanEmail };
  } finally {
    await deleteApp(secondaryApp).catch(() => {});
  }
}

export const erpClient = {
  isFirebaseLive: isFirebaseConfigured,
  mergeUsers: mergeUsersMap,

  /**
   * Attempts Firebase Authentication first when configured; falls back cleanly to local server auth
   * only when using local sandbox accounts. Enforces per-ID maxConcurrentLogins in both modes.
   */
  async login(
    email: string,
    password: string,
    preferMode?: SessionMode
  ): Promise<{ token: string; user: UserAccount; mode: SessionMode }> {
    const normalizedEmail = email.trim().toLowerCase();
    const services = getFirebaseServices();
    let firebaseLoginError: unknown = null;

    if (services && preferMode !== 'sandbox') {
      try {
        let cred;
        try {
          cred = await signInWithEmailAndPassword(services.auth, normalizedEmail, password);
        } catch (signInErr) {
          const errCode = (signInErr as { code?: string }).code || '';
          if (
            !staticHostDetected &&
            (errCode === 'auth/invalid-credential' || errCode === 'auth/user-not-found')
          ) {
            // Check server-side whether this is the initial admin account needing first-time Firebase Auth creation
            const check = await apiRequest<{ allowed: boolean }>('/api/auth/verify-admin-bootstrap', {
              method: 'POST',
              body: { email: normalizedEmail, password },
            }).catch(() => ({ allowed: false }));
            if (check.allowed) {
              cred = await createUserWithEmailAndPassword(services.auth, normalizedEmail, password);
            } else {
              throw signInErr;
            }
          } else {
            throw signInErr;
          }
        }

        const uid = cred.user.uid;
        const token = await cred.user.getIdToken();
        setSessionToken(token);

        // Determine isolated tenant businessId for this user BEFORE reading dealership state
        const resolved = await resolveUserBusinessIdInRtdb(services, uid, normalizedEmail);
        let targetBusinessId = resolved?.businessId || DEFAULT_BUSINESS_ID;
        let bizState: BusinessDatabaseState;
        let resolvedUser: UserAccount;

        if (!resolved && normalizedEmail !== 'admin@drona.in') {
          const defUsersSnap = await get(
            ref(services.rtdb, `${getBusinessPath(DEFAULT_BUSINESS_ID)}/users`)
          ).catch(() => null);
          if (defUsersSnap?.exists()) {
            const defUsers = defUsersSnap.val() as Record<string, UserAccount>;
            const matched =
              defUsers[uid] ||
              Object.values(defUsers).find(
                (u) => u?.email?.trim().toLowerCase() === normalizedEmail
              );
            if (matched) {
              if (!isLegacyDefaultBusinessId(matched.businessId)) {
                targetBusinessId = matched.businessId;
              } else if (matched.role === 'owner' && matched.subscription && !matched.isPlatformAdmin) {
                // Legacy provisioned customer never migrated out of default node -> isolate cleanly into 0000 tenant
                targetBusinessId = makeIsolatedBusinessId(uid);
              }
            }
          }
        }

        activeBusinessId = targetBusinessId;
        const bizRef = ref(services.rtdb, getBusinessPath(targetBusinessId));
        const snap = await get(bizRef);

        if (!snap.exists()) {
          if (targetBusinessId === DEFAULT_BUSINESS_ID) {
            // First-run owner bootstrap for empty/null Firebase RTDB project
            bizState = createEmptyBusinessState(normalizedEmail);
            const ownerRecord: UserAccount = {
              ...bizState.users['usr_owner_01'],
              uid,
              businessId: DEFAULT_BUSINESS_ID,
              email: normalizedEmail,
              name: cred.user.displayName || 'Admin',
              isPlatformAdmin: true,
            };
            bizState.users = { [uid]: ownerRecord };
            await writeCustomerBusinessNodesToRtdb(services, DEFAULT_BUSINESS_ID, bizState).catch(
              async () => {
                await set(bizRef, stripUndefinedDeep(bizState));
              }
            );
            resolvedUser = ownerRecord;
          } else if (resolved?.platformAccount) {
            // Newly provisioned customer signing in for first time -> initialize zeroed-out 0000 workspace
            const pAcc: UserAccount = {
              ...resolved.platformAccount,
              uid,
              businessId: targetBusinessId,
              isPlatformAdmin: false,
            };
            bizState = createCustomerBusinessState({
              businessId: targetBusinessId,
              dealershipName: pAcc.subscription?.dealershipName || pAcc.name,
              ownerUser: pAcc,
            });
            await writeCustomerBusinessNodesToRtdb(services, targetBusinessId, bizState);
            resolvedUser = pAcc;
          } else {
            await signOut(services.auth).catch(() => {});
            setSessionToken(null);
            activeBusinessId = DEFAULT_BUSINESS_ID;
            throw new Error(
              'Your Firebase account is authenticated, but not provisioned under any dealership.'
            );
          }
        } else {
          bizState = normalizeRtdbState(snap.val());
          let foundUser =
            bizState.users?.[uid] ||
            Object.values(bizState.users || {}).find(
              (u) => u.email.toLowerCase() === normalizedEmail
            ) ||
            resolved?.platformAccount;

          if (!foundUser && !staticHostDetected) {
            try {
              const localState = await apiRequest<BusinessDatabaseState>('/api/state');
              const localUser =
                localState.users?.[uid] ||
                Object.values(localState.users || {}).find(
                  (u) => u.email.toLowerCase() === normalizedEmail
                );
              if (localUser) {
                foundUser = { ...localUser, uid, businessId: targetBusinessId };
                await set(
                  ref(services.rtdb, `${getBusinessPath(targetBusinessId)}/users/${uid}`),
                  stripUndefinedDeep(foundUser)
                ).catch(() => {});
              }
            } catch {
              // Local state check failed or running on static host
            }
          }

          if (!foundUser) {
            await signOut(services.auth).catch(() => {});
            setSessionToken(null);
            activeBusinessId = DEFAULT_BUSINESS_ID;
            throw new Error(
              'Your Firebase account is authenticated, but not provisioned under this dealership.'
            );
          }
          resolvedUser = {
            ...foundUser,
            businessId: targetBusinessId,
          };
        }

        // Enforce per-ID concurrent login limit inside this dealership
        const existingSessions = Object.values(bizState.activeSessions?.[uid] || {});
        const allowance = evaluateLoginAllowance({
          user: resolvedUser,
          activeSessions: existingSessions,
        });
        if (!allowance.allowed) {
          if (resolvedUser.isPlatformAdmin && existingSessions.length > 0 && resolvedUser.status === 'active') {
            const sortedOldest = [...existingSessions].sort(
              (a, b) => (a.lastSeenAt || a.createdAt || 0) - (b.lastSeenAt || b.createdAt || 0)
            );
            const excess = Math.max(1, existingSessions.length - (resolvedUser.maxConcurrentLogins || 5) + 1);
            for (const stale of sortedOldest.slice(0, excess)) {
              await remove(
                ref(services.rtdb, `${getBusinessPath(targetBusinessId)}/activeSessions/${uid}/${stale.sessionId}`)
              ).catch(() => {});
            }
          } else {
            await signOut(services.auth).catch(() => {});
            setSessionToken(null);
            activeBusinessId = DEFAULT_BUSINESS_ID;
            throw new Error(allowance.reason || 'Login limit reached for this account.');
          }
        }

        const sessionId = generateId('sess');
        const now = Date.now();
        const sessionRef = ref(
          services.rtdb,
          `${getBusinessPath(targetBusinessId)}/activeSessions/${uid}/${sessionId}`
        );
        await set(sessionRef, {
          sessionId,
          uid,
          deviceLabel: getClientDeviceLabel(),
          createdAt: now,
          lastSeenAt: now,
        });
        onDisconnect(sessionRef).remove().catch(() => {});

        activeFirebaseUser = resolvedUser;
        activeFirebaseSessionId = sessionId;
        currentMode = 'firebase';
        setSessionToken(token);
        return { token, user: resolvedUser, mode: 'firebase' };
      } catch (fbErr) {
        firebaseLoginError = fbErr;
        const msg = (fbErr as Error).message || '';
        if (
          msg.includes('Maximum active login limit') ||
          msg.includes('deactivated') ||
          msg.includes('suspended') ||
          msg.includes('not provisioned') ||
          preferMode === 'firebase' ||
          staticHostDetected
        ) {
          throw new Error(formatFirebaseAuthError(fbErr));
        }
      }
    }

    try {
      const res = await apiRequest<{ token: string; user: UserAccount }>('/api/auth/login', {
        method: 'POST',
        body: { email, password, deviceLabel: getClientDeviceLabel() },
      });
      currentMode = 'sandbox';
      activeBusinessId = res.user.businessId || DEFAULT_BUSINESS_ID;
      activeFirebaseUser = null;
      activeFirebaseSessionId = null;
      setSessionToken(res.token);
      return { ...res, mode: 'sandbox' };
    } catch (apiErr) {
      if (isStaticApiUnavailable(apiErr) && firebaseLoginError) {
        throw new Error(formatFirebaseAuthError(firebaseLoginError));
      }
      if (isStaticApiUnavailable(apiErr)) {
        throw new Error('Unable to sign in. Please check your email and password.');
      }
      throw apiErr;
    }
  },

  async requestPasswordReset(email: string): Promise<{ message: string }> {
    const cleanEmail = email.trim();
    const services = getFirebaseServices();
    if (services) {
      try {
        await sendPasswordResetEmail(services.auth, cleanEmail);
        return { message: `Password reset email sent to ${cleanEmail}.` };
      } catch (err) {
        const code = (err as { code?: string })?.code || '';
        if (code === 'auth/invalid-email') {
          throw new Error('Please enter a valid email address.');
        }
        return {
          message: `If an account exists for ${cleanEmail}, a password reset link has been sent.`,
        };
      }
    }
    return apiRequest('/api/auth/forgot-password', {
      method: 'POST',
      body: { email: cleanEmail },
    });
  },

  async restoreFirebaseSession(): Promise<{ user: UserAccount; state: BusinessDatabaseState } | null> {
    if (!isFirebaseConfigured) return null;
    const services = getFirebaseServices();
    if (!services) return null;

    const fbUser = await new Promise<import('firebase/auth').User | null>((resolve) => {
      const unsub = onAuthStateChanged(services.auth, (u) => {
        unsub();
        resolve(u);
      });
    });

    if (!fbUser || !fbUser.email) return null;

    const match = await findRtdbUserRecord(fbUser.uid, fbUser.email);
    if (!match) return null;

    currentMode = 'firebase';
    activeBusinessId = match.businessId;
    const safeUser = sanitizeUserAccount(match.user);
    activeFirebaseUser = safeUser;
    const state = await this.getState();
    return { user: safeUser, state };
  },

  async logout(): Promise<void> {
    if (impersonationBackup) {
      await apiRequest('/api/auth/logout', { method: 'POST' }).catch(() => {});
      const prev = impersonationBackup;
      impersonationBackup = null;
      currentMode = prev.mode;
      activeBusinessId = prev.businessId;
      activeFirebaseUser = prev.firebaseUser;
      activeFirebaseSessionId = prev.firebaseSessionId;
      inMemoryAuthToken = prev.token;
    }
    if (currentMode === 'firebase') {
      const services = getFirebaseServices();
      if (services && activeFirebaseUser && activeFirebaseSessionId) {
        await remove(
          ref(
            services.rtdb,
            `${getBusinessPath(activeBusinessId)}/activeSessions/${activeFirebaseUser.uid}/${activeFirebaseSessionId}`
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
    activeBusinessId = DEFAULT_BUSINESS_ID;
    setSessionToken(null);
  },

  async getState(): Promise<BusinessDatabaseState> {
    let state: BusinessDatabaseState;
    let localServerState: BusinessDatabaseState | null = null;
    const isAdminHome =
      !isImpersonatingSession() &&
      Boolean(activeFirebaseUser?.isPlatformAdmin) &&
      activeBusinessId === DEFAULT_BUSINESS_ID;

    if (currentMode === 'firebase') {
      const services = getFirebaseServices();
      if (!services) throw new Error('Firebase not initialized.');
      const snap = await get(ref(services.rtdb, getBusinessPath(activeBusinessId)));
      state = normalizeRtdbState(snap.exists() ? snap.val() : {});

      if (isAdminHome) {
        const pSnap = await get(ref(services.rtdb, 'platformAccounts')).catch(() => null);
        if (pSnap?.exists()) {
          state.users = mergeUsersMap(state.users, pSnap.val() as Record<string, UserAccount>);
        }
        const reqSnap = await get(ref(services.rtdb, 'platformConfig/paymentRequests')).catch(
          () => null
        );
        if (reqSnap?.exists()) {
          state.subscriptionPaymentRequests = {
            ...(state.subscriptionPaymentRequests || {}),
            ...(reqSnap.val() as Record<string, SubscriptionPaymentRequest>),
          };
        }
      } else if (!state.adminUpiConfig) {
        const upiSnap = await get(ref(services.rtdb, 'platformConfig/upi')).catch(() => null);
        if (upiSnap?.exists()) {
          state.adminUpiConfig = upiSnap.val() as AdminUpiConfig;
        }
      }

      if (!staticHostDetected) {
        try {
          localServerState = await apiRequest<BusinessDatabaseState>('/api/state');
          if (isAdminHome && localServerState?.users) {
            state.users = mergeUsersMap(localServerState.users, state.users);
          }
          if (!state.adminUpiConfig && localServerState?.adminUpiConfig) {
            state.adminUpiConfig = localServerState.adminUpiConfig;
          }
          if (localServerState?.subscriptionPaymentRequests) {
            state.subscriptionPaymentRequests = {
              ...localServerState.subscriptionPaymentRequests,
              ...(state.subscriptionPaymentRequests || {}),
            };
          }
        } catch {
          // Ignore if server mirror unreachable
        }
      }
    } else {
      if (staticHostDetected && isFirebaseConfigured) {
        const services = getFirebaseServices();
        if (services && services.auth.currentUser) {
          currentMode = 'firebase';
          const snap = await get(ref(services.rtdb, getBusinessPath(activeBusinessId)));
          return normalizeRtdbState(snap.exists() ? snap.val() : {});
        }
        throw new Error('Your session expired. Please sign in again.');
      }
      state = await apiRequest<BusinessDatabaseState>('/api/state');
      if (isFirebaseConfigured && isAdminHome) {
        try {
          const services = getFirebaseServices();
          if (services && services.auth.currentUser) {
            const pSnap = await get(ref(services.rtdb, 'platformAccounts')).catch(() => null);
            if (pSnap?.exists()) {
              state.users = mergeUsersMap(state.users, pSnap.val() as Record<string, UserAccount>);
            }
          }
        } catch {
          // Non-blocking RTDB user sync
        }
      }
    }

    return state;
  },

  subscribeFirebaseBusiness(
    onData: (state: BusinessDatabaseState) => void,
    onError: (err: Error) => void,
    businessId?: string
  ): () => void {
    if (currentMode !== 'firebase') return () => {};
    const services = getFirebaseServices();
    if (!services) return () => {};
    const targetBizId = businessId || activeBusinessId;
    const dbRef = ref(services.rtdb, getBusinessPath(targetBizId));
    return onValue(
      dbRef,
      (snap) => {
        onData(normalizeRtdbState(snap.exists() ? snap.val() : {}));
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
          controllerNumber: String(payload.controllerNumber || ''),
          batterySerialNumber: String(payload.batterySerialNumber || ''),
          chargerSerialNumber: String(payload.chargerSerialNumber || ''),
          purchaseCost: Number(payload.purchaseCost || 0),
          additionalLandedCost: Number(payload.additionalLandedCost || 0),
          sellingPrice: Number(payload.sellingPrice || 0),
          hsnCode: String(payload.hsnCode || '87116010'),
          gstRate: Number(payload.gstRate ?? 5),
          gstInclusive: Boolean(payload.gstInclusive),
          supplierId: sup ? sup.id : 'opening',
          supplierName: sup ? sup.name : 'Direct Intake',
          purchaseDate: String(payload.purchaseDate || ''),
          warrantyMonths: Number(payload.warrantyMonths ?? 36),
          status: payload.status as never,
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
          productCategory: payload.productCategory as never,
          name: String(payload.name || ''),
          sku: String(payload.sku || ''),
          barcode: payload.barcode ? String(payload.barcode) : undefined,
          category: String(payload.category || 'General'),
          brand: String(payload.brand || 'OEM'),
          model: payload.model ? String(payload.model) : undefined,
          serialNumber: payload.serialNumber ? String(payload.serialNumber) : undefined,
          description: payload.description ? String(payload.description) : undefined,
          hsnCode: String(payload.hsnCode || '87141090'),
          gstRate: Number(payload.gstRate ?? 18),
          gstInclusive: Boolean(payload.gstInclusive),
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

  async removeStockWithAuthorization(payload: {
    operationId?: string;
    itemType: 'vehicle' | 'spare_part';
    itemId: string;
    lotId?: string;
    quantity: number;
    reason: 'Defective' | 'Damaged' | 'Missing' | 'Warranty Claim' | 'Wrong Entry' | 'Other';
    description: string;
    date: string;
    ownerEmail: string;
    ownerPassword: string;
  }) {
    if (currentMode === 'firebase') {
      const authRes = await verifyFirebaseOwnerCredential(payload.ownerEmail, payload.ownerPassword);
      return runFirebaseBusinessMutation((ws, actor) => {
        const ownerUser = Object.values(ws.users || {}).find(
          (u) => u.email.toLowerCase() === authRes.email && (u.role === 'owner' || u.isPlatformAdmin)
        );
        if (!ownerUser) {
          throw new Error('Authenticated user does not hold an active Owner role.');
        }
        removeStockWithAuthorization(ws, actor, {
          operationId: payload.operationId || generateId('op_rem'),
          branchId: actor.branchId || DEFAULT_BRANCH_ID,
          itemType: payload.itemType,
          itemId: payload.itemId,
          lotId: payload.lotId,
          quantity: payload.quantity,
          reason: payload.reason,
          description: payload.description,
          date: payload.date,
          ownerAuthorized: true,
          authorizedByUid: ownerUser.uid,
          authorizedByEmail: ownerUser.email,
        });
      });
    }
    return apiRequest('/api/stock/remove', { method: 'POST', body: payload });
  },

  async adjustDamage(payload: Record<string, unknown>) {
    if (currentMode === 'firebase') {
      return runFirebaseBusinessMutation((ws, actor) => {
        adjustSparePartDamage(ws, actor, {
          branchId: actor.branchId || DEFAULT_BRANCH_ID,
          sparePartId: String(payload.sparePartId || ''),
          lotId: payload.lotId ? String(payload.lotId) : undefined,
          damagedQty: Number(payload.damagedQty || 0),
          reason: String(payload.reason || ''),
        });
      });
    }
    return apiRequest('/api/spare-parts/damage-adjustment', { method: 'POST', body: payload });
  },

  async createParty(payload: Record<string, unknown>) {
    if (currentMode === 'firebase') {
      let createdPartyId = '';
      const res = await runFirebaseBusinessMutation((ws, actor) => {
        const p = createParty(ws, actor, {
          branchId: actor.branchId || DEFAULT_BRANCH_ID,
          name: String(payload.name || ''),
          category: (payload.category as 'Customer') || 'Customer',
          mobile: String(payload.mobile || ''),
          address: String(payload.address || ''),
          gstin: payload.gstin ? String(payload.gstin) : undefined,
          aadhaarNumber: payload.aadhaarNumber ? String(payload.aadhaarNumber) : undefined,
          panNumber: payload.panNumber ? String(payload.panNumber) : undefined,
          state: payload.state ? String(payload.state) : undefined,
          stateCode: payload.stateCode ? String(payload.stateCode) : undefined,
          openingBalance: Number(payload.openingBalance || 0),
          notes: payload.notes ? String(payload.notes) : undefined,
        });
        createdPartyId = p.id;
      });
      return { ...res, party: res.state.parties[createdPartyId] };
    }
    return apiRequest('/api/parties', { method: 'POST', body: payload });
  },

  async updatePartyDetails(partyId: string, payload: Record<string, unknown>) {
    if (currentMode === 'firebase') {
      return runFirebaseBusinessMutation((ws, actor) => {
        updatePartyKycOrDetails(ws, actor, partyId, {
          name: payload.name ? String(payload.name) : undefined,
          mobile: payload.mobile ? String(payload.mobile) : undefined,
          address: payload.address ? String(payload.address) : undefined,
          gstin: payload.gstin !== undefined ? String(payload.gstin) : undefined,
          aadhaarNumber: payload.aadhaarNumber !== undefined ? String(payload.aadhaarNumber) : undefined,
          panNumber: payload.panNumber !== undefined ? String(payload.panNumber) : undefined,
        });
      });
    }
    return apiRequest(`/api/parties/${encodeURIComponent(partyId)}`, { method: 'PATCH', body: payload });
  },

  async getCustomerKyc(partyId: string) {
    if (currentMode === 'firebase') {
      const services = getFirebaseServices();
      if (!services) return { kyc: null };
      const snap = await get(ref(services.rtdb, `${getBusinessPath()}/customerKyc/${partyId}`));
      return { kyc: snap.exists() ? snap.val() : null };
    }
    return apiRequest(`/api/parties/${encodeURIComponent(partyId)}/kyc`);
  },

  async uploadPurchasePdf(file: File, purchaseIdHint = 'draft'): Promise<PurchaseAttachmentRecord> {
    if (file.size > 15 * 1024 * 1024) {
      throw new Error('PDF attachment must be smaller than 15 MB.');
    }

    if (currentMode === 'firebase') {
      const services = getFirebaseServices();
      if (services?.storage && services.auth.currentUser) {
        try {
          const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
          const storagePath = `${getBusinessPath()}/purchases/${purchaseIdHint}/${Date.now()}_${safeName}`;
          const sRef = storageRef(services.storage, storagePath);
          await uploadBytes(sRef, file, { contentType: 'application/pdf' });
          const downloadUrl = await getDownloadURL(sRef);
          return {
            fileName: file.name,
            contentType: 'application/pdf',
            sizeBytes: file.size,
            storagePath,
            downloadUrl,
            uploadedAt: Date.now(),
            uploadedBy: services.auth.currentUser.email || 'user',
            version: 1,
          };
        } catch (err) {
          console.warn('Firebase Storage upload fallback:', err);
        }
      }
    }

    // Express server upload fallback for local dev or static fallback
    const base64Data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Failed to read PDF file.'));
      reader.readAsDataURL(file);
    });

    const res = await apiRequest<Omit<PurchaseAttachmentRecord, 'version'>>('/api/purchases/upload-pdf', {
      method: 'POST',
      body: { fileName: file.name, base64Data },
    });
    return { ...res, version: 1 };
  },

  async attachOrReplacePurchasePdf(purchaseId: string, attachment: PurchaseAttachmentRecord) {
    if (currentMode === 'firebase') {
      return runFirebaseBusinessMutation((ws, actor) => {
        attachOrReplacePurchasePdf(ws, actor, purchaseId, {
          fileName: attachment.fileName,
          contentType: attachment.contentType,
          sizeBytes: attachment.sizeBytes,
          storagePath: attachment.storagePath,
          downloadUrl: attachment.downloadUrl,
          uploadedAt: attachment.uploadedAt,
          uploadedBy: attachment.uploadedBy,
        });
      });
    }
    return apiRequest(`/api/purchases/${encodeURIComponent(purchaseId)}/attachment`, {
      method: 'POST',
      body: attachment,
    });
  },

  async createPurchase(payload: Record<string, unknown>) {
    if (currentMode === 'firebase') {
      return runFirebaseBusinessMutation((ws, actor) => {
        processPurchase(ws, actor, {
          operationId: String(payload.operationId || generateId('op_pur')),
          branchId: actor.branchId || DEFAULT_BRANCH_ID,
          purchaseCategory: payload.purchaseCategory as never,
          supplierId: String(payload.supplierId || ''),
          purchaseDate: String(payload.purchaseDate || ''),
          invoiceRef: payload.invoiceRef ? String(payload.invoiceRef) : undefined,
          attachment: payload.attachment as never,
          sparesCombinedAmount: Number(payload.sparesCombinedAmount || 0),
          sparesGstInclusive: Boolean(payload.sparesGstInclusive),
          sparesGstRate: payload.sparesGstRate !== undefined ? Number(payload.sparesGstRate) : undefined,
          sparesParticulars: (payload.sparesParticulars as never[]) || undefined,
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

  async getNextInvoiceNumber(series: InvoiceSeriesType, localState?: BusinessDatabaseState | null) {
    if (localState) {
      return { invoiceNumber: getNextInvoiceNumberPreview(localState, series) };
    }
    return apiRequest<{ invoiceNumber: string }>(`/api/sales/next-number?series=${encodeURIComponent(series)}`);
  },

  async createSale(payload: Record<string, unknown>) {
    if (currentMode === 'firebase') {
      let createdId = '';
      const res = await runFirebaseBusinessMutation((ws, actor) => {
        const out = processSaleInvoice(ws, actor, {
          operationId: String(payload.operationId || generateId('op_inv')),
          draftId: payload.draftId ? String(payload.draftId) : undefined,
          branchId: actor.branchId || DEFAULT_BRANCH_ID,
          customerId: String(payload.customerId || ''),
          invoiceType: payload.invoiceType === 'NON_GST' ? 'NON_GST' : 'GST',
          invoiceSeries: payload.invoiceSeries as never,
          transactionType: (payload.transactionType as never) || 'REGULAR',
          customInvoiceNumber: payload.customInvoiceNumber
            ? String(payload.customInvoiceNumber)
            : undefined,
          invoiceDate: String(payload.invoiceDate || ''),
          paymentMethod: (payload.paymentMethod as 'Cash') || 'Cash',
          paidCashAmount: Number(payload.paidCashAmount || 0),
          paidBankAmount: Number(payload.paidBankAmount || 0),
          dealerCommission: Number(payload.dealerCommission || 0),
          status: payload.status === 'Draft' ? 'Draft' : 'Finalized',
          additionalParticulars: (payload.additionalParticulars as string[]) || undefined,
          sparesCombinedAmount: Number(payload.sparesCombinedAmount || 0),
          sparesGstInclusive: Boolean(payload.sparesGstInclusive),
          sparesGstRate: payload.sparesGstRate !== undefined ? Number(payload.sparesGstRate) : undefined,
          sparesParticulars: (payload.sparesParticulars as never[]) || undefined,
          customerUpdates: (payload.customerUpdates as never) || undefined,
          notes: payload.notes ? String(payload.notes) : undefined,
          deliveryNote: payload.deliveryNote ? String(payload.deliveryNote) : undefined,
          deliveryNoteDate: payload.deliveryNoteDate ? String(payload.deliveryNoteDate) : undefined,
          termsOfDelivery: payload.termsOfDelivery ? String(payload.termsOfDelivery) : undefined,
          deliveryDescription: payload.deliveryDescription ? String(payload.deliveryDescription) : undefined,
          items: (payload.items as never[]) || [],
        });
        createdId = out.invoice.id;
      });
      return { ...res, invoice: res.state.sales[createdId] };
    }
    return apiRequest('/api/sales', { method: 'POST', body: payload });
  },

  async deleteSale(payload: {
    invoiceId: string;
    operationId?: string;
    ownerEmail: string;
    ownerPassword: string;
  }) {
    if (currentMode === 'firebase') {
      const authRes = await verifyFirebaseOwnerCredential(payload.ownerEmail, payload.ownerPassword);
      return runFirebaseBusinessMutation((ws, actor) => {
        const ownerUser = Object.values(ws.users || {}).find(
          (u) => u.email.toLowerCase() === authRes.email && (u.role === 'owner' || u.isPlatformAdmin)
        );
        if (!ownerUser) {
          throw new Error('Authenticated user does not hold an active Owner role.');
        }
        deleteSaleInvoiceWithAuthorization(ws, actor, {
          invoiceId: payload.invoiceId,
          operationId: payload.operationId || generateId('op_del_inv'),
          ownerAuthorized: true,
          authorizedByEmail: ownerUser.email,
        });
      });
    }
    return apiRequest('/api/sales/delete', { method: 'POST', body: payload });
  },

  async deleteParty(payload: {
    partyId: string;
    operationId?: string;
    ownerEmail: string;
    ownerPassword: string;
  }) {
    if (currentMode === 'firebase') {
      const authRes = await verifyFirebaseOwnerCredential(payload.ownerEmail, payload.ownerPassword);
      return runFirebaseBusinessMutation((ws, actor) => {
        const ownerUser = Object.values(ws.users || {}).find(
          (u) => u.email.toLowerCase() === authRes.email && (u.role === 'owner' || u.isPlatformAdmin)
        );
        if (!ownerUser) {
          throw new Error('Authenticated user does not hold an active Owner role.');
        }
        deletePartyWithAuthorization(ws, actor, {
          partyId: payload.partyId,
          operationId: payload.operationId || generateId('op_del_pty'),
          ownerAuthorized: true,
          authorizedByEmail: ownerUser.email,
        });
      });
    }
    return apiRequest('/api/parties/delete', { method: 'POST', body: payload });
  },

  async createCreditNote(payload: Record<string, unknown>) {
    if (currentMode === 'firebase') {
      let createdId = '';
      const res = await runFirebaseBusinessMutation((ws, actor) => {
        const out = createCreditNote(ws, actor, {
          operationId: String(payload.operationId || generateId('op_cn')),
          branchId: actor.branchId || DEFAULT_BRANCH_ID,
          customerId: String(payload.customerId || ''),
          originalInvoiceId: payload.originalInvoiceId ? String(payload.originalInvoiceId) : undefined,
          date: String(payload.date || todayISO()),
          type: (payload.type as never) || 'Partial',
          reason: String(payload.reason || ''),
          amount: Number(payload.amount || 0),
          gstRate: payload.gstRate !== undefined ? Number(payload.gstRate) : undefined,
          includesPhysicalReturn: Boolean(payload.includesPhysicalReturn),
          returnedVehicleIds: (payload.returnedVehicleIds as string[]) || undefined,
          returnedSpareItems: (payload.returnedSpareItems as never[]) || undefined,
          refundMode: (payload.refundMode as never) || 'None',
          refundAmount: payload.refundAmount !== undefined ? Number(payload.refundAmount) : undefined,
        });
        createdId = out.creditNote.id;
      });
      return { ...res, creditNote: res.state.creditNotes[createdId] };
    }
    return apiRequest('/api/credit-notes', { method: 'POST', body: payload });
  },

  async dispatchDealerStock(payload: Record<string, unknown>) {
    if (currentMode === 'firebase') {
      return runFirebaseBusinessMutation((ws, actor) => {
        dispatchStockToDealer(ws, actor, {
          operationId: String(payload.operationId || generateId('op_dlr')),
          branchId: actor.branchId || DEFAULT_BRANCH_ID,
          dealerId: String(payload.dealerId || ''),
          itemType: payload.itemType === 'vehicle' ? 'vehicle' : 'spare_part',
          itemId: String(payload.itemId || ''),
          lotId: payload.lotId ? String(payload.lotId) : undefined,
          quantity: Number(payload.quantity || 1),
          dispatchDate: String(payload.dispatchDate || todayISO()),
          agreedPrice: Number(payload.agreedPrice || 0),
          commissionAmount: Number(payload.commissionAmount || 0),
          advanceReceived: Number(payload.advanceReceived || 0),
          advanceMode: (payload.advanceMode as never) || 'Cash',
          terms: payload.terms ? String(payload.terms) : undefined,
        });
      });
    }
    return apiRequest('/api/dealer/dispatch', { method: 'POST', body: payload });
  },

  async returnDealerStock(assignmentId: string, payload?: { returnQuantity?: number; returnDate?: string; reason?: string }) {
    if (currentMode === 'firebase') {
      return runFirebaseBusinessMutation((ws, actor) => {
        returnDealerStock(ws, actor, {
          operationId: generateId('op_dret'),
          assignmentId,
          returnQuantity: payload?.returnQuantity,
          returnDate: payload?.returnDate,
          reason: payload?.reason,
        });
      });
    }
    return apiRequest(`/api/dealer/${encodeURIComponent(assignmentId)}/return`, {
      method: 'POST',
      body: { ...payload, operationId: generateId('op_dret') },
    });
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
      let ownerAuthorized = false;
      if (payload.category === 'Owner Withdrawal') {
        const authRes = await verifyFirebaseOwnerCredential(
          String(payload.ownerEmail || ''),
          String(payload.ownerPassword || '')
        );
        if (authRes.email) ownerAuthorized = true;
      }
      return runFirebaseBusinessMutation((ws, actor) => {
        if (payload.category === 'Owner Withdrawal') {
          const isValidOwner = Object.values(ws.users || {}).some(
            (u) =>
              u.email.toLowerCase() === String(payload.ownerEmail || '').trim().toLowerCase() &&
              (u.role === 'owner' || u.isPlatformAdmin) &&
              u.status === 'active'
          );
          if (!isValidOwner || !ownerAuthorized) {
            throw new Error('Owner authentication required for Owner Withdrawal.');
          }
        }
        recordMoneyTransaction(ws, actor, {
          operationId: String(payload.operationId || generateId('op_mon')),
          branchId: actor.branchId || DEFAULT_BRANCH_ID,
          date: String(payload.date || ''),
          category: payload.category as never,
          mode: (payload.mode as 'Cash') || 'Cash',
          amount: Number(payload.amount || 0),
          partyId: payload.partyId ? String(payload.partyId) : undefined,
          expenseAccountCode: payload.expenseAccountCode as never,
          expenseCategory: payload.expenseCategory as never,
          reason: payload.reason ? String(payload.reason) : undefined,
          authorizedByOwner: ownerAuthorized,
          description: String(payload.description || ''),
        });
      });
    }
    return apiRequest('/api/money', { method: 'POST', body: payload });
  },

  async configureOwnerSecurity(currentPassword: string, newPasscode: string) {
    if (currentMode === 'firebase' && staticHostDetected) {
      throw new Error('Owner Security Passcode setup requires Express backend or Cloud Functions.');
    }
    return apiRequest<{ configured: boolean; state: BusinessDatabaseState }>('/api/settings/owner-security', {
      method: 'POST',
      body: { currentPassword, newPasscode },
    });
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
      if (services && services.auth.currentUser) {
        try {
          const now = Date.now();
          const newUserRecord: UserAccount = {
            uid: targetUid,
            businessId: activeBusinessId,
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
          await set(
            ref(services.rtdb, `${getBusinessPath(activeBusinessId)}/users/${targetUid}`),
            stripUndefinedDeep(newUserRecord)
          );
          await set(ref(services.rtdb, `userDirectory/${targetUid}`), {
            uid: targetUid,
            email,
            businessId: activeBusinessId,
            role,
          }).catch(() => {});
        } catch (rtdbErr) {
          console.warn('Firebase RTDB user write warning:', rtdbErr);
        }
      }
    }

    if (staticHostDetected && currentMode === 'firebase') {
      return { state: await this.getState() };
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
    let rtdbUpdated = false;
    if (isFirebaseConfigured) {
      const services = getFirebaseServices();
      if (services && services.auth.currentUser) {
        const match = await findRtdbUserRecord(uid, String(payload.email || ''));
        if (match) {
          const current = match.user;
          const updated = {
            ...current,
            name: payload.name ? String(payload.name).trim() : current.name,
            mobile:
              payload.mobile !== undefined
                ? String(payload.mobile || '').trim() || undefined
                : current.mobile,
            role: payload.role && current.role !== 'owner' ? payload.role : current.role,
            permissions: payload.permissions
              ? { ...current.permissions, ...(payload.permissions as Record<string, boolean>) }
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
          await set(
            ref(services.rtdb, `${getBusinessPath(match.businessId)}/users/${match.key}`),
            stripUndefinedDeep(updated)
          );
          rtdbUpdated = true;
        }
      }
    }

    if (staticHostDetected && currentMode === 'firebase') {
      return { state: await this.getState() };
    }

    try {
      return await apiRequest(`/api/users/${encodeURIComponent(uid)}`, {
        method: 'PATCH',
        body: payload,
      });
    } catch (apiErr) {
      if (currentMode === 'firebase' && (rtdbUpdated || isStaticApiUnavailable(apiErr))) {
        return { state: await this.getState() };
      }
      throw apiErr;
    }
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
    // 1. Create / verify in Firebase Auth so customer login authenticates as THIS account
    if (isFirebaseConfigured) {
      const secondaryApp = initializeApp(firebaseConfig, `provision_${Date.now()}`);
      try {
        const secondaryAuth = getAuth(secondaryApp);
        const cred = await createUserWithEmailAndPassword(secondaryAuth, email, password);
        createdUid = cred.user.uid;
        await signOut(secondaryAuth).catch(() => {});
      } catch (authErr: any) {
        if (authErr?.code === 'auth/email-already-in-use') {
          try {
            const secondaryAuth = getAuth(secondaryApp);
            const cred = await signInWithEmailAndPassword(secondaryAuth, email, password);
            createdUid = cred.user.uid;
            await signOut(secondaryAuth).catch(() => {});
          } catch {
            // Check if already tracked in platformAccounts / RTDB before throwing
            const services = getFirebaseServices();
            if (services && services.auth.currentUser) {
              const existingMatch = await resolveUserBusinessIdInRtdb(services, '', email);
              if (existingMatch?.platformAccount?.uid) {
                createdUid = existingMatch.platformAccount.uid;
              }
            }
            if (!createdUid && staticHostDetected) {
              throw new Error(
                'This email already exists in Firebase Authentication with a different password.'
              );
            }
          }
        } else {
          console.warn('Firebase Auth user creation warning:', authErr);
        }
      } finally {
        await deleteApp(secondaryApp).catch(() => {});
      }
    }

    const targetUid = createdUid || generateId('usr');
    const newBusinessId = makeIsolatedBusinessId(targetUid);
    const now = Date.now();
    const subscription = buildAccountSubscription({
      dealershipName,
      planName: String(payload.planName || 'Standard EV Dealership ERP'),
      billingCycle: (payload.billingCycle as SubscriptionCycle) || 'Monthly',
      trialStartDate: String(payload.trialStartDate || todayISO()),
      trialEndDate: String(payload.trialEndDate || todayISO()),
      paymentPeriodStart: String(payload.paymentPeriodStart || todayISO()),
      paymentPeriodEnd: String(payload.paymentPeriodEnd || todayISO()),
      yearlyPrice:
        payload.yearlyPrice !== undefined && payload.yearlyPrice !== ''
          ? Number(payload.yearlyPrice)
          : undefined,
      quarterlyPrice:
        payload.quarterlyPrice !== undefined && payload.quarterlyPrice !== ''
          ? Number(payload.quarterlyPrice)
          : undefined,
      monthlyPrice:
        payload.monthlyPrice !== undefined && payload.monthlyPrice !== ''
          ? Number(payload.monthlyPrice)
          : undefined,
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
      businessId: newBusinessId,
      branchId: DEFAULT_BRANCH_ID,
      name,
      email,
      mobile: payload.mobile ? String(payload.mobile).trim() : undefined,
      role,
      permissions: { ...ROLE_DEFAULT_PERMISSIONS[role] },
      status: subscription.status === 'Suspended' ? 'inactive' : 'active',
      maxConcurrentLogins,
      subscription,
      isPlatformAdmin: false,
      createdAt: now,
      updatedAt: now,
    };

    const cleanAccountRecord = stripUndefinedDeep(newAccountRecord);
    const freshIsolatedBusiness = createCustomerBusinessState({
      businessId: newBusinessId,
      dealershipName,
      ownerUser: cleanAccountRecord,
    });

    // 2. Initialize isolated 0000 business + directory index in Firebase RTDB
    if (isFirebaseConfigured) {
      const services = getFirebaseServices();
      if (services && services.auth.currentUser) {
        try {
          await writeCustomerBusinessNodesToRtdb(services, newBusinessId, freshIsolatedBusiness);
          await set(ref(services.rtdb, `userDirectory/${targetUid}`), {
            uid: targetUid,
            email,
            businessId: newBusinessId,
            role,
          });
          await set(ref(services.rtdb, `platformAccounts/${targetUid}`), cleanAccountRecord);
        } catch (rtdbErr) {
          console.warn('Firebase RTDB multi-tenant provision warning:', rtdbErr);
        }
      }
    }

    // 3. Mirror to local Express multi-tenant backend when available
    let finalState: BusinessDatabaseState | undefined;
    let finalAccount: UserAccount = cleanAccountRecord;
    if (!(staticHostDetected && currentMode === 'firebase')) {
      try {
        const res = await apiRequest<{ account: UserAccount; state: BusinessDatabaseState }>(
          '/api/admin/accounts',
          {
            method: 'POST',
            body: {
              ...payload,
              uid: targetUid,
              businessId: newBusinessId,
            },
          }
        );
        finalState = res.state;
        if (res.account) finalAccount = res.account;
      } catch (apiErr) {
        if (!isStaticApiUnavailable(apiErr)) {
          console.warn('Local API accounts provision fallback:', apiErr);
        }
        finalState = await this.getState();
      }
    }

    if (!finalState) {
      finalState = await this.getState();
    }
    finalState.users = mergeUsersMap(finalState.users, { [targetUid]: finalAccount });

    return { account: finalAccount, state: finalState };
  },

  async updateAccount(uid: string, payload: Record<string, unknown>) {
    const existingFallback = payload.existingUser as UserAccount | undefined;
    const { existingUser: _omit, ...apiPayload } = payload;
    const emailForLookup = String(
      apiPayload.email || existingFallback?.email || ''
    )
      .trim()
      .toLowerCase();
    if (emailForLookup) {
      apiPayload.email = emailForLookup;
    }

    let rtdbUpdatedAccount: UserAccount | null = null;
    if (isFirebaseConfigured) {
      const services = getFirebaseServices();
      if (services && services.auth.currentUser) {
        try {
          const match = await findRtdbUserRecord(uid, emailForLookup, existingFallback?.businessId);
          const targetKey = match?.key || uid;
          const targetBizId = match?.businessId || existingFallback?.businessId || activeBusinessId;
          const userRef = ref(services.rtdb, `${getBusinessPath(targetBizId)}/users/${targetKey}`);
          const current: UserAccount | null = match?.user
            ? match.user
            : existingFallback
            ? { ...existingFallback, uid: targetKey }
            : null;

          if (current) {
            const subPayload = apiPayload.subscription as Record<string, unknown> | undefined;
            const updated: UserAccount = sanitizeUserAccount({
              ...current,
              name: apiPayload.name ? String(apiPayload.name).trim() : current.name,
              mobile:
                apiPayload.mobile !== undefined
                  ? String(apiPayload.mobile || '').trim() || undefined
                  : current.mobile,
              maxConcurrentLogins:
                apiPayload.maxConcurrentLogins !== undefined
                  ? sanitizeMaxLogins(apiPayload.maxConcurrentLogins)
                  : current.maxConcurrentLogins,
              status: apiPayload.status
                ? apiPayload.status === 'inactive'
                  ? 'inactive'
                  : 'active'
                : current.status,
              subscription: subPayload
                ? buildAccountSubscription({
                    dealershipName: String(
                      subPayload.dealershipName ??
                        current.subscription?.dealershipName ??
                        current.name
                    ),
                    planName: String(
                      subPayload.planName ?? current.subscription?.planName ?? 'Standard EV ERP'
                    ),
                    billingCycle:
                      (subPayload.billingCycle as SubscriptionCycle) ??
                      current.subscription?.billingCycle ??
                      'Monthly',
                    trialStartDate: String(
                      subPayload.trialStartDate ??
                        current.subscription?.trialStartDate ??
                        todayISO()
                    ),
                    trialEndDate: String(
                      subPayload.trialEndDate ?? current.subscription?.trialEndDate ?? todayISO()
                    ),
                    paymentPeriodStart: String(
                      subPayload.paymentPeriodStart ??
                        current.subscription?.paymentPeriodStart ??
                        todayISO()
                    ),
                    paymentPeriodEnd: String(
                      subPayload.paymentPeriodEnd ??
                        current.subscription?.paymentPeriodEnd ??
                        todayISO()
                    ),
                    yearlyPrice:
                      subPayload.yearlyPrice !== undefined && subPayload.yearlyPrice !== ''
                        ? Number(subPayload.yearlyPrice)
                        : current.subscription?.yearlyPrice,
                    quarterlyPrice:
                      subPayload.quarterlyPrice !== undefined && subPayload.quarterlyPrice !== ''
                        ? Number(subPayload.quarterlyPrice)
                        : undefined,
                    monthlyPrice:
                      subPayload.monthlyPrice !== undefined && subPayload.monthlyPrice !== ''
                        ? Number(subPayload.monthlyPrice)
                        : undefined,
                    planAmount: Number(
                      subPayload.planAmount ?? current.subscription?.planAmount ?? 0
                    ),
                    amountPaid: Number(
                      subPayload.amountPaid ?? current.subscription?.amountPaid ?? 0
                    ),
                    amountDue:
                      subPayload.amountDue !== undefined && subPayload.amountDue !== ''
                        ? Number(subPayload.amountDue)
                        : undefined,
                    status: subPayload.status as never,
                    lastPaymentDate: current.subscription?.lastPaymentDate,
                    paymentHistory: current.subscription?.paymentHistory,
                    notes:
                      subPayload.notes !== undefined
                        ? String(subPayload.notes)
                        : current.subscription?.notes,
                  })
                : current.subscription,
              updatedAt: Date.now(),
            });
            rtdbUpdatedAccount = stripUndefinedDeep(updated);
            await set(userRef, rtdbUpdatedAccount);
            if (!updated.isPlatformAdmin && targetBizId !== DEFAULT_BUSINESS_ID) {
              await set(ref(services.rtdb, `platformAccounts/${targetKey}`), rtdbUpdatedAccount).catch(
                () => {}
              );
            }
          }
        } catch (e) {
          console.warn('RTDB updateAccount error:', e);
        }
      }
    }

    if (staticHostDetected && currentMode === 'firebase') {
      const refreshed = await this.getState();
      if (rtdbUpdatedAccount) {
        refreshed.users = mergeUsersMap(refreshed.users, {
          [rtdbUpdatedAccount.uid]: rtdbUpdatedAccount,
        });
      }
      return { account: rtdbUpdatedAccount || undefined, state: refreshed };
    }

    try {
      const res = await apiRequest<{ account?: UserAccount; state: BusinessDatabaseState }>(
        `/api/admin/accounts/${encodeURIComponent(uid)}`,
        {
          method: 'PATCH',
          body: apiPayload,
        }
      );
      if (rtdbUpdatedAccount && res.state) {
        res.state.users = mergeUsersMap(res.state.users, {
          [rtdbUpdatedAccount.uid]: rtdbUpdatedAccount,
        });
      }
      return {
        account: rtdbUpdatedAccount || res.account,
        state: res.state,
      };
    } catch (apiErr) {
      if (currentMode === 'firebase' && (rtdbUpdatedAccount || isStaticApiUnavailable(apiErr))) {
        const refreshed = await this.getState();
        if (rtdbUpdatedAccount) {
          refreshed.users = mergeUsersMap(refreshed.users, {
            [rtdbUpdatedAccount.uid]: rtdbUpdatedAccount,
          });
        }
        return { account: rtdbUpdatedAccount || undefined, state: refreshed };
      }
      throw apiErr;
    }
  },

  async deleteAccount(uid: string, email?: string, businessId?: string) {
    if (isFirebaseConfigured) {
      const services = getFirebaseServices();
      if (services && services.auth.currentUser) {
        const match = await findRtdbUserRecord(uid, email, businessId);
        const targetKey = match?.key || uid;
        const targetBizId = match?.businessId || businessId;
        await remove(ref(services.rtdb, `platformAccounts/${targetKey}`)).catch(() => {});
        await remove(ref(services.rtdb, `userDirectory/${targetKey}`)).catch(() => {});
        if (targetBizId && targetBizId !== DEFAULT_BUSINESS_ID) {
          await remove(ref(services.rtdb, `businesses/${targetBizId}/users/${targetKey}`)).catch(() => {});
        }
        try {
          return await apiRequest(`/api/admin/accounts/${uid}`, { method: 'DELETE' });
        } catch (apiErr) {
          if (currentMode === 'firebase' || isStaticApiUnavailable(apiErr)) {
            return { ok: true, state: await this.getState() };
          }
          throw apiErr;
        }
      }
    }
    return apiRequest(`/api/admin/accounts/${uid}`, { method: 'DELETE' });
  },

  async recordAccountPayment(
    uid: string,
    amount: number,
    paymentDate: string,
    meta?: { email?: string; method?: string; reference?: string }
  ) {
    let rtdbUpdatedAccount: UserAccount | null = null;
    if (isFirebaseConfigured) {
      const services = getFirebaseServices();
      if (services && services.auth.currentUser) {
        try {
          const match = await findRtdbUserRecord(uid, meta?.email);
          if (match) {
            const current = match.user;
            if (current.subscription) {
              const updatedSub = applySubscriptionPayment(
                current.subscription,
                amount,
                paymentDate,
                {
                  method: meta?.method || 'Admin Recorded',
                  reference: meta?.reference,
                  recordedBy: activeFirebaseUser?.email || 'Admin',
                }
              );
              rtdbUpdatedAccount = stripUndefinedDeep({
                ...current,
                subscription: updatedSub,
                updatedAt: Date.now(),
              });
              await set(
                ref(services.rtdb, `${getBusinessPath(match.businessId)}/users/${match.key}`),
                rtdbUpdatedAccount
              );
              if (!current.isPlatformAdmin && match.businessId !== DEFAULT_BUSINESS_ID) {
                await set(
                  ref(services.rtdb, `platformAccounts/${match.key}`),
                  rtdbUpdatedAccount
                ).catch(() => {});
              }
            }
          }
        } catch (e) {
          console.warn('RTDB recordAccountPayment error:', e);
        }
      }
    }
    if (staticHostDetected && currentMode === 'firebase') {
      return { state: await this.getState() };
    }
    try {
      const res = await apiRequest<{ account?: UserAccount; state: BusinessDatabaseState }>(
        `/api/admin/accounts/${encodeURIComponent(uid)}/payment`,
        {
          method: 'POST',
          body: {
            amount,
            paymentDate,
            email: meta?.email,
            method: meta?.method,
            reference: meta?.reference,
          },
        }
      );
      if (rtdbUpdatedAccount && res.state) {
        res.state.users = mergeUsersMap(res.state.users, { [rtdbUpdatedAccount.uid]: rtdbUpdatedAccount });
      }
      return res;
    } catch (apiErr) {
      if (currentMode === 'firebase') {
        return { state: await this.getState() };
      }
      throw apiErr;
    }
  },

  async revokeAccountSessions(uid: string, email?: string) {
    if (isFirebaseConfigured) {
      const services = getFirebaseServices();
      if (services && services.auth.currentUser) {
        try {
          const match = await findRtdbUserRecord(uid, email);
          const targetBizId = match?.businessId || activeBusinessId;
          await remove(ref(services.rtdb, `${getBusinessPath(targetBizId)}/activeSessions/${uid}`));
        } catch (e) {
          console.warn('RTDB revokeSessions error:', e);
        }
      }
    }
    if (staticHostDetected && currentMode === 'firebase') {
      return { state: await this.getState() };
    }
    try {
      return await apiRequest(`/api/admin/accounts/${encodeURIComponent(uid)}/revoke-sessions`, {
        method: 'POST',
        body: email ? { email } : {},
      });
    } catch (apiErr) {
      if (currentMode === 'firebase') {
        return { state: await this.getState() };
      }
      throw apiErr;
    }
  },

  async impersonateAccount(
    target: UserAccount,
    currentAdmin: UserAccount
  ): Promise<{ user: UserAccount; state: BusinessDatabaseState }> {
    if (!currentAdmin.isPlatformAdmin) {
      throw new Error('Only Platform Administrators can sign in as a customer account.');
    }

    const services = isFirebaseConfigured ? getFirebaseServices() : null;
    let targetBusinessId =
      target.businessId && !isLegacyDefaultBusinessId(target.businessId)
        ? target.businessId
        : makeIsolatedBusinessId(target.uid);

    if (services?.auth.currentUser && isLegacyDefaultBusinessId(target.businessId)) {
      const resolved = await resolveUserBusinessIdInRtdb(services, target.uid, target.email);
      if (resolved?.businessId && !isLegacyDefaultBusinessId(resolved.businessId)) {
        targetBusinessId = resolved.businessId;
      }
    }

    let serverToken: string | null = null;
    let serverUser: Partial<UserAccount> | null = null;
    let serverState: BusinessDatabaseState | null = null;
    if (!(staticHostDetected && currentMode === 'firebase')) {
      try {
        const res = await apiRequest<{
          token: string;
          user: UserAccount;
          state?: BusinessDatabaseState;
        }>(`/api/admin/accounts/${encodeURIComponent(target.uid)}/impersonate`, {
          method: 'POST',
          body: {
            email: target.email,
            businessId: targetBusinessId,
            account: { ...target, businessId: targetBusinessId },
          },
        });
        serverToken = res.token;
        serverUser = res.user;
        serverState = res.state || null;
        if (res.user?.businessId && !isLegacyDefaultBusinessId(res.user.businessId)) {
          targetBusinessId = res.user.businessId;
        }
      } catch (apiErr) {
        if (currentMode !== 'firebase') {
          throw apiErr;
        }
      }
    }

    if (!impersonationBackup) {
      impersonationBackup = {
        token: inMemoryAuthToken,
        mode: currentMode,
        businessId: activeBusinessId,
        adminUser: currentAdmin,
        firebaseUser: activeFirebaseUser,
        firebaseSessionId: activeFirebaseSessionId,
      };
    }

    const safeTarget = sanitizeUserAccount(target);
    const impersonatedUser: UserAccount = {
      ...safeTarget,
      ...(serverUser || {}),
      businessId: targetBusinessId,
      subscription: target.subscription || serverUser?.subscription,
      isPlatformAdmin: false,
    };

    activeBusinessId = targetBusinessId;
    if (serverToken) {
      inMemoryAuthToken = serverToken;
    }

    if (currentMode === 'firebase') {
      activeFirebaseUser = impersonatedUser;
      if (services?.auth.currentUser) {
        const snap = await get(ref(services.rtdb, getBusinessPath(targetBusinessId))).catch(
          () => null
        );
        if (!snap || !snap.exists()) {
          const freshBiz = createCustomerBusinessState({
            businessId: targetBusinessId,
            dealershipName: impersonatedUser.subscription?.dealershipName || impersonatedUser.name,
            ownerUser: impersonatedUser,
          });
          await writeCustomerBusinessNodesToRtdb(services, targetBusinessId, freshBiz).catch(
            () => {}
          );
          await set(ref(services.rtdb, `userDirectory/${impersonatedUser.uid}`), {
            uid: impersonatedUser.uid,
            email: impersonatedUser.email,
            businessId: targetBusinessId,
            role: impersonatedUser.role,
          }).catch(() => {});
          return { user: impersonatedUser, state: freshBiz };
        }
      }
    }

    const state = serverState && currentMode !== 'firebase' ? serverState : await this.getState();
    return { user: impersonatedUser, state };
  },

  async restoreAdminSession(): Promise<{ user: UserAccount; state: BusinessDatabaseState }> {
    if (!impersonationBackup) {
      throw new Error('No active admin session to restore.');
    }
    await apiRequest('/api/auth/logout', { method: 'POST' }).catch(() => {});

    const prev = impersonationBackup;
    impersonationBackup = null;
    inMemoryAuthToken = prev.token;
    currentMode = prev.mode;
    activeBusinessId = prev.businessId || DEFAULT_BUSINESS_ID;
    activeFirebaseUser = prev.firebaseUser;
    activeFirebaseSessionId = prev.firebaseSessionId;

    const state = await this.getState();
    return { user: prev.adminUser, state };
  },

  async selectCustomerPlan(
    uid: string,
    payload: {
      billingCycle: SubscriptionCycle;
      payNow?: boolean;
      paymentMethod?: string;
      reference?: string;
      email?: string;
    }
  ): Promise<{ user?: UserAccount; state: BusinessDatabaseState }> {
    let rtdbUpdatedUser: UserAccount | null = null;
    if (isFirebaseConfigured) {
      const services = getFirebaseServices();
      if (services && services.auth.currentUser) {
        try {
          const match = await findRtdbUserRecord(uid, payload.email);
          if (match) {
            const current = match.user;
            if (current.subscription) {
              const nextSub = selectCustomerSubscriptionPlan(
                current.subscription,
                payload.billingCycle,
                {
                  payNow: false,
                  paymentMethod: payload.paymentMethod,
                  reference: payload.reference,
                  recordedBy: current.email,
                }
              );
              rtdbUpdatedUser = stripUndefinedDeep({
                ...current,
                subscription: nextSub,
                updatedAt: Date.now(),
              });
              await set(
                ref(services.rtdb, `${getBusinessPath(match.businessId)}/users/${match.key}`),
                rtdbUpdatedUser
              );
              if (!current.isPlatformAdmin && match.businessId !== DEFAULT_BUSINESS_ID) {
                await set(
                  ref(services.rtdb, `platformAccounts/${match.key}`),
                  rtdbUpdatedUser
                ).catch(() => {});
              }
            }
          }
        } catch (e) {
          console.warn('RTDB selectCustomerPlan error:', e);
        }
      }
    }

    if (staticHostDetected && currentMode === 'firebase') {
      const refreshed = await this.getState();
      if (rtdbUpdatedUser) {
        refreshed.users = mergeUsersMap(refreshed.users, {
          [rtdbUpdatedUser.uid]: rtdbUpdatedUser,
        });
        const safeRtdbUser = sanitizeUserAccount(rtdbUpdatedUser);
        return { user: safeRtdbUser, state: refreshed };
      }
      return { state: refreshed };
    }

    try {
      const res = await apiRequest<{ user: UserAccount; state: BusinessDatabaseState }>(
        '/api/subscription/select-plan',
        {
          method: 'POST',
          body: payload,
        }
      );
      if (rtdbUpdatedUser && res.state) {
        res.state.users = mergeUsersMap(res.state.users, {
          [rtdbUpdatedUser.uid]: rtdbUpdatedUser,
        });
      }
      const safeRtdbUser = sanitizeUserAccount((rtdbUpdatedUser || res.user) as UserAccount);
      return { user: safeRtdbUser, state: res.state };
    } catch (apiErr) {
      if (currentMode === 'firebase' && (rtdbUpdatedUser || isStaticApiUnavailable(apiErr))) {
        const refreshed = await this.getState();
        if (rtdbUpdatedUser) {
          refreshed.users = mergeUsersMap(refreshed.users, {
            [rtdbUpdatedUser.uid]: rtdbUpdatedUser,
          });
          const safeRtdbUser = sanitizeUserAccount(rtdbUpdatedUser);
          return { user: safeRtdbUser, state: refreshed };
        }
        return { state: refreshed };
      }
      throw apiErr;
    }
  },

  async saveAdminUpiConfig(payload: {
    upiId: string;
    payeeName: string;
  }): Promise<{ adminUpiConfig: AdminUpiConfig; state: BusinessDatabaseState }> {
    const upiId = validateUpiId(payload.upiId);
    const payeeName = String(payload.payeeName || 'Drona EV ERP').trim().slice(0, 60);
    if (!payeeName) {
      throw new Error('Payee / business name is required.');
    }

    const nextConfig: AdminUpiConfig = {
      upiId,
      payeeName,
      updatedAt: Date.now(),
      updatedBy: activeFirebaseUser?.email || 'Admin',
    };

    if (isFirebaseConfigured) {
      const services = getFirebaseServices();
      if (services && services.auth.currentUser) {
        const cleanUpi = stripUndefinedDeep(nextConfig);
        await set(
          ref(services.rtdb, `${getBusinessPath(DEFAULT_BUSINESS_ID)}/adminUpiConfig`),
          cleanUpi
        ).catch(() => {});
        await set(ref(services.rtdb, 'platformConfig/upi'), cleanUpi).catch(() => {});
      }
    }

    if (staticHostDetected && currentMode === 'firebase') {
      const refreshed = await this.getState();
      refreshed.adminUpiConfig = nextConfig;
      return { adminUpiConfig: nextConfig, state: refreshed };
    }

    try {
      const res = await apiRequest<{
        adminUpiConfig: AdminUpiConfig;
        state: BusinessDatabaseState;
      }>('/api/admin/upi-config', {
        method: 'PUT',
        body: { upiId, payeeName },
      });
      if (res.state) {
        res.state.adminUpiConfig = nextConfig;
      }
      return { adminUpiConfig: res.adminUpiConfig || nextConfig, state: res.state };
    } catch (apiErr) {
      if (currentMode === 'firebase') {
        const refreshed = await this.getState();
        refreshed.adminUpiConfig = nextConfig;
        return { adminUpiConfig: nextConfig, state: refreshed };
      }
      throw apiErr;
    }
  },

  async submitCustomerPaymentRequest(
    uid: string,
    payload: {
      billingCycle: SubscriptionCycle;
      utrReference: string;
      upiId: string;
      paymentMethod?: string;
      email?: string;
      subscription?: UserAccount['subscription'];
    }
  ): Promise<{ request: SubscriptionPaymentRequest; state: BusinessDatabaseState }> {
    let createdRequest: SubscriptionPaymentRequest | null = null;

    if (isFirebaseConfigured) {
      const services = getFirebaseServices();
      if (services && services.auth.currentUser) {
        const match = await findRtdbUserRecord(uid, payload.email);
        const current = match?.user || null;
        const sub = current?.subscription || payload.subscription;
        if (!sub) {
          throw new Error('Subscription details are not configured for this account yet.');
        }
        createdRequest = createSubscriptionPaymentRequest({
          uid: match?.key || uid,
          email: current?.email || payload.email || '',
          subscription: sub,
          billingCycle: payload.billingCycle,
          upiId: payload.upiId,
          utrReference: payload.utrReference,
          paymentMethod: payload.paymentMethod || 'UPI QR',
          submittedDate: todayISO(),
        });
        const cleanReq = stripUndefinedDeep(createdRequest);
        await set(
          ref(
            services.rtdb,
            `${getBusinessPath(match?.businessId || activeBusinessId)}/subscriptionPaymentRequests/${createdRequest.id}`
          ),
          cleanReq
        ).catch(() => {});
        await set(
          ref(services.rtdb, `platformConfig/paymentRequests/${createdRequest.id}`),
          cleanReq
        ).catch(() => {});
      }
    }

    if (staticHostDetected && currentMode === 'firebase') {
      if (!createdRequest) {
        throw new Error('Please sign in again to submit your UPI payment.');
      }
      const refreshed = await this.getState();
      refreshed.subscriptionPaymentRequests = {
        ...(refreshed.subscriptionPaymentRequests || {}),
        [createdRequest.id]: createdRequest,
      };
      return { request: createdRequest, state: refreshed };
    }

    try {
      const res = await apiRequest<{
        request: SubscriptionPaymentRequest;
        state: BusinessDatabaseState;
      }>('/api/subscription/submit-payment', {
        method: 'POST',
        body: {
          billingCycle: payload.billingCycle,
          utrReference: payload.utrReference,
          upiId: payload.upiId,
          paymentMethod: payload.paymentMethod || 'UPI QR',
          requestId: createdRequest?.id,
        },
      });
      const finalReq = createdRequest || res.request;
      if (res.state) {
        res.state.subscriptionPaymentRequests = {
          ...(res.state.subscriptionPaymentRequests || {}),
          [finalReq.id]: finalReq,
        };
      }
      return { request: finalReq, state: res.state };
    } catch (apiErr) {
      if (currentMode === 'firebase' && createdRequest) {
        const refreshed = await this.getState();
        refreshed.subscriptionPaymentRequests = {
          ...(refreshed.subscriptionPaymentRequests || {}),
          [createdRequest.id]: createdRequest,
        };
        return { request: createdRequest, state: refreshed };
      }
      if (isStaticApiUnavailable(apiErr)) {
        throw new Error('Unable to submit payment right now. Please sign in again and retry.');
      }
      throw apiErr;
    }
  },

  async approvePaymentRequest(
    requestId: string,
    requestFallback?: SubscriptionPaymentRequest
  ): Promise<{
    request: SubscriptionPaymentRequest;
    account?: UserAccount;
    state: BusinessDatabaseState;
  }> {
    let rtdbApprovedReq: SubscriptionPaymentRequest | null = null;
    let rtdbUpdatedAccount: UserAccount | null = null;

    if (isFirebaseConfigured) {
      const services = getFirebaseServices();
      if (services && services.auth.currentUser) {
        const pReqRef = ref(services.rtdb, `platformConfig/paymentRequests/${requestId}`);
        const reqRef = ref(
          services.rtdb,
          `${getBusinessPath(DEFAULT_BUSINESS_ID)}/subscriptionPaymentRequests/${requestId}`
        );
        const pSnap = await get(pReqRef).catch(() => null);
        const reqSnap = pSnap?.exists() ? pSnap : await get(reqRef).catch(() => null);
        const existingReq: SubscriptionPaymentRequest | null = reqSnap?.exists()
          ? (reqSnap.val() as SubscriptionPaymentRequest)
          : requestFallback || null;

        if (existingReq) {
          const match = await findRtdbUserRecord(existingReq.uid, existingReq.email);
          const currentSub = match?.user.subscription;
          if (match && currentSub) {
            const current = match.user;
            const { subscription: nextSub, request: approvedReq } =
              approveSubscriptionPaymentRequest(
                currentSub,
                existingReq,
                activeFirebaseUser?.email || 'Admin',
                todayISO()
              );
            rtdbApprovedReq = stripUndefinedDeep(approvedReq);
            rtdbUpdatedAccount = stripUndefinedDeep({
              ...current,
              status: 'active',
              subscription: nextSub,
              updatedAt: Date.now(),
            });
            await set(
              ref(services.rtdb, `${getBusinessPath(match.businessId)}/users/${match.key}`),
              rtdbUpdatedAccount
            );
            if (!current.isPlatformAdmin && match.businessId !== DEFAULT_BUSINESS_ID) {
              await set(
                ref(services.rtdb, `platformAccounts/${match.key}`),
                rtdbUpdatedAccount
              ).catch(() => {});
            }
            await set(pReqRef, rtdbApprovedReq).catch(() => {});
            await set(reqRef, rtdbApprovedReq).catch(() => {});
          }
        }
      }
    }

    if (staticHostDetected && currentMode === 'firebase') {
      if (!rtdbApprovedReq) {
        throw new Error('Could not find this customer subscription in Firebase Realtime Database.');
      }
      const refreshed = await this.getState();
      if (rtdbUpdatedAccount) {
        refreshed.users = mergeUsersMap(refreshed.users, {
          [rtdbUpdatedAccount.uid]: rtdbUpdatedAccount,
        });
      }
      refreshed.subscriptionPaymentRequests = {
        ...(refreshed.subscriptionPaymentRequests || {}),
        [rtdbApprovedReq.id]: rtdbApprovedReq,
      };
      return {
        request: rtdbApprovedReq,
        account: rtdbUpdatedAccount || undefined,
        state: refreshed,
      };
    }

    try {
      const res = await apiRequest<{
        request: SubscriptionPaymentRequest;
        account?: UserAccount;
        state: BusinessDatabaseState;
      }>(`/api/admin/payment-requests/${encodeURIComponent(requestId)}/approve`, {
        method: 'POST',
        body: requestFallback ? { request: requestFallback } : {},
      });
      if (rtdbUpdatedAccount && res.state) {
        res.state.users = mergeUsersMap(res.state.users, {
          [rtdbUpdatedAccount.uid]: rtdbUpdatedAccount,
        });
      }
      if (rtdbApprovedReq && res.state) {
        res.state.subscriptionPaymentRequests = {
          ...(res.state.subscriptionPaymentRequests || {}),
          [rtdbApprovedReq.id]: rtdbApprovedReq,
        };
      }
      return {
        request: rtdbApprovedReq || res.request,
        account: rtdbUpdatedAccount || res.account,
        state: res.state,
      };
    } catch (apiErr) {
      if (currentMode === 'firebase' && rtdbApprovedReq) {
        const refreshed = await this.getState();
        if (rtdbUpdatedAccount) {
          refreshed.users = mergeUsersMap(refreshed.users, {
            [rtdbUpdatedAccount.uid]: rtdbUpdatedAccount,
          });
        }
        refreshed.subscriptionPaymentRequests = {
          ...(refreshed.subscriptionPaymentRequests || {}),
          [rtdbApprovedReq.id]: rtdbApprovedReq,
        };
        return {
          request: rtdbApprovedReq,
          account: rtdbUpdatedAccount || undefined,
          state: refreshed,
        };
      }
      if (isStaticApiUnavailable(apiErr)) {
        throw new Error('Could not approve payment right now. Please refresh and sign in again.');
      }
      throw apiErr;
    }
  },

  async rejectPaymentRequest(
    requestId: string,
    reason?: string,
    requestFallback?: SubscriptionPaymentRequest
  ): Promise<{ request: SubscriptionPaymentRequest; state: BusinessDatabaseState }> {
    let rtdbRejectedReq: SubscriptionPaymentRequest | null = null;

    if (isFirebaseConfigured) {
      const services = getFirebaseServices();
      if (services && services.auth.currentUser) {
        const pReqRef = ref(services.rtdb, `platformConfig/paymentRequests/${requestId}`);
        const reqRef = ref(
          services.rtdb,
          `${getBusinessPath(DEFAULT_BUSINESS_ID)}/subscriptionPaymentRequests/${requestId}`
        );
        const pSnap = await get(pReqRef).catch(() => null);
        const reqSnap = pSnap?.exists() ? pSnap : await get(reqRef).catch(() => null);
        const existingReq: SubscriptionPaymentRequest | null = reqSnap?.exists()
          ? (reqSnap.val() as SubscriptionPaymentRequest)
          : requestFallback || null;

        if (existingReq) {
          rtdbRejectedReq = stripUndefinedDeep(
            rejectSubscriptionPaymentRequest(
              existingReq,
              activeFirebaseUser?.email || 'Admin',
              reason
            )
          );
          await set(pReqRef, rtdbRejectedReq).catch(() => {});
          await set(reqRef, rtdbRejectedReq).catch(() => {});
        }
      }
    }

    if (staticHostDetected && currentMode === 'firebase') {
      if (!rtdbRejectedReq) {
        throw new Error('Could not find this payment request in Firebase Realtime Database.');
      }
      const refreshed = await this.getState();
      refreshed.subscriptionPaymentRequests = {
        ...(refreshed.subscriptionPaymentRequests || {}),
        [rtdbRejectedReq.id]: rtdbRejectedReq,
      };
      return { request: rtdbRejectedReq, state: refreshed };
    }

    try {
      const res = await apiRequest<{
        request: SubscriptionPaymentRequest;
        state: BusinessDatabaseState;
      }>(`/api/admin/payment-requests/${encodeURIComponent(requestId)}/reject`, {
        method: 'POST',
        body: { reason, request: requestFallback },
      });
      if (rtdbRejectedReq && res.state) {
        res.state.subscriptionPaymentRequests = {
          ...(res.state.subscriptionPaymentRequests || {}),
          [rtdbRejectedReq.id]: rtdbRejectedReq,
        };
      }
      return { request: rtdbRejectedReq || res.request, state: res.state };
    } catch (apiErr) {
      if (currentMode === 'firebase' && rtdbRejectedReq) {
        const refreshed = await this.getState();
        refreshed.subscriptionPaymentRequests = {
          ...(refreshed.subscriptionPaymentRequests || {}),
          [rtdbRejectedReq.id]: rtdbRejectedReq,
        };
        return { request: rtdbRejectedReq, state: refreshed };
      }
      if (isStaticApiUnavailable(apiErr)) {
        throw new Error('Could not reject payment right now. Please refresh and sign in again.');
      }
      throw apiErr;
    }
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
};
