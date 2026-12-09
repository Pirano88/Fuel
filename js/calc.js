// Pure calculation, conversion, and URL serialization engine (zero DOM dependencies).

import {
  GALLON_UK_TO_LITRE,
  GALLON_US_TO_LITRE,
  MILES_TO_KM,
  UK_MPG_TO_KML,
  L100_PER_UK_MPG,
  KWH_PER_UK_GALLON_EQUIV,
  HMRC_RATE_FIRST_10K,
  HMRC_RATE_OVER_10K,
  FUEL_PRESET_META,
  EV_TARIFF_PRESETS
} from './constants.js';

export function clampNonNegative(value, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return n;
}

export function clampRange(value, min, max, fallback = min) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/**
 * Resolve a preset price in the active display currency (pence/L or cents/L).
 * UK presets are canonical in GBP pence; EU presets are canonical in EUR cents.
 */
export function resolveFuelPresetPrice(key, presetsMap, currency, exchangeRateEUR) {
  const meta = FUEL_PRESET_META.find((m) => m.key === key);
  const fx = exchangeRateEUR > 0 ? exchangeRateEUR : 1.18;
  const raw = presetsMap?.[key];

  if (meta?.currency === 'EUR') {
    const eurCents = typeof raw === 'number'
      ? raw
      : (raw && typeof raw.eur === 'number' ? raw.eur : meta.defaultPrice);
    return currency === 'EUR' ? eurCents : eurCents / fx;
  }

  const gbpPence = typeof raw === 'number'
    ? raw
    : (raw && typeof raw.gbp === 'number' ? raw.gbp : (meta?.defaultPrice ?? 153.6));
  return currency === 'EUR' ? gbpPence * fx : gbpPence;
}

export function resolveEvPresetPrice(key, currency, exchangeRateEUR) {
  const preset = EV_TARIFF_PRESETS.find((p) => p.key === key) || EV_TARIFF_PRESETS[1];
  const fx = exchangeRateEUR > 0 ? exchangeRateEUR : 1.18;
  return currency === 'EUR' ? preset.gbpPence * fx : preset.gbpPence;
}

// ==================== FUEL EFFICIENCY CONVERSIONS ====================

export function toUkMpg(value, unit) {
  const v = clampNonNegative(value, 0);
  if (v <= 0) return 0;
  switch (unit) {
    case 'mpg':
    case 'ukMpg':
      return v;
    case 'usMpg':
      return v * (GALLON_UK_TO_LITRE / GALLON_US_TO_LITRE);
    case 'kml':
      return v / UK_MPG_TO_KML;
    case 'l100':
      return L100_PER_UK_MPG / v;
    case 'mpl':
      return v * GALLON_UK_TO_LITRE;
    default:
      return v;
  }
}

export function fromUkMpg(ukMpg, targetUnit) {
  if (!Number.isFinite(ukMpg) || ukMpg <= 0) return 0;
  switch (targetUnit) {
    case 'mpg':
    case 'ukMpg':
      return ukMpg;
    case 'usMpg':
      return ukMpg * (GALLON_US_TO_LITRE / GALLON_UK_TO_LITRE);
    case 'kml':
      return ukMpg * UK_MPG_TO_KML;
    case 'l100':
      return L100_PER_UK_MPG / ukMpg;
    case 'mpl':
      return ukMpg / GALLON_UK_TO_LITRE;
    default:
      return ukMpg;
  }
}

export function convertFuelEfficiency(value, fromUnit, toUnit) {
  const v = clampNonNegative(value, 0);
  if (v <= 0 || fromUnit === toUnit) return v;
  const ukMpg = toUkMpg(v, fromUnit);
  const out = fromUkMpg(ukMpg, toUnit);
  const decimals = (toUnit === 'mpg' || toUnit === 'ukMpg' || toUnit === 'usMpg') ? 1 : 2;
  return Number(out.toFixed(decimals));
}

