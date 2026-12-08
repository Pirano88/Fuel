// Safe localStorage persistence for form state, My Garage, Saved Trips, FX, and settings.

import { DEFAULT_FORM_STATE, DEFAULT_COMPARE_STATE, DEFAULT_GEMINI_MODEL } from './constants.js';

export const KEYS = {
  THEME: 'uk_fuel_theme',
  FX: 'uk_fuel_fx',
  PRESETS: 'uk_fuel_presets',
  TRIPS: 'uk_fuel_trips',
  GEMINI_KEY: 'uk_fuel_gemini_key',
  GEMINI_MODEL: 'uk_fuel_gemini_model',
  FORM_STATE: 'uk_fuel_state_v2',
  COMPARE_STATE: 'uk_fuel_compare_v2',
  GARAGE: 'uk_fuel_garage_v2'
};

export function lsGet(key, fallback = null) {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value;
  } catch {
    return fallback;
  }
}

export function lsSet(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore quota or private-mode errors
  }
}

export function lsDel(key) {
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore storage errors
  }
}

export function lsGetJson(key, fallback) {
  const raw = lsGet(key, null);
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function lsSetJson(key, obj) {
  lsSet(key, JSON.stringify(obj));
}

// ==================== FORM & COMPARE STATE ====================

export function loadFormState() {
  const saved = lsGetJson(KEYS.FORM_STATE, null);
  if (!saved || typeof saved !== 'object') return { ...DEFAULT_FORM_STATE };
  return { ...DEFAULT_FORM_STATE, ...saved };
}

export function saveFormState(state) {
  lsSetJson(KEYS.FORM_STATE, state);
}

export function loadCompareState() {
  const saved = lsGetJson(KEYS.COMPARE_STATE, null);
  if (!saved || typeof saved !== 'object') {
    return {
      ...DEFAULT_COMPARE_STATE,
      vehicleA: { ...DEFAULT_COMPARE_STATE.vehicleA },
      vehicleB: { ...DEFAULT_COMPARE_STATE.vehicleB }
    };
  }
  return {
    ...DEFAULT_COMPARE_STATE,
    ...saved,
    vehicleA: { ...DEFAULT_COMPARE_STATE.vehicleA, ...(saved.vehicleA || {}) },
    vehicleB: { ...DEFAULT_COMPARE_STATE.vehicleB, ...(saved.vehicleB || {}) }
  };
}

export function saveCompareState(state) {
  lsSetJson(KEYS.COMPARE_STATE, state);
}

// ==================== MY GARAGE ====================

export function loadGarage() {
  const list = lsGetJson(KEYS.GARAGE, null);
  if (Array.isArray(list)) return list;
  return [];
}

export function saveGarage(vehicles) {
  lsSetJson(KEYS.GARAGE, vehicles);
}

// ==================== SAVED TRIPS ====================

export function loadTrips() {
  const list = lsGetJson(KEYS.TRIPS, []);
  return Array.isArray(list) ? list : [];
}

export function saveTrips(trips) {
  lsSetJson(KEYS.TRIPS, trips);
}

function escapeCsvCell(value) {
  const s = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * Convert saved trips array to RFC 4180 CSV string.
 */
export function tripsToCsv(trips) {
  const headers = [
    'Date',
    'Trip Name',
    'Mode',
    'Distance',
    'Unit',
    'Round Trip',
    'Total Cost',
    'Fuel/Energy Cost',
    'Tolls/Parking',
    'ULEZ/CAZ',
    'Passengers',
    'Per Person',
    'Currency'
  ];

  const rows = trips.map((t) => [
    t.date || '',
    t.name || '',
    t.mode || '',
    t.distance ?? '',
    t.unit || 'miles',
    t.isRoundTrip ? 'Yes' : 'No',
    t.cost || '',
    t.energyCost || '',
    t.tollsCost || '',
    t.cazCost || '',
    t.passengers ?? 1,
    t.perPerson || '',
    t.currency || (typeof t.cost === 'string' && t.cost.startsWith('€') ? 'EUR' : 'GBP')
  ]);

  return [headers, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\r\n');
}

// ==================== SETTINGS ====================

export function getGeminiConfig() {
  return {
    apiKey: lsGet(KEYS.GEMINI_KEY, ''),
    model: lsGet(KEYS.GEMINI_MODEL, DEFAULT_GEMINI_MODEL) || DEFAULT_GEMINI_MODEL
  };
}

export function saveGeminiConfig(apiKey, model) {
  const cleanKey = (apiKey || '').trim();
  const cleanModel = (model || '').trim() || DEFAULT_GEMINI_MODEL;
  if (cleanKey) lsSet(KEYS.GEMINI_KEY, cleanKey);
  else lsDel(KEYS.GEMINI_KEY);
  lsSet(KEYS.GEMINI_MODEL, cleanModel);
}
