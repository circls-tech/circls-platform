'use client';

import { Input } from '@/lib/ui';
import { DAY_NAMES, rulesProblem, rulesSummary, rulesToPayload, type PassRulesDraft } from '@/lib/pass_rules';

const LABEL = 'text-[11px] font-medium uppercase tracking-wide text-[#475569]';
const FIELD =
  'w-full rounded-[var(--radius)] border border-[#e5e7eb] bg-white px-3 py-1.5 text-sm text-[#0f172a] hover:border-slate-300 disabled:bg-slate-50';

/**
 * A tier's access rules: when the pass is good, how many visits it holds, and
 * when its clock starts. Circls checks them at every check-in — a scan, a
 * typed code, Find by name, the partner app — so the tier's description no
 * longer has to be taken on trust. Everything is optional; a tier with nothing
 * set here is a plain membership.
 */
export function PassRulesFields({
  value,
  onChange,
  disabled,
}: {
  value: PassRulesDraft;
  onChange: (next: PassRulesDraft) => void;
  disabled?: boolean | undefined;
}) {
  const set = (patch: Partial<PassRulesDraft>) => onChange({ ...value, ...patch });
  const summary = rulesSummary(rulesToPayload(value));
  const problem = rulesProblem(value);

  function toggleDay(n: number) {
    set({ days: value.days.includes(n) ? value.days.filter((d) => d !== n) : [...value.days, n] });
  }

  return (
    <details className="rounded-[var(--radius)] border border-[#e5e7eb] bg-white px-3 py-2">
      <summary className="cursor-pointer text-sm font-medium text-[#0f172a]">
        Access rules{' '}
        <span className="font-normal text-slate-500">
          — {summary ?? (value.doorNote.trim() ? 'note for door staff' : 'none: good any day, any time')}
        </span>
      </summary>

      <div className="mt-3 flex flex-col gap-3">
        <p className="text-xs text-slate-500">
          Checked every time this pass is scanned or checked in by name. Leave a rule empty to not have it.
        </p>

        <div className="flex flex-col gap-1">
          <span className={LABEL}>Good on these days</span>
          <div className="flex flex-wrap gap-1.5">
            {DAY_NAMES.map((name, i) => {
              const n = i + 1;
              const on = value.days.includes(n);
              return (
                <button
                  key={name}
                  type="button"
                  aria-pressed={on}
                  disabled={disabled}
                  onClick={() => toggleDay(n)}
                  className={`rounded-full border px-3 py-1 text-xs font-medium ${
                    on
                      ? 'border-[#17151D] bg-[#17151D] text-white'
                      : 'border-[#e5e7eb] bg-white text-slate-600 hover:border-slate-300'
                  }`}
                >
                  {name}
                </button>
              );
            })}
          </div>
          <span className="text-xs text-slate-500">None picked means every day.</span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
          <div className="flex flex-col gap-1 sm:col-span-3">
            <label className={LABEL}>Good from</label>
            <input
              type="time"
              aria-label="Good from"
              className={FIELD}
              value={value.hoursFrom}
              disabled={disabled}
              onChange={(e) => set({ hoursFrom: e.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1 sm:col-span-3">
            <label className={LABEL}>Until</label>
            <input
              type="time"
              aria-label="Good until"
              className={FIELD}
              value={value.hoursTo}
              disabled={disabled}
              onChange={(e) => set({ hoursTo: e.target.value })}
            />
          </div>
          <div className="sm:col-span-3">
            <Input
              label="Visits in all"
              type="number"
              min={1}
              max={1000}
              inputMode="numeric"
              placeholder="No limit"
              value={value.visits}
              disabled={disabled}
              onChange={(e) => set({ visits: e.target.value })}
            />
          </div>
          <div className="sm:col-span-3">
            <Input
              label="Visits a week"
              type="number"
              min={1}
              max={7}
              inputMode="numeric"
              placeholder="No limit"
              value={value.visitsPerWeek}
              disabled={disabled}
              onChange={(e) => set({ visitsPerWeek: e.target.value })}
            />
          </div>
        </div>
        {problem && (
          <p role="alert" className="text-xs text-red-600">
            {problem}
          </p>
        )}
        <p className="text-xs text-slate-500">
          Hours are in your venue&rsquo;s own time. A visit is counted once a day: someone who steps out and
          comes back the same day does not spend another. A week runs Monday to Sunday.
        </p>

        <label className={`flex items-start gap-2 text-sm ${disabled ? 'cursor-default' : 'cursor-pointer'}`}>
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 accent-[#EE5C2B]"
            checked={value.startsOnCheckIn}
            disabled={disabled}
            onChange={(e) => set({ startsOnCheckIn: e.target.checked })}
          />
          <span>
            <span className="font-medium text-[#0f172a]">Start the clock at the first check-in</span>
            <span className="block text-xs text-slate-500">
              The pass runs from the moment they first walk in, not from when they bought it: an hourly pass for
              that many hours, a pass in days until closing on its last day. They have 30 days from buying to use
              it.
            </span>
          </span>
        </label>

        <Input
          label="Note for door staff"
          placeholder="e.g. Check student ID, ages 15–24"
          maxLength={200}
          value={value.doorNote}
          disabled={disabled}
          onChange={(e) => set({ doorNote: e.target.value })}
        />
        <p className="-mt-2 text-xs text-slate-500">
          Shown on the check-in screen each time, and to the customer before they buy. Circls can&rsquo;t check
          age or ID for you.
        </p>
      </div>
    </details>
  );
}
