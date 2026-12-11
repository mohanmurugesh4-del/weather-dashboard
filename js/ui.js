/**
 * ui.js
 * DOM rendering only. Functions receive plain data (from weather.js / storage.js)
 * and write it to the page. No network calls happen here.
 */
var ATMOS = window.ATMOS = window.ATMOS || {};

ATMOS.UI = (function () {
  'use strict';

  const W = ATMOS.Weather;
  const $ = function (sel) { return document.querySelector(sel); };
  const byId = function (id) { return document.getElementById(id); };

  let chartRef = null;
  // The chart's tooltip reads from here so it always reflects the latest city and unit.
  const chartMeta = { snap: null, unit: 'C' };
  let updatedAt = null;

  /* ---------- Small helpers ---------- */

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function setText(id, text) {
    const el = byId(id);
    if (el) el.textContent = text;
  }

  function clamp(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
  }

  function round(v, digits) {
    const p = Math.pow(10, digits || 0);
    return Math.round(v * p) / p;
  }

  function motionOn() {
    return document.documentElement.getAttribute('data-motion') !== 'off';
  }

  function tempText(celsius, unit) {
    const v = W.convertTemp(celsius, unit);
    return v === null ? '--' : Math.round(v) + '°';
  }

  function icons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons();
    }
  }

  /* ---------- Time formatting ----------
     Open-Meteo returns wall-clock times for the city ("2026-12-10T19:15").
     We format those digits in UTC so the browser's own timezone can't shift them. */

  function parseWall(str) {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(str || '');
    if (!m) return null;
    return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)));
  }

  function fmtDateTime(str) {
    const d = parseWall(str);
    return d ? d.toLocaleString('en-US', { weekday: 'long', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }) : '—';
  }

  function fmtClock(str) {
    const d = parseWall(str);
    return d ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }) : '--';
  }

  function fmtHour(str) {
    const d = parseWall(str);
    return d ? d.toLocaleTimeString('en-US', { hour: 'numeric', timeZone: 'UTC' }).replace(' ', '') : '--';
  }

  function fmtWeekday(str) {
    const d = parseWall(str);
    return d ? d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }) : '--';
  }

  function fmtShortDate(str) {
    const d = parseWall(str);
    return d ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : '';
  }

  function minutesOfDay(str) {
    const d = parseWall(str);
    return d ? d.getUTCHours() * 60 + d.getUTCMinutes() : null;
  }

  /* ---------- Motion, theme, loader, status ---------- */

  /** Applies the animation preference. 'system' follows prefers-reduced-motion. */
  function applyMotion(pref) {
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const on = pref === 'on' ? true : pref === 'off' ? false : !reduce;
    document.documentElement.setAttribute('data-motion', on ? 'on' : 'off');
    return on;
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme === 'light' ? 'light' : 'dark');
  }

  function hideLoader() {
    const loader = byId('loader');
    if (loader) loader.classList.add('is-hidden');
  }

  function setLoading(on) {
    byId('app').classList.toggle('is-loading', on);
    byId('main').setAttribute('aria-busy', String(on));
  }

  function setSearchBusy(on) {
    byId('searchForm').classList.toggle('is-busy', on);
  }

  function showStatus(message, opts) {
    const bar = byId('statusBar');
    const options = opts || {};
    byId('statusText').textContent = message;
    byId('retryBtn').hidden = !options.retry;
    bar.classList.toggle('is-info', options.tone === 'info');
    bar.hidden = false;
  }

  function hideStatus() {
    byId('statusBar').hidden = true;
  }

  function toast(message, tone) {
    const wrap = byId('toasts');
    const el = document.createElement('div');
    el.className = 'toast' + (tone ? ' is-' + tone : '');
    el.setAttribute('role', 'status');
    el.textContent = message;
    wrap.appendChild(el);
    setTimeout(function () {
      el.classList.add('is-exiting');
      setTimeout(function () { el.remove(); }, 300);
    }, 3200);
  }

  function setGreeting() {
    const h = new Date().getHours();
    const part = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
    setText('greeting', part + ', welcome back!');
  }

  /** Shows "Updated 3 min ago" and the local time. Called on a timer as well. */
  function setUpdated(ts) {
    updatedAt = ts || updatedAt;
    tickUpdated();
  }

  function tickUpdated() {
    if (!updatedAt) return;
    const mins = Math.floor((Date.now() - updatedAt) / 60000);
    const ago = mins < 1 ? 'just now' : mins < 60 ? mins + ' min ago' : Math.floor(mins / 60) + ' h ago';
    const clock = new Date(updatedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    setText('lastUpdated', 'Updated ' + ago + ' · ' + clock);
  }

  function setUnitButtons(unit) {
    document.querySelectorAll('[data-unit]').forEach(function (btn) {
      btn.setAttribute('aria-pressed', String(btn.dataset.unit === unit));
    });
  }

  /* ---------- Number tween (smooth temperature changes) ---------- */

  function tween(el, target) {
    if (!el) return;
    const token = (el._tween || 0) + 1;
    el._tween = token;

    if (target === null || target === undefined || isNaN(target)) {
      el.textContent = '--';
      el.dataset.raw = '';
      return;
    }

    const from = parseFloat(el.dataset.raw);
    el.dataset.raw = String(target);

    if (isNaN(from) || !motionOn()) {
      el.textContent = Math.round(target);
      return;
    }

    const start = performance.now();
    const duration = 650;
    function step(now) {
      if (el._tween !== token) return; // a newer value has taken over
      const t = clamp((now - start) / duration, 0, 1);
      const eased = 1 - Math.pow(1 - t, 3);
      el.textContent = Math.round(from + (target - from) * eased);
      if (t < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  /* ---------- Weather effects (rain, snow, clouds, sun glow) ---------- */

  /** Clears the effects layer so it rebuilds on the next render (used when animation settings change). */
  function resetEffects() {
    const fx = byId('fx');
    if (fx) {
      fx.dataset.key = '';
      fx.innerHTML = '';
    }
  }

  function makeEl(cls, styles) {
    const el = document.createElement('div');
    el.className = cls;
    Object.keys(styles || {}).forEach(function (k) { el.style[k] = styles[k]; });
    return el;
  }

  function applyEffects(group, isNight) {
    const fx = byId('fx');
    const key = group + (isNight ? ':night' : ':day');
    if (fx.dataset.key === key) return;
    fx.dataset.key = key;
    fx.innerHTML = '';
    if (!motionOn()) return;

    const rnd = Math.random;

    if (group === 'rain' || group === 'storm') {
      for (let i = 0; i < 36; i++) {
        fx.appendChild(makeEl('drop', {
          left: (rnd() * 100).toFixed(1) + '%',
          animationDuration: (0.7 + rnd() * 0.6).toFixed(2) + 's',
          animationDelay: (-rnd() * 2).toFixed(2) + 's'
        }));
      }
    }

    if (group === 'storm') {
      fx.appendChild(makeEl('flash', {}));
    }

    if (group === 'snow') {
      for (let i = 0; i < 30; i++) {
        const size = (3 + rnd() * 4).toFixed(1) + 'px';
        fx.appendChild(makeEl('flake', {
          left: (rnd() * 100).toFixed(1) + '%',
          width: size,
          height: size,
          animationDuration: (6 + rnd() * 6).toFixed(2) + 's',
          animationDelay: (-rnd() * 10).toFixed(2) + 's'
        }));
      }
    }

    if (group === 'cloud' || group === 'fog') {
      for (let i = 0; i < 3; i++) {
        fx.appendChild(makeEl('cloud-fx', {
          top: (8 + i * 22 + rnd() * 8).toFixed(0) + '%',
          animationDuration: (26 + rnd() * 14).toFixed(1) + 's',
          animationDelay: (-rnd() * 30).toFixed(1) + 's',
          opacity: String(0.5 + rnd() * 0.4)
        }));
      }
    }

    if (group === 'clear' && !isNight) {
      fx.appendChild(makeEl('sun-glow', {}));
    }
  }

  /* ---------- Hero card ---------- */

  function coordsLabel(place) {
    return Number(place.latitude).toFixed(2) + '°, ' + Number(place.longitude).toFixed(2) + '°';
  }

  function heroNote(c) {
    const wind = c.windKmh == null ? '--' : Math.round(c.windKmh) + ' km/h';
    const humidity = c.humidity == null ? '--' : c.humidity + '%';
    return 'Wind ' + wind + ' · Humidity ' + humidity;
  }

  function renderHero(snap, unit, isFav) {
    const c = snap.current;
    const place = snap.place;
    const today = snap.daily[0] || {};
    const hero = byId('hero');

    hero.dataset.group = c.description.group;
    setText('heroCity', place.name);
    setText('heroCountry', place.isCurrent ? coordsLabel(place) : (place.country || place.admin1 || ''));
    setText('heroTime', fmtDateTime(snap.localTime));
    setText('heroUnit', '°' + unit);
    tween(byId('heroTemp'), W.convertTemp(c.tempC, unit));
    byId('heroIcon').innerHTML = '<i data-lucide="' + esc(c.description.icon) + '" aria-hidden="true"></i>';
    setText('heroCondition', c.description.label);
    setText('heroDesc', heroNote(c));
    setText('heroFeels', tempText(c.apparentC, unit));
    setText('heroHigh', tempText(today.maxC, unit));
    setText('heroLow', tempText(today.minC, unit));

    const fav = byId('favBtn');
    const favLabel = isFav ? 'Remove from favorites' : 'Save to favorites';
    fav.setAttribute('aria-pressed', String(isFav));
    fav.setAttribute('aria-label', favLabel);
    fav.title = favLabel;
    fav.classList.toggle('is-on', isFav);

    applyEffects(c.description.group, !c.isDay);
    icons();
  }

  /* ---------- Detail cards ---------- */

  function setBar(id, value, max) {
    const el = byId(id);
    if (!el) return;
    const pct = value == null || isNaN(value) ? 0 : clamp(value / max, 0, 1) * 100;
    el.style.width = pct.toFixed(1) + '%';
  }

  function windLabel(kmh) {
    if (kmh == null) return 'Wind data unavailable';
    if (kmh < 2) return 'Calm';
    if (kmh < 20) return 'Light breeze';
    if (kmh < 40) return 'Moderate wind';
    if (kmh < 60) return 'Strong wind';
    return 'Gale-force wind';
  }

  function visibilityLabel(km) {
    if (km == null) return 'Visibility data unavailable';
    if (km >= 10) return 'Excellent visibility';
    if (km >= 5) return 'Good visibility';
    if (km >= 2) return 'Reduced visibility';
    return 'Poor visibility';
  }

  function renderDetails(snap) {
    const c = snap.current;
    const today = snap.daily[0] || {};

    setText('humidityValue', c.humidity == null ? '--' : c.humidity + '%');
    setBar('humidityBar', c.humidity, 100);
    setText('humidityDesc', c.humidity == null ? 'Humidity unavailable'
      : c.humidity >= 70 ? 'Muggy — the air feels heavy'
      : c.humidity >= 40 ? 'Comfortable range' : 'Dry air');

    setText('windValue', c.windKmh == null ? '--' : Math.round(c.windKmh) + ' km/h');
    setBar('windBar', c.windKmh, 60);
    setText('windDesc', windLabel(c.windKmh));

    setText('visibilityValue', c.visibilityKm == null ? '--' : round(c.visibilityKm, 1) + ' km');
    setBar('visibilityBar', c.visibilityKm, 20);
    setText('visibilityDesc', visibilityLabel(c.visibilityKm));

    setText('pressureValue', c.pressureHpa == null ? '--' : Math.round(c.pressureHpa) + ' hPa');
    setBar('pressureBar', c.pressureHpa == null ? null : c.pressureHpa - 970, 70);
    setText('pressureDesc', c.pressureHpa == null ? 'Pressure unavailable'
      : c.pressureHpa >= 1013 ? 'At or above standard sea-level pressure'
      : 'Below standard pressure, often unsettled weather');

    const uv = c.uvIndex;
    const uvCat = uv == null ? null : W.uvCategory(uv);
    setText('uvValue', uv == null ? '--' : String(round(uv, 1)));
    setBar('uvBar', uv, 11);
    byId('uvBar').style.background = uvCat ? uvCat.color : '';
    setText('uvDesc', uvCat ? uvCat.label + ' risk' + (uvCat.label === 'Low' ? '' : ' · use sun protection') : 'UV data unavailable');

    const rise = minutesOfDay(today.sunrise);
    const set = minutesOfDay(today.sunset);
    const now = minutesOfDay(snap.localTime);
    const hasDay = rise !== null && set !== null && now !== null && set > rise;
    const progress = hasDay ? clamp((now - rise) / (set - rise), 0, 1) : null;

    setText('sunriseValue', fmtClock(today.sunrise));
    setText('sunsetDesc', 'Sunset ' + fmtClock(today.sunset));
    setBar('sunBar', progress, 1);
    setText('sunProgressDesc', progress === null ? 'Daylight data unavailable'
      : now < rise ? 'Sunrise is still ahead'
      : now > set ? 'The sun has set'
      : Math.round(progress * 100) + '% of daylight has passed');
  }

  /* ---------- Air quality ---------- */

  function fmtPollutant(v) {
    return v == null ? '--' : Math.round(v) + ' µg/m³';
  }

  function renderAir(air) {
    const ok = !!(air && air.available && air.aqi != null);
    const cat = ok ? W.aqiCategory(air.aqi) : null;

    byId('airCard').classList.toggle('is-unavailable', !ok);
    setText('aqiValue', ok ? String(Math.round(air.aqi)) : '--');
    setText('aqiCategory', ok ? cat.label : 'Air quality data unavailable');

    const fill = byId('gaugeFill');
    fill.setAttribute('stroke-dasharray', (ok ? clamp(air.aqi / 300, 0, 1) * 100 : 0) + ' 100');
    fill.style.stroke = ok ? cat.color : 'transparent';

    setText('pm25Value', ok ? fmtPollutant(air.pm25) : '--');
    setText('pm10Value', ok ? fmtPollutant(air.pm10) : '--');
    setText('no2Value', ok ? fmtPollutant(air.no2) : '--');
    setText('o3Value', ok ? fmtPollutant(air.o3) : '--');
  }

  /* ---------- Hourly strip ---------- */

  function renderHourly(snap, unit) {
    const track = byId('hourlyTrack');
    track.innerHTML = snap.hourly.map(function (h, i) {
      return '<li class="hour-card' + (i === 0 ? ' is-current' : '') + '"' + (i === 0 ? ' aria-current="time"' : '') + '>' +
        '<span class="hour-label">' + (i === 0 ? 'Now' : fmtHour(h.time)) + '</span>' +
        '<i data-lucide="' + esc(h.desc.icon) + '" aria-hidden="true"></i>' +
        '<span class="hour-temp">' + tempText(h.tempC, unit) + '</span>' +
        '<span class="hour-precip" title="Chance of precipitation"><i data-lucide="droplet" aria-hidden="true"></i>' +
        (h.precipChance == null ? '—' : h.precipChance + '%') + '</span>' +
        '</li>';
    }).join('');
    track.scrollLeft = 0;
    icons();
  }

  /* ---------- Temperature chart ---------- */

  function renderChart(snap, unit) {
    const canvas = byId('tempChart');
    const note = byId('chartNote');
    chartMeta.snap = snap;
    chartMeta.unit = unit;

    if (!window.Chart) {
      note.hidden = false;
      note.textContent = 'The chart library could not load. Check your connection to see the temperature graph.';
      return;
    }
    note.hidden = true;

    const labels = snap.hourly.map(function (h, i) { return i === 0 ? 'Now' : fmtHour(h.time); });
    const data = snap.hourly.map(function (h) {
      const v = W.convertTemp(h.tempC, unit);
      return v === null ? null : round(v, 1);
    });

    if (chartRef) {
      chartRef.data.labels = labels;
      chartRef.data.datasets[0].data = data;
      chartRef.options.animation.duration = motionOn() ? 800 : 0;
      chartRef.update();
      return;
    }

    chartRef = new Chart(canvas.getContext('2d'), {
      type: 'line',
      data: {
        labels: labels,
        datasets: [{
          label: 'Temperature',
          data: data,
          tension: 0.4,
          borderColor: '#60A5FA',
          borderWidth: 2.5,
          fill: true,
          pointRadius: 0,
          pointHoverRadius: 6,
          pointHoverBackgroundColor: '#60A5FA',
          pointHoverBorderColor: '#F8FAFC',
          pointHoverBorderWidth: 2,
          backgroundColor: function (context) {
            const chart = context.chart;
            const area = chart.chartArea;
            if (!area) return 'rgba(96,165,250,0.2)';
            const g = chart.ctx.createLinearGradient(0, area.top, 0, area.bottom);
            g.addColorStop(0, 'rgba(96,165,250,0.45)');
            g.addColorStop(1, 'rgba(167,139,250,0)');
            return g;
          }
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        animation: { duration: motionOn() ? 800 : 0, easing: 'easeOutQuart' },
        scales: {
          x: {
            grid: { display: false },
            border: { display: false },
            ticks: { color: '#94A3B8', maxRotation: 0, autoSkip: true, maxTicksLimit: 8 }
          },
          y: {
            grid: { color: 'rgba(148,163,184,0.08)' },
            border: { display: false },
            ticks: { color: '#94A3B8', callback: function (v) { return v + '°'; } }
          }
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: '#0B1222',
            titleColor: '#F8FAFC',
            bodyColor: '#CBD5E1',
            borderColor: 'rgba(96,165,250,0.35)',
            borderWidth: 1,
            padding: 12,
            displayColors: false,
            callbacks: {
              title: function (items) {
                const i = items[0].dataIndex;
                return i === 0 ? 'Now' : fmtHour(chartMeta.snap.hourly[i].time);
              },
              label: function (ctx) {
                const h = chartMeta.snap.hourly[ctx.dataIndex];
                return ctx.parsed.y + '°' + chartMeta.unit + ' · ' + h.desc.label;
              }
            }
          }
        }
      }
    });
  }

  /* ---------- 7-day forecast ---------- */

  function renderDaily(snap, unit) {
    const days = snap.daily;
    const mins = days.map(function (d) { return d.minC; }).filter(function (v) { return v != null; });
    const maxs = days.map(function (d) { return d.maxC; }).filter(function (v) { return v != null; });
    const lo = mins.length ? Math.min.apply(null, mins) : 0;
    const hi = maxs.length ? Math.max.apply(null, maxs) : 1;
    const span = Math.max(hi - lo, 1);

    byId('dailyList').innerHTML = days.map(function (d, i) {
      const left = clamp(((d.minC == null ? lo : d.minC) - lo) / span * 100, 0, 96);
      const width = d.minC == null || d.maxC == null ? 4 : Math.max(((d.maxC - d.minC) / span) * 100, 4);
      return '<li class="day-row' + (i === 0 ? ' is-today' : '') + '"' + (i === 0 ? ' aria-current="date"' : '') + '>' +
        '<div class="day-name"><strong>' + (i === 0 ? 'Today' : esc(fmtWeekday(d.date))) + '</strong><span>' + esc(fmtShortDate(d.date)) + '</span></div>' +
        '<i data-lucide="' + esc(d.desc.icon) + '" aria-hidden="true"></i>' +
        '<span class="day-cond">' + esc(d.desc.label) + '</span>' +
        '<span class="day-precip" title="Chance of precipitation"><i data-lucide="droplet" aria-hidden="true"></i>' +
        (d.precipChance == null ? '—' : d.precipChance + '%') + '</span>' +
        '<div class="range">' +
        '<span class="range-low">' + tempText(d.minC, unit) + '</span>' +
        '<div class="range-track"><div class="range-fill" style="left:' + left.toFixed(1) + '%;width:' + width.toFixed(1) + '%"></div></div>' +
        '<span class="range-high">' + tempText(d.maxC, unit) + '</span>' +
        '</div></li>';
    }).join('');
    icons();
  }

  /* ---------- Alerts (derived from forecast data, not official warnings) ---------- */

  function renderNotifications(snap, unit) {
    const alerts = [];
    const next6 = snap.hourly.slice(0, 6);
    const maxRain = Math.max.apply(null, next6.map(function (h) { return h.precipChance == null ? 0 : h.precipChance; }).concat([0]));
    if (maxRain >= 50) alerts.push({ tone: 'info', text: 'Rain is likely in the next few hours (up to ' + maxRain + '%).' });

    const uv = snap.current.uvIndex;
    if (uv != null && uv >= 8) alerts.push({ tone: 'warn', text: 'UV index is ' + round(uv, 1) + ' (' + W.uvCategory(uv).label.toLowerCase() + '). Use sun protection.' });

    const aqi = snap.air && snap.air.available ? snap.air.aqi : null;
    if (aqi != null && aqi > 100) alerts.push({ tone: 'warn', text: 'Air quality is ' + W.aqiCategory(aqi).label.toLowerCase() + ' (US AQI ' + Math.round(aqi) + ').' });

    const high = snap.daily[0] ? snap.daily[0].maxC : null;
    if (high != null && high >= 35) alerts.push({ tone: 'warn', text: 'Hot day ahead with a high of ' + tempText(high, unit) + '.' });

    byId('notifPanel').innerHTML =
      '<p class="popover-title">Alerts for ' + esc(snap.place.name) + '</p>' +
      (alerts.length
        ? '<ul class="alert-list">' + alerts.map(function (a) {
            return '<li class="alert is-' + a.tone + '">' + esc(a.text) + '</li>';
          }).join('') + '</ul>'
        : '<p class="muted">No active alerts. Nothing in the forecast needs attention right now.</p>') +
      '<p class="popover-note">Based on forecast data, not official weather warnings.</p>';

    byId('notifDot').hidden = alerts.length === 0;
  }

  function toggleNotifications(force) {
    const panel = byId('notifPanel');
    const btn = byId('notifBtn');
    const open = typeof force === 'boolean' ? force : panel.hidden;
    panel.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
    return open;
  }

  /* ---------- Search suggestions ---------- */

  /**
   * groups: [{ title, items }]. Items are numbered across all groups so keyboard
   * navigation can follow the same order the app stores.
   */
  function renderSuggestions(groups, emptyMessage) {
    const list = byId('suggestions');
    const input = byId('searchInput');
    let index = 0;
    let html = '';

    groups.forEach(function (g) {
      if (!g.items.length) return;
      html += '<li class="sugg-group" role="presentation">' + esc(g.title) + '</li>';
      g.items.forEach(function (p) {
        const sub = [p.admin1, p.country].filter(Boolean).join(', ');
        html += '<li class="sugg-item" role="option" id="sugg-' + index + '" data-index="' + index + '" aria-selected="false">' +
          '<i data-lucide="map-pin" aria-hidden="true"></i>' +
          '<span><strong>' + esc(p.name) + '</strong><small>' + esc(sub) + '</small></span></li>';
        index++;
      });
    });

    if (!index) {
      html = '<li class="sugg-empty" role="presentation">' + esc(emptyMessage || 'No matches.') + '</li>';
    }

    list.innerHTML = html;
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    input.removeAttribute('aria-activedescendant');
    icons();
  }

  function showSuggestionMessage(text) {
    renderSuggestions([], text);
  }

  function hideSuggestions() {
    byId('suggestions').hidden = true;
    byId('searchInput').setAttribute('aria-expanded', 'false');
    byId('searchInput').removeAttribute('aria-activedescendant');
  }

  function isSuggestionsOpen() {
    return !byId('suggestions').hidden;
  }

  function setActiveSuggestion(i) {
    const input = byId('searchInput');
    document.querySelectorAll('.sugg-item').forEach(function (li) {
      const on = Number(li.dataset.index) === i;
      li.classList.toggle('is-active', on);
      li.setAttribute('aria-selected', String(on));
      if (on) {
        input.setAttribute('aria-activedescendant', li.id);
        li.scrollIntoView({ block: 'nearest' });
      }
    });
  }

  /* ---------- Favorites ---------- */

  /**
   * favs: saved places. snapshots: placeKey -> snapshot, null (failed) or undefined (loading).
   */
  function renderFavorites(favs, snapshots, unit, activeKey, placeKeyFn) {
    const grid = byId('favGrid');
    const empty = byId('favEmpty');
    empty.hidden = favs.length > 0;
    grid.hidden = favs.length === 0;

    grid.innerHTML = favs.map(function (p, i) {
      const key = placeKeyFn(p);
      const s = snapshots[key];
      let body;
      if (s === undefined) {
        body = '<div class="skeleton-line" aria-hidden="true"></div>';
      } else if (s === null) {
        body = '<p class="muted fav-note">Weather unavailable right now.</p>';
      } else {
        body = '<div class="fav-body">' +
          '<i data-lucide="' + esc(s.current.description.icon) + '" aria-hidden="true"></i>' +
          '<span class="fav-temp">' + tempText(s.current.tempC, unit) + '</span>' +
          '<span class="muted">' + esc(s.current.description.label) + '</span>' +
          '</div>';
      }
      return '<article class="card fav-card' + (key === activeKey ? ' is-active' : '') + '">' +
        '<div class="fav-head"><div><strong>' + esc(p.name) + '</strong><small>' + esc(p.country || '') + '</small></div>' +
        '<button class="icon-btn fav-remove" type="button" data-action="remove-fav" data-index="' + i + '" aria-label="Remove ' + esc(p.name) + ' from favorites" title="Remove"><i data-lucide="x" aria-hidden="true"></i></button></div>' +
        body +
        '<button class="btn btn-ghost fav-open" type="button" data-action="open-fav" data-index="' + i + '">View forecast</button>' +
        '</article>';
    }).join('');
    icons();
  }

  /* ---------- Settings ---------- */

  function renderSettings(prefs, favs) {
    document.querySelectorAll('input[name="unitPref"]').forEach(function (r) {
      r.checked = r.value === prefs.unit;
    });
    byId('themeSelect').value = prefs.theme;
    byId('animSelect').value = prefs.animations;

    byId('savedList').innerHTML = favs.length
      ? favs.map(function (p, i) {
          return '<li><span><strong>' + esc(p.name) + '</strong> <small class="muted">' + esc(p.country || '') + '</small></span>' +
            '<button class="btn btn-ghost btn-sm" type="button" data-action="remove-fav" data-index="' + i + '">Remove</button></li>';
        }).join('')
      : '<li class="muted">No saved locations yet. Star a city to save it here.</li>';
  }

  /* ---------- Map placeholder ---------- */

  function setMapLayer(layer) {
    document.querySelectorAll('[data-layer]').forEach(function (btn) {
      btn.setAttribute('aria-pressed', String(btn.dataset.layer === layer));
    });
    setText('mapLayerName', layer.charAt(0).toUpperCase() + layer.slice(1));
  }

  /* ---------- Misc ---------- */

  function setBusy(id, on) {
    const el = byId(id);
    if (el) el.disabled = on;
  }

  return {
    esc: esc,
    icons: icons,
    applyMotion: applyMotion,
    applyTheme: applyTheme,
    hideLoader: hideLoader,
    setLoading: setLoading,
    setSearchBusy: setSearchBusy,
    showStatus: showStatus,
    hideStatus: hideStatus,
    toast: toast,
    setGreeting: setGreeting,
    setUpdated: setUpdated,
    tickUpdated: tickUpdated,
    setUnitButtons: setUnitButtons,
    resetEffects: resetEffects,
    renderHero: renderHero,
    renderDetails: renderDetails,
    renderAir: renderAir,
    renderHourly: renderHourly,
    renderChart: renderChart,
    renderDaily: renderDaily,
    renderNotifications: renderNotifications,
    toggleNotifications: toggleNotifications,
    renderSuggestions: renderSuggestions,
    showSuggestionMessage: showSuggestionMessage,
    hideSuggestions: hideSuggestions,
    isSuggestionsOpen: isSuggestionsOpen,
    setActiveSuggestion: setActiveSuggestion,
    renderFavorites: renderFavorites,
    renderSettings: renderSettings,
    setMapLayer: setMapLayer,
    setBusy: setBusy
  };
})();