export function convertAllFuelUnits(value, fromUnit) {
  const ukMpg = toUkMpg(value, fromUnit);
  if (ukMpg <= 0) {
    return { ukMpg: 0, usMpg: 0, kml: 0, l100: 0, mpl: 0 };
  }
  return {
    ukMpg: fromUkMpg(ukMpg, 'ukMpg'),
    usMpg: fromUkMpg(ukMpg, 'usMpg'),
    kml: fromUkMpg(ukMpg, 'kml'),
    l100: fromUkMpg(ukMpg, 'l100'),
    mpl: fromUkMpg(ukMpg, 'mpl')
  };
}

// ==================== EV EFFICIENCY CONVERSIONS ====================

export function toMiPerKwh(value, unit) {
  const v = clampNonNegative(value, 0);
  if (v <= 0) return 0;
  switch (unit) {
    case 'mikwh':
      return v;
    case 'kmkwh':
      return v / MILES_TO_KM;
    case 'kwh100km':
      return (100 / v) / MILES_TO_KM;
    case 'whmi':
      return 1000 / v;
    case 'mpge':
      return v / KWH_PER_UK_GALLON_EQUIV;
    default:
      return v;
  }
}

export function fromMiPerKwh(miPerKwh, targetUnit) {
  if (!Number.isFinite(miPerKwh) || miPerKwh <= 0) return 0;
  switch (targetUnit) {
    case 'mikwh':
      return miPerKwh;
    case 'kmkwh':
      return miPerKwh * MILES_TO_KM;
    case 'kwh100km':
      return 100 / (miPerKwh * MILES_TO_KM);
    case 'whmi':
      return 1000 / miPerKwh;
    case 'mpge':
      return miPerKwh * KWH_PER_UK_GALLON_EQUIV;
    default:
      return miPerKwh;
  }
}

export function convertEvEfficiency(value, fromUnit, toUnit) {
  const v = clampNonNegative(value, 0);
  if (v <= 0 || fromUnit === toUnit) return v;
  const miKwh = toMiPerKwh(v, fromUnit);
  const out = fromMiPerKwh(miKwh, toUnit);
  const decimals = toUnit === 'whmi' || toUnit === 'mpge' ? 0 : (toUnit === 'kwh100km' ? 1 : 2);
  return Number(out.toFixed(decimals));
}

export function convertAllEvUnits(value, fromUnit) {
  const miKwh = toMiPerKwh(value, fromUnit);
  if (miKwh <= 0) {
    return { mikwh: 0, kmkwh: 0, kwh100km: 0, whmi: 0, mpge: 0 };
  }
  return {
    mikwh: fromMiPerKwh(miKwh, 'mikwh'),
    kmkwh: fromMiPerKwh(miKwh, 'kmkwh'),
    kwh100km: fromMiPerKwh(miKwh, 'kwh100km'),
    whmi: fromMiPerKwh(miKwh, 'whmi'),
    mpge: fromMiPerKwh(miKwh, 'mpge')
  };
}

// ==================== JOURNEY CALCULATION ====================

/**
 * Pure journey calculator.
 * All monetary inputs (fuelPrice, evPrice, evRapidPrice, tollsCost, cazCost) are in the active `currency`.
 * Returns all monetary outputs in GBP AND display currency for unambiguous rendering.
 */
