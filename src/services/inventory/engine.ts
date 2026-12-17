import type {
  BusinessDatabaseState,
  SparePartRecord,
  StockAdjustmentRecord,
  StockCategory,
  StockLotRecord,
  StockMovementRecord,
  StockRemovalReason,
  UserAccount,
  VehicleRecord,
} from '../../types';
import { generateId, normalizeIdentifier, round2, todayISO, toRtdbSafeIndexKey } from '../../utils/format';
import { calculateGstLine } from '../../utils/gst';
import { buildJournalLine, createBalancedJournalEntry } from '../accounting/engine';

export function ensureInventoryCollections(state: BusinessDatabaseState): void {
  if (!state.stockLots) state.stockLots = {};
  if (!state.stockAdjustments) state.stockAdjustments = {};
  if (!state.dealerAssignments) state.dealerAssignments = {};
  if (!state.creditNotes) state.creditNotes = {};
  if (!state.customerKyc) state.customerKyc = {};
  if (!state.indexes) {
    state.indexes = {
      chassisToVehicleId: {},
      motorToVehicleId: {},
      skuToSparePartId: {},
      invoiceNumbers: {},
      operationIds: {},
    };
  }
  if (!state.indexes.invoiceNumbers) state.indexes.invoiceNumbers = {};
}

export function appendAuditLog(
  state: BusinessDatabaseState,
  actor: Pick<UserAccount, 'uid' | 'name' | 'role'>,
  params: {
    action: string;
    entityType: string;
    entityId: string;
    summary: string;
    branchId: string;
  }
): void {
  const id = generateId('aud');
  state.auditLogs[id] = {
    id,
    businessId: state.profile.id,
    branchId: params.branchId,
    action: params.action,
    entityType: params.entityType,
    entityId: params.entityId,
    actorUid: actor.uid,
    actorName: actor.name,
    actorRole: actor.role,
    summary: params.summary,
    createdAt: Date.now(),
  };
}

export function pushNotification(
  state: BusinessDatabaseState,
  branchId: string,
  params: {
    title: string;
    message: string;
    severity: 'info' | 'warning' | 'danger' | 'success';
  }
): void {
  const id = generateId('ntf');
  state.notifications[id] = {
    id,
    businessId: state.profile.id,
    branchId,
    title: params.title,
    message: params.message,
    severity: params.severity,
    read: false,
    createdAt: Date.now(),
  };
}

/**
 * Weighted-average unit cost for spare parts / batteries / chargers / others on purchase intake.
 */
export function calculateWeightedAverageCost(
  existingQty: number,
  existingAvgCost: number,
  incomingQty: number,
  incomingUnitCost: number
): number {
  const safeOldQty = Math.max(0, existingQty);
  const totalQty = safeOldQty + incomingQty;
  if (totalQty <= 0) return round2(incomingUnitCost);
  const totalValue = safeOldQty * existingAvgCost + incomingQty * incomingUnitCost;
  return round2(totalValue / totalQty);
}

/**
 * Creates a StockLotRecord for a non-vehicle item so every purchase lot/batch
 * keeps its exact GST rate (5% vs 18%) and purchase unit cost independently.
 */
export function createStockLotRecord(
  state: BusinessDatabaseState,
  actor: Pick<UserAccount, 'uid' | 'name' | 'role'>,
  params: {
    branchId: string;
    itemId: string;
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
    quantity: number;
    purchasePrice: number;
    sellingPrice: number;
    gstRate: number;
    gstInclusive?: boolean;
  }
): StockLotRecord {
  ensureInventoryCollections(state);
  const now = Date.now();
  const id = generateId('lot');
  const lot: StockLotRecord = {
    id,
    businessId: state.profile.id,
    branchId: params.branchId,
    itemId: params.itemId,
    productCategory: params.productCategory,
    itemName: params.itemName,
    sku: params.sku,
    brand: params.brand,
    model: params.model,
    serialNumber: params.serialNumber ? normalizeIdentifier(params.serialNumber) : undefined,
    hsnCode: params.hsnCode,
    purchaseId: params.purchaseId,
    purchaseNumber: params.purchaseNumber,
    purchaseDate: params.purchaseDate || todayISO(),
    supplierId: params.supplierId,
    supplierName: params.supplierName,
    initialQty: round2(params.quantity),
    availableQty: round2(params.quantity),
    withDealerQty: 0,
    purchasePrice: round2(params.purchasePrice),
    sellingPrice: round2(params.sellingPrice),
    gstRate: Number(params.gstRate ?? 18),
    gstInclusive: Boolean(params.gstInclusive),
    createdAt: now,
    updatedAt: now,
    createdBy: actor.uid,
    updatedBy: actor.uid,
    status: params.quantity > 0 ? 'active' : 'exhausted',
  };
  state.stockLots[id] = lot;
  return lot;
}

/**
 * Ensures any legacy SparePartRecord with availableQty > 0 has at least one StockLotRecord.
 */
