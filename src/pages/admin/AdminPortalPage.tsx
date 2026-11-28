import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  Eye,
  EyeOff,
  IndianRupee,
  KeyRound,
  LogIn,
  LogOut,
  MonitorSmartphone,
  Pencil,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  ShieldCheck,
  UserCheck,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import { useErp } from '../../contexts/ErpContext';
import { erpClient } from '../../services/database/client';
import {
  calculateSubscriptionPlans,
  getPriceForCycle,
  PLAN_SPLIT_MARKUP,
  resolveSubscriptionPlanPrices,
} from '../../services/admin/provisioning';
import { firebaseConfig } from '../../services/firebase/config';
import { ROLE_LABELS } from '../../constants';
import {
  Button,
  Card,
  Input,
  Label,
  SegmentedTabs,
  Select,
} from '../../components/ui/primitives';
import { PWAInstallButton } from '../../components/ui/PWAControls';
import { UpiQrCode } from '../../components/subscription/UpiQrCode';
import { formatDateIN, formatINR, round2, todayISO } from '../../utils/format';
import type {
  BusinessDatabaseState,
  SubscriptionCycle,
  SubscriptionPaymentRequest,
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

interface AccountFormState {
  dealershipName: string;
  name: string;
  email: string;
  mobile: string;
  password: string;
  role: UserRole;
  maxConcurrentLogins: string;
  status: 'active' | 'inactive';
  planName: string;
  billingCycle: SubscriptionCycle;
  trialStartDate: string;
  trialEndDate: string;
  paymentPeriodStart: string;
  paymentPeriodEnd: string;
  yearlyPrice: string;
  planAmount: string;
  amountPaid: string;
  amountDue: string;
  subscriptionStatus: SubscriptionStatus;
  notes: string;
}

function getDefaultAccountForm(): AccountFormState {
  const today = todayISO();
  const trialEnd = addDaysISO(today, 14);
  const payStart = addDaysISO(trialEnd, 1);
  const payEnd = addDaysISO(payStart, 365);
  return {
    dealershipName: '',
    name: '',
    email: '',
    mobile: '',
    password: '',
    role: 'owner',
    maxConcurrentLogins: '2',
    status: 'active',
    planName: '',
    billingCycle: 'Yearly',
    trialStartDate: today,
    trialEndDate: trialEnd,
    paymentPeriodStart: payStart,
    paymentPeriodEnd: payEnd,
    yearlyPrice: '',
    planAmount: '',
    amountPaid: '0',
    amountDue: '0',
    subscriptionStatus: 'Trial',
    notes: '',
  };
}

export function AdminPortalPage() {
  const {
    user,
    state,
    login,
    logout,
    loginAsCustomer,
    returnToAdmin,
    impersonatingFromAdmin,
    setStateDirectly,
    notify,
    loading,
    refreshState,
  } = useErp();
  const navigate = useNavigate();

  // Admin Login Form state when not yet signed in as Admin
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [showAdminPass, setShowAdminPass] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Filters & UI state
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | SubscriptionStatus>('ALL');
  const [submitting, setSubmitting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [impersonatingUid, setImpersonatingUid] = useState<string | null>(null);
  const [highlightUid, setHighlightUid] = useState<string | null>(null);

  // Password visibility & copy feedback per account card + form
  const [showFormPassword, setShowFormPassword] = useState(false);
  const [revealedPasswords, setRevealedPasswords] = useState<Record<string, boolean>>({});
  const [copiedUid, setCopiedUid] = useState<string | null>(null);

  // Single-Screen Inline Provision / Edit Form
  const [editingAccount, setEditingAccount] = useState<UserAccount | null>(null);
  const [form, setForm] = useState<AccountFormState>(getDefaultAccountForm);
  const formCardRef = useRef<HTMLDivElement | null>(null);
  const dealerInputRef = useRef<HTMLInputElement | null>(null);

  // Inline Collect Payment drawer inside an account card
  const [paymentUid, setPaymentUid] = useState<string | null>(null);
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentDate, setPaymentDate] = useState(todayISO());

  // Admin UPI QR receiving config & Payment Approval Queue state
  const [upiId, setUpiId] = useState('');
  const [upiPayeeName, setUpiPayeeName] = useState('');
  const [savingUpi, setSavingUpi] = useState(false);
  const [reviewingReqId, setReviewingReqId] = useState<string | null>(null);

  const isAdmin = Boolean(user && user.isPlatformAdmin);

  useEffect(() => {
    if (isAdmin) {
      refreshState().catch(() => {});
    }
  }, [isAdmin, refreshState]);

  useEffect(() => {
    if (state?.adminUpiConfig) {
      setUpiId(state.adminUpiConfig.upiId || '');
      setUpiPayeeName(state.adminUpiConfig.payeeName || '');
    }
  }, [state?.adminUpiConfig?.upiId, state?.adminUpiConfig?.payeeName]);

  const computedFormPlans = useMemo(
    () => calculateSubscriptionPlans(Number(form.yearlyPrice || 0)),
    [form.yearlyPrice]
  );

  const accounts = useMemo(() => {
    if (!state?.users) return [];
    return Object.values(state.users).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }, [state]);

  const paymentRequests = useMemo(() => {
    if (!state?.subscriptionPaymentRequests) return [];
    return Object.values(state.subscriptionPaymentRequests).sort(
      (a, b) => (b.submittedAt || 0) - (a.submittedAt || 0)
    );
  }, [state?.subscriptionPaymentRequests]);

  const pendingPaymentRequests = useMemo(
    () => paymentRequests.filter((r) => r.status === 'Pending'),
    [paymentRequests]
  );

  const filteredAccounts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return accounts.filter((acc) => {
      const subStatus =
        acc.subscription?.status || (acc.status === 'active' ? 'Active' : 'Suspended');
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
    if (!state?.users) {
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

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await refreshState();
      notify('info', 'Accounts synced with Firebase Realtime Database.');
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setRefreshing(false);
    }
  };

  const handleYearlyPriceChange = (value: string) => {
    setForm((prev) => {
      const yearlyNum = Number(value || 0);
      const plans = calculateSubscriptionPlans(yearlyNum);
      const nextPlanAmount = yearlyNum > 0 ? getPriceForCycle(plans, prev.billingCycle) : 0;
      const nextPaid = Number(prev.amountPaid || 0);
      const nextDue = Math.max(0, round2(nextPlanAmount - nextPaid));
      return {
        ...prev,
        yearlyPrice: value,
        planAmount: yearlyNum > 0 ? String(nextPlanAmount) : '',
        amountDue: String(nextDue),
      };
    });
  };

  const handleCycleChange = (cycle: SubscriptionCycle) => {
    setForm((prev) => {
      const yearlyNum = Number(prev.yearlyPrice || 0);
      const nextEnd =
        cycle === 'Yearly'
          ? addDaysISO(prev.paymentPeriodStart, 365)
          : cycle === 'Quarterly'
          ? addDaysISO(prev.paymentPeriodStart, 90)
          : addDaysISO(prev.paymentPeriodStart, 30);

      if (yearlyNum > 0) {
        const plans = calculateSubscriptionPlans(yearlyNum);
        const nextPlanAmount = getPriceForCycle(plans, cycle);
        const nextPaid = Number(prev.amountPaid || 0);
        const nextDue = Math.max(0, round2(nextPlanAmount - nextPaid));
        return {
          ...prev,
          billingCycle: cycle,
          paymentPeriodEnd: nextEnd,
          planAmount: String(nextPlanAmount),
          amountDue: String(nextDue),
        };
      }
      return {
        ...prev,
        billingCycle: cycle,
        paymentPeriodEnd: nextEnd,
      };
    });
  };

  const handlePlanOrPaidChange = (field: 'planAmount' | 'amountPaid', value: string) => {
    setForm((prev) => {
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

  const startNewAccount = () => {
    setEditingAccount(null);
    setShowFormPassword(false);
    setForm(getDefaultAccountForm());
  };

  const loadAccountIntoEditor = (acc: UserAccount) => {
    const today = todayISO();
    const existingYearly =
      acc.subscription?.yearlyPrice && acc.subscription.yearlyPrice > 0
        ? String(acc.subscription.yearlyPrice)
        : acc.subscription?.billingCycle === 'Yearly' && acc.subscription.planAmount > 0
        ? String(acc.subscription.planAmount)
        : '';

    setEditingAccount(acc);
    setHighlightUid(acc.uid);
    setShowFormPassword(false);
    setForm({
      dealershipName: acc.subscription?.dealershipName || acc.name,
      name: acc.name,
      email: acc.email,
      mobile: acc.mobile || '',
      password: '',
      role: acc.role,
      maxConcurrentLogins: String(acc.maxConcurrentLogins || 2),
      status: acc.status,
      planName: acc.subscription?.planName || '',
      billingCycle: acc.subscription?.billingCycle || 'Yearly',
      trialStartDate: acc.subscription?.trialStartDate || today,
      trialEndDate: acc.subscription?.trialEndDate || addDaysISO(today, 14),
      paymentPeriodStart: acc.subscription?.paymentPeriodStart || today,
      paymentPeriodEnd: acc.subscription?.paymentPeriodEnd || addDaysISO(today, 365),
      yearlyPrice: existingYearly,
      planAmount: String(acc.subscription?.planAmount ?? 0),
      amountPaid: String(acc.subscription?.amountPaid ?? 0),
      amountDue: String(acc.subscription?.amountDue ?? 0),
      subscriptionStatus: acc.subscription?.status || 'Active',
      notes: acc.subscription?.notes || '',
    });

    formCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setTimeout(() => dealerInputRef.current?.focus(), 120);
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const yearlyNum = Number(form.yearlyPrice || 0);
      const plans = calculateSubscriptionPlans(yearlyNum);

      if (editingAccount) {
        const res = (await erpClient.updateAccount(editingAccount.uid, {
          email: editingAccount.email,
          existingUser: editingAccount,
          name: form.name,
          mobile: form.mobile,
          password: form.password.trim() || undefined,
          maxConcurrentLogins: Number(form.maxConcurrentLogins || 1),
          status: form.status,
          subscription: {
            dealershipName: form.dealershipName,
            planName: form.planName || 'Standard EV Dealership ERP',
            billingCycle: form.billingCycle,
            trialStartDate: form.trialStartDate,
            trialEndDate: form.trialEndDate,
            paymentPeriodStart: form.paymentPeriodStart,
            paymentPeriodEnd: form.paymentPeriodEnd,
            yearlyPrice: yearlyNum > 0 ? plans.yearly : undefined,
            quarterlyPrice: yearlyNum > 0 ? plans.quarterly : undefined,
            monthlyPrice: yearlyNum > 0 ? plans.monthly : undefined,
            planAmount: Number(form.planAmount || 0),
            amountPaid: Number(form.amountPaid || 0),
            amountDue: Number(form.amountDue || 0),
            status: form.subscriptionStatus,
            notes: form.notes,
          },
        })) as { state?: BusinessDatabaseState; account?: UserAccount };

        if (res.state) {
          setStateDirectly(res.state);
        } else if (res.account && state) {
          setStateDirectly({
            ...state,
            users: erpClient.mergeUsers(state.users, { [res.account.uid]: res.account }),
          });
        }
        setHighlightUid(editingAccount.uid);
        notify('success', `Saved changes for ${editingAccount.email}.`);
        startNewAccount();
      } else {
        const res = (await erpClient.provisionAccount({
          dealershipName: form.dealershipName,
          name: form.name,
          email: form.email,
          mobile: form.mobile,
          password: form.password,
          role: form.role,
          maxConcurrentLogins: Number(form.maxConcurrentLogins || 1),
          planName: form.planName || 'Standard EV Dealership ERP',
          billingCycle: form.billingCycle,
          trialStartDate: form.trialStartDate,
          trialEndDate: form.trialEndDate,
          paymentPeriodStart: form.paymentPeriodStart,
          paymentPeriodEnd: form.paymentPeriodEnd,
          yearlyPrice: yearlyNum > 0 ? plans.yearly : undefined,
          quarterlyPrice: yearlyNum > 0 ? plans.quarterly : undefined,
          monthlyPrice: yearlyNum > 0 ? plans.monthly : undefined,
          planAmount: Number(form.planAmount || 0),
          amountPaid: Number(form.amountPaid || 0),
          amountDue: Number(form.amountDue || 0),
          subscriptionStatus: form.subscriptionStatus,
          notes: form.notes,
        })) as { state?: BusinessDatabaseState; account?: UserAccount };

        if (res.state) {
          setStateDirectly(res.state);
        } else if (res.account && state) {
          setStateDirectly({
            ...state,
            users: erpClient.mergeUsers(state.users, { [res.account.uid]: res.account }),
          });
        }
        if (res.account?.uid) setHighlightUid(res.account.uid);
        setStatusFilter('ALL');
        setSearch('');
        notify(
          'success',
          `Provisioned ${form.dealershipName} (${form.email}) · Max ${form.maxConcurrentLogins} login(s).`
        );
        startNewAccount();
      }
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
        email: acc.email,
        existingUser: acc,
        maxConcurrentLogins: nextVal,
      })) as { state?: BusinessDatabaseState };
      if (res.state) setStateDirectly(res.state);
      notify('info', `Login limit for ${acc.email} set to ${nextVal}.`);
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const handleToggleAccountStatus = async (acc: UserAccount) => {
    const nextStatus = acc.status === 'active' ? 'inactive' : 'active';
    try {
      const res = (await erpClient.updateAccount(acc.uid, {
        email: acc.email,
        existingUser: acc,
        status: nextStatus,
      })) as {
        state?: BusinessDatabaseState;
      };
      if (res.state) setStateDirectly(res.state);
      notify(
        'info',
        `${acc.email} is now ${nextStatus === 'active' ? 'enabled' : 'disabled'}.`
      );
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const handleRevokeSessions = async (acc: UserAccount) => {
    try {
      const res = (await erpClient.revokeAccountSessions(acc.uid, acc.email)) as {
        state?: BusinessDatabaseState;
      };
      if (res.state) setStateDirectly(res.state);
      notify('info', `Active logins cleared for ${acc.email}.`);
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };

  const handleInlinePaymentSubmit = async (e: React.FormEvent, acc: UserAccount) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const amt = Number(paymentAmount || 0);
      const res = (await erpClient.recordAccountPayment(acc.uid, amt, paymentDate, {
        email: acc.email,
        method: 'Admin Recorded',
      })) as {
        state?: BusinessDatabaseState;
      };
      if (res.state) setStateDirectly(res.state);
      notify('success', `Recorded ${formatINR(amt)} payment for ${acc.email}.`);
      setPaymentUid(null);
      setPaymentAmount('');
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleLoginAsCustomer = async (acc: UserAccount) => {
    setImpersonatingUid(acc.uid);
    try {
      await loginAsCustomer(acc);
      navigate('/dashboard');
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setImpersonatingUid(null);
    }
  };

  const handleCopyPassword = async (acc: UserAccount) => {
    if (!acc.issuedPassword) return;
    try {
      await navigator.clipboard.writeText(acc.issuedPassword);
      setCopiedUid(acc.uid);
      notify('info', `Password copied for ${acc.email}.`);
      setTimeout(() => setCopiedUid((prev) => (prev === acc.uid ? null : prev)), 2000);
    } catch {
      notify('error', 'Unable to copy password to clipboard.');
    }
  };

  const handleSaveUpiConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingUpi(true);
    try {
      const res = (await erpClient.saveAdminUpiConfig({
        upiId,
        payeeName: upiPayeeName,
      })) as { state?: BusinessDatabaseState };
      if (res.state) {
        setStateDirectly(res.state);
      }
      notify('success', `Saved Admin UPI QR (${upiId.trim().toLowerCase()}).`);
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSavingUpi(false);
    }
  };

  const handleApprovePaymentRequest = async (req: SubscriptionPaymentRequest) => {
    setReviewingReqId(req.id);
    try {
      const res = (await erpClient.approvePaymentRequest(req.id, req)) as {
        state?: BusinessDatabaseState;
      };
      if (res.state) {
        setStateDirectly(res.state);
      }
      setHighlightUid(req.uid);
      notify(
        'success',
        `Approved ${formatINR(req.amount)} & started ${req.billingCycle} plan for ${req.dealershipName}.`
      );
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setReviewingReqId(null);
    }
  };

  const handleRejectPaymentRequest = async (req: SubscriptionPaymentRequest) => {
    setReviewingReqId(req.id);
    try {
      const res = (await erpClient.rejectPaymentRequest(
        req.id,
        'Payment not verified in UPI statement',
        req
      )) as { state?: BusinessDatabaseState };
      if (res.state) {
        setStateDirectly(res.state);
      }
      notify('info', `Rejected UPI payment request from ${req.dealershipName}.`);
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setReviewingReqId(null);
    }
  };

  // Gate: require Platform Admin sign-in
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
                  Admin Provisioning Console
                </h1>
                <p className="text-xs text-[#737373]">
                  Provision accounts, trial &amp; payment dates, packages, dues, and max logins.
                </p>
              </div>
            </div>

            {impersonatingFromAdmin && (
              <div className="mb-4 p-3.5 rounded-lg bg-[#FFF7ED] border border-[#FED7AA] space-y-2.5">
                <p className="text-xs text-[#9A3412]">
                  You are currently viewing customer account <span className="font-semibold">{user?.email}</span>.
                </p>
                <Button
                  type="button"
                  size="sm"
                  className="w-full"
                  disabled={loading}
                  onClick={() => returnToAdmin()}
                >
                  Return to Admin Console
                </Button>
              </div>
            )}

            {user && !isAdmin && !impersonatingFromAdmin && (
              <div className="mb-4 px-3.5 py-2.5 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#991B1B]">
                Signed in as {user.name} ({ROLE_LABELS[user.role]}). Platform Administrator access
                is required.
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
                  autoComplete="email"
                  required
                  value={adminEmail}
                  onChange={(e) => setAdminEmail(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="admin-password">Admin Password</Label>
                <div className="relative">
                  <Input
                    id="admin-password"
                    type={showAdminPass ? 'text' : 'password'}
                    autoComplete="current-password"
                    required
                    value={adminPassword}
                    onChange={(e) => setAdminPassword(e.target.value)}
                    className="pr-10"
                  />
                  <button
                    type="button"
                    aria-label={showAdminPass ? 'Hide admin password' : 'Show admin password'}
                    onClick={() => setShowAdminPass((s) => !s)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#737373] hover:text-[#171717] cursor-pointer"
                  >
                    {showAdminPass ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              <Button type="submit" className="w-full h-10" disabled={loading}>
                {loading ? 'Verifying...' : 'Sign In to Admin Console'}
              </Button>
            </form>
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
              Admin Account Provisioning
            </h1>
            <p className="text-[11px] text-[#737373] truncate">
              Firebase Auth &amp; RTDB ({firebaseConfig.projectId}) · Signed in as {user.email}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Button
            variant="secondary"
            size="sm"
            onClick={handleRefresh}
            disabled={refreshing}
            aria-label="Refresh accounts from Firebase"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">{refreshing ? 'Syncing...' : 'Refresh'}</span>
          </Button>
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

      <main className="max-w-[1520px] mx-auto p-4 lg:p-6 space-y-5">
        {/* Compact 4-Card KPI Strip */}
        <section
          aria-label="Admin summary metrics"
          className="grid grid-cols-2 lg:grid-cols-4 gap-3.5"
        >
          <Card className="p-4">
            <p className="text-xs font-medium text-[#737373]">Provisioned Accounts</p>
            <p className="mt-1.5 text-2xl font-semibold tracking-tight num-cell text-[#171717]">
              {adminStats.activeAccounts} / {adminStats.totalAccounts}
            </p>
            <p className="mt-1 text-[11px] text-[#737373]">Active login IDs</p>
          </Card>

          <Card className="p-4">
            <p className="text-xs font-medium text-[#737373]">Concurrent Logins</p>
            <p className="mt-1.5 text-2xl font-semibold tracking-tight num-cell text-[#171717]">
              {adminStats.activeSessions} / {adminStats.totalSlots}
            </p>
            <p className="mt-1 text-[11px] text-[#737373]">Live sessions / allowed slots</p>
          </Card>

          <Card className="p-4">
            <p className="text-xs font-medium text-[#737373]">Total Amount Due</p>
            <p
              className={`mt-1.5 text-2xl font-semibold tracking-tight num-cell ${
                adminStats.totalDue > 0 ? 'text-[#D97706]' : 'text-[#16A34A]'
              }`}
            >
              {formatINR(adminStats.totalDue)}
            </p>
            <p className="mt-1 text-[11px] text-[#737373]">
              Collected: {formatINR(adminStats.totalCollected)}
            </p>
          </Card>

          <Card className="p-4">
            <p className="text-xs font-medium text-[#737373]">Pending UPI Approvals</p>
            <p
              className={`mt-1.5 text-2xl font-semibold tracking-tight num-cell ${
                pendingPaymentRequests.length > 0 ? 'text-[#F57C00]' : 'text-[#171717]'
              }`}
            >
              {pendingPaymentRequests.length}
            </p>
            <p className="mt-1 text-[11px] text-[#737373]">
              {adminStats.trialOrDueCount} trial / due accounts
            </p>
          </Card>
        </section>

        {/* Admin UPI QR Receiving Setup (Customers scan dynamic amount QR generated from this UPI ID) */}
        <Card className="p-4 lg:p-5">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <form onSubmit={handleSaveUpiConfig} className="flex-1 space-y-3">
              <div className="flex items-center gap-2">
                <div className="h-8 w-8 rounded-lg bg-[#FFF7ED] text-[#F57C00] flex items-center justify-center shrink-0">
                  <QrCode className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="font-display text-sm font-semibold text-[#171717]">
                    Admin UPI QR Payment Setup
                  </h2>
                  <p className="text-[11px] text-[#737373]">
                    Enter your receiving UPI ID. Customers get a scannable QR pre-filled with their
                    chosen package amount and wait for your approval before the plan starts.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                <div className="sm:col-span-5">
                  <Label htmlFor="admin-upi-id">Admin UPI ID</Label>
                  <Input
                    id="admin-upi-id"
                    required
                    value={upiId}
                    onChange={(e) => setUpiId(e.target.value)}
                  />
                </div>
                <div className="sm:col-span-4">
                  <Label htmlFor="admin-upi-name">Payee / Business Name</Label>
                  <Input
                    id="admin-upi-name"
                    required
                    value={upiPayeeName}
                    onChange={(e) => setUpiPayeeName(e.target.value)}
                  />
                </div>
                <div className="sm:col-span-3">
                  <Button type="submit" className="w-full h-9" disabled={savingUpi}>
                    {savingUpi ? 'Saving...' : 'Save UPI QR'}
                  </Button>
                </div>
              </div>
            </form>

            <div className="flex items-center justify-center lg:pl-5 lg:border-l lg:border-[#E5E7EB]">
              <UpiQrCode
                upiId={upiId || state?.adminUpiConfig?.upiId || ''}
                payeeName={upiPayeeName || state?.adminUpiConfig?.payeeName || 'Drona EV ERP'}
                size={96}
                compact
              />
            </div>
          </div>
        </Card>

        {/* ALL-IN-ONE-SCREEN WORKSPACE: Provision / Edit Form (Left) + Provisioned Accounts List (Right) */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* LEFT PANEL: Always-visible Provision / Edit Account Form */}
          <div ref={formCardRef} className="xl:col-span-5 xl:sticky xl:top-20">
            <Card
              className={`p-5 transition-colors ${
                editingAccount ? 'border-[#F57C00] ring-1 ring-[#F57C00]/30' : ''
              }`}
            >
              <div className="flex items-center justify-between gap-2 pb-4 border-b border-[#E5E7EB]">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="h-8 w-8 rounded-lg bg-[#FFF7ED] text-[#F57C00] flex items-center justify-center shrink-0">
                    {editingAccount ? <Pencil className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
                  </div>
                  <div className="min-w-0">
                    <h2 className="font-display text-sm font-semibold text-[#171717] truncate">
                      {editingAccount
                        ? `Editing Account — ${editingAccount.email}`
                        : 'Provision New Account'}
                    </h2>
                    <p className="text-[11px] text-[#737373]">
                      {editingAccount
                        ? 'Update login limits, password, dates, yearly pricing, or status'
                        : 'Creates login ID directly in Firebase Auth & Realtime Database'}
                    </p>
                  </div>
                </div>
                {editingAccount && (
                  <Button type="button" variant="ghost" size="sm" onClick={startNewAccount}>
                    <X className="h-3.5 w-3.5" />
                    <span>Cancel Edit</span>
                  </Button>
                )}
              </div>

              <form onSubmit={handleFormSubmit} className="space-y-4 pt-4">
                {/* Section 1: Credentials & Max Logins */}
                <div className="space-y-3">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#171717]">
                    <UserCheck className="h-3.5 w-3.5 text-[#F57C00]" />
                    <span>Account Credentials &amp; Login Limit</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <Label htmlFor="prov-dealer">Dealership / Account Name</Label>
                      <Input
                        ref={dealerInputRef}
                        id="prov-dealer"
                        required
                        value={form.dealershipName}
                        onChange={(e) => setForm({ ...form, dealershipName: e.target.value })}
                      />
                    </div>
                    <div>
                      <Label htmlFor="prov-holder">Account Holder Name</Label>
                      <Input
                        id="prov-holder"
                        required
                        value={form.name}
                        onChange={(e) => setForm({ ...form, name: e.target.value })}
                      />
                    </div>
                    <div>
                      <Label htmlFor="prov-email">Login Email ID</Label>
                      <Input
                        id="prov-email"
                        type="email"
                        required
                        disabled={Boolean(editingAccount)}
                        value={form.email}
                        onChange={(e) => setForm({ ...form, email: e.target.value })}
                      />
                    </div>
                    <div>
                      <Label htmlFor="prov-pass">
                        {editingAccount ? 'New Password (optional)' : 'Password (min 6 chars)'}
                      </Label>
                      <div className="relative">
                        <Input
                          id="prov-pass"
                          type={showFormPassword ? 'text' : 'password'}
                          required={!editingAccount}
                          minLength={editingAccount ? undefined : 6}
                          value={form.password}
                          onChange={(e) => setForm({ ...form, password: e.target.value })}
                          className="pr-10"
                        />
                        <button
                          type="button"
                          aria-label={showFormPassword ? 'Hide password' : 'Show password'}
                          onClick={() => setShowFormPassword((s) => !s)}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#737373] hover:text-[#171717] cursor-pointer"
                        >
                          {showFormPassword ? (
                            <EyeOff className="h-4 w-4" />
                          ) : (
                            <Eye className="h-4 w-4" />
                          )}
                        </button>
                      </div>
                    </div>
                    <div>
                      <Label htmlFor="prov-mobile">Mobile Number</Label>
                      <Input
                        id="prov-mobile"
                        value={form.mobile}
                        onChange={(e) => setForm({ ...form, mobile: e.target.value })}
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      {editingAccount ? (
                        <div>
                          <Label htmlFor="prov-access">Access</Label>
                          <Select
                            id="prov-access"
                            value={form.status}
                            disabled={editingAccount.uid === user.uid}
                            onChange={(e) =>
                              setForm({ ...form, status: e.target.value as 'active' | 'inactive' })
                            }
                          >
                            <option value="active">Active</option>
                            <option value="inactive">Disabled</option>
                          </Select>
                        </div>
                      ) : (
                        <div>
                          <Label htmlFor="prov-role">Role</Label>
                          <Select
                            id="prov-role"
                            value={form.role}
                            onChange={(e) => setForm({ ...form, role: e.target.value as UserRole })}
                          >
                            <option value="owner">Owner</option>
                            <option value="manager">Manager</option>
                            <option value="accountant">Accountant</option>
                            <option value="sales_executive">Sales Exec</option>
                            <option value="inventory_manager">Inventory</option>
                            <option value="cashier">Cashier</option>
                          </Select>
                        </div>
                      )}
                      <div>
                        <Label htmlFor="prov-maxlogins">Max Logins</Label>
                        <Input
                          id="prov-maxlogins"
                          type="number"
                          min={1}
                          max={25}
                          required
                          value={form.maxConcurrentLogins}
                          onChange={(e) =>
                            setForm({ ...form, maxConcurrentLogins: e.target.value })
                          }
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* Section 2: Trial & Payment Period Dates */}
                <div className="pt-3 border-t border-[#E5E7EB] space-y-3">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#171717]">
                    <Calendar className="h-3.5 w-3.5 text-[#F57C00]" />
                    <span>Trial &amp; Payment Dates</span>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <Label htmlFor="prov-trial-start">Trial Start Date</Label>
                      <Input
                        id="prov-trial-start"
                        type="date"
                        required
                        value={form.trialStartDate}
                        onChange={(e) => setForm({ ...form, trialStartDate: e.target.value })}
                      />
                    </div>
                    <div>
                      <Label htmlFor="prov-trial-end">Trial End Date</Label>
                      <Input
                        id="prov-trial-end"
                        type="date"
                        required
                        value={form.trialEndDate}
                        onChange={(e) => setForm({ ...form, trialEndDate: e.target.value })}
                      />
                    </div>
                    <div>
                      <Label htmlFor="prov-pay-start">Payment Starts From</Label>
                      <Input
                        id="prov-pay-start"
                        type="date"
                        required
                        value={form.paymentPeriodStart}
                        onChange={(e) => setForm({ ...form, paymentPeriodStart: e.target.value })}
                      />
                    </div>
                    <div>
                      <Label htmlFor="prov-pay-end">Payment Ends / Due Date</Label>
                      <Input
                        id="prov-pay-end"
                        type="date"
                        required
                        value={form.paymentPeriodEnd}
                        onChange={(e) => setForm({ ...form, paymentPeriodEnd: e.target.value })}
                      />
                    </div>
                  </div>
                </div>

                {/* Section 3: Yearly Base Price (+₹500 Auto-Split) & Billing */}
                <div className="pt-3 border-t border-[#E5E7EB] space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[#171717]">
                      <CreditCard className="h-3.5 w-3.5 text-[#F57C00]" />
                      <span>Subscription Packages &amp; Amount Due</span>
                    </div>
                    <span className="text-[11px] text-[#737373]">
                      Auto-splits Yearly + ₹{PLAN_SPLIT_MARKUP}
                    </span>
                  </div>

                  {/* Yearly Base Rate + Live 3-Tier Breakdown */}
                  <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB] space-y-2.5">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-end">
                      <div>
                        <Label htmlFor="prov-yearly">Yearly Package Price (₹ / yr)</Label>
                        <Input
                          id="prov-yearly"
                          type="number"
                          min={0}
                          step="1"
                          value={form.yearlyPrice}
                          onChange={(e) => handleYearlyPriceChange(e.target.value)}
                        />
                      </div>
                      <div>
                        <Label htmlFor="prov-cycle">Active Billing Cycle</Label>
                        <Select
                          id="prov-cycle"
                          value={form.billingCycle}
                          onChange={(e) =>
                            handleCycleChange(e.target.value as SubscriptionCycle)
                          }
                        >
                          <option value="Monthly">Monthly</option>
                          <option value="Quarterly">Quarterly</option>
                          <option value="Yearly">Yearly</option>
                        </Select>
                      </div>
                    </div>

                    {computedFormPlans.yearly > 0 && (
                      <div className="grid grid-cols-3 gap-2 pt-2 border-t border-[#E5E7EB] text-xs num-cell">
                        <div className="p-2 rounded bg-white border border-[#E5E7EB]">
                          <p className="text-[10px] text-[#737373]">Monthly (÷12 + ₹500)</p>
                          <p className="font-semibold text-[#171717] mt-0.5">
                            {formatINR(computedFormPlans.monthly)}
                          </p>
                        </div>
                        <div className="p-2 rounded bg-white border border-[#E5E7EB]">
                          <p className="text-[10px] text-[#737373]">Quarterly (÷4 + ₹500)</p>
                          <p className="font-semibold text-[#171717] mt-0.5">
                            {formatINR(computedFormPlans.quarterly)}
                          </p>
                        </div>
                        <div className="p-2 rounded bg-[#FFF7ED] border border-[#FED7AA]">
                          <p className="text-[10px] text-[#9A3412]">Yearly (Base)</p>
                          <p className="font-semibold text-[#C2410C] mt-0.5">
                            {formatINR(computedFormPlans.yearly)}
                          </p>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <Label htmlFor="prov-plan">Plan Name</Label>
                      <Input
                        id="prov-plan"
                        value={form.planName}
                        onChange={(e) => setForm({ ...form, planName: e.target.value })}
                      />
                    </div>
                    <div>
                      <Label htmlFor="prov-status">Subscription Status</Label>
                      <Select
                        id="prov-status"
                        value={form.subscriptionStatus}
                        onChange={(e) =>
                          setForm({
                            ...form,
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
                  </div>

                  <div className="grid grid-cols-3 gap-2.5">
                    <div>
                      <Label htmlFor="prov-fee">Cycle Fee (₹)</Label>
                      <Input
                        id="prov-fee"
                        type="number"
                        min={0}
                        step="0.01"
                        value={form.planAmount}
                        onChange={(e) => handlePlanOrPaidChange('planAmount', e.target.value)}
                      />
                    </div>
                    <div>
                      <Label htmlFor="prov-paid">Amount Paid (₹)</Label>
                      <Input
                        id="prov-paid"
                        type="number"
                        min={0}
                        step="0.01"
                        value={form.amountPaid}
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
                        value={form.amountDue}
                        onChange={(e) => setForm({ ...form, amountDue: e.target.value })}
                      />
                    </div>
                  </div>
                  <div>
                    <Label htmlFor="prov-notes">Notes</Label>
                    <Input
                      id="prov-notes"
                      value={form.notes}
                      onChange={(e) => setForm({ ...form, notes: e.target.value })}
                    />
                  </div>
                </div>

                <div className="flex items-center gap-2.5 pt-2">
                  <Button type="submit" className="flex-1 h-10" disabled={submitting}>
                    {submitting
                      ? editingAccount
                        ? 'Saving...'
                        : 'Provisioning...'
                      : editingAccount
                      ? 'Save Account Changes'
                      : 'Provision Account'}
                  </Button>
                  <Button type="button" variant="secondary" onClick={startNewAccount}>
                    Reset
                  </Button>
                </div>
              </form>
            </Card>
          </div>

          {/* RIGHT PANEL: Pending Payment Approvals + Provisioned Accounts List */}
          <section aria-label="Provisioned accounts list" className="xl:col-span-7 space-y-4">
            {/* Pending Customer UPI Payment Approvals Queue */}
            <Card
              className={`p-4 space-y-3 ${
                pendingPaymentRequests.length > 0
                  ? 'border-[#F57C00] bg-[#FFF7ED]/25'
                  : ''
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Clock
                    className={`h-4 w-4 ${
                      pendingPaymentRequests.length > 0 ? 'text-[#F57C00]' : 'text-[#737373]'
                    }`}
                  />
                  <div>
                    <h2 className="font-display text-sm font-semibold text-[#171717]">
                      Pending UPI Payment Approvals ({pendingPaymentRequests.length})
                    </h2>
                    <p className="text-[11px] text-[#737373]">
                      Customer subscriptions stay paused until you verify the UTR and click Approve
                      &amp; Start Plan.
                    </p>
                  </div>
                </div>
                {paymentRequests.length > pendingPaymentRequests.length && (
                  <span className="text-[11px] text-[#737373]">
                    {paymentRequests.filter((r) => r.status === 'Approved').length} approved ·{' '}
                    {paymentRequests.filter((r) => r.status === 'Rejected').length} rejected
                  </span>
                )}
              </div>

              {pendingPaymentRequests.length === 0 ? (
                <p className="text-xs text-[#737373] py-1">
                  No customer UPI payments waiting for approval right now.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {pendingPaymentRequests.map((req) => {
                    const busy = reviewingReqId === req.id;
                    return (
                      <div
                        key={req.id}
                        className="p-3.5 rounded-lg bg-white border border-[#FED7AA] flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="min-w-0 space-y-0.5 text-xs">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-[#171717]">
                              {req.dealershipName}
                            </span>
                            <span className="text-[#737373]">· {req.billingCycle} Plan</span>
                            <span className="font-semibold text-[#F57C00] num-cell">
                              {formatINR(req.amount)}
                            </span>
                          </div>
                          <p className="font-mono text-[11px] text-[#525252]">
                            {req.email} · UTR:{' '}
                            <strong className="text-[#171717]">{req.utrReference}</strong>
                          </p>
                          <p className="text-[11px] text-[#737373]">
                            Submitted {formatDateIN(req.submittedDate)} · Paid to {req.upiId}
                          </p>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <Button
                            size="sm"
                            disabled={busy}
                            onClick={() => handleApprovePaymentRequest(req)}
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            <span>{busy ? 'Approving...' : 'Approve & Start Plan'}</span>
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy}
                            onClick={() => handleRejectPaymentRequest(req)}
                          >
                            <XCircle className="h-3.5 w-3.5 text-[#DC2626]" />
                            <span>Reject</span>
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </Card>

            <Card className="p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-base font-semibold text-[#171717]">
                    Provisioned Accounts ({filteredAccounts.length})
                  </h2>
                  <p className="text-xs text-[#737373]">
                    All accounts in Firebase Auth &amp; Realtime Database appear live below.
                  </p>
                </div>
                <div className="relative w-full sm:w-64">
                  <Search className="h-4 w-4 text-[#737373] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <Input
                    aria-label="Search provisioned accounts"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="pl-9"
                  />
                </div>
              </div>

              <SegmentedTabs
                value={statusFilter}
                onChange={setStatusFilter}
                tabs={[
                  { id: 'ALL', label: 'All', count: accounts.length },
                  { id: 'Trial', label: 'Trial' },
                  { id: 'Active', label: 'Active' },
                  { id: 'Payment Due', label: 'Payment Due' },
                  { id: 'Suspended', label: 'Suspended' },
                ]}
              />
            </Card>

            {filteredAccounts.length === 0 ? (
              <Card className="p-10 text-center">
                <p className="text-sm font-medium text-[#171717]">No accounts found</p>
                <p className="text-xs text-[#737373] mt-1">
                  Use the Provision New Account form on this screen to add your first dealership
                  account.
                </p>
              </Card>
            ) : (
              <div className="space-y-3">
                {filteredAccounts.map((acc) => {
                  const sub = acc.subscription;
                  const activeCount = Object.keys(state?.activeSessions?.[acc.uid] || {}).length;
                  const maxAllowed = acc.maxConcurrentLogins || 2;
                  const subStatus =
                    sub?.status || (acc.status === 'active' ? 'Active' : 'Suspended');
                  const isEditingThis = editingAccount?.uid === acc.uid;
                  const isSelected = isEditingThis || highlightUid === acc.uid;
                  const isPaying = paymentUid === acc.uid;
                  const isPasswordVisible = Boolean(revealedPasswords[acc.uid]);
                  const cardPlans = resolveSubscriptionPlanPrices(sub);

                  const statusColor =
                    subStatus === 'Active'
                      ? 'text-[#16A34A]'
                      : subStatus === 'Trial'
                      ? 'text-[#F57C00]'
                      : subStatus === 'Payment Due'
                      ? 'text-[#D97706]'
                      : 'text-[#DC2626]';

                  return (
                    <Card
                      key={acc.uid}
                      className={`p-4 transition-colors ${
                        isSelected ? 'border-[#F57C00] bg-[#FFF7ED]/25' : ''
                      }`}
                    >
                      {/* Account Top Row */}
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-sm font-semibold text-[#171717]">
                              {sub?.dealershipName || acc.name}
                            </h3>
                            <span className="text-[11px] font-medium text-[#737373]">
                              · {ROLE_LABELS[acc.role]}
                            </span>
                            {acc.isPlatformAdmin && (
                              <span className="text-[11px] font-semibold text-[#F57C00]">
                                · Super Admin
                              </span>
                            )}
                            {isEditingThis && (
                              <span className="text-[11px] font-semibold text-[#C2410C]">
                                · Editing Now
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-[#525252]">
                            {acc.name}
                            {acc.mobile ? ` · ${acc.mobile}` : ''}
                          </p>
                          <p className="text-xs font-mono text-[#737373]">{acc.email}</p>

                          {/* Admin Show/Hide Password Row */}
                          {!acc.isPlatformAdmin && (
                            <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                              <KeyRound className="h-3.5 w-3.5 text-[#737373]" />
                              <span className="text-[#737373]">Password:</span>
                              {acc.issuedPassword ? (
                                <>
                                  <span className="font-mono font-medium text-[#171717]">
                                    {isPasswordVisible ? acc.issuedPassword : '••••••••'}
                                  </span>
                                  <button
                                    type="button"
                                    aria-label={
                                      isPasswordVisible
                                        ? `Hide password for ${acc.email}`
                                        : `Show password for ${acc.email}`
                                    }
                                    onClick={() =>
                                      setRevealedPasswords((prev) => ({
                                        ...prev,
                                        [acc.uid]: !prev[acc.uid],
                                      }))
                                    }
                                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[#F57C00] hover:underline cursor-pointer"
                                  >
                                    {isPasswordVisible ? (
                                      <>
                                        <EyeOff className="h-3 w-3" />
                                        <span>Hide</span>
                                      </>
                                    ) : (
                                      <>
                                        <Eye className="h-3 w-3" />
                                        <span>Show Password</span>
                                      </>
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    aria-label={`Copy password for ${acc.email}`}
                                    onClick={() => handleCopyPassword(acc)}
                                    className="inline-flex items-center gap-1 text-[11px] text-[#525252] hover:text-[#171717] cursor-pointer"
                                  >
                                    {copiedUid === acc.uid ? (
                                      <Check className="h-3 w-3 text-[#16A34A]" />
                                    ) : (
                                      <Copy className="h-3 w-3" />
                                    )}
                                    <span>{copiedUid === acc.uid ? 'Copied' : 'Copy'}</span>
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => loadAccountIntoEditor(acc)}
                                  className="text-[11px] text-[#737373] hover:text-[#F57C00] hover:underline cursor-pointer"
                                >
                                  Not stored — click Edit to set password
                                </button>
                              )}
                            </div>
                          )}
                        </div>

                        <div className="text-right shrink-0">
                          <span className={`text-xs font-semibold ${statusColor}`}>
                            {subStatus}
                          </span>
                          <p className="text-[11px] text-[#737373]">
                            {acc.status === 'active' ? 'Login Enabled' : 'Login Disabled'}
                          </p>
                        </div>
                      </div>

                      {/* Account Metrics Grid */}
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 my-3.5 py-3 border-y border-[#F1F5F9] text-xs">
                        <div>
                          <p className="text-[11px] text-[#737373]">Max Logins / Live</p>
                          <div className="flex items-center gap-1.5 mt-1">
                            <MonitorSmartphone className="h-3.5 w-3.5 text-[#737373]" />
                            <span className="font-mono font-semibold text-[#171717] num-cell">
                              {activeCount} / {maxAllowed}
                            </span>
                            <div className="inline-flex items-center border border-[#E5E7EB] rounded bg-white overflow-hidden">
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
                              Revoke logins
                            </button>
                          )}
                        </div>

                        <div className="num-cell">
                          <p className="text-[11px] text-[#737373]">Trial Period</p>
                          {sub ? (
                            <>
                              <p className="font-medium text-[#171717] mt-1">
                                {formatDateIN(sub.trialStartDate)}
                              </p>
                              <p className="text-[11px] text-[#737373]">
                                to {formatDateIN(sub.trialEndDate)}
                              </p>
                            </>
                          ) : (
                            <p className="text-[#737373] mt-1">—</p>
                          )}
                        </div>

                        <div className="num-cell">
                          <p className="text-[11px] text-[#737373]">Payment Period</p>
                          {sub ? (
                            <>
                              <p className="font-medium text-[#171717] mt-1">
                                {formatDateIN(sub.paymentPeriodStart)}
                              </p>
                              <p className="text-[11px] text-[#737373]">
                                to {formatDateIN(sub.paymentPeriodEnd)} · {sub.billingCycle}
                              </p>
                            </>
                          ) : (
                            <p className="text-[#737373] mt-1">—</p>
                          )}
                        </div>

                        <div className="num-cell sm:text-right">
                          <p className="text-[11px] text-[#737373]">Fee &amp; Amount Due</p>
                          {sub ? (
                            <>
                              <p className="text-xs text-[#525252] mt-1">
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
                            <p className="text-[#737373] mt-1">—</p>
                          )}
                        </div>
                      </div>

                      {/* 3-Tier Package Strip when configured */}
                      {sub && cardPlans.yearly > 0 && (
                        <div className="mb-3 px-3 py-2 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB] flex flex-wrap items-center justify-between gap-2 text-[11px] num-cell">
                          <span className="font-medium text-[#525252]">Customer Packages:</span>
                          <div className="flex flex-wrap items-center gap-3 text-[#171717]">
                            <span>
                              Monthly: <strong>{formatINR(cardPlans.monthly)}</strong>
                            </span>
                            <span>
                              Quarterly: <strong>{formatINR(cardPlans.quarterly)}</strong>
                            </span>
                            <span>
                              Yearly: <strong className="text-[#C2410C]">{formatINR(cardPlans.yearly)}</strong>
                            </span>
                          </div>
                        </div>
                      )}

                      {/* Account Actions Row */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-[11px] text-[#737373] truncate max-w-[220px]">
                          {sub?.notes || sub?.planName || `UID: ${acc.uid}`}
                        </p>
                        <div className="flex flex-wrap items-center gap-2">
                          {!acc.isPlatformAdmin && acc.uid !== user.uid && (
                            <Button
                              size="sm"
                              aria-label={`Login as customer ${acc.email}`}
                              disabled={impersonatingUid === acc.uid}
                              onClick={() => handleLoginAsCustomer(acc)}
                            >
                              <LogIn className="h-3.5 w-3.5" />
                              <span>
                                {impersonatingUid === acc.uid ? 'Opening...' : 'Login as Customer'}
                              </span>
                            </Button>
                          )}
                          {sub && sub.amountDue > 0 && (
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => {
                                if (isPaying) {
                                  setPaymentUid(null);
                                } else {
                                  setPaymentUid(acc.uid);
                                  setPaymentAmount(String(sub.amountDue));
                                  setPaymentDate(todayISO());
                                }
                              }}
                            >
                              <IndianRupee className="h-3.5 w-3.5 text-[#16A34A]" />
                              <span>{isPaying ? 'Close Payment' : 'Collect Payment'}</span>
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="secondary"
                            aria-label={`Edit account ${acc.email}`}
                            onClick={() => loadAccountIntoEditor(acc)}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            <span>Edit</span>
                          </Button>
                          {acc.uid !== user.uid && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => handleToggleAccountStatus(acc)}
                            >
                              {acc.status === 'active' ? 'Disable' : 'Enable'}
                            </Button>
                          )}
                        </div>
                      </div>

                      {/* Inline Collect Payment Row */}
                      {isPaying && sub && (
                        <form
                          onSubmit={(e) => handleInlinePaymentSubmit(e, acc)}
                          className="mt-3 pt-3 border-t border-[#E5E7EB] grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end bg-[#F8FAFC] p-3 rounded-lg"
                        >
                          <div>
                            <Label htmlFor={`pay-amt-${acc.uid}`}>Amount Received (₹)</Label>
                            <Input
                              id={`pay-amt-${acc.uid}`}
                              type="number"
                              min={1}
                              step="0.01"
                              required
                              value={paymentAmount}
                              onChange={(e) => setPaymentAmount(e.target.value)}
                            />
                          </div>
                          <div>
                            <Label htmlFor={`pay-date-${acc.uid}`}>Payment Date</Label>
                            <Input
                              id={`pay-date-${acc.uid}`}
                              type="date"
                              required
                              value={paymentDate}
                              onChange={(e) => setPaymentDate(e.target.value)}
                            />
                          </div>
                          <div className="flex items-center gap-2">
                            <Button type="submit" size="sm" className="flex-1" disabled={submitting}>
                              {submitting ? 'Saving...' : 'Record Payment'}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => setPaymentUid(null)}
                            >
                              Cancel
                            </Button>
                          </div>
                        </form>
                      )}
                    </Card>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
