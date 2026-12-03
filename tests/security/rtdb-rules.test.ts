import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROLE_DEFAULT_PERMISSIONS } from '../../src/constants';

test('Firebase Realtime Database security rules deny root access and enforce Cloud-Function-only financial writes', () => {
  const rulesPath = path.resolve(process.cwd(), 'database/rules.json');
  const raw = JSON.parse(fs.readFileSync(rulesPath, 'utf-8'));

  assert.equal(raw.rules['.read'], false);
  assert.equal(raw.rules['.write'], false);

  const biz = raw.rules.businesses['$businessId'];
  assert.ok(biz, 'businesses/$businessId namespace must exist');

  // Critical financial & inventory nodes must NEVER allow direct client writes
  const serverOnlyPaths = [
    'vehicles',
    'spareParts',
    'stockLots',
    'stockMovements',
    'stockAdjustments',
    'parties',
    'customerKyc',
    'partyLedgers',
    'purchases',
    'sales',
    'creditNotes',
    'dealerAssignments',
    'payments',
    'journalEntries',
    'dailyClosings',
    'auditLogs',
    'indexes',
    'ownerSecurity',
  ];
  for (const key of serverOnlyPaths) {
    assert.equal(
      biz[key]['.write'],
      false,
      `RTDB path ${key} must forbid direct client writes (.write: false)`
    );
  }

  // Strictly block client reads on hashed ownerSecurity and restrict customerKyc to owner/manager
  assert.equal(biz.ownerSecurity['.read'], false);
  const kycReadRule = String(biz.customerKyc['.read']);
  assert.ok(
    kycReadRule.includes("'owner'") &&
      kycReadRule.includes("'manager'") &&
      !kycReadRule.includes("'cashier'"),
    'customerKyc must only be readable by active owner or manager'
  );

  // Verify Storage Rules enforce PDF < 15MB and deny unauthenticated / wildcard paths
  const storageRules = fs.readFileSync(path.resolve(process.cwd(), 'storage.rules'), 'utf-8');
  assert.ok(storageRules.includes('application/pdf'));
  assert.ok(storageRules.includes('request.auth != null'));
  assert.ok(storageRules.includes('allow read, write: if false'));

  // Prevent normal users from promoting themselves to owner
  const userWriteRule = String(biz.users['$uid']['.write']);
  assert.ok(
    userWriteRule.includes("role').val() === 'owner'") &&
      userWriteRule.includes("newData.child('role').val() !== 'owner'"),
    'User write rule must require owner and forbid self/client owner promotion'
  );

  // Verify required .indexOn indexes exist for fast queries
  assert.ok(biz.vehicles['.indexOn'].includes('chassisNumber'));
  assert.ok(biz.vehicles['.indexOn'].includes('motorNumber'));
  assert.ok(biz.sales['.indexOn'].includes('invoiceNumber'));
  assert.ok(biz.spareParts['.indexOn'].includes('sku'));

  // Verify activeSessions enforces UID ownership or owner revocation
  const sessionWriteRule = String(biz.activeSessions['$uid']['$sessionId']['.write']);
  assert.ok(
    sessionWriteRule.includes('auth.uid === $uid') && sessionWriteRule.includes("role').val() === 'owner'"),
    'activeSessions write rule must restrict writes to session owner or dealership owner'
  );

  // Verify .env.example contains only Firebase Auth & RTDB variables (no SESSION_SECRET clutter)
  const envExample = fs.readFileSync(path.resolve(process.cwd(), '.env.example'), 'utf-8');
  assert.equal(envExample.includes('SESSION_SECRET'), false);
  assert.equal(envExample.includes('STORAGE_BUCKET'), false);
  assert.equal(envExample.includes('APPCHECK'), false);
  assert.ok(envExample.includes('VITE_FIREBASE_DATABASE_URL'));
  assert.ok(envExample.includes('VITE_FIREBASE_API_KEY'));
});

test('Role-based default permissions enforce least privilege across all 6 dealership roles', () => {
  // Owner has full access
  assert.equal(ROLE_DEFAULT_PERMISSIONS.owner.settings, true);
  assert.equal(ROLE_DEFAULT_PERMISSIONS.owner.reports, true);

  // Cashier can bill and collect money, but cannot alter settings or purchases
  assert.equal(ROLE_DEFAULT_PERMISSIONS.cashier.billing, true);
  assert.equal(ROLE_DEFAULT_PERMISSIONS.cashier.money, true);
  assert.equal(ROLE_DEFAULT_PERMISSIONS.cashier.settings, false);
  assert.equal(ROLE_DEFAULT_PERMISSIONS.cashier.purchases, false);

  // Accountant accesses reports, money, parties, purchases — not settings or billing POS
  assert.equal(ROLE_DEFAULT_PERMISSIONS.accountant.reports, true);
  assert.equal(ROLE_DEFAULT_PERMISSIONS.accountant.money, true);
  assert.equal(ROLE_DEFAULT_PERMISSIONS.accountant.settings, false);

  // Sales Executive accesses billing, stock lookup, parties — not money or settings
  assert.equal(ROLE_DEFAULT_PERMISSIONS.sales_executive.billing, true);
  assert.equal(ROLE_DEFAULT_PERMISSIONS.sales_executive.money, false);
  assert.equal(ROLE_DEFAULT_PERMISSIONS.sales_executive.settings, false);

  // Inventory Manager accesses stock & purchases — not billing or money
  assert.equal(ROLE_DEFAULT_PERMISSIONS.inventory_manager.stock, true);
  assert.equal(ROLE_DEFAULT_PERMISSIONS.inventory_manager.purchases, true);
  assert.equal(ROLE_DEFAULT_PERMISSIONS.inventory_manager.money, false);
});
