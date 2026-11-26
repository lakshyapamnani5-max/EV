import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Plus,
  Search,
  Trash2,
  Printer,
  Download,
  Eye,
  XCircle,
  RotateCcw,
  UserPlus,
} from 'lucide-react';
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
import { downloadInvoicePDF } from '../../utils/pdfInvoice';
import type { BusinessDatabaseState, PaymentMethod, SaleInvoiceRecord } from '../../types';

interface PosCartLine {
  key: string;
  itemType: 'vehicle' | 'spare_part';
  itemId: string;
  name: string;
  subLabel: string;
  availableStock: number;
  unitCost: number;
  quantity: number;
  unitPrice: number;
  discount: number;
  gstRate: number;
}

export function BillingPage() {
  const { state, setStateDirectly, notify } = useErp();
  const [searchParams, setSearchParams] = useSearchParams();
  const [view, setView] = useState<'list' | 'new'>('list');
  const [search, setSearch] = useState('');

  // POS Invoice Form State
  const [customerId, setCustomerId] = useState('');
  const [invoiceType, setInvoiceType] = useState<'GST' | 'NON_GST'>('GST');
  const [invoiceDate, setInvoiceDate] = useState(todayISO());
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('Cash');
  const [paidCash, setPaidCash] = useState('0');
  const [paidBank, setPaidBank] = useState('0');
  const [notes, setNotes] = useState('');
  const [cart, setCart] = useState<PosCartLine[]>([]);
  const [itemSearch, setItemSearch] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Stable operationId per active draft to guarantee idempotency on double-click / retries
  const activeOpIdRef = useRef<string>(generateId('op_inv'));

  // Quick Add Customer modal
  const [quickCustOpen, setQuickCustOpen] = useState(false);
  const [quickCust, setQuickCust] = useState({ name: '', mobile: '', address: '', gstin: '' });

  // Preview / Print & Reversal Modals
  const [previewInvoice, setPreviewInvoice] = useState<SaleInvoiceRecord | null>(null);
  const [reverseTarget, setReverseTarget] = useState<{
    invoice: SaleInvoiceRecord;
    mode: 'CANCEL' | 'RETURN';
  } | null>(null);
  const [reverseReason, setReverseReason] = useState('');

  useEffect(() => {
    if (searchParams.get('new') === '1') {
      setView('new');
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  const customers = useMemo(() => {
    if (!state) return [];
    return Object.values(state.parties)
      .filter((p) => p.category === 'Customer' || p.category === 'Both')
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [state]);

  const availableVehicles = useMemo(() => {
    if (!state) return [];
    const inCartIds = new Set(cart.filter((c) => c.itemType === 'vehicle').map((c) => c.itemId));
    const q = itemSearch.trim().toLowerCase();
    return Object.values(state.vehicles)
      .filter((v) => v.status === 'Available' && !inCartIds.has(v.id))
      .filter((v) =>
        !q
          ? true
          : [v.brand, v.model, v.variant, v.colour, v.chassisNumber, v.motorNumber]
              .join(' ')
              .toLowerCase()
              .includes(q)
      );
  }, [state, cart, itemSearch]);

  const availableParts = useMemo(() => {
    if (!state) return [];
    const q = itemSearch.trim().toLowerCase();
    return Object.values(state.spareParts)
      .filter((p) => p.status === 'active' && p.availableQty > 0)
      .filter((p) =>
        !q ? true : [p.name, p.sku, p.brand, p.category].join(' ').toLowerCase().includes(q)
      );
  }, [state, itemSearch]);

  const invoices = useMemo(() => {
    if (!state) return [];
    const q = search.trim().toLowerCase();
    return Object.values(state.sales)
      .filter((inv) =>
        !q
          ? true
          : [
              inv.invoiceNumber,
              inv.customerName,
              inv.customerMobile,
              ...inv.items.map((i) => i.skuOrChassis),
            ]
              .join(' ')
              .toLowerCase()
              .includes(q)
      )
      .sort((a, b) => b.createdAt - a.createdAt);
  }, [state, search]);

  const selectedCustomer = state && customerId ? state.parties[customerId] : undefined;
  const isInterState =
    Boolean(selectedCustomer?.stateCode) &&
    selectedCustomer?.stateCode !== state?.profile.stateCode &&
    invoiceType === 'GST';

  const summary = useMemo(() => {
    let subtotal = 0;
    let discountTotal = 0;
    let taxableTotal = 0;
    let gstTotal = 0;
    for (const line of cart) {
      const gross = round2(line.unitPrice * line.quantity);
      const disc = round2(line.discount || 0);
      const taxable = round2(Math.max(0, gross - disc));
      const rate = invoiceType === 'GST' ? line.gstRate : 0;
      const gst = round2((taxable * rate) / 100);
      subtotal = round2(subtotal + gross);
      discountTotal = round2(discountTotal + disc);
      taxableTotal = round2(taxableTotal + taxable);
      gstTotal = round2(gstTotal + gst);
    }
    const grandTotal = round2(taxableTotal + gstTotal);
    const cgst = isInterState ? 0 : round2(gstTotal / 2);
    const sgst = isInterState ? 0 : round2(gstTotal - cgst);
    const igst = isInterState ? gstTotal : 0;
    return { subtotal, discountTotal, taxableTotal, cgst, sgst, igst, gstTotal, grandTotal };
  }, [cart, invoiceType, isInterState]);

  if (!state) return null;

  const addBikeToCart = (vehicleId: string) => {
    const v = state.vehicles[vehicleId];
    if (!v) return;
    setCart((prev) => [
      ...prev,
      {
        key: generateId('cln'),
        itemType: 'vehicle',
        itemId: v.id,
        name: `${v.brand} ${v.model} ${v.variant} (${v.colour})`,
        subLabel: `Chassis: ${v.chassisNumber} · Motor: ${v.motorNumber} · Cost: ${formatINR(v.totalCost, false)}`,
        availableStock: 1,
        unitCost: v.totalCost,
        quantity: 1,
        unitPrice: v.sellingPrice,
        discount: 0,
        gstRate: v.gstRate,
      },
    ]);
  };

  const addPartToCart = (partId: string) => {
    const p = state.spareParts[partId];
    if (!p) return;
    const existing = cart.find((c) => c.itemType === 'spare_part' && c.itemId === partId);
    if (existing) {
      if (existing.quantity >= p.availableQty) {
        notify('error', `Only ${p.availableQty} ${p.unit} available in stock.`);
        return;
      }
      setCart((prev) =>
        prev.map((c) => (c.key === existing.key ? { ...c, quantity: c.quantity + 1 } : c))
      );
      return;
    }
    setCart((prev) => [
      ...prev,
      {
        key: generateId('cln'),
        itemType: 'spare_part',
        itemId: p.id,
        name: p.name,
        subLabel: `SKU: ${p.sku} · Available: ${p.availableQty} ${p.unit}`,
        availableStock: p.availableQty,
        unitCost: p.purchasePrice,
        quantity: 1,
        unitPrice: p.sellingPrice,
        discount: 0,
        gstRate: p.gstRate,
      },
    ]);
  };

  const handleQuickAddCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = (await erpClient.createParty({
        ...quickCust,
        category: 'Customer',
        openingBalance: 0,
      })) as { party?: { id: string }; state?: BusinessDatabaseState };
      if (res.state) setStateDirectly(res.state);
      if (res.party) setCustomerId(res.party.id);
      notify('success', `Customer "${quickCust.name}" added.`);
      setQuickCustOpen(false);
      setQuickCust({ name: '', mobile: '', address: '', gstin: '' });
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitInvoice = async (status: 'Draft' | 'Finalized') => {
    if (!customerId) {
      notify('error', 'Please select or add a customer first.');
      return;
    }
    if (cart.length === 0) {
      notify('error', 'Add at least one EV bike or spare part to the invoice.');
      return;
    }
    setSubmitting(true);
    try {
      const res = (await erpClient.createSale({
        operationId: activeOpIdRef.current,
        customerId,
        invoiceType,
        invoiceDate,
        paymentMethod,
        paidCashAmount: Number(paidCash || 0),
        paidBankAmount: Number(paidBank || 0),
        status,
        notes,
        items: cart.map((c) => ({
          itemType: c.itemType,
          itemId: c.itemId,
          quantity: Number(c.quantity),
          unitPrice: Number(c.unitPrice),
          discount: Number(c.discount || 0),
        })),
      })) as { invoice?: SaleInvoiceRecord; state?: BusinessDatabaseState };

      if (res.state) setStateDirectly(res.state);
      activeOpIdRef.current = generateId('op_inv');
      notify(
        'success',
        status === 'Finalized'
          ? `Invoice ${res.invoice?.invoiceNumber || ''} finalized — stock, ledger & accounts updated.`
          : 'Draft invoice saved.'
      );
      setCart([]);
      setPaidCash('0');
      setPaidBank('0');
      setNotes('');
      setView('list');
      if (res.invoice && status === 'Finalized') {
        setPreviewInvoice(res.invoice);
      }
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleReverseSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reverseTarget) return;
    setSubmitting(true);
    try {
      const res = (await erpClient.reverseSale(
        reverseTarget.invoice.id,
        reverseTarget.mode,
        reverseReason,
        generateId('op_rev')
      )) as { state?: BusinessDatabaseState };
      if (res.state) setStateDirectly(res.state);
      notify(
        'success',
        `${reverseTarget.invoice.invoiceNumber} ${
          reverseTarget.mode === 'CANCEL' ? 'cancelled' : 'returned'
        } via full accounting & stock reversal.`
      );
      setReverseTarget(null);
      setReverseReason('');
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 no-print">
        <SegmentedTabs
          value={view}
          onChange={setView}
          tabs={[
            { id: 'list', label: 'All Invoices', count: invoices.length },
            { id: 'new', label: 'POS New Invoice' },
          ]}
        />

        {view === 'list' && (
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative w-64">
              <Search className="h-4 w-4 text-[#737373] absolute left-3 top-1/2 -translate-y-1/2" />
              <Input
                aria-label="Search invoices"
                placeholder="Invoice no, customer, chassis..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9"
              />
            </div>
            <Button onClick={() => setView('new')}>
              <Plus className="h-4 w-4" />
              <span>New Invoice</span>
            </Button>
          </div>
        )}
      </div>

      {view === 'list' ? (
        <Card className="overflow-hidden no-print">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-xs font-medium text-[#737373]">
                  <th className="py-3 px-5">Invoice No.</th>
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4">Customer</th>
                  <th className="py-3 px-4">Type</th>
                  <th className="py-3 px-4 text-right">Total</th>
                  <th className="py-3 px-4 text-right">Balance Due</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9] text-sm">
                {invoices.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-12 text-center text-xs text-[#737373]">
                      No invoices yet. Click &ldquo;New Invoice&rdquo; to bill an EV bike or spare
                      parts.
                    </td>
                  </tr>
                ) : (
                  invoices.map((inv) => (
                    <tr key={inv.id} className="hover:bg-[#F8FAFC]">
                      <td className="py-3.5 px-5 font-mono text-xs font-medium text-[#171717] whitespace-nowrap">
                        {inv.invoiceNumber}
                      </td>
                      <td className="py-3.5 px-4 text-xs num-cell text-[#737373]">
                        {formatDateIN(inv.invoiceDate)}
                      </td>
                      <td className="py-3.5 px-4">
                        <p className="text-xs font-medium text-[#171717]">{inv.customerName}</p>
                        <p className="text-[11px] text-[#737373] font-mono">{inv.customerMobile}</p>
                      </td>
                      <td className="py-3.5 px-4 text-xs text-[#525252]">
                        {inv.invoiceType === 'GST' ? 'GST Invoice' : 'Non-GST'} · {inv.paymentMethod}
                      </td>
                      <td className="py-3.5 px-4 text-right num-cell font-medium text-[#171717]">
                        {formatINR(inv.grandTotal)}
                      </td>
                      <td
                        className={`py-3.5 px-4 text-right num-cell text-xs font-medium ${
                          inv.balanceDue > 0 && inv.status === 'Finalized'
                            ? 'text-[#D97706]'
                            : 'text-[#16A34A]'
                        }`}
                      >
                        {formatINR(inv.balanceDue)}
                      </td>
                      <td className="py-3.5 px-4 text-xs font-semibold">
                        <span
                          className={
                            inv.status === 'Finalized'
                              ? 'text-[#16A34A]'
                              : inv.status === 'Draft'
                              ? 'text-[#D97706]'
                              : 'text-[#DC2626]'
                          }
                        >
                          {inv.status}
                        </span>
                      </td>
                      <td className="py-3.5 px-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={`View invoice ${inv.invoiceNumber}`}
                            onClick={() => setPreviewInvoice(inv)}
                          >
                            <Eye className="h-3.5 w-3.5" />
                            <span>View</span>
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={`Download PDF ${inv.invoiceNumber}`}
                            onClick={() => downloadInvoicePDF(inv, state.profile)}
                          >
                            <Download className="h-3.5 w-3.5" />
                          </Button>
                          {inv.status === 'Finalized' && (
                            <>
                              <Button
                                variant="ghost"
                                size="sm"
                                aria-label={`Return invoice ${inv.invoiceNumber}`}
                                onClick={() => setReverseTarget({ invoice: inv, mode: 'RETURN' })}
                              >
                                <RotateCcw className="h-3.5 w-3.5 text-[#D97706]" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                aria-label={`Cancel invoice ${inv.invoiceNumber}`}
                                onClick={() => setReverseTarget({ invoice: inv, mode: 'CANCEL' })}
                              >
                                <XCircle className="h-3.5 w-3.5 text-[#DC2626]" />
                              </Button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Card>
      ) : (
        /* Fast POS Billing Workspace */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start no-print">
          {/* Left Column: Customer + Catalog Picker + Cart */}
          <div className="lg:col-span-8 space-y-5">
            <Card className="p-5">
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-end">
                <div className="sm:col-span-6">
                  <Label htmlFor="pos-customer">Customer</Label>
                  <div className="flex gap-2">
                    <Select
                      id="pos-customer"
                      value={customerId}
                      onChange={(e) => setCustomerId(e.target.value)}
                    >
                      <option value="">Select Customer...</option>
                      {customers.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} ({c.mobile})
                        </option>
                      ))}
                    </Select>
                    <Button
                      type="button"
                      variant="secondary"
                      aria-label="Quick add customer"
                      onClick={() => setQuickCustOpen(true)}
                    >
                      <UserPlus className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
                <div className="sm:col-span-3">
                  <Label htmlFor="pos-type">Invoice Type</Label>
                  <Select
                    id="pos-type"
                    value={invoiceType}
                    onChange={(e) => setInvoiceType(e.target.value as 'GST' | 'NON_GST')}
                  >
                    <option value="GST">GST Tax Invoice</option>
                    <option value="NON_GST">Non-GST Bill</option>
                  </Select>
                </div>
                <div className="sm:col-span-3">
                  <Label htmlFor="pos-date">Invoice Date</Label>
                  <Input
                    id="pos-date"
                    type="date"
                    value={invoiceDate}
                    onChange={(e) => setInvoiceDate(e.target.value)}
                  />
                </div>
              </div>
            </Card>

            {/* Quick Inventory Picker */}
            <Card className="p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="font-display text-sm font-semibold text-[#171717]">
                  Add EV Bikes or Spare Parts from Stock
                </h3>
                <div className="relative w-64">
                  <Search className="h-4 w-4 text-[#737373] absolute left-3 top-1/2 -translate-y-1/2" />
                  <Input
                    aria-label="Search stock to bill"
                    placeholder="Search model, chassis, SKU..."
                    value={itemSearch}
                    onChange={(e) => setItemSearch(e.target.value)}
                    className="pl-9 h-9"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Available EV Bikes */}
                <div>
                  <p className="text-xs font-semibold text-[#525252] mb-2">
                    Available EV Bikes ({availableVehicles.length})
                  </p>
                  <div className="max-h-52 overflow-y-auto divide-y divide-[#F1F5F9] border border-[#E5E7EB] rounded-lg">
                    {availableVehicles.length === 0 ? (
                      <p className="p-4 text-xs text-[#737373] text-center">
                        No matching EV bikes available.
                      </p>
                    ) : (
                      availableVehicles.map((v) => (
                        <button
                          key={v.id}
                          type="button"
                          onClick={() => addBikeToCart(v.id)}
                          className="w-full text-left px-3.5 py-2.5 hover:bg-[#FFF7ED]/70 transition-colors flex items-center justify-between gap-2 cursor-pointer"
                        >
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-[#171717] truncate">
                              {v.brand} {v.model} · {v.variant}
                            </p>
                            <p className="text-[11px] font-mono text-[#737373] truncate">
                              {v.chassisNumber} · {v.colour}
                            </p>
                          </div>
                          <span className="text-xs font-semibold num-cell text-[#F57C00] shrink-0">
                            {formatINR(v.sellingPrice, false)}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                </div>

                {/* Available Spare Parts */}
                <div>
                  <p className="text-xs font-semibold text-[#525252] mb-2">
                    Spare Parts in Stock ({availableParts.length})
                  </p>
                  <div className="max-h-52 overflow-y-auto divide-y divide-[#F1F5F9] border border-[#E5E7EB] rounded-lg">
                    {availableParts.length === 0 ? (
                      <p className="p-4 text-xs text-[#737373] text-center">
                        No spare parts in stock.
                      </p>
                    ) : (
                      availableParts.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => addPartToCart(p.id)}
                          className="w-full text-left px-3.5 py-2.5 hover:bg-[#FFF7ED]/70 transition-colors flex items-center justify-between gap-2 cursor-pointer"
                        >
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-[#171717] truncate">
                              {p.name}
                            </p>
                            <p className="text-[11px] font-mono text-[#737373] truncate">
                              {p.sku} · Stock: {p.availableQty} {p.unit}
                            </p>
                          </div>
                          <span className="text-xs font-semibold num-cell text-[#171717] shrink-0">
                            {formatINR(p.sellingPrice, false)}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </Card>

            {/* Invoice Cart Table */}
            <Card className="overflow-hidden">
              <div className="px-5 py-3.5 border-b border-[#E5E7EB] flex items-center justify-between">
                <h3 className="font-display text-sm font-semibold text-[#171717]">
                  Invoice Line Items ({cart.length})
                </h3>
              </div>
              {cart.length === 0 ? (
                <p className="p-8 text-center text-xs text-[#737373]">
                  Click any EV bike or spare part above to add it to this bill.
                </p>
              ) : (
                <div className="divide-y divide-[#F1F5F9]">
                  {cart.map((line) => (
                    <div
                      key={line.key}
                      className="p-4 grid grid-cols-1 sm:grid-cols-12 gap-3 items-center"
                    >
                      <div className="sm:col-span-5 min-w-0">
                        <p className="text-sm font-medium text-[#171717] truncate">{line.name}</p>
                        <p className="text-[11px] font-mono text-[#737373] truncate">
                          {line.subLabel}
                        </p>
                      </div>
                      <div className="sm:col-span-2">
                        <Label className="mb-1">Qty</Label>
                        <Input
                          type="number"
                          min="1"
                          max={line.availableStock}
                          disabled={line.itemType === 'vehicle'}
                          value={line.quantity}
                          onChange={(e) =>
                            setCart((prev) =>
                              prev.map((c) =>
                                c.key === line.key
                                  ? { ...c, quantity: Math.max(1, Number(e.target.value)) }
                                  : c
                              )
                            )
                          }
                          className="h-9"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <Label className="mb-1">Rate (₹)</Label>
                        <Input
                          type="number"
                          min="1"
                          value={line.unitPrice}
                          onChange={(e) =>
                            setCart((prev) =>
                              prev.map((c) =>
                                c.key === line.key
                                  ? { ...c, unitPrice: Number(e.target.value) }
                                  : c
                              )
                            )
                          }
                          className="h-9"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <Label className="mb-1">Discount (₹)</Label>
                        <Input
                          type="number"
                          min="0"
                          value={line.discount}
                          onChange={(e) =>
                            setCart((prev) =>
                              prev.map((c) =>
                                c.key === line.key
                                  ? { ...c, discount: Number(e.target.value) }
                                  : c
                              )
                            )
                          }
                          className="h-9"
                        />
                      </div>
                      <div className="sm:col-span-1 flex justify-end pt-4">
                        <button
                          type="button"
                          aria-label={`Remove ${line.name}`}
                          onClick={() => setCart((prev) => prev.filter((c) => c.key !== line.key))}
                          className="h-9 w-9 rounded-lg text-[#DC2626] hover:bg-[#FEF2F2] flex items-center justify-center cursor-pointer"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </div>

          {/* Right Column: Totals & Payment Settlement */}
          <Card className="lg:col-span-4 p-6 space-y-5 sticky top-20">
            <h3 className="font-display text-sm font-semibold text-[#171717]">
              Bill Summary &amp; Collection
            </h3>

            <div className="space-y-2 text-xs">
              <div className="flex justify-between text-[#525252]">
                <span>Subtotal</span>
                <span className="num-cell">{formatINR(summary.subtotal)}</span>
              </div>
              {summary.discountTotal > 0 && (
                <div className="flex justify-between text-[#16A34A]">
                  <span>Discount</span>
                  <span className="num-cell">-{formatINR(summary.discountTotal)}</span>
                </div>
              )}
              <div className="flex justify-between text-[#525252]">
                <span>Taxable Value</span>
                <span className="num-cell">{formatINR(summary.taxableTotal)}</span>
              </div>
              {invoiceType === 'GST' && (
                <>
                  {isInterState ? (
                    <div className="flex justify-between text-[#525252]">
                      <span>IGST</span>
                      <span className="num-cell">{formatINR(summary.igst)}</span>
                    </div>
                  ) : (
                    <>
                      <div className="flex justify-between text-[#525252]">
                        <span>CGST</span>
                        <span className="num-cell">{formatINR(summary.cgst)}</span>
                      </div>
                      <div className="flex justify-between text-[#525252]">
                        <span>SGST</span>
                        <span className="num-cell">{formatINR(summary.sgst)}</span>
                      </div>
                    </>
                  )}
                </>
              )}
              <div className="pt-3 border-t border-[#E5E7EB] flex justify-between text-lg font-semibold text-[#171717]">
                <span>Grand Total</span>
                <span className="num-cell">{formatINR(summary.grandTotal)}</span>
              </div>
            </div>

            <div className="pt-4 border-t border-[#E5E7EB] space-y-3">
              <div>
                <Label htmlFor="pos-payment">Payment Mode</Label>
                <Select
                  id="pos-payment"
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                >
                  <option value="Cash">Cash (Full)</option>
                  <option value="Bank">Bank Transfer (Full)</option>
                  <option value="UPI">UPI (Full)</option>
                  <option value="Card">Card (Full)</option>
                  <option value="Credit">Credit (Add to Customer Due)</option>
                  <option value="Partial">Partial Payment (Split / Credit)</option>
                </Select>
              </div>

              {paymentMethod === 'Partial' && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label htmlFor="pos-cash">Cash Received (₹)</Label>
                    <Input
                      id="pos-cash"
                      type="number"
                      min="0"
                      value={paidCash}
                      onChange={(e) => setPaidCash(e.target.value)}
                    />
                  </div>
                  <div>
                    <Label htmlFor="pos-bank">Bank/UPI (₹)</Label>
                    <Input
                      id="pos-bank"
                      type="number"
                      min="0"
                      value={paidBank}
                      onChange={(e) => setPaidBank(e.target.value)}
                    />
                  </div>
                </div>
              )}

              <div>
                <Label htmlFor="pos-notes">Delivery / RTO Note (Optional)</Label>
                <Input
                  id="pos-notes"
                  placeholder="e.g. Delivered with 2 keys & charger"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>
            </div>

            <div className="pt-2 space-y-2">
              <Button
                className="w-full h-11"
                disabled={submitting}
                onClick={() => handleSubmitInvoice('Finalized')}
              >
                {submitting ? 'Finalizing...' : 'Finalize & Generate Invoice'}
              </Button>
              <Button
                variant="secondary"
                className="w-full"
                disabled={submitting}
                onClick={() => handleSubmitInvoice('Draft')}
              >
                Save as Draft
              </Button>
            </div>
          </Card>
        </div>
      )}

      {/* Quick Add Customer Modal */}
      <DialogModal
        open={quickCustOpen}
        onClose={() => setQuickCustOpen(false)}
        title="Add New Customer"
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleQuickAddCustomer} className="space-y-4">
          <div>
            <Label htmlFor="qc-name">Customer Name</Label>
            <Input
              id="qc-name"
              required
              value={quickCust.name}
              onChange={(e) => setQuickCust({ ...quickCust, name: e.target.value })}
            />
          </div>
          <div>
            <Label htmlFor="qc-mobile">Mobile Number</Label>
            <Input
              id="qc-mobile"
              required
              value={quickCust.mobile}
              onChange={(e) => setQuickCust({ ...quickCust, mobile: e.target.value })}
            />
          </div>
          <div>
            <Label htmlFor="qc-addr">Address</Label>
            <Input
              id="qc-addr"
              required
              value={quickCust.address}
              onChange={(e) => setQuickCust({ ...quickCust, address: e.target.value })}
            />
          </div>
          <div>
            <Label htmlFor="qc-gstin">GSTIN (Optional for B2B)</Label>
            <Input
              id="qc-gstin"
              className="font-mono uppercase"
              value={quickCust.gstin}
              onChange={(e) => setQuickCust({ ...quickCust, gstin: e.target.value })}
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E7EB]">
            <Button type="button" variant="secondary" onClick={() => setQuickCustOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              Save Customer
            </Button>
          </div>
        </form>
      </DialogModal>

      {/* Printable GST Invoice Modal */}
      <DialogModal
        open={Boolean(previewInvoice)}
        onClose={() => setPreviewInvoice(null)}
        title={previewInvoice ? `Invoice ${previewInvoice.invoiceNumber}` : 'Invoice'}
        maxWidthClass="max-w-3xl"
      >
        {previewInvoice && (
          <div className="space-y-5">
            <div className="flex justify-end gap-2 no-print">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => downloadInvoicePDF(previewInvoice, state.profile)}
              >
                <Download className="h-4 w-4" />
                <span>Download PDF</span>
              </Button>
              <Button size="sm" onClick={() => window.print()}>
                <Printer className="h-4 w-4" />
                <span>Print Invoice</span>
              </Button>
            </div>

            <div className="print-invoice-sheet border border-[#E5E7EB] rounded-lg p-6 bg-white space-y-5">
              <div className="flex flex-wrap justify-between gap-4 pb-4 border-b border-[#E5E7EB]">
                <div>
                  <h3 className="font-display text-lg font-bold text-[#171717]">
                    {state.profile.businessName}
                  </h3>
                  <p className="text-xs text-[#525252] mt-1">{state.profile.address}</p>
                  <p className="text-xs text-[#737373]">
                    GSTIN: <span className="font-mono text-[#171717]">{state.profile.gstin}</span> ·{' '}
                    {state.profile.mobile}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-sm font-bold text-[#F57C00]">
                    {previewInvoice.invoiceType === 'GST' ? 'TAX INVOICE' : 'BILL OF SUPPLY'}
                  </p>
                  <p className="font-mono text-sm font-semibold text-[#171717] mt-1">
                    {previewInvoice.invoiceNumber}
                  </p>
                  <p className="text-xs text-[#737373] num-cell">
                    Date: {formatDateIN(previewInvoice.invoiceDate)}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4 text-xs">
                <div>
                  <p className="font-semibold text-[#171717]">Billed To</p>
                  <p className="text-sm font-medium text-[#171717] mt-0.5">
                    {previewInvoice.customerName}
                  </p>
                  <p className="text-[#525252]">{previewInvoice.customerAddress}</p>
                  <p className="text-[#737373] font-mono">
                    {previewInvoice.customerMobile}
                    {previewInvoice.customerGstin ? ` · GSTIN: ${previewInvoice.customerGstin}` : ''}
                  </p>
                </div>
                <div className="text-right">
                  <p className="font-semibold text-[#171717]">Settlement</p>
                  <p className="text-[#525252] mt-0.5">
                    Mode: {previewInvoice.paymentMethod} · Status: {previewInvoice.status}
                  </p>
                  <p className="text-[#525252] num-cell">
                    Paid: {formatINR(previewInvoice.paidTotal)} · Due:{' '}
                    {formatINR(previewInvoice.balanceDue)}
                  </p>
                </div>
              </div>

              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-y border-[#E5E7EB] bg-[#F8FAFC] text-[#737373]">
                    <th className="py-2 px-2">Item &amp; Vehicle / SKU Details</th>
                    <th className="py-2 px-2">HSN</th>
                    <th className="py-2 px-2 text-right">Qty</th>
                    <th className="py-2 px-2 text-right">Rate</th>
                    <th className="py-2 px-2 text-right">GST</th>
                    <th className="py-2 px-2 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1F5F9]">
                  {previewInvoice.items.map((item) => (
                    <tr key={item.id}>
                      <td className="py-2.5 px-2">
                        <p className="font-medium text-[#171717]">{item.name}</p>
                        {item.itemType === 'vehicle' ? (
                          <p className="font-mono text-[11px] text-[#737373]">
                            Chassis: {item.skuOrChassis} · Motor: {item.motorNumber} · Battery:{' '}
                            {item.batterySerialNumber}
                          </p>
                        ) : (
                          <p className="font-mono text-[11px] text-[#737373]">
                            SKU: {item.skuOrChassis}
                          </p>
                        )}
                      </td>
                      <td className="py-2.5 px-2 font-mono text-[#525252]">{item.hsnCode}</td>
                      <td className="py-2.5 px-2 text-right num-cell">{item.quantity}</td>
                      <td className="py-2.5 px-2 text-right num-cell">
                        {formatINR(item.unitPrice)}
                      </td>
                      <td className="py-2.5 px-2 text-right num-cell">
                        {previewInvoice.invoiceType === 'GST' ? `${item.gstRate}%` : '0%'}
                      </td>
                      <td className="py-2.5 px-2 text-right num-cell font-medium text-[#171717]">
                        {formatINR(item.lineTotal)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div className="flex justify-end">
                <div className="w-64 space-y-1.5 text-xs">
                  <div className="flex justify-between text-[#525252]">
                    <span>Taxable Value</span>
                    <span className="num-cell">{formatINR(previewInvoice.taxableTotal)}</span>
                  </div>
                  {previewInvoice.invoiceType === 'GST' && (
                    <>
                      {previewInvoice.isInterState ? (
                        <div className="flex justify-between text-[#525252]">
                          <span>IGST</span>
                          <span className="num-cell">{formatINR(previewInvoice.igstTotal)}</span>
                        </div>
                      ) : (
                        <>
                          <div className="flex justify-between text-[#525252]">
                            <span>CGST</span>
                            <span className="num-cell">{formatINR(previewInvoice.cgstTotal)}</span>
                          </div>
                          <div className="flex justify-between text-[#525252]">
                            <span>SGST</span>
                            <span className="num-cell">{formatINR(previewInvoice.sgstTotal)}</span>
                          </div>
                        </>
                      )}
                    </>
                  )}
                  <div className="pt-2 border-t border-[#E5E7EB] flex justify-between text-sm font-bold text-[#171717]">
                    <span>Grand Total</span>
                    <span className="num-cell">{formatINR(previewInvoice.grandTotal)}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </DialogModal>

      {/* Cancel / Return Reversal Modal */}
      <DialogModal
        open={Boolean(reverseTarget)}
        onClose={() => setReverseTarget(null)}
        title={
          reverseTarget?.mode === 'CANCEL'
            ? `Cancel Invoice ${reverseTarget.invoice.invoiceNumber}`
            : `Sales Return / Credit Note (${reverseTarget?.invoice.invoiceNumber || ''})`
        }
        description="Finalized invoices are never deleted. This posts an automated reversal restoring stock, customer balance, and accounts."
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleReverseSubmit} className="space-y-4">
          <div>
            <Label htmlFor="rev-reason">Reason</Label>
            <Input
              id="rev-reason"
              required
              placeholder="e.g. Wrong chassis selected / Customer returned part"
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E7EB]">
            <Button type="button" variant="secondary" onClick={() => setReverseTarget(null)}>
              Close
            </Button>
            <Button type="submit" variant="destructive" disabled={submitting}>
              {submitting ? 'Reversing...' : 'Confirm Reversal'}
            </Button>
          </div>
        </form>
      </DialogModal>
    </div>
  );
}
