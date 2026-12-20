'use client';

import { useState } from 'react';
import { Badge, Button, Card, type BadgeTone } from '@/lib/ui';
import { useDecideApplications, useEventApplications } from '@/lib/api/events';
import type { ApplicationQuestion, EventApplication, EventApplicationStatus } from '@/lib/api/types';
import {
  filterableQuestions,
  filterApplications,
  type ApplicationFilter,
} from '@/lib/events/applications';

const STATUS: Record<EventApplicationStatus, { label: string; tone: BadgeTone }> = {
  pending: { label: 'Waiting', tone: 'warning' },
  approved: { label: 'Approved', tone: 'success' },
  declined: { label: 'Declined', tone: 'neutral' },
};
const TABS: ApplicationFilter['status'][] = ['pending', 'approved', 'declined', 'all'];

/** Most applications one request may decide (the API's limit). */
const MAX_PER_DECISION = 200;

/**
 * Everyone who applied to attend an invite-only event, with their answers, to
 * approve or decline one by one or together. Approval lets a person book; it
 * books nothing itself. Shown while the event takes applications, and after
 * that for as long as it has any.
 */
export function EventApplications({
  tenantId,
  eventId,
  open,
  live,
  questions,
  canDecide,
  fmt,
}: {
  tenantId: string;
  eventId: string;
  /** The event lets people apply (it may not be live yet). */
  open: boolean;
  /** The event is published, so a decision can still let someone in. */
  live: boolean;
  questions: ApplicationQuestion[];
  canDecide: boolean;
  /** Formats a timestamp in the zone the page shows. */
  fmt: (iso: string) => string;
}) {
  const { data, isLoading, error } = useEventApplications(tenantId, eventId);
  const decide = useDecideApplications(tenantId, eventId);
  const [filter, setFilter] = useState<ApplicationFilter>({ status: 'pending', answers: {} });
  const [picked, setPicked] = useState<Set<string>>(new Set());

  const counts = data?.counts ?? { pending: 0, approved: 0, declined: 0 };
  const total = counts.pending + counts.approved + counts.declined;
  if (!open && total === 0) return null;

  const deciding = canDecide && open && live;
  const shown = filterApplications(data?.rows ?? [], filter);
  // Only rows on screen count as picked, so a filter never hides a choice.
  const chosen = shown.filter((r) => picked.has(r.id));
  const choices = filterableQuestions(questions);

  function change(next: Partial<ApplicationFilter>) {
    setFilter((f) => ({ ...f, ...next }));
    setPicked(new Set());
  }

  function act(rows: EventApplication[], decision: 'approved' | 'declined') {
    const ids = rows
      .filter((r) => r.status !== decision)
      .slice(0, MAX_PER_DECISION)
      .map((r) => r.id);
    if (ids.length === 0) return;
    if (ids.length > 1) {
      const verb = decision === 'approved' ? 'Approve' : 'Decline';
      if (!window.confirm(`${verb} ${ids.length} people? Each of them gets an email.`)) return;
    }
    decide.mutate({ ids, decision }, { onSuccess: () => setPicked(new Set()) });
  }

  return (
    <Card
      title="Applications"
      subtitle="People who applied to attend. Once you approve someone, we email them and they can book their tickets. A spot isn’t held until they do."
    >
      {isLoading ? (
        <p className="text-sm text-slate-400">Loading…</p>
      ) : error ? (
        <p className="text-sm text-red-600">{(error as Error).message}</p>
      ) : total === 0 ? (
        <p className="text-sm text-slate-500">
          {live
            ? 'Nobody has applied yet. Share the event link to get your first applications.'
            : 'People can apply once the event is approved and live.'}
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          {!(open && live) && (
            <p className="text-xs text-slate-500">
              This event isn’t taking applications now, so decisions can’t change.
            </p>
          )}
          <div className="flex flex-wrap items-end gap-3">
            <div className="inline-flex rounded-md border border-slate-200 bg-white p-0.5">
              {TABS.map((t) => (
                <button
                  key={t}
                  type="button"
                  aria-pressed={filter.status === t}
                  onClick={() => change({ status: t })}
                  className={[
                    'rounded px-3 py-1.5 text-sm font-medium transition-colors',
                    filter.status === t
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:text-slate-900',
                  ].join(' ')}
                >
                  {t === 'all' ? 'All' : STATUS[t].label} ({t === 'all' ? total : counts[t]})
                </button>
              ))}
            </div>
            {choices.map((q) => (
              <label
                key={q.label}
                className="flex max-w-56 flex-col gap-1 text-xs font-medium text-[#475569]"
              >
                <span className="truncate" title={q.label}>
                  {q.label}
                </span>
                <select
                  value={filter.answers[q.label] ?? ''}
                  onChange={(e) =>
                    change({ answers: { ...filter.answers, [q.label]: e.target.value } })
                  }
                  className="rounded border border-gray-300 bg-white px-2 py-1.5 text-sm font-normal text-slate-900"
                >
                  <option value="">Any answer</option>
                  {q.options.map((o) => (
                    <option key={o} value={o}>
                      {o}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>

          {deciding && shown.length > 0 && (
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={chosen.length === shown.length}
                  onChange={(e) =>
                    setPicked(e.target.checked ? new Set(shown.map((r) => r.id)) : new Set())
                  }
                />
                Select all {shown.length}
              </label>
              {chosen.length > 0 && (
                <>
                  <Button size="sm" loading={decide.isPending} onClick={() => act(chosen, 'approved')}>
                    Approve {chosen.length}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={decide.isPending}
                    onClick={() => act(chosen, 'declined')}
                  >
                    Decline {chosen.length}
                  </Button>
                </>
              )}
            </div>
          )}
          {decide.error && (
            <p className="text-sm text-red-600">{(decide.error as Error).message}</p>
          )}

          {shown.length === 0 ? (
            <p className="text-sm text-slate-500">No applications match.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-[#f1f5f9]">
              {shown.map((r) => (
                <li key={r.id} className="flex flex-wrap items-start gap-3 py-3">
                  {deciding && (
                    <input
                      type="checkbox"
                      className="mt-1"
                      aria-label={`Select ${r.name ?? 'applicant'}`}
                      checked={picked.has(r.id)}
                      onChange={(e) =>
                        setPicked((p) => {
                          const next = new Set(p);
                          if (e.target.checked) next.add(r.id);
                          else next.delete(r.id);
                          return next;
                        })
                      }
                    />
                  )}
                  <div className="min-w-0 flex-1 basis-60">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-slate-900">
                      {r.name ?? 'No name given'}
                      <Badge tone={STATUS[r.status].tone} label={STATUS[r.status].label} />
                      {r.booked && <Badge tone="booked" label="Booked" />}
                    </p>
                    <p className="mt-0.5 break-words text-xs text-slate-500">
                      {[r.email, r.phone, `applied ${fmt(r.createdAt)}`].filter(Boolean).join(' · ')}
                    </p>
                    {r.answers.length > 0 && (
                      <dl className="mt-2 flex flex-col gap-1.5">
                        {r.answers.map((a) => (
                          <div key={a.questionId}>
                            <dt className="text-xs text-slate-500">{a.label}</dt>
                            <dd className="whitespace-pre-line break-words text-sm text-slate-800">
                              {a.answer}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    )}
                  </div>
                  {deciding && (
                    <div className="flex gap-2">
                      {r.status !== 'approved' && (
                        <Button
                          size="sm"
                          disabled={decide.isPending}
                          onClick={() => act([r], 'approved')}
                        >
                          Approve
                        </Button>
                      )}
                      {r.status !== 'declined' && (
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={decide.isPending}
                          onClick={() => act([r], 'declined')}
                        >
                          Decline
                        </Button>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Card>
  );
}
