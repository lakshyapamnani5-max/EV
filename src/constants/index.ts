import type { AccountDefinition, ModuleKey, UserRole } from '../types';

export const DEFAULT_BUSINESS_ID = 'biz_voltedge_main';
export const DEFAULT_BRANCH_ID = 'br_main_showroom';

export const SUPPORTED_GST_RATES = [5, 18] as const;

export const STOCK_CATEGORIES = [
  'Electric Vehicles',
  'Batteries',
  'Chargers',
  'Spare Parts',
  'Others',
] as const;

export const STOCK_REMOVAL_REASONS = [
  'Defective',
  'Damaged',
  'Missing',
  'Warranty Claim',
  'Wrong Entry',
  'Other',
] as const;

export const CHART_OF_ACCOUNTS: Record<string, AccountDefinition> = {
  // Assets (1xxx)
  '1001': { code: '1001', name: 'Cash in Hand', type: 'Asset' },
  '1002': { code: '1002', name: 'Bank Account', type: 'Asset' },
  '1100': { code: '1100', name: 'EV Vehicle Inventory', type: 'Asset' },
  '1110': { code: '1110', name: 'Spare Parts & Accessories Inventory', type: 'Asset' },
  '1120': { code: '1120', name: 'Inventory With Dealers', type: 'Asset' },
  '1200': { code: '1200', name: 'Customer & Dealer Receivables', type: 'Asset' },
  '1210': { code: '1210', name: 'Loans Receivable', type: 'Asset' },
  '1220': { code: '1220', name: 'Supplier Advances', type: 'Asset' },
  '1300': { code: '1300', name: 'Input GST Credit', type: 'Asset' },

  // Liabilities (2xxx)
  '2001': { code: '2001', name: 'Supplier Payables', type: 'Liability' },
  '2010': { code: '2010', name: 'Loans Payable', type: 'Liability' },
  '2020': { code: '2020', name: 'Customer & Dealer Advances', type: 'Liability' },
  '2100': { code: '2100', name: 'Output GST Payable', type: 'Liability' },

  // Equity (3xxx)
  '3001': { code: '3001', name: 'Owner Capital', type: 'Equity' },
  '3002': { code: '3002', name: 'Owner Drawings', type: 'Equity' },
  '3003': { code: '3003', name: 'Opening Balance Equity', type: 'Equity' },

  // Income (4xxx)
  '4001': { code: '4001', name: 'EV Vehicle Sales', type: 'Income' },
  '4002': { code: '4002', name: 'Spare Parts & Accessories Sales', type: 'Income' },
  '4010': { code: '4010', name: 'Other Income', type: 'Income' },
  '4020': { code: '4020', name: 'Sales Returns & Credit Notes', type: 'Income' },

  // Expenses (5xxx)
  '5001': { code: '5001', name: 'Cost of Goods Sold - EV', type: 'Expense' },
  '5002': { code: '5002', name: 'Cost of Goods Sold - Spares & Accessories', type: 'Expense' },
  '5100': { code: '5100', name: 'Rent', type: 'Expense' },
  '5200': { code: '5200', name: 'Salary', type: 'Expense' },
  '5300': { code: '5300', name: 'Electricity', type: 'Expense' },
  '5400': { code: '5400', name: 'Transport', type: 'Expense' },
  '5500': { code: '5500', name: 'Repair', type: 'Expense' },
  '5510': { code: '5510', name: 'Office Expense', type: 'Expense' },
  '5520': { code: '5520', name: 'Vehicle Maintenance', type: 'Expense' },
  '5600': { code: '5600', name: 'Other Expenses', type: 'Expense' },
  '5700': { code: '5700', name: 'Cash Over / Short Reconciliation', type: 'Expense' },
  '5710': { code: '5710', name: 'Inventory Damage & Shrinkage', type: 'Expense' },
  '5800': { code: '5800', name: 'Dealer Commission & Margin', type: 'Expense' },
};

export const ROLE_LABELS: Record<UserRole, string> = {
  owner: 'Owner',
  manager: 'Manager',
  accountant: 'Accountant',
  sales_executive: 'Sales Executive',
  inventory_manager: 'Inventory Manager',
  cashier: 'Cashier',
};

export const ROLE_DEFAULT_PERMISSIONS: Record<UserRole, Record<ModuleKey, boolean>> = {
  owner: {
    dashboard: true,
    billing: true,
    stock: true,
    purchases: true,
    parties: true,
    money: true,
    reports: true,
    settings: true,
  },
  manager: {
    dashboard: true,
    billing: true,
    stock: true,
    purchases: true,
    parties: true,
    money: true,
    reports: true,
    settings: false,
  },
  accountant: {
    dashboard: true,
    billing: false,
    stock: false,
    purchases: true,
    parties: true,
    money: true,
    reports: true,
    settings: false,
  },
  sales_executive: {
    dashboard: true,
    billing: true,
    stock: true,
    purchases: false,
    parties: true,
    money: false,
    reports: false,
    settings: false,
  },
  inventory_manager: {
    dashboard: true,
    billing: false,
    stock: true,
    purchases: true,
    parties: true,
    money: false,
    reports: true,
    settings: false,
  },
  cashier: {
    dashboard: true,
    billing: true,
    stock: false,
    purchases: false,
    parties: true,
    money: true,
    reports: false,
    settings: false,
  },
};

export const EXPENSE_ACCOUNTS = [
  { code: '5400', label: 'Transport', category: 'Transport' },
  { code: '5100', label: 'Rent', category: 'Rent' },
  { code: '5300', label: 'Electricity', category: 'Electricity' },
  { code: '5200', label: 'Salary', category: 'Salary' },
  { code: '5500', label: 'Repair', category: 'Repair' },
  { code: '5510', label: 'Office Expense', category: 'Office Expense' },
  { code: '5520', label: 'Vehicle Maintenance', category: 'Vehicle Maintenance' },
  { code: '5600', label: 'Other', category: 'Other' },
] as const;

export const INDIAN_STATES = [
  { code: '07', name: 'Delhi' },
  { code: '08', name: 'Rajasthan' },
  { code: '09', name: 'Uttar Pradesh' },
  { code: '24', name: 'Gujarat' },
  { code: '27', name: 'Maharashtra' },
  { code: '29', name: 'Karnataka' },
  { code: '32', name: 'Kerala' },
  { code: '33', name: 'Tamil Nadu' },
  { code: '36', name: 'Telangana' },
] as const;
