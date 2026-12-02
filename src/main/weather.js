'use strict';
// Thời tiết on the new tab page (Settings → Trang tab mới → Thời tiết; off until switched on): the
// place the user looked up and picked, and its forecast, from Open-Meteo (open-meteo.com: free, no
// key; its data CC BY 4.0, named on the card). Only the words looked up, then the place's
// coordinates, are sent; the place is never guessed from the computer. Forecasts kept 20 minutes.
const { net } = require('electron');
const data = require('./data');

const UA = { 'User-Agent': 'TyranWeb/1.0 (+desktop browser)' };
const KEEP = 20 * 60 * 1000;
const kept = new Map(); // "lat,lon,unit" -> { at, value }

async function getJson(url) {
  const res = await net.fetch(url, { headers: UA, signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const num = (v, lo, hi) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= lo && n <= hi ? n : null;
};

// Places named like the words typed: [{ name, admin, country, cc, lat, lon }]
async function places(query, lang = 'en') {
  const q = String(query || '').trim().slice(0, 80);
  if (q.length < 2) return [];
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=8&format=json&language=${encodeURIComponent(String(lang).slice(0, 5).toLowerCase())}`;
  const json = await getJson(url);
  return (json.results || [])
    .map((r) => ({ name: String(r.name || ''), admin: String(r.admin1 || ''), country: String(r.country || ''), cc: String(r.country_code || '').toLowerCase(), lat: num(r.latitude, -90, 90), lon: num(r.longitude, -180, 180) }))
    .filter((p) => p.name && p.lat !== null && p.lon !== null);
}

// The forecast of the place picked in Settings, or null without one:
// { place, unit, now: { temp, code, day }, days: [{ date, code, max, min }] } (today first)
async function forecast() {
  const n = data.settings.data.newtab || {};
  const p = n.weatherPlace;
  const lat = num(p?.lat, -90, 90);
  const lon = num(p?.lon, -180, 180);
  if (lat === null || lon === null) return null;
  const unit = n.weatherUnit === 'f' ? 'f' : 'c';
  const key = `${lat.toFixed(3)},${lon.toFixed(3)},${unit}`;
  const hit = kept.get(key);
  if (hit && Date.now() - hit.at < KEEP) return { place: p, unit, ...hit.value };
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    '&current=temperature_2m,weather_code,is_day&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=7' +
    (unit === 'f' ? '&temperature_unit=fahrenheit' : '');
  const j = await getJson(url);
  const d = j.daily || {};
  const days = (d.time || []).map((date, i) => ({ date: String(date), code: Number(d.weather_code?.[i]) || 0, max: Math.round(Number(d.temperature_2m_max?.[i])), min: Math.round(Number(d.temperature_2m_min?.[i])) }));
  const value = { now: { temp: Math.round(Number(j.current?.temperature_2m)), code: Number(j.current?.weather_code) || 0, day: j.current?.is_day !== 0 }, days };
  kept.set(key, { at: Date.now(), value });
  if (kept.size > 20) kept.delete(kept.keys().next().value);
  return { place: p, unit, ...value };
}

module.exports = { places, forecast };
