// Network helpers: static data/prices.json, Frankfurter ECB FX, and hardened Gemini lookup.

import { FUEL_PRESET_META } from './constants.js';

const PRESET_META_MAP = Object.fromEntries(FUEL_PRESET_META.map((m) => [m.key, m]));

/**
 * Safely extract the first valid JSON object from an LLM text response.
 * Checks fenced ```json blocks first, then scans balanced braces.
 */
export function extractJsonFromText(text) {
  if (typeof text !== 'string' || !text.trim()) return null;

  // 1. Try fenced markdown code blocks first
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match;
  while ((match = fenceRegex.exec(text)) !== null) {
    try {
      const parsed = JSON.parse(match[1].trim());
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      // Keep scanning
    }
  }

  // 2. Scan for balanced JSON objects without greedy regex over-matching
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}') {
      if (depth > 0) {
        depth--;
        if (depth === 0 && start !== -1) {
          const candidate = text.slice(start, i + 1);
          try {
            const parsed = JSON.parse(candidate);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              return parsed;
            }
          } catch {
            // Try next object
          }
          start = -1;
        }
      }
    }
  }

  return null;
}

/**
 * Normalize a single fuel price value returned by an LLM into minor units (pence/L or cents/L).
 * Auto-scales major units (e.g. 1.84 EUR/L -> 184.0 cents/L) and enforces realistic bounds.
 */
export function normalizeMinorFuelPrice(rawValue) {
  let num = typeof rawValue === 'string' ? parseFloat(rawValue) : rawValue;
  if (typeof num !== 'number' || !Number.isFinite(num) || num <= 0) return null;

  // If the model returned major currency units (e.g. £1.52 or €1.84), convert to minor units
  if (num >= 0.7 && num <= 4.5) {
    num *= 100;
  }

  // Realistic retail fuel price bounds: 60 to 350 pence/cents per litre
  if (num < 60 || num > 350) return null;
  return Number(num.toFixed(1));
}

/**
 * Validate and normalize an AI response object into canonical preset map
 * (UK keys in GBP pence/L, EU keys in EUR cents/L).
 */
export function normalizeAiPrices(parsed) {
  if (!parsed || typeof parsed !== 'object') return { presets: {}, updatedCount: 0 };

  const presets = {};
  let updatedCount = 0;

  for (const [key, raw] of Object.entries(parsed)) {
    const meta = PRESET_META_MAP[key];
    if (!meta) continue;

    let candidate = null;
    if (meta.currency === 'EUR') {
      if (typeof raw === 'number' || typeof raw === 'string') {
        candidate = normalizeMinorFuelPrice(raw);
      } else if (raw && typeof raw === 'object' && raw.eur !== undefined) {
        candidate = normalizeMinorFuelPrice(raw.eur);
      }
    } else {
      if (typeof raw === 'number' || typeof raw === 'string') {
        candidate = normalizeMinorFuelPrice(raw);
      } else if (raw && typeof raw === 'object' && raw.gbp !== undefined) {
        candidate = normalizeMinorFuelPrice(raw.gbp);
      }
    }

    if (candidate !== null) {
      presets[key] = candidate;
      updatedCount++;
    }
  }

  return { presets, updatedCount };
}

/**
 * Fetch the bundled data/prices.json snapshot (updated weekly by GitHub Actions).
 */
export async function fetchBundledPrices(fetchImpl = fetch) {
  try {
    const res = await fetchImpl('data/prices.json', { cache: 'no-cache' });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || typeof data !== 'object') return null;

    const presets = {};
    if (data.uk?.presets) {
      for (const [k, v] of Object.entries(data.uk.presets)) {
        const n = normalizeMinorFuelPrice(v);
        if (n !== null) presets[k] = n;
      }
    }
    if (data.eu?.presets) {
      for (const [k, v] of Object.entries(data.eu.presets)) {
        const n = normalizeMinorFuelPrice(v);
        if (n !== null) presets[k] = n;
      }
    }

    return {
      presets,
      updatedAt: data.updatedAt || null,
      ukDate: data.uk?.publishedDate || null,
      ukSource: data.uk?.source || 'DESNZ (GOV.UK)',
      euDate: data.eu?.publishedDate || null,
      fxRate: typeof data.fx?.gbpToEur === 'number' ? data.fx.gbpToEur : null,
      fxDate: data.fx?.date || null
    };
  } catch {
    return null;
  }
}

