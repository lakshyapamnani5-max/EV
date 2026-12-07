import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Plus,
  Search,
  FileText,
  Download,
  Eye,
  EyeOff,
  RotateCcw,
  ReceiptText,
  Trash2,
  Truck,
} from 'lucide-react';
import { useErp } from '../../contexts/ErpContext';
import { erpClient } from '../../services/database/client';
import { INDIAN_STATES } from '../../constants';
import {
  Button,
  Card,
  DialogModal,
  Input,
  Label,
  SegmentedTabs,
  Select,
} from '../../components/ui/primitives';
import { downloadCSV, formatDateIN, formatINR, todayISO } from '../../utils/format';
import { computeDealerCommissionSummary } from '../../services/billing/engine';
import type {
  BusinessDatabaseState,
  CreditNoteType,
  CustomerKycRecord,
  DealerStockAssignmentRecord,
  PartyCategory,
  PartyRecord,
} from '../../types';

type StatementTab = 'ledger' | 'credit_notes' | 'dealer_ledger';

export function PartiesPage() {
  const { user, state, setStateDirectly, notify } = useErp();
  const navigate = useNavigate();

  const [categoryFilter, setCategoryFilter] = useState<'ALL' | PartyCategory>('ALL');
  const [search, setSearch] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const [selectedPartyId, setSelectedPartyId] = useState<string | null>(null);
  const [statementTab, setStatementTab] = useState<StatementTab>('ledger');
  const [submitting, setSubmitting] = useState(false);
  const [deletePartyTarget, setDeletePartyTarget] = useState<PartyRecord | null>(null);
  const [deletePartyAuth, setDeletePartyAuth] = useState({ email: '', password: '' });

  // KYC Reveal (Owner / Manager only)
  const [revealedKyc, setRevealedKyc] = useState<CustomerKycRecord | null>(null);
  const [kycLoading, setKycLoading] = useState(false);

  // Create Credit Note Modal
  const [cnModalOpen, setCnModalOpen] = useState(false);
  const [cnForm, setCnForm] = useState({
    originalInvoiceId: '',
    date: todayISO(),
    type: 'Partial' as CreditNoteType,
    amount: '',
    gstRate: '5',
    reason: '',
    refundMode: 'None' as 'None' | 'Cash' | 'Bank' | 'UPI' | 'Card',
    refundAmount: '0',
    includesPhysicalReturn: false,
    returnedVehicleId: '',
    returnedSparePartId: '',
    returnedSpareQty: '1',
  });

  // Return Unsold Dealer Stock Modal
  const [returnAssignment, setReturnAssignment] = useState<DealerStockAssignmentRecord | null>(
    null
  );
  const [returnQty, setReturnQty] = useState('1');
  const [returnReason, setReturnReason] = useState('');

  const [form, setForm] = useState({
    name: '',
    category: 'Customer' as PartyCategory,
    mobile: '',
    address: '',
    gstin: '',
    aadhaarNumber: '',
    panNumber: '',
    stateCode: '27',
    openingType: 'receivable' as 'receivable' | 'payable',
    openingAmount: '0',
    notes: '',
  });

  const canRevealKyc = user?.role === 'owner' || user?.role === 'manager';

  const selectedParty: PartyRecord | null = useMemo(() => {
    if (!state || !selectedPartyId) return null;
    return state.parties[selectedPartyId] || null;
  }, [state, selectedPartyId]);

  const parties = useMemo(() => {
    if (!state) return [];
    const q = search.trim().toLowerCase();
    return Object.values(state.parties)
      .filter((p) => (categoryFilter === 'ALL' ? true : p.category === categoryFilter))
      .filter((p) =>
        !q
          ? true
          : [p.name, p.mobile, p.address, p.gstin || ''].join(' ').toLowerCase().includes(q)
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [state, categoryFilter, search]);

  const statementEntries = useMemo(() => {
    if (!state || !selectedParty) return [];
    return Object.values(state.partyLedgers)
      .filter((e) => e.partyId === selectedParty.id)
      .sort((a, b) => a.createdAt - b.createdAt);
  }, [state, selectedParty]);

  const customerInvoices = useMemo(() => {
    if (!state || !selectedParty) return [];
    return Object.values(state.sales)
      .filter((inv) => inv.customerId === selectedParty.id && inv.status !== 'Cancelled')
      .sort((a, b) => b.createdAt - a.createdAt);
  }, [state, selectedParty]);

  const customerCreditNotes = useMemo(() => {
    if (!state || !selectedParty) return [];
    return Object.values(state.creditNotes || {})
      .filter((cn) => cn.customerId === selectedParty.id)
      .sort((a, b) => b.createdAt - a.createdAt);
  }, [state, selectedParty]);

  const dealerAssignments = useMemo(() => {
    if (!state || !selectedParty) return [];
    return Object.values(state.dealerAssignments || {})
      .filter((a) => a.dealerId === selectedParty.id)
      .sort((a, b) => b.createdAt - a.createdAt);
  }, [state, selectedParty]);

  const dealerVehiclesHeld = useMemo(() => {
    if (!state || !selectedParty) return [];
    return Object.values(state.vehicles).filter(
      (v) => v.status === 'With Dealer' && v.assignedDealerId === selectedParty.id
    );
  }, [state, selectedParty]);

  if (!state) return null;

  const totalToReceive = Object.values(state.parties)
    .filter((p) => p.currentBalance > 0)
    .reduce((s, p) => s + p.currentBalance, 0);

  const totalToPay = Object.values(state.parties)
    .filter((p) => p.currentBalance < 0)
    .reduce((s, p) => s + Math.abs(p.currentBalance), 0);

  const openPartyStatement = (party: PartyRecord, initialTab: StatementTab = 'ledger') => {
    setSelectedPartyId(party.id);
    setStatementTab(initialTab);
    setRevealedKyc(null);
  };

  const handleDeletePartySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deletePartyTarget) return;
    setSubmitting(true);
    try {
      const res = (await erpClient.deleteParty({
        partyId: deletePartyTarget.id,
        ownerEmail: deletePartyAuth.email,
        ownerPassword: deletePartyAuth.password,
      })) as { state?: BusinessDatabaseState };
      if (res.state) setStateDirectly(res.state);
      if (selectedPartyId === deletePartyTarget.id) setSelectedPartyId(null);
      notify('success', `Party "${deletePartyTarget.name}" and associated amounts deleted.`);
      setDeletePartyTarget(null);
      setDeletePartyAuth({ email: '', password: '' });
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleRevealKyc = async () => {
    if (!selectedParty) return;
    if (revealedKyc) {
      setRevealedKyc(null);
      return;
    }
    setKycLoading(true);
    try {
      const res = (await erpClient.getCustomerKyc(selectedParty.id)) as {
        kyc?: CustomerKycRecord | null;
      };
      if (!res.kyc || (!res.kyc.aadhaarNumber && !res.kyc.panNumber)) {
        notify('info', 'No unmasked Aadhaar or PAN stored for this party.');
        return;
      }
      setRevealedKyc(res.kyc);
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setKycLoading(false);
    }
  };

  const handleAddParty = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const stateObj = INDIAN_STATES.find((s) => s.code === form.stateCode);
      const rawAmt = Math.abs(Number(form.openingAmount || 0));
      const signedOpening = form.openingType === 'payable' ? -rawAmt : rawAmt;

      const res = (await erpClient.createParty({
        name: form.name,
        category: form.category,
        mobile: form.mobile,
        address: form.address,
        gstin: form.gstin,
        aadhaarNumber: form.aadhaarNumber.trim() || undefined,
        panNumber: form.panNumber.trim().toUpperCase() || undefined,
        state: stateObj?.name || state.profile.state,
        stateCode: form.stateCode,
        openingBalance: signedOpening,
        notes: form.notes,
      })) as { state?: BusinessDatabaseState };

      if (res.state) setStateDirectly(res.state);
      notify('success', `${form.category} "${form.name}" saved.`);
      setAddOpen(false);
      setForm({
        name: '',
        category: 'Customer',
        mobile: '',
        address: '',
        gstin: '',
        aadhaarNumber: '',
        panNumber: '',
        stateCode: '27',
        openingType: 'receivable',
        openingAmount: '0',
        notes: '',
      });
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateCreditNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedParty) return;
    setSubmitting(true);
    try {
      const returnedVehicleIds =
        cnForm.includesPhysicalReturn && cnForm.returnedVehicleId
          ? [cnForm.returnedVehicleId]
          : undefined;
      const returnedSpareItems =
        cnForm.includesPhysicalReturn && cnForm.returnedSparePartId
          ? [
              {
                sparePartId: cnForm.returnedSparePartId,
                quantity: Math.max(1, Number(cnForm.returnedSpareQty || 1)),
              },
            ]
          : undefined;

      const res = (await erpClient.createCreditNote({
        customerId: selectedParty.id,
        originalInvoiceId: cnForm.originalInvoiceId || undefined,
        date: cnForm.date,
        type: cnForm.type,
        reason: cnForm.reason,
        amount: Number(cnForm.amount || 0),
        gstRate: Number(cnForm.gstRate || 0),
        includesPhysicalReturn: cnForm.includesPhysicalReturn,
        returnedVehicleIds,
        returnedSpareItems,
        refundMode: cnForm.refundMode,
        refundAmount: cnForm.refundMode === 'None' ? 0 : Number(cnForm.refundAmount || 0),
      })) as { creditNote?: { creditNoteNumber?: string }; state?: BusinessDatabaseState };

      if (res.state) setStateDirectly(res.state);
      notify('success', `Credit Note ${res.creditNote?.creditNoteNumber || ''} created.`);
      setCnModalOpen(false);
      setCnForm({
        originalInvoiceId: '',
        date: todayISO(),
        type: 'Partial',
        amount: '',
        gstRate: '5',
        reason: '',
        refundMode: 'None',
        refundAmount: '0',
        includesPhysicalReturn: false,
        returnedVehicleId: '',
        returnedSparePartId: '',
        returnedSpareQty: '1',
      });
      setStatementTab('credit_notes');
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleReturnDealerStock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!returnAssignment) return;
    setSubmitting(true);
    try {
      const res = (await erpClient.returnDealerStock(returnAssignment.id, {
        returnQuantity: Number(returnQty || 1),
        returnDate: todayISO(),
        reason: returnReason.trim() || 'Returned unsold stock from dealer',
      })) as { state?: BusinessDatabaseState };
      if (res.state) setStateDirectly(res.state);
      notify('success', `Returned unsold stock from ${returnAssignment.dealerName}.`);
      setReturnAssignment(null);
      setReturnReason('');
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const exportStatement = () => {
    if (!selectedParty) return;
    downloadCSV(
      `statement-${selectedParty.name.replace(/\s+/g, '-').toLowerCase()}.csv`,
      ['Date', 'Reference', 'Description', 'Amount Change (INR)', 'Running Balance (INR)'],
      statementEntries.map((e) => [
        formatDateIN(e.date),
        e.referenceNumber,
        e.description,
        e.amountDelta.toFixed(2),
        e.runningBalance.toFixed(2),
      ])
    );
  };

  const renderPlainBalance = (bal: number) => {
    if (bal > 0.01) {
      return (
        <div className="text-right">
          <p className="font-semibold text-[#D97706] num-cell">{formatINR(bal)}</p>
          <p className="text-[11px] text-[#737373]">To Receive</p>
        </div>
      );
    }
    if (bal < -0.01) {
      return (
        <div className="text-right">
          <p className="font-semibold text-[#DC2626] num-cell">{formatINR(Math.abs(bal))}</p>
          <p className="text-[11px] text-[#737373]">To Pay</p>
        </div>
      );
    }
    return (
      <div className="text-right">
        <p className="font-medium text-[#16A34A] num-cell">₹0.00</p>
        <p className="text-[11px] text-[#737373]">Settled</p>
      </div>
    );
  };

  // Dealer Ledger Aggregations
  const dealerSummary = useMemo(() => {
    if (!state || !selectedParty) {
      return {
        dispatchedValue: 0,
        soldValue: 0,
        returnedValue: 0,
        expectedCommission: 0,
        earnedCommission: 0,
        paidCommission: 0,
        advanceTotal: 0,
        heldUnits: 0,
      };
    }
    return computeDealerCommissionSummary(state, selectedParty.id);
  }, [state, selectedParty]);

  return (
    <div className="space-y-6">
      {/* Plain-Language Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card className="p-5">
          <p className="text-xs text-[#737373]">Total Parties</p>
          <p className="mt-1.5 text-2xl font-semibold num-cell text-[#171717]">
            {Object.keys(state.parties).length}
          </p>
          <p className="mt-1 text-xs text-[#737373]">Customers, Dealers, Suppliers &amp; Others</p>
        </Card>
        <Card className="p-5">
          <p className="text-xs text-[#737373]">Total Money to Receive</p>
          <p className="mt-1.5 text-2xl font-semibold num-cell text-[#D97706]">
            {formatINR(totalToReceive)}
          </p>
          <p className="mt-1 text-xs text-[#737373]">Customer &amp; dealer dues receivable</p>
        </Card>
        <Card className="p-5">
          <p className="text-xs text-[#737373]">Total Money to Pay</p>
          <p className="mt-1.5 text-2xl font-semibold num-cell text-[#DC2626]">
            {formatINR(totalToPay)}
          </p>
          <p className="mt-1 text-xs text-[#737373]">Supplier bills &amp; advances</p>
        </Card>
      </div>

      {/* Filters & Action */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedTabs
          value={categoryFilter}
          onChange={setCategoryFilter}
          tabs={[
            { id: 'ALL', label: 'All Parties' },
            { id: 'Customer', label: 'Customers' },
            { id: 'Dealer', label: 'Dealers' },
            { id: 'Supplier', label: 'Suppliers' },
            { id: 'Both', label: 'Both' },
            { id: 'Other', label: 'Other' },
          ]}
        />

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative w-64">
            <Search className="h-4 w-4 text-[#737373] absolute left-3 top-1/2 -translate-y-1/2" />
            <Input
              aria-label="Search parties"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9"
            />
          </div>
          <Button onClick={() => setAddOpen(true)}>
            <Plus className="h-4 w-4" />
            <span>Add Party</span>
          </Button>
        </div>
      </div>

      {/* Unified Parties Table */}
      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-xs font-medium text-[#737373]">
                <th className="py-3 px-5">Party Name</th>
                <th className="py-3 px-4">Category</th>
                <th className="py-3 px-4">Contact &amp; KYC (Masked)</th>
                <th className="py-3 px-4 text-right">Current Balance</th>
                <th className="py-3 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9] text-sm">
              {parties.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-xs text-[#737373]">
                    No matching parties found.
                  </td>
                </tr>
              ) : (
                parties.map((party) => {
                  const isDealer = party.category === 'Dealer';
                  return (
                    <tr key={party.id} className="hover:bg-[#F8FAFC]">
                      <td className="py-3.5 px-5">
                        <p className="font-medium text-[#171717]">{party.name}</p>
                        <p className="text-xs text-[#737373] truncate max-w-xs">{party.address}</p>
                      </td>
                      <td className="py-3.5 px-4 text-xs font-medium text-[#525252]">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-full text-[11px] ${
                            isDealer
                              ? 'bg-[#FFF7ED] text-[#C2410C] border border-[#FED7AA]'
                              : 'bg-[#F1F5F9] text-[#475569]'
                          }`}
                        >
                          {party.category}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-xs font-mono text-[#525252]">
                        <p>{party.mobile}</p>
                        {party.gstin && <p className="text-[#737373]">GSTIN: {party.gstin}</p>}
                        {party.aadhaarMasked && (
                          <p className="text-[#737373]">Aadhaar: {party.aadhaarMasked}</p>
                        )}
                        {party.panMasked && (
                          <p className="text-[#737373]">PAN: {party.panMasked}</p>
                        )}
                      </td>
                      <td className="py-3.5 px-4">{renderPlainBalance(party.currentBalance)}</td>
                      <td className="py-3.5 px-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => openPartyStatement(party, 'ledger')}
                          >
                            <FileText className="h-3.5 w-3.5" />
                            <span>Statement</span>
                          </Button>
                          {isDealer && (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => openPartyStatement(party, 'dealer_ledger')}
                            >
                              <Truck className="h-3.5 w-3.5" />
                              <span>Dealer Ledger</span>
                            </Button>
                          )}
                          {party.currentBalance > 0.01 && (
                            <Button
                              size="sm"
                              onClick={() => navigate(`/money?action=receive&partyId=${party.id}`)}
                            >
                              Receive
                            </Button>
                          )}
                          {party.currentBalance < -0.01 && (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => navigate(`/money?action=pay&partyId=${party.id}`)}
                            >
                              Pay
                            </Button>
                          )}
                          <Button
                            variant="ghost"
                            size="sm"
                            title="Delete Party (Owner Password Protected)"
                            onClick={() => {
                              setDeletePartyTarget(party);
                              setDeletePartyAuth({ email: user?.email || '', password: '' });
                            }}
                          >
                            <Trash2 className="h-3.5 w-3.5 text-[#DC2626]" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Add Party Modal */}
      <DialogModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        title="Add New Party"
        description="Customers, dealers (sales on approval), suppliers, lenders, or advances."
      >
        <form onSubmit={handleAddParty} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <Label htmlFor="pty-name">Full Name / Business Name</Label>
              <Input
                id="pty-name"
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="pty-cat">Category</Label>
              <Select
                id="pty-cat"
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value as PartyCategory })}
              >
                <option value="Customer">Customer</option>
                <option value="Dealer">Dealer (Sales on Approval)</option>
                <option value="Supplier">Supplier</option>
                <option value="Both">Both (Customer &amp; Supplier)</option>
                <option value="Other">Other (Loan / Deposit / Advance)</option>
              </Select>
            </div>
            <div>
              <Label htmlFor="pty-mob">Mobile Number</Label>
              <Input
                id="pty-mob"
                required
                value={form.mobile}
                onChange={(e) => setForm({ ...form, mobile: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="pty-gst">GSTIN (Optional)</Label>
              <Input
                id="pty-gst"
                className="font-mono uppercase"
                value={form.gstin}
                onChange={(e) => setForm({ ...form, gstin: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="pty-aadhaar">Aadhaar Number (Optional, Restricted KYC)</Label>
              <Input
                id="pty-aadhaar"
                maxLength={12}
                className="font-mono"
                value={form.aadhaarNumber}
                onChange={(e) =>
                  setForm({ ...form, aadhaarNumber: e.target.value.replace(/\D/g, '').slice(0, 12) })
                }
              />
            </div>
            <div>
              <Label htmlFor="pty-pan">PAN Number (Optional, Restricted KYC)</Label>
              <Input
                id="pty-pan"
                maxLength={10}
                className="font-mono uppercase"
                value={form.panNumber}
                onChange={(e) => setForm({ ...form, panNumber: e.target.value.toUpperCase() })}
              />
            </div>
            <div className="sm:col-span-2">
              <Label htmlFor="pty-addr">Address</Label>
              <Input
                id="pty-addr"
                required
                value={form.address}
                onChange={(e) => setForm({ ...form, address: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="pty-state">State (for CGST/SGST vs IGST)</Label>
              <Select
                id="pty-state"
                value={form.stateCode}
                onChange={(e) => setForm({ ...form, stateCode: e.target.value })}
              >
                {INDIAN_STATES.map((st) => (
                  <option key={st.code} value={st.code}>
                    {st.name} ({st.code})
                  </option>
                ))}
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label htmlFor="pty-otype">Opening Type</Label>
                <Select
                  id="pty-otype"
                  value={form.openingType}
                  onChange={(e) =>
                    setForm({ ...form, openingType: e.target.value as 'receivable' | 'payable' })
                  }
                >
                  <option value="receivable">To Receive</option>
                  <option value="payable">To Pay</option>
                </Select>
              </div>
              <div>
                <Label htmlFor="pty-oamt">Opening (₹)</Label>
                <Input
                  id="pty-oamt"
                  type="number"
                  min="0"
                  value={form.openingAmount}
                  onChange={(e) => setForm({ ...form, openingAmount: e.target.value })}
                />
              </div>
            </div>
            <div className="sm:col-span-2">
              <Label htmlFor="pty-notes">Notes (Optional)</Label>
              <Input
                id="pty-notes"
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E7EB]">
            <Button type="button" variant="secondary" onClick={() => setAddOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? 'Saving...' : 'Save Party'}
            </Button>
          </div>
        </form>
      </DialogModal>

      {/* Individual Party Ledger Statement, Credit Notes & Dealer Ledger Modal */}
      <DialogModal
        open={Boolean(selectedParty)}
        onClose={() => {
          setSelectedPartyId(null);
          setRevealedKyc(null);
        }}
        title={selectedParty ? `Ledger: ${selectedParty.name}` : 'Statement'}
        description={
          selectedParty
            ? `${selectedParty.category} · ${selectedParty.mobile} · ${selectedParty.address}`
            : ''
        }
        maxWidthClass="max-w-4xl"
      >
        {selectedParty && (
          <div className="space-y-4">
            {/* Standing + Masked KYC + Actions */}
            <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB]">
              <div className="space-y-1">
                <p className="text-xs text-[#737373]">Current Net Standing</p>
                <p className="text-lg font-semibold num-cell text-[#171717]">
                  {selectedParty.currentBalance > 0.01
                    ? `${formatINR(selectedParty.currentBalance)} To Receive`
                    : selectedParty.currentBalance < -0.01
                    ? `${formatINR(Math.abs(selectedParty.currentBalance))} To Pay`
                    : '₹0.00 Settled'}
                </p>
                {(selectedParty.aadhaarMasked || selectedParty.panMasked) && (
                  <div className="flex flex-wrap items-center gap-3 text-xs font-mono text-[#525252] pt-1">
                    {selectedParty.aadhaarMasked && (
                      <span>
                        Aadhaar:{' '}
                        {revealedKyc?.aadhaarNumber
                          ? revealedKyc.aadhaarNumber
                          : selectedParty.aadhaarMasked}
                      </span>
                    )}
                    {selectedParty.panMasked && (
                      <span>
                        PAN:{' '}
                        {revealedKyc?.panNumber ? revealedKyc.panNumber : selectedParty.panMasked}
                      </span>
                    )}
                    {canRevealKyc && (
                      <button
                        type="button"
                        onClick={handleToggleRevealKyc}
                        disabled={kycLoading}
                        className="inline-flex items-center gap-1 text-[#C2410C] hover:underline font-sans"
                      >
                        {revealedKyc ? (
                          <>
                            <EyeOff className="h-3.5 w-3.5" />
                            <span>Hide KYC</span>
                          </>
                        ) : (
                          <>
                            <Eye className="h-3.5 w-3.5" />
                            <span>{kycLoading ? 'Loading...' : 'Reveal KYC'}</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {(selectedParty.category === 'Customer' ||
                  selectedParty.category === 'Dealer' ||
                  selectedParty.category === 'Both') && (
                  <Button
                    size="sm"
                    onClick={() => {
                      setCnForm({
                        originalInvoiceId: customerInvoices[0]?.id || '',
                        date: todayISO(),
                        type: 'Partial',
                        amount: '',
                        gstRate: '5',
                        reason: '',
                        refundMode: 'None',
                        refundAmount: '0',
                        includesPhysicalReturn: false,
                        returnedVehicleId: '',
                        returnedSparePartId: '',
                        returnedSpareQty: '1',
                      });
                      setCnModalOpen(true);
                    }}
                  >
                    <ReceiptText className="h-4 w-4" />
                    <span>+ Credit Note</span>
                  </Button>
                )}
                <Button variant="secondary" size="sm" onClick={exportStatement}>
                  <Download className="h-4 w-4" />
                  <span>Export CSV</span>
                </Button>
              </div>
            </div>

            <SegmentedTabs
              value={statementTab}
              onChange={setStatementTab}
              tabs={[
                { id: 'ledger', label: `Account Ledger (${statementEntries.length})` },
                { id: 'credit_notes', label: `Credit Notes (${customerCreditNotes.length})` },
                ...(selectedParty.category === 'Dealer' || dealerAssignments.length > 0
                  ? [
                      {
                        id: 'dealer_ledger' as StatementTab,
                        label: `Dealer Stock & Ledger (${dealerSummary.heldUnits} Held)`,
                      },
                    ]
                  : []),
              ]}
            />

            {/* Tab 1: Account Ledger */}
            {statementTab === 'ledger' && (
              <div className="overflow-x-auto border border-[#E5E7EB] rounded-lg">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-[#737373]">
                      <th className="py-2.5 px-4">Date</th>
                      <th className="py-2.5 px-3">Ref</th>
                      <th className="py-2.5 px-3">Description</th>
                      <th className="py-2.5 px-3 text-right">Change</th>
                      <th className="py-2.5 px-4 text-right">Balance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F1F5F9]">
                    {statementEntries.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-8 text-center text-[#737373]">
                          No transactions recorded for this party yet.
                        </td>
                      </tr>
                    ) : (
                      statementEntries.map((entry) => (
                        <tr key={entry.id}>
                          <td className="py-2.5 px-4 num-cell text-[#737373]">
                            {formatDateIN(entry.date)}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[#525252]">
                            {entry.referenceNumber}
                          </td>
                          <td className="py-2.5 px-3 text-[#171717]">{entry.description}</td>
                          <td
                            className={`py-2.5 px-3 text-right num-cell font-medium ${
                              entry.amountDelta >= 0 ? 'text-[#D97706]' : 'text-[#16A34A]'
                            }`}
                          >
                            {entry.amountDelta >= 0 ? '+' : ''}
                            {formatINR(entry.amountDelta)}
                          </td>
                          <td className="py-2.5 px-4 text-right num-cell font-medium text-[#171717]">
                            {formatINR(entry.runningBalance)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}

            {/* Tab 2: Credit Notes */}
            {statementTab === 'credit_notes' && (
              <div className="overflow-x-auto border border-[#E5E7EB] rounded-lg">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-[#737373]">
                      <th className="py-2.5 px-4">Credit Note #</th>
                      <th className="py-2.5 px-3">Date</th>
                      <th className="py-2.5 px-3">Type</th>
                      <th className="py-2.5 px-3">Original Invoice</th>
                      <th className="py-2.5 px-3">Reason &amp; Return</th>
                      <th className="py-2.5 px-3">Refund</th>
                      <th className="py-2.5 px-4 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F1F5F9]">
                    {customerCreditNotes.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-8 text-center text-[#737373]">
                          No credit notes issued for this party.
                        </td>
                      </tr>
                    ) : (
                      customerCreditNotes.map((cn) => (
                        <tr key={cn.id}>
                          <td className="py-2.5 px-4 font-mono font-medium text-[#171717]">
                            {cn.creditNoteNumber}
                          </td>
                          <td className="py-2.5 px-3 num-cell text-[#737373]">
                            {formatDateIN(cn.date)}
                          </td>
                          <td className="py-2.5 px-3 text-[#525252]">{cn.type}</td>
                          <td className="py-2.5 px-3 font-mono text-[#525252]">
                            {cn.originalInvoiceNumber || '—'}
                          </td>
                          <td className="py-2.5 px-3 text-[#171717]">
                            <p>{cn.reason}</p>
                            {cn.includesPhysicalReturn && (
                              <span className="inline-block mt-0.5 text-[10px] px-1.5 py-0.5 rounded bg-[#ECFDF5] text-[#047857]">
                                Physical Stock Returned
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-[#525252]">
                            {cn.refundStatus === 'Refunded'
                              ? `${formatINR(cn.refundAmount)} (${cn.refundMode})`
                              : cn.refundStatus}
                          </td>
                          <td className="py-2.5 px-4 text-right num-cell font-semibold text-[#16A34A]">
                            -{formatINR(cn.totalAmount)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}

            {/* Tab 3: Dedicated Dealer Stock & Ledger */}
            {statementTab === 'dealer_ledger' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-[#737373]">
                    Dispatched stock held by {selectedParty.name}, expected/earned commissions &amp; returns.
                  </p>
                  <Button
                    size="sm"
                    onClick={() => navigate(`/stock?tab=dealer_stock&dealerId=${selectedParty.id}`)}
                  >
                    <Truck className="h-3.5 w-3.5" />
                    <span>Add Dealer Stock</span>
                  </Button>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="p-3 rounded-lg bg-[#FFF7ED] border border-[#FED7AA]">
                    <p className="text-[11px] text-[#9A3412]">Stock Dispatched Value</p>
                    <p className="text-sm font-semibold num-cell text-[#171717]">
                      {formatINR(dealerSummary.dispatchedValue)}
                    </p>
                    <p className="text-[10px] text-[#9A3412] mt-0.5">
                      Held Units: {dealerSummary.heldUnits} · Advance: {formatINR(dealerSummary.advanceTotal)}
                    </p>
                  </div>
                  <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB]">
                    <p className="text-[11px] text-[#737373]">Sold / Returned</p>
                    <p className="text-sm font-semibold num-cell text-[#171717]">
                      {formatINR(dealerSummary.soldValue)} / {formatINR(dealerSummary.returnedValue)}
                    </p>
                  </div>
                  <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB]">
                    <p className="text-[11px] text-[#737373]">Expected Commission</p>
                    <p className="text-sm font-semibold num-cell text-[#C2410C]">
                      {formatINR(dealerSummary.expectedCommission)}
                    </p>
                    <p className="text-[10px] text-[#737373] mt-0.5">
                      On non-returned dispatches
                    </p>
                  </div>
                  <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB]">
                    <p className="text-[11px] text-[#737373]">Earned / Paid Commission</p>
                    <p className="text-sm font-semibold num-cell text-[#171717]">
                      {formatINR(dealerSummary.earnedCommission)} /{' '}
                      {formatINR(dealerSummary.paidCommission)}
                    </p>
                    <p className="text-[10px] text-[#737373] mt-0.5">
                      Earned on finalized sales only
                    </p>
                  </div>
                </div>

                {dealerVehiclesHeld.length > 0 && (
                  <div className="p-3 rounded-lg bg-[#FFF7ED] border border-[#FED7AA] text-xs">
                    <p className="font-semibold text-[#9A3412] mb-1">
                      Vehicles Currently Held by Dealer ({dealerVehiclesHeld.length})
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {dealerVehiclesHeld.map((v) => (
                        <span
                          key={v.id}
                          className="px-2 py-1 rounded bg-white border border-[#FED7AA] font-mono text-[#171717]"
                        >
                          {v.brand} {v.model} ({v.chassisNumber})
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                <div className="overflow-x-auto border border-[#E5E7EB] rounded-lg">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-[#737373]">
                        <th className="py-2.5 px-4">Dispatch #</th>
                        <th className="py-2.5 px-3">Date</th>
                        <th className="py-2.5 px-3">Item / Serial</th>
                        <th className="py-2.5 px-3 text-right">Qty (Disp/Sold/Ret/Held)</th>
                        <th className="py-2.5 px-3 text-right">Agreed Price</th>
                        <th className="py-2.5 px-3">Status</th>
                        <th className="py-2.5 px-4 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F1F5F9]">
                      {dealerAssignments.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="py-8 text-center text-[#737373]">
                            No stock dispatched on approval to this dealer yet.
                          </td>
                        </tr>
                      ) : (
                        dealerAssignments.map((a) => (
                          <tr key={a.id}>
                            <td className="py-2.5 px-4 font-mono text-[#171717]">
                              {a.assignmentNumber}
                            </td>
                            <td className="py-2.5 px-3 num-cell text-[#737373]">
                              {formatDateIN(a.dispatchDate)}
                            </td>
                            <td className="py-2.5 px-3">
                              <p className="font-medium text-[#171717]">{a.itemName}</p>
                              <p className="font-mono text-[11px] text-[#737373]">
                                {a.skuOrChassis}
                              </p>
                            </td>
                            <td className="py-2.5 px-3 text-right num-cell text-[#525252]">
                              {a.quantity} / {a.soldQuantity} / {a.returnedQuantity} /{' '}
                              <span className="font-semibold text-[#C2410C]">
                                {a.remainingQuantity}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-right num-cell text-[#171717]">
                              {formatINR(a.agreedPrice)}
                            </td>
                            <td className="py-2.5 px-3 text-[#525252]">{a.status}</td>
                            <td className="py-2.5 px-4 text-right">
                              {a.remainingQuantity > 0 ? (
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => {
                                    setReturnAssignment(a);
                                    setReturnQty(String(a.remainingQuantity));
                                    setReturnReason('');
                                  }}
                                >
                                  <RotateCcw className="h-3.5 w-3.5" />
                                  <span>Return Unsold</span>
                                </Button>
                              ) : (
                                <span className="text-[#737373]">Settled</span>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </DialogModal>

      {/* Create Credit Note Modal */}
      <DialogModal
        open={cnModalOpen && Boolean(selectedParty)}
        onClose={() => setCnModalOpen(false)}
        title={`Create Credit Note — ${selectedParty?.name || ''}`}
        description="Reduces receivable balance and adjusts sales/GST. Inventory is restored ONLY when physical return is checked."
        maxWidthClass="max-w-xl"
      >
        <form onSubmit={handleCreateCreditNote} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <Label htmlFor="cn-type">Credit Note Type</Label>
              <Select
                id="cn-type"
                value={cnForm.type}
                onChange={(e) => {
                  const nextType = e.target.value as CreditNoteType;
                  const inv = customerInvoices.find((i) => i.id === cnForm.originalInvoiceId);
                  setCnForm({
                    ...cnForm,
                    type: nextType,
                    amount:
                      nextType === 'Full' && inv
                        ? String(Math.max(0, inv.grandTotal - (inv.creditedAmount || 0)))
                        : cnForm.amount,
                  });
                }}
              >
                <option value="Partial">Partial Credit Note</option>
                <option value="Full">Full Credit Note</option>
                <option value="Sales Return">Sales Return</option>
                <option value="Price Adjustment">Price Adjustment</option>
                <option value="Discount Adjustment">Discount Adjustment</option>
              </Select>
            </div>
            <div>
              <Label htmlFor="cn-date">Date</Label>
              <Input
                id="cn-date"
                type="date"
                required
                value={cnForm.date}
                onChange={(e) => setCnForm({ ...cnForm, date: e.target.value })}
              />
            </div>
            <div className="sm:col-span-2">
              <Label htmlFor="cn-inv">Original Invoice (Optional)</Label>
              <Select
                id="cn-inv"
                value={cnForm.originalInvoiceId}
                onChange={(e) => {
                  const invId = e.target.value;
                  const inv = customerInvoices.find((i) => i.id === invId);
                  setCnForm({
                    ...cnForm,
                    originalInvoiceId: invId,
                    amount:
                      cnForm.type === 'Full' && inv
                        ? String(Math.max(0, inv.grandTotal - (inv.creditedAmount || 0)))
                        : cnForm.amount,
                  });
                }}
              >
                <option value="">General Credit / Not tied to specific invoice</option>
                {customerInvoices.map((inv) => (
                  <option key={inv.id} value={inv.id}>
                    {inv.invoiceNumber} · {formatDateIN(inv.invoiceDate)} · Total{' '}
                    {formatINR(inv.grandTotal)}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="cn-amt">Credit Amount (₹)</Label>
              <Input
                id="cn-amt"
                type="number"
                step="0.01"
                min="1"
                required
                value={cnForm.amount}
                onChange={(e) => setCnForm({ ...cnForm, amount: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="cn-gst">GST Rate (%)</Label>
              <Select
                id="cn-gst"
                value={cnForm.gstRate}
                onChange={(e) => setCnForm({ ...cnForm, gstRate: e.target.value })}
              >
                <option value="5">5%</option>
                <option value="18">18%</option>
                <option value="0">0% (Exempt / Non-GST)</option>
              </Select>
            </div>
            <div>
              <Label htmlFor="cn-refmode">Refund Tracking Mode</Label>
              <Select
                id="cn-refmode"
                value={cnForm.refundMode}
                onChange={(e) =>
                  setCnForm({
                    ...cnForm,
                    refundMode: e.target.value as 'None' | 'Cash' | 'Bank' | 'UPI' | 'Card',
                  })
                }
              >
                <option value="None">Adjust Receivable Only (No Refund Paid)</option>
                <option value="Cash">Refund Paid via Cash</option>
                <option value="Bank">Refund Paid via Bank</option>
                <option value="UPI">Refund Paid via UPI</option>
                <option value="Card">Refund Paid via Card</option>
              </Select>
            </div>
            {cnForm.refundMode !== 'None' && (
              <div>
                <Label htmlFor="cn-refamt">Refund Amount (₹)</Label>
                <Input
                  id="cn-refamt"
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  value={cnForm.refundAmount}
                  onChange={(e) => setCnForm({ ...cnForm, refundAmount: e.target.value })}
                />
              </div>
            )}
            <div className="sm:col-span-2">
              <Label htmlFor="cn-reason">Reason</Label>
              <Input
                id="cn-reason"
                required
                value={cnForm.reason}
                onChange={(e) => setCnForm({ ...cnForm, reason: e.target.value })}
              />
            </div>
          </div>

          <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB] space-y-3">
            <label className="flex items-center gap-2 text-xs font-medium text-[#171717] cursor-pointer">
              <input
                type="checkbox"
                checked={cnForm.includesPhysicalReturn}
                onChange={(e) =>
                  setCnForm({ ...cnForm, includesPhysicalReturn: e.target.checked })
                }
                className="rounded border-[#CBD5E1] text-[#F57C00] focus:ring-[#F57C00]"
              />
              <span>Includes accepted physical stock return (restores selected stock)</span>
            </label>

            {cnForm.includesPhysicalReturn && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                <div>
                  <Label htmlFor="cn-ret-veh">Returned Vehicle (Optional)</Label>
                  <Select
                    id="cn-ret-veh"
                    value={cnForm.returnedVehicleId}
                    onChange={(e) =>
                      setCnForm({ ...cnForm, returnedVehicleId: e.target.value })
                    }
                  >
                    <option value="">None</option>
                    {Object.values(state.vehicles)
                      .filter(
                        (v) =>
                          v.status === 'Sold' &&
                          (!v.soldInvoiceId ||
                            customerInvoices.some((inv) => inv.id === v.soldInvoiceId))
                      )
                      .map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.brand} {v.model} ({v.chassisNumber})
                        </option>
                      ))}
                  </Select>
                </div>
                <div>
                  <Label htmlFor="cn-ret-part">Returned Part (Optional)</Label>
                  <Select
                    id="cn-ret-part"
                    value={cnForm.returnedSparePartId}
                    onChange={(e) =>
                      setCnForm({ ...cnForm, returnedSparePartId: e.target.value })
                    }
                  >
                    <option value="">None</option>
                    {Object.values(state.spareParts).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.sku})
                      </option>
                    ))}
                  </Select>
                </div>
                <div>
                  <Label htmlFor="cn-ret-qty">Returned Part Qty</Label>
                  <Input
                    id="cn-ret-qty"
                    type="number"
                    min="1"
                    value={cnForm.returnedSpareQty}
                    onChange={(e) => setCnForm({ ...cnForm, returnedSpareQty: e.target.value })}
                  />
                </div>
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E7EB]">
            <Button type="button" variant="secondary" onClick={() => setCnModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? 'Creating...' : 'Save Credit Note'}
            </Button>
          </div>
        </form>
      </DialogModal>

      {/* Return Unsold Stock from Dealer Modal */}
      <DialogModal
        open={Boolean(returnAssignment)}
        onClose={() => setReturnAssignment(null)}
        title="Return Unsold Stock from Dealer"
        description={
          returnAssignment
            ? `${returnAssignment.itemName} (${returnAssignment.skuOrChassis}) — Remaining Held: ${returnAssignment.remainingQuantity}`
            : ''
        }
      >
        {returnAssignment && (
          <form onSubmit={handleReturnDealerStock} className="space-y-4">
            <div>
              <Label htmlFor="ret-qty">Quantity to Return</Label>
              <Input
                id="ret-qty"
                type="number"
                min="1"
                max={returnAssignment.remainingQuantity}
                required
                disabled={returnAssignment.itemType === 'vehicle'}
                value={returnQty}
                onChange={(e) => setReturnQty(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="ret-reason">Return Note / Reason</Label>
              <Input
                id="ret-reason"
                value={returnReason}
                onChange={(e) => setReturnReason(e.target.value)}
              />
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E7EB]">
              <Button type="button" variant="secondary" onClick={() => setReturnAssignment(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={submitting}>
                {submitting ? 'Returning...' : 'Confirm Return to Stock'}
              </Button>
            </div>
          </form>
        )}
      </DialogModal>

      {/* Owner Password-Protected Delete Party Modal */}
      <DialogModal
        open={Boolean(deletePartyTarget)}
        onClose={() => setDeletePartyTarget(null)}
        title={deletePartyTarget ? `Delete Party: ${deletePartyTarget.name}` : 'Delete Party'}
        description="Deletes this party and removes any opening balance, ledger entries, and payments associated with them. Requires Owner password."
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleDeletePartySubmit} className="space-y-4">
          <div>
            <Label htmlFor="del-pty-email">Owner Email</Label>
            <Input
              id="del-pty-email"
              type="email"
              required
              value={deletePartyAuth.email}
              onChange={(e) => setDeletePartyAuth({ ...deletePartyAuth, email: e.target.value })}
            />
          </div>
          <div>
            <Label htmlFor="del-pty-pass">Owner Password</Label>
            <Input
              id="del-pty-pass"
              type="password"
              required
              value={deletePartyAuth.password}
              onChange={(e) => setDeletePartyAuth({ ...deletePartyAuth, password: e.target.value })}
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E7EB]">
            <Button type="button" variant="secondary" onClick={() => setDeletePartyTarget(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="destructive" disabled={submitting}>
              {submitting ? 'Deleting...' : 'Confirm Delete Party'}
            </Button>
          </div>
        </form>
      </DialogModal>
    </div>
  );
}