export function getLotsForItem(state: BusinessDatabaseState, itemId: string): StockLotRecord[] {
  ensureInventoryCollections(state);
  const lots = Object.values(state.stockLots)
    .filter((l) => l.itemId === itemId)
    .sort((a, b) => a.createdAt - b.createdAt);
  if (lots.length === 0 && state.spareParts[itemId] && state.spareParts[itemId].availableQty > 0) {
    const p = state.spareParts[itemId];
    const seedLot = createStockLotRecord(
      state,
      { uid: p.createdBy || 'system', name: 'System', role: 'owner' },
      {
        branchId: p.branchId,
        itemId: p.id,
        productCategory: p.productCategory || 'Spare Parts',
        itemName: p.name,
        sku: p.sku,
        brand: p.brand,
        model: p.model,
        serialNumber: p.serialNumber,
        hsnCode: p.hsnCode,
        purchaseDate: todayISO(),
        supplierId: p.supplierId,
        supplierName: p.supplierName,
        quantity: p.availableQty,
        purchasePrice: p.purchasePrice,
        sellingPrice: p.sellingPrice,
        gstRate: p.gstRate,
      }
    );
    return [seedLot];
  }
  return lots;
}

export function addVehicleRecord(
  state: BusinessDatabaseState,
  actor: Pick<UserAccount, 'uid' | 'name' | 'role'>,
  input: {
    branchId: string;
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
    sellingPrice: number;
    hsnCode: string;
    gstRate: number;
    gstInclusive?: boolean;
    supplierId: string;
    supplierName: string;
    purchaseDate: string;
    purchaseId?: string;
    warrantyMonths: number;
    status?: VehicleRecord['status'];
    paymentMode?: 'Cash' | 'Bank' | 'UPI' | 'Credit' | 'Opening';
    isOpeningStock?: boolean;
    referenceId?: string;
    referenceNumber?: string;
    operationId?: string;
  }
): VehicleRecord {
  ensureInventoryCollections(state);
  const normChassis = input.chassisNumber ? normalizeIdentifier(input.chassisNumber) : '';
  const normMotor = input.motorNumber ? normalizeIdentifier(input.motorNumber) : '';
  const normController = input.controllerNumber ? normalizeIdentifier(input.controllerNumber) : '';
  const normBattery = input.batterySerialNumber ? normalizeIdentifier(input.batterySerialNumber) : '';
  const normCharger = input.chargerSerialNumber ? normalizeIdentifier(input.chargerSerialNumber) : '';

  if (normChassis && state.indexes.chassisToVehicleId[normChassis]) {
    throw new Error(`Duplicate chassis number rejected: ${normChassis} already exists in inventory.`);
  }
  if (normMotor && state.indexes.motorToVehicleId[normMotor]) {
    throw new Error(`Duplicate motor number rejected: ${normMotor} already exists in inventory.`);
  }

  const now = Date.now();
  const id = generateId('veh');
  const gstCalc = calculateGstLine({
    unitAmount: input.purchaseCost,
    quantity: 1,
    gstRate: Number(input.gstRate ?? 5),
    gstInclusive: Boolean(input.gstInclusive),
    isTaxable: true,
  });
  const basePurchaseCost = input.gstInclusive ? gstCalc.taxableAmount : round2(input.purchaseCost);
  const totalCost = round2(basePurchaseCost + (input.additionalLandedCost || 0));

  const vehicle: VehicleRecord = {
    id,
    businessId: state.profile.id,
    branchId: input.branchId,
    brand: input.brand.trim(),
    model: input.model.trim(),
    variant: input.variant.trim(),
    colour: input.colour.trim(),
    chassisNumber: normChassis,
    motorNumber: normMotor,
    controllerNumber: normController || undefined,
    batterySerialNumber: normBattery || '',
    chargerSerialNumber: normCharger || undefined,
    purchaseCost: basePurchaseCost,
    additionalLandedCost: round2(input.additionalLandedCost || 0),
    totalCost,
    sellingPrice: round2(input.sellingPrice),
    hsnCode: input.hsnCode.trim() || '87116010',
    gstRate: Number(input.gstRate ?? 5),
    gstInclusive: Boolean(input.gstInclusive),
    supplierId: input.supplierId,
    supplierName: input.supplierName,
    purchaseDate: input.purchaseDate || todayISO(),
    purchaseId: input.purchaseId || input.referenceId,
    warrantyMonths: Number(input.warrantyMonths ?? 36),
    status: input.status || 'Available',
    createdAt: now,
    updatedAt: now,
    createdBy: actor.uid,
    updatedBy: actor.uid,
  };

  state.vehicles[id] = vehicle;
  if (normChassis) {
    state.indexes.chassisToVehicleId[toRtdbSafeIndexKey(normChassis)] = id;
  }
  if (normMotor) {
    state.indexes.motorToVehicleId[toRtdbSafeIndexKey(normMotor)] = id;
  }

  const moveId = generateId('smv');
  const movement: StockMovementRecord = {
    id: moveId,
    businessId: state.profile.id,
    branchId: input.branchId,
    itemType: 'vehicle',
    itemId: id,
    itemName: `${vehicle.brand} ${vehicle.model} (${vehicle.variant})`,
    skuOrChassis: normChassis || vehicle.model || id,
    movementType: input.isOpeningStock ? 'OPENING' : 'PURCHASE',
    quantityChange: 1,
    unitCost: totalCost,
    totalValue: totalCost,
    balanceAfter: 1,
    referenceType: input.isOpeningStock ? 'opening' : 'purchase',
    referenceId: input.referenceId || id,
    referenceNumber: input.referenceNumber || (input.isOpeningStock ? 'OPENING' : 'DIRECT-ADD'),
    date: vehicle.purchaseDate,
    notes: input.isOpeningStock ? 'Opening EV stock entry' : 'Added EV vehicle to stock',
    createdAt: now,
    updatedAt: now,
    createdBy: actor.uid,
    updatedBy: actor.uid,
    status: 'active',
  };
  state.stockMovements[moveId] = movement;

  // Financial accounting impact based on direct intake payment / opening mode
  const pMode = input.paymentMode || (input.isOpeningStock ? 'Opening' : undefined);

  if (pMode === 'Cash' || pMode === 'Bank' || pMode === 'UPI') {
    const accountCode = pMode === 'Cash' ? '1001' : '1002';
    const inputGst = input.gstInclusive
      ? gstCalc.gstAmount
      : round2((basePurchaseCost * vehicle.gstRate) / 100);
    const totalOutflow = round2(totalCost + inputGst);

    const jeLines = [buildJournalLine('1100', totalCost, 0)];
    if (inputGst > 0) jeLines.push(buildJournalLine('1300', inputGst, 0));
    jeLines.push(buildJournalLine(accountCode, 0, totalOutflow));

    const je = createBalancedJournalEntry({
      businessId: state.profile.id,
      branchId: input.branchId,
      date: vehicle.purchaseDate,
      sourceType: 'PURCHASE',
      sourceId: id,
      narration: `EV Purchase (${pMode}): ${vehicle.brand} ${vehicle.model} (${normChassis || id})`,
      lines: jeLines,
      actorUid: actor.uid,
      operationId: input.operationId || generateId('op'),
    });
    state.journalEntries[je.id] = je;

    const pmtId = generateId('pmt');
    state.payments[pmtId] = {
      id: pmtId,
      businessId: state.profile.id,
      branchId: input.branchId,
      referenceNumber: `PAY-${normChassis || id}`,
      date: vehicle.purchaseDate,
      category: 'Supplier Payment',
      direction: 'OUT',
      mode: pMode === 'UPI' ? 'UPI' : pMode === 'Bank' ? 'Bank' : 'Cash',
      amount: totalOutflow,
      partyId: input.supplierId,
      partyName: input.supplierName,
      description: `Purchase of ${vehicle.brand} ${vehicle.model} (${pMode})`,
      operationId: input.operationId || generateId('op'),
      status: 'active',
      createdAt: now,
      updatedAt: now,
      createdBy: actor.uid,
      updatedBy: actor.uid,
    };
  } else if (pMode === 'Credit') {
    const inputGst = input.gstInclusive
      ? gstCalc.gstAmount
      : round2((basePurchaseCost * vehicle.gstRate) / 100);
    const totalPayable = round2(totalCost + inputGst);

    const jeLines = [buildJournalLine('1100', totalCost, 0)];
    if (inputGst > 0) jeLines.push(buildJournalLine('1300', inputGst, 0));
    jeLines.push(buildJournalLine('2001', 0, totalPayable));

    const je = createBalancedJournalEntry({
      businessId: state.profile.id,
      branchId: input.branchId,
      date: vehicle.purchaseDate,
      sourceType: 'PURCHASE',
      sourceId: id,
      narration: `EV Purchase (Credit): ${vehicle.brand} ${vehicle.model} (${normChassis || id})`,
      lines: jeLines,
      actorUid: actor.uid,
      operationId: input.operationId || generateId('op'),
    });
    state.journalEntries[je.id] = je;

    const supplier = input.supplierId ? state.parties[input.supplierId] : undefined;
    if (supplier) {
      supplier.currentBalance = round2(supplier.currentBalance - totalPayable);
      supplier.updatedAt = now;
      supplier.updatedBy = actor.uid;
      const ledId = generateId('led');
      state.partyLedgers[ledId] = {
        id: ledId,
        businessId: state.profile.id,
        branchId: input.branchId,
        partyId: supplier.id,
        partyName: supplier.name,
        date: vehicle.purchaseDate,
        entryType: 'PURCHASE',
        referenceId: id,
        referenceNumber: normChassis || id,
        description: `Direct Intake: ${vehicle.brand} ${vehicle.model}`,
        amountDelta: -totalPayable,
        runningBalance: supplier.currentBalance,
        status: 'active',
        createdAt: now,
        updatedAt: now,
        createdBy: actor.uid,
        updatedBy: actor.uid,
      };
    }
  } else if (input.isOpeningStock || pMode === 'Opening') {
    const je = createBalancedJournalEntry({
      businessId: state.profile.id,
      branchId: input.branchId,
      date: vehicle.purchaseDate,
      sourceType: 'OPENING',
      sourceId: id,
      narration: `Opening EV Inventory: ${vehicle.brand} ${vehicle.model} (${normChassis || id})`,
      lines: [
        buildJournalLine('1100', totalCost, 0),
        buildJournalLine('3003', 0, totalCost),
      ],
      actorUid: actor.uid,
      operationId: input.operationId || generateId('op'),
    });
    state.journalEntries[je.id] = je;
  }

  appendAuditLog(state, actor, {
    action: 'VEHICLE_ADDED',
    entityType: 'vehicle',
    entityId: id,
    summary: `Added ${vehicle.brand} ${vehicle.model} (Chassis: ${normChassis || 'Pending'}) · GST ${vehicle.gstRate}%`,
    branchId: input.branchId,
  });

  return vehicle;
}

