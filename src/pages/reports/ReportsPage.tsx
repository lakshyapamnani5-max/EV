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
} from '../../components/ui/primitives';
import { downloadCSV, formatDateIN, formatINR, generateId, round2, todayISO } from '../../utils/format';
import type { BusinessDatabaseState } from '../../types';

type ReportTab = 'closing' | 'financial' | 'sales_gst' | 'stock';

export function ReportsPage() {
  const { state, setStateDirectly, notify } = useErp();
  const [tab, setTab] = useState<ReportTab>('closing');

  // Daily Closing Form State
  const [closingDate, setClosingDate] = useState(todayISO());
  const [actualCash, setActualCash] = useState('');
  const [verifiedBank, setVerifiedBank] = useState('');
  const [explanation, setExplanation] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const reportData = useMemo(() => {
    if (!state) return null;
    const cashBank = getCashAndBankBalances(state);
    const pnl = computeProfitAndLoss(state.journalEntries);
    const balanceSheet = computeBalanceSheet(state.journalEntries);
    const trialBalance = computeTrialBalance(state.journalEntries);
    const stockVal = getStockValuation(state);

    const finalizedSales = Object.values(state.sales).filter((s) => s.status === 'Finalized');
    const finalizedPurchases = Object.values(state.purchases).filter((p) => p.status === 'Finalized');

    // Model-wise EV profit report
    const soldVehicles = finalizedSales.flatMap((inv) =>
      inv.items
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

    // GST Tax Summary (CA-ready)
    const outputCgst = round2(finalizedSales.reduce((s, i) => s + i.cgstTotal, 0));
    const outputSgst = round2(finalizedSales.reduce((s, i) => s + i.sgstTotal, 0));
    const outputIgst = round2(finalizedSales.reduce((s, i) => s + i.igstTotal, 0));
    const outputGstTotal = round2(finalizedSales.reduce((s, i) => s + i.gstTotal, 0));
    const inputGstTotal = round2(finalizedPurchases.reduce((s, p) => s + p.gstTotal, 0));
    const netGstPayable = round2(outputGstTotal - inputGstTotal);

    // Day summary for Daily Closing
    const daySales = round2(
      finalizedSales
        .filter((s) => s.invoiceDate === closingDate)
        .reduce((sum, s) => sum + s.grandTotal, 0)
    );
    const dayPurchases = round2(
      finalizedPurchases
        .filter((p) => p.purchaseDate === closingDate)
        .reduce((sum, p) => sum + p.grandTotal, 0)
    );
    const dayPayments = Object.values(state.payments).filter((p) => p.date === closingDate);
    const dayExpenses = round2(
      dayPayments
        .filter((p) => p.category === 'Expense' || p.category === 'Other Payment')
        .reduce((s, p) => s + p.amount, 0)
    );

    const closingsHistory = Object.values(state.dailyClosings).sort(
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
    };
  }, [state, closingDate]);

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

  const exportTrialBalanceCSV = () => {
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

  const exportGstSummaryCSV = () => {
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
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 no-print">
        <SegmentedTabs
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'closing', label: 'Daily Closing' },
            { id: 'financial', label: 'P&L, Balance Sheet & Trial Balance' },
            { id: 'sales_gst', label: 'Sales, Profit & GST' },
            { id: 'stock', label: 'Stock Valuation & Sold EVs' },
          ]}
        />

        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={tab === 'sales_gst' ? exportGstSummaryCSV : exportTrialBalanceCSV}
          >
            <Download className="h-4 w-4" />
            <span>Export CSV</span>
          </Button>
          <Button variant="secondary" size="sm" onClick={() => window.print()}>
            <Printer className="h-4 w-4" />
            <span>Print / PDF</span>
          </Button>
        </div>
      </div>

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
                    placeholder={String(reportData.cashBank.cashInHand)}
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
                    placeholder={String(reportData.cashBank.bankBalance)}
                    value={verifiedBank}
                    onChange={(e) => setVerifiedBank(e.target.value)}
                  />
                </div>

                <div className="p-3 rounded-lg border border-[#E5E7EB] flex flex-col justify-center">
                  <p className="text-[11px] text-[#737373]">Cash Difference</p>
                  <p
                    className={`text-base font-semibold num-cell ${
                      Math.abs(cashDiff) < 0.01 ? 'text-[#16A34A]' : 'text-[#DC2626]'
                    }`}
                  >
                    {formatINR(cashDiff)}
                  </p>
                </div>
              </div>

              {hasDiff && (
                <div>
                  <Label htmlFor="cls-exp">
                    Reconciliation Explanation (Required for difference)
                  </Label>
                  <Input
                    id="cls-exp"
                    required
                    placeholder="Explain the cash/bank variance to post reconciliation journal..."
                    value={explanation}
                    onChange={(e) => setExplanation(e.target.value)}
                  />
                </div>
              )}

              <Button type="submit" disabled={submitting}>
                {submitting ? 'Closing Day...' : 'Close Business Day'}
              </Button>
            </form>
          </Card>

          <Card className="lg:col-span-5 p-6">
            <h3 className="font-display text-sm font-semibold text-[#171717] mb-4">
              Recent Closing Register
            </h3>
            {reportData.closingsHistory.length === 0 ? (
              <p className="py-10 text-center text-xs text-[#737373]">
                No daily closings submitted yet.
              </p>
            ) : (
              <div className="divide-y divide-[#F1F5F9]">
                {reportData.closingsHistory.map((c) => (
                  <div key={c.id} className="py-3 text-xs space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-[#171717] num-cell">
                        {formatDateIN(c.date)}
                      </span>
                      <span
                        className={
                          Math.abs(c.cashDifference) < 0.01
                            ? 'text-[#16A34A] font-medium'
                            : 'text-[#D97706] font-medium'
                        }
                      >
                        Diff: {formatINR(c.cashDifference)}
                      </span>
                    </div>
                    <p className="text-[#525252] num-cell">
                      Cash: {formatINR(c.actualPhysicalCash)} · Bank:{' '}
                      {formatINR(c.verifiedBankBalance)}
                    </p>
                    <p className="text-[#737373]">
                      Closed by {c.closedByName}
                      {c.explanation ? ` · ${c.explanation}` : ''}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      {/* TAB 2: FINANCIAL STATEMENTS (P&L, BALANCE SHEET, TRIAL BALANCE) */}
      {tab === 'financial' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Profit & Loss */}
            <Card className="p-6 space-y-4">
              <h3 className="font-display text-base font-semibold text-[#171717]">
                Profit &amp; Loss Statement
              </h3>
              <div className="space-y-2 text-xs">
                <p className="font-semibold text-[#525252]">Revenue</p>
                <div className="flex justify-between">
                  <span className="text-[#525252]">EV Vehicle Sales</span>
                  <span className="num-cell">{formatINR(reportData.pnl.evSales)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#525252]">Spare Parts Sales</span>
                  <span className="num-cell">{formatINR(reportData.pnl.spareSales)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#525252]">Other Income</span>
                  <span className="num-cell">{formatINR(reportData.pnl.otherIncome)}</span>
                </div>
                <div className="flex justify-between pt-2 border-t border-[#E5E7EB] font-semibold text-[#171717]">
                  <span>Total Revenue</span>
                  <span className="num-cell">{formatINR(reportData.pnl.totalRevenue)}</span>
                </div>

                <p className="font-semibold text-[#525252] pt-3">Cost of Goods Sold</p>
                <div className="flex justify-between">
                  <span className="text-[#525252]">EV Cost of Goods Sold</span>
                  <span className="num-cell">{formatINR(reportData.pnl.cogsEv)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#525252]">Spare Parts Cost of Goods Sold</span>
                  <span className="num-cell">{formatINR(reportData.pnl.cogsSpares)}</span>
                </div>
                <div className="flex justify-between pt-2 border-t border-[#E5E7EB] font-semibold text-[#171717]">
                  <span>Gross Profit</span>
                  <span className="num-cell">{formatINR(reportData.pnl.grossProfit)}</span>
                </div>

                <p className="font-semibold text-[#525252] pt-3">Operating Expenses</p>
                {reportData.pnl.expenses.length === 0 ? (
                  <p className="text-[#737373]">No operating expenses posted.</p>
                ) : (
                  reportData.pnl.expenses.map((exp) => (
                    <div key={exp.code} className="flex justify-between">
                      <span className="text-[#525252]">{exp.name}</span>
                      <span className="num-cell">{formatINR(exp.amount)}</span>
                    </div>
                  ))
                )}

                <div className="flex justify-between pt-3 border-t-2 border-[#E5E7EB] text-sm font-bold">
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

            {/* Balance Sheet */}
            <Card className="p-6 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-base font-semibold text-[#171717]">
                  Balance Sheet
                </h3>
                <span
                  className={`flex items-center gap-1 text-xs font-medium ${
                    reportData.balanceSheet.isBalanced ? 'text-[#16A34A]' : 'text-[#DC2626]'
                  }`}
                >
                  {reportData.balanceSheet.isBalanced ? (
                    <>
                      <CheckCircle2 className="h-3.5 w-3.5" /> Balanced
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="h-3.5 w-3.5" /> Imbalance Detected
                    </>
                  )}
                </span>
              </div>

              <div className="space-y-2 text-xs">
                <p className="font-semibold text-[#525252]">Assets</p>
                {reportData.balanceSheet.assets.map((a) => (
                  <div key={a.code} className="flex justify-between">
                    <span className="text-[#525252]">
                      {a.code} · {a.name}
                    </span>
                    <span className="num-cell">{formatINR(a.amount)}</span>
                  </div>
                ))}
                <div className="flex justify-between pt-2 border-t border-[#E5E7EB] font-semibold text-[#171717]">
                  <span>Total Assets</span>
                  <span className="num-cell">{formatINR(reportData.balanceSheet.totalAssets)}</span>
                </div>

                <p className="font-semibold text-[#525252] pt-3">Liabilities</p>
                {reportData.balanceSheet.liabilities.length === 0 ? (
                  <p className="text-[#737373]">No outstanding liabilities.</p>
                ) : (
                  reportData.balanceSheet.liabilities.map((l) => (
                    <div key={l.code} className="flex justify-between">
                      <span className="text-[#525252]">
                        {l.code} · {l.name}
                      </span>
                      <span className="num-cell">{formatINR(l.amount)}</span>
                    </div>
                  ))
                )}

                <p className="font-semibold text-[#525252] pt-3">Equity</p>
                {reportData.balanceSheet.equity.map((eq) => (
                  <div key={eq.code} className="flex justify-between">
                    <span className="text-[#525252]">
                      {eq.code} · {eq.name}
                    </span>
                    <span className="num-cell">{formatINR(eq.amount)}</span>
                  </div>
                ))}
                <div className="flex justify-between">
                  <span className="text-[#525252]">Current Period Net Profit</span>
                  <span className="num-cell">
                    {formatINR(reportData.balanceSheet.netProfitRetained)}
                  </span>
                </div>
                <div className="flex justify-between pt-3 border-t-2 border-[#E5E7EB] text-sm font-bold text-[#171717]">
                  <span>Total Liabilities &amp; Equity</span>
                  <span className="num-cell">
                    {formatINR(reportData.balanceSheet.totalLiabilitiesAndEquity)}
                  </span>
                </div>
              </div>
            </Card>
          </div>

          {/* Trial Balance */}
          <Card className="overflow-hidden">
            <div className="px-6 py-4 border-b border-[#E5E7EB] flex items-center justify-between">
              <div>
                <h3 className="font-display text-sm font-semibold text-[#171717]">Trial Balance</h3>
                <p className="text-xs text-[#737373]">
                  Double-entry verification across all posted journals (
                  {Object.keys(state.journalEntries).length} vouchers)
                </p>
              </div>
              <span
                className={`text-xs font-semibold ${
                  reportData.trialBalance.isBalanced ? 'text-[#16A34A]' : 'text-[#DC2626]'
                }`}
              >
                {reportData.trialBalance.isBalanced ? 'Debit = Credit Verified' : 'Unbalanced'}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-[#737373]">
                    <th className="py-2.5 px-6">Code</th>
                    <th className="py-2.5 px-4">Account Name</th>
                    <th className="py-2.5 px-4">Category</th>
                    <th className="py-2.5 px-4 text-right">Debit</th>
                    <th className="py-2.5 px-6 text-right">Credit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1F5F9]">
                  {reportData.trialBalance.rows.map((r) => (
                    <tr key={r.code}>
                      <td className="py-2.5 px-6 font-mono text-[#737373]">{r.code}</td>
                      <td className="py-2.5 px-4 font-medium text-[#171717]">{r.name}</td>
                      <td className="py-2.5 px-4 text-[#525252]">{r.type}</td>
                      <td className="py-2.5 px-4 text-right num-cell">
                        {r.debit > 0 ? formatINR(r.debit) : '—'}
                      </td>
                      <td className="py-2.5 px-6 text-right num-cell">
                        {r.credit > 0 ? formatINR(r.credit) : '—'}
                      </td>
                    </tr>
                  ))}
                  <tr className="bg-[#F8FAFC] font-bold text-[#171717] border-t border-[#E5E7EB]">
                    <td colSpan={3} className="py-3 px-6">
                      Totals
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

      {/* TAB 3: SALES, PROFIT PER VEHICLE & CA-FRIENDLY GST */}
      {tab === 'sales_gst' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <Card className="p-5">
              <p className="text-xs text-[#737373]">Output GST Collected</p>
              <p className="mt-1.5 text-xl font-semibold num-cell text-[#171717]">
                {formatINR(reportData.outputGstTotal)}
              </p>
              <p className="mt-1 text-[11px] text-[#737373] num-cell">
                CGST {formatINR(reportData.outputCgst, false)} · SGST{' '}
                {formatINR(reportData.outputSgst, false)}
              </p>
            </Card>
            <Card className="p-5">
              <p className="text-xs text-[#737373]">Input GST Credit (ITC)</p>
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
                        No vehicles sold yet.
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

      {/* TAB 4: STOCK VALUATION REPORT */}
      {tab === 'stock' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Card className="p-5">
              <p className="text-xs text-[#737373]">EV Bike Stock Value</p>
              <p className="mt-1.5 text-2xl font-semibold num-cell text-[#171717]">
                {formatINR(reportData.stockVal.evInventoryValue)}
              </p>
              <p className="mt-1 text-xs text-[#737373]">
                {reportData.stockVal.availableBikesCount} available bikes
              </p>
            </Card>
            <Card className="p-5">
              <p className="text-xs text-[#737373]">Spare Parts Stock Value</p>
              <p className="mt-1.5 text-2xl font-semibold num-cell text-[#171717]">
                {formatINR(reportData.stockVal.sparePartsValue)}
              </p>
              <p className="mt-1 text-xs text-[#737373]">
                {reportData.stockVal.sparePartsUnits} units (weighted average)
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
        </div>
      )}
    </div>
  );
}
