import {
  DEFAULT_BRANCH_ID,
  DEFAULT_BUSINESS_ID,
  ROLE_DEFAULT_PERMISSIONS,
} from '../../constants';
import type { BusinessDatabaseState, UserAccount } from '../../types';
import { createParty, importOpeningBalances, processPurchase, processSaleInvoice, recordMoneyTransaction } from '../billing/engine';

function daysAgoISO(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function offsetDaysISO(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function createEmptyBusinessState(ownerEmail = 'owner@voltedge-ev.in'): BusinessDatabaseState {
  const now = Date.now();
  const ownerUser: UserAccount = {
    uid: 'usr_owner_01',
    businessId: DEFAULT_BUSINESS_ID,
    branchId: DEFAULT_BRANCH_ID,
    name: 'Rajesh Sharma',
    email: ownerEmail,
    mobile: '9820112233',
    role: 'owner',
    permissions: { ...ROLE_DEFAULT_PERMISSIONS.owner },
    status: 'active',
    maxConcurrentLogins: 3,
    isPlatformAdmin: true,
    subscription: {
      dealershipName: 'VoltEdge EV Motors (Pune Main)',
      planName: 'Enterprise Dealership ERP',
      billingCycle: 'Yearly',
      trialStartDate: daysAgoISO(45),
      trialEndDate: daysAgoISO(31),
      paymentPeriodStart: daysAgoISO(30),
      paymentPeriodEnd: offsetDaysISO(335),
      planAmount: 24000,
      amountPaid: 24000,
      amountDue: 0,
      status: 'Active',
      lastPaymentDate: daysAgoISO(30),
      notes: 'Annual plan paid via NEFT',
    },
    createdAt: now,
    updatedAt: now,
  };

  const managerUser: UserAccount = {
    uid: 'usr_manager_02',
    businessId: DEFAULT_BUSINESS_ID,
    branchId: DEFAULT_BRANCH_ID,
    name: 'Priya Nair',
    email: 'manager@voltedge-ev.in',
    mobile: '9820445566',
    role: 'manager',
    permissions: { ...ROLE_DEFAULT_PERMISSIONS.manager },
    status: 'active',
    maxConcurrentLogins: 2,
    subscription: {
      dealershipName: 'VoltEdge EV Motors (Showroom Ops)',
      planName: 'Staff Seat — Manager',
      billingCycle: 'Monthly',
      trialStartDate: daysAgoISO(20),
      trialEndDate: daysAgoISO(6),
      paymentPeriodStart: daysAgoISO(5),
      paymentPeriodEnd: offsetDaysISO(25),
      planAmount: 2500,
      amountPaid: 1000,
      amountDue: 1500,
      status: 'Payment Due',
      lastPaymentDate: daysAgoISO(5),
      notes: 'Balance ₹1,500 due this billing cycle',
    },
    createdAt: now,
    updatedAt: now,
  };

  const cashierUser: UserAccount = {
    uid: 'usr_cashier_03',
    businessId: DEFAULT_BUSINESS_ID,
    branchId: DEFAULT_BRANCH_ID,
    name: 'Vikram Patel',
    email: 'cashier@voltedge-ev.in',
    mobile: '9820778899',
    role: 'cashier',
    permissions: { ...ROLE_DEFAULT_PERMISSIONS.cashier },
    status: 'active',
    maxConcurrentLogins: 1,
    subscription: {
      dealershipName: 'VoltEdge EV Motors (Billing Desk)',
      planName: 'POS Counter License',
      billingCycle: 'Monthly',
      trialStartDate: daysAgoISO(4),
      trialEndDate: offsetDaysISO(10),
      paymentPeriodStart: offsetDaysISO(11),
      paymentPeriodEnd: offsetDaysISO(41),
      planAmount: 1500,
      amountPaid: 0,
      amountDue: 1500,
      status: 'Trial',
      notes: 'Single-terminal POS login limit enforced',
    },
    createdAt: now,
    updatedAt: now,
  };

  const accountantUser: UserAccount = {
    uid: 'usr_accountant_04',
    businessId: DEFAULT_BUSINESS_ID,
    branchId: DEFAULT_BRANCH_ID,
    name: 'Meera Kulkarni',
    email: 'accounts@voltedge-ev.in',
    mobile: '9820990011',
    role: 'accountant',
    permissions: { ...ROLE_DEFAULT_PERMISSIONS.accountant },
    status: 'active',
    maxConcurrentLogins: 2,
    subscription: {
      dealershipName: 'VoltEdge EV Motors (Accounts)',
      planName: 'CA & Reports Seat',
      billingCycle: 'Quarterly',
      trialStartDate: daysAgoISO(35),
      trialEndDate: daysAgoISO(21),
      paymentPeriodStart: daysAgoISO(20),
      paymentPeriodEnd: offsetDaysISO(70),
      planAmount: 6000,
      amountPaid: 6000,
      amountDue: 0,
      status: 'Active',
      lastPaymentDate: daysAgoISO(20),
    },
    createdAt: now,
    updatedAt: now,
  };

  return {
    profile: {
      id: DEFAULT_BUSINESS_ID,
      businessName: 'VoltEdge EV Motors',
      address: 'Plot 42, Auto Corridor, Baner Road, Pune, Maharashtra 411045',
      mobile: '+91 98201 12233',
      email: 'billing@voltedge-ev.in',
      gstin: '27AABCV4821K1Z5',
      state: 'Maharashtra',
      stateCode: '27',
      updatedAt: now,
      updatedBy: ownerUser.uid,
    },
    settings: {
      financialYear: '2026-27',
      currency: 'INR',
      gstInvoicePrefix: 'VE-GST-2627',
      nonGstInvoicePrefix: 'VE-NG-2627',
      purchasePrefix: 'VE-PUR-2627',
      defaultVehicleGstRate: 5,
      defaultSpareGstRate: 18,
      nextGstInvoiceNumber: 101,
      nextNonGstInvoiceNumber: 1,
      nextPurchaseNumber: 1,
      allowNegativeStock: false,
      updatedAt: now,
    },
    branches: {
      [DEFAULT_BRANCH_ID]: {
        id: DEFAULT_BRANCH_ID,
        businessId: DEFAULT_BUSINESS_ID,
        branchName: 'Pune Main Showroom',
        address: 'Plot 42, Auto Corridor, Baner Road, Pune 411045',
        contactNumber: '+91 98201 12233',
        gstin: '27AABCV4821K1Z5',
        state: 'Maharashtra',
        stateCode: '27',
        isPrimary: true,
        status: 'active',
        createdAt: now,
        updatedAt: now,
      },
    },
    users: {
      [ownerUser.uid]: ownerUser,
      [managerUser.uid]: managerUser,
      [cashierUser.uid]: cashierUser,
      [accountantUser.uid]: accountantUser,
    },
    vehicles: {},
    spareParts: {},
    stockMovements: {},
    parties: {},
    partyLedgers: {},
    purchases: {},
    sales: {},
    payments: {},
    journalEntries: {},
    dailyClosings: {},
    notifications: {},
    auditLogs: {},
    activeSessions: {},
    indexes: {
      chassisToVehicleId: {},
      motorToVehicleId: {},
      skuToSparePartId: {},
      operationIds: {},
    },
    isDemoData: false,
  };
}

/**
 * Generates a realistic, 100% accounting-balanced preview sandbox state
 * built entirely through the real transactional engines (zero hardcoded KPIs!).
 */
export function createDemoBusinessState(): BusinessDatabaseState {
  const state = createEmptyBusinessState();
  state.isDemoData = true;
  const owner = state.users['usr_owner_01'];
  const branchId = DEFAULT_BRANCH_ID;

  // 1. Opening Capital Cash & Bank + Initial EV Stock & Spare Parts via Opening Import
  importOpeningBalances(state, owner, {
    operationId: 'seed_opening_01',
    branchId,
    date: daysAgoISO(12),
    openingCash: 85000,
    openingBank: 640000,
    vehicles: [
      {
        brand: 'Ather',
        model: '450X',
        variant: '3.7 kWh Pro',
        colour: 'Space Grey',
        chassisNumber: 'MD9AE450X26P00101',
        motorNumber: 'MTR450X2600101',
        batterySerialNumber: 'BAT37K2600101',
        purchaseCost: 118000,
        sellingPrice: 138500,
      },
      {
        brand: 'Ather',
        model: 'Rizta',
        variant: 'Z 2.9 kWh',
        colour: 'Pangong Blue',
        chassisNumber: 'MD9AERZT26P00102',
        motorNumber: 'MTRRZT2600102',
        batterySerialNumber: 'BAT29K2600102',
        purchaseCost: 98000,
        sellingPrice: 114900,
      },
      {
        brand: 'TVS',
        model: 'iQube',
        variant: 'S 3.4 kWh',
        colour: 'Mercury Grey',
        chassisNumber: 'MD6TVIQB26P00103',
        motorNumber: 'MTRIQB2600103',
        batterySerialNumber: 'BAT34K2600103',
        purchaseCost: 104000,
        sellingPrice: 121500,
      },
      {
        brand: 'Bajaj',
        model: 'Chetak',
        variant: '3201 Premium',
        colour: 'Brooklyn Black',
        chassisNumber: 'MD2BJCHT26P00104',
        motorNumber: 'MTRCHT2600104',
        batterySerialNumber: 'BAT32K2600104',
        purchaseCost: 109000,
        sellingPrice: 126900,
      },
      {
        brand: 'Ola',
        model: 'S1 Pro',
        variant: 'Gen 2 4 kWh',
        colour: 'Stellar Blue',
        chassisNumber: 'MD8OLS1P26P00105',
        motorNumber: 'MTRS1P2600105',
        batterySerialNumber: 'BAT40K2600105',
        purchaseCost: 112000,
        sellingPrice: 129900,
      },
    ],
    spareParts: [
      {
        name: '750W Portable Smart EV Charger',
        sku: 'CHG-750W-PRO',
        category: 'Chargers',
        brand: 'Ather OEM',
        hsnCode: '85044090',
        gstRate: 18,
        unit: 'Piece',
        purchasePrice: 4200,
        sellingPrice: 5600,
        availableQty: 14,
        minStock: 5,
      },
      {
        name: 'Front Disc Brake Pad Set (Ceramic)',
        sku: 'BRK-DISC-FRT',
        category: 'Brakes',
        brand: 'Bosch EV',
        hsnCode: '87141090',
        gstRate: 18,
        unit: 'Set',
        purchasePrice: 380,
        sellingPrice: 620,
        availableQty: 4, // Triggers low stock alert!
        minStock: 8,
      },
      {
        name: 'Drive Belt Reinforced Kevlar',
        sku: 'BLT-KEV-450',
        category: 'Drivetrain',
        brand: 'Gates',
        hsnCode: '40103999',
        gstRate: 18,
        unit: 'Piece',
        purchasePrice: 1150,
        sellingPrice: 1650,
        availableQty: 12,
        minStock: 6,
      },
      {
        name: 'Side Stand Sensor Switch',
        sku: 'SNS-STND-02',
        category: 'Electrical',
        brand: 'Minda EV',
        hsnCode: '85365090',
        gstRate: 18,
        unit: 'Piece',
        purchasePrice: 290,
        sellingPrice: 480,
        availableQty: 3, // Low stock!
        minStock: 5,
      },
      {
        name: 'All-Weather Body Guard & Foot Mat Kit',
        sku: 'ACC-GRD-KIT',
        category: 'Accessories',
        brand: 'VoltGuard',
        hsnCode: '87141090',
        gstRate: 18,
        unit: 'Set',
        purchasePrice: 1400,
        sellingPrice: 2250,
        availableQty: 18,
        minStock: 5,
      },
      {
        name: 'Tubeless EV Tyre 90/90-12 Low Rolling',
        sku: 'TYR-9090-12',
        category: 'Tyres',
        brand: 'MRF Zapper EV',
        hsnCode: '40114020',
        gstRate: 18,
        unit: 'Piece',
        purchasePrice: 1280,
        sellingPrice: 1750,
        availableQty: 10,
        minStock: 4,
      },
    ],
  });

  // 2. Parties (Suppliers, Customers, Other)
  const supOem = createParty(state, owner, {
    branchId,
    name: 'Deccan EV Distributors Pvt Ltd',
    category: 'Supplier',
    mobile: '9822100450',
    address: 'MIDC Chakan Phase II, Pune, Maharashtra',
    gstin: '27AABCD8844M1Z2',
    state: 'Maharashtra',
    stateCode: '27',
    openingBalance: 0,
    notes: 'Primary EV wholesale distributor',
  });

  const supParts = createParty(state, owner, {
    branchId,
    name: 'Sahyadri Auto & EV Spares',
    category: 'Supplier',
    mobile: '9822300780',
    address: 'Nana Peth Auto Market, Pune, Maharashtra',
    gstin: '27AABCS5512P1Z9',
    state: 'Maharashtra',
    stateCode: '27',
    openingBalance: 0,
    notes: 'Spare parts and accessories vendor',
  });

  const cust1 = createParty(state, owner, {
    branchId,
    name: 'Amit Deshmukh',
    category: 'Customer',
    mobile: '9850123456',
    address: 'Flat 402, Wakad Greens, Pune',
    state: 'Maharashtra',
    stateCode: '27',
    openingBalance: 0,
  });

  const cust2 = createParty(state, owner, {
    branchId,
    name: 'Sneha Joshi',
    category: 'Customer',
    mobile: '9850654321',
    address: '14, Kothrud Paud Road, Pune',
    state: 'Maharashtra',
    stateCode: '27',
    openingBalance: 0,
  });

  const custFleet = createParty(state, owner, {
    branchId,
    name: 'GreenMile Last-Mile Logistics',
    category: 'Customer',
    mobile: '9765001122',
    address: 'Hinjewadi Phase 1 IT Park, Pune',
    gstin: '27AABCG9090R1Z1',
    state: 'Maharashtra',
    stateCode: '27',
    openingBalance: 0,
    notes: 'B2B delivery fleet buyer',
  });

  const otherPartner = createParty(state, owner, {
    branchId,
    name: 'Suresh Kulkarni (Workshop Deposit)',
    category: 'Other',
    mobile: '9823009988',
    address: 'Baner Commercial Complex, Pune',
    state: 'Maharashtra',
    stateCode: '27',
    openingBalance: 0,
    notes: 'Short-term advances and deposits',
  });

  // 3. Record a real Purchase (adds 1 EV bike + spare parts on partial credit)
  const chargerPart = Object.values(state.spareParts).find((p) => p.sku === 'CHG-750W-PRO')!;
  const brakePart = Object.values(state.spareParts).find((p) => p.sku === 'BRK-DISC-FRT')!;
  const accPart = Object.values(state.spareParts).find((p) => p.sku === 'ACC-GRD-KIT')!;

  processPurchase(state, owner, {
    operationId: 'seed_purchase_01',
    branchId,
    supplierId: supOem.id,
    purchaseDate: daysAgoISO(5),
    invoiceRef: 'DECCAN-26-881',
    transportCharges: 2500,
    otherCharges: 0,
    paymentMethod: 'Partial',
    paidCashAmount: 0,
    paidBankAmount: 75000,
    status: 'Finalized',
    notes: 'Restock Ather 450S + Chargers',
    items: [
      {
        itemType: 'vehicle',
        quantity: 1,
        unitCost: 96000,
        gstRate: 5,
        hsnCode: '87116010',
        vehicleDetails: {
          brand: 'Ather',
          model: '450S',
          variant: '2.9 kWh Core',
          colour: 'Still White',
          chassisNumber: 'MD9AE450S26P00106',
          motorNumber: 'MTR450S2600106',
          batterySerialNumber: 'BAT29S2600106',
          sellingPrice: 112500,
          warrantyMonths: 36,
        },
      },
      {
        itemType: 'spare_part',
        sparePartId: chargerPart.id,
        quantity: 4,
        unitCost: 4300,
        gstRate: 18,
      },
    ],
  });

  // 4. Record real historical sales across the last few days + today
  const vehiclesList = Object.values(state.vehicles);
  const vSold1 = vehiclesList.find((v) => v.chassisNumber === 'MD9AE450X26P00101')!;
  const vSold2 = vehiclesList.find((v) => v.chassisNumber === 'MD6TVIQB26P00103')!;

  processSaleInvoice(state, owner, {
    operationId: 'seed_sale_01',
    branchId,
    customerId: cust1.id,
    invoiceType: 'GST',
    invoiceDate: daysAgoISO(3),
    paymentMethod: 'Partial',
    paidCashAmount: 25000,
    paidBankAmount: 100000,
    status: 'Finalized',
    notes: 'Customer took helmet & mat kit with 450X',
    items: [
      { itemType: 'vehicle', itemId: vSold1.id, quantity: 1 },
      { itemType: 'spare_part', itemId: accPart.id, quantity: 1 },
    ],
  });

  processSaleInvoice(state, owner, {
    operationId: 'seed_sale_02',
    branchId,
    customerId: custFleet.id,
    invoiceType: 'GST',
    invoiceDate: daysAgoISO(1),
    paymentMethod: 'Bank',
    paidCashAmount: 0,
    paidBankAmount: 0,
    status: 'Finalized',
    notes: 'Fleet delivery scooter + spare charger',
    items: [
      { itemType: 'vehicle', itemId: vSold2.id, quantity: 1 },
      { itemType: 'spare_part', itemId: chargerPart.id, quantity: 1 },
    ],
  });

  // Today's spare parts counter sale
  processSaleInvoice(state, owner, {
    operationId: 'seed_sale_03',
    branchId,
    customerId: cust2.id,
    invoiceType: 'GST',
    invoiceDate: daysAgoISO(0),
    paymentMethod: 'Cash',
    paidCashAmount: 0,
    paidBankAmount: 0,
    status: 'Finalized',
    notes: 'Periodic brake pad replacement & guard kit',
    items: [
      { itemType: 'spare_part', itemId: brakePart.id, quantity: 2 },
      { itemType: 'spare_part', itemId: accPart.id, quantity: 1 },
    ],
  });

  // 5. Expenses & Money Lent / Supplier Payment
  recordMoneyTransaction(state, owner, {
    operationId: 'seed_exp_01',
    branchId,
    date: daysAgoISO(2),
    category: 'Expense',
    mode: 'Bank',
    amount: 32000,
    expenseAccountCode: '5100',
    description: 'Monthly showroom rent (Baner Road)',
  });

  recordMoneyTransaction(state, owner, {
    operationId: 'seed_exp_02',
    branchId,
    date: daysAgoISO(0),
    category: 'Expense',
    mode: 'Cash',
    amount: 3450,
    expenseAccountCode: '5300',
    description: 'Showroom charging bay electricity bill',
  });

  recordMoneyTransaction(state, owner, {
    operationId: 'seed_lent_01',
    branchId,
    date: daysAgoISO(4),
    category: 'Money Lent',
    mode: 'Cash',
    amount: 15000,
    partyId: otherPartner.id,
    description: 'Refundable workshop bay advance',
  });

  // Keep supplier supParts referenced cleanly
  void supParts;

  return state;
}
