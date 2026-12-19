'use client';

import { Input } from '@/lib/ui';
import type { EventQuestionInput } from '@/lib/api/events';
import type { ApplicationQuestion, EventEntryMode, EventVisibility } from '@/lib/api/types';
import {
  hasChoiceQuestionWithoutOptions,
  questionDraftFromApi,
  questionsToPayload,
  type QuestionDraft,
} from '@/lib/events/questions';
import { EventQuestionsEditor, type QuestionsCopy } from './EventQuestionsEditor';

/**
 * Event visibility control: who can find and enter the event on circls.app.
 * Draft value = the chosen visibility plus, for an invite-only event
 * (`access_code`), how people get in: a code to share, or applying with
 * questions to answer. Both are kept while the form is open, so switching
 * between them loses nothing. Convert on submit via
 * {@link visibilityToPayload}, after {@link visibilityProblem}.
 */
export interface VisibilityDraft {
  visibility: EventVisibility;
  accessCode: string;
  /** Absent in a form autosaved before events took applications: by code. */
  entryMode?: EventEntryMode;
  applicationQuestions?: QuestionDraft[];
}

/** Shortest access code the API accepts (routes/events.ts). */
export const ACCESS_CODE_MIN_LENGTH = 6;

export const VISIBILITY_OPTIONS: { value: EventVisibility; label: string; hint: string }[] = [
  {
    value: 'public',
    label: 'Public',
    hint: 'Anyone can find and book this event on circls.app.',
  },
  {
    value: 'unlisted',
    label: 'Private link',
    hint: 'Hidden from circls.app listings — only people you send the event link can see and book it.',
  },
  {
    value: 'access_code',
    label: 'Invite only',
    hint: 'Listed on circls.app as invite-only, but tickets stay locked until you let someone in.',
  },
];

export const ENTRY_OPTIONS: { value: EventEntryMode; label: string; hint: string }[] = [
  {
    value: 'code',
    label: 'Share an access code',
    hint: 'Send the code to your invitees. They enter it on the event page to see tickets and book.',
  },
  {
    value: 'application',
    label: 'Let people apply',
    hint: 'The event page shows an Apply button. You approve who can attend, and only they can see tickets and book.',
  },
];

const APPLICATION_COPY: QuestionsCopy = {
  title: 'Application questions',
  empty:
    'Optional — ask what you need to decide who can attend (e.g. “Are you 18 or over?”). Use a single-choice question to filter applicants by their answer.',
  collected:
    'every application comes with the person’s name, email and phone number from their Circls account.',
  placeholder: 'e.g. Are you 18 or over?',
};

/** Whether the draft makes an event people apply to attend. */
function byApplication(draft: VisibilityDraft): boolean {
  return draft.visibility === 'access_code' && draft.entryMode === 'application';
}

/**
 * The create/update payload fields for a draft. Clears the code, and the
 * application questions, when they don't apply.
 */
export function visibilityToPayload(draft: VisibilityDraft): {
  visibility: EventVisibility;
  accessCode: string | null;
  entryMode: EventEntryMode;
  applicationQuestions: EventQuestionInput[];
} {
  const applying = byApplication(draft);
  return {
    visibility: draft.visibility,
    accessCode:
      draft.visibility === 'access_code' && !applying ? draft.accessCode.trim() || null : null,
    entryMode: applying ? 'application' : 'code',
    applicationQuestions: applying ? questionsToPayload(draft.applicationQuestions ?? []) : [],
  };
}

/** What stops this draft from being saved, as the form's error; null when nothing does. */
export function visibilityProblem(draft: VisibilityDraft): string | null {
  if (draft.visibility !== 'access_code') return null;
  if (byApplication(draft)) {
    return hasChoiceQuestionWithoutOptions(draft.applicationQuestions ?? [])
      ? 'Give every application question with choices at least 2 options.'
      : null;
  }
  return draft.accessCode.trim().length < ACCESS_CODE_MIN_LENGTH
    ? `Enter an access code of at least ${ACCESS_CODE_MIN_LENGTH} characters (or generate one).`
    : null;
}

