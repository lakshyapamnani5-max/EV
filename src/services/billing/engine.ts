import type {
  BusinessDatabaseState,
  DailyClosingRecord,
  ExpenseAccountCode,
  MoneyCategory,
  PartyCategory,
  PartyLedgerEntry,
  PartyRecord,
  PaymentMethod,
  PaymentTransactionRecord,
  PurchaseLineItem,
  PurchaseRecord,
  SaleInvoiceRecord,
  SaleLineItem,
  UserAccount,
} from '../../types';
import { generateId, normalizeIdentifier, round2, todayISO } from '../../utils/format';
import {
  buildJournalLine,
  createBalancedJournalEntry,
  createReversalJournalEntry,
  getCashAndBankBalances,
} from '../accounting/engine';
import {
  addSparePartRecord,
  addVehicleRecord,
  appendAuditLog,
  calculateWeightedAverageCost,
  pushNotification,
} from '../inventory/engine';

/**
 * Atomic transaction wrapper with rollback recovery and operationId idempotency.
 * Mirrors the trusted Firebase Cloud Functions RTDB transaction workflow.
 */
export function runAtomicOperation<T>(
  state: BusinessDatabaseState,
  operationId: string,
  fn: (workingState: BusinessDatabaseState) => { result: T; resultId: string }
): { result: T; deduplicated: boolean } {
  const existing = state.indexes.operationIds[operationId];
  if (existing && existing.status === 'COMMITTED') {
    const cached =
      (existing.resultId &&
        (state.sales[existing.resultId] ||
          state.purchases[existing.resultId] ||
          state.payments[existing.resultId] ||
          state.dailyClosings[existing.resultId])) ||
      null;
    if (cached) {
      return { result: cached as unknown as T, deduplicated: true };
    }
  }

  // Deep-clone snapshot for guaranteed rollback on mid-transaction failure
  const snapshot: BusinessDatabaseState = structuredClone(state);
  try {
    const { result, resultId } = fn(snapshot);
    snapshot.indexes.operationIds[operationId] = {
      status: 'COMMITTED',
      resultId,
      timestamp: Date.now(),
    };
    // Commit mutated snapshot back into live state object
    Object.assign(state, snapshot);
    return { result, deduplicated: false };
  } catch (err) {
    // Rollback: leave state completely untouched, record failed operationId for recovery audit
    state.indexes.operationIds[operationId] = {
      status: 'FAILED',
      timestamp: Date.now(),
    };
    throw err;
  }
}

export function addPartyLedgerEntry(
  state: BusinessDatabaseState,
  actorUid: string,
  params: {
    branchId: string;
    partyId: string;
    date: string;
    entryType: PartyLedgerEntry['entryType'];
    referenceId: string;
    referenceNumber: string;
    description: string;
    amountDelta: number;
  }
): PartyLedgerEntry {
  const party = state.parties[params.partyId];
  if (!party) throw new Error('Party not found');

  const now = Date.now();
  party.currentBalance = round2(party.currentBalance + params.amountDelta);
  party.updatedAt = now;
  party.updatedBy = actorUid;

  const id = generateId('plg');
  const entry: PartyLedgerEntry = {
    id,
    businessId: state.profile.id,
    branchId: params.branchId,
    partyId: party.id,
    partyName: party.name,
    date: params.date,
    entryType: params.entryType,
    referenceId: params.referenceId,
    referenceNumber: params.referenceNumber,
    description: params.description,
    amountDelta: round2(params.amountDelta),
    runningBalance: party.currentBalance,
    createdAt: now,
    updatedAt: now,
    createdBy: actorUid,
    updatedBy: actorUid,
    status: 'active',
  };
  state.partyLedgers[id] = entry;
  return entry;
}

export function createParty(
  state: BusinessDatabaseState,
  actor: Pick<UserAccount, 'uid' | 'name' | 'role'>,
  input: {
    branchId: string;
    name: string;
    category: PartyCategory;
    mobile: string;
    address: string;
    gstin?: string;
    state?: string;
    stateCode?: string;
    openingBalance: number;
    notes?: string;
  }
): PartyRecord {
  const now = Date.now();
  const id = generateId('pty');
  const opening = round2(input.openingBalance || 0);

  const party: PartyRecord = {
    id,
    businessId: state.profile.id,
    branchId: input.branchId,
    name: input.name.trim(),
    category: input.category,
    mobile: input.mobile.trim(),
    address: input.address.trim(),
    gstin: input.gstin?.trim().toUpperCase() || undefined,
    state: input.state || state.profile.state,
    stateCode: input.stateCode || state.profile.stateCode,
    openingBalance: opening,
    currentBalance: 0,
    notes: input.notes?.trim() || undefined,
    createdAt: now,
    updatedAt: now,
    createdBy: actor.uid,
    updatedBy: actor.uid,
    status: 'active',
  };
  state.parties[id] = party;

  if (Math.abs(opening) >= 0.01) {
    addPartyLedgerEntry(state, actor.uid, {
      branchId: input.branchId,
      partyId: id,
      date: todayISO(),
      entryType: 'OPENING',
      referenceId: id,
      referenceNumber: 'OPENING',
      description: 'Opening Balance',
      amountDelta: opening,
    });

    const absVal = round2(Math.abs(opening));
    const lines =
      opening > 0
        ? [
            buildJournalLine(input.category === 'Other' ? '1210' : '1200', absVal, 0),
            buildJournalLine('3003', 0, absVal),
          ]
        : [
            buildJournalLine('3003', absVal, 0),
            buildJournalLine(input.category === 'Other' ? '2010' : '2001', 0, absVal),
          ];

    const je = createBalancedJournalEntry({
      businessId: state.profile.id,
      branchId: input.branchId,
      date: todayISO(),
      sourceType: 'OPENING',
      sourceId: id,
      narration: `Opening balance for ${party.name} (${party.category})`,
      lines,
      actorUid: actor.uid,
      operationId: generateId('op'),
    });
    state.journalEntries[je.id] = je;
  }

  appendAuditLog(state, actor, {
    action: 'PARTY_CREATED',
    entityType: 'party',
    entityId: id,
    summary: `Created ${party.category}: ${party.name}`,
    branchId: input.branchId,
  });

  return party;
}

export interface CreateSaleInput {
  operationId: string;
  branchId: string;
  customerId: string;
  invoiceType: 'GST' | 'NON_GST';
  invoiceDate: string;
  paymentMethod: PaymentMethod;
  paidCashAmount: number;
  paidBankAmount: number;
  status: 'Draft' | 'Finalized';
  notes?: string;
  items: Array<{
    itemType: 'vehicle' | 'spare_part';
    itemId: string;
    quantity: number;
    unitPrice?: number;
    discount?: number;
  }>;
}

/**
 * Trusted server-side sale invoice finalization (recalculates prices, GST, COGS, stock, ledgers, and journals).
 */
