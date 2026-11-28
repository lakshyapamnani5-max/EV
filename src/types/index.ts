export type UserRole =
  | 'owner'
  | 'manager'
  | 'accountant'
  | 'sales_executive'
  | 'inventory_manager'
  | 'cashier';

export type ModuleKey =
  | 'dashboard'
  | 'billing'
  | 'stock'
  | 'purchases'
  | 'parties'
  | 'money'
  | 'reports'
  | 'settings';

export type RecordStatus = 'active' | 'inactive' | 'archived';

export interface BaseRecord {
  id: string;
  businessId: string;
  branchId: string;
  createdAt: number;
  updatedAt: number;
  createdBy: string;
  updatedBy: string;
  status: string;
}

export interface BusinessProfile {
  id: string;
  businessName: string;
  logoUrl?: string;
  address: string;
  mobile: string;
  email: string;
  gstin: string;
  state: string;
  stateCode: string;
  updatedAt: number;
  updatedBy: string;
}

export interface BranchRecord {
  id: string;
  businessId: string;
  branchName: string;
  address: string;
  contactNumber: string;
  gstin: string;
  state: string;
  stateCode: string;
  isPrimary: boolean;
  status: RecordStatus;
  createdAt: number;
  updatedAt: number;
}

export interface FinancialSettings {
  financialYear: string;
  currency: 'INR';
  gstInvoicePrefix: string;
  nonGstInvoicePrefix: string;
  purchasePrefix: string;
  defaultVehicleGstRate: number;
  defaultSpareGstRate: number;
  nextGstInvoiceNumber: number;
  nextNonGstInvoiceNumber: number;
  nextPurchaseNumber: number;
  allowNegativeStock: boolean;
  updatedAt: number;
}

export type SubscriptionCycle = 'Monthly' | 'Quarterly' | 'Yearly';

export type SubscriptionStatus = 'Trial' | 'Active' | 'Payment Due' | 'Suspended' | 'Expired';

export interface SubscriptionPaymentRecord {
  id: string;
  date: string; // YYYY-MM-DD
  amount: number;
  billingCycle: SubscriptionCycle;
  method: string;
  reference?: string;
  recordedBy: string;
}

export interface AdminUpiConfig {
  upiId: string;
  payeeName: string;
  updatedAt: number;
  updatedBy?: string;
}

export type SubscriptionPaymentApprovalStatus = 'Pending' | 'Approved' | 'Rejected';

export interface SubscriptionPaymentRequest {
  id: string;
  uid: string;
  email: string;
  dealershipName: string;
  billingCycle: SubscriptionCycle;
  amount: number;
  upiId: string;
  utrReference: string;
  paymentMethod: string;
  submittedAt: number;
  submittedDate: string; // YYYY-MM-DD
  status: SubscriptionPaymentApprovalStatus;
  reviewedAt?: number;
  reviewedBy?: string;
  rejectionReason?: string;
}

export interface AccountSubscription {
  dealershipName: string;
  planName: string;
  billingCycle: SubscriptionCycle;
  trialStartDate: string; // YYYY-MM-DD
  trialEndDate: string; // YYYY-MM-DD
  paymentPeriodStart: string; // YYYY-MM-DD
  paymentPeriodEnd: string; // YYYY-MM-DD
  yearlyPrice?: number;
  quarterlyPrice?: number;
  monthlyPrice?: number;
  planAmount: number;
  amountPaid: number;
  amountDue: number;
  status: SubscriptionStatus;
  lastPaymentDate?: string;
  paymentHistory?: SubscriptionPaymentRecord[];
  notes?: string;
}

export interface ActiveLoginSession {
  sessionId: string;
  uid: string;
  deviceLabel: string;
  createdAt: number;
  lastSeenAt: number;
}

export interface UserAccount {
  uid: string;
  businessId: string;
  branchId: string;
  name: string;
  email: string;
  mobile?: string;
  role: UserRole;
  permissions: Record<ModuleKey, boolean>;
  status: 'active' | 'inactive';
  maxConcurrentLogins: number;
  issuedPassword?: string;
  subscription?: AccountSubscription;
  isPlatformAdmin?: boolean;
  createdAt: number;
  updatedAt: number;
  lastLoginAt?: number;
}

export type VehicleStatus =
  | 'Available'
  | 'Reserved'
  | 'Sold'
  | 'In Transit'
  | 'Returned';

export interface VehicleRecord extends BaseRecord {
  brand: string;
  model: string;
  variant: string;
  colour: string;
  chassisNumber?: string;
  motorNumber?: string;
  batterySerialNumber?: string;
  purchaseCost: number;
  additionalLandedCost: number;
  totalCost: number;
  sellingPrice: number;
  hsnCode: string;
  gstRate: number;
  supplierId: string;
  supplierName: string;
  purchaseDate: string;
  warrantyMonths: number;
  status: VehicleStatus;
  soldInvoiceId?: string;
  soldDate?: string;
}

