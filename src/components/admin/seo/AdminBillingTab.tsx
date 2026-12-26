import React, { useState } from 'react';
import { Loader2, Search } from 'lucide-react';
import { Button } from '../../ui/Button';

interface AdminBillingTabProps {
  billingUsername: string;
  onBillingUsernameChange: (val: string) => void;
  billingCycle: 'monthly' | 'yearly';
  onBillingCycleChange: (cycle: 'monthly' | 'yearly') => void;
  billingLoading: boolean;
  billingError: string | null;
  billingData: any;
  onInspectBilling: (e?: React.FormEvent) => void;
  onReconcileBilling: (
    action: 'activate_paid' | 'grant_grace_period' | 'expire_now' | 'cancel_immediate'
  ) => void;
}

export const AdminBillingTab: React.FC<AdminBillingTabProps> = ({
  billingUsername,
  onBillingUsernameChange,
  billingCycle,
  onBillingCycleChange,
  billingLoading,
  billingError,
  billingData,
  onInspectBilling,
  onReconcileBilling,
}) => {
  const [confirmCancel, setConfirmCancel] = useState(false);

  return (
    <div className="flex flex-col gap-6 max-w-3xl">
      <div>
        <h2 className="text-[16px] font-semibold text-ink">Billing inspector</h2>
        <p className="text-[13px] text-muted mt-0.5">
          Inspect subscription lifecycle state and apply manual reconciliation actions for any creator handle.
        </p>
      </div>

      <form onSubmit={onInspectBilling} className="flex items-center gap-2.5">
        <div className="relative flex-1 min-w-0 max-w-md">
          <Search
            size={14}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-muted pointer-events-none"
          />
          <input
            type="text"
            value={billingUsername}
            onChange={(e) => onBillingUsernameChange(e.target.value)}
            placeholder="Enter creator handle (e.g. maya)"
            aria-label="Username for billing inspection"
            className="w-full h-10 pl-9 pr-3 bg-surface border border-border rounded-[10px] text-[13.5px] text-ink placeholder:text-muted/70 focus-visible:outline-2 focus-visible:outline-ink"
          />
        </div>
        <Button type="submit" variant="primary" size="sm" disabled={billingLoading}>
          {billingLoading ? <Loader2 size={13.5} className="animate-spin" /> : null}
          <span>Inspect</span>
        </Button>
      </form>

      {billingError && (
        <p className="text-[12.5px] text-[#B3261E] font-medium" role="alert">
          {billingError}
        </p>
      )}

      {billingData && (
        <div className="flex flex-col gap-6 pt-2">
          <dl className="border-y border-divider divide-y divide-divider text-[13px]">
            <div className="py-2.5 flex items-center justify-between gap-4">
              <dt className="text-muted">Handle</dt>
              <dd className="font-mono font-medium text-ink">@{billingData.username}</dd>
            </div>
            <div className="py-2.5 flex items-center justify-between gap-4">
              <dt className="text-muted">Plan</dt>
              <dd className="font-medium text-ink">
                {billingData.plan} <span className="text-muted font-normal">({billingData.planSource})</span>
              </dd>
            </div>
            <div className="py-2.5 flex items-center justify-between gap-4">
              <dt className="text-muted">Lifecycle state</dt>
              <dd className="font-mono text-ink">{billingData.lifecycleState}</dd>
            </div>
            {billingData.gracePeriod?.inGracePeriod && (
              <div className="py-2.5 flex items-center justify-between gap-4">
                <dt className="text-muted">Grace period</dt>
                <dd className="text-amber-700 font-medium tabular-nums">
                  {billingData.gracePeriod.daysRemaining}d remaining
                </dd>
              </div>
            )}
          </dl>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={billingCycle}
              onChange={(e) => onBillingCycleChange(e.target.value as 'monthly' | 'yearly')}
              aria-label="Billing cycle for activation"
              className="h-9 px-2.5 bg-surface border border-border rounded-[8px] text-[12.5px] text-ink focus-visible:outline-2 focus-visible:outline-ink"
            >
              <option value="monthly">Monthly</option>
              <option value="yearly">Yearly</option>
            </select>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={billingLoading}
              onClick={() => onReconcileBilling('activate_paid')}
            >
              Activate Pro
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={billingLoading}
              onClick={() => onReconcileBilling('grant_grace_period')}
            >
              Grant 3-day grace
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={billingLoading}
              onClick={() => onReconcileBilling('expire_now')}
            >
              Mark expired
            </Button>
            {confirmCancel ? (
              <span className="inline-flex items-center gap-2 ml-1 text-[12.5px]">
                <button
                  type="button"
                  disabled={billingLoading}
                  onClick={() => {
                    setConfirmCancel(false);
                    onReconcileBilling('cancel_immediate');
                  }}
                  className="font-medium text-[#B3261E] hover:underline cursor-pointer disabled:opacity-50"
                >
                  Confirm cancel
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmCancel(false)}
                  className="text-muted hover:text-ink cursor-pointer"
                >
                  Back
                </button>
              </span>
            ) : (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={billingLoading}
                onClick={() => setConfirmCancel(true)}
              >
                Cancel immediate
              </Button>
            )}
          </div>

          {Array.isArray(billingData.auditLogs) && billingData.auditLogs.length > 0 && (
            <div className="pt-4 border-t border-divider">
              <h3 className="text-[13px] font-semibold text-ink mb-2">
                Audit log ({billingData.auditLogs.length})
              </h3>
              <ul className="divide-y divide-divider text-[12.5px] max-h-60 overflow-y-auto">
                {billingData.auditLogs.slice(0, 12).map((log: any) => (
                  <li key={log.id} className="py-2 flex items-center justify-between gap-3">
                    <span className="text-muted truncate">
                      <span className="font-mono text-ink">{log.actor}</span> · {log.action}: {log.fromState} → {log.toState}
                    </span>
                    <span className="font-mono tabular-nums text-[11.5px] text-muted shrink-0">
                      {String(log.createdAt || '').slice(0, 10)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