export function processSaleInvoice(
  state: BusinessDatabaseState,
  actor: Pick<UserAccount, 'uid' | 'name' | 'role'>,
  input: CreateSaleInput
): { invoice: SaleInvoiceRecord; deduplicated: boolean } {
  const { result, deduplicated } = runAtomicOperation<SaleInvoiceRecord>(
    state,
    input.operationId,
    (ws) => {
      const customer = ws.parties[input.customerId];
      if (!customer) throw new Error('Selected customer does not exist.');
      if (!input.items || input.items.length === 0) {
        throw new Error('Invoice must contain at least one item.');
      }

      const isInterState =
        Boolean(customer.stateCode) &&
        customer.stateCode !== ws.profile.stateCode &&
        input.invoiceType === 'GST';

      const computedLines: SaleLineItem[] = [];
      let subtotal = 0;
      let discountTotal = 0;
      let taxableTotal = 0;
      let cgstTotal = 0;
      let sgstTotal = 0;
      let igstTotal = 0;
      let gstTotal = 0;
      let totalCostOfGoods = 0;
      let evTaxable = 0;
      let spareTaxable = 0;
      let evCogs = 0;
      let spareCogs = 0;

      // Track duplicate vehicle selection inside the same invoice
      const seenVehicleIds = new Set<string>();
      const spareQtyRequested: Record<string, number> = {};

      for (const reqItem of input.items) {
        const qty = Number(reqItem.quantity);
        if (!Number.isFinite(qty) || qty <= 0) {
          throw new Error('Item quantity must be greater than zero.');
        }

        if (reqItem.itemType === 'vehicle') {
          if (qty !== 1) throw new Error('Each EV vehicle must have quantity = 1.');
          if (seenVehicleIds.has(reqItem.itemId)) {
            throw new Error('Duplicate EV vehicle in the same invoice.');
          }
          seenVehicleIds.add(reqItem.itemId);

          const vehicle = ws.vehicles[reqItem.itemId];
          if (!vehicle) throw new Error('Selected EV vehicle not found.');
          if (input.status === 'Finalized' && vehicle.status !== 'Available') {
            throw new Error(
              `EV ${vehicle.brand} ${vehicle.model} (${vehicle.chassisNumber}) is not available (Current status: ${vehicle.status}).`
            );
          }

          const unitPrice = round2(reqItem.unitPrice ?? vehicle.sellingPrice);
          if (unitPrice <= 0) throw new Error('Selling price must be positive.');
          const discount = round2(Math.max(0, reqItem.discount ?? 0));
          if (discount > unitPrice) throw new Error('Discount cannot exceed item price.');

          const taxable = round2(unitPrice - discount);
          const rate = input.invoiceType === 'GST' ? vehicle.gstRate : 0;
          const gstAmt = round2((taxable * rate) / 100);
          const cgst = isInterState ? 0 : round2(gstAmt / 2);
          const sgst = isInterState ? 0 : round2(gstAmt - cgst);
          const igst = isInterState ? gstAmt : 0;
          const lineTotal = round2(taxable + gstAmt);

          subtotal = round2(subtotal + unitPrice);
          discountTotal = round2(discountTotal + discount);
          taxableTotal = round2(taxableTotal + taxable);
          cgstTotal = round2(cgstTotal + cgst);
          sgstTotal = round2(sgstTotal + sgst);
          igstTotal = round2(igstTotal + igst);
          gstTotal = round2(gstTotal + gstAmt);
          totalCostOfGoods = round2(totalCostOfGoods + vehicle.totalCost);
          evTaxable = round2(evTaxable + taxable);
          evCogs = round2(evCogs + vehicle.totalCost);

          computedLines.push({
            id: generateId('sli'),
            itemType: 'vehicle',
            itemId: vehicle.id,
            name: `${vehicle.brand} ${vehicle.model} ${vehicle.variant} (${vehicle.colour})`,
            skuOrChassis: vehicle.chassisNumber || vehicle.model || vehicle.id,
            motorNumber: vehicle.motorNumber || undefined,
            batterySerialNumber: vehicle.batterySerialNumber,
            hsnCode: vehicle.hsnCode,
            quantity: 1,
            unitPrice,
            unitCost: vehicle.totalCost,
            discount,
            gstRate: rate,
            taxableAmount: taxable,
            cgstAmount: cgst,
            sgstAmount: sgst,
            igstAmount: igst,
            gstAmount: gstAmt,
            lineTotal,
          });
        } else {
          const part = ws.spareParts[reqItem.itemId];
          if (!part) throw new Error('Selected spare part not found.');
          spareQtyRequested[part.id] = (spareQtyRequested[part.id] || 0) + qty;
          if (
            input.status === 'Finalized' &&
            !ws.settings.allowNegativeStock &&
            part.availableQty < spareQtyRequested[part.id]
          ) {
            throw new Error(
              `Insufficient stock for ${part.name} (${part.sku}). Available: ${part.availableQty}, Requested: ${spareQtyRequested[part.id]}.`
            );
          }

          const unitPrice = round2(reqItem.unitPrice ?? part.sellingPrice);
          if (unitPrice <= 0) throw new Error('Selling price must be positive.');
          const lineGross = round2(unitPrice * qty);
          const discount = round2(Math.max(0, reqItem.discount ?? 0));
          if (discount > lineGross) throw new Error('Discount cannot exceed line subtotal.');

          const taxable = round2(lineGross - discount);
          const rate = input.invoiceType === 'GST' ? part.gstRate : 0;
          const gstAmt = round2((taxable * rate) / 100);
          const cgst = isInterState ? 0 : round2(gstAmt / 2);
          const sgst = isInterState ? 0 : round2(gstAmt - cgst);
          const igst = isInterState ? gstAmt : 0;
          const lineTotal = round2(taxable + gstAmt);
          const lineCogs = round2(part.purchasePrice * qty);

          subtotal = round2(subtotal + lineGross);
          discountTotal = round2(discountTotal + discount);
          taxableTotal = round2(taxableTotal + taxable);
          cgstTotal = round2(cgstTotal + cgst);
          sgstTotal = round2(sgstTotal + sgst);
          igstTotal = round2(igstTotal + igst);
          gstTotal = round2(gstTotal + gstAmt);
          totalCostOfGoods = round2(totalCostOfGoods + lineCogs);
          spareTaxable = round2(spareTaxable + taxable);
          spareCogs = round2(spareCogs + lineCogs);

          computedLines.push({
            id: generateId('sli'),
            itemType: 'spare_part',
            itemId: part.id,
            name: part.name,
            skuOrChassis: part.sku,
            hsnCode: part.hsnCode,
            quantity: qty,
            unitPrice,
            unitCost: part.purchasePrice,
            discount,
            gstRate: rate,
            taxableAmount: taxable,
            cgstAmount: cgst,
            sgstAmount: sgst,
            igstAmount: igst,
            gstAmount: gstAmt,
            lineTotal,
          });
        }
      }

      const grandTotal = round2(taxableTotal + gstTotal);
      let paidCash = round2(Math.max(0, input.paidCashAmount || 0));
      let paidBank = round2(Math.max(0, input.paidBankAmount || 0));

      if (input.paymentMethod === 'Cash') {
        paidCash = grandTotal;
        paidBank = 0;
      } else if (
        input.paymentMethod === 'Bank' ||
        input.paymentMethod === 'UPI' ||
        input.paymentMethod === 'Card'
      ) {
        paidCash = 0;
        paidBank = grandTotal;
      } else if (input.paymentMethod === 'Credit') {
        paidCash = 0;
        paidBank = 0;
      }

      const paidTotal = round2(paidCash + paidBank);
      if (paidTotal - grandTotal > 0.01) {
        throw new Error('Paid amount cannot exceed invoice grand total.');
      }
      const balanceDue = round2(grandTotal - paidTotal);
      const grossProfit = round2(taxableTotal - totalCostOfGoods);

      const now = Date.now();
      const id = generateId('inv');
      let invoiceNumber: string;
      if (input.status === 'Draft') {
        invoiceNumber = `DRAFT-${now.toString().slice(-5)}`;
      } else if (input.invoiceType === 'GST') {
        const seq = ws.settings.nextGstInvoiceNumber;
        ws.settings.nextGstInvoiceNumber = seq + 1;
        invoiceNumber = `${ws.settings.gstInvoicePrefix}-${String(seq).padStart(4, '0')}`;
      } else {
        const seq = ws.settings.nextNonGstInvoiceNumber;
        ws.settings.nextNonGstInvoiceNumber = seq + 1;
        invoiceNumber = `${ws.settings.nonGstInvoicePrefix}-${String(seq).padStart(4, '0')}`;
      }

      const invoice: SaleInvoiceRecord = {
        id,
        businessId: ws.profile.id,
        branchId: input.branchId,
        invoiceNumber,
        invoiceType: input.invoiceType,
        invoiceDate: input.invoiceDate || todayISO(),
        customerId: customer.id,
        customerName: customer.name,
        customerMobile: customer.mobile,
        customerAddress: customer.address,
        customerGstin: customer.gstin,
        isInterState,
        items: computedLines,
        subtotal,
        discountTotal,
        taxableTotal,
        cgstTotal,
        sgstTotal,
        igstTotal,
        gstTotal,
        grandTotal,
        totalCostOfGoods,
        grossProfit,
        paymentMethod: input.paymentMethod,
        paidCashAmount: paidCash,
        paidBankAmount: paidBank,
        paidTotal,
        balanceDue,
        status: input.status,
        operationId: input.operationId,
        notes: input.notes?.trim() || undefined,
        createdAt: now,
        updatedAt: now,
        createdBy: actor.uid,
        updatedBy: actor.uid,
      };

      ws.sales[id] = invoice;

      // Draft invoices must NOT affect inventory, party ledgers, or accounting!
      if (input.status === 'Finalized') {
        // 1. Deduct stock & record stock movements
        for (const line of computedLines) {
          if (line.itemType === 'vehicle') {
            const v = ws.vehicles[line.itemId];
            v.status = 'Sold';
            v.soldInvoiceId = id;
            v.soldDate = invoice.invoiceDate;
            v.updatedAt = now;
            v.updatedBy = actor.uid;

            const mvId = generateId('smv');
            ws.stockMovements[mvId] = {
              id: mvId,
              businessId: ws.profile.id,
              branchId: input.branchId,
              itemType: 'vehicle',
              itemId: v.id,
              itemName: line.name,
              skuOrChassis: v.chassisNumber || v.model || v.id,
              movementType: 'SALE',
              quantityChange: -1,
              unitCost: v.totalCost,
              totalValue: v.totalCost,
              balanceAfter: 0,
              referenceType: 'sale',
              referenceId: id,
              referenceNumber: invoiceNumber,
              date: invoice.invoiceDate,
              notes: `Sold to ${customer.name}`,
              createdAt: now,
              updatedAt: now,
              createdBy: actor.uid,
              updatedBy: actor.uid,
              status: 'active',
            };
          } else {
            const p = ws.spareParts[line.itemId];
            p.availableQty = round2(p.availableQty - line.quantity);
            p.updatedAt = now;
            p.updatedBy = actor.uid;

            const mvId = generateId('smv');
            ws.stockMovements[mvId] = {
              id: mvId,
              businessId: ws.profile.id,
              branchId: input.branchId,
              itemType: 'spare_part',
              itemId: p.id,
              itemName: p.name,
              skuOrChassis: p.sku,
              movementType: 'SALE',
              quantityChange: -line.quantity,
              unitCost: line.unitCost,
              totalValue: round2(line.unitCost * line.quantity),
              balanceAfter: p.availableQty,
              referenceType: 'sale',
              referenceId: id,
              referenceNumber: invoiceNumber,
              date: invoice.invoiceDate,
              notes: `Sold to ${customer.name}`,
              createdAt: now,
              updatedAt: now,
              createdBy: actor.uid,
              updatedBy: actor.uid,
              status: 'active',
            };

            if (p.availableQty <= p.minStock) {
              pushNotification(ws, input.branchId, {
                title: 'Low Stock Warning',
                message: `${p.name} (${p.sku}) reached ${p.availableQty} ${p.unit} after invoice ${invoiceNumber}.`,
                severity: 'warning',
              });
            }
          }
        }

        // 2. Customer ledger entries
        addPartyLedgerEntry(ws, actor.uid, {
          branchId: input.branchId,
          partyId: customer.id,
          date: invoice.invoiceDate,
          entryType: 'SALE',
          referenceId: id,
          referenceNumber: invoiceNumber,
          description: `Invoice ${invoiceNumber} (${input.invoiceType})`,
          amountDelta: grandTotal,
        });

        if (paidTotal > 0) {
          addPartyLedgerEntry(ws, actor.uid, {
            branchId: input.branchId,
            partyId: customer.id,
            date: invoice.invoiceDate,
            entryType: 'PAYMENT_IN',
            referenceId: id,
            referenceNumber: invoiceNumber,
            description: `Payment on Invoice ${invoiceNumber} (${input.paymentMethod})`,
            amountDelta: -paidTotal,
          });
        }

        // 3. Balanced Double-Entry Accounting Journal (Revenue + Cash/Bank/Receivable + GST + COGS)
        const lines = [];
        if (paidCash > 0) lines.push(buildJournalLine('1001', paidCash, 0));
        if (paidBank > 0) lines.push(buildJournalLine('1002', paidBank, 0));
        if (balanceDue > 0) lines.push(buildJournalLine('1200', balanceDue, 0));
        if (evTaxable > 0) lines.push(buildJournalLine('4001', 0, evTaxable));
        if (spareTaxable > 0) lines.push(buildJournalLine('4002', 0, spareTaxable));
        if (gstTotal > 0) lines.push(buildJournalLine('2100', 0, gstTotal));
        if (evCogs > 0) {
          lines.push(buildJournalLine('5001', evCogs, 0));
          lines.push(buildJournalLine('1100', 0, evCogs));
        }
        if (spareCogs > 0) {
          lines.push(buildJournalLine('5002', spareCogs, 0));
          lines.push(buildJournalLine('1110', 0, spareCogs));
        }

        const je = createBalancedJournalEntry({
          businessId: ws.profile.id,
          branchId: input.branchId,
          date: invoice.invoiceDate,
          sourceType: 'SALE',
          sourceId: id,
          narration: `Sales Invoice ${invoiceNumber} - ${customer.name}`,
          lines,
          actorUid: actor.uid,
          operationId: input.operationId,
        });
        ws.journalEntries[je.id] = je;

        // Record receipt transactions in payments for cash/bank register
        if (paidCash > 0) {
          const pmtId = generateId('pmt');
          ws.payments[pmtId] = {
            id: pmtId,
            businessId: ws.profile.id,
            branchId: input.branchId,
            referenceNumber: `REC-${invoiceNumber}`,
            date: invoice.invoiceDate,
            category: 'Customer Payment',
            direction: 'IN',
            mode: 'Cash',
            amount: paidCash,
            partyId: customer.id,
            partyName: customer.name,
            description: `Payment for Invoice ${invoiceNumber} (Cash)`,
            operationId: `op_rec_${invoice.id}_cash`,
            status: 'active',
            createdAt: now,
            updatedAt: now,
            createdBy: actor.uid,
            updatedBy: actor.uid,
          };
        }
        if (paidBank > 0) {
          const pmtId = generateId('pmt');
          ws.payments[pmtId] = {
            id: pmtId,
            businessId: ws.profile.id,
            branchId: input.branchId,
            referenceNumber: `REC-${invoiceNumber}`,
            date: invoice.invoiceDate,
            category: 'Customer Payment',
            direction: 'IN',
            mode: input.paymentMethod === 'UPI' ? 'UPI' : 'Bank',
            amount: paidBank,
            partyId: customer.id,
            partyName: customer.name,
            description: `Payment for Invoice ${invoiceNumber} (${input.paymentMethod})`,
            operationId: `op_rec_${invoice.id}_bank`,
            status: 'active',
            createdAt: now,
            updatedAt: now,
            createdBy: actor.uid,
            updatedBy: actor.uid,
          };
        }

        appendAuditLog(ws, actor, {
          action: 'INVOICE_FINALIZED',
          entityType: 'sale',
          entityId: id,
          summary: `Finalized ${invoiceNumber} for ${customer.name} (Total: ₹${grandTotal})`,
          branchId: input.branchId,
        });
      }

      return { result: invoice, resultId: id };
    }
  );

  return { invoice: result, deduplicated };
}

