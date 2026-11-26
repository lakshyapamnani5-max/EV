import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_BRANCH_ID } from '../../src/constants';
import { createEmptyBusinessState } from '../../src/services/database/seed';
import {
  addSparePartRecord,
  addVehicleRecord,
  adjustSparePartDamage,
  calculateWeightedAverageCost,
} from '../../src/services/inventory/engine';
import {
  createParty,
  importOpeningBalances,
  processPurchase,
  processSaleInvoice,
  recordMoneyTransaction,
  reverseSaleInvoice,
  runAtomicOperation,
  submitDailyClosing,
} from '../../src/services/billing/engine';
import {
  computeBalanceSheet,
  computeProfitAndLoss,
  computeTrialBalance,
  getCashAndBankBalances,
} from '../../src/services/accounting/engine';
import { formatDateIN, formatINR } from '../../src/utils/format';

function setupCleanBusiness() {
  const state = createEmptyBusinessState();
  const owner = state.users['usr_owner_01'];
  importOpeningBalances(state, owner, {
    operationId: 'test_open_01',
    branchId: DEFAULT_BRANCH_ID,
    date: '2026-11-25',
    openingCash: 50000,
    openingBank: 200000,
  });
  const supplier = createParty(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    name: 'Test EV OEM',
    category: 'Supplier',
    mobile: '9800000001',
    address: 'Pune MIDC',
    openingBalance: 0,
  });
  const customer = createParty(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    name: 'Test Buyer',
    category: 'Customer',
    mobile: '9800000002',
    address: 'Pune Baner',
    state: 'Maharashtra',
    stateCode: '27',
    openingBalance: 0,
  });
  return { state, owner, supplier, customer };
}

test('Indian currency and date formatting match ₹1,25,000.00 and DD/MM/YYYY', () => {
  assert.equal(formatINR(125000), '₹1,25,000.00');
  assert.equal(formatDateIN('2026-11-25'), '25/11/2026');
});

test('Prevents duplicate chassis number and duplicate motor number for EV bikes', () => {
  const { state, owner, supplier } = setupCleanBusiness();
  addVehicleRecord(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    brand: 'Ather',
    model: '450X',
    variant: 'Pro',
    colour: 'Grey',
    chassisNumber: 'MD9CHASSIS001',
    motorNumber: 'MTR001',
    batterySerialNumber: 'BAT001',
    purchaseCost: 110000,
    additionalLandedCost: 2000,
    sellingPrice: 135000,
    hsnCode: '87116010',
    gstRate: 5,
    supplierId: supplier.id,
    supplierName: supplier.name,
    purchaseDate: '2026-11-25',
    warrantyMonths: 36,
    isOpeningStock: true,
  });

  assert.throws(
    () =>
      addVehicleRecord(state, owner, {
        branchId: DEFAULT_BRANCH_ID,
        brand: 'Ather',
        model: '450X',
        variant: 'Pro',
        colour: 'White',
        chassisNumber: 'md9chassis001', // duplicate normalized
        motorNumber: 'MTR999',
        batterySerialNumber: 'BAT999',
        purchaseCost: 110000,
        additionalLandedCost: 0,
        sellingPrice: 135000,
        hsnCode: '87116010',
        gstRate: 5,
        supplierId: supplier.id,
        supplierName: supplier.name,
        purchaseDate: '2026-11-25',
        warrantyMonths: 36,
        isOpeningStock: true,
      }),
    /Duplicate chassis number/
  );

  assert.throws(
    () =>
      addVehicleRecord(state, owner, {
        branchId: DEFAULT_BRANCH_ID,
        brand: 'Ather',
        model: '450X',
        variant: 'Pro',
        colour: 'White',
        chassisNumber: 'MD9CHASSIS002',
        motorNumber: 'mtr001', // duplicate motor
        batterySerialNumber: 'BAT999',
        purchaseCost: 110000,
        additionalLandedCost: 0,
        sellingPrice: 135000,
        hsnCode: '87116010',
        gstRate: 5,
        supplierId: supplier.id,
        supplierName: supplier.name,
        purchaseDate: '2026-11-25',
        warrantyMonths: 36,
        isOpeningStock: true,
      }),
    /Duplicate motor number/
  );
});

