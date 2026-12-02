# Campaign attribution and registration analytics (privacy-respecting, no third-party tracking)

Status: **built and tested; third-party tracking is NOT activated** (and none is needed to run the campaign).

## What is measured
| Signal | How | Where it lives |
|---|---|---|
| Which campaign/channel brought a registrant | `utm_source`, `utm_medium`, `utm_campaign`, `variant` in the link; kept in the visitor's own tab (sessionStorage), sent **only** with a registration the visitor submits | Core `waitlist_entries.source` (JSON, keys limited to those four) |
| Who referred whom | Referral code (`ref`) shown once after a real registration; the link `/register?ref=XXXXXXXX` carries it | `referred_by`; count in the manage export (`referrals_made`) |
| Registrations by type, province, trade, source, day | Aggregates over stored entries | Core `GET /api/platform/acquisition/analytics` (admin + `WAITLIST_ADMIN`) or the owner SQL below |

## What is deliberately NOT measured
Page views, unique visitors, scroll depth, click-through on buttons, device fingerprints, IP-based profiles. The site sets no cookies and loads no tracker (a test fails the build if one appears). Conversion rate (visitors → registrations) therefore cannot be computed from the site itself.

## Build links (cannot produce a link the Core would silently drop)
`node scripts/campaign-links.mjs` prints the standard Founding Technician links (Facebook, LINE, Instagram, TikTok, YouTube, e-mail, QR, flyer, partner). One custom link: `node scripts/campaign-links.mjs line social consumer-launch customer /register`. Values must match `[A-Za-z0-9_.-]{1,40}`; `type` ∈ technician | business | corporate | customer. A QR code encodes the same URL (use `qr` as the source so print and QR are told apart).

## Reading results on the dedicated N0 database (owner role, read-only, no personal data in the output)
```sql
-- registrations per campaign and type (erased entries excluded)
SELECT COALESCE(source->>'utm_campaign','(none)') AS campaign, COALESCE(source->>'utm_source','(none)') AS channel, kind, count(*) AS n
FROM waitlist_entries WHERE erased_at IS NULL GROUP BY 1,2,3 ORDER BY n DESC;
-- registrations per day
SELECT (created_at AT TIME ZONE 'Asia/Bangkok')::date AS day, count(*) FROM waitlist_entries WHERE erased_at IS NULL GROUP BY 1 ORDER BY 1 DESC;
-- Founding variant progress toward the 1,000 TARGET (a real count of stored entries; not displayed on the site)
SELECT count(*) AS stored_founding_entries FROM waitlist_entries WHERE erased_at IS NULL AND source->>'variant'='founding-1000';
```
Do not publish a count on the site unless the Founder decides to (Core `/api/public/founding` is not proxied; B7). The site shows 1,000 only as a target.

## Optional, needs a Founder decision (D11): cookieless page-view analytics
Cloudflare Web Analytics (free, cookieless) would give visits per page/referrer, but it injects a beacon script (CSP change, `no-transform` removal) and is third-party processing that must be named in the privacy notice. **Off.** If approved it should be enabled with the privacy-policy wording updated in the same change.
