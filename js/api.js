// Keyless network helpers: repo data/prices.json snapshot and Frankfurter ECB FX.

/**
 * Validate a fuel price in minor units (pence/L or cents/L).
 * Auto-scales major units (e.g. 1.84 -> 184.0) and enforces realistic retail bounds.
 */
export function normalizeMinorFuelPrice(rawValue) {
  let num = typeof rawValue === 'string' ? parseFloat(rawValue) : rawValue;
  if (typeof num !== 'number' || !Number.isFinite(num) || num <= 0) return null;

  if (num >= 0.7 && num <= 4.5) {
    num *= 100;
  }

  if (num < 60 || num > 350) return null;
  return Number(num.toFixed(1));
}

/**
 * Fetch the bundled data/prices.json snapshot (updated weekly by GitHub Actions
 * from official GOV.UK DESNZ & European Commission Weekly Oil Bulletin data).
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
      ukSource: data.uk?.source || 'DESNZ Weekly Road Fuel Prices (GOV.UK)',
      euDate: data.eu?.publishedDate || null,
      euSource: data.eu?.source || 'European Commission Weekly Oil Bulletin',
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
