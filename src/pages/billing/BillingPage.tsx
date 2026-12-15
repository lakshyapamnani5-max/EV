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
  Shield,
  Edit3,
  CheckCircle2,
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
import {
  amountInWordsINR,
  formatDateIN,
  formatINR,
  generateId,
  round2,
  todayISO,
} from '../../utils/format';
import { calculateGstLine } from '../../utils/gst';
import {
  buildInvoiceDisplayBreakdown,
  downloadInvoicePDF,
  getInvoiceDocumentMeta,
} from '../../utils/pdfInvoice';
import { getNextInvoiceNumberPreview } from '../../services/billing/engine';
import type {
  BusinessDatabaseState,
  InvoiceSeriesType,
  PaymentMethod,
  SaleInvoiceRecord,
  SaleTransactionType,
  SparesParticularItem,
  StockCategory,
} from '../../types';

interface PosCartLine {
  key: string;
  itemType: 'vehicle' | 'spare_part';
  productCategory?: StockCategory;
  itemId: string;
  lotId?: string;
  dealerAssignmentId?: string;
  name: string;
  subLabel: string;
  availableStock: number;
  quantity: number;
  unitPrice: number;
  gstInclusive: boolean;
  discount: number;
  gstRate: number;
  chassisNumber?: string;
  motorNumber?: string;
  controllerNumber?: string;
  batterySerialNumber?: string;
  chargerSerialNumber?: string;
}

type PickerCategoryTab = 'Electric Vehicles' | 'Batteries' | 'Chargers' | 'Spare Parts' | 'Others';

