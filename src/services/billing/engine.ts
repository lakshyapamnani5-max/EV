import type {
  BusinessDatabaseState,
  CreditNoteRecord,
  CreditNoteType,
  DailyClosingRecord,
  DealerStockAssignmentRecord,
  ExpenseAccountCode,
  ExpenseCategoryLabel,
  InvoiceSeriesType,
  MoneyCategory,
  PartyCategory,
  PartyLedgerEntry,
  PartyRecord,
  PaymentMethod,
  PaymentTransactionRecord,
  PurchaseAttachmentRecord,
  PurchaseLineItem,
  PurchaseRecord,
  SaleInvoiceRecord,
  SaleLineItem,
  SaleTransactionType,
  SparesParticularItem,
  StockCategory,
  UserAccount,
} from '../../types';
import { EXPENSE_ACCOUNTS } from '../../constants';
import {
  generateId,
  normalizeIdentifier,
  round2,
  todayISO,
  toRtdbSafeIndexKey,
} from '../../utils/format';
import { calculateGstLine, maskAadhaar, maskPan } from '../../utils/gst';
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
  createStockLotRecord,
  deductStockFromLots,
  ensureInventoryCollections,
  getLotsForItem,
  pushNotification,
} from '../inventory/engine';

/**
 * Atomic transaction wrapper with rollback recovery and operationId idempotency.
 */
