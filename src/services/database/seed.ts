import {
  DEFAULT_BRANCH_ID,
  DEFAULT_BUSINESS_ID,
  ROLE_DEFAULT_PERMISSIONS,
} from '../../constants';
import type { BusinessDatabaseState, UserAccount } from '../../types';

export function createEmptyBusinessState(ownerEmail = 'admin@drona.in'): BusinessDatabaseState {
  const now = Date.now();
  const ownerUser: UserAccount = {
    uid: 'usr_owner_01',
    businessId: DEFAULT_BUSINESS_ID,
    branchId: DEFAULT_BRANCH_ID,
    name: 'Admin',
    email: ownerEmail,
    role: 'owner',
    permissions: { ...ROLE_DEFAULT_PERMISSIONS.owner },
    status: 'active',
    maxConcurrentLogins: 5,
    isPlatformAdmin: true,
    createdAt: now,
    updatedAt: now,
  };

  return {
    profile: {
      id: DEFAULT_BUSINESS_ID,
      businessName: 'Drona EV Motors',
      address: '',
      mobile: '',
      email: ownerEmail,
      gstin: '',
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
        branchName: 'Main Showroom',
        address: '',
        contactNumber: '',
        gstin: '',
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
    subscriptionPaymentRequests: {},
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
