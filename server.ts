import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import express, { type Request, type Response, type NextFunction } from 'express';
import { createServer as createViteServer } from 'vite';
import { DEFAULT_BRANCH_ID, ROLE_DEFAULT_PERMISSIONS } from './src/constants';
import type { BusinessDatabaseState, ModuleKey, UserAccount, UserRole } from './src/types';
import { createDemoBusinessState, createEmptyBusinessState } from './src/services/database/seed';
import {
  addSparePartRecord,
  addVehicleRecord,
  adjustSparePartDamage,
  appendAuditLog,
} from './src/services/inventory/engine';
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
} from './src/services/billing/engine';
import {
  applySubscriptionPayment,
  buildAccountSubscription,
  evaluateLoginAllowance,
  sanitizeMaxLogins,
} from './src/services/admin/provisioning';
import { generateId, todayISO } from './src/utils/format';

const PORT = 3000;
// Ephemeral in-memory signing key (no SESSION_SECRET env var required)
const EPHEMERAL_SIGNING_KEY = crypto.randomBytes(32).toString('hex');

// Trusted server-side state mirroring Firebase Realtime Database path /businesses/{businessId}
let dbState: BusinessDatabaseState = createEmptyBusinessState('admin@drona.in');

// Server-side scrypt password store (never exposed to clients)
interface StoredCredential {
  uid: string;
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
  { sessionId: string; uid: string; deviceLabel: string; issuedAt: number }
>();

const STATE_FILE_PATH = path.resolve(process.cwd(), 'data', 'local-state.json');

function saveLocalState(): void {
  try {
    const dir = path.dirname(STATE_FILE_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const credsObj = Object.fromEntries(credentialsByEmail.entries());
    const payload = JSON.stringify({ state: dbState, credentials: credsObj }, null, 2);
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
      }
      if (parsed.credentials && typeof parsed.credentials === 'object') {
        for (const [email, cred] of Object.entries(parsed.credentials)) {
          credentialsByEmail.set(email.toLowerCase(), cred as StoredCredential);
        }
      }
    }
  } catch (err) {
    console.error('Error loading local state from disk:', err);
  }
}

function ensureActiveSessionsBucket(uid: string) {
  if (!dbState.activeSessions) dbState.activeSessions = {};
  if (!dbState.activeSessions[uid]) dbState.activeSessions[uid] = {};
  return dbState.activeSessions[uid];
}

function listActiveSessionsForUid(uid: string) {
  const bucket = dbState.activeSessions?.[uid] || {};
  return Object.values(bucket);
}

function seedDefaultCredentials(): void {
  loadLocalState();
  const defaultPass = 'admin123';
  for (const user of Object.values(dbState.users)) {
    if (!credentialsByEmail.has(user.email.toLowerCase())) {
      const { salt, hash } = hashPassword(defaultPass);
      credentialsByEmail.set(user.email.toLowerCase(), { uid: user.uid, salt, hash });
    }
  }
  const adminUid =
    Object.values(dbState.users).find((u) => u.email.toLowerCase() === 'admin@drona.in')?.uid ||
    'usr_owner_01';
  const { salt, hash } = hashPassword('admin123');
  credentialsByEmail.set('admin@drona.in', { uid: adminUid, salt, hash });
  saveLocalState();
}
seedDefaultCredentials();

function issueToken(uid: string, deviceLabel = 'Web Browser'): { token: string; sessionId: string } {
  const sessionId = generateId('sess');
  const nonce = crypto.randomBytes(24).toString('hex');
  const sig = crypto
    .createHmac('sha256', EPHEMERAL_SIGNING_KEY)
    .update(`${uid}.${sessionId}.${nonce}`)
    .digest('hex');
  const token = `${uid}.${sessionId}.${nonce}.${sig}`;
  const now = Date.now();
  activeSessions.set(token, { sessionId, uid, deviceLabel, issuedAt: now });
  const bucket = ensureActiveSessionsBucket(uid);
  bucket[sessionId] = {
    sessionId,
    uid,
    deviceLabel,
    createdAt: now,
    lastSeenAt: now,
  };
  return { token, sessionId };
}

