# Transport Gaps Map · Munich this morning

> **v0.8** adds a phone-first layout (map + bottom sheet you can shrink or hide) and a **trip planner that routes around today's disruptions**. v0.7 was merged into `main` on 26 November 2026. Live at <https://evanjw2.github.io/Transport-gaps-map/>. Earlier versions (v0.2 baseline, v0.6 map explorer) remain in the git history.

Google Maps tells you *how* to get somewhere. It rarely tells you that the tram is replaced by buses after an accident, that a march is crossing Odeonsplatz this afternoon, that the Christmas market makes Marienplatz a crush, or that 4 cm of snow is coming. **Transport Gaps gathers that every morning into one friendly briefing**: what's happening, where, why it matters, and one tap to open the spot in Google Maps.

**Scan a QR code → see today's Munich → tap a pin → it opens in your Google Maps app.** It works in any phone browser with no install, plus a Chrome extension for laptops.

## Try it on your phone

<p align="center">
  <a href="https://evanjw2.github.io/Transport-gaps-map/"><img src="docs/qr-code.png" alt="QR code linking to https://evanjw2.github.io/Transport-gaps-map/" width="260"></a>
</p>

<p align="center"><strong><a href="https://evanjw2.github.io/Transport-gaps-map/">evanjw2.github.io/Transport-gaps-map</a></strong><br>Scan with your phone camera, or click the link. The live site is published from `main` with GitHub Pages and refreshed every morning.</p>

## What it shows

| | Cause | From | Label |
| --- | --- | --- | --- |
| 🚦 | Every U-Bahn, S-Bahn and tram line: on time / +4′ / ✕2 cancelled, refreshed every 2 min | MVG departure boards at 17 big stations | **Live** |
| 🚨💥🚑🔧 | Breakdowns, accidents, emergency stops, heavy traffic, with **stops not served highlighted**, sections, MVG's advice in English and **ways around it** | MVG service notices + station/line lists | **Live** |
| 🚧 | Planned works, replacement buses, moved stops | MVG service notices | **Official** |
| 🦺 | Roadworks on the carriageway today | City of Munich open data | **Official** |
| ❄️🌧️ | Snow, rain, ice for 14 districts + DWD warnings | Open-Meteo (live in browser), Deutscher Wetterdienst | **Live / Official** |
| ✊📣🎟️ | Strikes, protests, matches, markets, festivals | Team-curated [`data/events.json`](data/events.json) | **Announced** |
| 📰 | Headlines about strikes, demos, closures | Local news RSS, headline + link only | **News lead** |
| 🧪 | Example protest, strike and lift fault to show the idea | `data/events.json` | **Example** (can be hidden) |

**Plan a trip around it:** pick a start (or 📍 your location) and a destination. The planner runs in your browser on the U-Bahn, S-Bahn and tram network from MVV's timetable. It skips stops MVG says are not served and lines that are down, works around **strikes** (whole modes out) and **protest or closure areas** (a circle on the map: walks go around it, and the route gets back on at open “gateway” stations just outside), and adds live delays. For trips leaving now it then **checks MVG's live departures** for every step and plans again if a line isn't actually leaving. A “Leaving” choice plans ahead for announced strikes. It then shows your usual route next to a way around the problem, with every step, live departures and a one-tap “Open in Google Maps”. Every disruption card has a **Plan a route around this** button, and every station popup has **Route from here / to here**.

On phones the map fills the screen and the briefing sits in a **bottom sheet**: drag or tap the handle for peek / half / full, or ✕ to hide it completely. Sections fold away, and map layers sit behind one **Layers** button. On laptops, **◀ Hide panel** gives the map the full width.

Tap a line to **highlight its route** through its stations (from MVV's timetable), with its ends labelled and disrupted stops marked. Tap any highlighted stop or big station for its **live departure board** (delays, cancellations). Each disruption suggests **ways around it**: nearby stations with other lines, walking time, a one-tap walking route in Google Maps, and local tips from [`data/tips.json`](data/tips.json).

On top of the list, **heads-up rules** stack causes together: *“Odeonsplatz: expect disruption, because demonstration march + Christmas market crowds + roadworks + snow.”* The overall status for the city is 🟢 smooth / 🟠 allow extra time / 🔴 expect disruption.

## Try it (1 minute)

- **Just open it:** double-click [`extension/index.html`](extension/index.html). No server or install needed.
- **Phone on the same Wi-Fi:** `npm run serve`, then open `http://<your-laptop-ip>:8080/extension/` on the phone.
- **Anyone, anywhere:** <https://evanjw2.github.io/Transport-gaps-map/> (live on GitHub Pages), or scan the QR code above. The **Share** button in the page shows the same QR code.
- **Chrome extension:** `chrome://extensions` → Developer mode → *Load unpacked* → choose the `extension` folder. The toolbar popup shows today's status, and Google Maps gets a small “Munich: Allow extra time” card.

## Update the data

```sh
npm run morning      # fetch everything, rebuild extension/data/today.* (~2 s)
npm test             # 39 tests: parsing, stops, alternatives, line paths, heads-up rules and the trip planner (strikes, areas, gateways)
npm run lines        # rebuild line routes from MVV's timetable (weekly in the Action)
```

A GitHub Action ([`.github/workflows/morning-briefing.yml`](.github/workflows/morning-briefing.yml)) runs this every morning and whenever `data/events.json` changes. Full details, including how to add a strike or protest in 2 minutes, are in **[docs/MORNING_BRIEFING.md](docs/MORNING_BRIEFING.md)**.

## Project layout

```
data/events.json              team-curated strikes, protests, events (edit me)
data/tips.json                local workaround tips (edit me)
scripts/morning-update.mjs    fetches sources, writes the briefing
scripts/briefing.mjs          pure parsing + heads-up rules (tested in briefing.test.mjs)
scripts/import-munich.mjs     validated import of the city roadworks dataset
extension/index.html|app.js   the briefing website / phone view / extension page
extension/network.js          live line status + departure boards (browser and script)
extension/router.js           trip planner: routes around closed stops, lines down and delays (tested in router.test.mjs)
scripts/build-lines.mjs       MVV GTFS → extension/data/lines.js (line routes through stations)
extension/data/today.*        generated briefing (do not edit by hand)
extension/companion.js        small card on google.com/maps
extension/munich-map.html     advanced roadworks explorer + Google My Maps KML export
```

## Honest limits

- Morning snapshot plus live weather, not second-by-second. MVG's own app is the source of truth for departures.
- MVG notices are used from MVG's public website endpoint without a written reuse agreement. That's fine for a student demo, but needs permission before a public launch ([details](docs/MORNING_BRIEFING.md#sources-and-permissions-read-before-going-public)).
- Example scenarios are clearly marked and can be hidden with one toggle.
- The trip planner is an estimate: straight-line distances, average waits, no buses, and it only knows the problems in this briefing. Use the MVG app or Google Maps (one tap away) for exact times. Missing reports never mean “all clear”.
- No tracking, accounts or analytics. Not affiliated with Google or MVG.

## More

[Pitch walkthrough](docs/PITCH_DEMO.md) · [Team review notes](docs/TEAM_REVIEW.md) · [Feasibility review](docs/FEASIBILITY.md) · [Munich data plan](docs/MUNICH_DATA_PLAN.md) · [Delivery plan](docs/PLAN.md) · [Contributing](CONTRIBUTING.md)

The team has not selected a software license yet. Third-party data keeps its own license (see the About dialog in the app).