export function addSparePartRecord(
  state: BusinessDatabaseState,
  actor: Pick<UserAccount, 'uid' | 'name' | 'role'>,
  input: {
    branchId: string;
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
    gstInclusive?: boolean;
    unit: SparePartRecord['unit'];
    boxQuantity?: number;
    purchasePrice: number;
    sellingPrice: number;
    availableQty: number;
    minStock: number;
    isBulkValue?: boolean;
    supplierId?: string;
    supplierName?: string;
    purchaseDate?: string;
    isOpeningStock?: boolean;
    operationId?: string;
  }
): SparePartRecord {
  ensureInventoryCollections(state);
  const normSku = normalizeIdentifier(input.sku);
  const safeSkuKey = toRtdbSafeIndexKey(normSku);
  if (state.indexes.skuToSparePartId[safeSkuKey] || state.indexes.skuToSparePartId[normSku]) {
    throw new Error(`Duplicate SKU rejected: ${normSku} already exists.`);
  }
  if (input.availableQty < 0) {
    throw new Error('Opening quantity cannot be negative.');
  }

  const productCategory: Exclude<StockCategory, 'Electric Vehicles'> =
    input.productCategory ||
    (input.category.toLowerCase().includes('batter')
      ? 'Batteries'
      : input.category.toLowerCase().includes('charger')
      ? 'Chargers'
      : 'Spare Parts');

  const gstCalc = calculateGstLine({
    unitAmount: input.purchasePrice,
    quantity: 1,
    gstRate: Number(input.gstRate ?? 18),
    gstInclusive: Boolean(input.gstInclusive),
    isTaxable: true,
  });
  const baseUnitCost = input.gstInclusive ? gstCalc.taxableAmount : round2(input.purchasePrice);

  const now = Date.now();
  const id = generateId('prt');
  const part: SparePartRecord = {
    id,
    businessId: state.profile.id,
    branchId: input.branchId,
    productCategory,
    name: input.name.trim(),
    sku: normSku,
    barcode: input.barcode?.trim() || undefined,
    category: input.category.trim(),
    brand: input.brand.trim() || 'OEM',
    model: input.model?.trim() || undefined,
    serialNumber: input.serialNumber ? normalizeIdentifier(input.serialNumber) : undefined,
    description: input.description?.trim() || undefined,
    hsnCode: input.hsnCode.trim() || (productCategory === 'Batteries' ? '85076000' : productCategory === 'Chargers' ? '85044090' : '87141090'),
    gstRate: Number(input.gstRate ?? 18),
    unit: input.unit,
    boxQuantity: input.boxQuantity,
    purchasePrice: baseUnitCost,
    lastPurchasePrice: baseUnitCost,
    sellingPrice: round2(input.sellingPrice),
    availableQty: Number(input.availableQty),
    withDealerQty: 0,
    minStock: Number(input.minStock),
    isBulkValue: input.isBulkValue || undefined,
    supplierId: input.supplierId,
    supplierName: input.supplierName,
    createdAt: now,
    updatedAt: now,
    createdBy: actor.uid,
    updatedBy: actor.uid,
    status: 'active',
  };

  state.spareParts[id] = part;
  state.indexes.skuToSparePartId[toRtdbSafeIndexKey(normSku)] = id;

  if (part.availableQty > 0) {
    const lot = createStockLotRecord(state, actor, {
      branchId: input.branchId,
      itemId: id,
      productCategory,
      itemName: part.name,
      sku: normSku,
      brand: part.brand,
      model: part.model,
      serialNumber: part.serialNumber,
      hsnCode: part.hsnCode,
      purchaseDate: input.purchaseDate || todayISO(),
      supplierId: part.supplierId,
      supplierName: part.supplierName,
      quantity: part.availableQty,
      purchasePrice: baseUnitCost,
      sellingPrice: part.sellingPrice,
      gstRate: part.gstRate,
      gstInclusive: input.gstInclusive,
    });

    const val = round2(part.availableQty * baseUnitCost);
    const moveId = generateId('smv');
    state.stockMovements[moveId] = {
      id: moveId,
      businessId: state.profile.id,
      branchId: input.branchId,
      itemType: 'spare_part',
      itemId: id,
      lotId: lot.id,
      itemName: part.name,
      skuOrChassis: normSku,
      movementType: 'OPENING',
      quantityChange: part.availableQty,
      unitCost: baseUnitCost,
      totalValue: val,
      balanceAfter: part.availableQty,
      referenceType: 'opening',
      referenceId: id,
      referenceNumber: 'OPENING',
      date: input.purchaseDate || todayISO(),
      notes: `Opening ${productCategory} stock (GST ${part.gstRate}%)`,
      createdAt: now,
      updatedAt: now,
      createdBy: actor.uid,
      updatedBy: actor.uid,
      status: 'active',
    };

    if (input.isOpeningStock !== false && val > 0) {
      const je = createBalancedJournalEntry({
        businessId: state.profile.id,
        branchId: input.branchId,
        date: input.purchaseDate || todayISO(),
        sourceType: 'OPENING',
        sourceId: id,
        narration: `Opening ${productCategory} Stock: ${part.name} (${part.availableQty} ${part.unit})`,
        lines: [
          buildJournalLine('1110', val, 0),
          buildJournalLine('3003', 0, val),
        ],
        actorUid: actor.uid,
        operationId: input.operationId || generateId('op'),
      });
      state.journalEntries[je.id] = je;
    }
  }

  appendAuditLog(state, actor, {
    action: 'SPARE_PART_ADDED',
    entityType: 'spare_part',
    entityId: id,
    summary: `Added ${productCategory}: ${part.name} (SKU: ${normSku}, Qty: ${part.availableQty}, GST: ${part.gstRate}%)`,
    branchId: input.branchId,
  });

  return part;
}

