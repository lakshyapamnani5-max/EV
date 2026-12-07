# Firebase Realtime Database & Storage Schema & Migration Documentation

## Database & Storage Engines
- **Exclusively Firebase Realtime Database (RTDB)** for all structured ERP records. Cloud Firestore and SQL databases are NOT used.
- **Firebase Storage** for purchase invoice PDF attachments under `businesses/{businessId}/purchases/{purchaseId}/{version}_{fileName}`.
- Root namespace isolates every dealership tenant under `businesses/{businessId}/`.

## Logical RTDB Paths
```
businesses/{businessId}/
  profile/                    # Business GSTIN, Proprietor Name, state code, address, contact
  settings/                   # Multi-series prefixes (GST/, NG/, OWN/), FY counters, ownerAuthConfigured flag
  ownerSecurity/              # Server-only hashed owner authorization metadata (.read: false, .write: false)
  branches/{branchId}/        # Branch metadata
  users/{uid}/                # Role, module permissions, concurrent login limits, subscription
  vehicles/{vehicleId}/       # EV bikes with chassis, motor, controller, optional battery & charger serials, status ('Available' | 'With Dealer' | 'Sold' | 'Reserved' | 'Returned' | 'Removed')
  spareParts/{partId}/        # Batteries, Chargers, Spare Parts, Others master records + aggregate qty & weighted avg cost
  stockLots/{lotId}/          # Individual purchase lots retaining purchasePrice & gstRate (5% vs 18%) per batch
  stockMovements/{id}/        # Immutable stock ledger (opening, purchase, sale, dealer dispatch/return, removal, return)
  stockAdjustments/{id}/      # Owner-authorized stock removal records (Defective, Damaged, Missing, Warranty Claim, Other)
  parties/{partyId}/          # Customers, Suppliers, Dealers, Both, Other (with masked Aadhaar/PAN summaries only)
  customerKyc/{partyId}/      # Restricted raw Aadhaar/PAN storage (Owner & Manager read only, Cloud Function write)
  partyLedgers/{id}/          # Running balance party statements including Dealer & Credit Note entries
  purchases/{id}/             # Purchases with category, lot links, spares/accessories breakdown & Firebase Storage PDF metadata + version history
  sales/{id}/                 # Invoices with GST/NON_GST, REGULAR/DEALER_APPROVAL, series key, mandatory vehicle IDs & Additional Particulars
  creditNotes/{id}/           # Partial/Full credit notes, sales returns, price/discount adjustments & refund tracking
  dealerAssignments/{id}/     # Dealer Stock on Approval tracking (dispatched, sold, returned, commission, advances)
  payments/{id}/              # Receipts, payouts, mandatory-reason expenses, owner withdrawals & bank/cash transfers
  journalEntries/{id}/        # Balanced double-entry accounting vouchers
  dailyClosings/{id}/         # Physical cash & bank reconciliation closings
  notifications/{id}/         # Low-stock and system alerts
  auditLogs/{id}/             # Append-only audit logs (invoice edits, attachment replacements, stock removals, withdrawals)
  indexes/
    chassisToVehicleId/       # Uniqueness index for chassis numbers
    motorToVehicleId/         # Uniqueness index for motor numbers
    skuToSparePartId/         # Uniqueness index for product SKUs
    invoiceNumbers/           # Uniqueness index preventing duplicate invoice numbers across editable series
    operationIds/             # Idempotency ledger (COMMITTED / FAILED)
```

## Migration Instructions (V1 -> V2 Expansion)
1. **Back up RTDB**: Export `businesses/{businessId}` JSON from Firebase Console or via REST before applying rules/migration.
2. **Deploy Rules**: Deploy updated `database/rules.json` and `storage.rules` (`firebase deploy --only database,storage`).
3. **Deploy Cloud Functions**: Run `cd functions && npm install && npm run build` and `firebase deploy --only functions`.
4. **Backfill Existing Stock & Settings** (idempotent):
   - Set `settings/schemaVersion = 2`, initialize `settings/ownerNonGstPrefix = "OWN/2026-27/"`, `settings/creditNotePrefix = "CN/2026-27/"`, and `settings/seriesCounters[financialYear]`.
   - For each existing active `spareParts/{partId}` with `availableQty > 0` and no corresponding `stockLots`, create a seed `StockLotRecord` copying `purchasePrice` and `gstRate` so existing stock appears in lot selectors immediately.
   - Index all existing non-draft `sales/{id}/invoiceNumber` into `indexes/invoiceNumbers/{normalizedNumber} = id`.
