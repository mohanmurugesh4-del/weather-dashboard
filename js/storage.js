/**
 * storage.js
 * Wrapper around localStorage for preferences, favorite cities, the last
 * viewed city and recent searches. Every read is guarded so corrupted data
 * can never crash the app.
 */
var ATMOS = window.ATMOS = window.ATMOS || {};

ATMOS.Storage = (function () {
  'use strict';

  const KEYS = {
    prefs: 'atmos.preferences',
    favorites: 'atmos.favorites',
    history: 'atmos.searchHistory',
    lastPlace: 'atmos.lastPlace'
  };
  const DEFAULT_PREFS = { unit: 'C', theme: 'dark', animations: 'system' };
  const MAX_HISTORY = 6;

  function read(key, fallback) {
    try {
      const raw = window.localStorage.getItem(key);
      return raw === null ? fallback : JSON.parse(raw);
    } catch (err) {
      console.warn('[ATMOS] Could not read ' + key, err);
      return fallback;
    }
  }

  function write(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (err) {
      console.warn('[ATMOS] Could not save ' + key, err);
      return false;
    }
  }

  /** Stable identity for a place. Rounding to 2 decimals makes tiny GPS drifts match. */
  function placeKey(place) {
    return Number(place.latitude).toFixed(2) + ',' + Number(place.longitude).toFixed(2);
  }

  /* ---------- Preferences ---------- */

  function getPrefs() {
    const saved = read(KEYS.prefs, {});
    return Object.assign({}, DEFAULT_PREFS, saved && typeof saved === 'object' ? saved : {});
  }

  function setPrefs(patch) {
    const next = Object.assign(getPrefs(), patch);
    write(KEYS.prefs, next);
    return next;
  }

  /* ---------- Favorites ---------- */

  function getFavorites() {
    const list = read(KEYS.favorites, []);
    return Array.isArray(list) ? list : [];
  }

  function isFavorite(place) {
    const key = placeKey(place);
    return getFavorites().some(function (f) { return placeKey(f) === key; });
  }

  /** Returns true when added, false when the place was already saved. */
  function addFavorite(place) {
    if (isFavorite(place)) return false;
    const list = getFavorites();
    list.push(place);
    write(KEYS.favorites, list);
    return true;
  }

  function removeFavorite(place) {
    const key = placeKey(place);
    write(KEYS.favorites, getFavorites().filter(function (f) { return placeKey(f) !== key; }));
  }

  /* ---------- Recent searches ---------- */

  function getHistory() {
    const list = read(KEYS.history, []);
    return Array.isArray(list) ? list : [];
  }

  function addToHistory(place) {
    const key = placeKey(place);
    const list = getHistory().filter(function (h) { return placeKey(h) !== key; });
    list.unshift(place);
    write(KEYS.history, list.slice(0, MAX_HISTORY));
  }

  function clearHistory() {
    write(KEYS.history, []);
  }

  /* ---------- Last viewed city ---------- */

  function getLastPlace() {
    const place = read(KEYS.lastPlace, null);
    return place && typeof place.latitude === 'number' ? place : null;
  }

  function setLastPlace(place) {
    write(KEYS.lastPlace, place);
  }

  return {
    placeKey: placeKey,
    getPrefs: getPrefs,
    setPrefs: setPrefs,
    getFavorites: getFavorites,
    isFavorite: isFavorite,
    addFavorite: addFavorite,
    removeFavorite: removeFavorite,
    getHistory: getHistory,
    addToHistory: addToHistory,
    clearHistory: clearHistory,
    getLastPlace: getLastPlace,
    setLastPlace: setLastPlace
  };
})();
