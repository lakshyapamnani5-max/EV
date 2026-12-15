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
  Building2,
  Users,
  Calendar,
  Clock,
  CreditCard,
} from 'lucide-react';
import { useErp } from '../../contexts/ErpContext';
import {
  computeProfitAndLoss,
  getCashAndBankBalances,
  getInvestmentSummary,
} from '../../services/accounting/engine';
import { getStockValuation } from '../../services/inventory/engine';
import { resolveSubscriptionPlanPrices } from '../../services/admin/provisioning';
import { Button, Card, SegmentedTabs } from '../../components/ui/primitives';
import { formatDateIN, formatINR, normalizeDateISO, round2, todayISO } from '../../utils/format';

export function DashboardPage() {
  const { state, user, hasPermission } = useErp();
  const navigate = useNavigate();
  const [trendMode, setTrendMode] = useState<'daily' | 'monthly'>('daily');

  const isAdmin = Boolean(user && user.isPlatformAdmin);
  const customerSub = !isAdmin ? user?.subscription : undefined;
  const customerPlanPrices = useMemo(
    () => resolveSubscriptionPlanPrices(customerSub),
    [customerSub]
  );
  const customerPendingPayment = useMemo(() => {
    if (!user || isAdmin || !state?.subscriptionPaymentRequests) return undefined;
    const lowerEmail = user.email.toLowerCase();
    return Object.values(state.subscriptionPaymentRequests)
      .filter(
        (req) =>
          req.status === 'Pending' &&
          (req.uid === user.uid || req.email.toLowerCase() === lowerEmail)
      )
      .sort((a, b) => (b.submittedAt || 0) - (a.submittedAt || 0))[0];
  }, [user, isAdmin, state?.subscriptionPaymentRequests]);

  const adminAccounts = useMemo(() => {
    if (!state) return [];
    return Object.values(state.users).sort((a, b) => b.createdAt - a.createdAt);
  }, [state]);

  const adminAccountStats = useMemo(() => {
    if (!state) return { total: 0, active: 0, trialOrDue: 0, totalDue: 0 };
    let active = 0;
    let trialOrDue = 0;
    let totalDue = 0;
    for (const acc of Object.values(state.users)) {
      if (acc.status === 'active') active++;
      if (acc.subscription) {
        totalDue = round2(totalDue + (acc.subscription.amountDue || 0));
        if (
          acc.subscription.status === 'Trial' ||
          acc.subscription.status === 'Payment Due' ||
          acc.subscription.status === 'Expired'
        ) {
          trialOrDue++;
        }
      }
    }
    return {
      total: Object.keys(state.users).length,
      active,
      trialOrDue,
      totalDue,
    };
  }, [state]);

  const metrics = useMemo(() => {
    if (!state) return null;
    const today = todayISO();
    const finalizedSales = Object.values(state.sales).filter((s) => s.status === 'Finalized');
    const allCreditNotes = Object.values(state.creditNotes || {});

    const todaySalesList = finalizedSales.filter((s) => normalizeDateISO(s.invoiceDate) === today);
    const todayCreditNotes = allCreditNotes.filter((cn) => normalizeDateISO(cn.date) === today);

    const todaysSales = round2(
      todaySalesList.reduce((sum, s) => sum + s.grandTotal, 0) -
        todayCreditNotes.reduce((sum, cn) => sum + cn.totalAmount, 0)
    );
    const todaysPnl = computeProfitAndLoss(state.journalEntries, { from: today, to: today });
    const todaysCommissions = round2(
      todaySalesList.reduce((sum, s) => sum + (s.dealerCommission || 0), 0)
    );
    const todaysGrossProfit = round2(todaysPnl.grossProfit - todaysCommissions);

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

    // Build Sales Trend Series (net of credit notes & returns)
    const dailySeries: Array<{ label: string; sales: number; profit: number }> = [];
    for (let i = 9; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
        d.getDate()
      ).padStart(2, '0')}`;
      const daySales = finalizedSales.filter((s) => normalizeDateISO(s.invoiceDate) === iso);
      const dayCns = allCreditNotes.filter((cn) => normalizeDateISO(cn.date) === iso);
      const dayPnl = computeProfitAndLoss(state.journalEntries, { from: iso, to: iso });
      const dayComms = round2(daySales.reduce((s, x) => s + (x.dealerCommission || 0), 0));
      dailySeries.push({
        label: `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`,
        sales: round2(
          daySales.reduce((s, x) => s + x.grandTotal, 0) -
            dayCns.reduce((s, cn) => s + cn.totalAmount, 0)
        ),
        profit: round2(dayPnl.grossProfit - dayComms),
      });
    }

    const monthlyMap = new Map<string, { sales: number; profit: number }>();
    for (const inv of finalizedSales) {
      const ym = normalizeDateISO(inv.invoiceDate).slice(0, 7);
      if (!ym) continue;
      const cur = monthlyMap.get(ym) || { sales: 0, profit: 0 };
      cur.sales = round2(cur.sales + inv.grandTotal);
      cur.profit = round2(cur.profit + inv.grossProfit);
      monthlyMap.set(ym, cur);
    }
    for (const cn of allCreditNotes) {
      const ym = normalizeDateISO(cn.date).slice(0, 7);
      if (!ym) continue;
      const cur = monthlyMap.get(ym) || { sales: 0, profit: 0 };
      cur.sales = round2(cur.sales - cn.totalAmount);
      cur.profit = round2(cur.profit - cn.taxableAmount);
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
              <Button variant="secondary" onClick={() => navigate('/money?action=add_balance')}>
                <Plus className="h-4 w-4" />
                <span>Add Cash / Bank</span>
              </Button>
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

      {/* Customer-Side Trial Dates, Payment Period & Subscription Packages Card */}
      {customerSub && (
        <Card className="p-5 border-l-4 border-l-[#F57C00]">
          <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-[#E5E7EB]">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-display text-base font-semibold text-[#171717]">
                  {customerSub.dealershipName} — {customerSub.planName}
                </h3>
                <span
                  className={`text-xs font-semibold ${
                    customerSub.status === 'Active'
                      ? 'text-[#16A34A]'
                      : customerSub.status === 'Trial'
                      ? 'text-[#F57C00]'
                      : customerSub.status === 'Payment Due'
                      ? 'text-[#D97706]'
                      : 'text-[#DC2626]'
                  }`}
                >
                  · {customerSub.status}
                </span>
              </div>
              <p className="text-xs text-[#737373] mt-0.5">
                Current Cycle: <strong className="text-[#171717]">{customerSub.billingCycle}</strong>{' '}
                · Allowed Logins: <strong className="text-[#171717]">{user?.maxConcurrentLogins || 2}</strong>
              </p>
            </div>
            <Button
              size="sm"
              onClick={() => navigate('/settings?tab=subscription')}
            >
              <CreditCard className="h-3.5 w-3.5" />
              <span>View Plans &amp; Pay</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-4 text-xs">
            <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB]">
              <p className="text-[11px] font-medium text-[#737373] inline-flex items-center gap-1">
                <Calendar className="h-3 w-3 text-[#F57C00]" />
                <span>Trial Dates</span>
              </p>
              <p className="mt-1 font-semibold text-[#171717] num-cell">
                {formatDateIN(customerSub.trialStartDate)} – {formatDateIN(customerSub.trialEndDate)}
              </p>
            </div>
            <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB]">
              <p className="text-[11px] font-medium text-[#737373] inline-flex items-center gap-1">
                <Calendar className="h-3 w-3 text-[#F57C00]" />
                <span>Payment Period</span>
              </p>
              <p className="mt-1 font-semibold text-[#171717] num-cell">
                {formatDateIN(customerSub.paymentPeriodStart)} –{' '}
                {formatDateIN(customerSub.paymentPeriodEnd)}
              </p>
            </div>
            <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB]">
              <p className="text-[11px] font-medium text-[#737373]">Plan Fee / Paid</p>
              <p className="mt-1 font-semibold text-[#171717] num-cell">
                {formatINR(customerSub.planAmount)}{' '}
                <span className="font-normal text-[#16A34A]">
                  (Paid {formatINR(customerSub.amountPaid)})
                </span>
              </p>
            </div>
            <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB]">
              <p className="text-[11px] font-medium text-[#737373]">Amount Due</p>
              <p
                className={`mt-1 text-sm font-semibold num-cell ${
                  customerSub.amountDue > 0 ? 'text-[#D97706]' : 'text-[#16A34A]'
                }`}
              >
                {customerSub.amountDue > 0 ? formatINR(customerSub.amountDue) : 'Paid Full'}
              </p>
            </div>
          </div>

          {customerPendingPayment && (
            <div className="mt-3 px-3.5 py-2.5 rounded-lg bg-[#FFFBEB] border border-[#FDE68A] flex flex-wrap items-center justify-between gap-2 text-xs text-[#92400E]">
              <div className="flex items-center gap-2">
                <Clock className="h-3.5 w-3.5 text-[#D97706] shrink-0" />
                <span>
                  UPI payment of <strong>{formatINR(customerPendingPayment.amount)}</strong> for{' '}
                  <strong>{customerPendingPayment.billingCycle}</strong> (UTR:{' '}
                  <span className="font-mono">{customerPendingPayment.utrReference}</span>) is
                  waiting for Admin approval — your plan starts once approved.
                </span>
              </div>
              <button
                type="button"
                onClick={() => navigate('/settings?tab=subscription')}
                className="font-semibold text-[#B45309] hover:underline whitespace-nowrap cursor-pointer"
              >
                View Status →
              </button>
            </div>
          )}

          {customerPlanPrices.yearly > 0 && (
            <div className="mt-3 pt-3 border-t border-[#F1F5F9] flex flex-wrap items-center justify-between gap-2 text-xs num-cell">
              <span className="text-[#737373]">Available Subscription Packages:</span>
              <div className="flex flex-wrap items-center gap-4 text-[#171717]">
                <span>
                  Monthly: <strong>{formatINR(customerPlanPrices.monthly)}</strong>
                </span>
                <span>
                  Quarterly: <strong>{formatINR(customerPlanPrices.quarterly)}</strong>
                </span>
                <span>
                  Yearly: <strong className="text-[#C2410C]">{formatINR(customerPlanPrices.yearly)}</strong>
                </span>
              </div>
            </div>
          )}
        </Card>
      )}

      {/* Platform Admin & Dealership Accounts Section */}
      {isAdmin && (
        <Card className="p-6 border-l-4 border-l-[#F57C00] bg-gradient-to-r from-white via-white to-orange-50/20">
          <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-lg bg-orange-100 text-[#F57C00]">
                <Building2 className="h-5 w-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="font-display text-base font-semibold text-[#171717]">
                    Provisioned Dealership Accounts
                  </h3>
                  <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                    Live Accounts
                  </span>
                </div>
                <p className="text-xs text-[#737373] mt-0.5">
                  Manage multi-dealership client instances, subscriptions, and concurrent login limits.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => navigate('/admin')}
                className="gap-1.5"
              >
                <Users className="h-4 w-4 text-[#F57C00]" />
                <span>Open Admin Console</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>

          {/* Quick Account Metrics */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
            <div className="p-3.5 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB]">
              <p className="text-[11px] font-medium text-[#737373] uppercase tracking-wider">Total Dealerships</p>
              <p className="mt-1 text-2xl font-bold text-[#171717]">{adminAccountStats.total}</p>
              <p className="text-[11px] text-[#737373] mt-0.5">Configured accounts</p>
            </div>
            <div className="p-3.5 rounded-lg bg-emerald-50/50 border border-emerald-100">
              <p className="text-[11px] font-medium text-emerald-800 uppercase tracking-wider">Active Instances</p>
              <p className="mt-1 text-2xl font-bold text-emerald-700">{adminAccountStats.active}</p>
              <p className="text-[11px] text-emerald-600 mt-0.5">Ready to login</p>
            </div>
            <div className="p-3.5 rounded-lg bg-amber-50/50 border border-amber-100">
              <p className="text-[11px] font-medium text-amber-800 uppercase tracking-wider">Trial / Due</p>
              <p className="mt-1 text-2xl font-bold text-amber-700">{adminAccountStats.trialOrDue}</p>
              <p className="text-[11px] text-amber-600 mt-0.5">Attention needed</p>
            </div>
            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200">
              <p className="text-[11px] font-medium text-slate-700 uppercase tracking-wider">Total Dues</p>
              <p className="mt-1 text-2xl font-bold text-slate-900">{formatINR(adminAccountStats.totalDue)}</p>
              <p className="text-[11px] text-slate-500 mt-0.5">Pending collection</p>
            </div>
          </div>

          {/* Accounts Mini-Table */}
          <div className="border border-[#E5E7EB] rounded-lg overflow-hidden bg-white">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-[#F8FAFC] border-b border-[#E5E7EB] text-[#737373] font-medium">
                    <th className="py-2.5 px-4">Dealership / Owner</th>
                    <th className="py-2.5 px-3">Email &amp; Contact</th>
                    <th className="py-2.5 px-3">Subscription Plan</th>
                    <th className="py-2.5 px-3 text-center">Logins</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-3 text-right">Due / Paid</th>
                    <th className="py-2.5 px-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1F5F9]">
                  {adminAccounts.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-6 text-center text-xs text-[#737373]">
                        No dealership accounts provisioned yet. Click "Open Admin Console" to add accounts.
                      </td>
                    </tr>
                  ) : (
                    adminAccounts.slice(0, 5).map((acc) => {
                      const sub = acc.subscription;
                      const status = sub?.status || (acc.status === 'active' ? 'Active' : 'Suspended');
                      return (
                        <tr key={acc.uid} className="hover:bg-[#F8FAFC] transition-colors">
                          <td className="py-2.5 px-4 font-medium text-[#171717]">
                            <div className="font-semibold text-sm text-[#171717]">
                              {sub?.dealershipName || acc.name}
                            </div>
                            <div className="text-[11px] text-[#737373]">{acc.name}</div>
                          </td>
                          <td className="py-2.5 px-3 text-[#525252]">
                            <div>{acc.email}</div>
                            {acc.mobile && <div className="text-[11px] text-[#737373]">{acc.mobile}</div>}
                          </td>
                          <td className="py-2.5 px-3 text-[#525252]">
                            <span className="font-medium">{sub?.planName || 'Standard ERP'}</span>
                            <span className="block text-[11px] text-[#737373]">{sub?.billingCycle || 'Monthly'}</span>
                          </td>
                          <td className="py-2.5 px-3 text-center">
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-gray-100 text-gray-700 font-mono text-[11px]">
                              {acc.maxConcurrentLogins || 2} max
                            </span>
                          </td>
                          <td className="py-2.5 px-3">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium ${
                                status === 'Active'
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : status === 'Trial'
                                  ? 'bg-blue-50 text-blue-700 border border-blue-200'
                                  : status === 'Payment Due'
                                  ? 'bg-amber-50 text-amber-700 border border-amber-200'
                                  : 'bg-rose-50 text-rose-700 border border-rose-200'
                              }`}
                            >
                              {status}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            <div className="font-semibold text-[#171717]">
                              {formatINR(sub?.amountPaid || 0)}
                            </div>
                            {(sub?.amountDue || 0) > 0 && (
                              <div className="text-[11px] font-medium text-rose-600">
                                Due: {formatINR(sub?.amountDue || 0)}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-4 text-right">
                            <button
                              type="button"
                              onClick={() => navigate('/admin')}
                              className="text-xs font-semibold text-[#F57C00] hover:underline cursor-pointer"
                            >
                              Manage →
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
            {adminAccounts.length > 5 && (
              <div className="py-2 px-4 bg-[#F8FAFC] border-t border-[#E5E7EB] text-right">
                <button
                  type="button"
                  onClick={() => navigate('/admin')}
                  className="text-xs font-semibold text-[#F57C00] hover:underline cursor-pointer"
                >
                  View all {adminAccounts.length} dealership accounts in Admin Console →
                </button>
              </div>
            )}
          </div>
        </Card>
      )}

      {/* 9 KPI Cards in balanced 3x3 desktop grid */}
      <section aria-label="Key business metrics" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {kpis.map((kpi) => (
          <Card key={kpi.label} className="p-5 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between">
                <p className="text-xs font-medium text-[#737373]">{kpi.label}</p>
                {kpi.label === 'Cash in Hand' && hasPermission('money') && (
                  <button
                    type="button"
                    onClick={() => navigate('/money?action=add_balance&mode=Cash')}
                    className="text-[11px] font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 px-1.5 py-0.5 rounded cursor-pointer"
                  >
                    + Add Cash
                  </button>
                )}
                {kpi.label === 'Bank Balance' && hasPermission('money') && (
                  <button
                    type="button"
                    onClick={() => navigate('/money?action=add_balance&mode=Bank')}
                    className="text-[11px] font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 px-1.5 py-0.5 rounded cursor-pointer"
                  >
                    + Add Bank
                  </button>
                )}
              </div>
              <p
                className={`mt-2 text-2xl font-semibold tracking-tight num-cell ${
                  kpi.tone || 'text-[#171717]'
                }`}
              >
                {kpi.value}
              </p>
            </div>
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