/** Hydrate the draft from an event's saved values (as returned by GET). */
export function visibilityFromApi(ev: {
  visibility: EventVisibility;
  accessCode: string | null;
  entryMode?: EventEntryMode;
  applicationQuestions?: ApplicationQuestion[];
}): VisibilityDraft {
  return {
    visibility: ev.visibility,
    accessCode: ev.accessCode ?? '',
    entryMode: ev.entryMode ?? 'code',
    applicationQuestions: (ev.applicationQuestions ?? []).map(questionDraftFromApi),
  };
}

export function emptyVisibility(): VisibilityDraft {
  return { visibility: 'public', accessCode: '', entryMode: 'code', applicationQuestions: [] };
}

/** Partner-facing display label for a saved visibility value. */
export function visibilityLabel(visibility: EventVisibility): string {
  return VISIBILITY_OPTIONS.find((o) => o.value === visibility)?.label ?? visibility;
}

/** A short, unambiguous code (no 0/O or 1/I) the partner can still override. */
function generateCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  for (const b of bytes) code += alphabet[b % alphabet.length];
  return code;
}

export function EventVisibilityField({
  value,
  onChange,
  disabled,
}: {
  value: VisibilityDraft;
  onChange: (next: VisibilityDraft) => void;
  disabled?: boolean;
}) {
  const selected = VISIBILITY_OPTIONS.find((o) => o.value === value.visibility)!;
  const entryMode = value.entryMode ?? 'code';
  return (
    <div className="flex flex-col gap-2">
      <label className="text-xs font-medium uppercase tracking-wide text-[#475569]">
        Visibility
      </label>
      <div className="inline-flex w-fit rounded-md border border-slate-200 bg-white p-0.5">
        {VISIBILITY_OPTIONS.map((o) => (
          <button
            key={o.value}
            type="button"
            disabled={disabled}
            onClick={() => onChange({ ...value, visibility: o.value })}
            className={[
              'rounded px-3 py-1.5 text-sm font-medium transition-colors',
              value.visibility === o.value
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:text-slate-900',
            ].join(' ')}
          >
            {o.label}
          </button>
        ))}
      </div>
      <p className="text-xs text-slate-500">{selected.hint}</p>

      {value.visibility === 'access_code' && (
        <fieldset
          disabled={disabled}
          className="mt-1 grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2"
        >
          <legend className="mb-2 text-xs font-medium uppercase tracking-wide text-[#475569]">
            How do people get in?
          </legend>
          {ENTRY_OPTIONS.map((o) => (
            <label
              key={o.value}
              className={[
                'flex cursor-pointer items-start gap-2 rounded-[var(--radius)] border bg-white p-3',
                entryMode === o.value ? 'border-slate-900' : 'border-[#e5e7eb]',
              ].join(' ')}
            >
              <input
                type="radio"
                className="mt-0.5"
                checked={entryMode === o.value}
                onChange={() => onChange({ ...value, entryMode: o.value })}
              />
              <span>
                <span className="block text-sm font-medium text-slate-900">{o.label}</span>
                <span className="block text-xs text-slate-500">{o.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}

      {value.visibility === 'access_code' && entryMode === 'application' && (
        <div className="mt-2">
          <EventQuestionsEditor
            value={value.applicationQuestions ?? []}
            onChange={(applicationQuestions) => onChange({ ...value, applicationQuestions })}
            disabled={disabled}
            copy={APPLICATION_COPY}
          />
        </div>
      )}

      {value.visibility === 'access_code' && entryMode === 'code' && (
        <div className="flex flex-wrap items-end gap-2">
          <div className="w-56">
            <Input
              label="Access code"
              value={value.accessCode}
              disabled={disabled}
              onChange={(e) => onChange({ ...value, accessCode: e.target.value })}
              placeholder="e.g. CLUB-NIGHT"
              hint={`${ACCESS_CODE_MIN_LENGTH}–64 characters. Not case-sensitive.`}
            />
          </div>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChange({ ...value, accessCode: generateCode() })}
            className="rounded-[var(--radius)] border border-[#e5e7eb] bg-white px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50"
          >
            Generate
          </button>
        </div>
      )}
    </div>
  );
}
