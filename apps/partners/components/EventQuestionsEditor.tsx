'use client';

import { useState } from 'react';
import { Button, Input } from '@/lib/ui';
import {
  collectedFieldNudge,
  emptyQuestion,
  isChoiceType,
  MAX_EVENT_QUESTIONS,
  QUESTION_TYPE_LABELS,
  type QuestionDraft,
  type QuestionType,
} from '@/lib/events/questions';


/** What the editor says, for the moment its questions are asked. */
export interface QuestionsCopy {
  title: string;
  empty: string;
  collected: string;
  placeholder: string;
}

const REGISTRATION_COPY: QuestionsCopy = {
  title: 'Registration questions',
  empty:
    'Optional — ask attendees for anything extra you need (e.g. T-shirt size, dietary restrictions). Answers are collected when they book.',
  collected:
    'every registration comes with the booker’s name, email and phone number from their Circls account, so there’s no need to ask for them here.',
  placeholder: 'e.g. What is your T-shirt size?',
};

/**
 * Registration-questions builder: the organiser's custom questions consumers
 * answer when booking the event ("T-shirt size?", "Dietary restrictions?").
 * Controlled — the parent owns the array. Editable only while the event is
 * draft, like ticket tiers. The draft helpers (payload conversion, option
 * parsing, validation) live in lib/events/questions.
 */
export function EventQuestionsEditor({
  value,
  onChange,
  disabled,
  copy = REGISTRATION_COPY,
}: {
  value: QuestionDraft[];
  onChange: (next: QuestionDraft[]) => void;
  disabled?: boolean;
  copy?: QuestionsCopy;
}) {
  function update(i: number, patch: Partial<QuestionDraft>) {
    onChange(value.map((q, j) => (j === i ? { ...q, ...patch } : q)));
  }
  function move(i: number, dir: -1 | 1) {
    const j = i + dir;
    if (j < 0 || j >= value.length) return;
    const next = value.slice();
    [next[i], next[j]] = [next[j]!, next[i]!];
    onChange(next);
  }

  return (
    <div className="flex flex-col gap-3">
      <label className="text-xs font-medium uppercase tracking-wide text-[#475569]">
        {copy.title}
      </label>
      {value.length === 0 && (
        <p className="text-xs text-slate-400">{copy.empty}</p>
      )}
      <p className="rounded-[var(--radius)] bg-slate-50 px-3 py-2 text-xs text-slate-600">
        <span className="font-semibold text-slate-700">Already collected:</span> {copy.collected}
      </p>
      {value.map((q, i) => (
        <div
          key={i}
          className="grid grid-cols-1 gap-3 rounded-[var(--radius)] border border-[#e5e7eb] bg-slate-50 p-3 sm:grid-cols-12"
        >
          <div className="sm:col-span-7">
            <QuestionLabelInput
              value={q.label}
              placeholder={copy.placeholder}
              disabled={disabled}
              onChange={(label) => update(i, { label })}
            />
          </div>
          <div className="sm:col-span-3">
            <label className="flex flex-col gap-1 text-xs font-medium text-[#475569]">
              Answer type
              <select
                value={q.type}
                disabled={disabled}
                onChange={(e) => update(i, { type: e.target.value as QuestionType })}
                className="rounded border border-gray-300 bg-white px-2 py-2 text-sm font-normal text-slate-900"
              >
                {(Object.keys(QUESTION_TYPE_LABELS) as QuestionType[]).map((t) => (
                  <option key={t} value={t}>
                    {QUESTION_TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="flex items-end pb-2 sm:col-span-2">
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={q.required}
                disabled={disabled}
                onChange={(e) => update(i, { required: e.target.checked })}
              />
              Required
            </label>
          </div>
          {isChoiceType(q.type) && (
            <div className="sm:col-span-12">
              <Input
                label="Options (comma-separated)"
                placeholder="e.g. Small, Medium, Large"
                value={q.optionsText}
                disabled={disabled}
                onChange={(e) => update(i, { optionsText: e.target.value })}
                hint={
                  q.type === 'multiselect'
                    ? 'Attendees can tick any number of these.'
                    : 'Attendees pick exactly one of these.'
                }
              />
            </div>
          )}
          {!disabled && (
            <div className="flex items-center justify-end gap-1 sm:col-span-12">
              <button
                type="button"
                onClick={() => move(i, -1)}
                disabled={i === 0}
                className="rounded border border-[#17151D] shadow-[2px_2px_0_#17151D] px-2 py-1 text-xs transition-transform hover:-translate-y-0.5 active:translate-y-0 active:shadow-none disabled:translate-y-0 disabled:shadow-none text-slate-500 disabled:opacity-40 hover:bg-white"
                aria-label="Move up"
              >
                ↑
              </button>
              <button
                type="button"
                onClick={() => move(i, 1)}
                disabled={i === value.length - 1}
                className="rounded border border-[#17151D] shadow-[2px_2px_0_#17151D] px-2 py-1 text-xs transition-transform hover:-translate-y-0.5 active:translate-y-0 active:shadow-none disabled:translate-y-0 disabled:shadow-none text-slate-500 disabled:opacity-40 hover:bg-white"
                aria-label="Move down"
              >
                ↓
              </button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-red-600 hover:bg-red-50"
                onClick={() => onChange(value.filter((_, j) => j !== i))}
              >
                Remove
              </Button>
            </div>
          )}
        </div>
      ))}
      {!disabled && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="self-start"
          disabled={value.length >= MAX_EVENT_QUESTIONS}
          onClick={() => onChange([...value, emptyQuestion()])}
        >
          + Add question
        </Button>
      )}
    </div>
  );
}

/**
 * A question's label field. The "you already get this" nudge waits until the
 * field loses focus, so it doesn't flash while a longer question is typed
 * through a matching start ("Name" on the way to "Name of your team").
 */
function QuestionLabelInput({
  value,
  placeholder,
  onChange,
  disabled,
}: {
  value: string;
  placeholder: string;
  onChange: (label: string) => void;
  disabled?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const nudge = editing ? null : collectedFieldNudge(value);
  return (
    <Input
      label="Question"
      placeholder={placeholder}
      value={value}
      disabled={disabled}
      onFocus={() => setEditing(true)}
      onBlur={() => setEditing(false)}
      onChange={(e) => onChange(e.target.value)}
      hint={nudge ?? undefined}
      hintTone="warning"
    />
  );
}