export function calculateJourney(input, exchangeRateEUR = 1.18) {
  const fx = exchangeRateEUR > 0 ? exchangeRateEUR : 1.18;
  const currency = input.currency === 'EUR' ? 'EUR' : 'GBP';
  const distanceUnit = input.distanceUnit === 'km' ? 'km' : 'miles';
  const powertrainMode = input.powertrainMode === 'ev' ? 'ev' : 'fuel';

  const oneWayDistance = clampNonNegative(input.distance, 0);
  const isRoundTrip = Boolean(input.isRoundTrip);
  const doubleTollsOnReturn = Boolean(input.doubleTollsOnReturn);
  const actualDistance = isRoundTrip ? oneWayDistance * 2 : oneWayDistance;
  const distInMiles = distanceUnit === 'miles' ? actualDistance : actualDistance / MILES_TO_KM;
  const distInKm = distanceUnit === 'km' ? actualDistance : actualDistance * MILES_TO_KM;

  const passengers = Math.max(1, Math.floor(clampNonNegative(input.passengers, 1)) || 1);
  const rawTolls = clampNonNegative(input.tollsCost, 0);
  const rawCaz = clampNonNegative(input.cazCost, 0);
  const effectiveTollsDisplay = isRoundTrip && doubleTollsOnReturn ? rawTolls * 2 : rawTolls;
  const effectiveCazDisplay = rawCaz;

  const toGBP = (amt) => (currency === 'EUR' ? amt / fx : amt);
  const toDisplay = (gbpAmt) => (currency === 'EUR' ? gbpAmt * fx : gbpAmt);

  const tollsGBP = toGBP(effectiveTollsDisplay);
  const cazGBP = toGBP(effectiveCazDisplay);

  let energyCostGBP = 0;
  let energyCostPerMileGBP = 0;
  let totalCostPerMileGBP = 0;

  // Fuel metrics
  let ukMpg = 0;
  let milesPerLitre = 0;
  let kmPerLitre = 0;
  let lPer100Km = 0;
  let totalLitres = 0;
  let totalGallons = 0;

  // EV metrics
  let evMiPerKwh = 0;
  let evKmPerKwh = 0;
  let evKwhPer100Km = 0;
  let totalKwhDriven = 0;
  let totalKwhBilled = 0;
  let evHomeKwh = 0;
  let evRapidKwh = 0;
  let evChargingLossPct = clampRange(input.evChargingLossPct ?? 10, 0, 30, 10);

  // Tank / battery range metrics
  let capacityPctUsed = 0;
  let fullFillCostGBP = 0;
  let estimatedStops = 0;
  let maxRangeDisplay = 0;

  if (powertrainMode === 'fuel') {
    ukMpg = toUkMpg(input.efficiency, input.efficiencyUnit || 'mpg');
    const priceMinor = clampNonNegative(input.fuelPrice, 0); // p/L or c/L
    const pricePerLitreGBP = toGBP(priceMinor / 100);

    if (ukMpg > 0) {
      milesPerLitre = ukMpg / GALLON_UK_TO_LITRE;
      kmPerLitre = milesPerLitre * MILES_TO_KM;
      lPer100Km = L100_PER_UK_MPG / ukMpg;
      totalLitres = distInMiles / milesPerLitre;
      totalGallons = distInMiles / ukMpg;
      energyCostPerMileGBP = pricePerLitreGBP / milesPerLitre;
      energyCostGBP = totalLitres * pricePerLitreGBP;
    }

    const tankLitres = clampNonNegative(input.tankLitres, 0);
    if (tankLitres > 0 && ukMpg > 0) {
      capacityPctUsed = (totalLitres / tankLitres) * 100;
      fullFillCostGBP = tankLitres * pricePerLitreGBP;
      const usableLitres = tankLitres * 0.85; // keep 15% reserve
      const maxRangeMiles = tankLitres * milesPerLitre;
      maxRangeDisplay = distanceUnit === 'miles' ? maxRangeMiles : maxRangeMiles * MILES_TO_KM;
      estimatedStops = totalLitres > usableLitres ? Math.ceil(totalLitres / usableLitres) - 1 : 0;
    }
  } else {
    evMiPerKwh = toMiPerKwh(input.evEfficiency, input.evEfficiencyUnit || 'mikwh');
    const homePriceMinor = clampNonNegative(input.evPrice, 0); // p/kWh or c/kWh
    const homePriceGBP = toGBP(homePriceMinor / 100);
    const rapidPriceMinor = clampNonNegative(input.evRapidPrice ?? 79, 0);
    const rapidPriceGBP = toGBP(rapidPriceMinor / 100);
    const lossFactor = 1 + evChargingLossPct / 100;

    if (evMiPerKwh > 0) {
      evKmPerKwh = evMiPerKwh * MILES_TO_KM;
      evKwhPer100Km = 100 / evKmPerKwh;
      totalKwhDriven = distInMiles / evMiPerKwh;
      totalKwhBilled = totalKwhDriven * lossFactor;

      if (input.evMixEnabled) {
        const homeRangeInput = clampNonNegative(input.evHomeRange, 0);
        const homeRangeMiles = distanceUnit === 'miles' ? homeRangeInput : homeRangeInput / MILES_TO_KM;
        const milesOnHome = Math.min(distInMiles, homeRangeMiles);
        const milesOnRapid = Math.max(0, distInMiles - milesOnHome);
        evHomeKwh = (milesOnHome / evMiPerKwh) * lossFactor;
        evRapidKwh = (milesOnRapid / evMiPerKwh) * lossFactor;
        energyCostGBP = evHomeKwh * homePriceGBP + evRapidKwh * rapidPriceGBP;
        energyCostPerMileGBP = distInMiles > 0 ? energyCostGBP / distInMiles : (homePriceGBP * lossFactor) / evMiPerKwh;
      } else {
        evHomeKwh = totalKwhBilled;
        evRapidKwh = 0;
        energyCostGBP = totalKwhBilled * homePriceGBP;
        energyCostPerMileGBP = (homePriceGBP * lossFactor) / evMiPerKwh;
      }
    }

    const batteryKwh = clampNonNegative(input.batteryKwh, 0);
    if (batteryKwh > 0 && evMiPerKwh > 0) {
      capacityPctUsed = (totalKwhDriven / batteryKwh) * 100;
      fullFillCostGBP = batteryKwh * lossFactor * homePriceGBP;
      const usableBattery = batteryKwh * 0.8; // 10%-90% usable road-trip window
      const maxRangeMiles = batteryKwh * evMiPerKwh;
      maxRangeDisplay = distanceUnit === 'miles' ? maxRangeMiles : maxRangeMiles * MILES_TO_KM;
      estimatedStops = totalKwhDriven > usableBattery ? Math.ceil(totalKwhDriven / usableBattery) - 1 : 0;
    }
  }

  const grandTotalGBP = energyCostGBP + tollsGBP + cazGBP;
  const costPerPersonGBP = grandTotalGBP / passengers;
  totalCostPerMileGBP = distInMiles > 0 ? grandTotalGBP / distInMiles : 0;

  // Per-distance-unit energy cost (matches original headline metric) and total cost per unit
  const energyCostPerDistGBP = distanceUnit === 'miles' ? energyCostPerMileGBP : energyCostPerMileGBP / MILES_TO_KM;
  const totalCostPerDistGBP = distanceUnit === 'miles' ? totalCostPerMileGBP : totalCostPerMileGBP / MILES_TO_KM;

  // HMRC Mileage Allowance (always UK miles / GBP reference)
  const hmrc45GBP = distInMiles * HMRC_RATE_FIRST_10K;
  const hmrc25GBP = distInMiles * HMRC_RATE_OVER_10K;
  const hmrcNet45GBP = hmrc45GBP - energyCostGBP;

  return {
    powertrainMode,
    currency,
    distanceUnit,
    oneWayDistance,
    actualDistance,
    isRoundTrip,
    doubleTollsOnReturn,
    distInMiles,
    distInKm,
    passengers,
    // Costs in GBP
    energyCostGBP,
    tollsGBP,
    cazGBP,
    grandTotalGBP,
    costPerPersonGBP,
    energyCostPerMileGBP,
    energyCostPerDistGBP,
    totalCostPerDistGBP,
    // Costs in display currency
    energyCost: toDisplay(energyCostGBP),
    tollsCost: effectiveTollsDisplay,
    cazCost: effectiveCazDisplay,
    grandTotal: toDisplay(grandTotalGBP),
    costPerPerson: toDisplay(costPerPersonGBP),
    energyCostPerDistMinor: toDisplay(energyCostPerDistGBP) * 100, // pence or cents
    totalCostPerDistMinor: toDisplay(totalCostPerDistGBP) * 100,
    // Fuel details
    ukMpg,
    milesPerLitre,
    kmPerLitre,
    lPer100Km,
    totalLitres,
    totalGallons,
    // EV details
    evMiPerKwh,
    evKmPerKwh,
    evKwhPer100Km,
    totalKwhDriven,
    totalKwhBilled,
    evHomeKwh,
    evRapidKwh,
    evChargingLossPct,
    evMixEnabled: Boolean(input.evMixEnabled),
    // Tank / battery
    capacityPctUsed,
    fullFillCost: toDisplay(fullFillCostGBP),
    estimatedStops,
    maxRangeDisplay,
    // HMRC
    hmrc45GBP,
    hmrc25GBP,
    hmrcNet45GBP,
    hmrc45Display: toDisplay(hmrc45GBP),
    hmrcNet45Display: toDisplay(hmrcNet45GBP)
  };
}

