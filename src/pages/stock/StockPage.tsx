import React, { useMemo, useState } from 'react';
import {
  Plus,
  Search,
  AlertTriangle,
  ShieldAlert,
  Truck,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { useErp } from '../../contexts/ErpContext';
import { erpClient } from '../../services/database/client';
import { getStockValuation } from '../../services/inventory/engine';
import { STOCK_CATEGORIES, STOCK_REMOVAL_REASONS } from '../../constants';
import {
  Button,
  Card,
  DialogModal,
  Input,
  Label,
  SegmentedTabs,
  Select,
} from '../../components/ui/primitives';
import { formatDateIN, formatINR, generateId, round2, todayISO } from '../../utils/format';
import { calculateGstLine } from '../../utils/gst';
import type {
  BusinessDatabaseState,
  SparePartUnit,
  StockCategory,
  StockRemovalReason,
} from '../../types';

type StockTab = 'overview' | 'bikes' | 'lots' | 'dealer_stock' | 'movements';

export function StockPage() {
  const { user, state, setStateDirectly, notify } = useErp();
  const [tab, setTab] = useState<StockTab>('overview');

  // Search & Filters (Requirement #14)
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | StockCategory>('ALL');
  const [gstFilter, setGstFilter] = useState<'ALL' | '5' | '18'>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [supplierFilter, setSupplierFilter] = useState<string>('ALL');
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');

  // Add Stock Modal (Category Selector -> Specific Form)
  const [addStockOpen, setAddStockOpen] = useState(false);
  const [addCategory, setAddCategory] = useState<StockCategory>('Electric Vehicles');
  const [spareEntryMode, setSpareEntryMode] = useState<'itemized' | 'bulk'>('itemized');
  const [bulkSpareForm, setBulkSpareForm] = useState({
    label: 'Bulk Spare Parts',
    totalValue: '',
    gstRate: '18' as '5' | '18',
    paymentMode: 'Opening' as 'Opening' | 'Cash' | 'Bank' | 'Credit',
  });
  const [submitting, setSubmitting] = useState(false);

  // Category A: Electric Vehicle Form
  const [vehForm, setVehForm] = useState({
    brand: '',
    model: '',
    variant: '',
    colour: '',
    chassisNumber: '',
    motorNumber: '',
    controllerNumber: '',
    batterySerialNumber: '',
    chargerSerialNumber: '',
    purchaseCost: '',
    additionalLandedCost: '0',
    sellingPrice: '',
    hsnCode: '87116010',
    gstRate: '5',
    gstInclusive: false,
    supplierId: '',
    purchaseDate: todayISO(),
    warrantyMonths: '36',
    status: 'Available' as 'Available' | 'Reserved' | 'In Transit',
    paymentMode: 'Opening' as 'Cash' | 'Bank' | 'UPI' | 'Credit' | 'Opening',
  });

  // Category B-E Form (Batteries, Chargers, Spare Parts, Others)
  const [itemForm, setItemForm] = useState({
    name: '',
    sku: '',
    brand: '',
    model: '',
    serialNumber: '',
    description: '',
    category: 'General',
    unit: 'Piece' as SparePartUnit,
    hsnCode: '87141090',
    gstRate: '18',
    gstInclusive: false,
    purchasePrice: '',
    sellingPrice: '',
    availableQty: '1',
    minStock: '2',
    supplierId: '',
  });

  // Owner-Authorized Stock Removal Modal (Requirement #7)
  const [removeTarget, setRemoveTarget] = useState<{
    itemType: 'vehicle' | 'spare_part';
    itemId: string;
    lotId?: string;
    name: string;
    maxQty: number;
  } | null>(null);
  const [removeForm, setRemoveForm] = useState({
    quantity: '1',
    reason: 'Defective' as StockRemovalReason,
    description: '',
    date: todayISO(),
    ownerEmail: user?.email || 'admin@drona.in',
    ownerPassword: '',
  });

  // Dealer Dispatch Modal (Requirement #13)
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [dispatchForm, setDispatchForm] = useState({
    dealerId: '',
    itemType: 'vehicle' as 'vehicle' | 'spare_part',
    itemId: '',
    lotId: '',
    quantity: '1',
    dispatchDate: todayISO(),
    agreedPrice: '',
    commissionAmount: '0',
    advanceReceived: '0',
    advanceMode: 'Cash' as 'Cash' | 'Bank' | 'UPI' | 'Card',
    terms: '',
  });

  const valuation = useMemo(() => (state ? getStockValuation(state) : null), [state]);

  const suppliers = useMemo(() => {
    if (!state) return [];
    return Object.values(state.parties).filter(
      (p) => p.category === 'Supplier' || p.category === 'Both'
    );
  }, [state]);

  const dealers = useMemo(() => {
    if (!state) return [];
    return Object.values(state.parties).filter(
      (p) => p.category === 'Dealer' || p.category === 'Both'
    );
  }, [state]);

  const ownerUsers = useMemo(() => {
    if (!state) return [];
    return Object.values(state.users).filter(
      (u) => u.status === 'active' && (u.role === 'owner' || u.isPlatformAdmin)
    );
  }, [state]);

  // Unified Stock Rows for Requirement #14
  const unifiedRows = useMemo(() => {
    if (!state) return [];
    const rows: Array<{
      id: string;
      itemType: 'vehicle' | 'spare_part';
      product: string;
      subDetail: string;
      category: StockCategory;
      available: number;
      withDealer: number;
      gstRate: number;
      purchaseCost: number;
      sellingPrice: number;
      status: string;
      purchaseDate: string;
      supplierId: string;
      supplierName: string;
    }> = [];

    for (const v of Object.values(state.vehicles || {})) {
      rows.push({
        id: v.id,
        itemType: 'vehicle',
        product: `${v.brand} ${v.model} ${v.variant} (${v.colour})`,
        subDetail: `CH: ${v.chassisNumber || '—'} · MTR: ${v.motorNumber || '—'} · CTL: ${v.controllerNumber || '—'}`,
        category: 'Electric Vehicles',
        available: v.status === 'Available' ? 1 : 0,
        withDealer: v.status === 'With Dealer' ? 1 : 0,
        gstRate: v.gstRate,
        purchaseCost: v.totalCost,
        sellingPrice: v.sellingPrice,
        status: v.status,
        purchaseDate: v.purchaseDate,
        supplierId: v.supplierId,
        supplierName: v.supplierName,
      });
    }

    for (const p of Object.values(state.spareParts || {})) {
      const cat: StockCategory = p.productCategory || 'Spare Parts';
      const itemLots = Object.values(state.stockLots || {}).filter((l) => l.itemId === p.id);
      const gstRates = [...new Set(itemLots.filter((l) => l.availableQty > 0).map((l) => l.gstRate))];
      const effectiveGst = gstRates.length === 1 ? gstRates[0] : p.gstRate;

      rows.push({
        id: p.id,
        itemType: 'spare_part',
        product: p.name,
        subDetail: `${p.sku}${p.brand ? ` · ${p.brand}` : ''}${gstRates.length > 1 ? ` · Multi-lot GST (${gstRates.join('%, ')}%)` : ''}`,
        category: cat,
        available: p.availableQty,
        withDealer: p.withDealerQty || 0,
        gstRate: effectiveGst,
        purchaseCost: p.purchasePrice,
        sellingPrice: p.sellingPrice,
        status: p.availableQty > 0 ? 'Available' : (p.withDealerQty || 0) > 0 ? 'With Dealer' : 'Out of Stock',
        purchaseDate: itemLots[itemLots.length - 1]?.purchaseDate || '',
        supplierId: p.supplierId || '',
        supplierName: p.supplierName || 'Direct',
      });
    }

    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (categoryFilter !== 'ALL' && r.category !== categoryFilter) return false;
      if (gstFilter !== 'ALL' && r.gstRate !== Number(gstFilter)) return false;
      if (statusFilter !== 'ALL' && r.status !== statusFilter) return false;
      if (supplierFilter !== 'ALL' && r.supplierId !== supplierFilter) return false;
      if (dateFrom && r.purchaseDate && r.purchaseDate < dateFrom) return false;
      if (dateTo && r.purchaseDate && r.purchaseDate > dateTo) return false;
      if (!q) return true;
      return [r.product, r.subDetail, r.category, r.supplierName].join(' ').toLowerCase().includes(q);
    });
  }, [state, search, categoryFilter, gstFilter, statusFilter, supplierFilter, dateFrom, dateTo]);

  const filteredVehicles = useMemo(() => {
    if (!state) return [];
    const q = search.trim().toLowerCase();
    return Object.values(state.vehicles || {})
      .filter((v) => (statusFilter === 'ALL' ? true : v.status === statusFilter))
      .filter((v) => (gstFilter === 'ALL' ? true : v.gstRate === Number(gstFilter)))
      .filter((v) => (supplierFilter === 'ALL' ? true : v.supplierId === supplierFilter))
      .filter((v) =>
        !q
          ? true
          : [
              v.brand,
              v.model,
              v.variant,
              v.colour,
              v.chassisNumber,
              v.motorNumber,
              v.controllerNumber,
              v.assignedDealerName,
            ]
              .join(' ')
              .toLowerCase()
              .includes(q)
      )
      .sort((a, b) => b.createdAt - a.createdAt);
  }, [state, search, statusFilter, gstFilter, supplierFilter]);

  const filteredLots = useMemo(() => {
    if (!state) return [];
    const q = search.trim().toLowerCase();
    return Object.values(state.stockLots || {})
      .filter((l) => (categoryFilter === 'ALL' ? true : l.productCategory === categoryFilter))
      .filter((l) => (gstFilter === 'ALL' ? true : l.gstRate === Number(gstFilter)))
      .filter((l) => (supplierFilter === 'ALL' ? true : l.supplierId === supplierFilter))
      .filter((l) => (dateFrom && l.purchaseDate ? l.purchaseDate >= dateFrom : true))
      .filter((l) => (dateTo && l.purchaseDate ? l.purchaseDate <= dateTo : true))
      .filter((l) =>
        !q
          ? true
          : [l.itemName, l.sku, l.brand, l.model || '', l.serialNumber || '', l.purchaseNumber || '']
              .join(' ')
              .toLowerCase()
              .includes(q)
      )
      .sort((a, b) => b.createdAt - a.createdAt);
  }, [state, search, categoryFilter, gstFilter, supplierFilter, dateFrom, dateTo]);

  const dealerAssignments = useMemo(() => {
    if (!state) return [];
    return Object.values(state.dealerAssignments || {}).sort((a, b) => b.createdAt - a.createdAt);
  }, [state]);

  const movements = useMemo(() => {
    if (!state) return [];
    const q = search.trim().toLowerCase();
    return Object.values(state.stockMovements || {})
      .filter((m) =>
        !q
          ? true
          : [m.itemName, m.skuOrChassis, m.referenceNumber, m.movementType, m.notes || '']
              .join(' ')
              .toLowerCase()
              .includes(q)
      )
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 80);
  }, [state, search]);

  const adjustments = useMemo(() => {
    if (!state) return [];
    return Object.values(state.stockAdjustments || {}).sort((a, b) => b.createdAt - a.createdAt);
  }, [state]);

  if (!state || !valuation) return null;

  const vehGstPreview = calculateGstLine({
    unitAmount: Number(vehForm.purchaseCost || 0),
    quantity: 1,
    gstRate: Number(vehForm.gstRate || 5),
    gstInclusive: vehForm.gstInclusive,
    isTaxable: true,
  });

  const itemGstPreview = calculateGstLine({
    unitAmount: Number(itemForm.purchasePrice || 0),
    quantity: Number(itemForm.availableQty || 1),
    gstRate: Number(itemForm.gstRate || 18),
    gstInclusive: itemForm.gstInclusive,
    isTaxable: true,
  });

  const openAddModalWithCategory = (cat: StockCategory) => {
    setAddCategory(cat);
    if (cat === 'Batteries') {
      setItemForm((f) => ({
        ...f,
        category: 'Batteries',
        hsnCode: '85076000',
        gstRate: '18',
        unit: 'Piece',
      }));
    } else if (cat === 'Chargers') {
      setItemForm((f) => ({
        ...f,
        category: 'Chargers',
        hsnCode: '85044090',
        gstRate: '18',
        unit: 'Piece',
      }));
    } else if (cat === 'Spare Parts') {
      setItemForm((f) => ({
        ...f,
        category: 'Spare Parts',
        hsnCode: '87141090',
        gstRate: '18',
        unit: 'Piece',
      }));
    } else if (cat === 'Others') {
      setItemForm((f) => ({
        ...f,
        category: 'Others',
        hsnCode: '87149990',
        gstRate: '18',
        unit: 'Piece',
      }));
    }
    setAddStockOpen(true);
  };

  const handleAddVehicle = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = (await erpClient.addVehicle({
        ...vehForm,
        purchaseCost: Number(vehForm.purchaseCost),
        additionalLandedCost: Number(vehForm.additionalLandedCost || 0),
        sellingPrice: Number(vehForm.sellingPrice || 0),
        gstRate: Number(vehForm.gstRate),
        warrantyMonths: Number(vehForm.warrantyMonths),
        paymentMode: vehForm.paymentMode,
        isOpeningStock: vehForm.paymentMode === 'Opening',
      })) as { state?: BusinessDatabaseState };
      if (res.state) setStateDirectly(res.state);
      notify('success', `EV Bike ${vehForm.brand} ${vehForm.model} added to stock.`);
      setAddStockOpen(false);
      setVehForm({
        brand: '',
        model: '',
        variant: '',
        colour: '',
        chassisNumber: '',
        motorNumber: '',
        controllerNumber: '',
        batterySerialNumber: '',
        chargerSerialNumber: '',
        purchaseCost: '',
        additionalLandedCost: '0',
        sellingPrice: '',
        hsnCode: '87116010',
        gstRate: '5',
        gstInclusive: false,
        supplierId: '',
        purchaseDate: todayISO(),
        warrantyMonths: '36',
        status: 'Available',
        paymentMode: 'Opening',
      });
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddNonVehicle = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const generatedSku =
        itemForm.sku.trim() ||
        `${addCategory.slice(0, 3).toUpperCase()}-${Date.now().toString().slice(-5)}`;
      const res = (await erpClient.addSparePart({
        productCategory: addCategory as Exclude<StockCategory, 'Electric Vehicles'>,
        name: itemForm.name,
        sku: generatedSku,
        brand: itemForm.brand || 'OEM',
        model: itemForm.model || undefined,
        serialNumber: itemForm.serialNumber || undefined,
        description: itemForm.description || undefined,
        category: itemForm.category || addCategory,
        unit: itemForm.unit,
        hsnCode: itemForm.hsnCode,
        gstRate: Number(itemForm.gstRate),
        gstInclusive: itemForm.gstInclusive,
        purchasePrice: Number(itemForm.purchasePrice),
        sellingPrice: Number(itemForm.sellingPrice || itemForm.purchasePrice),
        availableQty: Number(itemForm.availableQty),
        minStock: Number(itemForm.minStock),
        supplierId: itemForm.supplierId || undefined,
        isOpeningStock: true,
      })) as { state?: BusinessDatabaseState };

      if (res.state) setStateDirectly(res.state);
      notify('success', `${addCategory} "${itemForm.name}" added to inventory.`);
      setAddStockOpen(false);
      setItemForm({
        name: '',
        sku: '',
        brand: '',
        model: '',
        serialNumber: '',
        description: '',
        category: 'General',
        unit: 'Piece',
        hsnCode: '87141090',
        gstRate: '18',
        gstInclusive: false,
        purchasePrice: '',
        sellingPrice: '',
        availableQty: '1',
        minStock: '2',
        supplierId: '',
      });
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddBulkSpare = async (e: React.FormEvent) => {
    e.preventDefault();
    const totalVal = Number(bulkSpareForm.totalValue || 0);
    if (!Number.isFinite(totalVal) || totalVal <= 0) {
      notify('error', 'Enter a valid bulk spare parts value (₹).');
      return;
    }
    setSubmitting(true);
    try {
      const label = bulkSpareForm.label.trim() || 'Bulk Spare Parts';
      const generatedSku = `BULK-SPARES-${Date.now().toString().slice(-5)}`;
      const res = (await erpClient.addSparePart({
        productCategory: 'Spare Parts',
        name: label,
        sku: generatedSku,
        brand: 'Bulk',
        category: 'Bulk Spare Parts',
        unit: 'Piece',
        hsnCode: '87141090',
        gstRate: Number(bulkSpareForm.gstRate),
        gstInclusive: false,
        purchasePrice: 1,
        sellingPrice: 1,
        availableQty: totalVal,
        minStock: 0,
        isBulkValue: true,
        isOpeningStock: bulkSpareForm.paymentMode === 'Opening',
        paymentMode: bulkSpareForm.paymentMode,
      })) as { state?: BusinessDatabaseState };

      if (res.state) setStateDirectly(res.state);
      notify('success', `Added ${label} worth ${formatINR(totalVal)} to stock.`);
      setAddStockOpen(false);
      setBulkSpareForm({
        label: 'Bulk Spare Parts',
        totalValue: '',
        gstRate: '18',
        paymentMode: 'Opening',
      });
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleRemoveStockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!removeTarget) return;
    setSubmitting(true);
    try {
      const res = (await erpClient.removeStockWithAuthorization({
        operationId: generateId('op_rem'),
        itemType: removeTarget.itemType,
        itemId: removeTarget.itemId,
        lotId: removeTarget.lotId,
        quantity: removeTarget.itemType === 'vehicle' ? 1 : Number(removeForm.quantity),
        reason: removeForm.reason,
        description: removeForm.description,
        date: removeForm.date,
        ownerEmail: removeForm.ownerEmail,
        ownerPassword: removeForm.ownerPassword,
      })) as { state?: BusinessDatabaseState };

      if (res.state) setStateDirectly(res.state);
      notify('success', `Stock removed cleanly with Owner Authorization (${removeForm.reason}).`);
      setRemoveTarget(null);
      setRemoveForm({
        quantity: '1',
        reason: 'Defective',
        description: '',
        date: todayISO(),
        ownerEmail: ownerUsers[0]?.email || user?.email || 'admin@drona.in',
        ownerPassword: '',
      });
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleDispatchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = (await erpClient.dispatchDealerStock({
        operationId: generateId('op_dlr'),
        dealerId: dispatchForm.dealerId,
        itemType: dispatchForm.itemType,
        itemId: dispatchForm.itemId,
        lotId: dispatchForm.lotId || undefined,
        quantity: dispatchForm.itemType === 'vehicle' ? 1 : Number(dispatchForm.quantity),
        dispatchDate: dispatchForm.dispatchDate,
        agreedPrice: Number(dispatchForm.agreedPrice || 0),
        commissionAmount: Number(dispatchForm.commissionAmount || 0),
        advanceReceived: Number(dispatchForm.advanceReceived || 0),
        advanceMode: dispatchForm.advanceMode,
        terms: dispatchForm.terms,
      })) as { state?: BusinessDatabaseState };

      if (res.state) setStateDirectly(res.state);
      notify('success', 'Stock dispatched to Dealer and locked against dealer account.');
      setDispatchOpen(false);
      setDispatchForm({
        dealerId: '',
        itemType: 'vehicle',
        itemId: '',
        lotId: '',
        quantity: '1',
        dispatchDate: todayISO(),
        agreedPrice: '',
        commissionAmount: '0',
        advanceReceived: '0',
        advanceMode: 'Cash',
        terms: '',
      });
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleReturnDealerStock = async (assignmentId: string) => {
    setSubmitting(true);
    try {
      const res = (await erpClient.returnDealerStock(assignmentId, {
        reason: 'Unsold dealer return to showroom inventory',
      })) as { state?: BusinessDatabaseState };
      if (res.state) setStateDirectly(res.state);
      notify('success', 'Dealer stock returned to Available inventory with original cost preserved.');
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const statusBadge = (status: string) => {
    if (status === 'Available') return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    if (status === 'With Dealer') return 'bg-orange-50 text-orange-700 border-orange-200';
    if (status === 'Sold') return 'bg-slate-100 text-slate-600 border-slate-200';
    if (status === 'Reserved' || status === 'In Transit' || status === 'Partially Sold') {
      return 'bg-amber-50 text-amber-700 border-amber-200';
    }
    if (status === 'Removed') return 'bg-rose-50 text-rose-700 border-rose-200';
    return 'bg-blue-50 text-blue-700 border-blue-200';
  };

  const availableBikesForDispatch = Object.values(state.vehicles || {}).filter(
    (v) => v.status === 'Available'
  );
  const availablePartsForDispatch = Object.values(state.spareParts || {}).filter(
    (p) => p.status === 'active' && p.availableQty > 0
  );

  return (
    <div className="space-y-6">
      {/* Valuation KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="p-5">
          <p className="text-xs text-[#737373]">Available EV Bikes</p>
          <p className="mt-1.5 text-2xl font-semibold num-cell text-[#171717]">
            {valuation.availableBikesCount}
          </p>
          <p className="mt-1 text-xs text-[#737373] num-cell">
            Showroom Value: {formatINR(valuation.evInventoryValue)}
          </p>
        </Card>
        <Card className="p-5">
          <p className="text-xs text-[#737373]">Stock With Dealers</p>
          <p className="mt-1.5 text-2xl font-semibold num-cell text-[#F57C00]">
            {valuation.withDealerBikesCount} EVs · {valuation.sparePartsWithDealerUnits} units
          </p>
          <p className="mt-1 text-xs text-[#737373] num-cell">
            Held Cost Value: {formatINR(valuation.dealerInventoryValue)}
          </p>
        </Card>
        <Card className="p-5">
          <p className="text-xs text-[#737373]">Batteries, Chargers &amp; Spares</p>
          <p className="mt-1.5 text-2xl font-semibold num-cell text-[#171717]">
            {valuation.sparePartsUnits} units
          </p>
          <p className="mt-1 text-xs text-[#737373] num-cell">
            Value: {formatINR(valuation.sparePartsValue)}
          </p>
        </Card>
        <Card className="p-5">
          <p className="text-xs text-[#737373]">Total Inventory Valuation</p>
          <p className="mt-1.5 text-2xl font-semibold num-cell text-[#171717]">
            {formatINR(valuation.totalStockValue)}
          </p>
          <p className="mt-1 text-xs text-[#737373]">
            {valuation.lowStockParts.length > 0 ? (
              <span className="text-[#DC2626] font-medium">
                {valuation.lowStockParts.length} low-stock alerts
              </span>
            ) : (
              'All stock levels healthy'
            )}
          </p>
        </Card>
      </div>

      {/* Tabs & Primary Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedTabs
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'overview', label: 'Unified Stock List', count: unifiedRows.length },
            { id: 'bikes', label: 'EV Bikes', count: Object.keys(state.vehicles || {}).length },
            { id: 'lots', label: 'Purchase Lots (GST)', count: Object.keys(state.stockLots || {}).length },
            { id: 'dealer_stock', label: 'Dealer Stock', count: dealerAssignments.filter((d) => d.remainingQuantity > 0).length },
            { id: 'movements', label: 'Movements & Removals', count: movements.length + adjustments.length },
          ]}
        />

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={() => setDispatchOpen(true)}>
            <Truck className="h-4 w-4 text-[#F57C00]" />
            <span>Dispatch to Dealer</span>
          </Button>
          <Button onClick={() => openAddModalWithCategory('Electric Vehicles')}>
            <Plus className="h-4 w-4" />
            <span>Add Stock</span>
          </Button>
        </div>
      </div>

      {/* Search & Multi-Facet Filters Bar (Requirement #14) */}
      <Card className="p-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
          <div className="lg:col-span-2 relative">
            <Search className="h-4 w-4 text-[#737373] absolute left-3 top-1/2 -translate-y-1/2" />
            <Input
              aria-label="Search inventory"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9 h-9"
            />
          </div>
          <Select
            aria-label="Filter category"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value as 'ALL' | StockCategory)}
            className="h-9"
          >
            <option value="ALL">All Categories</option>
            {STOCK_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Filter GST rate"
            value={gstFilter}
            onChange={(e) => setGstFilter(e.target.value as 'ALL' | '5' | '18')}
            className="h-9"
          >
            <option value="ALL">All GST Rates</option>
            <option value="5">5% GST</option>
            <option value="18">18% GST</option>
          </Select>
          <Select
            aria-label="Filter stock status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="h-9"
          >
            <option value="ALL">All Statuses</option>
            <option value="Available">Available</option>
            <option value="With Dealer">With Dealer</option>
            <option value="Sold">Sold</option>
            <option value="Reserved">Reserved</option>
            <option value="Returned">Returned</option>
            <option value="Removed">Removed</option>
          </Select>
          <Select
            aria-label="Filter supplier"
            value={supplierFilter}
            onChange={(e) => setSupplierFilter(e.target.value)}
            className="h-9"
          >
            <option value="ALL">All Suppliers</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex flex-wrap items-center gap-3 mt-3 text-xs text-[#737373]">
          <span>Purchase Date:</span>
          <Input
            type="date"
            aria-label="Purchase date from"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            className="h-8 w-40"
          />
          <span>to</span>
          <Input
            type="date"
            aria-label="Purchase date to"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            className="h-8 w-40"
          />
          {(dateFrom || dateTo || categoryFilter !== 'ALL' || gstFilter !== 'ALL' || statusFilter !== 'ALL' || supplierFilter !== 'ALL' || search) && (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setCategoryFilter('ALL');
                setGstFilter('ALL');
                setStatusFilter('ALL');
                setSupplierFilter('ALL');
                setDateFrom('');
                setDateTo('');
              }}
              className="text-xs font-medium text-[#F57C00] hover:underline cursor-pointer"
            >
              Reset Filters
            </button>
          )}
        </div>
      </Card>

      {/* TAB 1: UNIFIED STOCK LIST */}
      {tab === 'overview' && (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-xs font-medium text-[#737373]">
                  <th className="py-3 px-5">Product</th>
                  <th className="py-3 px-4">Category</th>
                  <th className="py-3 px-4 text-right">Available</th>
                  <th className="py-3 px-4 text-right">With Dealer</th>
                  <th className="py-3 px-4 text-right">GST Rate</th>
                  <th className="py-3 px-4 text-right">Purchase Cost</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9] text-sm">
                {unifiedRows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-12 text-center text-xs text-[#737373]">
                      No stock items match your selected filters.
                    </td>
                  </tr>
                ) : (
                  unifiedRows.map((row) => (
                    <tr key={`${row.itemType}_${row.id}`} className="hover:bg-[#F8FAFC]">
                      <td className="py-3.5 px-5">
                        <p className="font-medium text-[#171717]">{row.product}</p>
                        <p className="text-[11px] font-mono text-[#737373]">{row.subDetail}</p>
                      </td>
                      <td className="py-3.5 px-4 text-xs font-medium text-[#525252]">
                        {row.category}
                      </td>
                      <td className="py-3.5 px-4 text-right num-cell font-semibold text-[#171717]">
                        {row.available}
                      </td>
                      <td className="py-3.5 px-4 text-right num-cell font-semibold text-[#F57C00]">
                        {row.withDealer}
                      </td>
                      <td className="py-3.5 px-4 text-right num-cell text-xs font-medium text-[#171717]">
                        {row.gstRate}%
                      </td>
                      <td className="py-3.5 px-4 text-right num-cell text-xs text-[#525252]">
                        {formatINR(row.purchaseCost)}
                      </td>
                      <td className="py-3.5 px-4">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold border ${statusBadge(
                            row.status
                          )}`}
                        >
                          {row.status}
                        </span>
                      </td>
                      <td className="py-3.5 px-5 text-right whitespace-nowrap">
                        {row.available > 0 && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setRemoveTarget({
                                itemType: row.itemType,
                                itemId: row.id,
                                name: row.product,
                                maxQty: row.available,
                              });
                              setRemoveForm((rf) => ({
                                ...rf,
                                quantity: '1',
                                ownerEmail: ownerUsers[0]?.email || user?.email || 'admin@drona.in',
                                ownerPassword: '',
                              }));
                            }}
                          >
                            <Trash2 className="h-3.5 w-3.5 text-[#DC2626]" />
                            <span>Remove Stock</span>
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* TAB 2: EV BIKES DETAILED */}
      {tab === 'bikes' && (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-xs font-medium text-[#737373]">
                  <th className="py-3 px-5">EV Model &amp; Variant</th>
                  <th className="py-3 px-4">Chassis / Motor / Controller</th>
                  <th className="py-3 px-4">Battery / Charger</th>
                  <th className="py-3 px-4">GST &amp; Cost</th>
                  <th className="py-3 px-4 text-right">Selling Price</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9] text-sm">
                {filteredVehicles.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-12 text-center text-xs text-[#737373]">
                      No EV bikes match your filter.
                    </td>
                  </tr>
                ) : (
                  filteredVehicles.map((v) => (
                    <tr key={v.id} className="hover:bg-[#F8FAFC]">
                      <td className="py-3.5 px-5">
                        <p className="font-medium text-[#171717]">
                          {v.brand} {v.model}
                        </p>
                        <p className="text-xs text-[#737373]">
                          {v.variant} · {v.colour} · {formatDateIN(v.purchaseDate)}
                        </p>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-xs text-[#525252]">
                        <p className="text-[#171717] font-medium">CH: {v.chassisNumber || '—'}</p>
                        <p className="text-[#737373]">
                          MTR: {v.motorNumber || '—'} · CTL: {v.controllerNumber || '—'}
                        </p>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-xs text-[#525252]">
                        <p>BAT: {v.batterySerialNumber || '—'}</p>
                        <p className="text-[#737373]">CHG: {v.chargerSerialNumber || '—'}</p>
                      </td>
                      <td className="py-3.5 px-4 text-xs num-cell">
                        <p className="font-medium text-[#171717]">{formatINR(v.totalCost)}</p>
                        <p className="text-[#737373]">GST {v.gstRate}%</p>
                      </td>
                      <td className="py-3.5 px-4 text-right num-cell font-medium text-[#171717]">
                        {formatINR(v.sellingPrice)}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold border ${statusBadge(
                            v.status
                          )}`}
                        >
                          {v.status}
                        </span>
                        {v.assignedDealerName && (
                          <span className="block text-[11px] text-[#C2410C] mt-0.5">
                            Dealer: {v.assignedDealerName}
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-5 text-right whitespace-nowrap">
                        {v.status === 'Available' && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setRemoveTarget({
                                itemType: 'vehicle',
                                itemId: v.id,
                                name: `${v.brand} ${v.model} (${v.chassisNumber || v.id})`,
                                maxQty: 1,
                              });
                              setRemoveForm((rf) => ({
                                ...rf,
                                quantity: '1',
                                ownerEmail: ownerUsers[0]?.email || user?.email || 'admin@drona.in',
                                ownerPassword: '',
                              }));
                            }}
                          >
                            <Trash2 className="h-3.5 w-3.5 text-[#DC2626]" />
                            <span>Remove</span>
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* TAB 3: PURCHASE LOTS (PER-LOT GST TRACKING) */}
      {tab === 'lots' && (
        <Card className="overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#E5E7EB] flex items-center justify-between">
            <div>
              <h3 className="font-display text-sm font-semibold text-[#171717]">
                Purchase Lots &amp; Batch-Level GST Rates
              </h3>
              <p className="text-xs text-[#737373]">
                Identical batteries or parts bought in separate purchases retain their exact 5% or 18% GST rate per batch.
              </p>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] font-medium text-[#737373]">
                  <th className="py-3 px-5">Product &amp; Lot Date</th>
                  <th className="py-3 px-4">Category</th>
                  <th className="py-3 px-4">Supplier / Purchase Ref</th>
                  <th className="py-3 px-4 text-right">Available</th>
                  <th className="py-3 px-4 text-right">With Dealer</th>
                  <th className="py-3 px-4 text-right">GST Rate</th>
                  <th className="py-3 px-4 text-right">Unit Cost</th>
                  <th className="py-3 px-5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9]">
                {filteredLots.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-12 text-center text-[#737373]">
                      No stock lots found.
                    </td>
                  </tr>
                ) : (
                  filteredLots.map((lot) => (
                    <tr key={lot.id} className="hover:bg-[#F8FAFC]">
                      <td className="py-3 px-5">
                        <p className="font-medium text-[#171717] text-sm">{lot.itemName}</p>
                        <p className="font-mono text-[11px] text-[#737373]">
                          {lot.sku}
                          {lot.serialNumber ? ` · SN: ${lot.serialNumber}` : ''} · {formatDateIN(lot.purchaseDate)}
                        </p>
                      </td>
                      <td className="py-3 px-4 font-medium text-[#525252]">{lot.productCategory}</td>
                      <td className="py-3 px-4 text-[#525252]">
                        <p>{lot.supplierName || 'Direct'}</p>
                        {lot.purchaseNumber && (
                          <p className="font-mono text-[11px] text-[#737373]">{lot.purchaseNumber}</p>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right num-cell font-semibold text-[#171717]">
                        {lot.availableQty}
                      </td>
                      <td className="py-3 px-4 text-right num-cell font-semibold text-[#F57C00]">
                        {lot.withDealerQty}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <span className="inline-flex px-2 py-0.5 rounded bg-orange-50 text-[#C2410C] font-semibold">
                          {lot.gstRate}% GST
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right num-cell text-[#171717]">
                        {formatINR(lot.purchasePrice)}
                      </td>
                      <td className="py-3 px-5 text-right">
                        {lot.availableQty > 0 && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setRemoveTarget({
                                itemType: 'spare_part',
                                itemId: lot.itemId,
                                lotId: lot.id,
                                name: `${lot.itemName} (Lot ${lot.gstRate}%)`,
                                maxQty: lot.availableQty,
                              });
                              setRemoveForm((rf) => ({
                                ...rf,
                                quantity: '1',
                                ownerEmail: ownerUsers[0]?.email || user?.email || 'admin@drona.in',
                                ownerPassword: '',
                              }));
                            }}
                          >
                            <Trash2 className="h-3.5 w-3.5 text-[#DC2626]" />
                            <span>Remove</span>
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* TAB 4: DEALER STOCK / SALES ON APPROVAL */}
      {tab === 'dealer_stock' && (
        <Card className="overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#E5E7EB] flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-sm font-semibold text-[#171717]">
                Stock Assigned to Dealers (Sales on Approval)
              </h3>
              <p className="text-xs text-[#737373]">
                Dealer stock stays part of business inventory until sold via the Dealer Invoice workflow or returned.
              </p>
            </div>
            <Button size="sm" onClick={() => setDispatchOpen(true)}>
              <Truck className="h-4 w-4" />
              <span>New Dealer Dispatch</span>
            </Button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] font-medium text-[#737373]">
                  <th className="py-3 px-5">Ref &amp; Date</th>
                  <th className="py-3 px-4">Dealer</th>
                  <th className="py-3 px-4">Stock Item</th>
                  <th className="py-3 px-4 text-right">Remaining / Dispatched</th>
                  <th className="py-3 px-4 text-right">Agreed Price</th>
                  <th className="py-3 px-4 text-right">Advance</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9]">
                {dealerAssignments.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-12 text-center text-[#737373]">
                      No stock dispatched to dealers yet.
                    </td>
                  </tr>
                ) : (
                  dealerAssignments.map((d) => (
                    <tr key={d.id} className="hover:bg-[#F8FAFC]">
                      <td className="py-3 px-5 font-mono">
                        <p className="font-semibold text-[#171717]">{d.assignmentNumber}</p>
                        <p className="text-[#737373]">{formatDateIN(d.dispatchDate)}</p>
                      </td>
                      <td className="py-3 px-4 font-medium text-[#171717]">{d.dealerName}</td>
                      <td className="py-3 px-4">
                        <p className="font-medium text-[#171717]">{d.itemName}</p>
                        <p className="font-mono text-[11px] text-[#737373]">{d.skuOrChassis}</p>
                      </td>
                      <td className="py-3 px-4 text-right num-cell font-semibold">
                        {d.remainingQuantity} / {d.quantity}
                      </td>
                      <td className="py-3 px-4 text-right num-cell">{formatINR(d.agreedPrice)}</td>
                      <td className="py-3 px-4 text-right num-cell text-[#16A34A]">
                        {formatINR(d.advanceReceived)}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded text-[11px] font-semibold border ${statusBadge(
                            d.status
                          )}`}
                        >
                          {d.status}
                        </span>
                      </td>
                      <td className="py-3 px-5 text-right">
                        {d.remainingQuantity > 0 && (
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={submitting}
                            onClick={() => handleReturnDealerStock(d.id)}
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            <span>Return Stock</span>
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* TAB 5: MOVEMENTS & OWNER-AUTHORIZED STOCK REMOVALS */}
      {tab === 'movements' && (
        <div className="space-y-6">
          {adjustments.length > 0 && (
            <Card className="overflow-hidden">
              <div className="px-5 py-3.5 border-b border-[#E5E7EB] flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 text-[#DC2626]" />
                <h3 className="font-display text-sm font-semibold text-[#171717]">
                  Owner-Authorized Stock Removal Audit History
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-[#737373]">
                      <th className="py-2.5 px-5">Date</th>
                      <th className="py-2.5 px-4">Item</th>
                      <th className="py-2.5 px-4">Reason</th>
                      <th className="py-2.5 px-4">Description</th>
                      <th className="py-2.5 px-4">Authorized By</th>
                      <th className="py-2.5 px-4 text-right">Qty</th>
                      <th className="py-2.5 px-5 text-right">Cost Value</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F1F5F9]">
                    {adjustments.map((adj) => (
                      <tr key={adj.id}>
                        <td className="py-2.5 px-5 num-cell">{formatDateIN(adj.date)}</td>
                        <td className="py-2.5 px-4 font-medium text-[#171717]">{adj.itemName}</td>
                        <td className="py-2.5 px-4 font-semibold text-[#DC2626]">{adj.reason}</td>
                        <td className="py-2.5 px-4 text-[#525252]">{adj.description}</td>
                        <td className="py-2.5 px-4 font-mono text-[#525252]">{adj.authorizedByEmail}</td>
                        <td className="py-2.5 px-4 text-right num-cell">-{adj.quantity}</td>
                        <td className="py-2.5 px-5 text-right num-cell">{formatINR(adj.totalValue)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          <Card className="overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#E5E7EB] flex items-center justify-between">
              <h3 className="font-display text-sm font-semibold text-[#171717]">
                Stock Movements Ledger ({movements.length})
              </h3>
              <span className="text-xs text-[#737373]">
                {adjustments.length} manual removal(s) · {movements.length} movement(s)
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-xs font-medium text-[#737373]">
                    <th className="py-3 px-5">Date</th>
                    <th className="py-3 px-4">Item &amp; SKU/Chassis</th>
                    <th className="py-3 px-4">Movement</th>
                    <th className="py-3 px-4">Reference &amp; Notes</th>
                    <th className="py-3 px-4 text-right">Qty Change</th>
                    <th className="py-3 px-5 text-right">Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1F5F9] text-sm">
                  {movements.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-12 text-center text-xs text-[#737373]">
                        No stock movements logged yet.
                      </td>
                    </tr>
                  ) : (
                    movements.map((m) => (
                      <tr key={m.id} className="hover:bg-[#F8FAFC]">
                        <td className="py-3 px-5 text-xs num-cell text-[#737373]">
                          {formatDateIN(m.date)}
                        </td>
                        <td className="py-3 px-4">
                          <p className="text-xs font-medium text-[#171717]">{m.itemName}</p>
                          <p className="text-[11px] font-mono text-[#737373]">{m.skuOrChassis}</p>
                        </td>
                        <td className="py-3 px-4 text-xs text-[#525252]">
                          {m.movementType.replace(/_/g, ' ')}
                        </td>
                        <td className="py-3 px-4 text-xs text-[#737373]">
                          <span className="font-mono text-[#171717]">{m.referenceNumber}</span>
                          {m.notes ? ` · ${m.notes}` : ''}
                        </td>
                        <td
                          className={`py-3 px-4 text-right num-cell text-xs font-semibold ${
                            m.quantityChange >= 0 ? 'text-[#16A34A]' : 'text-[#DC2626]'
                          }`}
                        >
                          {m.quantityChange > 0 ? `+${m.quantityChange}` : m.quantityChange}
                        </td>
                        <td className="py-3 px-5 text-right num-cell text-xs text-[#171717]">
                          {formatINR(m.totalValue)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {/* ADD STOCK MODAL WITH 5 CATEGORY SELECTOR (Requirement #3 & #4) */}
      <DialogModal
        open={addStockOpen}
        onClose={() => setAddStockOpen(false)}
        title="Add Stock to Inventory"
        description="Select a product category first, then complete the item and GST details."
        maxWidthClass="max-w-2xl"
      >
        <div className="space-y-5">
          {/* Category Selector */}
          <div>
            <Label>Select Stock Category</Label>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 mt-1.5">
              {STOCK_CATEGORIES.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => openAddModalWithCategory(cat)}
                  className={`px-3 py-2 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                    addCategory === cat
                      ? 'bg-[#FFF7ED] border-[#F57C00] text-[#C2410C]'
                      : 'bg-white border-[#E5E7EB] text-[#525252] hover:bg-[#F8FAFC]'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>

          {addCategory === 'Electric Vehicles' ? (
            <form onSubmit={handleAddVehicle} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <Label htmlFor="v-brand">Brand</Label>
                  <Input
                    id="v-brand"
                    required
                    value={vehForm.brand}
                    onChange={(e) => setVehForm({ ...vehForm, brand: e.target.value })}
                  />
                </div>
                <div>
                  <Label htmlFor="v-model">Model</Label>
                  <Input
                    id="v-model"
                    required
                    value={vehForm.model}
                    onChange={(e) => setVehForm({ ...vehForm, model: e.target.value })}
                  />
                </div>
                <div>
                  <Label htmlFor="v-variant">Variant</Label>
                  <Input
                    id="v-variant"
                    required
                    value={vehForm.variant}
                    onChange={(e) => setVehForm({ ...vehForm, variant: e.target.value })}
                  />
                </div>
                <div>
                  <Label htmlFor="v-colour">Colour</Label>
                  <Input
                    id="v-colour"
                    required
                    value={vehForm.colour}
                    onChange={(e) => setVehForm({ ...vehForm, colour: e.target.value })}
                  />
                </div>
                <div>
                  <Label htmlFor="v-chassis">Chassis Number (Unique)</Label>
                  <Input
                    id="v-chassis"
                    className="font-mono uppercase"
                    value={vehForm.chassisNumber}
                    onChange={(e) => setVehForm({ ...vehForm, chassisNumber: e.target.value })}
                  />
                </div>
                <div>
                  <Label htmlFor="v-motor">Motor Number</Label>
                  <Input
                    id="v-motor"
                    className="font-mono uppercase"
                    value={vehForm.motorNumber}
                    onChange={(e) => setVehForm({ ...vehForm, motorNumber: e.target.value })}
                  />
                </div>
                <div>
                  <Label htmlFor="v-controller">Controller Number</Label>
                  <Input
                    id="v-controller"
                    className="font-mono uppercase"
                    value={vehForm.controllerNumber}
                    onChange={(e) => setVehForm({ ...vehForm, controllerNumber: e.target.value })}
                  />
                </div>
                <div>
                  <Label htmlFor="v-battery">Battery Number (Optional)</Label>
                  <Input
                    id="v-battery"
                    className="font-mono uppercase"
                    value={vehForm.batterySerialNumber}
                    onChange={(e) => setVehForm({ ...vehForm, batterySerialNumber: e.target.value })}
                  />
                </div>
                <div>
                  <Label htmlFor="v-charger">Charger Number (Optional)</Label>
                  <Input
                    id="v-charger"
                    className="font-mono uppercase"
                    value={vehForm.chargerSerialNumber}
                    onChange={(e) => setVehForm({ ...vehForm, chargerSerialNumber: e.target.value })}
                  />
                </div>
                <div>
                  <Label htmlFor="v-pdate">Purchase Date</Label>
                  <Input
                    id="v-pdate"
                    type="date"
                    required
                    value={vehForm.purchaseDate}
                    onChange={(e) => setVehForm({ ...vehForm, purchaseDate: e.target.value })}
                  />
                </div>
                <div>
                  <Label htmlFor="v-supplier">Supplier</Label>
                  <Select
                    id="v-supplier"
                    value={vehForm.supplierId}
                    onChange={(e) => setVehForm({ ...vehForm, supplierId: e.target.value })}
                  >
                    <option value="">Opening / Direct Stock</option>
                    {suppliers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </Select>
                </div>
                <div>
                  <Label htmlFor="v-status">Stock Status</Label>
                  <Select
                    id="v-status"
                    value={vehForm.status}
                    onChange={(e) =>
                      setVehForm({
                        ...vehForm,
                        status: e.target.value as 'Available' | 'Reserved' | 'In Transit',
                      })
                    }
                  >
                    <option value="Available">Available</option>
                    <option value="Reserved">Reserved</option>
                    <option value="In Transit">In Transit</option>
                  </Select>
                </div>
                <div>
                  <Label htmlFor="v-cost">Purchase Price (₹)</Label>
                  <Input
                    id="v-cost"
                    type="number"
                    required
                    min="1"
                    step="0.01"
                    value={vehForm.purchaseCost}
                    onChange={(e) => setVehForm({ ...vehForm, purchaseCost: e.target.value })}
                  />
                </div>
                <div>
                  <Label htmlFor="v-landed">Additional Cost (₹)</Label>
                  <Input
                    id="v-landed"
                    type="number"
                    min="0"
                    step="0.01"
                    value={vehForm.additionalLandedCost}
                    onChange={(e) =>
                      setVehForm({ ...vehForm, additionalLandedCost: e.target.value })
                    }
                  />
                </div>
                <div>
                  <Label htmlFor="v-sell">Selling Price (₹, Optional)</Label>
                  <Input
                    id="v-sell"
                    type="number"
                    min="0"
                    step="0.01"
                    value={vehForm.sellingPrice}
                    onChange={(e) => setVehForm({ ...vehForm, sellingPrice: e.target.value })}
                  />
                </div>
                <div>
                  <Label htmlFor="v-gst">GST Percentage</Label>
                  <Select
                    id="v-gst"
                    value={vehForm.gstRate}
                    onChange={(e) => setVehForm({ ...vehForm, gstRate: e.target.value })}
                  >
                    <option value="5">5% GST</option>
                    <option value="18">18% GST</option>
                  </Select>
                </div>
                <div>
                  <Label htmlFor="v-paymode">Payment / Intake Mode</Label>
                  <Select
                    id="v-paymode"
                    value={vehForm.paymentMode}
                    onChange={(e) =>
                      setVehForm({
                        ...vehForm,
                        paymentMode: e.target.value as 'Cash' | 'Bank' | 'UPI' | 'Credit' | 'Opening',
                      })
                    }
                  >
                    <option value="Opening">Opening Stock (Existing Inventory)</option>
                    <option value="Cash">Cash (Decreases Cash in Hand)</option>
                    <option value="Bank">Bank Transfer (Decreases Bank Balance)</option>
                    <option value="UPI">UPI (Decreases Bank Balance)</option>
                    <option value="Credit">Credit (Pay Later / Supplier Due)</option>
                  </Select>
                </div>
              </div>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-[#171717] cursor-pointer">
                <input
                  type="checkbox"
                  checked={vehForm.gstInclusive}
                  onChange={(e) => setVehForm({ ...vehForm, gstInclusive: e.target.checked })}
                  className="accent-[#F57C00]"
                />
                <span>Amount is inclusive of GST</span>
              </label>

              {Number(vehForm.purchaseCost || 0) > 0 && (
                <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB] grid grid-cols-4 gap-2 text-xs">
                  <div>
                    <p className="text-[#737373]">Taxable</p>
                    <p className="font-semibold num-cell">{formatINR(vehGstPreview.taxableAmount)}</p>
                  </div>
                  <div>
                    <p className="text-[#737373]">GST %</p>
                    <p className="font-semibold num-cell">{vehGstPreview.gstRate}%</p>
                  </div>
                  <div>
                    <p className="text-[#737373]">GST Amount</p>
                    <p className="font-semibold num-cell">{formatINR(vehGstPreview.gstAmount)}</p>
                  </div>
                  <div>
                    <p className="text-[#737373]">Final Amount</p>
                    <p className="font-semibold num-cell text-[#F57C00]">
                      {formatINR(vehGstPreview.finalAmount)}
                    </p>
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E7EB]">
                <Button type="button" variant="secondary" onClick={() => setAddStockOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={submitting}>
                  {submitting ? 'Saving...' : 'Save EV Vehicle'}
                </Button>
              </div>
            </form>
          ) : (
            <div className="space-y-4">
              {addCategory === 'Spare Parts' && (
                <SegmentedTabs
                  value={spareEntryMode}
                  onChange={setSpareEntryMode}
                  tabs={[
                    { id: 'itemized', label: 'Itemized Spare Part' },
                    { id: 'bulk', label: 'Bulk Spare Parts (By ₹ Value)' },
                  ]}
                />
              )}

              {addCategory === 'Spare Parts' && spareEntryMode === 'bulk' ? (
                <form onSubmit={handleAddBulkSpare} className="space-y-4">
                  <p className="text-xs text-[#737373]">
                    Add a lump-sum spare parts pool (e.g. ₹15,000) without entering individual particulars. Billing subtracts the billed amount and shows remaining value.
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <Label htmlFor="bulk-label">Label / Pool Name</Label>
                      <Input
                        id="bulk-label"
                        required
                        value={bulkSpareForm.label}
                        onChange={(e) => setBulkSpareForm({ ...bulkSpareForm, label: e.target.value })}
                      />
                    </div>
                    <div>
                      <Label htmlFor="bulk-val">Total Stock Value (₹) *</Label>
                      <Input
                        id="bulk-val"
                        type="number"
                        required
                        min="1"
                        step="0.01"
                        value={bulkSpareForm.totalValue}
                        onChange={(e) =>
                          setBulkSpareForm({ ...bulkSpareForm, totalValue: e.target.value })
                        }
                      />
                    </div>
                    <div>
                      <Label htmlFor="bulk-gst">GST Rate (%)</Label>
                      <Select
                        id="bulk-gst"
                        value={bulkSpareForm.gstRate}
                        onChange={(e) =>
                          setBulkSpareForm({ ...bulkSpareForm, gstRate: e.target.value as '5' | '18' })
                        }
                      >
                        <option value="18">18%</option>
                        <option value="5">5%</option>
                      </Select>
                    </div>
                    <div>
                      <Label htmlFor="bulk-pay">Payment / Entry Mode</Label>
                      <Select
                        id="bulk-pay"
                        value={bulkSpareForm.paymentMode}
                        onChange={(e) =>
                          setBulkSpareForm({
                            ...bulkSpareForm,
                            paymentMode: e.target.value as 'Opening' | 'Cash' | 'Bank' | 'Credit',
                          })
                        }
                      >
                        <option value="Opening">Opening Stock</option>
                        <option value="Cash">Cash</option>
                        <option value="Bank">Bank / UPI</option>
                        <option value="Credit">Credit</option>
                      </Select>
                    </div>
                  </div>
                  <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E7EB]">
                    <Button type="button" variant="secondary" onClick={() => setAddStockOpen(false)}>
                      Cancel
                    </Button>
                    <Button type="submit" disabled={submitting}>
                      {submitting ? 'Saving...' : 'Add Bulk Spare Parts'}
                    </Button>
                  </div>
                </form>
              ) : (
                <form onSubmit={handleAddNonVehicle} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <Label htmlFor="it-name">
                    {addCategory === 'Batteries'
                      ? 'Battery Name'
                      : addCategory === 'Chargers'
                      ? 'Charger Name'
                      : 'Product Name'}
                  </Label>
                  <Input
                    id="it-name"
                    required
                    value={itemForm.name}
                    onChange={(e) => setItemForm({ ...itemForm, name: e.target.value })}
                  />
                </div>

                {(addCategory === 'Batteries' || addCategory === 'Spare Parts') && (
                  <div>
                    <Label htmlFor="it-brand">Brand</Label>
                    <Input
                      id="it-brand"
                      required={addCategory === 'Batteries'}
                      value={itemForm.brand}
                      onChange={(e) => setItemForm({ ...itemForm, brand: e.target.value })}
                    />
                  </div>
                )}

                {(addCategory === 'Batteries' || addCategory === 'Chargers') && (
                  <div>
                    <Label htmlFor="it-model">Model</Label>
                    <Input
                      id="it-model"
                      value={itemForm.model}
                      onChange={(e) => setItemForm({ ...itemForm, model: e.target.value })}
                    />
                  </div>
                )}

                {(addCategory === 'Batteries' || addCategory === 'Chargers') && (
                  <div>
                    <Label htmlFor="it-serial">Serial Number (Optional)</Label>
                    <Input
                      id="it-serial"
                      className="font-mono uppercase"
                      value={itemForm.serialNumber}
                      onChange={(e) => setItemForm({ ...itemForm, serialNumber: e.target.value })}
                    />
                  </div>
                )}

                {(addCategory === 'Spare Parts' || addCategory === 'Others') && (
                  <div>
                    <Label htmlFor="it-sku">SKU (Unique)</Label>
                    <Input
                      id="it-sku"
                      required={addCategory === 'Spare Parts'}
                      className="font-mono uppercase"
                      value={itemForm.sku}
                      onChange={(e) => setItemForm({ ...itemForm, sku: e.target.value })}
                    />
                  </div>
                )}

                {addCategory === 'Spare Parts' && (
                  <div>
                    <Label htmlFor="it-subcat">Category</Label>
                    <Input
                      id="it-subcat"
                      required
                      value={itemForm.category}
                      onChange={(e) => setItemForm({ ...itemForm, category: e.target.value })}
                    />
                  </div>
                )}

                {addCategory === 'Others' && (
                  <div className="sm:col-span-2">
                    <Label htmlFor="it-desc">Description</Label>
                    <Input
                      id="it-desc"
                      value={itemForm.description}
                      onChange={(e) => setItemForm({ ...itemForm, description: e.target.value })}
                    />
                  </div>
                )}

                <div>
                  <Label htmlFor="it-qty">Quantity</Label>
                  <Input
                    id="it-qty"
                    type="number"
                    required
                    min="0"
                    value={itemForm.availableQty}
                    onChange={(e) => setItemForm({ ...itemForm, availableQty: e.target.value })}
                  />
                </div>

                {(addCategory === 'Spare Parts' || addCategory === 'Others') && (
                  <div>
                    <Label htmlFor="it-unit">Unit</Label>
                    <Select
                      id="it-unit"
                      value={itemForm.unit}
                      onChange={(e) =>
                        setItemForm({ ...itemForm, unit: e.target.value as SparePartUnit })
                      }
                    >
                      <option value="Piece">Piece</option>
                      <option value="Set">Set</option>
                      <option value="Box">Box</option>
                      <option value="Pair">Pair</option>
                      <option value="Litre">Litre</option>
                      <option value="Meter">Meter</option>
                    </Select>
                  </div>
                )}

                <div>
                  <Label htmlFor="it-cost">Purchase Price (₹ per unit)</Label>
                  <Input
                    id="it-cost"
                    type="number"
                    required
                    min="0"
                    step="0.01"
                    value={itemForm.purchasePrice}
                    onChange={(e) => setItemForm({ ...itemForm, purchasePrice: e.target.value })}
                  />
                </div>

                <div>
                  <Label htmlFor="it-gst">GST Percentage</Label>
                  <Select
                    id="it-gst"
                    value={itemForm.gstRate}
                    onChange={(e) => setItemForm({ ...itemForm, gstRate: e.target.value })}
                  >
                    <option value="5">5% GST</option>
                    <option value="18">18% GST</option>
                  </Select>
                </div>

                <div>
                  <Label htmlFor="it-sell">Selling Price (₹, Optional)</Label>
                  <Input
                    id="it-sell"
                    type="number"
                    min="0"
                    step="0.01"
                    value={itemForm.sellingPrice}
                    onChange={(e) => setItemForm({ ...itemForm, sellingPrice: e.target.value })}
                  />
                </div>

                {addCategory !== 'Others' && (
                  <div>
                    <Label htmlFor="it-sup">Supplier</Label>
                    <Select
                      id="it-sup"
                      value={itemForm.supplierId}
                      onChange={(e) => setItemForm({ ...itemForm, supplierId: e.target.value })}
                    >
                      <option value="">Opening / Direct Stock</option>
                      {suppliers.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </Select>
                  </div>
                )}
              </div>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-[#171717] cursor-pointer">
                <input
                  type="checkbox"
                  checked={itemForm.gstInclusive}
                  onChange={(e) => setItemForm({ ...itemForm, gstInclusive: e.target.checked })}
                  className="accent-[#F57C00]"
                />
                <span>Amount is inclusive of GST</span>
              </label>

              {Number(itemForm.purchasePrice || 0) > 0 && (
                <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB] grid grid-cols-4 gap-2 text-xs">
                  <div>
                    <p className="text-[#737373]">Taxable Total</p>
                    <p className="font-semibold num-cell">{formatINR(itemGstPreview.taxableAmount)}</p>
                  </div>
                  <div>
                    <p className="text-[#737373]">GST %</p>
                    <p className="font-semibold num-cell">{itemGstPreview.gstRate}%</p>
                  </div>
                  <div>
                    <p className="text-[#737373]">GST Amount</p>
                    <p className="font-semibold num-cell">{formatINR(itemGstPreview.gstAmount)}</p>
                  </div>
                  <div>
                    <p className="text-[#737373]">Final Amount</p>
                    <p className="font-semibold num-cell text-[#F57C00]">
                      {formatINR(itemGstPreview.finalAmount)}
                    </p>
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E7EB]">
                <Button type="button" variant="secondary" onClick={() => setAddStockOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={submitting}>
                  {submitting ? 'Saving...' : `Save ${addCategory}`}
                </Button>
              </div>
                </form>
              )}
            </div>
          )}
        </div>
      </DialogModal>

      {/* OWNER-AUTHORIZED STOCK REMOVAL MODAL (Requirement #7) */}
      <DialogModal
        open={Boolean(removeTarget)}
        onClose={() => setRemoveTarget(null)}
        title="Remove Stock (Owner Authorization Required)"
        description="Stock records and historical purchases are never permanently deleted. This creates an audited stock adjustment."
        maxWidthClass="max-w-lg"
      >
        {removeTarget && (
          <form onSubmit={handleRemoveStockSubmit} className="space-y-4">
            <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB] text-xs">
              <p className="font-semibold text-[#171717]">{removeTarget.name}</p>
              <p className="text-[#737373] mt-0.5">Available quantity: {removeTarget.maxQty}</p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <Label htmlFor="rem-qty">Quantity</Label>
                <Input
                  id="rem-qty"
                  type="number"
                  min="1"
                  max={removeTarget.maxQty}
                  disabled={removeTarget.itemType === 'vehicle'}
                  required
                  value={removeForm.quantity}
                  onChange={(e) => setRemoveForm({ ...removeForm, quantity: e.target.value })}
                />
              </div>
              <div>
                <Label htmlFor="rem-reason">Reason</Label>
                <Select
                  id="rem-reason"
                  value={removeForm.reason}
                  onChange={(e) =>
                    setRemoveForm({ ...removeForm, reason: e.target.value as StockRemovalReason })
                  }
                >
                  {STOCK_REMOVAL_REASONS.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <Label htmlFor="rem-date">Date</Label>
                <Input
                  id="rem-date"
                  type="date"
                  required
                  value={removeForm.date}
                  onChange={(e) => setRemoveForm({ ...removeForm, date: e.target.value })}
                />
              </div>
            </div>

            <div>
              <Label htmlFor="rem-desc">Description (Mandatory)</Label>
              <Input
                id="rem-desc"
                required
                value={removeForm.description}
                onChange={(e) => setRemoveForm({ ...removeForm, description: e.target.value })}
              />
            </div>

            <div className="p-4 rounded-lg bg-amber-50/70 border border-amber-200 space-y-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-amber-900">
                <AlertTriangle className="h-4 w-4 text-[#D97706]" />
                <span>Owner Authorization Required</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <Label htmlFor="rem-oemail">Owner Email</Label>
                  <Input
                    id="rem-oemail"
                    type="email"
                    required
                    value={removeForm.ownerEmail}
                    onChange={(e) => setRemoveForm({ ...removeForm, ownerEmail: e.target.value })}
                  />
                </div>
                <div>
                  <Label htmlFor="rem-opass">Owner Password / Security PIN</Label>
                  <Input
                    id="rem-opass"
                    type="password"
                    required
                    value={removeForm.ownerPassword}
                    onChange={(e) =>
                      setRemoveForm({ ...removeForm, ownerPassword: e.target.value })
                    }
                  />
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E7EB]">
              <Button type="button" variant="secondary" onClick={() => setRemoveTarget(null)}>
                Cancel
              </Button>
              <Button type="submit" variant="destructive" disabled={submitting}>
                {submitting ? 'Authorizing...' : 'Authorize & Remove Stock'}
              </Button>
            </div>
          </form>
        )}
      </DialogModal>

      {/* DEALER DISPATCH MODAL (Requirement #13) */}
      <DialogModal
        open={dispatchOpen}
        onClose={() => setDispatchOpen(false)}
        title="Dispatch Stock to Dealer (Sales on Approval)"
        description="Locks stock against the dealer's account while preserving original purchase cost. Does not record a completed sale until invoiced."
        maxWidthClass="max-w-xl"
      >
        <form onSubmit={handleDispatchSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <Label htmlFor="dlr-id">Select Dealer</Label>
              <Select
                id="dlr-id"
                required
                value={dispatchForm.dealerId}
                onChange={(e) => setDispatchForm({ ...dispatchForm, dealerId: e.target.value })}
              >
                <option value="">Choose Dealer...</option>
                {dealers.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.mobile})
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="dlr-date">Transfer Date</Label>
              <Input
                id="dlr-date"
                type="date"
                required
                value={dispatchForm.dispatchDate}
                onChange={(e) => setDispatchForm({ ...dispatchForm, dispatchDate: e.target.value })}
              />
            </div>

            <div>
              <Label htmlFor="dlr-type">Stock Type</Label>
              <Select
                id="dlr-type"
                value={dispatchForm.itemType}
                onChange={(e) =>
                  setDispatchForm({
                    ...dispatchForm,
                    itemType: e.target.value as 'vehicle' | 'spare_part',
                    itemId: '',
                    lotId: '',
                    quantity: '1',
                  })
                }
              >
                <option value="vehicle">Electric Vehicle</option>
                <option value="spare_part">Battery / Charger / Spare Part</option>
              </Select>
            </div>

            <div>
              <Label htmlFor="dlr-item">Select Available Stock</Label>
              <Select
                id="dlr-item"
                required
                value={dispatchForm.itemId}
                onChange={(e) => {
                  const id = e.target.value;
                  if (dispatchForm.itemType === 'vehicle') {
                    const v = state.vehicles[id];
                    setDispatchForm({
                      ...dispatchForm,
                      itemId: id,
                      agreedPrice: v ? String(v.sellingPrice) : '',
                    });
                  } else {
                    const p = state.spareParts[id];
                    setDispatchForm({
                      ...dispatchForm,
                      itemId: id,
                      agreedPrice: p ? String(p.sellingPrice) : '',
                    });
                  }
                }}
              >
                <option value="">Select item...</option>
                {dispatchForm.itemType === 'vehicle'
                  ? availableBikesForDispatch.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.brand} {v.model} ({v.chassisNumber || v.colour})
                      </option>
                    ))
                  : availablePartsForDispatch.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.sku} · Avail: {p.availableQty})
                      </option>
                    ))}
              </Select>
            </div>

            {dispatchForm.itemType === 'spare_part' && (
              <div>
                <Label htmlFor="dlr-qty">Quantity</Label>
                <Input
                  id="dlr-qty"
                  type="number"
                  min="1"
                  required
                  value={dispatchForm.quantity}
                  onChange={(e) => setDispatchForm({ ...dispatchForm, quantity: e.target.value })}
                />
              </div>
            )}

            <div>
              <Label htmlFor="dlr-agreed">Agreed Price (₹)</Label>
              <Input
                id="dlr-agreed"
                type="number"
                required
                min="0"
                value={dispatchForm.agreedPrice}
                onChange={(e) => setDispatchForm({ ...dispatchForm, agreedPrice: e.target.value })}
              />
            </div>

            <div>
              <Label htmlFor="dlr-comm">Expected Commission / Margin (₹)</Label>
              <Input
                id="dlr-comm"
                type="number"
                min="0"
                value={dispatchForm.commissionAmount}
                onChange={(e) =>
                  setDispatchForm({ ...dispatchForm, commissionAmount: e.target.value })
                }
              />
            </div>

            <div>
              <Label htmlFor="dlr-adv">Advance Received (₹)</Label>
              <Input
                id="dlr-adv"
                type="number"
                min="0"
                value={dispatchForm.advanceReceived}
                onChange={(e) =>
                  setDispatchForm({ ...dispatchForm, advanceReceived: e.target.value })
                }
              />
            </div>

            {Number(dispatchForm.advanceReceived || 0) > 0 && (
              <div>
                <Label htmlFor="dlr-advmode">Advance Payment Mode</Label>
                <Select
                  id="dlr-advmode"
                  value={dispatchForm.advanceMode}
                  onChange={(e) =>
                    setDispatchForm({
                      ...dispatchForm,
                      advanceMode: e.target.value as 'Cash' | 'Bank' | 'UPI' | 'Card',
                    })
                  }
                >
                  <option value="Cash">Cash</option>
                  <option value="Bank">Bank</option>
                  <option value="UPI">UPI</option>
                  <option value="Card">Card</option>
                </Select>
              </div>
            )}

            <div className="sm:col-span-2">
              <Label htmlFor="dlr-terms">Terms / Agreement Notes</Label>
              <Input
                id="dlr-terms"
                value={dispatchForm.terms}
                onChange={(e) => setDispatchForm({ ...dispatchForm, terms: e.target.value })}
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E7EB]">
            <Button type="button" variant="secondary" onClick={() => setDispatchOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? 'Dispatching...' : 'Confirm Dispatch to Dealer'}
            </Button>
          </div>
        </form>
      </DialogModal>
    </div>
  );
}
