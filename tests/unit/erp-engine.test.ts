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
  addCashAndBankBalances,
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
import { amountInWordsINR, formatDateIN, formatINR } from '../../src/utils/format';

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

  // 2. Add an EV bike with paymentMode: 'Cash' (₹60,000) -> Cash decreases by 60,000
  const bike1 = addVehicleRecord(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    brand: 'Revolt',
    model: 'RV400',
    variant: 'Standard',
    colour: 'Rebel Red',
    purchaseCost: 60000,
    additionalLandedCost: 0,
    sellingPrice: 85000,
    hsnCode: '87116010',
    gstRate: 5,
    supplierId: supplier.id,
    supplierName: supplier.name,
    purchaseDate: '2026-11-26',
    warrantyMonths: 24,
    paymentMode: 'Cash',
  });

  balances = getCashAndBankBalances(state);
  assert.equal(balances.cashInHand, 15000); // 75,000 - 60,000

  // 3. Add an EV bike with paymentMode: 'Bank' (₹70,000) -> Bank decreases by 70,000
  const bike2 = addVehicleRecord(state, owner, {
    branchId: DEFAULT_BRANCH_ID,
    brand: 'Ola',
    model: 'S1 Air',
    variant: 'Standard',
    colour: 'Stellar Blue',
    purchaseCost: 70000,
    additionalLandedCost: 0,
    sellingPrice: 95000,
    hsnCode: '87116010',
    gstRate: 5,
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


