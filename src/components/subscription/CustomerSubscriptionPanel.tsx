import React, { useMemo, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  CreditCard,
  MonitorSmartphone,
  ReceiptText,
  Sparkles,
} from 'lucide-react';
import { useErp } from '../../contexts/ErpContext';
import { erpClient } from '../../services/database/client';
import {
  PLAN_SPLIT_MARKUP,
  resolveSubscriptionPlanPrices,
} from '../../services/admin/provisioning';
import { Button, Card, Input, Label, Select } from '../ui/primitives';
import { formatDateIN, formatINR, round2, todayISO } from '../../utils/format';
import type { SubscriptionCycle } from '../../types';

function daysBetweenISO(fromIso: string, toIso: string): number {
  if (!fromIso || !toIso) return 0;
  const a = new Date(`${fromIso}T00:00:00`);
  const b = new Date(`${toIso}T00:00:00`);
  return Math.ceil((b.getTime() - a.getTime()) / (1000 * 60 * 60 * 24));
}

export function CustomerSubscriptionPanel() {
  const { user, setStateDirectly, updateCurrentUser, notify } = useErp();
  const sub = user?.subscription;

  const [selectedCycle, setSelectedCycle] = useState<SubscriptionCycle>(
    sub?.billingCycle || 'Yearly'
  );
  const [paymentMethod, setPaymentMethod] = useState<string>('UPI');
  const [reference, setReference] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);

  const planPrices = useMemo(() => resolveSubscriptionPlanPrices(sub), [sub]);

  if (!user) return null;

  if (!sub) {
    return (
      <Card className="p-6">
        <h2 className="font-display text-base font-semibold text-[#171717]">
          Subscription &amp; Trial Details
        </h2>
        <p className="text-xs text-[#737373] mt-1">
          No subscription schedule is linked to {user.email}. Platform Administrator accounts do not
          require a customer billing plan.
        </p>
      </Card>
    );
  }

  const today = todayISO();
  const trialDaysLeft = daysBetweenISO(today, sub.trialEndDate);
  const isTrialActive = today >= sub.trialStartDate && today <= sub.trialEndDate;

  const packages: Array<{
    cycle: SubscriptionCycle;
    title: string;
    cadence: string;
    price: number;
    effectiveMonthly: number;
    note: string;
    recommended?: boolean;
  }> = [
    {
      cycle: 'Monthly',
      title: 'Monthly',
      cadence: 'per month',
      price: planPrices.monthly,
      effectiveMonthly: planPrices.monthly,
      note:
        planPrices.yearly > 0
          ? `Includes ₹${PLAN_SPLIT_MARKUP} monthly split convenience charge`
          : 'Billed every month',
    },
    {
      cycle: 'Quarterly',
      title: 'Quarterly',
      cadence: 'per 3 months',
      price: planPrices.quarterly,
      effectiveMonthly: round2(planPrices.quarterly / 3),
      note:
        planPrices.yearly > 0
          ? `Includes ₹${PLAN_SPLIT_MARKUP} quarterly split convenience charge`
          : 'Billed every 3 months',
    },
    {
      cycle: 'Yearly',
      title: 'Yearly',
      cadence: 'per 12 months',
      price: planPrices.yearly,
      effectiveMonthly: round2(planPrices.yearly / 12),
      note:
        planPrices.monthly > 0 && planPrices.yearly > 0
          ? `Save ${formatINR(Math.max(0, round2(planPrices.monthly * 12 - planPrices.yearly)))} vs monthly`
          : 'Best annual value',
      recommended: true,
    },
  ];

  const chosenPrice =
    selectedCycle === 'Yearly'
      ? planPrices.yearly
      : selectedCycle === 'Quarterly'
      ? planPrices.quarterly
      : planPrices.monthly;

  const statusColor =
    sub.status === 'Active'
      ? 'text-[#16A34A]'
      : sub.status === 'Trial'
      ? 'text-[#F57C00]'
      : sub.status === 'Payment Due'
      ? 'text-[#D97706]'
      : 'text-[#DC2626]';

  const handlePlanAction = async (payNow: boolean) => {
    setSubmitting(true);
    try {
      const res = await erpClient.selectCustomerPlan(user.uid, {
        billingCycle: selectedCycle,
        payNow,
        paymentMethod,
        reference,
        email: user.email,
      });
      if (res.state) setStateDirectly(res.state);
      if (res.user) updateCurrentUser(res.user);
      setReference('');
      notify(
        'success',
        payNow
          ? `Payment of ${formatINR(chosenPrice)} recorded. ${selectedCycle} plan is now Active.`
          : `Switched billing package to ${selectedCycle} (${formatINR(chosenPrice)}).`
      );
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const history = sub.paymentHistory || [];

  return (
    <div className="space-y-6">
      {/* Current Account Subscription & Dates Overview */}
      <Card className="p-6">
        <div className="flex flex-wrap items-start justify-between gap-4 pb-5 border-b border-[#E5E7EB]">
          <div>
            <p className="text-xs font-medium text-[#737373]">Dealership Subscription</p>
            <h2 className="font-display text-lg font-bold text-[#171717] mt-0.5">
              {sub.dealershipName} — {sub.planName}
            </h2>
            <p className="text-xs text-[#525252] mt-0.5">
              Account ID: <span className="font-mono">{user.email}</span>
            </p>
          </div>

          <div className="text-left sm:text-right">
            <span className={`text-sm font-semibold ${statusColor}`}>{sub.status}</span>
            <p className="text-xs text-[#737373] mt-0.5">
              Current Cycle: <span className="font-medium text-[#171717]">{sub.billingCycle}</span>
            </p>
            <p className="text-xs text-[#737373] mt-0.5 inline-flex items-center gap-1">
              <MonitorSmartphone className="h-3.5 w-3.5" />
              <span>Allowed Logins: {user.maxConcurrentLogins || 2}</span>
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-5">
          <div className="p-4 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB]">
            <div className="flex items-center gap-1.5 text-xs font-medium text-[#737373]">
              <Calendar className="h-3.5 w-3.5 text-[#F57C00]" />
              <span>Trial Period</span>
            </div>
            <p className="mt-2 text-sm font-semibold text-[#171717] num-cell">
              {formatDateIN(sub.trialStartDate)} – {formatDateIN(sub.trialEndDate)}
            </p>
            <p className="mt-1 text-[11px] text-[#737373]">
              {isTrialActive
                ? `${Math.max(0, trialDaysLeft)} day(s) remaining in trial`
                : today > sub.trialEndDate
                ? 'Trial period ended'
                : 'Scheduled trial window'}
            </p>
          </div>

          <div className="p-4 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB]">
            <div className="flex items-center gap-1.5 text-xs font-medium text-[#737373]">
              <Calendar className="h-3.5 w-3.5 text-[#F57C00]" />
              <span>Payment Period</span>
            </div>
            <p className="mt-2 text-sm font-semibold text-[#171717] num-cell">
              {formatDateIN(sub.paymentPeriodStart)} – {formatDateIN(sub.paymentPeriodEnd)}
            </p>
            <p className="mt-1 text-[11px] text-[#737373]">
              {sub.lastPaymentDate
                ? `Last paid on ${formatDateIN(sub.lastPaymentDate)}`
                : 'No payment recorded yet'}
            </p>
          </div>

          <div className="p-4 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB]">
            <p className="text-xs font-medium text-[#737373]">Current Plan Fee &amp; Paid</p>
            <p className="mt-2 text-lg font-semibold text-[#171717] num-cell">
              {formatINR(sub.planAmount)}
            </p>
            <p className="mt-0.5 text-[11px] text-[#16A34A] num-cell">
              Total Paid: {formatINR(sub.amountPaid)}
            </p>
          </div>

          <div className="p-4 rounded-lg bg-[#F8FAFC] border border-[#E5E7EB]">
            <p className="text-xs font-medium text-[#737373]">Amount Due</p>
            <p
              className={`mt-2 text-lg font-semibold num-cell ${
                sub.amountDue > 0 ? 'text-[#D97706]' : 'text-[#16A34A]'
              }`}
            >
              {sub.amountDue > 0 ? formatINR(sub.amountDue) : '₹0.00 (Paid)'}
            </p>
            <p className="mt-0.5 text-[11px] text-[#737373]">
              {sub.notes ? sub.notes : 'Select a package below to pay or renew'}
            </p>
          </div>
        </div>
      </Card>

      {/* 3-Tier Subscription Package Selector (Monthly / Quarterly / Yearly) */}
      <Card className="p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-base font-semibold text-[#171717]">
              Choose Subscription Package
            </h3>
            <p className="text-xs text-[#737373] mt-0.5">
              Compare Monthly, Quarterly, and Yearly packages configured for your dealership and pay
              directly.
            </p>
          </div>
          {planPrices.yearly > 0 && (
            <span className="text-xs font-medium text-[#525252] num-cell">
              Annual Base Rate: {formatINR(planPrices.yearly)} / yr
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {packages.map((pkg) => {
            const isSelected = selectedCycle === pkg.cycle;
            const isCurrent = sub.billingCycle === pkg.cycle;
            return (
              <button
                key={pkg.cycle}
                type="button"
                onClick={() => setSelectedCycle(pkg.cycle)}
                aria-pressed={isSelected}
                className={`text-left rounded-xl border p-5 transition-colors cursor-pointer ${
                  isSelected
                    ? 'border-[#F57C00] bg-[#FFF7ED]/50 ring-1 ring-[#F57C00]'
                    : 'border-[#E5E7EB] bg-white hover:border-[#CBD5E1]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-display text-sm font-bold text-[#171717]">
                    {pkg.title}
                  </span>
                  {pkg.recommended ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#C2410C]">
                      <Sparkles className="h-3 w-3" />
                      Best Value
                    </span>
                  ) : isCurrent ? (
                    <span className="text-[11px] font-semibold text-[#16A34A]">Current</span>
                  ) : null}
                </div>

                <div className="mt-3">
                  <p className="text-2xl font-bold text-[#171717] num-cell">
                    {formatINR(pkg.price)}
                  </p>
                  <p className="text-xs text-[#737373]">{pkg.cadence}</p>
                </div>

                <p className="mt-3 pt-3 border-t border-[#E5E7EB] text-xs text-[#525252] num-cell">
                  Effective: {formatINR(pkg.effectiveMonthly)} / mo
                </p>
                <p className="mt-1 text-[11px] text-[#737373]">{pkg.note}</p>

                {isSelected && (
                  <div className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-[#F57C00]">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>Selected Package</span>
                  </div>
                )}
              </button>
            );
          })}
        </div>

        {/* Checkout / Payment Confirmation Row */}
        <div className="pt-4 border-t border-[#E5E7EB] grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-3">
            <Label htmlFor="sub-pay-method">Payment Mode</Label>
            <Select
              id="sub-pay-method"
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value)}
            >
              <option value="UPI">UPI</option>
              <option value="Bank Transfer">Bank Transfer / NEFT / IMPS</option>
              <option value="Card">Debit / Credit Card</option>
              <option value="Cash">Cash</option>
            </Select>
          </div>
          <div className="md:col-span-4">
            <Label htmlFor="sub-pay-ref">Transaction / UTR Reference (Optional)</Label>
            <Input
              id="sub-pay-ref"
              value={reference}
              onChange={(e) => setReference(e.target.value)}
            />
          </div>
          <div className="md:col-span-5 flex flex-wrap items-center gap-2">
            <Button
              type="button"
              className="flex-1 h-10"
              disabled={submitting || chosenPrice <= 0}
              onClick={() => handlePlanAction(true)}
            >
              <CreditCard className="h-4 w-4" />
              <span>
                {submitting
                  ? 'Processing...'
                  : `Pay & Activate ${selectedCycle} (${formatINR(chosenPrice)})`}
              </span>
            </Button>
            <Button
              type="button"
              variant="secondary"
              className="h-10"
              disabled={submitting || chosenPrice <= 0}
              onClick={() => handlePlanAction(false)}
            >
              Switch Only
            </Button>
          </div>
        </div>
      </Card>

      {/* Subscription Payment History */}
      <Card className="p-6">
        <div className="flex items-center gap-2 mb-4">
          <ReceiptText className="h-4 w-4 text-[#F57C00]" />
          <h3 className="font-display text-sm font-semibold text-[#171717]">
            Subscription Payment History ({history.length})
          </h3>
        </div>
        {history.length === 0 ? (
          <p className="text-xs text-[#737373] py-4">
            No subscription payments have been recorded yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[#E5E7EB] text-left text-xs text-[#737373]">
                  <th className="py-2 pr-4 font-medium">Date</th>
                  <th className="py-2 pr-4 font-medium">Package</th>
                  <th className="py-2 pr-4 font-medium">Mode</th>
                  <th className="py-2 pr-4 font-medium">Reference</th>
                  <th className="py-2 pr-4 font-medium">Recorded By</th>
                  <th className="py-2 text-right font-medium">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9]">
                {history.map((item) => (
                  <tr key={item.id}>
                    <td className="py-2.5 pr-4 num-cell text-xs text-[#171717]">
                      {formatDateIN(item.date)}
                    </td>
                    <td className="py-2.5 pr-4 text-xs font-medium text-[#171717]">
                      {item.billingCycle}
                    </td>
                    <td className="py-2.5 pr-4 text-xs text-[#525252]">{item.method}</td>
                    <td className="py-2.5 pr-4 text-xs font-mono text-[#737373]">
                      {item.reference || '—'}
                    </td>
                    <td className="py-2.5 pr-4 text-xs text-[#737373]">{item.recordedBy}</td>
                    <td className="py-2.5 text-right text-xs font-semibold text-[#16A34A] num-cell">
                      {formatINR(item.amount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
