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
      proprietorName: 'Drona EV Proprietor',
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
      gstInvoicePrefix: 'GST/2026-27/',
      nonGstInvoicePrefix: 'NG/2026-27/',
      ownerNonGstPrefix: 'OWN/2026-27/',
      purchasePrefix: 'PUR/2026-27/',
      creditNotePrefix: 'CN/2026-27/',
      defaultVehicleGstRate: 5,
      defaultSpareGstRate: 18,
      nextGstInvoiceNumber: 1,
      nextNonGstInvoiceNumber: 1,
      nextOwnerNonGstInvoiceNumber: 1,
      nextPurchaseNumber: 1,
      nextCreditNoteNumber: 1,
      seriesCounters: {
        '2026-27': {
          GST: 1,
          NON_GST: 1,
          OWNER_NON_GST: 1,
        },
      },
      allowNegativeStock: false,
      ownerAuthConfigured: false,
      schemaVersion: 2,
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
    stockLots: {},
    stockMovements: {},
    stockAdjustments: {},
    parties: {},
    customerKyc: {},
    partyLedgers: {},
    purchases: {},
    sales: {},
    creditNotes: {},
    dealerAssignments: {},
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
      invoiceNumbers: {},
      operationIds: {},
    },
    isDemoData: false,
  };
}

/**
 * Creates a completely fresh, zeroed-out isolated dealership database state ("0000 in everything")
 * for a newly provisioned customer owner account.
 */
export function createCustomerBusinessState(params: {
  businessId: string;
  dealershipName: string;
  ownerUser: UserAccount;
}): BusinessDatabaseState {
  const now = Date.now();
  const base = createEmptyBusinessState(params.ownerUser.email);
  const isolatedOwner: UserAccount = {
    ...params.ownerUser,
    businessId: params.businessId,
    branchId: DEFAULT_BRANCH_ID,
    role: 'owner',
    permissions: { ...ROLE_DEFAULT_PERMISSIONS.owner },
    isPlatformAdmin: false,
  };

  return {
    ...base,
    profile: {
      id: params.businessId,
      businessName: params.dealershipName || params.ownerUser.name,
      proprietorName: params.ownerUser.name,
      address: '',
      mobile: params.ownerUser.mobile || '',
      email: params.ownerUser.email,
      gstin: '',
      state: 'Maharashtra',
      stateCode: '27',
      updatedAt: now,
      updatedBy: isolatedOwner.uid,
    },
    branches: {
      [DEFAULT_BRANCH_ID]: {
        ...base.branches[DEFAULT_BRANCH_ID],
        businessId: params.businessId,
        contactNumber: params.ownerUser.mobile || '',
        createdAt: now,
        updatedAt: now,
      },
    },
    users: {
      [isolatedOwner.uid]: isolatedOwner,
    },
    vehicles: {},
    spareParts: {},
    stockLots: {},
    stockMovements: {},
    stockAdjustments: {},
    parties: {},
    customerKyc: {},
    partyLedgers: {},
    purchases: {},
    sales: {},
    creditNotes: {},
    dealerAssignments: {},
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
      invoiceNumbers: {},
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