test('Purchase increases stock with weighted-average costing and updates supplier payable', () => {
  const { state, owner, supplier } = setupCleanBusiness();
  const part = addSparePartRecord(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    name: 'Brake Pad',
    sku: 'BRK-01',
    category: 'Brakes',
    brand: 'Bosch',
    hsnCode: '87141090',
    gstRate: 18,
    unit: 'Set',
    purchasePrice: 400,
    sellingPrice: 650,
    availableQty: 10,
    minStock: 5,
    isOpeningStock: true,
  });

  // Verify pure weighted-average helper: (10*400 + 10*500)/20 = 450
  assert.equal(calculateWeightedAverageCost(10, 400, 10, 500), 450);

  const { purchase } = processPurchase(state, owner, {
    operationId: 'op_pur_01',
    branchId: DEFAULT_BRANCH_ID,
    supplierId: supplier.id,
    purchaseDate: '2026-11-25',
    transportCharges: 200,
    otherCharges: 0,
    paymentMethod: 'Partial',
    paidCashAmount: 1000,
    paidBankAmount: 0,
    status: 'Finalized',
    items: [
      {
        itemType: 'spare_part',
        sparePartId: part.id,
        quantity: 10,
        unitCost: 500,
        gstRate: 18,
      },
    ],
  });

  assert.equal(state.spareParts[part.id].availableQty, 20);
  assert.equal(state.spareParts[part.id].purchasePrice, 450);
  // 5000 + 900 GST + 200 transport = 6100; paid 1000 cash => payable 5100
  assert.equal(purchase.grandTotal, 6100);
  assert.equal(state.parties[supplier.id].currentBalance, -5100);

  const tb = computeTrialBalance(state.journalEntries);
  assert.equal(tb.isBalanced, true);
  const bs = computeBalanceSheet(state.journalEntries);
  assert.equal(bs.isBalanced, true);
});

