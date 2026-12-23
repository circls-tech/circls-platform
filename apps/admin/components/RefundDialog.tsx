'use client';

import { useEffect, useRef, useState } from 'react';
import { ApiError } from '@/lib/api/client';
import { useAdminRefundBooking, useAdminRefundPreview } from '@/lib/api/queries';
import { type CurrencyCode, formatTotal } from '@/lib/money';

/** The Refund control on a row of customers. */
export function RefundButton({
  onClick,
  label = 'Refund',
}: {
  onClick: () => void;
  label?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="whitespace-nowrap rounded-md border border-red-200 bg-white px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
    >
      {label}
    </button>
  );
}

/**
 * Refund one customer in full and cancel what they bought. Works whether or
 * not the money has been paid out to the partner, and says so when it has.
 */
export function RefundDialog({
  bookingId,
  who,
  effect,
  currency,
  onClose,
  onDone,
}: {
  bookingId: string;
  who: string;
  /** What refunding ends besides the payment, as a sentence. */
  effect: string;
  currency: CurrencyCode;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState('');
  const preview = useAdminRefundPreview(bookingId);
  const refund = useAdminRefundBooking();

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!reason.trim() || !preview.data || refund.isPending) return;
    refund.mutate(
      { bookingId, reason: reason.trim() },
      {
        onSuccess: (r) =>
          onDone(
            r.refundPaise > 0
              ? `Refunded ${formatTotal(r.refundPaise, currency)} to ${who}.`
              : `Cancelled ${who}. There was nothing to refund.`,
          ),
      },
    );
  }

  const failure = refund.error ?? preview.error;
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-label={`Refund ${who}`}
      className="mx-auto mt-24 w-[min(30rem,95vw)] rounded-lg border border-slate-200 p-5 shadow-xl backdrop:bg-slate-900/40"
    >
      <form onSubmit={submit} className="space-y-3">
        <h3 className="text-base font-semibold text-slate-900">Refund {who}</h3>
        <p className="text-sm text-slate-600">
          {preview.data
            ? preview.data.refundPaise > 0
              ? `${formatTotal(preview.data.refundPaise, currency)} goes back to the customer. ${effect} This can’t be undone.`
              : `There is nothing left to refund. ${effect}`
            : preview.isError
              ? 'Couldn’t work out the refund.'
              : 'Working out the refund…'}
        </p>
        {preview.data?.paidOut && (
          <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            This money has already been paid out to the partner. Circls funds the refund now, and it
            is deducted from the partner’s next payout.
          </p>
        )}
        <label className="block text-sm font-medium text-slate-700">
          Reason
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={500}
            required
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-normal"
          />
        </label>
        {failure && (
          <p className="text-sm text-red-600">
            {failure instanceof ApiError ? failure.message : 'Something went wrong.'}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => ref.current?.close()}
            className="rounded-md border border-slate-200 px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-50"
          >
            Back
          </button>
          <button
            type="submit"
            disabled={!reason.trim() || !preview.data || refund.isPending}
            className="rounded-md bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {refund.isPending ? 'Refunding…' : 'Refund'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