export function BillingPage() {
  const { user, state, setStateDirectly, notify } = useErp();
  const [searchParams, setSearchParams] = useSearchParams();
  const [view, setView] = useState<'list' | 'new'>('list');
  const [search, setSearch] = useState('');

  // POS Header: Invoice Type, Series, Transaction Mode, Invoice Number
  const [customerId, setCustomerId] = useState('');
  const [customerSearch, setCustomerSearch] = useState('');
  const [invoiceType, setInvoiceType] = useState<'GST' | 'NON_GST'>('GST');
  const [nonGstSubSeries, setNonGstSubSeries] = useState<'NON_GST' | 'OWNER_NON_GST'>('NON_GST');
  const [customSeriesId, setCustomSeriesId] = useState('');
  const [transactionType, setTransactionType] = useState<SaleTransactionType>('REGULAR');
  const [customInvoiceNumber, setCustomInvoiceNumber] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(todayISO());

  // Inline Customer Contact / Optional KYC Updates
  const [custEdit, setCustEdit] = useState({
    mobile: '',
    address: '',
    gstin: '',
    aadhaarNumber: '',
    panNumber: '',
  });

  // Payment & Dealer Commission
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('Cash');
  const [paidCash, setPaidCash] = useState('0');
  const [paidBank, setPaidBank] = useState('0');
  const [dealerCommission, setDealerCommission] = useState('0');
  const [notes, setNotes] = useState('');
  const [deliveryNote, setDeliveryNote] = useState('');
  const [deliveryNoteDate, setDeliveryNoteDate] = useState('');
  const [termsOfDelivery, setTermsOfDelivery] = useState('');
  const [deliveryDescription, setDeliveryDescription] = useState('');

  // Product Picker & Cart
  const [pickerCategory, setPickerCategory] = useState<PickerCategoryTab>('Electric Vehicles');
  const [selectedLotsByPart, setSelectedLotsByPart] = useState<Record<string, string>>({});
  const [cart, setCart] = useState<PosCartLine[]>([]);
  const [itemSearch, setItemSearch] = useState('');

  // Section 5: Simple EV Spares / Accessories
  const [sparesCombinedAmount, setSparesCombinedAmount] = useState('');
  const [sparesGstRate, setSparesGstRate] = useState<'5' | '18'>('18');
  const [sparesGstInclusive, setSparesGstInclusive] = useState(false);
  const [showSparesParticulars, setShowSparesParticulars] = useState(false);
  const [sparesParticulars, setSparesParticulars] = useState<SparesParticularItem[]>([]);

  // Section 1: Additional Particulars (Default 3 lines + Add Line button)
  const [additionalParticulars, setAdditionalParticulars] = useState<string[]>(['', '', '']);

  const [submitting, setSubmitting] = useState(false);
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
  const activeOpIdRef = useRef<string>(generateId('op_inv'));

  // Quick Add Customer Modal
  const [quickCustOpen, setQuickCustOpen] = useState(false);
  const [quickCust, setQuickCust] = useState({
    name: '',
    mobile: '',
    address: '',
    gstin: '',
    aadhaarNumber: '',
    panNumber: '',
    category: 'Customer' as 'Customer' | 'Dealer',
  });

  // Preview / Print & Reversal Modals
  const [previewInvoice, setPreviewInvoice] = useState<SaleInvoiceRecord | null>(null);
  const [reverseTarget, setReverseTarget] = useState<{
    invoice: SaleInvoiceRecord;
    mode: 'CANCEL' | 'RETURN';
  } | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<SaleInvoiceRecord | null>(null);
  const [deleteAuth, setDeleteAuth] = useState({ email: '', password: '' });

  const customBillTypes = state?.settings.customBillTypes || [];
  const activeCustomBillType = customBillTypes.find((bt) => bt.id === customSeriesId);
  const effectiveSeries: InvoiceSeriesType = activeCustomBillType
    ? activeCustomBillType.id
    : invoiceType === 'GST'
    ? 'GST'
    : nonGstSubSeries;

  useEffect(() => {
    if (searchParams.get('new') === '1') {
      setView('new');
      setSearchParams({}, { replace: true });
    } else if (searchParams.get('mode') === 'dealer') {
      setView('new');
      setTransactionType('DEALER_APPROVAL');
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    let active = true;
    if (!state || editingDraftId) return;
    erpClient
      .getNextInvoiceNumber(effectiveSeries, state)
      .then((res) => {
        if (active && res.invoiceNumber) {
          setCustomInvoiceNumber(res.invoiceNumber);
        }
      })
      .catch(() => {
        // Fallback silently
      });
    return () => {
      active = false;
    };
  }, [
    editingDraftId,
    effectiveSeries,
    state?.settings.nextGstInvoiceNumber,
    state?.settings.nextNonGstInvoiceNumber,
    state?.settings.nextOwnerNonGstInvoiceNumber,
    state?.settings.seriesCounters,
    state?.settings.customBillTypes,
  ]);

  const partiesForMode = useMemo(() => {
    if (!state) return [];
    const q = customerSearch.trim().toLowerCase();
    return Object.values(state.parties)
      .filter((p) =>
        transactionType === 'DEALER_APPROVAL'
          ? p.category === 'Dealer'
          : p.category === 'Customer' || p.category === 'Both'
      )
      .filter((p) =>
        !q ? true : [p.name, p.mobile, p.gstin || ''].join(' ').toLowerCase().includes(q)
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [state, transactionType, customerSearch]);

  const selectedCustomer = state && customerId ? state.parties[customerId] : undefined;

  useEffect(() => {
    if (selectedCustomer) {
      setCustEdit({
        mobile: selectedCustomer.mobile || '',
        address: selectedCustomer.address || '',
        gstin: selectedCustomer.gstin || '',
        aadhaarNumber: '',
        panNumber: '',
      });
    } else {
      setCustEdit({ mobile: '', address: '', gstin: '', aadhaarNumber: '', panNumber: '' });
    }
  }, [selectedCustomer]);

  const availableVehicles = useMemo(() => {
    if (!state) return [];
    const inCartIds = new Set(cart.filter((c) => c.itemType === 'vehicle').map((c) => c.itemId));
    const q = itemSearch.trim().toLowerCase();
    return Object.values(state.vehicles)
      .filter((v) => v.status === 'Available' && !inCartIds.has(v.id))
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
            ]
              .join(' ')
              .toLowerCase()
              .includes(q)
      );
  }, [state, cart, itemSearch]);

  const availablePartsByCategory = useMemo(() => {
    if (!state) return [];
    const q = itemSearch.trim().toLowerCase();
    return Object.values(state.spareParts)
      .filter((p) => p.status === 'active' && p.availableQty > 0)
      .filter((p) => (p.productCategory || 'Spare Parts') === pickerCategory)
      .filter((p) =>
        !q
          ? true
          : [p.name, p.sku, p.brand, p.category, p.serialNumber]
              .join(' ')
              .toLowerCase()
              .includes(q)
      );
  }, [state, pickerCategory, itemSearch]);

  const activeLotsByItemId = useMemo(() => {
    if (!state) return {};
    const map: Record<string, Array<(typeof state.stockLots)[string]>> = {};
    for (const lot of Object.values(state.stockLots || {})) {
      if (lot.availableQty > 0) {
        if (!map[lot.itemId]) map[lot.itemId] = [];
        map[lot.itemId].push(lot);
      }
    }
    for (const key of Object.keys(map)) {
      map[key].sort((a, b) => b.createdAt - a.createdAt);
    }
    return map;
  }, [state]);

  const dealerHeldAssignments = useMemo(() => {
    if (!state || transactionType !== 'DEALER_APPROVAL' || !customerId) return [];
    const inCartAssignIds = new Set(cart.map((c) => c.dealerAssignmentId).filter(Boolean));
    const q = itemSearch.trim().toLowerCase();
    return Object.values(state.dealerAssignments || {})
      .filter(
        (a) =>
          a.dealerId === customerId &&
          a.remainingQuantity > 0 &&
          !inCartAssignIds.has(a.id)
      )
      .filter((a) =>
        !q
          ? true
          : [a.itemName, a.skuOrChassis, a.assignmentNumber].join(' ').toLowerCase().includes(q)
      );
  }, [state, transactionType, customerId, cart, itemSearch]);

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
              ...(inv.items || []).map((i) => i.skuOrChassis),
            ]
              .join(' ')
              .toLowerCase()
              .includes(q)
      )
      .sort((a, b) => b.createdAt - a.createdAt);
  }, [state, search]);

  const isInterState =
    Boolean(selectedCustomer?.stateCode) &&
    selectedCustomer?.stateCode !== state?.profile.stateCode &&
    invoiceType === 'GST';

  const summary = useMemo(() => {
    let subtotal = 0;
    let discountTotal = 0;
    let taxableTotal = 0;
    let cgst = 0;
    let sgst = 0;
    let igst = 0;
    let gstTotal = 0;

    for (const line of cart) {
      const calc = calculateGstLine({
        unitAmount: line.unitPrice,
        quantity: line.quantity,
        discount: line.discount || 0,
        gstRate: invoiceType === 'GST' ? line.gstRate : 0,
        gstInclusive: line.gstInclusive,
        isTaxable: invoiceType === 'GST',
        isInterState,
      });
      subtotal = round2(subtotal + line.unitPrice * line.quantity);
      discountTotal = round2(discountTotal + calc.discount);
      taxableTotal = round2(taxableTotal + calc.taxableAmount);
      cgst = round2(cgst + calc.cgstAmount);
      sgst = round2(sgst + calc.sgstAmount);
      igst = round2(igst + calc.igstAmount);
      gstTotal = round2(gstTotal + calc.gstAmount);
    }

    const validParticulars = sparesParticulars.filter(
      (p) => p.particular.trim() && Number(p.amount) > 0
    );
    if (showSparesParticulars && validParticulars.length > 0) {
      for (const sp of validParticulars) {
        const calc = calculateGstLine({
          unitAmount: Number(sp.amount),
          quantity: 1,
          discount: 0,
          gstRate: invoiceType === 'GST' ? sp.gstRate ?? Number(sparesGstRate) : 0,
          gstInclusive: sparesGstInclusive,
          isTaxable: invoiceType === 'GST',
          isInterState,
        });
        subtotal = round2(subtotal + Number(sp.amount));
        taxableTotal = round2(taxableTotal + calc.taxableAmount);
        cgst = round2(cgst + calc.cgstAmount);
        sgst = round2(sgst + calc.sgstAmount);
        igst = round2(igst + calc.igstAmount);
        gstTotal = round2(gstTotal + calc.gstAmount);
      }
    } else if (Number(sparesCombinedAmount || 0) > 0) {
      const amt = Number(sparesCombinedAmount);
      const calc = calculateGstLine({
        unitAmount: amt,
        quantity: 1,
        discount: 0,
        gstRate: invoiceType === 'GST' ? Number(sparesGstRate) : 0,
        gstInclusive: sparesGstInclusive,
        isTaxable: invoiceType === 'GST',
        isInterState,
      });
      subtotal = round2(subtotal + amt);
      taxableTotal = round2(taxableTotal + calc.taxableAmount);
      cgst = round2(cgst + calc.cgstAmount);
      sgst = round2(sgst + calc.sgstAmount);
      igst = round2(igst + calc.igstAmount);
      gstTotal = round2(gstTotal + calc.gstAmount);
    }

    const grandTotal = round2(taxableTotal + gstTotal);
    return { subtotal, discountTotal, taxableTotal, cgst, sgst, igst, gstTotal, grandTotal };
  }, [
    cart,
    invoiceType,
    isInterState,
    sparesCombinedAmount,
    sparesGstRate,
    sparesGstInclusive,
    showSparesParticulars,
    sparesParticulars,
  ]);

  if (!state) return null;

  const addBikeToCart = (vehicleId: string, dealerAssignmentId?: string, agreedPrice?: number) => {
    const v = state.vehicles[vehicleId];
    if (!v) return;
    if (dealerAssignmentId) {
      const assign = state.dealerAssignments?.[dealerAssignmentId];
      if (assign && assign.commissionAmount > 0) {
        setDealerCommission((prev) =>
          String(round2(Number(prev || 0) + assign.commissionAmount))
        );
      }
    }
    setCart((prev) => [
      ...prev,
      {
        key: generateId('line'),
        itemType: 'vehicle',
        productCategory: 'Electric Vehicles',
        itemId: v.id,
        dealerAssignmentId,
        name: `${v.brand} ${v.model} ${v.variant} (${v.colour})`,
        subLabel: `Chassis: ${v.chassisNumber || 'Required'}`,
        availableStock: 1,
        quantity: 1,
        unitPrice: agreedPrice && agreedPrice > 0 ? agreedPrice : v.sellingPrice || v.totalCost,
        gstInclusive: Boolean(v.gstInclusive),
        discount: 0,
        gstRate: v.gstRate || 5,
        chassisNumber: v.chassisNumber || '',
        motorNumber: v.motorNumber || '',
        controllerNumber: v.controllerNumber || '',
        batterySerialNumber: v.batterySerialNumber || '',
        chargerSerialNumber: v.chargerSerialNumber || '',
      },
    ]);
  };

  const addPartToCart = (
    partId: string,
    lotId?: string,
    dealerAssignmentId?: string,
    agreedPrice?: number,
    maxQty?: number
  ) => {
    const p = state.spareParts[partId];
    if (!p) return;
    const lots = activeLotsByItemId[partId] || [];
    const chosenLot = lotId
      ? lots.find((l) => l.id === lotId)
      : lots.find((l) => l.id === selectedLotsByPart[partId]) || lots[0];

    const effectiveGstRate = chosenLot ? chosenLot.gstRate : p.gstRate;
    const lineKey = dealerAssignmentId
      ? `${partId}::${dealerAssignmentId}`
      : chosenLot
      ? `${partId}::${chosenLot.id}`
      : partId;

    const existing = cart.find((c) => c.key === lineKey);
    if (existing) {
      setCart((prev) =>
        prev.map((c) =>
          c.key === lineKey
            ? { ...c, quantity: Math.min(c.availableStock, c.quantity + 1) }
            : c
        )
      );
      return;
    }

    const stockLimit = maxQty ?? (chosenLot ? chosenLot.availableQty : p.availableQty);

    setCart((prev) => [
      ...prev,
      {
        key: lineKey,
        itemType: 'spare_part',
        productCategory: p.productCategory || 'Spare Parts',
        itemId: p.id,
        lotId: chosenLot?.id,
        dealerAssignmentId,
        name: p.name,
        subLabel: `${p.sku}${
          chosenLot
            ? ` · Lot ${chosenLot.purchaseNumber || chosenLot.id.slice(-6)} (${chosenLot.gstRate}% GST)`
            : ''
        }`,
        availableStock: stockLimit,
        quantity: 1,
        unitPrice:
          agreedPrice && agreedPrice > 0
            ? agreedPrice
            : p.sellingPrice > 0
            ? p.sellingPrice
            : chosenLot
            ? chosenLot.purchasePrice
            : p.purchasePrice,
        gstInclusive: false,
        discount: 0,
        gstRate: effectiveGstRate || 18,
      },
    ]);
  };

  const updateCartLine = (key: string, patch: Partial<PosCartLine>) => {
    setCart((prev) => prev.map((c) => (c.key === key ? { ...c, ...patch } : c)));
  };

  const removeCartLine = (key: string) => {
    setCart((prev) => prev.filter((c) => c.key !== key));
  };

  const handleQuickAddCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = (await erpClient.createParty({
        name: quickCust.name,
        category: quickCust.category,
        mobile: quickCust.mobile,
        address: quickCust.address,
        gstin: quickCust.gstin,
        aadhaarNumber: quickCust.aadhaarNumber || undefined,
        panNumber: quickCust.panNumber || undefined,
        state: state.profile.state,
        stateCode: state.profile.stateCode,
      })) as { party?: { id: string }; state?: BusinessDatabaseState };
      if (res.state) setStateDirectly(res.state);
      if (res.party?.id) setCustomerId(res.party.id);
      notify('success', `${quickCust.category} added & selected.`);
      setQuickCustOpen(false);
      setQuickCust({
        name: '',
        mobile: '',
        address: '',
        gstin: '',
        aadhaarNumber: '',
        panNumber: '',
        category: 'Customer',
      });
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const resetPosForm = () => {
    setEditingDraftId(null);
    setCustomerId('');
    setCustomerSearch('');
    setInvoiceType('GST');
    setNonGstSubSeries('NON_GST');
    setCustomSeriesId('');
    setTransactionType('REGULAR');
    setCustomInvoiceNumber(
      state ? getNextInvoiceNumberPreview(state, 'GST') : ''
    );
    setInvoiceDate(todayISO());
    setPaymentMethod('Cash');
    setPaidCash('0');
    setPaidBank('0');
    setDealerCommission('0');
    setNotes('');
    setDeliveryNote('');
    setDeliveryNoteDate('');
    setTermsOfDelivery('');
    setDeliveryDescription('');
    setCart([]);
    setSparesCombinedAmount('');
    setSparesGstRate('18');
    setSparesGstInclusive(false);
    setShowSparesParticulars(false);
    setSparesParticulars([]);
    setAdditionalParticulars([state?.profile.defaultWarrantyText || '', '', '']);
    activeOpIdRef.current = generateId('op_inv');
  };

  const handleResumeDraft = (inv: SaleInvoiceRecord) => {
    if (inv.status !== 'Draft' && inv.status !== 'Finalized') {
      notify('error', 'Cancelled or returned invoices cannot be edited.');
      return;
    }
    setEditingDraftId(inv.status === 'Draft' ? inv.id : null);
    setCustomerId(inv.customerId);
    setCustomerSearch('');
    setInvoiceType(inv.invoiceType);
    const matchedCustom = (state?.settings.customBillTypes || []).find(
      (bt) => bt.id === inv.invoiceSeries
    );
    setCustomSeriesId(matchedCustom ? matchedCustom.id : '');
    setNonGstSubSeries(inv.invoiceSeries === 'OWNER_NON_GST' ? 'OWNER_NON_GST' : 'NON_GST');
    setTransactionType(inv.transactionType || 'REGULAR');
    setCustomInvoiceNumber(inv.invoiceNumberOverridden ? inv.invoiceNumber : '');
    setInvoiceDate(inv.invoiceDate || todayISO());
    setPaymentMethod(inv.paymentMethod || 'Cash');
    setPaidCash(String(inv.paidCashAmount || 0));
    setPaidBank(String(inv.paidBankAmount || 0));
    setDealerCommission(String(inv.dealerCommission || 0));
    setNotes(inv.notes || '');
    setDeliveryNote(inv.deliveryNote || '');
    setDeliveryNoteDate(inv.deliveryNoteDate || '');
    setTermsOfDelivery(inv.termsOfDelivery || '');
    setDeliveryDescription(inv.deliveryDescription || '');
    setCart(
      (inv.items || []).map((line) => {
        if (line.itemType === 'vehicle') {
          const v = state?.vehicles[line.itemId];
          return {
            key: line.dealerAssignmentId ? `${line.itemId}::${line.dealerAssignmentId}` : line.itemId,
            itemType: 'vehicle',
            productCategory: 'Electric Vehicles',
            itemId: line.itemId,
            dealerAssignmentId: line.dealerAssignmentId,
            name: line.name,
            subLabel: `${line.skuOrChassis || v?.model || line.itemId} · ${line.gstRate}% GST`,
            availableStock: 1,
            quantity: 1,
            unitPrice: line.unitPrice,
            gstInclusive: Boolean(line.gstInclusive),
            discount: line.discount || 0,
            gstRate: line.gstRate,
            chassisNumber: line.skuOrChassis || v?.chassisNumber || '',
            motorNumber: line.motorNumber || v?.motorNumber || '',
            controllerNumber: line.controllerNumber || v?.controllerNumber || '',
            batterySerialNumber: line.batterySerialNumber || v?.batterySerialNumber || '',
            chargerSerialNumber: line.chargerSerialNumber || v?.chargerSerialNumber || '',
          };
        }
        const p = state?.spareParts[line.itemId];
        const lot = line.lotId ? state?.stockLots?.[line.lotId] : undefined;
        return {
          key: line.dealerAssignmentId
            ? `${line.itemId}::${line.dealerAssignmentId}`
            : line.lotId
            ? `${line.itemId}::${line.lotId}`
            : line.itemId,
          itemType: 'spare_part',
          productCategory: line.productCategory || p?.productCategory || 'Spare Parts',
          itemId: line.itemId,
          lotId: line.lotId,
          dealerAssignmentId: line.dealerAssignmentId,
          name: line.name,
          subLabel: `${line.skuOrChassis || p?.sku || ''}${
            lot ? ` · Lot ${lot.purchaseNumber || lot.id.slice(-6)} (${lot.gstRate}% GST)` : ''
          }`,
          availableStock: lot ? lot.availableQty : p?.availableQty ?? line.quantity,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          gstInclusive: Boolean(line.gstInclusive),
          discount: line.discount || 0,
          gstRate: line.gstRate,
        };
      })
    );
    if (inv.sparesParticulars && inv.sparesParticulars.length > 0) {
      setShowSparesParticulars(true);
      setSparesParticulars(inv.sparesParticulars);
      setSparesCombinedAmount('');
    } else {
      setShowSparesParticulars(false);
      setSparesParticulars([]);
      setSparesCombinedAmount(inv.sparesCombinedAmount ? String(inv.sparesCombinedAmount) : '');
    }
    setSparesGstRate((String(inv.sparesGstRate || 18) === '5' ? '5' : '18') as '5' | '18');
    setSparesGstInclusive(Boolean(inv.sparesGstInclusive));
    const savedAdd = inv.additionalParticulars || [];
    setAdditionalParticulars(
      savedAdd.length >= 3 ? savedAdd : [...savedAdd, ...Array(3 - savedAdd.length).fill('')]
    );
    activeOpIdRef.current = generateId('op_inv');
    setView('new');
  };

  const handleQuickFinalizeDraft = async (inv: SaleInvoiceRecord) => {
    if (inv.status !== 'Draft') {
      notify('error', 'Only Draft invoices can be finalized.');
      return;
    }
    for (const item of inv.items) {
      if (item.itemType === 'vehicle') {
        const v = state?.vehicles[item.itemId];
        const ch = item.skuOrChassis || v?.chassisNumber;
        const mo = item.motorNumber || v?.motorNumber;
        const co = item.controllerNumber || v?.controllerNumber;
        if (!ch?.trim() || !mo?.trim() || !co?.trim()) {
          notify(
            'error',
            `Mandatory vehicle numbers (Chassis, Motor, Controller) missing on ${item.name}. Opening draft for editing.`
          );
          handleResumeDraft(inv);
          return;
        }
      }
    }
    setSubmitting(true);
    try {
      const res = (await erpClient.createSale({
        operationId: generateId('op_fin'),
        draftId: inv.id,
        customerId: inv.customerId,
        invoiceType: inv.invoiceType,
        invoiceSeries: inv.invoiceSeries,
        transactionType: inv.transactionType,
        customInvoiceNumber: inv.invoiceNumberOverridden ? inv.invoiceNumber : undefined,
        invoiceDate: inv.invoiceDate,
        paymentMethod: inv.paymentMethod,
        paidCashAmount: inv.paidCashAmount,
        paidBankAmount: inv.paidBankAmount,
        dealerCommission: inv.dealerCommission || 0,
        status: 'Finalized',
        additionalParticulars: inv.additionalParticulars,
        sparesCombinedAmount: inv.sparesParticulars?.length ? undefined : inv.sparesCombinedAmount,
        sparesGstRate: inv.sparesGstRate,
        sparesGstInclusive: inv.sparesGstInclusive,
        sparesParticulars: inv.sparesParticulars,
        notes: inv.notes,
        items: (inv.items || []).map((it) => ({
          itemType: it.itemType,
          itemId: it.itemId,
          lotId: it.lotId,
          dealerAssignmentId: it.dealerAssignmentId,
          quantity: it.quantity,
          unitPrice: it.unitPrice,
          gstInclusive: it.gstInclusive,
          discount: it.discount,
          chassisNumber: it.itemType === 'vehicle' ? it.skuOrChassis : undefined,
          motorNumber: it.motorNumber,
          controllerNumber: it.controllerNumber,
          batterySerialNumber: it.batterySerialNumber,
          chargerSerialNumber: it.chargerSerialNumber,
        })),
      })) as { invoice?: SaleInvoiceRecord; state?: BusinessDatabaseState };
      if (res.state) setStateDirectly(res.state);
      notify('success', `Draft finalized as ${res.invoice?.invoiceNumber || ''} — stock, ledger & accounts updated.`);
      if (res.invoice) setPreviewInvoice(res.invoice);
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitInvoice = async (status: 'Draft' | 'Finalized') => {
    if (!customerId) {
      notify(
        'error',
        `Please select or add a ${transactionType === 'DEALER_APPROVAL' ? 'dealer' : 'customer'} first.`
      );
      return;
    }
    const validParticulars = sparesParticulars.filter(
      (p) => p.particular.trim() && Number(p.amount) > 0
    );
    const hasSpares =
      (showSparesParticulars && validParticulars.length > 0) ||
      Number(sparesCombinedAmount || 0) > 0;

    if (cart.length === 0 && !hasSpares) {
      notify('error', 'Add at least one EV product or spares amount to the invoice.');
      return;
    }

    if (status === 'Finalized') {
      for (const line of cart) {
        if (line.itemType === 'vehicle') {
          if (
            !line.chassisNumber?.trim() ||
            !line.motorNumber?.trim() ||
            !line.controllerNumber?.trim()
          ) {
            notify(
              'error',
              `Chassis Number, Motor Number, and Controller Number are mandatory for ${line.name}.`
            );
            return;
          }
        }
      }
    }

    setSubmitting(true);
    try {
      const cleanedAdditional = additionalParticulars.map((s) => s.trim()).filter(Boolean);
      const hasCustEdits =
        selectedCustomer &&
        (custEdit.mobile !== selectedCustomer.mobile ||
          custEdit.address !== selectedCustomer.address ||
          custEdit.gstin !== (selectedCustomer.gstin || '') ||
          custEdit.aadhaarNumber.trim() !== '' ||
          custEdit.panNumber.trim() !== '');

      const res = (await erpClient.createSale({
        operationId: activeOpIdRef.current,
        draftId: editingDraftId || undefined,
        customerId,
        invoiceType,
        invoiceSeries: effectiveSeries,
        transactionType,
        customInvoiceNumber: customInvoiceNumber.trim() || undefined,
        invoiceDate,
        paymentMethod,
        paidCashAmount: Number(paidCash || 0),
        paidBankAmount: Number(paidBank || 0),
        dealerCommission:
          transactionType === 'DEALER_APPROVAL' ? Number(dealerCommission || 0) : 0,
        status,
        additionalParticulars: cleanedAdditional,
        sparesCombinedAmount:
          !showSparesParticulars && Number(sparesCombinedAmount || 0) > 0
            ? Number(sparesCombinedAmount)
            : undefined,
        sparesGstRate: Number(sparesGstRate),
        sparesGstInclusive,
        sparesParticulars:
          showSparesParticulars && validParticulars.length > 0 ? validParticulars : undefined,
        customerUpdates: hasCustEdits
          ? {
              mobile: custEdit.mobile,
              address: custEdit.address,
              gstin: custEdit.gstin,
              aadhaarNumber: custEdit.aadhaarNumber.trim() || undefined,
              panNumber: custEdit.panNumber.trim() || undefined,
            }
          : undefined,
        notes,
        deliveryNote: deliveryNote.trim() || undefined,
        deliveryNoteDate: deliveryNoteDate.trim() || undefined,
        termsOfDelivery: termsOfDelivery.trim() || undefined,
        deliveryDescription: deliveryDescription.trim() || undefined,
        items: cart.map((c) => ({
          itemType: c.itemType,
          itemId: c.itemId,
          lotId: c.lotId,
          dealerAssignmentId: c.dealerAssignmentId,
          quantity: Number(c.quantity),
          unitPrice: Number(c.unitPrice),
          gstInclusive: c.gstInclusive,
          discount: Number(c.discount || 0),
          chassisNumber: c.chassisNumber?.trim() || undefined,
          motorNumber: c.motorNumber?.trim() || undefined,
          controllerNumber: c.controllerNumber?.trim() || undefined,
          batterySerialNumber: c.batterySerialNumber?.trim() || undefined,
          chargerSerialNumber: c.chargerSerialNumber?.trim() || undefined,
        })),
      })) as { invoice?: SaleInvoiceRecord; state?: BusinessDatabaseState };

      if (res.state) setStateDirectly(res.state);
      activeOpIdRef.current = generateId('op_inv');
      notify(
        'success',
        status === 'Finalized'
          ? `Invoice ${res.invoice?.invoiceNumber || ''} finalized — stock, ledger & accounts updated.`
          : editingDraftId
          ? `Draft ${res.invoice?.invoiceNumber || ''} updated.`
          : 'Draft invoice saved.'
      );
      resetPosForm();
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

  const handleDeleteInvoiceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deleteTarget) return;
    setSubmitting(true);
    try {
      const res = (await erpClient.deleteSale({
        invoiceId: deleteTarget.id,
        ownerEmail: deleteAuth.email,
        ownerPassword: deleteAuth.password,
      })) as { state?: BusinessDatabaseState };
      if (res.state) setStateDirectly(res.state);
      notify('success', `Bill ${deleteTarget.invoiceNumber} and its amounts/stock impact deleted.`);
      setDeleteTarget(null);
      setDeleteAuth({ email: '', password: '' });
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
          onChange={(nextView) => {
            if (nextView === 'list') {
              setEditingDraftId(null);
            } else if (nextView === 'new' && !editingDraftId) {
              resetPosForm();
            }
            setView(nextView);
          }}
          tabs={[
            { id: 'list', label: 'All Invoices', count: invoices.length },
            { id: 'new', label: editingDraftId ? 'Edit Draft Invoice' : 'POS New Invoice' },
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
            <Button
              onClick={() => {
                resetPosForm();
                setView('new');
              }}
            >
              <Plus className="h-4 w-4" />
              <span>New Invoice</span>
            </Button>
          </div>
        )}
      </div>

      {/* Invoices List */}
      {view === 'list' && (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-xs font-medium text-[#737373]">
                  <th className="py-3 px-5">Invoice #</th>
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4">Customer / Dealer</th>
                  <th className="py-3 px-4">Items &amp; Series</th>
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
                      No invoices yet. Click New Invoice to start billing.
                    </td>
                  </tr>
                ) : (
                  invoices.map((inv) => (
                    <tr key={inv.id} className="hover:bg-[#F8FAFC]">
                      <td className="py-3.5 px-5 font-mono text-xs font-semibold text-[#171717]">
                        {inv.invoiceNumber}
                      </td>
                      <td className="py-3.5 px-4 text-xs text-[#737373] num-cell">
                        {formatDateIN(inv.invoiceDate)}
                      </td>
                      <td className="py-3.5 px-4">
                        <p className="font-medium text-[#171717]">{inv.customerName}</p>
                        <p className="text-xs text-[#737373]">{inv.customerMobile}</p>
                      </td>
                      <td className="py-3.5 px-4 text-xs text-[#525252]">
                        <p className="truncate max-w-xs">
                          {(inv.items || []).map((i) => `${i.name} (${i.quantity})`).join(', ') ||
                            'EV Spares / Accessories'}
                        </p>
                        <p className="text-[11px] text-[#737373]">
                          {inv.customBillTypeName
                            ? `${inv.customBillTypeName} (${inv.invoiceType})`
                            : inv.invoiceSeries === 'OWNER_NON_GST'
                            ? 'Owner Non-GST'
                            : inv.invoiceType}{' '}
                          {inv.transactionType === 'DEALER_APPROVAL' ? '· Dealer' : ''} ·{' '}
                          {inv.paymentMethod}
                        </p>
                      </td>
                      <td className="py-3.5 px-4 text-right font-semibold num-cell text-[#171717]">
                        {formatINR(inv.grandTotal)}
                      </td>
                      <td className="py-3.5 px-4 text-right num-cell font-medium">
                        {inv.status === 'Cancelled' || inv.status === 'Returned' ? (
                          <span className="text-xs text-[#737373]">Reversed</span>
                        ) : inv.status === 'Draft' ? (
                          <div className="space-y-0.5">
                            <span className="text-[#D97706] block">
                              {formatINR(
                                Math.max(
                                  0,
                                  round2(
                                    inv.grandTotal -
                                      (inv.dealerCommission || 0) -
                                      (inv.paidTotal || 0)
                                  )
                                )
                              )}
                            </span>
                            <span className="text-[10px] font-normal text-[#737373] block">
                              {(inv.paidTotal || 0) <= 0.01
                                ? 'Unpaid (₹0 paid)'
                                : `Adv: ${formatINR(inv.paidTotal)}`}
                            </span>
                          </div>
                        ) : inv.balanceDue > 0.01 ? (
                          <span className="text-[#D97706]">{formatINR(inv.balanceDue)}</span>
                        ) : (inv.paidTotal || 0) > 0.01 ||
                          round2(inv.grandTotal - (inv.dealerCommission || 0)) <= 0.01 ? (
                          <span className="text-[#16A34A]">Paid</span>
                        ) : (
                          <span className="text-[#D97706]">
                            {formatINR(round2(inv.grandTotal - (inv.dealerCommission || 0)))}
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-xs font-medium text-[#525252]">
                        <div className="space-y-0.5">
                          <span
                            className={
                              inv.status === 'Draft'
                                ? 'inline-flex items-center px-2 py-0.5 rounded bg-[#FFF7ED] text-[#C2410C] border border-[#FED7AA] text-[11px] font-semibold'
                                : inv.status === 'Finalized'
                                ? 'inline-flex items-center px-2 py-0.5 rounded bg-[#F0FDF4] text-[#15803D] text-[11px] font-semibold'
                                : 'inline-flex items-center px-2 py-0.5 rounded bg-[#FEF2F2] text-[#B91C1C] text-[11px] font-semibold'
                            }
                          >
                            {inv.status}
                          </span>
                          <span className="block text-[10px] text-[#737373]">
                            {inv.status === 'Draft'
                              ? (inv.paidTotal || 0) > 0.01
                                ? 'Partial Recorded'
                                : 'Unpaid Draft'
                              : inv.status === 'Finalized'
                              ? inv.balanceDue > 0.01
                                ? (inv.paidTotal || 0) > 0.01
                                  ? 'Partially Paid'
                                  : 'Unpaid / Credit'
                                : 'Paid'
                              : inv.status}
                          </span>
                        </div>
                      </td>
                      <td className="py-3.5 px-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          {inv.status === 'Draft' && (
                            <>
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => handleResumeDraft(inv)}
                                title="Edit / Resume Draft"
                              >
                                <Edit3 className="h-3.5 w-3.5" />
                                <span>Edit</span>
                              </Button>
                              <Button
                                variant="default"
                                size="sm"
                                disabled={submitting}
                                onClick={() => handleQuickFinalizeDraft(inv)}
                                title="Finalize Draft"
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                <span>Finalize</span>
                              </Button>
                            </>
                          )}
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setPreviewInvoice(inv)}
                            title="Preview / Print"
                          >
                            <Eye className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => downloadInvoicePDF(inv, state.profile)}
                            title="Download PDF"
                          >
                            <Download className="h-4 w-4" />
                          </Button>
                          {inv.status === 'Finalized' && (
                            <>
                              <Button
                                variant="ghost"
                                size="sm"
                                title="Edit / Copy into POS"
                                onClick={() => handleResumeDraft(inv)}
                              >
                                <Edit3 className="h-3.5 w-3.5 text-[#525252]" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                title="Sales Return / Credit Note"
                                onClick={() => setReverseTarget({ invoice: inv, mode: 'RETURN' })}
                              >
                                <RotateCcw className="h-3.5 w-3.5 text-[#D97706]" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                title="Cancel Invoice (Reversal)"
                                onClick={() => setReverseTarget({ invoice: inv, mode: 'CANCEL' })}
                              >
                                <XCircle className="h-3.5 w-3.5 text-[#DC2626]" />
                              </Button>
                            </>
                          )}
                          <Button
                            variant="ghost"
                            size="sm"
                            title="Delete Bill (Owner Password Protected)"
                            onClick={() => {
                              setDeleteTarget(inv);
                              setDeleteAuth({ email: user?.email || '', password: '' });
                            }}
                          >
                            <Trash2 className="h-3.5 w-3.5 text-[#DC2626]" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* POS New Invoice Builder */}
      {view === 'new' && (
        <div className="space-y-4">
          {editingDraftId && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-xl bg-[#FFF7ED] border border-[#FED7AA] text-xs text-[#9A3412]">
              <span>
                <strong>Editing Draft:</strong> {state.sales[editingDraftId]?.invoiceNumber || editingDraftId} —
                Saving updates this draft in place without consuming a finalized invoice number.
              </span>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={resetPosForm}
              >
                Cancel Edit (Start Blank)
              </Button>
            </div>
          )}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {/* Left 7 Columns: Customer, Product Picker & Spares */}
          <div className="xl:col-span-7 space-y-5">
            {/* Step 1: Invoice Type, Series, Transaction Type & Customer */}
            <Card className="p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#F1F5F9]">
                <div className="flex flex-wrap items-center gap-2">
                  <SegmentedTabs
                    value={transactionType}
                    onChange={(m) => {
                      setTransactionType(m);
                      setCustomerId('');
                      setCart([]);
                    }}
                    tabs={[
                      { id: 'REGULAR', label: 'Regular Customer Sale' },
                      { id: 'DEALER_APPROVAL', label: 'Dealer / Approval Sale' },
                    ]}
                  />
                  <SegmentedTabs
                    value={activeCustomBillType ? activeCustomBillType.id : invoiceType}
                    onChange={(val) => {
                      if (val === 'GST') {
                        setCustomSeriesId('');
                        setInvoiceType('GST');
                      } else if (val === 'NON_GST') {
                        setCustomSeriesId('');
                        setInvoiceType('NON_GST');
                      } else {
                        const chosen = customBillTypes.find((bt) => bt.id === val);
                        if (chosen) {
                          setCustomSeriesId(chosen.id);
                          setInvoiceType(chosen.isGst ? 'GST' : 'NON_GST');
                        }
                      }
                    }}
                    tabs={[
                      { id: 'GST', label: 'GST Tax Invoice' },
                      { id: 'NON_GST', label: 'Non-GST Bill' },
                      ...customBillTypes.map((bt) => ({
                        id: bt.id,
                        label: `${bt.name} (${bt.isGst ? 'GST' : 'Non-GST'})`,
                      })),
                    ]}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {!activeCustomBillType && invoiceType === 'NON_GST' && (
                  <div>
                    <Label htmlFor="pos-series">Non-GST Billing Series</Label>
                    <Select
                      id="pos-series"
                      value={nonGstSubSeries}
                      onChange={(e) =>
                        setNonGstSubSeries(e.target.value as 'NON_GST' | 'OWNER_NON_GST')
                      }
                    >
                      <option value="NON_GST">
                        Dealership Non-GST ({state.settings.nonGstInvoicePrefix})
                      </option>
                      <option value="OWNER_NON_GST">
                        Proprietor / {state.profile.proprietorName || 'Owner'} (
                        {state.settings.ownerNonGstPrefix || 'OWN/'})
                      </option>
                    </Select>
                  </div>
                )}
                <div>
                  <Label htmlFor="pos-inv-no">Invoice Number (Editable &amp; Unique)</Label>
                  <Input
                    id="pos-inv-no"
                    className="font-mono"
                    value={customInvoiceNumber}
                    onChange={(e) => setCustomInvoiceNumber(e.target.value)}
                  />
                </div>
                <div>
                  <Label htmlFor="pos-date">Invoice Date</Label>
                  <Input
                    id="pos-date"
                    type="date"
                    value={invoiceDate}
                    onChange={(e) => setInvoiceDate(e.target.value)}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end pt-1">
                <div className="sm:col-span-4">
                  <Label htmlFor="pos-cust-q">
                    Filter {transactionType === 'DEALER_APPROVAL' ? 'Dealer' : 'Customer'}
                  </Label>
                  <Input
                    id="pos-cust-q"
                    value={customerSearch}
                    onChange={(e) => setCustomerSearch(e.target.value)}
                  />
                </div>
                <div className="sm:col-span-5">
                  <Label htmlFor="pos-cust">
                    Select {transactionType === 'DEALER_APPROVAL' ? 'Dealer *' : 'Customer *'}
                  </Label>
                  <Select
                    id="pos-cust"
                    value={customerId}
                    onChange={(e) => {
                      setCustomerId(e.target.value);
                      if (transactionType === 'DEALER_APPROVAL') setCart([]);
                    }}
                  >
                    <option value="">
                      Select {transactionType === 'DEALER_APPROVAL' ? 'Dealer' : 'Customer'}
                    </option>
                    {partiesForMode.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.mobile})
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="sm:col-span-3">
                  <Button
                    type="button"
                    variant="secondary"
                    className="w-full"
                    onClick={() => {
                      setQuickCust((q) => ({
                        ...q,
                        category: transactionType === 'DEALER_APPROVAL' ? 'Dealer' : 'Customer',
                      }));
                      setQuickCustOpen(true);
                    }}
                  >
                    <UserPlus className="h-4 w-4" />
                    <span>+ New</span>
                  </Button>
                </div>
              </div>

              {selectedCustomer && (
                <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB] space-y-2.5">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <div>
                      <Label>Mobile Number *</Label>
                      <Input
                        value={custEdit.mobile}
                        onChange={(e) => setCustEdit({ ...custEdit, mobile: e.target.value })}
                      />
                    </div>
                    <div>
                      <Label>Address *</Label>
                      <Input
                        value={custEdit.address}
                        onChange={(e) => setCustEdit({ ...custEdit, address: e.target.value })}
                      />
                    </div>
                    <div>
                      <Label>GSTIN (Optional)</Label>
                      <Input
                        className="font-mono uppercase"
                        value={custEdit.gstin}
                        onChange={(e) =>
                          setCustEdit({ ...custEdit, gstin: e.target.value.toUpperCase() })
                        }
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <Label>
                        Aadhaar (Optional · Masked: {selectedCustomer.aadhaarMasked || 'None'})
                      </Label>
                      <Input
                        maxLength={12}
                        className="font-mono"
                        value={custEdit.aadhaarNumber}
                        onChange={(e) =>
                          setCustEdit({
                            ...custEdit,
                            aadhaarNumber: e.target.value.replace(/\D/g, '').slice(0, 12),
                          })
                        }
                      />
                    </div>
                    <div>
                      <Label>
                        PAN (Optional · Masked: {selectedCustomer.panMasked || 'None'})
                      </Label>
                      <Input
                        maxLength={10}
                        className="font-mono uppercase"
                        value={custEdit.panNumber}
                        onChange={(e) =>
                          setCustEdit({
                            ...custEdit,
                            panNumber: e.target.value.toUpperCase(),
                          })
                        }
                      />
                    </div>
                  </div>
                  <p className="text-[11px] text-[#737373] flex items-center gap-1">
                    <Shield className="h-3 w-3 text-[#F57C00]" />
                    <span>
                      Aadhaar &amp; PAN are encrypted/restricted and never printed on customer invoices.
                    </span>
                  </p>
                </div>
              )}
            </Card>

            {/* Step 2: Categorized Product Picker */}
            <Card className="p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-[#171717]">
                  {transactionType === 'DEALER_APPROVAL'
                    ? 'Stock Assigned to Selected Dealer'
                    : 'Select Product from Stock'}
                </h2>
                <div className="relative w-60">
                  <Search className="h-4 w-4 text-[#737373] absolute left-3 top-1/2 -translate-y-1/2" />
                  <Input
                    aria-label="Filter items"
                    value={itemSearch}
                    onChange={(e) => setItemSearch(e.target.value)}
                    className="pl-9"
                  />
                </div>
              </div>

              {transactionType === 'REGULAR' ? (
                <>
                  <SegmentedTabs
                    value={pickerCategory}
                    onChange={setPickerCategory}
                    tabs={[
                      { id: 'Electric Vehicles', label: 'EV Bike' },
                      { id: 'Batteries', label: 'Battery' },
                      { id: 'Chargers', label: 'Charger' },
                      { id: 'Spare Parts', label: 'Spare Parts' },
                      { id: 'Others', label: 'Others' },
                    ]}
                  />

                  {pickerCategory === 'Electric Vehicles' ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-64 overflow-y-auto pr-1">
                      {availableVehicles.length === 0 ? (
                        <p className="text-xs text-[#737373] col-span-2 py-4">
                          No available EV bikes matching search.
                        </p>
                      ) : (
                        availableVehicles.map((v) => (
                          <button
                            key={v.id}
                            type="button"
                            onClick={() => addBikeToCart(v.id)}
                            className="p-3 text-left rounded-lg border border-[#E5E7EB] hover:border-[#F57C00] hover:bg-[#FFF7ED]/40 transition-colors flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-[#171717] truncate">
                                {v.brand} {v.model} ({v.colour})
                              </p>
                              <p className="text-xs font-mono text-[#737373] truncate">
                                Chassis: {v.chassisNumber || 'Needs entry'} · {v.gstRate}% GST
                              </p>
                            </div>
                            <span className="text-sm font-semibold num-cell text-[#C2410C] shrink-0">
                              {formatINR(v.sellingPrice)}
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-64 overflow-y-auto pr-1">
                      {availablePartsByCategory.length === 0 ? (
                        <p className="text-xs text-[#737373] col-span-2 py-4">
                          No available {pickerCategory} in stock.
                        </p>
                      ) : (
                        availablePartsByCategory.map((p) => {
                          const lots = activeLotsByItemId[p.id] || [];
                          const chosenLotId = selectedLotsByPart[p.id] || lots[0]?.id || '';
                          const chosenLot = lots.find((l) => l.id === chosenLotId);
                          const displayGst = chosenLot ? chosenLot.gstRate : p.gstRate;

                          return (
                            <div
                              key={p.id}
                              className="p-3 rounded-lg border border-[#E5E7EB] bg-white space-y-2"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <p className="text-sm font-medium text-[#171717] truncate">
                                    {p.name}
                                  </p>
                                  <p className="text-xs text-[#737373]">
                                    Avail: {p.availableQty} {p.unit} · {displayGst}% GST
                                  </p>
                                </div>
                                <Button
                                  type="button"
                                  size="sm"
                                  onClick={() => addPartToCart(p.id, chosenLotId || undefined)}
                                >
                                  + {formatINR(p.sellingPrice)}
                                </Button>
                              </div>

                              {lots.length > 0 && (
                                <Select
                                  value={chosenLotId}
                                  onChange={(e) =>
                                    setSelectedLotsByPart((prev) => ({
                                      ...prev,
                                      [p.id]: e.target.value,
                                    }))
                                  }
                                  className="text-xs h-8"
                                >
                                  {lots.map((l) => (
                                    <option key={l.id} value={l.id}>
                                      {l.purchaseNumber || l.id.slice(-6)} · Qty {l.availableQty} ·{' '}
                                      {l.gstRate}% GST
                                    </option>
                                  ))}
                                </Select>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}
                </>
              ) : !customerId ? (
                <p className="text-xs text-[#737373] py-4">
                  Select a Dealer above to view only stock dispatched to that dealer.
                </p>
              ) : dealerHeldAssignments.length === 0 ? (
                <p className="text-xs text-[#737373] py-4">
                  This dealer has no unsold assigned stock. Dispatch stock from the Stock page first.
                </p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-64 overflow-y-auto pr-1">
                  {dealerHeldAssignments.map((a) => {
                    const resolvedGst =
                      (a.lotId ? state.stockLots?.[a.lotId]?.gstRate : undefined) ??
                      state.vehicles[a.itemId]?.gstRate ??
                      state.spareParts[a.itemId]?.gstRate ??
                      5;
                    return (
                    <button
                      key={a.id}
                      type="button"
                      onClick={() => {
                        if (a.itemType === 'vehicle') {
                          addBikeToCart(a.itemId, a.id, a.agreedPrice);
                        } else {
                          addPartToCart(
                            a.itemId,
                            a.lotId,
                            a.id,
                            a.agreedPrice,
                            a.remainingQuantity
                          );
                        }
                      }}
                      className="p-3 text-left rounded-lg border border-[#FED7AA] bg-[#FFF7ED]/30 hover:bg-[#FFF7ED] transition-colors flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-[#171717] truncate">
                          {a.itemName}
                        </p>
                        <p className="text-xs font-mono text-[#737373] truncate">
                          {a.skuOrChassis} · Held: {a.remainingQuantity} · {resolvedGst}% GST
                        </p>
                      </div>
                      <span className="text-sm font-semibold num-cell text-[#C2410C] shrink-0">
                        {formatINR(a.agreedPrice)}
                      </span>
                    </button>
                    );
                  })}
                </div>
              )}
            </Card>

            {/* Step 3: Simple EV Spares / Accessories & Additional Particulars */}
            <Card className="p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-[#171717]">
                  EV Spares &amp; Accessories
                </h2>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    if (!showSparesParticulars) {
                      setShowSparesParticulars(true);
                      if (sparesParticulars.length === 0) {
                        setSparesParticulars([
                          {
                            id: generateId('sp'),
                            particular: '',
                            amount: Number(sparesCombinedAmount || 0),
                            gstRate: Number(sparesGstRate),
                            isStockManaged: false,
                          },
                        ]);
                      }
                    } else {
                      setShowSparesParticulars(false);
                    }
                  }}
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>
                    {showSparesParticulars ? 'Use Combined Amount' : 'Add Particulars'}
                  </span>
                </Button>
              </div>

              {!showSparesParticulars ? (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                  <div>
                    <Label htmlFor="pos-spares-amt">Combined Spares Amount (₹)</Label>
                    <Input
                      id="pos-spares-amt"
                      type="number"
                      min="0"
                      step="0.01"
                      value={sparesCombinedAmount}
                      onChange={(e) => setSparesCombinedAmount(e.target.value)}
                    />
                  </div>
                  <div>
                    <Label htmlFor="pos-spares-gst">GST Rate (%)</Label>
                    <Select
                      id="pos-spares-gst"
                      value={sparesGstRate}
                      onChange={(e) => setSparesGstRate(e.target.value as '5' | '18')}
                    >
                      <option value="18">18% GST</option>
                      <option value="5">5% GST</option>
                    </Select>
                  </div>
                  <label className="flex items-center gap-2 text-xs text-[#171717] pb-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={sparesGstInclusive}
                      onChange={(e) => setSparesGstInclusive(e.target.checked)}
                      className="rounded border-[#CBD5E1] text-[#F57C00]"
                    />
                    <span>Amount is inclusive of GST</span>
                  </label>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {sparesParticulars.map((sp, idx) => (
                    <div key={sp.id} className="grid grid-cols-12 gap-2 items-center">
                      <div className="col-span-6">
                        <Input
                          aria-label={`Particular ${idx + 1}`}
                          value={sp.particular}
                          onChange={(e) =>
                            setSparesParticulars((prev) =>
                              prev.map((row) =>
                                row.id === sp.id ? { ...row, particular: e.target.value } : row
                              )
                            )
                          }
                        />
                      </div>
                      <div className="col-span-3">
                        <Input
                          type="number"
                          min="0"
                          step="0.01"
                          value={sp.amount || ''}
                          onChange={(e) =>
                            setSparesParticulars((prev) =>
                              prev.map((row) =>
                                row.id === sp.id
                                  ? { ...row, amount: Number(e.target.value || 0) }
                                  : row
                              )
                            )
                          }
                        />
                      </div>
                      <div className="col-span-2">
                        <Select
                          value={String(sp.gstRate ?? 18)}
                          onChange={(e) =>
                            setSparesParticulars((prev) =>
                              prev.map((row) =>
                                row.id === sp.id
                                  ? { ...row, gstRate: Number(e.target.value) }
                                  : row
                              )
                            )
                          }
                        >
                          <option value="18">18%</option>
                          <option value="5">5%</option>
                        </Select>
                      </div>
                      <div className="col-span-1 text-right">
                        <button
                          type="button"
                          onClick={() =>
                            setSparesParticulars((prev) => prev.filter((r) => r.id !== sp.id))
                          }
                          className="text-[#DC2626]"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() =>
                        setSparesParticulars((prev) => [
                          ...prev,
                          {
                            id: generateId('sp'),
                            particular: '',
                            amount: 0,
                            gstRate: Number(sparesGstRate),
                            isStockManaged: false,
                          },
                        ])
                      }
                    >
                      + Add Row
                    </Button>
                    <label className="flex items-center gap-2 text-xs text-[#171717] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={sparesGstInclusive}
                        onChange={(e) => setSparesGstInclusive(e.target.checked)}
                      />
                      <span>Amounts include GST</span>
                    </label>
                  </div>
                </div>
              )}

              {/* Additional Particulars */}
              <div className="pt-3 border-t border-[#F1F5F9] space-y-2.5">
                <div className="flex items-center justify-between">
                  <Label>Additional Particulars / Warranty &amp; Remarks (Printed on PDF)</Label>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setAdditionalParticulars((prev) => [...prev, ''])}
                  >
                    + Add Line
                  </Button>
                </div>
                <div className="space-y-1.5">
                  {additionalParticulars.map((line, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <span className="text-xs font-mono text-[#737373] w-5">{i + 1}.</span>
                      <Input
                        value={line}
                        onChange={(e) =>
                          setAdditionalParticulars((prev) =>
                            prev.map((val, idx) => (idx === i ? e.target.value : val))
                          )
                        }
                      />
                      {additionalParticulars.length > 3 && (
                        <button
                          type="button"
                          onClick={() =>
                            setAdditionalParticulars((prev) => prev.filter((_, idx) => idx !== i))
                          }
                          className="text-[#DC2626]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </Card>
          </div>

          {/* Right 5 Columns: Cart Items, Mandatory Vehicle Identifiers & Checkout */}
          <Card className="xl:col-span-5 p-5 space-y-4">
            <h2 className="text-sm font-semibold text-[#171717]">
              Invoice Items &amp; Tax Calculation
            </h2>

            {cart.length === 0 &&
            Number(sparesCombinedAmount || 0) <= 0 &&
            sparesParticulars.length === 0 ? (
              <div className="py-10 text-center text-xs text-[#737373] border border-dashed border-[#E5E7EB] rounded-lg">
                Select products or spares from the left panel to build this bill.
              </div>
            ) : (
              <div className="space-y-3">
                {cart.map((line) => {
                  const lineCalc = calculateGstLine({
                    unitAmount: line.unitPrice,
                    quantity: line.quantity,
                    discount: line.discount || 0,
                    gstRate: invoiceType === 'GST' ? line.gstRate : 0,
                    gstInclusive: line.gstInclusive,
                    isTaxable: invoiceType === 'GST',
                    isInterState,
                  });

                  return (
                    <div
                      key={line.key}
                      className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB] space-y-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="text-sm font-medium text-[#171717]">{line.name}</p>
                          <p className="text-xs font-mono text-[#737373]">{line.subLabel}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => removeCartLine(line.key)}
                          className="text-[#737373] hover:text-[#DC2626]"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>

                      {line.itemType === 'vehicle' && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-2.5 rounded bg-white border border-[#E5E7EB]">
                          <div>
                            <Label>Chassis No. *</Label>
                            <Input
                              required
                              className="h-8 text-xs font-mono uppercase"
                              value={line.chassisNumber || ''}
                              onChange={(e) =>
                                updateCartLine(line.key, {
                                  chassisNumber: e.target.value.toUpperCase(),
                                })
                              }
                            />
                          </div>
                          <div>
                            <Label>Motor No. *</Label>
                            <Input
                              required
                              className="h-8 text-xs font-mono uppercase"
                              value={line.motorNumber || ''}
                              onChange={(e) =>
                                updateCartLine(line.key, {
                                  motorNumber: e.target.value.toUpperCase(),
                                })
                              }
                            />
                          </div>
                          <div>
                            <Label>Controller No. *</Label>
                            <Input
                              required
                              className="h-8 text-xs font-mono uppercase"
                              value={line.controllerNumber || ''}
                              onChange={(e) =>
                                updateCartLine(line.key, {
                                  controllerNumber: e.target.value.toUpperCase(),
                                })
                              }
                            />
                          </div>
                          <div>
                            <Label>Battery No. (Optional)</Label>
                            <Input
                              className="h-8 text-xs font-mono uppercase"
                              value={line.batterySerialNumber || ''}
                              onChange={(e) =>
                                updateCartLine(line.key, {
                                  batterySerialNumber: e.target.value.toUpperCase(),
                                })
                              }
                            />
                          </div>
                          <div className="sm:col-span-2">
                            <Label>Charger No. (Optional)</Label>
                            <Input
                              className="h-8 text-xs font-mono uppercase"
                              value={line.chargerSerialNumber || ''}
                              onChange={(e) =>
                                updateCartLine(line.key, {
                                  chargerSerialNumber: e.target.value.toUpperCase(),
                                })
                              }
                            />
                          </div>
                        </div>
                      )}

                      <div className="grid grid-cols-3 gap-2">
                        <div>
                          <Label>Qty</Label>
                          <Input
                            type="number"
                            min={1}
                            max={line.availableStock}
                            disabled={line.itemType === 'vehicle'}
                            value={line.quantity}
                            onChange={(e) =>
                              updateCartLine(line.key, {
                                quantity: Math.max(
                                  1,
                                  Math.min(line.availableStock, Number(e.target.value) || 1)
                                ),
                              })
                            }
                          />
                        </div>
                        <div>
                          <Label>Rate (₹)</Label>
                          <Input
                            type="number"
                            min={0}
                            step="0.01"
                            value={line.unitPrice}
                            onChange={(e) =>
                              updateCartLine(line.key, { unitPrice: Number(e.target.value) || 0 })
                            }
                          />
                        </div>
                        <div>
                          <Label>Discount (₹)</Label>
                          <Input
                            type="number"
                            min={0}
                            step="0.01"
                            value={line.discount}
                            onChange={(e) =>
                              updateCartLine(line.key, { discount: Number(e.target.value) || 0 })
                            }
                          />
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <label className="flex items-center gap-1.5 text-[#171717] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={line.gstInclusive}
                            onChange={(e) =>
                              updateCartLine(line.key, { gstInclusive: e.target.checked })
                            }
                          />
                          <span>Amount is inclusive of GST ({line.gstRate}%)</span>
                        </label>
                        <div className="text-right font-mono text-[#525252]">
                          Taxable {formatINR(lineCalc.taxableAmount)} + GST{' '}
                          {formatINR(lineCalc.gstAmount)} ={' '}
                          <span className="font-semibold text-[#171717]">
                            {formatINR(lineCalc.finalAmount)}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Totals Breakdown */}
            <div className="pt-3 border-t border-[#E5E7EB] space-y-1.5 text-xs">
              <div className="flex justify-between text-[#737373]">
                <span>Taxable Value</span>
                <span className="num-cell">{formatINR(summary.taxableTotal)}</span>
              </div>
              {invoiceType === 'GST' && !isInterState && (
                <>
                  <div className="flex justify-between text-[#737373]">
                    <span>CGST</span>
                    <span className="num-cell">{formatINR(summary.cgst)}</span>
                  </div>
                  <div className="flex justify-between text-[#737373]">
                    <span>SGST</span>
                    <span className="num-cell">{formatINR(summary.sgst)}</span>
                  </div>
                </>
              )}
              {invoiceType === 'GST' && isInterState && (
                <div className="flex justify-between text-[#737373]">
                  <span>IGST</span>
                  <span className="num-cell">{formatINR(summary.igst)}</span>
                </div>
              )}
              <div className="flex justify-between text-base font-bold text-[#171717] pt-2 border-t border-[#E5E7EB]">
                <span>Grand Total</span>
                <span className="num-cell text-[#C2410C]">{formatINR(summary.grandTotal)}</span>
              </div>
            </div>

            {transactionType === 'DEALER_APPROVAL' && (
              <div>
                <Label htmlFor="pos-comm">Dealer Commission / Margin (₹)</Label>
                <Input
                  id="pos-comm"
                  type="number"
                  min="0"
                  step="0.01"
                  value={dealerCommission}
                  onChange={(e) => setDealerCommission(e.target.value)}
                />
              </div>
            )}

            {/* Payment Split */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-[#E5E7EB]">
              <div>
                <Label htmlFor="pos-pmeth">Payment Method</Label>
                <Select
                  id="pos-pmeth"
                  value={paymentMethod}
                  onChange={(e) => {
                    const m = e.target.value as PaymentMethod;
                    setPaymentMethod(m);
                    if (m === 'Cash') {
                      setPaidCash(String(summary.grandTotal));
                      setPaidBank('0');
                    } else if (m === 'Bank' || m === 'UPI' || m === 'Card') {
                      setPaidCash('0');
                      setPaidBank(String(summary.grandTotal));
                    } else if (m === 'Credit') {
                      setPaidCash('0');
                      setPaidBank('0');
                    }
                  }}
                >
                  <option value="Cash">Cash</option>
                  <option value="Bank">Bank Transfer</option>
                  <option value="UPI">UPI</option>
                  <option value="Card">Card</option>
                  <option value="Partial">Split (Cash + Bank)</option>
                  <option value="Credit">Full Credit / Udhaar</option>
                </Select>
              </div>
              <div>
                <Label htmlFor="pos-pcash">Cash Paid (₹)</Label>
                <Input
                  id="pos-pcash"
                  type="number"
                  min="0"
                  step="0.01"
                  value={paidCash}
                  onChange={(e) => setPaidCash(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="pos-pbank">Bank / UPI Paid (₹)</Label>
                <Input
                  id="pos-pbank"
                  type="number"
                  min="0"
                  step="0.01"
                  value={paidBank}
                  onChange={(e) => setPaidBank(e.target.value)}
                />
              </div>
            </div>

            <div>
              <Label htmlFor="pos-notes">Internal Notes (Optional)</Label>
              <Input
                id="pos-notes"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-[#E5E7EB]">
              <div>
                <Label htmlFor="pos-del-note">Delivery Note</Label>
                <Input
                  id="pos-del-note"
                  value={deliveryNote}
                  onChange={(e) => setDeliveryNote(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="pos-del-date">Dated (Delivery Note Date)</Label>
                <Input
                  id="pos-del-date"
                  type="date"
                  value={deliveryNoteDate}
                  onChange={(e) => setDeliveryNoteDate(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="pos-del-terms">Terms of Delivery</Label>
                <Input
                  id="pos-del-terms"
                  value={termsOfDelivery}
                  onChange={(e) => setTermsOfDelivery(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="pos-del-desc">Delivery Description</Label>
                <Input
                  id="pos-del-desc"
                  value={deliveryDescription}
                  onChange={(e) => setDeliveryDescription(e.target.value)}
                />
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-2 pt-2">
              <Button
                type="button"
                className="flex-1"
                disabled={submitting}
                onClick={() => handleSubmitInvoice('Finalized')}
              >
                {submitting
                  ? 'Finalizing...'
                  : editingDraftId
                  ? 'Finalize Draft & Print Invoice'
                  : 'Finalize & Print Invoice'}
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={submitting}
                onClick={() => handleSubmitInvoice('Draft')}
              >
                {editingDraftId ? 'Update Draft' : 'Save as Draft'}
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={submitting || !customerId}
                onClick={() => {
                  if (!selectedCustomer) return;
                  const now = Date.now();
                  const previewDraft: SaleInvoiceRecord = {
                    id: editingDraftId || 'preview_temp',
                    businessId: state.profile.id,
                    branchId: state.profile.id,
                    invoiceNumber: customInvoiceNumber.trim() || 'PREVIEW',
                    invoiceType,
                    invoiceSeries: effectiveSeries,
                    customBillTypeName: activeCustomBillType?.name,
                    transactionType,
                    invoiceDate,
                    customerId: selectedCustomer.id,
                    customerName: selectedCustomer.name,
                    customerMobile: custEdit.mobile || selectedCustomer.mobile,
                    customerAddress: custEdit.address || selectedCustomer.address,
                    customerGstin: custEdit.gstin || selectedCustomer.gstin,
                    dealerCommission:
                      transactionType === 'DEALER_APPROVAL' ? Number(dealerCommission || 0) : undefined,
                    isInterState,
                    items: cart.map((c) => {
                      const calc = calculateGstLine({
                        unitAmount: c.unitPrice,
                        quantity: c.quantity,
                        discount: c.discount || 0,
                        gstRate: invoiceType === 'GST' ? c.gstRate : 0,
                        gstInclusive: c.gstInclusive,
                        isTaxable: invoiceType === 'GST',
                        isInterState,
                      });
                      return {
                        id: c.key,
                        itemType: c.itemType,
                        productCategory: c.productCategory,
                        itemId: c.itemId,
                        lotId: c.lotId,
                        dealerAssignmentId: c.dealerAssignmentId,
                        name: c.name,
                        skuOrChassis: c.chassisNumber || c.subLabel,
                        motorNumber: c.motorNumber,
                        controllerNumber: c.controllerNumber,
                        batterySerialNumber: c.batterySerialNumber,
                        chargerSerialNumber: c.chargerSerialNumber,
                        hsnCode: c.itemType === 'vehicle' ? '87112099' : '8714',
                        quantity: c.quantity,
                        unitPrice: c.unitPrice,
                        gstInclusive: c.gstInclusive,
                        unitCost: 0,
                        discount: calc.discount,
                        gstRate: calc.gstRate,
                        taxableAmount: calc.taxableAmount,
                        cgstAmount: calc.cgstAmount,
                        sgstAmount: calc.sgstAmount,
                        igstAmount: calc.igstAmount,
                        gstAmount: calc.gstAmount,
                        lineTotal: calc.finalAmount,
                      };
                    }),
                    sparesCombinedAmount:
                      !showSparesParticulars && Number(sparesCombinedAmount || 0) > 0
                        ? Number(sparesCombinedAmount)
                        : undefined,
                    sparesParticulars:
                      showSparesParticulars && sparesParticulars.length > 0
                        ? sparesParticulars
                        : undefined,
                    additionalParticulars: additionalParticulars.map((s) => s.trim()).filter(Boolean),
                    subtotal: summary.subtotal,
                    discountTotal: summary.discountTotal,
                    taxableTotal: summary.taxableTotal,
                    cgstTotal: summary.cgst,
                    sgstTotal: summary.sgst,
                    igstTotal: summary.igst,
                    gstTotal: summary.gstTotal,
                    grandTotal: summary.grandTotal,
                    totalCostOfGoods: 0,
                    grossProfit: 0,
                    paymentMethod,
                    paidCashAmount: Number(paidCash || 0),
                    paidBankAmount: Number(paidBank || 0),
                    paidTotal: round2(Number(paidCash || 0) + Number(paidBank || 0)),
                    balanceDue: round2(
                      Math.max(
                        0,
                        summary.grandTotal -
                          (transactionType === 'DEALER_APPROVAL' ? Number(dealerCommission || 0) : 0) -
                          Number(paidCash || 0) -
                          Number(paidBank || 0)
                      )
                    ),
                    status: 'Draft',
                    operationId: 'preview',
                    notes,
                    deliveryNote: deliveryNote.trim() || undefined,
                    deliveryNoteDate: deliveryNoteDate.trim() || undefined,
                    termsOfDelivery: termsOfDelivery.trim() || undefined,
                    deliveryDescription: deliveryDescription.trim() || undefined,
                    createdAt: now,
                    updatedAt: now,
                    createdBy: user?.uid || 'preview',
                    updatedBy: user?.uid || 'preview',
                  };
                  setPreviewInvoice(previewDraft);
                }}
              >
                <Eye className="h-4 w-4" />
                <span>Preview</span>
              </Button>
            </div>
          </Card>
        </div>
        </div>
      )}

      {/* Quick Add Customer / Dealer Modal */}
      <DialogModal
        open={quickCustOpen}
        onClose={() => setQuickCustOpen(false)}
        title={`Add New ${quickCust.category}`}
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleQuickAddCustomer} className="space-y-3">
          <div>
            <Label htmlFor="qc-name">Full Name *</Label>
            <Input
              id="qc-name"
              required
              value={quickCust.name}
              onChange={(e) => setQuickCust({ ...quickCust, name: e.target.value })}
            />
          </div>
          <div>
            <Label htmlFor="qc-mobile">Mobile Number *</Label>
            <Input
              id="qc-mobile"
              required
              value={quickCust.mobile}
              onChange={(e) => setQuickCust({ ...quickCust, mobile: e.target.value })}
            />
          </div>
          <div>
            <Label htmlFor="qc-addr">Address *</Label>
            <Input
              id="qc-addr"
              required
              value={quickCust.address}
              onChange={(e) => setQuickCust({ ...quickCust, address: e.target.value })}
            />
          </div>
          <div>
            <Label htmlFor="qc-gstin">GSTIN (Optional)</Label>
            <Input
              id="qc-gstin"
              className="font-mono uppercase"
              value={quickCust.gstin}
              onChange={(e) =>
                setQuickCust({ ...quickCust, gstin: e.target.value.toUpperCase() })
              }
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="qc-aadhaar">Aadhaar (Optional)</Label>
              <Input
                id="qc-aadhaar"
                maxLength={12}
                className="font-mono"
                value={quickCust.aadhaarNumber}
                onChange={(e) =>
                  setQuickCust({
                    ...quickCust,
                    aadhaarNumber: e.target.value.replace(/\D/g, '').slice(0, 12),
                  })
                }
              />
            </div>
            <div>
              <Label htmlFor="qc-pan">PAN (Optional)</Label>
              <Input
                id="qc-pan"
                maxLength={10}
                className="font-mono uppercase"
                value={quickCust.panNumber}
                onChange={(e) =>
                  setQuickCust({ ...quickCust, panNumber: e.target.value.toUpperCase() })
                }
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E7EB]">
            <Button type="button" variant="secondary" onClick={() => setQuickCustOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              Save &amp; Select
            </Button>
          </div>
        </form>
      </DialogModal>

      {/* Printable Invoice Modal */}
      <DialogModal
        open={Boolean(previewInvoice)}
        onClose={() => setPreviewInvoice(null)}
        title={previewInvoice ? `Invoice ${previewInvoice.invoiceNumber}` : 'Invoice'}
        maxWidthClass="max-w-4xl"
      >
        {previewInvoice && (() => {
          const isGst = previewInvoice.invoiceType === 'GST';
          const isOwnerSeries = previewInvoice.invoiceSeries === 'OWNER_NON_GST';
          const docMeta = getInvoiceDocumentMeta(previewInvoice);
          const sellerTitle = isOwnerSeries
            ? state.profile.proprietorName || state.profile.businessName || 'Proprietor'
            : state.profile.businessName || 'Smart Motors';

          const { spareLines, hsnRows, rateTaxRows } = buildInvoiceDisplayBreakdown(previewInvoice);
          const totalQty =
            (previewInvoice.items || []).reduce((acc, it) => acc + it.quantity, 0) +
            spareLines.reduce((acc, sp) => acc + sp.quantity, 0);
          const totalTax = round2(
            previewInvoice.cgstTotal + previewInvoice.sgstTotal + previewInvoice.igstTotal
          );
          const calcTotal = round2(previewInvoice.taxableTotal + totalTax);
          const diff = round2(previewInvoice.grandTotal - calcTotal);
          const cleanAdditional = (previewInvoice.additionalParticulars || [])
            .map((l) => l.trim())
            .filter(Boolean);

          return (
            <div className="space-y-4">
              {docMeta.draftBannerText && (
                <div className="px-3 py-2 rounded-lg bg-[#FFF7ED] border border-[#F57C00] text-xs font-semibold text-[#9A3412] text-center">
                  {docMeta.draftBannerText}
                </div>
              )}

              <div className="flex justify-end gap-2 no-print">
                {docMeta.isDraft && (
                  <>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        const target = previewInvoice;
                        setPreviewInvoice(null);
                        handleResumeDraft(target);
                      }}
                    >
                      <Edit3 className="h-4 w-4" />
                      <span>Edit Draft</span>
                    </Button>
                    <Button
                      size="sm"
                      disabled={submitting}
                      onClick={() => {
                        const target = previewInvoice;
                        setPreviewInvoice(null);
                        handleQuickFinalizeDraft(target);
                      }}
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      <span>Finalize Draft</span>
                    </Button>
                  </>
                )}
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => downloadInvoicePDF(previewInvoice, state.profile)}
                >
                  <Download className="h-4 w-4" />
                  <span>{docMeta.isDraft ? 'Download Draft PDF' : 'Download PDF'}</span>
                </Button>
                <Button size="sm" onClick={() => window.print()}>
                  <Printer className="h-4 w-4" />
                  <span>{docMeta.isDraft ? 'Print Draft' : 'Print Invoice'}</span>
                </Button>
              </div>

              <div className="print-invoice-sheet bg-white text-black font-sans leading-tight text-[11px] p-2">
                <div
                  className={`text-center font-bold text-xs tracking-wider mb-1 ${
                    docMeta.isDraft ? 'text-[#C2410C]' : ''
                  }`}
                >
                  {docMeta.title}
                </div>

                <div className="border border-black">
                  {/* Top Header Grid */}
                  <div className="flex border-b border-black">
                    <div className="w-1/2 border-r border-black flex flex-col justify-between">
                      <div className="p-2 border-b border-black text-[11px]">
                        <div className="font-bold text-xs">{sellerTitle}</div>
                        <div className="text-[10px] text-neutral-800 whitespace-pre-line mt-0.5">
                          {state.profile.address}
                        </div>
                        {docMeta.showOfficialTaxSummary && state.profile.gstin && (
                          <div className="text-[10px] mt-1 font-mono">
                            GSTIN/UIN: <span className="font-bold">{state.profile.gstin}</span>
                          </div>
                        )}
                        {state.profile.mobile && (
                          <div className="text-[10px] mt-0.5">Phone: {state.profile.mobile}</div>
                        )}
                        <div className="text-[10px]">
                          State Name : {state.profile.state || 'Maharashtra'}, Code :{' '}
                          {state.profile.stateCode || '27'}
                        </div>
                      </div>

                      <div className="p-2 border-b border-black text-[11px]">
                        <div className="text-[10px] text-neutral-600">Consignee (Ship to)</div>
                        <div className="font-bold text-xs">{previewInvoice.customerName}</div>
                        {docMeta.showOfficialTaxSummary && previewInvoice.customerGstin && (
                          <div className="text-[10px] font-mono">
                            GSTIN/UIN: {previewInvoice.customerGstin}
                          </div>
                        )}
                        <div className="text-[10px] text-neutral-800 whitespace-pre-line">
                          {previewInvoice.customerAddress}
                        </div>
                        <div className="text-[10px]">PHONE- {previewInvoice.customerMobile}</div>
                      </div>

                      <div className="p-2 text-[11px]">
                        <div className="text-[10px] text-neutral-600">Buyer (Bill to)</div>
                        <div className="font-bold text-xs">{previewInvoice.customerName}</div>
                        {docMeta.showOfficialTaxSummary && previewInvoice.customerGstin && (
                          <div className="text-[10px] font-mono">
                            GSTIN/UIN: {previewInvoice.customerGstin}
                          </div>
                        )}
                        <div className="text-[10px] text-neutral-800 whitespace-pre-line">
                          {previewInvoice.customerAddress}
                        </div>
                        <div className="text-[10px]">PHONE- {previewInvoice.customerMobile}</div>
                      </div>
                    </div>

                    {/* Right Column (7 Rows) */}
                    <div className="w-1/2 flex flex-col text-[10px]">
                      <div className="flex border-b border-black min-h-[36px]">
                        <div className="w-1/3 p-1 border-r border-black flex flex-col justify-between">
                          <span className="text-[9px] text-neutral-600">Invoice No.</span>
                          <span className="font-bold text-[11px] font-mono">
                            {previewInvoice.invoiceNumber}
                          </span>
                        </div>
                        <div className="w-1/3 p-1 border-r border-black flex flex-col justify-between">
                          <span className="text-[9px] text-neutral-600">e-Way Bill No.</span>
                          <span></span>
                        </div>
                        <div className="w-1/3 p-1 flex flex-col justify-between">
                          <span className="text-[9px] text-neutral-600">Dated</span>
                          <span className="font-bold text-[11px]">
                            {formatDateIN(previewInvoice.invoiceDate)}
                          </span>
                        </div>
                      </div>

                      <div className="flex border-b border-black min-h-[30px]">
                        <div className="w-1/2 p-1 border-r border-black flex flex-col justify-between">
                          <span className="text-[9px] text-neutral-600">Delivery Note</span>
                          <span className="font-medium text-[9px]">
                            {previewInvoice.deliveryNote ||
                              (previewInvoice.transactionType === 'DEALER_APPROVAL'
                                ? 'Dealer / Approval'
                                : '')}
                            {previewInvoice.deliveryNoteDate
                              ? ` (${formatDateIN(previewInvoice.deliveryNoteDate)})`
                              : ''}
                          </span>
                        </div>
                        <div className="w-1/2 p-1 flex flex-col justify-between">
                          <span className="text-[9px] text-neutral-600">Mode/Terms of Payment</span>
                          <span className="font-bold text-[10px]">
                            {docMeta.paymentSummaryLabel}
                          </span>
                        </div>
                      </div>

                      <div className="flex border-b border-black min-h-[36px]">
                        <div className="w-1/2 p-1 border-r border-black flex flex-col justify-between">
                          <span className="text-[9px] text-neutral-600">
                            Reference No. &amp; Date.
                          </span>
                          <span className="font-mono text-[9px] text-neutral-800">
                            {previewInvoice.operationId
                              ? previewInvoice.operationId.slice(0, 16)
                              : ''}
                          </span>
                        </div>
                        <div className="w-1/2 p-1 flex flex-col justify-between">
                          <span className="text-[9px] text-neutral-600">Other References</span>
                        </div>
                      </div>

                      <div className="flex border-b border-black min-h-[26px]">
                        <div className="w-1/2 p-1 border-r border-black">
                          <span className="text-[9px] text-neutral-600">Buyer&apos;s Order No.</span>
                        </div>
                        <div className="w-1/2 p-1">
                          <span className="text-[9px] text-neutral-600">Dated</span>
                        </div>
                      </div>

                      <div className="flex border-b border-black min-h-[26px]">
                        <div className="w-1/2 p-1 border-r border-black">
                          <span className="text-[9px] text-neutral-600">Dispatch Doc No.</span>
                        </div>
                        <div className="w-1/2 p-1">
                          <span className="text-[9px] text-neutral-600">Delivery Note Date</span>
                        </div>
                      </div>

                      <div className="flex border-b border-black min-h-[26px]">
                        <div className="w-1/2 p-1 border-r border-black">
                          <span className="text-[9px] text-neutral-600">Dispatched through</span>
                        </div>
                        <div className="w-1/2 p-1 flex flex-col justify-between">
                          <span className="text-[9px] text-neutral-600">Destination</span>
                          <span className="font-medium">
                            {state.profile.state || 'Maharashtra'}
                          </span>
                        </div>
                      </div>

                      <div className="p-1 flex flex-col justify-between min-h-[34px]">
                        <span className="text-[9px] text-neutral-600">Terms of Delivery</span>
                        <span className="text-[8.5px] leading-tight font-medium">
                          1 YEAR CHARGER, MOTOR, CONTROLLER WARRANTY. 2+1 YEARS BATTERY WARRANTY.
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Main Items Table */}
                  <table className="w-full border-collapse text-[10px] table-fixed">
                    <thead>
                      <tr className="border-b border-black font-bold text-center bg-neutral-50/50">
                        <th className="w-[5%] py-1.5 px-1 border-r border-black">
                          Sl
                          <br />
                          No.
                        </th>
                        <th className="w-[43%] py-1.5 px-2 border-r border-black text-left">
                          Description of Goods
                        </th>
                        <th className="w-[12%] py-1.5 px-1 border-r border-black text-center">
                          HSN/SAC
                        </th>
                        <th className="w-[10%] py-1.5 px-1 border-r border-black text-right">
                          Quantity
                        </th>
                        <th className="w-[12%] py-1.5 px-1 border-r border-black text-right">
                          Rate
                        </th>
                        <th className="w-[6%] py-1.5 px-1 border-r border-black text-center">
                          per
                        </th>
                        <th className="w-[12%] py-1.5 px-2 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(previewInvoice.items || []).map((item, idx) => {
                        const baseAmt = item.taxableAmount ?? item.lineTotal;
                        const displayRate =
                          item.quantity > 0 ? round2(baseAmt / item.quantity) : baseAmt;
                        return (
                          <tr key={item.id} className="align-top">
                            <td className="py-1 px-1 border-r border-black text-center font-bold">
                              {idx + 1}
                            </td>
                            <td className="py-1 px-2 border-r border-black">
                              <div className="font-bold text-[11px]">{item.name}</div>
                              <div className="italic text-[9.5px] text-neutral-800 space-y-0.5 mt-0.5">
                                {item.itemType === 'vehicle' ? (
                                  <>
                                    <div>
                                      {item.batterySerialNumber && item.chargerSerialNumber
                                        ? 'ELECTRIC TWO WHEELER WITH BATTERY & CHARGER'
                                        : 'ELECTRIC TWO WHEELER'}
                                    </div>
                                    {item.skuOrChassis && (
                                      <div>CHASSIS NO.- {item.skuOrChassis}</div>
                                    )}
                                    {item.motorNumber && <div>MOTOR NO.- {item.motorNumber}</div>}
                                    {item.controllerNumber && (
                                      <div>CONTROLLER NO.- {item.controllerNumber}</div>
                                    )}
                                    {item.batterySerialNumber && (
                                      <div>BATTERY NO.- {item.batterySerialNumber}</div>
                                    )}
                                    {item.chargerSerialNumber && (
                                      <div>CHARGER NO.- {item.chargerSerialNumber}</div>
                                    )}
                                  </>
                                ) : (
                                  item.skuOrChassis && <div>SKU / PART NO.- {item.skuOrChassis}</div>
                                )}
                              </div>
                            </td>
                            <td className="py-1 px-1 border-r border-black text-center font-mono">
                              {item.hsnCode || (item.itemType === 'vehicle' ? '87112099' : '8714')}
                            </td>
                            <td className="py-1 px-1 border-r border-black text-right font-bold whitespace-nowrap">
                              {item.quantity} NOS
                            </td>
                            <td className="py-1 px-1 border-r border-black text-right font-mono">
                              {formatINR(displayRate)}
                            </td>
                            <td className="py-1 px-1 border-r border-black text-center">NOS</td>
                            <td className="py-1 px-2 text-right font-bold font-mono">
                              {formatINR(baseAmt)}
                            </td>
                          </tr>
                        );
                      })}

                      {spareLines.map((sp, sIdx) => (
                        <tr key={`sp-${sIdx}`} className="align-top">
                          <td className="py-1 px-1 border-r border-black text-center font-bold">
                            {(previewInvoice.items || []).length + sIdx + 1}
                          </td>
                          <td className="py-1 px-2 border-r border-black font-bold text-[11px]">
                            {sp.label}
                          </td>
                          <td className="py-1 px-1 border-r border-black text-center font-mono">
                            {sp.hsnCode}
                          </td>
                          <td className="py-1 px-1 border-r border-black text-right font-bold whitespace-nowrap">
                            {sp.quantity} NOS
                          </td>
                          <td className="py-1 px-1 border-r border-black text-right font-mono">
                            {formatINR(sp.taxableAmount / Math.max(1, sp.quantity))}
                          </td>
                          <td className="py-1 px-1 border-r border-black text-center">NOS</td>
                          <td className="py-1 px-2 text-right font-bold font-mono">
                            {formatINR(sp.taxableAmount)}
                          </td>
                        </tr>
                      ))}

                      {cleanAdditional.length > 0 && (
                        <tr className="align-top">
                          <td className="py-1 px-1 border-r border-black"></td>
                          <td className="py-1 px-2 border-r border-black text-[9.5px] space-y-0.5">
                            <div className="font-bold">Additional Particulars / Remarks:</div>
                            {cleanAdditional.map((line, i) => (
                              <div key={i}>
                                {i + 1}. {line}
                              </div>
                            ))}
                          </td>
                          <td className="py-1 px-1 border-r border-black"></td>
                          <td className="py-1 px-1 border-r border-black"></td>
                          <td className="py-1 px-1 border-r border-black"></td>
                          <td className="py-1 px-1 border-r border-black"></td>
                          <td className="py-1 px-2"></td>
                        </tr>
                      )}

                      {docMeta.showOfficialTaxSummary &&
                        rateTaxRows.map((rRow) =>
                          !previewInvoice.isInterState ? (
                            <React.Fragment key={`rate-${rRow.gstRate}`}>
                              <tr className="align-top">
                                <td className="py-0.5 px-1 border-r border-black"></td>
                                <td className="py-0.5 px-2 border-r border-black text-right font-bold italic">
                                  Outward CGST @ {(rRow.gstRate / 2).toFixed(1)}%
                                </td>
                                <td className="py-0.5 px-1 border-r border-black"></td>
                                <td className="py-0.5 px-1 border-r border-black"></td>
                                <td className="py-0.5 px-1 border-r border-black text-right font-mono">
                                  {(rRow.gstRate / 2).toFixed(2)} %
                                </td>
                                <td className="py-0.5 px-1 border-r border-black"></td>
                                <td className="py-0.5 px-2 text-right font-mono font-medium">
                                  {formatINR(rRow.cgstAmount)}
                                </td>
                              </tr>
                              <tr className="align-top">
                                <td className="py-0.5 px-1 border-r border-black"></td>
                                <td className="py-0.5 px-2 border-r border-black text-right font-bold italic">
                                  Outward SGST @ {(rRow.gstRate / 2).toFixed(1)}%
                                </td>
                                <td className="py-0.5 px-1 border-r border-black"></td>
                                <td className="py-0.5 px-1 border-r border-black"></td>
                                <td className="py-0.5 px-1 border-r border-black text-right font-mono">
                                  {(rRow.gstRate / 2).toFixed(2)} %
                                </td>
                                <td className="py-0.5 px-1 border-r border-black"></td>
                                <td className="py-0.5 px-2 text-right font-mono font-medium">
                                  {formatINR(rRow.sgstAmount)}
                                </td>
                              </tr>
                            </React.Fragment>
                          ) : (
                            <tr key={`rate-${rRow.gstRate}`} className="align-top">
                              <td className="py-0.5 px-1 border-r border-black"></td>
                              <td className="py-0.5 px-2 border-r border-black text-right font-bold italic">
                                Outward IGST @ {rRow.gstRate.toFixed(1)}%
                              </td>
                              <td className="py-0.5 px-1 border-r border-black"></td>
                              <td className="py-0.5 px-1 border-r border-black"></td>
                              <td className="py-0.5 px-1 border-r border-black text-right font-mono">
                                {rRow.gstRate.toFixed(2)} %
                              </td>
                              <td className="py-0.5 px-1 border-r border-black"></td>
                              <td className="py-0.5 px-2 text-right font-mono font-medium">
                                {formatINR(rRow.igstAmount)}
                              </td>
                            </tr>
                          )
                        )}

                      {Math.abs(diff) > 0.009 && (
                        <tr className="align-top">
                          <td className="py-0.5 px-1 border-r border-black"></td>
                          <td className="py-0.5 px-2 border-r border-black text-right font-bold italic">
                            Round Off
                          </td>
                          <td className="py-0.5 px-1 border-r border-black"></td>
                          <td className="py-0.5 px-1 border-r border-black"></td>
                          <td className="py-0.5 px-1 border-r border-black"></td>
                          <td className="py-0.5 px-1 border-r border-black"></td>
                          <td className="py-0.5 px-2 text-right font-mono font-medium">
                            {formatINR(diff)}
                          </td>
                        </tr>
                      )}

                      <tr className="border-t border-black font-bold">
                        <td className="py-1 px-1 border-r border-black"></td>
                        <td className="py-1 px-2 border-r border-black text-right">Total</td>
                        <td className="py-1 px-1 border-r border-black"></td>
                        <td className="py-1 px-1 border-r border-black text-right whitespace-nowrap">
                          {totalQty} NOS
                        </td>
                        <td className="py-1 px-1 border-r border-black"></td>
                        <td className="py-1 px-1 border-r border-black"></td>
                        <td className="py-1 px-2 text-right font-mono text-[11px]">
                          ₹ {formatINR(previewInvoice.grandTotal)}
                        </td>
                      </tr>
                    </tbody>
                  </table>

                  {/* Amount Chargeable in words */}
                  <div className="border-t border-black p-1.5 flex justify-between items-start">
                    <div>
                      <div className="text-[9px] text-neutral-600">Amount Chargeable (in words)</div>
                      <div className="font-bold text-[11px] text-black">
                        {amountInWordsINR(previewInvoice.grandTotal)}
                      </div>
                    </div>
                    <div className="text-[9px] italic font-medium">E. &amp; O.E</div>
                  </div>

                  {/* Multi-Rate HSN/SAC Tax Summary Table (shown only after finalization) */}
                  {docMeta.showOfficialTaxSummary && hsnRows.length > 0 && (
                    <>
                      <table className="w-full border-t border-black border-collapse text-[9.5px] table-fixed">
                        <thead>
                          <tr className="border-b border-black text-center bg-neutral-50/50">
                            <th
                              rowSpan={2}
                              className="w-[30%] py-1 px-1 border-r border-black text-left"
                            >
                              HSN/SAC
                            </th>
                            <th
                              rowSpan={2}
                              className="w-[18%] py-1 px-1 border-r border-black text-right"
                            >
                              Taxable Value
                            </th>
                            <th colSpan={2} className="w-[22%] py-0.5 px-1 border-r border-black">
                              {previewInvoice.isInterState ? 'IGST' : 'CGST'}
                            </th>
                            <th colSpan={2} className="w-[22%] py-0.5 px-1 border-r border-black">
                              {previewInvoice.isInterState ? 'Cess' : 'SGST/UTGST'}
                            </th>
                            <th rowSpan={2} className="w-[18%] py-1 px-1 text-right">
                              Total Tax Amount
                            </th>
                          </tr>
                          <tr className="border-b border-black text-center bg-neutral-50/50">
                            <th className="w-[9%] py-0.5 px-1 border-r border-black text-right">
                              Rate
                            </th>
                            <th className="w-[13%] py-0.5 px-1 border-r border-black text-right">
                              Amount
                            </th>
                            <th className="w-[9%] py-0.5 px-1 border-r border-black text-right">
                              Rate
                            </th>
                            <th className="w-[13%] py-0.5 px-1 border-r border-black text-right">
                              Amount
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {hsnRows.map((row) => (
                            <tr
                              key={`${row.hsnCode}-${row.gstRate}`}
                              className="border-b border-black"
                            >
                              <td className="py-1 px-1 border-r border-black font-mono">
                                {row.hsnCode}
                              </td>
                              <td className="py-1 px-1 border-r border-black text-right font-mono">
                                {formatINR(row.taxableValue)}
                              </td>
                              <td className="py-1 px-1 border-r border-black text-right font-mono">
                                {(previewInvoice.isInterState ? row.igstRate : row.cgstRate).toFixed(
                                  2
                                )}
                                %
                              </td>
                              <td className="py-1 px-1 border-r border-black text-right font-mono">
                                {formatINR(
                                  previewInvoice.isInterState ? row.igstAmount : row.cgstAmount
                                )}
                              </td>
                              <td className="py-1 px-1 border-r border-black text-right font-mono">
                                {(previewInvoice.isInterState ? 0 : row.sgstRate).toFixed(2)}%
                              </td>
                              <td className="py-1 px-1 border-r border-black text-right font-mono">
                                {formatINR(previewInvoice.isInterState ? 0 : row.sgstAmount)}
                              </td>
                              <td className="py-1 px-1 text-right font-mono">
                                {formatINR(row.totalTaxAmount)}
                              </td>
                            </tr>
                          ))}
                          <tr className="font-bold border-b border-black">
                            <td className="py-1 px-1 border-r border-black">Total</td>
                            <td className="py-1 px-1 border-r border-black text-right font-mono">
                              {formatINR(previewInvoice.taxableTotal)}
                            </td>
                            <td className="py-1 px-1 border-r border-black"></td>
                            <td className="py-1 px-1 border-r border-black text-right font-mono">
                              {formatINR(
                                previewInvoice.isInterState
                                  ? previewInvoice.igstTotal
                                  : previewInvoice.cgstTotal
                              )}
                            </td>
                            <td className="py-1 px-1 border-r border-black"></td>
                            <td className="py-1 px-1 border-r border-black text-right font-mono">
                              {formatINR(
                                previewInvoice.isInterState ? 0 : previewInvoice.sgstTotal
                              )}
                            </td>
                            <td className="py-1 px-1 text-right font-mono">
                              {formatINR(totalTax)}
                            </td>
                          </tr>
                        </tbody>
                      </table>

                      <div className="border-b border-black p-1.5 font-bold text-[10px]">
                        Tax Amount (in words) : {amountInWordsINR(totalTax)}
                      </div>
                    </>
                  )}

                  {/* Footer Box */}
                  <div className="flex border-t border-black">
                    <div className="w-1/2 border-r border-black p-2 flex flex-col justify-between text-[9.5px]">
                      <div>
                        <div className="font-bold underline">Declaration</div>
                        <p className="mt-1 leading-snug">
                          {state.profile.invoiceDeclaration?.trim() ||
                            'We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.'}
                        </p>
                      </div>
                      {state.profile.invoiceFooterNote?.trim() && (
                        <div className="mt-2 text-neutral-700 leading-tight whitespace-pre-line">
                          {state.profile.invoiceFooterNote.trim()}
                        </div>
                      )}
                    </div>

                    <div className="w-1/2 p-2 flex flex-col justify-between text-[9.5px]">
                      <div>
                        <div className="font-bold text-[10px]">Company&apos;s Bank Details</div>
                        {(state.profile.bankName ||
                          state.profile.bankAccountNumber ||
                          state.profile.bankBranchIfsc) && (
                          <div className="grid grid-cols-[100px_1fr] mt-1 gap-y-0.5">
                            {state.profile.bankName && (
                              <>
                                <span className="text-neutral-700">Bank Name</span>
                                <span className="font-medium">: {state.profile.bankName}</span>
                              </>
                            )}
                            {state.profile.bankAccountNumber && (
                              <>
                                <span className="text-neutral-700">A/c No.</span>
                                <span className="font-mono font-medium">
                                  : {state.profile.bankAccountNumber}
                                </span>
                              </>
                            )}
                            {state.profile.bankBranchIfsc && (
                              <>
                                <span className="text-neutral-700">Branch &amp; IFS Code</span>
                                <span className="font-mono font-medium">
                                  : {state.profile.bankBranchIfsc}
                                </span>
                              </>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="mt-4 pt-1.5 border-t border-neutral-300">
                        <div className="text-right font-bold text-[10px]">for {sellerTitle}</div>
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

                <div className="text-center text-[9px] mt-1 space-y-0.5 text-neutral-600">
                  <div>
                    SUBJECT TO{' '}
                    {state.profile.state ? state.profile.state.toUpperCase() : 'MAHARASHTRA'}{' '}
                    JURISDICTION
                  </div>
                  <div>{docMeta.footerGeneratedNote}</div>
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
            : `Sales Return (${reverseTarget?.invoice.invoiceNumber || ''})`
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

      {/* Owner Password-Protected Delete Bill Modal */}
      <DialogModal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title={deleteTarget ? `Delete Bill ${deleteTarget.invoiceNumber}` : 'Delete Bill'}
        description="Removes the bill and any associated payment, ledger, journal, and stock impact. Requires Owner password."
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleDeleteInvoiceSubmit} className="space-y-4">
          <div>
            <Label htmlFor="del-inv-email">Owner Email</Label>
            <Input
              id="del-inv-email"
              type="email"
              required
              value={deleteAuth.email}
              onChange={(e) => setDeleteAuth({ ...deleteAuth, email: e.target.value })}
            />
          </div>
          <div>
            <Label htmlFor="del-inv-pass">Owner Password</Label>
            <Input
              id="del-inv-pass"
              type="password"
              required
              value={deleteAuth.password}
              onChange={(e) => setDeleteAuth({ ...deleteAuth, password: e.target.value })}
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E7EB]">
            <Button type="button" variant="secondary" onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="destructive" disabled={submitting}>
              {submitting ? 'Deleting...' : 'Confirm Delete Bill'}
            </Button>
          </div>
        </form>
      </DialogModal>
    </div>
  );
}