/**
 * Deducts quantity from an explicit lotId or FIFO across active stockLots for an item.
 */
export function deductStockFromLots(
  state: BusinessDatabaseState,
  itemId: string,
  qtyToDeduct: number,
  preferredLotId?: string
): Array<{ lotId: string; quantity: number; unitCost: number; gstRate: number }> {
  const lots = getLotsForItem(state, itemId).filter((l) => l.availableQty > 0);
  const allocations: Array<{ lotId: string; quantity: number; unitCost: number; gstRate: number }> = [];
  let remaining = round2(qtyToDeduct);

  if (preferredLotId) {
    const lot = state.stockLots[preferredLotId];
    if (!lot || lot.itemId !== itemId) {
      throw new Error('Selected stock batch/lot was not found.');
    }
    if (lot.availableQty < remaining) {
      throw new Error(
        `Insufficient quantity in selected lot (Available: ${lot.availableQty}, Requested: ${remaining}).`
      );
    }
    lot.availableQty = round2(lot.availableQty - remaining);
    lot.status = lot.availableQty <= 0 && lot.withDealerQty <= 0 ? 'exhausted' : 'active';
    lot.updatedAt = Date.now();
    allocations.push({
      lotId: lot.id,
      quantity: remaining,
      unitCost: lot.purchasePrice,
      gstRate: lot.gstRate,
    });
    return allocations;
  }

  for (const lot of lots) {
    if (remaining <= 0) break;
    const take = Math.min(lot.availableQty, remaining);
    lot.availableQty = round2(lot.availableQty - take);
    lot.status = lot.availableQty <= 0 && lot.withDealerQty <= 0 ? 'exhausted' : 'active';
    lot.updatedAt = Date.now();
    allocations.push({
      lotId: lot.id,
      quantity: round2(take),
      unitCost: lot.purchasePrice,
      gstRate: lot.gstRate,
    });
    remaining = round2(remaining - take);
  }

  return allocations;
}

