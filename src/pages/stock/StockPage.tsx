import React, { useMemo, useState } from 'react';
import { Plus, Search, AlertTriangle, Wrench } from 'lucide-react';
import { useErp } from '../../contexts/ErpContext';
import { erpClient } from '../../services/database/client';
import { getStockValuation } from '../../services/inventory/engine';
import {
  Button,
  Card,
  DialogModal,
  Input,
  Label,
  SegmentedTabs,
  Select,
} from '../../components/ui/primitives';
import { formatDateIN, formatINR, todayISO } from '../../utils/format';
import type { BusinessDatabaseState, SparePartUnit } from '../../types';

export function StockPage() {
  const { state, setStateDirectly, notify } = useErp();
  const [tab, setTab] = useState<'bikes' | 'parts' | 'movements'>('bikes');
  const [search, setSearch] = useState('');
  const [bikeStatusFilter, setBikeStatusFilter] = useState<string>('ALL');

  const [addBikeOpen, setAddBikeOpen] = useState(false);
  const [addPartOpen, setAddPartOpen] = useState(false);
  const [damagePartId, setDamagePartId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Add Bike form state
  const [bikeForm, setBikeForm] = useState({
    brand: '',
    model: '',
    variant: '',
    colour: '',
    chassisNumber: '',
    motorNumber: '',
    batterySerialNumber: '',
    purchaseCost: '',
    additionalLandedCost: '0',
    sellingPrice: '',
    hsnCode: '87116010',
    gstRate: '5',
    supplierId: '',
    purchaseDate: todayISO(),
    warrantyMonths: '36',
    paymentMode: 'Cash' as 'Cash' | 'Bank' | 'UPI' | 'Credit' | 'Opening',
  });

  // Add Spare Part form state
  const [partForm, setPartForm] = useState({
    name: '',
    sku: '',
    barcode: '',
    category: 'Accessories',
    brand: '',
    hsnCode: '87141090',
    gstRate: '18',
    unit: 'Piece' as SparePartUnit,
    purchasePrice: '',
    sellingPrice: '',
    availableQty: '0',
    minStock: '5',
    supplierId: '',
  });

  // Damage adjustment state
  const [damageQty, setDamageQty] = useState('1');
  const [damageReason, setDamageReason] = useState('');

  const valuation = useMemo(() => (state ? getStockValuation(state) : null), [state]);

  const suppliers = useMemo(() => {
    if (!state) return [];
    return Object.values(state.parties).filter(
      (p) => p.category === 'Supplier' || p.category === 'Both'
    );
  }, [state]);

  const filteredVehicles = useMemo(() => {
    if (!state) return [];
    const q = search.trim().toLowerCase();
    return Object.values(state.vehicles)
      .filter((v) => (bikeStatusFilter === 'ALL' ? true : v.status === bikeStatusFilter))
      .filter((v) =>
        !q
          ? true
          : [v.brand, v.model, v.variant, v.colour, v.chassisNumber, v.motorNumber]
              .join(' ')
              .toLowerCase()
              .includes(q)
      )
      .sort((a, b) => b.createdAt - a.createdAt);
  }, [state, search, bikeStatusFilter]);

  const filteredParts = useMemo(() => {
    if (!state) return [];
    const q = search.trim().toLowerCase();
    return Object.values(state.spareParts)
      .filter((p) =>
        !q
          ? true
          : [p.name, p.sku, p.barcode || '', p.category, p.brand].join(' ').toLowerCase().includes(q)
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [state, search]);

  const movements = useMemo(() => {
    if (!state) return [];
    const q = search.trim().toLowerCase();
    return Object.values(state.stockMovements)
      .filter((m) =>
        !q
          ? true
          : [m.itemName, m.skuOrChassis, m.referenceNumber, m.movementType]
              .join(' ')
              .toLowerCase()
              .includes(q)
      )
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 60);
  }, [state, search]);

  if (!state || !valuation) return null;

  const handleAddBike = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = (await erpClient.addVehicle({
        ...bikeForm,
        purchaseCost: Number(bikeForm.purchaseCost),
        additionalLandedCost: Number(bikeForm.additionalLandedCost || 0),
        sellingPrice: Number(bikeForm.sellingPrice),
        gstRate: Number(bikeForm.gstRate),
        warrantyMonths: Number(bikeForm.warrantyMonths),
        paymentMode: bikeForm.paymentMode,
        isOpeningStock: bikeForm.paymentMode === 'Opening',
      })) as { state?: BusinessDatabaseState };
      if (res.state) setStateDirectly(res.state);
      notify('success', `EV Bike ${bikeForm.brand} ${bikeForm.model} added to stock.`);
      setAddBikeOpen(false);
      setBikeForm({
        brand: '',
        model: '',
        variant: '',
        colour: '',
        chassisNumber: '',
        motorNumber: '',
        batterySerialNumber: '',
        purchaseCost: '',
        additionalLandedCost: '0',
        sellingPrice: '',
        hsnCode: '87116010',
        gstRate: '5',
        supplierId: '',
        purchaseDate: todayISO(),
        warrantyMonths: '36',
        paymentMode: 'Cash',
      });
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddPart = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = (await erpClient.addSparePart({
        ...partForm,
        gstRate: Number(partForm.gstRate),
        purchasePrice: Number(partForm.purchasePrice),
        sellingPrice: Number(partForm.sellingPrice),
        availableQty: Number(partForm.availableQty),
        minStock: Number(partForm.minStock),
        isOpeningStock: true,
      })) as { state?: BusinessDatabaseState };
      if (res.state) setStateDirectly(res.state);
      notify('success', `Spare part "${partForm.name}" created.`);
      setAddPartOpen(false);
      setPartForm({
        name: '',
        sku: '',
        barcode: '',
        category: 'Accessories',
        brand: '',
        hsnCode: '87141090',
        gstRate: '18',
        unit: 'Piece',
        purchasePrice: '',
        sellingPrice: '',
        availableQty: '0',
        minStock: '5',
        supplierId: '',
      });
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleDamageSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!damagePartId) return;
    setSubmitting(true);
    try {
      const res = (await erpClient.adjustDamage({
        sparePartId: damagePartId,
        damagedQty: Number(damageQty),
        reason: damageReason,
      })) as { state?: BusinessDatabaseState };
      if (res.state) setStateDirectly(res.state);
      notify('success', 'Damage adjustment posted to stock & accounting.');
      setDamagePartId(null);
      setDamageQty('1');
      setDamageReason('');
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const statusTextColor = (status: string) => {
    if (status === 'Available') return 'text-[#16A34A]';
    if (status === 'Sold') return 'text-[#737373]';
    if (status === 'Reserved' || status === 'In Transit') return 'text-[#D97706]';
    return 'text-[#DC2626]';
  };

  return (
    <div className="space-y-6">
      {/* Valuation Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="p-5">
          <p className="text-xs text-[#737373]">Available EV Bikes</p>
          <p className="mt-1.5 text-2xl font-semibold num-cell text-[#171717]">
            {valuation.availableBikesCount}
          </p>
          <p className="mt-1 text-xs text-[#737373] num-cell">
            Value: {formatINR(valuation.evInventoryValue)}
          </p>
        </Card>
        <Card className="p-5">
          <p className="text-xs text-[#737373]">Spare Parts Stock</p>
          <p className="mt-1.5 text-2xl font-semibold num-cell text-[#171717]">
            {valuation.sparePartsUnits} units
          </p>
          <p className="mt-1 text-xs text-[#737373] num-cell">
            Weighted Value: {formatINR(valuation.sparePartsValue)}
          </p>
        </Card>
        <Card className="p-5">
          <p className="text-xs text-[#737373]">Total Inventory Valuation</p>
          <p className="mt-1.5 text-2xl font-semibold num-cell text-[#171717]">
            {formatINR(valuation.totalStockValue)}
          </p>
          <p className="mt-1 text-xs text-[#737373]">Individual EV + Weighted-Avg Parts</p>
        </Card>
        <Card className="p-5">
          <p className="text-xs text-[#737373]">Low-Stock Alerts</p>
          <p
            className={`mt-1.5 text-2xl font-semibold num-cell ${
              valuation.lowStockParts.length > 0 ? 'text-[#DC2626]' : 'text-[#16A34A]'
            }`}
          >
            {valuation.lowStockParts.length}
          </p>
          <p className="mt-1 text-xs text-[#737373]">Parts at or below reorder level</p>
        </Card>
      </div>

      {/* Controls Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedTabs
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'bikes', label: 'EV Bikes', count: Object.keys(state.vehicles).length },
            { id: 'parts', label: 'Spare Parts', count: Object.keys(state.spareParts).length },
            { id: 'movements', label: 'Stock Movements', count: Object.keys(state.stockMovements).length },
          ]}
        />

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative w-64">
            <Search className="h-4 w-4 text-[#737373] absolute left-3 top-1/2 -translate-y-1/2" />
            <Input
              aria-label="Search inventory"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9"
            />
          </div>

          {tab === 'bikes' && (
            <Select
              aria-label="Filter bike status"
              value={bikeStatusFilter}
              onChange={(e) => setBikeStatusFilter(e.target.value)}
              className="w-36"
            >
              <option value="ALL">All Statuses</option>
              <option value="Available">Available</option>
              <option value="Sold">Sold</option>
              <option value="Reserved">Reserved</option>
              <option value="Returned">Returned</option>
            </Select>
          )}

          {tab === 'bikes' ? (
            <Button onClick={() => setAddBikeOpen(true)}>
              <Plus className="h-4 w-4" />
              <span>Add EV Bike</span>
            </Button>
          ) : (
            <Button onClick={() => setAddPartOpen(true)}>
              <Plus className="h-4 w-4" />
              <span>Add Spare Part</span>
            </Button>
          )}
        </div>
      </div>

      {/* Tab Content */}
      {tab === 'bikes' && (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-xs font-medium text-[#737373]">
                  <th className="py-3 px-5">EV Model &amp; Variant</th>
                  <th className="py-3 px-4">Chassis / Motor / Battery</th>
                  <th className="py-3 px-4">Purchase Date</th>
                  <th className="py-3 px-4 text-right">Landed Cost</th>
                  <th className="py-3 px-4 text-right">Selling Price</th>
                  <th className="py-3 px-5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9] text-sm">
                {filteredVehicles.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-12 text-center text-xs text-[#737373]">
                      No EV bikes match your filter. Add a bike or record a purchase.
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
                          {v.variant} · {v.colour} · {v.warrantyMonths}m warranty
                        </p>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-xs text-[#525252]">
                        <p className="text-[#171717] font-medium">{v.chassisNumber || '—'}</p>
                        <p className="text-[#737373]">
                          M: {v.motorNumber || '—'} · B: {v.batterySerialNumber || '—'}
                        </p>
                      </td>
                      <td className="py-3.5 px-4 text-xs text-[#525252] num-cell">
                        {formatDateIN(v.purchaseDate)}
                        <span className="block text-[11px] text-[#737373] font-sans">
                          {v.supplierName}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-right num-cell text-xs text-[#525252]">
                        {formatINR(v.totalCost)}
                      </td>
                      <td className="py-3.5 px-4 text-right num-cell font-medium text-[#171717]">
                        {formatINR(v.sellingPrice)}
                      </td>
                      <td className="py-3.5 px-5 whitespace-nowrap">
                        <span className={`text-xs font-semibold ${statusTextColor(v.status)}`}>
                          {v.status}
                        </span>
                        {v.soldDate && (
                          <span className="block text-[11px] text-[#737373] num-cell">
                            Sold {formatDateIN(v.soldDate)}
                          </span>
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

      {tab === 'parts' && (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-xs font-medium text-[#737373]">
                  <th className="py-3 px-5">Part Name &amp; Brand</th>
                  <th className="py-3 px-4">SKU / HSN / GST</th>
                  <th className="py-3 px-4 text-right">Avg Cost</th>
                  <th className="py-3 px-4 text-right">Selling Price</th>
                  <th className="py-3 px-4 text-right">Available Qty</th>
                  <th className="py-3 px-5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9] text-sm">
                {filteredParts.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-12 text-center text-xs text-[#737373]">
                      No spare parts found.
                    </td>
                  </tr>
                ) : (
                  filteredParts.map((p) => {
                    const low = p.availableQty <= p.minStock;
                    return (
                      <tr key={p.id} className="hover:bg-[#F8FAFC]">
                        <td className="py-3.5 px-5">
                          <p className="font-medium text-[#171717]">{p.name}</p>
                          <p className="text-xs text-[#737373]">
                            {p.brand} · {p.category} · {p.unit}
                          </p>
                        </td>
                        <td className="py-3.5 px-4 font-mono text-xs text-[#525252]">
                          <p className="text-[#171717]">{p.sku}</p>
                          <p className="text-[#737373]">
                            HSN {p.hsnCode} · GST {p.gstRate}%
                          </p>
                        </td>
                        <td className="py-3.5 px-4 text-right num-cell text-xs text-[#525252]">
                          {formatINR(p.purchasePrice)}
                        </td>
                        <td className="py-3.5 px-4 text-right num-cell font-medium text-[#171717]">
                          {formatINR(p.sellingPrice)}
                        </td>
                        <td className="py-3.5 px-4 text-right num-cell">
                          <span
                            className={`font-semibold ${low ? 'text-[#DC2626]' : 'text-[#171717]'}`}
                          >
                            {p.availableQty} {p.unit}
                          </span>
                          {low && (
                            <span className="flex items-center justify-end gap-1 text-[11px] text-[#D97706] font-sans">
                              <AlertTriangle className="h-3 w-3" /> Min {p.minStock}
                            </span>
                          )}
                        </td>
                        <td className="py-3.5 px-5 text-right">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setDamagePartId(p.id)}
                            disabled={p.availableQty <= 0}
                          >
                            <Wrench className="h-3.5 w-3.5" />
                            <span>Damage Adj.</span>
                          </Button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {tab === 'movements' && (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-xs font-medium text-[#737373]">
                  <th className="py-3 px-5">Date</th>
                  <th className="py-3 px-4">Item &amp; SKU/Chassis</th>
                  <th className="py-3 px-4">Movement</th>
                  <th className="py-3 px-4">Reference</th>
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
                      <td className="py-3 px-4 font-mono text-xs text-[#737373]">
                        {m.referenceNumber}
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
      )}

      {/* Add EV Bike Modal */}
      <DialogModal
        open={addBikeOpen}
        onClose={() => setAddBikeOpen(false)}
        title="Add EV Bike to Inventory"
        description="Chassis and motor numbers are automatically checked for uniqueness."
      >
        <form onSubmit={handleAddBike} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <Label htmlFor="v-brand">Brand</Label>
              <Input
                id="v-brand"
                required
                value={bikeForm.brand}
                onChange={(e) => setBikeForm({ ...bikeForm, brand: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="v-model">Model</Label>
              <Input
                id="v-model"
                required
                value={bikeForm.model}
                onChange={(e) => setBikeForm({ ...bikeForm, model: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="v-variant">Variant</Label>
              <Input
                id="v-variant"
                required
                value={bikeForm.variant}
                onChange={(e) => setBikeForm({ ...bikeForm, variant: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="v-colour">Colour</Label>
              <Input
                id="v-colour"
                required
                value={bikeForm.colour}
                onChange={(e) => setBikeForm({ ...bikeForm, colour: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="v-chassis">Chassis Number (Optional)</Label>
              <Input
                id="v-chassis"
                className="font-mono uppercase"
                value={bikeForm.chassisNumber}
                onChange={(e) => setBikeForm({ ...bikeForm, chassisNumber: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="v-motor">Motor Number (Optional)</Label>
              <Input
                id="v-motor"
                className="font-mono uppercase"
                value={bikeForm.motorNumber}
                onChange={(e) => setBikeForm({ ...bikeForm, motorNumber: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="v-battery">Battery Serial Number (Optional)</Label>
              <Input
                id="v-battery"
                className="font-mono uppercase"
                value={bikeForm.batterySerialNumber}
                onChange={(e) => setBikeForm({ ...bikeForm, batterySerialNumber: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="v-supplier">Supplier</Label>
              <Select
                id="v-supplier"
                value={bikeForm.supplierId}
                onChange={(e) => setBikeForm({ ...bikeForm, supplierId: e.target.value })}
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
              <Label htmlFor="v-paymode">Payment / Intake Mode</Label>
              <Select
                id="v-paymode"
                value={bikeForm.paymentMode}
                onChange={(e) =>
                  setBikeForm({
                    ...bikeForm,
                    paymentMode: e.target.value as 'Cash' | 'Bank' | 'UPI' | 'Credit' | 'Opening',
                  })
                }
              >
                <option value="Cash">Cash (Decreases Cash in Hand)</option>
                <option value="Bank">Bank Transfer (Decreases Bank Balance)</option>
                <option value="UPI">UPI (Decreases Bank Balance)</option>
                <option value="Credit">Credit (Pay Later / Supplier Due)</option>
                <option value="Opening">Opening Stock (Existing Inventory)</option>
              </Select>
            </div>
            <div>
              <Label htmlFor="v-cost">Purchase Cost (₹)</Label>
              <Input
                id="v-cost"
                type="number"
                required
                min="1"
                value={bikeForm.purchaseCost}
                onChange={(e) => setBikeForm({ ...bikeForm, purchaseCost: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="v-landed">Additional Landed Cost (₹)</Label>
              <Input
                id="v-landed"
                type="number"
                min="0"
                value={bikeForm.additionalLandedCost}
                onChange={(e) => setBikeForm({ ...bikeForm, additionalLandedCost: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="v-sell">Selling Price (₹)</Label>
              <Input
                id="v-sell"
                type="number"
                required
                min="1"
                value={bikeForm.sellingPrice}
                onChange={(e) => setBikeForm({ ...bikeForm, sellingPrice: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="v-gst">GST Rate (%)</Label>
              <Select
                id="v-gst"
                value={bikeForm.gstRate}
                onChange={(e) => setBikeForm({ ...bikeForm, gstRate: e.target.value })}
              >
                <option value="5">5% (Standard EV)</option>
                <option value="12">12%</option>
                <option value="18">18%</option>
                <option value="0">0%</option>
              </Select>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E7EB]">
            <Button type="button" variant="secondary" onClick={() => setAddBikeOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? 'Saving...' : 'Save EV Bike'}
            </Button>
          </div>
        </form>
      </DialogModal>

      {/* Add Spare Part Modal */}
      <DialogModal
        open={addPartOpen}
        onClose={() => setAddPartOpen(false)}
        title="Add Spare Part"
        description="Weighted-average costing will automatically update on future purchases."
      >
        <form onSubmit={handleAddPart} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <Label htmlFor="p-name">Product Name</Label>
              <Input
                id="p-name"
                required
                value={partForm.name}
                onChange={(e) => setPartForm({ ...partForm, name: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="p-sku">SKU (Unique)</Label>
              <Input
                id="p-sku"
                required
                className="font-mono uppercase"
                value={partForm.sku}
                onChange={(e) => setPartForm({ ...partForm, sku: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="p-cat">Category</Label>
              <Input
                id="p-cat"
                required
                value={partForm.category}
                onChange={(e) => setPartForm({ ...partForm, category: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="p-brand">Brand</Label>
              <Input
                id="p-brand"
                required
                value={partForm.brand}
                onChange={(e) => setPartForm({ ...partForm, brand: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="p-unit">Unit</Label>
              <Select
                id="p-unit"
                value={partForm.unit}
                onChange={(e) => setPartForm({ ...partForm, unit: e.target.value as SparePartUnit })}
              >
                <option value="Piece">Piece</option>
                <option value="Set">Set</option>
                <option value="Box">Box</option>
                <option value="Pair">Pair</option>
                <option value="Litre">Litre</option>
                <option value="Meter">Meter</option>
              </Select>
            </div>
            <div>
              <Label htmlFor="p-hsn">HSN Code</Label>
              <Input
                id="p-hsn"
                required
                value={partForm.hsnCode}
                onChange={(e) => setPartForm({ ...partForm, hsnCode: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="p-gst">GST Rate (%)</Label>
              <Select
                id="p-gst"
                value={partForm.gstRate}
                onChange={(e) => setPartForm({ ...partForm, gstRate: e.target.value })}
              >
                <option value="18">18%</option>
                <option value="12">12%</option>
                <option value="5">5%</option>
                <option value="28">28%</option>
                <option value="0">0%</option>
              </Select>
            </div>
            <div>
              <Label htmlFor="p-cost">Purchase Price (₹)</Label>
              <Input
                id="p-cost"
                type="number"
                required
                min="0"
                value={partForm.purchasePrice}
                onChange={(e) => setPartForm({ ...partForm, purchasePrice: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="p-sell">Selling Price (₹)</Label>
              <Input
                id="p-sell"
                type="number"
                required
                min="1"
                value={partForm.sellingPrice}
                onChange={(e) => setPartForm({ ...partForm, sellingPrice: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="p-qty">Opening Quantity</Label>
              <Input
                id="p-qty"
                type="number"
                required
                min="0"
                value={partForm.availableQty}
                onChange={(e) => setPartForm({ ...partForm, availableQty: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="p-min">Minimum Stock Alert</Label>
              <Input
                id="p-min"
                type="number"
                required
                min="0"
                value={partForm.minStock}
                onChange={(e) => setPartForm({ ...partForm, minStock: e.target.value })}
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E7EB]">
            <Button type="button" variant="secondary" onClick={() => setAddPartOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? 'Saving...' : 'Save Spare Part'}
            </Button>
          </div>
        </form>
      </DialogModal>

      {/* Damage Adjustment Modal */}
      <DialogModal
        open={Boolean(damagePartId)}
        onClose={() => setDamagePartId(null)}
        title="Record Damaged Goods Adjustment"
        description="Reduces stock and posts a balanced shrinkage accounting entry."
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleDamageSubmit} className="space-y-4">
          <div>
            <Label htmlFor="dmg-qty">Damaged Quantity</Label>
            <Input
              id="dmg-qty"
              type="number"
              required
              min="1"
              value={damageQty}
              onChange={(e) => setDamageQty(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="dmg-reason">Reason</Label>
            <Input
              id="dmg-reason"
              required
              value={damageReason}
              onChange={(e) => setDamageReason(e.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E7EB]">
            <Button type="button" variant="secondary" onClick={() => setDamagePartId(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="destructive" disabled={submitting}>
              {submitting ? 'Adjusting...' : 'Post Adjustment'}
            </Button>
          </div>
        </form>
      </DialogModal>
    </div>
  );
}
