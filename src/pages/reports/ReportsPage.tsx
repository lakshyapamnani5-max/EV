import React, { useMemo, useState } from 'react';
import { Download, Printer, CheckCircle2, AlertTriangle } from 'lucide-react';
import { useErp } from '../../contexts/ErpContext';
import { erpClient } from '../../services/database/client';
import {
  computeBalanceSheet,
  computeProfitAndLoss,
  computeTrialBalance,
  getCashAndBankBalances,
} from '../../services/accounting/engine';
import { getStockValuation } from '../../services/inventory/engine';
import {
  Button,
  Card,
  Input,
  Label,
  SegmentedTabs,
  Select,
} from '../../components/ui/primitives';
import {
  downloadCSV,
  formatDateIN,
  formatINR,
  generateId,
  round2,
  todayISO,
} from '../../utils/format';
import type { BusinessDatabaseState } from '../../types';

type ReportTab =
  | 'closing'
  | 'sales_report'
  | 'finance_report'
  | 'expense_report'
  | 'financial'
  | 'sales_gst'
  | 'stock';

type DatePreset =
  | 'ALL'
  | 'TODAY'
  | 'YESTERDAY'
  | 'LAST_7'
  | 'THIS_MONTH'
  | 'PREV_MONTH'
  | 'FY'
  | 'CUSTOM';