export function adjustSparePartDamage(
  state: BusinessDatabaseState,
  actor: Pick<UserAccount, 'uid' | 'name' | 'role'>,
  input: {
    branchId: string;
    sparePartId: string;
    lotId?: string;
    damagedQty: number;
    reason: string;
    date?: string;
  }
): SparePartRecord {
  const part = state.spareParts[input.sparePartId];
  if (!part) throw new Error('Spare part not found');
  if (input.damagedQty <= 0) throw new Error('Adjustment quantity must be positive');
  if (part.availableQty < input.damagedQty) {
    throw new Error(`Insufficient stock for adjustment. Available: ${part.availableQty}`);
  }
  if (!input.reason.trim()) throw new Error('Reason is required for damage adjustment');

  deductStockFromLots(state, part.id, input.damagedQty, input.lotId);

  const now = Date.now();
  const date = input.date || todayISO();
  const lossValue = round2(input.damagedQty * part.purchasePrice);

  part.availableQty = round2(part.availableQty - input.damagedQty);
  part.updatedAt = now;
  part.updatedBy = actor.uid;

  const moveId = generateId('smv');
  state.stockMovements[moveId] = {
    id: moveId,
    businessId: state.profile.id,
    branchId: input.branchId,
    itemType: 'spare_part',
    itemId: part.id,
    lotId: input.lotId,
    itemName: part.name,
    skuOrChassis: part.sku,
    movementType: 'DAMAGE_ADJUSTMENT',
    quantityChange: -input.damagedQty,
    unitCost: part.purchasePrice,
    totalValue: lossValue,
    balanceAfter: part.availableQty,
    referenceType: 'adjustment',
    referenceId: moveId,
    referenceNumber: `ADJ-${Date.now().toString().slice(-5)}`,
    date,
    notes: input.reason.trim(),
    createdAt: now,
    updatedAt: now,
    createdBy: actor.uid,
    updatedBy: actor.uid,
    status: 'active',
  };

  if (lossValue > 0) {
    const je = createBalancedJournalEntry({
      businessId: state.profile.id,
      branchId: input.branchId,
      date,
      sourceType: 'STOCK_ADJUSTMENT',
      sourceId: moveId,
      narration: `Stock Damage Adjustment: ${part.name} (-${input.damagedQty}) - ${input.reason}`,
      lines: [
        buildJournalLine('5710', lossValue, 0),
        buildJournalLine('1110', 0, lossValue),
      ],
      actorUid: actor.uid,
      operationId: generateId('op'),
    });
    state.journalEntries[je.id] = je;
  }

  if (part.availableQty <= part.minStock) {
    pushNotification(state, input.branchId, {
      title: 'Low Stock Alert',
      message: `${part.name} (${part.sku}) is down to ${part.availableQty} ${part.unit} (Min: ${part.minStock}).`,
      severity: 'warning',
    });
  }

  appendAuditLog(state, actor, {
    action: 'STOCK_DAMAGE_ADJUSTMENT',
    entityType: 'spare_part',
    entityId: part.id,
    summary: `Adjusted -${input.damagedQty} of ${part.name}: ${input.reason}`,
    branchId: input.branchId,
  });

  return part;
}

