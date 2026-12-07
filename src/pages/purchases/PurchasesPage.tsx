import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Plus,
  Trash2,
  RotateCcw,
  FileText,
  Upload,
  Eye,
  Download,
  RefreshCw,
} from 'lucide-react';
import { useErp } from '../../contexts/ErpContext';
import { erpClient } from '../../services/database/client';
import { STOCK_CATEGORIES } from '../../constants';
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
  PaymentMethod,
  PurchaseAttachmentRecord,
  PurchaseRecord,
  SparesParticularItem,
  StockCategory,
} from '../../types';

interface DraftPurchaseLine {
  key: string;
  itemType: 'spare_part' | 'vehicle';
  productCategory: StockCategory;
  sparePartId: string;
  isNewProduct?: boolean;
  newProductSpec?: {
    productCategory: Exclude<StockCategory, 'Electric Vehicles'>;
    name: string;
    sku: string;
    brand: string;
    model: string;
    serialNumber: string;
    description: string;
    category: string;
    unit: 'Piece' | 'Set' | 'Box' | 'Pair' | 'Litre' | 'Meter';
    sellingPrice: number;
    minStock: number;
  };
  quantity: number;
  unitCost: number;
  gstInclusive: boolean;
  discount: number;
  gstRate: number;
  vehicleDetails?: {
    brand: string;
    model: string;
    variant: string;
    colour: string;
    chassisNumber: string;
    motorNumber: string;
    controllerNumber: string;
    batterySerialNumber: string;
    chargerSerialNumber: string;
    sellingPrice: number;
    warrantyMonths: number;
  };
}

