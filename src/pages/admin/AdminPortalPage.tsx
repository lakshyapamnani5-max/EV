import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  Calendar,
  CreditCard,
  IndianRupee,
  LogOut,
  MonitorSmartphone,
  Pencil,
  Plus,
  Search,
  ShieldCheck,
  UserCheck,
  Zap,
} from 'lucide-react';
import { useErp } from '../../contexts/ErpContext';
import { erpClient } from '../../services/database/client';
import { ROLE_LABELS } from '../../constants';
import {
  Button,
  Card,
  DialogModal,
  Input,
  Label,
  SegmentedTabs,
  Select,
} from '../../components/ui/primitives';
import { PWAInstallButton } from '../../components/ui/PWAControls';
import { formatDateIN, formatINR, round2, todayISO } from '../../utils/format';
import type {
  BusinessDatabaseState,
  SubscriptionCycle,
  SubscriptionStatus,
  UserAccount,
  UserRole,
} from '../../types';

function addDaysISO(baseIso: string, days: number): string {
  const parts = baseIso.split('-').map(Number);
  const d = new Date(parts[0], (parts[1] || 1) - 1, parts[2] || 1);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

function getDefaultProvisionForm() {
  const today = todayISO();
  const trialEnd = addDaysISO(today, 14);
  const payStart = addDaysISO(trialEnd, 1);
  const payEnd = addDaysISO(payStart, 30);
  return {
    dealershipName: '',
    name: '',
    email: '',
    mobile: '',
    password: '',
    role: 'owner' as UserRole,
    maxConcurrentLogins: '2',
    planName: 'Standard EV Dealership ERP',
    billingCycle: 'Monthly' as SubscriptionCycle,
    trialStartDate: today,
    trialEndDate: trialEnd,
    paymentPeriodStart: payStart,
    paymentPeriodEnd: payEnd,
    planAmount: '2500',
    amountPaid: '0',
    amountDue: '2500',
    subscriptionStatus: 'Trial' as SubscriptionStatus,
    notes: '',
  };
}

export function AdminPortalPage() {
  const { user, state, login, demoLogin, logout, setStateDirectly, notify, loading } = useErp();
  const navigate = useNavigate();

  // Admin Login Form state when not yet signed in as Admin
  const [adminEmail, setAdminEmail] = useState('owner@voltedge-ev.in');
  const [adminPassword, setAdminPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);

  // Filters
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | SubscriptionStatus>('ALL');
  const [submitting, setSubmitting] = useState(false);

  // Provision Modal
  const [provisionOpen, setProvisionOpen] = useState(false);
  const [provForm, setProvForm] = useState(getDefaultProvisionForm);

  // Edit Modal
  const [editTarget, setEditTarget] = useState<UserAccount | null>(null);
  const [editForm, setEditForm] = useState({
    dealershipName: '',
    name: '',
    mobile: '',
    maxConcurrentLogins: '2',
    status: 'active' as 'active' | 'inactive',
    planName: '',
    billingCycle: 'Monthly' as SubscriptionCycle,
    trialStartDate: todayISO(),
    trialEndDate: todayISO(),
    paymentPeriodStart: todayISO(),
    paymentPeriodEnd: todayISO(),
    planAmount: '0',
    amountPaid: '0',
    amountDue: '0',
    subscriptionStatus: 'Active' as SubscriptionStatus,
    notes: '',
  });

  // Record Payment Modal
  const [paymentTarget, setPaymentTarget] = useState<UserAccount | null>(null);
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentDate, setPaymentDate] = useState(todayISO());

  const isAdmin = Boolean(user && (user.role === 'owner' || user.isPlatformAdmin));

  const accounts = useMemo(() => {
    if (!state) return [];
    return Object.values(state.users).sort((a, b) => b.createdAt - a.createdAt);
  }, [state]);

  const filteredAccounts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return accounts.filter((acc) => {
      const subStatus = acc.subscription?.status || (acc.status === 'active' ? 'Active' : 'Suspended');
      if (statusFilter !== 'ALL' && subStatus !== statusFilter) return false;
      if (!q) return true;
      return (
        acc.name.toLowerCase().includes(q) ||
        acc.email.toLowerCase().includes(q) ||
        (acc.subscription?.dealershipName || '').toLowerCase().includes(q) ||
        (acc.mobile || '').toLowerCase().includes(q)
      );
    });
  }, [accounts, search, statusFilter]);

  const adminStats = useMemo(() => {
    if (!state) {
      return {
        totalAccounts: 0,
        activeAccounts: 0,
        activeSessions: 0,
        totalSlots: 0,
        totalDue: 0,
        totalCollected: 0,
        trialOrDueCount: 0,
      };
    }
    let activeAccounts = 0;
    let activeSessions = 0;
    let totalSlots = 0;
    let totalDue = 0;
    let totalCollected = 0;
    let trialOrDueCount = 0;

    for (const acc of Object.values(state.users)) {
      if (acc.status === 'active') activeAccounts++;
      totalSlots += acc.maxConcurrentLogins || 2;
      activeSessions += Object.keys(state.activeSessions?.[acc.uid] || {}).length;
      if (acc.subscription) {
        totalDue = round2(totalDue + (acc.subscription.amountDue || 0));
        totalCollected = round2(totalCollected + (acc.subscription.amountPaid || 0));
        if (
          acc.subscription.status === 'Trial' ||
          acc.subscription.status === 'Payment Due' ||
          acc.subscription.status === 'Expired'
        ) {
          trialOrDueCount++;
        }
      }
    }

    return {
      totalAccounts: Object.keys(state.users).length,
      activeAccounts,
      activeSessions,
      totalSlots,
      totalDue,
      totalCollected,
      trialOrDueCount,
    };
  }, [state]);

  const handleAdminSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    try {
      await login(adminEmail, adminPassword);
    } catch (err) {
      setAuthError((err as Error).message);
    }
  };

  const handleSandboxAdmin = async () => {
    setAuthError(null);
    try {
      await demoLogin('owner');
    } catch (err) {
      setAuthError((err as Error).message);
    }
  };

  const handlePlanOrPaidChange = (field: 'planAmount' | 'amountPaid', value: string) => {
    setProvForm((prev) => {
      const nextPlan = field === 'planAmount' ? Number(value || 0) : Number(prev.planAmount || 0);
      const nextPaid = field === 'amountPaid' ? Number(value || 0) : Number(prev.amountPaid || 0);
      const autoDue = Math.max(0, round2(nextPlan - nextPaid));
      return {
        ...prev,
        [field]: value,
        amountDue: String(autoDue),
      };
    });
  };

  const handleProvisionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = (await erpClient.provisionAccount({
        dealershipName: provForm.dealershipName,
        name: provForm.name,
        email: provForm.email,
        mobile: provForm.mobile,
        password: provForm.password,
        role: provForm.role,
        maxConcurrentLogins: Number(provForm.maxConcurrentLogins || 1),
        planName: provForm.planName,
        billingCycle: provForm.billingCycle,
        trialStartDate: provForm.trialStartDate,
        trialEndDate: provForm.trialEndDate,
        paymentPeriodStart: provForm.paymentPeriodStart,
        paymentPeriodEnd: provForm.paymentPeriodEnd,
        planAmount: Number(provForm.planAmount || 0),
        amountPaid: Number(provForm.amountPaid || 0),
        amountDue: Number(provForm.amountDue || 0),
        subscriptionStatus: provForm.subscriptionStatus,
        notes: provForm.notes,
      })) as { state?: BusinessDatabaseState };

      if (res.state) setStateDirectly(res.state);
      notify(
        'success',
        `Provisioned ${provForm.dealershipName} (${provForm.email}) with max ${provForm.maxConcurrentLogins} concurrent login(s).`
      );
      setProvisionOpen(false);
      setProvForm(getDefaultProvisionForm());
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const openEditModal = (acc: UserAccount) => {
    const today = todayISO();
    setEditTarget(acc);
    setEditForm({
      dealershipName: acc.subscription?.dealershipName || state?.profile.businessName || acc.name,
      name: acc.name,
      mobile: acc.mobile || '',
      maxConcurrentLogins: String(acc.maxConcurrentLogins || 2),
      status: acc.status,
      planName: acc.subscription?.planName || 'Standard EV Dealership ERP',
      billingCycle: acc.subscription?.billingCycle || 'Monthly',
      trialStartDate: acc.subscription?.trialStartDate || today,
      trialEndDate: acc.subscription?.trialEndDate || addDaysISO(today, 14),
      paymentPeriodStart: acc.subscription?.paymentPeriodStart || today,
      paymentPeriodEnd: acc.subscription?.paymentPeriodEnd || addDaysISO(today, 30),
      planAmount: String(acc.subscription?.planAmount ?? 0),
      amountPaid: String(acc.subscription?.amountPaid ?? 0),
      amountDue: String(acc.subscription?.amountDue ?? 0),
      subscriptionStatus: acc.subscription?.status || 'Active',
      notes: acc.subscription?.notes || '',
    });
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setSubmitting(true);
    try {
      const res = (await erpClient.updateAccount(editTarget.uid, {
        name: editForm.name,
        mobile: editForm.mobile,
        maxConcurrentLogins: Number(editForm.maxConcurrentLogins || 1),
        status: editForm.status,
        subscription: {
          dealershipName: editForm.dealershipName,
          planName: editForm.planName,
          billingCycle: editForm.billingCycle,
          trialStartDate: editForm.trialStartDate,
          trialEndDate: editForm.trialEndDate,
          paymentPeriodStart: editForm.paymentPeriodStart,
          paymentPeriodEnd: editForm.paymentPeriodEnd,
          planAmount: Number(editForm.planAmount || 0),
          amountPaid: Number(editForm.amountPaid || 0),
          amountDue: Number(editForm.amountDue || 0),
          status: editForm.subscriptionStatus,
          notes: editForm.notes,
        },
      })) as { state?: BusinessDatabaseState };

      if (res.state) setStateDirectly(res.state);
      notify('success', `Updated account settings for ${editTarget.email}.`);
      setEditTarget(null);
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickMaxLogins = async (acc: UserAccount, delta: number) => {
    const nextVal = Math.max(1, Math.min(25, (acc.maxConcurrentLogins || 2) + delta));
    if (nextVal === acc.maxConcurrentLogins) return;
    try {
      const res = (await erpClient.updateAccount(acc.uid, {
        maxConcurrentLogins: nextVal,
      })) as { state?: BusinessDatabaseState };
      if (res.state) setStateDirectly(res.state);
      notify('info', `Login limit for ${acc.email} set to ${nextVal} device(s).`);
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const handleRevokeSessions = async (acc: UserAccount) => {
    try {
      const res = (await erpClient.revokeAccountSessions(acc.uid)) as {
        state?: BusinessDatabaseState;
      };
      if (res.state) setStateDirectly(res.state);
      notify('info', `Active sessions cleared for ${acc.email}.`);
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paymentTarget) return;
    setSubmitting(true);
    try {
      const amt = Number(paymentAmount || 0);
      const res = (await erpClient.recordAccountPayment(paymentTarget.uid, amt, paymentDate)) as {
        state?: BusinessDatabaseState;
      };
      if (res.state) setStateDirectly(res.state);
      notify('success', `Recorded ${formatINR(amt)} payment for ${paymentTarget.email}.`);
      setPaymentTarget(null);
      setPaymentAmount('');
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  // Gate: require Admin/Owner sign-in
  if (!user || !isAdmin) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-4">
        <div className="w-full max-w-md space-y-4">
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => navigate(user ? '/dashboard' : '/login')}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#525252] hover:text-[#171717] cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>{user ? 'Back to Dealership ERP' : 'Back to Staff Login'}</span>
            </button>
            <PWAInstallButton compact />
          </div>

          <Card className="p-6 lg:p-8">
            <div className="flex items-center gap-3 mb-5">
              <div className="h-10 w-10 rounded-xl bg-[#171717] text-white flex items-center justify-center shrink-0">
                <ShieldCheck className="h-5 w-5 text-[#F57C00]" />
              </div>
              <div>
                <h1 className="font-display text-lg font-bold text-[#171717]">
                  Super Admin Provisioning
                </h1>
                <p className="text-xs text-[#737373]">
                  Provision accounts, trial &amp; payment dates, dues, and max logins per ID.
                </p>
              </div>
            </div>

            {user && !isAdmin && (
              <div className="mb-4 px-3.5 py-2.5 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#991B1B]">
                Signed in as {user.name} ({ROLE_LABELS[user.role]}). Administrator or Owner access
                is required to manage provisioned accounts.
              </div>
            )}

            {authError && (
              <div
                role="alert"
                className="mb-4 px-3.5 py-2.5 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#991B1B]"
              >
                {authError}
              </div>
            )}

            <form onSubmit={handleAdminSignIn} className="space-y-4">
              <div>
                <Label htmlFor="admin-email">Admin Email</Label>
                <Input
                  id="admin-email"
                  type="email"
                  required
                  value={adminEmail}
                  onChange={(e) => setAdminEmail(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="admin-password">Admin Password</Label>
                <Input
                  id="admin-password"
                  type="password"
                  required
                  placeholder="Enter administrator password"
                  value={adminPassword}
                  onChange={(e) => setAdminPassword(e.target.value)}
                />
              </div>
              <Button type="submit" className="w-full h-10" disabled={loading}>
                {loading ? 'Verifying...' : 'Sign In to Admin Console'}
              </Button>
            </form>

            <div className="mt-5 pt-5 border-t border-[#E5E7EB]">
              <Button
                type="button"
                variant="secondary"
                className="w-full"
                disabled={loading}
                onClick={handleSandboxAdmin}
              >
                Open Preview Admin Console
              </Button>
            </div>
          </Card>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#171717]">
      {/* Admin Top Header */}
      <header className="h-16 bg-white border-b border-[#E5E7EB] px-4 lg:px-8 flex items-center justify-between gap-4 sticky top-0 z-30">
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-9 w-9 rounded-lg bg-[#171717] text-white flex items-center justify-center shrink-0">
            <Zap className="h-5 w-5 text-[#F57C00]" />
          </div>
          <div className="min-w-0">
            <h1 className="font-display text-base font-bold text-[#171717] truncate">
              Admin Account Provisioning Console
            </h1>
            <p className="text-[11px] text-[#737373] truncate">
              Firebase Auth &amp; Realtime Database · Multi-Login &amp; Billing Control
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <PWAInstallButton compact />
          <Button variant="secondary" size="sm" onClick={() => navigate('/dashboard')}>
            <ArrowLeft className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">ERP Dashboard</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => logout().then(() => navigate('/login'))}
            aria-label="Sign out of Admin Console"
          >
            <LogOut className="h-4 w-4 text-[#DC2626]" />
          </Button>
        </div>
      </header>

      <main className="max-w-[1440px] mx-auto p-4 lg:p-8 space-y-6">
        {/* Top Action Row */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-semibold text-[#171717]">
              Provisioned Accounts &amp; Subscription Ledger
            </h2>
            <p className="text-xs text-[#737373] mt-0.5">
              Create dealership login IDs, configure trial &amp; billing dates, track amount due,
              and limit concurrent logins per ID.
            </p>
          </div>

          <Button
            onClick={() => {
              setProvForm(getDefaultProvisionForm());
              setProvisionOpen(true);
            }}
          >
            <Plus className="h-4 w-4" />
            <span>Provision Account</span>
          </Button>
        </div>

        {/* 4 Summary KPI Cards */}
        <section aria-label="Admin summary metrics" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <Card className="p-5">
            <p className="text-xs font-medium text-[#737373]">Provisioned Accounts</p>
            <p className="mt-2 text-2xl font-semibold tracking-tight num-cell text-[#171717]">
              {adminStats.activeAccounts} / {adminStats.totalAccounts}
            </p>
            <p className="mt-1.5 text-xs text-[#737373]">Active login IDs enabled</p>
          </Card>

          <Card className="p-5">
            <p className="text-xs font-medium text-[#737373]">Concurrent Logins Active</p>
            <p className="mt-2 text-2xl font-semibold tracking-tight num-cell text-[#171717]">
              {adminStats.activeSessions} / {adminStats.totalSlots}
            </p>
            <p className="mt-1.5 text-xs text-[#737373]">Live sessions vs allowed slots</p>
          </Card>

          <Card className="p-5">
            <p className="text-xs font-medium text-[#737373]">Total Amount Due</p>
            <p
              className={`mt-2 text-2xl font-semibold tracking-tight num-cell ${
                adminStats.totalDue > 0 ? 'text-[#D97706]' : 'text-[#16A34A]'
              }`}
            >
              {formatINR(adminStats.totalDue)}
            </p>
            <p className="mt-1.5 text-xs text-[#737373]">
              Collected: {formatINR(adminStats.totalCollected)}
            </p>
          </Card>

          <Card className="p-5">
            <p className="text-xs font-medium text-[#737373]">Trials &amp; Pending Renewals</p>
            <p className="mt-2 text-2xl font-semibold tracking-tight num-cell text-[#171717]">
              {adminStats.trialOrDueCount}
            </p>
            <p className="mt-1.5 text-xs text-[#737373]">Accounts in trial or payment due</p>
          </Card>
        </section>

        {/* Search & Filter Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SegmentedTabs
            value={statusFilter}
            onChange={setStatusFilter}
            tabs={[
              { id: 'ALL', label: 'All Accounts', count: accounts.length },
              { id: 'Trial', label: 'Trial' },
              { id: 'Active', label: 'Active' },
              { id: 'Payment Due', label: 'Payment Due' },
              { id: 'Suspended', label: 'Suspended' },
            ]}
          />

          <div className="relative w-full sm:w-72">
            <Search className="h-4 w-4 text-[#737373] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <Input
              aria-label="Search accounts"
              placeholder="Search dealership, name, email..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9"
            />
          </div>
        </div>

        {/* Accounts Table */}
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#E5E7EB] bg-[#F8FAFC] text-[#737373]">
                  <th className="py-3 px-5">Dealership &amp; Login ID</th>
                  <th className="py-3 px-4">Max Logins / Live</th>
                  <th className="py-3 px-4">Trial Period</th>
                  <th className="py-3 px-4">Payment Period</th>
                  <th className="py-3 px-4 text-right">Plan / Amount Due</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9]">
                {filteredAccounts.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-xs text-[#737373]">
                      No provisioned accounts match your filter.
                    </td>
                  </tr>
                ) : (
                  filteredAccounts.map((acc) => {
                    const sub = acc.subscription;
                    const activeCount = Object.keys(state?.activeSessions?.[acc.uid] || {}).length;
                    const maxAllowed = acc.maxConcurrentLogins || 2;
                    const subStatus = sub?.status || (acc.status === 'active' ? 'Active' : 'Suspended');

                    const statusColor =
                      subStatus === 'Active'
                        ? 'text-[#16A34A]'
                        : subStatus === 'Trial'
                        ? 'text-[#F57C00]'
                        : subStatus === 'Payment Due'
                        ? 'text-[#D97706]'
                        : 'text-[#DC2626]';

                    return (
                      <tr key={acc.uid} className="hover:bg-[#F8FAFC] transition-colors">
                        <td className="py-3.5 px-5">
                          <p className="text-sm font-semibold text-[#171717]">
                            {sub?.dealershipName || acc.name}
                          </p>
                          <p className="text-xs text-[#525252]">
                            {acc.name} · {ROLE_LABELS[acc.role]}
                          </p>
                          <p className="text-[11px] font-mono text-[#737373] mt-0.5">{acc.email}</p>
                        </td>

                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <MonitorSmartphone className="h-3.5 w-3.5 text-[#737373]" />
                            <span className="font-mono font-semibold text-[#171717] num-cell">
                              {activeCount} / {maxAllowed}
                            </span>
                            <div className="inline-flex items-center border border-[#E5E7EB] rounded-md bg-white overflow-hidden">
                              <button
                                type="button"
                                aria-label={`Decrease login limit for ${acc.email}`}
                                onClick={() => handleQuickMaxLogins(acc, -1)}
                                className="px-1.5 py-0.5 text-xs text-[#525252] hover:bg-[#F1F5F9] cursor-pointer"
                              >
                                −
                              </button>
                              <button
                                type="button"
                                aria-label={`Increase login limit for ${acc.email}`}
                                onClick={() => handleQuickMaxLogins(acc, 1)}
                                className="px-1.5 py-0.5 text-xs text-[#525252] hover:bg-[#F1F5F9] border-l border-[#E5E7EB] cursor-pointer"
                              >
                                +
                              </button>
                            </div>
                          </div>
                          {activeCount > 0 && (
                            <button
                              type="button"
                              onClick={() => handleRevokeSessions(acc)}
                              className="mt-1 text-[11px] font-medium text-[#DC2626] hover:underline cursor-pointer"
                            >
                              Revoke active logins
                            </button>
                          )}
                        </td>

                        <td className="py-3.5 px-4 whitespace-nowrap num-cell text-[#525252]">
                          {sub ? (
                            <>
                              <p>{formatDateIN(sub.trialStartDate)}</p>
                              <p className="text-[11px] text-[#737373]">
                                to {formatDateIN(sub.trialEndDate)}
                              </p>
                            </>
                          ) : (
                            <span className="text-[#737373]">—</span>
                          )}
                        </td>

                        <td className="py-3.5 px-4 whitespace-nowrap num-cell text-[#525252]">
                          {sub ? (
                            <>
                              <p>Starts {formatDateIN(sub.paymentPeriodStart)}</p>
                              <p className="text-[11px] text-[#737373]">
                                Due {formatDateIN(sub.paymentPeriodEnd)} · {sub.billingCycle}
                              </p>
                            </>
                          ) : (
                            <span className="text-[#737373]">—</span>
                          )}
                        </td>

                        <td className="py-3.5 px-4 text-right whitespace-nowrap num-cell">
                          {sub ? (
                            <>
                              <p className="text-xs text-[#525252]">
                                Plan {formatINR(sub.planAmount)}
                              </p>
                              <p
                                className={`text-sm font-semibold ${
                                  sub.amountDue > 0 ? 'text-[#D97706]' : 'text-[#16A34A]'
                                }`}
                              >
                                {sub.amountDue > 0 ? `Due ${formatINR(sub.amountDue)}` : 'Paid Full'}
                              </p>
                            </>
                          ) : (
                            <span className="text-[#737373]">—</span>
                          )}
                        </td>

                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <span className={`font-semibold ${statusColor}`}>{subStatus}</span>
                          <p className="text-[11px] text-[#737373]">
                            {acc.status === 'active' ? 'Login Enabled' : 'Login Disabled'}
                          </p>
                        </td>

                        <td className="py-3.5 px-5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-2">
                            {sub && sub.amountDue > 0 && (
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => {
                                  setPaymentTarget(acc);
                                  setPaymentAmount(String(sub.amountDue));
                                  setPaymentDate(todayISO());
                                }}
                              >
                                <IndianRupee className="h-3.5 w-3.5 text-[#16A34A]" />
                                <span>Collect</span>
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={`Edit account ${acc.email}`}
                              onClick={() => openEditModal(acc)}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              <span>Edit</span>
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
      </main>

      {/* Provision New Account Modal */}
      <DialogModal
        open={provisionOpen}
        onClose={() => setProvisionOpen(false)}
        title="Provision Dealership Account"
        maxWidthClass="max-w-2xl"
      >
        <form onSubmit={handleProvisionSubmit} className="space-y-5">
          {/* Account Identity & Login Limit */}
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#171717]">
              <UserCheck className="h-4 w-4 text-[#F57C00]" />
              <span>Account Credentials &amp; Login Limit</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <Label htmlFor="prov-dealer">Dealership / Account Name</Label>
                <Input
                  id="prov-dealer"
                  required
                  placeholder="e.g., Apex EV Motors Nashik"
                  value={provForm.dealershipName}
                  onChange={(e) => setProvForm({ ...provForm, dealershipName: e.target.value })}
                />
              </div>
              <div>
                <Label htmlFor="prov-holder">Account Holder Name</Label>
                <Input
                  id="prov-holder"
                  required
                  placeholder="e.g., Rohan Joshi"
                  value={provForm.name}
                  onChange={(e) => setProvForm({ ...provForm, name: e.target.value })}
                />
              </div>
              <div>
                <Label htmlFor="prov-email">Login Email ID</Label>
                <Input
                  id="prov-email"
                  type="email"
                  required
                  placeholder="owner@apexev.in"
                  value={provForm.email}
                  onChange={(e) => setProvForm({ ...provForm, email: e.target.value })}
                />
              </div>
              <div>
                <Label htmlFor="prov-pass">Initial Password (min 6 chars)</Label>
                <Input
                  id="prov-pass"
                  type="password"
                  required
                  minLength={6}
                  placeholder="Set strong password"
                  value={provForm.password}
                  onChange={(e) => setProvForm({ ...provForm, password: e.target.value })}
                />
              </div>
              <div>
                <Label htmlFor="prov-mobile">Mobile Number</Label>
                <Input
                  id="prov-mobile"
                  placeholder="98XXXXXXXX"
                  value={provForm.mobile}
                  onChange={(e) => setProvForm({ ...provForm, mobile: e.target.value })}
                />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <Label htmlFor="prov-role">Role</Label>
                  <Select
                    id="prov-role"
                    value={provForm.role}
                    onChange={(e) => setProvForm({ ...provForm, role: e.target.value as UserRole })}
                  >
                    <option value="owner">Owner</option>
                    <option value="manager">Manager</option>
                    <option value="accountant">Accountant</option>
                    <option value="sales_executive">Sales Exec</option>
                    <option value="inventory_manager">Inventory Mgr</option>
                    <option value="cashier">Cashier</option>
                  </Select>
                </div>
                <div>
                  <Label htmlFor="prov-maxlogins">Max Logins / ID</Label>
                  <Input
                    id="prov-maxlogins"
                    type="number"
                    min={1}
                    max={25}
                    required
                    value={provForm.maxConcurrentLogins}
                    onChange={(e) =>
                      setProvForm({ ...provForm, maxConcurrentLogins: e.target.value })
                    }
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Trial & Payment Period Dates */}
          <div className="pt-4 border-t border-[#E5E7EB] space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#171717]">
              <Calendar className="h-4 w-4 text-[#F57C00]" />
              <span>Trial &amp; Payment Period Schedule</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <Label htmlFor="prov-trial-start">Trial Start Date</Label>
                <Input
                  id="prov-trial-start"
                  type="date"
                  required
                  value={provForm.trialStartDate}
                  onChange={(e) => setProvForm({ ...provForm, trialStartDate: e.target.value })}
                />
              </div>
              <div>
                <Label htmlFor="prov-trial-end">Trial End Date</Label>
                <Input
                  id="prov-trial-end"
                  type="date"
                  required
                  value={provForm.trialEndDate}
                  onChange={(e) => setProvForm({ ...provForm, trialEndDate: e.target.value })}
                />
              </div>
              <div>
                <Label htmlFor="prov-pay-start">Payment Period Starts From</Label>
                <Input
                  id="prov-pay-start"
                  type="date"
                  required
                  value={provForm.paymentPeriodStart}
                  onChange={(e) => setProvForm({ ...provForm, paymentPeriodStart: e.target.value })}
                />
              </div>
              <div>
                <Label htmlFor="prov-pay-end">Payment Period Ends / Next Due</Label>
                <Input
                  id="prov-pay-end"
                  type="date"
                  required
                  value={provForm.paymentPeriodEnd}
                  onChange={(e) => setProvForm({ ...provForm, paymentPeriodEnd: e.target.value })}
                />
              </div>
            </div>
          </div>

          {/* Billing Fee & Amount Due */}
          <div className="pt-4 border-t border-[#E5E7EB] space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#171717]">
              <CreditCard className="h-4 w-4 text-[#F57C00]" />
              <span>Subscription Fee &amp; Amount Due</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
              <div>
                <Label htmlFor="prov-cycle">Billing Cycle</Label>
                <Select
                  id="prov-cycle"
                  value={provForm.billingCycle}
                  onChange={(e) =>
                    setProvForm({ ...provForm, billingCycle: e.target.value as SubscriptionCycle })
                  }
                >
                  <option value="Monthly">Monthly</option>
                  <option value="Quarterly">Quarterly</option>
                  <option value="Yearly">Yearly</option>
                </Select>
              </div>
              <div>
                <Label htmlFor="prov-plan">Plan Name</Label>
                <Input
                  id="prov-plan"
                  value={provForm.planName}
                  onChange={(e) => setProvForm({ ...provForm, planName: e.target.value })}
                />
              </div>
              <div>
                <Label htmlFor="prov-status">Initial Status</Label>
                <Select
                  id="prov-status"
                  value={provForm.subscriptionStatus}
                  onChange={(e) =>
                    setProvForm({
                      ...provForm,
                      subscriptionStatus: e.target.value as SubscriptionStatus,
                    })
                  }
                >
                  <option value="Trial">Trial</option>
                  <option value="Active">Active</option>
                  <option value="Payment Due">Payment Due</option>
                  <option value="Suspended">Suspended</option>
                </Select>
              </div>
              <div>
                <Label htmlFor="prov-fee">Plan Amount (₹)</Label>
                <Input
                  id="prov-fee"
                  type="number"
                  min={0}
                  step="0.01"
                  value={provForm.planAmount}
                  onChange={(e) => handlePlanOrPaidChange('planAmount', e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="prov-paid">Amount Paid Now (₹)</Label>
                <Input
                  id="prov-paid"
                  type="number"
                  min={0}
                  step="0.01"
                  value={provForm.amountPaid}
                  onChange={(e) => handlePlanOrPaidChange('amountPaid', e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="prov-due">Amount Due (₹)</Label>
                <Input
                  id="prov-due"
                  type="number"
                  min={0}
                  step="0.01"
                  value={provForm.amountDue}
                  onChange={(e) => setProvForm({ ...provForm, amountDue: e.target.value })}
                />
              </div>
            </div>
            <div>
              <Label htmlFor="prov-notes">Admin Billing Notes</Label>
              <Input
                id="prov-notes"
                placeholder="Optional payment terms, UPI/NEFT ref, or reminders"
                value={provForm.notes}
                onChange={(e) => setProvForm({ ...provForm, notes: e.target.value })}
              />
            </div>
          </div>

          <div className="flex justify-end gap-2.5 pt-3 border-t border-[#E5E7EB]">
            <Button type="button" variant="secondary" onClick={() => setProvisionOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? 'Provisioning...' : 'Provision Account'}
            </Button>
          </div>
        </form>
      </DialogModal>

      {/* Edit Account Modal */}
      <DialogModal
        open={Boolean(editTarget)}
        onClose={() => setEditTarget(null)}
        title={`Edit Account — ${editTarget?.email || ''}`}
        maxWidthClass="max-w-2xl"
      >
        <form onSubmit={handleEditSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <Label htmlFor="ed-dealer">Dealership / Account Name</Label>
              <Input
                id="ed-dealer"
                required
                value={editForm.dealershipName}
                onChange={(e) => setEditForm({ ...editForm, dealershipName: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="ed-name">Account Holder Name</Label>
              <Input
                id="ed-name"
                required
                value={editForm.name}
                onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="ed-maxlogins">Max Concurrent Logins for this ID</Label>
              <Input
                id="ed-maxlogins"
                type="number"
                min={1}
                max={25}
                required
                value={editForm.maxConcurrentLogins}
                onChange={(e) => setEditForm({ ...editForm, maxConcurrentLogins: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="ed-acc-status">Account Login Access</Label>
              <Select
                id="ed-acc-status"
                value={editForm.status}
                onChange={(e) =>
                  setEditForm({ ...editForm, status: e.target.value as 'active' | 'inactive' })
                }
              >
                <option value="active">Active (Login Allowed)</option>
                <option value="inactive">Disabled (Login Blocked)</option>
              </Select>
            </div>
            <div>
              <Label htmlFor="ed-trial-start">Trial Start Date</Label>
              <Input
                id="ed-trial-start"
                type="date"
                value={editForm.trialStartDate}
                onChange={(e) => setEditForm({ ...editForm, trialStartDate: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="ed-trial-end">Trial End Date</Label>
              <Input
                id="ed-trial-end"
                type="date"
                value={editForm.trialEndDate}
                onChange={(e) => setEditForm({ ...editForm, trialEndDate: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="ed-pay-start">Payment Period Starts From</Label>
              <Input
                id="ed-pay-start"
                type="date"
                value={editForm.paymentPeriodStart}
                onChange={(e) => setEditForm({ ...editForm, paymentPeriodStart: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="ed-pay-end">Payment Period Ends / Next Due</Label>
              <Input
                id="ed-pay-end"
                type="date"
                value={editForm.paymentPeriodEnd}
                onChange={(e) => setEditForm({ ...editForm, paymentPeriodEnd: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="ed-fee">Plan Amount (₹)</Label>
              <Input
                id="ed-fee"
                type="number"
                min={0}
                step="0.01"
                value={editForm.planAmount}
                onChange={(e) => setEditForm({ ...editForm, planAmount: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="ed-due">Amount Due (₹)</Label>
              <Input
                id="ed-due"
                type="number"
                min={0}
                step="0.01"
                value={editForm.amountDue}
                onChange={(e) => setEditForm({ ...editForm, amountDue: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="ed-sub-status">Billing Status</Label>
              <Select
                id="ed-sub-status"
                value={editForm.subscriptionStatus}
                onChange={(e) =>
                  setEditForm({
                    ...editForm,
                    subscriptionStatus: e.target.value as SubscriptionStatus,
                  })
                }
              >
                <option value="Trial">Trial</option>
                <option value="Active">Active</option>
                <option value="Payment Due">Payment Due</option>
                <option value="Suspended">Suspended</option>
                <option value="Expired">Expired</option>
              </Select>
            </div>
            <div>
              <Label htmlFor="ed-cycle">Billing Cycle</Label>
              <Select
                id="ed-cycle"
                value={editForm.billingCycle}
                onChange={(e) =>
                  setEditForm({ ...editForm, billingCycle: e.target.value as SubscriptionCycle })
                }
              >
                <option value="Monthly">Monthly</option>
                <option value="Quarterly">Quarterly</option>
                <option value="Yearly">Yearly</option>
              </Select>
            </div>
          </div>

          <div>
            <Label htmlFor="ed-notes">Notes</Label>
            <Input
              id="ed-notes"
              value={editForm.notes}
              onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })}
            />
          </div>

          <div className="flex justify-end gap-2.5 pt-3 border-t border-[#E5E7EB]">
            <Button type="button" variant="secondary" onClick={() => setEditTarget(null)}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? 'Saving...' : 'Save Account Changes'}
            </Button>
          </div>
        </form>
      </DialogModal>

      {/* Record Subscription Payment Modal */}
      <DialogModal
        open={Boolean(paymentTarget)}
        onClose={() => setPaymentTarget(null)}
        title={`Collect Subscription Payment`}
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleRecordPayment} className="space-y-4">
          <div className="rounded-lg bg-[#F8FAFC] border border-[#E5E7EB] p-3.5 text-xs space-y-1">
            <p className="font-semibold text-[#171717]">
              {paymentTarget?.subscription?.dealershipName || paymentTarget?.name}
            </p>
            <p className="font-mono text-[#737373]">{paymentTarget?.email}</p>
            <p className="text-[#D97706] font-semibold num-cell pt-1">
              Current Amount Due: {formatINR(paymentTarget?.subscription?.amountDue || 0)}
            </p>
          </div>

          <div>
            <Label htmlFor="pay-amt">Amount Received (₹)</Label>
            <Input
              id="pay-amt"
              type="number"
              min={1}
              step="0.01"
              required
              value={paymentAmount}
              onChange={(e) => setPaymentAmount(e.target.value)}
            />
          </div>

          <div>
            <Label htmlFor="pay-date">Payment Date</Label>
            <Input
              id="pay-date"
              type="date"
              required
              value={paymentDate}
              onChange={(e) => setPaymentDate(e.target.value)}
            />
          </div>

          <div className="flex justify-end gap-2.5 pt-3 border-t border-[#E5E7EB]">
            <Button type="button" variant="secondary" onClick={() => setPaymentTarget(null)}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? 'Recording...' : 'Record Payment'}
            </Button>
          </div>
        </form>
      </DialogModal>
    </div>
  );
}