function computeOpeningEquityReversalForRemovedItem(
  state: BusinessDatabaseState,
  itemId: string,
  lossValue: number
): number {
  if (lossValue <= 0) return 0;
  let openingCredit = 0;
  for (const je of Object.values(state.journalEntries || {})) {
    if (je.sourceType === 'OPENING' && je.sourceId === itemId) {
      for (const line of je.lines) {
        if (line.accountCode === '3003') {
          openingCredit = round2(openingCredit + (line.credit || 0) - (line.debit || 0));
        }
      }
    }
  }
  if (openingCredit <= 0) return 0;
  let alreadyReversed = 0;
  for (const adj of Object.values(state.stockAdjustments || {})) {
    if (adj.itemId === itemId && adj.journalEntryId && state.journalEntries[adj.journalEntryId]) {
      for (const line of state.journalEntries[adj.journalEntryId].lines) {
        if (line.accountCode === '3003') {
          alreadyReversed = round2(alreadyReversed + (line.debit || 0) - (line.credit || 0));
        }
      }
    }
  }
  const remainingOpening = round2(Math.max(0, openingCredit - alreadyReversed));
  return round2(Math.min(lossValue, remainingOpening));
}

/**
 * Protected Stock Removal (Requirement #7):
 * Never deletes stock records or historical purchases.
 * Requires verified owner authorization and creates adjustment, movement, accounting & audit records.
 */
