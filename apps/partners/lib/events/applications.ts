import type { EventApplication, EventApplicationStatus, EventQuestion } from '@/lib/api/types';

/** Which applications the review list shows. */
export interface ApplicationFilter {
  status: EventApplicationStatus | 'all';
  /** Chosen option per question wording; '' or absent = any answer. */
  answers: Record<string, string>;
}

/** The questions applications can be filtered by: those with choices. */
export function filterableQuestions(
  questions: Pick<EventQuestion, 'label' | 'type' | 'options'>[],
): { label: string; options: string[] }[] {
  return questions
    .filter((q) => q.type !== 'text' && (q.options?.length ?? 0) > 0)
    .map((q) => ({ label: q.label, options: q.options ?? [] }));
}

/** A multiple-choice answer is stored as its options joined with ", ", and an
 *  option can't contain a comma, so splitting gives back what was ticked. */
function chose(answer: string, option: string): boolean {
  return answer.split(', ').includes(option);
}

export function filterApplications(
  rows: EventApplication[],
  filter: ApplicationFilter,
): EventApplication[] {
  const wanted = Object.entries(filter.answers).filter(([, option]) => option !== '');
  return rows.filter(
    (r) =>
      (filter.status === 'all' || r.status === filter.status) &&
      wanted.every(([label, option]) =>
        r.answers.some((a) => a.label === label && chose(a.answer, option)),
      ),
  );
}
