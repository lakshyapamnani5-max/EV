import fs from 'node:fs';
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import express, { type Request, type Response, type NextFunction } from 'express';
import { createServer as createViteServer } from 'vite';
import { DEFAULT_BRANCH_ID, DEFAULT_BUSINESS_ID, ROLE_DEFAULT_PERMISSIONS } from './src/constants';
import type { BusinessDatabaseState, ModuleKey, UserAccount, UserRole } from './src/types';
import {
  createCustomerBusinessState,
  createEmptyBusinessState,
} from './src/services/database/seed';
import firebaseWebConfig from './src/services/firebase/firebase-web-config.json';
import {
  addSparePartRecord,
  addVehicleRecord,
  adjustSparePartDamage,
  appendAuditLog,
  ensureInventoryCollections,
  removeStockWithAuthorization,
} from './src/services/inventory/engine';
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
} from './src/services/billing/engine';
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
} from './src/services/admin/provisioning';
import { generateId, sanitizeUserAccount, todayISO } from './src/utils/format';

const PORT = 3000;
const EPHEMERAL_SIGNING_KEY = crypto.randomBytes(32).toString('hex');
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'admin@drona.in').trim().toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';
const FIREBASE_API_KEY = process.env.VITE_FIREBASE_API_KEY || firebaseWebConfig.apiKey || '';

// Primary Admin workspace + isolated per-customer dealership workspaces (tenantStates)
let dbState: BusinessDatabaseState = createEmptyBusinessState(ADMIN_EMAIL);
const tenantStates = new Map<string, BusinessDatabaseState>();
tenantStates.set(dbState.profile.id, dbState);
const platformAccounts = new Map<string, UserAccount>();

interface StoredCredential {
  uid: string;
  businessId: string;
  salt: string;
  hash: string;
}

function hashPassword(password: string, salt = crypto.randomBytes(16).toString('hex')): {
  salt: string;
  hash: string;
} {
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash: derived };
}

function verifyPassword(password: string, salt: string, expectedHash: string): boolean {
  const actual = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHash, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

const credentialsByEmail = new Map<string, StoredCredential>();
const activeSessions = new Map<
  string,
  { sessionId: string; uid: string; businessId: string; deviceLabel: string; issuedAt: number }
>();

const STATE_FILE_PATH = path.resolve(process.cwd(), 'data', 'local-state.json');
const PDF_DIR_PATH = path.resolve(process.cwd(), 'data', 'purchase-pdfs');
let ownerSecurityCredential: { salt: string; hash: string } | null = null;
const ownerSecurityByBusiness = new Map<string, { salt: string; hash: string }>();

function makeIsolatedBusinessId(uid: string): string {
  const clean = uid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 18);
  return `biz_${clean || generateId('t')}`;
}

function getBusinessState(businessId?: string): BusinessDatabaseState {
  if (!businessId || businessId === dbState.profile.id || businessId === DEFAULT_BUSINESS_ID) {
    return dbState;
  }
  const existing = tenantStates.get(businessId);
  if (existing) {
    ensureInventoryCollections(existing);
    return existing;
  }
  return dbState;
}