export function removeStockWithAuthorization(
  state: BusinessDatabaseState,
  actor: Pick<UserAccount, 'uid' | 'name' | 'role' | 'email'>,
  input: {
    operationId: string;
    branchId: string;
    itemType: 'vehicle' | 'spare_part';
    itemId: string;
    lotId?: string;
    quantity: number;
    reason: StockRemovalReason;
    description: string;
    date: string;
    ownerAuthorized: boolean;
    authorizedByUid?: string;
    authorizedByEmail?: string;
  }
): StockAdjustmentRecord {
  ensureInventoryCollections(state);

  if (!input.ownerAuthorized) {
    throw new Error('Owner authorization is required before removing any stock from inventory.');
  }
  if (!input.reason) {
    throw new Error('Stock removal reason is required.');
  }
  if (!input.description || input.description.trim().length < 3) {
    throw new Error('Detailed description is required for stock removal.');
  }

  const existingOp = state.indexes.operationIds[input.operationId];
  if (existingOp?.status === 'COMMITTED' && existingOp.resultId && state.stockAdjustments[existingOp.resultId]) {
    return state.stockAdjustments[existingOp.resultId];
  }

  const now = Date.now();
  const date = input.date || todayISO();
  const adjId = generateId('sadj');
  const moveId = generateId('smv');
  const authUid = input.authorizedByUid || actor.uid;
  const authEmail = input.authorizedByEmail || actor.email;

  if (input.itemType === 'vehicle') {
    const veh = state.vehicles[input.itemId];
    if (!veh) throw new Error('Selected vehicle not found.');
    if (veh.status === 'Sold' || veh.status === 'Removed') {
      throw new Error(`Vehicle ${veh.brand} ${veh.model} cannot be removed (status: ${veh.status}).`);
    }
    if (veh.status === 'With Dealer') {
      throw new Error('Return vehicle from Dealer Stock before removing it from inventory.');
    }

    veh.status = 'Removed';
    veh.removedReason = input.reason;
    veh.removedDescription = input.description.trim();
    veh.removedAt = now;
    veh.removedBy = authUid;
    veh.updatedAt = now;
    veh.updatedBy = actor.uid;

    const lossValue = round2(veh.totalCost);
    const refNum = `REM-${now.toString().slice(-5)}`;

    state.stockMovements[moveId] = {
      id: moveId,
      businessId: state.profile.id,
      branchId: input.branchId,
      itemType: 'vehicle',
      itemId: veh.id,
      itemName: `${veh.brand} ${veh.model} (${veh.variant})`,
      skuOrChassis: veh.chassisNumber || veh.id,
      movementType: 'STOCK_REMOVAL',
      quantityChange: -1,
      unitCost: lossValue,
      totalValue: lossValue,
      balanceAfter: 0,
      referenceType: 'adjustment',
      referenceId: adjId,
      referenceNumber: refNum,
      date,
      notes: `${input.reason}: ${input.description.trim()}`,
      createdAt: now,
      updatedAt: now,
      createdBy: actor.uid,
      updatedBy: actor.uid,
      status: 'active',
    };

    let journalEntryId: string | undefined;
    if (lossValue > 0) {
      const openingReversal = computeOpeningEquityReversalForRemovedItem(state, veh.id, lossValue);
      const shrinkageLoss = round2(Math.max(0, lossValue - openingReversal));
      const lines = [];
      if (openingReversal > 0) lines.push(buildJournalLine('3003', openingReversal, 0));
      if (shrinkageLoss > 0) lines.push(buildJournalLine('5710', shrinkageLoss, 0));
      lines.push(buildJournalLine('1100', 0, lossValue));
      const je = createBalancedJournalEntry({
        businessId: state.profile.id,
        branchId: input.branchId,
        date,
        sourceType: 'STOCK_ADJUSTMENT',
        sourceId: adjId,
        narration: `Owner-Authorized EV Stock Removal (${input.reason}): ${veh.brand} ${veh.model} (${veh.chassisNumber || veh.id})`,
        lines,
        actorUid: actor.uid,
        operationId: input.operationId,
      });
      state.journalEntries[je.id] = je;
      journalEntryId = je.id;
    }

    const adj: StockAdjustmentRecord = {
      id: adjId,
      businessId: state.profile.id,
      branchId: input.branchId,
      itemType: 'vehicle',
      itemId: veh.id,
      itemName: `${veh.brand} ${veh.model} (${veh.variant})`,
      skuOrChassis: veh.chassisNumber || veh.id,
      quantity: 1,
      unitCost: lossValue,
      totalValue: lossValue,
      reason: input.reason,
      description: input.description.trim(),
      date,
      authorizedByUid: authUid,
      authorizedByEmail: authEmail,
      movementId: moveId,
      journalEntryId,
      operationId: input.operationId,
      createdAt: now,
      updatedAt: now,
      createdBy: actor.uid,
      updatedBy: actor.uid,
      status: 'active',
    };
    state.stockAdjustments[adjId] = adj;
    state.indexes.operationIds[input.operationId] = {
      status: 'COMMITTED',
      resultId: adjId,
      timestamp: now,
    };

    appendAuditLog(state, actor, {
      action: 'STOCK_REMOVED_AUTHORIZED',
      entityType: 'vehicle',
      entityId: veh.id,
      summary: `Removed EV ${veh.brand} ${veh.model} (${input.reason}) authorized by ${authEmail}: ${input.description.trim()}`,
      branchId: input.branchId,
    });

    return adj;
  }

  // Spare Part / Battery / Charger / Other removal
  const part = state.spareParts[input.itemId];
  if (!part) throw new Error('Selected stock item not found.');
  const qty = Number(input.quantity);
  if (!Number.isFinite(qty) || qty <= 0) throw new Error('Quantity to remove must be positive.');
  if (part.availableQty < qty) {
    throw new Error(`Insufficient available stock. Available: ${part.availableQty}, Requested: ${qty}.`);
  }

  const allocs = deductStockFromLots(state, part.id, qty, input.lotId);
  const unitCost =
    allocs.length > 0
      ? round2(allocs.reduce((s, a) => s + a.quantity * a.unitCost, 0) / qty)
      : part.purchasePrice;
  const lossValue = round2(unitCost * qty);
  const refNum = `REM-${now.toString().slice(-5)}`;

  part.availableQty = round2(part.availableQty - qty);
  part.updatedAt = now;
  part.updatedBy = actor.uid;

  state.stockMovements[moveId] = {
    id: moveId,
    businessId: state.profile.id,
    branchId: input.branchId,
    itemType: 'spare_part',
    itemId: part.id,
    lotId: input.lotId || allocs[0]?.lotId,
    itemName: part.name,
    skuOrChassis: part.sku,
    movementType: 'STOCK_REMOVAL',
    quantityChange: -qty,
    unitCost,
    totalValue: lossValue,
    balanceAfter: part.availableQty,
    referenceType: 'adjustment',
    referenceId: adjId,
    referenceNumber: refNum,
    date,
    notes: `${input.reason}: ${input.description.trim()}`,
    createdAt: now,
    updatedAt: now,
    createdBy: actor.uid,
    updatedBy: actor.uid,
    status: 'active',
  };

  let journalEntryId: string | undefined;
  if (lossValue > 0) {
    const openingReversal = computeOpeningEquityReversalForRemovedItem(state, part.id, lossValue);
    const shrinkageLoss = round2(Math.max(0, lossValue - openingReversal));
    const lines = [];
    if (openingReversal > 0) lines.push(buildJournalLine('3003', openingReversal, 0));
    if (shrinkageLoss > 0) lines.push(buildJournalLine('5710', shrinkageLoss, 0));
    lines.push(buildJournalLine('1110', 0, lossValue));
    const je = createBalancedJournalEntry({
      businessId: state.profile.id,
      branchId: input.branchId,
      date,
      sourceType: 'STOCK_ADJUSTMENT',
      sourceId: adjId,
      narration: `Owner-Authorized Stock Removal (${input.reason}): ${part.name} (-${qty}) - ${input.description.trim()}`,
      lines,
      actorUid: actor.uid,
      operationId: input.operationId,
    });
    state.journalEntries[je.id] = je;
    journalEntryId = je.id;
  }

  const adj: StockAdjustmentRecord = {
    id: adjId,
    businessId: state.profile.id,
    branchId: input.branchId,
    itemType: 'spare_part',
    itemId: part.id,
    lotId: input.lotId || allocs[0]?.lotId,
    itemName: part.name,
    skuOrChassis: part.sku,
    quantity: qty,
    unitCost,
    totalValue: lossValue,
    reason: input.reason,
    description: input.description.trim(),
    date,
    authorizedByUid: authUid,
    authorizedByEmail: authEmail,
    movementId: moveId,
    journalEntryId,
    operationId: input.operationId,
    createdAt: now,
    updatedAt: now,
    createdBy: actor.uid,
    updatedBy: actor.uid,
    status: 'active',
  };
  state.stockAdjustments[adjId] = adj;
  state.indexes.operationIds[input.operationId] = {
    status: 'COMMITTED',
    resultId: adjId,
    timestamp: now,
  };

  if (part.availableQty <= part.minStock) {
    pushNotification(state, input.branchId, {
      title: 'Low Stock Alert',
      message: `${part.name} (${part.sku}) reached ${part.availableQty} ${part.unit} after stock removal.`,
      severity: 'warning',
    });
  }

  appendAuditLog(state, actor, {
    action: 'STOCK_REMOVED_AUTHORIZED',
    entityType: 'spare_part',
    entityId: part.id,
    summary: `Removed ${qty} of ${part.name} (${input.reason}) authorized by ${authEmail}: ${input.description.trim()}`,
    branchId: input.branchId,
  });

  return adj;
}

