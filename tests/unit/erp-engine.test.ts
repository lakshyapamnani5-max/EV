import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_BRANCH_ID } from '../../src/constants';
import { createEmptyBusinessState } from '../../src/services/database/seed';
import {
  addSparePartRecord,
  addVehicleRecord,
  adjustSparePartDamage,
  calculateWeightedAverageCost,
  getStockValuation,
  removeStockWithAuthorization,
} from '../../src/services/inventory/engine';
import {
  addCashAndBankBalances,
  attachOrReplacePurchasePdf,
  computeDealerCommissionSummary,
  createCreditNote,
  createParty,
  dispatchStockToDealer,
  getNextInvoiceNumberPreview,
  importOpeningBalances,
  processPurchase,
  processSaleInvoice,
  recordMoneyTransaction,
  returnDealerStock,
  reverseSaleInvoice,
  runAtomicOperation,
  submitDailyClosing,
} from '../../src/services/billing/engine';
import {
  computeBalanceSheet,
  computeProfitAndLoss,
  computeTrialBalance,
  getCashAndBankBalances,
  getInvestmentSummary,
} from '../../src/services/accounting/engine';
import {
  amountInWordsINR,
  formatDateIN,
  formatINR,
  isDateInRange,
  sanitizeUserAccount,
} from '../../src/utils/format';
import {
  buildInvoiceDisplayBreakdown,
  buildInvoicePdfDocument,
  getInvoiceDocumentMeta,
} from '../../src/utils/pdfInvoice';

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
  assert.equal(amountInWordsINR(131000), 'INR One Lakh Thirty One Thousand Only');
  assert.equal(amountInWordsINR(6238.08), 'INR Six Thousand Two Hundred Thirty Eight and Eight paise Only');
  assert.equal(amountInWordsINR(0), 'INR Zero Only');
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

  // Optional chassisNumber and motorNumber: adding multiple bikes without them succeeds without collision
  const bikeNoChassis1 = addVehicleRecord(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    brand: 'Ather',
    model: '450S',
    variant: 'Core',
    colour: 'White',
    batterySerialNumber: 'BAT_OPT_1',
    purchaseCost: 90000,
    additionalLandedCost: 0,
    sellingPrice: 110000,
    hsnCode: '87116010',
    gstRate: 5,
    supplierId: supplier.id,
    supplierName: supplier.name,
    purchaseDate: '2026-11-25',
    warrantyMonths: 36,
  });
  assert.equal(bikeNoChassis1.chassisNumber, '');
  assert.equal(bikeNoChassis1.motorNumber, '');

  const bikeNoChassis2 = addVehicleRecord(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    brand: 'Ather',
    model: '450S',
    variant: 'Core',
    colour: 'Black',
    chassisNumber: '',
    motorNumber: '',
    batterySerialNumber: 'BAT_OPT_2',
    purchaseCost: 90000,
    additionalLandedCost: 0,
    sellingPrice: 110000,
    hsnCode: '87116010',
    gstRate: 5,
    supplierId: supplier.id,
    supplierName: supplier.name,
    purchaseDate: '2026-11-25',
    warrantyMonths: 36,
  });
  assert.equal(bikeNoChassis2.chassisNumber, '');
  assert.equal(bikeNoChassis2.motorNumber, '');

  // Battery serial number is also optional
  const bikeNoBattery = addVehicleRecord(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    brand: 'Ather',
    model: '450X',
    variant: 'Apex',
    colour: 'Blue',
    chassisNumber: '',
    motorNumber: '',
    batterySerialNumber: '',
    purchaseCost: 120000,
    additionalLandedCost: 0,
    sellingPrice: 145000,
    hsnCode: '87116010',
    gstRate: 5,
    supplierId: supplier.id,
    supplierName: supplier.name,
    purchaseDate: '2026-11-25',
    warrantyMonths: 36,
  });
  assert.equal(bikeNoBattery.chassisNumber, '');
  assert.equal(bikeNoBattery.motorNumber, '');
  assert.equal(bikeNoBattery.batterySerialNumber, '');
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
    controllerNumber: 'CTRLTVS001',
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
  const nextBefore = state.settings.nextGstInvoiceNumber;

  assert.throws(() => {
    runAtomicOperation(state, 'op_fail_midway', (ws) => {
      ws.settings.nextGstInvoiceNumber = 9999; // Mutate working snapshot
      throw new Error('Simulated downstream failure');
    });
  }, /Simulated downstream failure/);

  // Original state must remain completely untouched; op marked FAILED
  assert.equal(state.settings.nextGstInvoiceNumber, nextBefore);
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

  // Withdraw 30,000 owner drawings (requires mandatory reason & owner authorization)
  recordMoneyTransaction(state, owner, {
    operationId: 'op_draw_1',
    branchId: DEFAULT_BRANCH_ID,
    date: '2026-11-26',
    category: 'Owner Withdrawal',
    mode: 'Cash',
    amount: 30000,
    reason: 'Personal household withdrawal',
    authorizedByOwner: true,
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
  const cashier = { ...state.users['usr_owner_01'], uid: 'usr_cashier_03', maxConcurrentLogins: 1 };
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

test('Directly adding Cash and Bank amounts increases balances; Cash/Bank sales increase them, and Cash/Bank purchases decrease them', () => {
  const { state, owner, supplier, customer } = setupCleanBusiness();

  // Initial balances: openingCash = 50,000, openingBank = 200,000
  let balances = getCashAndBankBalances(state);
  assert.equal(balances.cashInHand, 50000);
  assert.equal(balances.bankBalance, 200000);

  // 1. Directly add cash (₹25,000) and bank (₹50,000)
  addCashAndBankBalances(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    date: '2026-11-26',
    cashAmount: 25000,
    bankAmount: 50000,
    source: 'Capital',
    description: 'Fresh promoter capital addition',
  });

  balances = getCashAndBankBalances(state);
  assert.equal(balances.cashInHand, 75000);
  assert.equal(balances.bankBalance, 250000);

  // 2. Add an EV bike with paymentMode: 'Cash' (₹60,000 inclusive) -> Cash decreases by 60,000
  const bike1 = addVehicleRecord(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    brand: 'Revolt',
    model: 'RV400',
    variant: 'Standard',
    colour: 'Rebel Red',
    chassisNumber: 'REVCH001',
    motorNumber: 'REVMOT001',
    controllerNumber: 'REVCTRL001',
    purchaseCost: 60000,
    additionalLandedCost: 0,
    sellingPrice: 85000,
    hsnCode: '87116010',
    gstRate: 5,
    gstInclusive: true,
    supplierId: supplier.id,
    supplierName: supplier.name,
    purchaseDate: '2026-11-26',
    warrantyMonths: 24,
    paymentMode: 'Cash',
  });

  balances = getCashAndBankBalances(state);
  assert.equal(balances.cashInHand, 15000); // 75,000 - 60,000

  // 3. Add an EV bike with paymentMode: 'Bank' (₹70,000 inclusive) -> Bank decreases by 70,000
  const bike2 = addVehicleRecord(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    brand: 'Ola',
    model: 'S1 Air',
    variant: 'Standard',
    colour: 'Stellar Blue',
    chassisNumber: 'OLACH002',
    motorNumber: 'OLAMOT002',
    controllerNumber: 'OLACTRL002',
    purchaseCost: 70000,
    additionalLandedCost: 0,
    sellingPrice: 95000,
    hsnCode: '87116010',
    gstRate: 5,
    gstInclusive: true,
    supplierId: supplier.id,
    supplierName: supplier.name,
    purchaseDate: '2026-11-26',
    warrantyMonths: 24,
    paymentMode: 'Bank',
  });

  balances = getCashAndBankBalances(state);
  assert.equal(balances.bankBalance, 180000); // 250,000 - 70,000

  // 4. Sell bike1 via Cash -> Cash increases by selling price (₹85,000)
  const { invoice: sale1 } = processSaleInvoice(state, owner, {
    operationId: 'op_sale_cash_test_01',
    branchId: DEFAULT_BRANCH_ID,
    customerId: customer.id,
    invoiceType: 'GST',
    invoiceDate: '2026-11-26',
    paymentMethod: 'Cash',
    paidCashAmount: 85000,
    paidBankAmount: 0,
    status: 'Finalized',
    items: [
      {
        itemType: 'vehicle',
        itemId: bike1.id,
        quantity: 1,
        unitPrice: 80952.38,
      },
    ],
  });
  assert.equal(sale1.status, 'Finalized');
  assert.equal(sale1.grandTotal, 85000);

  balances = getCashAndBankBalances(state);
  assert.equal(balances.cashInHand, 100000); // 15,000 + 85,000

  // 5. Sell bike2 via Bank/UPI -> Bank increases by selling price (₹95,000)
  const { invoice: sale2 } = processSaleInvoice(state, owner, {
    operationId: 'op_sale_upi_test_02',
    branchId: DEFAULT_BRANCH_ID,
    customerId: customer.id,
    invoiceType: 'GST',
    invoiceDate: '2026-11-26',
    paymentMethod: 'UPI',
    paidCashAmount: 0,
    paidBankAmount: 95000,
    status: 'Finalized',
    items: [
      {
        itemType: 'vehicle',
        itemId: bike2.id,
        quantity: 1,
        unitPrice: 90476.19,
      },
    ],
  });
  assert.equal(sale2.status, 'Finalized');
  assert.equal(sale2.grandTotal, 95000);

  balances = getCashAndBankBalances(state);
  assert.equal(balances.bankBalance, 275000); // 180,000 + 95,000

  // 6. Spare parts purchase via Cash -> Cash decreases by ₹5,900
  const spare = addSparePartRecord(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    name: 'Brake Disc',
    sku: 'BRK-DISC-01',
    category: 'Brakes',
    brand: 'Bosch',
    hsnCode: '87141090',
    gstRate: 18,
    unit: 'Piece',
    purchasePrice: 1000,
    sellingPrice: 1500,
    availableQty: 0,
    minStock: 5,
  });

  const { purchase: pur1 } = processPurchase(state, owner, {
    operationId: 'op_pur_cash_test_01',
    branchId: DEFAULT_BRANCH_ID,
    supplierId: supplier.id,
    purchaseDate: '2026-11-26',
    transportCharges: 0,
    otherCharges: 0,
    paymentMethod: 'Cash',
    paidCashAmount: 5900,
    paidBankAmount: 0,
    status: 'Finalized',
    items: [
      {
        itemType: 'spare_part',
        sparePartId: spare.id,
        quantity: 5,
        unitCost: 1000,
        gstRate: 18,
      },
    ],
  });
  assert.equal(pur1.grandTotal, 5900);

  balances = getCashAndBankBalances(state);
  assert.equal(balances.cashInHand, 94100); // 100,000 - 5,900

  // 7. Spare parts purchase via Bank -> Bank decreases by ₹11,800
  const { purchase: pur2 } = processPurchase(state, owner, {
    operationId: 'op_pur_bank_test_02',
    branchId: DEFAULT_BRANCH_ID,
    supplierId: supplier.id,
    purchaseDate: '2026-11-26',
    transportCharges: 0,
    otherCharges: 0,
    paymentMethod: 'Bank',
    paidCashAmount: 0,
    paidBankAmount: 11800,
    status: 'Finalized',
    items: [
      {
        itemType: 'spare_part',
        sparePartId: spare.id,
        quantity: 10,
        unitCost: 1000,
        gstRate: 18,
      },
    ],
  });
  assert.equal(pur2.grandTotal, 11800);

  balances = getCashAndBankBalances(state);
  assert.equal(balances.bankBalance, 263200); // 275,000 - 11,800
});

