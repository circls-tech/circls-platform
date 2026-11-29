import { PgBoss, type Job } from 'pg-boss';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { sweepExpiredHolds } from '../services/slot_service.js';
import { processPendingNotifications } from '../services/notification_service.js';
import { releaseDueSettlements } from '../services/settlement_hold_service.js';
import { sweepAbandonedCarts } from '../services/booking_service_track_b.js';
import { reconcileCashfreePayments } from '../services/payment_recovery_service.js';
import { reconcileWeeklyPayouts } from '../services/payout_service.js';
import { deliverPendingOutboundWebhooks } from '../services/webhook_subscriptions_service.js';
import { autoArchiveEndedEvents, expireLapsedMemberships } from '../services/lifecycle_sweeps.js';
import { runScheduleRollover } from '../services/schedule_rollover_service.js';
import { sendAdminDailyDigest } from '../services/admin_digest_service.js';
import { sendPayoutReminder } from '../services/payout_reminder_service.js';
import { refreshGoogleCoords } from '../services/coords_refresh_service.js';
import { purgeOldPhoneLoginCodes } from '../services/phone_login_service.js';
import { notifyEndedMemberships } from '../services/membership_end_notice_service.js';

/**
 * In-process pg-boss worker. One queue per scheduled job; each handler delegates
 * to a service function so the business logic stays unit-testable without
 * pg-boss in scope.
 *
 * Cron schedules are conservative (1m / 5m / 30m / daily). Subagent phases can
 * tighten them as needed when they fill in the handler bodies.
 */

interface ScheduledJob {
  queue: string;
  cron: string;
  /** Workhorse called by the queue handler. */
  run: () => Promise<void>;
}

