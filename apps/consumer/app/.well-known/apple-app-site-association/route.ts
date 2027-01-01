/**
 * Apple App Site Association for the consumer iOS app.
 *
 * Served at https://circls.app/.well-known/apple-app-site-association (no
 * extension, JSON body, no redirect). Apple's CDN fetches it; it is the
 * website's half of the handshake behind the app's `applinks:circls.app`
 * entitlement (circls-flutter PR #97, `docs/STORE_RELEASE.md`).
 *
 * Scoped to the two pages the app opens from a link: a friend's ticket
 * (`/tickets/:token`) and a booking, as linked from its emails
 * (`/me/bookings/:id`). Everything else on circls.app stays in the browser,
 * the bookings list included: the app sends people there when a booking
 * belongs to another sign-in.
 * Phones whose app has no such entitlement ignore this file.
 *
 * A route handler rather than a `public/` file, as in the partners app: the
 * file has no extension, and this way its content type is guaranteed.
 */

export const dynamic = 'force-static';

/** Gibbous Technologies' team, and the app's bundle ID. */
const APP_ID = 'PBAYD5CXP4.app.circls';

export function GET(): Response {
  const body = {
    applinks: {
      details: [
        {
          appIDs: [APP_ID],
          components: [
            { '/': '/tickets/*', comment: 'Shared ticket links open in the app' },
            { '/': '/me/bookings/?*', comment: 'Booking links from emails open in the app' },
          ],
        },
      ],
    },
  };
  return new Response(JSON.stringify(body), {
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}
