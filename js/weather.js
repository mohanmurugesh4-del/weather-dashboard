/**
 * weather.js
 * All network access and data shaping. Talks to the Open-Meteo APIs (no key
 * required) and returns a clean snapshot that the UI can render. Nothing in
 * this file touches the DOM.
 */
var ATMOS = window.ATMOS = window.ATMOS || {};

ATMOS.Weather = (function () {
  'use strict';

  const GEO_URL = 'https://geocoding-api.open-meteo.com/v1/search';
  const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
  const AIR_URL = 'https://air-quality-api.open-meteo.com/v1/air-quality';
  const CACHE_TTL_MS = 10 * 60 * 1000;   // avoid re-fetching the same place within 10 minutes
  const REQUEST_TIMEOUT_MS = 12000;

  const cache = new Map();

  /** Error with a `kind` so the UI can pick the right message and retry behaviour. */
  class WeatherError extends Error {
    constructor(kind, message) {
      super(message);
      this.name = 'WeatherError';
      this.kind = kind; // 'network' | 'api' | 'invalid-city' | 'permission' | 'geolocation' | 'unsupported'
    }
  }

  /* ---------- WMO weather codes (used by Open-Meteo) ---------- */

  // [label, day icon, visual group]. Lucide icon names are used by the UI.
  const WMO = {
    0: ['Clear sky', 'sun', 'clear'],
    1: ['Mainly clear', 'sun', 'clear'],
    2: ['Partly cloudy', 'cloud-sun', 'cloud'],
    3: ['Overcast', 'cloud', 'cloud'],
    45: ['Fog', 'cloud-fog', 'fog'],
    48: ['Freezing fog', 'cloud-fog', 'fog'],
    51: ['Light drizzle', 'cloud-drizzle', 'rain'],
    53: ['Moderate drizzle', 'cloud-drizzle', 'rain'],
    55: ['Dense drizzle', 'cloud-drizzle', 'rain'],
    56: ['Light freezing drizzle', 'cloud-drizzle', 'rain'],
    57: ['Dense freezing drizzle', 'cloud-drizzle', 'rain'],
    61: ['Slight rain', 'cloud-rain', 'rain'],
    63: ['Moderate rain', 'cloud-rain', 'rain'],
    65: ['Heavy rain', 'cloud-rain', 'rain'],
    66: ['Light freezing rain', 'cloud-rain', 'rain'],
    67: ['Heavy freezing rain', 'cloud-rain', 'rain'],
    71: ['Slight snow', 'cloud-snow', 'snow'],
    73: ['Moderate snow', 'cloud-snow', 'snow'],
    75: ['Heavy snow', 'snowflake', 'snow'],
    77: ['Snow grains', 'snowflake', 'snow'],
    80: ['Slight rain showers', 'cloud-rain', 'rain'],
    81: ['Moderate rain showers', 'cloud-rain', 'rain'],
    82: ['Violent rain showers', 'cloud-rain', 'rain'],
    85: ['Slight snow showers', 'cloud-snow', 'snow'],
    86: ['Heavy snow showers', 'snowflake', 'snow'],
    95: ['Thunderstorm', 'cloud-lightning', 'storm'],
    96: ['Thunderstorm with hail', 'cloud-lightning', 'storm'],
    99: ['Severe thunderstorm with hail', 'cloud-lightning', 'storm']
  };

  /** Turns a WMO code into a label, an icon and a visual group for animations. */
  function describeWeather(code, isDay) {
    const entry = WMO[code];
    if (!entry) {
      return { label: 'Conditions unavailable', icon: 'cloud', group: 'cloud', isNight: !isDay };
    }
    let icon = entry[1];
    if (!isDay) {
      if (icon === 'sun') icon = 'moon';
      if (icon === 'cloud-sun') icon = 'cloud-moon';
    }
    return { label: entry[0], icon: icon, group: entry[2], isNight: !isDay };
  }

  /* ---------- Classification helpers ---------- */

  function aqiCategory(aqi) {
    if (aqi <= 50) return { label: 'Good', color: '#34D399' };
    if (aqi <= 100) return { label: 'Moderate', color: '#FBBF24' };
    if (aqi <= 150) return { label: 'Unhealthy for sensitive groups', color: '#FB923C' };
    if (aqi <= 200) return { label: 'Unhealthy', color: '#F87171' };
    if (aqi <= 300) return { label: 'Very unhealthy', color: '#C084FC' };
    return { label: 'Hazardous', color: '#BE123C' };
  }

  function uvCategory(uv) {
    if (uv < 3) return { label: 'Low', color: '#34D399' };
    if (uv < 6) return { label: 'Moderate', color: '#FBBF24' };
    if (uv < 8) return { label: 'High', color: '#FB923C' };
    if (uv < 11) return { label: 'Very high', color: '#F87171' };
    return { label: 'Extreme', color: '#C084FC' };
  }

  /** Converts a Celsius value into the requested unit. Returns null for missing data. */
  function convertTemp(celsius, unit) {
    if (typeof celsius !== 'number' || !isFinite(celsius)) return null;
    return unit === 'F' ? (celsius * 9) / 5 + 32 : celsius;
  }

  /* ---------- Network helpers ---------- */

  async function fetchJson(baseUrl, params) {
    const url = baseUrl + '?' + new URLSearchParams(params).toString();
    let response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (err) {
      throw new WeatherError('network', 'Network request failed. Check your connection and try again.');
    }

    if (!response.ok) {
      let reason = '';
      try {
        reason = (await response.json()).reason || '';
      } catch (_) { /* body was not JSON */ }
      throw new WeatherError('api', 'The weather service returned an error (' + response.status + ')' + (reason ? ': ' + reason : '.'));
    }

    try {
      return await response.json();
    } catch (_) {
      throw new WeatherError('api', 'The weather service sent a response ATMOS could not read.');
    }
  }

  function num(value) {
    return typeof value === 'number' && isFinite(value) ? value : null;
  }

  function pick(arr, i) {
    return Array.isArray(arr) && i < arr.length ? arr[i] : null;
  }

  /* ---------- Geocoding ---------- */

  function normalizePlace(r) {
    return {
      name: r.name,
      country: r.country || '',
      countryCode: r.country_code || '',
      admin1: r.admin1 || '',
      latitude: r.latitude,
      longitude: r.longitude,
      timezone: r.timezone || 'auto'
    };
  }

  /**
   * Looks up cities by name. Accepts "Paris" or "Paris, France"; the part after
   * the comma narrows results by country or state when it matches.
   */
  async function searchCities(query, limit) {
    const raw = (query || '').trim();
    if (raw.length < 2) return [];

    const parts = raw.split(',').map(function (p) { return p.trim(); }).filter(Boolean);
    const name = parts[0];
    const region = parts.length > 1 ? parts[1].toLowerCase() : '';

    const data = await fetchJson(GEO_URL, {
      name: name,
      count: limit || 5,
      language: 'en',
      format: 'json'
    });

    let results = (data.results || []).map(normalizePlace);
    if (region) {
      const narrowed = results.filter(function (p) {
        return [p.country, p.admin1, p.countryCode].some(function (v) {
          return v.toLowerCase().indexOf(region) !== -1;
        });
      });
      if (narrowed.length) results = narrowed;
    }
    return results;
  }

  /** Resolves a typed city into one place, or throws an invalid-city error. */
  async function resolveCity(query) {
    const results = await searchCities(query, 5);
    if (!results.length) {
      throw new WeatherError('invalid-city',
        'No city called "' + query.trim() + '" was found. Check the spelling or try a larger nearby city.');
    }
    return results[0];
  }

  /* ---------- Browser geolocation ---------- */

  function getCurrentPosition() {
    return new Promise(function (resolve, reject) {
      if (!navigator.geolocation) {
        reject(new WeatherError('unsupported', 'This browser does not support location access. Search for a city instead.'));
        return;
      }
      navigator.geolocation.getCurrentPosition(
        function (pos) {
          resolve({
            name: 'Your location',
            country: '',
            admin1: '',
            latitude: Number(pos.coords.latitude.toFixed(4)),
            longitude: Number(pos.coords.longitude.toFixed(4)),
            timezone: 'auto',
            isCurrent: true
          });
        },
        function (err) {
          if (err.code === 1) {
            reject(new WeatherError('permission', 'Location permission was denied. Allow location access in your browser, or search for a city.'));
          } else if (err.code === 2) {
            reject(new WeatherError('geolocation', 'Your device could not determine its location. Try again or search for a city.'));
          } else {
            reject(new WeatherError('geolocation', 'Finding your location took too long. Try again or search for a city.'));
          }
        },
        { enableHighAccuracy: false, timeout: 10000, maximumAge: 5 * 60 * 1000 }
      );
    });
  }

  /* ---------- Forecast + air quality ---------- */

  async function fetchForecast(place) {
    return fetchJson(FORECAST_URL, {
      latitude: place.latitude,
      longitude: place.longitude,
      timezone: 'auto',
      forecast_days: 7,
      current: 'temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,weather_code,wind_speed_10m,surface_pressure',
      hourly: 'temperature_2m,precipitation_probability,weather_code,is_day,visibility,uv_index',
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,precipitation_probability_max,uv_index_max',
      temperature_unit: 'celsius',
      wind_speed_unit: 'kmh'
    });
  }

  /** Air quality is optional: any failure returns { available: false } instead of throwing. */
  async function fetchAir(place) {
    try {
      const data = await fetchJson(AIR_URL, {
        latitude: place.latitude,
        longitude: place.longitude,
        timezone: 'auto',
        current: 'us_aqi,pm2_5,pm10,nitrogen_dioxide,ozone'
      });
      const c = data.current || {};
      if (num(c.us_aqi) === null && num(c.pm2_5) === null) return { available: false };
      return {
        available: true,
        aqi: num(c.us_aqi),
        pm25: num(c.pm2_5),
        pm10: num(c.pm10),
        no2: num(c.nitrogen_dioxide),
        o3: num(c.ozone)
      };
    } catch (err) {
      console.warn('[ATMOS] Air quality unavailable', err);
      return { available: false };
    }
  }

  /** Reshapes the raw Open-Meteo response into the snapshot used by the UI. */
  function buildSnapshot(place, f, air) {
    const cur = f.current || {};
    const hourly = f.hourly || {};
    const daily = f.daily || {};
    const times = hourly.time || [];

    if (num(cur.temperature_2m) === null) {
      throw new WeatherError('api', 'The weather service returned incomplete data for this location.');
    }

    // Open-Meteo returns local wall-clock strings (timezone=auto), so match on the hour.
    const hourKey = String(cur.time || '').slice(0, 13);
    let startIdx = times.findIndex(function (t) { return t.slice(0, 13) === hourKey; });
    if (startIdx < 0) startIdx = 0;

    const isDay = pick([cur.is_day], 0) === 1;
    const currentDesc = describeWeather(num(cur.weather_code), isDay);

    const hours = [];
    for (let i = startIdx; i < Math.min(startIdx + 24, times.length); i++) {
      const code = num(pick(hourly.weather_code, i));
      const dayFlag = pick(hourly.is_day, i) === 1;
      hours.push({
        time: times[i],
        tempC: num(pick(hourly.temperature_2m, i)),
        precipChance: num(pick(hourly.precipitation_probability, i)),
        desc: describeWeather(code, dayFlag)
      });
    }

    const days = (daily.time || []).map(function (date, i) {
      return {
        date: date,
        maxC: num(pick(daily.temperature_2m_max, i)),
        minC: num(pick(daily.temperature_2m_min, i)),
        precipChance: num(pick(daily.precipitation_probability_max, i)),
        uvMax: num(pick(daily.uv_index_max, i)),
        sunrise: pick(daily.sunrise, i),
        sunset: pick(daily.sunset, i),
        desc: describeWeather(num(pick(daily.weather_code, i)), true)
      };
    });

    const visibilityM = num(pick(hourly.visibility, startIdx));

    return {
      place: place,
      fetchedAt: Date.now(),
      localTime: cur.time || '',
      current: {
        tempC: num(cur.temperature_2m),
        apparentC: num(cur.apparent_temperature),
        humidity: num(cur.relative_humidity_2m),
        windKmh: num(cur.wind_speed_10m),
        pressureHpa: num(cur.surface_pressure),
        precipMm: num(cur.precipitation),
        visibilityKm: visibilityM === null ? null : visibilityM / 1000,
        uvIndex: num(pick(hourly.uv_index, startIdx)),
        precipChance: num(pick(hourly.precipitation_probability, startIdx)),
        isDay: isDay,
        description: currentDesc
      },
      hourly: hours,
      daily: days,
      air: air
    };
  }

  /* ---------- Public: cached weather fetch ---------- */

  async function getWeather(place, options) {
    const force = !!(options && options.force);
    const key = Number(place.latitude).toFixed(3) + ',' + Number(place.longitude).toFixed(3);
    const hit = cache.get(key);

    if (!force && hit && Date.now() - hit.at < CACHE_TTL_MS) {
      return hit.data;
    }

    const results = await Promise.all([fetchForecast(place), fetchAir(place)]);
    const snapshot = buildSnapshot(place, results[0], results[1]);
    cache.set(key, { at: Date.now(), data: snapshot });
    return snapshot;
  }

  return {
    WeatherError: WeatherError,
    searchCities: searchCities,
    resolveCity: resolveCity,
    getCurrentPosition: getCurrentPosition,
    getWeather: getWeather,
    describeWeather: describeWeather,
    aqiCategory: aqiCategory,
    uvCategory: uvCategory,
    convertTemp: convertTemp
  };
})();