export function runAtomicOperation<T>(
  state: BusinessDatabaseState,
  operationId: string,
  fn: (workingState: BusinessDatabaseState) => { result: T; resultId: string }
): { result: T; deduplicated: boolean } {
  ensureInventoryCollections(state);
  const existing = state.indexes.operationIds[operationId];
  if (existing && existing.status === 'COMMITTED') {
    const cached =
      (existing.resultId &&
        (state.sales[existing.resultId] ||
          state.purchases[existing.resultId] ||
          state.payments[existing.resultId] ||
          state.dailyClosings[existing.resultId] ||
          state.creditNotes?.[existing.resultId] ||
          state.dealerAssignments?.[existing.resultId])) ||
      null;
    if (cached) {
      return { result: cached as unknown as T, deduplicated: true };
    }
  }

  const snapshot: BusinessDatabaseState = structuredClone(state);
  ensureInventoryCollections(snapshot);
  try {
    const { result, resultId } = fn(snapshot);
    snapshot.indexes.operationIds[operationId] = {
      status: 'COMMITTED',
      resultId,
      timestamp: Date.now(),
    };
    Object.assign(state, snapshot);
    return { result, deduplicated: false };
  } catch (err) {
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
    aadhaarNumber?: string;
    panNumber?: string;
    state?: string;
    stateCode?: string;
    openingBalance: number;
    notes?: string;
  }
): PartyRecord {
  ensureInventoryCollections(state);
  const now = Date.now();
  const id = generateId('pty');
  const opening = round2(input.openingBalance || 0);

  const cleanAadhaar = input.aadhaarNumber?.replace(/\s+/g, '') || '';
  const cleanPan = input.panNumber?.trim().toUpperCase() || '';
  const hasKyc = Boolean(cleanAadhaar || cleanPan);

  const party: PartyRecord = {
    id,
    businessId: state.profile.id,
    branchId: input.branchId,
    name: input.name.trim(),
    category: input.category,
    mobile: input.mobile.trim(),
    address: input.address.trim(),
    gstin: input.gstin?.trim().toUpperCase() || undefined,
    aadhaarMasked: maskAadhaar(cleanAadhaar),
    panMasked: maskPan(cleanPan),
    hasKyc: hasKyc || undefined,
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

  if (hasKyc) {
    state.customerKyc[id] = {
      partyId: id,
      aadhaarNumber: cleanAadhaar || undefined,
      panNumber: cleanPan || undefined,
      updatedAt: now,
      updatedBy: actor.uid,
    };
  }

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

export function updatePartyKycOrDetails(
  state: BusinessDatabaseState,
  actor: Pick<UserAccount, 'uid' | 'name' | 'role'>,
  partyId: string,
  updates: {
    name?: string;
    mobile?: string;
    address?: string;
    gstin?: string;
    aadhaarNumber?: string;
    panNumber?: string;
  }
): PartyRecord {
  ensureInventoryCollections(state);
  const party = state.parties[partyId];
  if (!party) throw new Error('Party not found.');
  const now = Date.now();

  if (updates.name?.trim()) party.name = updates.name.trim();
  if (updates.mobile?.trim()) party.mobile = updates.mobile.trim();
  if (updates.address?.trim()) party.address = updates.address.trim();
  if (updates.gstin !== undefined) {
    party.gstin = updates.gstin.trim().toUpperCase() || undefined;
  }

  if (updates.aadhaarNumber !== undefined || updates.panNumber !== undefined) {
    const existingKyc = state.customerKyc[partyId];
    const nextAadhaar =
      updates.aadhaarNumber !== undefined
        ? updates.aadhaarNumber.replace(/\s+/g, '')
        : existingKyc?.aadhaarNumber || '';
    const nextPan =
      updates.panNumber !== undefined
        ? updates.panNumber.trim().toUpperCase()
        : existingKyc?.panNumber || '';

    party.aadhaarMasked = maskAadhaar(nextAadhaar);
    party.panMasked = maskPan(nextPan);
    party.hasKyc = Boolean(nextAadhaar || nextPan) || undefined;

    if (nextAadhaar || nextPan) {
      state.customerKyc[partyId] = {
        partyId,
        aadhaarNumber: nextAadhaar || undefined,
        panNumber: nextPan || undefined,
        updatedAt: now,
        updatedBy: actor.uid,
      };
    }
  }

  party.updatedAt = now;
  party.updatedBy = actor.uid;
  return party;
}

export function getInvoicePrefixForSeries(
  settings: BusinessDatabaseState['settings'],
  series: InvoiceSeriesType
): string {
  if (series === 'GST') return settings.gstInvoicePrefix || `GST/${settings.financialYear}/`;
  if (series === 'OWNER_NON_GST') {
    return settings.ownerNonGstPrefix || `OWN/${settings.financialYear}/`;
  }
  if (series === 'NON_GST') {
    return settings.nonGstInvoicePrefix || `NG/${settings.financialYear}/`;
  }
  const custom = (settings.customBillTypes || []).find((bt) => bt.id === series);
  if (custom) {
    return custom.prefix || `${custom.name.slice(0, 4).toUpperCase()}/${settings.financialYear}/`;
  }
  return settings.nonGstInvoicePrefix || `NG/${settings.financialYear}/`;
}

export function getNextInvoiceNumberPreview(
  state: BusinessDatabaseState,
  series: InvoiceSeriesType
): string {
  const fy = state.settings.financialYear || '2026-27';
  const fyCounters = state.settings.seriesCounters?.[fy];
  let seq: number;
  if (fyCounters && typeof fyCounters[series] === 'number') {
    seq = fyCounters[series];
  } else if (series === 'GST') {
    seq = state.settings.nextGstInvoiceNumber || 1;
  } else if (series === 'OWNER_NON_GST') {
    seq = state.settings.nextOwnerNonGstInvoiceNumber || 1;
  } else if (series === 'NON_GST') {
    seq = state.settings.nextNonGstInvoiceNumber || 1;
  } else {
    const custom = (state.settings.customBillTypes || []).find((bt) => bt.id === series);
    seq = custom?.nextNumber || 1;
  }
  const prefix = getInvoicePrefixForSeries(state.settings, series);
  const sep = prefix.endsWith('/') || prefix.endsWith('-') ? '' : '-';
  return `${prefix}${sep}${String(seq).padStart(3, '0')}`;
}

function isInvoiceNumberUsed(state: BusinessDatabaseState, normalizedNum: string): boolean {
  const safeKey = toRtdbSafeIndexKey(normalizedNum);
  if (state.indexes.invoiceNumbers?.[safeKey] || state.indexes.invoiceNumbers?.[normalizedNum]) return true;
  return Object.values(state.sales).some(
    (s) => s.status !== 'Draft' && normalizeIdentifier(s.invoiceNumber) === normalizedNum
  );
}

function allocateSeriesInvoiceNumber(
  ws: BusinessDatabaseState,
  series: InvoiceSeriesType,
  customInvoiceNumber?: string
): { invoiceNumber: string; overridden: boolean } {
  ensureInventoryCollections(ws);
  const fy = ws.settings.financialYear || '2026-27';
  if (!ws.settings.seriesCounters) ws.settings.seriesCounters = {};
  if (!ws.settings.seriesCounters[fy]) {
    ws.settings.seriesCounters[fy] = {
      GST: ws.settings.nextGstInvoiceNumber || 1,
      NON_GST: ws.settings.nextNonGstInvoiceNumber || 1,
      OWNER_NON_GST: ws.settings.nextOwnerNonGstInvoiceNumber || 1,
    };
  }

  const trimmedCustom = customInvoiceNumber?.trim();
  if (trimmedCustom) {
    const norm = normalizeIdentifier(trimmedCustom);
    if (isInvoiceNumberUsed(ws, norm)) {
      throw new Error(
        `Duplicate invoice number rejected: "${trimmedCustom}" is already used in this dealership.`
      );
    }
    const autoPreview = getNextInvoiceNumberPreview(ws, series);
    const overridden = normalizeIdentifier(autoPreview) !== norm;
    // Also advance counter if the user kept the auto-generated number
    if (!overridden) {
      ws.settings.seriesCounters[fy][series] = (ws.settings.seriesCounters[fy][series] || 1) + 1;
      if (series === 'GST') ws.settings.nextGstInvoiceNumber = ws.settings.seriesCounters[fy][series];
      else if (series === 'OWNER_NON_GST') {
        ws.settings.nextOwnerNonGstInvoiceNumber = ws.settings.seriesCounters[fy][series];
      } else if (series === 'NON_GST') {
        ws.settings.nextNonGstInvoiceNumber = ws.settings.seriesCounters[fy][series];
      } else if (ws.settings.customBillTypes) {
        const custom = ws.settings.customBillTypes.find((bt) => bt.id === series);
        if (custom) custom.nextNumber = ws.settings.seriesCounters[fy][series];
      }
    }
    return { invoiceNumber: trimmedCustom, overridden };
  }

  // Server-side atomic counter increment skipping any manually taken numbers
  const customType = (ws.settings.customBillTypes || []).find((bt) => bt.id === series);
  let seq = ws.settings.seriesCounters[fy][series] || customType?.nextNumber || 1;
  const prefix = getInvoicePrefixForSeries(ws.settings, series);
  const sep = prefix.endsWith('/') || prefix.endsWith('-') ? '' : '-';
  let candidate = `${prefix}${sep}${String(seq).padStart(3, '0')}`;
  while (isInvoiceNumberUsed(ws, normalizeIdentifier(candidate))) {
    seq++;
    candidate = `${prefix}${sep}${String(seq).padStart(3, '0')}`;
  }
  ws.settings.seriesCounters[fy][series] = seq + 1;
  if (series === 'GST') ws.settings.nextGstInvoiceNumber = seq + 1;
  else if (series === 'OWNER_NON_GST') ws.settings.nextOwnerNonGstInvoiceNumber = seq + 1;
  else if (series === 'NON_GST') ws.settings.nextNonGstInvoiceNumber = seq + 1;
  else if (customType) customType.nextNumber = seq + 1;

  return { invoiceNumber: candidate, overridden: false };
}

export interface CreateSaleInput {
  operationId: string;
  draftId?: string;
  branchId: string;
  customerId: string;
  invoiceType: 'GST' | 'NON_GST';
  invoiceSeries?: InvoiceSeriesType;
  transactionType?: SaleTransactionType;
  customInvoiceNumber?: string;
  invoiceDate: string;
  paymentMethod: PaymentMethod;
  paidCashAmount: number;
  paidBankAmount: number;
  dealerCommission?: number;
  status: 'Draft' | 'Finalized';
  additionalParticulars?: string[];
  sparesCombinedAmount?: number;
  sparesGstInclusive?: boolean;
  sparesGstRate?: number;
  sparesParticulars?: SparesParticularItem[];
  notes?: string;
  deliveryNote?: string;
  deliveryNoteDate?: string;
  termsOfDelivery?: string;
  deliveryDescription?: string;
  customerUpdates?: {
    aadhaarNumber?: string;
    panNumber?: string;
    address?: string;
    mobile?: string;
    gstin?: string;
  };
  items: Array<{
    itemType: 'vehicle' | 'spare_part';
    itemId: string;
    lotId?: string;
    dealerAssignmentId?: string;
    quantity: number;
    unitPrice?: number;
    gstInclusive?: boolean;
    discount?: number;
    chassisNumber?: string;
    motorNumber?: string;
    controllerNumber?: string;
    batterySerialNumber?: string;
    chargerSerialNumber?: string;
  }>;
}

/**
 * Trusted server-side sale invoice finalization supporting:
 * - Regular Sales & Dealer / Sales on Approval
 * - GST (CGST+SGST / IGST), Non-GST & Owner Non-GST series
 * - Mandatory Vehicle Chassis, Motor, Controller validation on sale
 * - Lot-level GST rate (5% or 18%) + GST Inclusive/Exclusive toggle
 * - EV Spares & Accessories combined or itemized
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
      const existingDraft = input.draftId ? ws.sales[input.draftId] : undefined;
      if (input.draftId) {
        if (!existingDraft) {
          throw new Error('Draft invoice not found.');
        }
        if (existingDraft.status !== 'Draft') {
          throw new Error(`Only Draft invoices can be edited or finalized (current status: ${existingDraft.status}).`);
        }
      }

      const customer = ws.parties[input.customerId];
      if (!customer) throw new Error('Selected customer/dealer does not exist.');

      if (input.customerUpdates) {
        updatePartyKycOrDetails(ws, actor, customer.id, input.customerUpdates);
      }

      const transactionType: SaleTransactionType = input.transactionType || 'REGULAR';
      if (transactionType === 'DEALER_APPROVAL' && customer.category !== 'Dealer' && customer.category !== 'Both') {
        throw new Error('Dealer Sale requires selecting a party with category Dealer.');
      }

      const matchedCustomType = input.invoiceSeries
        ? (ws.settings.customBillTypes || []).find((bt) => bt.id === input.invoiceSeries)
        : undefined;
      const effectiveInvoiceType: 'GST' | 'NON_GST' = matchedCustomType
        ? matchedCustomType.isGst
          ? 'GST'
          : 'NON_GST'
        : input.invoiceType;
      const invoiceSeries: InvoiceSeriesType = matchedCustomType
        ? matchedCustomType.id
        : effectiveInvoiceType === 'GST'
        ? 'GST'
        : input.invoiceSeries === 'OWNER_NON_GST'
        ? 'OWNER_NON_GST'
        : 'NON_GST';

      const sparesCombinedAmt = round2(Math.max(0, Number(input.sparesCombinedAmount || 0)));
      const sparesList = (input.sparesParticulars || []).filter((p) => p.particular.trim() && p.amount > 0);
      if ((!input.items || input.items.length === 0) && sparesCombinedAmt <= 0 && sparesList.length === 0) {
        throw new Error('Invoice must contain at least one item or EV spares/accessories amount.');
      }

      const isInterState =
        Boolean(customer.stateCode) &&
        customer.stateCode !== ws.profile.stateCode &&
        effectiveInvoiceType === 'GST';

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
      let evCogsRegular = 0;
      let evCogsDealer = 0;
      let spareCogsRegular = 0;
      let spareCogsDealer = 0;

      const seenVehicleIds = new Set<string>();
      const spareLotQtyRequested: Record<string, number> = {};
      const spareTotalQtyRequested: Record<string, number> = {};
      const dealerQtyRequested: Record<string, number> = {};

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

          // Requirement #13 & #17: Prevent regular invoice from selling With Dealer stock
          if (vehicle.status === 'Sold') {
            throw new Error(
              `EV ${vehicle.brand} ${vehicle.model} (${vehicle.chassisNumber || vehicle.id}) is not available (Current status: Sold).`
            );
          }
          if (transactionType === 'REGULAR') {
            if (vehicle.status === 'With Dealer') {
              throw new Error(
                `EV ${vehicle.brand} ${vehicle.model} is currently With Dealer (${vehicle.assignedDealerName || 'Dealer'}). It cannot be sold through a regular customer invoice.`
              );
            }
            if (input.status === 'Finalized' && vehicle.status !== 'Available') {
              throw new Error(
                `EV ${vehicle.brand} ${vehicle.model} (${vehicle.chassisNumber || vehicle.id}) is not available (Current status: ${vehicle.status}).`
              );
            }
          } else {
            // DEALER_APPROVAL: unit must stay assigned to the selected dealer for both drafts and finalization
            if (vehicle.status !== 'With Dealer' || vehicle.assignedDealerId !== customer.id) {
              throw new Error(
                `EV ${vehicle.brand} ${vehicle.model} is not currently assigned to dealer ${customer.name}.`
              );
            }
          }

          // Requirement #1: Mandatory Chassis, Motor, Controller on sale
          const finalChassis = normalizeIdentifier(
            reqItem.chassisNumber !== undefined ? reqItem.chassisNumber : vehicle.chassisNumber || ''
          );
          const finalMotor = normalizeIdentifier(
            reqItem.motorNumber !== undefined ? reqItem.motorNumber : vehicle.motorNumber || ''
          );
          const finalController = normalizeIdentifier(
            reqItem.controllerNumber !== undefined
              ? reqItem.controllerNumber
              : vehicle.controllerNumber || ''
          );
          const finalBattery = normalizeIdentifier(
            reqItem.batterySerialNumber !== undefined
              ? reqItem.batterySerialNumber
              : vehicle.batterySerialNumber || ''
          );
          const finalCharger = normalizeIdentifier(
            reqItem.chargerSerialNumber !== undefined
              ? reqItem.chargerSerialNumber
              : vehicle.chargerSerialNumber || ''
          );

          if (input.status === 'Finalized') {
            if (!finalChassis || !finalMotor || !finalController) {
              throw new Error(
                `Chassis Number, Motor Number, and Controller Number are mandatory before finalizing sale of ${vehicle.brand} ${vehicle.model}.`
              );
            }
          }

          // Check uniqueness if updated/provided on sale
          if (finalChassis && ws.indexes.chassisToVehicleId[finalChassis] && ws.indexes.chassisToVehicleId[finalChassis] !== vehicle.id) {
            throw new Error(`Duplicate chassis number rejected: ${finalChassis} belongs to another EV.`);
          }
          if (finalMotor && ws.indexes.motorToVehicleId[finalMotor] && ws.indexes.motorToVehicleId[finalMotor] !== vehicle.id) {
            throw new Error(`Duplicate motor number rejected: ${finalMotor} belongs to another EV.`);
          }

          // Only mutate vehicle master and indexes upon finalization (never during draft save)
          if (input.status === 'Finalized') {
            if (finalChassis && finalChassis !== vehicle.chassisNumber) {
              if (vehicle.chassisNumber) delete ws.indexes.chassisToVehicleId[vehicle.chassisNumber];
              vehicle.chassisNumber = finalChassis;
              ws.indexes.chassisToVehicleId[finalChassis] = vehicle.id;
            }
            if (finalMotor && finalMotor !== vehicle.motorNumber) {
              if (vehicle.motorNumber) delete ws.indexes.motorToVehicleId[vehicle.motorNumber];
              vehicle.motorNumber = finalMotor;
              ws.indexes.motorToVehicleId[finalMotor] = vehicle.id;
            }
            if (finalController) vehicle.controllerNumber = finalController;
            if (finalBattery) vehicle.batterySerialNumber = finalBattery;
            if (finalCharger) vehicle.chargerSerialNumber = finalCharger;
          }

          const unitPrice = round2(reqItem.unitPrice ?? vehicle.sellingPrice);
          if (unitPrice <= 0) throw new Error('Selling price must be positive.');
          const discount = round2(Math.max(0, reqItem.discount ?? 0));
          const gstCalc = calculateGstLine({
            unitAmount: unitPrice,
            quantity: 1,
            discount,
            gstRate: vehicle.gstRate,
            gstInclusive: Boolean(reqItem.gstInclusive),
            isTaxable: effectiveInvoiceType === 'GST',
            isInterState,
          });

          subtotal = round2(subtotal + unitPrice);
          discountTotal = round2(discountTotal + gstCalc.discount);
          taxableTotal = round2(taxableTotal + gstCalc.taxableAmount);
          cgstTotal = round2(cgstTotal + gstCalc.cgstAmount);
          sgstTotal = round2(sgstTotal + gstCalc.sgstAmount);
          igstTotal = round2(igstTotal + gstCalc.igstAmount);
          gstTotal = round2(gstTotal + gstCalc.gstAmount);
          totalCostOfGoods = round2(totalCostOfGoods + vehicle.totalCost);
          evTaxable = round2(evTaxable + gstCalc.taxableAmount);
          if (transactionType === 'DEALER_APPROVAL') {
            evCogsDealer = round2(evCogsDealer + vehicle.totalCost);
          } else {
            evCogsRegular = round2(evCogsRegular + vehicle.totalCost);
          }

          computedLines.push({
            id: generateId('sli'),
            itemType: 'vehicle',
            productCategory: 'Electric Vehicles',
            itemId: vehicle.id,
            dealerAssignmentId: reqItem.dealerAssignmentId,
            name: `${vehicle.brand} ${vehicle.model} ${vehicle.variant} (${vehicle.colour})`,
            skuOrChassis: finalChassis || vehicle.model || vehicle.id,
            motorNumber: finalMotor || undefined,
            controllerNumber: finalController || undefined,
            batterySerialNumber: finalBattery || undefined,
            chargerSerialNumber: finalCharger || undefined,
            hsnCode: vehicle.hsnCode,
            quantity: 1,
            unitPrice,
            gstInclusive: Boolean(reqItem.gstInclusive),
            unitCost: vehicle.totalCost,
            discount: gstCalc.discount,
            gstRate: gstCalc.gstRate,
            taxableAmount: gstCalc.taxableAmount,
            cgstAmount: gstCalc.cgstAmount,
            sgstAmount: gstCalc.sgstAmount,
            igstAmount: gstCalc.igstAmount,
            gstAmount: gstCalc.gstAmount,
            lineTotal: gstCalc.finalAmount,
          });
        } else {
          const part = ws.spareParts[reqItem.itemId];
          if (!part) throw new Error('Selected product not found.');

          let lot = reqItem.lotId ? ws.stockLots[reqItem.lotId] : undefined;
          if (!lot && transactionType === 'REGULAR') {
            const availableLots = getLotsForItem(ws, part.id).filter((l) => l.availableQty > 0);
            lot = availableLots[0];
          }

          if (transactionType === 'REGULAR') {
            if (lot) {
              spareLotQtyRequested[lot.id] = (spareLotQtyRequested[lot.id] || 0) + qty;
              if (
                input.status === 'Finalized' &&
                !ws.settings.allowNegativeStock &&
                lot.availableQty < spareLotQtyRequested[lot.id]
              ) {
                throw new Error(
                  `Insufficient stock in selected lot for ${part.name}. Available: ${lot.availableQty}, Requested: ${spareLotQtyRequested[lot.id]}.`
                );
              }
            } else {
              spareTotalQtyRequested[part.id] = (spareTotalQtyRequested[part.id] || 0) + qty;
              if (
                input.status === 'Finalized' &&
                !ws.settings.allowNegativeStock &&
                part.availableQty < spareTotalQtyRequested[part.id]
              ) {
                throw new Error(
                  `Insufficient stock for ${part.name} (${part.sku}). Available: ${part.availableQty}, Requested: ${spareTotalQtyRequested[part.id]}.`
                );
              }
            }
          } else {
            // DEALER_APPROVAL assignment validation
            const assignment = reqItem.dealerAssignmentId
              ? ws.dealerAssignments[reqItem.dealerAssignmentId]
              : Object.values(ws.dealerAssignments).find(
                  (a) =>
                    a.dealerId === customer.id &&
                    a.itemId === part.id &&
                    a.remainingQuantity >= qty &&
                    a.status !== 'Returned' &&
                    a.status !== 'Sold'
                );
            if (input.status === 'Finalized') {
              if (!assignment) {
                throw new Error(`No active dealer stock assignment found for ${part.name} under ${customer.name}.`);
              }
              dealerQtyRequested[assignment.id] = (dealerQtyRequested[assignment.id] || 0) + qty;
              if (assignment.remainingQuantity < dealerQtyRequested[assignment.id]) {
                throw new Error(`Dealer ${customer.name} only holds ${assignment.remainingQuantity} unit(s) of ${part.name}.`);
              }
            }
          }

          // Requirement #4: Automatically fetch applicable GST rate from the selected stock lot
          const applicableGstRate = lot ? lot.gstRate : part.gstRate;
          const unitCost = lot ? lot.purchasePrice : part.purchasePrice;
          const unitPrice = round2(reqItem.unitPrice ?? (lot ? lot.sellingPrice : part.sellingPrice));
          if (unitPrice <= 0) throw new Error('Selling price must be positive.');
          const discount = round2(Math.max(0, reqItem.discount ?? 0));

          const gstCalc = calculateGstLine({
            unitAmount: unitPrice,
            quantity: qty,
            discount,
            gstRate: applicableGstRate,
            gstInclusive: Boolean(reqItem.gstInclusive),
            isTaxable: effectiveInvoiceType === 'GST',
            isInterState,
          });
          const lineCogs = round2(unitCost * qty);

          subtotal = round2(subtotal + round2(unitPrice * qty));
          discountTotal = round2(discountTotal + gstCalc.discount);
          taxableTotal = round2(taxableTotal + gstCalc.taxableAmount);
          cgstTotal = round2(cgstTotal + gstCalc.cgstAmount);
          sgstTotal = round2(sgstTotal + gstCalc.sgstAmount);
          igstTotal = round2(igstTotal + gstCalc.igstAmount);
          gstTotal = round2(gstTotal + gstCalc.gstAmount);
          totalCostOfGoods = round2(totalCostOfGoods + lineCogs);
          spareTaxable = round2(spareTaxable + gstCalc.taxableAmount);
          if (transactionType === 'DEALER_APPROVAL') {
            spareCogsDealer = round2(spareCogsDealer + lineCogs);
          } else {
            spareCogsRegular = round2(spareCogsRegular + lineCogs);
          }

          computedLines.push({
            id: generateId('sli'),
            itemType: 'spare_part',
            productCategory: part.productCategory || 'Spare Parts',
            itemId: part.id,
            lotId: lot?.id,
            dealerAssignmentId: reqItem.dealerAssignmentId,
            name: part.name,
            skuOrChassis: part.sku,
            serialNumber: lot?.serialNumber || part.serialNumber,
            hsnCode: lot?.hsnCode || part.hsnCode,
            quantity: qty,
            unitPrice,
            gstInclusive: Boolean(reqItem.gstInclusive),
            unitCost,
            discount: gstCalc.discount,
            gstRate: gstCalc.gstRate,
            taxableAmount: gstCalc.taxableAmount,
            cgstAmount: gstCalc.cgstAmount,
            sgstAmount: gstCalc.sgstAmount,
            igstAmount: gstCalc.igstAmount,
            gstAmount: gstCalc.gstAmount,
            lineTotal: gstCalc.finalAmount,
          } as SaleLineItem);
        }
      }

      // Requirement #5: Simple EV Spares / Accessories (Combined OR Itemized Particulars)
      const effectiveSparesTotal =
        sparesList.length > 0
          ? round2(sparesList.reduce((s, p) => s + Number(p.amount || 0), 0))
          : sparesCombinedAmt;

      if (effectiveSparesTotal > 0) {
        if (sparesList.length > 0) {
          for (const sp of sparesList) {
            const spRate = sp.gstRate ?? (ws.settings.defaultSpareGstRate || 18);
            const gstCalc = calculateGstLine({
              unitAmount: Number(sp.amount),
              quantity: 1,
              discount: 0,
              gstRate: spRate,
              gstInclusive: Boolean(input.sparesGstInclusive),
              isTaxable: effectiveInvoiceType === 'GST',
              isInterState,
            });
            subtotal = round2(subtotal + Number(sp.amount));
            taxableTotal = round2(taxableTotal + gstCalc.taxableAmount);
            cgstTotal = round2(cgstTotal + gstCalc.cgstAmount);
            sgstTotal = round2(sgstTotal + gstCalc.sgstAmount);
            igstTotal = round2(igstTotal + gstCalc.igstAmount);
            gstTotal = round2(gstTotal + gstCalc.gstAmount);
            spareTaxable = round2(spareTaxable + gstCalc.taxableAmount);

            if (sp.isStockManaged && sp.linkedStockItemId) {
              const part = ws.spareParts[sp.linkedStockItemId];
              if (part) {
                const qty = Math.max(1, Number(sp.quantity || 1));
                const unitCost = part.purchasePrice;
                const lineCogs = round2(unitCost * qty);
                totalCostOfGoods = round2(totalCostOfGoods + lineCogs);
                spareCogsRegular = round2(spareCogsRegular + lineCogs);
              }
            }
          }
        } else {
          const spRate = input.sparesGstRate ?? (ws.settings.defaultSpareGstRate || 18);
          const gstCalc = calculateGstLine({
            unitAmount: effectiveSparesTotal,
            quantity: 1,
            discount: 0,
            gstRate: spRate,
            gstInclusive: Boolean(input.sparesGstInclusive),
            isTaxable: effectiveInvoiceType === 'GST',
            isInterState,
          });
          subtotal = round2(subtotal + effectiveSparesTotal);
          taxableTotal = round2(taxableTotal + gstCalc.taxableAmount);
          cgstTotal = round2(cgstTotal + gstCalc.cgstAmount);
          sgstTotal = round2(sgstTotal + gstCalc.sgstAmount);
          igstTotal = round2(igstTotal + gstCalc.igstAmount);
          gstTotal = round2(gstTotal + gstCalc.gstAmount);
          spareTaxable = round2(spareTaxable + gstCalc.taxableAmount);
        }
      }

      const grandTotal = round2(taxableTotal + gstTotal);
      const dealerCommission =
        transactionType === 'DEALER_APPROVAL'
          ? round2(Math.max(0, Number(input.dealerCommission || 0)))
          : 0;
      const netCollectible = round2(Math.max(0, grandTotal - dealerCommission));

      let paidCash = round2(Math.max(0, input.paidCashAmount || 0));
      let paidBank = round2(Math.max(0, input.paidBankAmount || 0));

      // Drafts never auto-assume full Cash/Bank receipt; balanceDue comes only from explicitly recorded amounts.
      if (input.status === 'Finalized') {
        if (input.paymentMethod === 'Cash') {
          paidCash = netCollectible;
          paidBank = 0;
        } else if (
          input.paymentMethod === 'Bank' ||
          input.paymentMethod === 'UPI' ||
          input.paymentMethod === 'Card'
        ) {
          paidCash = 0;
          paidBank = netCollectible;
        } else if (input.paymentMethod === 'Credit') {
          paidCash = 0;
          paidBank = 0;
        }
      }

      const paidTotal = round2(paidCash + paidBank);
      if (paidTotal - netCollectible > 0.01) {
        throw new Error('Paid amount cannot exceed net invoice payable.');
      }
      const balanceDue = round2(Math.max(0, netCollectible - paidTotal));
      const grossProfit = round2(taxableTotal - totalCostOfGoods - dealerCommission);

      const now = Date.now();
      const id = existingDraft ? existingDraft.id : generateId('inv');
      let invoiceNumber: string;
      let invoiceNumberOverridden = false;

      if (input.status === 'Draft') {
        const trimmedCustom = input.customInvoiceNumber?.trim();
        invoiceNumber =
          trimmedCustom && !trimmedCustom.toUpperCase().startsWith('DRAFT-')
            ? trimmedCustom
            : existingDraft?.invoiceNumber || `DRAFT-${now.toString().slice(-5)}`;
      } else {
        const rawCustom = input.customInvoiceNumber?.trim();
        const customForFinal =
          rawCustom && !rawCustom.toUpperCase().startsWith('DRAFT-') ? rawCustom : undefined;
        const allocated = allocateSeriesInvoiceNumber(
          ws,
          invoiceSeries,
          customForFinal
        );
        invoiceNumber = allocated.invoiceNumber;
        invoiceNumberOverridden = allocated.overridden;
        ws.indexes.invoiceNumbers![toRtdbSafeIndexKey(invoiceNumber)] = id;
      }

      const invoice: SaleInvoiceRecord = {
        id,
        businessId: ws.profile.id,
        branchId: input.branchId,
        invoiceNumber,
        invoiceType: effectiveInvoiceType,
        invoiceSeries,
        customBillTypeName: matchedCustomType?.name,
        transactionType,
        invoiceNumberOverridden: invoiceNumberOverridden || undefined,
        invoiceDate: input.invoiceDate || todayISO(),
        customerId: customer.id,
        customerName: customer.name,
        customerMobile: customer.mobile,
        customerAddress: customer.address,
        customerGstin: customer.gstin,
        dealerCommission: dealerCommission > 0 ? dealerCommission : undefined,
        isInterState,
        items: computedLines,
        sparesCombinedAmount: effectiveSparesTotal > 0 ? effectiveSparesTotal : undefined,
        sparesGstInclusive: effectiveSparesTotal > 0 ? Boolean(input.sparesGstInclusive) : undefined,
        sparesGstRate: effectiveSparesTotal > 0 ? (input.sparesGstRate ?? (ws.settings.defaultSpareGstRate || 18)) : undefined,
        sparesParticulars: sparesList.length > 0 ? sparesList : undefined,
        additionalParticulars:
          input.additionalParticulars && input.additionalParticulars.some((l) => l.trim())
            ? input.additionalParticulars.filter((l) => l.trim())
            : undefined,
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
        creditedAmount: 0,
        status: input.status,
        finalizedAt: input.status === 'Finalized' ? now : undefined,
        operationId: input.operationId,
        notes: input.notes?.trim() || undefined,
        deliveryNote: input.deliveryNote?.trim() || undefined,
        deliveryNoteDate: input.deliveryNoteDate?.trim() || undefined,
        termsOfDelivery: input.termsOfDelivery?.trim() || undefined,
        deliveryDescription: input.deliveryDescription?.trim() || undefined,
        createdAt: existingDraft ? existingDraft.createdAt : now,
        updatedAt: now,
        createdBy: existingDraft ? existingDraft.createdBy : actor.uid,
        updatedBy: actor.uid,
      };

      ws.sales[id] = invoice;

      if (input.status === 'Finalized') {
        if (invoiceNumberOverridden) {
          appendAuditLog(ws, actor, {
            action: 'INVOICE_NUMBER_OVERRIDDEN',
            entityType: 'sale',
            entityId: id,
            summary: `Custom invoice number "${invoiceNumber}" used for series ${invoiceSeries}`,
            branchId: input.branchId,
          });
        }

        // 1. Deduct stock & record movements
        for (const line of computedLines) {
          if (line.itemType === 'vehicle') {
            const v = ws.vehicles[line.itemId];
            v.status = 'Sold';
            v.soldInvoiceId = id;
            v.soldDate = invoice.invoiceDate;
            v.updatedAt = now;
            v.updatedBy = actor.uid;

            if (transactionType === 'DEALER_APPROVAL') {
              const assignment = line.dealerAssignmentId
                ? ws.dealerAssignments[line.dealerAssignmentId]
                : Object.values(ws.dealerAssignments).find(
                    (a) =>
                      a.dealerId === customer.id &&
                      a.itemType === 'vehicle' &&
                      a.itemId === v.id &&
                      a.status === 'With Dealer'
                  );
              if (assignment) {
                assignment.soldQuantity = 1;
                assignment.remainingQuantity = 0;
                assignment.status = 'Sold';
                assignment.updatedAt = now;
              }
            }

            const mvId = generateId('smv');
            ws.stockMovements[mvId] = {
              id: mvId,
              businessId: ws.profile.id,
              branchId: input.branchId,
              itemType: 'vehicle',
              itemId: v.id,
              itemName: line.name,
              skuOrChassis: v.chassisNumber || v.model || v.id,
              movementType: transactionType === 'DEALER_APPROVAL' ? 'DEALER_SALE' : 'SALE',
              quantityChange: -1,
              unitCost: v.totalCost,
              totalValue: v.totalCost,
              balanceAfter: 0,
              referenceType: 'sale',
              referenceId: id,
              referenceNumber: invoiceNumber,
              date: invoice.invoiceDate,
              notes:
                transactionType === 'DEALER_APPROVAL'
                  ? `Dealer Sale via ${customer.name}`
                  : `Sold to ${customer.name}`,
              createdAt: now,
              updatedAt: now,
              createdBy: actor.uid,
              updatedBy: actor.uid,
              status: 'active',
            };
          } else {
            const p = ws.spareParts[line.itemId];
            if (transactionType === 'DEALER_APPROVAL') {
              p.withDealerQty = round2(Math.max(0, (p.withDealerQty || 0) - line.quantity));
              const assignment = line.dealerAssignmentId
                ? ws.dealerAssignments[line.dealerAssignmentId]
                : Object.values(ws.dealerAssignments).find(
                    (a) =>
                      a.dealerId === customer.id &&
                      a.itemId === p.id &&
                      a.remainingQuantity >= line.quantity &&
                      a.status !== 'Returned' &&
                      a.status !== 'Sold'
                  );
              if (assignment) {
                assignment.soldQuantity = round2(assignment.soldQuantity + line.quantity);
                assignment.remainingQuantity = round2(assignment.remainingQuantity - line.quantity);
                assignment.status = assignment.remainingQuantity <= 0 ? 'Sold' : 'Partially Sold';
                assignment.updatedAt = now;
                if (assignment.lotId && ws.stockLots[assignment.lotId]) {
                  const lot = ws.stockLots[assignment.lotId];
                  lot.withDealerQty = round2(Math.max(0, lot.withDealerQty - line.quantity));
                  lot.status = lot.availableQty <= 0 && lot.withDealerQty <= 0 ? 'exhausted' : 'active';
                }
              }
            } else {
              deductStockFromLots(ws, p.id, line.quantity, line.lotId);
              p.availableQty = round2(p.availableQty - line.quantity);
            }
            p.updatedAt = now;
            p.updatedBy = actor.uid;

            const mvId = generateId('smv');
            ws.stockMovements[mvId] = {
              id: mvId,
              businessId: ws.profile.id,
              branchId: input.branchId,
              itemType: 'spare_part',
              itemId: p.id,
              lotId: line.lotId,
              itemName: p.name,
              skuOrChassis: p.sku,
              movementType: transactionType === 'DEALER_APPROVAL' ? 'DEALER_SALE' : 'SALE',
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

            if (p.availableQty <= p.minStock && transactionType === 'REGULAR') {
              pushNotification(ws, input.branchId, {
                title: 'Low Stock Warning',
                message: `${p.name} (${p.sku}) reached ${p.availableQty} ${p.unit} after invoice ${invoiceNumber}.`,
                severity: 'warning',
              });
            }
          }
        }

        // Deduct itemized stock-managed accessories only when explicitly linked
        for (const sp of sparesList) {
          if (sp.isStockManaged && sp.linkedStockItemId) {
            const p = ws.spareParts[sp.linkedStockItemId];
            if (p) {
              const spQty = Math.max(1, Number(sp.quantity || 1));
              if (!ws.settings.allowNegativeStock && p.availableQty < spQty) {
                throw new Error(`Insufficient stock for accessory ${p.name}.`);
              }
              deductStockFromLots(ws, p.id, spQty, sp.linkedLotId);
              p.availableQty = round2(p.availableQty - spQty);
              p.updatedAt = now;

              const mvId = generateId('smv');
              ws.stockMovements[mvId] = {
                id: mvId,
                businessId: ws.profile.id,
                branchId: input.branchId,
                itemType: 'spare_part',
                itemId: p.id,
                lotId: sp.linkedLotId,
                itemName: p.name,
                skuOrChassis: p.sku,
                movementType: 'SALE',
                quantityChange: -spQty,
                unitCost: p.purchasePrice,
                totalValue: round2(p.purchasePrice * spQty),
                balanceAfter: p.availableQty,
                referenceType: 'sale',
                referenceId: id,
                referenceNumber: invoiceNumber,
                date: invoice.invoiceDate,
                notes: `Stock accessory sold on ${invoiceNumber}`,
                createdAt: now,
                updatedAt: now,
                createdBy: actor.uid,
                updatedBy: actor.uid,
                status: 'active',
              };
            }
          }
        }

        // 2. Customer / Dealer Ledger Entries
        addPartyLedgerEntry(ws, actor.uid, {
          branchId: input.branchId,
          partyId: customer.id,
          date: invoice.invoiceDate,
          entryType: transactionType === 'DEALER_APPROVAL' ? 'DEALER_SALE' : 'SALE',
          referenceId: id,
          referenceNumber: invoiceNumber,
          description: `Invoice ${invoiceNumber} (${effectiveInvoiceType}${transactionType === 'DEALER_APPROVAL' ? ' · Dealer' : ''})`,
          amountDelta: grandTotal,
        });

        if (dealerCommission > 0) {
          addPartyLedgerEntry(ws, actor.uid, {
            branchId: input.branchId,
            partyId: customer.id,
            date: invoice.invoiceDate,
            entryType: 'DEALER_COMMISSION',
            referenceId: id,
            referenceNumber: invoiceNumber,
            description: `Dealer Commission / Margin on ${invoiceNumber}`,
            amountDelta: -dealerCommission,
          });
        }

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

        // 3. Balanced Double-Entry Accounting Journal
        const lines = [];
        if (paidCash > 0) lines.push(buildJournalLine('1001', paidCash, 0));
        if (paidBank > 0) lines.push(buildJournalLine('1002', paidBank, 0));
        if (balanceDue > 0) lines.push(buildJournalLine('1200', balanceDue, 0));
        if (dealerCommission > 0) lines.push(buildJournalLine('5800', dealerCommission, 0));
        if (evTaxable > 0) lines.push(buildJournalLine('4001', 0, evTaxable));
        if (spareTaxable > 0) lines.push(buildJournalLine('4002', 0, spareTaxable));
        if (gstTotal > 0) lines.push(buildJournalLine('2100', 0, gstTotal));
        if (evCogsRegular > 0) {
          lines.push(buildJournalLine('5001', evCogsRegular, 0));
          lines.push(buildJournalLine('1100', 0, evCogsRegular));
        }
        if (evCogsDealer > 0) {
          lines.push(buildJournalLine('5001', evCogsDealer, 0));
          lines.push(buildJournalLine('1120', 0, evCogsDealer));
        }
        if (spareCogsRegular > 0) {
          lines.push(buildJournalLine('5002', spareCogsRegular, 0));
          lines.push(buildJournalLine('1110', 0, spareCogsRegular));
        }
        if (spareCogsDealer > 0) {
          lines.push(buildJournalLine('5002', spareCogsDealer, 0));
          lines.push(buildJournalLine('1120', 0, spareCogsDealer));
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

        if (paidCash > 0) {
          const pmtId = generateId('pmt');
          ws.payments[pmtId] = {
            id: pmtId,
            businessId: ws.profile.id,
            branchId: input.branchId,
            referenceNumber: `REC-${invoiceNumber}`,
            date: invoice.invoiceDate,
            category: transactionType === 'DEALER_APPROVAL' ? 'Dealer Payment' : 'Customer Payment',
            direction: 'IN',
            mode: 'Cash',
            amount: paidCash,
            partyId: customer.id,
            partyName: customer.name,
            linkedInvoiceId: id,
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
            category: transactionType === 'DEALER_APPROVAL' ? 'Dealer Payment' : 'Customer Payment',
            direction: 'IN',
            mode: input.paymentMethod === 'UPI' ? 'UPI' : input.paymentMethod === 'Card' ? 'Card' : 'Bank',
            amount: paidBank,
            partyId: customer.id,
            partyName: customer.name,
            linkedInvoiceId: id,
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
          summary: `Finalized ${invoiceNumber} for ${customer.name} (${transactionType}, Total: ₹${grandTotal})`,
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
export interface DealerCommissionSummary {
  dispatchedValue: number;
  soldValue: number;
  returnedValue: number;
  expectedCommission: number;
  earnedCommission: number;
  paidCommission: number;
  advanceTotal: number;
  heldUnits: number;
}

/**
 * Computes Dealer Ledger metrics cleanly separating Expected Commission (from active/non-returned dispatches),
 * Earned Commission (strictly from finalized dealer sales/ledger entries, never drafts), and Paid Out Commission.
 */
export function computeDealerCommissionSummary(
  state: BusinessDatabaseState,
  dealerId: string
): DealerCommissionSummary {
  const assignments = Object.values(state.dealerAssignments || {}).filter(
    (a) => a.dealerId === dealerId
  );
  const finalizedDealerSales = Object.values(state.sales || {}).filter(
    (s) =>
      s.status === 'Finalized' &&
      s.customerId === dealerId &&
      s.transactionType === 'DEALER_APPROVAL'
  );
  const ledgerCommissionEntries = Object.values(state.partyLedgers || {}).filter(
    (l) => l.partyId === dealerId && l.entryType === 'DEALER_COMMISSION'
  );
  const payoutEntries = Object.values(state.payments || {}).filter(
    (p) => p.partyId === dealerId && p.direction === 'OUT' && p.status !== 'cancelled'
  );

  let dispatchedValue = 0;
  let soldValue = 0;
  let returnedValue = 0;
  let expectedCommission = 0;
  let advanceTotal = 0;
  let heldUnits = 0;

  for (const a of assignments) {
    const unitPrice = a.agreedPrice || a.originalUnitCost;
    dispatchedValue = round2(dispatchedValue + unitPrice * a.quantity);
    soldValue = round2(soldValue + unitPrice * a.soldQuantity);
    returnedValue = round2(returnedValue + unitPrice * a.returnedQuantity);
    const nonReturnedQty = Math.max(0, a.quantity - a.returnedQuantity);
    expectedCommission = round2(expectedCommission + (a.commissionAmount || 0) * nonReturnedQty);
    advanceTotal = round2(advanceTotal + (a.advanceReceived || 0));
    heldUnits += a.remainingQuantity;
  }

  const earnedFromLedger = round2(
    ledgerCommissionEntries.reduce((sum, entry) => sum + Math.abs(entry.amountDelta), 0)
  );
  const earnedFromSales = round2(
    finalizedDealerSales.reduce((sum, inv) => sum + (inv.dealerCommission || 0), 0)
  );
  const earnedCommission = round2(Math.max(earnedFromLedger, earnedFromSales));
  const paidCommission = round2(payoutEntries.reduce((sum, p) => sum + (p.amount || 0), 0));

  return {
    dispatchedValue,
    soldValue,
    returnedValue,
    expectedCommission,
    earnedCommission,
    paidCommission,
    advanceTotal,
    heldUnits,
  };
}

export function deleteSaleInvoiceWithAuthorization(
  state: BusinessDatabaseState,
  actor: Pick<UserAccount, 'uid' | 'name' | 'role'>,
  input: {
    invoiceId: string;
    operationId: string;
    ownerAuthorized: boolean;
    authorizedByEmail: string;
  }
): { deletedInvoiceId: string } {
  if (!input.ownerAuthorized) {
    throw new Error('Owner password authorization is required to delete a bill.');
  }

  const { result } = runAtomicOperation<{ deletedInvoiceId: string }>(
    state,
    input.operationId,
    (ws) => {
      const inv = ws.sales[input.invoiceId];
      if (!inv) throw new Error('Invoice not found.');

      const now = Date.now();
      if (inv.status === 'Finalized') {
        for (const line of inv.items) {
          if (line.itemType === 'vehicle') {
            const v = ws.vehicles[line.itemId];
            if (v) {
              v.status = inv.transactionType === 'DEALER_APPROVAL' ? 'With Dealer' : 'Available';
              v.soldInvoiceId = undefined;
              v.soldDate = undefined;
              v.updatedAt = now;
              v.updatedBy = actor.uid;
            }
            if (inv.transactionType === 'DEALER_APPROVAL') {
              const assignment = line.dealerAssignmentId
                ? ws.dealerAssignments[line.dealerAssignmentId]
                : Object.values(ws.dealerAssignments).find(
                    (a) => a.dealerId === inv.customerId && a.itemId === line.itemId
                  );
              if (assignment) {
                assignment.soldQuantity = Math.max(0, assignment.soldQuantity - 1);
                assignment.remainingQuantity = round2(assignment.remainingQuantity + 1);
                assignment.status = 'With Dealer';
                assignment.updatedAt = now;
              }
            }
          } else {
            const p = ws.spareParts[line.itemId];
            if (p) {
              if (inv.transactionType === 'DEALER_APPROVAL') {
                p.withDealerQty = round2((p.withDealerQty || 0) + line.quantity);
              } else {
                p.availableQty = round2(p.availableQty + line.quantity);
              }
              p.updatedAt = now;
              p.updatedBy = actor.uid;
            }
            if (line.lotId && ws.stockLots[line.lotId]) {
              const lot = ws.stockLots[line.lotId];
              if (inv.transactionType === 'DEALER_APPROVAL') {
                lot.withDealerQty = round2(lot.withDealerQty + line.quantity);
              } else {
                lot.availableQty = round2(lot.availableQty + line.quantity);
              }
              lot.status = 'active';
              lot.updatedAt = now;
            }
          }
        }
      }

      const safeKey = toRtdbSafeIndexKey(inv.invoiceNumber);
      if (ws.indexes.invoiceNumbers) {
        delete ws.indexes.invoiceNumbers[safeKey];
        delete ws.indexes.invoiceNumbers[normalizeIdentifier(inv.invoiceNumber)];
      }

      for (const [lid, entry] of Object.entries(ws.partyLedgers || {})) {
        if (entry.referenceId === inv.id) delete ws.partyLedgers[lid];
      }
      for (const [pid, pmt] of Object.entries(ws.payments || {})) {
        if (pmt.linkedInvoiceId === inv.id) delete ws.payments[pid];
      }
      for (const [jid, je] of Object.entries(ws.journalEntries || {})) {
        if (je.sourceId === inv.id) delete ws.journalEntries[jid];
      }
      for (const [mid, mv] of Object.entries(ws.stockMovements || {})) {
        if (mv.referenceId === inv.id) delete ws.stockMovements[mid];
      }

      const party = ws.parties[inv.customerId];
      if (party) {
        const remainingLedger = Object.values(ws.partyLedgers || {}).filter(
          (l) => l.partyId === party.id
        );
        party.currentBalance = round2(
          remainingLedger.reduce((sum, l) => sum + l.amountDelta, 0)
        );
        party.updatedAt = now;
      }

      delete ws.sales[inv.id];

      appendAuditLog(ws, actor, {
        action: 'INVOICE_DELETED_AUTHORIZED',
        entityType: 'sale',
        entityId: inv.id,
        summary: `Deleted bill ${inv.invoiceNumber} (${inv.status}, ₹${inv.grandTotal}) authorized by ${input.authorizedByEmail}`,
        branchId: inv.branchId,
      });

      return { result: { deletedInvoiceId: inv.id }, resultId: inv.id };
    }
  );
  return result;
}

export function deletePartyWithAuthorization(
  state: BusinessDatabaseState,
  actor: Pick<UserAccount, 'uid' | 'name' | 'role'>,
  input: {
    partyId: string;
    operationId: string;
    ownerAuthorized: boolean;
    authorizedByEmail: string;
  }
): { deletedPartyId: string } {
  if (!input.ownerAuthorized) {
    throw new Error('Owner password authorization is required to delete a party.');
  }

  const { result } = runAtomicOperation<{ deletedPartyId: string }>(
    state,
    input.operationId,
    (ws) => {
      const party = ws.parties[input.partyId];
      if (!party) throw new Error('Party not found.');

      const deletedPaymentIds = new Set<string>();
      for (const [pid, pmt] of Object.entries(ws.payments || {})) {
        if (pmt.partyId === party.id) {
          deletedPaymentIds.add(pid);
          delete ws.payments[pid];
        }
      }
      for (const [lid, entry] of Object.entries(ws.partyLedgers || {})) {
        if (entry.partyId === party.id) delete ws.partyLedgers[lid];
      }
      for (const [jid, je] of Object.entries(ws.journalEntries || {})) {
        if (je.sourceId === party.id || deletedPaymentIds.has(je.sourceId)) {
          delete ws.journalEntries[jid];
        }
      }
      if (ws.customerKyc) delete ws.customerKyc[party.id];
      delete ws.parties[party.id];

      appendAuditLog(ws, actor, {
        action: 'PARTY_DELETED_AUTHORIZED',
        entityType: 'party',
        entityId: party.id,
        summary: `Deleted party ${party.name} (${party.category}) and associated ledger/payment amounts authorized by ${input.authorizedByEmail}`,
        branchId: party.branchId || 'br_main_showroom',
      });

      return { result: { deletedPartyId: party.id }, resultId: party.id };
    }
  );
  return result;
}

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
        if (line.lotId && ws.stockLots[line.lotId]) {
          const lot = ws.stockLots[line.lotId];
          lot.availableQty = round2(lot.availableQty + line.quantity);
          lot.status = 'active';
          lot.updatedAt = now;
        }
        const mvId = generateId('smv');
        ws.stockMovements[mvId] = {
          id: mvId,
          businessId: ws.profile.id,
          branchId: inv.branchId,
          itemType: 'spare_part',
          itemId: line.itemId,
          lotId: line.lotId,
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

    addPartyLedgerEntry(ws, actor.uid, {
      branchId: inv.branchId,
      partyId: inv.customerId,
      date: today,
      entryType: input.mode === 'CANCEL' ? 'SALE_CANCEL' : 'SALE_RETURN',
      referenceId: inv.id,
      referenceNumber: inv.invoiceNumber,
      description: `${input.mode === 'CANCEL' ? 'Cancelled' : 'Sales Return'} ${inv.invoiceNumber}: ${input.reason}`,
      amountDelta: -inv.balanceDue,
    });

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

/**
 * Customer Credit Note System (Requirement #6):
 * - Supports Partial, Full, Sales Return, Price Adjustment, Discount Adjustment
 * - Automatically updates Customer Ledger, Outstanding Receivable, GST Adjustments & Journal
 * - Does NOT restore inventory unless includesPhysicalReturn === true
 */
export function createCreditNote(
  state: BusinessDatabaseState,
  actor: Pick<UserAccount, 'uid' | 'name' | 'role'>,
  input: {
    operationId: string;
    branchId: string;
    customerId: string;
    originalInvoiceId?: string;
    date: string;
    type: CreditNoteType;
    reason: string;
    amount: number; // total credit note value including GST if GST invoice
    gstRate?: number; // optional GST rate; derived from invoice if linked
    includesPhysicalReturn?: boolean;
    returnedVehicleIds?: string[];
    returnedSpareItems?: Array<{ sparePartId: string; lotId?: string; quantity: number }>;
    refundMode?: 'None' | 'Cash' | 'Bank' | 'UPI' | 'Card';
    refundAmount?: number;
  }
): { creditNote: CreditNoteRecord; deduplicated: boolean } {
  const { result, deduplicated } = runAtomicOperation<CreditNoteRecord>(
    state,
    input.operationId,
    (ws) => {
      const customer = ws.parties[input.customerId];
      if (!customer) throw new Error('Customer not found.');
      if (!input.reason || input.reason.trim().length < 2) {
        throw new Error('Reason is required for creating a credit note.');
      }
      const totalAmount = round2(Number(input.amount));
      if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
        throw new Error('Credit note amount must be greater than zero.');
      }

      const invoice = input.originalInvoiceId ? ws.sales[input.originalInvoiceId] : undefined;
      if (input.originalInvoiceId && !invoice) {
        throw new Error('Referenced original invoice not found.');
      }
      if (invoice && invoice.customerId !== customer.id) {
        throw new Error('Original invoice belongs to a different customer.');
      }
      if (invoice) {
        const remainingCred = round2(invoice.grandTotal - (invoice.creditedAmount || 0));
        if (totalAmount - remainingCred > 0.01) {
          throw new Error(
            `Credit note amount (₹${totalAmount}) exceeds remaining invoice value (₹${remainingCred}).`
          );
        }
      }

      const isGst = invoice ? invoice.invoiceType === 'GST' : Number(input.gstRate || 0) > 0;
      const isInterState = invoice ? invoice.isInterState : false;
      const effectiveGstRate =
        input.gstRate !== undefined
          ? Number(input.gstRate)
          : invoice && invoice.taxableTotal > 0 && invoice.gstTotal > 0
          ? round2((invoice.gstTotal / invoice.taxableTotal) * 100)
          : 0;

      const gstCalc = calculateGstLine({
        unitAmount: totalAmount,
        quantity: 1,
        gstRate: isGst ? effectiveGstRate : 0,
        gstInclusive: true,
        isTaxable: isGst && effectiveGstRate > 0,
        isInterState,
      });

      const refundMode = input.refundMode || 'None';
      const refundAmount =
        refundMode === 'None' ? 0 : round2(Math.min(totalAmount, Math.max(0, Number(input.refundAmount ?? totalAmount))));

      const seq = ws.settings.nextCreditNoteNumber || 1;
      ws.settings.nextCreditNoteNumber = seq + 1;
      const prefix = ws.settings.creditNotePrefix || `CN/${ws.settings.financialYear}/`;
      const sep = prefix.endsWith('/') || prefix.endsWith('-') ? '' : '-';
      const creditNoteNumber = `${prefix}${sep}${String(seq).padStart(3, '0')}`;

      const now = Date.now();
      const date = input.date || todayISO();
      const id = generateId('cn');

      const creditNote: CreditNoteRecord = {
        id,
        businessId: ws.profile.id,
        branchId: input.branchId,
        creditNoteNumber,
        date,
        customerId: customer.id,
        customerName: customer.name,
        originalInvoiceId: invoice?.id,
        originalInvoiceNumber: invoice?.invoiceNumber,
        type: input.type,
        reason: input.reason.trim(),
        taxableAmount: gstCalc.taxableAmount,
        cgstAmount: gstCalc.cgstAmount,
        sgstAmount: gstCalc.sgstAmount,
        igstAmount: gstCalc.igstAmount,
        gstAmount: gstCalc.gstAmount,
        totalAmount,
        includesPhysicalReturn: Boolean(input.includesPhysicalReturn),
        returnedVehicleIds: input.returnedVehicleIds,
        returnedSpareItems: input.returnedSpareItems,
        refundAmount,
        refundMode,
        refundStatus: refundAmount > 0 ? 'Refunded' : 'Not Applicable',
        refundDate: refundAmount > 0 ? date : undefined,
        operationId: input.operationId,
        createdAt: now,
        updatedAt: now,
        createdBy: actor.uid,
        updatedBy: actor.uid,
        status: 'active',
      };

      ws.creditNotes[id] = creditNote;

      if (invoice) {
        invoice.creditedAmount = round2((invoice.creditedAmount || 0) + totalAmount);
        invoice.balanceDue = round2(Math.max(0, invoice.balanceDue - totalAmount + refundAmount));
        invoice.updatedAt = now;
        invoice.updatedBy = actor.uid;
      }

      // 1. Update Customer Ledger: Credit note reduces customer's receivable
      addPartyLedgerEntry(ws, actor.uid, {
        branchId: input.branchId,
        partyId: customer.id,
        date,
        entryType: 'CREDIT_NOTE',
        referenceId: id,
        referenceNumber: creditNoteNumber,
        description: `Credit Note ${creditNoteNumber} (${input.type})${invoice ? ` vs ${invoice.invoiceNumber}` : ''}: ${creditNote.reason}`,
        amountDelta: -totalAmount,
      });

      if (refundAmount > 0) {
        addPartyLedgerEntry(ws, actor.uid, {
          branchId: input.branchId,
          partyId: customer.id,
          date,
          entryType: 'PAYMENT_OUT',
          referenceId: id,
          referenceNumber: creditNoteNumber,
          description: `Refund for Credit Note ${creditNoteNumber} (${refundMode})`,
          amountDelta: refundAmount,
        });

        const pmtId = generateId('pmt');
        ws.payments[pmtId] = {
          id: pmtId,
          businessId: ws.profile.id,
          branchId: input.branchId,
          referenceNumber: `REF-${creditNoteNumber}`,
          date,
          category: 'Other Payment',
          direction: 'OUT',
          mode: refundMode === 'None' ? 'Cash' : refundMode,
          amount: refundAmount,
          partyId: customer.id,
          partyName: customer.name,
          linkedInvoiceId: invoice?.id,
          linkedCreditNoteId: id,
          reason: creditNote.reason,
          description: `Credit Note Refund ${creditNoteNumber}`,
          operationId: `${input.operationId}_refund`,
          status: 'posted',
          createdAt: now,
          updatedAt: now,
          createdBy: actor.uid,
          updatedBy: actor.uid,
        };
      }

      // 2. Restore inventory ONLY if includesPhysicalReturn === true
      let evRestoredCost = 0;
      let spareRestoredCost = 0;

      if (creditNote.includesPhysicalReturn) {
        for (const vehId of input.returnedVehicleIds || []) {
          const v = ws.vehicles[vehId];
          if (v && v.status === 'Sold') {
            v.status = 'Returned';
            v.updatedAt = now;
            v.updatedBy = actor.uid;
            evRestoredCost = round2(evRestoredCost + v.totalCost);

            const mvId = generateId('smv');
            ws.stockMovements[mvId] = {
              id: mvId,
              businessId: ws.profile.id,
              branchId: input.branchId,
              itemType: 'vehicle',
              itemId: v.id,
              itemName: `${v.brand} ${v.model} (${v.variant})`,
              skuOrChassis: v.chassisNumber || v.id,
              movementType: 'CREDIT_NOTE_RETURN',
              quantityChange: 1,
              unitCost: v.totalCost,
              totalValue: v.totalCost,
              balanceAfter: 1,
              referenceType: 'credit_note',
              referenceId: id,
              referenceNumber: creditNoteNumber,
              date,
              notes: `Physical vehicle return on ${creditNoteNumber}`,
              createdAt: now,
              updatedAt: now,
              createdBy: actor.uid,
              updatedBy: actor.uid,
              status: 'active',
            };
          }
        }

        for (const ret of input.returnedSpareItems || []) {
          const p = ws.spareParts[ret.sparePartId];
          const qty = Number(ret.quantity || 0);
          if (p && qty > 0) {
            p.availableQty = round2(p.availableQty + qty);
            p.updatedAt = now;
            if (ret.lotId && ws.stockLots[ret.lotId]) {
              ws.stockLots[ret.lotId].availableQty = round2(ws.stockLots[ret.lotId].availableQty + qty);
              ws.stockLots[ret.lotId].status = 'active';
            }
            const cost = round2(p.purchasePrice * qty);
            spareRestoredCost = round2(spareRestoredCost + cost);

            const mvId = generateId('smv');
            ws.stockMovements[mvId] = {
              id: mvId,
              businessId: ws.profile.id,
              branchId: input.branchId,
              itemType: 'spare_part',
              itemId: p.id,
              lotId: ret.lotId,
              itemName: p.name,
              skuOrChassis: p.sku,
              movementType: 'CREDIT_NOTE_RETURN',
              quantityChange: qty,
              unitCost: p.purchasePrice,
              totalValue: cost,
              balanceAfter: p.availableQty,
              referenceType: 'credit_note',
              referenceId: id,
              referenceNumber: creditNoteNumber,
              date,
              notes: `Physical stock return on ${creditNoteNumber}`,
              createdAt: now,
              updatedAt: now,
              createdBy: actor.uid,
              updatedBy: actor.uid,
              status: 'active',
            };
          }
        }
      }

      // 3. Balanced Double-Entry Journal for Credit Note (+ optional refund & inventory restore)
      const receivableReduction = round2(totalAmount - refundAmount);
      const jeLines = [buildJournalLine('4020', gstCalc.taxableAmount, 0)];
      if (gstCalc.gstAmount > 0) {
        jeLines.push(buildJournalLine('2100', gstCalc.gstAmount, 0));
      }
      if (receivableReduction > 0) {
        jeLines.push(buildJournalLine('1200', 0, receivableReduction));
      }
      if (refundAmount > 0) {
        jeLines.push(buildJournalLine(refundMode === 'Cash' ? '1001' : '1002', 0, refundAmount));
      }
      if (evRestoredCost > 0) {
        jeLines.push(buildJournalLine('1100', evRestoredCost, 0));
        jeLines.push(buildJournalLine('5001', 0, evRestoredCost));
      }
      if (spareRestoredCost > 0) {
        jeLines.push(buildJournalLine('1110', spareRestoredCost, 0));
        jeLines.push(buildJournalLine('5002', 0, spareRestoredCost));
      }

      const je = createBalancedJournalEntry({
        businessId: ws.profile.id,
        branchId: input.branchId,
        date,
        sourceType: 'CREDIT_NOTE',
        sourceId: id,
        narration: `Credit Note ${creditNoteNumber} - ${customer.name}: ${creditNote.reason}`,
        lines: jeLines,
        actorUid: actor.uid,
        operationId: input.operationId,
      });
      ws.journalEntries[je.id] = je;

      appendAuditLog(ws, actor, {
        action: 'CREDIT_NOTE_CREATED',
        entityType: 'credit_note',
        entityId: id,
        summary: `Issued ${creditNoteNumber} for ₹${totalAmount} (${input.type})${invoice ? ` against ${invoice.invoiceNumber}` : ''}`,
        branchId: input.branchId,
      });

      return { result: creditNote, resultId: id };
    }
  );

  return { creditNote: result, deduplicated };
}

/**
 * Dealer Stock Transfer / Sales on Approval (Requirement #13):
 * Dispatches EV bike or spare part/battery/charger to a Dealer without recording a sale.
 * Locks stock against dealer's account & transfers asset cost from 1100/1110 to 1120 (Inventory With Dealers).
 */
export function dispatchStockToDealer(
  state: BusinessDatabaseState,
  actor: Pick<UserAccount, 'uid' | 'name' | 'role'>,
  input: {
    operationId: string;
    branchId: string;
    dealerId: string;
    itemType: 'vehicle' | 'spare_part';
    itemId: string;
    lotId?: string;
    quantity: number;
    dispatchDate: string;
    agreedPrice: number;
    commissionAmount?: number;
    advanceReceived?: number;
    advanceMode?: 'Cash' | 'Bank' | 'UPI' | 'Card';
    terms?: string;
  }
): { assignment: DealerStockAssignmentRecord; deduplicated: boolean } {
  const { result, deduplicated } = runAtomicOperation<DealerStockAssignmentRecord>(
    state,
    input.operationId,
    (ws) => {
      const dealer = ws.parties[input.dealerId];
      if (!dealer || (dealer.category !== 'Dealer' && dealer.category !== 'Both')) {
        throw new Error('Please select a valid Dealer party.');
      }

      const now = Date.now();
      const date = input.dispatchDate || todayISO();
      const advance = round2(Math.max(0, Number(input.advanceReceived || 0)));
      const advanceMode = input.advanceMode || 'Cash';
      const commission = round2(Math.max(0, Number(input.commissionAmount || 0)));
      const agreedPrice = round2(Math.max(0, Number(input.agreedPrice || 0)));

      let itemName = '';
      let skuOrChassis = '';
      let motorNumber: string | undefined;
      let controllerNumber: string | undefined;
      let batterySerialNumber: string | undefined;
      let chargerSerialNumber: string | undefined;
      let productCategory: StockCategory = 'Electric Vehicles';
      let originalUnitCost = 0;
      let qty = 1;
      let lotId = input.lotId;

      if (input.itemType === 'vehicle') {
        const v = ws.vehicles[input.itemId];
        if (!v) throw new Error('Selected EV vehicle not found.');
        if (v.status !== 'Available') {
          throw new Error(`Vehicle ${v.brand} ${v.model} must be Available (current: ${v.status}).`);
        }

        v.status = 'With Dealer';
        v.assignedDealerId = dealer.id;
        v.assignedDealerName = dealer.name;
        v.dealerDispatchedDate = date;
        v.dealerAgreedPrice = agreedPrice || v.sellingPrice;
        v.updatedAt = now;
        v.updatedBy = actor.uid;

        itemName = `${v.brand} ${v.model} ${v.variant} (${v.colour})`;
        skuOrChassis = v.chassisNumber || v.id;
        motorNumber = v.motorNumber;
        controllerNumber = v.controllerNumber;
        batterySerialNumber = v.batterySerialNumber;
        chargerSerialNumber = v.chargerSerialNumber;
        originalUnitCost = v.totalCost;
        qty = 1;
      } else {
        const p = ws.spareParts[input.itemId];
        if (!p) throw new Error('Selected stock item not found.');
        qty = Number(input.quantity);
        if (!Number.isFinite(qty) || qty <= 0) {
          throw new Error('Dispatch quantity must be greater than zero.');
        }

        if (!lotId) {
          const lots = getLotsForItem(ws, p.id).filter((l) => l.availableQty >= qty);
          lotId = lots[0]?.id;
        }
        const allocs = deductStockFromLots(ws, p.id, qty, lotId);
        if (lotId && ws.stockLots[lotId]) {
          ws.stockLots[lotId].withDealerQty = round2((ws.stockLots[lotId].withDealerQty || 0) + qty);
          ws.stockLots[lotId].status = 'active';
        }
        p.availableQty = round2(p.availableQty - qty);
        p.withDealerQty = round2((p.withDealerQty || 0) + qty);
        p.updatedAt = now;
        p.updatedBy = actor.uid;

        itemName = p.name;
        skuOrChassis = p.sku;
        productCategory = p.productCategory || 'Spare Parts';
        originalUnitCost =
          allocs.length > 0
            ? round2(allocs.reduce((s, a) => s + a.quantity * a.unitCost, 0) / qty)
            : p.purchasePrice;
        if (!lotId && allocs[0]) lotId = allocs[0].lotId;
      }

      const id = generateId('dlr');
      const assignmentNumber = `DL-${now.toString().slice(-6)}`;
      const assignment: DealerStockAssignmentRecord = {
        id,
        businessId: ws.profile.id,
        branchId: input.branchId,
        assignmentNumber,
        dealerId: dealer.id,
        dealerName: dealer.name,
        dispatchDate: date,
        itemType: input.itemType,
        itemId: input.itemId,
        lotId,
        itemName,
        skuOrChassis,
        motorNumber,
        controllerNumber,
        batterySerialNumber,
        chargerSerialNumber,
        productCategory,
        quantity: qty,
        soldQuantity: 0,
        returnedQuantity: 0,
        remainingQuantity: qty,
        originalUnitCost,
        agreedPrice,
        commissionAmount: commission,
        advanceReceived: advance,
        advanceMode: advance > 0 ? advanceMode : undefined,
        terms: input.terms?.trim() || undefined,
        status: 'With Dealer',
        operationId: input.operationId,
        createdAt: now,
        updatedAt: now,
        createdBy: actor.uid,
        updatedBy: actor.uid,
      };
      ws.dealerAssignments[id] = assignment;

      // Record stock movement
      const mvId = generateId('smv');
      ws.stockMovements[mvId] = {
        id: mvId,
        businessId: ws.profile.id,
        branchId: input.branchId,
        itemType: input.itemType,
        itemId: input.itemId,
        lotId,
        itemName,
        skuOrChassis,
        movementType: 'DEALER_DISPATCH',
        quantityChange: -qty,
        unitCost: originalUnitCost,
        totalValue: round2(originalUnitCost * qty),
        balanceAfter:
          input.itemType === 'vehicle' ? 0 : ws.spareParts[input.itemId].availableQty,
        referenceType: 'dealer',
        referenceId: id,
        referenceNumber: assignmentNumber,
        date,
        notes: `Dispatched to Dealer ${dealer.name}${input.terms ? ` · ${input.terms}` : ''}`,
        createdAt: now,
        updatedAt: now,
        createdBy: actor.uid,
        updatedBy: actor.uid,
        status: 'active',
      };

      // Dealer Ledger entry (Dispatch is not a sale, so 0 balance delta; advance reduces balance)
      addPartyLedgerEntry(ws, actor.uid, {
        branchId: input.branchId,
        partyId: dealer.id,
        date,
        entryType: 'DEALER_DISPATCH',
        referenceId: id,
        referenceNumber: assignmentNumber,
        description: `Stock Dispatched: ${itemName} (${skuOrChassis}) x ${qty} @ Agreed ₹${agreedPrice}`,
        amountDelta: 0,
      });

      const totalStockCost = round2(originalUnitCost * qty);
      const jeLines = [];
      if (totalStockCost > 0) {
        jeLines.push(buildJournalLine('1120', totalStockCost, 0));
        jeLines.push(buildJournalLine(input.itemType === 'vehicle' ? '1100' : '1110', 0, totalStockCost));
      }

      if (advance > 0) {
        addPartyLedgerEntry(ws, actor.uid, {
          branchId: input.branchId,
          partyId: dealer.id,
          date,
          entryType: 'ADVANCE_RECEIVED',
          referenceId: id,
          referenceNumber: assignmentNumber,
          description: `Dealer Advance Received (${advanceMode}) on ${assignmentNumber}`,
          amountDelta: -advance,
        });

        jeLines.push(buildJournalLine(advanceMode === 'Cash' ? '1001' : '1002', advance, 0));
        jeLines.push(buildJournalLine('2020', 0, advance));

        const pmtId = generateId('pmt');
        ws.payments[pmtId] = {
          id: pmtId,
          businessId: ws.profile.id,
          branchId: input.branchId,
          referenceNumber: `ADV-${assignmentNumber}`,
          date,
          category: 'Advance Received',
          direction: 'IN',
          mode: advanceMode,
          amount: advance,
          partyId: dealer.id,
          partyName: dealer.name,
          description: `Dealer Stock Advance (${assignmentNumber})`,
          operationId: `${input.operationId}_adv`,
          status: 'posted',
          createdAt: now,
          updatedAt: now,
          createdBy: actor.uid,
          updatedBy: actor.uid,
        };
      }

      if (jeLines.length >= 2) {
        const je = createBalancedJournalEntry({
          businessId: ws.profile.id,
          branchId: input.branchId,
          date,
          sourceType: 'DEALER_DISPATCH',
          sourceId: id,
          narration: `Dealer Dispatch ${assignmentNumber} to ${dealer.name}: ${itemName}`,
          lines: jeLines,
          actorUid: actor.uid,
          operationId: input.operationId,
        });
        ws.journalEntries[je.id] = je;
      }

      appendAuditLog(ws, actor, {
        action: 'DEALER_STOCK_DISPATCHED',
        entityType: 'dealer_assignment',
        entityId: id,
        summary: `Dispatched ${itemName} (${qty}) to dealer ${dealer.name}`,
        branchId: input.branchId,
      });

      return { result: assignment, resultId: id };
    }
  );

  return { assignment: result, deduplicated };
}

/**
 * Restores unsold dealer stock back to normal available inventory maintaining original cost.
 */
export function returnDealerStock(
  state: BusinessDatabaseState,
  actor: Pick<UserAccount, 'uid' | 'name' | 'role'>,
  input: {
    operationId: string;
    assignmentId: string;
    returnQuantity?: number;
    returnDate?: string;
    reason?: string;
  }
): DealerStockAssignmentRecord {
  const { result } = runAtomicOperation<DealerStockAssignmentRecord>(
    state,
    input.operationId,
    (ws) => {
      const assignment = ws.dealerAssignments[input.assignmentId];
      if (!assignment) throw new Error('Dealer stock assignment not found.');
      if (assignment.remainingQuantity <= 0 || assignment.status === 'Sold' || assignment.status === 'Returned') {
        throw new Error(`No remaining stock to return for ${assignment.assignmentNumber}.`);
      }

      const qty =
        assignment.itemType === 'vehicle'
          ? 1
          : Math.min(assignment.remainingQuantity, Number(input.returnQuantity ?? assignment.remainingQuantity));
      if (qty <= 0) throw new Error('Return quantity must be positive.');

      const now = Date.now();
      const date = input.returnDate || todayISO();

      if (assignment.itemType === 'vehicle') {
        const v = ws.vehicles[assignment.itemId];
        if (!v) throw new Error('Vehicle record not found.');
        v.status = 'Available';
        v.assignedDealerId = undefined;
        v.assignedDealerName = undefined;
        v.dealerDispatchedDate = undefined;
        v.dealerAgreedPrice = undefined;
        v.updatedAt = now;
        v.updatedBy = actor.uid;
      } else {
        const p = ws.spareParts[assignment.itemId];
        if (p) {
          p.availableQty = round2(p.availableQty + qty);
          p.withDealerQty = round2(Math.max(0, (p.withDealerQty || 0) - qty));
          p.updatedAt = now;
          p.updatedBy = actor.uid;
        }
        if (assignment.lotId && ws.stockLots[assignment.lotId]) {
          const lot = ws.stockLots[assignment.lotId];
          lot.availableQty = round2(lot.availableQty + qty);
          lot.withDealerQty = round2(Math.max(0, (lot.withDealerQty || 0) - qty));
          lot.status = 'active';
          lot.updatedAt = now;
        }
      }

      assignment.returnedQuantity = round2(assignment.returnedQuantity + qty);
      assignment.remainingQuantity = round2(assignment.remainingQuantity - qty);
      assignment.status =
        assignment.remainingQuantity <= 0
          ? assignment.soldQuantity > 0
            ? 'Partially Sold'
            : 'Returned'
          : assignment.soldQuantity > 0
          ? 'Partially Sold'
          : 'With Dealer';
      assignment.updatedAt = now;
      assignment.updatedBy = actor.uid;

      const mvId = generateId('smv');
      ws.stockMovements[mvId] = {
        id: mvId,
        businessId: ws.profile.id,
        branchId: assignment.branchId,
        itemType: assignment.itemType,
        itemId: assignment.itemId,
        lotId: assignment.lotId,
        itemName: assignment.itemName,
        skuOrChassis: assignment.skuOrChassis,
        movementType: 'DEALER_RETURN',
        quantityChange: qty,
        unitCost: assignment.originalUnitCost,
        totalValue: round2(assignment.originalUnitCost * qty),
        balanceAfter:
          assignment.itemType === 'vehicle'
            ? 1
            : ws.spareParts[assignment.itemId]?.availableQty || qty,
        referenceType: 'dealer',
        referenceId: assignment.id,
        referenceNumber: assignment.assignmentNumber,
        date,
        notes: input.reason?.trim() || `Returned from dealer ${assignment.dealerName}`,
        createdAt: now,
        updatedAt: now,
        createdBy: actor.uid,
        updatedBy: actor.uid,
        status: 'active',
      };

      addPartyLedgerEntry(ws, actor.uid, {
        branchId: assignment.branchId,
        partyId: assignment.dealerId,
        date,
        entryType: 'DEALER_RETURN',
        referenceId: assignment.id,
        referenceNumber: assignment.assignmentNumber,
        description: `Returned Unsold Stock: ${assignment.itemName} x ${qty}${input.reason ? ` (${input.reason})` : ''}`,
        amountDelta: 0,
      });

      const returnCost = round2(assignment.originalUnitCost * qty);
      if (returnCost > 0) {
        const je = createBalancedJournalEntry({
          businessId: ws.profile.id,
          branchId: assignment.branchId,
          date,
          sourceType: 'DEALER_RETURN',
          sourceId: assignment.id,
          narration: `Dealer Stock Return ${assignment.assignmentNumber} from ${assignment.dealerName}`,
          lines: [
            buildJournalLine(assignment.itemType === 'vehicle' ? '1100' : '1110', returnCost, 0),
            buildJournalLine('1120', 0, returnCost),
          ],
          actorUid: actor.uid,
          operationId: input.operationId,
        });
        ws.journalEntries[je.id] = je;
      }

      appendAuditLog(ws, actor, {
        action: 'DEALER_STOCK_RETURNED',
        entityType: 'dealer_assignment',
        entityId: assignment.id,
        summary: `Dealer ${assignment.dealerName} returned ${assignment.itemName} (${qty}) to Available stock`,
        branchId: assignment.branchId,
      });

      return { result: assignment, resultId: assignment.id };
    }
  );
  return result;
}

export interface CreatePurchaseInput {
  operationId: string;
  branchId: string;
  purchaseCategory?: StockCategory;
  supplierId: string;
  purchaseDate: string;
  invoiceRef?: string;
  attachment?: PurchaseAttachmentRecord;
  sparesCombinedAmount?: number;
  sparesGstInclusive?: boolean;
  sparesGstRate?: number;
  sparesParticulars?: SparesParticularItem[];
  transportCharges: number;
  otherCharges: number;
  paymentMethod: PaymentMethod;
  paidCashAmount: number;
  paidBankAmount: number;
  status: 'Draft' | 'Finalized';
  notes?: string;
  items: Array<{
    itemType: 'vehicle' | 'spare_part';
    productCategory?: StockCategory;
    sparePartId?: string;
    name?: string;
    sku?: string;
    brand?: string;
    model?: string;
    serialNumber?: string;
    quantity: number;
    unitCost: number;
    gstInclusive?: boolean;
    discount?: number;
    gstRate?: number;
    hsnCode?: string;
    newProductSpec?: {
      productCategory: Exclude<StockCategory, 'Electric Vehicles'>;
      name: string;
      sku: string;
      brand: string;
      model?: string;
      serialNumber?: string;
      description?: string;
      category: string;
      unit: 'Piece' | 'Set' | 'Box' | 'Pair' | 'Litre' | 'Meter';
      sellingPrice: number;
      minStock?: number;
    };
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

      const sparesCombinedAmt = round2(Math.max(0, Number(input.sparesCombinedAmount || 0)));
      const sparesList = (input.sparesParticulars || []).filter((p) => p.particular.trim() && p.amount > 0);

      if ((!input.items || input.items.length === 0) && sparesCombinedAmt <= 0 && sparesList.length === 0) {
        throw new Error('Purchase must contain at least one item or EV spares/accessories amount.');
      }

      const lines: PurchaseLineItem[] = [];
      let subtotal = 0;
      let discountTotal = 0;
      let gstTotal = 0;
      let evInventoryAdd = 0;
      let spareInventoryAdd = 0;
      let nonStockSparesAdd = 0;

      for (const req of input.items) {
        const qty = Number(req.quantity);
        const unitCost = round2(Number(req.unitCost));
        if (qty <= 0 || unitCost <= 0) {
          throw new Error('Quantity and purchase cost must be positive.');
        }

        const gstRate = Number(req.gstRate ?? (req.itemType === 'vehicle' ? 5 : 18));
        const gstCalc = calculateGstLine({
          unitAmount: unitCost,
          quantity: qty,
          discount: Math.max(0, req.discount ?? 0),
          gstRate,
          gstInclusive: Boolean(req.gstInclusive),
          isTaxable: true,
        });

        subtotal = round2(subtotal + gstCalc.taxableAmount + gstCalc.discount);
        discountTotal = round2(discountTotal + gstCalc.discount);
        gstTotal = round2(gstTotal + gstCalc.gstAmount);

        if (req.itemType === 'vehicle') {
          if (qty !== 1 || !req.vehicleDetails) {
            throw new Error('EV vehicle purchase line requires qty = 1 and vehicle details.');
          }
          evInventoryAdd = round2(evInventoryAdd + gstCalc.taxableAmount);
          lines.push({
            id: generateId('pli'),
            itemType: 'vehicle',
            productCategory: 'Electric Vehicles',
            name: `${req.vehicleDetails.brand} ${req.vehicleDetails.model} ${req.vehicleDetails.variant}`,
            hsnCode: req.hsnCode || '87116010',
            quantity: 1,
            unitCost,
            gstInclusive: Boolean(req.gstInclusive),
            discount: gstCalc.discount,
            gstRate,
            taxableAmount: gstCalc.taxableAmount,
            gstAmount: gstCalc.gstAmount,
            lineTotal: gstCalc.finalAmount,
            vehicleDetails: req.vehicleDetails,
          });
        } else {
          let part = req.sparePartId ? ws.spareParts[req.sparePartId] : undefined;
          if (!part && req.newProductSpec && input.status === 'Finalized') {
            part = addSparePartRecord(ws, actor, {
              branchId: input.branchId,
              productCategory: req.newProductSpec.productCategory,
              name: req.newProductSpec.name,
              sku: req.newProductSpec.sku,
              brand: req.newProductSpec.brand,
              model: req.newProductSpec.model,
              serialNumber: req.newProductSpec.serialNumber,
              description: req.newProductSpec.description,
              category: req.newProductSpec.category || req.newProductSpec.productCategory,
              hsnCode: req.hsnCode || '87141090',
              gstRate,
              unit: req.newProductSpec.unit || 'Piece',
              purchasePrice: round2(gstCalc.taxableAmount / qty),
              sellingPrice: req.newProductSpec.sellingPrice,
              availableQty: 0, // will be added below via lot creation
              minStock: req.newProductSpec.minStock ?? 5,
              supplierId: supplier.id,
              supplierName: supplier.name,
              isOpeningStock: false,
            });
          }

          const itemName = part?.name || req.newProductSpec?.name || req.name || 'Stock Item';
          const itemSku = part?.sku || req.newProductSpec?.sku || req.sku;
          const prodCat =
            part?.productCategory ||
            req.newProductSpec?.productCategory ||
            (req.productCategory && req.productCategory !== 'Electric Vehicles'
              ? req.productCategory
              : 'Spare Parts');

          if (!part && !req.newProductSpec) {
            throw new Error('Selected stock item not found in catalog.');
          }

          spareInventoryAdd = round2(spareInventoryAdd + gstCalc.taxableAmount);
          lines.push({
            id: generateId('pli'),
            itemType: 'spare_part',
            productCategory: prodCat,
            sparePartId: part?.id,
            name: itemName,
            sku: itemSku,
            brand: part?.brand || req.newProductSpec?.brand || req.brand,
            model: part?.model || req.newProductSpec?.model || req.model,
            serialNumber: req.serialNumber || req.newProductSpec?.serialNumber,
            hsnCode: req.hsnCode || part?.hsnCode || '87141090',
            quantity: qty,
            unitCost,
            gstInclusive: Boolean(req.gstInclusive),
            discount: gstCalc.discount,
            gstRate,
            taxableAmount: gstCalc.taxableAmount,
            gstAmount: gstCalc.gstAmount,
            lineTotal: gstCalc.finalAmount,
          });
        }
      }

      // Requirement #5: Combined / Itemized EV Spares & Accessories on purchase
      const effectiveSparesTotal =
        sparesList.length > 0
          ? round2(sparesList.reduce((s, p) => s + Number(p.amount || 0), 0))
          : sparesCombinedAmt;

      if (effectiveSparesTotal > 0) {
        if (sparesList.length > 0) {
          for (const sp of sparesList) {
            const spRate = sp.gstRate ?? (input.sparesGstRate ?? 18);
            const gstCalc = calculateGstLine({
              unitAmount: Number(sp.amount),
              quantity: 1,
              gstRate: spRate,
              gstInclusive: Boolean(input.sparesGstInclusive),
              isTaxable: true,
            });
            subtotal = round2(subtotal + gstCalc.taxableAmount);
            gstTotal = round2(gstTotal + gstCalc.gstAmount);
            if (sp.isStockManaged && sp.linkedStockItemId && ws.spareParts[sp.linkedStockItemId]) {
              spareInventoryAdd = round2(spareInventoryAdd + gstCalc.taxableAmount);
            } else {
              nonStockSparesAdd = round2(nonStockSparesAdd + gstCalc.taxableAmount);
            }
          }
        } else {
          const spRate = input.sparesGstRate ?? 18;
          const gstCalc = calculateGstLine({
            unitAmount: effectiveSparesTotal,
            quantity: 1,
            gstRate: spRate,
            gstInclusive: Boolean(input.sparesGstInclusive),
            isTaxable: true,
          });
          subtotal = round2(subtotal + gstCalc.taxableAmount);
          gstTotal = round2(gstTotal + gstCalc.gstAmount);
          nonStockSparesAdd = round2(nonStockSparesAdd + gstCalc.taxableAmount);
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
      } else if (input.paymentMethod === 'Bank' || input.paymentMethod === 'UPI' || input.paymentMethod === 'Card') {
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
        const prefix = ws.settings.purchasePrefix || `PUR/${ws.settings.financialYear}/`;
        const sep = prefix.endsWith('/') || prefix.endsWith('-') ? '' : '-';
        purchaseNumber = `${prefix}${sep}${String(seq).padStart(4, '0')}`;
      }

      const purchase: PurchaseRecord = {
        id,
        businessId: ws.profile.id,
        branchId: input.branchId,
        purchaseNumber,
        purchaseCategory: input.purchaseCategory,
        supplierId: supplier.id,
        supplierName: supplier.name,
        supplierGstin: supplier.gstin,
        purchaseDate: input.purchaseDate || todayISO(),
        invoiceRef: input.invoiceRef?.trim() || undefined,
        attachment: input.attachment,
        items: lines,
        sparesCombinedAmount: effectiveSparesTotal > 0 ? effectiveSparesTotal : undefined,
        sparesParticulars: sparesList.length > 0 ? sparesList : undefined,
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
        // 1. Update stock & create StockLots preserving lot-level GST rate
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
              controllerNumber: line.vehicleDetails.controllerNumber,
              batterySerialNumber: line.vehicleDetails.batterySerialNumber,
              chargerSerialNumber: line.vehicleDetails.chargerSerialNumber,
              purchaseCost: line.taxableAmount,
              additionalLandedCost: 0,
              sellingPrice: line.vehicleDetails.sellingPrice,
              hsnCode: line.hsnCode,
              gstRate: line.gstRate,
              gstInclusive: false, // line.taxableAmount is already normalized
              supplierId: supplier.id,
              supplierName: supplier.name,
              purchaseDate: purchase.purchaseDate,
              purchaseId: id,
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

            const lot = createStockLotRecord(ws, actor, {
              branchId: input.branchId,
              itemId: part.id,
              productCategory: part.productCategory || 'Spare Parts',
              itemName: part.name,
              sku: part.sku,
              brand: part.brand,
              model: line.model || part.model,
              serialNumber: line.serialNumber,
              hsnCode: line.hsnCode || part.hsnCode,
              purchaseId: id,
              purchaseNumber,
              purchaseDate: purchase.purchaseDate,
              supplierId: supplier.id,
              supplierName: supplier.name,
              quantity: line.quantity,
              purchasePrice: effectiveUnitCost,
              sellingPrice: part.sellingPrice,
              gstRate: line.gstRate,
              gstInclusive: Boolean(line.gstInclusive),
            });
            line.lotId = lot.id;

            const mvId = generateId('smv');
            ws.stockMovements[mvId] = {
              id: mvId,
              businessId: ws.profile.id,
              branchId: input.branchId,
              itemType: 'spare_part',
              itemId: part.id,
              lotId: lot.id,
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
              notes: `Purchased from ${supplier.name} (Lot GST ${line.gstRate}%)`,
              createdAt: now,
              updatedAt: now,
              createdBy: actor.uid,
              updatedBy: actor.uid,
              status: 'active',
            };
          }
        }

        // Update stock ONLY for itemized stock-managed particulars (generic combined amount creates zero stock!)
        for (const sp of sparesList) {
          if (sp.isStockManaged && sp.linkedStockItemId && ws.spareParts[sp.linkedStockItemId]) {
            const p = ws.spareParts[sp.linkedStockItemId];
            const spQty = Math.max(1, Number(sp.quantity || 1));
            const spRate = sp.gstRate ?? (input.sparesGstRate ?? 18);
            const gstCalc = calculateGstLine({
              unitAmount: Number(sp.amount),
              quantity: 1,
              gstRate: spRate,
              gstInclusive: Boolean(input.sparesGstInclusive),
              isTaxable: true,
            });
            const unitCost = round2(gstCalc.taxableAmount / spQty);
            p.purchasePrice = calculateWeightedAverageCost(p.availableQty, p.purchasePrice, spQty, unitCost);
            p.availableQty = round2(p.availableQty + spQty);
            p.lastPurchasePrice = unitCost;
            p.updatedAt = now;

            const lot = createStockLotRecord(ws, actor, {
              branchId: input.branchId,
              itemId: p.id,
              productCategory: p.productCategory || 'Spare Parts',
              itemName: p.name,
              sku: p.sku,
              brand: p.brand,
              hsnCode: p.hsnCode,
              purchaseId: id,
              purchaseNumber,
              purchaseDate: purchase.purchaseDate,
              supplierId: supplier.id,
              supplierName: supplier.name,
              quantity: spQty,
              purchasePrice: unitCost,
              sellingPrice: p.sellingPrice,
              gstRate: spRate,
              gstInclusive: Boolean(input.sparesGstInclusive),
            });

            const mvId = generateId('smv');
            ws.stockMovements[mvId] = {
              id: mvId,
              businessId: ws.profile.id,
              branchId: input.branchId,
              itemType: 'spare_part',
              itemId: p.id,
              lotId: lot.id,
              itemName: p.name,
              skuOrChassis: p.sku,
              movementType: 'PURCHASE',
              quantityChange: spQty,
              unitCost,
              totalValue: gstCalc.taxableAmount,
              balanceAfter: p.availableQty,
              referenceType: 'purchase',
              referenceId: id,
              referenceNumber: purchaseNumber,
              date: purchase.purchaseDate,
              notes: `Itemized stock particular on ${purchaseNumber}`,
              createdAt: now,
              updatedAt: now,
              createdBy: actor.uid,
              updatedBy: actor.uid,
              status: 'active',
            };
          }
        }

        // 2. Supplier Ledger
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
        if (nonStockSparesAdd > 0) jeLines.push(buildJournalLine('5600', nonStockSparesAdd, 0));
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
            linkedPurchaseId: id,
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
            linkedPurchaseId: id,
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
          summary: `Finalized ${purchaseNumber} from ${supplier.name} (Total: ₹${grandTotal})${input.attachment ? ` · PDF: ${input.attachment.fileName}` : ''}`,
          branchId: input.branchId,
        });
      }

      return { result: purchase, resultId: id };
    }
  );

  return { purchase: result, deduplicated };
}

