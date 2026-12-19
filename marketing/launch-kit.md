# International launch kit

Status: prepared locally; no external submissions have been made.
Audience: international English-speaking visitors first. Japanese promotion is deferred.

## Positioning

**Name:** A Word to Someone

**Tagline:** A few words. Someone out there.

**One sentence:** A small public space where short messages reach strangers, with no account needed to send or receive.

**Website:** https://a-word-to-someone.studio-orionn.com/

**Social image:** `public/ogp-en.png` (English, 1730 × 909)

**Product Hunt assets:** `marketing/assets/product-hunt-thumbnail.png` (240 × 240), `product-hunt-01.png` and `product-hunt-02.png` (both 1270 × 760). The gallery shows the actual English interface in a local browser, including an unsent example message. No production user content was captured.

**Profile bio:** A small public space for words to travel between strangers. Send a few words. See what arrives. Made by an independent creator.

The focus is an internet experiment and a moment of connection, rather than productivity software. Do not promise instant replies, guaranteed delivery, universal translation, private messaging, or complete anonymity. Google sign-in is optional for sending/receiving and required to receive hearts. Screenshots of demo words must be identified as a local demonstration, not real user activity.

## Channel order

The current cross-project selection is in [channel-strategy.md](channel-strategy.md): Reddit, Product Hunt, Show HN (maker-written), X, and kojin.dev. The list below describes the prepared materials and existing Bluesky implementation, not a traffic-based ranking. Bluesky is a supplementary channel.

1. **Product Hunt** — a launch listing that does not depend entirely on having existing social followers. Prepare the listing and gallery, connect the maker's account, then submit through its launch form. Discovery/featuring is not guaranteed. Treat the first launch as an experiment.
2. **Reddit / r/SideProject** — introduce the actual experiment and ask for feedback about the first visit. Check current community rules and account eligibility immediately before posting. Do not scatter identical posts across subreddits.
3. **Bluesky** — the implemented API channel, with four distinct English posts over ten days. Use it to support the listing and share the experiment. A new account has limited distribution by itself.
4. **X** — English copy is ready below. OAuth connection and direct API posting helpers are now implemented; see `first-launch-operations.md`. Account authorization, API billing setup, live posting, and scheduling are still pending.

Hacker News is excluded from generated/automated submissions: its current guidelines prohibit generated or AI-edited text. It remains an option only if the maker independently writes and participates there. Reddit API access needs approval; Product Hunt's API is not assumed to support product submission.

## Product Hunt fields

**Product name**

```text
A Word to Someone
```

**Tagline (under 60 characters)**

```text
Send a few words to someone you don't know
```

**Description (under 500 characters)**

```text
A small public space for short messages to travel between strangers. Each message reaches one person. Send and receive without an account. Messages leave the server after delivery; undelivered messages wait until someone can receive them, with no time-based expiry. Country or region labels give each arrival a little context. An experiment in making the internet feel a little more human, a few words at a time.
```

**Product URL (canonical URL, no tracking parameters)**

```text
https://a-word-to-someone.studio-orionn.com/
```

**Suggested maker comment**

```text
Hi, I'm the maker of A Word to Someone.

The interaction is deliberately small: write a short message, send it, and let someone you don't know receive it. You can also stay for words arriving from other people.

You don't need an account to send or receive. Google sign-in is only needed if you'd like your own words to receive hearts. Messages are public, not a private conversation, and the number of people around affects the experience.

This is an early project. I'm especially interested in the first visit: is it clear what to do, and what would make you want to come back?

Thanks for trying it.
```

**Remaining account/form work:** maker username; current pricing category confirmed against the live app (ordinary sending/receiving is free with optional support); relevant tags selected from current choices; upload the prepared thumbnail and two gallery images. Product Hunt recommends 240 × 240 for a thumbnail and 1270 × 760 for gallery images. Its form supports scheduling. No paid hunter or paid listing has been requested.

## Reddit / r/SideProject

**Title**

```text
One word from you, to one stranger somewhere in the world
```

**Body**

```text
I made A Word to Someone, a small app for sending and receiving messages, where each message goes to a single person. No account is needed to send or receive.

It lets you stay loosely connected with people around the world. Automatic filters and user reports help address harmful messages.

Try it if you like. I'd love to hear what you think.

https://a-word-to-someone.studio-orionn.com/
```

Submission page: https://www.reddit.com/r/SideProject/submit

Rules: https://www.reddit.com/r/SideProject/about/rules/

Do not automatically answer comments or imply that users, feedback, or results exist before they do. Questions from real visitors need a response grounded in what they actually wrote.

## X launch copy

```text
A few words. Someone out there.

I made a small public space where short messages reach strangers. No account needed to send or receive.

Try A Word to Someone:
https://a-word-to-someone.studio-orionn.com/
```

`public/ogp-en.png` is available as a sharing asset. The current X API helper posts text and a URL; direct media upload is not implemented. API billing/credentials are not configured.

## Timing and measurement

Start with an English campaign at **16:00 UTC** as a test slot (September: 09:00 Los Angeles, 12:00 New York, 17:00 London, 18:00 Berlin, 01:00 next day Japan). This is a practical overlap, not a claim of an optimal posting time. The actual start date remains unset until activation.

The automatic posts occur at launch, +48 hours, +120 hours, and +216 hours. On account connection, reconsider the first post if a Product Hunt listing or an actual coordinated session is ready. Never announce a fictional event or fabricated attendance.

Primary success measure: people actually sending/receiving words and returning, not just social impressions. This initial automation stores posting receipts and public aggregate health counters near posts. The counters are snapshots, not unique visitors or conversions. Links carry UTM labels, but these do not measure anything by themselves: per-source conversion attribution is not implemented. Review available Cloudflare analytics and actual feedback after the first launch before adding more channels or paid tools.

## Official sources checked on 2026-09-17

- Product Hunt launch fields, assets and scheduling: https://www.producthunt.com/launch/preparing-for-launch
- Product Hunt API scopes and write-access limitations: https://api.producthunt.com/v2/docs
- Reddit API access approval: https://support.reddithelp.com/hc/en-us/articles/42728983564564-Responsible-Builder-Policy
- Reddit community rules: https://www.reddit.com/r/SideProject/about/rules/
- HN generated-text restriction: https://news.ycombinator.com/newsguidelines.html
- Bluesky posting guide: https://docs.bsky.app/docs/tutorials/creating-a-post
- Bluesky record creation and idempotent write semantics: https://github.com/bluesky-social/atproto/blob/main/lexicons/com/atproto/repo/putRecord.json
- X API pricing: https://docs.x.com/x-api/getting-started/pricing