// ==================== VEHICLE COMPARISON ====================

function computeVehicleAnnual(vehicle, annualDistance, distanceUnit) {
  const distMiles = distanceUnit === 'miles' ? annualDistance : annualDistance / MILES_TO_KM;
  const pricePerUnit = clampNonNegative(vehicle.price, 0) / 100; // £ or € per litre / kWh

  let costPerMile = 0;
  if (vehicle.powertrain === 'ev') {
    const miPerKwh = toMiPerKwh(vehicle.efficiency, vehicle.efficiencyUnit || 'mikwh');
    const lossFactor = 1 + clampRange(vehicle.chargingLossPct ?? 10, 0, 30, 10) / 100;
    if (miPerKwh > 0) {
      costPerMile = (pricePerUnit * lossFactor) / miPerKwh;
    }
  } else {
    const ukMpg = toUkMpg(vehicle.efficiency, vehicle.efficiencyUnit || 'mpg');
    if (ukMpg > 0) {
      const milesPerLitre = ukMpg / GALLON_UK_TO_LITRE;
      costPerMile = pricePerUnit / milesPerLitre;
    }
  }

  const annualCost = costPerMile * distMiles;
  const costPerDist = distanceUnit === 'miles' ? costPerMile : costPerMile / MILES_TO_KM;

  return {
    annualCost,
    costPerDistMinor: costPerDist * 100, // p or c per mile/km
    threeYearCost: annualCost * 3,
    fiveYearCost: annualCost * 5
  };
}