test('Subscription yearly pricing auto-divides Quarterly and Monthly with +₹500 markup and supports customer package switching & payment', async () => {
  const {
    buildAccountSubscription,
    calculateSubscriptionPlans,
    selectCustomerSubscriptionPlan,
  } = await import('../../src/services/admin/provisioning');

  // Exact example: ₹8,500/yr -> Quarterly = Math.round(8500/4) + 500 = 2625; Monthly = Math.round(8500/12) + 500 = 1208
  const split = calculateSubscriptionPlans(8500);
  assert.equal(split.yearly, 8500);
  assert.equal(split.quarterly, 2625);
  assert.equal(split.monthly, 1208);

  // Zero yearly price yields zero across all tiers
  assert.deepEqual(calculateSubscriptionPlans(0), { yearly: 0, quarterly: 0, monthly: 0 });

  // Building a subscription from yearlyPrice populates all 3 prices and sets cycle fee
  const sub = buildAccountSubscription({
    dealershipName: 'Smart Motors',
    planName: 'EV Dealership Pro',
    billingCycle: 'Yearly',
    trialStartDate: '2026-11-28',
    trialEndDate: '2026-12-12',
    paymentPeriodStart: '2026-12-13',
    paymentPeriodEnd: '2027-12-12',
    yearlyPrice: 8500,
    amountPaid: 0,
  });
  assert.equal(sub.yearlyPrice, 8500);
  assert.equal(sub.quarterlyPrice, 2625);
  assert.equal(sub.monthlyPrice, 1208);
  assert.equal(sub.planAmount, 8500);
  assert.equal(sub.amountDue, 8500);

  // Customer switches to Quarterly without paying yet
  const switched = selectCustomerSubscriptionPlan(sub, 'Quarterly', {
    payNow: false,
    paymentDate: '2026-11-28',
  });
  assert.equal(switched.billingCycle, 'Quarterly');
  assert.equal(switched.planAmount, 2625);
  assert.equal(switched.amountDue, 2625);

  // Customer pays and activates Monthly package
  const paidMonthly = selectCustomerSubscriptionPlan(switched, 'Monthly', {
    payNow: true,
    paymentMethod: 'UPI',
    reference: 'UTR123456',
    paymentDate: '2026-11-28',
    recordedBy: 'smartmotors@drona.com',
  });
  assert.equal(paidMonthly.billingCycle, 'Monthly');
  assert.equal(paidMonthly.planAmount, 1208);
  assert.equal(paidMonthly.amountPaid, 1208);
  assert.equal(paidMonthly.amountDue, 0);
  assert.equal(paidMonthly.status, 'Active');
  assert.equal(paidMonthly.paymentHistory?.length, 1);
  assert.equal(paidMonthly.paymentHistory?.[0].amount, 1208);
  assert.equal(paidMonthly.paymentHistory?.[0].reference, 'UTR123456');
});

test('UPI QR payment URI, pending submission gate, rejection, and Admin approval plan activation', async () => {
  const {
    approveSubscriptionPaymentRequest,
    buildAccountSubscription,
    buildUpiPaymentUri,
    createSubscriptionPaymentRequest,
    rejectSubscriptionPaymentRequest,
    validateUpiId,
  } = await import('../../src/services/admin/provisioning');

  // 1. Validate Admin UPI IDs
  assert.equal(validateUpiId('DronaEV@okaxis'), 'dronaev@okaxis');
  assert.throws(() => validateUpiId('invalid-upi-without-at'), /valid UPI ID/i);

  // 2. Build dynamic NPCI UPI URI with exact package amount
  const uri = buildUpiPaymentUri({
    upiId: 'dronaev@okaxis',
    payeeName: 'Drona EV Motors',
    amount: 2625,
    note: 'Quarterly Plan Smart Motors',
  });
  assert.match(uri, /^upi:\/\/pay\?/);
  assert.match(uri, /pa=dronaev%40okaxis/);
  assert.match(uri, /am=2625\.00/);
  assert.match(uri, /cu=INR/);

  // 3. Setup customer in Trial with ₹8,500/yr base rate -> Quarterly = ₹2,625
  const trialSub = buildAccountSubscription({
    dealershipName: 'Smart Motors',
    planName: 'EV Dealership Pro',
    billingCycle: 'Yearly',
    trialStartDate: '2026-11-28',
    trialEndDate: '2026-12-12',
    paymentPeriodStart: '2026-12-13',
    paymentPeriodEnd: '2027-12-12',
    yearlyPrice: 8500,
    amountPaid: 0,
    status: 'Trial',
  });

  // 4. Customer submits UPI payment for Quarterly -> creates Pending request with authoritative ₹2,625; trialSub stays untouched
  const pendingReq = createSubscriptionPaymentRequest({
    uid: 'usr_smart_01',
    email: 'smartmotors@drona.com',
    subscription: trialSub,
    billingCycle: 'Quarterly',
    upiId: 'dronaev@okaxis',
    utrReference: 'UTR409812345678',
    submittedDate: '2026-11-28',
  });
  assert.equal(pendingReq.status, 'Pending');
  assert.equal(pendingReq.amount, 2625);
  assert.equal(pendingReq.billingCycle, 'Quarterly');
  assert.equal(trialSub.status, 'Trial');
  assert.equal(trialSub.amountPaid, 0);

  // 5. Rejecting a request marks Rejected without activating the subscription
  const rejected = rejectSubscriptionPaymentRequest(
    pendingReq,
    'admin@drona.in',
    'UTR not found in bank statement'
  );
  assert.equal(rejected.status, 'Rejected');
  assert.equal(rejected.reviewedBy, 'admin@drona.in');
  assert.throws(
    () => approveSubscriptionPaymentRequest(trialSub, rejected, 'admin@drona.in', '2026-11-28'),
    /already rejected/i
  );

  // 6. Approving the Pending request activates the plan ONLY upon Admin approval
  const { request: approvedReq, subscription: activeSub } = approveSubscriptionPaymentRequest(
    trialSub,
    pendingReq,
    'admin@drona.in',
    '2026-11-28'
  );
  assert.equal(approvedReq.status, 'Approved');
  assert.equal(approvedReq.reviewedBy, 'admin@drona.in');
  assert.equal(activeSub.status, 'Active');
  assert.equal(activeSub.billingCycle, 'Quarterly');
  assert.equal(activeSub.planAmount, 2625);
  assert.equal(activeSub.amountPaid, 2625);
  assert.equal(activeSub.amountDue, 0);
  assert.equal(activeSub.paymentPeriodStart, '2026-11-28');
  assert.equal(activeSub.paymentHistory?.length, 1);
  assert.equal(activeSub.paymentHistory?.[0].reference, 'UTR409812345678');

  // Double-approval is blocked
  assert.throws(
    () => approveSubscriptionPaymentRequest(activeSub, approvedReq, 'admin@drona.in', '2026-11-28'),
    /already approved/i
  );
});



