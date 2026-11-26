import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Plus,
  ShoppingCart,
  ArrowDownLeft,
  ArrowUpRight,
  AlertTriangle,
  ArrowRight,
} from 'lucide-react';
import { useErp } from '../../contexts/ErpContext';
import { getCashAndBankBalances, getInvestmentSummary } from '../../services/accounting/engine';
import { getStockValuation } from '../../services/inventory/engine';
import { Button, Card, SegmentedTabs } from '../../components/ui/primitives';
import { formatDateIN, formatINR, round2, todayISO } from '../../utils/format';

export function DashboardPage() {
  const { state, hasPermission } = useErp();
  const navigate = useNavigate();
  const [trendMode, setTrendMode] = useState<'daily' | 'monthly'>('daily');

  const metrics = useMemo(() => {
    if (!state) return null;
    const today = todayISO();
    const finalizedSales = Object.values(state.sales).filter((s) => s.status === 'Finalized');
    const todaySalesList = finalizedSales.filter((s) => s.invoiceDate === today);

    const todaysSales = round2(todaySalesList.reduce((sum, s) => sum + s.grandTotal, 0));
    const todaysGrossProfit = round2(todaySalesList.reduce((sum, s) => sum + s.grossProfit, 0));

    const cashBank = getCashAndBankBalances(state);
    const investment = getInvestmentSummary(state);
    const stock = getStockValuation(state);

    // Outstanding customer receivables & supplier payables from unified party ledger
    const parties = Object.values(state.parties);
    const outstandingCustomers = parties
      .filter((p) => p.currentBalance > 0.01 && (p.category === 'Customer' || p.category === 'Both'))
      .sort((a, b) => b.currentBalance - a.currentBalance);

    const pendingReceivables = round2(
      parties.filter((p) => p.currentBalance > 0).reduce((s, p) => s + p.currentBalance, 0)
    );
    const pendingPayables = round2(
      parties
        .filter((p) => p.currentBalance < 0)
        .reduce((s, p) => s + Math.abs(p.currentBalance), 0)
    );

    // Build Sales Trend Series
    const dailySeries: Array<{ label: string; sales: number; profit: number }> = [];
    for (let i = 9; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
        d.getDate()
      ).padStart(2, '0')}`;
      const daySales = finalizedSales.filter((s) => s.invoiceDate === iso);
      dailySeries.push({
        label: `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`,
        sales: round2(daySales.reduce((s, x) => s + x.grandTotal, 0)),
        profit: round2(daySales.reduce((s, x) => s + x.grossProfit, 0)),
      });
    }

    const monthlyMap = new Map<string, { sales: number; profit: number }>();
    for (const inv of finalizedSales) {
      const ym = inv.invoiceDate.slice(0, 7);
      const cur = monthlyMap.get(ym) || { sales: 0, profit: 0 };
      cur.sales = round2(cur.sales + inv.grandTotal);
      cur.profit = round2(cur.profit + inv.grossProfit);
      monthlyMap.set(ym, cur);
    }
    const monthlySeries = Array.from(monthlyMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([ym, vals]) => ({
        label: ym,
        sales: vals.sales,
        profit: vals.profit,
      }));

    // Combined recent transactions
    type RecentTx = {
      id: string;
      date: string;
      createdAt: number;
      type: string;
      reference: string;
      partyOrDesc: string;
      amount: number;
      direction: 'in' | 'out';
    };

    const recent: RecentTx[] = [
      ...Object.values(state.sales)
        .filter((s) => s.status !== 'Draft')
        .map((s) => ({
          id: s.id,
          date: s.invoiceDate,
          createdAt: s.createdAt,
          type: s.status === 'Cancelled' ? 'Sale Cancelled' : 'Sale Invoice',
          reference: s.invoiceNumber,
          partyOrDesc: s.customerName,
          amount: s.grandTotal,
          direction: 'in' as const,
        })),
      ...Object.values(state.purchases)
        .filter((p) => p.status !== 'Draft')
        .map((p) => ({
          id: p.id,
          date: p.purchaseDate,
          createdAt: p.createdAt,
          type: 'Purchase',
          reference: p.purchaseNumber,
          partyOrDesc: p.supplierName,
          amount: p.grandTotal,
          direction: 'out' as const,
        })),
      ...Object.values(state.payments).map((p) => ({
        id: p.id,
        date: p.date,
        createdAt: p.createdAt,
        type: p.category,
        reference: p.referenceNumber,
        partyOrDesc: p.partyName ? `${p.partyName} · ${p.description}` : p.description,
        amount: p.amount,
        direction: p.direction === 'IN' ? ('in' as const) : ('out' as const),
      })),
    ]
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 8);

    return {
      todaysSales,
      todaysGrossProfit,
      totalInvested: investment.totalInvested,
      ownerDrawings: investment.ownerDrawings,
      cashInHand: cashBank.cashInHand,
      bankBalance: cashBank.bankBalance,
      currentStockValue: stock.totalStockValue,
      pendingReceivables,
      pendingPayables,
      bikesInStock: stock.availableBikesCount,
      lowStockParts: stock.lowStockParts,
      outstandingCustomers,
      dailySeries,
      monthlySeries,
      recent,
    };
  }, [state]);

  if (!state || !metrics) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="h-28 rounded-xl bg-white border border-[#E5E7EB] animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  const chartData = trendMode === 'daily' ? metrics.dailySeries : metrics.monthlySeries;

  const kpis = [
    {
      label: 'Total Invested',
      value: formatINR(metrics.totalInvested),
      hint:
        metrics.ownerDrawings > 0
          ? `Owner capital net of ${formatINR(metrics.ownerDrawings)} withdrawn`
          : 'Owner capital & opening equity',
      tone: 'text-[#171717]',
    },
    {
      label: "Today's Sales",
      value: formatINR(metrics.todaysSales),
      hint: 'Finalized invoices today',
    },
    {
      label: "Today's Gross Profit",
      value: formatINR(metrics.todaysGrossProfit),
      hint: 'After EV & parts cost',
      tone: metrics.todaysGrossProfit >= 0 ? 'text-[#16A34A]' : 'text-[#DC2626]',
    },
    {
      label: 'Cash in Hand',
      value: formatINR(metrics.cashInHand),
      hint: 'Ledger account 1001',
    },
    {
      label: 'Bank Balance',
      value: formatINR(metrics.bankBalance),
      hint: 'Ledger account 1002',
    },
    {
      label: 'Current Stock Value',
      value: formatINR(metrics.currentStockValue),
      hint: 'EV bikes + spare parts',
    },
    {
      label: 'Pending Receivables',
      value: formatINR(metrics.pendingReceivables),
      hint: 'Money to receive',
      tone: metrics.pendingReceivables > 0 ? 'text-[#D97706]' : 'text-[#171717]',
    },
    {
      label: 'Pending Payables',
      value: formatINR(metrics.pendingPayables),
      hint: 'Money to pay suppliers',
      tone: metrics.pendingPayables > 0 ? 'text-[#DC2626]' : 'text-[#171717]',
    },
    {
      label: 'Bikes in Stock',
      value: String(metrics.bikesInStock),
      hint: 'Available for delivery',
    },
  ];

  return (
    <div className="space-y-6">
      {/* Sandbox notice only when demo data is active */}
      {state.isDemoData && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-lg bg-[#FFF7ED] border border-[#FED7AA] text-xs text-[#9A3412]">
          <span>
            Showing clearly labelled preview sandbox records computed live from the accounting
            ledger. You can switch to a clean zero-balance start anytime.
          </span>
          {hasPermission('settings') && (
            <button
              type="button"
              onClick={() => navigate('/settings')}
              className="font-semibold text-[#C2410C] hover:underline whitespace-nowrap cursor-pointer"
            >
              Start Clean in Settings →
            </button>
          )}
        </div>
      )}

      {/* Quick Actions Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-base font-semibold text-[#171717]">
            Daily Dealership Overview
          </h2>
          <p className="text-xs text-[#737373] mt-0.5">
            {formatDateIN(new Date())} · Financial Year {state.settings.financialYear}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {hasPermission('billing') && (
            <Button onClick={() => navigate('/billing?new=1')}>
              <Plus className="h-4 w-4" />
              <span>New Invoice</span>
            </Button>
          )}
          {hasPermission('purchases') && (
            <Button variant="secondary" onClick={() => navigate('/purchases?new=1')}>
              <ShoppingCart className="h-4 w-4" />
              <span>Add Purchase</span>
            </Button>
          )}
          {hasPermission('money') && (
            <>
              <Button variant="secondary" onClick={() => navigate('/money?action=receive')}>
                <ArrowDownLeft className="h-4 w-4 text-[#16A34A]" />
                <span>Receive Money</span>
              </Button>
              <Button variant="secondary" onClick={() => navigate('/money?action=pay')}>
                <ArrowUpRight className="h-4 w-4 text-[#DC2626]" />
                <span>Pay Money</span>
              </Button>
            </>
          )}
        </div>
      </div>

      {/* 9 KPI Cards in balanced 3x3 desktop grid */}
      <section aria-label="Key business metrics" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {kpis.map((kpi) => (
          <Card key={kpi.label} className="p-5">
            <p className="text-xs font-medium text-[#737373]">{kpi.label}</p>
            <p
              className={`mt-2 text-2xl font-semibold tracking-tight num-cell ${
                kpi.tone || 'text-[#171717]'
              }`}
            >
              {kpi.value}
            </p>
            <p className="mt-1.5 text-xs text-[#737373]">{kpi.hint}</p>
          </Card>
        ))}
      </section>

      {/* Sales Trend Chart + Low-Stock Alerts */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <Card className="lg:col-span-8 p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
            <div>
              <h3 className="font-display text-sm font-semibold text-[#171717]">Sales Trend</h3>
              <p className="text-xs text-[#737373] mt-0.5">
                Finalized EV &amp; spare parts billing totals
              </p>
            </div>
            <SegmentedTabs
              value={trendMode}
              onChange={setTrendMode}
              tabs={[
                { id: 'daily', label: 'Last 10 Days' },
                { id: 'monthly', label: 'Monthly' },
              ]}
            />
          </div>

          <div className="h-[260px] w-full">
            {chartData.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-[#737373]">
                No finalized sales recorded yet. Create your first invoice to view trends.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="salesFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#F57C00" stopOpacity={0.18} />
                      <stop offset="95%" stopColor="#F57C00" stopOpacity={0.0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" vertical={false} />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 11, fill: '#737373' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <YAxis
                    tick={{ fontSize: 11, fill: '#737373' }}
                    axisLine={false}
                    tickLine={false}
                    tickFormatter={(v) => `₹${v >= 1000 ? `${Math.round(v / 1000)}k` : v}`}
                  />
                  <Tooltip
                    formatter={(val) => [formatINR(Number(val)), 'Sales']}
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      border: '1px solid #E5E7EB',
                      borderRadius: '8px',
                      fontSize: '12px',
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="sales"
                    stroke="#F57C00"
                    strokeWidth={2}
                    fill="url(#salesFill)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>
        </Card>

        {/* Low Stock Alerts */}
        <Card className="lg:col-span-4 p-6 flex flex-col">
          <div className="flex items-center justify-between gap-2 mb-4">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-[#D97706]" />
              <h3 className="font-display text-sm font-semibold text-[#171717]">
                Low-Stock Alerts
              </h3>
            </div>
            <span className="text-xs font-mono text-[#737373]">
              {metrics.lowStockParts.length} items
            </span>
          </div>

          <div className="flex-1 divide-y divide-[#F1F5F9]">
            {metrics.lowStockParts.length === 0 ? (
              <p className="py-10 text-xs text-[#737373] text-center">
                All spare parts are above minimum stock levels.
              </p>
            ) : (
              metrics.lowStockParts.slice(0, 6).map((part) => (
                <div key={part.id} className="py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-[#171717] truncate">{part.name}</p>
                    <p className="text-xs text-[#737373] font-mono">
                      {part.sku} · Min {part.minStock} {part.unit}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-sm font-semibold text-[#DC2626] num-cell">
                      {part.availableQty} {part.unit}
                    </p>
                    {hasPermission('purchases') && (
                      <button
                        type="button"
                        onClick={() => navigate('/purchases?new=1')}
                        className="text-xs font-medium text-[#F57C00] hover:underline cursor-pointer"
                      >
                        Restock
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </Card>
      </div>

      {/* Recent Transactions + Outstanding Customer Dues */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <Card className="lg:col-span-8 overflow-hidden">
          <div className="px-6 py-4 border-b border-[#E5E7EB] flex items-center justify-between">
            <h3 className="font-display text-sm font-semibold text-[#171717]">
              Recent Transactions
            </h3>
            {hasPermission('reports') && (
              <button
                type="button"
                onClick={() => navigate('/reports')}
                className="text-xs font-medium text-[#F57C00] hover:underline flex items-center gap-1 cursor-pointer"
              >
                <span>View Reports</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-[12px] font-medium text-[#737373]">
                  <th className="py-2.5 px-6">Date</th>
                  <th className="py-2.5 px-4">Type</th>
                  <th className="py-2.5 px-4">Party / Description</th>
                  <th className="py-2.5 px-6 text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9] text-sm">
                {metrics.recent.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-10 text-center text-xs text-[#737373]">
                      No transactions recorded yet.
                    </td>
                  </tr>
                ) : (
                  metrics.recent.map((tx) => (
                    <tr key={tx.id} className="hover:bg-[#F8FAFC] transition-colors">
                      <td className="py-3 px-6 text-xs num-cell text-[#737373] whitespace-nowrap">
                        {formatDateIN(tx.date)}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span className="text-xs font-medium text-[#171717]">{tx.type}</span>
                        <span className="block text-[11px] font-mono text-[#737373]">
                          {tx.reference}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-xs text-[#525252] max-w-[260px] truncate">
                        {tx.partyOrDesc}
                      </td>
                      <td
                        className={`py-3 px-6 text-right text-sm font-medium num-cell whitespace-nowrap ${
                          tx.direction === 'in' ? 'text-[#16A34A]' : 'text-[#171717]'
                        }`}
                      >
                        {tx.direction === 'in' ? '+' : '-'}
                        {formatINR(tx.amount)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Card>

        {/* Outstanding Customer Dues */}
        <Card className="lg:col-span-4 p-6 flex flex-col">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-display text-sm font-semibold text-[#171717]">
              Outstanding Payments
            </h3>
            <span className="text-xs font-mono text-[#737373]">
              {metrics.outstandingCustomers.length} due
            </span>
          </div>

          <div className="flex-1 divide-y divide-[#F1F5F9]">
            {metrics.outstandingCustomers.length === 0 ? (
              <p className="py-10 text-xs text-[#737373] text-center">
                No pending customer receivables.
              </p>
            ) : (
              metrics.outstandingCustomers.slice(0, 6).map((cust) => (
                <div key={cust.id} className="py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-[#171717] truncate">{cust.name}</p>
                    <p className="text-xs text-[#737373] font-mono">{cust.mobile}</p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-sm font-semibold text-[#D97706] num-cell">
                      {formatINR(cust.currentBalance)}
                    </p>
                    {hasPermission('money') && (
                      <button
                        type="button"
                        onClick={() => navigate(`/money?action=receive&partyId=${cust.id}`)}
                        className="text-xs font-medium text-[#F57C00] hover:underline cursor-pointer"
                      >
                        Collect
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