export function getStockValuation(state: BusinessDatabaseState): {
  availableBikesCount: number;
  withDealerBikesCount: number;
  evInventoryValue: number;
  dealerInventoryValue: number;
  sparePartsUnits: number;
  sparePartsWithDealerUnits: number;
  sparePartsValue: number;
  totalStockValue: number;
  lowStockParts: SparePartRecord[];
} {
  const vehicles = Object.values(state.vehicles || {});
  const availableBikes = vehicles.filter((v) => v.status === 'Available');
  const dealerBikes = vehicles.filter((v) => v.status === 'With Dealer');
  const evInventoryValue = round2(availableBikes.reduce((s, v) => s + v.totalCost, 0));
  const dealerEvValue = round2(dealerBikes.reduce((s, v) => s + v.totalCost, 0));

  const parts = Object.values(state.spareParts || {}).filter((p) => p.status === 'active');
  const lotsByPart = new Map<string, StockLotRecord[]>();
  for (const lot of Object.values(state.stockLots || {})) {
    const arr = lotsByPart.get(lot.itemId) || [];
    arr.push(lot);
    lotsByPart.set(lot.itemId, arr);
  }

  const sparePartsUnits = round2(parts.reduce((s, p) => s + p.availableQty, 0));
  const sparePartsWithDealerUnits = round2(parts.reduce((s, p) => s + (p.withDealerQty || 0), 0));

  let sparePartsValue = 0;
  let dealerPartsValue = 0;
  for (const p of parts) {
    const pLots = lotsByPart.get(p.id);
    if (pLots && pLots.length > 0) {
      sparePartsValue = round2(
        sparePartsValue + pLots.reduce((sum, l) => sum + round2(l.availableQty * l.purchasePrice), 0)
      );
      dealerPartsValue = round2(
        dealerPartsValue + pLots.reduce((sum, l) => sum + round2(l.withDealerQty * l.purchasePrice), 0)
      );
    } else {
      sparePartsValue = round2(sparePartsValue + round2(p.availableQty * p.purchasePrice));
      dealerPartsValue = round2(dealerPartsValue + round2((p.withDealerQty || 0) * p.purchasePrice));
    }
  }
  const lowStockParts = parts.filter((p) => p.availableQty <= p.minStock);

  const dealerInventoryValue = round2(dealerEvValue + dealerPartsValue);

  return {
    availableBikesCount: availableBikes.length,
    withDealerBikesCount: dealerBikes.length,
    evInventoryValue,
    dealerInventoryValue,
    sparePartsUnits,
    sparePartsWithDealerUnits,
    sparePartsValue,
    totalStockValue: round2(evInventoryValue + sparePartsValue + dealerInventoryValue),
    lowStockParts,
  };
}