test('Lot-based GST tracking (5% vs 18% on same item) and GST Inclusive vs Exclusive calculations', async () => {
  const { calculateGstLine } = await import('../../src/utils/gst');
  const { state, owner, supplier, customer } = setupCleanBusiness();

  // Exact inclusive/exclusive GST formula verification
  const incl = calculateGstLine({
    unitAmount: 10500,
    quantity: 1,
    gstRate: 5,
    gstInclusive: true,
    isTaxable: true,
    isInterState: false,
  });
  assert.equal(incl.taxableAmount, 10000);
  assert.equal(incl.gstAmount, 500);
  assert.equal(incl.finalAmount, 10500);
  assert.equal(incl.cgstAmount + incl.sgstAmount, 500);

  const excl = calculateGstLine({
    unitAmount: 10000,
    quantity: 1,
    gstRate: 18,
    gstInclusive: false,
    isTaxable: true,
    isInterState: true,
  });
  assert.equal(excl.taxableAmount, 10000);
  assert.equal(excl.gstAmount, 1800);
  assert.equal(excl.igstAmount, 1800);
  assert.equal(excl.finalAmount, 11800);

  // Create one Battery SKU and purchase two lots with DIFFERENT GST rates (5% vs 18%)
  const bat = addSparePartRecord(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    productCategory: 'Batteries',
    name: '60V 30Ah Lithium Battery',
    sku: 'BAT-6030',
    category: 'Batteries',
    brand: 'LFP',
    hsnCode: '85076000',
    gstRate: 18,
    unit: 'Piece',
    purchasePrice: 20000,
    sellingPrice: 25000,
    availableQty: 0,
    minStock: 1,
  });

  processPurchase(state, owner, {
    operationId: 'op_pur_lot_5',
    branchId: DEFAULT_BRANCH_ID,
    purchaseCategory: 'Batteries',
    supplierId: supplier.id,
    purchaseDate: '2026-11-26',
    transportCharges: 0,
    otherCharges: 0,
    paymentMethod: 'Credit',
    paidCashAmount: 0,
    paidBankAmount: 0,
    status: 'Finalized',
    items: [
      {
        itemType: 'spare_part',
        productCategory: 'Batteries',
        sparePartId: bat.id,
        quantity: 2,
        unitCost: 21000,
        gstInclusive: true, // 20,000 taxable + 1,000 GST = 21,000 each
        gstRate: 5,
      },
    ],
  });

  processPurchase(state, owner, {
    operationId: 'op_pur_lot_18',
    branchId: DEFAULT_BRANCH_ID,
    purchaseCategory: 'Batteries',
    supplierId: supplier.id,
    purchaseDate: '2026-11-27',
    transportCharges: 0,
    otherCharges: 0,
    paymentMethod: 'Credit',
    paidCashAmount: 0,
    paidBankAmount: 0,
    status: 'Finalized',
    items: [
      {
        itemType: 'spare_part',
        productCategory: 'Batteries',
        sparePartId: bat.id,
        quantity: 2,
        unitCost: 20000,
        gstInclusive: false,
        gstRate: 18,
      },
    ],
  });

  const lots = Object.values(state.stockLots).filter((l) => l.itemId === bat.id);
  const lot5 = lots.find((l) => l.gstRate === 5)!;
  const lot18 = lots.find((l) => l.gstRate === 18)!;
  assert.ok(lot5 && lot18, 'Two distinct lots (5% and 18%) must exist for same item');
  assert.equal(lot5.availableQty, 2);
  assert.equal(lot18.availableQty, 2);

  // Selling from Lot 5% automatically fetches 5% GST even if product master has 18%
  const { invoice: invLot5 } = processSaleInvoice(state, owner, {
    operationId: 'op_sell_lot5',
    branchId: DEFAULT_BRANCH_ID,
    customerId: customer.id,
    invoiceType: 'GST',
    invoiceDate: '2026-11-28',
    paymentMethod: 'Cash',
    paidCashAmount: 26250,
    paidBankAmount: 0,
    status: 'Finalized',
    items: [{ itemType: 'spare_part', itemId: bat.id, lotId: lot5.id, quantity: 1, unitPrice: 25000 }],
  });
  assert.equal(invLot5.items[0].gstRate, 5);
  assert.equal(invLot5.gstTotal, 1250);
  assert.equal(invLot5.grandTotal, 26250);
  assert.equal(state.stockLots[lot5.id].availableQty, 1);

  // Selling from Lot 18% automatically applies 18% GST
  const { invoice: invLot18 } = processSaleInvoice(state, owner, {
    operationId: 'op_sell_lot18',
    branchId: DEFAULT_BRANCH_ID,
    customerId: customer.id,
    invoiceType: 'GST',
    invoiceDate: '2026-11-28',
    paymentMethod: 'Cash',
    paidCashAmount: 29500,
    paidBankAmount: 0,
    status: 'Finalized',
    items: [{ itemType: 'spare_part', itemId: bat.id, lotId: lot18.id, quantity: 1, unitPrice: 25000 }],
  });
  assert.equal(invLot18.items[0].gstRate, 18);
  assert.equal(invLot18.gstTotal, 4500);
  assert.equal(invLot18.grandTotal, 29500);
  assert.equal(state.stockLots[lot18.id].availableQty, 1);
  assert.equal(computeTrialBalance(state.journalEntries).isBalanced, true);
});

test('Mandatory Chassis/Motor/Controller, optional Battery/Charger, Additional Particulars, and Combined/Itemized Spares without fake stock', () => {
  const { state, owner, supplier, customer } = setupCleanBusiness();

  const bike = addVehicleRecord(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    brand: 'Ampere',
    model: 'Magnus',
    variant: 'EX',
    colour: 'Red',
    chassisNumber: 'AMPCH001',
    motorNumber: 'AMPMOT001',
    purchaseCost: 65000,
    additionalLandedCost: 0,
    sellingPrice: 80000,
    hsnCode: '87116010',
    gstRate: 5,
    supplierId: supplier.id,
    supplierName: supplier.name,
    purchaseDate: '2026-11-25',
    warrantyMonths: 36,
    isOpeningStock: true,
  });

  // Missing mandatory controllerNumber must block finalization
  assert.throws(
    () =>
      processSaleInvoice(state, owner, {
        operationId: 'op_fail_ctrl',
        branchId: DEFAULT_BRANCH_ID,
        customerId: customer.id,
        invoiceType: 'GST',
        invoiceDate: '2026-11-26',
        paymentMethod: 'Cash',
        paidCashAmount: 84000,
        paidBankAmount: 0,
        status: 'Finalized',
        items: [{ itemType: 'vehicle', itemId: bike.id, quantity: 1 }],
      }),
    /Controller Number/i
  );

  const spareCountBefore = Object.keys(state.spareParts).length;

  // Providing controllerNumber on invoice succeeds WITHOUT battery/charger (optional)
  // Plus itemized EV Spares & Accessories + 3-line Additional Particulars
  const { invoice } = processSaleInvoice(state, owner, {
    operationId: 'op_sale_ctrl_ok',
    branchId: DEFAULT_BRANCH_ID,
    customerId: customer.id,
    invoiceType: 'GST',
    invoiceDate: '2026-11-26',
    paymentMethod: 'Cash',
    paidCashAmount: 98000,
    paidBankAmount: 0,
    status: 'Finalized',
    additionalParticulars: [
      'Free accessories included',
      'Battery warranty 2+1 years',
      'Special customer agreement',
    ],
    sparesParticulars: [
      { id: 'sp1', particular: 'Helmet', amount: 1500, gstRate: 18 },
      { id: 'sp2', particular: 'Side Stand', amount: 500, gstRate: 18 },
      { id: 'sp3', particular: 'Accessories Pack', amount: 12000, gstRate: 18 },
    ],
    sparesGstInclusive: true,
    items: [
      {
        itemType: 'vehicle',
        itemId: bike.id,
        quantity: 1,
        unitPrice: 80000,
        controllerNumber: 'AMPCTRL001',
      },
    ],
  });

  // 80,000 + 5% (4,000) = 84,000 bike + 14,000 inclusive spares = 98,000
  assert.equal(invoice.grandTotal, 98000);
  assert.equal(invoice.items[0].controllerNumber, 'AMPCTRL001');
  assert.equal(invoice.items[0].batterySerialNumber, undefined);
  assert.equal(invoice.additionalParticulars?.length, 3);
  assert.equal(invoice.sparesParticulars?.length, 3);
  // Generic/itemized spares must NOT auto-create spare-part inventory records
  assert.equal(Object.keys(state.spareParts).length, spareCountBefore);
  assert.equal(computeTrialBalance(state.journalEntries).isBalanced, true);
});

test('Credit Notes update customer ledger and GST; restore inventory ONLY when physical return is included', () => {
  const { state, owner, supplier, customer } = setupCleanBusiness();
  const bike = addVehicleRecord(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    brand: 'Bajaj',
    model: 'Chetak',
    variant: 'Urbane',
    colour: 'White',
    chassisNumber: 'BAJCH001',
    motorNumber: 'BAJMOT001',
    controllerNumber: 'BAJCTRL001',
    purchaseCost: 90000,
    additionalLandedCost: 0,
    sellingPrice: 100000,
    hsnCode: '87116010',
    gstRate: 5,
    supplierId: supplier.id,
    supplierName: supplier.name,
    purchaseDate: '2026-11-25',
    warrantyMonths: 36,
    isOpeningStock: true,
  });

  const { invoice } = processSaleInvoice(state, owner, {
    operationId: 'op_inv_cn_base',
    branchId: DEFAULT_BRANCH_ID,
    customerId: customer.id,
    invoiceType: 'GST',
    invoiceDate: '2026-11-26',
    paymentMethod: 'Credit',
    paidCashAmount: 0,
    paidBankAmount: 0,
    status: 'Finalized',
    items: [{ itemType: 'vehicle', itemId: bike.id, quantity: 1 }],
  });

  assert.equal(invoice.grandTotal, 105000);
  assert.equal(state.parties[customer.id].currentBalance, 105000);
  assert.equal(state.vehicles[bike.id].status, 'Sold');

  // 1. Price adjustment Credit Note ₹5,000 WITHOUT physical return -> vehicle stays Sold
  const { creditNote: cnPrice } = createCreditNote(state, owner, {
    operationId: 'op_cn_price_01',
    branchId: DEFAULT_BRANCH_ID,
    customerId: customer.id,
    originalInvoiceId: invoice.id,
    date: '2026-11-27',
    type: 'Price Adjustment',
    reason: 'Post-sale promotional rebate',
    amount: 5000,
    gstRate: 5,
    includesPhysicalReturn: false,
  });
  assert.equal(cnPrice.totalAmount, 5000);
  assert.equal(state.parties[customer.id].currentBalance, 100000);
  assert.equal(state.vehicles[bike.id].status, 'Sold');

  // 2. Physical Sales Return Credit Note ₹100,000 -> marks vehicle Returned (inventory restored)
  createCreditNote(state, owner, {
    operationId: 'op_cn_return_02',
    branchId: DEFAULT_BRANCH_ID,
    customerId: customer.id,
    originalInvoiceId: invoice.id,
    date: '2026-11-28',
    type: 'Sales Return',
    reason: 'Customer returned vehicle intact',
    amount: 100000,
    gstRate: 5,
    includesPhysicalReturn: true,
    returnedVehicleIds: [bike.id],
  });
  assert.equal(state.parties[customer.id].currentBalance, 0);
  assert.equal(state.vehicles[bike.id].status, 'Returned');
  assert.equal(computeTrialBalance(state.journalEntries).isBalanced, true);
});

