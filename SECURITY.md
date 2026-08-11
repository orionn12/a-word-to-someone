# Security controls

## Application controls

- The public application does not provide user passwords, file uploads, or card-data entry fields. Optional sign-in exists solely so a sender can receive hearts: it uses Google with the `openid` scope only, so no name, email address, or profile picture is requested. Only the opaque Google subject identifier is stored, which is scoped to this application and cannot be used to look a person up elsewhere.
- Payments must use Stripe-hosted Payment Links or Stripe Invoicing. Card details must never be sent to A Word to Someone.
- The admin hostname is protected by Cloudflare Access. The Worker additionally verifies the Cloudflare Access JWT before serving admin assets or APIs.
- Public comment requests require same-origin JSON requests and are limited to 4 KiB. WebSocket messages are limited to 2 KiB and require a same-origin WebSocket upgrade.
- Posts are rate-limited by a non-reversible HMAC identifier derived from the source IP. The short-lived counter is held in Durable Object SQLite so reconnecting does not reset it.
- The Worker rejects sensitive source/configuration paths, accepts only GET/HEAD for static assets, and sends CSP, clickjacking, MIME-sniffing, referrer, and permissions-policy headers.
- SQL queries use bound parameters. User text is length-limited, normalized, and checked against link, secret, file-path, and code/command patterns before storage or display.
- There is no public file upload surface. Do not add one without an allow-list, malware scanning, object-storage isolation, and a new security review.

## Required operations

Before accepting real payments, the operator must complete and keep these controls enabled:

1. Keep the Cloudflare account protected with two-step verification and store its recovery codes securely. Do not share Cloudflare or Stripe credentials.
2. Keep the Cloudflare Access policy for `admin.a-word-to-someone.studio-orionn.com` limited to the operator's approved identity-provider email address. Review admin access and active sessions at least monthly.
3. Keep Windows security updates and Microsoft Defender real-time protection enabled on development devices. Run a full scan before releases and after a suspected compromise.
4. Use only Stripe-hosted payment pages. Confirm Stripe Radar protections and required authentication settings in Stripe before making a link public.
5. Review the weekly GitHub Actions dependency audit and passive OWASP ZAP public-site baseline report, plus Dependabot pull requests. Resolve high-severity audit findings before deployment.
6. Perform a documented source-code review before every production release. Schedule an independent vulnerability assessment before material feature expansion or at least annually.

## Incident response

If an admin device, Cloudflare Access account, Stripe account, or deployment credential may be compromised, immediately disable public access with the admin maintenance switch, revoke affected Cloudflare/Stripe credentials, review Cloudflare and Stripe logs, rotate `GOOGLE_CLIENT_SECRET` and `OAUTH_STATE_SECRET`, and deploy only after the cause is understood. Both are safe to rotate: the first forces a new Google client secret, and the second only interrupts sign-ins already in flight.

Sessions can be ended without rotating anything: deleting rows from `account_sessions` signs those browsers out immediately, and the open sockets holding them are downgraded to anonymous in the same operation.
