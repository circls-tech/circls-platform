'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { type FormEvent, Suspense, useEffect, useRef, useState } from 'react';
import { useOrg } from '@/lib/org_context';
import { useCheckInCandidates, useFriendByPhone, useUndoCheckIn, useValidateQrTicket } from '@/lib/api/qr';
import { doorTime, passSummary, undoIsForPicking, undoableCheckIn } from '@/lib/checkin/passes';
import { useMyRole } from '@/lib/api/queries';
import type { QrScanResult, QrScanTicket } from '@/lib/api/types';
import {
  type CheckInCandidate,
  type CheckInCandidateKind,
  type CheckInSubject,
  AWAITING_PAYMENT_NOTICE,
  CHECKOUT_DROPPED_NOTICE,
  NO_PASS_DETAIL,
  NO_PASS_TITLE,
  OUTCOME_META,
  foundByFriend,
  friendNames,
  searchCandidates,
  ticketCount,
  wholePhoneQuery,
} from '@/lib/checkin/candidates';
import { useTimezone } from '@/lib/timezone_context';
import { visitsLabel } from '@/lib/pass_rules';
import { BookingPassPicker } from '@/components/BookingPassPicker';
import { Button, Card, Input } from '@/lib/ui';

const TONE_CLASSES: Record<'green' | 'amber' | 'red', string> = {
  green: 'border-emerald-300 bg-emerald-50 text-emerald-800',
  amber: 'border-amber-300 bg-amber-50 text-amber-800',
  red: 'border-red-300 bg-red-50 text-red-800',
};

const ADMIT_PAUSED =
  'This organisation is suspended: you can look passes up, but not check anyone in. Contact Circls for help.';

function fmt(iso: string, tz: string) {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: tz,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(iso));
}

/** The pass being validated: a scanned or typed code, or a person found by name. */
type Subject = { code: string } | CheckInSubject;

const KIND_LABEL: Record<CheckInCandidateKind, string> = {
  slot: 'Court booking',
  event: 'Event',
  membership: 'Membership',
};

/** What a candidate holds, in one line under their name. */
function holdingLine(c: CheckInCandidate, resolveTz: (natural?: string | null) => string): string {
  const parts = [...c.contacts, c.holding];
  if (c.tickets) parts.push(c.tickets);
  if (c.startsAt) parts.push(doorTime(c.startsAt, resolveTz(c.tz), new Date()));
  // Only an API too old to send the tickets themselves leaves this to say.
  if (!c.passes && c.progress) parts.push(`${c.progress.admitted} of ${c.progress.issued} checked in`);
  return parts.join(' · ');
}

/** How many tickets a match holds, and which can be checked in right now. */
function TicketsLine({ candidate: c, tz }: { candidate: CheckInCandidate; tz: string }) {
  if (!c.passes) return null;
  const { total, parts } = passSummary(c.passes, tz, new Date(), c.bought);
  return (
    <p className="mt-1 text-xs font-medium text-slate-700">
      {total}
      {parts.map((part) => (
        <span key={part.text} className={part.state === 'ready' ? 'text-emerald-700' : 'text-slate-500'}>
          {' · '}
          {part.text}
        </span>
      ))}
    </p>
  );
}