test('Protected Stock Removal requires owner authorization, keeps audit trail, and preserves history', () => {
  const { state, owner, supplier } = setupCleanBusiness();
  const bike = addVehicleRecord(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    brand: 'Hero',
    model: 'Vida V1',
    variant: 'Pro',
    colour: 'Orange',
    chassisNumber: 'VIDACH001',
    motorNumber: 'VIDAMOT001',
    controllerNumber: 'VIDACTRL001',
    purchaseCost: 85000,
    additionalLandedCost: 0,
    sellingPrice: 105000,
    hsnCode: '87116010',
    gstRate: 5,
    supplierId: supplier.id,
    supplierName: supplier.name,
    purchaseDate: '2026-11-25',
    warrantyMonths: 36,
    isOpeningStock: true,
  });

  // Unauthorised attempt rejected
  assert.throws(
    () =>
      removeStockWithAuthorization(state, owner, {
        operationId: 'op_rem_unauth',
        branchId: DEFAULT_BRANCH_ID,
        itemType: 'vehicle',
        itemId: bike.id,
        quantity: 1,
        reason: 'Damaged',
        description: 'Fork bent in transit',
        date: '2026-11-28',
        ownerAuthorized: false,
      }),
    /Owner authorization/i
  );

  // Authorised removal marks Removed (does NOT delete record), creates StockAdjustment & Shrinkage Journal
  const adj = removeStockWithAuthorization(state, owner, {
    operationId: 'op_rem_ok',
    branchId: DEFAULT_BRANCH_ID,
    itemType: 'vehicle',
    itemId: bike.id,
    quantity: 1,
    reason: 'Damaged',
    description: 'Fork bent in transit',
    date: '2026-11-28',
    ownerAuthorized: true,
    authorizedByUid: owner.uid,
    authorizedByEmail: owner.email,
  });

  assert.ok(state.vehicles[bike.id], 'Historical vehicle record must never be permanently deleted');
  assert.equal(state.vehicles[bike.id].status, 'Removed');
  assert.equal(state.stockAdjustments[adj.id].reason, 'Damaged');
  assert.equal(computeTrialBalance(state.journalEntries).isBalanced, true);
});

test('Expenses enforce mandatory reason & categories; Owner Withdrawal is never recorded as business expense', () => {
  const { state, owner } = setupCleanBusiness();

  assert.throws(
    () =>
      recordMoneyTransaction(state, owner, {
        operationId: 'op_exp_noreason',
        branchId: DEFAULT_BRANCH_ID,
        date: '2026-11-28',
        category: 'Expense',
        mode: 'Cash',
        amount: 1200,
        expenseAccountCode: '5400',
        description: 'Repair without reason',
      }),
    /Reason is mandatory/i
  );

  recordMoneyTransaction(state, owner, {
    operationId: 'op_exp_ok',
    branchId: DEFAULT_BRANCH_ID,
    date: '2026-11-28',
    category: 'Expense',
    mode: 'Cash',
    amount: 2500,
    expenseAccountCode: '5520',
    expenseCategory: 'Vehicle Maintenance',
    reason: 'Showroom demo scooter brake pad & tyre alignment',
    description: 'Demo vehicle servicing',
  });

  assert.throws(
    () =>
      recordMoneyTransaction(state, owner, {
        operationId: 'op_draw_unauth',
        branchId: DEFAULT_BRANCH_ID,
        date: '2026-11-28',
        category: 'Owner Withdrawal',
        mode: 'Bank',
        amount: 15000,
        reason: 'Personal home expense transfer',
        authorizedByOwner: false,
        description: 'Unauthorized owner withdrawal',
      }),
    /Owner authorization/i
  );

  recordMoneyTransaction(state, owner, {
    operationId: 'op_draw_ok',
    branchId: DEFAULT_BRANCH_ID,
    date: '2026-11-28',
    category: 'Owner Withdrawal',
    mode: 'Bank',
    amount: 15000,
    reason: 'Personal home expense transfer',
    authorizedByOwner: true,
    description: 'Owner bank withdrawal',
  });

  const pnl = computeProfitAndLoss(state.journalEntries);
  // P&L Expenses must ONLY include ₹2,500 Vehicle Maintenance, NEVER the ₹15,000 Owner Withdrawal
  assert.equal(pnl.totalExpenses, 2500);
  assert.equal(computeTrialBalance(state.journalEntries).isBalanced, true);
});

test('Dealer Sales on Approval: Dispatch locks regular sale, Dealer Sale bills & commissions, Unsold Return restores stock', () => {
  const { state, owner, supplier, customer } = setupCleanBusiness();
  const dealer = createParty(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    name: 'Kalyan Sub-Dealer',
    category: 'Dealer',
    mobile: '9820000111',
    address: 'Kalyan West',
    state: 'Maharashtra',
    stateCode: '27',
    openingBalance: 0,
  });

  const bikeA = addVehicleRecord(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    brand: 'Okinawa',
    model: 'PraisePro',
    variant: 'Std',
    colour: 'Gloss Red',
    chassisNumber: 'OKICH101',
    motorNumber: 'OKIMOT101',
    controllerNumber: 'OKICTRL101',
    purchaseCost: 70000,
    additionalLandedCost: 0,
    sellingPrice: 88000,
    hsnCode: '87116010',
    gstRate: 5,
    supplierId: supplier.id,
    supplierName: supplier.name,
    purchaseDate: '2026-11-25',
    warrantyMonths: 36,
    isOpeningStock: true,
  });

  const bikeB = addVehicleRecord(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    brand: 'Okinawa',
    model: 'Ridge+',
    variant: 'Std',
    colour: 'Black',
    chassisNumber: 'OKICH102',
    motorNumber: 'OKIMOT102',
    controllerNumber: 'OKICTRL102',
    purchaseCost: 60000,
    additionalLandedCost: 0,
    sellingPrice: 76000,
    hsnCode: '87116010',
    gstRate: 5,
    supplierId: supplier.id,
    supplierName: supplier.name,
    purchaseDate: '2026-11-25',
    warrantyMonths: 36,
    isOpeningStock: true,
  });

  // 1. Dispatch both bikes on approval to Dealer (NOT a sale yet)
  const { assignment: asgnA } = dispatchStockToDealer(state, owner, {
    operationId: 'op_disp_a',
    branchId: DEFAULT_BRANCH_ID,
    dealerId: dealer.id,
    itemType: 'vehicle',
    itemId: bikeA.id,
    quantity: 1,
    dispatchDate: '2026-11-26',
    agreedPrice: 84000,
    commissionAmount: 2000,
  });
  const { assignment: asgnB } = dispatchStockToDealer(state, owner, {
    operationId: 'op_disp_b',
    branchId: DEFAULT_BRANCH_ID,
    dealerId: dealer.id,
    itemType: 'vehicle',
    itemId: bikeB.id,
    quantity: 1,
    dispatchDate: '2026-11-26',
    agreedPrice: 74000,
  });

  assert.equal(state.vehicles[bikeA.id].status, 'With Dealer');
  assert.equal(Object.keys(state.sales).length, 0);

  // 2. Regular Customer Invoice MUST block selling With Dealer stock
  assert.throws(
    () =>
      processSaleInvoice(state, owner, {
        operationId: 'op_block_reg_dealer',
        branchId: DEFAULT_BRANCH_ID,
        customerId: customer.id,
        invoiceType: 'GST',
        invoiceDate: '2026-11-27',
        paymentMethod: 'Cash',
        paidCashAmount: 88000,
        paidBankAmount: 0,
        status: 'Finalized',
        items: [{ itemType: 'vehicle', itemId: bikeA.id, quantity: 1 }],
      }),
    /With Dealer/i
  );

  // 3. Finalize Dealer Sale for bikeA + Commission ₹2,000
  const { invoice: dealerSale } = processSaleInvoice(state, owner, {
    operationId: 'op_dealer_sale_a',
    branchId: DEFAULT_BRANCH_ID,
    customerId: dealer.id,
    invoiceType: 'GST',
    invoiceSeries: 'GST',
    transactionType: 'DEALER_APPROVAL',
    invoiceDate: '2026-11-27',
    paymentMethod: 'Bank',
    paidCashAmount: 0,
    paidBankAmount: 88200,
    dealerCommission: 2000,
    status: 'Finalized',
    items: [
      {
        itemType: 'vehicle',
        itemId: bikeA.id,
        dealerAssignmentId: asgnA.id,
        quantity: 1,
        unitPrice: 84000,
      },
    ],
  });
  assert.equal(dealerSale.grandTotal, 88200);
  assert.equal(state.vehicles[bikeA.id].status, 'Sold');
  assert.equal(state.dealerAssignments[asgnA.id].status, 'Sold');

  // 4. Return unsold bikeB from dealer -> back to Available with original cost
  returnDealerStock(state, owner, {
    operationId: 'op_ret_b',
    assignmentId: asgnB.id,
    returnDate: '2026-11-28',
    reason: 'Unsold consignment return',
  });
  assert.equal(state.vehicles[bikeB.id].status, 'Available');
  assert.equal(state.vehicles[bikeB.id].totalCost, 60000);
  assert.equal(state.dealerAssignments[asgnB.id].status, 'Returned');
  assert.equal(computeTrialBalance(state.journalEntries).isBalanced, true);
  assert.equal(computeBalanceSheet(state.journalEntries).isBalanced, true);
});