/**
 * Cancels or returns a finalized invoice through full inventory, ledger, and journal reversal.
 * Never permanently deletes finalized invoices.
 */
export function reverseSaleInvoice(
  state: BusinessDatabaseState,
  actor: Pick<UserAccount, 'uid' | 'name' | 'role'>,
  input: {
    invoiceId: string;
    mode: 'CANCEL' | 'RETURN';
    reason: string;
    operationId: string;
  }
): SaleInvoiceRecord {
  const { result } = runAtomicOperation<SaleInvoiceRecord>(state, input.operationId, (ws) => {
    const inv = ws.sales[input.invoiceId];
    if (!inv) throw new Error('Invoice not found.');
    if (inv.status !== 'Finalized') {
      throw new Error(`Only finalized invoices can be reversed (current status: ${inv.status}).`);
    }
    if (!input.reason.trim()) throw new Error('Reason is required for invoice reversal.');

    const now = Date.now();
    const today = todayISO();
    inv.status = input.mode === 'CANCEL' ? 'Cancelled' : 'Returned';
    inv.cancelReason = input.reason.trim();
    inv.cancelledAt = now;
    inv.updatedAt = now;
    inv.updatedBy = actor.uid;

    // 1. Restore Stock
    for (const line of inv.items) {
      if (line.itemType === 'vehicle') {
        const v = ws.vehicles[line.itemId];
        if (v) {
          v.status = input.mode === 'CANCEL' ? 'Available' : 'Returned';
          v.soldInvoiceId = undefined;
          v.soldDate = undefined;
          v.updatedAt = now;
          v.updatedBy = actor.uid;
        }
        const mvId = generateId('smv');
        ws.stockMovements[mvId] = {
          id: mvId,
          businessId: ws.profile.id,
          branchId: inv.branchId,
          itemType: 'vehicle',
          itemId: line.itemId,
          itemName: line.name,
          skuOrChassis: line.skuOrChassis,
          movementType: input.mode === 'CANCEL' ? 'SALE_CANCEL' : 'SALE_RETURN',
          quantityChange: 1,
          unitCost: line.unitCost,
          totalValue: line.unitCost,
          balanceAfter: 1,
          referenceType: 'sale',
          referenceId: inv.id,
          referenceNumber: inv.invoiceNumber,
          date: today,
          notes: `${input.mode}: ${input.reason}`,
          createdAt: now,
          updatedAt: now,
          createdBy: actor.uid,
          updatedBy: actor.uid,
          status: 'active',
        };
      } else {
        const p = ws.spareParts[line.itemId];
        if (p) {
          p.availableQty = round2(p.availableQty + line.quantity);
          p.updatedAt = now;
          p.updatedBy = actor.uid;
        }
        const mvId = generateId('smv');
        ws.stockMovements[mvId] = {
          id: mvId,
          businessId: ws.profile.id,
          branchId: inv.branchId,
          itemType: 'spare_part',
          itemId: line.itemId,
          itemName: line.name,
          skuOrChassis: line.skuOrChassis,
          movementType: input.mode === 'CANCEL' ? 'SALE_CANCEL' : 'SALE_RETURN',
          quantityChange: line.quantity,
          unitCost: line.unitCost,
          totalValue: round2(line.unitCost * line.quantity),
          balanceAfter: p ? p.availableQty : line.quantity,
          referenceType: 'sale',
          referenceId: inv.id,
          referenceNumber: inv.invoiceNumber,
          date: today,
          notes: `${input.mode}: ${input.reason}`,
          createdAt: now,
          updatedAt: now,
          createdBy: actor.uid,
          updatedBy: actor.uid,
          status: 'active',
        };
      }
    }

    // 2. Reverse Customer Ledger (net impact of original sale was +balanceDue)
    addPartyLedgerEntry(ws, actor.uid, {
      branchId: inv.branchId,
      partyId: inv.customerId,
      date: today,
      entryType: input.mode === 'CANCEL' ? 'SALE_CANCEL' : 'SALE_RETURN',
      referenceId: inv.id,
      referenceNumber: inv.invoiceNumber,
      description: `${input.mode === 'CANCEL' ? 'Cancelled' : 'Credit Note / Return'} ${inv.invoiceNumber}: ${input.reason}`,
      amountDelta: -inv.balanceDue,
    });

    // 3. Exact Reversal Journal Entry
    const originalJe = Object.values(ws.journalEntries).find(
      (j) => j.sourceType === 'SALE' && j.sourceId === inv.id
    );
    if (originalJe) {
      const revJe = createReversalJournalEntry(originalJe, {
        date: today,
        narration: `Reversal (${input.mode}) of Invoice ${inv.invoiceNumber}: ${input.reason}`,
        actorUid: actor.uid,
        operationId: input.operationId,
        sourceType: input.mode === 'CANCEL' ? 'SALE_CANCEL' : 'SALE_RETURN',
        sourceId: inv.id,
      });
      ws.journalEntries[revJe.id] = revJe;
    }

    // Void associated payment transactions from payments register
    for (const [pmtId, pmt] of Object.entries(ws.payments)) {
      if (pmt.referenceNumber === `REC-${inv.invoiceNumber}`) {
        delete ws.payments[pmtId];
      }
    }

    appendAuditLog(ws, actor, {
      action: input.mode === 'CANCEL' ? 'INVOICE_CANCELLED' : 'INVOICE_RETURNED',
      entityType: 'sale',
      entityId: inv.id,
      summary: `${inv.invoiceNumber} ${inv.status}: ${input.reason}`,
      branchId: inv.branchId,
    });

    return { result: inv, resultId: inv.id };
  });

  return result;
}

