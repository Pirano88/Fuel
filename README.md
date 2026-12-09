# UK Fuel & EV Journey Cost Calculator

Offline-ready UK & European journey cost calculator for petrol, diesel, and EVs. Supports UK Imperial MPG, km/L, L/100km, EV tariffs with charging losses and Home + Rapid DC mix, live GBP/EUR FX, tolls and ULEZ/CAZ presets, cost splitting, vehicle comparison with break-even payback, ICE & EV unit converters, My Garage profiles, shareable trip links, and CSV trip export.

Zero build step and zero runtime CDN dependencies: installs as a standalone PWA (Chrome on Android: menu -> **Install app** / **Add to Home screen**) and works completely offline.

## Live Data
- **Weekly UK fuel baselines (keyless):** A scheduled GitHub Action (`.github/workflows/update-prices.yml`) refreshes `data/prices.json` every Tuesday from official GOV.UK DESNZ Weekly Road Fuel Prices CSV and Frankfurter ECB FX rates.
- **Exchange rate (keyless):** ECB reference rate from [Frankfurter](https://frankfurter.dev), refreshed automatically every 6 hours or by tapping the FX button.
- **Live station/EU fuel prices (optional):** Gemini with Google Search grounding. Add your own key under **Settings** (gear icon) from [Google AI Studio](https://aistudio.google.com/apikey). Your key stays in localStorage and is only sent to Google.

## Local Development & Tests
Serve the root folder with any static server (e.g. `python3 -m http.server 8000`) and run the math & parser unit tests with Node 22:

```bash
node --test tests/*.test.mjs
```

## Standalone Local Version (Single HTML File)
Build a single self-contained `.html` file (all CSS, icons, JS, and price baselines embedded) that opens directly in any browser with no server:

```bash
node scripts/build-standalone.mjs
# Output: dist/fuel-calculator-standalone.html
```

## Hosting (Installable Android PWA)
Android's **Install app** / **Add to Home screen** PWA feature requires HTTPS + `manifest.webmanifest` + `sw.js`. Two zero-cost options are configured out of the box:

### Option A: Google Firebase Hosting (Free Spark plan, `*.web.app`)
`firebase.json` is pre-configured with PWA-safe cache headers.
```bash
npm i -g firebase-tools
firebase login
firebase init hosting   # select your Firebase project; keep existing firebase.json & index.html
firebase deploy --only hosting
```
Then open `https://<your-project>.web.app` in Chrome on Android and tap **Install app**.

### Option B: GitHub Pages
GitHub Pages: Settings -> Pages -> deploy from branch `main`, folder `/ (root)`.

When you update app shell files, bump `VERSION` in `sw.js` so installed copies prompt users to refresh cleanly.