test('Editable unique invoice numbers, Owner Non-GST series, Aadhaar/PAN masking, and Purchase PDF version audit', () => {
  const { state, owner, supplier } = setupCleanBusiness();

  // Masked KYC storage check
  const vipCust = createParty(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    name: 'Rohan Sharma',
    category: 'Customer',
    mobile: '9811112222',
    address: 'Thane West',
    aadhaarNumber: '456712349876',
    panNumber: 'ABCDE1234F',
    openingBalance: 0,
  });
  assert.equal(vipCust.aadhaarMasked, 'XXXX-XXXX-9876');
  assert.equal(vipCust.panMasked, 'ABXXXX234F');
  assert.equal(state.customerKyc[vipCust.id].aadhaarNumber, '456712349876');

  const part = addSparePartRecord(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    name: 'Side Mirror Set',
    sku: 'MIR-01',
    category: 'Accessories',
    brand: 'OEM',
    hsnCode: '87141090',
    gstRate: 18,
    unit: 'Set',
    purchasePrice: 300,
    sellingPrice: 500,
    availableQty: 5,
    minStock: 1,
    isOpeningStock: true,
  });

  // Owner Non-GST custom unique invoice number
  const { invoice: ownInv } = processSaleInvoice(state, owner, {
    operationId: 'op_own_custom',
    branchId: DEFAULT_BRANCH_ID,
    customerId: vipCust.id,
    invoiceType: 'NON_GST',
    invoiceSeries: 'OWNER_NON_GST',
    customInvoiceNumber: 'OWN/2026-27/CUSTOM-01',
    invoiceDate: '2026-11-28',
    paymentMethod: 'Cash',
    paidCashAmount: 500,
    paidBankAmount: 0,
    status: 'Finalized',
    items: [{ itemType: 'spare_part', itemId: part.id, quantity: 1 }],
  });
  assert.equal(ownInv.invoiceNumber, 'OWN/2026-27/CUSTOM-01');
  assert.equal(ownInv.invoiceNumberOverridden, true);

  // Duplicate invoice number rejected even on new operation
  assert.throws(
    () =>
      processSaleInvoice(state, owner, {
        operationId: 'op_own_dup',
        branchId: DEFAULT_BRANCH_ID,
        customerId: vipCust.id,
        invoiceType: 'NON_GST',
        invoiceSeries: 'OWNER_NON_GST',
        customInvoiceNumber: 'OWN/2026-27/CUSTOM-01',
        invoiceDate: '2026-11-28',
        paymentMethod: 'Cash',
        paidCashAmount: 500,
        paidBankAmount: 0,
        status: 'Finalized',
        items: [{ itemType: 'spare_part', itemId: part.id, quantity: 1 }],
      }),
    /Duplicate invoice number rejected/i
  );

  // Purchase PDF attachment + replace retains version 1 history
  const { purchase } = processPurchase(state, owner, {
    operationId: 'op_pur_pdf_01',
    branchId: DEFAULT_BRANCH_ID,
    purchaseCategory: 'Spare Parts',
    supplierId: supplier.id,
    purchaseDate: '2026-11-28',
    transportCharges: 0,
    otherCharges: 0,
    paymentMethod: 'Bank',
    paidCashAmount: 0,
    paidBankAmount: 1770,
    status: 'Finalized',
    attachment: {
      fileName: 'supplier-bill-v1.pdf',
      contentType: 'application/pdf',
      sizeBytes: 24500,
      storagePath: 'businesses/biz/purchases/p1/bill-v1.pdf',
      downloadUrl: 'https://example.local/bill-v1.pdf',
      uploadedAt: 1700000000,
      uploadedBy: owner.uid,
      version: 1,
    },
    items: [{ itemType: 'spare_part', sparePartId: part.id, quantity: 5, unitCost: 300, gstRate: 18 }],
  });

  attachOrReplacePurchasePdf(state, owner, purchase.id, {
    fileName: 'supplier-bill-v2-corrected.pdf',
    contentType: 'application/pdf',
    sizeBytes: 28100,
    storagePath: 'businesses/biz/purchases/p1/bill-v2.pdf',
    downloadUrl: 'https://example.local/bill-v2.pdf',
    uploadedAt: 1700001000,
    uploadedBy: owner.uid,
  });

  assert.equal(state.purchases[purchase.id].attachment?.version, 2);
  assert.equal(state.purchases[purchase.id].attachment?.history?.length, 1);
  assert.equal(state.purchases[purchase.id].attachment?.history?.[0].fileName, 'supplier-bill-v1.pdf');
});

test('Provisioned customer dealership workspace starts with 0000 in everything and isolates accounts', async () => {
  const { createCustomerBusinessState } = await import('../../src/services/database/seed');
  const defaultBiz = createEmptyBusinessState('admin@drona.in');
  const customerUser = {
    uid: 'cust_new_01',
    businessId: 'biz_cust_new_01',
    branchId: DEFAULT_BRANCH_ID,
    name: 'New Dealer Owner',
    email: 'newdealer@drona.in',
    role: 'owner' as const,
    permissions: defaultBiz.users['usr_owner_01'].permissions,
    status: 'active' as const,
    maxConcurrentLogins: 2,
    isPlatformAdmin: false,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  const isolated = createCustomerBusinessState({
    businessId: 'biz_cust_new_01',
    dealershipName: 'Green Spark EV',
    ownerUser: customerUser,
  });

  assert.equal(isolated.profile.id, 'biz_cust_new_01');
  assert.equal(isolated.profile.businessName, 'Green Spark EV');
  assert.equal(Object.keys(isolated.sales).length, 0);
  assert.equal(Object.keys(isolated.purchases).length, 0);
  assert.equal(Object.keys(isolated.vehicles).length, 0);
  assert.equal(Object.keys(isolated.spareParts).length, 0);
  assert.equal(Object.keys(isolated.parties).length, 0);
  assert.equal(Object.keys(isolated.payments).length, 0);
  assert.equal(Object.keys(isolated.journalEntries).length, 0);

  const bal = getCashAndBankBalances(isolated);
  assert.equal(bal.cashInHand, 0);
  assert.equal(bal.bankBalance, 0);
  assert.equal(bal.receivables, 0);
  assert.equal(bal.payables, 0);

  // Admin account is NOT present in the customer's dealership workspace
  assert.equal(isolated.users['usr_owner_01'], undefined);
  assert.equal(isolated.users['cust_new_01'].email, 'newdealer@drona.in');
  assert.equal(isolated.users['cust_new_01'].isPlatformAdmin, false);
});

test('Draft balance calculates from actual payments only; tests unpaid, partial, and paid finalized invoices', () => {
  const { state, owner, supplier, customer } = setupCleanBusiness();
  const part = addSparePartRecord(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    productCategory: 'Chargers',
    name: 'Charger 60V Draft Test',
    sku: 'CHG-60V-DRF',
    category: 'Chargers',
    brand: 'OEM',
    hsnCode: '85044090',
    unit: 'Piece',
    availableQty: 10,
    minStock: 1,
    purchasePrice: 4000,
    sellingPrice: 10500,
    gstRate: 5,
    supplierId: supplier.id,
    supplierName: supplier.name,
  });

  // 1. Draft with paymentMethod Cash and Rs 0 actually paid MUST remain unpaid (balanceDue = 10500, paidTotal = 0)
  const { invoice: unpaidDraft } = processSaleInvoice(state, owner, {
    operationId: 'op_unpaid_draft_01',
    branchId: DEFAULT_BRANCH_ID,
    customerId: customer.id,
    invoiceType: 'GST',
    invoiceSeries: 'GST',
    invoiceDate: '2026-12-03',
    paymentMethod: 'Cash',
    paidCashAmount: 0,
    paidBankAmount: 0,
    status: 'Draft',
    items: [
      {
        itemType: 'spare_part',
        itemId: part.id,
        quantity: 1,
        unitPrice: 10500,
        gstInclusive: true,
      },
    ],
  });

  assert.equal(unpaidDraft.status, 'Draft');
  assert.equal(unpaidDraft.grandTotal, 10500);
  assert.equal(unpaidDraft.paidTotal, 0);
  assert.equal(unpaidDraft.balanceDue, 10500);
  // Zero stock, party ledger, payment, or journal side effects from Draft
  assert.equal(state.spareParts[part.id].availableQty, 10);
  assert.equal(state.parties[customer.id].currentBalance, 0);
  assert.equal(Object.keys(state.payments).length, 0);
  const journalCountBeforeFinal = Object.keys(state.journalEntries).length;

  // 2. Unpaid finalized invoice (Credit / Udhaar)
  const { invoice: unpaidFinal } = processSaleInvoice(state, owner, {
    operationId: 'op_unpaid_final_01',
    branchId: DEFAULT_BRANCH_ID,
    customerId: customer.id,
    invoiceType: 'GST',
    invoiceSeries: 'GST',
    invoiceDate: '2026-12-03',
    paymentMethod: 'Credit',
    paidCashAmount: 0,
    paidBankAmount: 0,
    status: 'Finalized',
    items: [
      {
        itemType: 'spare_part',
        itemId: part.id,
        quantity: 1,
        unitPrice: 10500,
        gstInclusive: true,
      },
    ],
  });
  assert.equal(unpaidFinal.status, 'Finalized');
  assert.equal(unpaidFinal.paidTotal, 0);
  assert.equal(unpaidFinal.balanceDue, 10500);

  // 3. Partially paid finalized invoice
  const { invoice: partialFinal } = processSaleInvoice(state, owner, {
    operationId: 'op_partial_final_01',
    branchId: DEFAULT_BRANCH_ID,
    customerId: customer.id,
    invoiceType: 'GST',
    invoiceSeries: 'GST',
    invoiceDate: '2026-12-03',
    paymentMethod: 'Partial',
    paidCashAmount: 4000,
    paidBankAmount: 1500,
    status: 'Finalized',
    items: [
      {
        itemType: 'spare_part',
        itemId: part.id,
        quantity: 1,
        unitPrice: 10500,
        gstInclusive: true,
      },
    ],
  });
  assert.equal(partialFinal.status, 'Finalized');
  assert.equal(partialFinal.paidTotal, 5500);
  assert.equal(partialFinal.balanceDue, 5000);

  // 4. Fully paid finalized invoice
  const { invoice: paidFinal } = processSaleInvoice(state, owner, {
    operationId: 'op_paid_final_01',
    branchId: DEFAULT_BRANCH_ID,
    customerId: customer.id,
    invoiceType: 'GST',
    invoiceSeries: 'GST',
    invoiceDate: '2026-12-03',
    paymentMethod: 'Cash',
    paidCashAmount: 0,
    paidBankAmount: 0,
    status: 'Finalized',
    items: [
      {
        itemType: 'spare_part',
        itemId: part.id,
        quantity: 1,
        unitPrice: 10500,
        gstInclusive: true,
      },
    ],
  });
  assert.equal(paidFinal.status, 'Finalized');
  assert.equal(paidFinal.paidTotal, 10500);
  assert.equal(paidFinal.balanceDue, 0);
  assert.ok(Object.keys(state.journalEntries).length > journalCountBeforeFinal);
  assert.equal(state.spareParts[part.id].availableQty, 7);
});