export interface CreatePurchaseInput {
  operationId: string;
  branchId: string;
  supplierId: string;
  purchaseDate: string;
  invoiceRef?: string;
  transportCharges: number;
  otherCharges: number;
  paymentMethod: PaymentMethod;
  paidCashAmount: number;
  paidBankAmount: number;
  status: 'Draft' | 'Finalized';
  notes?: string;
  items: Array<{
    itemType: 'vehicle' | 'spare_part';
    sparePartId?: string;
    name?: string;
    quantity: number;
    unitCost: number;
    discount?: number;
    gstRate?: number;
    hsnCode?: string;
    vehicleDetails?: PurchaseLineItem['vehicleDetails'];
  }>;
}

export function processPurchase(
  state: BusinessDatabaseState,
  actor: Pick<UserAccount, 'uid' | 'name' | 'role'>,
  input: CreatePurchaseInput
): { purchase: PurchaseRecord; deduplicated: boolean } {
  const { result, deduplicated } = runAtomicOperation<PurchaseRecord>(
    state,
    input.operationId,
    (ws) => {
      const supplier = ws.parties[input.supplierId];
      if (!supplier) throw new Error('Selected supplier not found.');
      if (!input.items || input.items.length === 0) {
        throw new Error('Purchase must contain at least one item.');
      }

      const lines: PurchaseLineItem[] = [];
      let subtotal = 0;
      let discountTotal = 0;
      let gstTotal = 0;
      let evInventoryAdd = 0;
      let spareInventoryAdd = 0;

      for (const req of input.items) {
        const qty = Number(req.quantity);
        const unitCost = round2(Number(req.unitCost));
        if (qty <= 0 || unitCost <= 0) {
          throw new Error('Quantity and purchase cost must be positive.');
        }

        const gross = round2(qty * unitCost);
        const discount = round2(Math.max(0, req.discount ?? 0));
        const taxable = round2(gross - discount);
        const gstRate = Number(req.gstRate ?? (req.itemType === 'vehicle' ? 5 : 18));
        const gstAmt = round2((taxable * gstRate) / 100);
        const lineTotal = round2(taxable + gstAmt);

        subtotal = round2(subtotal + gross);
        discountTotal = round2(discountTotal + discount);
        gstTotal = round2(gstTotal + gstAmt);

        if (req.itemType === 'vehicle') {
          if (qty !== 1 || !req.vehicleDetails) {
            throw new Error('EV vehicle purchase line requires qty = 1 and complete chassis/motor details.');
          }
          evInventoryAdd = round2(evInventoryAdd + taxable);
          lines.push({
            id: generateId('pli'),
            itemType: 'vehicle',
            name: `${req.vehicleDetails.brand} ${req.vehicleDetails.model} ${req.vehicleDetails.variant}`,
            hsnCode: req.hsnCode || '87116010',
            quantity: 1,
            unitCost,
            discount,
            gstRate,
            taxableAmount: taxable,
            gstAmount: gstAmt,
            lineTotal,
            vehicleDetails: req.vehicleDetails,
          });
        } else {
          const part = req.sparePartId ? ws.spareParts[req.sparePartId] : undefined;
          if (!part) throw new Error('Selected spare part not found in catalog.');
          spareInventoryAdd = round2(spareInventoryAdd + taxable);
          lines.push({
            id: generateId('pli'),
            itemType: 'spare_part',
            sparePartId: part.id,
            name: part.name,
            sku: part.sku,
            hsnCode: req.hsnCode || part.hsnCode,
            quantity: qty,
            unitCost,
            discount,
            gstRate,
            taxableAmount: taxable,
            gstAmount: gstAmt,
            lineTotal,
          });
        }
      }

      const transport = round2(Math.max(0, input.transportCharges || 0));
      const other = round2(Math.max(0, input.otherCharges || 0));
      const grandTotal = round2(subtotal - discountTotal + gstTotal + transport + other);

      let paidCash = round2(Math.max(0, input.paidCashAmount || 0));
      let paidBank = round2(Math.max(0, input.paidBankAmount || 0));
      if (input.paymentMethod === 'Cash') {
        paidCash = grandTotal;
        paidBank = 0;
      } else if (input.paymentMethod === 'Bank' || input.paymentMethod === 'UPI') {
        paidCash = 0;
        paidBank = grandTotal;
      } else if (input.paymentMethod === 'Credit') {
        paidCash = 0;
        paidBank = 0;
      }

      const paidTotal = round2(paidCash + paidBank);
      if (paidTotal - grandTotal > 0.01) {
        throw new Error('Paid amount cannot exceed purchase total.');
      }
      const balanceDue = round2(grandTotal - paidTotal);

      const now = Date.now();
      const id = generateId('pur');
      let purchaseNumber: string;
      if (input.status === 'Draft') {
        purchaseNumber = `P-DRAFT-${now.toString().slice(-5)}`;
      } else {
        const seq = ws.settings.nextPurchaseNumber;
        ws.settings.nextPurchaseNumber = seq + 1;
        purchaseNumber = `${ws.settings.purchasePrefix}-${String(seq).padStart(4, '0')}`;
      }

      const purchase: PurchaseRecord = {
        id,
        businessId: ws.profile.id,
        branchId: input.branchId,
        purchaseNumber,
        supplierId: supplier.id,
        supplierName: supplier.name,
        supplierGstin: supplier.gstin,
        purchaseDate: input.purchaseDate || todayISO(),
        invoiceRef: input.invoiceRef?.trim() || undefined,
        items: lines,
        subtotal,
        discountTotal,
        gstTotal,
        transportCharges: transport,
        otherCharges: other,
        grandTotal,
        paymentMethod: input.paymentMethod,
        paidCashAmount: paidCash,
        paidBankAmount: paidBank,
        paidTotal,
        balanceDue,
        status: input.status,
        operationId: input.operationId,
        notes: input.notes?.trim() || undefined,
        createdAt: now,
        updatedAt: now,
        createdBy: actor.uid,
        updatedBy: actor.uid,
      };
      ws.purchases[id] = purchase;

      if (input.status === 'Finalized') {
        // 1. Update stock (EV bikes & weighted-average spare parts)
        for (const line of lines) {
          if (line.itemType === 'vehicle' && line.vehicleDetails) {
            addVehicleRecord(ws, actor, {
              branchId: input.branchId,
              brand: line.vehicleDetails.brand,
              model: line.vehicleDetails.model,
              variant: line.vehicleDetails.variant,
              colour: line.vehicleDetails.colour,
              chassisNumber: line.vehicleDetails.chassisNumber,
              motorNumber: line.vehicleDetails.motorNumber,
              batterySerialNumber: line.vehicleDetails.batterySerialNumber,
              purchaseCost: line.taxableAmount,
              additionalLandedCost: 0,
              sellingPrice: line.vehicleDetails.sellingPrice,
              hsnCode: line.hsnCode,
              gstRate: line.gstRate,
              supplierId: supplier.id,
              supplierName: supplier.name,
              purchaseDate: purchase.purchaseDate,
              warrantyMonths: line.vehicleDetails.warrantyMonths,
              isOpeningStock: false,
              referenceId: id,
              referenceNumber: purchaseNumber,
            });
          } else if (line.itemType === 'spare_part' && line.sparePartId) {
            const part = ws.spareParts[line.sparePartId];
            const effectiveUnitCost = round2(line.taxableAmount / line.quantity);
            const newAvg = calculateWeightedAverageCost(
              part.availableQty,
              part.purchasePrice,
              line.quantity,
              effectiveUnitCost
            );
            part.availableQty = round2(part.availableQty + line.quantity);
            part.purchasePrice = newAvg;
            part.lastPurchasePrice = effectiveUnitCost;
            part.updatedAt = now;
            part.updatedBy = actor.uid;

            const mvId = generateId('smv');
            ws.stockMovements[mvId] = {
              id: mvId,
              businessId: ws.profile.id,
              branchId: input.branchId,
              itemType: 'spare_part',
              itemId: part.id,
              itemName: part.name,
              skuOrChassis: part.sku,
              movementType: 'PURCHASE',
              quantityChange: line.quantity,
              unitCost: effectiveUnitCost,
              totalValue: line.taxableAmount,
              balanceAfter: part.availableQty,
              referenceType: 'purchase',
              referenceId: id,
              referenceNumber: purchaseNumber,
              date: purchase.purchaseDate,
              notes: `Purchased from ${supplier.name}`,
              createdAt: now,
              updatedAt: now,
              createdBy: actor.uid,
              updatedBy: actor.uid,
              status: 'active',
            };
          }
        }

        // 2. Supplier Ledger (negative = we owe supplier)
        addPartyLedgerEntry(ws, actor.uid, {
          branchId: input.branchId,
          partyId: supplier.id,
          date: purchase.purchaseDate,
          entryType: 'PURCHASE',
          referenceId: id,
          referenceNumber: purchaseNumber,
          description: `Purchase ${purchaseNumber}${purchase.invoiceRef ? ` (Bill: ${purchase.invoiceRef})` : ''}`,
          amountDelta: -grandTotal,
        });

        if (paidTotal > 0) {
          addPartyLedgerEntry(ws, actor.uid, {
            branchId: input.branchId,
            partyId: supplier.id,
            date: purchase.purchaseDate,
            entryType: 'PAYMENT_OUT',
            referenceId: id,
            referenceNumber: purchaseNumber,
            description: `Payment on Purchase ${purchaseNumber} (${input.paymentMethod})`,
            amountDelta: paidTotal,
          });
        }

        // 3. Balanced Double-Entry Journal
        const jeLines = [];
        if (evInventoryAdd > 0) jeLines.push(buildJournalLine('1100', evInventoryAdd, 0));
        if (spareInventoryAdd > 0) jeLines.push(buildJournalLine('1110', spareInventoryAdd, 0));
        if (gstTotal > 0) jeLines.push(buildJournalLine('1300', gstTotal, 0));
        if (transport > 0) jeLines.push(buildJournalLine('5400', transport, 0));
        if (other > 0) jeLines.push(buildJournalLine('5600', other, 0));
        if (paidCash > 0) jeLines.push(buildJournalLine('1001', 0, paidCash));
        if (paidBank > 0) jeLines.push(buildJournalLine('1002', 0, paidBank));
        if (balanceDue > 0) jeLines.push(buildJournalLine('2001', 0, balanceDue));

        const je = createBalancedJournalEntry({
          businessId: ws.profile.id,
          branchId: input.branchId,
          date: purchase.purchaseDate,
          sourceType: 'PURCHASE',
          sourceId: id,
          narration: `Purchase ${purchaseNumber} from ${supplier.name}`,
          lines: jeLines,
          actorUid: actor.uid,
          operationId: input.operationId,
        });
        ws.journalEntries[je.id] = je;

        // Record payout transactions in payments for cash/bank register
        if (paidCash > 0) {
          const pmtId = generateId('pmt');
          ws.payments[pmtId] = {
            id: pmtId,
            businessId: ws.profile.id,
            branchId: input.branchId,
            referenceNumber: `PAY-${purchaseNumber}`,
            date: purchase.purchaseDate,
            category: 'Supplier Payment',
            direction: 'OUT',
            mode: 'Cash',
            amount: paidCash,
            partyId: supplier.id,
            partyName: supplier.name,
            description: `Payment for Purchase ${purchaseNumber} (Cash)`,
            operationId: `op_pay_${purchase.id}_cash`,
            status: 'active',
            createdAt: now,
            updatedAt: now,
            createdBy: actor.uid,
            updatedBy: actor.uid,
          };
        }
        if (paidBank > 0) {
          const pmtId = generateId('pmt');
          ws.payments[pmtId] = {
            id: pmtId,
            businessId: ws.profile.id,
            branchId: input.branchId,
            referenceNumber: `PAY-${purchaseNumber}`,
            date: purchase.purchaseDate,
            category: 'Supplier Payment',
            direction: 'OUT',
            mode: input.paymentMethod === 'UPI' ? 'UPI' : 'Bank',
            amount: paidBank,
            partyId: supplier.id,
            partyName: supplier.name,
            description: `Payment for Purchase ${purchaseNumber} (${input.paymentMethod})`,
            operationId: `op_pay_${purchase.id}_bank`,
            status: 'active',
            createdAt: now,
            updatedAt: now,
            createdBy: actor.uid,
            updatedBy: actor.uid,
          };
        }

        appendAuditLog(ws, actor, {
          action: 'PURCHASE_FINALIZED',
          entityType: 'purchase',
          entityId: id,
          summary: `Finalized ${purchaseNumber} from ${supplier.name} (Total: ₹${grandTotal})`,
          branchId: input.branchId,
        });
      }

      return { result: purchase, resultId: id };
    }
  );

  return { purchase: result, deduplicated };
}

