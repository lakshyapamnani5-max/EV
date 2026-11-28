import type {
  BusinessDatabaseState,
  SparePartRecord,
  StockMovementRecord,
  UserAccount,
  VehicleRecord,
} from '../../types';
import { generateId, normalizeIdentifier, round2, todayISO } from '../../utils/format';
import { buildJournalLine, createBalancedJournalEntry } from '../accounting/engine';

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
 * Weighted-average unit cost for spare parts on purchase intake.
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
    batterySerialNumber?: string;
    purchaseCost: number;
    additionalLandedCost: number;
    sellingPrice: number;
    hsnCode: string;
    gstRate: number;
    supplierId: string;
    supplierName: string;
    purchaseDate: string;
    warrantyMonths: number;
    paymentMode?: 'Cash' | 'Bank' | 'UPI' | 'Credit' | 'Opening';
    isOpeningStock?: boolean;
    referenceId?: string;
    referenceNumber?: string;
    operationId?: string;
  }
): VehicleRecord {
  const normChassis = input.chassisNumber ? normalizeIdentifier(input.chassisNumber) : '';
  const normMotor = input.motorNumber ? normalizeIdentifier(input.motorNumber) : '';

  if (normChassis && state.indexes.chassisToVehicleId[normChassis]) {
    throw new Error(`Duplicate chassis number rejected: ${normChassis} already exists in inventory.`);
  }
  if (normMotor && state.indexes.motorToVehicleId[normMotor]) {
    throw new Error(`Duplicate motor number rejected: ${normMotor} already exists in inventory.`);
  }

  const now = Date.now();
  const id = generateId('veh');
  const totalCost = round2(input.purchaseCost + (input.additionalLandedCost || 0));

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
    batterySerialNumber: input.batterySerialNumber ? normalizeIdentifier(input.batterySerialNumber) : '',
    purchaseCost: round2(input.purchaseCost),
    additionalLandedCost: round2(input.additionalLandedCost || 0),
    totalCost,
    sellingPrice: round2(input.sellingPrice),
    hsnCode: input.hsnCode.trim() || '87116010',
    gstRate: Number(input.gstRate ?? 5),
    supplierId: input.supplierId,
    supplierName: input.supplierName,
    purchaseDate: input.purchaseDate || todayISO(),
    warrantyMonths: Number(input.warrantyMonths ?? 36),
    status: 'Available',
    createdAt: now,
    updatedAt: now,
    createdBy: actor.uid,
    updatedBy: actor.uid,
  };

  state.vehicles[id] = vehicle;
  if (normChassis) {
    state.indexes.chassisToVehicleId[normChassis] = id;
  }
  if (normMotor) {
    state.indexes.motorToVehicleId[normMotor] = id;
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

  // Financial accounting impact based on payment / intake mode
  const pMode = input.paymentMode || (input.isOpeningStock ? 'Opening' : undefined);

  if (pMode === 'Cash') {
    const je = createBalancedJournalEntry({
      businessId: state.profile.id,
      branchId: input.branchId,
      date: vehicle.purchaseDate,
      sourceType: 'PURCHASE',
      sourceId: id,
      narration: `EV Purchase (Cash): ${vehicle.brand} ${vehicle.model} (${normChassis || id})`,
      lines: [
        buildJournalLine('1100', totalCost, 0),
        buildJournalLine('1001', 0, totalCost),
      ],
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
      mode: 'Cash',
      amount: totalCost,
      partyId: input.supplierId,
      partyName: input.supplierName,
      description: `Purchase of ${vehicle.brand} ${vehicle.model} (Cash)`,
      operationId: input.operationId || generateId('op'),
      status: 'active',
      createdAt: now,
      updatedAt: now,
      createdBy: actor.uid,
      updatedBy: actor.uid,
    };
  } else if (pMode === 'Bank' || pMode === 'UPI') {
    const je = createBalancedJournalEntry({
      businessId: state.profile.id,
      branchId: input.branchId,
      date: vehicle.purchaseDate,
      sourceType: 'PURCHASE',
      sourceId: id,
      narration: `EV Purchase (${pMode}): ${vehicle.brand} ${vehicle.model} (${normChassis || id})`,
      lines: [
        buildJournalLine('1100', totalCost, 0),
        buildJournalLine('1002', 0, totalCost),
      ],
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
      mode: pMode === 'UPI' ? 'UPI' : 'Bank',
      amount: totalCost,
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
    const je = createBalancedJournalEntry({
      businessId: state.profile.id,
      branchId: input.branchId,
      date: vehicle.purchaseDate,
      sourceType: 'PURCHASE',
      sourceId: id,
      narration: `EV Purchase (Credit): ${vehicle.brand} ${vehicle.model} (${normChassis || id})`,
      lines: [
        buildJournalLine('1100', totalCost, 0),
        buildJournalLine('2001', 0, totalCost),
      ],
      actorUid: actor.uid,
      operationId: input.operationId || generateId('op'),
    });
    state.journalEntries[je.id] = je;

    const supplier = input.supplierId ? state.parties[input.supplierId] : undefined;
    if (supplier) {
      supplier.currentBalance = round2(supplier.currentBalance - totalCost);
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
        amountDelta: -totalCost,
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
    summary: `Added ${vehicle.brand} ${vehicle.model} (Chassis: ${normChassis})`,
    branchId: input.branchId,
  });

  return vehicle;
}

export function addSparePartRecord(
  state: BusinessDatabaseState,
  actor: Pick<UserAccount, 'uid' | 'name' | 'role'>,
  input: {
    branchId: string;
    name: string;
    sku: string;
    barcode?: string;
    category: string;
    brand: string;
    hsnCode: string;
    gstRate: number;
    unit: SparePartRecord['unit'];
    boxQuantity?: number;
    purchasePrice: number;
    sellingPrice: number;
    availableQty: number;
    minStock: number;
    supplierId?: string;
    supplierName?: string;
    isOpeningStock?: boolean;
    operationId?: string;
  }
): SparePartRecord {
  const normSku = normalizeIdentifier(input.sku);
  if (state.indexes.skuToSparePartId[normSku]) {
    throw new Error(`Duplicate SKU rejected: ${normSku} already exists.`);
  }
  if (input.availableQty < 0) {
    throw new Error('Opening quantity cannot be negative.');
  }

  const now = Date.now();
  const id = generateId('prt');
  const part: SparePartRecord = {
    id,
    businessId: state.profile.id,
    branchId: input.branchId,
    name: input.name.trim(),
    sku: normSku,
    barcode: input.barcode?.trim() || undefined,
    category: input.category.trim(),
    brand: input.brand.trim(),
    hsnCode: input.hsnCode.trim() || '87141090',
    gstRate: Number(input.gstRate ?? 18),
    unit: input.unit,
    boxQuantity: input.boxQuantity,
    purchasePrice: round2(input.purchasePrice),
    lastPurchasePrice: round2(input.purchasePrice),
    sellingPrice: round2(input.sellingPrice),
    availableQty: Number(input.availableQty),
    minStock: Number(input.minStock),
    supplierId: input.supplierId,
    supplierName: input.supplierName,
    createdAt: now,
    updatedAt: now,
    createdBy: actor.uid,
    updatedBy: actor.uid,
    status: 'active',
  };

  state.spareParts[id] = part;
  state.indexes.skuToSparePartId[normSku] = id;

  if (part.availableQty > 0) {
    const val = round2(part.availableQty * part.purchasePrice);
    const moveId = generateId('smv');
    state.stockMovements[moveId] = {
      id: moveId,
      businessId: state.profile.id,
      branchId: input.branchId,
      itemType: 'spare_part',
      itemId: id,
      itemName: part.name,
      skuOrChassis: normSku,
      movementType: 'OPENING',
      quantityChange: part.availableQty,
      unitCost: part.purchasePrice,
      totalValue: val,
      balanceAfter: part.availableQty,
      referenceType: 'opening',
      referenceId: id,
      referenceNumber: 'OPENING',
      date: todayISO(),
      notes: 'Opening spare parts stock',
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
        date: todayISO(),
        sourceType: 'OPENING',
        sourceId: id,
        narration: `Opening Spare Part Stock: ${part.name} (${part.availableQty} ${part.unit})`,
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
    summary: `Added spare part ${part.name} (SKU: ${normSku}, Qty: ${part.availableQty})`,
    branchId: input.branchId,
  });

  return part;
}

export function adjustSparePartDamage(
  state: BusinessDatabaseState,
  actor: Pick<UserAccount, 'uid' | 'name' | 'role'>,
  input: {
    branchId: string;
    sparePartId: string;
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

export function getStockValuation(state: BusinessDatabaseState): {
  availableBikesCount: number;
  evInventoryValue: number;
  sparePartsUnits: number;
  sparePartsValue: number;
  totalStockValue: number;
  lowStockParts: SparePartRecord[];
} {
  const vehicles = Object.values(state.vehicles);
  const availableBikes = vehicles.filter((v) => v.status === 'Available');
  const evInventoryValue = round2(availableBikes.reduce((s, v) => s + v.totalCost, 0));

  const parts = Object.values(state.spareParts).filter((p) => p.status === 'active');
  const sparePartsUnits = round2(parts.reduce((s, p) => s + p.availableQty, 0));
  const sparePartsValue = round2(parts.reduce((s, p) => s + p.availableQty * p.purchasePrice, 0));
  const lowStockParts = parts.filter((p) => p.availableQty <= p.minStock);

  return {
    availableBikesCount: availableBikes.length,
    evInventoryValue,
    sparePartsUnits,
    sparePartsValue,
    totalStockValue: round2(evInventoryValue + sparePartsValue),
    lowStockParts,
  };
}
