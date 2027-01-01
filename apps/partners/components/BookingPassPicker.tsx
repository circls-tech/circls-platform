'use client';

import { useState } from 'react';
import { useMyRole } from '@/lib/api/queries';
import { useBookingPasses, useCheckInPasses, useUndoCheckIn } from '@/lib/api/qr';
import type { BookingPass } from '@/lib/api/types';
import {
  type PassCheckIn,
  type PassState,
  checkInButtonLabel,
  checkInSummary,
  defaultSelection,
  isWaiting,
  passName,
  passState,
  passStateLabel,
  sharedWithLabel,
} from '@/lib/checkin/passes';
import { Badge, type BadgeTone, Button } from '@/lib/ui';

const STATE_TONE: Record<PassState, BadgeTone> = {
  ready: 'open',
  not_open: 'warning',
  expired: 'danger',
  in: 'success',
  reentry: 'success',
};

/**
 * The tickets one booking holds, to check in together or a few at a time: a
 * party of three may arrive as three, or as two with one still parking. Every
 * ticket that is good right now starts ticked, so the common case is one click
 * ("Check in all 3"); untick whoever is not here yet. One that is not open yet
 * or has expired says so and starts unticked. It can still be ticked, since the
 * server decides and this device's clock may be off. So can a multi-use ticket
 * that is in and has scans left, to let its guest back in. After a round the rest
 * are left unticked. An Owner or Manager can also undo a check-in made by
 * mistake here. Used on an event's Registered table and on the Check-in
 * page.
 */
