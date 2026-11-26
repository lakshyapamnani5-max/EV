# VoltEdge EV Dealership & Spare Parts Management ERP

A production-ready EV Dealership ERP built with React, TypeScript, Vite, Tailwind CSS, shadcn/ui, Recharts, jsPDF, and **Firebase Realtime Database + Firebase Authentication + Cloud Functions** (configured for project `evdealership-87f07`).

## Key Modules
1. **Dashboard**: Live 8-KPI overview (Today's Sales, Gross Profit, Cash in Hand, Bank Balance, Current Stock Value, Pending Receivables, Pending Payables, Bikes in Stock), Sales Trend chart, Low-Stock Alerts, Recent Transactions, Outstanding Dues, and 4 Quick Actions.
2. **Billing (POS)**: Fast GST & Non-GST invoicing, EV bike selection with Chassis/Motor/Battery details, Spare Parts stock validation, CGST/SGST/IGST calculation, Printable Tax Invoice + direct PDF download, Drafts, and full Reversal Cancellations / Credit Notes.
3. **Stock**: Unique EV Bike inventory (duplicate Chassis & Motor number enforcement), Spare Parts inventory with weighted-average costing, Damage Adjustments, Stock Movement Audit Ledger, and Stock Valuation.
4. **Purchases**: Supplier purchase intake for EV Bikes & Spare Parts, GST/Input Tax Credit, transport charges, partial/credit settlement, and Purchase Returns.
5. **Parties**: Unified directory for Customers, Suppliers, Both, and Other (loans/deposits/advances) with plain-language balances and downloadable CSV statements.
6. **Money**: Read-only ledger-derived Cash & Bank balances, Receive/Pay Money, Cash-to-Bank & Bank-to-Cash transfers, Expenses, Loans Lent & Borrowed.
7. **Reports & Daily Closing**: Daily Cash & Bank Closing with mandatory reconciliation explanations, Profit & Loss, Balance Sheet, Trial Balance, CA-ready GST Summary, Profit per EV Vehicle, and CSV/PDF export.
8. **Settings**: Business Profile, Primary Branch (V1 single branch, multi-branch ready `branchId`), Role-Based Access Control (6 roles), Opening Balance CSV Import, and Audit Logs.

## Firebase Realtime Database Setup (`evdealership-87f07`)
1. In the Firebase Console for `evdealership-87f07`:
   - Enable **Authentication → Email/Password** and create your first Owner user.
   - Enable **Realtime Database** (`https://evdealership-87f07-default-rtdb.firebaseio.com`).
2. Deploy strict security rules and Cloud Functions:
   ```bash
   firebase use evdealership-87f07
   firebase deploy --only database,functions
   ```
3. Local Emulator Suite development:
   ```bash
   firebase emulators:start
   ```

## Frontend Deployment (Vercel)
- Connect the repository to Vercel.
- Set `VITE_FIREBASE_*` environment variables from `.env.example` (optional override; `evdealership-87f07` web config is pre-wired).
- Build command: `npm run build`, Output directory: `dist`.

## Running Automated Tests
```bash
npm test
```