export type SparePartUnit = 'Piece' | 'Set' | 'Box' | 'Pair' | 'Litre' | 'Meter';

export interface SparePartRecord extends BaseRecord {
  name: string;
  sku: string;
  barcode?: string;
  category: string;
  brand: string;
  hsnCode: string;
  gstRate: number;
  unit: SparePartUnit;
  boxQuantity?: number;
  purchasePrice: number; // weighted-average cost
  lastPurchasePrice: number;
  sellingPrice: number;
  availableQty: number;
  minStock: number;
  supplierId?: string;
  supplierName?: string;
  status: RecordStatus;
}

export type StockMovementType =
  | 'OPENING'
  | 'PURCHASE'
  | 'PURCHASE_RETURN'
  | 'SALE'
  | 'SALE_CANCEL'
  | 'SALE_RETURN'
  | 'DAMAGE_ADJUSTMENT'
  | 'TRANSFER';

export interface StockMovementRecord extends BaseRecord {
  itemType: 'vehicle' | 'spare_part';
  itemId: string;
  itemName: string;
  skuOrChassis: string;
  movementType: StockMovementType;
  quantityChange: number;
  unitCost: number;
  totalValue: number;
  balanceAfter: number;
  referenceType: 'purchase' | 'sale' | 'opening' | 'adjustment';
  referenceId: string;
  referenceNumber: string;
  date: string;
  notes?: string;
}

export type PartyCategory = 'Customer' | 'Supplier' | 'Both' | 'Other';

export interface PartyRecord extends BaseRecord {
  name: string;
  category: PartyCategory;
  mobile: string;
  address: string;
  gstin?: string;
  state?: string;
  stateCode?: string;
  openingBalance: number; // positive = party owes business (receivable), negative = business owes party (payable)
  currentBalance: number;
  notes?: string;
  status: RecordStatus;
}

export interface PartyLedgerEntry extends BaseRecord {
  partyId: string;
  partyName: string;
  date: string;
  entryType:
    | 'OPENING'
    | 'SALE'
    | 'SALE_CANCEL'
    | 'SALE_RETURN'
    | 'PURCHASE'
    | 'PURCHASE_RETURN'
    | 'PAYMENT_IN'
    | 'PAYMENT_OUT'
    | 'MONEY_LENT'
    | 'MONEY_BORROWED'
    | 'ADVANCE_RECEIVED'
    | 'ADVANCE_PAID';
  referenceId: string;
  referenceNumber: string;
  description: string;
  /** Positive increases what party owes us; negative increases what we owe party */
  amountDelta: number;
  runningBalance: number;
}

export type PaymentMethod = 'Cash' | 'Bank' | 'UPI' | 'Card' | 'Credit' | 'Partial';

export interface PurchaseLineItem {
  id: string;
  itemType: 'vehicle' | 'spare_part';
  sparePartId?: string;
  name: string;
  sku?: string;
  hsnCode: string;
  quantity: number;
  unitCost: number;
  discount: number;
  gstRate: number;
  taxableAmount: number;
  gstAmount: number;
  lineTotal: number;
  // For new EV bike intake inside purchase
  vehicleDetails?: {
    brand: string;
    model: string;
    variant: string;
    colour: string;
    chassisNumber?: string;
    motorNumber?: string;
    batterySerialNumber?: string;
    sellingPrice: number;
    warrantyMonths: number;
  };
}

export interface PurchaseRecord extends BaseRecord {
  purchaseNumber: string;
  supplierId: string;
  supplierName: string;
  supplierGstin?: string;
  purchaseDate: string;
  invoiceRef?: string;
  items: PurchaseLineItem[];
  subtotal: number;
  discountTotal: number;
  gstTotal: number;
  transportCharges: number;
  otherCharges: number;
  grandTotal: number;
  paymentMethod: PaymentMethod;
  paidCashAmount: number;
  paidBankAmount: number;
  paidTotal: number;
  balanceDue: number;
  status: 'Draft' | 'Finalized' | 'Returned';
  operationId: string;
  notes?: string;
}

export interface SaleLineItem {
  id: string;
  itemType: 'vehicle' | 'spare_part';
  itemId: string;
  name: string;
  skuOrChassis: string;
  motorNumber?: string;
  batterySerialNumber?: string;
  hsnCode: string;
  quantity: number;
  unitPrice: number;
  unitCost: number;
  discount: number;
  gstRate: number;
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  gstAmount: number;
  lineTotal: number;
}

export interface SaleInvoiceRecord extends BaseRecord {
  invoiceNumber: string;
  invoiceType: 'GST' | 'NON_GST';
  invoiceDate: string;
  customerId: string;
  customerName: string;
  customerMobile: string;
  customerAddress: string;
  customerGstin?: string;
  isInterState: boolean;
  items: SaleLineItem[];
  subtotal: number;
  discountTotal: number;
  taxableTotal: number;
  cgstTotal: number;
  sgstTotal: number;
  igstTotal: number;
  gstTotal: number;
  grandTotal: number;
  totalCostOfGoods: number;
  grossProfit: number;
  paymentMethod: PaymentMethod;
  paidCashAmount: number;
  paidBankAmount: number;
  paidTotal: number;
  balanceDue: number;
  status: 'Draft' | 'Finalized' | 'Cancelled' | 'Returned';
  operationId: string;
  cancelReason?: string;
  cancelledAt?: number;
  notes?: string;
}

