import { z } from 'zod';

export const loginSchema = z.object({
  email: z.string().email('Enter a valid email address'),
  password: z.string().min(6, 'Password must be at least 6 characters'),
});

export const vehicleSchema = z.object({
  brand: z.string().min(1, 'Brand is required'),
  model: z.string().min(1, 'Model is required'),
  variant: z.string().min(1, 'Variant is required'),
  colour: z.string().min(1, 'Colour is required'),
  chassisNumber: z.string().optional().default(''),
  motorNumber: z.string().optional().default(''),
  controllerNumber: z.string().optional().default(''),
  batterySerialNumber: z.string().optional().default(''),
  chargerSerialNumber: z.string().optional().default(''),
  purchaseCost: z.coerce.number().min(1, 'Purchase cost must be greater than 0'),
  additionalLandedCost: z.coerce.number().min(0, 'Cannot be negative').default(0),
  sellingPrice: z.coerce.number().min(1, 'Selling price must be greater than 0'),
  hsnCode: z.string().min(4, 'HSN code is required').default('87116010'),
  gstRate: z.coerce.number().refine((v) => v === 5 || v === 18, 'GST rate must be 5% or 18%').default(5),
  supplierId: z.string().min(1, 'Select a supplier'),
  purchaseDate: z.string().min(1, 'Purchase date is required'),
  warrantyMonths: z.coerce.number().min(0).default(36),
});

export const sparePartSchema = z.object({
  productCategory: z.enum(['Batteries', 'Chargers', 'Spare Parts', 'Others']).default('Spare Parts'),
  name: z.string().min(2, 'Product name is required'),
  sku: z.string().min(2, 'SKU is required'),
  barcode: z.string().optional(),
  category: z.string().min(1, 'Category is required'),
  brand: z.string().min(1, 'Brand is required'),
  model: z.string().optional(),
  serialNumber: z.string().optional(),
  description: z.string().optional(),
  hsnCode: z.string().min(4, 'HSN code is required').default('87141090'),
  gstRate: z.coerce.number().refine((v) => v === 5 || v === 18, 'GST rate must be 5% or 18%').default(18),
  unit: z.enum(['Piece', 'Set', 'Box', 'Pair', 'Litre', 'Meter']).default('Piece'),
  boxQuantity: z.coerce.number().min(1).optional(),
  purchasePrice: z.coerce.number().min(0, 'Purchase price cannot be negative'),
  sellingPrice: z.coerce.number().min(1, 'Selling price must be greater than 0'),
  availableQty: z.coerce.number().min(0, 'Quantity cannot be negative'),
  minStock: z.coerce.number().min(0, 'Minimum stock cannot be negative'),
  supplierId: z.string().optional(),
});

export const partySchema = z.object({
  name: z.string().min(2, 'Party name is required'),
  category: z.enum(['Customer', 'Supplier', 'Dealer', 'Both', 'Other']),
  mobile: z.string().min(10, 'Enter a valid 10-digit mobile number'),
  address: z.string().min(3, 'Address is required'),
  gstin: z
    .string()
    .optional()
    .refine(
      (val) => !val || val.trim() === '' || /^[0-9A-Z]{15}$/.test(val.trim().toUpperCase()),
      'GSTIN must be 15 alphanumeric characters'
    ),
  aadhaarNumber: z
    .string()
    .optional()
    .refine(
      (val) => !val || val.trim() === '' || /^\d{12}$/.test(val.replace(/\s+/g, '')),
      'Aadhaar number must be 12 digits'
    ),
  panNumber: z
    .string()
    .optional()
    .refine(
      (val) => !val || val.trim() === '' || /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/.test(val.trim().toUpperCase()),
      'PAN must be 10 characters (e.g. ABCDE1234F)'
    ),
  state: z.string().optional(),
  stateCode: z.string().optional(),
  openingBalance: z.coerce.number().default(0),
  notes: z.string().optional(),
});

export const paymentSchema = z.object({
  date: z.string().min(1, 'Date is required'),
  category: z.enum([
    'Customer Payment',
    'Supplier Payment',
    'Dealer Payment',
    'Expense',
    'Money Lent',
    'Money Borrowed',
    'Advance Paid',
    'Advance Received',
    'Capital Introduced',
    'Owner Withdrawal',
    'Cash to Bank',
    'Bank to Cash',
    'Other Receipt',
    'Other Payment',
  ]),
  mode: z.enum(['Cash', 'Bank', 'UPI', 'Card']),
  amount: z.coerce.number().positive('Amount must be greater than 0'),
  partyId: z.string().optional(),
  expenseAccountCode: z
    .enum(['5100', '5200', '5300', '5400', '5500', '5510', '5520', '5600'])
    .optional(),
  reason: z.string().optional(),
  description: z.string().min(2, 'Enter a brief note or description'),
});

export const stockRemovalSchema = z.object({
  itemType: z.enum(['vehicle', 'spare_part']),
  itemId: z.string().min(1, 'Select item'),
  lotId: z.string().optional(),
  quantity: z.coerce.number().positive('Quantity must be greater than 0'),
  reason: z.enum(['Defective', 'Damaged', 'Missing', 'Warranty Claim', 'Other']),
  description: z.string().min(3, 'Description is required'),
  date: z.string().min(1, 'Date is required'),
});

export const dailyClosingSchema = z.object({
  date: z.string().min(1, 'Date is required'),
  actualPhysicalCash: z.coerce.number().min(0, 'Actual cash cannot be negative'),
  verifiedBankBalance: z.coerce.number(),
  explanation: z.string().optional(),
});

export const businessProfileSchema = z.object({
  businessName: z.string().min(2, 'Business name is required'),
  proprietorName: z.string().optional(),
  address: z.string().min(4, 'Address is required'),
  mobile: z.string().min(10, 'Valid mobile number required'),
  email: z.string().email('Valid email required'),
  gstin: z.string().min(15, 'GSTIN must be 15 characters').max(15),
  state: z.string().min(2, 'State is required'),
  stateCode: z.string().min(2, 'State code is required'),
});
