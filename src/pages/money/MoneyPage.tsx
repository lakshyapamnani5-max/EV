import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  ArrowDownLeft,
  ArrowUpRight,
  ArrowLeftRight,
  Landmark,
  Plus,
  Receipt,
  ShieldAlert,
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
import type {
  BusinessDatabaseState,
  ExpenseAccountCode,
  ExpenseCategoryLabel,
  MoneyCategory,
} from '../../types';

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
  const { user, state, setStateDirectly, notify } = useErp();
  const [searchParams, setSearchParams] = useSearchParams();
  const [filterMode, setFilterMode] = useState<'ALL' | 'Cash' | 'Bank' | 'Expense' | 'Drawings'>(
    'ALL'
  );
  const [modalKind, setModalKind] = useState<
    | null
    | 'receive'
    | 'pay'
    | 'expense'
    | 'owner_withdrawal'
    | 'cash_to_bank'
    | 'bank_to_cash'
    | 'add_cash_bank'
  >(null);
  const [submitting, setSubmitting] = useState(false);

  const [form, setForm] = useState({
    date: todayISO(),
    category: 'Customer Payment' as MoneyCategory,
    mode: 'Cash' as 'Cash' | 'Bank' | 'UPI' | 'Card',
    amount: '',
    partyId: '',
    expenseAccountCode: '5600' as ExpenseAccountCode,
    reason: '',
    ownerEmail: '',
    ownerPassword: '',
    description: '',
  });

  const [addBalanceForm, setAddBalanceForm] = useState({
    date: todayISO(),
    cashAmount: '',
    bankAmount: '',
    source: 'Capital' as 'Capital' | 'Opening',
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
        reason: '',
        ownerPassword: '',
      }));
      setModalKind('receive');
      setSearchParams({}, { replace: true });
    } else if (action === 'pay') {
      setForm((f) => ({
        ...f,
        category: prePartyId ? 'Supplier Payment' : 'Expense',
        partyId: prePartyId,
        mode: 'Bank',
        reason: '',
        ownerPassword: '',
      }));
      setModalKind('pay');
      setSearchParams({}, { replace: true });
    } else if (action === 'add_balance') {
      const mode = searchParams.get('mode');
      setAddBalanceForm({
        date: todayISO(),
        cashAmount: mode === 'Bank' ? '0' : '',
        bankAmount: mode === 'Cash' ? '0' : '',
        source: 'Capital',
        description: '',
      });
      setModalKind('add_cash_bank');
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
        if (filterMode === 'Drawings') return t.category === 'Owner Withdrawal';
        if (filterMode === 'Cash')
          return (
            t.mode === 'Cash' || t.category === 'Cash to Bank' || t.category === 'Bank to Cash'
          );
        return (
          t.mode !== 'Cash' || t.category === 'Cash to Bank' || t.category === 'Bank to Cash'
        );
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

  const openModal = (
    kind: 'receive' | 'pay' | 'expense' | 'owner_withdrawal' | 'cash_to_bank' | 'bank_to_cash'
  ) => {
    if (kind === 'receive') {
      setForm({
        date: todayISO(),
        category: 'Customer Payment',
        mode: 'Cash',
        amount: '',
        partyId: '',
        expenseAccountCode: '5600',
        reason: '',
        ownerEmail: '',
        ownerPassword: '',
        description: '',
      });
    } else if (kind === 'expense') {
      setForm({
        date: todayISO(),
        category: 'Expense',
        mode: 'Cash',
        amount: '',
        partyId: '',
        expenseAccountCode: '5400',
        reason: '',
        ownerEmail: '',
        ownerPassword: '',
        description: '',
      });
    } else if (kind === 'owner_withdrawal') {
      setForm({
        date: todayISO(),
        category: 'Owner Withdrawal',
        mode: 'Cash',
        amount: '',
        partyId: '',
        expenseAccountCode: '5600',
        reason: '',
        ownerEmail: user?.email || '',
        ownerPassword: '',
        description: '',
      });
    } else if (kind === 'pay') {
      setForm({
        date: todayISO(),
        category: 'Supplier Payment',
        mode: 'Bank',
        amount: '',
        partyId: '',
        expenseAccountCode: '5600',
        reason: '',
        ownerEmail: user?.email || '',
        ownerPassword: '',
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
        reason: '',
        ownerEmail: '',
        ownerPassword: '',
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
        reason: '',
        ownerEmail: '',
        ownerPassword: '',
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

  const isExpenseFlow = modalKind === 'expense' || form.category === 'Expense';
  const isOwnerWithdrawalFlow =
    modalKind === 'owner_withdrawal' || form.category === 'Owner Withdrawal';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isExpenseFlow && !form.reason.trim()) {
      notify('error', 'Expense reason is mandatory.');
      return;
    }
    if (isOwnerWithdrawalFlow) {
      if (!form.reason.trim()) {
        notify('error', 'Owner withdrawal reason is mandatory.');
        return;
      }
      if (!form.ownerPassword.trim()) {
        notify('error', 'Owner authentication password / passcode is required.');
        return;
      }
    }

    const expMeta = EXPENSE_ACCOUNTS.find((a) => a.code === form.expenseAccountCode);

    setSubmitting(true);
    try {
      const res = (await erpClient.recordMoney({
        operationId: generateId('op_mon'),
        date: form.date,
        category: isExpenseFlow
          ? 'Expense'
          : isOwnerWithdrawalFlow
          ? 'Owner Withdrawal'
          : form.category,
        mode: form.mode,
        amount: Number(form.amount),
        partyId: needsParty ? form.partyId : undefined,
        expenseAccountCode: isExpenseFlow ? form.expenseAccountCode : undefined,
        expenseCategory: isExpenseFlow
          ? ((expMeta?.category || 'Other') as ExpenseCategoryLabel)
          : undefined,
        reason: form.reason.trim() || undefined,
        ownerEmail: isOwnerWithdrawalFlow ? form.ownerEmail.trim() || user?.email : undefined,
        ownerPassword: isOwnerWithdrawalFlow ? form.ownerPassword : undefined,
        description:
          form.description.trim() ||
          form.reason.trim() ||
          (isExpenseFlow ? `${expMeta?.category || 'Expense'}` : form.category),
      })) as { state?: BusinessDatabaseState };

      if (res.state) setStateDirectly(res.state);
      notify(
        'success',
        `${isOwnerWithdrawalFlow ? 'Owner Withdrawal' : isExpenseFlow ? 'Expense' : form.category} recorded — cash/bank & ledgers updated.`
      );
      setModalKind(null);
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddBalanceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const c = Number(addBalanceForm.cashAmount || 0);
    const b = Number(addBalanceForm.bankAmount || 0);
    if (c <= 0 && b <= 0) {
      notify('error', 'Please enter a Cash or Bank amount greater than zero.');
      return;
    }
    setSubmitting(true);
    try {
      const res = (await erpClient.addCashAndBank({
        operationId: generateId('op_cb'),
        date: addBalanceForm.date,
        cashAmount: c,
        bankAmount: b,
        source: addBalanceForm.source,
        description: addBalanceForm.description,
      })) as { state?: BusinessDatabaseState };

      if (res.state) setStateDirectly(res.state);
      notify(
        'success',
        `Successfully added ${c > 0 ? `₹${c.toLocaleString('en-IN')} Cash` : ''}${c > 0 && b > 0 ? ' and ' : ''}${b > 0 ? `₹${b.toLocaleString('en-IN')} Bank balance` : ''}.`
      );
      setModalKind(null);
      setAddBalanceForm({
        date: todayISO(),
        cashAmount: '',
        bankAmount: '',
        source: 'Capital',
        description: '',
      });
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* 4 Live Balance Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between">
              <p className="text-xs text-[#737373]">Cash in Hand</p>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs font-medium text-emerald-700 bg-emerald-50 hover:bg-emerald-100"
                onClick={() => {
                  setAddBalanceForm({
                    date: todayISO(),
                    cashAmount: '',
                    bankAmount: '0',
                    source: 'Capital',
                    description: '',
                  });
                  setModalKind('add_cash_bank');
                }}
              >
                + Add Cash
              </Button>
            </div>
            <p className="mt-1.5 text-2xl font-semibold num-cell text-[#171717]">
              {formatINR(balances.cashInHand)}
            </p>
          </div>
          <p className="mt-2 text-xs text-[#737373]">Auto-calculated from ledger</p>
        </Card>
        <Card className="p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between">
              <p className="text-xs text-[#737373]">Bank Balance</p>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100"
                onClick={() => {
                  setAddBalanceForm({
                    date: todayISO(),
                    cashAmount: '0',
                    bankAmount: '',
                    source: 'Capital',
                    description: '',
                  });
                  setModalKind('add_cash_bank');
                }}
              >
                + Add Bank
              </Button>
            </div>
            <p className="mt-1.5 text-2xl font-semibold num-cell text-[#171717]">
              {formatINR(balances.bankBalance)}
            </p>
          </div>
          <p className="mt-2 text-xs text-[#737373]">Bank / UPI / Card account</p>
        </Card>
        <Card className="p-5 flex flex-col justify-between">
          <div>
            <p className="text-xs text-[#737373]">Money to Receive</p>
            <p className="mt-1.5 text-2xl font-semibold num-cell text-[#D97706]">
              {formatINR(totalToReceive)}
            </p>
          </div>
          <p className="mt-2 text-xs text-[#737373]">
            Includes loans lent: {formatINR(balances.loansReceivable, false)}
          </p>
        </Card>
        <Card className="p-5 flex flex-col justify-between">
          <div>
            <p className="text-xs text-[#737373]">Money to Pay</p>
            <p className="mt-1.5 text-2xl font-semibold num-cell text-[#DC2626]">
              {formatINR(totalToPay)}
            </p>
          </div>
          <p className="mt-2 text-xs text-[#737373]">
            Includes loans borrowed: {formatINR(balances.loansPayable, false)}
          </p>
        </Card>
      </div>

      {/* Filters & Quick Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedTabs
          value={filterMode}
          onChange={setFilterMode}
          tabs={[
            { id: 'ALL', label: 'All Entries', count: Object.keys(state.payments).length },
            { id: 'Cash', label: 'Cashbook' },
            { id: 'Bank', label: 'Bankbook' },
            { id: 'Expense', label: 'Expenses' },
            { id: 'Drawings', label: 'Owner Drawings' },
          ]}
        />

        <div className="flex flex-wrap items-center gap-2">
          <Button
            onClick={() => {
              setAddBalanceForm({
                date: todayISO(),
                cashAmount: '',
                bankAmount: '',
                source: 'Capital',
                description: '',
              });
              setModalKind('add_cash_bank');
            }}
          >
            <Plus className="h-4 w-4" />
            <span>Add Cash / Bank</span>
          </Button>
          <Button variant="secondary" onClick={() => openModal('receive')}>
            <ArrowDownLeft className="h-4 w-4 text-emerald-600" />
            <span>Receive Money</span>
          </Button>
          <Button
            variant="secondary"
            onClick={() => {
              openModal('receive');
              setForm((prev) => ({ ...prev, category: 'Advance Received' }));
            }}
          >
            <ArrowDownLeft className="h-4 w-4 text-emerald-600" />
            <span>Advance Received</span>
          </Button>
          <Button variant="secondary" onClick={() => openModal('pay')}>
            <ArrowUpRight className="h-4 w-4 text-[#DC2626]" />
            <span>Pay Money</span>
          </Button>
          <Button
            variant="secondary"
            onClick={() => {
              openModal('pay');
              setForm((prev) => ({ ...prev, category: 'Advance Paid' }));
            }}
          >
            <ArrowUpRight className="h-4 w-4 text-[#DC2626]" />
            <span>Advance Paid</span>
          </Button>
          <Button variant="secondary" onClick={() => openModal('expense')}>
            <Receipt className="h-4 w-4 text-[#C2410C]" />
            <span>Add Expense</span>
          </Button>
          <Button variant="secondary" onClick={() => openModal('owner_withdrawal')}>
            <ShieldAlert className="h-4 w-4 text-[#9A3412]" />
            <span>Owner Withdrawal</span>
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
                <th className="py-3 px-4">Party / Description &amp; Reason</th>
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
                      <p>{t.category}</p>
                      {t.expenseCategory && (
                        <p className="text-[11px] text-[#C2410C]">{t.expenseCategory}</p>
                      )}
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
                      {t.reason && (
                        <p className="text-[11px] text-[#737373]">Reason: {t.reason}</p>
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

      {/* Receive / Pay / Expense / Owner Withdrawal / Contra Modal */}
      <DialogModal
        open={Boolean(modalKind) && modalKind !== 'add_cash_bank'}
        onClose={() => setModalKind(null)}
        title={
          modalKind === 'receive'
            ? 'Receive Money'
            : modalKind === 'expense'
            ? 'Add Business Expense'
            : modalKind === 'owner_withdrawal'
            ? 'Owner Withdrawal (Authorised)'
            : modalKind === 'pay'
            ? 'Pay Money'
            : modalKind === 'cash_to_bank'
            ? 'Transfer: Cash to Bank'
            : 'Transfer: Bank to Cash'
        }
        description={
          isOwnerWithdrawalFlow
            ? 'Debits Owner Drawings (3002), reduces Cash/Bank, and is NEVER counted as a business expense.'
            : 'Automatically updates account balance, party ledger, and double-entry books.'
        }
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

            {(modalKind === 'receive' ||
              modalKind === 'pay' ||
              modalKind === 'expense' ||
              modalKind === 'owner_withdrawal') && (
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
                  <option value="">Choose Customer / Dealer / Supplier / Other...</option>
                  {parties.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.category})
                    </option>
                  ))}
                </Select>
              </div>
            )}

            {isExpenseFlow && (
              <div className="sm:col-span-2">
                <Label htmlFor="mon-exp">Expense Category</Label>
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
                      {e.category} — {e.label}
                    </option>
                  ))}
                </Select>
              </div>
            )}

            {(isExpenseFlow || isOwnerWithdrawalFlow) && (
              <div className="sm:col-span-2">
                <Label htmlFor="mon-reason">Reason (Mandatory) *</Label>
                <Input
                  id="mon-reason"
                  required
                  value={form.reason}
                  onChange={(e) => setForm({ ...form, reason: e.target.value })}
                />
              </div>
            )}

            {isOwnerWithdrawalFlow && (
              <div className="sm:col-span-2 p-3 rounded-lg bg-[#FFF7ED] border border-[#FED7AA] space-y-3">
                <p className="text-xs font-semibold text-[#9A3412]">
                  Owner Authentication Required
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <Label htmlFor="mon-oemail">Owner Email</Label>
                    <Input
                      id="mon-oemail"
                      type="email"
                      required
                      value={form.ownerEmail}
                      onChange={(e) => setForm({ ...form, ownerEmail: e.target.value })}
                    />
                  </div>
                  <div>
                    <Label htmlFor="mon-opass">Owner Password / Security Passcode</Label>
                    <Input
                      id="mon-opass"
                      type="password"
                      required
                      value={form.ownerPassword}
                      onChange={(e) => setForm({ ...form, ownerPassword: e.target.value })}
                    />
                  </div>
                </div>
              </div>
            )}

            <div className="sm:col-span-2">
              <Label htmlFor="mon-desc">Description / Note</Label>
              <Input
                id="mon-desc"
                required={!isExpenseFlow && !isOwnerWithdrawalFlow}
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

      {/* Add Cash & Bank Balance Modal */}
      <DialogModal
        open={modalKind === 'add_cash_bank'}
        onClose={() => setModalKind(null)}
        title="Add Cash & Bank Balance"
        description="Add cash in hand, bank deposit, starting balance, or capital fund to your dealership."
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={handleAddBalanceSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <Label htmlFor="ab-date">Date</Label>
              <Input
                id="ab-date"
                type="date"
                required
                value={addBalanceForm.date}
                onChange={(e) => setAddBalanceForm({ ...addBalanceForm, date: e.target.value })}
              />
            </div>

            <div>
              <Label htmlFor="ab-source">Source / Accounting Head</Label>
              <Select
                id="ab-source"
                value={addBalanceForm.source}
                onChange={(e) =>
                  setAddBalanceForm({
                    ...addBalanceForm,
                    source: e.target.value as 'Capital' | 'Opening',
                  })
                }
              >
                <option value="Capital">Capital Introduced (Owner Fund)</option>
                <option value="Opening">Opening Balance (Setup Balance)</option>
              </Select>
            </div>

            <div>
              <Label htmlFor="ab-cash">Cash Amount to Add (₹)</Label>
              <Input
                id="ab-cash"
                type="number"
                min="0"
                step="0.01"
                value={addBalanceForm.cashAmount}
                onChange={(e) => setAddBalanceForm({ ...addBalanceForm, cashAmount: e.target.value })}
              />
            </div>

            <div>
              <Label htmlFor="ab-bank">Bank Amount to Add (₹)</Label>
              <Input
                id="ab-bank"
                type="number"
                min="0"
                step="0.01"
                value={addBalanceForm.bankAmount}
                onChange={(e) => setAddBalanceForm({ ...addBalanceForm, bankAmount: e.target.value })}
              />
            </div>

            <div className="sm:col-span-2">
              <Label htmlFor="ab-desc">Description / Reference Note</Label>
              <Input
                id="ab-desc"
                value={addBalanceForm.description}
                onChange={(e) =>
                  setAddBalanceForm({ ...addBalanceForm, description: e.target.value })
                }
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E7EB]">
            <Button type="button" variant="secondary" onClick={() => setModalKind(null)}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? 'Adding...' : 'Save & Add Balance'}
            </Button>
          </div>
        </form>
      </DialogModal>
    </div>
  );
}
