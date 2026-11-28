import type {
  AccountSubscription,
  ActiveLoginSession,
  SubscriptionCycle,
  SubscriptionPaymentRecord,
  SubscriptionStatus,
  UserAccount,
} from '../../types';
import { generateId, round2, todayISO } from '../../utils/format';

export const DEFAULT_MAX_CONCURRENT_LOGINS = 2;
export const MIN_CONCURRENT_LOGINS = 1;
export const MAX_CONCURRENT_LOGINS = 25;
export const PLAN_SPLIT_MARKUP = 500;

export interface SubscriptionPlanPricing {
  yearly: number;
  quarterly: number;
  monthly: number;
}

export function sanitizeMaxLogins(value: unknown): number {
  const num = Math.floor(Number(value));
  if (!Number.isFinite(num) || num < MIN_CONCURRENT_LOGINS) return MIN_CONCURRENT_LOGINS;
  if (num > MAX_CONCURRENT_LOGINS) return MAX_CONCURRENT_LOGINS;
  return num;
}

/**
 * Automatically derives Quarterly and Monthly subscription package prices from an
 * Admin-supplied Yearly base price by dividing and adding ₹500 (not exact division).
 * Example: ₹8,500 / yr -> Quarterly = Math.round(8500 / 4) + 500 = ₹2,625;
 *                         Monthly   = Math.round(8500 / 12) + 500 = ₹1,208.
 */
export function calculateSubscriptionPlans(
  yearlyPrice: number,
  markup = PLAN_SPLIT_MARKUP
): SubscriptionPlanPricing {
  const yearly = round2(Math.max(0, Number(yearlyPrice) || 0));
  if (yearly <= 0) {
    return { yearly: 0, quarterly: 0, monthly: 0 };
  }
  const safeMarkup = Math.max(0, Number(markup) || 0);
  const quarterly = round2(Math.round(yearly / 4) + safeMarkup);
  const monthly = round2(Math.round(yearly / 12) + safeMarkup);
  return { yearly, quarterly, monthly };
}

export function getPriceForCycle(
  plans: SubscriptionPlanPricing,
  cycle: SubscriptionCycle
): number {
  if (cycle === 'Yearly') return plans.yearly;
  if (cycle === 'Quarterly') return plans.quarterly;
  return plans.monthly;
}

export function resolveSubscriptionPlanPrices(
  subscription?: AccountSubscription
): SubscriptionPlanPricing {
  if (!subscription) return { yearly: 0, quarterly: 0, monthly: 0 };

  if (subscription.yearlyPrice && subscription.yearlyPrice > 0) {
    const derived = calculateSubscriptionPlans(subscription.yearlyPrice);
    return {
      yearly: round2(subscription.yearlyPrice),
      quarterly:
        subscription.quarterlyPrice && subscription.quarterlyPrice > 0
          ? round2(subscription.quarterlyPrice)
          : derived.quarterly,
      monthly:
        subscription.monthlyPrice && subscription.monthlyPrice > 0
          ? round2(subscription.monthlyPrice)
          : derived.monthly,
    };
  }

  // Fallback for legacy accounts provisioned before yearlyPrice was explicitly set
  const baseAmt = Math.max(0, Number(subscription.planAmount) || 0);
  if (baseAmt <= 0) return { yearly: 0, quarterly: 0, monthly: 0 };

  if (subscription.billingCycle === 'Yearly') {
    return calculateSubscriptionPlans(baseAmt);
  }
  if (subscription.billingCycle === 'Quarterly') {
    const inferredYearly = round2(baseAmt * 4);
    const derived = calculateSubscriptionPlans(inferredYearly);
    return { ...derived, quarterly: round2(baseAmt) };
  }
  const inferredYearly = round2(baseAmt * 12);
  const derived = calculateSubscriptionPlans(inferredYearly);
  return { ...derived, monthly: round2(baseAmt) };
}

