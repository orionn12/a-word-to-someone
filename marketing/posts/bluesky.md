# Bluesky

Source: `marketing/campaign.json`. Posting script: `scripts/launch.mjs`.
Four posts at launch, +48h, +120h, +216h.

The third post was updated on 2026-09-20: one recipient per message, with no
time-based expiry before delivery. The exact text lives in `campaign.json`.

Posts are held in `marketing/campaign.json` rather than duplicated here, because
`scripts/launch.mjs` reads that file directly. Editing a copy in this folder would not
change what gets posted.