export function returnPurchase(
  state: BusinessDatabaseState,
  actor: Pick<UserAccount, 'uid' | 'name' | 'role'>,
  input: { purchaseId: string; reason: string; operationId: string }
): PurchaseRecord {
  const { result } = runAtomicOperation<PurchaseRecord>(state, input.operationId, (ws) => {
    const pur = ws.purchases[input.purchaseId];
    if (!pur) throw new Error('Purchase not found.');
    if (pur.status !== 'Finalized') throw new Error('Only finalized purchases can be returned.');

    const now = Date.now();
    const today = todayISO();

    // Validate stock availability before reversing
    for (const line of pur.items) {
      if (line.itemType === 'spare_part' && line.sparePartId) {
        const part = ws.spareParts[line.sparePartId];
        if (!part || part.availableQty < line.quantity) {
          throw new Error(`Cannot return purchase: insufficient stock for ${line.name}.`);
        }
      } else if (line.itemType === 'vehicle' && line.vehicleDetails) {
        const normChassis = line.vehicleDetails.chassisNumber
          ? normalizeIdentifier(line.vehicleDetails.chassisNumber)
          : '';
        const normBat = line.vehicleDetails.batterySerialNumber
          ? normalizeIdentifier(line.vehicleDetails.batterySerialNumber)
          : '';
        const vehId = normChassis ? ws.indexes.chassisToVehicleId[normChassis] : undefined;
        const v = vehId
          ? ws.vehicles[vehId]
          : normBat
          ? Object.values(ws.vehicles).find(
              (x) =>
                x.batterySerialNumber &&
                normalizeIdentifier(x.batterySerialNumber) === normBat &&
                x.status === 'Available'
            )
          : Object.values(ws.vehicles).find(
              (x) =>
                x.model === line.vehicleDetails!.model &&
                x.status === 'Available'
            );
        if (!v || v.status !== 'Available') {
          throw new Error(
            `Cannot return purchase: vehicle ${normChassis || line.vehicleDetails.model} is no longer Available.`
          );
        }
      }
    }

    // Reverse stock
    for (const line of pur.items) {
      if (line.itemType === 'spare_part' && line.sparePartId) {
        const part = ws.spareParts[line.sparePartId];
        part.availableQty = round2(part.availableQty - line.quantity);
        part.updatedAt = now;
        const mvId = generateId('smv');
        ws.stockMovements[mvId] = {
          id: mvId,
          businessId: ws.profile.id,
          branchId: pur.branchId,
          itemType: 'spare_part',
          itemId: part.id,
          itemName: part.name,
          skuOrChassis: part.sku,
          movementType: 'PURCHASE_RETURN',
          quantityChange: -line.quantity,
          unitCost: line.unitCost,
          totalValue: line.taxableAmount,
          balanceAfter: part.availableQty,
          referenceType: 'purchase',
          referenceId: pur.id,
          referenceNumber: pur.purchaseNumber,
          date: today,
          notes: `Purchase Return: ${input.reason}`,
          createdAt: now,
          updatedAt: now,
          createdBy: actor.uid,
          updatedBy: actor.uid,
          status: 'active',
        };
      } else if (line.itemType === 'vehicle' && line.vehicleDetails) {
        const normChassis = line.vehicleDetails.chassisNumber
          ? normalizeIdentifier(line.vehicleDetails.chassisNumber)
          : '';
        const normBat = line.vehicleDetails.batterySerialNumber
          ? normalizeIdentifier(line.vehicleDetails.batterySerialNumber)
          : '';
        const vehId = normChassis ? ws.indexes.chassisToVehicleId[normChassis] : undefined;
        const v = vehId
          ? ws.vehicles[vehId]
          : normBat
          ? Object.values(ws.vehicles).find(
              (x) =>
                x.batterySerialNumber &&
                normalizeIdentifier(x.batterySerialNumber) === normBat
            )
          : Object.values(ws.vehicles).find(
              (x) =>
                x.model === line.vehicleDetails!.model &&
                x.status === 'Available'
            );
        if (v) {
          v.status = 'Returned';
          v.updatedAt = now;
        }
      }
    }

    pur.status = 'Returned';
    pur.updatedAt = now;
    pur.updatedBy = actor.uid;

    addPartyLedgerEntry(ws, actor.uid, {
      branchId: pur.branchId,
      partyId: pur.supplierId,
      date: today,
      entryType: 'PURCHASE_RETURN',
      referenceId: pur.id,
      referenceNumber: pur.purchaseNumber,
      description: `Purchase Return ${pur.purchaseNumber}: ${input.reason}`,
      amountDelta: pur.balanceDue,
    });

    const origJe = Object.values(ws.journalEntries).find(
      (j) => j.sourceType === 'PURCHASE' && j.sourceId === pur.id
    );
    if (origJe) {
      const revJe = createReversalJournalEntry(origJe, {
        date: today,
        narration: `Purchase Return Reversal ${pur.purchaseNumber}: ${input.reason}`,
        actorUid: actor.uid,
        operationId: input.operationId,
        sourceType: 'PURCHASE_RETURN',
        sourceId: pur.id,
      });
      ws.journalEntries[revJe.id] = revJe;
    }

    // Void associated payout transactions from payments register
    for (const [pmtId, pmt] of Object.entries(ws.payments)) {
      if (pmt.referenceNumber === `PAY-${pur.purchaseNumber}`) {
        delete ws.payments[pmtId];
      }
    }

    appendAuditLog(ws, actor, {
      action: 'PURCHASE_RETURNED',
      entityType: 'purchase',
      entityId: pur.id,
      summary: `Returned purchase ${pur.purchaseNumber}: ${input.reason}`,
      branchId: pur.branchId,
    });

    return { result: pur, resultId: pur.id };
  });
  return result;
}

