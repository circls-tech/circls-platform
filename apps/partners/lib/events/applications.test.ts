import { describe, expect, it } from 'vitest';
import type { EventApplication } from '@/lib/api/types';
import { filterApplications, filterableQuestions } from './applications';

function app(id: string, status: EventApplication['status'], answers: Record<string, string>): EventApplication {
  return {
    id,
    status,
    name: id,
    email: null,
    phone: null,
    booked: false,
    createdAt: '2026-12-01T00:00:00.000Z',
    decidedAt: null,
    answers: Object.entries(answers).map(([label, answer]) => ({ questionId: label, label, answer })),
  };
}

const rows = [
  app('ana', 'pending', { '18+?': 'Yes', Days: 'Sat, Sun' }),
  app('ben', 'pending', { '18+?': 'No', Days: 'Sat' }),
  app('cy', 'approved', { '18+?': 'Yes' }),
];
const ids = (status: EventApplication['status'] | 'all', answers: Record<string, string> = {}) =>
  filterApplications(rows, { status, answers }).map((r) => r.id);

describe('filterApplications', () => {
  it('filters by status', () => {
    expect(ids('pending')).toEqual(['ana', 'ben']);
    expect(ids('all')).toHaveLength(3);
  });

  it('filters by a chosen answer, ignoring questions left on "any"', () => {
    expect(ids('all', { '18+?': 'Yes', Days: '' })).toEqual(['ana', 'cy']);
  });

  it('matches one of several ticked options, and needs every filter to match', () => {
    expect(ids('all', { Days: 'Sat' })).toEqual(['ana', 'ben']);
    expect(ids('all', { Days: 'Sat', '18+?': 'No' })).toEqual(['ben']);
  });

  it('leaves out people who skipped the question', () => {
    expect(ids('approved', { Days: 'Sun' })).toEqual([]);
  });
});

describe('filterableQuestions', () => {
  it('offers choice questions only', () => {
    expect(
      filterableQuestions([
        { label: 'Why?', type: 'text', options: null },
        { label: '18+?', type: 'select', options: ['Yes', 'No'] },
      ]),
    ).toEqual([{ label: '18+?', options: ['Yes', 'No'] }]);
  });
});
