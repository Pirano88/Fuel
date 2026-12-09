#!/usr/bin/env node
/**
 * Refreshes data/prices.json from official keyless open data sources:
 *  1. UK DESNZ Weekly Road Fuel Prices CSV via the GOV.UK Content API
 *  2. ECB GBP/EUR reference rate via Frankfurter
 *
 * Zero third-party dependencies (Node 22 native fetch).
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UK_SPREAD_OVER_ULSP } from '../js/constants.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PRICES_PATH = path.resolve(__dirname, '../data/prices.json');

const GOV_UK_CONTENT_API = 'https://www.gov.uk/api/content/government/statistics/weekly-road-fuel-prices';
const FRANKFURTER_URLS = [
  'https://api.frankfurter.dev/v1/latest?base=GBP&symbols=EUR',
  'https://api.frankfurter.app/latest?from=GBP&to=EUR'
];

export function parseDesnzCsv(csvText) {
  const lines = csvText
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length < 2) throw new Error('DESNZ CSV has too few rows.');

  // Parse simple CSV lines (handling optional quotes)
  const splitRow = (line) => {
    const cols = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        inQuotes = !inQuotes;
      } else if (ch === ',' && !inQuotes) {
        cols.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    cols.push(cur.trim());
    return cols;
  };

  const headers = splitRow(lines[0]).map((h) => h.toLowerCase());
  const dateIdx = headers.findIndex((h) => h.includes('date'));
  const ulspIdx = headers.findIndex((h) => h.includes('ulsp') && h.includes('pump'));
  const ulsdIdx = headers.findIndex((h) => h.includes('ulsd') && h.includes('pump'));

  if (dateIdx === -1 || ulspIdx === -1 || ulsdIdx === -1) {
    throw new Error(`Unexpected DESNZ CSV headers: ${headers.join(' | ')}`);
  }

  let latest = null;
  for (let i = lines.length - 1; i >= 1; i--) {
    const cols = splitRow(lines[i]);
    const dateRaw = cols[dateIdx];
    const ulsp = parseFloat(cols[ulspIdx]);
    const ulsd = parseFloat(cols[ulsdIdx]);
    if (dateRaw && Number.isFinite(ulsp) && Number.isFinite(ulsd) && ulsp > 60 && ulsp < 350 && ulsd > 60 && ulsd < 350) {
      // Convert DD/MM/YYYY -> YYYY-MM-DD when possible
      let isoDate = dateRaw;
      const m = dateRaw.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
      if (m) isoDate = `${m[3]}-${m[2]}-${m[1]}`;
      latest = {
        publishedDate: isoDate,
        ulsp: Number(ulsp.toFixed(1)),
        ulsd: Number(ulsd.toFixed(1))
      };
      break;
    }
  }

  if (!latest) throw new Error('No valid price rows found in DESNZ CSV.');
  return latest;
}

export function buildUkPresetsFromDesnz(ulsp, ulsd) {
  const presets = { diesel: Number(ulsd.toFixed(1)) };
  for (const [key, spread] of Object.entries(UK_SPREAD_OVER_ULSP)) {
    presets[key] = Number((ulsp + spread).toFixed(1));
  }
  return presets;
}

async function fetchLatestDesnz() {
  const metaRes = await fetch(GOV_UK_CONTENT_API, {
    headers: { 'User-Agent': 'Pirano88-Fuel-Price-Updater/1.0' }
  });
  if (!metaRes.ok) throw new Error(`GOV.UK Content API returned HTTP ${metaRes.status}`);
  const meta = await metaRes.json();

  const attachments = meta?.details?.attachments || [];
  // Pick the most recent CSV attachment (e.g. "2018 to 2026")
  const csvAttachments = attachments.filter(
    (a) => a?.url && (a.content_type === 'text/csv' || /\.csv$/i.test(a.url))
  );
  if (csvAttachments.length === 0) throw new Error('No CSV attachment found on GOV.UK weekly road fuel prices page.');

  // Prefer the one covering the latest years (not 2003-2017 archive)
  const target = csvAttachments.find((a) => !/2003/i.test(a.title || a.url)) || csvAttachments[0];
  const csvRes = await fetch(target.url, {
    headers: { 'User-Agent': 'Pirano88-Fuel-Price-Updater/1.0' }
  });
  if (!csvRes.ok) throw new Error(`Failed to download DESNZ CSV (${csvRes.status})`);
  const csvText = await csvRes.text();
  return parseDesnzCsv(csvText);
}

async function fetchLatestFx() {
  for (const url of FRANKFURTER_URLS) {
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const data = await res.json();
      if (typeof data?.rates?.EUR === 'number' && data.rates.EUR > 0.5 && data.rates.EUR < 3.0) {
        return {
          gbpToEur: Number(data.rates.EUR.toFixed(4)),
          date: data.date
        };
      }
    } catch {
      // Try next endpoint
    }
  }
  return null;
}

async function main() {
  const existing = JSON.parse(await fs.readFile(PRICES_PATH, 'utf8'));
  const next = structuredClone(existing);
  let changed = false;

  try {
    const desnz = await fetchLatestDesnz();
    const ukPresets = buildUkPresetsFromDesnz(desnz.ulsp, desnz.ulsd);
    if (
      desnz.publishedDate !== existing.uk?.publishedDate ||
      JSON.stringify(ukPresets) !== JSON.stringify(existing.uk?.presets)
    ) {
      next.uk = {
        source: 'DESNZ Weekly Road Fuel Prices (GOV.UK)',
        publishedDate: desnz.publishedDate,
        presets: ukPresets
      };
      changed = true;
      console.log(`Updated UK presets from DESNZ (${desnz.publishedDate}): ULSP=${desnz.ulsp}p, ULSD=${desnz.ulsd}p`);
    } else {
      console.log(`UK presets already up to date (${desnz.publishedDate}).`);
    }
  } catch (err) {
    console.warn(`Warning: UK DESNZ fetch failed: ${err.message}`);
  }

  const fx = await fetchLatestFx();
  if (fx && (fx.gbpToEur !== existing.fx?.gbpToEur || fx.date !== existing.fx?.date)) {
    next.fx = {
      source: 'ECB reference rate (Frankfurter)',
      date: fx.date,
      gbpToEur: fx.gbpToEur
    };
    changed = true;
    console.log(`Updated FX fallback (${fx.date}): 1 GBP = ${fx.gbpToEur} EUR`);
  }

  if (changed) {
    next.updatedAt = new Date().toISOString();
    await fs.writeFile(PRICES_PATH, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    console.log('Wrote updated data/prices.json');
  } else {
    console.log('No changes to data/prices.json.');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
