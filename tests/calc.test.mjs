import test from 'node:test';
import assert from 'node:assert/strict';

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
import {
  extractJsonFromText,
  normalizeMinorFuelPrice,
  normalizeAiPrices
} from '../js/api.js';
import { tripsToCsv } from '../js/storage.js';
import {
  parseDesnzCsv,
  buildUkPresetsFromDesnz
} from '../scripts/update-prices.mjs';

const approx = (actual, expected, tol = 0.02) => {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `Expected ${actual} to be within ${tol} of ${expected}`
  );
};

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

  // 200 miles at 45 MPG = 4.4444 imp gal = 20.2048 litres @ £1.50 = £30.31
  assert.equal(res.actualDistance, 200);
  approx(res.totalGallons, 200 / 45, 0.001);
  approx(res.totalLitres, (200 / 45) * GALLON_UK_TO_LITRE, 0.01);
  approx(res.energyCost, ((200 / 45) * GALLON_UK_TO_LITRE) * 1.5, 0.01);
  // Tolls doubled: £5.00; CAZ once: £12.50
  assert.equal(res.tollsCost, 5.0);
  assert.equal(res.cazCost, 12.5);
  approx(res.grandTotal, res.energyCost + 17.5, 0.01);
  approx(res.costPerPerson, res.grandTotal / 4, 0.01);
  // Tank % used and stops
  approx(res.capacityPctUsed, (res.totalLitres / 50) * 100, 0.1);
  assert.equal(res.estimatedStops, 0);
  approx(res.fullFillCost, 75.0, 0.01);
  // HMRC 45p/mile on 200 miles = £90.00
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
    evPrice: 7.0, // 7p home off-peak
    evChargingLossPct: 10,
    evMixEnabled: true,
    evHomeRange: 180,
    evRapidPrice: 79.0,
    batteryKwh: 64,
    passengers: 2,
    tollsCost: 0,
    cazCost: 0
  }, 1.18);

  // First 180 mi = 60 kWh driven -> 66 kWh billed @ 7p = £4.62
  // Next 120 mi = 40 kWh driven -> 44 kWh billed @ 79p = £34.76
  approx(res.evHomeKwh, 66.0, 0.01);
  approx(res.evRapidKwh, 44.0, 0.01);
  approx(res.totalKwhDriven, 100.0, 0.01);
  approx(res.totalKwhBilled, 110.0, 0.01);
  approx(res.energyCost, 4.62 + 34.76, 0.01);
  approx(res.costPerPerson, (4.62 + 34.76) / 2, 0.01);
  // 100 kWh driven vs 80% of 64 kWh (51.2 kWh usable) -> 1 stop needed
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

  // Petrol: 10,000 / 40 = 250 gal = 1136.5225 L * £1.50 = £1,704.78
  approx(cmp.vehicleA.annualCost, (10000 / 40) * GALLON_UK_TO_LITRE * 1.5, 0.05);
  // EV: (10,000 / 3.5) * 1.10 * £0.07 = £220.00 (2.2p/mile, NOT 9.1p/mile!)
  approx(cmp.vehicleB.annualCost, (10000 / 3.5) * 1.1 * 0.07, 0.05);
  approx(cmp.vehicleB.costPerDistMinor, 2.2, 0.01);
  approx(cmp.annualSavingsForB, cmp.vehicleA.annualCost - cmp.vehicleB.annualCost, 0.05);
  approx(cmp.fiveYearSavingsForB, cmp.annualSavingsForB * 5, 0.1);
  approx(cmp.paybackYears, 5000 / cmp.annualSavingsForB, 0.05);
});

test('Preset price resolution respects live FX in both GBP and EUR without drift', () => {
  const presets = { unleaded: 150.0, franceUnleaded: 180.0 };
  // UK preset in EUR at FX 1.20 => 180.0 c/L
  approx(resolveFuelPresetPrice('unleaded', presets, 'EUR', 1.2), 180.0, 0.01);
  // EU preset in GBP at FX 1.20 => 150.0 p/L
  approx(resolveFuelPresetPrice('franceUnleaded', presets, 'GBP', 1.2), 150.0, 0.01);
  // EV preset in EUR at FX 1.20 => 7.0 * 1.20 = 8.4 c/kWh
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
});

test('Shareable URL params round-trip fuel and EV trips', () => {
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

  // Omitted optional fields must explicitly reset to defaults (prevent localStorage bleed)
  const minimal = decodeTripFromParams('?m=fuel&d=80&p=150&eff=45');
  assert.equal(minimal.passengers, 1);
  assert.equal(minimal.tollsCost, 0);
  assert.equal(minimal.cazCost, 0);
  assert.equal(minimal.isRoundTrip, false);
});

test('Gemini JSON extraction & price normalization handles noisy output and major-unit slip-ups', () => {
  const noisy = `
Here are today's fuel prices (source: RAC {2026}):
\`\`\`json
{
  "unleaded": 153.6,
  "diesel": 1.874,
  "franceUnleaded": 1.84,
  "germanyDiesel": { "eur": 191.2, "gbp": 162.0 },
  "spainUnleaded": 9999,
  "asdaUnleaded": 0.1
}
\`\`\`
Note: values may vary by region {UK/EU}.
  `;

  const extracted = extractJsonFromText(noisy);
  assert.ok(extracted);
  const { presets, updatedCount } = normalizeAiPrices(extracted);

  assert.equal(presets.unleaded, 153.6);
  assert.equal(presets.diesel, 187.4);         // auto-scaled from £1.874
  assert.equal(presets.franceUnleaded, 184.0); // auto-scaled from €1.84
  assert.equal(presets.germanyDiesel, 191.2);  // legacy object shape still supported
  assert.equal(presets.spainUnleaded, undefined); // rejected out-of-bounds
  assert.equal(presets.asdaUnleaded, undefined);  // rejected out-of-bounds
  assert.equal(updatedCount, 4);
  assert.equal(normalizeMinorFuelPrice('1.55'), 155.0);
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