test('Draft preview and PDF output display DRAFT warning and withhold TAX INVOICE title until finalization', () => {
  const { state, owner, supplier, customer } = setupCleanBusiness();
  const veh = addVehicleRecord(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    brand: 'Ather',
    model: '450S',
    variant: 'Core',
    colour: 'Space Grey',
    chassisNumber: 'CH-PDF-TEST-01',
    motorNumber: 'MT-PDF-TEST-01',
    controllerNumber: 'CT-PDF-TEST-01',
    hsnCode: '87116010',
    purchaseCost: 85000,
    additionalLandedCost: 0,
    gstRate: 5,
    sellingPrice: 105000,
    purchaseDate: '2026-12-01',
    warrantyMonths: 36,
    supplierId: supplier.id,
    supplierName: supplier.name,
  });

  const { invoice: draft } = processSaleInvoice(state, owner, {
    operationId: 'op_pdf_draft_01',
    branchId: DEFAULT_BRANCH_ID,
    customerId: customer.id,
    invoiceType: 'GST',
    invoiceSeries: 'GST',
    invoiceDate: '2026-12-03',
    paymentMethod: 'Cash',
    paidCashAmount: 0,
    paidBankAmount: 0,
    status: 'Draft',
    additionalParticulars: ['Free helmet included'],
    items: [{ itemType: 'vehicle', itemId: veh.id, quantity: 1, unitPrice: 105000, gstInclusive: true }],
  });

  const draftMeta = getInvoiceDocumentMeta(draft);
  assert.equal(draftMeta.isDraft, true);
  assert.equal(draftMeta.title, 'DRAFT — NOT A TAX INVOICE');
  assert.equal(draftMeta.showOfficialTaxSummary, false);

  const draftPdfRaw = buildInvoicePdfDocument(draft, state.profile).output();
  assert.equal(draftPdfRaw.includes('NOT A TAX INVOICE'), true);
  assert.equal(draftPdfRaw.includes('DRAFT'), true);
  assert.equal(draftPdfRaw.includes('(TAX INVOICE)'), false);
  assert.equal(draftPdfRaw.includes('Tax Amount'), false);
  assert.equal(draftPdfRaw.includes('Outward CGST'), false);

  const { invoice: finalized } = processSaleInvoice(state, owner, {
    operationId: 'op_pdf_final_01',
    draftId: draft.id,
    branchId: DEFAULT_BRANCH_ID,
    customerId: customer.id,
    invoiceType: 'GST',
    invoiceSeries: 'GST',
    invoiceDate: '2026-12-03',
    paymentMethod: 'Cash',
    paidCashAmount: 0,
    paidBankAmount: 0,
    status: 'Finalized',
    additionalParticulars: ['Free helmet included'],
    items: [{ itemType: 'vehicle', itemId: veh.id, quantity: 1, unitPrice: 105000, gstInclusive: true }],
  });

  const finalMeta = getInvoiceDocumentMeta(finalized);
  assert.equal(finalMeta.isDraft, false);
  assert.equal(finalMeta.title, 'TAX INVOICE');
  assert.equal(finalMeta.showOfficialTaxSummary, true);

  const finalPdfRaw = buildInvoicePdfDocument(finalized, state.profile).output();
  assert.equal(finalPdfRaw.includes('TAX INVOICE'), true);
  assert.equal(finalPdfRaw.includes('NOT A TAX INVOICE'), false);
  assert.equal(finalPdfRaw.includes('DRAFT'), false);
  assert.equal(finalPdfRaw.includes('Tax Amount'), true);
  assert.equal(finalPdfRaw.includes('Outward CGST'), true);
});

test('Complete Draft lifecycle: create, edit in-place without duplicates/counters, finalize once, lock finalized, retry idempotency', () => {
  const { state, owner, supplier, customer } = setupCleanBusiness();
  const fy = state.settings.financialYear;
  const counterBefore = state.settings.seriesCounters![fy].GST;

  const veh = addVehicleRecord(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    brand: 'Ola',
    model: 'S1',
    variant: 'Air',
    colour: 'Coral Glam',
    chassisNumber: 'CH-DRF-LIFE-01',
    motorNumber: 'MT-DRF-LIFE-01',
    controllerNumber: 'CT-DRF-LIFE-01',
    hsnCode: '87116010',
    purchaseCost: 80000,
    additionalLandedCost: 0,
    gstRate: 5,
    sellingPrice: 100000,
    purchaseDate: '2026-12-01',
    warrantyMonths: 36,
    supplierId: supplier.id,
    supplierName: supplier.name,
  });

  // 1. Create Draft
  const { invoice: created } = processSaleInvoice(state, owner, {
    operationId: 'op_life_1',
    branchId: DEFAULT_BRANCH_ID,
    customerId: customer.id,
    invoiceType: 'GST',
    invoiceSeries: 'GST',
    invoiceDate: '2026-12-03',
    paymentMethod: 'Cash',
    paidCashAmount: 0,
    paidBankAmount: 0,
    status: 'Draft',
    notes: 'Initial draft note',
    items: [{ itemType: 'vehicle', itemId: veh.id, quantity: 1, unitPrice: 95000, gstInclusive: false }],
  });
  assert.equal(Object.keys(state.sales).length, 1);
  assert.equal(state.settings.seriesCounters![fy].GST, counterBefore);
  assert.ok(created.invoiceNumber.startsWith('DRAFT-'));

  // 2. Edit the same Draft in place
  const { invoice: edited } = processSaleInvoice(state, owner, {
    operationId: 'op_life_2',
    draftId: created.id,
    branchId: DEFAULT_BRANCH_ID,
    customerId: customer.id,
    invoiceType: 'GST',
    invoiceSeries: 'GST',
    invoiceDate: '2026-12-03',
    paymentMethod: 'Bank',
    paidCashAmount: 0,
    paidBankAmount: 0,
    status: 'Draft',
    additionalParticulars: ['Free ceramic coating'],
    notes: 'Updated draft note',
    items: [{ itemType: 'vehicle', itemId: veh.id, quantity: 1, unitPrice: 100000, gstInclusive: true }],
  });
  assert.equal(edited.id, created.id);
  assert.equal(edited.invoiceNumber, created.invoiceNumber);
  assert.equal(edited.grandTotal, 100000);
  assert.equal(edited.balanceDue, 100000);
  assert.equal(edited.paidTotal, 0);
  assert.equal(edited.notes, 'Updated draft note');
  assert.equal(Object.keys(state.sales).length, 1);
  assert.equal(state.settings.seriesCounters![fy].GST, counterBefore);
  assert.equal(state.vehicles[veh.id].status, 'Available');

  // 3. Finalize Draft with operationId retry test (duplicate click)
  const firstFin = processSaleInvoice(state, owner, {
    operationId: 'op_life_fin_once',
    draftId: created.id,
    branchId: DEFAULT_BRANCH_ID,
    customerId: customer.id,
    invoiceType: 'GST',
    invoiceSeries: 'GST',
    customInvoiceNumber: edited.invoiceNumber, // Ensure UI DRAFT-xxx does not stay as finalized number
    invoiceDate: '2026-12-03',
    paymentMethod: 'Bank',
    paidCashAmount: 0,
    paidBankAmount: 0,
    status: 'Finalized',
    items: [{ itemType: 'vehicle', itemId: veh.id, quantity: 1, unitPrice: 100000, gstInclusive: true }],
  });
  const secondFin = processSaleInvoice(state, owner, {
    operationId: 'op_life_fin_once',
    draftId: created.id,
    branchId: DEFAULT_BRANCH_ID,
    customerId: customer.id,
    invoiceType: 'GST',
    invoiceSeries: 'GST',
    invoiceDate: '2026-12-03',
    paymentMethod: 'Bank',
    paidCashAmount: 0,
    paidBankAmount: 0,
    status: 'Finalized',
    items: [{ itemType: 'vehicle', itemId: veh.id, quantity: 1, unitPrice: 100000, gstInclusive: true }],
  });

  assert.equal(secondFin.deduplicated, true);
  assert.equal(firstFin.invoice.id, created.id);
  assert.equal(firstFin.invoice.status, 'Finalized');
  assert.equal(firstFin.invoice.invoiceNumber.startsWith('DRAFT-'), false);
  assert.equal(firstFin.invoice.paidTotal, 100000);
  assert.equal(firstFin.invoice.balanceDue, 0);
  assert.equal(state.vehicles[veh.id].status, 'Sold');
  assert.equal(Object.keys(state.sales).length, 1);

  // 4. Attempting to re-edit or re-finalize an already Finalized invoice with a new operationId MUST fail
  assert.throws(
    () =>
      processSaleInvoice(state, owner, {
        operationId: 'op_life_reedit_fail',
        draftId: created.id,
        branchId: DEFAULT_BRANCH_ID,
        customerId: customer.id,
        invoiceType: 'GST',
        invoiceSeries: 'GST',
        invoiceDate: '2026-12-03',
        paymentMethod: 'Bank',
        paidCashAmount: 0,
        paidBankAmount: 0,
        status: 'Draft',
        items: [{ itemType: 'vehicle', itemId: veh.id, quantity: 1, unitPrice: 100000, gstInclusive: true }],
      }),
    /Only Draft invoices can be edited or finalized/
  );
});

