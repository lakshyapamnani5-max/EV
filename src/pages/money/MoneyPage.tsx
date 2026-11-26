import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  ArrowDownLeft,
  ArrowUpRight,
  ArrowLeftRight,
  Landmark,
} from 'lucide-react';
import { useErp } from '../../contexts/ErpContext';
import { erpClient } from '../../services/database/client';
import { getCashAndBankBalances } from '../../services/accounting/engine';
import { EXPENSE_ACCOUNTS } from '../../constants';
import {
  Button,
  Card,
  DialogModal,
  Input,
  Label,
  SegmentedTabs,
  Select,
} from '../../components/ui/primitives';
import { formatDateIN, formatINR, generateId, todayISO } from '../../utils/format';
import type { BusinessDatabaseState, ExpenseAccountCode, MoneyCategory } from '../../types';

const RECEIVE_CATEGORIES: MoneyCategory[] = [
  'Customer Payment',
  'Money Borrowed',
  'Advance Received',
  'Capital Introduced',
  'Other Receipt',
];

const PAY_CATEGORIES: MoneyCategory[] = [
  'Supplier Payment',
  'Expense',
  'Money Lent',
  'Advance Paid',
  'Owner Withdrawal',
  'Other Payment',
];

export function MoneyPage() {
  const { state, setStateDirectly, notify } = useErp();
  const [searchParams, setSearchParams] = useSearchParams();
  const [filterMode, setFilterMode] = useState<'ALL' | 'Cash' | 'Bank' | 'Expense'>('ALL');
  const [modalKind, setModalKind] = useState<null | 'receive' | 'pay' | 'cash_to_bank' | 'bank_to_cash'>(null);
  const [submitting, setSubmitting] = useState(false);

  const [form, setForm] = useState({
    date: todayISO(),
    category: 'Customer Payment' as MoneyCategory,
    mode: 'Cash' as 'Cash' | 'Bank' | 'UPI' | 'Card',
    amount: '',
    partyId: '',
    expenseAccountCode: '5600' as ExpenseAccountCode,
    description: '',
  });

  useEffect(() => {
    const action = searchParams.get('action');
    const prePartyId = searchParams.get('partyId') || '';
    if (action === 'receive') {
      setForm((f) => ({
        ...f,
        category: 'Customer Payment',
        partyId: prePartyId,
        mode: 'Cash',
      }));
      setModalKind('receive');
      setSearchParams({}, { replace: true });
    } else if (action === 'pay') {
      setForm((f) => ({
        ...f,
        category: prePartyId ? 'Supplier Payment' : 'Expense',
        partyId: prePartyId,
        mode: 'Bank',
      }));
      setModalKind('pay');
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  const balances = useMemo(() => (state ? getCashAndBankBalances(state) : null), [state]);

  const transactions = useMemo(() => {
    if (!state) return [];
    return Object.values(state.payments)
      .filter((t) => {
        if (filterMode === 'ALL') return true;
        if (filterMode === 'Expense') return t.category === 'Expense';
        if (filterMode === 'Cash') return t.mode === 'Cash' || t.category === 'Cash to Bank' || t.category === 'Bank to Cash';
        return t.mode !== 'Cash' || t.category === 'Cash to Bank' || t.category === 'Bank to Cash';
      })
      .sort((a, b) => b.createdAt - a.createdAt);
  }, [state, filterMode]);

  const parties = useMemo(
    () => (state ? Object.values(state.parties).sort((a, b) => a.name.localeCompare(b.name)) : []),
    [state]
  );

  if (!state || !balances) return null;

  const totalToReceive = Object.values(state.parties)
    .filter((p) => p.currentBalance > 0)
    .reduce((s, p) => s + p.currentBalance, 0);

  const totalToPay = Object.values(state.parties)
    .filter((p) => p.currentBalance < 0)
    .reduce((s, p) => s + Math.abs(p.currentBalance), 0);

  const openModal = (kind: 'receive' | 'pay' | 'cash_to_bank' | 'bank_to_cash') => {
    if (kind === 'receive') {
      setForm({
        date: todayISO(),
        category: 'Customer Payment',
        mode: 'Cash',
        amount: '',
        partyId: '',
        expenseAccountCode: '5600',
        description: '',
      });
    } else if (kind === 'pay') {
      setForm({
        date: todayISO(),
        category: 'Expense',
        mode: 'Cash',
        amount: '',
        partyId: '',
        expenseAccountCode: '5600',
        description: '',
      });
    } else if (kind === 'cash_to_bank') {
      setForm({
        date: todayISO(),
        category: 'Cash to Bank',
        mode: 'Cash',
        amount: '',
        partyId: '',
        expenseAccountCode: '5600',
        description: 'Cash deposited into dealership bank account',
      });
    } else {
      setForm({
        date: todayISO(),
        category: 'Bank to Cash',
        mode: 'Bank',
        amount: '',
        partyId: '',
        expenseAccountCode: '5600',
        description: 'Cash withdrawn from dealership bank account',
      });
    }
    setModalKind(kind);
  };

  const needsParty = [
    'Customer Payment',
    'Supplier Payment',
    'Money Lent',
    'Money Borrowed',
    'Advance Paid',
    'Advance Received',
  ].includes(form.category);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = (await erpClient.recordMoney({
        operationId: generateId('op_mon'),
        date: form.date,
        category: form.category,
        mode: form.mode,
        amount: Number(form.amount),
        partyId: needsParty ? form.partyId : undefined,
        expenseAccountCode: form.category === 'Expense' ? form.expenseAccountCode : undefined,
        description: form.description,
      })) as { state?: BusinessDatabaseState };

      if (res.state) setStateDirectly(res.state);
      notify('success', `${form.category} recorded — cash/bank & ledgers updated.`);
      setModalKind(null);
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* 4 Live Balance Cards (Read-only, derived from double-entry journal) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="p-5">
          <p className="text-xs text-[#737373]">Cash in Hand</p>
          <p className="mt-1.5 text-2xl font-semibold num-cell text-[#171717]">
            {formatINR(balances.cashInHand)}
          </p>
          <p className="mt-1 text-xs text-[#737373]">Auto-calculated from ledger</p>
        </Card>
        <Card className="p-5">
          <p className="text-xs text-[#737373]">Bank Balance</p>
          <p className="mt-1.5 text-2xl font-semibold num-cell text-[#171717]">
            {formatINR(balances.bankBalance)}
          </p>
          <p className="mt-1 text-xs text-[#737373]">Bank / UPI / Card account</p>
        </Card>
        <Card className="p-5">
          <p className="text-xs text-[#737373]">Money to Receive</p>
          <p className="mt-1.5 text-2xl font-semibold num-cell text-[#D97706]">
            {formatINR(totalToReceive)}
          </p>
          <p className="mt-1 text-xs text-[#737373]">
            Includes loans lent: {formatINR(balances.loansReceivable, false)}
          </p>
        </Card>
        <Card className="p-5">
          <p className="text-xs text-[#737373]">Money to Pay</p>
          <p className="mt-1.5 text-2xl font-semibold num-cell text-[#DC2626]">
            {formatINR(totalToPay)}
          </p>
          <p className="mt-1 text-xs text-[#737373]">
            Includes loans borrowed: {formatINR(balances.loansPayable, false)}
          </p>
        </Card>
      </div>

      {/* 4 Quick Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedTabs
          value={filterMode}
          onChange={setFilterMode}
          tabs={[
            { id: 'ALL', label: 'All Entries', count: Object.keys(state.payments).length },
            { id: 'Cash', label: 'Cashbook' },
            { id: 'Bank', label: 'Bankbook' },
            { id: 'Expense', label: 'Expenses' },
          ]}
        />

        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => openModal('receive')}>
            <ArrowDownLeft className="h-4 w-4" />
            <span>Receive Money</span>
          </Button>
          <Button variant="secondary" onClick={() => openModal('pay')}>
            <ArrowUpRight className="h-4 w-4 text-[#DC2626]" />
            <span>Pay Money</span>
          </Button>
          <Button variant="secondary" onClick={() => openModal('cash_to_bank')}>
            <Landmark className="h-4 w-4" />
            <span>Cash to Bank</span>
          </Button>
          <Button variant="secondary" onClick={() => openModal('bank_to_cash')}>
            <ArrowLeftRight className="h-4 w-4" />
            <span>Bank to Cash</span>
          </Button>
        </div>
      </div>

      {/* Transactions Table */}
      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-xs font-medium text-[#737373]">
                <th className="py-3 px-5">Date</th>
                <th className="py-3 px-4">Ref</th>
                <th className="py-3 px-4">Category</th>
                <th className="py-3 px-4">Party / Description</th>
                <th className="py-3 px-4">Mode</th>
                <th className="py-3 px-5 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9] text-sm">
              {transactions.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-xs text-[#737373]">
                    No cash or bank entries recorded yet.
                  </td>
                </tr>
              ) : (
                transactions.map((t) => (
                  <tr key={t.id} className="hover:bg-[#F8FAFC]">
                    <td className="py-3.5 px-5 text-xs num-cell text-[#737373]">
                      {formatDateIN(t.date)}
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs text-[#525252]">
                      {t.referenceNumber}
                    </td>
                    <td className="py-3.5 px-4 text-xs font-medium text-[#171717]">
                      {t.category}
                    </td>
                    <td className="py-3.5 px-4 text-xs text-[#525252]">
                      {t.partyName ? (
                        <>
                          <span className="font-medium text-[#171717]">{t.partyName}</span>
                          <span className="text-[#737373]"> · {t.description}</span>
                        </>
                      ) : (
                        t.description
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-xs text-[#525252]">{t.mode}</td>
                    <td
                      className={`py-3.5 px-5 text-right num-cell font-semibold ${
                        t.direction === 'IN'
                          ? 'text-[#16A34A]'
                          : t.direction === 'TRANSFER'
                          ? 'text-[#171717]'
                          : 'text-[#DC2626]'
                      }`}
                    >
                      {t.direction === 'IN' ? '+' : t.direction === 'OUT' ? '-' : ''}
                      {formatINR(t.amount)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Money Transaction Modal */}
      <DialogModal
        open={Boolean(modalKind)}
        onClose={() => setModalKind(null)}
        title={
          modalKind === 'receive'
            ? 'Receive Money'
            : modalKind === 'pay'
            ? 'Pay Money / Record Expense'
            : modalKind === 'cash_to_bank'
            ? 'Transfer: Cash to Bank'
            : 'Transfer: Bank to Cash'
        }
        description="Automatically updates account balance, party ledger, and double-entry books."
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <Label htmlFor="mon-date">Date</Label>
              <Input
                id="mon-date"
                type="date"
                required
                value={form.date}
                onChange={(e) => setForm({ ...form, date: e.target.value })}
              />
            </div>

            {(modalKind === 'receive' || modalKind === 'pay') && (
              <div>
                <Label htmlFor="mon-cat">Category</Label>
                <Select
                  id="mon-cat"
                  value={form.category}
                  onChange={(e) =>
                    setForm({ ...form, category: e.target.value as MoneyCategory })
                  }
                >
                  {(modalKind === 'receive' ? RECEIVE_CATEGORIES : PAY_CATEGORIES).map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </Select>
              </div>
            )}

            {(modalKind === 'receive' || modalKind === 'pay') && (
              <div>
                <Label htmlFor="mon-mode">Account / Mode</Label>
                <Select
                  id="mon-mode"
                  value={form.mode}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      mode: e.target.value as 'Cash' | 'Bank' | 'UPI' | 'Card',
                    })
                  }
                >
                  <option value="Cash">Cash</option>
                  <option value="Bank">Bank Transfer</option>
                  <option value="UPI">UPI</option>
                  <option value="Card">Card</option>
                </Select>
              </div>
            )}

            <div>
              <Label htmlFor="mon-amt">Amount (₹)</Label>
              <Input
                id="mon-amt"
                type="number"
                required
                min="1"
                step="0.01"
                placeholder="0.00"
                value={form.amount}
                onChange={(e) => setForm({ ...form, amount: e.target.value })}
              />
            </div>

            {needsParty && (
              <div className="sm:col-span-2">
                <Label htmlFor="mon-party">Select Party</Label>
                <Select
                  id="mon-party"
                  required
                  value={form.partyId}
                  onChange={(e) => setForm({ ...form, partyId: e.target.value })}
                >
                  <option value="">Choose Customer / Supplier / Other...</option>
                  {parties.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.category})
                    </option>
                  ))}
                </Select>
              </div>
            )}

            {form.category === 'Expense' && (
              <div className="sm:col-span-2">
                <Label htmlFor="mon-exp">Expense Head</Label>
                <Select
                  id="mon-exp"
                  value={form.expenseAccountCode}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      expenseAccountCode: e.target.value as ExpenseAccountCode,
                    })
                  }
                >
                  {EXPENSE_ACCOUNTS.map((e) => (
                    <option key={e.code} value={e.code}>
                      {e.label}
                    </option>
                  ))}
                </Select>
              </div>
            )}

            <div className="sm:col-span-2">
              <Label htmlFor="mon-desc">Description / Note</Label>
              <Input
                id="mon-desc"
                required
                placeholder="e.g. Received via UPI against invoice"
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E7EB]">
            <Button type="button" variant="secondary" onClick={() => setModalKind(null)}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? 'Recording...' : 'Save Transaction'}
            </Button>
          </div>
        </form>
      </DialogModal>
    </div>
  );
}