export interface RecordMoneyInput {
  operationId: string;
  branchId: string;
  date: string;
  category: MoneyCategory;
  mode: 'Cash' | 'Bank' | 'UPI' | 'Card';
  amount: number;
  partyId?: string;
  expenseAccountCode?: ExpenseAccountCode;
  description: string;
}

export function recordMoneyTransaction(
  state: BusinessDatabaseState,
  actor: Pick<UserAccount, 'uid' | 'name' | 'role'>,
  input: RecordMoneyInput
): { payment: PaymentTransactionRecord; deduplicated: boolean } {
  const { result, deduplicated } = runAtomicOperation<PaymentTransactionRecord>(
    state,
    input.operationId,
    (ws) => {
      const amount = round2(Number(input.amount));
      if (!Number.isFinite(amount) || amount <= 0) {
        throw new Error('Transaction amount must be greater than zero.');
      }

      const cashOrBankCode = input.mode === 'Cash' ? '1001' : '1002';
      const party = input.partyId ? ws.parties[input.partyId] : undefined;
      const partyRequiredCategories: MoneyCategory[] = [
        'Customer Payment',
        'Supplier Payment',
        'Money Lent',
        'Money Borrowed',
        'Advance Paid',
        'Advance Received',
      ];
      if (partyRequiredCategories.includes(input.category) && !party) {
        throw new Error(`Please select a party for ${input.category}.`);
      }

      let direction: PaymentTransactionRecord['direction'] = 'IN';
      let journalLines = [];
      let ledgerDelta = 0;
      let ledgerType: PartyLedgerEntry['entryType'] | null = null;

      switch (input.category) {
        case 'Customer Payment':
          direction = 'IN';
          journalLines = [
            buildJournalLine(cashOrBankCode, amount, 0),
            buildJournalLine('1200', 0, amount),
          ];
          ledgerDelta = -amount;
          ledgerType = 'PAYMENT_IN';
          break;

        case 'Supplier Payment':
          direction = 'OUT';
          journalLines = [
            buildJournalLine('2001', amount, 0),
            buildJournalLine(cashOrBankCode, 0, amount),
          ];
          ledgerDelta = amount;
          ledgerType = 'PAYMENT_OUT';
          break;

        case 'Expense': {
          direction = 'OUT';
          const expCode = input.expenseAccountCode || '5600';
          journalLines = [
            buildJournalLine(expCode, amount, 0),
            buildJournalLine(cashOrBankCode, 0, amount),
          ];
          break;
        }

        case 'Money Lent':
          direction = 'OUT';
          journalLines = [
            buildJournalLine('1210', amount, 0),
            buildJournalLine(cashOrBankCode, 0, amount),
          ];
          ledgerDelta = amount; // Party owes us more
          ledgerType = 'MONEY_LENT';
          break;

        case 'Money Borrowed':
          direction = 'IN';
          journalLines = [
            buildJournalLine(cashOrBankCode, amount, 0),
            buildJournalLine('2010', 0, amount),
          ];
          ledgerDelta = -amount; // We owe party more
          ledgerType = 'MONEY_BORROWED';
          break;

        case 'Advance Paid':
          direction = 'OUT';
          journalLines = [
            buildJournalLine('1220', amount, 0),
            buildJournalLine(cashOrBankCode, 0, amount),
          ];
          ledgerDelta = amount;
          ledgerType = 'ADVANCE_PAID';
          break;

        case 'Advance Received':
          direction = 'IN';
          journalLines = [
            buildJournalLine(cashOrBankCode, amount, 0),
            buildJournalLine('2020', 0, amount),
          ];
          ledgerDelta = -amount;
          ledgerType = 'ADVANCE_RECEIVED';
          break;

        case 'Capital Introduced':
          direction = 'IN';
          journalLines = [
            buildJournalLine(cashOrBankCode, amount, 0),
            buildJournalLine('3001', 0, amount),
          ];
          break;

        case 'Owner Withdrawal':
          direction = 'OUT';
          journalLines = [
            buildJournalLine('3002', amount, 0),
            buildJournalLine(cashOrBankCode, 0, amount),
          ];
          break;

        case 'Cash to Bank':
          direction = 'TRANSFER';
          journalLines = [
            buildJournalLine('1002', amount, 0),
            buildJournalLine('1001', 0, amount),
          ];
          break;

        case 'Bank to Cash':
          direction = 'TRANSFER';
          journalLines = [
            buildJournalLine('1001', amount, 0),
            buildJournalLine('1002', 0, amount),
          ];
          break;

        case 'Other Receipt':
          direction = 'IN';
          journalLines = [
            buildJournalLine(cashOrBankCode, amount, 0),
            buildJournalLine('4010', 0, amount),
          ];
          break;

        case 'Other Payment':
          direction = 'OUT';
          journalLines = [
            buildJournalLine('5600', amount, 0),
            buildJournalLine(cashOrBankCode, 0, amount),
          ];
          break;

        default:
          throw new Error(`Unsupported money transaction category: ${input.category}`);
      }

      const now = Date.now();
      const id = generateId('pay');
      const refNum = `TXN-${now.toString().slice(-6)}`;

      const payment: PaymentTransactionRecord = {
        id,
        businessId: ws.profile.id,
        branchId: input.branchId,
        referenceNumber: refNum,
        date: input.date || todayISO(),
        direction,
        category: input.category,
        mode: input.category === 'Cash to Bank' ? 'Cash' : input.category === 'Bank to Cash' ? 'Bank' : input.mode,
        amount,
        partyId: party?.id,
        partyName: party?.name,
        expenseAccountCode: input.expenseAccountCode,
        description: input.description.trim(),
        operationId: input.operationId,
        createdAt: now,
        updatedAt: now,
        createdBy: actor.uid,
        updatedBy: actor.uid,
        status: 'posted',
      };
      ws.payments[id] = payment;

      if (party && ledgerType) {
        addPartyLedgerEntry(ws, actor.uid, {
          branchId: input.branchId,
          partyId: party.id,
          date: payment.date,
          entryType: ledgerType,
          referenceId: id,
          referenceNumber: refNum,
          description: `${input.category}: ${payment.description}`,
          amountDelta: ledgerDelta,
        });
      }

      const je = createBalancedJournalEntry({
        businessId: ws.profile.id,
        branchId: input.branchId,
        date: payment.date,
        sourceType: 'PAYMENT',
        sourceId: id,
        narration: `${input.category}${party ? ` (${party.name})` : ''} - ${payment.description}`,
        lines: journalLines,
        actorUid: actor.uid,
        operationId: input.operationId,
      });
      ws.journalEntries[je.id] = je;

      appendAuditLog(ws, actor, {
        action: 'MONEY_TRANSACTION',
        entityType: 'payment',
        entityId: id,
        summary: `${input.category} of ₹${amount} via ${payment.mode}`,
        branchId: input.branchId,
      });

      return { result: payment, resultId: id };
    }
  );

  return { payment: result, deduplicated };
}

