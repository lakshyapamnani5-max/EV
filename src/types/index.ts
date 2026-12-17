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
  proprietorName?: string;
  logoUrl?: string;
  address: string;
  mobile: string;
  email: string;
  gstin: string;
  state: string;
  stateCode: string;
  bankName?: string;
  bankAccountNumber?: string;
  bankBranchIfsc?: string;
  invoiceDeclaration?: string;
  invoiceFooterNote?: string;
  defaultWarrantyText?: string;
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

export interface CustomBillType {
  id: string;
  name: string;
  prefix: string;
  isGst: boolean;
  nextNumber?: number;
}

export type InvoiceSeriesType = 'GST' | 'NON_GST' | 'OWNER_NON_GST' | (string & {});

export interface FinancialSettings {
  financialYear: string;
  currency: 'INR';
  gstInvoicePrefix: string;
  nonGstInvoicePrefix: string;
  ownerNonGstPrefix?: string;
  customBillTypes?: CustomBillType[];
  purchasePrefix: string;
  creditNotePrefix?: string;
  defaultVehicleGstRate: number;
  defaultSpareGstRate: number;
  nextGstInvoiceNumber: number;
  nextNonGstInvoiceNumber: number;
  nextOwnerNonGstInvoiceNumber?: number;
  nextPurchaseNumber: number;
  nextCreditNoteNumber?: number;
  seriesCounters?: Record<string, Record<string, number>>;
  allowNegativeStock: boolean;
  ownerAuthConfigured?: boolean;
  schemaVersion?: number;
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
  subscription?: AccountSubscription;
  isPlatformAdmin?: boolean;
  createdAt: number;
  updatedAt: number;
  lastLoginAt?: number;
}

export type StockCategory =
  | 'Electric Vehicles'
  | 'Batteries'
  | 'Chargers'
  | 'Spare Parts'
  | 'Others';

export type VehicleStatus =
  | 'Available'
  | 'With Dealer'
  | 'Reserved'
  | 'Sold'
  | 'In Transit'
  | 'Returned'
  | 'Removed';

export interface VehicleRecord extends BaseRecord {
  brand: string;
  model: string;
  variant: string;
  colour: string;
  chassisNumber?: string;
  motorNumber?: string;
  controllerNumber?: string;
  batterySerialNumber?: string;
  chargerSerialNumber?: string;
  purchaseCost: number;
  additionalLandedCost: number;
  totalCost: number;
  sellingPrice: number;
  hsnCode: string;
  gstRate: number;
  gstInclusive?: boolean;
  supplierId: string;
  supplierName: string;
  purchaseDate: string;
  purchaseId?: string;
  warrantyMonths: number;
  status: VehicleStatus;
  assignedDealerId?: string;
  assignedDealerName?: string;
  dealerDispatchedDate?: string;
  dealerAgreedPrice?: number;
  soldInvoiceId?: string;
  soldDate?: string;
  removedReason?: string;
  removedDescription?: string;
  removedAt?: number;
  removedBy?: string;
}

export type SparePartUnit = 'Piece' | 'Set' | 'Box' | 'Pair' | 'Litre' | 'Meter';

export interface SparePartRecord extends BaseRecord {
  productCategory?: Exclude<StockCategory, 'Electric Vehicles'>;
  name: string;
  sku: string;
  barcode?: string;
  category: string;
  brand: string;
  model?: string;
  serialNumber?: string;
  description?: string;
  hsnCode: string;
  gstRate: number;
  unit: SparePartUnit;
  boxQuantity?: number;
  purchasePrice: number; // weighted-average cost
  lastPurchasePrice: number;
  sellingPrice: number;
  availableQty: number;
  withDealerQty?: number;
  minStock: number;
  isBulkValue?: boolean;
  supplierId?: string;
  supplierName?: string;
  status: RecordStatus;
}

/**
 * Individual purchase batch / stock lot so identical products bought in different
 * transactions retain their own purchase price & GST rate (e.g., 5% vs 18%).
 */
export interface StockLotRecord extends BaseRecord {
  itemId: string; // spareParts[id]
  productCategory: Exclude<StockCategory, 'Electric Vehicles'>;
  itemName: string;
  sku: string;
  brand: string;
  model?: string;
  serialNumber?: string;
  hsnCode: string;
  purchaseId?: string;
  purchaseNumber?: string;
  purchaseDate: string;
  supplierId?: string;
  supplierName?: string;
  initialQty: number;
  availableQty: number;
  withDealerQty: number;
  purchasePrice: number; // taxable unit cost
  sellingPrice: number;
  gstRate: number;
  gstInclusive: boolean;
  status: 'active' | 'exhausted' | 'archived';
}

