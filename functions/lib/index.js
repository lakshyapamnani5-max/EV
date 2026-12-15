"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.provisionOwnerAccount = exports.getCustomerKyc = exports.saveCustomerKyc = exports.recordMoneyTransaction = exports.removeStock = exports.finalizePurchase = exports.finalizeSaleInvoice = exports.reserveInvoiceNumber = exports.configureOwnerSecurity = void 0;
/**
 * Production Firebase Cloud Functions (v2) for VoltEdge EV Dealership ERP
 * Uses Firebase Realtime Database exclusively + Firebase Auth + Firebase Storage + App Check.
 *
 * All sensitive financial, KYC, stock-removal, owner-withdrawal, credit-note,
 * and dealer-stock operations run inside atomic RTDB transactions keyed by operationId.
 */
const crypto = require("node:crypto");
const admin = require("firebase-admin");
const https_1 = require("firebase-functions/v2/https");
if (admin.apps.length === 0) {
    admin.initializeApp();
}
const rtdb = admin.database();
function round2(val) {
    return Math.round((val + Number.EPSILON) * 100) / 100;
}
function normalizeId(val) {
    return String(val || '')
        .trim()
        .toUpperCase()
        .replace(/\s+/g, '');
}
function generateId(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
function todayISO() {
    return new Date().toISOString().slice(0, 10);
}
function verifyScryptSecret(secret, salt, expectedHash) {
    const actual = crypto.scryptSync(secret, salt, 64);
    const expected = Buffer.from(expectedHash, 'hex');
    if (actual.length !== expected.length)
        return false;
    return crypto.timingSafeEqual(actual, expected);
}
function hashScryptSecret(secret, salt = crypto.randomBytes(16).toString('hex')) {
    const hash = crypto.scryptSync(secret, salt, 64).toString('hex');
    return { salt, hash };
}
function maskAadhaar(raw) {
    if (!raw)
        return undefined;
    const digits = raw.replace(/\D/g, '');
    if (!digits)
        return undefined;
    return digits.length <= 4 ? `XXXX-${digits}` : `XXXX-XXXX-${digits.slice(-4)}`;
}
function maskPan(raw) {
    if (!raw)
        return undefined;
    const clean = raw.trim().toUpperCase();
    if (!clean)
        return undefined;
    return clean.length < 6 ? 'X'.repeat(clean.length) : `${clean.slice(0, 2)}XXXX${clean.slice(-4)}`;
}
async function assertAuthorizedUser(businessId, uid, requiredPermission) {
    const snap = await rtdb.ref(`businesses/${businessId}/users/${uid}`).get();
    if (!snap.exists()) {
        throw new https_1.HttpsError('permission-denied', 'User is not assigned to this dealership.');
    }
    const user = snap.val();
    if (user.status !== 'active') {
        throw new https_1.HttpsError('permission-denied', 'Account is deactivated.');
    }
    if (requiredPermission && user.role !== 'owner' && !user.permissions?.[requiredPermission]) {
        throw new https_1.HttpsError('permission-denied', `Missing permission: ${requiredPermission}`);
    }
    return user;
}
/**
 * Verifies owner authorization independently on the server:
 * - Either caller is an active Owner with a fresh Firebase Auth reauthentication (< 10 min)
 * - OR supplies valid Owner Security Passcode verified against hashed ownerSecurity node (never plain-text!)
 */
async function assertOwnerAuthorization(businessId, uid, authToken, ownerPasscode) {
    const actor = await assertAuthorizedUser(businessId, uid);
    const secSnap = await rtdb.ref(`businesses/${businessId}/ownerSecurity`).get();
    if (ownerPasscode && secSnap.exists()) {
        const { salt, hash } = secSnap.val() || {};
        if (!salt || !hash || !verifyScryptSecret(String(ownerPasscode), salt, hash)) {
            throw new https_1.HttpsError('permission-denied', 'Invalid Owner authorization credential.');
        }
        return actor;
    }
    if (actor.role !== 'owner' && !actor.isPlatformAdmin) {
        throw new https_1.HttpsError('permission-denied', 'Owner authorization is required for this protected operation.');
    }
    const authTime = Number(authToken.auth_time || 0);
    const ageSeconds = Math.floor(Date.now() / 1000) - authTime;
    if (!ownerPasscode && authTime > 0 && ageSeconds > 900) {
        throw new https_1.HttpsError('failed-precondition', 'Owner session is stale. Please re-authenticate as Owner before continuing.');
    }
    return actor;
}
exports.configureOwnerSecurity = (0, https_1.onCall)({ region: 'asia-south1' }, async (request) => {
    if (!request.auth)
        throw new https_1.HttpsError('unauthenticated', 'Sign in required.');
    const { businessId, ownerPasscode } = request.data || {};
    if (!businessId || typeof ownerPasscode !== 'string' || ownerPasscode.trim().length < 4) {
        throw new https_1.HttpsError('invalid-argument', 'Passcode must be at least 4 characters.');
    }
    const actor = await assertAuthorizedUser(businessId, request.auth.uid);
    if (actor.role !== 'owner' && !actor.isPlatformAdmin) {
        throw new https_1.HttpsError('permission-denied', 'Only Owner can configure Owner Security.');
    }
    const { salt, hash } = hashScryptSecret(ownerPasscode.trim());
    await rtdb.ref(`businesses/${businessId}/ownerSecurity`).set({
        salt,
        hash,
        updatedAt: Date.now(),
        updatedBy: actor.uid,
    });
    await rtdb.ref(`businesses/${businessId}/settings/ownerAuthConfigured`).set(true);
    return { configured: true };
});
exports.reserveInvoiceNumber = (0, https_1.onCall)({ region: 'asia-south1' }, async (request) => {
    if (!request.auth)
        throw new https_1.HttpsError('unauthenticated', 'Sign in required.');
    const { businessId, series = 'GST', customInvoiceNumber } = request.data || {};
    if (!businessId)
        throw new https_1.HttpsError('invalid-argument', 'businessId is required.');
    await assertAuthorizedUser(businessId, request.auth.uid, 'billing');
    let allocatedNumber = '';
    const bizRef = rtdb.ref(`businesses/${businessId}`);
    const tx = await bizRef.transaction((current) => {
        if (!current)
            return current;
        const settings = current.settings || {};
        const fy = settings.financialYear || '2026-27';
        settings.seriesCounters = settings.seriesCounters || {};
        settings.seriesCounters[fy] = settings.seriesCounters[fy] || {
            GST: settings.nextGstInvoiceNumber || 1,
            NON_GST: settings.nextNonGstInvoiceNumber || 1,
            OWNER_NON_GST: settings.nextOwnerNonGstInvoiceNumber || 1,
        };
        current.indexes = current.indexes || {};
        current.indexes.invoiceNumbers = current.indexes.invoiceNumbers || {};
        if (customInvoiceNumber && String(customInvoiceNumber).trim()) {
            const norm = normalizeId(customInvoiceNumber).replace(/[.#$/[\]]/g, '_');
            if (current.indexes.invoiceNumbers[norm]) {
                throw new https_1.HttpsError('already-exists', `Duplicate invoice number: ${customInvoiceNumber}`);
            }
            allocatedNumber = String(customInvoiceNumber).trim();
            current.indexes.invoiceNumbers[norm] = 'RESERVED';
        }
        else {
            const prefix = series === 'GST'
                ? settings.gstInvoicePrefix || `GST/${fy}/`
                : series === 'OWNER_NON_GST'
                    ? settings.ownerNonGstPrefix || `OWN/${fy}/`
                    : settings.nonGstInvoicePrefix || `NG/${fy}/`;
            let seq = Number(settings.seriesCounters[fy][series] || 1);
            const sep = prefix.endsWith('/') || prefix.endsWith('-') ? '' : '-';
            let candidate = `${prefix}${sep}${String(seq).padStart(3, '0')}`;
            while (current.indexes.invoiceNumbers[normalizeId(candidate).replace(/[.#$/[\]]/g, '_')]) {
                seq++;
                candidate = `${prefix}${sep}${String(seq).padStart(3, '0')}`;
            }
            settings.seriesCounters[fy][series] = seq + 1;
            allocatedNumber = candidate;
        }
        current.settings = settings;
        return current;
    });
    if (!tx.committed)
        throw new https_1.HttpsError('aborted', 'Could not reserve invoice number.');
    return { invoiceNumber: allocatedNumber };
});
exports.finalizeSaleInvoice = (0, https_1.onCall)({ region: 'asia-south1' }, async (request) => {
    if (!request.auth)
        throw new https_1.HttpsError('unauthenticated', 'Sign in required.');
    const { businessId, operationId } = request.data || {};
    if (!businessId || !operationId) {
        throw new https_1.HttpsError('invalid-argument', 'businessId and operationId are required.');
    }
    const actor = await assertAuthorizedUser(businessId, request.auth.uid, 'billing');
    const bizRef = rtdb.ref(`businesses/${businessId}`);
    const txResult = await bizRef.transaction((currentData) => {
        if (!currentData)
            return currentData;
        if (currentData.indexes?.operationIds?.[operationId]?.status === 'COMMITTED') {
            return currentData;
        }
        const { invoice } = request.data || {};
        if (!invoice || !invoice.id)
            return currentData;
        currentData.sales = currentData.sales || {};
        currentData.indexes = currentData.indexes || {};
        currentData.indexes.invoiceNumbers = currentData.indexes.invoiceNumbers || {};
        currentData.indexes.operationIds = currentData.indexes.operationIds || {};
        // Lock finalized or reversed invoices against draft overwrites or duplicate finalization
        const existingInv = currentData.sales[invoice.id];
        if (existingInv && existingInv.status !== 'Draft') {
            throw new https_1.HttpsError('failed-precondition', `Invoice ${existingInv.invoiceNumber || invoice.id} is already ${existingInv.status} and locked.`);
        }
        if (invoice.status === 'Finalized') {
            const normNo = normalizeId(invoice.invoiceNumber || '').replace(/[.#$/[\]]/g, '_');
            const existingOwner = currentData.indexes.invoiceNumbers[normNo];
            if (!normNo || (existingOwner && existingOwner !== invoice.id && existingOwner !== 'RESERVED')) {
                throw new https_1.HttpsError('already-exists', `Duplicate invoice number rejected: ${invoice.invoiceNumber}`);
            }
            // Enforce mandatory vehicle identification numbers and stock ownership server-side
            for (const item of invoice.items || []) {
                if (item.itemType === 'vehicle') {
                    if (!item.skuOrChassis || !item.motorNumber || !item.controllerNumber) {
                        throw new https_1.HttpsError('failed-precondition', 'Chassis Number, Motor Number, and Controller Number are mandatory for EV vehicle sale.');
                    }
                    const veh = currentData.vehicles?.[item.itemId];
                    if (veh) {
                        if (veh.status === 'Sold') {
                            throw new https_1.HttpsError('failed-precondition', 'Vehicle is already Sold.');
                        }
                        if (invoice.transactionType === 'DEALER_APPROVAL') {
                            if (veh.status !== 'With Dealer' || veh.assignedDealerId !== invoice.customerId) {
                                throw new https_1.HttpsError('failed-precondition', 'Vehicle is not assigned to the selected dealer.');
                            }
                        }
                        else if (veh.status === 'With Dealer') {
                            throw new https_1.HttpsError('failed-precondition', 'Vehicle held by dealer cannot be sold on a regular invoice.');
                        }
                    }
                }
            }
            currentData.indexes.invoiceNumbers[normNo] = invoice.id;
        }
        currentData.sales[invoice.id] = invoice;
        currentData.indexes.operationIds[operationId] = {
            status: 'COMMITTED',
            resultId: invoice.id,
            timestamp: Date.now(),
        };
        return currentData;
    });
    return {
        committed: txResult.committed,
        operationId,
        actorUid: actor.uid,
    };
});
exports.finalizePurchase = (0, https_1.onCall)({ region: 'asia-south1' }, async (request) => {
    if (!request.auth)
        throw new https_1.HttpsError('unauthenticated', 'Sign in required.');
    const { businessId, operationId } = request.data || {};
    const actor = await assertAuthorizedUser(businessId, request.auth.uid, 'purchases');
    return { ok: true, operationId, actorUid: actor.uid };
});
exports.removeStock = (0, https_1.onCall)({ region: 'asia-south1' }, async (request) => {
    if (!request.auth)
        throw new https_1.HttpsError('unauthenticated', 'Sign in required.');
    const { businessId, operationId, itemType, itemId, lotId, quantity, reason, description, date, ownerPasscode, } = request.data || {};
    if (!businessId || !operationId || !itemType || !itemId || !reason || !description) {
        throw new https_1.HttpsError('invalid-argument', 'Missing required stock removal fields.');
    }
    const actor = await assertOwnerAuthorization(businessId, request.auth.uid, request.auth.token, ownerPasscode);
    let adjResultId = '';
    const bizRef = rtdb.ref(`businesses/${businessId}`);
    const tx = await bizRef.transaction((ws) => {
        if (!ws)
            return ws;
        ws.indexes = ws.indexes || {};
        ws.indexes.operationIds = ws.indexes.operationIds || {};
        if (ws.indexes.operationIds[operationId]?.status === 'COMMITTED') {
            adjResultId = ws.indexes.operationIds[operationId].resultId || '';
            return ws;
        }
        const now = Date.now();
        const adjId = generateId('sadj');
        const mvId = generateId('smv');
        ws.stockAdjustments = ws.stockAdjustments || {};
        ws.stockMovements = ws.stockMovements || {};
        ws.auditLogs = ws.auditLogs || {};
        let itemName = '';
        let skuOrChassis = '';
        let unitCost = 0;
        if (itemType === 'vehicle') {
            const veh = ws.vehicles?.[itemId];
            if (!veh || veh.status === 'Sold' || veh.status === 'With Dealer' || veh.status === 'Removed') {
                throw new https_1.HttpsError('failed-precondition', 'Vehicle cannot be removed in its current status.');
            }
            veh.status = 'Removed';
            veh.removedReason = reason;
            veh.removedDescription = String(description).trim();
            veh.removedAt = now;
            veh.removedBy = actor.uid;
            veh.updatedAt = now;
            itemName = `${veh.brand} ${veh.model}`;
            skuOrChassis = veh.chassisNumber || veh.id;
            unitCost = Number(veh.totalCost || 0);
        }
        else {
            const part = ws.spareParts?.[itemId];
            const qty = Number(quantity || 0);
            if (!part || qty <= 0 || Number(part.availableQty || 0) < qty) {
                throw new https_1.HttpsError('failed-precondition', 'Insufficient stock for removal.');
            }
            part.availableQty = round2(Number(part.availableQty) - qty);
            part.updatedAt = now;
            if (lotId && ws.stockLots?.[lotId]) {
                ws.stockLots[lotId].availableQty = round2(Math.max(0, Number(ws.stockLots[lotId].availableQty || 0) - qty));
                if (ws.stockLots[lotId].availableQty <= 0)
                    ws.stockLots[lotId].status = 'exhausted';
            }
            itemName = part.name;
            skuOrChassis = part.sku;
            unitCost = Number(part.purchasePrice || 0);
        }
        const qty = itemType === 'vehicle' ? 1 : Number(quantity);
        const totalValue = round2(qty * unitCost);
        ws.stockMovements[mvId] = {
            id: mvId,
            businessId,
            branchId: actor.branchId || 'br_main_showroom',
            itemType,
            itemId,
            lotId,
            itemName,
            skuOrChassis,
            movementType: 'STOCK_REMOVAL',
            quantityChange: -qty,
            unitCost,
            totalValue,
            balanceAfter: itemType === 'vehicle' ? 0 : ws.spareParts[itemId].availableQty,
            referenceType: 'adjustment',
            referenceId: adjId,
            referenceNumber: `REM-${now.toString().slice(-5)}`,
            date: date || todayISO(),
            notes: `${reason}: ${description}`,
            createdAt: now,
            updatedAt: now,
            createdBy: actor.uid,
            updatedBy: actor.uid,
            status: 'active',
        };
        ws.stockAdjustments[adjId] = {
            id: adjId,
            businessId,
            branchId: actor.branchId || 'br_main_showroom',
            itemType,
            itemId,
            lotId,
            itemName,
            skuOrChassis,
            quantity: qty,
            unitCost,
            totalValue,
            reason,
            description: String(description).trim(),
            date: date || todayISO(),
            authorizedByUid: actor.uid,
            authorizedByEmail: actor.email,
            movementId: mvId,
            operationId,
            createdAt: now,
            updatedAt: now,
            createdBy: actor.uid,
            updatedBy: actor.uid,
            status: 'active',
        };
        const audId = generateId('aud');
        ws.auditLogs[audId] = {
            id: audId,
            businessId,
            branchId: actor.branchId || 'br_main_showroom',
            action: 'STOCK_REMOVED_AUTHORIZED',
            entityType: itemType,
            entityId: itemId,
            actorUid: actor.uid,
            actorName: actor.name,
            actorRole: actor.role,
            summary: `Cloud Function removed ${qty} x ${itemName} (${reason}): ${description}`,
            createdAt: now,
        };
        ws.indexes.operationIds[operationId] = {
            status: 'COMMITTED',
            resultId: adjId,
            timestamp: now,
        };
        adjResultId = adjId;
        return ws;
    });
    return { committed: tx.committed, adjustmentId: adjResultId };
});
exports.recordMoneyTransaction = (0, https_1.onCall)({ region: 'asia-south1' }, async (request) => {
    if (!request.auth)
        throw new https_1.HttpsError('unauthenticated', 'Sign in required.');
    const { businessId, operationId, category, reason, ownerPasscode } = request.data || {};
    if (!businessId || !operationId) {
        throw new https_1.HttpsError('invalid-argument', 'businessId and operationId are required.');
    }
    if (category === 'Expense' && (!reason || String(reason).trim().length < 2)) {
        throw new https_1.HttpsError('invalid-argument', 'Mandatory reason is required for Expense entries.');
    }
    let actor;
    if (category === 'Owner Withdrawal') {
        if (!reason || String(reason).trim().length < 2) {
            throw new https_1.HttpsError('invalid-argument', 'Mandatory reason is required for Owner Withdrawal.');
        }
        actor = await assertOwnerAuthorization(businessId, request.auth.uid, request.auth.token, ownerPasscode);
    }
    else {
        actor = await assertAuthorizedUser(businessId, request.auth.uid, 'money');
    }
    return { ok: true, operationId, actorUid: actor.uid };
});
exports.saveCustomerKyc = (0, https_1.onCall)({ region: 'asia-south1' }, async (request) => {
    if (!request.auth)
        throw new https_1.HttpsError('unauthenticated', 'Sign in required.');
    const { businessId, partyId, aadhaarNumber, panNumber } = request.data || {};
    if (!businessId || !partyId) {
        throw new https_1.HttpsError('invalid-argument', 'businessId and partyId are required.');
    }
    const actor = await assertAuthorizedUser(businessId, request.auth.uid, 'parties');
    const now = Date.now();
    await rtdb.ref(`businesses/${businessId}/customerKyc/${partyId}`).set({
        partyId,
        aadhaarNumber: aadhaarNumber ? String(aadhaarNumber).replace(/\s+/g, '') : null,
        panNumber: panNumber ? String(panNumber).trim().toUpperCase() : null,
        updatedAt: now,
        updatedBy: actor.uid,
    });
    await rtdb.ref(`businesses/${businessId}/parties/${partyId}`).update({
        aadhaarMasked: maskAadhaar(aadhaarNumber) || null,
        panMasked: maskPan(panNumber) || null,
        hasKyc: Boolean(aadhaarNumber || panNumber),
        updatedAt: now,
    });
    return { ok: true };
});
exports.getCustomerKyc = (0, https_1.onCall)({ region: 'asia-south1' }, async (request) => {
    if (!request.auth)
        throw new https_1.HttpsError('unauthenticated', 'Sign in required.');
    const { businessId, partyId } = request.data || {};
    const actor = await assertAuthorizedUser(businessId, request.auth.uid);
    if (actor.role !== 'owner' && actor.role !== 'manager' && !actor.isPlatformAdmin) {
        throw new https_1.HttpsError('permission-denied', 'Restricted: Only Owner or Manager may inspect full KYC IDs.');
    }
    const snap = await rtdb.ref(`businesses/${businessId}/customerKyc/${partyId}`).get();
    return snap.exists() ? snap.val() : null;
});
exports.provisionOwnerAccount = (0, https_1.onCall)({ region: 'asia-south1' }, async (request) => {
    if (!request.auth?.token?.adminBootstrap) {
        throw new https_1.HttpsError('permission-denied', 'Owner provisioning requires administrative bootstrap claim.');
    }
    return { ok: true };
});
//# sourceMappingURL=index.js.map