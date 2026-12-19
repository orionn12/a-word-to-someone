# Launch assets

- `product-hunt-01.png`: actual local app, English locale, first-use notice accepted. 1270 × 760.
- `product-hunt-02.png`: actual local app with an unsent demonstration message in the composer. 1270 × 760.
- `product-hunt-thumbnail.png`: code-rendered typographic thumbnail. 240 × 240.
- `../../public/ogp-en.png`: English localization of the existing social image, created with the built-in imagegen tool. 1730 × 909. Original `ogp.png` is preserved.

The gallery is explicitly labeled “Local demonstration”. It does not show real users or imply live activity. Recreate the gallery with `node marketing/capture-gallery.mjs` while the local development server is running.

English image edit prompt: preserve the existing design, title, glass speech bubbles, dark background, colors and composition; replace only the Japanese tagline with “A few words. Someone out there.”
