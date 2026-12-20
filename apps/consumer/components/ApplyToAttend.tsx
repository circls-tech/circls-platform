'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import { useApplyToEvent, useMyProfile } from '@/lib/api/consumer';
import type { MyEventApplication, PublicEventWithVenue } from '@/lib/api/types';
import { toAnswerPayload } from '@/lib/checkout/answers';
import { ContactDetailsForm } from '@/lib/checkout/ContactDetailsForm';
import { RegistrationQuestionsForm } from '@/lib/checkout/RegistrationQuestionsForm';
import { useAuth } from '@/lib/firebase/auth_context';
import { Button, Modal } from '@/lib/ui';

/** `?apply=1` opens the form: where sign-in returns someone who pressed Apply. */
export const APPLY_PARAM = 'apply';

/**
 * In place of the tickets on an invite-only event people apply to attend: the
 * Apply button and its form, then where the visitor's application stands. Once
 * the organiser approves it the event page shows the tickets instead.
 */
export function ApplyToAttend({
  event,
  application,
  loading,
  startOpen,
}: {
  event: PublicEventWithVenue;
  /** The visitor's own application; null when they haven't applied. */
  application: MyEventApplication | null;
  /** Still finding out whether they applied. */
  loading: boolean;
  startOpen: boolean;
}) {
  const { user } = useAuth();
  const pathname = usePathname();
  const [open, setOpen] = useState(startOpen);

  if (application?.status === 'pending') {
    return (
      <div className="flex flex-col gap-1" role="status">
        <p className="text-sm font-semibold text-ink">Your application is with the organiser.</p>
        <p className="text-sm text-text-secondary">
          We’ll email you when they decide. If they approve you, you can book your tickets here.
        </p>
      </div>
    );
  }
  if (application?.status === 'declined') {
    return (
      <div className="flex flex-col gap-1" role="status">
        <p className="text-sm font-semibold text-ink">The organiser didn’t approve your application.</p>
        <p className="text-sm text-text-secondary">
          They aren’t able to offer you a place at this event. You haven’t been charged anything.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <p className="text-sm font-semibold text-ink">You need the organiser’s approval to attend.</p>
      <p className="text-sm text-text-secondary">
        {event.applicationQuestions?.length
          ? 'Apply by answering a few questions. '
          : 'Apply and the organiser will decide. '}
        If you’re approved, you can see the tickets and book. Applying is free.
      </p>
      {user ? (
        <Button onClick={() => setOpen(true)} disabled={loading}>
          Apply to attend
        </Button>
      ) : (
        <Link href={`/login?redirect=${encodeURIComponent(`${pathname}?${APPLY_PARAM}=1`)}`}>
          <Button>Apply to attend</Button>
        </Link>
      )}
      {open && user && !loading && <ApplyModal event={event} onClose={() => setOpen(false)} />}
    </div>
  );
}

function ApplyModal({ event, onClose }: { event: PublicEventWithVenue; onClose: () => void }) {
  const { user } = useAuth();
  const profile = useMyProfile();
  const apply = useApplyToEvent(event.id);
  const questions = event.applicationQuestions ?? [];
  // The organiser decides from a name, and the answer goes out by email, so
  // both are asked for first if the account has neither.
  const needsContactDetails =
    profile.isSuccess &&
    (!(profile.data.displayName ?? '').trim() || !(profile.data.email ?? '').trim());

  return (
    <Modal open onClose={onClose} title="Apply to attend">
      <p className="mb-4 text-sm text-[var(--color-text-secondary)]">{event.name}</p>
      {profile.isLoading ? (
        <p className="text-sm text-text-secondary">Loading…</p>
      ) : needsContactDetails ? (
        <ContactDetailsForm
          initialName={(profile.data?.displayName ?? user?.displayName ?? '').trim()}
          initialEmail={(profile.data?.email ?? user?.email ?? '').trim()}
          intro="First, tell us who’s applying. The organiser sees your name, and we’ll email you their answer. You’ll only do this once."
          submitLabel="Continue"
        />
      ) : (
        // Up to 20 questions: the form scrolls inside the dialog.
        <div className="-mx-1 max-h-[70vh] overflow-y-auto px-1 pb-1">
          <RegistrationQuestionsForm
            questions={questions}
            intro={
              questions.length > 0
                ? 'The organiser uses your answers to decide who can attend. They also see your name, email and phone number.'
                : 'The organiser will see your name, email and phone number, and decide whether you can attend.'
            }
            submitLabel="Send application"
            submitting={apply.isPending}
            serverError={apply.error ? (apply.error as Error).message : null}
            // On success the page learns of the application and this unmounts.
            onSubmit={(answers) => apply.mutate(toAnswerPayload(questions, answers))}
          />
        </div>
      )}
    </Modal>
  );
}
