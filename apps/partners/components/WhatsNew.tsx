'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useAuth } from '@/lib/firebase/auth_context';
import { Button, Modal } from '@/lib/ui';
import { readSeen, unseenReleases, writeSeen, type WhatsNewRelease } from '@/lib/whats_new';
import { quietPath } from './PlatformFeedback';

function releaseDay(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** Releases and what changed in each, in the pop-up and the Help Centre. */
export function WhatsNewList({ releases, newTab = false }: { releases: WhatsNewRelease[]; newTab?: boolean }) {
  return (
    <div className="flex flex-col gap-6">
      {releases.map((r) => (
        <section key={r.date} className="flex flex-col gap-4">
          <h3 className="text-xs font-semibold text-[#EE5C2B]">{releaseDay(r.date)}</h3>
          <ul className="flex flex-col gap-4">
            {r.items.map((item) => (
              <li key={item.title}>
                <p className="text-sm font-semibold text-[#17151D]">{item.title}</p>
                <p className="mt-0.5 text-sm text-slate-600">
                  {item.body}{' '}
                  <Link
                    href={`/help/${item.helpSlug}`}
                    {...(newTab ? { target: '_blank' } : {})}
                    aria-label={`Learn more: ${item.title}${newTab ? ' (opens in a new tab)' : ''}`}
                    className="whitespace-nowrap font-medium text-slate-900 underline underline-offset-2"
                  >
                    Learn more
                  </Link>
                </p>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/**
 * What changed since this person last looked, once, over the first page they
 * open. Not on Check-in, a create form or the Help Centre: it waits for the
 * next page. Closing it in any way counts as seen, on this device.
 */
export function WhatsNew() {
  const { user } = useAuth();
  const pathname = usePathname() ?? '';
  const quiet = quietPath(pathname) || pathname === '/help' || pathname.startsWith('/help/');
  const uid = user?.uid;
  const joinedAt = user?.metadata.creationTime;
  const [releases, setReleases] = useState<WhatsNewRelease[]>([]);

  useEffect(() => {
    setReleases(uid ? unseenReleases(readSeen(uid), joinedAt) : []);
  }, [uid, joinedAt]);

  const newest = releases[0];
  if (!uid || !newest) return null;

  const close = () => {
    writeSeen(uid, newest.date);
    setReleases([]);
  };

  return (
    <Modal open={!quiet} onClose={close} title="What’s new">
      <div className="-mx-1 max-h-[60vh] overflow-y-auto px-1">
        {/* A new tab, so reading one article doesn't lose the rest of the list. */}
        <WhatsNewList releases={releases} newTab />
      </div>
      <div className="mt-5 flex items-center justify-between gap-3">
        <p className="text-xs text-slate-500">You can read this again in Help, under What’s new.</p>
        <Button size="sm" className="shrink-0 whitespace-nowrap" onClick={close}>
          Got it
        </Button>
      </div>
    </Modal>
  );
}