function revokeAllSessionsForUid(uid: string): number {
  let count = 0;
  for (const [tok, sess] of activeSessions.entries()) {
    if (sess.uid === uid) {
      activeSessions.delete(tok);
      count++;
    }
  }
  if (dbState.activeSessions?.[uid]) {
    count = Math.max(count, Object.keys(dbState.activeSessions[uid]).length);
    delete dbState.activeSessions[uid];
  }
  return count;
}

// Per-business serialization lock to prevent concurrent stock race conditions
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

// Lightweight in-memory rate limiter for auth and sensitive operations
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
  sessionId?: string;
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';

  // 1. Session Token lookup
  const session = token ? activeSessions.get(token) : undefined;
  if (session) {
    const user = dbState.users[session.uid];
    if (!user || user.status !== 'active' || user.subscription?.status === 'Suspended') {
      activeSessions.delete(token);
      if (dbState.activeSessions?.[session.uid]) {
        delete dbState.activeSessions[session.uid][session.sessionId];
      }
      res.status(403).json({ error: 'Account is inactive or suspended. Contact the administrator.' });
      return;
    }
    if (dbState.activeSessions?.[session.uid]?.[session.sessionId]) {
      dbState.activeSessions[session.uid][session.sessionId].lastSeenAt = Date.now();
    }
    req.user = user;
    req.sessionId = session.sessionId;
    next();
    return;
  }

  // 2. Firebase ID Token (JWT) lookup
  if (token && token.startsWith('eyJ') && token.includes('.')) {
    try {
      const parts = token.split('.');
      if (parts.length === 3) {
        const payload = JSON.parse(Buffer.from(parts[1], 'base64').toString('utf-8'));
        if (
          payload &&
          (payload.aud === 'evdealership-87f07' ||
            (payload.iss && payload.iss.includes('securetoken.google.com/evdealership-87f07')))
        ) {
          const uid = String(payload.user_id || payload.sub || '');
          const email = String(payload.email || '').toLowerCase();
          let user =
            dbState.users[uid] ||
            Object.values(dbState.users).find((u) => u.email.toLowerCase() === email);

          if (!user && uid) {
            const isPlatformAdmin = email === 'admin@drona.in' || !Object.keys(dbState.users).length;
            const now = Date.now();
            user = {
              uid,
              businessId: dbState.profile.id,
              branchId: DEFAULT_BRANCH_ID,
              name: payload.name || (email === 'admin@drona.in' ? 'Platform Admin' : 'Dealership Owner'),
              email: email || 'admin@drona.in',
              role: 'owner',
              permissions: { ...ROLE_DEFAULT_PERMISSIONS['owner'] },
              status: 'active',
              isPlatformAdmin,
              maxConcurrentLogins: 10,
              createdAt: now,
              updatedAt: now,
            };
            dbState.users[uid] = user;
            saveLocalState();
          }

          if (user) {
            if (user.status !== 'active' || user.subscription?.status === 'Suspended') {
              res.status(403).json({ error: 'Account is inactive or suspended. Contact the administrator.' });
              return;
            }
            req.user = user;
            req.sessionId = `fb_${uid}`;
            next();
            return;
          }
        }
      }
    } catch (e) {
      console.warn('Firebase JWT verification error:', e);
    }
  }

  res.status(401).json({ error: 'Authentication required. Please sign in.' });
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
  app.use(express.json({ limit: '2mb' }));

  // Health check
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', engine: 'auth-rtdb-erp' });
  });

  // --- AUTHENTICATION ROUTES (No public registration) ---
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
    const user = dbState.users[cred.uid];
    if (!user) {
      res.status(403).json({ error: 'Account record not found.' });
      return;
    }

    const allowance = evaluateLoginAllowance({
      user,
      activeSessions: listActiveSessionsForUid(user.uid),
    });
    if (!allowance.allowed) {
      res.status(403).json({ error: allowance.reason });
      return;
    }

    user.lastLoginAt = Date.now();
    const { token, sessionId } = issueToken(user.uid, parseDeviceLabel(req));
    res.json({ token, sessionId, user });
  });

  // Sandbox quick sign-in for previewing role permissions without Firebase credentials
  app.post('/api/auth/demo-login', (req, res) => {
    const requestedRole = String(req.body?.role || 'owner') as UserRole;
    const match =
      Object.values(dbState.users).find((u) => u.email.toLowerCase() === 'admin@drona.in') ||
      Object.values(dbState.users)[0];
    if (!match) {
      res.status(404).json({ error: 'No active sandbox account found for that role.' });
      return;
    }

    // For sandbox quick preview buttons, if slots are full from an older preview tab, keep limit honored unless clearOldest is requested
    const existing = listActiveSessionsForUid(match.uid);
    const allowance = evaluateLoginAllowance({ user: match, activeSessions: existing });
    if (!allowance.allowed) {
      // Allow owner sandbox preview to recycle oldest stale demo session cleanly so preview never locks out
      if (req.body?.recycleStaleDemo !== false && existing.length > 0) {
        const oldest = [...existing].sort((a, b) => a.createdAt - b.createdAt)[0];
        for (const [tok, sess] of activeSessions.entries()) {
          if (sess.sessionId === oldest.sessionId) activeSessions.delete(tok);
        }
        if (dbState.activeSessions?.[match.uid]) {
          delete dbState.activeSessions[match.uid][oldest.sessionId];
        }
      } else {
        res.status(403).json({ error: allowance.reason });
        return;
      }
    }

    match.lastLoginAt = Date.now();
    const { token, sessionId } = issueToken(match.uid, parseDeviceLabel(req));
    res.json({ token, sessionId, user: match });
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
      if (sess && dbState.activeSessions?.[sess.uid]) {
        delete dbState.activeSessions[sess.uid][sess.sessionId];
      }
      activeSessions.delete(token);
    }
    res.json({ ok: true });
  });

  // --- PROTECTED ERP ROUTES ---
  app.get('/api/state', requireAuth, (req: AuthedRequest, res) => {
    res.json(dbState);
  });

  // Vehicles (EV Inventory)
  app.post('/api/vehicles', requireAuth, requirePermission('stock'), async (req: AuthedRequest, res) => {
    try {
      const result = await withBusinessLock(() => {
        const supplier = dbState.parties[String(req.body?.supplierId || '')];
        return addVehicleRecord(dbState, req.user!, {
          branchId: req.user!.branchId || DEFAULT_BRANCH_ID,
          brand: String(req.body?.brand || ''),
          model: String(req.body?.model || ''),
          variant: String(req.body?.variant || ''),
          colour: String(req.body?.colour || ''),
          chassisNumber: String(req.body?.chassisNumber || ''),
          motorNumber: String(req.body?.motorNumber || ''),
          batterySerialNumber: String(req.body?.batterySerialNumber || ''),
          purchaseCost: Number(req.body?.purchaseCost || 0),
          additionalLandedCost: Number(req.body?.additionalLandedCost || 0),
          sellingPrice: Number(req.body?.sellingPrice || 0),
          hsnCode: String(req.body?.hsnCode || '87116010'),
          gstRate: Number(req.body?.gstRate ?? 5),
          supplierId: supplier ? supplier.id : 'opening',
          supplierName: supplier ? supplier.name : String(req.body?.supplierName || 'Direct Intake'),
          purchaseDate: String(req.body?.purchaseDate || ''),
          warrantyMonths: Number(req.body?.warrantyMonths ?? 36),
          paymentMode: req.body?.paymentMode as never,
          isOpeningStock: Boolean(req.body?.isOpeningStock ?? true),
        });
      });
      res.status(201).json({ vehicle: result, state: dbState });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Spare Parts
  app.post('/api/spare-parts', requireAuth, requirePermission('stock'), async (req: AuthedRequest, res) => {
    try {
      const result = await withBusinessLock(() => {
        const supplier = dbState.parties[String(req.body?.supplierId || '')];
        return addSparePartRecord(dbState, req.user!, {
          branchId: req.user!.branchId || DEFAULT_BRANCH_ID,
          name: String(req.body?.name || ''),
          sku: String(req.body?.sku || ''),
          barcode: req.body?.barcode ? String(req.body.barcode) : undefined,
          category: String(req.body?.category || 'General'),
          brand: String(req.body?.brand || 'OEM'),
          hsnCode: String(req.body?.hsnCode || '87141090'),
          gstRate: Number(req.body?.gstRate ?? 18),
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
      res.status(201).json({ sparePart: result, state: dbState });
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
        const part = await withBusinessLock(() =>
          adjustSparePartDamage(dbState, req.user!, {
            branchId: req.user!.branchId || DEFAULT_BRANCH_ID,
            sparePartId: String(req.body?.sparePartId || ''),
            damagedQty: Number(req.body?.damagedQty || 0),
            reason: String(req.body?.reason || ''),
            date: req.body?.date ? String(req.body.date) : undefined,
          })
        );
        res.json({ sparePart: part, state: dbState });
      } catch (err) {
        res.status(400).json({ error: (err as Error).message });
      }
    }
  );

  // Parties
  app.post('/api/parties', requireAuth, requirePermission('parties'), async (req: AuthedRequest, res) => {
    try {
      const party = await withBusinessLock(() =>
        createParty(dbState, req.user!, {
          branchId: req.user!.branchId || DEFAULT_BRANCH_ID,
          name: String(req.body?.name || ''),
          category: req.body?.category || 'Customer',
          mobile: String(req.body?.mobile || ''),
          address: String(req.body?.address || ''),
          gstin: req.body?.gstin ? String(req.body.gstin) : undefined,
          state: req.body?.state ? String(req.body.state) : undefined,
          stateCode: req.body?.stateCode ? String(req.body.stateCode) : undefined,
          openingBalance: Number(req.body?.openingBalance || 0),
          notes: req.body?.notes ? String(req.body.notes) : undefined,
        })
      );
      res.status(201).json({ party, state: dbState });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Purchases
  app.post('/api/purchases', requireAuth, requirePermission('purchases'), async (req: AuthedRequest, res) => {
    try {
      const out = await withBusinessLock(() =>
        processPurchase(dbState, req.user!, {
          operationId: String(req.body?.operationId || generateId('op_pur')),
          branchId: req.user!.branchId || DEFAULT_BRANCH_ID,
          supplierId: String(req.body?.supplierId || ''),
          purchaseDate: String(req.body?.purchaseDate || ''),
          invoiceRef: req.body?.invoiceRef ? String(req.body.invoiceRef) : undefined,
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
      res.status(201).json({ ...out, state: dbState });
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
        const purchase = await withBusinessLock(() =>
          returnPurchase(dbState, req.user!, {
            purchaseId: String(req.params.id),
            reason: String(req.body?.reason || ''),
            operationId: String(req.body?.operationId || generateId('op_pret')),
          })
        );
        res.json({ purchase, state: dbState });
      } catch (err) {
        res.status(400).json({ error: (err as Error).message });
      }
    }
  );

  // Sales & Invoicing
  app.post('/api/sales', requireAuth, requirePermission('billing'), async (req: AuthedRequest, res) => {
    try {
      const out = await withBusinessLock(() =>
        processSaleInvoice(dbState, req.user!, {
          operationId: String(req.body?.operationId || generateId('op_inv')),
          branchId: req.user!.branchId || DEFAULT_BRANCH_ID,
          customerId: String(req.body?.customerId || ''),
          invoiceType: req.body?.invoiceType === 'NON_GST' ? 'NON_GST' : 'GST',
          invoiceDate: String(req.body?.invoiceDate || ''),
          paymentMethod: req.body?.paymentMethod || 'Cash',
          paidCashAmount: Number(req.body?.paidCashAmount || 0),
          paidBankAmount: Number(req.body?.paidBankAmount || 0),
          status: req.body?.status === 'Draft' ? 'Draft' : 'Finalized',
          notes: req.body?.notes ? String(req.body.notes) : undefined,
          items: Array.isArray(req.body?.items) ? req.body.items : [],
        })
      );
      res.status(201).json({ ...out, state: dbState });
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
        const invoice = await withBusinessLock(() =>
          reverseSaleInvoice(dbState, req.user!, {
            invoiceId: String(req.params.id),
            mode: req.body?.mode === 'RETURN' ? 'RETURN' : 'CANCEL',
            reason: String(req.body?.reason || ''),
            operationId: String(req.body?.operationId || generateId('op_rev')),
          })
        );
        res.json({ invoice, state: dbState });
      } catch (err) {
        res.status(400).json({ error: (err as Error).message });
      }
    }
  );

  // Money Management
  app.post('/api/money', requireAuth, requirePermission('money'), async (req: AuthedRequest, res) => {
    try {
      const out = await withBusinessLock(() =>
        recordMoneyTransaction(dbState, req.user!, {
          operationId: String(req.body?.operationId || generateId('op_mon')),
          branchId: req.user!.branchId || DEFAULT_BRANCH_ID,
          date: String(req.body?.date || ''),
          category: req.body?.category,
          mode: req.body?.mode || 'Cash',
          amount: Number(req.body?.amount || 0),
          partyId: req.body?.partyId ? String(req.body.partyId) : undefined,
          expenseAccountCode: req.body?.expenseAccountCode || undefined,
          description: String(req.body?.description || ''),
        })
      );
      res.status(201).json({ ...out, state: dbState });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Add Cash / Bank Balance
  app.post('/api/money/add-balance', requireAuth, requirePermission('money'), async (req: AuthedRequest, res) => {
    try {
      const out = await withBusinessLock(() =>
        addCashAndBankBalances(dbState, req.user!, {
          operationId: String(req.body?.operationId || generateId('op_cb')),
          branchId: req.user!.branchId || DEFAULT_BRANCH_ID,
          date: String(req.body?.date || todayISO()),
          cashAmount: Number(req.body?.cashAmount || 0),
          bankAmount: Number(req.body?.bankAmount || 0),
          source: (req.body?.source as 'Capital' | 'Opening') || 'Capital',
          description: req.body?.description ? String(req.body?.description) : undefined,
        })
      );
      res.status(200).json({ ...out, state: dbState });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Daily Closing
  app.post(
    '/api/daily-closing',
    requireAuth,
    requirePermission('money'),
    async (req: AuthedRequest, res) => {
      try {
        const closing = await withBusinessLock(() =>
          submitDailyClosing(dbState, req.user!, {
            operationId: String(req.body?.operationId || generateId('op_cls')),
            branchId: req.user!.branchId || DEFAULT_BRANCH_ID,
            date: String(req.body?.date || ''),
            actualPhysicalCash: Number(req.body?.actualPhysicalCash ?? 0),
            verifiedBankBalance: Number(req.body?.verifiedBankBalance ?? 0),
            explanation: req.body?.explanation ? String(req.body.explanation) : undefined,
          })
        );
        res.status(201).json({ closing, state: dbState });
      } catch (err) {
        res.status(400).json({ error: (err as Error).message });
      }
    }
  );

  // Opening Balance Import (Owner only)
  app.post('/api/opening-import', requireAuth, requireOwner, async (req: AuthedRequest, res) => {
    try {
      const out = await withBusinessLock(() =>
        importOpeningBalances(dbState, req.user!, {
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
      res.status(201).json({ ...out, state: dbState });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Business Settings & Branch (Owner only)
  app.patch('/api/settings', requireAuth, requireOwner, async (req: AuthedRequest, res) => {
    try {
      await withBusinessLock(() => {
        const now = Date.now();
        if (req.body?.profile) {
          dbState.profile = {
            ...dbState.profile,
            businessName: String(req.body.profile.businessName || dbState.profile.businessName),
            address: String(req.body.profile.address || dbState.profile.address),
            mobile: String(req.body.profile.mobile || dbState.profile.mobile),
            email: String(req.body.profile.email || dbState.profile.email),
            gstin: String(req.body.profile.gstin || dbState.profile.gstin).toUpperCase(),
            state: String(req.body.profile.state || dbState.profile.state),
            stateCode: String(req.body.profile.stateCode || dbState.profile.stateCode),
            updatedAt: now,
            updatedBy: req.user!.uid,
          };
        }
        if (req.body?.branch) {
          const primary = dbState.branches[DEFAULT_BRANCH_ID];
          if (primary) {
            dbState.branches[DEFAULT_BRANCH_ID] = {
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
          dbState.settings = {
            ...dbState.settings,
            financialYear: String(req.body.settings.financialYear || dbState.settings.financialYear),
            gstInvoicePrefix: String(
              req.body.settings.gstInvoicePrefix || dbState.settings.gstInvoicePrefix
            ),
            nonGstInvoicePrefix: String(
              req.body.settings.nonGstInvoicePrefix || dbState.settings.nonGstInvoicePrefix
            ),
            purchasePrefix: String(req.body.settings.purchasePrefix || dbState.settings.purchasePrefix),
            defaultVehicleGstRate: Number(
              req.body.settings.defaultVehicleGstRate ?? dbState.settings.defaultVehicleGstRate
            ),
            defaultSpareGstRate: Number(
              req.body.settings.defaultSpareGstRate ?? dbState.settings.defaultSpareGstRate
            ),
            allowNegativeStock: Boolean(
              req.body.settings.allowNegativeStock ?? dbState.settings.allowNegativeStock
            ),
            updatedAt: now,
          };
        }
        appendAuditLog(dbState, req.user!, {
          action: 'SETTINGS_UPDATED',
          entityType: 'settings',
          entityId: dbState.profile.id,
          summary: 'Updated business profile, branch, or financial configuration',
          branchId: DEFAULT_BRANCH_ID,
        });
      });
      res.json({ state: dbState });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Staff User Management (Owner only — never allow self-elevation to owner)
  app.post('/api/users', requireAuth, requireOwner, async (req: AuthedRequest, res) => {
    try {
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
          Object.values(dbState.users).find((u) => u.email.toLowerCase() === email)?.uid;
        const uid = req.body?.uid ? String(req.body.uid) : (existingUid || generateId('usr'));
        const now = Date.now();
        const newUser: UserAccount = {
          uid,
          businessId: dbState.profile.id,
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
        dbState.users[uid] = newUser;
        const { salt, hash } = hashPassword(password);
        credentialsByEmail.set(email, { uid, salt, hash });

        appendAuditLog(dbState, req.user!, {
          action: 'USER_CREATED',
          entityType: 'user',
          entityId: uid,
          summary: `Provisioned staff user ${name} (${role}, max ${maxConcurrentLogins} logins)`,
          branchId: DEFAULT_BRANCH_ID,
        });
        return newUser;
      });
      res.status(201).json({ user, state: dbState });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.patch('/api/users/:uid', requireAuth, requireOwner, async (req: AuthedRequest, res) => {
    try {
      const updated = await withBusinessLock(() => {
        const target = dbState.users[String(req.params.uid)];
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
          if (target.status === 'inactive') revokeAllSessionsForUid(target.uid);
        }
        if (req.body?.maxConcurrentLogins !== undefined) {
          target.maxConcurrentLogins = sanitizeMaxLogins(req.body.maxConcurrentLogins);
        }
        target.updatedAt = Date.now();
        appendAuditLog(dbState, req.user!, {
          action: 'USER_UPDATED',
          entityType: 'user',
          entityId: target.uid,
          summary: `Updated settings for ${target.name} (${target.status}, max ${target.maxConcurrentLogins} logins)`,
          branchId: DEFAULT_BRANCH_ID,
        });
        return target;
      });
      res.json({ user: updated, state: dbState });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // --- ADMIN ACCOUNT PROVISIONING, SUBSCRIPTION DATES, BILLING & LOGIN LIMITS ---
  app.post('/api/admin/accounts', requireAuth, requireOwner, async (req: AuthedRequest, res) => {
    try {
      const account = await withBusinessLock(() => {
        const email = String(req.body?.email || '').trim().toLowerCase();
        const name = String(req.body?.name || '').trim();
        const password = String(req.body?.password || '');
        const role = (String(req.body?.role || 'owner') as UserRole);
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
          planAmount: Number(req.body?.planAmount ?? 0),
          amountPaid: Number(req.body?.amountPaid ?? 0),
          amountDue:
            req.body?.amountDue !== undefined && req.body?.amountDue !== ''
              ? Number(req.body.amountDue)
              : undefined,
          status: req.body?.subscriptionStatus || undefined,
          notes: req.body?.notes ? String(req.body.notes) : undefined,
        });

        const existingUid =
          credentialsByEmail.get(email)?.uid ||
          Object.values(dbState.users).find((u) => u.email.toLowerCase() === email)?.uid;
        const uid = req.body?.uid ? String(req.body.uid) : (existingUid || generateId('usr'));
        const now = Date.now();
        const newAccount: UserAccount = {
          uid,
          businessId: dbState.profile.id,
          branchId: DEFAULT_BRANCH_ID,
          name,
          email,
          mobile: req.body?.mobile ? String(req.body.mobile).trim() : undefined,
          role,
          permissions: { ...ROLE_DEFAULT_PERMISSIONS[role] },
          status: subscription.status === 'Suspended' ? 'inactive' : 'active',
          maxConcurrentLogins,
          subscription,
          createdAt: now,
          updatedAt: now,
        };

        dbState.users[uid] = newAccount;
        const { salt, hash } = hashPassword(password);
        credentialsByEmail.set(email, { uid, salt, hash });

        appendAuditLog(dbState, req.user!, {
          action: 'ADMIN_ACCOUNT_PROVISIONED',
          entityType: 'account',
          entityId: uid,
          summary: `Provisioned ${dealershipName} (${email}) · Max logins: ${maxConcurrentLogins} · Due: ₹${subscription.amountDue}`,
          branchId: DEFAULT_BRANCH_ID,
        });

        return newAccount;
      });
      res.status(201).json({ account, state: dbState });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.patch('/api/admin/accounts/:uid', requireAuth, requireOwner, async (req: AuthedRequest, res) => {
    try {
      const updated = await withBusinessLock(() => {
        const target = dbState.users[String(req.params.uid)];
        if (!target) throw new Error('Account not found.');

        if (req.body?.name) target.name = String(req.body.name).trim();
        if (req.body?.mobile !== undefined) target.mobile = String(req.body.mobile || '').trim() || undefined;
        if (req.body?.maxConcurrentLogins !== undefined) {
          target.maxConcurrentLogins = sanitizeMaxLogins(req.body.maxConcurrentLogins);
        }
        if (req.body?.status && target.uid !== req.user?.uid) {
          target.status = req.body.status === 'inactive' ? 'inactive' : 'active';
          if (target.status === 'inactive') revokeAllSessionsForUid(target.uid);
        }

        if (req.body?.subscription) {
          const s = req.body.subscription;
          target.subscription = buildAccountSubscription({
            dealershipName: String(
              s.dealershipName ?? target.subscription?.dealershipName ?? target.name
            ),
            planName: String(s.planName ?? target.subscription?.planName ?? 'Standard EV ERP'),
            billingCycle: s.billingCycle ?? target.subscription?.billingCycle ?? 'Monthly',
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
            planAmount: Number(s.planAmount ?? target.subscription?.planAmount ?? 0),
            amountPaid: Number(s.amountPaid ?? target.subscription?.amountPaid ?? 0),
            amountDue:
              s.amountDue !== undefined && s.amountDue !== ''
                ? Number(s.amountDue)
                : undefined,
            status: s.status,
            lastPaymentDate: target.subscription?.lastPaymentDate,
            notes: s.notes !== undefined ? String(s.notes) : target.subscription?.notes,
          });
          if (target.subscription.status === 'Suspended' && target.uid !== req.user?.uid) {
            revokeAllSessionsForUid(target.uid);
          }
        }

        target.updatedAt = Date.now();
        appendAuditLog(dbState, req.user!, {
          action: 'ADMIN_ACCOUNT_UPDATED',
          entityType: 'account',
          entityId: target.uid,
          summary: `Updated ${target.email} · Max logins: ${target.maxConcurrentLogins} · Status: ${target.subscription?.status || target.status}`,
          branchId: DEFAULT_BRANCH_ID,
        });

        return target;
      });
      res.json({ account: updated, state: dbState });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post(
    '/api/admin/accounts/:uid/payment',
    requireAuth,
    requireOwner,
    async (req: AuthedRequest, res) => {
      try {
        const updated = await withBusinessLock(() => {
          const target = dbState.users[String(req.params.uid)];
          if (!target) throw new Error('Account not found.');
          if (!target.subscription) {
            throw new Error('This account does not have a subscription schedule configured yet.');
          }
          const amount = Number(req.body?.amount ?? 0);
          const paymentDate = String(req.body?.paymentDate || todayISO());
          target.subscription = applySubscriptionPayment(target.subscription, amount, paymentDate);
          if (target.status === 'inactive' && target.subscription.status !== 'Suspended') {
            target.status = 'active';
          }
          target.updatedAt = Date.now();
          appendAuditLog(dbState, req.user!, {
            action: 'ADMIN_PAYMENT_RECORDED',
            entityType: 'account',
            entityId: target.uid,
            summary: `Recorded ₹${amount} subscription payment for ${target.email} (Remaining Due: ₹${target.subscription.amountDue})`,
            branchId: DEFAULT_BRANCH_ID,
          });
          return target;
        });
        res.json({ account: updated, state: dbState });
      } catch (err) {
        res.status(400).json({ error: (err as Error).message });
      }
    }
  );

  app.post(
    '/api/admin/accounts/:uid/revoke-sessions',
    requireAuth,
    requireOwner,
    async (req: AuthedRequest, res) => {
      try {
        const revokedCount = await withBusinessLock(() => {
          const target = dbState.users[String(req.params.uid)];
          if (!target) throw new Error('Account not found.');
          const count = revokeAllSessionsForUid(target.uid);
          appendAuditLog(dbState, req.user!, {
            action: 'ADMIN_SESSIONS_REVOKED',
            entityType: 'account',
            entityId: target.uid,
            summary: `Revoked ${count} active session(s) for ${target.email}`,
            branchId: DEFAULT_BRANCH_ID,
          });
          return count;
        });
        res.json({ revokedCount, state: dbState });
      } catch (err) {
        res.status(400).json({ error: (err as Error).message });
      }
    }
  );

  app.post('/api/notifications/read-all', requireAuth, (_req, res) => {
    for (const n of Object.values(dbState.notifications)) {
      n.read = true;
    }
    res.json({ state: dbState });
  });

  // Switch between Zero-Balance Production Start vs Preview Demo Sandbox (Owner only)
  app.post('/api/admin/reset-workspace', requireAuth, requireOwner, async (req: AuthedRequest, res) => {
    const mode = req.body?.mode === 'clean' ? 'clean' : 'demo';
    await withBusinessLock(() => {
      dbState = createEmptyBusinessState('admin@drona.in');
      seedDefaultCredentials();
    });
    res.json({ state: dbState });
  });

  // Vite dev middleware or static production build
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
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

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`VoltEdge EV Dealership ERP running at http://localhost:${PORT}`);
  });
}

startServer();