test('Invoice deducts stock, rejects insufficient stock, handles duplicate operationId, and reverses cleanly on cancellation', () => {
  const { state, owner, supplier, customer } = setupCleanBusiness();
  const bike = addVehicleRecord(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    brand: 'TVS',
    model: 'iQube',
    variant: 'S',
    colour: 'Blue',
    chassisNumber: 'MD6TVS001',
    motorNumber: 'MTRTVS001',
    batterySerialNumber: 'BATTVS001',
    purchaseCost: 100000,
    additionalLandedCost: 0,
    sellingPrice: 120000,
    hsnCode: '87116010',
    gstRate: 5,
    supplierId: supplier.id,
    supplierName: supplier.name,
    purchaseDate: '2026-11-25',
    warrantyMonths: 36,
    isOpeningStock: true,
  });

  const part = addSparePartRecord(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    name: 'EV Charger',
    sku: 'CHG-01',
    category: 'Chargers',
    brand: 'OEM',
    hsnCode: '85044090',
    gstRate: 18,
    unit: 'Piece',
    purchasePrice: 4000,
    sellingPrice: 5000,
    availableQty: 2,
    minStock: 1,
    isOpeningStock: true,
  });

  // 1. Insufficient stock rejected without mutating state
  assert.throws(
    () =>
      processSaleInvoice(state, owner, {
        operationId: 'op_inv_fail_stock',
        branchId: DEFAULT_BRANCH_ID,
        customerId: customer.id,
        invoiceType: 'GST',
        invoiceDate: '2026-11-25',
        paymentMethod: 'Cash',
        paidCashAmount: 0,
        paidBankAmount: 0,
        status: 'Finalized',
        items: [{ itemType: 'spare_part', itemId: part.id, quantity: 5 }],
      }),
    /Insufficient stock/
  );
  assert.equal(state.spareParts[part.id].availableQty, 2);

  // 2. Finalize invoice with bike + 1 charger
  const firstRun = processSaleInvoice(state, owner, {
    operationId: 'op_inv_idempotent_01',
    branchId: DEFAULT_BRANCH_ID,
    customerId: customer.id,
    invoiceType: 'GST',
    invoiceDate: '2026-11-25',
    paymentMethod: 'Partial',
    paidCashAmount: 20000,
    paidBankAmount: 50000,
    status: 'Finalized',
    items: [
      { itemType: 'vehicle', itemId: bike.id, quantity: 1 },
      { itemType: 'spare_part', itemId: part.id, quantity: 1 },
    ],
  });

  assert.equal(firstRun.deduplicated, false);
  assert.equal(state.vehicles[bike.id].status, 'Sold');
  assert.equal(state.spareParts[part.id].availableQty, 1);
  // Bike: 120000 + 6000 GST = 126000; Charger: 5000 + 900 GST = 5900 => Total 131900; Paid 70000 => Due 61900
  assert.equal(firstRun.invoice.grandTotal, 131900);
  assert.equal(state.parties[customer.id].currentBalance, 61900);

  // 3. Duplicate submission with same operationId must deduplicate (no double stock deduction)
  const replay = processSaleInvoice(state, owner, {
    operationId: 'op_inv_idempotent_01',
    branchId: DEFAULT_BRANCH_ID,
    customerId: customer.id,
    invoiceType: 'GST',
    invoiceDate: '2026-11-25',
    paymentMethod: 'Partial',
    paidCashAmount: 20000,
    paidBankAmount: 50000,
    status: 'Finalized',
    items: [
      { itemType: 'vehicle', itemId: bike.id, quantity: 1 },
      { itemType: 'spare_part', itemId: part.id, quantity: 1 },
    ],
  });
  assert.equal(replay.deduplicated, true);
  assert.equal(state.spareParts[part.id].availableQty, 1);

  // 4. Concurrent / second invoice trying to sell the SAME already-sold bike must be rejected
  assert.throws(
    () =>
      processSaleInvoice(state, owner, {
        operationId: 'op_inv_concurrent_02',
        branchId: DEFAULT_BRANCH_ID,
        customerId: customer.id,
        invoiceType: 'GST',
        invoiceDate: '2026-11-25',
        paymentMethod: 'Cash',
        paidCashAmount: 0,
        paidBankAmount: 0,
        status: 'Finalized',
        items: [{ itemType: 'vehicle', itemId: bike.id, quantity: 1 }],
      }),
    /not available/
  );

  // 5. Cancel invoice via reversal (never deletes, restores stock, customer balance, and keeps balanced books)
  reverseSaleInvoice(state, owner, {
    invoiceId: firstRun.invoice.id,
    mode: 'CANCEL',
    reason: 'Customer switched variant',
    operationId: 'op_rev_01',
  });
  assert.equal(state.sales[firstRun.invoice.id].status, 'Cancelled');
  assert.equal(state.vehicles[bike.id].status, 'Available');
  assert.equal(state.spareParts[part.id].availableQty, 2);
  assert.equal(state.parties[customer.id].currentBalance, 0);
  assert.equal(computeTrialBalance(state.journalEntries).isBalanced, true);
  assert.equal(computeBalanceSheet(state.journalEntries).isBalanced, true);
});

