'use client';
import { QRCodeSVG } from 'qrcode.react';
import type { QrTicket } from '@/lib/api/types';
import { formatDateTime } from '@/lib/format';
import { ticketExpired } from '@/lib/ticket_expiry';
import { Badge, type BadgeTone } from '@/lib/ui';

/** Human-readable scan status, e.g. "Single entry" or "Multi-entry · 2 of 5 scans used". */
function scanStatusLabel(t: QrTicket): string {
  if (t.status === 'used') return 'Used';
  if (t.status === 'revoked') return 'Revoked';
  // A pass that counts visits says so in visits, not scans: walking back in
  // the same day is another scan but not another visit.
  if (t.pass && (t.pass.visitsTotal != null || t.pass.visitsPerWeek != null)) {
    const parts: string[] = [];
    if (t.pass.visitsTotal != null) {
      const left = Math.max(0, t.pass.visitsTotal - t.pass.visitsUsed);
      parts.push(`${left} of ${t.pass.visitsTotal} ${t.pass.visitsTotal === 1 ? 'visit' : 'visits'} left`);
    }
    if (t.pass.visitsPerWeek != null) {
      parts.push(`${t.pass.visitsPerWeek} ${t.pass.visitsPerWeek === 1 ? 'visit' : 'visits'} a week`);
    }
    return parts.join(' · ');
  }
  if (!t.multiUse) return 'Single entry';
  if (t.maxScans != null) return `Multi-entry · ${t.scanCount} of ${t.maxScans} scans used`;
  return t.scanCount > 0 ? `Multi-entry · ${t.scanCount} scans used` : 'Multi-entry';
}

const STATUS_TONES: Record<QrTicket['status'], BadgeTone> = {
  active: 'success',
  used: 'neutral',
  revoked: 'danger',
};

/** "Valid from … / until …" line; null when the ticket has no time bounds. */
function validityLabel(t: QrTicket): string | null {
  // Not started: its time begins at the first check-in, so the only date
  // that matters yet is the one to use it by.
  if (t.pass?.awaitingStart) {
    return `Starts when you first check in · use by ${formatDateTime(t.pass.endsAt)}`;
  }
  if (t.validFrom && t.validUntil) {
    return `Valid from ${formatDateTime(t.validFrom)} until ${formatDateTime(t.validUntil)}`;
  }
  if (t.validFrom) return `Valid from ${formatDateTime(t.validFrom)}`;
  if (t.validUntil) return `Valid until ${formatDateTime(t.validUntil)}`;
  return null;
}

/**
 * One scannable entry ticket: the QR code, its label, validity window, scan
 * status, and the short code as a fallback for manual check-in.
 */
export function QrTicketCard({ ticket }: { ticket: QrTicket }) {
  const expired = ticketExpired(ticket);
  const inactive = ticket.status !== 'active' || expired;
  const validity = expired ? `Expired ${formatDateTime(ticket.validUntil!)}` : validityLabel(ticket);

  return (
    <div className="flex flex-col items-center gap-3 rounded-card border-[2px] border-ink bg-white p-6 text-center">
      <div className={inactive ? 'opacity-30' : undefined}>
        <QRCodeSVG value={ticket.qrData} size={192} includeMargin />
      </div>
      {ticket.label && <p className="text-sm font-medium text-ink">{ticket.label}</p>}
      <Badge
        tone={expired ? 'danger' : STATUS_TONES[ticket.status]}
        label={expired ? 'Expired' : scanStatusLabel(ticket)}
      />
      {validity && <p className="text-sm text-text-secondary">{validity}</p>}
      <p className="text-xs text-text-secondary">
        Can&apos;t scan? Quote code{' '}
        <span className="font-mono font-semibold text-ink">{ticket.code}</span>
      </p>
    </div>
  );
}