export function calculateVehicleComparison({
  annualDistance,
  distanceUnit = 'miles',
  priceDiff = 0,
  vehicleA,
  vehicleB
}) {
  const safeAnnual = clampNonNegative(annualDistance, 0);
  const safeDiff = clampNonNegative(priceDiff, 0);

  const a = computeVehicleAnnual(vehicleA, safeAnnual, distanceUnit);
  const b = computeVehicleAnnual(vehicleB, safeAnnual, distanceUnit);

  const annualSavingsForB = a.annualCost - b.annualCost; // positive => B is cheaper
  const threeYearSavingsForB = annualSavingsForB * 3;
  const fiveYearSavingsForB = annualSavingsForB * 5;

  let paybackYears = null;
  if (safeDiff > 0 && annualSavingsForB > 0) {
    paybackYears = safeDiff / annualSavingsForB;
  }

  return {
    vehicleA: a,
    vehicleB: b,
    annualSavingsForB,
    threeYearSavingsForB,
    fiveYearSavingsForB,
    priceDiff: safeDiff,
    paybackYears
  };
}

// ==================== SHAREABLE URL SERIALIZATION ====================

export function encodeTripToParams(state) {
  const params = new URLSearchParams();
  params.set('m', state.powertrainMode === 'ev' ? 'ev' : 'fuel');
  params.set('c', state.currency === 'EUR' ? 'EUR' : 'GBP');
  params.set('u', state.distanceUnit === 'km' ? 'km' : 'miles');
  params.set('d', String(clampNonNegative(state.distance, 0)));
  if (state.isRoundTrip) params.set('rt', '1');
  if (state.isRoundTrip && state.doubleTollsOnReturn) params.set('dt', '1');

  if (state.powertrainMode === 'ev') {
    params.set('eff', String(clampNonNegative(state.evEfficiency, 3.5)));
    params.set('eu', state.evEfficiencyUnit || 'mikwh');
    params.set('p', String(clampNonNegative(state.evPrice, 24.5)));
    if (state.evChargingLossPct !== 10) params.set('loss', String(state.evChargingLossPct));
    if (state.evMixEnabled) {
      params.set('mix', '1');
      params.set('hr', String(clampNonNegative(state.evHomeRange, 180)));
      params.set('rp', String(clampNonNegative(state.evRapidPrice, 79)));
    }
  } else {
    params.set('eff', String(clampNonNegative(state.efficiency, 45)));
    params.set('eu', state.efficiencyUnit || 'mpg');
    params.set('p', String(clampNonNegative(state.fuelPrice, 153.6)));
    if (state.fuelType) params.set('ft', state.fuelType);
  }

  if (state.passengers > 1) params.set('pax', String(Math.floor(state.passengers)));
  if (state.tollsCost > 0) params.set('t', String(clampNonNegative(state.tollsCost, 0)));
  if (state.cazCost > 0) params.set('z', String(clampNonNegative(state.cazCost, 0)));
  return params.toString();
}