function CheckInInner() {
  const { activeTenantId } = useOrg();
  const tenantId = activeTenantId ?? '';
  const router = useRouter();
  const codeParam = useSearchParams().get('code') ?? '';
  const validate = useValidateQrTicket(tenantId);
  // A suspended organisation can still look passes up, but not admit anyone.
  const { suspended, can } = useMyRole(tenantId);
  const undo = useUndoCheckIn(tenantId);
  /** Who was just un-checked-in, said above the scan card. */
  const [undone, setUndone] = useState<string | null>(null);
  const { resolveTz } = useTimezone();
  const tz = resolveTz();

  const [code, setCode] = useState(codeParam);
  /** What the shown result is for, so a peek can be followed by a check-in. */
  const [subject, setSubject] = useState<Subject | null>(null);
  // Find by name. The index is only loaded once someone types here, not on
  // every scan that lands on this page.
  const [nameQuery, setNameQuery] = useState('');
  const [lookupUsed, setLookupUsed] = useState(false);
  const candidates = useCheckInCandidates(tenantId, lookupUsed);
  // A friend's number is looked up on the server, once typing pauses.
  const phone = wholePhoneQuery(nameQuery);
  const [askedPhone, setAskedPhone] = useState<string | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setAskedPhone(phone), 400);
    return () => clearTimeout(t);
  }, [phone]);
  const friend = useFriendByPhone(tenantId, askedPhone);
  const friendsByPhone = phone !== null && phone === askedPhone ? friend.data : undefined;
  const friendPending = phone !== null && (phone !== askedPhone || friend.isPending);
  /** Who was picked in Find by name — a pass-less pick has no ticket to name them. */
  const [pickedName, setPickedName] = useState<string | null>(null);
  const [result, setResult] = useState<QrScanResult | null>(null);
  /** True when the shown result came from a peek (no scan was spent). */
  const [peeked, setPeeked] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  /** The error came from a pick in Find by name, so it is shown there. */
  const [errByName, setErrByName] = useState(false);
  /** A booking with several tickets, open for picking who is here. */
  const [party, setParty] = useState<{
    bookingId: string;
    name: string;
    /** The zone its times are shown in. */
    tz: string;
    undoing?: boolean;
    /** Found through a friend: the friend's tickets, the only ones ticked. */
    only?: string[];
  } | null>(null);

  /** Asking again whether someone listed as still paying has paid by now. */
  const [asking, setAsking] = useState(false);

  /** Opens a booking with several tickets for picking; false when it has just one. */
  function openParty(c: CheckInCandidate): boolean {
    if (ticketCount(c) < 2 || !('bookingId' in c.subject)) return false;
    setErr(null);
    setUndone(null);
    setParty({
      bookingId: c.subject.bookingId,
      name: c.name,
      tz: resolveTz(c.tz),
      only: foundByFriend(c, nameQuery, friendsByPhone),
    });
    return true;
  }

  async function pick(c: CheckInCandidate, consume: boolean) {
    setPickedName(c.name);
    if (c.awaitingPayment) {
      // The list may be a minute old, and paying takes less. Load it again
      // and go by what it says now, not by what it said when they were found.
      setErr(null);
      setAsking(true);
      const fresh = await candidates.refetch();
      setAsking(false);
      // If the members couldn't be reloaded, let the server answer instead.
      if (!fresh.isError && fresh.data && fresh.data.failed.length === 0) {
        const now = fresh.data.all.find((x) => x.key === c.key);
        if (!now || now.awaitingPayment) {
          setErr(`${c.name} ${now ? AWAITING_PAYMENT_NOTICE : CHECKOUT_DROPPED_NOTICE}`);
          setErrByName(true);
          return;
        }
      }
    }
    void run(c.subject, consume);
  }

  async function run(of: Subject, consume: boolean) {
    const target: Subject = 'code' in of ? { code: of.code.trim() } : of;
    if ('code' in target && !target.code) return;
    setErr(null);
    setUndone(null);
    undo.reset();
    // A new scan or pick replaces a booking left open for picking: two
    // guests on the page at once is how the wrong one gets checked in.
    setParty(null);
    try {
      const res = await validate.mutateAsync({
        ...target,
        ...(consume ? {} : { consume: false }),
      });
      setSubject(target);
      setResult(res);
      setPeeked(!consume);
    } catch (e) {
      setErr((e as Error).message);
      setErrByName(!('code' in target));
    }
  }

  // Auto-validate once when arriving via a scanned QR link (?code=…) — the QR
  // encodes this page's URL, so a phone-camera scan lands here pre-filled.
  const autoRan = useRef(false);
  useEffect(() => {
    if (!codeParam || !tenantId || autoRan.current) return;
    autoRan.current = true;
    // While suspended the scan can only be looked up.
    void run({ code: codeParam }, !suspended);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codeParam, tenantId]);

  function undoLast(ticket: QrScanTicket) {
    // The address still holds the scanned code, and opening it checks the
    // ticket in: a reload would quietly undo the undo.
    if (codeParam) router.replace('/check-in');
    undo.mutate(
      { ticketId: ticket.id, scanCount: ticket.scanCount },
      {
        onSuccess: () => {
          reset();
          setUndone(ticket.customerName ?? ticket.label ?? 'that ticket');
        },
      },
    );
  }

  function reset() {
    undo.reset();
    setUndone(null);
    setResult(null);
    setParty(null);
    setPeeked(false);
    setErr(null);
    setCode('');
    setSubject(null);
    setNameQuery('');
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void run({ code }, true);
  }

  if (!activeTenantId) {
    return <p className="text-sm text-slate-500">Select an organization first.</p>;
  }

  const meta = result ? OUTCOME_META[result.outcome] : null;
  const ticket = result?.ticket ?? null;
  /** The check-in behind the result, when this person may take it back. */
  // A peek that found a good pass checked nobody in, so it has nothing to undo.
  const undoable =
    result && can('events.write') && !(peeked && result.outcome === 'valid')
      ? undoableCheckIn(result)
      : null;
  /** The result is for a person picked by name, not a scanned or typed code. */
  const byName = subject !== null && !('code' in subject);
  /** Which of the party's tickets was the mistake is for staff to say. */
  const pickUndo = result !== null && byName && undoIsForPicking(result);
  const found = searchCandidates(candidates.data?.all ?? [], nameQuery, 20, friendsByPhone);
  const failed = candidates.data?.failed ?? [];

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <div>
        <h1 className="font-[family-name:var(--font-display)] text-2xl font-extrabold tracking-tight text-[#17151D]">Check-in</h1>
        <p className="mt-0.5 text-sm font-semibold text-[#EE5C2B]">
          Validate passes at the door.
        </p>
      </div>

      {undone && !result && (
        <p role="status" className="rounded-[var(--radius)] bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
          Check-in undone for {undone}.
        </p>
      )}

      {!result && (
        <Card
          title="Validate a pass"
          subtitle="Scan a customer's QR with any camera to land here pre-filled, or type the code from under their QR."
        >
          <form onSubmit={onSubmit} className="flex flex-col gap-4">
            <Input
              label="Ticket code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="e.g. 5Gm2P9tXkQ…"
              autoFocus
              autoComplete="off"
            />
            {err && !errByName && <p className="text-sm text-red-600">{err}</p>}
            {suspended && <p className="text-sm text-slate-500">{ADMIT_PAUSED}</p>}
            <div className="flex items-center justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={!code.trim() || validate.isPending}
                onClick={() => void run({ code }, false)}
              >
                Peek (don&apos;t consume)
              </Button>
              <Button
                type="submit"
                size="sm"
                petal="#CDBBF7"
                loading={validate.isPending}
                disabled={!code.trim() || suspended}
              >
                Check in
              </Button>
            </div>
          </form>
        </Card>
      )}

      {party && (
        <Card
          title={party.undoing ? `Undo a check-in for ${party.name}` : `Check in ${party.name}`}
          subtitle={
            party.undoing
              ? 'This booking has several tickets. Click Undo on the one that was checked in by mistake.'
              : party.only?.length
                ? 'This booking has several tickets. Only the friend you searched for is ticked, if their ticket can be used now. Tick anyone else who is here.'
                : 'This booking has several tickets. The ones that can be checked in now are ticked: check them all in, or untick whoever is not here yet.'
          }
        >
          <BookingPassPicker
            tenantId={tenantId}
            bookingId={party.bookingId}
            tz={party.tz}
            blocked={suspended ? ADMIT_PAUSED : null}
            only={party.only}
            onClose={reset}
          />
        </Card>
      )}

      {!result && !party && (
        <Card
          title="Find by name"
          subtitle="No QR to hand? Search today's court bookings, today's event registrations and your active members, then check the person in — you never need their code."
        >
          <div className="flex flex-col gap-3">
            <Input
              label="Name, phone or email"
              type="search"
              value={nameQuery}
              onChange={(e) => {
                setNameQuery(e.target.value);
                if (e.target.value.trim()) setLookupUsed(true);
              }}
              placeholder="e.g. Asha, or 90000 22222"
              autoComplete="off"
            />
            {nameQuery.trim() !== '' && candidates.isPending && (
              <p className="text-sm text-slate-400">Loading today&apos;s bookings…</p>
            )}
            {nameQuery.trim() !== '' && candidates.isError && (
              <p className="text-sm text-red-600">
                Couldn&apos;t load today&apos;s bookings. Check your connection and try again.
              </p>
            )}
            {phone !== null && phone === askedPhone && friend.isError && (
              <p className="text-sm text-amber-700">
                Couldn&apos;t check this number for friends with a shared ticket. Search for the person who booked.
              </p>
            )}
            {nameQuery.trim() !== '' && candidates.data && found.hits.length === 0 && friendPending && (
              <p className="text-sm text-slate-400">Searching…</p>
            )}
            {nameQuery.trim() !== '' && candidates.data && found.hits.length === 0 && !friendPending && (
              <p className="text-sm text-slate-500">
                No one by that name or number has a booking today or an active membership.
              </p>
            )}
            {found.hits.length > 0 && (
              <ul className="divide-y divide-[#f1f5f9] rounded-[var(--radius)] border border-[#e5e7eb]">
                {found.hits.map((c) => (
                  <li key={c.key} className="flex items-center justify-between gap-3 px-3 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-slate-700">
                        {c.name}{' '}
                        <span className="ml-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-500">
                          {KIND_LABEL[c.kind]}
                        </span>
                        {c.awaitingPayment && (
                          <span className="ml-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                            Awaiting payment
                          </span>
                        )}
                      </p>
                      <p className="mt-0.5 text-xs text-slate-500">{holdingLine(c, resolveTz)}</p>
                      <TicketsLine candidate={c} tz={resolveTz(c.tz)} />
                      {'bookingId' in c.subject && friendsByPhone?.has(c.subject.bookingId) && (
                        <p className="mt-0.5 text-xs font-medium text-slate-700">
                          This number belongs to a friend with a shared ticket
                        </p>
                      )}
                      {friendNames(c).length > 0 && (
                        <p className="mt-0.5 text-xs text-slate-500">Shared with {friendNames(c).join(', ')}</p>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={validate.isPending || asking}
                        onClick={() => {
                          // One ticket cannot answer for several: show them all.
                          if (!openParty(c)) void pick(c, false);
                        }}
                      >
                        Peek
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        petal="#CDBBF7"
                        disabled={validate.isPending || asking || suspended}
                        onClick={() => {
                          // Several tickets on one booking: open them, to check in
                          // the whole party or whoever of it is here.
                          if (!openParty(c)) void pick(c, true);
                        }}
                      >
                        {ticketCount(c) > 1 ? 'Check in…' : 'Check in'}
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {found.more > 0 && (
              <p className="text-xs text-slate-500">
                {found.more} more match — keep typing to narrow it down.
              </p>
            )}
            {failed.length > 0 && (
              <p className="text-xs text-amber-700">
                Couldn&apos;t load {failed.join(', ')} — those people won&apos;t appear here.
              </p>
            )}
            {err && errByName && <p className="text-sm text-red-600">{err}</p>}
          </div>
        </Card>
      )}

      {result && meta && (
        <Card>
          <div className="flex flex-col gap-4">
            <div
              className={[
                'rounded-[var(--radius)] border px-4 py-5 text-center',
                TONE_CLASSES[meta.tone],
              ].join(' ')}
            >
              <p className="text-2xl font-semibold">
                {result.outcome === 'not_found' && byName ? NO_PASS_TITLE : meta.title}
              </p>
              <p className="mt-1 text-sm opacity-80">
                {result.outcome === 'valid' && peeked
                  ? 'Peek only — no scan was spent.'
                  : result.outcome === 'not_found' && byName
                    ? NO_PASS_DETAIL
                    : meta.detail}
              </p>
            </div>

            {ticket && (
              <dl className="grid grid-cols-1 gap-y-3 sm:grid-cols-2">
                <div>
                  <dt className="text-xs font-medium uppercase tracking-wide text-[#475569]">
                    Ticket
                  </dt>
                  <dd className="mt-1 text-sm text-slate-700">
                    {ticket.label ?? ticket.itemType}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium uppercase tracking-wide text-[#475569]">
                    Customer
                  </dt>
                  <dd className="mt-1 text-sm text-slate-700">
                    {ticket.customerName ?? <span className="text-slate-400">—</span>}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium uppercase tracking-wide text-[#475569]">
                    Scans
                  </dt>
                  <dd className="mt-1 text-sm text-slate-700">
                    {ticket.multiUse
                      ? `${ticket.scanCount} of ${ticket.maxScans ?? 'unlimited'}`
                      : `Single-use · ${ticket.scanCount === 0 ? 'unscanned' : 'scanned'}`}
                    {ticket.lastScannedAt && (
                      <span className="text-slate-400"> · last {fmt(ticket.lastScannedAt, tz)}</span>
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium uppercase tracking-wide text-[#475569]">
                    Valid ({tz})
                  </dt>
                  <dd className="mt-1 text-sm text-slate-700">
                    {ticket.validFrom ? fmt(ticket.validFrom, tz) : 'From purchase'} →{' '}
                    {ticket.validUntil ? fmt(ticket.validUntil, tz) : 'no expiry'}
                  </dd>
                </div>
                {ticket.pass && (visitsLabel(ticket.pass) || ticket.pass.awaitingStart || ticket.pass.startedNow) && (
                  <div>
                    <dt className="text-xs font-medium uppercase tracking-wide text-[#475569]">
                      Pass
                    </dt>
                    <dd className="mt-1 text-sm text-slate-700">
                      {[
                        visitsLabel(ticket.pass),
                        ticket.pass.startedNow
                          ? `Started now · runs until ${fmt(ticket.pass.endsAt, tz)}`
                          : ticket.pass.awaitingStart
                            ? 'Not started yet — its time begins when you check them in'
                            : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </dd>
                  </div>
                )}
              </dl>
            )}

            {/* The tier's own instruction to the door: an ID to look at, an
                age range. Shown on every scan of that pass, admitted or not. */}
            {ticket?.pass?.doorNote && (
              <p className="rounded-[var(--radius)] border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                <span className="font-semibold">Check at the door:</span> {ticket.pass.doorNote}
              </p>
            )}

            {!ticket && byName && pickedName && (
              <p className="text-sm text-slate-700">
                <span className="text-xs font-medium uppercase tracking-wide text-[#475569]">
                  Customer
                </span>
                <br />
                {pickedName}
              </p>
            )}

            {/* A refused check-in after a peek: say so here, or the green
                "let them in" above would read as if it had counted. */}
            {err && <p className="text-sm text-red-600">Not checked in: {err}</p>}
            {peeked && result.outcome === 'valid' && suspended && (
              <p className="text-sm text-slate-500">{ADMIT_PAUSED}</p>
            )}

            {undo.error && (
              <p role="alert" className="text-sm text-red-600">
                Couldn&apos;t undo the check-in: {(undo.error as Error).message}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[#f1f5f9] pt-4">
              {undoable && (
                <Button
                  variant="secondary"
                  size="sm"
                  loading={undo.isPending}
                  onClick={() => {
                    if (pickUndo && undoable.bookingId) {
                      setParty({
                        bookingId: undoable.bookingId,
                        name: undoable.customerName ?? 'this booking',
                        tz: resolveTz(undoable.tz),
                        undoing: true,
                      });
                      setResult(null);
                    } else {
                      undoLast(undoable);
                    }
                  }}
                >
                  {pickUndo ? 'Undo a check-in…' : 'Undo check-in'}
                </Button>
              )}
              {peeked && result.outcome === 'valid' && !suspended && (
                <Button
                  variant="secondary"
                  loading={validate.isPending}
                  onClick={() => subject && void run(subject, true)}
                >
                  Check in (consume)
                </Button>
              )}
              {/* A scanned ticket is often one of several on a booking: when
                  others are still to come, offer them, so the party behind
                  this guest need not each be scanned. */}
              {ticket?.bookingId && (ticket.bookingPasses?.waiting ?? 0) > 0 && !suspended && (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={undo.isPending}
                  onClick={() => {
                    const bookingId = ticket.bookingId;
                    if (!bookingId) return;
                    setParty({
                      bookingId,
                      name: ticket.customerName ?? 'this booking',
                      tz: resolveTz(ticket.tz),
                    });
                    setResult(null);
                  }}
                >
                  Others on this booking
                </Button>
              )}
              {/* Held while an undo is on its way, so its answer is seen. */}
              <Button size="sm" petal="#CDBBF7" disabled={undo.isPending} onClick={reset}>
                {byName ? 'Next guest' : 'Scan again'}
              </Button>
            </div>
          </div>
        </Card>
      )}
    </div>
  );
}

export default function CheckInPage() {
  // useSearchParams needs a Suspense boundary on a statically-rendered route.
  return (
    <Suspense fallback={null}>
      <CheckInInner />
    </Suspense>
  );
}