function formatISO(d: Date): string {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function getPresetRange(
  preset: DatePreset,
  customFrom: string,
  customTo: string
): { from: string; to: string } {
  const now = new Date();
  const today = formatISO(now);
  switch (preset) {
    case 'TODAY':
      return { from: today, to: today };
    case 'YESTERDAY': {
      const y = new Date(now);
      y.setDate(y.getDate() - 1);
      const iso = formatISO(y);
      return { from: iso, to: iso };
    }
    case 'LAST_7': {
      const s = new Date(now);
      s.setDate(s.getDate() - 6);
      return { from: formatISO(s), to: today };
    }
    case 'THIS_MONTH': {
      const s = new Date(now.getFullYear(), now.getMonth(), 1);
      return { from: formatISO(s), to: today };
    }
    case 'PREV_MONTH': {
      const s = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const e = new Date(now.getFullYear(), now.getMonth(), 0);
      return { from: formatISO(s), to: formatISO(e) };
    }
    case 'FY': {
      const fyStartYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
      return { from: `${fyStartYear}-04-01`, to: `${fyStartYear + 1}-03-31` };
    }
    case 'CUSTOM':
      return { from: customFrom, to: customTo };
    default:
      return { from: '', to: '' };
  }
}

export function ReportsPage() {
  const { state, setStateDirectly, notify } = useErp();
  const [tab, setTab] = useState<ReportTab>('closing');

  // Shared Date Range Filter
  const [datePreset, setDatePreset] = useState<DatePreset>('THIS_MONTH');
  const [customFrom, setCustomFrom] = useState(todayISO());
  const [customTo, setCustomTo] = useState(todayISO());

  // Sales Report Filters
  const [salesCustomerFilter, setSalesCustomerFilter] = useState('ALL');
  const [salesTypeFilter, setSalesTypeFilter] = useState('ALL');
  const [salesPayFilter, setSalesPayFilter] = useState('ALL');

  // Finance Report Filters
  const [finTypeFilter, setFinTypeFilter] = useState('ALL');
  const [finModeFilter, setFinModeFilter] = useState('ALL');
  const [finPartyFilter, setFinPartyFilter] = useState('ALL');

  // Expense Report Filters
  const [expCategoryFilter, setExpCategoryFilter] = useState('ALL');

  // Daily Closing Form State
  const [closingDate, setClosingDate] = useState(todayISO());
  const [actualCash, setActualCash] = useState('');
  const [verifiedBank, setVerifiedBank] = useState('');
  const [explanation, setExplanation] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const dateRange = useMemo(
    () => getPresetRange(datePreset, customFrom, customTo),
    [datePreset, customFrom, customTo]
  );

  const inRange = (d: string) => {
    const day = (d || '').trim().slice(0, 10);
    if (!day) return false;
    if (dateRange.from && day < dateRange.from) return false;
    if (dateRange.to && day > dateRange.to) return false;
    return true;
  };

  const reportData = useMemo(() => {
    if (!state) return null;
    const cashBank = getCashAndBankBalances(state);
    const pnlDateFilter =
      dateRange.from || dateRange.to
        ? { from: dateRange.from || undefined, to: dateRange.to || undefined }
        : undefined;
    const pnl = computeProfitAndLoss(state.journalEntries, pnlDateFilter);
    const balanceSheet = computeBalanceSheet(state.journalEntries);
    const trialBalance = computeTrialBalance(state.journalEntries);
    const stockVal = getStockValuation(state);

    const finalizedSales = Object.values(state.sales || {})
      .filter((s) => s.status === 'Finalized')
      .filter((s) => inRange(s.invoiceDate))
      .sort((a, b) => b.createdAt - a.createdAt);

    const filteredSales = finalizedSales.filter((s) => {
      if (salesCustomerFilter !== 'ALL' && s.customerId !== salesCustomerFilter) return false;
      if (salesTypeFilter !== 'ALL') {
        const series = s.invoiceSeries || s.invoiceType;
        if (salesTypeFilter !== series && salesTypeFilter !== s.invoiceType) return false;
      }
      if (salesPayFilter !== 'ALL' && s.paymentMethod !== salesPayFilter) return false;
      return true;
    });

    const filteredPayments = Object.values(state.payments || {})
      .filter((p) => inRange(p.date))
      .sort((a, b) => b.createdAt - a.createdAt);

    const financeRows = filteredPayments.filter((p) => {
      if (finTypeFilter !== 'ALL' && p.category !== finTypeFilter) return false;
      if (finModeFilter === 'Cash' && p.mode !== 'Cash') return false;
      if (finModeFilter === 'Bank' && p.mode === 'Cash') return false;
      if (finPartyFilter !== 'ALL' && p.partyId !== finPartyFilter) return false;
      return true;
    });

    const expenseRows = filteredPayments
      .filter((p) => p.category === 'Expense')
      .filter((p) => {
        if (expCategoryFilter === 'ALL') return true;
        return (p.expenseCategory || 'Other') === expCategoryFilter;
      });
    const totalExpensesPeriod = round2(expenseRows.reduce((s, e) => s + e.amount, 0));

    const finalizedPurchases = Object.values(state.purchases || {})
      .filter((p) => p.status === 'Finalized')
      .filter((p) => inRange(p.purchaseDate));

    // Model-wise EV profit report
    const soldVehicles = finalizedSales.flatMap((inv) =>
      (inv.items || [])
        .filter((i) => i.itemType === 'vehicle')
        .map((i) => ({
          invoiceNumber: inv.invoiceNumber,
          date: inv.invoiceDate,
          customer: inv.customerName,
          model: i.name,
          chassis: i.skuOrChassis,
          cost: i.unitCost,
          sellingTaxable: i.taxableAmount,
          profit: round2(i.taxableAmount - i.unitCost),
        }))
    );

    // GST Tax Summary
    const outputCgst = round2(finalizedSales.reduce((s, i) => s + i.cgstTotal, 0));
    const outputSgst = round2(finalizedSales.reduce((s, i) => s + i.sgstTotal, 0));
    const outputIgst = round2(finalizedSales.reduce((s, i) => s + i.igstTotal, 0));
    const outputGstTotal = round2(finalizedSales.reduce((s, i) => s + i.gstTotal, 0));
    const inputGstTotal = round2(finalizedPurchases.reduce((s, p) => s + p.gstTotal, 0));
    const netGstPayable = round2(outputGstTotal - inputGstTotal);

    // Day summary for Daily Closing
    const daySalesAll = Object.values(state.sales || {}).filter(
      (s) => s.status === 'Finalized' && s.invoiceDate === closingDate
    );
    const dayPurchasesAll = Object.values(state.purchases || {}).filter(
      (p) => p.status === 'Finalized' && p.purchaseDate === closingDate
    );
    const daySales = round2(daySalesAll.reduce((sum, s) => sum + s.grandTotal, 0));
    const dayPurchases = round2(dayPurchasesAll.reduce((sum, p) => sum + p.grandTotal, 0));
    const dayPayments = Object.values(state.payments || {}).filter((p) => p.date === closingDate);
    const dayExpenses = round2(
      dayPayments
        .filter((p) => p.category === 'Expense' || p.category === 'Other Payment')
        .reduce((s, p) => s + p.amount, 0)
    );

    const closingsHistory = Object.values(state.dailyClosings || {}).sort(
      (a, b) => b.createdAt - a.createdAt
    );

    return {
      cashBank,
      pnl,
      balanceSheet,
      trialBalance,
      stockVal,
      soldVehicles,
      outputCgst,
      outputSgst,
      outputIgst,
      outputGstTotal,
      inputGstTotal,
      netGstPayable,
      daySales,
      dayPurchases,
      dayExpenses,
      closingsHistory,
      finalizedSales,
      filteredSales,
      financeRows,
      expenseRows,
      totalExpensesPeriod,
    };
  }, [
    state,
    closingDate,
    dateRange,
    salesCustomerFilter,
    salesTypeFilter,
    salesPayFilter,
    finTypeFilter,
    finModeFilter,
    finPartyFilter,
    expCategoryFilter,
  ]);

  if (!state || !reportData) return null;

  const parsedActualCash = actualCash === '' ? reportData.cashBank.cashInHand : Number(actualCash);
  const parsedVerifiedBank =
    verifiedBank === '' ? reportData.cashBank.bankBalance : Number(verifiedBank);
  const cashDiff = round2(parsedActualCash - reportData.cashBank.cashInHand);
  const bankDiff = round2(parsedVerifiedBank - reportData.cashBank.bankBalance);
  const hasDiff = Math.abs(cashDiff) >= 0.01 || Math.abs(bankDiff) >= 0.01;

  const handleCloseDay = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = (await erpClient.submitDailyClosing({
        operationId: generateId('op_cls'),
        date: closingDate,
        actualPhysicalCash: parsedActualCash,
        verifiedBankBalance: parsedVerifiedBank,
        explanation,
      })) as { state?: BusinessDatabaseState };

      if (res.state) setStateDirectly(res.state);
      notify('success', `Business day ${formatDateIN(closingDate)} closed & logged.`);
      setActualCash('');
      setVerifiedBank('');
      setExplanation('');
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  // Security Note (§2): Never export Aadhaar or PAN in any CSV report
  const exportCurrentTabCSV = () => {
    if (tab === 'sales_report') {
      downloadCSV(
        `sales-report-${todayISO()}.csv`,
        ['Invoice No', 'Date', 'Customer', 'Invoice Type', 'Total', 'Received', 'Pending', 'Gross Profit'],
        reportData.filteredSales.map((inv) => [
          inv.invoiceNumber,
          formatDateIN(inv.invoiceDate),
          inv.customerName,
          inv.invoiceSeries || inv.invoiceType,
          inv.grandTotal.toFixed(2),
          inv.paidTotal.toFixed(2),
          Math.max(0, inv.balanceDue - (inv.creditedAmount || 0)).toFixed(2),
          inv.grossProfit.toFixed(2),
        ])
      );
      return;
    }
    if (tab === 'finance_report') {
      downloadCSV(
        `finance-report-${todayISO()}.csv`,
        ['Date', 'Transaction Type', 'Party', 'Description', 'Reason', 'Payment Method', 'Account', 'Amount'],
        reportData.financeRows.map((p) => [
          formatDateIN(p.date),
          p.category,
          p.partyName || '',
          p.description,
          p.reason || '',
          p.mode,
          p.mode === 'Cash' ? 'Cash in Hand' : 'Bank Account',
          p.amount.toFixed(2),
        ])
      );
      return;
    }
    if (tab === 'expense_report') {
      downloadCSV(
        `expense-report-${todayISO()}.csv`,
        ['Date', 'Expense Category', 'Reason', 'Payment Mode', 'Amount'],
        reportData.expenseRows.map((e) => [
          formatDateIN(e.date),
          e.expenseCategory || 'Other',
          e.reason || e.description,
          e.mode,
          e.amount.toFixed(2),
        ])
      );
      return;
    }
    if (tab === 'sales_gst') {
      downloadCSV(
        `gst-sales-register-${todayISO()}.csv`,
        [
          'Invoice No',
          'Date',
          'Customer',
          'Customer GSTIN',
          'Type',
          'Taxable Value',
          'CGST',
          'SGST',
          'IGST',
          'Grand Total',
        ],
        reportData.finalizedSales.map((inv) => [
          inv.invoiceNumber,
          formatDateIN(inv.invoiceDate),
          inv.customerName,
          inv.customerGstin || '',
          inv.invoiceType,
          inv.taxableTotal.toFixed(2),
          inv.cgstTotal.toFixed(2),
          inv.sgstTotal.toFixed(2),
          inv.igstTotal.toFixed(2),
          inv.grandTotal.toFixed(2),
        ])
      );
      return;
    }
    downloadCSV(
      `trial-balance-${todayISO()}.csv`,
      ['Account Code', 'Account Name', 'Category', 'Debit (INR)', 'Credit (INR)'],
      reportData.trialBalance.rows.map((r) => [
        r.code,
        r.name,
        r.type,
        r.debit.toFixed(2),
        r.credit.toFixed(2),
      ])
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 no-print">
        <SegmentedTabs
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'closing', label: 'Daily Closing' },
            { id: 'sales_report', label: 'Sales Report' },
            { id: 'finance_report', label: 'Finance Report' },
            { id: 'expense_report', label: 'Expense Report' },
            { id: 'financial', label: 'P&L, BS & Trial Balance' },
            { id: 'sales_gst', label: 'GST & EV Margin' },
            { id: 'stock', label: 'Stock Valuation' },
          ]}
        />

        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={exportCurrentTabCSV}>
            <Download className="h-4 w-4" />
            <span>Export CSV</span>
          </Button>
          <Button variant="secondary" size="sm" onClick={() => window.print()}>
            <Printer className="h-4 w-4" />
            <span>Print / PDF</span>
          </Button>
        </div>
      </div>

      {/* Date Filter Bar for Date-Scoped Reports */}
      {tab !== 'closing' && tab !== 'stock' && (
        <Card className="p-4 no-print">
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-48">
              <Label>Date Range Preset</Label>
              <Select
                value={datePreset}
                onChange={(e) => setDatePreset(e.target.value as DatePreset)}
              >
                <option value="ALL">All Dates</option>
                <option value="TODAY">Today</option>
                <option value="YESTERDAY">Yesterday</option>
                <option value="LAST_7">Last 7 Days</option>
                <option value="THIS_MONTH">This Month</option>
                <option value="PREV_MONTH">Previous Month</option>
                <option value="FY">Financial Year</option>
                <option value="CUSTOM">Custom Date Range</option>
              </Select>
            </div>
            {datePreset === 'CUSTOM' && (
              <>
                <div>
                  <Label>From Date</Label>
                  <Input
                    type="date"
                    value={customFrom}
                    onChange={(e) => setCustomFrom(e.target.value)}
                  />
                </div>
                <div>
                  <Label>To Date</Label>
                  <Input
                    type="date"
                    value={customTo}
                    onChange={(e) => setCustomTo(e.target.value)}
                  />
                </div>
              </>
            )}
            <div className="text-xs text-[#737373] pb-2">
              {dateRange.from || dateRange.to
                ? `Showing: ${dateRange.from ? formatDateIN(dateRange.from) : 'Start'} to ${
                    dateRange.to ? formatDateIN(dateRange.to) : 'Present'
                  }`
                : 'Showing all historical dates'}
            </div>
          </div>
        </Card>
      )}

      {/* TAB 1: DAILY CLOSING */}
      {tab === 'closing' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <Card className="lg:col-span-7 p-6 space-y-5">
            <div>
              <h2 className="font-display text-base font-semibold text-[#171717]">
                Daily Cash &amp; Bank Closing
              </h2>
              <p className="text-xs text-[#737373] mt-0.5">
                Compare physical cash in the drawer against system cash balance. Differences require
                an explicit reconciliation explanation.
              </p>
            </div>

            <div className="grid grid-cols-3 gap-3 p-4 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB]">
              <div>
                <p className="text-[11px] text-[#737373]">Day&apos;s Sales</p>
                <p className="text-sm font-semibold num-cell text-[#171717] mt-0.5">
                  {formatINR(reportData.daySales)}
                </p>
              </div>
              <div>
                <p className="text-[11px] text-[#737373]">Day&apos;s Purchases</p>
                <p className="text-sm font-semibold num-cell text-[#171717] mt-0.5">
                  {formatINR(reportData.dayPurchases)}
                </p>
              </div>
              <div>
                <p className="text-[11px] text-[#737373]">Day&apos;s Expenses</p>
                <p className="text-sm font-semibold num-cell text-[#171717] mt-0.5">
                  {formatINR(reportData.dayExpenses)}
                </p>
              </div>
            </div>

            <form onSubmit={handleCloseDay} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <Label htmlFor="cls-date">Closing Date</Label>
                  <Input
                    id="cls-date"
                    type="date"
                    value={closingDate}
                    onChange={(e) => setClosingDate(e.target.value)}
                  />
                </div>
                <div className="p-3 rounded-lg border border-[#E5E7EB] bg-[#F8FAFC]">
                  <p className="text-[11px] text-[#737373]">System Cash Balance (Ledger 1001)</p>
                  <p className="text-base font-semibold num-cell text-[#171717]">
                    {formatINR(reportData.cashBank.cashInHand)}
                  </p>
                </div>

                <div>
                  <Label htmlFor="cls-cash">Actual Physical Cash Counted (₹)</Label>
                  <Input
                    id="cls-cash"
                    type="number"
                    step="0.01"
                    min="0"
                    value={actualCash}
                    onChange={(e) => setActualCash(e.target.value)}
                  />
                </div>

                <div className="p-3 rounded-lg border border-[#E5E7EB] bg-[#F8FAFC]">
                  <p className="text-[11px] text-[#737373]">System Bank Balance (Ledger 1002)</p>
                  <p className="text-base font-semibold num-cell text-[#171717]">
                    {formatINR(reportData.cashBank.bankBalance)}
                  </p>
                </div>

                <div>
                  <Label htmlFor="cls-bank">Verified Bank Balance (₹)</Label>
                  <Input
                    id="cls-bank"
                    type="number"
                    step="0.01"
                    value={verifiedBank}
                    onChange={(e) => setVerifiedBank(e.target.value)}
                  />
                </div>

                <div className="p-3 rounded-lg border border-[#E5E7EB] bg-white flex items-center gap-2.5">
                  {hasDiff ? (
                    <>
                      <AlertTriangle className="h-4 w-4 text-[#D97706] shrink-0" />
                      <div className="text-xs">
                        <p className="font-semibold text-[#D97706]">Difference Detected</p>
                        <p className="text-[#525252] num-cell">
                          Cash: {formatINR(cashDiff)} · Bank: {formatINR(bankDiff)}
                        </p>
                      </div>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="h-4 w-4 text-[#16A34A] shrink-0" />
                      <p className="text-xs font-medium text-[#16A34A]">
                        Cash &amp; Bank balances match ledger 100%
                      </p>
                    </>
                  )}
                </div>
              </div>

              {hasDiff && (
                <div>
                  <Label htmlFor="cls-exp">Reconciliation Difference Reason (Mandatory)</Label>
                  <Input
                    id="cls-exp"
                    required
                    value={explanation}
                    onChange={(e) => setExplanation(e.target.value)}
                  />
                </div>
              )}

              <Button type="submit" disabled={submitting}>
                {submitting ? 'Submitting Closing...' : 'Confirm & Close Day'}
              </Button>
            </form>
          </Card>

          <Card className="lg:col-span-5 p-6 space-y-4">
            <h3 className="font-display text-sm font-semibold text-[#171717]">
              Recent Daily Closings
            </h3>
            <div className="divide-y divide-[#F1F5F9] text-xs">
              {reportData.closingsHistory.length === 0 ? (
                <p className="py-8 text-center text-[#737373]">No closings recorded yet.</p>
              ) : (
                reportData.closingsHistory.slice(0, 8).map((c) => (
                  <div key={c.id} className="py-3 space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-[#171717]">
                        {formatDateIN(c.date)}
                      </span>
                      <span className="font-mono text-[#737373]">By {c.closedByName}</span>
                    </div>
                    <div className="flex justify-between text-[#525252] num-cell">
                      <span>Cash: {formatINR(c.actualPhysicalCash)}</span>
                      <span>Bank: {formatINR(c.verifiedBankBalance)}</span>
                    </div>
                    {c.explanation && (
                      <p className="text-[#D97706] text-[11px]">Note: {c.explanation}</p>
                    )}
                  </div>
                ))
              )}
            </div>
          </Card>
        </div>
      )}

      {/* TAB: SALES REPORT (§11) */}
      {tab === 'sales_report' && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-3 items-end no-print">
            <div className="w-52">
              <Label>Filter Customer / Dealer</Label>
              <Select
                value={salesCustomerFilter}
                onChange={(e) => setSalesCustomerFilter(e.target.value)}
              >
                <option value="ALL">All Customers</option>
                {Object.values(state.parties || {})
                  .sort((a, b) => a.name.localeCompare(b.name))
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </Select>
            </div>
            <div className="w-44">
              <Label>Invoice Type / Series</Label>
              <Select value={salesTypeFilter} onChange={(e) => setSalesTypeFilter(e.target.value)}>
                <option value="ALL">All Types</option>
                <option value="GST">GST</option>
                <option value="NON_GST">Non-GST</option>
                <option value="OWNER_NON_GST">Owner Non-GST</option>
              </Select>
            </div>
            <div className="w-40">
              <Label>Payment Method</Label>
              <Select value={salesPayFilter} onChange={(e) => setSalesPayFilter(e.target.value)}>
                <option value="ALL">All Modes</option>
                <option value="Cash">Cash</option>
                <option value="Bank">Bank</option>
                <option value="UPI">UPI</option>
                <option value="Card">Card</option>
                <option value="Partial">Partial</option>
                <option value="Credit">Credit</option>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
            <Card className="p-4">
              <p className="text-xs text-[#737373]">Total Sales (Period)</p>
              <p className="text-xl font-semibold num-cell mt-1">
                {formatINR(reportData.filteredSales.reduce((s, i) => s + i.grandTotal, 0))}
              </p>
            </Card>
            <Card className="p-4">
              <p className="text-xs text-[#737373]">Received</p>
              <p className="text-xl font-semibold num-cell text-[#16A34A] mt-1">
                {formatINR(reportData.filteredSales.reduce((s, i) => s + i.paidTotal, 0))}
              </p>
            </Card>
            <Card className="p-4">
              <p className="text-xs text-[#737373]">Pending Receivable</p>
              <p className="text-xl font-semibold num-cell text-[#D97706] mt-1">
                {formatINR(
                  reportData.filteredSales.reduce(
                    (s, i) => s + Math.max(0, i.balanceDue - (i.creditedAmount || 0)),
                    0
                  )
                )}
              </p>
            </Card>
            <Card className="p-4">
              <p className="text-xs text-[#737373]">Gross Profit</p>
              <p className="text-xl font-semibold num-cell text-[#F57C00] mt-1">
                {formatINR(reportData.filteredSales.reduce((s, i) => s + i.grossProfit, 0))}
              </p>
            </Card>
          </div>

          <Card className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-[#737373]">
                    <th className="py-3 px-4">Invoice No</th>
                    <th className="py-3 px-4">Date</th>
                    <th className="py-3 px-4">Customer</th>
                    <th className="py-3 px-4">Invoice Type</th>
                    <th className="py-3 px-4 text-right">Total</th>
                    <th className="py-3 px-4 text-right">Received</th>
                    <th className="py-3 px-4 text-right">Pending</th>
                    <th className="py-3 px-4 text-right">Gross Profit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1F5F9]">
                  {reportData.filteredSales.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-10 text-center text-[#737373]">
                        No sales match the selected filters.
                      </td>
                    </tr>
                  ) : (
                    reportData.filteredSales.map((inv) => {
                      const pending = Math.max(0, inv.balanceDue - (inv.creditedAmount || 0));
                      return (
                        <tr key={inv.id} className="hover:bg-[#F8FAFC]">
                          <td className="py-2.5 px-4 font-mono font-medium">{inv.invoiceNumber}</td>
                          <td className="py-2.5 px-4 num-cell text-[#737373]">
                            {formatDateIN(inv.invoiceDate)}
                          </td>
                          <td className="py-2.5 px-4 font-medium">{inv.customerName}</td>
                          <td className="py-2.5 px-4 text-[#525252]">
                            {inv.invoiceSeries || inv.invoiceType}
                          </td>
                          <td className="py-2.5 px-4 text-right num-cell font-medium">
                            {formatINR(inv.grandTotal)}
                          </td>
                          <td className="py-2.5 px-4 text-right num-cell text-[#16A34A]">
                            {formatINR(inv.paidTotal)}
                          </td>
                          <td className="py-2.5 px-4 text-right num-cell text-[#D97706]">
                            {formatINR(pending)}
                          </td>
                          <td className="py-2.5 px-4 text-right num-cell font-semibold">
                            {formatINR(inv.grossProfit)}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {/* TAB: FINANCE REPORT (§11) */}
      {tab === 'finance_report' && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-3 items-end no-print">
            <div className="w-48">
              <Label>Transaction Type</Label>
              <Select value={finTypeFilter} onChange={(e) => setFinTypeFilter(e.target.value)}>
                <option value="ALL">All Types</option>
                <option value="Customer Payment">Customer Payment</option>
                <option value="Supplier Payment">Supplier Payment</option>
                <option value="Expense">Expense</option>
                <option value="Owner Withdrawal">Owner Withdrawal</option>
                <option value="Capital Introduced">Capital Introduced</option>
                <option value="Cash to Bank">Cash to Bank</option>
                <option value="Bank to Cash">Bank to Cash</option>
              </Select>
            </div>
            <div className="w-40">
              <Label>Cash / Bank Account</Label>
              <Select value={finModeFilter} onChange={(e) => setFinModeFilter(e.target.value)}>
                <option value="ALL">All Accounts</option>
                <option value="Cash">Cash Account</option>
                <option value="Bank">Bank / UPI / Card</option>
              </Select>
            </div>
            <div className="w-52">
              <Label>Party</Label>
              <Select value={finPartyFilter} onChange={(e) => setFinPartyFilter(e.target.value)}>
                <option value="ALL">All Parties</option>
                {Object.values(state.parties || {})
                  .sort((a, b) => a.name.localeCompare(b.name))
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </Select>
            </div>
          </div>

          <Card className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-[#737373]">
                    <th className="py-3 px-4">Date</th>
                    <th className="py-3 px-4">Transaction Type</th>
                    <th className="py-3 px-4">Party</th>
                    <th className="py-3 px-4">Description</th>
                    <th className="py-3 px-4">Reason</th>
                    <th className="py-3 px-4">Payment Method</th>
                    <th className="py-3 px-4">Cash / Bank</th>
                    <th className="py-3 px-4 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1F5F9]">
                  {reportData.financeRows.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-10 text-center text-[#737373]">
                        No finance entries match the selected filters.
                      </td>
                    </tr>
                  ) : (
                    reportData.financeRows.map((p) => (
                      <tr key={p.id} className="hover:bg-[#F8FAFC]">
                        <td className="py-2.5 px-4 num-cell text-[#737373]">
                          {formatDateIN(p.date)}
                        </td>
                        <td className="py-2.5 px-4 font-medium">{p.category}</td>
                        <td className="py-2.5 px-4">{p.partyName || '—'}</td>
                        <td className="py-2.5 px-4 text-[#525252]">{p.description}</td>
                        <td className="py-2.5 px-4 text-[#525252]">{p.reason || '—'}</td>
                        <td className="py-2.5 px-4">{p.mode}</td>
                        <td className="py-2.5 px-4 text-[#737373]">
                          {p.mode === 'Cash' ? 'Cash in Hand' : 'Bank Account'}
                        </td>
                        <td
                          className={`py-2.5 px-4 text-right num-cell font-semibold ${
                            p.direction === 'IN'
                              ? 'text-[#16A34A]'
                              : p.direction === 'TRANSFER'
                              ? 'text-[#171717]'
                              : 'text-[#DC2626]'
                          }`}
                        >
                          {p.direction === 'IN' ? '+' : p.direction === 'OUT' ? '-' : ''}
                          {formatINR(p.amount)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {/* TAB: EXPENSE REPORT (§11) */}
      {tab === 'expense_report' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="w-56 no-print">
              <Label>Filter Expense Category</Label>
              <Select
                value={expCategoryFilter}
                onChange={(e) => setExpCategoryFilter(e.target.value)}
              >
                <option value="ALL">All Expense Categories</option>
                <option value="Transport">Transport</option>
                <option value="Rent">Rent</option>
                <option value="Electricity">Electricity</option>
                <option value="Salary">Salary</option>
                <option value="Repair">Repair</option>
                <option value="Office Expense">Office Expense</option>
                <option value="Vehicle Maintenance">Vehicle Maintenance</option>
                <option value="Other">Other</option>
              </Select>
            </div>
            <Card className="px-5 py-3 bg-[#FFF7ED] border-[#FED7AA]">
              <p className="text-[11px] text-[#9A3412]">Total Expense (Selected Period)</p>
              <p className="text-xl font-semibold num-cell text-[#C2410C]">
                {formatINR(reportData.totalExpensesPeriod)}
              </p>
            </Card>
          </div>

          <Card className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-[#737373]">
                    <th className="py-3 px-4">Date</th>
                    <th className="py-3 px-4">Expense Category</th>
                    <th className="py-3 px-4">Reason</th>
                    <th className="py-3 px-4">Payment Mode</th>
                    <th className="py-3 px-4 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1F5F9]">
                  {reportData.expenseRows.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-[#737373]">
                        No expenses recorded in this period.
                      </td>
                    </tr>
                  ) : (
                    reportData.expenseRows.map((exp) => (
                      <tr key={exp.id} className="hover:bg-[#F8FAFC]">
                        <td className="py-2.5 px-4 num-cell text-[#737373]">
                          {formatDateIN(exp.date)}
                        </td>
                        <td className="py-2.5 px-4 font-medium text-[#171717]">
                          {exp.expenseCategory || 'Other'}
                        </td>
                        <td className="py-2.5 px-4 text-[#525252]">
                          {exp.reason || exp.description}
                        </td>
                        <td className="py-2.5 px-4">{exp.mode}</td>
                        <td className="py-2.5 px-4 text-right num-cell font-semibold text-[#DC2626]">
                          {formatINR(exp.amount)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {/* TAB: P&L, BALANCE SHEET & TRIAL BALANCE */}
      {tab === 'financial' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <Card className="p-6 space-y-4">
              <h3 className="font-display text-sm font-semibold text-[#171717]">
                Profit &amp; Loss Statement (Double-Entry Verified)
              </h3>
              <div className="space-y-2.5 text-sm">
                <div className="flex justify-between">
                  <span className="text-[#525252]">EV Bikes Sales Revenue</span>
                  <span className="num-cell font-medium">{formatINR(reportData.pnl.evSales)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#525252]">Spare Parts &amp; Spares Revenue</span>
                  <span className="num-cell font-medium">
                    {formatINR(reportData.pnl.spareSales)}
                  </span>
                </div>
                {Math.abs(reportData.pnl.creditNotesAdjustment) >= 0.01 && (
                  <div className="flex justify-between text-[#DC2626]">
                    <span>Less: Sales Returns &amp; Credit Notes</span>
                    <span className="num-cell">
                      -{formatINR(Math.abs(reportData.pnl.creditNotesAdjustment))}
                    </span>
                  </div>
                )}
                <div className="flex justify-between font-medium pt-2 border-t border-[#F1F5F9]">
                  <span>Total Net Revenue</span>
                  <span className="num-cell">{formatINR(reportData.pnl.totalRevenue)}</span>
                </div>
                <div className="flex justify-between text-[#525252]">
                  <span>Less: Cost of Goods Sold (COGS)</span>
                  <span className="num-cell text-[#DC2626]">
                    -{formatINR(reportData.pnl.totalCogs)}
                  </span>
                </div>
                <div className="flex justify-between font-semibold text-[#171717] pt-2 border-t border-[#E5E7EB]">
                  <span>Gross Profit</span>
                  <span className="num-cell text-[#16A34A]">
                    {formatINR(reportData.pnl.grossProfit)}
                  </span>
                </div>
                <div className="flex justify-between text-[#525252]">
                  <span>Less: Operating Expenses</span>
                  <span className="num-cell text-[#DC2626]">
                    -{formatINR(reportData.pnl.totalExpenses)}
                  </span>
                </div>
                <div className="flex justify-between text-base font-semibold pt-2 border-t border-[#E5E7EB]">
                  <span>Net Profit</span>
                  <span
                    className={`num-cell ${
                      reportData.pnl.netProfit >= 0 ? 'text-[#16A34A]' : 'text-[#DC2626]'
                    }`}
                  >
                    {formatINR(reportData.pnl.netProfit)}
                  </span>
                </div>
              </div>
            </Card>

            <Card className="p-6 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-sm font-semibold text-[#171717]">Balance Sheet</h3>
                <span
                  className={`text-xs font-medium px-2.5 py-0.5 rounded-full ${
                    reportData.balanceSheet.isBalanced
                      ? 'bg-[#DCFCE7] text-[#15803D]'
                      : 'bg-[#FEE2E2] text-[#B91C1C]'
                  }`}
                >
                  {reportData.balanceSheet.isBalanced ? 'Balanced' : 'Unbalanced'}
                </span>
              </div>
              <div className="space-y-2.5 text-sm">
                <div className="flex justify-between font-medium">
                  <span>Total Assets</span>
                  <span className="num-cell">{formatINR(reportData.balanceSheet.totalAssets)}</span>
                </div>
                <div className="flex justify-between text-[#525252]">
                  <span>Total Liabilities</span>
                  <span className="num-cell">
                    {formatINR(reportData.balanceSheet.totalLiabilities)}
                  </span>
                </div>
                <div className="flex justify-between text-[#525252]">
                  <span>Owner Equity + Retained Net Profit</span>
                  <span className="num-cell">{formatINR(reportData.balanceSheet.totalEquity)}</span>
                </div>
                <div className="flex justify-between font-semibold pt-2 border-t border-[#E5E7EB]">
                  <span>Liabilities + Equity Total</span>
                  <span className="num-cell">
                    {formatINR(reportData.balanceSheet.totalLiabilitiesAndEquity)}
                  </span>
                </div>
              </div>
            </Card>
          </div>

          <Card className="overflow-hidden">
            <div className="px-6 py-4 border-b border-[#E5E7EB] flex items-center justify-between">
              <h3 className="font-display text-sm font-semibold text-[#171717]">
                Trial Balance (Debit = Credit Verified)
              </h3>
              <span className="text-xs font-mono text-[#16A34A] font-medium">
                {reportData.trialBalance.isBalanced ? 'Balanced to ₹0.01' : 'Imbalance Detected'}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-[#737373]">
                    <th className="py-3 px-6">Code</th>
                    <th className="py-3 px-4">Account Name</th>
                    <th className="py-3 px-4">Type</th>
                    <th className="py-3 px-4 text-right">Debit</th>
                    <th className="py-3 px-6 text-right">Credit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1F5F9]">
                  {reportData.trialBalance.rows.map((r) => (
                    <tr key={r.code}>
                      <td className="py-2.5 px-6 font-mono text-[#525252]">{r.code}</td>
                      <td className="py-2.5 px-4 font-medium text-[#171717]">{r.name}</td>
                      <td className="py-2.5 px-4 text-[#737373]">{r.type}</td>
                      <td className="py-2.5 px-4 text-right num-cell">{formatINR(r.debit)}</td>
                      <td className="py-2.5 px-6 text-right num-cell">{formatINR(r.credit)}</td>
                    </tr>
                  ))}
                  <tr className="bg-[#F8FAFC] font-semibold border-t border-[#E5E7EB]">
                    <td colSpan={3} className="py-3 px-6">
                      Total
                    </td>
                    <td className="py-3 px-4 text-right num-cell">
                      {formatINR(reportData.trialBalance.totalDebit)}
                    </td>
                    <td className="py-3 px-6 text-right num-cell">
                      {formatINR(reportData.trialBalance.totalCredit)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {/* TAB: GST SUMMARY & MODEL PROFITABILITY */}
      {tab === 'sales_gst' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
            <Card className="p-5">
              <p className="text-xs text-[#737373]">Output GST Collected</p>
              <p className="mt-1.5 text-xl font-semibold num-cell text-[#171717]">
                {formatINR(reportData.outputGstTotal)}
              </p>
              <p className="mt-1 text-[11px] text-[#737373]">
                CGST {formatINR(reportData.outputCgst, false)} · SGST{' '}
                {formatINR(reportData.outputSgst, false)}
              </p>
            </Card>
            <Card className="p-5">
              <p className="text-xs text-[#737373]">Input Tax Credit (ITC)</p>
              <p className="mt-1.5 text-xl font-semibold num-cell text-[#16A34A]">
                {formatINR(reportData.inputGstTotal)}
              </p>
              <p className="mt-1 text-[11px] text-[#737373]">From finalized purchases</p>
            </Card>
            <Card className="p-5">
              <p className="text-xs text-[#737373]">Net GST Payable / (Credit)</p>
              <p className="mt-1.5 text-xl font-semibold num-cell text-[#F57C00]">
                {formatINR(reportData.netGstPayable)}
              </p>
              <p className="mt-1 text-[11px] text-[#737373]">Output GST minus Input ITC</p>
            </Card>
            <Card className="p-5">
              <p className="text-xs text-[#737373]">Total EVs Sold</p>
              <p className="mt-1.5 text-xl font-semibold num-cell text-[#171717]">
                {reportData.soldVehicles.length}
              </p>
              <p className="mt-1 text-[11px] text-[#737373]">Individual margin tracked below</p>
            </Card>
          </div>

          <Card className="overflow-hidden">
            <div className="px-6 py-4 border-b border-[#E5E7EB]">
              <h3 className="font-display text-sm font-semibold text-[#171717]">
                Sold Vehicles &amp; Profit Per Vehicle
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-[#737373]">
                    <th className="py-3 px-6">Invoice</th>
                    <th className="py-3 px-4">Date</th>
                    <th className="py-3 px-4">Customer</th>
                    <th className="py-3 px-4">EV Model &amp; Chassis</th>
                    <th className="py-3 px-4 text-right">Landed Cost</th>
                    <th className="py-3 px-4 text-right">Sale Value</th>
                    <th className="py-3 px-6 text-right">Net Margin</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1F5F9]">
                  {reportData.soldVehicles.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-[#737373]">
                        No vehicles sold in selected period.
                      </td>
                    </tr>
                  ) : (
                    reportData.soldVehicles.map((sv) => (
                      <tr key={`${sv.invoiceNumber}-${sv.chassis}`}>
                        <td className="py-3 px-6 font-mono font-medium text-[#171717]">
                          {sv.invoiceNumber}
                        </td>
                        <td className="py-3 px-4 num-cell text-[#737373]">
                          {formatDateIN(sv.date)}
                        </td>
                        <td className="py-3 px-4 text-[#171717]">{sv.customer}</td>
                        <td className="py-3 px-4">
                          <p className="font-medium text-[#171717]">{sv.model}</p>
                          <p className="font-mono text-[11px] text-[#737373]">{sv.chassis}</p>
                        </td>
                        <td className="py-3 px-4 text-right num-cell text-[#525252]">
                          {formatINR(sv.cost)}
                        </td>
                        <td className="py-3 px-4 text-right num-cell text-[#171717]">
                          {formatINR(sv.sellingTaxable)}
                        </td>
                        <td className="py-3 px-6 text-right num-cell font-semibold text-[#16A34A]">
                          {formatINR(sv.profit)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {/* TAB: STOCK VALUATION REPORT */}
      {tab === 'stock' && (
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
          <Card className="p-5">
            <p className="text-xs text-[#737373]">EV Showroom Stock Value</p>
            <p className="mt-1.5 text-2xl font-semibold num-cell text-[#171717]">
              {formatINR(reportData.stockVal.evInventoryValue)}
            </p>
            <p className="mt-1 text-xs text-[#737373]">
              {reportData.stockVal.availableBikesCount} available bikes
            </p>
          </Card>
          <Card className="p-5">
            <p className="text-xs text-[#737373]">EV Stock With Dealers</p>
            <p className="mt-1.5 text-2xl font-semibold num-cell text-[#D97706]">
              {formatINR(reportData.stockVal.dealerInventoryValue)}
            </p>
            <p className="mt-1 text-xs text-[#737373]">
              {reportData.stockVal.withDealerBikesCount} bikes ·{' '}
              {reportData.stockVal.sparePartsWithDealerUnits} part units
            </p>
          </Card>
          <Card className="p-5">
            <p className="text-xs text-[#737373]">Spare Parts / Lots Value</p>
            <p className="mt-1.5 text-2xl font-semibold num-cell text-[#171717]">
              {formatINR(reportData.stockVal.sparePartsValue)}
            </p>
            <p className="mt-1 text-xs text-[#737373]">
              {reportData.stockVal.sparePartsUnits} showroom units
            </p>
          </Card>
          <Card className="p-5">
            <p className="text-xs text-[#737373]">Combined Stock Valuation</p>
            <p className="mt-1.5 text-2xl font-semibold num-cell text-[#F57C00]">
              {formatINR(reportData.stockVal.totalStockValue)}
            </p>
            <p className="mt-1 text-xs text-[#737373]">Matches Balance Sheet Inventory</p>
          </Card>
        </div>
      )}
    </div>
  );
}
