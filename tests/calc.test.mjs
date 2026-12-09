import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';

import {
  GALLON_UK_TO_LITRE,
  MILES_TO_KM
} from '../js/constants.js';
import {
  resolveFuelPresetPrice,
  resolveEvPresetPrice,
  convertFuelEfficiency,
  convertAllFuelUnits,
  convertEvEfficiency,
  convertAllEvUnits,
  calculateJourney,
  calculateVehicleComparison,
  encodeTripToParams,
  decodeTripFromParams
} from '../js/calc.js';
import { normalizeMinorFuelPrice } from '../js/api.js';
import { tripsToCsv } from '../js/storage.js';
import {
  parseDesnzCsv,
  buildUkPresetsFromDesnz,
  parseXlsxSheet,
  parseEcOilBulletinRows
} from '../scripts/update-prices.mjs';

const approx = (actual, expected, tol = 0.02) => {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `Expected ${actual} to be within ${tol} of ${expected}`
  );
};

// Minimal in-memory ZIP writer to test our zero-dependency XLSX parser end-to-end
function buildTestZip(fileMap) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const [name, content] of Object.entries(fileMap)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const rawBuf = Buffer.from(content, 'utf8');
    const compBuf = zlib.deflateRawSync(rawBuf);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(8, 8); // deflate
    lh.writeUInt32LE(compBuf.length, 18);
    lh.writeUInt32LE(rawBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(8, 10); // deflate
    ch.writeUInt32LE(compBuf.length, 20);
    ch.writeUInt32LE(rawBuf.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);

    localParts.push(lh, nameBuf, compBuf);
    centralParts.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(fileMap).length, 8);
  eocd.writeUInt16LE(Object.keys(fileMap).length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

test('Fuel journey: UK imperial MPG, round trip, doubled tolls, ULEZ, and passenger split', () => {
  const res = calculateJourney({
    powertrainMode: 'fuel',
    currency: 'GBP',
    distanceUnit: 'miles',
    distance: 100,
    isRoundTrip: true,
    doubleTollsOnReturn: true,
    efficiencyUnit: 'mpg',
    efficiency: 45,
    fuelPrice: 150.0,
    tankLitres: 50,
    passengers: 4,
    tollsCost: 2.5,
    cazCost: 12.5
  }, 1.18);

  assert.equal(res.actualDistance, 200);
  approx(res.totalGallons, 200 / 45, 0.001);
  approx(res.totalLitres, (200 / 45) * GALLON_UK_TO_LITRE, 0.01);
  approx(res.energyCost, ((200 / 45) * GALLON_UK_TO_LITRE) * 1.5, 0.01);
  assert.equal(res.tollsCost, 5.0);
  assert.equal(res.cazCost, 12.5);
  approx(res.grandTotal, res.energyCost + 17.5, 0.01);
  approx(res.costPerPerson, res.grandTotal / 4, 0.01);
  approx(res.capacityPctUsed, (res.totalLitres / 50) * 100, 0.1);
  assert.equal(res.estimatedStops, 0);
  approx(res.fullFillCost, 75.0, 0.01);
  approx(res.hmrc45GBP, 90.0, 0.01);
});

test('EV journey: charging loss and Home + Rapid DC mix on long trip', () => {
  const res = calculateJourney({
    powertrainMode: 'ev',
    currency: 'GBP',
    distanceUnit: 'miles',
    distance: 300,
    isRoundTrip: false,
    evEfficiencyUnit: 'mikwh',
    evEfficiency: 3.0,
    evPrice: 7.0,
    evChargingLossPct: 10,
    evMixEnabled: true,
    evHomeRange: 180,
    evRapidPrice: 79.0,
    batteryKwh: 64,
    passengers: 2,
    tollsCost: 0,
    cazCost: 0
  }, 1.18);

  approx(res.evHomeKwh, 66.0, 0.01);
  approx(res.evRapidKwh, 44.0, 0.01);
  approx(res.totalKwhDriven, 100.0, 0.01);
  approx(res.totalKwhBilled, 110.0, 0.01);
  approx(res.energyCost, 4.62 + 34.76, 0.01);
  approx(res.costPerPerson, (4.62 + 34.76) / 2, 0.01);
  assert.equal(res.estimatedStops, 1);
});

test('Vehicle Comparison: EV uses mi/kWh directly (regression test for 4.55x Imperial gallon bug)', () => {
  const cmp = calculateVehicleComparison({
    annualDistance: 10000,
    distanceUnit: 'miles',
    priceDiff: 5000,
    vehicleA: {
      name: 'Petrol',
      powertrain: 'fuel',
      efficiency: 40,
      efficiencyUnit: 'mpg',
      price: 150.0
    },
    vehicleB: {
      name: 'EV',
      powertrain: 'ev',
      efficiency: 3.5,
      efficiencyUnit: 'mikwh',
      price: 7.0,
      chargingLossPct: 10
    }
  });

  approx(cmp.vehicleA.annualCost, (10000 / 40) * GALLON_UK_TO_LITRE * 1.5, 0.05);
  approx(cmp.vehicleB.annualCost, (10000 / 3.5) * 1.1 * 0.07, 0.05);
  approx(cmp.vehicleB.costPerDistMinor, 2.2, 0.01);
  approx(cmp.annualSavingsForB, cmp.vehicleA.annualCost - cmp.vehicleB.annualCost, 0.05);
  approx(cmp.fiveYearSavingsForB, cmp.annualSavingsForB * 5, 0.1);
  approx(cmp.paybackYears, 5000 / cmp.annualSavingsForB, 0.05);
});

test('Preset price resolution respects live FX in both GBP and EUR without drift', () => {
  const presets = { unleaded: 150.0, franceUnleaded: 180.0 };
  approx(resolveFuelPresetPrice('unleaded', presets, 'EUR', 1.2), 180.0, 0.01);
  approx(resolveFuelPresetPrice('franceUnleaded', presets, 'GBP', 1.2), 150.0, 0.01);
  approx(resolveEvPresetPrice('octopusOffPeak', 'EUR', 1.2), 8.4, 0.01);
});

test('ICE and EV unit converters round-trip accurately', () => {
  const fuel = convertAllFuelUnits(45, 'ukMpg');
  approx(fuel.usMpg, 37.47, 0.05);
  approx(fuel.kml, 15.93, 0.02);
  approx(fuel.l100, 6.28, 0.02);
  approx(fuel.mpl, 9.9, 0.02);
  approx(convertFuelEfficiency(fuel.l100, 'l100', 'mpg'), 45.0, 0.1);

  const ev = convertAllEvUnits(3.5, 'mikwh');
  approx(ev.kmkwh, 3.5 * MILES_TO_KM, 0.02);
  approx(ev.kwh100km, 17.75, 0.05);
  approx(ev.whmi, 285.7, 0.5);
  approx(ev.mpge, 141.75, 0.5);
  approx(convertEvEfficiency(ev.kwh100km, 'kwh100km', 'mikwh'), 3.5, 0.05);
});

test('Edge cases: negative or zero inputs never yield NaN, Infinity, or negative costs', () => {
  const res = calculateJourney({
    powertrainMode: 'fuel',
    currency: 'GBP',
    distanceUnit: 'km',
    distance: -50,
    efficiencyUnit: 'mpg',
    efficiency: 0,
    fuelPrice: -10,
    passengers: 0,
    tollsCost: -5,
    cazCost: -12.5
  }, 1.18);

  assert.equal(res.grandTotal, 0);
  assert.equal(res.costPerPerson, 0);
  assert.equal(res.totalLitres, 0);
  assert.equal(res.lPer100Km, 0);
  assert.ok(Number.isFinite(res.energyCostPerDistMinor));
  assert.equal(normalizeMinorFuelPrice('1.55'), 155.0);
  assert.equal(normalizeMinorFuelPrice(9999), null);
});

test('Shareable URL params round-trip fuel and EV trips and isolate omitted defaults', () => {
  const evState = {
    powertrainMode: 'ev',
    currency: 'EUR',
    distanceUnit: 'km',
    distance: 420,
    isRoundTrip: true,
    doubleTollsOnReturn: true,
    evEfficiency: 17.5,
    evEfficiencyUnit: 'kwh100km',
    evPrice: 28.5,
    evChargingLossPct: 12,
    evMixEnabled: true,
    evHomeRange: 250,
    evRapidPrice: 69.0,
    passengers: 3,
    tollsCost: 14.5,
    cazCost: 0
  };

  const qs = encodeTripToParams(evState);
  const decoded = decodeTripFromParams(`?${qs}`);

  assert.equal(decoded.powertrainMode, 'ev');
  assert.equal(decoded.currency, 'EUR');
  assert.equal(decoded.distanceUnit, 'km');
  assert.equal(decoded.distance, 420);
  assert.equal(decoded.isRoundTrip, true);
  assert.equal(decoded.doubleTollsOnReturn, true);
  assert.equal(decoded.evEfficiency, 17.5);
  assert.equal(decoded.evEfficiencyUnit, 'kwh100km');
  assert.equal(decoded.evPrice, 28.5);
  assert.equal(decoded.evChargingLossPct, 12);
  assert.equal(decoded.evMixEnabled, true);
  assert.equal(decoded.evHomeRange, 250);
  assert.equal(decoded.evRapidPrice, 69.0);
  assert.equal(decoded.passengers, 3);
  assert.equal(decoded.tollsCost, 14.5);
  assert.equal(decoded.cazCost, 0);

  const minimal = decodeTripFromParams('?m=fuel&d=80&p=150&eff=45');
  assert.equal(minimal.passengers, 1);
  assert.equal(minimal.tollsCost, 0);
  assert.equal(minimal.cazCost, 0);
  assert.equal(minimal.isRoundTrip, false);
});

test('DESNZ CSV parser reads latest valid row and builds UK brand presets', () => {
  const sampleCsv = `\uFEFFDate,ULSP (Ultra low sulphur unleaded petrol) Pump price in pence/litre,ULSD (Ultra low sulphur diesel) Pump price in pence/litre,ULSP Duty,ULSD Duty,ULSP VAT,ULSD VAT
30/11/2026,157.47,190.02,52.95,52.95,20,20
07/12/2026,153.62,187.44,52.95,52.95,20,20
`;

  const latest = parseDesnzCsv(sampleCsv);
  assert.equal(latest.publishedDate, '2026-12-07');
  assert.equal(latest.ulsp, 153.6);
  assert.equal(latest.ulsd, 187.4);

  const ukPresets = buildUkPresetsFromDesnz(latest.ulsp, latest.ulsd);
  assert.equal(ukPresets.unleaded, 153.6);
  assert.equal(ukPresets.diesel, 187.4);
  assert.ok(ukPresets.tescoMomentum > ukPresets.unleaded);
  assert.ok(ukPresets.asdaUnleaded < ukPresets.unleaded);
});

test('EC Weekly Oil Bulletin zero-dependency XLSX/ZIP parser extracts EU country prices', () => {
  const sharedStringsXml = `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <si><t>Prices in force on 07/12/2026</t></si>
  <si><t>Country</t></si>
  <si><t>Euro-super 95</t></si>
  <si><t>Automotive gas oil</t></si>
  <si><t>France</t></si>
  <si><t>Spain</t></si>
  <si><t>Belgium</t></si>
  <si><t>Netherlands</t></si>
  <si><t>Germany</t></si>
</sst>`;

  const sheetXml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c></row>
    <row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2" t="s"><v>2</v></c><c r="C2" t="s"><v>3</v></c></row>
    <row r="3"><c r="A3" t="s"><v>4</v></c><c r="B3"><v>1835.4</v></c><c r="C3"><v>1942.1</v></c></row>
    <row r="4"><c r="A4" t="s"><v>5</v></c><c r="B4"><v>1652.0</v></c><c r="C4"><v>1784.0</v></c></row>
    <row r="5"><c r="A5" t="s"><v>6</v></c><c r="B5"><v>1725.0</v></c><c r="C5"><v>1931.0</v></c></row>
    <row r="6"><c r="A6" t="s"><v>7</v></c><c r="B6"><v>1985.0</v></c><c r="C6"><v>1976.0</v></c></row>
    <row r="7"><c r="A7" t="s"><v>8</v></c><c r="B7"><v>1788.0</v></c><c r="C7"><v>1905.0</v></c></row>
  </sheetData>
</worksheet>`;

  const xlsxBuf = buildTestZip({
    'xl/sharedStrings.xml': sharedStringsXml,
    'xl/worksheets/sheet1.xml': sheetXml
  });

  const rows = parseXlsxSheet(xlsxBuf);
  const parsed = parseEcOilBulletinRows(rows);

  assert.equal(parsed.publishedDate, '2026-12-07');
  assert.equal(parsed.presets.franceUnleaded, 183.5);
  assert.equal(parsed.presets.franceDiesel, 194.2);
  assert.equal(parsed.presets.spainUnleaded, 165.2);
  assert.equal(parsed.presets.belgiumDiesel, 193.1);
  assert.equal(parsed.presets.netherlandsUnleaded, 198.5);
  assert.equal(parsed.presets.germanyDiesel, 190.5);
});

test('CSV export properly escapes commas and quotes per RFC 4180', () => {
  const csv = tripsToCsv([
    {
      date: '8 Dec',
      name: 'London, UK -> "Bath"',
      mode: 'Tesco Momentum 99',
      distance: 230,
      unit: 'miles',
      isRoundTrip: true,
      cost: '£38.40',
      energyCost: '£35.90',
      tollsCost: '£2.50',
      cazCost: '£0.00',
      passengers: 2,
      perPerson: '£19.20',
      currency: 'GBP'
    }
  ]);

  const lines = csv.split('\r\n');
  assert.equal(lines.length, 2);
  assert.ok(lines[1].includes('"London, UK -> ""Bath"""'));
});