export function BookingPassPicker({
  tenantId,
  bookingId,
  tz,
  blocked,
  only,
  onClose,
}: {
  tenantId: string;
  bookingId: string;
  tz: string;
  /** Why nobody can be checked in right now (a suspended organisation). */
  blocked?: string | null;
  /** Start with just these ticked: the tickets of the friend staff looked up. */
  only?: string[];
  onClose: () => void;
}) {
  const passes = useBookingPasses(tenantId, bookingId);
  const checkIn = useCheckInPasses(tenantId);
  const undo = useUndoCheckIn(tenantId);
  const { can } = useMyRole(tenantId);
  const canUndo = can('events.write');
  /** null = the default: everyone who can be checked in now. */
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [last, setLast] = useState<PassCheckIn[] | null>(null);
  /** What the last undo came to. */
  const [undone, setUndone] = useState<{ name: string; error?: string } | null>(null);

  const rows = passes.data ?? [];
  const waiting = rows.filter(isWaiting);
  const now = new Date();
  const selected = picked ?? new Set(defaultSelection(rows, now, only));
  const noneReady = waiting.length > 0 && !waiting.some((p) => passState(p, now) === 'ready');
  const reentry = rows.filter((p) => passState(p, now) === 'reentry');
  const back = reentry.filter((p) => selected.has(p.id));
  const chosen = [...waiting.filter((p) => selected.has(p.id)), ...back];
  // "2 of 3" counts those still to come, so it can't include someone coming back.
  const label = checkInButtonLabel(chosen.length, back.length > 0 ? 0 : waiting.length);
  const nameOf = (ticketId: string) => {
    const i = rows.findIndex((p) => p.id === ticketId);
    return i >= 0 ? passName(rows[i]!, i) : 'A ticket';
  };
  const summary = last ? checkInSummary(last, nameOf) : null;

  function toggle(id: string) {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setPicked(next);
  }

  async function submit() {
    if (chosen.length === 0) return;
    setLast(null);
    setUndone(null);
    const results = await checkIn.mutateAsync(chosen.map((p) => p.id));
    setLast(results);
    // The list reloads with nobody ticked. Whoever was left out was left out
    // on purpose, so the next one has to be a deliberate tick — not a second
    // click on a button that has not moved.
    setPicked(new Set());
  }

  function undoPass(p: BookingPass, name: string) {
    setLast(null);
    setUndone(null);
    // Nobody is ticked afterwards: checking the same guest straight back in
    // would repeat the mistake.
    setPicked((now) => now ?? new Set());
    undo.mutate(
      { ticketId: p.id, scanCount: p.scanCount },
      {
        onSuccess: () => setUndone({ name }),
        onError: (e) => setUndone({ name, error: (e as Error).message }),
      },
    );
  }

  return (
    // Capped in width: inside a wide table it would otherwise stretch past
    // the visible part and hide each ticket's state.
    <div className="flex max-w-xl flex-col gap-3 rounded-[var(--radius)] border border-[#e5e7eb] bg-slate-50 p-3">
      {passes.isPending && <p className="text-sm text-slate-400">Loading tickets…</p>}
      {passes.isError && (
        <p role="alert" className="text-sm text-red-600">
          Couldn&apos;t load this booking&apos;s tickets. Check your connection and try again.
        </p>
      )}
      {passes.data && rows.length === 0 && (
        <p className="text-sm text-slate-500">No QR pass was issued for this booking, so there is nothing to check in.</p>
      )}

      {rows.length > 0 && (
        <ul className="divide-y divide-[#f1f5f9] rounded-[var(--radius)] border border-[#e5e7eb] bg-white">
          {rows.map((p, i) => {
            const open = isWaiting(p);
            const canTick = open || passState(p, now) === 'reentry';
            return (
              <li key={p.id} className="flex items-center">
                <label
                  className={`flex min-w-0 flex-1 items-center gap-3 px-3 py-2 text-sm ${canTick && !blocked ? 'cursor-pointer' : 'cursor-default'}`}
                >
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-[#EE5C2B]"
                    aria-label={`Check in ${passName(p, i)}`}
                    checked={canTick && selected.has(p.id)}
                    disabled={!canTick || Boolean(blocked) || checkIn.isPending || undo.isPending}
                    onChange={() => toggle(p.id)}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-slate-700">{passName(p, i)}</span>
                    {sharedWithLabel(p) && (
                      <span className="block truncate text-xs text-slate-500">{sharedWithLabel(p)}</span>
                    )}
                  </span>
                  <Badge
                    className="shrink-0"
                    tone={STATE_TONE[passState(p, now)]}
                    label={passStateLabel(p, tz, now)}
                  />
                </label>
                {!open && canUndo && (
                  <span className="pr-3">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      aria-label={`Undo check-in of ${passName(p, i)}`}
                      loading={undo.isPending && undo.variables?.ticketId === p.id}
                      disabled={undo.isPending || checkIn.isPending}
                      onClick={() => undoPass(p, passName(p, i))}
                    >
                      Undo
                    </Button>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {summary && summary.admitted > 0 && (
        <p className="rounded-[var(--radius)] bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
          Checked in {summary.admitted} {summary.admitted === 1 ? 'ticket' : 'tickets'}.
        </p>
      )}
      {undone && !undone.error && (
        <p role="status" className="rounded-[var(--radius)] bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
          Check-in undone for {undone.name}.
        </p>
      )}
      {undone?.error && (
        <p role="alert" className="rounded-[var(--radius)] bg-red-50 px-3 py-2 text-sm text-red-600">
          Couldn&apos;t undo the check-in for {undone.name}: {undone.error}
        </p>
      )}
      {summary && summary.problems.length > 0 && (
        <div role="alert" className="rounded-[var(--radius)] bg-red-50 px-3 py-2 text-sm text-red-600">
          Not checked in:
          <ul className="ml-4 list-disc">
            {summary.problems.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
      {noneReady && (
        <p className="text-sm text-slate-500">None of the tickets still to come can be checked in right now.</p>
      )}
      {blocked && <p className="text-sm text-slate-500">{blocked}</p>}

      <div className="flex flex-wrap items-center gap-2">
        {waiting.length + reentry.length > 0 && (
          <Button
            type="button"
            size="sm"
            petal="#CDBBF7"
            disabled={!label || Boolean(blocked) || undo.isPending}
            loading={checkIn.isPending}
            onClick={() => void submit()}
          >
            {label ?? 'Tick who is here'}
          </Button>
        )}
        {passes.data && rows.length > 0 && waiting.length === 0 && (
          <span className="text-sm text-slate-500">Everyone on this booking is checked in.</span>
        )}
        <Button type="button" variant="secondary" size="sm" disabled={checkIn.isPending} onClick={onClose}>
          {waiting.length === 0 ? 'Done' : 'Close'}
        </Button>
      </div>
    </div>
  );
}