test('Dealer stock lifecycle & commission preservation: dispatch -> draft -> edit -> finalize, and dispatch -> return, including 0 and ₹500 commission', () => {
  const { state, owner, supplier, customer } = setupCleanBusiness();
  const dealer1 = createParty(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    name: 'Smart Motors',
    category: 'Dealer',
    mobile: '9811111111',
    address: 'Thane West',
    openingBalance: 0,
  });
  const dealer2 = createParty(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    name: 'Metro EV Dealer',
    category: 'Dealer',
    mobile: '9822222222',
    address: 'Vashi',
    openingBalance: 0,
  });

  const veh1 = addVehicleRecord(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    brand: 'SmartEV',
    model: 'Runner',
    variant: 'DX',
    colour: 'Orange',
    chassisNumber: 'CH-DLR-01',
    motorNumber: 'MT-DLR-01',
    controllerNumber: 'CT-DLR-01',
    hsnCode: '87116010',
    purchaseCost: 9000,
    additionalLandedCost: 0,
    gstRate: 5,
    sellingPrice: 10500,
    purchaseDate: '2026-12-01',
    warrantyMonths: 36,
    supplierId: supplier.id,
    supplierName: supplier.name,
  });

  // 1. Dispatch veh1 with ₹500 commission to Smart Motors
  const { assignment: assign1 } = dispatchStockToDealer(state, owner, {
    operationId: 'op_dlr_disp_1',
    branchId: DEFAULT_BRANCH_ID,
    dealerId: dealer1.id,
    itemType: 'vehicle',
    itemId: veh1.id,
    quantity: 1,
    agreedPrice: 10500,
    commissionAmount: 500,
    dispatchDate: '2026-12-02',
  });
  assert.equal(state.vehicles[veh1.id].status, 'With Dealer');
  assert.equal(state.parties[dealer1.id].currentBalance, 0);

  // Expected commission = 500, Earned = 0, Paid = 0 before sale
  const summaryAfterDisp = computeDealerCommissionSummary(state, dealer1.id);
  assert.equal(summaryAfterDisp.heldUnits, 1);
  assert.equal(summaryAfterDisp.expectedCommission, 500);
  assert.equal(summaryAfterDisp.earnedCommission, 0);
  assert.equal(summaryAfterDisp.paidCommission, 0);

  // Prevent double dispatch to dealer2 or showroom customer sale while held
  assert.throws(
    () =>
      dispatchStockToDealer(state, owner, {
        operationId: 'op_dlr_disp_dup',
        branchId: DEFAULT_BRANCH_ID,
        dealerId: dealer2.id,
        itemType: 'vehicle',
        itemId: veh1.id,
        quantity: 1,
        agreedPrice: 10500,
        commissionAmount: 0,
        dispatchDate: '2026-12-02',
      }),
    /must be Available/
  );
  assert.throws(
    () =>
      processSaleInvoice(state, owner, {
        operationId: 'op_reg_on_held',
        branchId: DEFAULT_BRANCH_ID,
        customerId: customer.id,
        invoiceType: 'GST',
        invoiceDate: '2026-12-03',
        paymentMethod: 'Cash',
        paidCashAmount: 0,
        paidBankAmount: 0,
        status: 'Finalized',
        items: [{ itemType: 'vehicle', itemId: veh1.id, quantity: 1, unitPrice: 10500, gstInclusive: true }],
      }),
    /currently With Dealer/
  );

  // 2. Draft dealer invoice SM-2026-102 (₹10,500 total, ₹500 expected commission, ₹0 paid)
  const { invoice: dlrDraft } = processSaleInvoice(state, owner, {
    operationId: 'op_dlr_draft_1',
    branchId: DEFAULT_BRANCH_ID,
    customerId: dealer1.id,
    transactionType: 'DEALER_APPROVAL',
    invoiceType: 'NON_GST',
    customInvoiceNumber: 'SM-2026-102',
    invoiceDate: '2026-12-03',
    paymentMethod: 'Credit',
    paidCashAmount: 0,
    paidBankAmount: 0,
    dealerCommission: 500,
    status: 'Draft',
    items: [
      {
        itemType: 'vehicle',
        itemId: veh1.id,
        dealerAssignmentId: assign1.id,
        quantity: 1,
        unitPrice: 10500,
        gstInclusive: false,
      },
    ],
  });
  assert.equal(dlrDraft.status, 'Draft');
  assert.equal(dlrDraft.grandTotal, 10500);
  assert.equal(dlrDraft.dealerCommission, 500);
  assert.equal(dlrDraft.paidTotal, 0);
  assert.equal(dlrDraft.balanceDue, 10000); // 10,500 - 500 net collectible, ₹0 paid
  // Unit remains With Dealer and earned commission remains 0 during Draft
  assert.equal(state.vehicles[veh1.id].status, 'With Dealer');
  assert.equal(state.dealerAssignments[assign1.id].remainingQuantity, 1);
  assert.equal(state.parties[dealer1.id].currentBalance, 0);
  const summaryAfterDraft = computeDealerCommissionSummary(state, dealer1.id);
  assert.equal(summaryAfterDraft.expectedCommission, 500);
  assert.equal(summaryAfterDraft.earnedCommission, 0);

  // 3. Edit and finalize draft dealer invoice
  const { invoice: dlrFinal } = processSaleInvoice(state, owner, {
    operationId: 'op_dlr_fin_1',
    draftId: dlrDraft.id,
    branchId: DEFAULT_BRANCH_ID,
    customerId: dealer1.id,
    transactionType: 'DEALER_APPROVAL',
    invoiceType: 'NON_GST',
    invoiceDate: '2026-12-03',
    paymentMethod: 'Credit',
    paidCashAmount: 0,
    paidBankAmount: 0,
    dealerCommission: 500,
    status: 'Finalized',
    items: [
      {
        itemType: 'vehicle',
        itemId: veh1.id,
        dealerAssignmentId: assign1.id,
        quantity: 1,
        unitPrice: 10500,
        gstInclusive: false,
      },
    ],
  });
  assert.equal(dlrFinal.status, 'Finalized');
  assert.equal(state.vehicles[veh1.id].status, 'Sold');
  assert.equal(state.dealerAssignments[assign1.id].status, 'Sold');
  assert.equal(state.dealerAssignments[assign1.id].remainingQuantity, 0);
  assert.equal(state.parties[dealer1.id].currentBalance, 10000);
  const summaryAfterFin = computeDealerCommissionSummary(state, dealer1.id);
  assert.equal(summaryAfterFin.heldUnits, 0);
  assert.equal(summaryAfterFin.expectedCommission, 500);
  assert.equal(summaryAfterFin.earnedCommission, 500);

  // Prevent double finalization of the already sold vehicle
  assert.throws(
    () =>
      processSaleInvoice(state, owner, {
        operationId: 'op_dlr_fin_double',
        branchId: DEFAULT_BRANCH_ID,
        customerId: dealer1.id,
        transactionType: 'DEALER_APPROVAL',
        invoiceType: 'NON_GST',
        invoiceDate: '2026-12-03',
        paymentMethod: 'Credit',
        paidCashAmount: 0,
        paidBankAmount: 0,
        status: 'Finalized',
        items: [{ itemType: 'vehicle', itemId: veh1.id, quantity: 1, unitPrice: 10500 }],
      }),
    /not available/
  );

  // 4. Test zero-commission dispatch -> return restores showroom availability and clears commission
  const veh2 = addVehicleRecord(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    brand: 'SmartEV',
    model: 'Lite',
    variant: 'Base',
    colour: 'White',
    chassisNumber: 'CH-DLR-02',
    motorNumber: 'MT-DLR-02',
    controllerNumber: 'CT-DLR-02',
    hsnCode: '87116010',
    purchaseCost: 8500,
    additionalLandedCost: 0,
    gstRate: 5,
    sellingPrice: 10000,
    purchaseDate: '2026-12-01',
    warrantyMonths: 36,
    supplierId: supplier.id,
    supplierName: supplier.name,
  });
  const { assignment: assign2 } = dispatchStockToDealer(state, owner, {
    operationId: 'op_dlr_disp_2',
    branchId: DEFAULT_BRANCH_ID,
    dealerId: dealer2.id,
    itemType: 'vehicle',
    itemId: veh2.id,
    quantity: 1,
    agreedPrice: 10000,
    commissionAmount: 0,
    dispatchDate: '2026-12-02',
  });
  assert.equal(state.vehicles[veh2.id].status, 'With Dealer');
  returnDealerStock(state, owner, {
    operationId: 'op_dlr_ret_2',
    assignmentId: assign2.id,
    returnQuantity: 1,
    returnDate: '2026-12-03',
    reason: 'Unsold stock returned',
  });
  assert.equal(state.vehicles[veh2.id].status, 'Available');
  assert.equal(state.dealerAssignments[assign2.id].status, 'Returned');
  const d2Summary = computeDealerCommissionSummary(state, dealer2.id);
  assert.equal(d2Summary.expectedCommission, 0);
  assert.equal(d2Summary.earnedCommission, 0);
  assert.equal(d2Summary.heldUnits, 0);
});

