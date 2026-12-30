/**
 * Digital Asset Links for the consumer Android app.
 *
 * Served at https://circls.app/.well-known/assetlinks.json (no redirect).
 * Android reads it when the app is installed, and from then on opens the links
 * the app's manifest claims in the app instead of the browser. Which links
 * those are is set there, not here: only `/tickets/` and `/me/bookings/`
 * (circls-flutter `docs/STORE_RELEASE.md`). The iOS half is `apple-app-site-association`.
 */

export const dynamic = 'force-static';

/** SHA-256 of the Play app signing certificate (Play Console → App integrity),
 *  not the upload key's: Google re-signs the app before phones get it. */
const PLAY_SIGNING_SHA256 =
  'E0:EF:6B:87:B2:5F:5F:CC:34:17:F1:F1:F8:0F:85:55:4F:D9:F7:38:39:6F:B5:05:D8:B0:36:24:FD:42:38:20';

export function GET(): Response {
  const body = [
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: {
        namespace: 'android_app',
        package_name: 'app.circls',
        sha256_cert_fingerprints: [PLAY_SIGNING_SHA256],
      },
    },
  ];
  return new Response(JSON.stringify(body), {
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}
