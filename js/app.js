/**
 * app.js
 * Entry point. Wires up events, keeps the app state, and coordinates
 * weather.js (data) with ui.js (rendering) and storage.js (persistence).
 */
(function () {
  'use strict';

  const W = ATMOS.Weather;
  const S = ATMOS.Storage;
  const UI = ATMOS.UI;

  // Used on first launch, before the user has searched for anything.
  const DEFAULT_PLACE = {
    name: 'Bengaluru',
    country: 'India',
    admin1: 'Karnataka',
    latitude: 12.9716,
    longitude: 77.5946,
    timezone: 'Asia/Kolkata'
  };

  const REFRESH_MS = 10 * 60 * 1000;

  const state = {
    prefs: S.getPrefs(),
    place: null,            // place currently shown
    snapshot: null,         // last successfully loaded weather (kept if a later request fails)
    requestId: 0,           // lets stale responses be ignored
    retryAction: null,      // what the Retry button should do
    favSnapshots: {},       // placeKey -> snapshot | null (failed)
    sugg: {
      groups: [],           // [{ title, items }] currently rendered
      flat: [],             // same items in display order (for keyboard nav)
      active: -1,
      query: '',            // the text the current "Matches" list belongs to
      timer: null,
      reqId: 0
    }
  };

  const $input = document.getElementById('searchInput');
  const $form = document.getElementById('searchForm');
  const $suggestions = document.getElementById('suggestions');
  const $sidebar = document.getElementById('sidebar');
  const $overlay = document.getElementById('sidebarOverlay');
  const $menuToggle = document.getElementById('menuToggle');
  const $notifBtn = document.getElementById('notifBtn');

  /* ---------- Loading and rendering ---------- */

  /**
   * Fetches weather for a place and renders it. On failure the last good data stays
   * on screen and the status banner explains what happened.
   */
  async function loadPlace(place, opts) {
    const options = opts || {};
    const id = ++state.requestId;
    if (!options.silent) UI.setLoading(true);

    try {
      const snap = await W.getWeather(place, { force: !!options.force });
      if (id !== state.requestId) return false; // a newer request has already taken over

      state.place = place;
      state.snapshot = snap;
      state.retryAction = null;
      S.setLastPlace(place);
      if (options.remember !== false) S.addToHistory(place);

      UI.hideStatus();
      render();
      return true;
    } catch (err) {
      if (id !== state.requestId) return false;
      console.warn('[ATMOS]', err);

      state.retryAction = function () { loadPlace(place, options); };
      const hasOld = !!state.snapshot;
      const message = (err.message || 'Something went wrong while loading the weather.') +
        (hasOld ? ' Showing the last loaded data for ' + state.snapshot.place.name + '.' : '');
      UI.showStatus(message, { retry: true });
      return false;
    } finally {
      if (id === state.requestId) UI.setLoading(false);
    }
  }

  function render() {
    const snap = state.snapshot;
    if (!snap) return;
    const unit = state.prefs.unit;

    UI.renderHero(snap, unit, S.isFavorite(snap.place));
    UI.renderDetails(snap);
    UI.renderAir(snap.air);
    UI.renderHourly(snap, unit);
    UI.renderChart(snap, unit);
    UI.renderDaily(snap, unit);
    UI.renderNotifications(snap, unit);
    UI.setUpdated(snap.fetchedAt);
    document.title = snap.place.name + ' · ATMOS – Weather Intelligence Dashboard';
    renderFavoritesSection();
  }

  function renderFavoritesSection() {
    UI.renderFavorites(
      S.getFavorites(),
      state.favSnapshots,
      state.prefs.unit,
      state.snapshot ? S.placeKey(state.snapshot.place) : null,
      S.placeKey
    );
  }

  /** Re-draws everything that depends on the saved list. */
  function refreshSaved() {
    UI.renderSettings(state.prefs, S.getFavorites());
    renderFavoritesSection();
    if (state.snapshot) UI.renderHero(state.snapshot, state.prefs.unit, S.isFavorite(state.snapshot.place));
  }

  /** Loads weather for every saved city. Each one is cached, so repeat visits are cheap. */
  async function refreshFavorites() {
    const favs = S.getFavorites();
    renderFavoritesSection();
    await Promise.all(favs.map(async function (p) {
      const key = S.placeKey(p);
      try {
        state.favSnapshots[key] = await W.getWeather(p);
      } catch (err) {
        state.favSnapshots[key] = null;
      }
      renderFavoritesSection();
    }));
  }

  /* ---------- Search ---------- */

  async function searchFor(query) {
    const q = (query || '').trim();
    if (q.length < 2) {
      UI.showStatus('Type at least two letters of a city name to search.', { retry: false });
      return;
    }

    UI.setSearchBusy(true);
    UI.hideSuggestions();
    try {
      // Reuse the first suggestion when it already matches what was typed.
      const reuse = state.sugg.query.toLowerCase() === q.toLowerCase() && state.sugg.flat[0];
      const place = reuse || await W.resolveCity(q);
      $input.value = '';
      await loadPlace(place);
    } catch (err) {
      console.warn('[ATMOS]', err);
      state.retryAction = function () { searchFor(q); };
      UI.showStatus(err.message, { retry: err.kind === 'network' || err.kind === 'api' });
    } finally {
      UI.setSearchBusy(false);
    }
  }

  function choosePlace(place) {
    UI.hideSuggestions();
    $input.value = '';
    state.sugg.query = '';
    loadPlace(place);
  }

  function setSuggestions(groups, emptyMessage) {
    state.sugg.groups = groups;
    state.sugg.flat = groups.reduce(function (acc, g) { return acc.concat(g.items); }, []);
    state.sugg.active = -1;
    UI.renderSuggestions(groups, emptyMessage);
  }

  /** Shown when the search box is empty: favorites first, then recent searches. */
  function showFavoritesAndRecent() {
    state.sugg.query = '';
    setSuggestions([
      { title: 'Favorites', items: S.getFavorites() },
      { title: 'Recent searches', items: S.getHistory() }
    ], 'Type a city name to search worldwide.');
  }

  async function fetchSuggestions(q) {
    const id = ++state.sugg.reqId;
    UI.showSuggestionMessage('Searching for "' + q + '"…');
    try {
      const items = await W.searchCities(q, 5);
      if (id !== state.sugg.reqId) return;
      state.sugg.query = q;
      setSuggestions([{ title: 'Matches', items: items }], 'No cities match "' + q + '".');
    } catch (err) {
      if (id !== state.sugg.reqId) return;
      state.sugg.query = '';
      UI.showSuggestionMessage(err.message);
    }
  }

  function scheduleSuggestions() {
    clearTimeout(state.sugg.timer);
    const q = $input.value.trim();
    if (!q) {
      showFavoritesAndRecent();
      return;
    }
    if (q.length < 2) {
      UI.showSuggestionMessage('Keep typing to see matching cities.');
      return;
    }
    state.sugg.timer = setTimeout(function () { fetchSuggestions(q); }, 280);
  }

  function onSearchKeydown(e) {
    const n = state.sugg.flat.length;
    const open = UI.isSuggestionsOpen();

    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && open && n) {
      e.preventDefault();
      const down = e.key === 'ArrowDown';
      const a = state.sugg.active;
      const next = a < 0 ? (down ? 0 : n - 1) : (a + (down ? 1 : -1) + n) % n;
      state.sugg.active = next;
      UI.setActiveSuggestion(next);
    } else if (e.key === 'Escape') {
      UI.hideSuggestions();
    }
  }

  function onSearchSubmit(e) {
    e.preventDefault();
    const active = state.sugg.active;
    if (active >= 0 && state.sugg.flat[active]) {
      choosePlace(state.sugg.flat[active]);
      return;
    }
    searchFor($input.value);
  }

  /* ---------- Current location ---------- */

  async function useCurrentLocation() {
    UI.setBusy('locateBtn', true);
    try {
      const place = await W.getCurrentPosition();
      UI.toast('Using your current location', 'success');
      await loadPlace(place);
    } catch (err) {
      UI.showStatus(err.message, { retry: false });
    } finally {
      UI.setBusy('locateBtn', false);
    }
  }

  /* ---------- Favorites and preferences ---------- */

  function toggleFavorite() {
    if (!state.snapshot) return;
    const place = state.snapshot.place;
    if (S.isFavorite(place)) {
      S.removeFavorite(place);
      UI.toast(place.name + ' removed from favorites', 'info');
    } else if (S.addFavorite(place)) {
      UI.toast(place.name + ' saved to favorites', 'success');
    }
    refreshSaved();
    refreshFavorites();
  }

  function setUnit(unit) {
    if ((unit !== 'C' && unit !== 'F') || state.prefs.unit === unit) return;
    state.prefs = S.setPrefs({ unit: unit });
    UI.setUnitButtons(unit);
    UI.renderSettings(state.prefs, S.getFavorites());
    render();
    UI.toast('Temperatures now shown in °' + unit, 'success');
  }

  function setTheme(theme) {
    state.prefs = S.setPrefs({ theme: theme });
    UI.applyTheme(state.prefs.theme);
  }

  function setAnimations(pref) {
    state.prefs = S.setPrefs({ animations: pref });
    applyMotionFromPrefs();
  }

  function applyMotionFromPrefs() {
    UI.applyMotion(state.prefs.animations);
    UI.resetEffects();
    render();
  }

  /* ---------- Sidebar and section navigation ---------- */

  function setSidebar(open) {
    $sidebar.classList.toggle('is-open', open);
    $overlay.classList.toggle('is-visible', open);
    $menuToggle.setAttribute('aria-expanded', String(open));
    $menuToggle.setAttribute('aria-label', open ? 'Close navigation' : 'Open navigation');
  }

  function setActiveNav(id) {
    document.querySelectorAll('[data-nav]').forEach(function (a) {
      const on = a.dataset.nav === id;
      a.classList.toggle('is-active', on);
      if (on) a.setAttribute('aria-current', 'location');
      else a.removeAttribute('aria-current');
    });
  }

  function observeSections() {
    const sectionIO = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) setActiveNav(entry.target.id);
      });
    }, { rootMargin: '-35% 0px -55% 0px' });

    document.querySelectorAll('main section[id]').forEach(function (s) { sectionIO.observe(s); });

    // Load saved-city weather only when the favorites section is actually viewed.
    const favIO = new IntersectionObserver(function (entries) {
      if (entries.some(function (e) { return e.isIntersecting; })) refreshFavorites();
    }, { threshold: 0.15 });
    favIO.observe(document.getElementById('favorites'));
  }

  /* ---------- Event wiring ---------- */

  function bindEvents() {
    $form.addEventListener('submit', onSearchSubmit);
    $input.addEventListener('input', scheduleSuggestions);
    $input.addEventListener('keydown', onSearchKeydown);
    $input.addEventListener('focus', function () {
      if (!$input.value.trim()) showFavoritesAndRecent();
      else if (state.sugg.groups.length) UI.renderSuggestions(state.sugg.groups, '');
    });

    $suggestions.addEventListener('click', function (e) {
      const li = e.target.closest('[data-index]');
      if (!li) return;
      const place = state.sugg.flat[Number(li.dataset.index)];
      if (place) choosePlace(place);
    });

    document.getElementById('locateBtn').addEventListener('click', useCurrentLocation);
    document.getElementById('favBtn').addEventListener('click', toggleFavorite);
    document.getElementById('retryBtn').addEventListener('click', function () {
      if (state.retryAction) state.retryAction();
    });
    document.getElementById('avatar').addEventListener('click', function () {
      document.getElementById('settings').scrollIntoView({ behavior: state.prefs.animations === 'off' ? 'auto' : 'smooth' });
    });

    document.querySelectorAll('[data-unit]').forEach(function (btn) {
      btn.addEventListener('click', function () { setUnit(btn.dataset.unit); });
    });

    $notifBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      UI.toggleNotifications();
    });

    // Sidebar on small screens
    $menuToggle.addEventListener('click', function () {
      setSidebar(!$sidebar.classList.contains('is-open'));
    });
    $overlay.addEventListener('click', function () { setSidebar(false); });
    document.querySelectorAll('[data-nav]').forEach(function (a) {
      a.addEventListener('click', function () {
        if (window.innerWidth <= 960) setSidebar(false);
      });
    });

    // Settings controls
    document.querySelectorAll('input[name="unitPref"]').forEach(function (r) {
      r.addEventListener('change', function () { setUnit(r.value); });
    });
    document.getElementById('themeSelect').addEventListener('change', function (e) { setTheme(e.target.value); });
    document.getElementById('animSelect').addEventListener('change', function (e) { setAnimations(e.target.value); });
    document.getElementById('clearHistory').addEventListener('click', function () {
      S.clearHistory();
      UI.toast('Search history cleared', 'info');
    });

    // Delegated actions for favorite cards and the saved-locations list
    document.addEventListener('click', function (e) {
      // Click outside closes popovers and the suggestion list
      if (!e.target.closest('.popover-anchor')) UI.toggleNotifications(false);
      if (!e.target.closest('.search')) UI.hideSuggestions();

      const btn = e.target.closest('[data-action]');
      if (!btn) return;

      const favs = S.getFavorites();
      const place = favs[Number(btn.dataset.index)];
      if (!place) return;

      if (btn.dataset.action === 'open-fav') {
        loadPlace(place);
        document.getElementById('overview').scrollIntoView({ behavior: state.prefs.animations === 'off' ? 'auto' : 'smooth' });
      } else if (btn.dataset.action === 'remove-fav') {
        S.removeFavorite(place);
        UI.toast(place.name + ' removed from favorites', 'info');
        refreshSaved();
      }
    });

    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      UI.toggleNotifications(false);
      setSidebar(false);
    });

    window.addEventListener('offline', function () {
      UI.showStatus("You're offline. Showing the last loaded data.", { retry: false, tone: 'info' });
    });
    window.addEventListener('online', function () {
      UI.hideStatus();
      if (state.place) loadPlace(state.place, { silent: true });
    });

    // Follow the OS reduced-motion setting live when the preference is "system"
    if (window.matchMedia) {
      window.matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', function () {
        if (state.prefs.animations === 'system') applyMotionFromPrefs();
      });
    }
  }

  /* ---------- Startup ---------- */

  function init() {
    UI.applyMotion(state.prefs.animations);
    UI.applyTheme(state.prefs.theme);
    UI.setUnitButtons(state.prefs.unit);
    UI.renderSettings(state.prefs, S.getFavorites());
    UI.setGreeting();
    bindEvents();
    observeSections();

    setInterval(UI.tickUpdated, 30 * 1000);
    setInterval(function () {
      if (!document.hidden && state.place) loadPlace(state.place, { silent: true, remember: false });
    }, REFRESH_MS);

    const start = S.getLastPlace() || DEFAULT_PLACE;
    loadPlace(start, { remember: false }).finally(UI.hideLoader);
  }

  init();
})();