export type StockMovementType =
  | 'OPENING'
  | 'PURCHASE'
  | 'PURCHASE_RETURN'
  | 'SALE'
  | 'SALE_CANCEL'
  | 'SALE_RETURN'
  | 'CREDIT_NOTE_RETURN'
  | 'DEALER_DISPATCH'
  | 'DEALER_RETURN'
  | 'DEALER_SALE'
  | 'DAMAGE_ADJUSTMENT'
  | 'STOCK_REMOVAL'
  | 'TRANSFER';

export interface StockMovementRecord extends BaseRecord {
  itemType: 'vehicle' | 'spare_part';
  itemId: string;
  lotId?: string;
  itemName: string;
  skuOrChassis: string;
  movementType: StockMovementType;
  quantityChange: number;
  unitCost: number;
  totalValue: number;
  balanceAfter: number;
  referenceType: 'purchase' | 'sale' | 'opening' | 'adjustment' | 'dealer' | 'credit_note';
  referenceId: string;
  referenceNumber: string;
  date: string;
  notes?: string;
}

export type StockRemovalReason =
  | 'Defective'
  | 'Damaged'
  | 'Missing'
  | 'Warranty Claim'
  | 'Wrong Entry'
  | 'Other';

export interface StockAdjustmentRecord extends BaseRecord {
  itemType: 'vehicle' | 'spare_part';
  itemId: string;
  lotId?: string;
  itemName: string;
  skuOrChassis: string;
  quantity: number;
  unitCost: number;
  totalValue: number;
  reason: StockRemovalReason;
  description: string;
  date: string;
  authorizedByUid: string;
  authorizedByEmail: string;
  movementId: string;
  journalEntryId?: string;
  operationId: string;
}

export type PartyCategory = 'Customer' | 'Supplier' | 'Dealer' | 'Both' | 'Other';

export interface PartyRecord extends BaseRecord {
  name: string;
  category: PartyCategory;
  mobile: string;
  address: string;
  gstin?: string;
  aadhaarMasked?: string;
  panMasked?: string;
  hasKyc?: boolean;
  state?: string;
  stateCode?: string;
  openingBalance: number; // positive = party owes business (receivable), negative = business owes party (payable)
  currentBalance: number;
  notes?: string;
  status: RecordStatus;
}

/**
 * Isolated KYC node restricted in RTDB rules & server API to authorized personnel only.
 * Never printed on invoices by default or exposed in general reports.
 */
export interface CustomerKycRecord {
  partyId: string;
  aadhaarNumber?: string;
  panNumber?: string;
  updatedAt: number;
  updatedBy: string;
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
    | 'CREDIT_NOTE'
    | 'DEALER_DISPATCH'
    | 'DEALER_RETURN'
    | 'DEALER_SALE'
    | 'DEALER_COMMISSION'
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

export interface SparesParticularItem {
  id: string;
  particular: string;
  amount: number;
  gstRate?: number;
  linkedStockItemId?: string;
  linkedLotId?: string;
  quantity?: number;
  isStockManaged?: boolean;
}

export interface PurchaseAttachmentVersion {
  version: number;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  storagePath: string;
  downloadUrl: string;
  uploadedAt: number;
  uploadedBy: string;
  replacedAt?: number;
  replacedBy?: string;
}

export interface PurchaseAttachmentRecord {
  fileName: string;
  contentType: string;
  sizeBytes: number;
  storagePath: string;
  downloadUrl: string;
  uploadedAt: number;
  uploadedBy: string;
  version: number;
  history?: PurchaseAttachmentVersion[];
}

export interface PurchaseLineItem {
  id: string;
  itemType: 'vehicle' | 'spare_part';
  productCategory?: StockCategory;
  sparePartId?: string;
  lotId?: string;
  name: string;
  sku?: string;
  brand?: string;
  model?: string;
  serialNumber?: string;
  hsnCode: string;
  quantity: number;
  unitCost: number; // entered unit rate (inclusive or exclusive depending on gstInclusive)
  gstInclusive?: boolean;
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
    controllerNumber?: string;
    batterySerialNumber?: string;
    chargerSerialNumber?: string;
    sellingPrice: number;
    warrantyMonths: number;
  };
}

