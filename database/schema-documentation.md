# Firebase Realtime Database Schema & Migration Documentation

## Database Engine
- **Exclusively Firebase Realtime Database (RTDB)**. Cloud Firestore and SQL databases are not used.
- Root namespace isolates every dealership tenant under `businesses/{businessId}/`.
- Every operational record carries `id`, `businessId`, `branchId`, `createdAt`, `updatedAt`, `createdBy`, `updatedBy`, and `status`.

## Logical Paths
```
businesses/{businessId}/
  profile/               # Business GSTIN, state code, address, contact
  settings/              # Invoice prefixes, numbering sequences, tax defaults
  branches/{branchId}/   # Single primary branch in V1; multi-branch ready
  users/{uid}/           # Role + module-level permissions + active status
  vehicles/{vehicleId}/  # Unique EV bikes (chassis, motor, battery serial)
  spareParts/{partId}/   # Spare parts with weighted-average purchasePrice
  stockMovements/{id}/   # Immutable stock audit ledger
  parties/{partyId}/     # Unified Customers, Suppliers, Both, Other
  partyLedgers/{id}/     # Running balance party statements
  purchases/{id}/        # Finalized & draft purchases
  sales/{id}/            # GST & Non-GST invoices (never deleted; reversed only)
  payments/{id}/         # Cash/Bank receipts, payments, expenses, transfers, loans
  journalEntries/{id}/   # Automated balanced double-entry accounting vouchers
  dailyClosings/{id}/    # Daily physical cash & bank verification + reconciliations
  notifications/{id}/    # Low-stock and operational alerts
  auditLogs/{id}/        # Append-only Cloud Function audit log
  indexes/
    chassisToVehicleId/  # O(1) uniqueness check & chassis lookup
    motorToVehicleId/    # O(1) motor number uniqueness check
    skuToSparePartId/    # O(1) SKU uniqueness check
    operationIds/        # Idempotency ledger (COMMITTED / FAILED)
```

## Trust Boundaries & Transactions
1. All financial, inventory, ledger, and accounting writes have `".write": false` in `database/rules.json`.
2. Clients submit requests with a client-generated `operationId` to trusted Cloud Functions (`functions/src/`).
3. Cloud Functions validate Firebase Auth + App Check + role permissions, verify `operationIds/{operationId}` for idempotency, run RTDB transactions / multi-path atomic updates with server-recalculated totals, and write balanced double-entry journals.

## Backup, Recovery & Migrations
- Schedule daily automated Firebase RTDB JSON exports to a versioned Cloud Storage bucket (`gs://{project}-rtdb-backups/YYYY-MM-DD.json`) via Cloud Scheduler.
- Track schema version under `businesses/{businessId}/settings/schemaVersion`. Run forward-only idempotent Node migration scripts against the Firebase Emulator Suite before promoting to production.