test('Reports P&L respects date range boundaries (Nov 30 excluded from Dec 1-3) and user accounts never leak plain-text password or KYC on invoices', () => {
  const { state, owner, supplier, customer } = setupCleanBusiness();
  customer.aadhaarMasked = 'XXXX-XXXX-9012';
  customer.panMasked = 'ABCXX1234K';
  const part = addSparePartRecord(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    productCategory: 'Batteries',
    name: 'Battery Pack 48V',
    sku: 'BAT-48V-RPT',
    category: 'Batteries',
    brand: 'OEM',
    hsnCode: '85076000',
    unit: 'Piece',
    availableQty: 5,
    minStock: 1,
    purchasePrice: 5000,
    sellingPrice: 10000,
    gstRate: 5,
    supplierId: supplier.id,
    supplierName: supplier.name,
  });

  // Sale on 30 November
  processSaleInvoice(state, owner, {
    operationId: 'op_nov_30',
    branchId: DEFAULT_BRANCH_ID,
    customerId: customer.id,
    invoiceType: 'GST',
    invoiceDate: '2026-11-30',
    paymentMethod: 'Cash',
    paidCashAmount: 0,
    paidBankAmount: 0,
    status: 'Finalized',
    items: [{ itemType: 'spare_part', itemId: part.id, quantity: 1, unitPrice: 10000, gstInclusive: false }],
  });

  // Sale on 2 December
  const { invoice: decSale } = processSaleInvoice(state, owner, {
    operationId: 'op_dec_02',
    branchId: DEFAULT_BRANCH_ID,
    customerId: customer.id,
    invoiceType: 'GST',
    invoiceDate: '2026-12-02',
    paymentMethod: 'Cash',
    paidCashAmount: 0,
    paidBankAmount: 0,
    status: 'Finalized',
    items: [{ itemType: 'spare_part', itemId: part.id, quantity: 1, unitPrice: 10000, gstInclusive: false }],
  });

  const novDecTotalPnl = computeProfitAndLoss(state.journalEntries);
  const decOnlyPnl = computeProfitAndLoss(state.journalEntries, {
    from: '2026-12-01',
    to: '2026-12-03',
  });
  assert.equal(novDecTotalPnl.spareSales, 20000);
  assert.equal(decOnlyPnl.spareSales, 10000);
  assert.equal(isDateInRange('2026-11-30', '2026-12-01', '2026-12-03'), false);
  assert.equal(isDateInRange('2026-12-02T23:59:00Z', '2026-12-01', '2026-12-03'), true);
  assert.equal(formatDateIN('2026-12-01'), '01/12/2026');

  // Security check: plain-text issuedPassword stripped by sanitizeUserAccount
  const legacyAcc = { ...owner, issuedPassword: 'SecretPassword123' };
  const cleanedAcc = sanitizeUserAccount(legacyAcc);
  assert.equal('issuedPassword' in cleanedAcc, false);

  // Invoice PDF breakdown / document omits Aadhaar & PAN PII
  const pdfText = buildInvoicePdfDocument(decSale, state.profile).output();
  assert.equal(pdfText.includes('9012'), false);
  assert.equal(pdfText.includes('ABCXX1234K'), false);
  const breakdown = buildInvoiceDisplayBreakdown(decSale);
  assert.equal(breakdown.hsnRows.length > 0, true);
});

test('Deleting opening stock removes its value from Total Invested and Current Stock Value cleanly', () => {
  const state = createEmptyBusinessState();
  const owner = state.users['usr_owner_01'];
  const supplier = createParty(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    name: 'EV OEM',
    category: 'Supplier',
    mobile: '9800000011',
    address: 'Pune',
    openingBalance: 0,
  });

  const bike = addVehicleRecord(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    brand: 'Ampere',
    model: 'Nexus',
    variant: 'EX',
    colour: 'White',
    chassisNumber: 'CH-DEL-INV-01',
    motorNumber: 'MT-DEL-INV-01',
    controllerNumber: 'CT-DEL-INV-01',
    hsnCode: '87116010',
    purchaseCost: 90000,
    additionalLandedCost: 0,
    sellingPrice: 110000,
    gstRate: 5,
    supplierId: supplier.id,
    supplierName: supplier.name,
    purchaseDate: '2026-12-03',
    warrantyMonths: 36,
    isOpeningStock: true,
  });

  assert.equal(getInvestmentSummary(state).totalInvested, 90000);
  assert.equal(getStockValuation(state).totalStockValue, 90000);

  removeStockWithAuthorization(state, owner, {
    operationId: 'op_del_open_veh',
    branchId: DEFAULT_BRANCH_ID,
    itemType: 'vehicle',
    itemId: bike.id,
    quantity: 1,
    reason: 'Wrong Entry',
    description: 'Entered by mistake',
    date: '2026-12-03',
    ownerAuthorized: true,
    authorizedByUid: owner.uid,
    authorizedByEmail: owner.email,
  });

  assert.equal(getInvestmentSummary(state).totalInvested, 0);
  assert.equal(getStockValuation(state).totalStockValue, 0);
  assert.equal(computeTrialBalance(state.journalEntries).isBalanced, true);
});

test('Custom bill types (Import / Export) allocate independent prefixes, GST modes, and invoice headings', () => {
  const { state, owner, supplier, customer } = setupCleanBusiness();
  state.settings.customBillTypes = [
    { id: 'BT_IMPORT', name: 'Import', prefix: 'IMP/2026-27/', isGst: true, nextNumber: 1 },
    { id: 'BT_EXPORT', name: 'Export', prefix: 'EXP/2026-27/', isGst: false, nextNumber: 1 },
  ];

  const part = addSparePartRecord(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    productCategory: 'Batteries',
    name: 'LFP Battery 60V',
    sku: 'BAT-IMP-60V',
    category: 'Batteries',
    brand: 'OEM',
    hsnCode: '85076000',
    unit: 'Piece',
    availableQty: 10,
    minStock: 1,
    purchasePrice: 15000,
    sellingPrice: 20000,
    gstRate: 5,
    supplierId: supplier.id,
    supplierName: supplier.name,
  });

  assert.equal(getNextInvoiceNumberPreview(state, 'BT_IMPORT'), 'IMP/2026-27/001');
  assert.equal(getNextInvoiceNumberPreview(state, 'BT_EXPORT'), 'EXP/2026-27/001');

  const gstNextBefore = getNextInvoiceNumberPreview(state, 'GST');

  const { invoice: impInv } = processSaleInvoice(state, owner, {
    operationId: 'op_bt_imp_1',
    branchId: DEFAULT_BRANCH_ID,
    customerId: customer.id,
    invoiceType: 'GST',
    invoiceSeries: 'BT_IMPORT',
    invoiceDate: '2026-12-03',
    paymentMethod: 'Bank',
    paidCashAmount: 0,
    paidBankAmount: 0,
    status: 'Finalized',
    items: [{ itemType: 'spare_part', itemId: part.id, quantity: 1, unitPrice: 20000, gstInclusive: false }],
  });

  assert.equal(impInv.invoiceNumber, 'IMP/2026-27/001');
  assert.equal(impInv.invoiceSeries, 'BT_IMPORT');
  assert.equal(impInv.customBillTypeName, 'Import');
  assert.equal(impInv.invoiceType, 'GST');
  assert.equal(impInv.gstTotal, 1000);
  assert.equal(getInvoiceDocumentMeta(impInv).title, 'IMPORT — TAX INVOICE');
  assert.equal(getNextInvoiceNumberPreview(state, 'BT_IMPORT'), 'IMP/2026-27/002');
  assert.equal(getNextInvoiceNumberPreview(state, 'GST'), gstNextBefore);

  const { invoice: expInv } = processSaleInvoice(state, owner, {
    operationId: 'op_bt_exp_1',
    branchId: DEFAULT_BRANCH_ID,
    customerId: customer.id,
    invoiceType: 'GST', // Overridden by BT_EXPORT.isGst = false
    invoiceSeries: 'BT_EXPORT',
    invoiceDate: '2026-12-03',
    paymentMethod: 'Bank',
    paidCashAmount: 0,
    paidBankAmount: 0,
    status: 'Finalized',
    items: [{ itemType: 'spare_part', itemId: part.id, quantity: 1, unitPrice: 20000, gstInclusive: false }],
  });

  assert.equal(expInv.invoiceNumber, 'EXP/2026-27/001');
  assert.equal(expInv.customBillTypeName, 'Export');
  assert.equal(expInv.invoiceType, 'NON_GST');
  assert.equal(expInv.gstTotal, 0);
  assert.equal(getInvoiceDocumentMeta(expInv).title, 'EXPORT — BILL OF SUPPLY');
});