export function PurchasesPage() {
  const { state, setStateDirectly, notify } = useErp();
  const [searchParams, setSearchParams] = useSearchParams();
  const [view, setView] = useState<'list' | 'new'>('list');

  // Step 1-3: Purchase Header & PDF Attachment
  const [purchaseCategory, setPurchaseCategory] = useState<StockCategory>('Electric Vehicles');
  const [supplierId, setSupplierId] = useState('');
  const [purchaseDate, setPurchaseDate] = useState(todayISO());
  const [invoiceRef, setInvoiceRef] = useState('');
  const [attachment, setAttachment] = useState<PurchaseAttachmentRecord | undefined>(undefined);
  const [uploadingPdf, setUploadingPdf] = useState(false);

  // Step 4-5: Items, GST Inclusive & EV Spares / Accessories
  const [lines, setLines] = useState<DraftPurchaseLine[]>([]);
  const [sparesCombined, setSparesCombined] = useState('');
  const [sparesGstInclusive, setSparesGstInclusive] = useState(false);
  const [sparesGstRate, setSparesGstRate] = useState('18');
  const [showSparesParticulars, setShowSparesParticulars] = useState(false);
  const [sparesParticulars, setSparesParticulars] = useState<SparesParticularItem[]>([]);

  // Step 6: Charges & Payment
  const [transportCharges, setTransportCharges] = useState('0');
  const [otherCharges, setOtherCharges] = useState('0');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('Cash');
  const [paidCash, setPaidCash] = useState('0');
  const [paidBank, setPaidBank] = useState('0');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Modals: Return + PDF Preview/Replace
  const [returnId, setReturnId] = useState<string | null>(null);
  const [returnReason, setReturnReason] = useState('');
  const [pdfPreviewTarget, setPdfPreviewTarget] = useState<PurchaseRecord | null>(null);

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
    let taxableTotal = 0;
    let discountTotal = 0;
    let gstTotal = 0;
    for (const l of lines) {
      const calc = calculateGstLine({
        unitAmount: l.unitCost,
        quantity: l.quantity,
        discount: l.discount,
        gstRate: l.gstRate,
        gstInclusive: l.gstInclusive,
        isTaxable: true,
      });
      taxableTotal = round2(taxableTotal + calc.taxableAmount);
      discountTotal = round2(discountTotal + calc.discount);
      gstTotal = round2(gstTotal + calc.gstAmount);
    }

    const activeParticulars = sparesParticulars.filter((sp) => sp.particular.trim() && sp.amount > 0);
    const sparesAmt =
      activeParticulars.length > 0
        ? round2(activeParticulars.reduce((s, sp) => s + Number(sp.amount || 0), 0))
        : round2(Number(sparesCombined || 0));

    if (sparesAmt > 0) {
      const spCalc = calculateGstLine({
        unitAmount: sparesAmt,
        quantity: 1,
        gstRate: Number(sparesGstRate || 18),
        gstInclusive: sparesGstInclusive,
        isTaxable: true,
      });
      taxableTotal = round2(taxableTotal + spCalc.taxableAmount);
      gstTotal = round2(gstTotal + spCalc.gstAmount);
    }

    const transport = round2(Number(transportCharges) || 0);
    const other = round2(Number(otherCharges) || 0);
    const grandTotal = round2(taxableTotal + gstTotal + transport + other);
    return { taxableTotal, discountTotal, gstTotal, grandTotal, sparesAmt };
  }, [lines, sparesParticulars, sparesCombined, sparesGstInclusive, sparesGstRate, transportCharges, otherCharges]);

  if (!state) return null;

  const addExistingItemLine = () => {
    const first = spareParts[0];
    setLines((prev) => [
      ...prev,
      {
        key: generateId('ln'),
        itemType: 'spare_part',
        productCategory:
          purchaseCategory === 'Electric Vehicles' ? 'Spare Parts' : purchaseCategory,
        sparePartId: first ? first.id : '',
        isNewProduct: !first,
        newProductSpec: !first
          ? {
              productCategory:
                purchaseCategory === 'Electric Vehicles' ? 'Spare Parts' : purchaseCategory,
              name: '',
              sku: '',
              brand: '',
              model: '',
              serialNumber: '',
              description: '',
              category: purchaseCategory,
              unit: 'Piece',
              sellingPrice: 0,
              minStock: 2,
            }
          : undefined,
        quantity: 1,
        unitCost: first ? first.lastPurchasePrice || first.purchasePrice : 0,
        gstInclusive: false,
        discount: 0,
        gstRate: first ? (first.gstRate === 5 ? 5 : 18) : 18,
      },
    ]);
  };

  const addNewProductLine = (cat: Exclude<StockCategory, 'Electric Vehicles'>) => {
    setLines((prev) => [
      ...prev,
      {
        key: generateId('ln'),
        itemType: 'spare_part',
        productCategory: cat,
        sparePartId: '',
        isNewProduct: true,
        newProductSpec: {
          productCategory: cat,
          name: '',
          sku: `${cat.slice(0, 3).toUpperCase()}-${Date.now().toString().slice(-4)}`,
          brand: 'OEM',
          model: '',
          serialNumber: '',
          description: '',
          category: cat,
          unit: 'Piece',
          sellingPrice: 0,
          minStock: 2,
        },
        quantity: 1,
        unitCost: 0,
        gstInclusive: false,
        discount: 0,
        gstRate: cat === 'Batteries' ? 5 : 18,
      },
    ]);
  };

  const addVehicleLine = () => {
    setLines((prev) => [
      ...prev,
      {
        key: generateId('ln'),
        itemType: 'vehicle',
        productCategory: 'Electric Vehicles',
        sparePartId: '',
        quantity: 1,
        unitCost: 0,
        gstInclusive: false,
        discount: 0,
        gstRate: 5,
        vehicleDetails: {
          brand: '',
          model: '',
          variant: '',
          colour: '',
          chassisNumber: '',
          motorNumber: '',
          controllerNumber: '',
          batterySerialNumber: '',
          chargerSerialNumber: '',
          sellingPrice: 0,
          warrantyMonths: 36,
        },
      },
    ]);
  };

  const handleUploadPdfForNewPurchase = async (file?: File | null) => {
    if (!file) return;
    setUploadingPdf(true);
    try {
      const att = await erpClient.uploadPurchasePdf(file, 'new');
      setAttachment(att);
      notify('success', `Uploaded purchase invoice PDF: ${file.name}`);
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setUploadingPdf(false);
    }
  };

  const handleReplacePdfOnExisting = async (purchase: PurchaseRecord, file?: File | null) => {
    if (!file) return;
    setUploadingPdf(true);
    try {
      const uploaded = await erpClient.uploadPurchasePdf(file, purchase.id);
      const res = (await erpClient.attachOrReplacePurchasePdf(purchase.id, uploaded)) as {
        purchase?: PurchaseRecord;
        state?: BusinessDatabaseState;
      };
      if (res.state) setStateDirectly(res.state);
      if (res.purchase) setPdfPreviewTarget(res.purchase);
      notify('success', `Purchase PDF updated with audit trail (${file.name}).`);
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setUploadingPdf(false);
    }
  };

  const handleSavePurchase = async (status: 'Draft' | 'Finalized') => {
    if (!supplierId) {
      notify('error', 'Please select a supplier.');
      return;
    }
    const activeParticulars = sparesParticulars.filter((sp) => sp.particular.trim() && sp.amount > 0);
    if (lines.length === 0 && totals.sparesAmt <= 0 && activeParticulars.length === 0) {
      notify('error', 'Add at least one item or EV spares/accessories amount.');
      return;
    }

    setSubmitting(true);
    try {
      const res = (await erpClient.createPurchase({
        operationId: generateId('op_pur'),
        purchaseCategory,
        supplierId,
        purchaseDate,
        invoiceRef,
        attachment,
        sparesCombinedAmount: activeParticulars.length === 0 ? Number(sparesCombined || 0) : undefined,
        sparesGstInclusive,
        sparesGstRate: Number(sparesGstRate || 18),
        sparesParticulars: activeParticulars.length > 0 ? activeParticulars : undefined,
        transportCharges: Number(transportCharges || 0),
        otherCharges: Number(otherCharges || 0),
        paymentMethod,
        paidCashAmount: Number(paidCash || 0),
        paidBankAmount: Number(paidBank || 0),
        status,
        notes,
        items: lines.map((l) => ({
          itemType: l.itemType,
          productCategory: l.productCategory,
          sparePartId: l.itemType === 'spare_part' && !l.isNewProduct ? l.sparePartId : undefined,
          newProductSpec: l.isNewProduct ? l.newProductSpec : undefined,
          quantity: Number(l.quantity),
          unitCost: Number(l.unitCost),
          gstInclusive: l.gstInclusive,
          discount: Number(l.discount || 0),
          gstRate: Number(l.gstRate),
          vehicleDetails: l.itemType === 'vehicle' ? l.vehicleDetails : undefined,
        })),
      })) as { state?: BusinessDatabaseState };

      if (res.state) setStateDirectly(res.state);
      notify(
        'success',
        status === 'Finalized'
          ? 'Purchase finalized — stock lots, GST rates, supplier ledger & accounting updated.'
          : 'Draft purchase saved without affecting stock.'
      );
      setLines([]);
      setInvoiceRef('');
      setAttachment(undefined);
      setSparesCombined('');
      setSparesParticulars([]);
      setShowSparesParticulars(false);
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
                  <th className="py-3 px-4">Date &amp; Category</th>
                  <th className="py-3 px-4">Supplier</th>
                  <th className="py-3 px-4">Bill PDF</th>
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
                      No purchases recorded yet. Click &ldquo;Add Purchase&rdquo; to restock.
                    </td>
                  </tr>
                ) : (
                  purchases.map((p) => (
                    <tr key={p.id} className="hover:bg-[#F8FAFC]">
                      <td className="py-3.5 px-5 font-mono text-xs font-medium text-[#171717] whitespace-nowrap">
                        {p.purchaseNumber}
                        {p.invoiceRef && (
                          <span className="block text-[11px] text-[#737373]">
                            Bill: {p.invoiceRef}
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-xs text-[#525252]">
                        <span className="num-cell block">{formatDateIN(p.purchaseDate)}</span>
                        <span className="text-[11px] text-[#737373]">
                          {p.purchaseCategory || `${p.items.length} line(s)`}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-xs font-medium text-[#171717]">
                        {p.supplierName}
                      </td>
                      <td className="py-3.5 px-4 text-xs">
                        {p.attachment ? (
                          <button
                            type="button"
                            onClick={() => setPdfPreviewTarget(p)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-orange-50 text-[#C2410C] font-medium hover:bg-orange-100 cursor-pointer"
                          >
                            <FileText className="h-3.5 w-3.5" />
                            <span>View PDF (v{p.attachment.version})</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setPdfPreviewTarget(p)}
                            className="inline-flex items-center gap-1 text-xs text-[#737373] hover:text-[#171717] cursor-pointer"
                          >
                            <Upload className="h-3.5 w-3.5" />
                            <span>Attach PDF</span>
                          </button>
                        )}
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
                          <Button variant="ghost" size="sm" onClick={() => setReturnId(p.id)}>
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
            {/* Step 1: Purchase Category */}
            <div>
              <Label>1. Select Purchase Category</Label>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 mt-1.5">
                {STOCK_CATEGORIES.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setPurchaseCategory(cat)}
                    className={`px-3 py-2 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                      purchaseCategory === cat
                        ? 'bg-[#FFF7ED] border-[#F57C00] text-[#C2410C]'
                        : 'bg-white border-[#E5E7EB] text-[#525252] hover:bg-[#F8FAFC]'
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>
            </div>

            {/* Step 2 & 3: Supplier, Date, Bill Ref, PDF Upload */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <Label htmlFor="pur-supplier">2. Select Supplier</Label>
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
                  value={invoiceRef}
                  onChange={(e) => setInvoiceRef(e.target.value)}
                />
              </div>
            </div>

            {/* PDF Upload */}
            <div className="p-4 rounded-lg border border-dashed border-[#CBD5E1] bg-[#F8FAFC] flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <FileText className="h-5 w-5 text-[#F57C00]" />
                <div>
                  <p className="text-xs font-semibold text-[#171717]">
                    3. Original Supplier Purchase Invoice PDF
                  </p>
                  <p className="text-[11px] text-[#737373]">
                    {attachment
                      ? `Attached: ${attachment.fileName} (${Math.round(attachment.sizeBytes / 1024)} KB)`
                      : 'Stored securely in Firebase Storage with preview and version audit trail.'}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {attachment && (
                  <a
                    href={attachment.downloadUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-[#E5E7EB] text-xs font-medium text-[#171717] hover:bg-[#F1F5F9]"
                  >
                    <Eye className="h-3.5 w-3.5" />
                    <span>Preview</span>
                  </a>
                )}
                <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-[#E5E7EB] text-xs font-semibold text-[#171717] hover:bg-[#F1F5F9] cursor-pointer">
                  <Upload className="h-3.5 w-3.5 text-[#F57C00]" />
                  <span>{uploadingPdf ? 'Uploading...' : attachment ? 'Replace PDF' : 'Upload PDF'}</span>
                  <input
                    type="file"
                    accept="application/pdf"
                    className="hidden"
                    disabled={uploadingPdf}
                    onChange={(e) => handleUploadPdfForNewPurchase(e.target.files?.[0])}
                  />
                </label>
              </div>
            </div>

            {/* Step 4: Purchased Line Items */}
            <div className="pt-4 border-t border-[#E5E7EB]">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                <h3 className="font-display text-sm font-semibold text-[#171717]">
                  4. Purchased Stock Items &amp; GST Breakup
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" variant="secondary" size="sm" onClick={addVehicleLine}>
                    <Plus className="h-3.5 w-3.5" />
                    <span>Add EV Bike</span>
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => addNewProductLine('Batteries')}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>New Battery</span>
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => addNewProductLine('Chargers')}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>New Charger</span>
                  </Button>
                  <Button type="button" variant="secondary" size="sm" onClick={addExistingItemLine}>
                    <Plus className="h-3.5 w-3.5" />
                    <span>Existing Stock Item</span>
                  </Button>
                </div>
              </div>

              {lines.length === 0 ? (
                <div className="py-8 text-center text-xs text-[#737373] border border-dashed border-[#E5E7EB] rounded-lg">
                  Add EV bikes, batteries, chargers, spare parts, or use the combined EV Spares &amp; Accessories entry below.
                </div>
              ) : (
                <div className="space-y-4">
                  {lines.map((line, idx) => {
                    const calc = calculateGstLine({
                      unitAmount: line.unitCost,
                      quantity: line.quantity,
                      discount: line.discount,
                      gstRate: line.gstRate,
                      gstInclusive: line.gstInclusive,
                      isTaxable: true,
                    });
                    return (
                      <div
                        key={line.key}
                        className="p-4 rounded-lg border border-[#E5E7EB] bg-[#F8FAFC]/60 space-y-3"
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold text-[#171717]">
                            {idx + 1}.{' '}
                            {line.itemType === 'vehicle'
                              ? 'Electric Vehicle Intake'
                              : `${line.productCategory} (${line.isNewProduct ? 'New' : 'Existing Catalog'})`}
                          </span>
                          <button
                            type="button"
                            onClick={() => setLines((prev) => prev.filter((x) => x.key !== line.key))}
                            className="text-xs text-[#DC2626] hover:underline flex items-center gap-1 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" /> Remove
                          </button>
                        </div>

                        {line.itemType === 'spare_part' ? (
                          <div className="space-y-3">
                            {line.isNewProduct && line.newProductSpec ? (
                              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                <div>
                                  <Label>Product Name</Label>
                                  <Input
                                    required
                                    value={line.newProductSpec.name}
                                    onChange={(e) =>
                                      setLines((prev) =>
                                        prev.map((x) =>
                                          x.key === line.key && x.newProductSpec
                                            ? {
                                                ...x,
                                                newProductSpec: {
                                                  ...x.newProductSpec,
                                                  name: e.target.value,
                                                },
                                              }
                                            : x
                                        )
                                      )
                                    }
                                  />
                                </div>
                                <div>
                                  <Label>SKU</Label>
                                  <Input
                                    required
                                    className="font-mono uppercase"
                                    value={line.newProductSpec.sku}
                                    onChange={(e) =>
                                      setLines((prev) =>
                                        prev.map((x) =>
                                          x.key === line.key && x.newProductSpec
                                            ? {
                                                ...x,
                                                newProductSpec: {
                                                  ...x.newProductSpec,
                                                  sku: e.target.value,
                                                },
                                              }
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
                                    required
                                    min="1"
                                    value={line.newProductSpec.sellingPrice || ''}
                                    onChange={(e) =>
                                      setLines((prev) =>
                                        prev.map((x) =>
                                          x.key === line.key && x.newProductSpec
                                            ? {
                                                ...x,
                                                newProductSpec: {
                                                  ...x.newProductSpec,
                                                  sellingPrice: Number(e.target.value),
                                                },
                                              }
                                            : x
                                        )
                                      )
                                    }
                                  />
                                </div>
                              </div>
                            ) : (
                              <div>
                                <Label>Stock Product</Label>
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
                                              gstRate: part ? (part.gstRate === 5 ? 5 : 18) : x.gstRate,
                                            }
                                          : x
                                      )
                                    );
                                  }}
                                >
                                  <option value="">Select Product...</option>
                                  {spareParts.map((sp) => (
                                    <option key={sp.id} value={sp.id}>
                                      {sp.name} ({sp.sku}) · {sp.productCategory || sp.category} · Avail: {sp.availableQty}
                                    </option>
                                  ))}
                                </Select>
                              </div>
                            )}

                            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
                              <div>
                                <Label>Quantity</Label>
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
                              <div>
                                <Label>Unit Cost (₹)</Label>
                                <Input
                                  type="number"
                                  min="0.01"
                                  step="0.01"
                                  value={line.unitCost || ''}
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
                                <Label>GST Percentage</Label>
                                <Select
                                  value={String(line.gstRate)}
                                  onChange={(e) =>
                                    setLines((prev) =>
                                      prev.map((x) =>
                                        x.key === line.key
                                          ? { ...x, gstRate: Number(e.target.value) }
                                          : x
                                      )
                                    )
                                  }
                                >
                                  <option value="5">5% GST</option>
                                  <option value="18">18% GST</option>
                                </Select>
                              </div>
                              <label className="inline-flex items-center gap-2 text-xs font-medium text-[#171717] pb-2 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={line.gstInclusive}
                                  onChange={(e) =>
                                    setLines((prev) =>
                                      prev.map((x) =>
                                        x.key === line.key
                                          ? { ...x, gstInclusive: e.target.checked }
                                          : x
                                      )
                                    )
                                  }
                                  className="accent-[#F57C00]"
                                />
                                <span>Amount inclusive of GST</span>
                              </label>
                            </div>
                          </div>
                        ) : (
                          line.vehicleDetails && (
                            <div className="space-y-3">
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
                                  <Label>Variant</Label>
                                  <Input
                                    value={line.vehicleDetails.variant}
                                    onChange={(e) =>
                                      setLines((prev) =>
                                        prev.map((x) =>
                                          x.key === line.key && x.vehicleDetails
                                            ? {
                                                ...x,
                                                vehicleDetails: {
                                                  ...x.vehicleDetails,
                                                  variant: e.target.value,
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
                                  <Label>Chassis No.</Label>
                                  <Input
                                    className="font-mono uppercase"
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
                                  <Label>Motor No.</Label>
                                  <Input
                                    className="font-mono uppercase"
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
                                  <Label>Controller No.</Label>
                                  <Input
                                    className="font-mono uppercase"
                                    value={line.vehicleDetails.controllerNumber}
                                    onChange={(e) =>
                                      setLines((prev) =>
                                        prev.map((x) =>
                                          x.key === line.key && x.vehicleDetails
                                            ? {
                                                ...x,
                                                vehicleDetails: {
                                                  ...x.vehicleDetails,
                                                  controllerNumber: e.target.value,
                                                },
                                              }
                                            : x
                                        )
                                      )
                                    }
                                  />
                                </div>
                                <div>
                                  <Label>Battery No. (Optional)</Label>
                                  <Input
                                    className="font-mono uppercase"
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
                                  <Label>Charger No. (Optional)</Label>
                                  <Input
                                    className="font-mono uppercase"
                                    value={line.vehicleDetails.chargerSerialNumber}
                                    onChange={(e) =>
                                      setLines((prev) =>
                                        prev.map((x) =>
                                          x.key === line.key && x.vehicleDetails
                                            ? {
                                                ...x,
                                                vehicleDetails: {
                                                  ...x.vehicleDetails,
                                                  chargerSerialNumber: e.target.value,
                                                },
                                              }
                                            : x
                                        )
                                      )
                                    }
                                  />
                                </div>
                                <div>
                                  <Label>Purchase Price (₹)</Label>
                                  <Input
                                    type="number"
                                    value={line.unitCost || ''}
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
                                    value={line.vehicleDetails.sellingPrice || ''}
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
                                  <Select
                                    value={String(line.gstRate)}
                                    onChange={(e) =>
                                      setLines((prev) =>
                                        prev.map((x) =>
                                          x.key === line.key
                                            ? { ...x, gstRate: Number(e.target.value) }
                                            : x
                                        )
                                      )
                                    }
                                  >
                                    <option value="5">5% GST</option>
                                    <option value="18">18% GST</option>
                                  </Select>
                                </div>
                              </div>
                              <label className="inline-flex items-center gap-2 text-xs font-medium text-[#171717] cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={line.gstInclusive}
                                  onChange={(e) =>
                                    setLines((prev) =>
                                      prev.map((x) =>
                                        x.key === line.key
                                          ? { ...x, gstInclusive: e.target.checked }
                                          : x
                                      )
                                    )
                                  }
                                  className="accent-[#F57C00]"
                                />
                                <span>Amount is inclusive of GST</span>
                              </label>
                            </div>
                          )
                        )}

                        <div className="pt-2 border-t border-[#E5E7EB] flex flex-wrap justify-between gap-2 text-[11px] text-[#525252]">
                          <span>Taxable: {formatINR(calc.taxableAmount)}</span>
                          <span>GST ({calc.gstRate}%): {formatINR(calc.gstAmount)}</span>
                          <span className="font-semibold text-[#171717]">
                            Final Line Total: {formatINR(calc.finalAmount)}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Step 5: Simple EV Spares & Accessories Entry (Requirement #5) */}
            <div className="pt-4 border-t border-[#E5E7EB] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-display text-sm font-semibold text-[#171717]">
                    5. EV Spares &amp; Accessories (Combined or Itemized)
                  </h3>
                  <p className="text-[11px] text-[#737373]">
                    Enter a combined accessories amount or itemize particulars. Generic combined amounts do not create individual stock items.
                  </p>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setShowSparesParticulars(true);
                    setSparesParticulars((prev) => [
                      ...prev,
                      { id: generateId('spa'), particular: '', amount: 0, isStockManaged: false },
                    ]);
                  }}
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add Particulars</span>
                </Button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                <div>
                  <Label htmlFor="pur-spares-amt">EV Spares &amp; Accessories Amount (₹)</Label>
                  <Input
                    id="pur-spares-amt"
                    type="number"
                    min="0"
                    disabled={sparesParticulars.some((sp) => sp.particular.trim() && sp.amount > 0)}
                    value={sparesCombined}
                    onChange={(e) => setSparesCombined(e.target.value)}
                  />
                </div>
                <div>
                  <Label htmlFor="pur-spares-gst">GST %</Label>
                  <Select
                    id="pur-spares-gst"
                    value={sparesGstRate}
                    onChange={(e) => setSparesGstRate(e.target.value)}
                  >
                    <option value="5">5% GST</option>
                    <option value="18">18% GST</option>
                  </Select>
                </div>
                <label className="inline-flex items-center gap-2 text-xs font-medium text-[#171717] pb-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={sparesGstInclusive}
                    onChange={(e) => setSparesGstInclusive(e.target.checked)}
                    className="accent-[#F57C00]"
                  />
                  <span>Amount is inclusive of GST</span>
                </label>
              </div>

              {showSparesParticulars && sparesParticulars.length > 0 && (
                <div className="space-y-2 p-3 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB]">
                  {sparesParticulars.map((sp, sIdx) => (
                    <div key={sp.id} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                      <div className="sm:col-span-6">
                        <Input
                          aria-label={`Particular ${sIdx + 1}`}
                          value={sp.particular}
                          onChange={(e) =>
                            setSparesParticulars((prev) =>
                              prev.map((x) =>
                                x.id === sp.id ? { ...x, particular: e.target.value } : x
                              )
                            )
                          }
                        />
                      </div>
                      <div className="sm:col-span-4">
                        <Input
                          type="number"
                          min="0"
                          aria-label={`Amount ${sIdx + 1}`}
                          value={sp.amount || ''}
                          onChange={(e) =>
                            setSparesParticulars((prev) =>
                              prev.map((x) =>
                                x.id === sp.id ? { ...x, amount: Number(e.target.value) } : x
                              )
                            )
                          }
                        />
                      </div>
                      <div className="sm:col-span-2 flex justify-end">
                        <button
                          type="button"
                          onClick={() =>
                            setSparesParticulars((prev) => prev.filter((x) => x.id !== sp.id))
                          }
                          className="text-xs text-[#DC2626] hover:underline cursor-pointer"
                        >
                          Remove
                        </button>
                      </div>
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
          <Card className="lg:col-span-4 p-6 space-y-4 sticky top-20">
            <h3 className="font-display text-sm font-semibold text-[#171717]">
              6. Purchase Summary &amp; Save
            </h3>

            <div className="space-y-2 text-xs">
              <div className="flex justify-between text-[#525252]">
                <span>Taxable Value</span>
                <span className="num-cell">{formatINR(totals.taxableTotal)}</span>
              </div>
              <div className="flex justify-between text-[#525252]">
                <span>Input GST Amount</span>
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
                  <option value="Cash">Cash (Decreases Cash in Hand)</option>
                  <option value="Bank">Bank Transfer (Decreases Bank Balance)</option>
                  <option value="UPI">UPI (Decreases Bank Balance)</option>
                  <option value="Credit">Credit (Pay Later / Supplier Due)</option>
                  <option value="Partial">Partial Payment (Split Cash &amp; Bank)</option>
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
                {submitting ? 'Finalizing...' : 'Save & Finalize Purchase'}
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

      {/* PDF Attachment Preview / Replace Modal */}
      <DialogModal
        open={Boolean(pdfPreviewTarget)}
        onClose={() => setPdfPreviewTarget(null)}
        title={
          pdfPreviewTarget
            ? `Purchase Bill PDF — ${pdfPreviewTarget.purchaseNumber}`
            : 'Purchase Bill PDF'
        }
        description={
          pdfPreviewTarget?.attachment
            ? `${pdfPreviewTarget.attachment.fileName} (Version ${pdfPreviewTarget.attachment.version})`
            : 'No PDF attached yet. Upload supplier purchase invoice PDF below.'
        }
        maxWidthClass="max-w-3xl"
      >
        {pdfPreviewTarget && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {pdfPreviewTarget.attachment && (
                  <a
                    href={`${pdfPreviewTarget.attachment.downloadUrl}${pdfPreviewTarget.attachment.downloadUrl.includes('?') ? '&' : '?'}download=1`}
                    target="_blank"
                    rel="noreferrer"
                    download={pdfPreviewTarget.attachment.fileName}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#F57C00] text-white text-xs font-medium hover:bg-[#EA580C]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Download PDF</span>
                  </a>
                )}
                <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E5E7EB] bg-white text-xs font-medium text-[#171717] hover:bg-[#F8FAFC] cursor-pointer">
                  <RefreshCw className="h-3.5 w-3.5 text-[#F57C00]" />
                  <span>
                    {uploadingPdf
                      ? 'Uploading...'
                      : pdfPreviewTarget.attachment
                      ? 'Replace Attachment'
                      : 'Upload PDF'}
                  </span>
                  <input
                    type="file"
                    accept="application/pdf"
                    className="hidden"
                    disabled={uploadingPdf}
                    onChange={(e) => handleReplacePdfOnExisting(pdfPreviewTarget, e.target.files?.[0])}
                  />
                </label>
              </div>
            </div>

            {pdfPreviewTarget.attachment ? (
              <iframe
                title={`PDF preview ${pdfPreviewTarget.purchaseNumber}`}
                src={pdfPreviewTarget.attachment.downloadUrl}
                className="w-full h-[460px] rounded-lg border border-[#E5E7EB]"
              />
            ) : (
              <div className="py-16 text-center text-xs text-[#737373] border border-dashed border-[#E5E7EB] rounded-lg">
                No supplier PDF attached to this purchase yet.
              </div>
            )}

            {pdfPreviewTarget.attachment?.history &&
              pdfPreviewTarget.attachment.history.length > 0 && (
                <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB] space-y-1.5 text-xs">
                  <p className="font-semibold text-[#171717]">Replacement Audit Trail</p>
                  {pdfPreviewTarget.attachment.history.map((h) => (
                    <p key={h.version} className="text-[#525252]">
                      v{h.version}: {h.fileName} (replaced on{' '}
                      {h.replacedAt ? formatDateIN(h.replacedAt) : '—'} by {h.replacedBy || 'User'})
                    </p>
                  ))}
                </div>
              )}
          </div>
        )}
      </DialogModal>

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