export function addMonthsISO(baseIso: string, months: number): string {
  const parts = (baseIso || todayISO()).split('-').map(Number);
  const year = parts[0] || new Date().getFullYear();
  const month = (parts[1] || 1) - 1;
  const day = parts[2] || 1;
  const d = new Date(year, month + months, day);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

export function deriveSubscriptionStatus(params: {
  requestedStatus?: SubscriptionStatus;
  trialStartDate: string;
  trialEndDate: string;
  paymentPeriodStart: string;
  paymentPeriodEnd: string;
  amountDue: number;
  asOfDate?: string;
}): SubscriptionStatus {
  if (params.requestedStatus === 'Suspended') return 'Suspended';
  const today = params.asOfDate || todayISO();

  if (params.trialEndDate && today <= params.trialEndDate && params.trialStartDate && today >= params.trialStartDate) {
    if (params.requestedStatus === 'Active' && params.amountDue <= 0.01) return 'Active';
    return 'Trial';
  }
  if (params.paymentPeriodEnd && today > params.paymentPeriodEnd && params.amountDue > 0.01) {
    return 'Expired';
  }
  if (params.amountDue > 0.01) {
    return 'Payment Due';
  }
  return 'Active';
}

export function buildAccountSubscription(input: {
  dealershipName: string;
  planName?: string;
  billingCycle?: SubscriptionCycle;
  trialStartDate: string;
  trialEndDate: string;
  paymentPeriodStart: string;
  paymentPeriodEnd: string;
  yearlyPrice?: number;
  quarterlyPrice?: number;
  monthlyPrice?: number;
  planAmount?: number;
  amountPaid?: number;
  amountDue?: number;
  status?: SubscriptionStatus;
  lastPaymentDate?: string;
  paymentHistory?: SubscriptionPaymentRecord[];
  notes?: string;
}): AccountSubscription {
  const billingCycle: SubscriptionCycle = input.billingCycle || 'Monthly';
  const rawYearly = Number(input.yearlyPrice);
  const hasYearly = Number.isFinite(rawYearly) && rawYearly > 0;
  const computedPlans = hasYearly ? calculateSubscriptionPlans(rawYearly) : null;

  const yearlyPrice = computedPlans ? computedPlans.yearly : undefined;
  const quarterlyPrice = computedPlans
    ? input.quarterlyPrice && Number(input.quarterlyPrice) > 0
      ? round2(Number(input.quarterlyPrice))
      : computedPlans.quarterly
    : undefined;
  const monthlyPrice = computedPlans
    ? input.monthlyPrice && Number(input.monthlyPrice) > 0
      ? round2(Number(input.monthlyPrice))
      : computedPlans.monthly
    : undefined;

  const fallbackPlanAmt = computedPlans
    ? getPriceForCycle(
        {
          yearly: yearlyPrice || 0,
          quarterly: quarterlyPrice || 0,
          monthly: monthlyPrice || 0,
        },
        billingCycle
      )
    : 0;

  const suppliedPlanAmount =
    input.planAmount !== undefined && input.planAmount !== null && !Number.isNaN(Number(input.planAmount))
      ? round2(Math.max(0, Number(input.planAmount)))
      : fallbackPlanAmt;

  const planAmount = suppliedPlanAmount > 0 ? suppliedPlanAmount : fallbackPlanAmt;
  const amountPaid = round2(Math.max(0, Number(input.amountPaid) || 0));
  const computedDue =
    input.amountDue !== undefined && input.amountDue !== null && !Number.isNaN(Number(input.amountDue))
      ? round2(Math.max(0, Number(input.amountDue)))
      : round2(Math.max(0, planAmount - amountPaid));

  if (input.trialStartDate && input.trialEndDate && input.trialEndDate < input.trialStartDate) {
    throw new Error('Trial end date cannot be earlier than trial start date.');
  }
  if (
    input.paymentPeriodStart &&
    input.paymentPeriodEnd &&
    input.paymentPeriodEnd < input.paymentPeriodStart
  ) {
    throw new Error('Payment period end date cannot be earlier than payment period start date.');
  }

  const status = deriveSubscriptionStatus({
    requestedStatus: input.status,
    trialStartDate: input.trialStartDate,
    trialEndDate: input.trialEndDate,
    paymentPeriodStart: input.paymentPeriodStart,
    paymentPeriodEnd: input.paymentPeriodEnd,
    amountDue: computedDue,
  });

  return {
    dealershipName: input.dealershipName.trim() || 'Dealership Account',
    planName: (input.planName || 'Standard EV ERP').trim(),
    billingCycle,
    trialStartDate: input.trialStartDate,
    trialEndDate: input.trialEndDate,
    paymentPeriodStart: input.paymentPeriodStart,
    paymentPeriodEnd: input.paymentPeriodEnd,
    yearlyPrice,
    quarterlyPrice,
    monthlyPrice,
    planAmount,
    amountPaid,
    amountDue: computedDue,
    status,
    lastPaymentDate: input.lastPaymentDate || (amountPaid > 0 ? todayISO() : undefined),
    paymentHistory: Array.isArray(input.paymentHistory) ? input.paymentHistory : [],
    notes: input.notes?.trim() || undefined,
  };
}

export function applySubscriptionPayment(
  subscription: AccountSubscription,
  paymentAmount: number,
  paymentDate = todayISO(),
  meta?: { method?: string; reference?: string; recordedBy?: string }
): AccountSubscription {
  const amt = round2(Number(paymentAmount));
  if (!Number.isFinite(amt) || amt <= 0) {
    throw new Error('Payment amount must be greater than zero.');
  }
  const nextPaid = round2(subscription.amountPaid + amt);
  const nextDue = round2(Math.max(0, subscription.amountDue - amt));
  const nextStatus = deriveSubscriptionStatus({
    requestedStatus: subscription.status === 'Suspended' ? 'Active' : subscription.status,
    trialStartDate: subscription.trialStartDate,
    trialEndDate: subscription.trialEndDate,
    paymentPeriodStart: subscription.paymentPeriodStart,
    paymentPeriodEnd: subscription.paymentPeriodEnd,
    amountDue: nextDue,
    asOfDate: paymentDate,
  });

  const entry: SubscriptionPaymentRecord = {
    id: generateId('subpay'),
    date: paymentDate,
    amount: amt,
    billingCycle: subscription.billingCycle,
    method: meta?.method || 'Admin Recorded',
    reference: meta?.reference?.trim() || undefined,
    recordedBy: meta?.recordedBy || 'Admin',
  };

  return {
    ...subscription,
    amountPaid: nextPaid,
    amountDue: nextDue,
    lastPaymentDate: paymentDate,
    status: nextStatus,
    paymentHistory: [entry, ...(subscription.paymentHistory || [])],
  };
}

export function selectCustomerSubscriptionPlan(
  subscription: AccountSubscription,
  cycle: SubscriptionCycle,
  options?: {
    payNow?: boolean;
    paymentMethod?: string;
    reference?: string;
    paymentDate?: string;
    recordedBy?: string;
  }
): AccountSubscription {
  const plans = resolveSubscriptionPlanPrices(subscription);
  const selectedPrice = getPriceForCycle(plans, cycle);
  if (selectedPrice <= 0) {
    throw new Error('Subscription pricing has not been configured by the administrator yet.');
  }

  const paymentDate = options?.paymentDate || todayISO();
  const monthsToAdd = cycle === 'Yearly' ? 12 : cycle === 'Quarterly' ? 3 : 1;
  const periodStart = options?.payNow ? paymentDate : subscription.paymentPeriodStart || paymentDate;
  const periodEnd = addMonthsISO(periodStart, monthsToAdd);

  if (options?.payNow) {
    const entry: SubscriptionPaymentRecord = {
      id: generateId('subpay'),
      date: paymentDate,
      amount: selectedPrice,
      billingCycle: cycle,
      method: options.paymentMethod || 'UPI',
      reference: options.reference?.trim() || undefined,
      recordedBy: options.recordedBy || 'Customer',
    };

    return {
      ...subscription,
      billingCycle: cycle,
      yearlyPrice: plans.yearly,
      quarterlyPrice: plans.quarterly,
      monthlyPrice: plans.monthly,
      planAmount: selectedPrice,
      paymentPeriodStart: periodStart,
      paymentPeriodEnd: periodEnd,
      amountPaid: round2((subscription.amountPaid || 0) + selectedPrice),
      amountDue: 0,
      lastPaymentDate: paymentDate,
      status: 'Active',
      paymentHistory: [entry, ...(subscription.paymentHistory || [])],
    };
  }

  const nextStatus = deriveSubscriptionStatus({
    requestedStatus: subscription.status === 'Suspended' ? 'Suspended' : undefined,
    trialStartDate: subscription.trialStartDate,
    trialEndDate: subscription.trialEndDate,
    paymentPeriodStart: periodStart,
    paymentPeriodEnd: periodEnd,
    amountDue: selectedPrice,
    asOfDate: paymentDate,
  });

  return {
    ...subscription,
    billingCycle: cycle,
    yearlyPrice: plans.yearly,
    quarterlyPrice: plans.quarterly,
    monthlyPrice: plans.monthly,
    planAmount: selectedPrice,
    paymentPeriodStart: periodStart,
    paymentPeriodEnd: periodEnd,
    amountDue: selectedPrice,
    status: nextStatus,
  };
}

export function evaluateLoginAllowance(params: {
  user: UserAccount;
  activeSessions: ActiveLoginSession[];
  asOfDate?: string;
}): { allowed: boolean; reason?: string; maxAllowed: number; activeCount: number } {
  const { user, activeSessions } = params;
  const maxAllowed = sanitizeMaxLogins(user.maxConcurrentLogins || DEFAULT_MAX_CONCURRENT_LOGINS);
  const activeCount = activeSessions.length;

  if (user.status !== 'active') {
    return {
      allowed: false,
      reason: 'This account is deactivated. Contact the platform administrator.',
      maxAllowed,
      activeCount,
    };
  }

  if (user.subscription?.status === 'Suspended') {
    return {
      allowed: false,
      reason: 'This account is suspended due to billing or admin hold. Contact the administrator.',
      maxAllowed,
      activeCount,
    };
  }

  if (activeCount >= maxAllowed) {
    return {
      allowed: false,
      reason: `Maximum active login limit reached (${activeCount}/${maxAllowed} active devices for this ID). Sign out from another device or ask Admin to increase your login limit.`,
      maxAllowed,
      activeCount,
    };
  }

  return { allowed: true, maxAllowed, activeCount };
}

const UPI_VPA_REGEX = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$/;

export function validateUpiId(rawUpiId: string): string {
  const cleaned = String(rawUpiId || '').trim().toLowerCase();
  if (!UPI_VPA_REGEX.test(cleaned)) {
    throw new Error('Please enter a valid UPI ID (for example: name@okaxis or merchant@ybl).');
  }
  return cleaned;
}

export function buildUpiPaymentUri(params: {
  upiId: string;
  payeeName: string;
  amount: number;
  note?: string;
}): string {
  const pa = validateUpiId(params.upiId);
  const amt = round2(Number(params.amount));
  if (!Number.isFinite(amt) || amt <= 0) {
    throw new Error('Payment amount must be greater than zero.');
  }
  const pn = (params.payeeName || 'Drona EV ERP').trim().slice(0, 60);
  const tn = (params.note || 'EV ERP Subscription').trim().slice(0, 80);
  const query = new URLSearchParams({
    pa,
    pn,
    am: amt.toFixed(2),
    cu: 'INR',
    tn,
  });
  return `upi://pay?${query.toString()}`;
}

export function createSubscriptionPaymentRequest(params: {
  uid: string;
  email: string;
  subscription: AccountSubscription;
  billingCycle: SubscriptionCycle;
  upiId: string;
  utrReference: string;
  paymentMethod?: string;
  submittedDate?: string;
}): import('../../types').SubscriptionPaymentRequest {
  const plans = resolveSubscriptionPlanPrices(params.subscription);
  const amount = getPriceForCycle(plans, params.billingCycle);
  if (amount <= 0) {
    throw new Error('Subscription package pricing has not been configured by the administrator yet.');
  }

  const utr = String(params.utrReference || '').trim();
  if (utr.length < 4) {
    throw new Error('Please enter a valid UPI Transaction ID / UTR reference (min 4 characters).');
  }

  const upiId = validateUpiId(params.upiId);
  return {
    id: generateId('payreq'),
    uid: params.uid,
    email: params.email.trim().toLowerCase(),
    dealershipName: params.subscription.dealershipName || params.email,
    billingCycle: params.billingCycle,
    amount,
    upiId,
    utrReference: utr,
    paymentMethod: params.paymentMethod || 'UPI QR',
    submittedAt: Date.now(),
    submittedDate: params.submittedDate || todayISO(),
    status: 'Pending',
  };
}

export function approveSubscriptionPaymentRequest(
  subscription: AccountSubscription,
  request: import('../../types').SubscriptionPaymentRequest,
  reviewerEmail: string,
  approvalDate = todayISO()
): {
  subscription: AccountSubscription;
  request: import('../../types').SubscriptionPaymentRequest;
} {
  if (request.status !== 'Pending') {
    throw new Error(`This payment request is already ${request.status.toLowerCase()}.`);
  }

  const activatedSubscription = selectCustomerSubscriptionPlan(
    subscription,
    request.billingCycle,
    {
      payNow: true,
      paymentMethod: request.paymentMethod || 'UPI QR',
      reference: request.utrReference,
      paymentDate: approvalDate,
      recordedBy: `Approved by ${reviewerEmail}`,
    }
  );

  return {
    subscription: activatedSubscription,
    request: {
      ...request,
      status: 'Approved',
      reviewedAt: Date.now(),
      reviewedBy: reviewerEmail,
    },
  };
}

export function rejectSubscriptionPaymentRequest(
  request: import('../../types').SubscriptionPaymentRequest,
  reviewerEmail: string,
  reason?: string
): import('../../types').SubscriptionPaymentRequest {
  if (request.status !== 'Pending') {
    throw new Error(`This payment request is already ${request.status.toLowerCase()}.`);
  }
  return {
    ...request,
    status: 'Rejected',
    reviewedAt: Date.now(),
    reviewedBy: reviewerEmail,
    rejectionReason: reason?.trim() || 'Payment could not be verified by administrator.',
  };
}

