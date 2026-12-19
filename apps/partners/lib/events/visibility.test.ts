import { describe, expect, it } from 'vitest';
import {
  emptyVisibility,
  visibilityFromApi,
  visibilityProblem,
  visibilityToPayload,
  type VisibilityDraft,
} from '@/components/EventVisibilityField';

const adult = { label: '18+?', type: 'select' as const, required: true, optionsText: 'Yes, No' };
const applying: VisibilityDraft = {
  visibility: 'access_code',
  accessCode: 'CLUB-NIGHT',
  entryMode: 'application',
  applicationQuestions: [adult],
};

describe('visibility draft', () => {
  it('sends a code or the questions, never both', () => {
    expect(visibilityToPayload(applying)).toEqual({
      visibility: 'access_code',
      accessCode: null,
      entryMode: 'application',
      applicationQuestions: [{ label: '18+?', type: 'select', required: true, options: ['Yes', 'No'] }],
    });
    expect(visibilityToPayload({ ...applying, entryMode: 'code' })).toMatchObject({
      accessCode: 'CLUB-NIGHT',
      entryMode: 'code',
      applicationQuestions: [],
    });
    expect(visibilityToPayload({ ...applying, visibility: 'public' })).toEqual({
      ...visibilityToPayload(emptyVisibility()),
    });
  });

  it('reads a form saved before applications existed as using its code', () => {
    const old: VisibilityDraft = { visibility: 'access_code', accessCode: 'CLUB-NIGHT' };
    expect(visibilityProblem(old)).toBeNull();
    expect(visibilityToPayload(old)).toMatchObject({ accessCode: 'CLUB-NIGHT', entryMode: 'code' });
  });

  it('needs a code only when there is one to share, and options on choice questions', () => {
    expect(visibilityProblem({ ...applying, accessCode: '' })).toBeNull();
    expect(visibilityProblem({ ...applying, entryMode: 'code', accessCode: 'abc' })).toMatch(/access code/);
    expect(
      visibilityProblem({ ...applying, applicationQuestions: [{ ...adult, optionsText: 'Yes' }] }),
    ).toMatch(/at least 2 options/);
  });

  it('survives a save and reload unchanged', () => {
    const payload = visibilityToPayload(applying);
    const loaded = visibilityFromApi({
      ...payload,
      applicationQuestions: payload.applicationQuestions.map((q, i) => ({
        id: `q${i}`,
        sortOrder: i,
        label: q.label,
        type: q.type,
        required: q.required,
        options: q.options ?? null,
      })),
    });
    expect(visibilityToPayload(loaded)).toEqual(payload);
  });
});