test('Customer/supplier payments, money lent & borrowed, transfers, damage adjustment, and daily closing reconciliation keep books balanced', () => {
  const { state, owner, supplier, customer } = setupCleanBusiness();

  // Record Customer Payment & Supplier Payment & Money Lent & Money Borrowed & Cash to Bank
  recordMoneyTransaction(state, owner, {
    operationId: 'op_m1',
    branchId: DEFAULT_BRANCH_ID,
    date: '2026-11-25',
    category: 'Money Lent',
    mode: 'Cash',
    amount: 5000,
    partyId: customer.id,
    description: 'Short term loan',
  });

  recordMoneyTransaction(state, owner, {
    operationId: 'op_m2',
    branchId: DEFAULT_BRANCH_ID,
    date: '2026-11-25',
    category: 'Money Borrowed',
    mode: 'Bank',
    amount: 25000,
    partyId: supplier.id,
    description: 'Working capital loan',
  });

  recordMoneyTransaction(state, owner, {
    operationId: 'op_m3',
    branchId: DEFAULT_BRANCH_ID,
    date: '2026-11-25',
    category: 'Cash to Bank',
    mode: 'Cash',
    amount: 10000,
    description: 'Deposit cash to bank',
  });

  const bal = getCashAndBankBalances(state);
  // Opening Cash 50000 - 5000 lent - 10000 to bank = 35000
  assert.equal(bal.cashInHand, 35000);
  // Opening Bank 200000 + 25000 borrowed + 10000 from cash = 235000
  assert.equal(bal.bankBalance, 235000);
  assert.equal(bal.loansReceivable, 5000);
  assert.equal(bal.loansPayable, 25000);

  // Daily closing with cash shortage requires explanation
  assert.throws(
    () =>
      submitDailyClosing(state, owner, {
        operationId: 'op_cls_fail',
        branchId: DEFAULT_BRANCH_ID,
        date: '2026-11-25',
        actualPhysicalCash: 34800,
        verifiedBankBalance: 235000,
      }),
    /explanation is required/
  );

  // Daily closing with explanation posts balanced reconciliation journal
  const closing = submitDailyClosing(state, owner, {
    operationId: 'op_cls_ok',
    branchId: DEFAULT_BRANCH_ID,
    date: '2026-11-25',
    actualPhysicalCash: 34800,
    verifiedBankBalance: 235000,
    explanation: 'Minor counter change shortage verified by owner',
  });
  assert.equal(closing.cashDifference, -200);
  assert.equal(getCashAndBankBalances(state).cashInHand, 34800);
  assert.equal(computeTrialBalance(state.journalEntries).isBalanced, true);
  assert.equal(computeBalanceSheet(state.journalEntries).isBalanced, true);

  // Stock damage adjustment also keeps books balanced
  const part = addSparePartRecord(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    name: 'Mirror Set',
    sku: 'MIR-01',
    category: 'Body',
    brand: 'OEM',
    hsnCode: '87141090',
    gstRate: 18,
    unit: 'Pair',
    purchasePrice: 300,
    sellingPrice: 500,
    availableQty: 5,
    minStock: 2,
    isOpeningStock: true,
  });
  adjustSparePartDamage(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    sparePartId: part.id,
    damagedQty: 1,
    reason: 'Cracked mirror glass',
  });
  assert.equal(state.spareParts[part.id].availableQty, 4);
  assert.equal(computeProfitAndLoss(state.journalEntries).totalExpenses, 500); // 200 cash short + 300 shrinkage
  assert.equal(computeBalanceSheet(state.journalEntries).isBalanced, true);
});

test('Failed mid-transaction operation rolls back state cleanly with zero partial corruption', () => {
  const { state } = setupCleanBusiness();
  const cashBefore = getCashAndBankBalances(state).cashInHand;

  assert.throws(() => {
    runAtomicOperation(state, 'op_fail_midway', (ws) => {
      ws.settings.nextGstInvoiceNumber = 9999; // Mutate working snapshot
      throw new Error('Simulated downstream failure');
    });
  }, /Simulated downstream failure/);

  // Original state must remain completely untouched; op marked FAILED
  assert.equal(state.settings.nextGstInvoiceNumber, 101);
  assert.equal(getCashAndBankBalances(state).cashInHand, cashBefore);
  assert.equal(state.indexes.operationIds['op_fail_midway'].status, 'FAILED');
});

