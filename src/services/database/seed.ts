import {
  DEFAULT_BRANCH_ID,
  DEFAULT_BUSINESS_ID,
  ROLE_DEFAULT_PERMISSIONS,
} from '../../constants';
import type { BusinessDatabaseState, UserAccount } from '../../types';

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

export function createEmptyBusinessState(ownerEmail = 'admin@drona.in'): BusinessDatabaseState {
  const now = Date.now();
  const ownerUser: UserAccount = {
    uid: 'usr_owner_01',
    businessId: DEFAULT_BUSINESS_ID,
    branchId: DEFAULT_BRANCH_ID,
    name: 'Admin',
    email: ownerEmail,
    mobile: '9820112233',
    role: 'owner',
    permissions: { ...ROLE_DEFAULT_PERMISSIONS.owner },
    status: 'active',
    maxConcurrentLogins: 5,
    isPlatformAdmin: true,
    subscription: {
      dealershipName: 'Drona EV Motors',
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
      notes: 'Super Admin Account',
    },
    createdAt: now,
    updatedAt: now,
  };

  return {
    profile: {
      id: DEFAULT_BUSINESS_ID,
      businessName: 'Drona EV Motors',
      address: 'Plot 42, Auto Corridor, Baner Road, Pune, Maharashtra 411045',
      mobile: '+91 98201 12233',
      email: ownerEmail,
      gstin: '27AABCV4821K1Z5',
      state: 'Maharashtra',
      stateCode: '27',
      updatedAt: now,
      updatedBy: ownerUser.uid,
    },
    settings: {
      financialYear: '2026-27',
      currency: 'INR',
      gstInvoicePrefix: 'DR-GST-2627',
      nonGstInvoicePrefix: 'DR-NG-2627',
      purchasePrefix: 'DR-PUR-2627',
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
 * Returns clean empty business state with single admin user (no dummy data)
 */
export function createDemoBusinessState(): BusinessDatabaseState {
  return createEmptyBusinessState('admin@drona.in');
}
