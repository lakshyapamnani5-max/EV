import type {
  AccountSubscription,
  ActiveLoginSession,
  SubscriptionCycle,
  SubscriptionStatus,
  UserAccount,
} from '../../types';
import { round2, todayISO } from '../../utils/format';

export const DEFAULT_MAX_CONCURRENT_LOGINS = 2;
export const MIN_CONCURRENT_LOGINS = 1;
export const MAX_CONCURRENT_LOGINS = 25;

export function sanitizeMaxLogins(value: unknown): number {
  const num = Math.floor(Number(value));
  if (!Number.isFinite(num) || num < MIN_CONCURRENT_LOGINS) return MIN_CONCURRENT_LOGINS;
  if (num > MAX_CONCURRENT_LOGINS) return MAX_CONCURRENT_LOGINS;
  return num;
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
  planAmount: number;
  amountPaid?: number;
  amountDue?: number;
  status?: SubscriptionStatus;
  lastPaymentDate?: string;
  notes?: string;
}): AccountSubscription {
  const planAmount = round2(Math.max(0, Number(input.planAmount) || 0));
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
    billingCycle: input.billingCycle || 'Monthly',
    trialStartDate: input.trialStartDate,
    trialEndDate: input.trialEndDate,
    paymentPeriodStart: input.paymentPeriodStart,
    paymentPeriodEnd: input.paymentPeriodEnd,
    planAmount,
    amountPaid,
    amountDue: computedDue,
    status,
    lastPaymentDate: input.lastPaymentDate || (amountPaid > 0 ? todayISO() : undefined),
    notes: input.notes?.trim() || undefined,
  };
}

export function applySubscriptionPayment(
  subscription: AccountSubscription,
  paymentAmount: number,
  paymentDate = todayISO()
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

  return {
    ...subscription,
    amountPaid: nextPaid,
    amountDue: nextDue,
    lastPaymentDate: paymentDate,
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
