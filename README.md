# ATMOS – Weather Intelligence Dashboard

A dark, responsive weather dashboard built with HTML5, CSS3 and vanilla JavaScript. Chart.js draws the temperature trend and Lucide provides icons. Live data comes from [Open-Meteo](https://open-meteo.com/), which needs no API key.

## Run it

No build step. Open `index.html` in a browser, or serve the folder:

```bash
npx serve .      # or: python -m http.server 8000
```

Internet access is needed for the Open-Meteo APIs and the Chart.js and Lucide CDN scripts.

## Features

- Current conditions hero with feels-like, daily high/low, and a smooth number tween when values change
- Detail cards for humidity, wind, visibility, pressure, UV index and sunrise/sunset, each with a progress indicator
- Air quality gauge (US AQI) with PM2.5, PM10, NO₂ and O₃. Shows "Air quality data unavailable" when the API has no data.
- Horizontal 24-hour strip with the current hour highlighted, plus a Chart.js line chart with gradient fill and custom tooltips
- 7-day forecast with a temperature range bar and today highlighted
- City search with live suggestions, keyboard navigation, favorites and recent-search shortcuts
- Browser geolocation with clear messages for denied permission, unsupported browsers and timeouts
- Favorites stored in `localStorage` with duplicate prevention; saved-city cards and a manage list in Settings
- °C / °F toggle that updates every temperature and the chart
- Settings for unit, theme (dark default, light available), animations (system / on / off) and search history
- Weather effects matched to conditions: rain, storm flashes, snowfall, drifting clouds and a sun glow
- Respects `prefers-reduced-motion` by default
- Sidebar collapses into a drawer below 960px; no horizontal page overflow on phones

## Project structure

```
atmos-weather-dashboard/
├── index.html
├── README.md
├── css/
│   └── style.css        Design tokens, layout, components, responsive rules
├── js/
│   ├── storage.js       localStorage: preferences, favorites, history, last city
│   ├── weather.js       Open-Meteo requests, caching, data shaping, WMO code mapping
│   ├── ui.js            DOM rendering only (no network calls)
│   └── app.js           Entry point: events, state, search, navigation
└── assets/
    └── icons/
        └── atmos-logo.svg
```

Scripts load as classic scripts in the order `storage → weather → ui → app`, so the project also works from `file://` without a server. Shared code lives under a single `window.ATMOS` namespace.

## Notes

- **Alerts** in the notification panel are derived from forecast values (rain chance, UV, AQI, heat). They are not official weather warnings.
- Weather for each city is cached for 10 minutes to limit API calls. The dashboard refreshes itself on the same schedule.