export function attachOrReplacePurchasePdf(
  state: BusinessDatabaseState,
  actor: Pick<UserAccount, 'uid' | 'name' | 'role' | 'email'>,
  purchaseId: string,
  nextAttachment: Omit<PurchaseAttachmentRecord, 'version' | 'history'>
): PurchaseRecord {
  const pur = state.purchases[purchaseId];
  if (!pur) throw new Error('Purchase record not found.');
  const now = Date.now();

  const existing = pur.attachment;
  const nextVersion = (existing?.version || 0) + 1;
  const history = existing?.history ? [...existing.history] : [];
  if (existing) {
    history.push({
      version: existing.version,
      fileName: existing.fileName,
      contentType: existing.contentType,
      sizeBytes: existing.sizeBytes,
      storagePath: existing.storagePath,
      downloadUrl: existing.downloadUrl,
      uploadedAt: existing.uploadedAt,
      uploadedBy: existing.uploadedBy,
      replacedAt: now,
      replacedBy: actor.email || actor.uid,
    });
  }

  pur.attachment = {
    ...nextAttachment,
    version: nextVersion,
    history,
  };
  pur.updatedAt = now;
  pur.updatedBy = actor.uid;

  appendAuditLog(state, actor, {
    action: existing ? 'PURCHASE_PDF_REPLACED' : 'PURCHASE_PDF_ATTACHED',
    entityType: 'purchase',
    entityId: pur.id,
    summary: `${existing ? `Replaced purchase PDF (v${nextVersion})` : 'Attached purchase PDF'}: ${nextAttachment.fileName} on ${pur.purchaseNumber}`,
    branchId: pur.branchId,
  });

  return pur;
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

    for (const line of pur.items) {
      if (line.itemType === 'spare_part' && line.sparePartId) {
        const part = ws.spareParts[line.sparePartId];
        deductStockFromLots(ws, part.id, line.quantity, line.lotId);
        part.availableQty = round2(part.availableQty - line.quantity);
        part.updatedAt = now;
        const mvId = generateId('smv');
        ws.stockMovements[mvId] = {
          id: mvId,
          businessId: ws.profile.id,
          branchId: pur.branchId,
          itemType: 'spare_part',
          itemId: part.id,
          lotId: line.lotId,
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
  expenseCategory?: ExpenseCategoryLabel;
  reason?: string;
  authorizedByOwner?: boolean;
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

      // Requirement #9: Reason is compulsory for Expense entries
      if (input.category === 'Expense') {
        if (!input.reason || input.reason.trim().length < 2) {
          throw new Error('A clear Reason is mandatory when recording an Expense.');
        }
      }

      // Requirement #10: Owner Withdrawal requires reason + owner authorization
      if (input.category === 'Owner Withdrawal') {
        if (!input.reason || input.reason.trim().length < 2) {
          throw new Error('Reason is mandatory for Owner Withdrawal.');
        }
        if (!input.authorizedByOwner) {
          throw new Error('Owner authorization is required before confirming an Owner Withdrawal.');
        }
      }

      const cashOrBankCode = input.mode === 'Cash' ? '1001' : '1002';
      const party = input.partyId ? ws.parties[input.partyId] : undefined;
      const partyRequiredCategories: MoneyCategory[] = [
        'Customer Payment',
        'Supplier Payment',
        'Dealer Payment',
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
      let resolvedExpCode = input.expenseAccountCode;
      let resolvedExpCategory = input.expenseCategory;

      switch (input.category) {
        case 'Customer Payment':
        case 'Dealer Payment':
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
          if (!resolvedExpCode && resolvedExpCategory) {
            const matched = EXPENSE_ACCOUNTS.find((e) => e.category === resolvedExpCategory);
            if (matched) resolvedExpCode = matched.code as ExpenseAccountCode;
          }
          const expCode = resolvedExpCode || '5600';
          resolvedExpCode = expCode;
          if (!resolvedExpCategory) {
            resolvedExpCategory =
              (EXPENSE_ACCOUNTS.find((e) => e.code === expCode)?.category as ExpenseCategoryLabel) ||
              'Other';
          }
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
          ledgerDelta = amount;
          ledgerType = 'MONEY_LENT';
          break;

        case 'Money Borrowed':
          direction = 'IN';
          journalLines = [
            buildJournalLine(cashOrBankCode, amount, 0),
            buildJournalLine('2010', 0, amount),
          ];
          ledgerDelta = -amount;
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
      const cleanDesc = input.description?.trim() || input.reason?.trim() || input.category;

      const payment: PaymentTransactionRecord = {
        id,
        businessId: ws.profile.id,
        branchId: input.branchId,
        referenceNumber: refNum,
        date: input.date || todayISO(),
        direction,
        category: input.category,
        mode:
          input.category === 'Cash to Bank'
            ? 'Cash'
            : input.category === 'Bank to Cash'
            ? 'Bank'
            : input.mode,
        amount,
        partyId: party?.id,
        partyName: party?.name,
        expenseAccountCode: resolvedExpCode,
        expenseCategory: resolvedExpCategory,
        reason: input.reason?.trim() || undefined,
        authorizedByOwner: input.category === 'Owner Withdrawal' ? true : undefined,
        description: cleanDesc,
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
        narration: `${input.category}${party ? ` (${party.name})` : ''} - ${payment.description}${payment.reason ? ` [Reason: ${payment.reason}]` : ''}`,
        lines: journalLines,
        actorUid: actor.uid,
        operationId: input.operationId,
      });
      ws.journalEntries[je.id] = je;

      appendAuditLog(ws, actor, {
        action: input.category === 'Owner Withdrawal' ? 'OWNER_WITHDRAWAL' : 'MONEY_TRANSACTION',
        entityType: 'payment',
        entityId: id,
        summary: `${input.category} of ₹${amount} via ${payment.mode}${payment.reason ? ` — Reason: ${payment.reason}` : ''}`,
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
    controllerNumber?: string;
    batterySerialNumber?: string;
    chargerSerialNumber?: string;
    purchaseCost: number;
    sellingPrice: number;
  }>;
  spareParts?: Array<{
    productCategory?: Exclude<StockCategory, 'Electric Vehicles'>;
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
        controllerNumber: v.controllerNumber,
        batterySerialNumber: v.batterySerialNumber,
        chargerSerialNumber: v.chargerSerialNumber,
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
        purchaseDate: date,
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