export type MoneyCategory =
  | 'Customer Payment'
  | 'Supplier Payment'
  | 'Expense'
  | 'Money Lent'
  | 'Money Borrowed'
  | 'Advance Paid'
  | 'Advance Received'
  | 'Capital Introduced'
  | 'Owner Withdrawal'
  | 'Cash to Bank'
  | 'Bank to Cash'
  | 'Other Receipt'
  | 'Other Payment'
  | 'Cash Reconciliation';

export type ExpenseAccountCode =
  | '5100' // Rent
  | '5200' // Salaries
  | '5300' // Electricity
  | '5400' // Transport
  | '5500' // Repairs
  | '5600'; // Other Expenses

export interface PaymentTransactionRecord extends BaseRecord {
  referenceNumber: string;
  date: string;
  direction: 'IN' | 'OUT' | 'TRANSFER';
  category: MoneyCategory;
  mode: 'Cash' | 'Bank' | 'UPI' | 'Card';
  amount: number;
  partyId?: string;
  partyName?: string;
  linkedInvoiceId?: string;
  linkedPurchaseId?: string;
  expenseAccountCode?: ExpenseAccountCode;
  description: string;
  operationId: string;
}

export interface AccountDefinition {
  code: string;
  name: string;
  type: 'Asset' | 'Liability' | 'Income' | 'Expense' | 'Equity';
}

export interface JournalLine {
  accountCode: string;
  accountName: string;
  debit: number;
  credit: number;
}

export interface JournalEntryRecord extends BaseRecord {
  voucherNumber: string;
  date: string;
  sourceType:
    | 'OPENING'
    | 'SALE'
    | 'SALE_CANCEL'
    | 'SALE_RETURN'
    | 'PURCHASE'
    | 'PURCHASE_RETURN'
    | 'PAYMENT'
    | 'RECONCILIATION'
    | 'STOCK_ADJUSTMENT';
  sourceId: string;
  narration: string;
  lines: JournalLine[];
  totalDebit: number;
  totalCredit: number;
  isReversal?: boolean;
  reversesEntryId?: string;
  operationId: string;
}

export interface DailyClosingRecord extends BaseRecord {
  date: string;
  systemCashBalance: number;
  actualPhysicalCash: number;
  cashDifference: number;
  systemBankBalance: number;
  verifiedBankBalance: number;
  bankDifference: number;
  dailySalesTotal: number;
  dailyPurchasesTotal: number;
  dailyExpensesTotal: number;
  moneyReceivedTotal: number;
  moneyPaidTotal: number;
  explanation?: string;
  reconciliationEntryId?: string;
  closedByName: string;
}

export interface NotificationRecord {
  id: string;
  businessId: string;
  branchId: string;
  title: string;
  message: string;
  severity: 'info' | 'warning' | 'danger' | 'success';
  read: boolean;
  createdAt: number;
}

export interface AuditLogRecord {
  id: string;
  businessId: string;
  branchId: string;
  action: string;
  entityType: string;
  entityId: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
  summary: string;
  createdAt: number;
}

export interface BusinessDatabaseState {
  profile: BusinessProfile;
  settings: FinancialSettings;
  branches: Record<string, BranchRecord>;
  users: Record<string, UserAccount>;
  vehicles: Record<string, VehicleRecord>;
  spareParts: Record<string, SparePartRecord>;
  stockMovements: Record<string, StockMovementRecord>;
  parties: Record<string, PartyRecord>;
  partyLedgers: Record<string, PartyLedgerEntry>;
  purchases: Record<string, PurchaseRecord>;
  sales: Record<string, SaleInvoiceRecord>;
  payments: Record<string, PaymentTransactionRecord>;
  journalEntries: Record<string, JournalEntryRecord>;
  dailyClosings: Record<string, DailyClosingRecord>;
  notifications: Record<string, NotificationRecord>;
  auditLogs: Record<string, AuditLogRecord>;
  activeSessions?: Record<string, Record<string, ActiveLoginSession>>;
  adminUpiConfig?: AdminUpiConfig;
  subscriptionPaymentRequests?: Record<string, SubscriptionPaymentRequest>;
  // Lookup & Idempotency indexes mirroring RTDB architecture
  indexes: {
    chassisToVehicleId: Record<string, string>;
    motorToVehicleId: Record<string, string>;
    skuToSparePartId: Record<string, string>;
    operationIds: Record<string, { status: 'COMMITTED' | 'FAILED'; resultId?: string; timestamp: number }>;
  };
  isDemoData: boolean;
}