const JOBS: ScheduledJob[] = [
  {
    queue: 'hold-sweep',
    cron: '*/1 * * * *',
    run: async () => {
      const freed = await sweepExpiredHolds();
      logger.info({ freed }, 'hold_sweep_complete');
    },
  },
  {
    queue: 'notifications-dispatch',
    cron: '*/1 * * * *',
    run: async () => {
      const sent = await processPendingNotifications();
      if (sent > 0) logger.info({ sent }, 'notifications_dispatch_complete');
    },
  },
  {
    queue: 'settlement-release-ticker',
    cron: '*/5 * * * *',
    run: async () => {
      const released = await releaseDueSettlements();
      if (released > 0) logger.info({ released }, 'settlement_release_complete');
    },
  },
  {
    queue: 'abandoned-cart-sweep',
    cron: '*/1 * * * *',
    run: async () => {
      const cancelled = await sweepAbandonedCarts();
      if (cancelled > 0) logger.info({ cancelled }, 'abandoned_cart_sweep_complete');
    },
  },
  {
    // Cashfree stops retrying webhooks after ~40 min and may send no refund
    // webhooks: confirm payments and settle refunds it never told us about.
    // A no-op unless Cashfree is live.
    queue: 'cashfree-reconcile',
    cron: '*/5 * * * *',
    run: async () => {
      const r = await reconcileCashfreePayments();
      if (r.captured > 0 || r.refundsResolved > 0) logger.info(r, 'cashfree_reconcile_complete');
    },
  },
  {
    queue: 'payout-reconciliation',
    cron: '0 3 * * 1', // 03:00 UTC every Monday — settle the prior week.
    run: async () => {
      const reconciled = await reconcileWeeklyPayouts();
      logger.info({ reconciled }, 'payout_reconciliation_complete');
    },
  },
  {
    // 05:00 and 17:00 IST (UTC+5:30, no DST). Each run acts on anything whose
    // end passed more than a day ago, so an item is handled between one and
    // one-and-a-half days after it ends.
    queue: 'membership-expiry',
    cron: '30 11,23 * * *',
    run: async () => {
      const expired = await expireLapsedMemberships();
      if (expired > 0) logger.info({ expired }, 'membership_expiry_complete');
    },
  },
  {
    // Every minute, so a pass that ends is told about within a minute however
    // short it was. Separate from the expiry sweep above, which only flips
    // the status a day later and tells nobody.
    queue: 'membership-end-notices',
    cron: '*/1 * * * *',
    run: async () => {
      const ended = await notifyEndedMemberships();
      if (ended > 0) logger.info({ ended }, 'membership_end_notices_complete');
    },
  },
  {
    queue: 'event-auto-archive',
    cron: '30 11,23 * * *', // 05:00 and 17:00 IST, as above.
    run: async () => {
      const archived = await autoArchiveEndedEvents();
      if (archived > 0) logger.info({ archived }, 'event_auto_archive_complete');
    },
  },
  {
    // Keeps every auto-rollover arena's next 7 business days released. Hourly
    // so each venue's own business-day boundary is picked up within the hour,
    // whatever its timezone; idempotent, since only days with no slots at all
    // are generated.
    queue: 'schedule-rollover',
    cron: '7 * * * *',
    run: async () => {
      const r = await runScheduleRollover();
      if (r.daysReleased > 0 || r.failed > 0) logger.info(r, 'schedule_rollover_complete');
    },
  },
  {
    // Google lets us keep its coordinates for 30 days: re-fetch the ones due.
    // Two cheap queries while no listing has Google coordinates.
    queue: 'google-coords-refresh',
    cron: '45 21 * * *', // 03:15 IST.
    run: async () => {
      const r = await refreshGoogleCoords();
      if (r.refreshed > 0 || r.replaced > 0 || r.deferred > 0) logger.info(r, 'google_coords_refresh_complete');
    },
  },
  {
    queue: 'outbound-webhook-delivery',
    cron: '*/1 * * * *',
    run: async () => {
      const delivered = await deliverPendingOutboundWebhooks(
        env.WEBHOOK_DELIVERY_CONCURRENCY,
      );
      if (delivered > 0) logger.info({ delivered }, 'outbound_webhook_delivery_complete');
    },
  },
  {
    // 08:00 IST (UTC+5:30, no DST): yesterday's numbers for the Circls admin
    // team, by email. Idempotent per IST day, so a restart can't send twice.
    queue: 'admin-daily-digest',
    cron: '30 2 * * *',
    run: async () => {
      const r = await sendAdminDailyDigest();
      logger.info(r, 'admin_daily_digest_complete');
    },
  },
  {
    // Tuesday 09:00 IST (03:30 UTC): the admin team's heads-up that payouts go
    // out tomorrow. Covers every unpaid payout; silent when none.
    queue: 'admin-payout-reminder-tue',
    cron: '30 3 * * 2',
    run: async () => {
      const r = await sendPayoutReminder('heads_up');
      if (r.pending > 0) logger.info(r, 'admin_payout_reminder_complete');
    },
  },
  {
    // Wednesday 09:00 IST: payout day — sent only while something is unpaid.
    queue: 'admin-payout-reminder-wed',
    cron: '30 3 * * 3',
    run: async () => {
      const r = await sendPayoutReminder('payout_day');
      if (r.pending > 0) logger.info(r, 'admin_payout_reminder_complete');
    },
  },
  {
    // Sent login codes (phone + IP) are kept 30 days as the send log.
    queue: 'phone-login-code-purge',
    cron: '45 21 * * *', // 03:15 IST.
    run: async () => {
      const purged = await purgeOldPhoneLoginCodes();
      if (purged > 0) logger.info({ purged }, 'phone_login_code_purge_complete');
    },
  },
];

let boss: PgBoss | null = null;

export async function startWorker(): Promise<void> {
  if (boss) {
    logger.warn('worker_already_running');
    return;
  }

  const instance = new PgBoss(env.DATABASE_URL);
  instance.on('error', (err) => {
    logger.error({ err }, 'pgboss_error');
  });

  await instance.start();

  for (const job of JOBS) {
    await instance.createQueue(job.queue);
    await instance.work(job.queue, async (_jobs: Job[]) => {
      try {
        await job.run();
      } catch (err) {
        logger.error({ err, queue: job.queue }, 'scheduled_job_failed');
        throw err;
      }
    });
    await instance.schedule(job.queue, job.cron);
  }

  boss = instance;
  logger.info({ queues: JOBS.map((j) => j.queue) }, 'worker_started');
}

export async function stopWorker(): Promise<void> {
  if (!boss) return;
  const instance = boss;
  boss = null;
  await instance.stop({ graceful: true });
  logger.info('worker_stopped');
}