export function submitDailyClosing(
  state: BusinessDatabaseState,
  actor: Pick<UserAccount, 'uid' | 'name' | 'role'>,
  input: {
    operationId: string;
    branchId: string;
    date: string;
    actualPhysicalCash: number;
    verifiedBankBalance: number;
    explanation?: string;
  }
): DailyClosingRecord {
  const { result } = runAtomicOperation<DailyClosingRecord>(state, input.operationId, (ws) => {
    const balances = getCashAndBankBalances(ws);
    const systemCash = balances.cashInHand;
    const systemBank = balances.bankBalance;
    const actualCash = round2(Number(input.actualPhysicalCash));
    const verifiedBank = round2(Number(input.verifiedBankBalance));

    if (actualCash < 0) throw new Error('Actual physical cash cannot be negative.');

    const cashDiff = round2(actualCash - systemCash);
    const bankDiff = round2(verifiedBank - systemBank);

    if ((Math.abs(cashDiff) >= 0.01 || Math.abs(bankDiff) >= 0.01) && !input.explanation?.trim()) {
      throw new Error(
        'Cash or bank difference detected. An explanation is required to post a reconciliation entry.'
      );
    }

    const dailySales = round2(
      Object.values(ws.sales)
        .filter((s) => s.status === 'Finalized' && s.invoiceDate === input.date)
        .reduce((sum, s) => sum + s.grandTotal, 0)
    );
    const dailyPurchases = round2(
      Object.values(ws.purchases)
        .filter((p) => p.status === 'Finalized' && p.purchaseDate === input.date)
        .reduce((sum, p) => sum + p.grandTotal, 0)
    );
    const dayPayments = Object.values(ws.payments).filter((p) => p.date === input.date);
    const dailyExpenses = round2(
      dayPayments
        .filter((p) => p.category === 'Expense' || p.category === 'Other Payment')
        .reduce((s, p) => s + p.amount, 0)
    );
    const moneyReceived = round2(
      dayPayments.filter((p) => p.direction === 'IN').reduce((s, p) => s + p.amount, 0) +
        Object.values(ws.sales)
          .filter((s) => s.status === 'Finalized' && s.invoiceDate === input.date)
          .reduce((sum, s) => sum + s.paidTotal, 0)
    );
    const moneyPaid = round2(
      dayPayments.filter((p) => p.direction === 'OUT').reduce((s, p) => s + p.amount, 0) +
        Object.values(ws.purchases)
          .filter((p) => p.status === 'Finalized' && p.purchaseDate === input.date)
          .reduce((sum, p) => sum + p.paidTotal, 0)
    );

    const now = Date.now();
    const id = generateId('cls');
    let reconciliationEntryId: string | undefined;

    // If cash difference exists, post an explicit authorized reconciliation journal entry
    if (Math.abs(cashDiff) >= 0.01) {
      const absDiff = round2(Math.abs(cashDiff));
      const je = createBalancedJournalEntry({
        businessId: ws.profile.id,
        branchId: input.branchId,
        date: input.date,
        sourceType: 'RECONCILIATION',
        sourceId: id,
        narration: `Daily Cash Closing Reconciliation (${input.date}): ${input.explanation?.trim()}`,
        lines:
          cashDiff > 0
            ? [
                buildJournalLine('1001', absDiff, 0),
                buildJournalLine('5700', 0, absDiff),
              ]
            : [
                buildJournalLine('5700', absDiff, 0),
                buildJournalLine('1001', 0, absDiff),
              ],
        actorUid: actor.uid,
        operationId: input.operationId,
      });
      ws.journalEntries[je.id] = je;
      reconciliationEntryId = je.id;
    }

    const closing: DailyClosingRecord = {
      id,
      businessId: ws.profile.id,
      branchId: input.branchId,
      date: input.date,
      systemCashBalance: systemCash,
      actualPhysicalCash: actualCash,
      cashDifference: cashDiff,
      systemBankBalance: systemBank,
      verifiedBankBalance: verifiedBank,
      bankDifference: bankDiff,
      dailySalesTotal: dailySales,
      dailyPurchasesTotal: dailyPurchases,
      dailyExpensesTotal: dailyExpenses,
      moneyReceivedTotal: moneyReceived,
      moneyPaidTotal: moneyPaid,
      explanation: input.explanation?.trim() || undefined,
      reconciliationEntryId,
      closedByName: actor.name,
      createdAt: now,
      updatedAt: now,
      createdBy: actor.uid,
      updatedBy: actor.uid,
      status: 'closed',
    };
    ws.dailyClosings[id] = closing;

    appendAuditLog(ws, actor, {
      action: 'DAILY_CLOSING',
      entityType: 'daily_closing',
      entityId: id,
      summary: `Closed business day ${input.date} (Cash diff: ₹${cashDiff}, Bank diff: ₹${bankDiff})`,
      branchId: input.branchId,
    });

    return { result: closing, resultId: id };
  });

  return result;
}