/**
 * Fetch live GBP -> EUR ECB reference rate from Frankfurter (no API key required).
 */
export async function fetchFrankfurterFx(fetchImpl = fetch) {
  const urls = [
    'https://api.frankfurter.dev/v1/latest?base=GBP&symbols=EUR',
    'https://api.frankfurter.app/latest?from=GBP&to=EUR'
  ];

  for (const url of urls) {
    try {
      const res = await fetchImpl(url);
      if (!res.ok) continue;
      const data = await res.json();
      const rate = data?.rates?.EUR;
      if (typeof rate === 'number' && Number.isFinite(rate) && rate > 0.5 && rate < 3.0) {
        return {
          rate: Number(rate.toFixed(4)),
          date: data.date || new Date().toISOString().slice(0, 10),
          fetched: Date.now()
        };
      }
    } catch {
      // Try fallback endpoint
    }
  }
  return null;
}

/**
 * Fetch live UK & EU fuel prices via Gemini + Google Search grounding.
 */
export async function fetchGeminiFuelPrices({ apiKey, model, fetchImpl = fetch }) {
  const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const ukKeys = FUEL_PRESET_META.filter((m) => m.currency === 'GBP').map((m) => m.key);
  const euKeys = FUEL_PRESET_META.filter((m) => m.currency === 'EUR').map((m) => m.key);

  const systemPrompt = [
    'You are a UK and European road fuel price lookup engine.',
    'Search the web for current average retail pump prices per litre.',
    'Return ONLY a single JSON object (no markdown commentary) with numeric floats:',
    `- UK keys (${ukKeys.join(', ')}): values in UK pence per litre (e.g. 153.6).`,
    `- European keys (${euKeys.join(', ')}): values in EUR cents per litre (e.g. 184.0).`,
    'Omit any key you cannot verify.'
  ].join(' ');

  const payload = {
    contents: [
      {
        parts: [
          {
            text: 'Find current UK average petrol/diesel prices by major retailer (Unleaded E10, Diesel, Super Unleaded, Tesco Momentum 99, Sainsburys Super, Asda, Morrisons, Shell V-Power, BP Ultimate) and current average petrol (E10/Euro 95) and diesel prices in France, Spain, Belgium, Netherlands, and Germany.'
          }
        ]
      }
    ],
    tools: [{ google_search: {} }],
    systemInstruction: { parts: [{ text: systemPrompt }] }
  };

  const res = await fetchImpl(apiUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey
    },
    body: JSON.stringify(payload)
  });

  if (!res.ok) {
    let msg = `Gemini error ${res.status}`;
    try {
      const err = await res.json();
      if (err?.error?.message) msg += `: ${err.error.message}`;
    } catch {
      // Ignore parse error
    }
    throw new Error(msg);
  }

  const data = await res.json();
  const parts = data.candidates?.[0]?.content?.parts || [];
  const text = parts.map((p) => p.text || '').join('\n');
  const parsed = extractJsonFromText(text);
  if (!parsed) {
    throw new Error('Gemini returned no parseable JSON price data.');
  }

  const { presets, updatedCount } = normalizeAiPrices(parsed);
  if (updatedCount === 0) {
    throw new Error('Gemini returned values outside expected price ranges.');
  }

  return { presets, updatedCount, fetched: Date.now() };
}

/**
 * Lightweight connectivity check for a user's Gemini API key + model.
 */
export async function testGeminiApiKey({ apiKey, model, fetchImpl = fetch }) {
  const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}?key=${encodeURIComponent(apiKey)}`;
  const res = await fetchImpl(apiUrl, { method: 'GET' });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const err = await res.json();
      if (err?.error?.message) detail = err.error.message;
    } catch {
      // Ignore
    }
    throw new Error(detail);
  }
  const info = await res.json();
  return info.displayName || model;
}