test('Total Invested KPI tracks opening equity plus capital introduced minus owner drawings', async () => {
  const { getInvestmentSummary } = await import('../../src/services/accounting/engine');
  const { state, owner } = setupCleanBusiness();
  // Opening cash 50,000 + opening bank 200,000 = 250,000 invested
  assert.equal(getInvestmentSummary(state).totalInvested, 250000);

  // Introduce 100,000 fresh capital
  recordMoneyTransaction(state, owner, {
    operationId: 'op_cap_in_1',
    branchId: DEFAULT_BRANCH_ID,
    date: '2026-11-26',
    category: 'Capital Introduced',
    mode: 'Bank',
    amount: 100000,
    description: 'Additional showroom working capital',
  });
  assert.equal(getInvestmentSummary(state).totalInvested, 350000);

  // Withdraw 30,000 owner drawings
  recordMoneyTransaction(state, owner, {
    operationId: 'op_draw_1',
    branchId: DEFAULT_BRANCH_ID,
    date: '2026-11-26',
    category: 'Owner Withdrawal',
    mode: 'Cash',
    amount: 30000,
    description: 'Owner personal withdrawal',
  });
  const summary = getInvestmentSummary(state);
  assert.equal(summary.openingEquity, 250000);
  assert.equal(summary.capitalIntroduced, 100000);
  assert.equal(summary.ownerDrawings, 30000);
  assert.equal(summary.totalInvested, 320000);
});

test('Admin provisioning validates trial/payment dates, computes amount due, records payments, and enforces maxConcurrentLogins', async () => {
  const {
    applySubscriptionPayment,
    buildAccountSubscription,
    evaluateLoginAllowance,
  } = await import('../../src/services/admin/provisioning');
  const { state } = setupCleanBusiness();

  // Reject inverted trial dates
  assert.throws(
    () =>
      buildAccountSubscription({
        dealershipName: 'Metro EV',
        trialStartDate: '2026-12-10',
        trialEndDate: '2026-12-01',
        paymentPeriodStart: '2026-12-11',
        paymentPeriodEnd: '2027-01-10',
        planAmount: 3000,
      }),
    /Trial end date/
  );

  // Build valid subscription with partial advance paid
  const sub = buildAccountSubscription({
    dealershipName: 'Metro EV Pune',
    planName: 'Pro Dealership',
    billingCycle: 'Monthly',
    trialStartDate: '2026-11-01',
    trialEndDate: '2026-11-15',
    paymentPeriodStart: '2026-11-16',
    paymentPeriodEnd: '2026-12-15',
    planAmount: 3000,
    amountPaid: 1000,
  });
  assert.equal(sub.amountDue, 2000);
  assert.equal(sub.status, 'Payment Due');

  // Record remaining payment -> clears amount due and marks Active
  const afterPay = applySubscriptionPayment(sub, 2000, '2026-11-26');
  assert.equal(afterPay.amountPaid, 3000);
  assert.equal(afterPay.amountDue, 0);
  assert.equal(afterPay.status, 'Active');

  // Enforce per-ID maxConcurrentLogins
  const cashier = { ...state.users['usr_cashier_03'], maxConcurrentLogins: 1 };
  assert.equal(evaluateLoginAllowance({ user: cashier, activeSessions: [] }).allowed, true);
  const blocked = evaluateLoginAllowance({
    user: cashier,
    activeSessions: [
      {
        sessionId: 'sess_1',
        uid: cashier.uid,
        deviceLabel: 'POS Terminal 1',
        createdAt: Date.now(),
        lastSeenAt: Date.now(),
      },
    ],
  });
  assert.equal(blocked.allowed, false);
  assert.match(blocked.reason || '', /Maximum active login limit reached/);

  // Suspended subscription blocks login even with 0 active sessions
  const suspendedUser = {
    ...cashier,
    subscription: { ...afterPay, status: 'Suspended' as const },
  };
  const suspCheck = evaluateLoginAllowance({ user: suspendedUser, activeSessions: [] });
  assert.equal(suspCheck.allowed, false);
  assert.match(suspCheck.reason || '', /suspended/i);
});
