#!/usr/bin/env node
/**
 * Refreshes data/prices.json from official keyless open data sources:
 *  1. UK DESNZ Weekly Road Fuel Prices CSV via the GOV.UK Content API (Tuesdays)
 *  2. EU European Commission Weekly Oil Bulletin XLSX (Thursdays)
 *  3. ECB GBP/EUR reference rate via Frankfurter
 *
 * Zero third-party dependencies (Node 22 native fetch + zlib).
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { UK_SPREAD_OVER_ULSP } from '../js/constants.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PRICES_PATH = path.resolve(__dirname, '../data/prices.json');

const GOV_UK_CONTENT_API = 'https://www.gov.uk/api/content/government/statistics/weekly-road-fuel-prices';
const EC_OIL_BULLETIN_PAGE = 'https://energy.ec.europa.eu/data-and-analysis/weekly-oil-bulletin_en';
const EC_OIL_BULLETIN_FALLBACK_XLSX = 'https://energy.ec.europa.eu/document/download/264c2d0f-f161-4ea3-a777-78faae59bea0_en';
const FRANKFURTER_URLS = [
  'https://api.frankfurter.dev/v1/latest?base=GBP&symbols=EUR',
  'https://api.frankfurter.app/latest?from=GBP&to=EUR'
];

const USER_AGENT = 'Pirano88-Fuel-Price-Updater/2.0';

// ==================== UK DESNZ CSV PARSER ====================

export function parseDesnzCsv(csvText) {
  const lines = csvText
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length < 2) throw new Error('DESNZ CSV has too few rows.');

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

// ==================== ZERO-DEPENDENCY XLSX / ZIP PARSER ====================

export function extractZipEntries(buf) {
  // Locate End of Central Directory (signature 0x06054b50)
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) throw new Error('Invalid ZIP/XLSX archive: missing EOCD.');

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const entries = new Map();

  let ptr = cdOffset;
  for (let n = 0; n < totalEntries; n++) {
    if (buf.readUInt32LE(ptr) !== 0x02014b50) break;
    const method = buf.readUInt16LE(ptr + 10);
    const compSize = buf.readUInt32LE(ptr + 20);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localHeaderOffset = buf.readUInt32LE(ptr + 42);
    const name = buf.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');

    ptr += 46 + nameLen + extraLen + commentLen;

    if (buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;
    const lhNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compSize);

    if (method === 0) {
      entries.set(name, raw);
    } else if (method === 8) {
      entries.set(name, zlib.inflateRawSync(raw));
    }
  }

  return entries;
}

function decodeXmlEntities(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

function colRefToIndex(colLetters) {
  let idx = 0;
  for (let i = 0; i < colLetters.length; i++) {
    idx = idx * 26 + (colLetters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

export function parseXlsxSheet(xlsxBuffer) {
  const entries = extractZipEntries(xlsxBuffer);

  // Shared strings table (optional)
  const sharedStrings = [];
  const ssBuf = entries.get('xl/sharedStrings.xml');
  if (ssBuf) {
    const ssXml = ssBuf.toString('utf8');
    const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let siMatch;
    while ((siMatch = siRegex.exec(ssXml)) !== null) {
      const tParts = [];
      const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
      let tMatch;
      while ((tMatch = tRegex.exec(siMatch[1])) !== null) {
        tParts.push(decodeXmlEntities(tMatch[1]));
      }
      sharedStrings.push(tParts.join(''));
    }
  }

  // Pick first worksheet XML
  const sheetKey = entries.has('xl/worksheets/sheet1.xml')
    ? 'xl/worksheets/sheet1.xml'
    : [...entries.keys()].find((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k));

  if (!sheetKey) throw new Error('No worksheet XML found inside XLSX.');
  const sheetXml = entries.get(sheetKey).toString('utf8');

  const rows = [];
  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rowMatch;
  while ((rowMatch = rowRegex.exec(sheetXml)) !== null) {
    const row = [];
    const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
    let cellMatch;
    while ((cellMatch = cellRegex.exec(rowMatch[1])) !== null) {
      const attrs = cellMatch[1];
      const body = cellMatch[2];
      const refMatch = attrs.match(/\br="([A-Z]+)\d+"/);
      const typeMatch = attrs.match(/\bt="([^"]+)"/);
      const colIdx = refMatch ? colRefToIndex(refMatch[1]) : row.length;
      const cellType = typeMatch ? typeMatch[1] : '';

      let value = '';
      if (cellType === 'inlineStr') {
        const tMatch = body.match(/<t\b[^>]*>([\s\S]*?)<\/t>/);
        value = tMatch ? decodeXmlEntities(tMatch[1]) : '';
      } else {
        const vMatch = body.match(/<v>([\s\S]*?)<\/v>/);
        if (vMatch) {
          if (cellType === 's') {
            value = sharedStrings[Number(vMatch[1])] ?? '';
          } else if (cellType === 'str') {
            value = decodeXmlEntities(vMatch[1]);
          } else {
            const num = Number(vMatch[1]);
            value = Number.isFinite(num) ? num : vMatch[1];
          }
        }
      }
      row[colIdx] = value;
    }
    if (row.some((cell) => cell !== undefined && cell !== '')) {
      rows.push(row);
    }
  }

  return rows;
}

// ==================== EC WEEKLY OIL BULLETIN PARSER ====================

const EU_COUNTRY_MATCHERS = [
  { petrolKey: 'franceUnleaded', dieselKey: 'franceDiesel', patterns: [/^fr$/i, /\bfrance\b/i] },
  { petrolKey: 'spainUnleaded', dieselKey: 'spainDiesel', patterns: [/^es$/i, /\bspain\b/i, /\bespa[nñ]a\b/i] },
  { petrolKey: 'belgiumUnleaded', dieselKey: 'belgiumDiesel', patterns: [/^be$/i, /\bbelgium\b/i, /\bbelgique\b/i] },
  { petrolKey: 'netherlandsUnleaded', dieselKey: 'netherlandsDiesel', patterns: [/^nl$/i, /\bnetherlands\b/i] },
  { petrolKey: 'germanyUnleaded', dieselKey: 'germanyDiesel', patterns: [/^de$/i, /\bgermany\b/i, /\bdeutschland\b/i] }
];

function normalizeEcEuroCents(raw) {
  let num = typeof raw === 'number' ? raw : parseFloat(String(raw ?? '').replace(/\s+/g, '').replace(',', '.'));
  if (!Number.isFinite(num) || num <= 0) return null;

  // EC Weekly Oil Bulletin reports EUR per 1,000 litres (e.g. 1840.5 -> 184.1 EUR cents/L)
  if (num >= 600 && num <= 4000) {
    num /= 10;
  } else if (num >= 0.7 && num <= 4.5) {
    num *= 100;
  }

  if (num < 60 || num > 350) return null;
  return Number(num.toFixed(1));
}

function extractDateFromCell(val) {
  if (typeof val === 'number' && val >= 43000 && val <= 60000) {
    const ms = Date.UTC(1899, 11, 30) + Math.round(val) * 86400000;
    return new Date(ms).toISOString().slice(0, 10);
  }
  const s = String(val ?? '');
  const iso = s.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (iso) return iso[1];
  const dmy = s.match(/\b(\d{2})[./-](\d{2})[./-](20\d{2})\b/);
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  return null;
}

export function parseEcOilBulletinRows(rows) {
  let petrolCol = -1;
  let dieselCol = -1;
  let publishedDate = null;

  // Locate header columns and published date in top rows
  for (let r = 0; r < Math.min(rows.length, 25); r++) {
    const row = rows[r] || [];
    for (let c = 0; c < row.length; c++) {
      const cell = row[c];
      if (!publishedDate) {
        const foundDate = extractDateFromCell(cell);
        if (foundDate) publishedDate = foundDate;
      }
      const lower = String(cell ?? '').toLowerCase();
      if (petrolCol === -1 && /euro[\s-]*super\s*95|super\s*95|petrol\s*95/.test(lower)) {
        petrolCol = c;
      }
      if (dieselCol === -1 && /automotive\s*gas\s*oil|diesel/.test(lower) && !/heating/.test(lower)) {
        dieselCol = c;
      }
    }
  }

  if (petrolCol === -1 || dieselCol === -1) {
    throw new Error('Could not locate Euro-super 95 and Automotive gas oil columns in EC Oil Bulletin.');
  }

  const presets = {};
  for (const row of rows) {
    if (!row || row.length === 0) continue;
    // Check first 3 columns for country name or 2-letter ISO code
    const labelCells = row.slice(0, 3).map((v) => String(v ?? '').trim()).filter(Boolean);
    if (labelCells.length === 0) continue;

    for (const country of EU_COUNTRY_MATCHERS) {
      const matched = labelCells.some((text) => country.patterns.some((re) => re.test(text)));
      if (!matched) continue;

      const petrol = normalizeEcEuroCents(row[petrolCol]);
      const diesel = normalizeEcEuroCents(row[dieselCol]);
      if (petrol !== null) presets[country.petrolKey] = petrol;
      if (diesel !== null) presets[country.dieselKey] = diesel;
    }
  }

  if (Object.keys(presets).length < 6) {
    throw new Error(`Too few EU country prices parsed from EC Oil Bulletin (${Object.keys(presets).length}).`);
  }

  return {
    publishedDate: publishedDate || new Date().toISOString().slice(0, 10),
    presets
  };
}

// ==================== NETWORK FETCHERS ====================

async function fetchLatestDesnz() {
  const metaRes = await fetch(GOV_UK_CONTENT_API, { headers: { 'User-Agent': USER_AGENT } });
  if (!metaRes.ok) throw new Error(`GOV.UK Content API returned HTTP ${metaRes.status}`);
  const meta = await metaRes.json();

  const attachments = meta?.details?.attachments || [];
  const csvAttachments = attachments.filter(
    (a) => a?.url && (a.content_type === 'text/csv' || /\.csv$/i.test(a.url))
  );
  if (csvAttachments.length === 0) throw new Error('No CSV attachment found on GOV.UK weekly road fuel prices page.');

  const target = csvAttachments.find((a) => !/2003/i.test(a.title || a.url)) || csvAttachments[0];
  const csvRes = await fetch(target.url, { headers: { 'User-Agent': USER_AGENT } });
  if (!csvRes.ok) throw new Error(`Failed to download DESNZ CSV (${csvRes.status})`);
  return parseDesnzCsv(await csvRes.text());
}

async function discoverEcXlsxUrls() {
  const urls = [];
  try {
    const pageRes = await fetch(EC_OIL_BULLETIN_PAGE, { headers: { 'User-Agent': USER_AGENT } });
    if (pageRes.ok) {
      const html = await pageRes.text();
      const linkRegex = /href="([^"]*\/document\/download\/[^"]*)"/gi;
      let match;
      while ((match = linkRegex.exec(html)) !== null) {
        const href = match[1].replace(/&amp;/g, '&');
        if (/with[\s%20_-]*taxes/i.test(href) && !/without/i.test(href) && /\.xlsx/i.test(href)) {
          const full = href.startsWith('http') ? href : `https://energy.ec.europa.eu${href}`;
          if (!urls.includes(full)) urls.push(full);
        }
      }
    }
  } catch {
    // Fall back to permanent UUID URL
  }
  if (!urls.includes(EC_OIL_BULLETIN_FALLBACK_XLSX)) {
    urls.push(EC_OIL_BULLETIN_FALLBACK_XLSX);
  }
  return urls;
}

async function fetchLatestEcOilBulletin() {
  const urls = await discoverEcXlsxUrls();
  let lastErr = null;
  for (const url of urls) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const rows = parseXlsxSheet(buf);
      return parseEcOilBulletinRows(rows);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('Failed to fetch EC Weekly Oil Bulletin XLSX.');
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

  // 1. UK DESNZ Weekly Road Fuel Prices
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

  // 2. EU European Commission Weekly Oil Bulletin
  try {
    const ec = await fetchLatestEcOilBulletin();
    const mergedEu = { ...(existing.eu?.presets || {}), ...ec.presets };
    if (
      ec.publishedDate !== existing.eu?.publishedDate ||
      JSON.stringify(mergedEu) !== JSON.stringify(existing.eu?.presets)
    ) {
      next.eu = {
        source: 'European Commission Weekly Oil Bulletin',
        publishedDate: ec.publishedDate,
        presets: mergedEu
      };
      changed = true;
      console.log(`Updated EU presets from EC Oil Bulletin (${ec.publishedDate}): ${Object.keys(ec.presets).length} keys`);
    } else {
      console.log(`EU presets already up to date (${ec.publishedDate}).`);
    }
  } catch (err) {
    console.warn(`Warning: EU EC Oil Bulletin fetch failed: ${err.message}`);
  }

  // 3. ECB FX via Frankfurter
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