export interface PurchaseRecord extends BaseRecord {
  purchaseNumber: string;
  purchaseCategory?: StockCategory;
  supplierId: string;
  supplierName: string;
  supplierGstin?: string;
  purchaseDate: string;
  invoiceRef?: string;
  items: PurchaseLineItem[];
  sparesCombinedAmount?: number;
  sparesParticulars?: SparesParticularItem[];
  attachment?: PurchaseAttachmentRecord;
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
  productCategory?: StockCategory;
  itemId: string;
  lotId?: string;
  dealerAssignmentId?: string;
  name: string;
  skuOrChassis: string;
  motorNumber?: string;
  controllerNumber?: string;
  batterySerialNumber?: string;
  chargerSerialNumber?: string;
  hsnCode: string;
  quantity: number;
  unitPrice: number;
  gstInclusive?: boolean;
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

export type SaleTransactionType = 'REGULAR' | 'DEALER_APPROVAL';

export interface SaleInvoiceRecord extends BaseRecord {
  invoiceNumber: string;
  invoiceType: 'GST' | 'NON_GST';
  invoiceSeries?: InvoiceSeriesType;
  customBillTypeName?: string;
  transactionType?: SaleTransactionType;
  invoiceNumberOverridden?: boolean;
  invoiceDate: string;
  customerId: string;
  customerName: string;
  customerMobile: string;
  customerAddress: string;
  customerGstin?: string;
  dealerCommission?: number;
  isInterState: boolean;
  items: SaleLineItem[];
  sparesCombinedAmount?: number;
  sparesGstInclusive?: boolean;
  sparesGstRate?: number;
  sparesParticulars?: SparesParticularItem[];
  additionalParticulars?: string[];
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
  creditedAmount?: number;
  status: 'Draft' | 'Finalized' | 'Cancelled' | 'Returned';
  finalizedAt?: number;
  operationId: string;
  cancelReason?: string;
  cancelledAt?: number;
  notes?: string;
  deliveryNote?: string;
  deliveryNoteDate?: string;
  termsOfDelivery?: string;
  deliveryDescription?: string;
}

export type CreditNoteType =
  | 'Partial'
  | 'Full'
  | 'Sales Return'
  | 'Price Adjustment'
  | 'Discount Adjustment';

export interface CreditNoteRecord extends BaseRecord {
  creditNoteNumber: string;
  date: string;
  customerId: string;
  customerName: string;
  originalInvoiceId?: string;
  originalInvoiceNumber?: string;
  type: CreditNoteType;
  reason: string;
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  gstAmount: number;
  totalAmount: number;
  includesPhysicalReturn: boolean;
  returnedVehicleIds?: string[];
  returnedSpareItems?: Array<{ sparePartId: string; lotId?: string; quantity: number }>;
  refundAmount: number;
  refundMode?: 'None' | 'Cash' | 'Bank' | 'UPI' | 'Card';
  refundStatus: 'Not Applicable' | 'Pending' | 'Refunded';
  refundDate?: string;
  operationId: string;
}

export interface DealerStockAssignmentRecord extends BaseRecord {
  assignmentNumber: string;
  dealerId: string;
  dealerName: string;
  dispatchDate: string;
  itemType: 'vehicle' | 'spare_part';
  itemId: string;
  lotId?: string;
  itemName: string;
  skuOrChassis: string;
  motorNumber?: string;
  controllerNumber?: string;
  batterySerialNumber?: string;
  chargerSerialNumber?: string;
  productCategory?: StockCategory;
  quantity: number;
  soldQuantity: number;
  returnedQuantity: number;
  remainingQuantity: number;
  originalUnitCost: number;
  agreedPrice: number;
  commissionAmount: number;
  advanceReceived: number;
  advanceMode?: 'Cash' | 'Bank' | 'UPI' | 'Card';
  terms?: string;
  status: 'With Dealer' | 'Partially Sold' | 'Sold' | 'Returned';
  operationId: string;
}

export type MoneyCategory =
  | 'Customer Payment'
  | 'Supplier Payment'
  | 'Dealer Payment'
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
  | '5200' // Salary
  | '5300' // Electricity
  | '5400' // Transport
  | '5500' // Repair
  | '5510' // Office Expense
  | '5520' // Vehicle Maintenance
  | '5600'; // Other

export type ExpenseCategoryLabel =
  | 'Transport'
  | 'Rent'
  | 'Electricity'
  | 'Salary'
  | 'Repair'
  | 'Office Expense'
  | 'Vehicle Maintenance'
  | 'Other';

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
  linkedCreditNoteId?: string;
  expenseAccountCode?: ExpenseAccountCode;
  expenseCategory?: ExpenseCategoryLabel;
  reason?: string;
  authorizedByOwner?: boolean;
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
    | 'CREDIT_NOTE'
    | 'DEALER_DISPATCH'
    | 'DEALER_RETURN'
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
  stockLots: Record<string, StockLotRecord>;
  stockMovements: Record<string, StockMovementRecord>;
  stockAdjustments: Record<string, StockAdjustmentRecord>;
  parties: Record<string, PartyRecord>;
  customerKyc: Record<string, CustomerKycRecord>;
  partyLedgers: Record<string, PartyLedgerEntry>;
  purchases: Record<string, PurchaseRecord>;
  sales: Record<string, SaleInvoiceRecord>;
  creditNotes: Record<string, CreditNoteRecord>;
  dealerAssignments: Record<string, DealerStockAssignmentRecord>;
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
    invoiceNumbers?: Record<string, string>;
    operationIds: Record<string, { status: 'COMMITTED' | 'FAILED'; resultId?: string; timestamp: number }>;
  };
  isDemoData: boolean;
}