export interface OpeningBalanceImportPayload {
  operationId: string;
  branchId: string;
  date: string;
  openingCash: number;
  openingBank: number;
  vehicles?: Array<{
    brand: string;
    model: string;
    variant: string;
    colour: string;
    chassisNumber?: string;
    motorNumber?: string;
    batterySerialNumber?: string;
    purchaseCost: number;
    sellingPrice: number;
  }>;
  spareParts?: Array<{
    name: string;
    sku: string;
    category: string;
    brand: string;
    hsnCode: string;
    gstRate: number;
    unit: 'Piece' | 'Set' | 'Box' | 'Pair' | 'Litre' | 'Meter';
    purchasePrice: number;
    sellingPrice: number;
    availableQty: number;
    minStock: number;
  }>;
  parties?: Array<{
    name: string;
    category: PartyCategory;
    mobile: string;
    address: string;
    gstin?: string;
    openingBalance: number;
  }>;
}

export function importOpeningBalances(
  state: BusinessDatabaseState,
  actor: Pick<UserAccount, 'uid' | 'name' | 'role'>,
  payload: OpeningBalanceImportPayload
): { importedSummary: { vehicles: number; spareParts: number; parties: number; cashAndBank: boolean } } {
  const { result } = runAtomicOperation(state, payload.operationId, (ws) => {
    const date = payload.date || todayISO();
    const cash = round2(Math.max(0, payload.openingCash || 0));
    const bank = round2(Math.max(0, payload.openingBank || 0));
    let cashAndBank = false;

    if (cash > 0 || bank > 0) {
      const lines = [];
      if (cash > 0) lines.push(buildJournalLine('1001', cash, 0));
      if (bank > 0) lines.push(buildJournalLine('1002', bank, 0));
      lines.push(buildJournalLine('3003', 0, round2(cash + bank)));

      const je = createBalancedJournalEntry({
        businessId: ws.profile.id,
        branchId: payload.branchId,
        date,
        sourceType: 'OPENING',
        sourceId: payload.operationId,
        narration: `Opening Cash (₹${cash}) & Bank (₹${bank}) Balance Import`,
        lines,
        actorUid: actor.uid,
        operationId: payload.operationId,
      });
      ws.journalEntries[je.id] = je;
      cashAndBank = true;
    }

    let vehiclesCount = 0;
    for (const v of payload.vehicles || []) {
      addVehicleRecord(ws, actor, {
        branchId: payload.branchId,
        brand: v.brand,
        model: v.model,
        variant: v.variant,
        colour: v.colour,
        chassisNumber: v.chassisNumber,
        motorNumber: v.motorNumber,
        batterySerialNumber: v.batterySerialNumber,
        purchaseCost: v.purchaseCost,
        additionalLandedCost: 0,
        sellingPrice: v.sellingPrice,
        hsnCode: '87116010',
        gstRate: 5,
        supplierId: 'opening',
        supplierName: 'Opening Register',
        purchaseDate: date,
        warrantyMonths: 36,
        isOpeningStock: true,
        operationId: generateId('op'),
      });
      vehiclesCount++;
    }

    let spareCount = 0;
    for (const p of payload.spareParts || []) {
      addSparePartRecord(ws, actor, {
        branchId: payload.branchId,
        ...p,
        isOpeningStock: true,
        operationId: generateId('op'),
      });
      spareCount++;
    }

    let partyCount = 0;
    for (const pty of payload.parties || []) {
      createParty(ws, actor, {
        branchId: payload.branchId,
        ...pty,
      });
      partyCount++;
    }

    appendAuditLog(ws, actor, {
      action: 'OPENING_BALANCE_IMPORT',
      entityType: 'opening_import',
      entityId: payload.operationId,
      summary: `Imported opening balances: ${vehiclesCount} EV bikes, ${spareCount} spare parts, ${partyCount} parties`,
      branchId: payload.branchId,
    });

    return {
      result: {
        importedSummary: {
          vehicles: vehiclesCount,
          spareParts: spareCount,
          parties: partyCount,
          cashAndBank,
        },
      },
      resultId: payload.operationId,
    };
  });

  return result;
}

export interface AddCashAndBankInput {
  operationId?: string;
  branchId: string;
  date: string;
  cashAmount: number;
  bankAmount: number;
  source?: 'Capital' | 'Opening' | 'Deposit';
  description?: string;
}

/**
 * Adds cash in hand and/or bank account balances directly with a balanced double-entry
 * journal against Capital Introduced or Opening Equity, and posts to the payments register.
 */
export function addCashAndBankBalances(
  state: BusinessDatabaseState,
  actor: Pick<UserAccount, 'uid' | 'name' | 'role'>,
  input: AddCashAndBankInput
): { cashAdded: number; bankAdded: number; deduplicated: boolean } {
  const opId = input.operationId || generateId('op_cb');
  const { result, deduplicated } = runAtomicOperation(state, opId, (ws) => {
    const cash = round2(Math.max(0, Number(input.cashAmount || 0)));
    const bank = round2(Math.max(0, Number(input.bankAmount || 0)));
    const total = round2(cash + bank);

    if (total <= 0) {
      throw new Error('Please enter a cash amount or bank amount greater than zero.');
    }

    const date = input.date || todayISO();
    const equityCode = input.source === 'Opening' ? '3003' : '3001';
    const lines = [];
    if (cash > 0) lines.push(buildJournalLine('1001', cash, 0));
    if (bank > 0) lines.push(buildJournalLine('1002', bank, 0));
    lines.push(buildJournalLine(equityCode, 0, total));

    const narration =
      input.description?.trim() ||
      `Add Balance: Cash ₹${cash.toLocaleString('en-IN')}, Bank ₹${bank.toLocaleString('en-IN')} (${input.source || 'Capital Introduced'})`;

    const je = createBalancedJournalEntry({
      businessId: ws.profile.id,
      branchId: input.branchId,
      date,
      sourceType: input.source === 'Opening' ? 'OPENING' : 'PAYMENT',
      sourceId: opId,
      narration,
      lines,
      actorUid: actor.uid,
      operationId: opId,
    });
    ws.journalEntries[je.id] = je;

    const now = Date.now();
    if (cash > 0) {
      const payId = generateId('pmt');
      ws.payments[payId] = {
        id: payId,
        businessId: ws.profile.id,
        branchId: input.branchId,
        referenceNumber: `REC-CASH-${now.toString().slice(-4)}`,
        date,
        category: input.source === 'Opening' ? 'Other Receipt' : 'Capital Introduced',
        direction: 'IN',
        mode: 'Cash',
        amount: cash,
        description: input.description?.trim() || 'Cash balance added to dealership counter',
        operationId: `${opId}_cash`,
        status: 'active',
        createdAt: now,
        updatedAt: now,
        createdBy: actor.uid,
        updatedBy: actor.uid,
      };
    }
    if (bank > 0) {
      const payId = generateId('pmt');
      ws.payments[payId] = {
        id: payId,
        businessId: ws.profile.id,
        branchId: input.branchId,
        referenceNumber: `REC-BANK-${now.toString().slice(-4)}`,
        date,
        category: input.source === 'Opening' ? 'Other Receipt' : 'Capital Introduced',
        direction: 'IN',
        mode: 'Bank',
        amount: bank,
        description: input.description?.trim() || 'Bank balance added to dealership account',
        operationId: `${opId}_bank`,
        status: 'active',
        createdAt: now,
        updatedAt: now,
        createdBy: actor.uid,
        updatedBy: actor.uid,
      };
    }

    appendAuditLog(ws, actor, {
      action: 'MONEY_TRANSACTION',
      entityType: 'payment',
      entityId: opId,
      summary: `Added balances — Cash: ₹${cash}, Bank: ₹${bank} (${input.source || 'Capital'})`,
      branchId: input.branchId,
    });

    return { result: { cashAdded: cash, bankAdded: bank }, resultId: opId };
  });

  return { ...result, deduplicated };
}
