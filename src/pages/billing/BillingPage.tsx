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
import { amountInWordsINR, formatDateIN, formatINR, generateId, round2, todayISO } from '../../utils/format';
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
        subLabel: `Chassis: ${v.chassisNumber || '—'} · Motor: ${v.motorNumber || '—'} · Cost: ${formatINR(v.totalCost, false)}`,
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
                              {v.chassisNumber ? `${v.chassisNumber} · ${v.colour}` : v.colour}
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
                  <option value="Cash">Cash (Increases Cash Balance)</option>
                  <option value="Bank">Bank Transfer (Increases Bank Balance)</option>
                  <option value="UPI">UPI (Increases Bank Balance)</option>
                  <option value="Card">Card (Increases Bank Balance)</option>
                  <option value="Credit">Credit (Add to Customer Due)</option>
                  <option value="Partial">Partial Payment (Split Cash &amp; Bank)</option>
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
        maxWidthClass="max-w-4xl"
      >
        {previewInvoice && (() => {
          const custGstin = previewInvoice.customerGstin || '';
          const pan = custGstin ? custGstin.slice(2, 12) : '';
          const totalQty = previewInvoice.items.reduce((acc, it) => acc + it.quantity, 0);
          const gstRate = previewInvoice.items[0]?.gstRate || 5;
          const halfRate = (gstRate / 2).toFixed(2);
          const totalTax = previewInvoice.cgstTotal + previewInvoice.sgstTotal + previewInvoice.igstTotal;
          const calcTotal = previewInvoice.taxableTotal + totalTax;
          const diff = Math.round((previewInvoice.grandTotal - calcTotal) * 100) / 100;

          return (
            <div className="space-y-4">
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

              <div className="print-invoice-sheet bg-white text-black font-sans leading-tight text-[11px] p-2">
                <div className="text-center font-bold text-xs tracking-wider mb-1">
                  {previewInvoice.invoiceType === 'GST' ? 'TAX INVOICE' : 'BILL OF SUPPLY'}
                </div>

                <div className="border border-black">
                  {/* Top Header Grid: Left (Seller, Consignee, Buyer) | Right (7 structured rows) */}
                  <div className="flex border-b border-black">
                    {/* Left Column */}
                    <div className="w-1/2 border-r border-black flex flex-col justify-between">
                      {/* Seller */}
                      <div className="p-2 border-b border-black text-[11px]">
                        <div className="font-bold text-xs">{state.profile.businessName || 'Smart Motors'}</div>
                        <div className="text-[10px] text-neutral-800 whitespace-pre-line mt-0.5">
                          {state.profile.address}
                        </div>
                        <div className="text-[10px] mt-1 font-mono">
                          GSTIN/UIN: <span className="font-bold">{state.profile.gstin}</span>
                        </div>
                        <div className="text-[10px]">
                          State Name : {state.profile.state || 'Maharashtra'}, Code : {state.profile.stateCode || '27'}
                        </div>
                      </div>

                      {/* Consignee (Ship to) */}
                      <div className="p-2 border-b border-black text-[11px]">
                        <div className="text-[10px] text-neutral-600">Consignee (Ship to)</div>
                        <div className="font-bold text-xs">{previewInvoice.customerName}</div>
                        {pan && <div className="text-[10px] font-mono">PAN- {pan}</div>}
                        <div className="text-[10px] text-neutral-800 whitespace-pre-line">
                          {previewInvoice.customerAddress}
                        </div>
                        <div className="text-[10px]">PHONE- {previewInvoice.customerMobile}</div>
                        <div className="text-[10px]">
                          State Name : {state.profile.state || 'Maharashtra'}, Code : {state.profile.stateCode || '27'}
                        </div>
                      </div>

                      {/* Buyer (Bill to) */}
                      <div className="p-2 text-[11px]">
                        <div className="text-[10px] text-neutral-600">Buyer (Bill to)</div>
                        <div className="font-bold text-xs">{previewInvoice.customerName}</div>
                        {pan && <div className="text-[10px] font-mono">PAN- {pan}</div>}
                        <div className="text-[10px] text-neutral-800 whitespace-pre-line">
                          {previewInvoice.customerAddress}
                        </div>
                        <div className="text-[10px]">PHONE- {previewInvoice.customerMobile}</div>
                        <div className="text-[10px]">
                          State Name : {state.profile.state || 'Maharashtra'}, Code : {state.profile.stateCode || '27'}
                        </div>
                      </div>
                    </div>

                    {/* Right Column (7 Rows) */}
                    <div className="w-1/2 flex flex-col text-[10px]">
                      {/* Row 1: Invoice No | e-Way Bill No | Dated */}
                      <div className="flex border-b border-black min-h-[36px]">
                        <div className="w-1/3 p-1 border-r border-black flex flex-col justify-between">
                          <span className="text-[9px] text-neutral-600">Invoice No.</span>
                          <span className="font-bold text-[11px] font-mono">{previewInvoice.invoiceNumber}</span>
                        </div>
                        <div className="w-1/3 p-1 border-r border-black flex flex-col justify-between">
                          <span className="text-[9px] text-neutral-600">e-Way Bill No.</span>
                          <span></span>
                        </div>
                        <div className="w-1/3 p-1 flex flex-col justify-between">
                          <span className="text-[9px] text-neutral-600">Dated</span>
                          <span className="font-bold text-[11px]">{formatDateIN(previewInvoice.invoiceDate)}</span>
                        </div>
                      </div>

                      {/* Row 2: Delivery Note | Mode/Terms of Payment */}
                      <div className="flex border-b border-black min-h-[30px]">
                        <div className="w-1/2 p-1 border-r border-black flex flex-col justify-between">
                          <span className="text-[9px] text-neutral-600">Delivery Note</span>
                          <span></span>
                        </div>
                        <div className="w-1/2 p-1 flex flex-col justify-between">
                          <span className="text-[9px] text-neutral-600">Mode/Terms of Payment</span>
                          <span className="font-bold text-[10px]">{previewInvoice.paymentMethod}</span>
                        </div>
                      </div>

                      {/* Row 3: Reference No. & Date. | Other References */}
                      <div className="flex border-b border-black min-h-[36px]">
                        <div className="w-1/2 p-1 border-r border-black flex flex-col justify-between">
                          <span className="text-[9px] text-neutral-600">Reference No. &amp; Date.</span>
                          <span className="font-mono text-[9px] text-neutral-800">
                            {previewInvoice.operationId ? previewInvoice.operationId.slice(0, 16) : ''}
                          </span>
                        </div>
                        <div className="w-1/2 p-1 flex flex-col justify-between">
                          <span className="text-[9px] text-neutral-600">Other References</span>
                          <span className="text-[8.5px] leading-tight font-medium">
                            SERVICE COMPULSORY EVERY 3 MONTHS TO MAINTAIN WARRANTY.
                          </span>
                        </div>
                      </div>

                      {/* Row 4: Buyer's Order No. | Dated */}
                      <div className="flex border-b border-black min-h-[26px]">
                        <div className="w-1/2 p-1 border-r border-black flex flex-col justify-between">
                          <span className="text-[9px] text-neutral-600">Buyer&apos;s Order No.</span>
                          <span></span>
                        </div>
                        <div className="w-1/2 p-1 flex flex-col justify-between">
                          <span className="text-[9px] text-neutral-600">Dated</span>
                          <span></span>
                        </div>
                      </div>

                      {/* Row 5: Dispatch Doc No. | Delivery Note Date */}
                      <div className="flex border-b border-black min-h-[26px]">
                        <div className="w-1/2 p-1 border-r border-black flex flex-col justify-between">
                          <span className="text-[9px] text-neutral-600">Dispatch Doc No.</span>
                          <span></span>
                        </div>
                        <div className="w-1/2 p-1 flex flex-col justify-between">
                          <span className="text-[9px] text-neutral-600">Delivery Note Date</span>
                          <span></span>
                        </div>
                      </div>

                      {/* Row 6: Dispatched through | Destination */}
                      <div className="flex border-b border-black min-h-[26px]">
                        <div className="w-1/2 p-1 border-r border-black flex flex-col justify-between">
                          <span className="text-[9px] text-neutral-600">Dispatched through</span>
                          <span></span>
                        </div>
                        <div className="w-1/2 p-1 flex flex-col justify-between">
                          <span className="text-[9px] text-neutral-600">Destination</span>
                          <span className="font-medium">{state.profile.state || 'Maharashtra'}</span>
                        </div>
                      </div>

                      {/* Row 7: Terms of Delivery */}
                      <div className="p-1 flex flex-col justify-between min-h-[34px]">
                        <span className="text-[9px] text-neutral-600">Terms of Delivery</span>
                        <span className="text-[8.5px] leading-tight font-medium">
                          1 YEAR CHARGER, MOTOR, CONTROLLER WARRANTY. 2+1 YEARS BATTERY WARRANTY.
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Main Table (Items Table with Full Vertical Dividers) */}
                  <table className="w-full border-collapse text-[10px] table-fixed">
                    <thead>
                      <tr className="border-b border-black font-bold text-center bg-neutral-50/50">
                        <th className="w-[5%] py-1.5 px-1 border-r border-black">Sl<br />No.</th>
                        <th className="w-[43%] py-1.5 px-2 border-r border-black text-left">Description of Goods</th>
                        <th className="w-[12%] py-1.5 px-1 border-r border-black text-center">HSN/SAC</th>
                        <th className="w-[10%] py-1.5 px-1 border-r border-black text-right">Quantity</th>
                        <th className="w-[12%] py-1.5 px-1 border-r border-black text-right">Rate</th>
                        <th className="w-[6%] py-1.5 px-1 border-r border-black text-center">per</th>
                        <th className="w-[12%] py-1.5 px-2 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {previewInvoice.items.map((item, idx) => {
                        const baseAmt = item.taxableAmount || item.lineTotal;
                        return (
                          <tr key={item.id} className="align-top">
                            <td className="py-1 px-1 border-r border-black text-center font-bold">{idx + 1}</td>
                            <td className="py-1 px-2 border-r border-black">
                              <div className="font-bold text-[11px]">{item.name}</div>
                              <div className="italic text-[9.5px] text-neutral-800 space-y-0.5 mt-0.5">
                                {item.itemType === 'vehicle' ? (
                                  <>
                                    <div>ELECTRIC TWO WHEELER WITH BATTERY &amp; CHARGER</div>
                                    {item.skuOrChassis && <div>CHASSIS NO.- {item.skuOrChassis}</div>}
                                    {item.motorNumber && <div>MOTOR NO.- {item.motorNumber}</div>}
                                    {item.batterySerialNumber && <div>BATTERY DETAILS- {item.batterySerialNumber}</div>}
                                    <div>CHARGER DETAILS- 60V 10AH OEM CHARGER</div>
                                    <div>NON RTO VEHICLE SPEED LIMIT 25KM</div>
                                  </>
                                ) : (
                                  item.skuOrChassis && <div>SKU / PART NO.- {item.skuOrChassis}</div>
                                )}
                              </div>
                            </td>
                            <td className="py-1 px-1 border-r border-black text-center font-mono">{item.hsnCode || '87112099'}</td>
                            <td className="py-1 px-1 border-r border-black text-right font-bold whitespace-nowrap">{item.quantity} NOS</td>
                            <td className="py-1 px-1 border-r border-black text-right font-mono">{formatINR(item.unitPrice)}</td>
                            <td className="py-1 px-1 border-r border-black text-center">NOS</td>
                            <td className="py-1 px-2 text-right font-bold font-mono">{formatINR(baseAmt)}</td>
                          </tr>
                        );
                      })}

                      {/* In-table Tax Rows */}
                      {previewInvoice.invoiceType === 'GST' && (
                        <>
                          {!previewInvoice.isInterState ? (
                            <>
                              <tr className="align-top">
                                <td className="py-0.5 px-1 border-r border-black"></td>
                                <td className="py-0.5 px-2 border-r border-black text-right font-bold italic">
                                  Outward CGST @ {Number(halfRate).toFixed(1)}%
                                </td>
                                <td className="py-0.5 px-1 border-r border-black"></td>
                                <td className="py-0.5 px-1 border-r border-black"></td>
                                <td className="py-0.5 px-1 border-r border-black text-right font-mono">{halfRate} %</td>
                                <td className="py-0.5 px-1 border-r border-black"></td>
                                <td className="py-0.5 px-2 text-right font-mono font-medium">{formatINR(previewInvoice.cgstTotal)}</td>
                              </tr>
                              <tr className="align-top">
                                <td className="py-0.5 px-1 border-r border-black"></td>
                                <td className="py-0.5 px-2 border-r border-black text-right font-bold italic">
                                  Outward SGST @ {Number(halfRate).toFixed(1)}%
                                </td>
                                <td className="py-0.5 px-1 border-r border-black"></td>
                                <td className="py-0.5 px-1 border-r border-black"></td>
                                <td className="py-0.5 px-1 border-r border-black text-right font-mono">{halfRate} %</td>
                                <td className="py-0.5 px-1 border-r border-black"></td>
                                <td className="py-0.5 px-2 text-right font-mono font-medium">{formatINR(previewInvoice.sgstTotal)}</td>
                              </tr>
                            </>
                          ) : (
                            <tr className="align-top">
                              <td className="py-0.5 px-1 border-r border-black"></td>
                              <td className="py-0.5 px-2 border-r border-black text-right font-bold italic">
                                Outward IGST @ {gstRate.toFixed(1)}%
                              </td>
                              <td className="py-0.5 px-1 border-r border-black"></td>
                              <td className="py-0.5 px-1 border-r border-black"></td>
                              <td className="py-0.5 px-1 border-r border-black text-right font-mono">{gstRate.toFixed(2)} %</td>
                              <td className="py-0.5 px-1 border-r border-black"></td>
                              <td className="py-0.5 px-2 text-right font-mono font-medium">{formatINR(previewInvoice.igstTotal)}</td>
                            </tr>
                          )}
                        </>
                      )}

                      {/* Misc Charges if any */}
                      {Math.abs(diff) > 0.001 && (
                        <tr className="align-top">
                          <td className="py-0.5 px-1 border-r border-black"></td>
                          <td className="py-0.5 px-2 border-r border-black text-right font-bold italic">Misc Charges</td>
                          <td className="py-0.5 px-1 border-r border-black"></td>
                          <td className="py-0.5 px-1 border-r border-black"></td>
                          <td className="py-0.5 px-1 border-r border-black"></td>
                          <td className="py-0.5 px-1 border-r border-black"></td>
                          <td className="py-0.5 px-2 text-right font-mono font-medium">{formatINR(diff)}</td>
                        </tr>
                      )}

                      {/* Total Row */}
                      <tr className="border-t border-black font-bold">
                        <td className="py-1 px-1 border-r border-black"></td>
                        <td className="py-1 px-2 border-r border-black text-right">Total</td>
                        <td className="py-1 px-1 border-r border-black"></td>
                        <td className="py-1 px-1 border-r border-black text-right whitespace-nowrap">{totalQty} NOS</td>
                        <td className="py-1 px-1 border-r border-black"></td>
                        <td className="py-1 px-1 border-r border-black"></td>
                        <td className="py-1 px-2 text-right font-mono text-[11px]">₹ {formatINR(previewInvoice.grandTotal)}</td>
                      </tr>
                    </tbody>
                  </table>

                  {/* Amount Chargeable in words */}
                  <div className="border-t border-black p-1.5 flex justify-between items-start">
                    <div>
                      <div className="text-[9px] text-neutral-600">Amount Chargeable (in words)</div>
                      <div className="font-bold text-[11px] text-black">{amountInWordsINR(previewInvoice.grandTotal)}</div>
                    </div>
                    <div className="text-[9px] italic font-medium">E. &amp; O.E</div>
                  </div>

                  {/* HSN/SAC Tax Summary Table */}
                  <table className="w-full border-t border-black border-collapse text-[9.5px] table-fixed">
                    <thead>
                      <tr className="border-b border-black text-center bg-neutral-50/50">
                        <th rowSpan={2} className="w-[30%] py-1 px-1 border-r border-black text-left">HSN/SAC</th>
                        <th rowSpan={2} className="w-[18%] py-1 px-1 border-r border-black text-right">Taxable Value</th>
                        <th colSpan={2} className="w-[22%] py-0.5 px-1 border-r border-black">CGST</th>
                        <th colSpan={2} className="w-[22%] py-0.5 px-1 border-r border-black">SGST/UTGST</th>
                        <th rowSpan={2} className="w-[18%] py-1 px-1 text-right">Total Tax Amount</th>
                      </tr>
                      <tr className="border-b border-black text-center bg-neutral-50/50">
                        <th className="w-[9%] py-0.5 px-1 border-r border-black text-right">Rate</th>
                        <th className="w-[13%] py-0.5 px-1 border-r border-black text-right">Amount</th>
                        <th className="w-[9%] py-0.5 px-1 border-r border-black text-right">Rate</th>
                        <th className="w-[13%] py-0.5 px-1 border-r border-black text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr className="border-b border-black">
                        <td className="py-1 px-1 border-r border-black font-mono">{previewInvoice.items[0]?.hsnCode || '87112099'}</td>
                        <td className="py-1 px-1 border-r border-black text-right font-mono">{formatINR(previewInvoice.taxableTotal)}</td>
                        <td className="py-1 px-1 border-r border-black text-right font-mono">{halfRate}%</td>
                        <td className="py-1 px-1 border-r border-black text-right font-mono">{formatINR(previewInvoice.cgstTotal)}</td>
                        <td className="py-1 px-1 border-r border-black text-right font-mono">{halfRate}%</td>
                        <td className="py-1 px-1 border-r border-black text-right font-mono">{formatINR(previewInvoice.sgstTotal)}</td>
                        <td className="py-1 px-1 text-right font-mono">{formatINR(totalTax)}</td>
                      </tr>
                      <tr className="font-bold border-b border-black">
                        <td className="py-1 px-1 border-r border-black">Total</td>
                        <td className="py-1 px-1 border-r border-black text-right font-mono">{formatINR(previewInvoice.taxableTotal)}</td>
                        <td className="py-1 px-1 border-r border-black"></td>
                        <td className="py-1 px-1 border-r border-black text-right font-mono">{formatINR(previewInvoice.cgstTotal)}</td>
                        <td className="py-1 px-1 border-r border-black"></td>
                        <td className="py-1 px-1 border-r border-black text-right font-mono">{formatINR(previewInvoice.sgstTotal)}</td>
                        <td className="py-1 px-1 text-right font-mono">{formatINR(totalTax)}</td>
                      </tr>
                    </tbody>
                  </table>

                  {/* Tax Amount in words */}
                  <div className="border-b border-black p-1.5 font-bold text-[10px]">
                    Tax Amount (in words) : {amountInWordsINR(totalTax)}
                  </div>

                  {/* Footer Box: Declaration & Bank Details */}
                  <div className="flex">
                    {/* Declaration */}
                    <div className="w-1/2 border-r border-black p-2 flex flex-col justify-between text-[9.5px]">
                      <div>
                        <div className="font-bold underline">Declaration</div>
                        <p className="mt-1 leading-snug">
                          We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.
                        </p>
                      </div>
                      <div className="mt-2 text-neutral-700 leading-tight">
                        Accounts managed by J B Fin Solutions (Phone- 9422479508)
                        <br />
                        -Streamlining your financial growth
                      </div>
                    </div>

                    {/* Company Bank Details & Signatory */}
                    <div className="w-1/2 p-2 flex flex-col justify-between text-[9.5px]">
                      <div>
                        <div className="font-bold text-[10px]">Company&apos;s Bank Details</div>
                        <div className="grid grid-cols-[100px_1fr] mt-1 gap-y-0.5">
                          <span className="text-neutral-700">Bank Name</span>
                          <span className="font-medium">: Axis Bank Limited</span>
                          <span className="text-neutral-700">A/c No.</span>
                          <span className="font-mono font-medium">: 922020062715589</span>
                          <span className="text-neutral-700">Branch &amp; IFS Code</span>
                          <span className="font-mono font-medium">: ULHASNAGAR 4 NETAJI &amp; UTIB0004255</span>
                        </div>
                      </div>

                      <div className="mt-4 pt-1.5 border-t border-neutral-300">
                        <div className="text-right font-bold text-[10px]">
                          for {state.profile.businessName || 'Smart Motors'}
                        </div>
                        <div className="h-9"></div>
                        <div className="flex justify-between text-[8.5px] text-neutral-700">
                          <span>Prepared by</span>
                          <span>Verified by</span>
                          <span>Authorised Signatory</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Bottom Jurisdiction & Note */}
                <div className="text-center text-[9px] mt-1 space-y-0.5 text-neutral-600">
                  <div>SUBJECT TO {state.profile.state ? state.profile.state.toUpperCase() : 'MAHARASHTRA'} JURISDICTION</div>
                  <div>This is a Computer Generated Invoice</div>
                </div>
              </div>
            </div>
          );
        })()}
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