export function decodeTripFromParams(search) {
  const params = new URLSearchParams(search || '');
  if (!params.has('d') && !params.has('m')) return null;

  const patch = {};
  const m = params.get('m');
  if (m === 'ev' || m === 'fuel') patch.powertrainMode = m;

  const c = params.get('c');
  if (c === 'GBP' || c === 'EUR') patch.currency = c;

  const u = params.get('u');
  if (u === 'miles' || u === 'km') patch.distanceUnit = u;

  if (params.has('d')) patch.distance = clampNonNegative(params.get('d'), 120);
  patch.isRoundTrip = params.get('rt') === '1';
  patch.doubleTollsOnReturn = params.get('dt') === '1';

  const mode = patch.powertrainMode || 'fuel';
  if (mode === 'ev') {
    if (params.has('eff')) patch.evEfficiency = clampNonNegative(params.get('eff'), 3.5);
    const eu = params.get('eu');
    if (eu === 'mikwh' || eu === 'kmkwh' || eu === 'kwh100km') patch.evEfficiencyUnit = eu;
    if (params.has('p')) {
      patch.evPrice = clampNonNegative(params.get('p'), 24.5);
      patch.customEvPrice = true;
    }
    patch.evChargingLossPct = params.has('loss') ? clampRange(params.get('loss'), 0, 30, 10) : 10;
    patch.evMixEnabled = params.get('mix') === '1';
    if (patch.evMixEnabled) {
      if (params.has('hr')) patch.evHomeRange = clampNonNegative(params.get('hr'), 180);
      if (params.has('rp')) patch.evRapidPrice = clampNonNegative(params.get('rp'), 79);
    }
  } else {
    if (params.has('eff')) patch.efficiency = clampNonNegative(params.get('eff'), 45);
    const eu = params.get('eu');
    if (eu === 'mpg' || eu === 'kml' || eu === 'l100') patch.efficiencyUnit = eu;
    if (params.has('ft')) patch.fuelType = params.get('ft');
    if (params.has('p')) {
      patch.fuelPrice = clampNonNegative(params.get('p'), 153.6);
      patch.customFuelPrice = true;
    }
  }

  patch.passengers = params.has('pax') ? Math.max(1, Math.floor(clampNonNegative(params.get('pax'), 1)) || 1) : 1;
  patch.tollsCost = params.has('t') ? clampNonNegative(params.get('t'), 0) : 0;
  patch.cazCost = params.has('z') ? clampNonNegative(params.get('z'), 0) : 0;

  return patch;
}

// ==================== EFFICIENCY BADGE ====================

export function getEfficiencyRating(ukMpg) {
  if (!Number.isFinite(ukMpg) || ukMpg <= 0) {
    return { label: 'Enter efficiency', tone: 'neutral' };
  }
  if (ukMpg < 30) return { label: 'High Consumption', tone: 'danger' };
  if (ukMpg <= 50) return { label: 'Average Efficiency', tone: 'info' };
  if (ukMpg <= 70) return { label: 'High Efficiency', tone: 'success' };
  return { label: 'Ultra High Efficiency', tone: 'success' };
}

export function getEvEfficiencyRating(miPerKwh) {
  if (!Number.isFinite(miPerKwh) || miPerKwh <= 0) {
    return { label: 'Enter efficiency', tone: 'neutral' };
  }
  if (miPerKwh < 2.8) return { label: 'Heavy / Winter EV', tone: 'danger' };
  if (miPerKwh <= 3.7) return { label: 'Average EV', tone: 'info' };
  if (miPerKwh <= 4.5) return { label: 'Efficient EV', tone: 'success' };
  return { label: 'Ultra Efficient EV', tone: 'success' };
}