function saveLocalState(): void {
  try {
    const dir = path.dirname(STATE_FILE_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const credsObj = Object.fromEntries(credentialsByEmail.entries());
    const tenantsObj: Record<string, BusinessDatabaseState> = {};
    for (const [bId, bState] of tenantStates.entries()) {
      if (bId !== dbState.profile.id) {
        tenantsObj[bId] = bState;
      }
    }
    const platformObj = Object.fromEntries(platformAccounts.entries());
    const ownerSecObj = Object.fromEntries(ownerSecurityByBusiness.entries());
    const payload = JSON.stringify(
      {
        state: dbState,
        tenants: tenantsObj,
        platformAccounts: platformObj,
        credentials: credsObj,
        ownerSecurityCredential,
        ownerSecurityByBusiness: ownerSecObj,
      },
      null,
      2
    );
    fs.writeFileSync(STATE_FILE_PATH, payload, 'utf-8');
  } catch (err) {
    console.error('Error saving local state to disk:', err);
  }
}

function loadLocalState(): void {
  try {
    if (fs.existsSync(STATE_FILE_PATH)) {
      const raw = fs.readFileSync(STATE_FILE_PATH, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed.state && typeof parsed.state === 'object') {
        dbState = parsed.state;
        ensureInventoryCollections(dbState);
        tenantStates.set(dbState.profile.id, dbState);
      }
      if (parsed.tenants && typeof parsed.tenants === 'object') {
        for (const [bId, tState] of Object.entries(parsed.tenants)) {
          if (tState && typeof tState === 'object') {
            ensureInventoryCollections(tState as BusinessDatabaseState);
            tenantStates.set(bId, tState as BusinessDatabaseState);
          }
        }
      }
      if (parsed.platformAccounts && typeof parsed.platformAccounts === 'object') {
        for (const [uid, acc] of Object.entries(parsed.platformAccounts)) {
          if (acc && typeof acc === 'object') {
            platformAccounts.set(uid, acc as UserAccount);
          }
        }
      }
      if (parsed.credentials && typeof parsed.credentials === 'object') {
        for (const [email, cred] of Object.entries(parsed.credentials)) {
          const c = cred as Partial<StoredCredential>;
          if (c.uid && c.salt && c.hash) {
            credentialsByEmail.set(email.toLowerCase(), {
              uid: c.uid,
              businessId: c.businessId || dbState.profile.id,
              salt: c.salt,
              hash: c.hash,
            });
          }
        }
      }
      if (parsed.ownerSecurityCredential?.salt && parsed.ownerSecurityCredential?.hash) {
        ownerSecurityCredential = parsed.ownerSecurityCredential;
        dbState.settings.ownerAuthConfigured = true;
        ownerSecurityByBusiness.set(dbState.profile.id, parsed.ownerSecurityCredential);
      }
      if (parsed.ownerSecurityByBusiness && typeof parsed.ownerSecurityByBusiness === 'object') {
        for (const [bId, sec] of Object.entries(parsed.ownerSecurityByBusiness)) {
          const s = sec as { salt?: string; hash?: string };
          if (s?.salt && s?.hash) {
            ownerSecurityByBusiness.set(bId, { salt: s.salt, hash: s.hash });
            const st = tenantStates.get(bId);
            if (st) st.settings.ownerAuthConfigured = true;
          }
        }
      }
    }
  } catch (err) {
    console.error('Error loading local state from disk:', err);
  }
}

function ensureActiveSessionsBucket(biz: BusinessDatabaseState, uid: string) {
  if (!biz.activeSessions) biz.activeSessions = {};
  if (!biz.activeSessions[uid]) biz.activeSessions[uid] = {};
  return biz.activeSessions[uid];
}

function listActiveSessionsForUid(biz: BusinessDatabaseState, uid: string) {
  const bucket = biz.activeSessions?.[uid] || {};
  return Object.values(bucket);
}

function seedDefaultCredentials(): void {
  loadLocalState();
  activeSessions.clear();
  for (const biz of tenantStates.values()) {
    biz.activeSessions = {};
  }

  const existingAdmin = Object.values(dbState.users).find(
    (u) => u.email.toLowerCase() === ADMIN_EMAIL
  );
  const adminUid = existingAdmin?.uid || 'usr_owner_01';
  if (!existingAdmin) {
    const emptyBase = createEmptyBusinessState(ADMIN_EMAIL);
    dbState.users[adminUid] = {
      ...emptyBase.users['usr_owner_01'],
      uid: adminUid,
      businessId: dbState.profile.id,
      email: ADMIN_EMAIL,
      isPlatformAdmin: true,
    };
  }
  const { salt, hash } = hashPassword(ADMIN_PASSWORD);
  credentialsByEmail.set(ADMIN_EMAIL, {
    uid: adminUid,
    businessId: dbState.profile.id,
    salt,
    hash,
  });

  // Migrate any legacy non-admin provisioned customer owners sitting inside dbState into clean isolated 0000 tenants
  for (const [uKey, uVal] of Object.entries({ ...dbState.users })) {
    const emailLower = uVal.email.toLowerCase();
    if (emailLower === ADMIN_EMAIL || uVal.isPlatformAdmin) continue;
    if (uVal.role === 'owner' && uVal.subscription) {
      const targetBizId =
        uVal.businessId &&
        uVal.businessId !== dbState.profile.id &&
        uVal.businessId !== DEFAULT_BUSINESS_ID &&
        uVal.businessId !== 'biz_voltedge_main'
          ? uVal.businessId
          : makeIsolatedBusinessId(uVal.uid);
      const isolatedOwner: UserAccount = {
        ...uVal,
        businessId: targetBizId,
        isPlatformAdmin: false,
      };
      if (!tenantStates.has(targetBizId)) {
        tenantStates.set(
          targetBizId,
          createCustomerBusinessState({
            businessId: targetBizId,
            dealershipName: uVal.subscription.dealershipName || uVal.name,
            ownerUser: isolatedOwner,
          })
        );
      }
      platformAccounts.set(uVal.uid, isolatedOwner);
      const existingCred = credentialsByEmail.get(emailLower);
      if (existingCred) {
        credentialsByEmail.set(emailLower, { ...existingCred, businessId: targetBizId });
      }
      delete dbState.users[uKey];
    }
  }

  saveLocalState();
}
seedDefaultCredentials();

function issueToken(
  uid: string,
  businessId: string,
  deviceLabel = 'Web Browser',
  options?: { skipActiveSessionSlot?: boolean }
): { token: string; sessionId: string } {
  const sessionId = generateId('sess');
  const nonce = crypto.randomBytes(24).toString('hex');
  const sig = crypto
    .createHmac('sha256', EPHEMERAL_SIGNING_KEY)
    .update(`${uid}.${businessId}.${sessionId}.${nonce}`)
    .digest('hex');
  const token = `${uid}.${sessionId}.${nonce}.${sig}`;
  const now = Date.now();
  activeSessions.set(token, { sessionId, uid, businessId, deviceLabel, issuedAt: now });
  if (!options?.skipActiveSessionSlot) {
    const biz = getBusinessState(businessId);
    const bucket = ensureActiveSessionsBucket(biz, uid);
    bucket[sessionId] = {
      sessionId,
      uid,
      deviceLabel,
      createdAt: now,
      lastSeenAt: now,
    };
  }
  return { token, sessionId };
}

function findAccountAcrossTenants(
  uid: string,
  email?: string
): { user: UserAccount; businessId: string; state: BusinessDatabaseState } | undefined {
  const normalized = String(email || '').trim().toLowerCase();

  const pAcc =
    (uid && platformAccounts.get(uid)) ||
    (normalized
      ? Array.from(platformAccounts.values()).find((u) => u.email.toLowerCase() === normalized)
      : undefined);
  if (pAcc) {
    const bId = pAcc.businessId || makeIsolatedBusinessId(pAcc.uid);
    const tState = getBusinessState(bId);
    const tenantUser = tState.users[pAcc.uid] || pAcc;
    return { user: tenantUser, businessId: bId, state: tState };
  }

  for (const [bId, bState] of tenantStates.entries()) {
    if (uid && bState.users?.[uid]) {
      return { user: bState.users[uid], businessId: bId, state: bState };
    }
    if (normalized) {
      const match = Object.values(bState.users || {}).find(
        (u) => u.email.toLowerCase() === normalized
      );
      if (match) {
        return { user: match, businessId: bId, state: bState };
      }
    }
  }
  return undefined;
}

function getAdminPortalState(): BusinessDatabaseState {
  const mergedUsers: Record<string, UserAccount> = { ...dbState.users };
  for (const acc of platformAccounts.values()) {
    const tenant = tenantStates.get(acc.businessId);
    const freshAcc = tenant?.users?.[acc.uid] || acc;
    mergedUsers[acc.uid] = freshAcc;
  }
  return {
    ...dbState,
    users: mergedUsers,
  };
}

function sanitizeStateForUser(
  state: BusinessDatabaseState,
  viewer?: UserAccount
): BusinessDatabaseState {
  const isAdminHome = Boolean(viewer?.isPlatformAdmin && state.profile.id === dbState.profile.id);
  const canViewKyc = Boolean(
    viewer && (viewer.role === 'owner' || viewer.role === 'manager' || viewer.isPlatformAdmin)
  );
  if (isAdminHome) {
    return getAdminPortalState();
  }
  const safeUsers: Record<string, UserAccount> = {};
  for (const [k, u] of Object.entries(state.users || {})) {
    safeUsers[k] = sanitizeUserAccount(u);
  }
  return {
    ...state,
    users: safeUsers,
    customerKyc: canViewKyc ? state.customerKyc || {} : {},
    adminUpiConfig: state.adminUpiConfig || dbState.adminUpiConfig,
  };
}

async function verifyOwnerSecret(
  biz: BusinessDatabaseState,
  ownerSecret: string,
  ownerEmailHint?: string
): Promise<{ ok: boolean; ownerUid?: string; ownerEmail?: string }> {
  const secret = String(ownerSecret || '').trim();
  if (!secret) return { ok: false };

  const ownerUsers = Object.values(biz.users).filter(
    (u) => u.status === 'active' && (u.role === 'owner' || u.isPlatformAdmin)
  );
  const candidateEmails = ownerEmailHint
    ? [ownerEmailHint.trim().toLowerCase(), ...ownerUsers.map((u) => u.email.toLowerCase())]
    : ownerUsers.map((u) => u.email.toLowerCase());

  const bizSec =
    ownerSecurityByBusiness.get(biz.profile.id) ||
    (biz.profile.id === dbState.profile.id ? ownerSecurityCredential : null);
  if (bizSec && verifyPassword(secret, bizSec.salt, bizSec.hash)) {
    const primaryOwner = ownerUsers[0];
    return {
      ok: true,
      ownerUid: primaryOwner?.uid || 'usr_owner_01',
      ownerEmail: primaryOwner?.email || ADMIN_EMAIL,
    };
  }

  for (const em of [...new Set(candidateEmails)]) {
    const cred = credentialsByEmail.get(em);
    if (cred && verifyPassword(secret, cred.salt, cred.hash)) {
      return { ok: true, ownerUid: cred.uid, ownerEmail: em };
    }
  }

  if (FIREBASE_API_KEY) {
    for (const em of [...new Set(candidateEmails)].slice(0, 3)) {
      try {
        const resp = await fetch(
          `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(FIREBASE_API_KEY)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: em, password: secret, returnSecureToken: false }),
          }
        );
        if (resp.ok) {
          const matchedUser = ownerUsers.find((u) => u.email.toLowerCase() === em);
          return { ok: true, ownerUid: matchedUser?.uid || 'fb_owner', ownerEmail: em };
        }
      } catch {
        // Ignore network error in offline tests
      }
    }
  }

  return { ok: false };
}

function revokeAllSessionsForUid(uid: string, businessId?: string): number {
  let count = 0;
  for (const [tok, sess] of activeSessions.entries()) {
    if (sess.uid === uid && (!businessId || sess.businessId === businessId)) {
      activeSessions.delete(tok);
      count++;
    }
  }
  const targets = businessId ? [getBusinessState(businessId)] : Array.from(tenantStates.values());
  for (const biz of targets) {
    if (biz.activeSessions?.[uid]) {
      count = Math.max(count, Object.keys(biz.activeSessions[uid]).length);
      delete biz.activeSessions[uid];
    }
  }
  return count;
}

let operationQueue: Promise<unknown> = Promise.resolve();
function withBusinessLock<T>(fn: () => Promise<T> | T): Promise<T> {
  const next = operationQueue.then(async () => {
    const res = await fn();
    saveLocalState();
    return res;
  });
  operationQueue = next.catch(() => {});
  return next;
}

const rateBuckets = new Map<string, { count: number; resetAt: number }>();
function checkRateLimit(key: string, maxReq: number, windowMs: number): boolean {
  const now = Date.now();
  const bucket = rateBuckets.get(key);
  if (!bucket || now > bucket.resetAt) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (bucket.count >= maxReq) return false;
  bucket.count++;
  return true;
}

interface AuthedRequest extends Request {
  user?: UserAccount;
  businessId?: string;
  sessionId?: string;
}

const verifiedFirebaseTokens = new Map<
  string,
  { uid: string; email: string; name?: string; expiresAt: number }
>();

async function verifyFirebaseIdToken(
  idToken: string
): Promise<{ uid: string; email: string; name?: string } | null> {
  if (!FIREBASE_API_KEY) return null;
  const tokenKey = crypto.createHash('sha256').update(idToken).digest('hex');
  const cached = verifiedFirebaseTokens.get(tokenKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { uid: cached.uid, email: cached.email, name: cached.name };
  }
  try {
    const resp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(FIREBASE_API_KEY)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      }
    );
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      users?: Array<{ localId?: string; email?: string; displayName?: string }>;
    };
    const fbUser = data.users?.[0];
    if (!fbUser?.localId) return null;
    const result = {
      uid: String(fbUser.localId),
      email: String(fbUser.email || '').toLowerCase(),
      name: fbUser.displayName ? String(fbUser.displayName) : undefined,
    };
    verifiedFirebaseTokens.set(tokenKey, {
      ...result,
      expiresAt: Date.now() + 5 * 60_000,
    });
    return result;
  } catch {
    return null;
  }
}

async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): Promise<void> {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';

  // 1. Session Token lookup (bound strictly to the token's businessId!)
  const session = token ? activeSessions.get(token) : undefined;
  if (session) {
    const biz = getBusinessState(session.businessId);
    const user = biz.users[session.uid];
    if (!user || user.status !== 'active' || user.subscription?.status === 'Suspended') {
      activeSessions.delete(token);
      if (biz.activeSessions?.[session.uid]) {
        delete biz.activeSessions[session.uid][session.sessionId];
      }
      res.status(403).json({ error: 'Account is inactive or suspended. Contact the administrator.' });
      return;
    }
    if (biz.activeSessions?.[session.uid]?.[session.sessionId]) {
      biz.activeSessions[session.uid][session.sessionId].lastSeenAt = Date.now();
    }
    req.user = user;
    req.businessId = session.businessId;
    req.sessionId = session.sessionId;
    next();
    return;
  }

  // 2. Cryptographically verified Firebase ID Token lookup across tenants
  if (token && token.startsWith('eyJ') && token.includes('.')) {
    const verified = await verifyFirebaseIdToken(token);
    if (verified) {
      const { uid, email, name } = verified;
      let match = findAccountAcrossTenants(uid, email);

      if (!match && email === ADMIN_EMAIL) {
        const now = Date.now();
        const adminUser: UserAccount = {
          uid,
          businessId: dbState.profile.id,
          branchId: DEFAULT_BRANCH_ID,
          name: name || 'Admin',
          email,
          role: 'owner',
          permissions: { ...ROLE_DEFAULT_PERMISSIONS['owner'] },
          status: 'active',
          isPlatformAdmin: true,
          maxConcurrentLogins: 5,
          createdAt: now,
          updatedAt: now,
        };
        dbState.users[uid] = adminUser;
        saveLocalState();
        match = { user: adminUser, businessId: dbState.profile.id, state: dbState };
      }

      if (match) {
        const { user, businessId } = match;
        if (user.status !== 'active' || user.subscription?.status === 'Suspended') {
          res.status(403).json({ error: 'Account is inactive or suspended. Contact the administrator.' });
          return;
        }
        req.user = user;
        req.businessId = businessId;
        req.sessionId = `fb_${uid}`;
        next();
        return;
      }
    }
  }

  res.status(401).json({ error: 'Authentication required. Please sign in.' });
}

function getReqBiz(req: AuthedRequest): BusinessDatabaseState {
  return getBusinessState(req.businessId || req.user?.businessId);
}

function requirePermission(moduleKey: ModuleKey) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    const user = req.user;
    if (!user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (user.role === 'owner' || user.permissions[moduleKey]) {
      next();
      return;
    }
    res.status(403).json({
      error: `Access denied: Your role (${user.role}) does not have permission for ${moduleKey}.`,
    });
  };
}

function requireOwner(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.user || (req.user.role !== 'owner' && !req.user.isPlatformAdmin)) {
    res.status(403).json({ error: 'Administrator or Owner privilege required for this operation.' });
    return;
  }
  next();
}

function requirePlatformAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.user || !req.user.isPlatformAdmin) {
    res.status(403).json({ error: 'Platform Administrator privilege required for this operation.' });
    return;
  }
  next();
}

function parseDeviceLabel(req: Request): string {
  const explicit = String(req.body?.deviceLabel || '').trim();
  if (explicit) return explicit.slice(0, 80);
  const ua = String(req.headers['user-agent'] || '');
  if (/iphone|ipad/i.test(ua)) return 'iOS Mobile Browser';
  if (/android/i.test(ua)) return 'Android Browser';
  if (/macintosh/i.test(ua)) return 'macOS Desktop';
  if (/windows/i.test(ua)) return 'Windows Desktop';
  if (/linux/i.test(ua)) return 'Linux Desktop';
  return 'Web Device';
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '20mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', engine: 'auth-rtdb-erp' });
  });

  // --- AUTHENTICATION ROUTES ---
  app.post('/api/auth/login', (req, res) => {
    const ip = req.ip || 'local';
    if (!checkRateLimit(`login:${ip}`, 30, 60_000)) {
      res.status(429).json({ error: 'Too many login attempts. Please wait a minute.' });
      return;
    }
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const cred = credentialsByEmail.get(email);
    if (!cred || !verifyPassword(password, cred.salt, cred.hash)) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }
    const biz = getBusinessState(cred.businessId);
    const user = biz.users[cred.uid] || platformAccounts.get(cred.uid);
    if (!user) {
      res.status(403).json({ error: 'Account record not found.' });
      return;
    }

    const allowance = evaluateLoginAllowance({
      user,
      activeSessions: listActiveSessionsForUid(biz, user.uid),
    });
    if (!allowance.allowed) {
      res.status(403).json({ error: allowance.reason });
      return;
    }

    user.lastLoginAt = Date.now();
    const { token, sessionId } = issueToken(user.uid, cred.businessId, parseDeviceLabel(req));
    const safeUser = sanitizeUserAccount(user);
    res.json({ token, sessionId, user: safeUser });
  });

  app.post('/api/auth/verify-admin-bootstrap', (req, res) => {
    const ip = req.ip || 'local';
    if (!checkRateLimit(`admin-bootstrap:${ip}`, 20, 60_000)) {
      res.status(429).json({ error: 'Too many attempts. Please wait a minute.' });
      return;
    }
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (email !== ADMIN_EMAIL) {
      res.json({ allowed: false });
      return;
    }
    const cred = credentialsByEmail.get(ADMIN_EMAIL);
    const allowed = Boolean(cred && verifyPassword(password, cred.salt, cred.hash));
    res.json({ allowed });
  });

  app.post('/api/auth/forgot-password', (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!email.includes('@')) {
      res.status(400).json({ error: 'Please provide a valid email address.' });
      return;
    }
    res.json({
      message:
        'If this email is registered, password reset instructions have been triggered via Firebase Authentication.',
    });
  });

  app.post('/api/auth/logout', (req, res) => {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (token) {
      const sess = activeSessions.get(token);
      if (sess) {
        const biz = getBusinessState(sess.businessId);
        if (biz.activeSessions?.[sess.uid]) {
          delete biz.activeSessions[sess.uid][sess.sessionId];
        }
      }
      activeSessions.delete(token);
    }
    res.json({ ok: true });
  });

  // --- PROTECTED ERP ROUTES (Scoped per Tenant Business) ---
  app.get('/api/state', requireAuth, (req: AuthedRequest, res) => {
    const biz = getReqBiz(req);
    res.json(sanitizeStateForUser(biz, req.user));
  });

  app.post('/api/vehicles', requireAuth, requirePermission('stock'), async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const result = await withBusinessLock(() => {
        const supplier = biz.parties[String(req.body?.supplierId || '')];
        return addVehicleRecord(biz, req.user!, {
          branchId: req.user!.branchId || DEFAULT_BRANCH_ID,
          brand: String(req.body?.brand || ''),
          model: String(req.body?.model || ''),
          variant: String(req.body?.variant || ''),
          colour: String(req.body?.colour || ''),
          chassisNumber: String(req.body?.chassisNumber || ''),
          motorNumber: String(req.body?.motorNumber || ''),
          controllerNumber: String(req.body?.controllerNumber || ''),
          batterySerialNumber: String(req.body?.batterySerialNumber || ''),
          chargerSerialNumber: String(req.body?.chargerSerialNumber || ''),
          purchaseCost: Number(req.body?.purchaseCost || 0),
          additionalLandedCost: Number(req.body?.additionalLandedCost || 0),
          sellingPrice: Number(req.body?.sellingPrice || 0),
          hsnCode: String(req.body?.hsnCode || '87116010'),
          gstRate: Number(req.body?.gstRate ?? 5),
          gstInclusive: Boolean(req.body?.gstInclusive),
          supplierId: supplier ? supplier.id : 'opening',
          supplierName: supplier ? supplier.name : String(req.body?.supplierName || 'Direct Intake'),
          purchaseDate: String(req.body?.purchaseDate || ''),
          warrantyMonths: Number(req.body?.warrantyMonths ?? 36),
          status: req.body?.status,
          paymentMode: req.body?.paymentMode as never,
          isOpeningStock: Boolean(req.body?.isOpeningStock ?? true),
        });
      });
      res.status(201).json({ vehicle: result, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/spare-parts', requireAuth, requirePermission('stock'), async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const result = await withBusinessLock(() => {
        const supplier = biz.parties[String(req.body?.supplierId || '')];
        return addSparePartRecord(biz, req.user!, {
          branchId: req.user!.branchId || DEFAULT_BRANCH_ID,
          productCategory: req.body?.productCategory,
          name: String(req.body?.name || ''),
          sku: String(req.body?.sku || ''),
          barcode: req.body?.barcode ? String(req.body.barcode) : undefined,
          category: String(req.body?.category || 'General'),
          brand: String(req.body?.brand || 'OEM'),
          model: req.body?.model ? String(req.body.model) : undefined,
          serialNumber: req.body?.serialNumber ? String(req.body.serialNumber) : undefined,
          description: req.body?.description ? String(req.body.description) : undefined,
          hsnCode: String(req.body?.hsnCode || '87141090'),
          gstRate: Number(req.body?.gstRate ?? 18),
          gstInclusive: Boolean(req.body?.gstInclusive),
          unit: req.body?.unit || 'Piece',
          boxQuantity: req.body?.boxQuantity ? Number(req.body.boxQuantity) : undefined,
          purchasePrice: Number(req.body?.purchasePrice || 0),
          sellingPrice: Number(req.body?.sellingPrice || 0),
          availableQty: Number(req.body?.availableQty || 0),
          minStock: Number(req.body?.minStock || 0),
          supplierId: supplier?.id,
          supplierName: supplier?.name,
          isOpeningStock: Boolean(req.body?.isOpeningStock ?? true),
        });
      });
      res.status(201).json({ sparePart: result, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/stock/remove', requireAuth, requirePermission('stock'), async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const ownerSecret = String(req.body?.ownerPassword || '');
      const verification = await verifyOwnerSecret(biz, ownerSecret, req.body?.ownerEmail || req.user?.email);
      if (!verification.ok) {
        res.status(403).json({ error: 'Owner authorization failed. Invalid owner password or security passcode.' });
        return;
      }
      const adjustment = await withBusinessLock(() =>
        removeStockWithAuthorization(biz, req.user!, {
          operationId: String(req.body?.operationId || generateId('op_rem')),
          branchId: req.user!.branchId || DEFAULT_BRANCH_ID,
          itemType: req.body?.itemType === 'vehicle' ? 'vehicle' : 'spare_part',
          itemId: String(req.body?.itemId || ''),
          lotId: req.body?.lotId ? String(req.body.lotId) : undefined,
          quantity: Number(req.body?.quantity || 1),
          reason: req.body?.reason,
          description: String(req.body?.description || ''),
          date: String(req.body?.date || todayISO()),
          ownerAuthorized: true,
          authorizedByUid: verification.ownerUid,
          authorizedByEmail: verification.ownerEmail,
        })
      );
      res.status(201).json({ adjustment, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post(
    '/api/spare-parts/damage-adjustment',
    requireAuth,
    requirePermission('stock'),
    async (req: AuthedRequest, res) => {
      try {
        const biz = getReqBiz(req);
        const part = await withBusinessLock(() =>
          adjustSparePartDamage(biz, req.user!, {
            branchId: req.user!.branchId || DEFAULT_BRANCH_ID,
            sparePartId: String(req.body?.sparePartId || ''),
            damagedQty: Number(req.body?.damagedQty || 0),
            reason: String(req.body?.reason || ''),
            date: req.body?.date ? String(req.body.date) : undefined,
          })
        );
        res.json({ sparePart: part, state: sanitizeStateForUser(biz, req.user) });
      } catch (err) {
        res.status(400).json({ error: (err as Error).message });
      }
    }
  );

  app.post('/api/parties', requireAuth, requirePermission('parties'), async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const party = await withBusinessLock(() =>
        createParty(biz, req.user!, {
          branchId: req.user!.branchId || DEFAULT_BRANCH_ID,
          name: String(req.body?.name || ''),
          category: req.body?.category || 'Customer',
          mobile: String(req.body?.mobile || ''),
          address: String(req.body?.address || ''),
          gstin: req.body?.gstin ? String(req.body.gstin) : undefined,
          aadhaarNumber: req.body?.aadhaarNumber ? String(req.body.aadhaarNumber) : undefined,
          panNumber: req.body?.panNumber ? String(req.body.panNumber) : undefined,
          state: req.body?.state ? String(req.body.state) : undefined,
          stateCode: req.body?.stateCode ? String(req.body.stateCode) : undefined,
          openingBalance: Number(req.body?.openingBalance || 0),
          notes: req.body?.notes ? String(req.body.notes) : undefined,
        })
      );
      res.status(201).json({ party, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.get('/api/parties/:id/kyc', requireAuth, async (req: AuthedRequest, res) => {
    const canView = Boolean(
      req.user && (req.user.role === 'owner' || req.user.role === 'manager' || req.user.isPlatformAdmin)
    );
    if (!canView) {
      res.status(403).json({ error: 'Restricted: Only Owner or Manager may inspect full Aadhaar/PAN details.' });
      return;
    }
    const biz = getReqBiz(req);
    const kyc = biz.customerKyc?.[String(req.params.id)] || null;
    res.json({ kyc });
  });

  app.patch('/api/parties/:id', requireAuth, requirePermission('parties'), async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const party = await withBusinessLock(() =>
        updatePartyKycOrDetails(biz, req.user!, String(req.params.id), {
          name: req.body?.name,
          mobile: req.body?.mobile,
          address: req.body?.address,
          gstin: req.body?.gstin,
          aadhaarNumber: req.body?.aadhaarNumber,
          panNumber: req.body?.panNumber,
        })
      );
      res.json({ party, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/purchases/upload-pdf', requireAuth, requirePermission('purchases'), (req: AuthedRequest, res) => {
    try {
      const fileName = String(req.body?.fileName || 'purchase-bill.pdf').replace(/[^a-zA-Z0-9._-]/g, '_');
      const base64Data = String(req.body?.base64Data || '');
      const cleanBase64 = base64Data.includes(',') ? base64Data.split(',')[1] : base64Data;
      if (!cleanBase64) {
        res.status(400).json({ error: 'PDF file content is required.' });
        return;
      }
      const buffer = Buffer.from(cleanBase64, 'base64');
      if (buffer.length > 15 * 1024 * 1024) {
        res.status(400).json({ error: 'PDF exceeds 15 MB limit.' });
        return;
      }
      if (!fs.existsSync(PDF_DIR_PATH)) {
        fs.mkdirSync(PDF_DIR_PATH, { recursive: true });
      }
      const fileId = `${Date.now()}_${generateId('pdf')}_${fileName}`;
      const diskPath = path.join(PDF_DIR_PATH, fileId);
      fs.writeFileSync(diskPath, buffer);
      res.status(201).json({
        fileName,
        contentType: 'application/pdf',
        sizeBytes: buffer.length,
        storagePath: `local/purchases/${fileId}`,
        downloadUrl: `/api/purchases/pdf/${encodeURIComponent(fileId)}`,
        uploadedAt: Date.now(),
        uploadedBy: req.user!.email,
      });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.get('/api/purchases/pdf/:fileId', requireAuth, requirePermission('purchases'), (req: AuthedRequest, res) => {
    const safeId = path.basename(String(req.params.fileId || ''));
    const diskPath = path.join(PDF_DIR_PATH, safeId);
    if (!fs.existsSync(diskPath)) {
      res.status(404).json({ error: 'Purchase PDF not found.' });
      return;
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      req.query.download === '1' ? `attachment; filename="${safeId}"` : `inline; filename="${safeId}"`
    );
    fs.createReadStream(diskPath).pipe(res);
  });

  app.post('/api/purchases/:id/attachment', requireAuth, requirePermission('purchases'), async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const purchase = await withBusinessLock(() =>
        attachOrReplacePurchasePdf(biz, req.user!, String(req.params.id), {
          fileName: String(req.body?.fileName || 'purchase-bill.pdf'),
          contentType: 'application/pdf',
          sizeBytes: Number(req.body?.sizeBytes || 0),
          storagePath: String(req.body?.storagePath || ''),
          downloadUrl: String(req.body?.downloadUrl || ''),
          uploadedAt: Number(req.body?.uploadedAt || Date.now()),
          uploadedBy: String(req.body?.uploadedBy || req.user!.email),
        })
      );
      res.json({ purchase, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/purchases', requireAuth, requirePermission('purchases'), async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const out = await withBusinessLock(() =>
        processPurchase(biz, req.user!, {
          operationId: String(req.body?.operationId || generateId('op_pur')),
          branchId: req.user!.branchId || DEFAULT_BRANCH_ID,
          purchaseCategory: req.body?.purchaseCategory,
          supplierId: String(req.body?.supplierId || ''),
          purchaseDate: String(req.body?.purchaseDate || ''),
          invoiceRef: req.body?.invoiceRef ? String(req.body.invoiceRef) : undefined,
          attachment: req.body?.attachment || undefined,
          sparesCombinedAmount: Number(req.body?.sparesCombinedAmount || 0),
          sparesGstInclusive: Boolean(req.body?.sparesGstInclusive),
          sparesGstRate: req.body?.sparesGstRate !== undefined ? Number(req.body.sparesGstRate) : undefined,
          sparesParticulars: Array.isArray(req.body?.sparesParticulars) ? req.body.sparesParticulars : undefined,
          transportCharges: Number(req.body?.transportCharges || 0),
          otherCharges: Number(req.body?.otherCharges || 0),
          paymentMethod: req.body?.paymentMethod || 'Credit',
          paidCashAmount: Number(req.body?.paidCashAmount || 0),
          paidBankAmount: Number(req.body?.paidBankAmount || 0),
          status: req.body?.status === 'Draft' ? 'Draft' : 'Finalized',
          notes: req.body?.notes ? String(req.body.notes) : undefined,
          items: Array.isArray(req.body?.items) ? req.body.items : [],
        })
      );
      res.status(201).json({ ...out, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/sales/delete', requireAuth, requireOwner, async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const ownerEmail = String(req.body?.ownerEmail || '').trim().toLowerCase();
      const ownerPassword = String(req.body?.ownerPassword || '');
      const cred = credentialsByEmail.get(ownerEmail);
      if (!cred || !verifyPassword(ownerPassword, cred.salt, cred.hash)) {
        res.status(403).json({ error: 'Invalid owner email or password.' });
        return;
      }
      const out = await withBusinessLock(() =>
        deleteSaleInvoiceWithAuthorization(biz, req.user!, {
          invoiceId: String(req.body?.invoiceId || ''),
          operationId: String(req.body?.operationId || generateId('op_del_inv')),
          ownerAuthorized: true,
          authorizedByEmail: ownerEmail,
        })
      );
      res.json({ ...out, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/parties/delete', requireAuth, requireOwner, async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const ownerEmail = String(req.body?.ownerEmail || '').trim().toLowerCase();
      const ownerPassword = String(req.body?.ownerPassword || '');
      const cred = credentialsByEmail.get(ownerEmail);
      if (!cred || !verifyPassword(ownerPassword, cred.salt, cred.hash)) {
        res.status(403).json({ error: 'Invalid owner email or password.' });
        return;
      }
      const out = await withBusinessLock(() =>
        deletePartyWithAuthorization(biz, req.user!, {
          partyId: String(req.body?.partyId || ''),
          operationId: String(req.body?.operationId || generateId('op_del_pty')),
          ownerAuthorized: true,
          authorizedByEmail: ownerEmail,
        })
      );
      res.json({ ...out, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post(
    '/api/purchases/:id/return',
    requireAuth,
    requirePermission('purchases'),
    async (req: AuthedRequest, res) => {
      try {
        const biz = getReqBiz(req);
        const purchase = await withBusinessLock(() =>
          returnPurchase(biz, req.user!, {
            purchaseId: String(req.params.id),
            reason: String(req.body?.reason || ''),
            operationId: String(req.body?.operationId || generateId('op_pret')),
          })
        );
        res.json({ purchase, state: sanitizeStateForUser(biz, req.user) });
      } catch (err) {
        res.status(400).json({ error: (err as Error).message });
      }
    }
  );

  app.get('/api/sales/next-number', requireAuth, requirePermission('billing'), (req: AuthedRequest, res) => {
    const biz = getReqBiz(req);
    const series = (req.query.series as 'GST' | 'NON_GST' | 'OWNER_NON_GST') || 'GST';
    res.json({ invoiceNumber: getNextInvoiceNumberPreview(biz, series) });
  });

  app.post('/api/sales', requireAuth, requirePermission('billing'), async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const out = await withBusinessLock(() =>
        processSaleInvoice(biz, req.user!, {
          operationId: String(req.body?.operationId || generateId('op_inv')),
          draftId: req.body?.draftId ? String(req.body.draftId) : undefined,
          branchId: req.user!.branchId || DEFAULT_BRANCH_ID,
          customerId: String(req.body?.customerId || ''),
          invoiceType: req.body?.invoiceType === 'NON_GST' ? 'NON_GST' : 'GST',
          invoiceSeries: req.body?.invoiceSeries,
          transactionType: req.body?.transactionType || 'REGULAR',
          customInvoiceNumber: req.body?.customInvoiceNumber ? String(req.body.customInvoiceNumber) : undefined,
          invoiceDate: String(req.body?.invoiceDate || ''),
          paymentMethod: req.body?.paymentMethod || 'Cash',
          paidCashAmount: Number(req.body?.paidCashAmount || 0),
          paidBankAmount: Number(req.body?.paidBankAmount || 0),
          dealerCommission: Number(req.body?.dealerCommission || 0),
          status: req.body?.status === 'Draft' ? 'Draft' : 'Finalized',
          additionalParticulars: Array.isArray(req.body?.additionalParticulars) ? req.body.additionalParticulars : undefined,
          sparesCombinedAmount: Number(req.body?.sparesCombinedAmount || 0),
          sparesGstInclusive: Boolean(req.body?.sparesGstInclusive),
          sparesGstRate: req.body?.sparesGstRate !== undefined ? Number(req.body.sparesGstRate) : undefined,
          sparesParticulars: Array.isArray(req.body?.sparesParticulars) ? req.body.sparesParticulars : undefined,
          customerUpdates: req.body?.customerUpdates || undefined,
          notes: req.body?.notes ? String(req.body.notes) : undefined,
          deliveryNote: req.body?.deliveryNote ? String(req.body.deliveryNote) : undefined,
          deliveryNoteDate: req.body?.deliveryNoteDate ? String(req.body.deliveryNoteDate) : undefined,
          termsOfDelivery: req.body?.termsOfDelivery ? String(req.body.termsOfDelivery) : undefined,
          deliveryDescription: req.body?.deliveryDescription ? String(req.body.deliveryDescription) : undefined,
          items: Array.isArray(req.body?.items) ? req.body.items : [],
        })
      );
      res.status(201).json({ ...out, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/sales/delete', requireAuth, requireOwner, async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const ownerEmail = String(req.body?.ownerEmail || '').trim().toLowerCase();
      const ownerPassword = String(req.body?.ownerPassword || '');
      const cred = credentialsByEmail.get(ownerEmail);
      if (!cred || !verifyPassword(ownerPassword, cred.salt, cred.hash)) {
        res.status(403).json({ error: 'Invalid owner email or password.' });
        return;
      }
      const out = await withBusinessLock(() =>
        deleteSaleInvoiceWithAuthorization(biz, req.user!, {
          invoiceId: String(req.body?.invoiceId || ''),
          operationId: String(req.body?.operationId || generateId('op_del_inv')),
          ownerAuthorized: true,
          authorizedByEmail: ownerEmail,
        })
      );
      res.json({ ...out, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/parties/delete', requireAuth, requireOwner, async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const ownerEmail = String(req.body?.ownerEmail || '').trim().toLowerCase();
      const ownerPassword = String(req.body?.ownerPassword || '');
      const cred = credentialsByEmail.get(ownerEmail);
      if (!cred || !verifyPassword(ownerPassword, cred.salt, cred.hash)) {
        res.status(403).json({ error: 'Invalid owner email or password.' });
        return;
      }
      const out = await withBusinessLock(() =>
        deletePartyWithAuthorization(biz, req.user!, {
          partyId: String(req.body?.partyId || ''),
          operationId: String(req.body?.operationId || generateId('op_del_pty')),
          ownerAuthorized: true,
          authorizedByEmail: ownerEmail,
        })
      );
      res.json({ ...out, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/credit-notes', requireAuth, requirePermission('billing'), async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const out = await withBusinessLock(() =>
        createCreditNote(biz, req.user!, {
          operationId: String(req.body?.operationId || generateId('op_cn')),
          branchId: req.user!.branchId || DEFAULT_BRANCH_ID,
          customerId: String(req.body?.customerId || ''),
          originalInvoiceId: req.body?.originalInvoiceId ? String(req.body.originalInvoiceId) : undefined,
          date: String(req.body?.date || todayISO()),
          type: req.body?.type || 'Partial',
          reason: String(req.body?.reason || ''),
          amount: Number(req.body?.amount || 0),
          gstRate: req.body?.gstRate !== undefined ? Number(req.body.gstRate) : undefined,
          includesPhysicalReturn: Boolean(req.body?.includesPhysicalReturn),
          returnedVehicleIds: Array.isArray(req.body?.returnedVehicleIds) ? req.body.returnedVehicleIds : undefined,
          returnedSpareItems: Array.isArray(req.body?.returnedSpareItems) ? req.body.returnedSpareItems : undefined,
          refundMode: req.body?.refundMode || 'None',
          refundAmount: req.body?.refundAmount !== undefined ? Number(req.body.refundAmount) : undefined,
        })
      );
      res.status(201).json({ ...out, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/sales/delete', requireAuth, requireOwner, async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const ownerEmail = String(req.body?.ownerEmail || '').trim().toLowerCase();
      const ownerPassword = String(req.body?.ownerPassword || '');
      const cred = credentialsByEmail.get(ownerEmail);
      if (!cred || !verifyPassword(ownerPassword, cred.salt, cred.hash)) {
        res.status(403).json({ error: 'Invalid owner email or password.' });
        return;
      }
      const out = await withBusinessLock(() =>
        deleteSaleInvoiceWithAuthorization(biz, req.user!, {
          invoiceId: String(req.body?.invoiceId || ''),
          operationId: String(req.body?.operationId || generateId('op_del_inv')),
          ownerAuthorized: true,
          authorizedByEmail: ownerEmail,
        })
      );
      res.json({ ...out, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/parties/delete', requireAuth, requireOwner, async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const ownerEmail = String(req.body?.ownerEmail || '').trim().toLowerCase();
      const ownerPassword = String(req.body?.ownerPassword || '');
      const cred = credentialsByEmail.get(ownerEmail);
      if (!cred || !verifyPassword(ownerPassword, cred.salt, cred.hash)) {
        res.status(403).json({ error: 'Invalid owner email or password.' });
        return;
      }
      const out = await withBusinessLock(() =>
        deletePartyWithAuthorization(biz, req.user!, {
          partyId: String(req.body?.partyId || ''),
          operationId: String(req.body?.operationId || generateId('op_del_pty')),
          ownerAuthorized: true,
          authorizedByEmail: ownerEmail,
        })
      );
      res.json({ ...out, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/dealer/dispatch', requireAuth, requirePermission('stock'), async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const out = await withBusinessLock(() =>
        dispatchStockToDealer(biz, req.user!, {
          operationId: String(req.body?.operationId || generateId('op_dlr')),
          branchId: req.user!.branchId || DEFAULT_BRANCH_ID,
          dealerId: String(req.body?.dealerId || ''),
          itemType: req.body?.itemType === 'vehicle' ? 'vehicle' : 'spare_part',
          itemId: String(req.body?.itemId || ''),
          lotId: req.body?.lotId ? String(req.body.lotId) : undefined,
          quantity: Number(req.body?.quantity || 1),
          dispatchDate: String(req.body?.dispatchDate || todayISO()),
          agreedPrice: Number(req.body?.agreedPrice || 0),
          commissionAmount: Number(req.body?.commissionAmount || 0),
          advanceReceived: Number(req.body?.advanceReceived || 0),
          advanceMode: req.body?.advanceMode || 'Cash',
          terms: req.body?.terms ? String(req.body.terms) : undefined,
        })
      );
      res.status(201).json({ ...out, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/sales/delete', requireAuth, requireOwner, async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const ownerEmail = String(req.body?.ownerEmail || '').trim().toLowerCase();
      const ownerPassword = String(req.body?.ownerPassword || '');
      const cred = credentialsByEmail.get(ownerEmail);
      if (!cred || !verifyPassword(ownerPassword, cred.salt, cred.hash)) {
        res.status(403).json({ error: 'Invalid owner email or password.' });
        return;
      }
      const out = await withBusinessLock(() =>
        deleteSaleInvoiceWithAuthorization(biz, req.user!, {
          invoiceId: String(req.body?.invoiceId || ''),
          operationId: String(req.body?.operationId || generateId('op_del_inv')),
          ownerAuthorized: true,
          authorizedByEmail: ownerEmail,
        })
      );
      res.json({ ...out, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/parties/delete', requireAuth, requireOwner, async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const ownerEmail = String(req.body?.ownerEmail || '').trim().toLowerCase();
      const ownerPassword = String(req.body?.ownerPassword || '');
      const cred = credentialsByEmail.get(ownerEmail);
      if (!cred || !verifyPassword(ownerPassword, cred.salt, cred.hash)) {
        res.status(403).json({ error: 'Invalid owner email or password.' });
        return;
      }
      const out = await withBusinessLock(() =>
        deletePartyWithAuthorization(biz, req.user!, {
          partyId: String(req.body?.partyId || ''),
          operationId: String(req.body?.operationId || generateId('op_del_pty')),
          ownerAuthorized: true,
          authorizedByEmail: ownerEmail,
        })
      );
      res.json({ ...out, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/dealer/:assignmentId/return', requireAuth, requirePermission('stock'), async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const assignment = await withBusinessLock(() =>
        returnDealerStock(biz, req.user!, {
          operationId: String(req.body?.operationId || generateId('op_dret')),
          assignmentId: String(req.params.assignmentId),
          returnQuantity: req.body?.returnQuantity !== undefined ? Number(req.body.returnQuantity) : undefined,
          returnDate: req.body?.returnDate ? String(req.body.returnDate) : undefined,
          reason: req.body?.reason ? String(req.body.reason) : undefined,
        })
      );
      res.json({ assignment, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post(
    '/api/sales/:id/reverse',
    requireAuth,
    requirePermission('billing'),
    async (req: AuthedRequest, res) => {
      try {
        const biz = getReqBiz(req);
        const invoice = await withBusinessLock(() =>
          reverseSaleInvoice(biz, req.user!, {
            invoiceId: String(req.params.id),
            mode: req.body?.mode === 'RETURN' ? 'RETURN' : 'CANCEL',
            reason: String(req.body?.reason || ''),
            operationId: String(req.body?.operationId || generateId('op_rev')),
          })
        );
        res.json({ invoice, state: sanitizeStateForUser(biz, req.user) });
      } catch (err) {
        res.status(400).json({ error: (err as Error).message });
      }
    }
  );

  app.post('/api/money', requireAuth, requirePermission('money'), async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const category = req.body?.category;
      let ownerAuthorized = false;
      if (category === 'Owner Withdrawal') {
        const verification = await verifyOwnerSecret(
          biz,
          String(req.body?.ownerPassword || ''),
          req.body?.ownerEmail || req.user?.email
        );
        if (!verification.ok) {
          res.status(403).json({
            error: 'Owner authentication failed. Enter valid owner password or Owner Security passcode.',
          });
          return;
        }
        ownerAuthorized = true;
      }

      const out = await withBusinessLock(() =>
        recordMoneyTransaction(biz, req.user!, {
          operationId: String(req.body?.operationId || generateId('op_mon')),
          branchId: req.user!.branchId || DEFAULT_BRANCH_ID,
          date: String(req.body?.date || ''),
          category,
          mode: req.body?.mode || 'Cash',
          amount: Number(req.body?.amount || 0),
          partyId: req.body?.partyId ? String(req.body.partyId) : undefined,
          expenseAccountCode: req.body?.expenseAccountCode || undefined,
          expenseCategory: req.body?.expenseCategory || undefined,
          reason: req.body?.reason ? String(req.body.reason) : undefined,
          authorizedByOwner: ownerAuthorized,
          description: String(req.body?.description || ''),
        })
      );
      res.status(201).json({ ...out, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/sales/delete', requireAuth, requireOwner, async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const ownerEmail = String(req.body?.ownerEmail || '').trim().toLowerCase();
      const ownerPassword = String(req.body?.ownerPassword || '');
      const cred = credentialsByEmail.get(ownerEmail);
      if (!cred || !verifyPassword(ownerPassword, cred.salt, cred.hash)) {
        res.status(403).json({ error: 'Invalid owner email or password.' });
        return;
      }
      const out = await withBusinessLock(() =>
        deleteSaleInvoiceWithAuthorization(biz, req.user!, {
          invoiceId: String(req.body?.invoiceId || ''),
          operationId: String(req.body?.operationId || generateId('op_del_inv')),
          ownerAuthorized: true,
          authorizedByEmail: ownerEmail,
        })
      );
      res.json({ ...out, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/parties/delete', requireAuth, requireOwner, async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const ownerEmail = String(req.body?.ownerEmail || '').trim().toLowerCase();
      const ownerPassword = String(req.body?.ownerPassword || '');
      const cred = credentialsByEmail.get(ownerEmail);
      if (!cred || !verifyPassword(ownerPassword, cred.salt, cred.hash)) {
        res.status(403).json({ error: 'Invalid owner email or password.' });
        return;
      }
      const out = await withBusinessLock(() =>
        deletePartyWithAuthorization(biz, req.user!, {
          partyId: String(req.body?.partyId || ''),
          operationId: String(req.body?.operationId || generateId('op_del_pty')),
          ownerAuthorized: true,
          authorizedByEmail: ownerEmail,
        })
      );
      res.json({ ...out, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/settings/owner-security', requireAuth, requireOwner, async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const currentSecret = String(req.body?.currentPassword || '');
      const newPasscode = String(req.body?.newPasscode || '').trim();
      if (newPasscode.length < 4) {
        res.status(400).json({ error: 'New owner authorization passcode must be at least 4 characters.' });
        return;
      }
      const check = await verifyOwnerSecret(biz, currentSecret, req.user?.email);
      if (!check.ok) {
        res.status(403).json({ error: 'Current owner password / authorization credential is incorrect.' });
        return;
      }
      await withBusinessLock(() => {
        const hashed = hashPassword(newPasscode);
        ownerSecurityByBusiness.set(biz.profile.id, hashed);
        if (biz.profile.id === dbState.profile.id) {
          ownerSecurityCredential = hashed;
        }
        biz.settings.ownerAuthConfigured = true;
        biz.settings.updatedAt = Date.now();
        appendAuditLog(biz, req.user!, {
          action: 'OWNER_SECURITY_UPDATED',
          entityType: 'settings',
          entityId: biz.profile.id,
          summary: 'Owner updated protected authorization credential (stored scrypt-hashed on server)',
          branchId: DEFAULT_BRANCH_ID,
        });
      });
      res.json({ configured: true, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/money/add-balance', requireAuth, requirePermission('money'), async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const out = await withBusinessLock(() =>
        addCashAndBankBalances(biz, req.user!, {
          operationId: String(req.body?.operationId || generateId('op_cb')),
          branchId: req.user!.branchId || DEFAULT_BRANCH_ID,
          date: String(req.body?.date || todayISO()),
          cashAmount: Number(req.body?.cashAmount || 0),
          bankAmount: Number(req.body?.bankAmount || 0),
          source: (req.body?.source as 'Capital' | 'Opening') || 'Capital',
          description: req.body?.description ? String(req.body?.description) : undefined,
        })
      );
      res.status(200).json({ ...out, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post(
    '/api/daily-closing',
    requireAuth,
    requirePermission('money'),
    async (req: AuthedRequest, res) => {
      try {
        const biz = getReqBiz(req);
        const closing = await withBusinessLock(() =>
          submitDailyClosing(biz, req.user!, {
            operationId: String(req.body?.operationId || generateId('op_cls')),
            branchId: req.user!.branchId || DEFAULT_BRANCH_ID,
            date: String(req.body?.date || ''),
            actualPhysicalCash: Number(req.body?.actualPhysicalCash ?? 0),
            verifiedBankBalance: Number(req.body?.verifiedBankBalance ?? 0),
            explanation: req.body?.explanation ? String(req.body.explanation) : undefined,
          })
        );
        res.status(201).json({ closing, state: sanitizeStateForUser(biz, req.user) });
      } catch (err) {
        res.status(400).json({ error: (err as Error).message });
      }
    }
  );

  app.post('/api/opening-import', requireAuth, requireOwner, async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const out = await withBusinessLock(() =>
        importOpeningBalances(biz, req.user!, {
          operationId: String(req.body?.operationId || generateId('op_open')),
          branchId: req.user!.branchId || DEFAULT_BRANCH_ID,
          date: String(req.body?.date || ''),
          openingCash: Number(req.body?.openingCash || 0),
          openingBank: Number(req.body?.openingBank || 0),
          vehicles: Array.isArray(req.body?.vehicles) ? req.body.vehicles : [],
          spareParts: Array.isArray(req.body?.spareParts) ? req.body.spareParts : [],
          parties: Array.isArray(req.body?.parties) ? req.body.parties : [],
        })
      );
      res.status(201).json({ ...out, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/sales/delete', requireAuth, requireOwner, async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const ownerEmail = String(req.body?.ownerEmail || '').trim().toLowerCase();
      const ownerPassword = String(req.body?.ownerPassword || '');
      const cred = credentialsByEmail.get(ownerEmail);
      if (!cred || !verifyPassword(ownerPassword, cred.salt, cred.hash)) {
        res.status(403).json({ error: 'Invalid owner email or password.' });
        return;
      }
      const out = await withBusinessLock(() =>
        deleteSaleInvoiceWithAuthorization(biz, req.user!, {
          invoiceId: String(req.body?.invoiceId || ''),
          operationId: String(req.body?.operationId || generateId('op_del_inv')),
          ownerAuthorized: true,
          authorizedByEmail: ownerEmail,
        })
      );
      res.json({ ...out, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/parties/delete', requireAuth, requireOwner, async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const ownerEmail = String(req.body?.ownerEmail || '').trim().toLowerCase();
      const ownerPassword = String(req.body?.ownerPassword || '');
      const cred = credentialsByEmail.get(ownerEmail);
      if (!cred || !verifyPassword(ownerPassword, cred.salt, cred.hash)) {
        res.status(403).json({ error: 'Invalid owner email or password.' });
        return;
      }
      const out = await withBusinessLock(() =>
        deletePartyWithAuthorization(biz, req.user!, {
          partyId: String(req.body?.partyId || ''),
          operationId: String(req.body?.operationId || generateId('op_del_pty')),
          ownerAuthorized: true,
          authorizedByEmail: ownerEmail,
        })
      );
      res.json({ ...out, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.patch('/api/settings', requireAuth, requireOwner, async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      await withBusinessLock(() => {
        const now = Date.now();
        if (req.body?.profile) {
          biz.profile = {
            ...biz.profile,
            businessName: String(req.body.profile.businessName || biz.profile.businessName),
            proprietorName:
              req.body.profile.proprietorName !== undefined
                ? String(req.body.profile.proprietorName)
                : biz.profile.proprietorName,
            address: String(req.body.profile.address || biz.profile.address),
            mobile: String(req.body.profile.mobile || biz.profile.mobile),
            email: String(req.body.profile.email || biz.profile.email),
            gstin: String(req.body.profile.gstin || biz.profile.gstin).toUpperCase(),
            state: String(req.body.profile.state || biz.profile.state),
            stateCode: String(req.body.profile.stateCode || biz.profile.stateCode),
            updatedAt: now,
            updatedBy: req.user!.uid,
          };
        }
        if (req.body?.branch) {
          const primary = biz.branches[DEFAULT_BRANCH_ID];
          if (primary) {
            biz.branches[DEFAULT_BRANCH_ID] = {
              ...primary,
              branchName: String(req.body.branch.branchName || primary.branchName),
              address: String(req.body.branch.address || primary.address),
              contactNumber: String(req.body.branch.contactNumber || primary.contactNumber),
              gstin: String(req.body.branch.gstin || primary.gstin).toUpperCase(),
              updatedAt: now,
            };
          }
        }
        if (req.body?.settings) {
          biz.settings = {
            ...biz.settings,
            financialYear: String(req.body.settings.financialYear || biz.settings.financialYear),
            gstInvoicePrefix: String(
              req.body.settings.gstInvoicePrefix || biz.settings.gstInvoicePrefix
            ),
            nonGstInvoicePrefix: String(
              req.body.settings.nonGstInvoicePrefix || biz.settings.nonGstInvoicePrefix
            ),
            ownerNonGstPrefix: String(
              req.body.settings.ownerNonGstPrefix || biz.settings.ownerNonGstPrefix || 'OWN/2026-27/'
            ),
            customBillTypes: Array.isArray(req.body.settings.customBillTypes)
              ? req.body.settings.customBillTypes
              : biz.settings.customBillTypes,
            purchasePrefix: String(req.body.settings.purchasePrefix || biz.settings.purchasePrefix),
            creditNotePrefix: String(
              req.body.settings.creditNotePrefix || biz.settings.creditNotePrefix || 'CN/2026-27/'
            ),
            defaultVehicleGstRate: Number(
              req.body.settings.defaultVehicleGstRate ?? biz.settings.defaultVehicleGstRate
            ),
            defaultSpareGstRate: Number(
              req.body.settings.defaultSpareGstRate ?? biz.settings.defaultSpareGstRate
            ),
            seriesCounters: req.body.settings.seriesCounters || biz.settings.seriesCounters,
            nextGstInvoiceNumber: Number(
              req.body.settings.nextGstInvoiceNumber ?? biz.settings.nextGstInvoiceNumber
            ),
            nextNonGstInvoiceNumber: Number(
              req.body.settings.nextNonGstInvoiceNumber ?? biz.settings.nextNonGstInvoiceNumber
            ),
            nextOwnerNonGstInvoiceNumber: Number(
              req.body.settings.nextOwnerNonGstInvoiceNumber ??
                biz.settings.nextOwnerNonGstInvoiceNumber
            ),
            allowNegativeStock: Boolean(
              req.body.settings.allowNegativeStock ?? biz.settings.allowNegativeStock
            ),
            updatedAt: now,
          };
        }
        appendAuditLog(biz, req.user!, {
          action: 'SETTINGS_UPDATED',
          entityType: 'settings',
          entityId: biz.profile.id,
          summary: 'Updated business profile, branch details, and GST numbering rules',
          branchId: DEFAULT_BRANCH_ID,
        });
      });
      res.json({ state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Dealership Staff Management (strictly scoped to caller's own businessId!)
  app.post('/api/users', requireAuth, requireOwner, async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const user = await withBusinessLock(() => {
        const email = String(req.body?.email || '').trim().toLowerCase();
        const name = String(req.body?.name || '').trim();
        const password = String(req.body?.password || '');
        const role = String(req.body?.role || 'sales_executive') as UserRole;
        const maxConcurrentLogins = sanitizeMaxLogins(req.body?.maxConcurrentLogins ?? 2);
        if (!name || !email.includes('@') || password.length < 6) {
          throw new Error('Name, valid email, and password (min 6 chars) are required.');
        }
        if (role === 'owner') {
          throw new Error('Use the Super Admin Account Provisioning Console to provision owner accounts.');
        }

        const existingUid =
          credentialsByEmail.get(email)?.uid ||
          Object.values(biz.users).find((u) => u.email.toLowerCase() === email)?.uid;
        const uid = req.body?.uid ? String(req.body.uid) : existingUid || generateId('usr');
        const now = Date.now();
        const newUser: UserAccount = {
          uid,
          businessId: biz.profile.id,
          branchId: DEFAULT_BRANCH_ID,
          name,
          email,
          mobile: req.body?.mobile ? String(req.body.mobile) : undefined,
          role,
          permissions: {
            ...ROLE_DEFAULT_PERMISSIONS[role],
            ...(req.body?.permissions || {}),
          },
          status: 'active',
          maxConcurrentLogins,
          createdAt: now,
          updatedAt: now,
        };
        biz.users[uid] = newUser;
        const { salt, hash } = hashPassword(password);
        credentialsByEmail.set(email, { uid, businessId: biz.profile.id, salt, hash });

        appendAuditLog(biz, req.user!, {
          action: 'USER_CREATED',
          entityType: 'user',
          entityId: uid,
          summary: `Provisioned staff user ${name} (${role}, max ${maxConcurrentLogins} logins)`,
          branchId: DEFAULT_BRANCH_ID,
        });
        return newUser;
      });
      res.status(201).json({ user, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.patch('/api/users/:uid', requireAuth, requireOwner, async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const updated = await withBusinessLock(() => {
        const target = biz.users[String(req.params.uid)];
        if (!target) throw new Error('User not found.');
        if (target.role === 'owner' && req.body?.status === 'inactive') {
          throw new Error('Cannot deactivate the primary owner account.');
        }
        if (req.body?.role && req.body.role === 'owner' && target.role !== 'owner') {
          throw new Error('Users cannot be promoted to owner through the client API.');
        }
        if (req.body?.role && target.role !== 'owner') {
          target.role = req.body.role as UserRole;
        }
        if (req.body?.permissions && target.role !== 'owner') {
          target.permissions = { ...target.permissions, ...req.body.permissions };
        }
        if (req.body?.status && target.role !== 'owner') {
          target.status = req.body.status === 'inactive' ? 'inactive' : 'active';
          if (target.status === 'inactive') revokeAllSessionsForUid(target.uid, biz.profile.id);
        }
        if (req.body?.maxConcurrentLogins !== undefined) {
          target.maxConcurrentLogins = sanitizeMaxLogins(req.body.maxConcurrentLogins);
        }
        target.updatedAt = Date.now();
        appendAuditLog(biz, req.user!, {
          action: 'USER_UPDATED',
          entityType: 'user',
          entityId: target.uid,
          summary: `Updated settings for ${target.name} (${target.status}, max ${target.maxConcurrentLogins} logins)`,
          branchId: DEFAULT_BRANCH_ID,
        });
        return target;
      });
      res.json({ user: updated, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // --- ADMIN ACCOUNT PROVISIONING (Every new customer receives an isolated 0000 business!) ---
  app.post('/api/admin/accounts', requireAuth, requirePlatformAdmin, async (req: AuthedRequest, res) => {
    try {
      const account = await withBusinessLock(() => {
        const email = String(req.body?.email || '').trim().toLowerCase();
        const name = String(req.body?.name || '').trim();
        const password = String(req.body?.password || '');
        const role = String(req.body?.role || 'owner') as UserRole;
        const dealershipName = String(req.body?.dealershipName || '').trim();
        const maxConcurrentLogins = sanitizeMaxLogins(req.body?.maxConcurrentLogins ?? 2);

        if (!name || !dealershipName || !email.includes('@') || password.length < 6) {
          throw new Error(
            'Account holder name, dealership name, valid email, and password (min 6 chars) are required.'
          );
        }
        const subscription = buildAccountSubscription({
          dealershipName,
          planName: String(req.body?.planName || 'Standard EV Dealership ERP'),
          billingCycle: req.body?.billingCycle || 'Monthly',
          trialStartDate: String(req.body?.trialStartDate || todayISO()),
          trialEndDate: String(req.body?.trialEndDate || todayISO()),
          paymentPeriodStart: String(req.body?.paymentPeriodStart || todayISO()),
          paymentPeriodEnd: String(req.body?.paymentPeriodEnd || todayISO()),
          yearlyPrice:
            req.body?.yearlyPrice !== undefined && req.body?.yearlyPrice !== ''
              ? Number(req.body.yearlyPrice)
              : undefined,
          quarterlyPrice:
            req.body?.quarterlyPrice !== undefined && req.body?.quarterlyPrice !== ''
              ? Number(req.body.quarterlyPrice)
              : undefined,
          monthlyPrice:
            req.body?.monthlyPrice !== undefined && req.body?.monthlyPrice !== ''
              ? Number(req.body.monthlyPrice)
              : undefined,
          planAmount: Number(req.body?.planAmount ?? 0),
          amountPaid: Number(req.body?.amountPaid ?? 0),
          amountDue:
            req.body?.amountDue !== undefined && req.body?.amountDue !== ''
              ? Number(req.body.amountDue)
              : undefined,
          status: req.body?.subscriptionStatus || undefined,
          notes: req.body?.notes ? String(req.body.notes) : undefined,
        });

        const existingMatch = findAccountAcrossTenants('', email);
        const uid = req.body?.uid
          ? String(req.body.uid)
          : existingMatch?.user.uid || credentialsByEmail.get(email)?.uid || generateId('usr');
        const requestedBizId = req.body?.businessId ? String(req.body.businessId).trim() : '';
        const businessId =
          requestedBizId &&
          requestedBizId !== dbState.profile.id &&
          requestedBizId !== DEFAULT_BUSINESS_ID &&
          requestedBizId !== 'biz_voltedge_main'
            ? requestedBizId
            : existingMatch && existingMatch.businessId !== dbState.profile.id
            ? existingMatch.businessId
            : makeIsolatedBusinessId(uid);

        const now = Date.now();
        const newAccount: UserAccount = {
          uid,
          businessId,
          branchId: DEFAULT_BRANCH_ID,
          name,
          email,
          mobile: req.body?.mobile ? String(req.body.mobile).trim() : undefined,
          role,
          permissions: { ...ROLE_DEFAULT_PERMISSIONS[role] },
          status: subscription.status === 'Suspended' ? 'inactive' : 'active',
          maxConcurrentLogins,
          subscription,
          isPlatformAdmin: false,
          createdAt: now,
          updatedAt: now,
        };

        // Initialize fresh zeroed-out isolated dealership workspace ("0000 in everything")
        const isolatedState =
          tenantStates.get(businessId) ||
          createCustomerBusinessState({
            businessId,
            dealershipName,
            ownerUser: newAccount,
          });
        isolatedState.users[uid] = newAccount;
        isolatedState.profile.businessName = dealershipName;
        isolatedState.profile.proprietorName = name;
        isolatedState.profile.email = email;
        if (newAccount.mobile) isolatedState.profile.mobile = newAccount.mobile;
        tenantStates.set(businessId, isolatedState);

        platformAccounts.set(uid, newAccount);
        const { salt, hash } = hashPassword(password);
        credentialsByEmail.set(email, { uid, businessId, salt, hash });

        appendAuditLog(dbState, req.user!, {
          action: 'ADMIN_ACCOUNT_PROVISIONED',
          entityType: 'account',
          entityId: uid,
          summary: `Provisioned isolated dealership ${dealershipName} (${email}) [Tenant ${businessId}] · Max logins: ${maxConcurrentLogins}`,
          branchId: DEFAULT_BRANCH_ID,
        });

        return newAccount;
      });
      res.status(201).json({ account, state: getAdminPortalState() });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.patch('/api/admin/accounts/:uid', requireAuth, requirePlatformAdmin, async (req: AuthedRequest, res) => {
    try {
      const updated = await withBusinessLock(() => {
        const paramUid = String(req.params.uid);
        const bodyEmail = String(req.body?.email || '').trim().toLowerCase();
        let match = findAccountAcrossTenants(paramUid, bodyEmail);

        if (!match && bodyEmail.includes('@')) {
          const now = Date.now();
          const role = String(req.body?.role || 'owner') as UserRole;
          const businessId = makeIsolatedBusinessId(paramUid);
          const created: UserAccount = {
            uid: paramUid,
            businessId,
            branchId: DEFAULT_BRANCH_ID,
            name: String(req.body?.name || bodyEmail.split('@')[0]).trim(),
            email: bodyEmail,
            mobile: req.body?.mobile ? String(req.body.mobile).trim() : undefined,
            role,
            permissions: { ...ROLE_DEFAULT_PERMISSIONS[role] },
            status: 'active',
            maxConcurrentLogins: sanitizeMaxLogins(req.body?.maxConcurrentLogins ?? 2),
            isPlatformAdmin: false,
            createdAt: now,
            updatedAt: now,
          };
          const freshState = createCustomerBusinessState({
            businessId,
            dealershipName: created.name,
            ownerUser: created,
          });
          tenantStates.set(businessId, freshState);
          platformAccounts.set(paramUid, created);
          match = { user: created, businessId, state: freshState };
        }

        if (!match) throw new Error('Account not found.');
        const { user: target, businessId, state: targetBiz } = match;

        if (req.body?.name) target.name = String(req.body.name).trim();
        if (req.body?.mobile !== undefined) {
          target.mobile = String(req.body.mobile || '').trim() || undefined;
        }
        if (req.body?.maxConcurrentLogins !== undefined) {
          target.maxConcurrentLogins = sanitizeMaxLogins(req.body.maxConcurrentLogins);
        }
        if (req.body?.status && target.uid !== req.user?.uid) {
          target.status = req.body.status === 'inactive' ? 'inactive' : 'active';
          if (target.status === 'inactive') {
            revokeAllSessionsForUid(target.uid, businessId);
          }
        }
        if (req.body?.password && String(req.body.password).length >= 6) {
          const newPw = String(req.body.password);
          const { salt, hash } = hashPassword(newPw);
          credentialsByEmail.set(target.email.toLowerCase(), {
            uid: target.uid,
            businessId,
            salt,
            hash,
          });
        }
        if (req.body?.subscription && typeof req.body.subscription === 'object') {
          const s = req.body.subscription as Record<string, unknown>;
          const dName = String(
            s.dealershipName ?? target.subscription?.dealershipName ?? target.name
          );
          target.subscription = buildAccountSubscription({
            dealershipName: dName,
            planName: String(
              s.planName ?? target.subscription?.planName ?? 'Standard EV Dealership ERP'
            ),
            billingCycle:
              (s.billingCycle as 'Monthly' | 'Quarterly' | 'Yearly') ??
              target.subscription?.billingCycle ??
              'Monthly',
            trialStartDate: String(
              s.trialStartDate ?? target.subscription?.trialStartDate ?? todayISO()
            ),
            trialEndDate: String(
              s.trialEndDate ?? target.subscription?.trialEndDate ?? todayISO()
            ),
            paymentPeriodStart: String(
              s.paymentPeriodStart ?? target.subscription?.paymentPeriodStart ?? todayISO()
            ),
            paymentPeriodEnd: String(
              s.paymentPeriodEnd ?? target.subscription?.paymentPeriodEnd ?? todayISO()
            ),
            yearlyPrice:
              s.yearlyPrice !== undefined && s.yearlyPrice !== ''
                ? Number(s.yearlyPrice)
                : target.subscription?.yearlyPrice,
            quarterlyPrice:
              s.quarterlyPrice !== undefined && s.quarterlyPrice !== ''
                ? Number(s.quarterlyPrice)
                : undefined,
            monthlyPrice:
              s.monthlyPrice !== undefined && s.monthlyPrice !== ''
                ? Number(s.monthlyPrice)
                : undefined,
            planAmount: Number(s.planAmount ?? target.subscription?.planAmount ?? 0),
            amountPaid: Number(s.amountPaid ?? target.subscription?.amountPaid ?? 0),
            amountDue:
              s.amountDue !== undefined && s.amountDue !== ''
                ? Number(s.amountDue)
                : undefined,
            status: (s.status as never) ?? undefined,
            lastPaymentDate: target.subscription?.lastPaymentDate,
            paymentHistory: target.subscription?.paymentHistory,
            notes: s.notes !== undefined ? String(s.notes) : target.subscription?.notes,
          });
          targetBiz.profile.businessName = dName;
          if (target.subscription.status === 'Suspended' && target.uid !== req.user?.uid) {
            revokeAllSessionsForUid(target.uid, businessId);
          }
        }

        target.updatedAt = Date.now();
        targetBiz.users[target.uid] = target;
        if (!target.isPlatformAdmin) platformAccounts.set(target.uid, target);

        appendAuditLog(dbState, req.user!, {
          action: 'ADMIN_ACCOUNT_UPDATED',
          entityType: 'account',
          entityId: target.uid,
          summary: `Updated ${target.email} · Max logins: ${target.maxConcurrentLogins} · Status: ${target.subscription?.status || target.status}`,
          branchId: DEFAULT_BRANCH_ID,
        });

        return target;
      });
      res.json({ account: updated, state: getAdminPortalState() });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/admin/accounts/:uid', requireAuth, requirePlatformAdmin, async (req: AuthedRequest, res) => {
    try {
      await withBusinessLock(() => {
        const paramUid = String(req.params.uid);
        if (paramUid === req.user?.uid) {
          throw new Error('Cannot delete your own active admin account.');
        }
        const match = findAccountAcrossTenants(paramUid);
        if (!match) throw new Error('Account not found.');
        const { user: target, businessId, state: targetBiz } = match;
        if (target.isPlatformAdmin) {
          throw new Error('Platform Admin accounts cannot be deleted.');
        }
        revokeAllSessionsForUid(target.uid, businessId);
        delete targetBiz.users[target.uid];
        platformAccounts.delete(target.uid);
        credentialsByEmail.delete(target.email.toLowerCase());
        if (businessId !== DEFAULT_BUSINESS_ID && Object.keys(targetBiz.users).length === 0) {
          tenantStates.delete(businessId);
        }
        appendAuditLog(dbState, req.user!, {
          action: 'ADMIN_ACCOUNT_DELETED',
          entityType: 'account',
          entityId: target.uid,
          summary: `Deleted account ${target.email} [${businessId}]`,
          branchId: DEFAULT_BRANCH_ID,
        });
      });
      res.json({ ok: true, state: getAdminPortalState() });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post(
    '/api/admin/accounts/:uid/payment',
    requireAuth,
    requirePlatformAdmin,
    async (req: AuthedRequest, res) => {
      try {
        const updated = await withBusinessLock(() => {
          const match = findAccountAcrossTenants(String(req.params.uid), req.body?.email);
          if (!match) throw new Error('Account not found.');
          const { user: target, state: targetBiz } = match;
          if (!target.subscription) {
            throw new Error('This account does not have a subscription schedule configured yet.');
          }
          const amount = Number(req.body?.amount ?? 0);
          const paymentDate = String(req.body?.paymentDate || todayISO());
          target.subscription = applySubscriptionPayment(target.subscription, amount, paymentDate, {
            method: req.body?.method ? String(req.body.method) : 'Admin Recorded',
            reference: req.body?.reference ? String(req.body.reference) : undefined,
            recordedBy: req.user?.email || 'Admin',
          });
          if (target.status === 'inactive' && target.subscription.status !== 'Suspended') {
            target.status = 'active';
          }
          target.updatedAt = Date.now();
          targetBiz.users[target.uid] = target;
          if (!target.isPlatformAdmin) platformAccounts.set(target.uid, target);

          appendAuditLog(dbState, req.user!, {
            action: 'ADMIN_PAYMENT_RECORDED',
            entityType: 'account',
            entityId: target.uid,
            summary: `Recorded ₹${amount} subscription payment for ${target.email} (Remaining Due: ₹${target.subscription.amountDue})`,
            branchId: DEFAULT_BRANCH_ID,
          });
          return target;
        });
        res.json({ account: updated, state: getAdminPortalState() });
      } catch (err) {
        res.status(400).json({ error: (err as Error).message });
      }
    }
  );

  app.post(
    '/api/admin/accounts/:uid/revoke-sessions',
    requireAuth,
    requirePlatformAdmin,
    async (req: AuthedRequest, res) => {
      try {
        const revokedCount = await withBusinessLock(() => {
          const match = findAccountAcrossTenants(String(req.params.uid), req.body?.email);
          if (!match) throw new Error('Account not found.');
          const count = revokeAllSessionsForUid(match.user.uid, match.businessId);
          appendAuditLog(dbState, req.user!, {
            action: 'ADMIN_SESSIONS_REVOKED',
            entityType: 'account',
            entityId: match.user.uid,
            summary: `Revoked ${count} active session(s) for ${match.user.email}`,
            branchId: DEFAULT_BRANCH_ID,
          });
          return count;
        });
        res.json({ revokedCount, state: getAdminPortalState() });
      } catch (err) {
        res.status(400).json({ error: (err as Error).message });
      }
    }
  );

  // Admin-only impersonation: signs into that EXACT customer's isolated business workspace!
  app.post(
    '/api/admin/accounts/:uid/impersonate',
    requireAuth,
    requirePlatformAdmin,
    async (req: AuthedRequest, res) => {
      try {
        const result = await withBusinessLock(() => {
          const paramUid = String(req.params.uid);
          const bodyEmail = String(req.body?.email || '').trim().toLowerCase();
          let match = findAccountAcrossTenants(paramUid, bodyEmail);

          if (!match && req.body?.account && bodyEmail.includes('@')) {
            const incoming = req.body.account as Partial<UserAccount>;
            const role = (incoming.role || 'owner') as UserRole;
            const now = Date.now();
            const businessId =
              incoming.businessId &&
              incoming.businessId !== dbState.profile.id &&
              incoming.businessId !== DEFAULT_BUSINESS_ID &&
              incoming.businessId !== 'biz_voltedge_main'
                ? incoming.businessId
                : makeIsolatedBusinessId(paramUid);
            const created: UserAccount = {
              uid: paramUid,
              businessId,
              branchId: DEFAULT_BRANCH_ID,
              name: String(incoming.name || bodyEmail.split('@')[0]),
              email: bodyEmail,
              mobile: incoming.mobile,
              role,
              permissions: { ...ROLE_DEFAULT_PERMISSIONS[role] },
              status: incoming.status === 'inactive' ? 'inactive' : 'active',
              maxConcurrentLogins: sanitizeMaxLogins(incoming.maxConcurrentLogins ?? 2),
              subscription: incoming.subscription,
              isPlatformAdmin: false,
              createdAt: incoming.createdAt || now,
              updatedAt: now,
            };
            const freshBiz =
              tenantStates.get(businessId) ||
              createCustomerBusinessState({
                businessId,
                dealershipName: created.subscription?.dealershipName || created.name,
                ownerUser: created,
              });
            freshBiz.users[paramUid] = created;
            tenantStates.set(businessId, freshBiz);
            platformAccounts.set(paramUid, created);
            match = { user: created, businessId, state: freshBiz };
          }

          if (!match) throw new Error('Customer account not found.');
          const { user: target, businessId, state: targetBiz } = match;
          const { token, sessionId } = issueToken(target.uid, businessId, 'Admin Impersonation', {
            skipActiveSessionSlot: true,
          });

          appendAuditLog(dbState, req.user!, {
            action: 'ADMIN_IMPERSONATED_ACCOUNT',
            entityType: 'account',
            entityId: target.uid,
            summary: `Platform Admin signed into isolated customer workspace [${businessId}] for ${target.email}`,
            branchId: DEFAULT_BRANCH_ID,
          });

          const safeTarget = sanitizeUserAccount(target);
          return {
            token,
            sessionId,
            user: { ...safeTarget, isPlatformAdmin: false },
            state: sanitizeStateForUser(targetBiz, { ...safeTarget, isPlatformAdmin: false }),
          };
        });
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: (err as Error).message });
      }
    }
  );

  app.put('/api/admin/upi-config', requireAuth, requirePlatformAdmin, async (req: AuthedRequest, res) => {
    try {
      const config = await withBusinessLock(() => {
        const upiId = validateUpiId(String(req.body?.upiId || ''));
        const payeeName = String(req.body?.payeeName || dbState.profile.businessName || 'Drona EV ERP')
          .trim()
          .slice(0, 60);
        if (!payeeName) {
          throw new Error('Payee / business name is required for UPI QR.');
        }
        const nextConfig = {
          upiId,
          payeeName,
          updatedAt: Date.now(),
          updatedBy: req.user!.email,
        };
        dbState.adminUpiConfig = nextConfig;
        appendAuditLog(dbState, req.user!, {
          action: 'ADMIN_UPI_UPDATED',
          entityType: 'upi_config',
          entityId: upiId,
          summary: `Updated Platform UPI receiving ID to ${upiId} (${payeeName})`,
          branchId: DEFAULT_BRANCH_ID,
        });
        return nextConfig;
      });
      res.json({ adminUpiConfig: config, state: getAdminPortalState() });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/subscription/select-plan', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const updatedUser = await withBusinessLock(() => {
        const match = findAccountAcrossTenants(req.user!.uid, req.user!.email);
        if (!match) throw new Error('Account not found.');
        const { user: target, state: targetBiz } = match;
        if (!target.subscription) {
          throw new Error('No subscription schedule is assigned to this account yet.');
        }

        const cycle = req.body?.billingCycle as 'Monthly' | 'Quarterly' | 'Yearly';
        if (cycle !== 'Monthly' && cycle !== 'Quarterly' && cycle !== 'Yearly') {
          throw new Error('Please select Monthly, Quarterly, or Yearly billing cycle.');
        }

        target.subscription = selectCustomerSubscriptionPlan(target.subscription, cycle, {
          payNow: false,
          paymentDate: req.body?.paymentDate ? String(req.body.paymentDate) : todayISO(),
          recordedBy: target.email,
        });
        target.updatedAt = Date.now();
        targetBiz.users[target.uid] = target;
        if (!target.isPlatformAdmin) platformAccounts.set(target.uid, target);

        appendAuditLog(targetBiz, req.user!, {
          action: 'CUSTOMER_PLAN_SELECTED',
          entityType: 'account',
          entityId: target.uid,
          summary: `${target.email} selected ${cycle} package (₹${target.subscription.planAmount})`,
          branchId: DEFAULT_BRANCH_ID,
        });

        const safeUser = sanitizeUserAccount(target);
        return safeUser;
      });
      res.json({ user: updatedUser, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/subscription/submit-payment', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const biz = getReqBiz(req);
      const requestRecord = await withBusinessLock(() => {
        const match = findAccountAcrossTenants(req.user!.uid, req.user!.email);
        if (!match) throw new Error('Account not found.');
        const { user: target } = match;
        if (!target.subscription) {
          throw new Error('No subscription schedule is assigned to this account yet.');
        }

        const cycle = req.body?.billingCycle as 'Monthly' | 'Quarterly' | 'Yearly';
        if (cycle !== 'Monthly' && cycle !== 'Quarterly' && cycle !== 'Yearly') {
          throw new Error('Please select Monthly, Quarterly, or Yearly billing cycle.');
        }

        const upiId = String(req.body?.upiId || dbState.adminUpiConfig?.upiId || '').trim();
        if (!upiId) {
          throw new Error('Admin UPI ID is not configured yet. Please contact the administrator.');
        }

        const pendingReq = createSubscriptionPaymentRequest({
          uid: target.uid,
          email: target.email,
          subscription: target.subscription,
          billingCycle: cycle,
          upiId,
          utrReference: String(req.body?.utrReference || ''),
          paymentMethod: req.body?.paymentMethod ? String(req.body.paymentMethod) : 'UPI QR',
          submittedDate: todayISO(),
        });

        if (req.body?.requestId && typeof req.body.requestId === 'string') {
          pendingReq.id = req.body.requestId.slice(0, 80);
        }

        if (!dbState.subscriptionPaymentRequests) dbState.subscriptionPaymentRequests = {};
        dbState.subscriptionPaymentRequests[pendingReq.id] = pendingReq;
        if (!biz.subscriptionPaymentRequests) biz.subscriptionPaymentRequests = {};
        biz.subscriptionPaymentRequests[pendingReq.id] = pendingReq;

        const notifId = generateId('notif');
        dbState.notifications[notifId] = {
          id: notifId,
          businessId: dbState.profile.id,
          branchId: DEFAULT_BRANCH_ID,
          title: 'Subscription Payment Pending Approval',
          message: `${pendingReq.dealershipName} submitted ₹${pendingReq.amount} (${cycle}) · UTR: ${pendingReq.utrReference}`,
          severity: 'warning',
          read: false,
          createdAt: Date.now(),
        };

        appendAuditLog(dbState, req.user!, {
          action: 'CUSTOMER_PAYMENT_SUBMITTED',
          entityType: 'payment_request',
          entityId: pendingReq.id,
          summary: `${target.email} submitted ₹${pendingReq.amount} (${cycle}) UPI payment (UTR: ${pendingReq.utrReference}) awaiting Admin approval`,
          branchId: DEFAULT_BRANCH_ID,
        });

        return pendingReq;
      });
      res.status(201).json({ request: requestRecord, state: sanitizeStateForUser(biz, req.user) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post(
    '/api/admin/payment-requests/:id/approve',
    requireAuth,
    requirePlatformAdmin,
    async (req: AuthedRequest, res) => {
      try {
        const result = await withBusinessLock(() => {
          const reqId = String(req.params.id);
          if (!dbState.subscriptionPaymentRequests) dbState.subscriptionPaymentRequests = {};
          let existingReq = dbState.subscriptionPaymentRequests[reqId];
          if (!existingReq && req.body?.request) {
            existingReq = req.body.request;
          }
          if (!existingReq) throw new Error('Payment approval request not found.');

          const match = findAccountAcrossTenants(existingReq.uid, existingReq.email);
          if (!match || !match.user.subscription) {
            throw new Error('Customer account or subscription record not found.');
          }
          const { user: target, state: targetBiz } = match;

          const { subscription: activatedSub, request: approvedReq } =
            approveSubscriptionPaymentRequest(
              target.subscription!,
              existingReq,
              req.user!.email,
              todayISO()
            );

          target.subscription = activatedSub;
          if (target.status === 'inactive') target.status = 'active';
          target.updatedAt = Date.now();
          targetBiz.users[target.uid] = target;
          if (!targetBiz.subscriptionPaymentRequests) targetBiz.subscriptionPaymentRequests = {};
          targetBiz.subscriptionPaymentRequests[approvedReq.id] = approvedReq;
          if (!target.isPlatformAdmin) platformAccounts.set(target.uid, target);
          dbState.subscriptionPaymentRequests[approvedReq.id] = approvedReq;

          appendAuditLog(dbState, req.user!, {
            action: 'ADMIN_PAYMENT_APPROVED',
            entityType: 'payment_request',
            entityId: approvedReq.id,
            summary: `Approved ₹${approvedReq.amount} (${approvedReq.billingCycle}) UPI payment (UTR: ${approvedReq.utrReference}) for ${target.email} — Plan Activated`,
            branchId: DEFAULT_BRANCH_ID,
          });

          return { request: approvedReq, account: target };
        });
        res.json({ ...result, state: getAdminPortalState() });
      } catch (err) {
        res.status(400).json({ error: (err as Error).message });
      }
    }
  );

  app.post(
    '/api/admin/payment-requests/:id/reject',
    requireAuth,
    requirePlatformAdmin,
    async (req: AuthedRequest, res) => {
      try {
        const rejected = await withBusinessLock(() => {
          const reqId = String(req.params.id);
          if (!dbState.subscriptionPaymentRequests) dbState.subscriptionPaymentRequests = {};
          let existingReq = dbState.subscriptionPaymentRequests[reqId];
          if (!existingReq && req.body?.request) {
            existingReq = req.body.request;
          }
          if (!existingReq) throw new Error('Payment approval request not found.');

          const updatedReq = rejectSubscriptionPaymentRequest(
            existingReq,
            req.user!.email,
            req.body?.reason ? String(req.body.reason) : undefined
          );
          dbState.subscriptionPaymentRequests[updatedReq.id] = updatedReq;

          const match = findAccountAcrossTenants(existingReq.uid, existingReq.email);
          if (match) {
            if (!match.state.subscriptionPaymentRequests) {
              match.state.subscriptionPaymentRequests = {};
            }
            match.state.subscriptionPaymentRequests[updatedReq.id] = updatedReq;
          }

          appendAuditLog(dbState, req.user!, {
            action: 'ADMIN_PAYMENT_REJECTED',
            entityType: 'payment_request',
            entityId: updatedReq.id,
            summary: `Rejected ₹${updatedReq.amount} (${updatedReq.billingCycle}) payment (UTR: ${updatedReq.utrReference}) for ${updatedReq.email}`,
            branchId: DEFAULT_BRANCH_ID,
          });

          return updatedReq;
        });
        res.json({ request: rejected, state: getAdminPortalState() });
      } catch (err) {
        res.status(400).json({ error: (err as Error).message });
      }
    }
  );

  app.post('/api/notifications/read-all', requireAuth, (req: AuthedRequest, res) => {
    const biz = getReqBiz(req);
    for (const n of Object.values(biz.notifications)) {
      n.read = true;
    }
    saveLocalState();
    res.json({ state: sanitizeStateForUser(biz, req.user) });
  });

  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Drona EV Dealership ERP running at http://localhost:${PORT}`);
  });
}

startServer();
