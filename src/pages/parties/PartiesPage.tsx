import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, Search, FileText, Download } from 'lucide-react';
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
import { downloadCSV, formatDateIN, formatINR } from '../../utils/format';
import type { BusinessDatabaseState, PartyCategory, PartyRecord } from '../../types';

export function PartiesPage() {
  const { state, setStateDirectly, notify } = useErp();
  const navigate = useNavigate();

  const [categoryFilter, setCategoryFilter] = useState<'ALL' | PartyCategory>('ALL');
  const [search, setSearch] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const [selectedParty, setSelectedParty] = useState<PartyRecord | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [form, setForm] = useState({
    name: '',
    category: 'Customer' as PartyCategory,
    mobile: '',
    address: '',
    gstin: '',
    stateCode: '27',
    openingType: 'receivable' as 'receivable' | 'payable',
    openingAmount: '0',
    notes: '',
  });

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

  if (!state) return null;

  const totalToReceive = Object.values(state.parties)
    .filter((p) => p.currentBalance > 0)
    .reduce((s, p) => s + p.currentBalance, 0);

  const totalToPay = Object.values(state.parties)
    .filter((p) => p.currentBalance < 0)
    .reduce((s, p) => s + Math.abs(p.currentBalance), 0);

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

  return (
    <div className="space-y-6">
      {/* Plain-Language Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card className="p-5">
          <p className="text-xs text-[#737373]">Total Parties</p>
          <p className="mt-1.5 text-2xl font-semibold num-cell text-[#171717]">
            {Object.keys(state.parties).length}
          </p>
          <p className="mt-1 text-xs text-[#737373]">Customers, Suppliers &amp; Others</p>
        </Card>
        <Card className="p-5">
          <p className="text-xs text-[#737373]">Total Money to Receive</p>
          <p className="mt-1.5 text-2xl font-semibold num-cell text-[#D97706]">
            {formatINR(totalToReceive)}
          </p>
          <p className="mt-1 text-xs text-[#737373]">Customer dues &amp; loans receivable</p>
        </Card>
        <Card className="p-5">
          <p className="text-xs text-[#737373]">Total Money to Pay</p>
          <p className="mt-1.5 text-2xl font-semibold num-cell text-[#DC2626]">
            {formatINR(totalToPay)}
          </p>
          <p className="mt-1 text-xs text-[#737373]">Supplier bills &amp; money borrowed</p>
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
              placeholder="Name, mobile, GSTIN..."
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
                <th className="py-3 px-4">Contact &amp; GSTIN</th>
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
                parties.map((party) => (
                  <tr key={party.id} className="hover:bg-[#F8FAFC]">
                    <td className="py-3.5 px-5">
                      <p className="font-medium text-[#171717]">{party.name}</p>
                      <p className="text-xs text-[#737373] truncate max-w-xs">{party.address}</p>
                    </td>
                    <td className="py-3.5 px-4 text-xs font-medium text-[#525252]">
                      {party.category}
                    </td>
                    <td className="py-3.5 px-4 text-xs font-mono text-[#525252]">
                      <p>{party.mobile}</p>
                      {party.gstin && <p className="text-[#737373]">GSTIN: {party.gstin}</p>}
                    </td>
                    <td className="py-3.5 px-4">{renderPlainBalance(party.currentBalance)}</td>
                    <td className="py-3.5 px-5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => setSelectedParty(party)}
                        >
                          <FileText className="h-3.5 w-3.5" />
                          <span>Statement</span>
                        </Button>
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
                      </div>
                    </td>
                  </tr>
                ))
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
        description="Customers, suppliers, lenders, or staff advances in one unified directory."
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
                placeholder="15-character GSTIN"
                value={form.gstin}
                onChange={(e) => setForm({ ...form, gstin: e.target.value })}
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

      {/* Individual Party Ledger Statement Modal */}
      <DialogModal
        open={Boolean(selectedParty)}
        onClose={() => setSelectedParty(null)}
        title={selectedParty ? `Statement: ${selectedParty.name}` : 'Statement'}
        description={
          selectedParty
            ? `${selectedParty.category} · ${selectedParty.mobile} · ${selectedParty.address}`
            : ''
        }
        maxWidthClass="max-w-3xl"
      >
        {selectedParty && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB]">
              <div>
                <p className="text-xs text-[#737373]">Current Net Standing</p>
                <p className="text-lg font-semibold num-cell text-[#171717]">
                  {selectedParty.currentBalance > 0.01
                    ? `${formatINR(selectedParty.currentBalance)} To Receive`
                    : selectedParty.currentBalance < -0.01
                    ? `${formatINR(Math.abs(selectedParty.currentBalance))} To Pay`
                    : '₹0.00 Settled'}
                </p>
              </div>
              <Button variant="secondary" size="sm" onClick={exportStatement}>
                <Download className="h-4 w-4" />
                <span>Export CSV</span>
              </Button>
            </div>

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
          </div>
        )}
      </DialogModal>
    </div>
  );
}
