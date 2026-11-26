import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus, Trash2, RotateCcw } from 'lucide-react';
import { useErp } from '../../contexts/ErpContext';
import { erpClient } from '../../services/database/client';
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
import type { BusinessDatabaseState, PaymentMethod } from '../../types';

interface DraftPurchaseLine {
  key: string;
  itemType: 'spare_part' | 'vehicle';
  sparePartId: string;
  quantity: number;
  unitCost: number;
  discount: number;
  gstRate: number;
  vehicleDetails?: {
    brand: string;
    model: string;
    variant: string;
    colour: string;
    chassisNumber: string;
    motorNumber: string;
    batterySerialNumber: string;
    sellingPrice: number;
    warrantyMonths: number;
  };
}

export function PurchasesPage() {
  const { state, setStateDirectly, notify } = useErp();
  const [searchParams, setSearchParams] = useSearchParams();
  const [view, setView] = useState<'list' | 'new'>('list');

  const [supplierId, setSupplierId] = useState('');
  const [purchaseDate, setPurchaseDate] = useState(todayISO());
  const [invoiceRef, setInvoiceRef] = useState('');
  const [transportCharges, setTransportCharges] = useState('0');
  const [otherCharges, setOtherCharges] = useState('0');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('Credit');
  const [paidCash, setPaidCash] = useState('0');
  const [paidBank, setPaidBank] = useState('0');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<DraftPurchaseLine[]>([]);
  const [submitting, setSubmitting] = useState(false);

  // Return modal
  const [returnId, setReturnId] = useState<string | null>(null);
  const [returnReason, setReturnReason] = useState('');

  useEffect(() => {
    if (searchParams.get('new') === '1') {
      setView('new');
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  const suppliers = useMemo(() => {
    if (!state) return [];
    return Object.values(state.parties).filter(
      (p) => p.category === 'Supplier' || p.category === 'Both'
    );
  }, [state]);

  const spareParts = useMemo(
    () => (state ? Object.values(state.spareParts) : []),
    [state]
  );

  const purchases = useMemo(() => {
    if (!state) return [];
    return Object.values(state.purchases).sort((a, b) => b.createdAt - a.createdAt);
  }, [state]);

  const totals = useMemo(() => {
    let subtotal = 0;
    let discountTotal = 0;
    let gstTotal = 0;
    for (const l of lines) {
      const gross = round2(l.quantity * l.unitCost);
      const disc = round2(l.discount || 0);
      const taxable = round2(gross - disc);
      const gst = round2((taxable * l.gstRate) / 100);
      subtotal = round2(subtotal + gross);
      discountTotal = round2(discountTotal + disc);
      gstTotal = round2(gstTotal + gst);
    }
    const transport = round2(Number(transportCharges) || 0);
    const other = round2(Number(otherCharges) || 0);
    const grandTotal = round2(subtotal - discountTotal + gstTotal + transport + other);
    return { subtotal, discountTotal, gstTotal, grandTotal };
  }, [lines, transportCharges, otherCharges]);

  if (!state) return null;

  const addSparePartLine = () => {
    const first = spareParts[0];
    setLines((prev) => [
      ...prev,
      {
        key: generateId('ln'),
        itemType: 'spare_part',
        sparePartId: first ? first.id : '',
        quantity: 5,
        unitCost: first ? first.lastPurchasePrice || first.purchasePrice : 500,
        discount: 0,
        gstRate: first ? first.gstRate : 18,
      },
    ]);
  };

  const addVehicleLine = () => {
    setLines((prev) => [
      ...prev,
      {
        key: generateId('ln'),
        itemType: 'vehicle',
        sparePartId: '',
        quantity: 1,
        unitCost: 98000,
        discount: 0,
        gstRate: 5,
        vehicleDetails: {
          brand: 'Ather',
          model: '450S',
          variant: '2.9 kWh',
          colour: 'Still White',
          chassisNumber: '',
          motorNumber: '',
          batterySerialNumber: '',
          sellingPrice: 114000,
          warrantyMonths: 36,
        },
      },
    ]);
  };

  const handleSavePurchase = async (status: 'Draft' | 'Finalized') => {
    if (!supplierId) {
      notify('error', 'Please select a supplier.');
      return;
    }
    if (lines.length === 0) {
      notify('error', 'Add at least one EV bike or spare part.');
      return;
    }

    setSubmitting(true);
    try {
      const res = (await erpClient.createPurchase({
        operationId: generateId('op_pur'),
        supplierId,
        purchaseDate,
        invoiceRef,
        transportCharges: Number(transportCharges || 0),
        otherCharges: Number(otherCharges || 0),
        paymentMethod,
        paidCashAmount: Number(paidCash || 0),
        paidBankAmount: Number(paidBank || 0),
        status,
        notes,
        items: lines.map((l) => ({
          itemType: l.itemType,
          sparePartId: l.itemType === 'spare_part' ? l.sparePartId : undefined,
          quantity: Number(l.quantity),
          unitCost: Number(l.unitCost),
          discount: Number(l.discount || 0),
          gstRate: Number(l.gstRate),
          vehicleDetails: l.itemType === 'vehicle' ? l.vehicleDetails : undefined,
        })),
      })) as { state?: BusinessDatabaseState };

      if (res.state) setStateDirectly(res.state);
      notify(
        'success',
        status === 'Finalized'
          ? 'Purchase finalized — stock, supplier ledger, and accounting updated.'
          : 'Draft purchase saved without affecting stock.'
      );
      setLines([]);
      setInvoiceRef('');
      setNotes('');
      setTransportCharges('0');
      setOtherCharges('0');
      setPaidCash('0');
      setPaidBank('0');
      setView('list');
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleReturnPurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!returnId) return;
    setSubmitting(true);
    try {
      const res = (await erpClient.returnPurchase(
        returnId,
        returnReason,
        generateId('op_pret')
      )) as { state?: BusinessDatabaseState };
      if (res.state) setStateDirectly(res.state);
      notify('success', 'Purchase return posted and stock/supplier ledger reversed.');
      setReturnId(null);
      setReturnReason('');
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedTabs
          value={view}
          onChange={setView}
          tabs={[
            { id: 'list', label: 'Purchase History', count: purchases.length },
            { id: 'new', label: 'New Purchase Entry' },
          ]}
        />
        {view === 'list' && (
          <Button onClick={() => setView('new')}>
            <Plus className="h-4 w-4" />
            <span>Add Purchase</span>
          </Button>
        )}
      </div>

      {view === 'list' ? (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-xs font-medium text-[#737373]">
                  <th className="py-3 px-5">Purchase No.</th>
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4">Supplier</th>
                  <th className="py-3 px-4">Items</th>
                  <th className="py-3 px-4 text-right">Grand Total</th>
                  <th className="py-3 px-4 text-right">Balance Due</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9] text-sm">
                {purchases.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-12 text-center text-xs text-[#737373]">
                      No purchases recorded yet. Click &ldquo;Add Purchase&rdquo; to restock bikes
                      or parts.
                    </td>
                  </tr>
                ) : (
                  purchases.map((p) => (
                    <tr key={p.id} className="hover:bg-[#F8FAFC]">
                      <td className="py-3.5 px-5 font-mono text-xs font-medium text-[#171717] whitespace-nowrap">
                        {p.purchaseNumber}
                        {p.invoiceRef && (
                          <span className="block text-[11px] text-[#737373]">
                            Ref: {p.invoiceRef}
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-xs num-cell text-[#737373]">
                        {formatDateIN(p.purchaseDate)}
                      </td>
                      <td className="py-3.5 px-4 text-xs font-medium text-[#171717]">
                        {p.supplierName}
                      </td>
                      <td className="py-3.5 px-4 text-xs text-[#525252]">
                        {p.items.length} line{p.items.length === 1 ? '' : 's'}
                      </td>
                      <td className="py-3.5 px-4 text-right num-cell font-medium text-[#171717]">
                        {formatINR(p.grandTotal)}
                      </td>
                      <td
                        className={`py-3.5 px-4 text-right num-cell text-xs font-medium ${
                          p.balanceDue > 0 ? 'text-[#DC2626]' : 'text-[#16A34A]'
                        }`}
                      >
                        {formatINR(p.balanceDue)}
                      </td>
                      <td className="py-3.5 px-4 text-xs font-medium">
                        <span
                          className={
                            p.status === 'Finalized'
                              ? 'text-[#16A34A]'
                              : p.status === 'Draft'
                              ? 'text-[#D97706]'
                              : 'text-[#DC2626]'
                          }
                        >
                          {p.status}
                        </span>
                      </td>
                      <td className="py-3.5 px-5 text-right">
                        {p.status === 'Finalized' && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setReturnId(p.id)}
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            <span>Return</span>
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
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left: Purchase Form */}
          <Card className="lg:col-span-8 p-6 space-y-6">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <Label htmlFor="pur-supplier">Supplier</Label>
                <Select
                  id="pur-supplier"
                  value={supplierId}
                  onChange={(e) => setSupplierId(e.target.value)}
                >
                  <option value="">Select Supplier...</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <Label htmlFor="pur-date">Purchase Date</Label>
                <Input
                  id="pur-date"
                  type="date"
                  value={purchaseDate}
                  onChange={(e) => setPurchaseDate(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="pur-ref">Supplier Bill No. (Optional)</Label>
                <Input
                  id="pur-ref"
                  placeholder="e.g. SUP-2026-441"
                  value={invoiceRef}
                  onChange={(e) => setInvoiceRef(e.target.value)}
                />
              </div>
            </div>

            {/* Line Items */}
            <div className="pt-4 border-t border-[#E5E7EB]">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                <h3 className="font-display text-sm font-semibold text-[#171717]">
                  Purchased Items
                </h3>
                <div className="flex items-center gap-2">
                  <Button type="button" variant="secondary" size="sm" onClick={addSparePartLine}>
                    <Plus className="h-3.5 w-3.5" />
                    <span>Add Spare Part</span>
                  </Button>
                  <Button type="button" variant="secondary" size="sm" onClick={addVehicleLine}>
                    <Plus className="h-3.5 w-3.5" />
                    <span>Add EV Bike</span>
                  </Button>
                </div>
              </div>

              {lines.length === 0 ? (
                <div className="py-10 text-center text-xs text-[#737373] border border-dashed border-[#E5E7EB] rounded-lg">
                  Add spare parts or new EV bikes to this purchase bill.
                </div>
              ) : (
                <div className="space-y-4">
                  {lines.map((line, idx) => (
                    <div
                      key={line.key}
                      className="p-4 rounded-lg border border-[#E5E7EB] bg-[#F8FAFC]/60 space-y-3"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-[#171717]">
                          {idx + 1}. {line.itemType === 'vehicle' ? 'EV Bike Intake' : 'Spare Part'}
                        </span>
                        <button
                          type="button"
                          onClick={() => setLines((prev) => prev.filter((x) => x.key !== line.key))}
                          aria-label={`Remove purchase line ${idx + 1}`}
                          className="text-xs text-[#DC2626] hover:underline flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" /> Remove
                        </button>
                      </div>

                      {line.itemType === 'spare_part' ? (
                        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                          <div className="sm:col-span-5">
                            <Label>Spare Part</Label>
                            <Select
                              value={line.sparePartId}
                              onChange={(e) => {
                                const part = state.spareParts[e.target.value];
                                setLines((prev) =>
                                  prev.map((x) =>
                                    x.key === line.key
                                      ? {
                                          ...x,
                                          sparePartId: e.target.value,
                                          unitCost: part ? part.lastPurchasePrice : x.unitCost,
                                          gstRate: part ? part.gstRate : x.gstRate,
                                        }
                                      : x
                                  )
                                );
                              }}
                            >
                              {spareParts.map((sp) => (
                                <option key={sp.id} value={sp.id}>
                                  {sp.name} ({sp.sku}) · Stock: {sp.availableQty}
                                </option>
                              ))}
                            </Select>
                          </div>
                          <div className="sm:col-span-2">
                            <Label>Qty</Label>
                            <Input
                              type="number"
                              min="1"
                              value={line.quantity}
                              onChange={(e) =>
                                setLines((prev) =>
                                  prev.map((x) =>
                                    x.key === line.key
                                      ? { ...x, quantity: Number(e.target.value) }
                                      : x
                                  )
                                )
                              }
                            />
                          </div>
                          <div className="sm:col-span-3">
                            <Label>Unit Cost (₹)</Label>
                            <Input
                              type="number"
                              min="1"
                              value={line.unitCost}
                              onChange={(e) =>
                                setLines((prev) =>
                                  prev.map((x) =>
                                    x.key === line.key
                                      ? { ...x, unitCost: Number(e.target.value) }
                                      : x
                                  )
                                )
                              }
                            />
                          </div>
                          <div className="sm:col-span-2">
                            <Label>GST %</Label>
                            <Input
                              type="number"
                              min="0"
                              max="28"
                              value={line.gstRate}
                              onChange={(e) =>
                                setLines((prev) =>
                                  prev.map((x) =>
                                    x.key === line.key
                                      ? { ...x, gstRate: Number(e.target.value) }
                                      : x
                                  )
                                )
                              }
                            />
                          </div>
                        </div>
                      ) : (
                        line.vehicleDetails && (
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            <div>
                              <Label>Brand</Label>
                              <Input
                                value={line.vehicleDetails.brand}
                                onChange={(e) =>
                                  setLines((prev) =>
                                    prev.map((x) =>
                                      x.key === line.key && x.vehicleDetails
                                        ? {
                                            ...x,
                                            vehicleDetails: {
                                              ...x.vehicleDetails,
                                              brand: e.target.value,
                                            },
                                          }
                                        : x
                                    )
                                  )
                                }
                              />
                            </div>
                            <div>
                              <Label>Model</Label>
                              <Input
                                value={line.vehicleDetails.model}
                                onChange={(e) =>
                                  setLines((prev) =>
                                    prev.map((x) =>
                                      x.key === line.key && x.vehicleDetails
                                        ? {
                                            ...x,
                                            vehicleDetails: {
                                              ...x.vehicleDetails,
                                              model: e.target.value,
                                            },
                                          }
                                        : x
                                    )
                                  )
                                }
                              />
                            </div>
                            <div>
                              <Label>Colour</Label>
                              <Input
                                value={line.vehicleDetails.colour}
                                onChange={(e) =>
                                  setLines((prev) =>
                                    prev.map((x) =>
                                      x.key === line.key && x.vehicleDetails
                                        ? {
                                            ...x,
                                            vehicleDetails: {
                                              ...x.vehicleDetails,
                                              colour: e.target.value,
                                            },
                                          }
                                        : x
                                    )
                                  )
                                }
                              />
                            </div>
                            <div>
                              <Label>Chassis No. (Unique)</Label>
                              <Input
                                className="font-mono uppercase"
                                placeholder="MD9..."
                                value={line.vehicleDetails.chassisNumber}
                                onChange={(e) =>
                                  setLines((prev) =>
                                    prev.map((x) =>
                                      x.key === line.key && x.vehicleDetails
                                        ? {
                                            ...x,
                                            vehicleDetails: {
                                              ...x.vehicleDetails,
                                              chassisNumber: e.target.value,
                                            },
                                          }
                                        : x
                                    )
                                  )
                                }
                              />
                            </div>
                            <div>
                              <Label>Motor No. (Unique)</Label>
                              <Input
                                className="font-mono uppercase"
                                placeholder="MTR..."
                                value={line.vehicleDetails.motorNumber}
                                onChange={(e) =>
                                  setLines((prev) =>
                                    prev.map((x) =>
                                      x.key === line.key && x.vehicleDetails
                                        ? {
                                            ...x,
                                            vehicleDetails: {
                                              ...x.vehicleDetails,
                                              motorNumber: e.target.value,
                                            },
                                          }
                                        : x
                                    )
                                  )
                                }
                              />
                            </div>
                            <div>
                              <Label>Battery Serial</Label>
                              <Input
                                className="font-mono uppercase"
                                placeholder="BAT..."
                                value={line.vehicleDetails.batterySerialNumber}
                                onChange={(e) =>
                                  setLines((prev) =>
                                    prev.map((x) =>
                                      x.key === line.key && x.vehicleDetails
                                        ? {
                                            ...x,
                                            vehicleDetails: {
                                              ...x.vehicleDetails,
                                              batterySerialNumber: e.target.value,
                                            },
                                          }
                                        : x
                                    )
                                  )
                                }
                              />
                            </div>
                            <div>
                              <Label>Purchase Cost (₹)</Label>
                              <Input
                                type="number"
                                value={line.unitCost}
                                onChange={(e) =>
                                  setLines((prev) =>
                                    prev.map((x) =>
                                      x.key === line.key
                                        ? { ...x, unitCost: Number(e.target.value) }
                                        : x
                                    )
                                  )
                                }
                              />
                            </div>
                            <div>
                              <Label>Selling Price (₹)</Label>
                              <Input
                                type="number"
                                value={line.vehicleDetails.sellingPrice}
                                onChange={(e) =>
                                  setLines((prev) =>
                                    prev.map((x) =>
                                      x.key === line.key && x.vehicleDetails
                                        ? {
                                            ...x,
                                            vehicleDetails: {
                                              ...x.vehicleDetails,
                                              sellingPrice: Number(e.target.value),
                                            },
                                          }
                                        : x
                                    )
                                  )
                                }
                              />
                            </div>
                            <div>
                              <Label>GST %</Label>
                              <Input
                                type="number"
                                value={line.gstRate}
                                onChange={(e) =>
                                  setLines((prev) =>
                                    prev.map((x) =>
                                      x.key === line.key
                                        ? { ...x, gstRate: Number(e.target.value) }
                                        : x
                                    )
                                  )
                                }
                              />
                            </div>
                          </div>
                        )
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4 border-t border-[#E5E7EB]">
              <div>
                <Label htmlFor="pur-transport">Transport Charges (₹)</Label>
                <Input
                  id="pur-transport"
                  type="number"
                  min="0"
                  value={transportCharges}
                  onChange={(e) => setTransportCharges(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="pur-other">Other Charges (₹)</Label>
                <Input
                  id="pur-other"
                  type="number"
                  min="0"
                  value={otherCharges}
                  onChange={(e) => setOtherCharges(e.target.value)}
                />
              </div>
            </div>
          </Card>

          {/* Right: Settlement Summary */}
          <Card className="lg:col-span-4 p-6 space-y-4">
            <h3 className="font-display text-sm font-semibold text-[#171717]">
              Purchase Summary &amp; Payment
            </h3>

            <div className="space-y-2 text-xs">
              <div className="flex justify-between text-[#525252]">
                <span>Subtotal</span>
                <span className="num-cell">{formatINR(totals.subtotal)}</span>
              </div>
              <div className="flex justify-between text-[#525252]">
                <span>Input GST</span>
                <span className="num-cell">{formatINR(totals.gstTotal)}</span>
              </div>
              <div className="flex justify-between text-[#525252]">
                <span>Transport &amp; Other</span>
                <span className="num-cell">
                  {formatINR((Number(transportCharges) || 0) + (Number(otherCharges) || 0))}
                </span>
              </div>
              <div className="pt-2 border-t border-[#E5E7EB] flex justify-between text-base font-semibold text-[#171717]">
                <span>Grand Total</span>
                <span className="num-cell">{formatINR(totals.grandTotal)}</span>
              </div>
            </div>

            <div className="pt-3 border-t border-[#E5E7EB] space-y-3">
              <div>
                <Label htmlFor="pur-pay-mode">Payment Method</Label>
                <Select
                  id="pur-pay-mode"
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                >
                  <option value="Credit">Credit (Pay Later)</option>
                  <option value="Bank">Bank Transfer</option>
                  <option value="UPI">UPI</option>
                  <option value="Cash">Cash</option>
                  <option value="Partial">Partial Payment</option>
                </Select>
              </div>

              {paymentMethod === 'Partial' && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label htmlFor="pur-cash">Paid Cash (₹)</Label>
                    <Input
                      id="pur-cash"
                      type="number"
                      min="0"
                      value={paidCash}
                      onChange={(e) => setPaidCash(e.target.value)}
                    />
                  </div>
                  <div>
                    <Label htmlFor="pur-bank">Paid Bank (₹)</Label>
                    <Input
                      id="pur-bank"
                      type="number"
                      min="0"
                      value={paidBank}
                      onChange={(e) => setPaidBank(e.target.value)}
                    />
                  </div>
                </div>
              )}

              <div>
                <Label htmlFor="pur-notes">Notes</Label>
                <Input
                  id="pur-notes"
                  placeholder="Optional reference note"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>
            </div>

            <div className="pt-3 space-y-2">
              <Button
                className="w-full"
                disabled={submitting}
                onClick={() => handleSavePurchase('Finalized')}
              >
                {submitting ? 'Finalizing...' : 'Finalize Purchase'}
              </Button>
              <Button
                variant="secondary"
                className="w-full"
                disabled={submitting}
                onClick={() => handleSavePurchase('Draft')}
              >
                Save as Draft
              </Button>
            </div>
          </Card>
        </div>
      )}

      {/* Return Modal */}
      <DialogModal
        open={Boolean(returnId)}
        onClose={() => setReturnId(null)}
        title="Return Finalized Purchase"
        description="Reverses stock quantities, supplier payable balance, and input GST accounting."
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleReturnPurchase} className="space-y-4">
          <div>
            <Label htmlFor="ret-reason">Return Reason</Label>
            <Input
              id="ret-reason"
              required
              placeholder="e.g. Defective batch returned to supplier"
              value={returnReason}
              onChange={(e) => setReturnReason(e.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E7EB]">
            <Button type="button" variant="secondary" onClick={() => setReturnId(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="destructive" disabled={submitting}>
              {submitting ? 'Processing...' : 'Confirm Return'}
            </Button>
          </div>
        </form>
      </DialogModal>
    </div>
  );
}
