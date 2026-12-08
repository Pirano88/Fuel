// Main UI controller for UK Fuel & EV Journey Cost Calculator.

import {
  MILES_TO_KM,
  DEFAULT_FX_EUR,
  DEFAULT_GEMINI_MODEL,
  GEMINI_MODEL_PRESETS,
  FUEL_PRESET_META,
  EV_TARIFF_PRESETS,
  UK_FEE_CHIPS
} from './constants.js';
import {
  clampNonNegative,
  clampRange,
  resolveFuelPresetPrice,
  resolveEvPresetPrice,
  convertFuelEfficiency,
  convertAllFuelUnits,
  convertEvEfficiency,
  convertAllEvUnits,
  calculateJourney,
  calculateVehicleComparison,
  encodeTripToParams,
  decodeTripFromParams,
  getEfficiencyRating,
  getEvEfficiencyRating
} from './calc.js';
import {
  KEYS,
  lsGet,
  lsSet,
  lsDel,
  lsGetJson,
  lsSetJson,
  loadFormState,
  saveFormState,
  loadCompareState,
  saveCompareState,
  loadGarage,
  saveGarage,
  loadTrips,
  saveTrips,
  tripsToCsv,
  getGeminiConfig,
  saveGeminiConfig
} from './storage.js';
import {
  fetchBundledPrices,
  fetchFrankfurterFx,
  fetchGeminiFuelPrices,
  testGeminiApiKey
} from './api.js';
import { iconSvg } from './icons.js';

// ==================== RUNTIME STATE ====================

const presetMap = Object.fromEntries(FUEL_PRESET_META.map((m) => [m.key, m.defaultPrice]));

let form = loadFormState();
let compare = loadCompareState();
let garage = loadGarage();
let trips = loadTrips();
let exchangeRateEUR = DEFAULT_FX_EUR;
let activeGarageId = null;

const freshness = {
  priceSource: 'Built-in defaults',
  priceDate: null,
  ukDate: null,
  euDate: null,
  fxDate: null,
  fxLive: false
};

let toastTimer = null;
let toastActionHandler = null;
let lastDeletedTripsBackup = null;
let lastDeletedVehicleBackup = null;
let waitingServiceWorker = null;

const $ = (id) => document.getElementById(id);

// ==================== FORMATTING HELPERS ====================

function majorSymbol(curr = form.currency) {
  return curr === 'EUR' ? '€' : '£';
}

function minorSymbol(curr = form.currency) {
  return curr === 'EUR' ? 'c' : 'p';
}

function fmtMoney(amount, decimals = 2, curr = form.currency) {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `${majorSymbol(curr)}${safe.toLocaleString('en-GB', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  })}`;
}

function fmtDistance(val, unit = form.distanceUnit) {
  const safe = Number.isFinite(val) ? val : 0;
  const rounded = Number.isInteger(safe) ? String(safe) : safe.toFixed(1).replace(/\.0$/, '');
  return `${rounded} ${unit === 'km' ? 'km' : 'miles'}`;
}

function fmtShortDate(isoOrMs) {
  if (!isoOrMs) return '';
  const d = new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return String(isoOrMs);
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

// ==================== TOAST ====================

function showToast(message, options = {}) {
  const toast = $('toast');
  const msgEl = $('toastMessage');
  const actionBtn = $('toastActionBtn');
  if (!toast || !msgEl) return;

  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }

  msgEl.textContent = message;
  toastActionHandler = typeof options.onAction === 'function' ? options.onAction : null;

  if (actionBtn) {
    if (options.actionLabel && toastActionHandler) {
      actionBtn.textContent = options.actionLabel;
      actionBtn.classList.remove('hidden');
    } else {
      actionBtn.classList.add('hidden');
    }
  }

  toast.classList.remove('hidden');
  const duration = options.duration || (toastActionHandler ? 5000 : 2800);
  toastTimer = setTimeout(() => {
    toast.classList.add('hidden');
    toastActionHandler = null;
    toastTimer = null;
  }, duration);
}

// ==================== ICONS & THEME ====================

function hydrateIcons() {
  const brandSlot = $('brandIconSlot');
  if (brandSlot) brandSlot.innerHTML = iconSvg('pump', 'icon icon-lg');

  const fxSlot = $('fxIconSlot');
  if (fxSlot) fxSlot.innerHTML = iconSvg('refresh', 'icon');

  const settingsBtn = $('openSettingsBtn');
  if (settingsBtn) settingsBtn.innerHTML = iconSvg('gear', 'icon');

  const closeSettings = $('closeSettingsBtn');
  if (closeSettings) closeSettings.innerHTML = iconSvg('close', 'icon');

  const closeGarage = $('closeGarageModalBtn');
  if (closeGarage) closeGarage.innerHTML = iconSvg('close', 'icon');

  document.querySelectorAll('[data-icon]').forEach((el) => {
    el.innerHTML = iconSvg(el.dataset.icon, 'icon');
  });

  syncThemeIcon();
}

function syncThemeIcon() {
  const btn = $('themeToggleBtn');
  if (!btn) return;
  const isDark = document.documentElement.classList.contains('dark');
  btn.innerHTML = iconSvg(isDark ? 'sun' : 'moon', 'icon');
  btn.style.color = isDark ? 'var(--amber)' : '';
}

// ==================== DROPDOWN POPULATION ====================

function buildFuelDropdown() {
  const sel = $('fuelType');
  if (!sel) return;
  const previous = form.fuelType || 'tescoMomentum';
  sel.innerHTML = '';

  const ukGroup = document.createElement('optgroup');
  ukGroup.label = 'UK Stations & Fuel Grades';

  const euGroup = document.createElement('optgroup');
  euGroup.label = 'European Country Averages (EUR / L)';

  for (const meta of FUEL_PRESET_META) {
    const opt = document.createElement('option');
    opt.value = meta.key;
    const price = presetMap[meta.key] ?? meta.defaultPrice;
    if (meta.currency === 'GBP') {
      opt.textContent = `${meta.label} - ~${price.toFixed(1)}p`;
      ukGroup.appendChild(opt);
    } else {
      const prefix = meta.flag ? `${meta.flag} ` : '';
      opt.textContent = `${prefix}${meta.label} - ~€${(price / 100).toFixed(2)}`;
      euGroup.appendChild(opt);
    }
  }

  sel.appendChild(ukGroup);
  sel.appendChild(euGroup);
  sel.value = FUEL_PRESET_META.some((m) => m.key === previous) ? previous : 'tescoMomentum';
}

function buildEvTariffDropdown() {
  const sel = $('evTariffPreset');
  if (!sel) return;
  const previous = form.evTariffPreset || 'homeStandard';
  sel.innerHTML = '';

  const minor = minorSymbol();
  for (const preset of EV_TARIFF_PRESETS) {
    const opt = document.createElement('option');
    opt.value = preset.key;
    const shown = resolveEvPresetPrice(preset.key, form.currency, exchangeRateEUR);
    opt.textContent = `${preset.label} (~${shown.toFixed(1)}${minor}/kWh)`;
    sel.appendChild(opt);
  }
  sel.value = EV_TARIFF_PRESETS.some((p) => p.key === previous) ? previous : 'homeStandard';
}

function buildFeeChips() {
  const row = $('feeChipsRow');
  if (!row) return;
  row.innerHTML = '';

  const lbl = document.createElement('span');
  lbl.className = 'fee-chip-label';
  lbl.textContent = 'Quick UK fees:';
  row.appendChild(lbl);

  for (const chip of UK_FEE_CHIPS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip';
    const val = form.currency === 'EUR' ? chip.gbp * exchangeRateEUR : chip.gbp;
    btn.textContent = `+ ${chip.label} ${fmtMoney(val, 2)}`;
    btn.addEventListener('click', () => {
      const addVal = form.currency === 'EUR' ? chip.gbp * exchangeRateEUR : chip.gbp;
      if (chip.field === 'tolls') {
        form.tollsCost = Number((clampNonNegative(form.tollsCost, 0) + addVal).toFixed(2));
        $('tollsCost').value = form.tollsCost.toFixed(2);
      } else {
        form.cazCost = Number((clampNonNegative(form.cazCost, 0) + addVal).toFixed(2));
        $('cazCost').value = form.cazCost.toFixed(2);
      }
      persistAndCalculate();
    });
    row.appendChild(btn);
  }

  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'chip';
  clearBtn.textContent = 'Clear fees';
  clearBtn.addEventListener('click', () => {
    form.tollsCost = 0;
    form.cazCost = 0;
    $('tollsCost').value = '0.00';
    $('cazCost').value = '0.00';
    persistAndCalculate();
  });
  row.appendChild(clearBtn);
}

function buildCompareUnitOptions(selectEl, powertrain, selectedUnit) {
  if (!selectEl) return;
  selectEl.innerHTML = '';
  const options = powertrain === 'ev'
    ? [
        { value: 'mikwh', label: 'mi/kWh' },
        { value: 'kmkwh', label: 'km/kWh' },
        { value: 'kwh100km', label: 'kWh/100km' }
      ]
    : [
        { value: 'mpg', label: 'UK MPG' },
        { value: 'kml', label: 'km/L' },
        { value: 'l100', label: 'L/100km' }
      ];

  for (const o of options) {
    const opt = document.createElement('option');
    opt.value = o.value;
    opt.textContent = o.label;
    selectEl.appendChild(opt);
  }
  const valid = options.some((o) => o.value === selectedUnit);
  selectEl.value = valid ? selectedUnit : options[0].value;
  return selectEl.value;
}

// ==================== MY GARAGE ====================

function renderGarageBar() {
  const bar = $('garageBar');
  if (!bar) return;
  bar.innerHTML = '';

  const label = document.createElement('span');
  label.className = 'garage-label';
  label.innerHTML = `${iconSvg('car', 'icon')} My Garage`;
  bar.appendChild(label);

  for (const v of garage) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `chip${activeGarageId === v.id ? ' active' : ''}`;

    const iconSpan = document.createElement('span');
    iconSpan.innerHTML = iconSvg(v.powertrain === 'ev' ? 'bolt' : 'pump', 'icon');
    chip.appendChild(iconSpan);

    const text = document.createElement('span');
    text.textContent = v.name;
    chip.appendChild(text);

    const del = document.createElement('span');
    del.className = 'chip-del';
    del.setAttribute('role', 'button');
    del.setAttribute('aria-label', `Remove ${v.name} from garage`);
    del.title = 'Remove vehicle';
    del.innerHTML = iconSvg('close', 'icon');
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      removeGarageVehicle(v.id);
    });
    chip.appendChild(del);

    chip.addEventListener('click', () => applyGarageVehicle(v));
    bar.appendChild(chip);
  }

  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.className = 'chip chip-add';
  addBtn.innerHTML = `${iconSvg('plus', 'icon')} Save current vehicle`;
  addBtn.addEventListener('click', openGarageModal);
  bar.appendChild(addBtn);
}

function applyGarageVehicle(v) {
  activeGarageId = v.id;
  form.powertrainMode = v.powertrain === 'ev' ? 'ev' : 'fuel';
  if (form.powertrainMode === 'fuel') {
    form.efficiencyUnit = v.efficiencyUnit || 'mpg';
    form.efficiency = v.efficiency || 45;
    if (v.fuelType && FUEL_PRESET_META.some((m) => m.key === v.fuelType)) {
      form.fuelType = v.fuelType;
      form.fuelPrice = Number(resolveFuelPresetPrice(v.fuelType, presetMap, form.currency, exchangeRateEUR).toFixed(1));
      form.customFuelPrice = false;
    }
    if (typeof v.tankLitres === 'number') form.tankLitres = v.tankLitres;
  } else {
    form.evEfficiencyUnit = v.efficiencyUnit || 'mikwh';
    form.evEfficiency = v.efficiency || 3.5;
    if (v.evTariffPreset) {
      form.evTariffPreset = v.evTariffPreset;
      form.evPrice = Number(resolveEvPresetPrice(v.evTariffPreset, form.currency, exchangeRateEUR).toFixed(1));
      form.customEvPrice = false;
    }
    if (typeof v.batteryKwh === 'number') form.batteryKwh = v.batteryKwh;
    if (typeof v.evChargingLossPct === 'number') form.evChargingLossPct = v.evChargingLossPct;
  }

  syncFormToDom();
  renderGarageBar();
  persistAndCalculate();
  showToast(`Loaded "${v.name}" from My Garage.`);
}

function removeGarageVehicle(id) {
  lastDeletedVehicleBackup = [...garage];
  garage = garage.filter((v) => v.id !== id);
  if (activeGarageId === id) activeGarageId = null;
  saveGarage(garage);
  renderGarageBar();
  showToast('Vehicle removed from My Garage.', {
    actionLabel: 'Undo',
    onAction: () => {
      if (lastDeletedVehicleBackup) {
        garage = lastDeletedVehicleBackup;
        lastDeletedVehicleBackup = null;
        saveGarage(garage);
        renderGarageBar();
      }
    }
  });
}

function openGarageModal() {
  const modal = $('garageModal');
  const input = $('garageNameInput');
  if (!modal || !input) return;
  input.value = '';
  modal.classList.remove('hidden');
  input.focus();
}

function closeGarageModal() {
  const modal = $('garageModal');
  if (modal) modal.classList.add('hidden');
}

function confirmSaveGarageVehicle() {
  const input = $('garageNameInput');
  const name = (input?.value || '').trim();
  if (!name) {
    showToast('Enter a short name for this vehicle.');
    input?.focus();
    return;
  }

  const profile = {
    id: `v_${Date.now()}`,
    name,
    powertrain: form.powertrainMode,
    efficiency: form.powertrainMode === 'ev' ? form.evEfficiency : form.efficiency,
    efficiencyUnit: form.powertrainMode === 'ev' ? form.evEfficiencyUnit : form.efficiencyUnit,
    fuelType: form.fuelType,
    tankLitres: form.tankLitres,
    evTariffPreset: form.evTariffPreset,
    batteryKwh: form.batteryKwh,
    evChargingLossPct: form.evChargingLossPct
  };

  garage.unshift(profile);
  activeGarageId = profile.id;
  saveGarage(garage);
  renderGarageBar();
  closeGarageModal();
  showToast(`Saved "${name}" to My Garage.`);
}

// ==================== SYNC FORM <-> DOM ====================

function syncFormToDom() {
  // Header toggles
  const isEur = form.currency === 'EUR';
  $('currGbpBtn').classList.toggle('active', !isEur);
  $('currGbpBtn').setAttribute('aria-pressed', String(!isEur));
  $('currEurBtn').classList.toggle('active', isEur);
  $('currEurBtn').setAttribute('aria-pressed', String(isEur));

  const isKm = form.distanceUnit === 'km';
  $('unitMilesBtn').classList.toggle('active', !isKm);
  $('unitMilesBtn').setAttribute('aria-pressed', String(!isKm));
  $('unitKmBtn').classList.toggle('active', isKm);
  $('unitKmBtn').setAttribute('aria-pressed', String(isKm));

  // Currency & distance unit labels across all tabs
  document.querySelectorAll('.majorUnitText').forEach((el) => {
    el.textContent = majorSymbol();
  });
  document.querySelectorAll('.minorUnitText').forEach((el) => {
    el.textContent = minorSymbol();
  });
  document.querySelectorAll('.distanceUnitText').forEach((el) => {
    el.textContent = isKm ? 'Kilometres' : 'Miles';
  });

  // Powertrain mode
  const isEv = form.powertrainMode === 'ev';
  $('fuelModeBtn').classList.toggle('active', !isEv);
  $('fuelModeBtn').setAttribute('aria-pressed', String(!isEv));
  $('evModeBtn').classList.toggle('active', isEv);
  $('evModeBtn').setAttribute('aria-pressed', String(isEv));
  $('fuelSection').classList.toggle('hidden', isEv);
  $('evSection').classList.toggle('hidden', !isEv);

  // Distance & Round Trip
  $('distance').value = form.distance;
  const slider = $('distanceSlider');
  slider.max = isKm ? 800 : 500;
  slider.value = Math.min(Number(slider.max), Math.max(Number(slider.min), Number(form.distance) || 0));
  $('isRoundTrip').checked = Boolean(form.isRoundTrip);
  $('doubleTollsOnReturn').checked = Boolean(form.doubleTollsOnReturn);
  $('doubleTollsWrap').classList.toggle('hidden', !form.isRoundTrip);

  // Fuel fields
  buildFuelDropdown();
  $('fuelType').value = form.fuelType;
  $('fuelPrice').value = Number(form.fuelPrice).toFixed(1);
  $('customFuelHint').classList.toggle('hidden', !form.customFuelPrice);
  $('efficiencyUnitSelect').value = form.efficiencyUnit;
  $('mpg').value = form.efficiency;
  $('tankLitres').value = form.tankLitres;

  // EV fields
  buildEvTariffDropdown();
  $('evTariffPreset').value = form.evTariffPreset;
  $('evPrice').value = Number(form.evPrice).toFixed(1);
  $('evEfficiencyUnitSelect').value = form.evEfficiencyUnit;
  $('evEfficiency').value = form.evEfficiency;
  $('batteryKwh').value = form.batteryKwh;
  $('evChargingLossPct').value = form.evChargingLossPct;
  $('evMixEnabled').checked = Boolean(form.evMixEnabled);
  $('evMixFields').classList.toggle('hidden', !form.evMixEnabled);
  $('evHomeRange').value = form.evHomeRange;
  $('evRapidPrice').value = Number(form.evRapidPrice).toFixed(1);

  // Passengers, tolls, CAZ, HMRC
  $('passengers').value = form.passengers;
  $('tollsCost').value = Number(form.tollsCost).toFixed(2);
  $('cazCost').value = Number(form.cazCost).toFixed(2);
  $('showHmrcToggle').checked = Boolean(form.showHmrc);

  buildFeeChips();
  syncCompareToDom();
}

function syncCompareToDom() {
  $('cmpAnnualDistance').value = compare.annualDistance;
  $('cmpPriceDiff').value = compare.priceDiff;

  for (const side of ['A', 'B']) {
    const v = side === 'A' ? compare.vehicleA : compare.vehicleB;
    $(`cmpName${side}`).value = v.name;
    const isEv = v.powertrain === 'ev';
    $(`cmpModeFuel${side}`).classList.toggle('active', !isEv);
    $(`cmpModeEv${side}`).classList.toggle('active', isEv);
    v.efficiencyUnit = buildCompareUnitOptions($(`cmpUnit${side}`), v.powertrain, v.efficiencyUnit);
    $(`cmpEff${side}`).value = v.efficiency;
    $(`cmpPrice${side}`).value = Number(v.price).toFixed(1);
    $(`cmpPriceLabel${side}`).textContent = isEv
      ? `Electricity Price (${minorSymbol()} / kWh)`
      : `Fuel Price (${minorSymbol()} / Litre)`;
  }
}

// ==================== CURRENCY & DISTANCE SWITCHING ====================

function setCurrency(nextCurrency) {
  if (form.currency === nextCurrency) return;
  const mult = nextCurrency === 'EUR' ? exchangeRateEUR : 1 / exchangeRateEUR;
  form.currency = nextCurrency;

  // Convert tolls, CAZ, EV prices, and comparison monetary fields
  form.tollsCost = Number((clampNonNegative(form.tollsCost, 0) * mult).toFixed(2));
  form.cazCost = Number((clampNonNegative(form.cazCost, 0) * mult).toFixed(2));
  form.evRapidPrice = Number((clampNonNegative(form.evRapidPrice, 0) * mult).toFixed(1));

  if (form.customEvPrice) {
    form.evPrice = Number((clampNonNegative(form.evPrice, 0) * mult).toFixed(1));
  } else {
    form.evPrice = Number(resolveEvPresetPrice(form.evTariffPreset, nextCurrency, exchangeRateEUR).toFixed(1));
  }

  // Preserve custom pump price if user edited it; otherwise cleanly resolve preset in target currency
  if (form.customFuelPrice) {
    form.fuelPrice = Number((clampNonNegative(form.fuelPrice, 0) * mult).toFixed(1));
  } else {
    form.fuelPrice = Number(resolveFuelPresetPrice(form.fuelType, presetMap, nextCurrency, exchangeRateEUR).toFixed(1));
  }

  // Convert comparison prices & price diff too
  compare.priceDiff = Math.round(clampNonNegative(compare.priceDiff, 0) * mult);
  compare.vehicleA.price = Number((clampNonNegative(compare.vehicleA.price, 0) * mult).toFixed(1));
  compare.vehicleB.price = Number((clampNonNegative(compare.vehicleB.price, 0) * mult).toFixed(1));
  saveCompareState(compare);

  syncFormToDom();
  persistAndCalculate();
}

function setDistanceUnit(nextUnit) {
  if (form.distanceUnit === nextUnit) return;
  const toKm = nextUnit === 'km';
  form.distanceUnit = nextUnit;

  // Convert distance & home EV range
  const factor = toKm ? MILES_TO_KM : 1 / MILES_TO_KM;
  form.distance = Math.round(clampNonNegative(form.distance, 0) * factor);
  form.evHomeRange = Math.round(clampNonNegative(form.evHomeRange, 0) * factor);

  // Convert Fuel efficiency unit & value (mpg <-> kml, leave l100 intact if chosen in km)
  const targetFuelUnit = toKm ? 'kml' : 'mpg';
  if (form.efficiencyUnit !== targetFuelUnit && !(toKm && form.efficiencyUnit === 'l100')) {
    form.efficiency = convertFuelEfficiency(form.efficiency, form.efficiencyUnit, targetFuelUnit);
    form.efficiencyUnit = targetFuelUnit;
  }

  // Convert EV efficiency unit & value (mikwh <-> kmkwh, leave kwh100km intact in km)
  const targetEvUnit = toKm ? 'kmkwh' : 'mikwh';
  if (form.evEfficiencyUnit !== targetEvUnit && !(toKm && form.evEfficiencyUnit === 'kwh100km')) {
    form.evEfficiency = convertEvEfficiency(form.evEfficiency, form.evEfficiencyUnit, targetEvUnit);
    form.evEfficiencyUnit = targetEvUnit;
  }

  // Convert comparison annual distance too
  compare.annualDistance = Math.round((clampNonNegative(compare.annualDistance, 0) * factor) / 100) * 100;
  saveCompareState(compare);

  syncFormToDom();
  persistAndCalculate();
}

// ==================== CALCULATION & RENDERING ====================

function persistAndCalculate() {
  saveFormState(form);
  renderJourneyResults();
  renderComparison();
}

function renderJourneyResults() {
  const res = calculateJourney(form, exchangeRateEUR);
  const unitShort = res.distanceUnit === 'km' ? 'km' : 'mile';
  const minor = minorSymbol(res.currency);

  $('resTotalJourneyCost').textContent = fmtMoney(res.grandTotal);
  $('resDistanceSub').textContent = `Based on ${fmtDistance(res.actualDistance, res.distanceUnit)} driven${res.isRoundTrip ? ' (Round Trip)' : ''}`;

  // Breakdown bar & rows
  const total = res.grandTotal > 0 ? res.grandTotal : 1;
  const pctEnergy = res.grandTotal > 0 ? (res.energyCost / total) * 100 : 100;
  const pctTolls = res.grandTotal > 0 ? (res.tollsCost / total) * 100 : 0;
  const pctCaz = res.grandTotal > 0 ? (res.cazCost / total) * 100 : 0;

  $('barEnergy').style.width = `${pctEnergy.toFixed(1)}%`;
  $('barTolls').style.width = `${pctTolls.toFixed(1)}%`;
  $('barCaz').style.width = `${pctCaz.toFixed(1)}%`;

  $('breakdownEnergyLabel').textContent = res.powertrainMode === 'ev'
    ? (res.evMixEnabled && res.evRapidKwh > 0 ? 'Electricity (Home + Rapid)' : 'Electricity')
    : 'Fuel';
  $('resEnergyCost').textContent = fmtMoney(res.energyCost);

  $('breakdownTollsRow').classList.toggle('hidden', res.tollsCost <= 0);
  $('breakdownTollsLabel').textContent = res.isRoundTrip && res.doubleTollsOnReturn
    ? 'Tolls / Parking (x2 return)'
    : 'Tolls / Parking';
  $('resTollsCost').textContent = fmtMoney(res.tollsCost);

  $('breakdownCazRow').classList.toggle('hidden', res.cazCost <= 0);
  $('resCazCost').textContent = fmtMoney(res.cazCost);

  // Per-distance & per-person
  $('labelCostPerDist').textContent = `${res.powertrainMode === 'ev' ? 'Energy' : 'Fuel'} / ${unitShort === 'km' ? 'Km' : 'Mile'}`;
  $('resCostPerMile').textContent = `${res.energyCostPerDistMinor.toFixed(1)}${minor}`;

  const totalPerDistEl = $('resTotalPerDist');
  if (res.tollsCost > 0 || res.cazCost > 0) {
    totalPerDistEl.textContent = `Total incl. fees: ${res.totalCostPerDistMinor.toFixed(1)}${minor}/${unitShort}`;
    totalPerDistEl.classList.remove('hidden');
  } else {
    totalPerDistEl.classList.add('hidden');
  }

  $('labelCostPerPerson').textContent = res.passengers > 1 ? `Per Person (${res.passengers})` : 'Cost Per Person';
  $('resCostPerPerson').textContent = fmtMoney(res.costPerPerson);

  // Badges & Secondary metric cards
  if (res.powertrainMode === 'fuel') {
    const rating = getEfficiencyRating(res.ukMpg);
    const badge = $('efficiencyBadge');
    badge.textContent = rating.label;
    badge.className = `badge badge-${rating.tone}`;

    $('labelEfficiencyMetric').textContent = res.distanceUnit === 'miles' ? 'Miles Per Litre' : 'Km Per Litre (km/L)';
    $('resMilesPerLitre').textContent = res.ukMpg > 0
      ? (res.distanceUnit === 'miles' ? res.milesPerLitre.toFixed(2) : res.kmPerLitre.toFixed(2))
      : '—';
    $('subEfficiencyMetric').textContent = res.ukMpg > 0
      ? (res.distanceUnit === 'miles'
          ? `${res.ukMpg.toFixed(1)} UK MPG • ${res.lPer100Km.toFixed(1)} L/100km`
          : `${res.lPer100Km.toFixed(1)} L/100km • ${res.ukMpg.toFixed(1)} UK MPG`)
      : 'Enter efficiency above';

    $('labelVolumeMetric').textContent = 'Fuel Volume Needed';
    $('resFuelVolume').textContent = `${res.totalLitres.toFixed(1)} L`;
    $('resGallonsSub').textContent = `${res.totalGallons.toFixed(1)} Imp. Gallons`;
  } else {
    const rating = getEvEfficiencyRating(res.evMiPerKwh);
    const badge = $('evEfficiencyBadge');
    badge.textContent = rating.label;
    badge.className = `badge badge-${rating.tone}`;

    $('labelEfficiencyMetric').textContent = res.distanceUnit === 'miles' ? 'EV Efficiency (mi/kWh)' : 'EV Efficiency (km/kWh)';
    $('resMilesPerLitre').textContent = res.evMiPerKwh > 0
      ? (res.distanceUnit === 'miles'
          ? `${res.evMiPerKwh.toFixed(2)} mi/kWh`
          : `${res.evKmPerKwh.toFixed(2)} km/kWh`)
      : '—';
    $('subEfficiencyMetric').textContent = res.evMiPerKwh > 0
      ? `${res.evKwhPer100Km.toFixed(1)} kWh/100km${res.evChargingLossPct > 0 ? ` • +${res.evChargingLossPct}% loss` : ''}`
      : 'Enter EV efficiency above';

    $('labelVolumeMetric').textContent = 'Energy Needed';
    $('resFuelVolume').textContent = `${res.totalKwhBilled.toFixed(1)} kWh`;
    if (res.evMixEnabled && res.evRapidKwh > 0) {
      $('resGallonsSub').textContent = `${res.evHomeKwh.toFixed(1)} Home + ${res.evRapidKwh.toFixed(1)} Rapid kWh`;
    } else if (res.evChargingLossPct > 0) {
      $('resGallonsSub').textContent = `${res.totalKwhDriven.toFixed(1)} kWh driven + loss`;
    } else {
      $('resGallonsSub').textContent = 'Electric Vehicle Energy';
    }
  }

  // Tank / Battery Range Card
  const capacityCard = $('capacityCard');
  const hasCapacity = (res.powertrainMode === 'fuel' && form.tankLitres > 0 && res.ukMpg > 0)
    || (res.powertrainMode === 'ev' && form.batteryKwh > 0 && res.evMiPerKwh > 0);
  capacityCard.classList.toggle('hidden', !hasCapacity);

  if (hasCapacity) {
    const isEv = res.powertrainMode === 'ev';
    $('capacityTitle').textContent = isEv ? 'Battery & Range Estimate' : 'Tank & Range Estimate';
    const pct = res.capacityPctUsed;
    const pctEl = $('capacityPctText');
    pctEl.textContent = `${Math.round(pct)}% of ${isEv ? 'battery' : 'tank'}`;
    pctEl.className = `badge tabular ${pct > 85 ? 'badge-danger' : 'badge-info'}`;

    const fillBar = $('capacityFillBar');
    fillBar.style.width = `${Math.min(100, pct).toFixed(1)}%`;
    fillBar.classList.toggle('warn', pct > 85);

    $('capacityFillLabel').textContent = isEv ? `Full home charge (${form.batteryKwh} kWh)` : `Full tank cost (${form.tankLitres} L)`;
    $('capacityFillCost').textContent = fmtMoney(res.fullFillCost);

    const stopLabel = res.estimatedStops === 0
      ? 'No stop needed'
      : `${res.estimatedStops} ${isEv ? 'charge' : 'refuel'} stop${res.estimatedStops > 1 ? 's' : ''}`;
    $('capacityRangeLabel').textContent = 'Max range / Stops';
    $('capacityRangeVal').textContent = `${Math.round(res.maxRangeDisplay)} ${res.distanceUnit === 'km' ? 'km' : 'mi'} • ${stopLabel}`;
  }

  // UK HMRC Comparison
  const hmrcBox = $('hmrcBox');
  hmrcBox.classList.toggle('hidden', !form.showHmrc);
  if (form.showHmrc) {
    const netSign = res.hmrcNet45Display >= 0 ? '+' : '-';
    const actualPencePerMile = res.energyCostPerMileGBP * 100;
    hmrcBox.innerHTML = '';
    const line1 = document.createElement('div');
    line1.className = 'breakdown-row';
    line1.innerHTML = `<span>HMRC 45p/mi allowance (${res.distInMiles.toFixed(1)} mi)</span><strong>${fmtMoney(res.hmrc45Display)}</strong>`;
    const line2 = document.createElement('div');
    line2.className = 'breakdown-row';
    line2.innerHTML = `<span>Actual ${res.powertrainMode === 'ev' ? 'energy' : 'fuel'} (${actualPencePerMile.toFixed(1)}p/mi) vs 45p</span><strong>${netSign}${fmtMoney(Math.abs(res.hmrcNet45Display))} net</strong>`;
    const line3 = document.createElement('div');
    line3.className = 'sub-caption';
    line3.style.marginTop = '0.35rem';
    line3.textContent = `Over 10,000 business miles/yr rate (25p/mi): £${res.hmrc25GBP.toFixed(2)}.`;
    hmrcBox.append(line1, line2, line3);
  }
}

function renderComparison() {
  const result = calculateVehicleComparison({
    annualDistance: compare.annualDistance,
    distanceUnit: form.distanceUnit,
    priceDiff: compare.priceDiff,
    vehicleA: compare.vehicleA,
    vehicleB: compare.vehicleB
  });

  const minor = minorSymbol();
  const unitShort = form.distanceUnit === 'km' ? 'km' : 'mile';

  $('cmpAnnualCostA').textContent = fmtMoney(result.vehicleA.annualCost, 0);
  $('cmpCostDistA').textContent = `${result.vehicleA.costPerDistMinor.toFixed(1)}${minor} / ${unitShort}`;

  $('cmpAnnualCostB').textContent = fmtMoney(result.vehicleB.annualCost, 0);
  $('cmpCostDistB').textContent = `${result.vehicleB.costPerDistMinor.toFixed(1)}${minor} / ${unitShort}`;

  const banner = $('cmpSavingsBanner');
  const diff = result.annualSavingsForB;
  const nameA = compare.vehicleA.name || 'Vehicle A';
  const nameB = compare.vehicleB.name || 'Vehicle B';

  if (Math.abs(diff) < 0.5) {
    banner.textContent = 'Both vehicles have virtually identical running costs.';
    banner.className = 'banner banner-neutral tabular';
  } else if (diff > 0) {
    banner.textContent = `${nameB} saves approx. ${fmtMoney(diff, 0)} / year compared to ${nameA}.`;
    banner.className = 'banner banner-emerald tabular';
  } else {
    banner.textContent = `${nameA} is cheaper by approx. ${fmtMoney(Math.abs(diff), 0)} / year compared to ${nameB}.`;
    banner.className = 'banner banner-brand tabular';
  }

  const abs1 = Math.abs(diff);
  const winnerTag = Math.abs(diff) < 0.5 ? '' : (diff > 0 ? ` (${nameB})` : ` (${nameA})`);
  $('cmpDiff1y').textContent = fmtMoney(abs1, 0);
  $('cmpDiff3y').textContent = fmtMoney(Math.abs(result.threeYearSavingsForB), 0);
  $('cmpDiff5y').textContent = fmtMoney(Math.abs(result.fiveYearSavingsForB), 0);
  $('cmpDiff1y').title = `Annual savings${winnerTag}`;

  const paybackVal = $('cmpPaybackVal');
  if (compare.priceDiff <= 0) {
    paybackVal.textContent = '—';
  } else if (result.paybackYears !== null && Number.isFinite(result.paybackYears)) {
    paybackVal.textContent = `${result.paybackYears.toFixed(1)} yrs`;
  } else {
    paybackVal.textContent = 'Never';
  }
}

// ==================== UNIT CONVERTERS ====================

function bindUnitConverters() {
  const fuelFields = [
    { id: 'convUkMpg', unit: 'ukMpg', dec: 1 },
    { id: 'convUsMpg', unit: 'usMpg', dec: 1 },
    { id: 'convKml', unit: 'kml', dec: 2 },
    { id: 'convL100', unit: 'l100', dec: 2 },
    { id: 'convMpl', unit: 'mpl', dec: 2 }
  ];

  for (const src of fuelFields) {
    const el = $(src.id);
    if (!el) continue;
    el.addEventListener('input', () => {
      const val = parseFloat(el.value);
      if (!Number.isFinite(val) || val <= 0) return;
      const all = convertAllFuelUnits(val, src.unit);
      for (const dst of fuelFields) {
        if (dst.id === src.id) continue;
        const dstEl = $(dst.id);
        if (dstEl) dstEl.value = all[dst.unit].toFixed(dst.dec);
      }
    });
  }

  const evFields = [
    { id: 'convEvMiKwh', unit: 'mikwh', dec: 2 },
    { id: 'convEvKmKwh', unit: 'kmkwh', dec: 2 },
    { id: 'convEvKwh100', unit: 'kwh100km', dec: 1 },
    { id: 'convEvWhMi', unit: 'whmi', dec: 0 },
    { id: 'convEvMpge', unit: 'mpge', dec: 0 }
  ];

  for (const src of evFields) {
    const el = $(src.id);
    if (!el) continue;
    el.addEventListener('input', () => {
      const val = parseFloat(el.value);
      if (!Number.isFinite(val) || val <= 0) return;
      const all = convertAllEvUnits(val, src.unit);
      for (const dst of evFields) {
        if (dst.id === src.id) continue;
        const dstEl = $(dst.id);
        if (dstEl) dstEl.value = all[dst.unit].toFixed(dst.dec);
      }
    });
  }

  $('applyFuelConvBtn')?.addEventListener('click', () => {
    const ukMpg = parseFloat($('convUkMpg')?.value);
    if (!Number.isFinite(ukMpg) || ukMpg <= 0) return;
    form.powertrainMode = 'fuel';
    form.efficiency = convertFuelEfficiency(ukMpg, 'mpg', form.efficiencyUnit);
    syncFormToDom();
    persistAndCalculate();
    switchTab('journey');
    showToast(`Applied ${form.efficiency} ${form.efficiencyUnit.toUpperCase()} to Journey Cost.`);
  });

  $('applyEvConvBtn')?.addEventListener('click', () => {
    const miKwh = parseFloat($('convEvMiKwh')?.value);
    if (!Number.isFinite(miKwh) || miKwh <= 0) return;
    form.powertrainMode = 'ev';
    form.evEfficiency = convertEvEfficiency(miKwh, 'mikwh', form.evEfficiencyUnit);
    syncFormToDom();
    persistAndCalculate();
    switchTab('journey');
    showToast(`Applied ${form.evEfficiency} to EV Journey Cost.`);
  });
}

// ==================== SAVED TRIPS ====================

function openSaveTripDrawer() {
  const drawer = $('saveTripDrawer');
  const input = $('tripNameInput');
  if (!drawer || !input) return;
  drawer.classList.remove('hidden');
  input.value = '';
  input.focus();
}

function closeSaveTripDrawer() {
  $('saveTripDrawer')?.classList.add('hidden');
}

function saveCurrentTrip() {
  const res = calculateJourney(form, exchangeRateEUR);
  const customName = ($('tripNameInput')?.value || '').trim();

  const presetMeta = FUEL_PRESET_META.find((m) => m.key === form.fuelType);
  const modeText = form.powertrainMode === 'fuel'
    ? (presetMeta?.label || 'Fuel')
    : 'Electric EV';

  const trip = {
    id: Date.now(),
    date: new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }),
    name: customName || `${fmtDistance(res.actualDistance, res.distanceUnit)}${res.isRoundTrip ? ' (Return)' : ''}`,
    distance: res.actualDistance,
    unit: res.distanceUnit,
    isRoundTrip: res.isRoundTrip,
    currency: res.currency,
    costValue: Number(res.grandTotal.toFixed(2)),
    cost: fmtMoney(res.grandTotal),
    energyCost: fmtMoney(res.energyCost),
    tollsCost: fmtMoney(res.tollsCost),
    cazCost: fmtMoney(res.cazCost),
    perPerson: fmtMoney(res.costPerPerson),
    passengers: res.passengers,
    mode: modeText,
    snapshot: { ...form }
  };

  trips.unshift(trip);
  saveTrips(trips);
  renderHistory();
  closeSaveTripDrawer();
  showToast('Trip saved to history!');
}

function renderHistory() {
  const list = $('historyList');
  const badge = $('historyBadge');
  const summary = $('historySummary');
  if (badge) badge.textContent = String(trips.length);
  if (!list) return;

  list.innerHTML = '';

  if (trips.length === 0) {
    if (summary) summary.classList.add('hidden');
    const empty = document.createElement('p');
    empty.className = 'empty-state';
    empty.textContent = 'No saved journeys yet. Click "Save Trip" on the Journey Cost tab.';
    list.appendChild(empty);
    return;
  }

  // Summary totals bar
  if (summary) {
    let totalMiles = 0;
    let totalGbp = 0;
    let totalEur = 0;
    for (const t of trips) {
      const dist = Number(t.distance) || 0;
      totalMiles += (t.unit === 'km' ? dist / MILES_TO_KM : dist);
      const parsedCost = typeof t.costValue === 'number'
        ? t.costValue
        : parseFloat(String(t.cost || '0').replace(/[^0-9.]/g, '')) || 0;
      const isEur = t.currency === 'EUR' || String(t.cost || '').startsWith('€');
      if (isEur) totalEur += parsedCost;
      else totalGbp += parsedCost;
    }
    const distDisplay = form.distanceUnit === 'km'
      ? `${Math.round(totalMiles * MILES_TO_KM).toLocaleString()} km`
      : `${Math.round(totalMiles).toLocaleString()} miles`;

    const spendParts = [];
    if (totalGbp > 0 || totalEur === 0) spendParts.push(`£${totalGbp.toFixed(2)}`);
    if (totalEur > 0) spendParts.push(`€${totalEur.toFixed(2)}`);

    summary.innerHTML = '';
    const s1 = document.createElement('span');
    s1.textContent = `${trips.length} trip${trips.length > 1 ? 's' : ''}`;
    const s2 = document.createElement('span');
    s2.textContent = `Total distance: ${distDisplay}`;
    const s3 = document.createElement('span');
    s3.textContent = `Total spend: ${spendParts.join(' + ')}`;
    summary.append(s1, s2, s3);
    summary.classList.remove('hidden');
  }

  // Safe DOM construction (zero innerHTML interpolation of user data)
  for (const item of trips) {
    const row = document.createElement('div');
    row.className = 'trip-item';

    const left = document.createElement('div');
    const meta = document.createElement('div');
    meta.className = 'trip-meta';
    meta.textContent = `${item.date || ''} • ${item.mode || 'Trip'}`;

    const title = document.createElement('h4');
    title.className = 'trip-title';
    title.textContent = item.name || `${item.distance} ${item.unit || 'miles'}`;

    const sub = document.createElement('p');
    sub.className = 'trip-sub';
    const unitText = item.unit === 'km' ? 'km' : 'miles';
    sub.textContent = `${item.distance} ${unitText} • ${item.passengers || 1} passenger${Number(item.passengers) > 1 ? 's' : ''} • ${item.perPerson || item.cost} each`;

    left.append(meta, title, sub);

    const right = document.createElement('div');
    right.className = 'trip-actions';

    const price = document.createElement('strong');
    price.className = 'stat-value tabular';
    price.style.fontSize = '1.15rem';
    price.textContent = item.cost || '£0.00';
    right.appendChild(price);

    if (item.snapshot) {
      const loadBtn = document.createElement('button');
      loadBtn.type = 'button';
      loadBtn.className = 'btn btn-sm btn-soft';
      loadBtn.textContent = 'Load';
      loadBtn.addEventListener('click', () => {
        form = { ...form, ...item.snapshot };
        activeGarageId = null;
        syncFormToDom();
        renderGarageBar();
        persistAndCalculate();
        switchTab('journey');
        showToast(`Loaded "${item.name}".`);
      });
      right.appendChild(loadBtn);
    }

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-sm btn-danger';
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', () => deleteTrip(item.id));
    right.appendChild(delBtn);

    row.append(left, right);
    list.appendChild(row);
  }
}

function deleteTrip(id) {
  lastDeletedTripsBackup = [...trips];
  trips = trips.filter((t) => t.id !== id);
  saveTrips(trips);
  renderHistory();
  showToast('Trip deleted.', {
    actionLabel: 'Undo',
    onAction: () => {
      if (lastDeletedTripsBackup) {
        trips = lastDeletedTripsBackup;
        lastDeletedTripsBackup = null;
        saveTrips(trips);
        renderHistory();
      }
    }
  });
}

function clearAllTrips() {
  if (trips.length === 0) return;
  if (!window.confirm(`Clear all ${trips.length} saved trips? You can still undo right after.`)) return;

  lastDeletedTripsBackup = [...trips];
  trips = [];
  lsDel(KEYS.TRIPS);
  renderHistory();
  showToast('Cleared all saved trips.', {
    actionLabel: 'Undo',
    onAction: () => {
      if (lastDeletedTripsBackup) {
        trips = lastDeletedTripsBackup;
        lastDeletedTripsBackup = null;
        saveTrips(trips);
        renderHistory();
      }
    }
  });
}

function exportTripsCsv() {
  if (trips.length === 0) {
    showToast('No saved trips to export.');
    return;
  }
  const csv = tripsToCsv(trips);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `fuel-trips-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast(`Exported ${trips.length} trip${trips.length > 1 ? 's' : ''} to CSV.`);
}

// ==================== SHARING & CLIPBOARD ====================

function buildShareUrl() {
  const query = encodeTripToParams(form);
  const base = `${window.location.origin}${window.location.pathname}`;
  return `${base}?${query}`;
}

function buildBreakdownText(includeLink = false) {
  const res = calculateJourney(form, exchangeRateEUR);
  const lines = [
    'Journey Cost Breakdown',
    `Distance: ${fmtDistance(res.actualDistance, res.distanceUnit)}${res.isRoundTrip ? ' (Round Trip)' : ''}`,
    `${res.powertrainMode === 'ev' ? 'Electricity' : 'Fuel'}: ${fmtMoney(res.energyCost)}`
  ];
  if (res.tollsCost > 0) {
    lines.push(`Tolls / Parking: ${fmtMoney(res.tollsCost)}${res.isRoundTrip && res.doubleTollsOnReturn ? ' (x2 return)' : ''}`);
  }
  if (res.cazCost > 0) {
    lines.push(`ULEZ / CAZ: ${fmtMoney(res.cazCost)}`);
  }
  lines.push(`Total Cost: ${fmtMoney(res.grandTotal)}`);
  if (res.passengers > 1) {
    lines.push(`Per Person (${res.passengers} passengers): ${fmtMoney(res.costPerPerson)}`);
  }
  if (includeLink && /^https?:/.test(window.location.protocol)) {
    lines.push(`Open trip: ${buildShareUrl()}`);
  }
  return lines.join('\n');
}

function copyText(text, successMsg) {
  const fallback = () => {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    showToast(successMsg);
  };

  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text).then(() => showToast(successMsg)).catch(fallback);
  } else {
    fallback();
  }
}

// ==================== LIVE DATA & FRESHNESS ====================

function updateFreshnessUi() {
  const label = $('freshnessLabel');
  const dot = $('freshnessDot');
  const detail = $('dataFreshnessDetail');

  const parts = [];
  if (freshness.priceDate) {
    parts.push(`Prices: ${fmtShortDate(freshness.priceDate)}`);
  } else {
    parts.push('Prices: Built-in');
  }
  if (freshness.fxDate) {
    parts.push(`FX: ${fmtShortDate(freshness.fxDate)}`);
  }

  if (label) label.textContent = parts.join(' • ');
  if (dot) dot.classList.toggle('stale', !freshness.fxDate && !freshness.priceDate);

  if (detail) {
    detail.innerHTML = '';
    const p1 = document.createElement('div');
    p1.textContent = `Fuel prices: ${freshness.priceSource}${freshness.priceDate ? ` (${fmtShortDate(freshness.priceDate)})` : ''}`;
    const p2 = document.createElement('div');
    p2.textContent = `Exchange rate: 1 GBP = ${exchangeRateEUR} EUR${freshness.fxDate ? ` (ECB ${freshness.fxDate})` : ' (fallback)'}`;
    detail.append(p1, p2);
  }
}

function applyFxRate(rate, date, silent = false) {
  exchangeRateEUR = Number(rate.toFixed(4));
  freshness.fxDate = date || freshness.fxDate;
  freshness.fxLive = true;

  const fxLabel = $('fxRateLabel');
  if (fxLabel) fxLabel.textContent = `1£ = ${exchangeRateEUR}€`;

  // Re-resolve non-custom preset prices if active currency depends on FX
  if (!form.customFuelPrice) {
    form.fuelPrice = Number(resolveFuelPresetPrice(form.fuelType, presetMap, form.currency, exchangeRateEUR).toFixed(1));
  }
  if (!form.customEvPrice) {
    form.evPrice = Number(resolveEvPresetPrice(form.evTariffPreset, form.currency, exchangeRateEUR).toFixed(1));
  }

  syncFormToDom();
  updateFreshnessUi();
  renderJourneyResults();
  renderComparison();
  if (!silent) {
    showToast(`Exchange rate updated: 1 GBP = ${exchangeRateEUR} EUR`);
  }
}

async function refreshLiveFx(silent = false) {
  const btn = $('fetchFxBtn');
  const iconSlot = $('fxIconSlot');
  if (btn) btn.disabled = true;
  if (iconSlot) iconSlot.innerHTML = iconSvg('spinner', 'icon spin');

  const data = await fetchFrankfurterFx();
  if (data) {
    lsSetJson(KEYS.FX, data);
    applyFxRate(data.rate, data.date, silent);
  } else if (!silent) {
    showToast(`Couldn't fetch FX rate. Using 1 GBP = ${exchangeRateEUR} EUR.`);
  }

  if (btn) btn.disabled = false;
  if (iconSlot) iconSlot.innerHTML = iconSvg('refresh', 'icon');
}

async function initDataFeeds() {
  // 1. Load bundled repo data/prices.json (updated weekly by GitHub Actions)
  const bundled = await fetchBundledPrices();
  if (bundled) {
    Object.assign(presetMap, bundled.presets);
    freshness.priceSource = bundled.ukSource;
    freshness.priceDate = bundled.ukDate || bundled.updatedAt;
    freshness.ukDate = bundled.ukDate;
    freshness.euDate = bundled.euDate;
    if (bundled.fxRate) {
      exchangeRateEUR = Number(bundled.fxRate.toFixed(4));
      freshness.fxDate = bundled.fxDate;
      const fxLabel = $('fxRateLabel');
      if (fxLabel) fxLabel.textContent = `1£ = ${exchangeRateEUR}€`;
    }
  }

  // 2. Overlay cached Gemini AI prices if newer than bundled snapshot
  const cachedPresets = lsGetJson(KEYS.PRESETS, null);
  const bundledTs = bundled?.updatedAt ? Date.parse(bundled.updatedAt) : 0;
  if (cachedPresets?.presets && (!bundledTs || (cachedPresets.fetched || 0) >= bundledTs)) {
    for (const [k, v] of Object.entries(cachedPresets.presets)) {
      if (typeof v === 'number') presetMap[k] = v;
      else if (v && typeof v === 'object') {
        const meta = FUEL_PRESET_META.find((m) => m.key === k);
        if (meta?.currency === 'EUR' && typeof v.eur === 'number') presetMap[k] = v.eur;
        else if (typeof v.gbp === 'number') presetMap[k] = v.gbp;
      }
    }
    freshness.priceSource = 'Gemini AI Search';
    freshness.priceDate = cachedPresets.fetched || freshness.priceDate;
  }

  // Update fuel price if user hasn't set a custom price
  if (!form.customFuelPrice) {
    form.fuelPrice = Number(resolveFuelPresetPrice(form.fuelType, presetMap, form.currency, exchangeRateEUR).toFixed(1));
  }

  syncFormToDom();
  updateFreshnessUi();
  renderJourneyResults();

  // 3. Load cached FX or fetch fresh ECB rate if older than 6 hours
  const cachedFx = lsGetJson(KEYS.FX, null);
  if (cachedFx?.rate) {
    applyFxRate(cachedFx.rate, cachedFx.date, true);
  }
  const fxAge = cachedFx?.fetched ? Date.now() - cachedFx.fetched : Infinity;
  if (fxAge > 6 * 3600 * 1000) {
    refreshLiveFx(true);
  }
}

async function handleFetchAiPrices() {
  const { apiKey, model } = getGeminiConfig();
  if (!apiKey) {
    showToast('Add your Gemini API key in Settings to fetch live prices.');
    openSettingsModal();
    return;
  }

  const btn = $('fetchAiPriceBtn');
  if (!btn) return;
  const orig = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = `${iconSvg('spinner', 'icon spin')} Searching...`;
  showToast('Searching live UK & EU fuel prices via Gemini...');

  try {
    const result = await fetchGeminiFuelPrices({ apiKey, model });
    Object.assign(presetMap, result.presets);
    lsSetJson(KEYS.PRESETS, { presets: presetMap, fetched: result.fetched });
    freshness.priceSource = 'Gemini AI Search';
    freshness.priceDate = result.fetched;

    form.customFuelPrice = false;
    form.fuelPrice = Number(resolveFuelPresetPrice(form.fuelType, presetMap, form.currency, exchangeRateEUR).toFixed(1));

    syncFormToDom();
    updateFreshnessUi();
    persistAndCalculate();
    showToast(`Updated ${result.updatedCount} fuel presets with live prices!`);
  } catch (err) {
    showToast(err?.message || 'Error fetching live fuel prices.');
  } finally {
    btn.disabled = false;
    btn.innerHTML = orig;
  }
}

// ==================== SETTINGS MODAL ====================

function populateGeminiModelSelect(currentModel) {
  const sel = $('geminiModelPreset');
  const customInput = $('geminiModelCustom');
  if (!sel || !customInput) return;

  sel.innerHTML = '';
  for (const preset of GEMINI_MODEL_PRESETS) {
    const opt = document.createElement('option');
    opt.value = preset.id;
    opt.textContent = preset.label;
    sel.appendChild(opt);
  }

  const known = GEMINI_MODEL_PRESETS.some((p) => p.id === currentModel && p.id !== 'custom');
  if (known) {
    sel.value = currentModel;
    customInput.classList.add('hidden');
    customInput.value = '';
  } else {
    sel.value = 'custom';
    customInput.classList.remove('hidden');
    customInput.value = currentModel || DEFAULT_GEMINI_MODEL;
  }
}

function getSelectedSettingsModel() {
  const sel = $('geminiModelPreset');
  const customInput = $('geminiModelCustom');
  if (sel?.value === 'custom') {
    return (customInput?.value || '').trim() || DEFAULT_GEMINI_MODEL;
  }
  return sel?.value || DEFAULT_GEMINI_MODEL;
}

function openSettingsModal() {
  const { apiKey, model } = getGeminiConfig();
  $('geminiKeyInput').value = apiKey;
  populateGeminiModelSelect(model);
  updateFreshnessUi();
  $('settingsModal').classList.remove('hidden');
  $('geminiKeyInput').focus();
}

function closeSettingsModal() {
  $('settingsModal').classList.add('hidden');
}

// ==================== TABS ====================

function switchTab(tabName) {
  const panels = {
    journey: 'tabJourney',
    compare: 'tabCompare',
    converter: 'tabConverter',
    history: 'tabHistory'
  };

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  for (const [name, panelId] of Object.entries(panels)) {
    $(panelId)?.classList.toggle('hidden', name !== tabName);
  }
}

// ==================== EVENT LISTENERS ====================

function bindEvents() {
  // Tabs
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Header controls
  $('currGbpBtn').addEventListener('click', () => setCurrency('GBP'));
  $('currEurBtn').addEventListener('click', () => setCurrency('EUR'));
  $('fetchFxBtn').addEventListener('click', () => refreshLiveFx(false));
  $('unitMilesBtn').addEventListener('click', () => setDistanceUnit('miles'));
  $('unitKmBtn').addEventListener('click', () => setDistanceUnit('km'));
  $('freshnessPill').addEventListener('click', openSettingsModal);
  $('openSettingsBtn').addEventListener('click', openSettingsModal);
  $('themeToggleBtn').addEventListener('click', () => {
    document.documentElement.classList.toggle('dark');
    lsSet(KEYS.THEME, document.documentElement.classList.contains('dark') ? 'dark' : 'light');
    syncThemeIcon();
  });

  // Powertrain
  $('fuelModeBtn').addEventListener('click', () => {
    form.powertrainMode = 'fuel';
    activeGarageId = null;
    syncFormToDom();
    renderGarageBar();
    persistAndCalculate();
  });
  $('evModeBtn').addEventListener('click', () => {
    form.powertrainMode = 'ev';
    activeGarageId = null;
    syncFormToDom();
    renderGarageBar();
    persistAndCalculate();
  });

  // Distance & Round Trip
  $('distance').addEventListener('input', (e) => {
    form.distance = clampNonNegative(e.target.value, 0);
    const slider = $('distanceSlider');
    slider.value = Math.min(Number(slider.max), Math.max(Number(slider.min), form.distance));
    persistAndCalculate();
  });

  $('distanceSlider').addEventListener('input', (e) => {
    form.distance = clampNonNegative(e.target.value, 0);
    $('distance').value = form.distance;
    persistAndCalculate();
  });

  $('isRoundTrip').addEventListener('change', (e) => {
    form.isRoundTrip = e.target.checked;
    $('doubleTollsWrap').classList.toggle('hidden', !form.isRoundTrip);
    persistAndCalculate();
  });

  $('doubleTollsOnReturn').addEventListener('change', (e) => {
    form.doubleTollsOnReturn = e.target.checked;
    persistAndCalculate();
  });

  // Fuel inputs
  $('fuelType').addEventListener('change', (e) => {
    form.fuelType = e.target.value;
    form.customFuelPrice = false;
    form.fuelPrice = Number(resolveFuelPresetPrice(form.fuelType, presetMap, form.currency, exchangeRateEUR).toFixed(1));
    $('fuelPrice').value = form.fuelPrice.toFixed(1);
    $('customFuelHint').classList.add('hidden');
    persistAndCalculate();
  });

  $('fuelPrice').addEventListener('input', (e) => {
    form.fuelPrice = clampNonNegative(e.target.value, 0);
    form.customFuelPrice = true;
    $('customFuelHint').classList.remove('hidden');
    persistAndCalculate();
  });

  $('efficiencyUnitSelect').addEventListener('change', (e) => {
    const nextUnit = e.target.value;
    form.efficiency = convertFuelEfficiency(form.efficiency, form.efficiencyUnit, nextUnit);
    form.efficiencyUnit = nextUnit;
    $('mpg').value = form.efficiency;
    persistAndCalculate();
  });

  $('mpg').addEventListener('input', (e) => {
    form.efficiency = clampNonNegative(e.target.value, 0);
    activeGarageId = null;
    persistAndCalculate();
  });

  $('tankLitres').addEventListener('input', (e) => {
    form.tankLitres = clampNonNegative(e.target.value, 0);
    persistAndCalculate();
  });

  $('fetchAiPriceBtn').addEventListener('click', handleFetchAiPrices);

  // EV inputs
  $('evTariffPreset').addEventListener('change', (e) => {
    form.evTariffPreset = e.target.value;
    form.customEvPrice = false;
    form.evPrice = Number(resolveEvPresetPrice(form.evTariffPreset, form.currency, exchangeRateEUR).toFixed(1));
    $('evPrice').value = form.evPrice.toFixed(1);
    persistAndCalculate();
  });

  $('evPrice').addEventListener('input', (e) => {
    form.evPrice = clampNonNegative(e.target.value, 0);
    form.customEvPrice = true;
    persistAndCalculate();
  });

  $('evEfficiencyUnitSelect').addEventListener('change', (e) => {
    const nextUnit = e.target.value;
    form.evEfficiency = convertEvEfficiency(form.evEfficiency, form.evEfficiencyUnit, nextUnit);
    form.evEfficiencyUnit = nextUnit;
    $('evEfficiency').value = form.evEfficiency;
    persistAndCalculate();
  });

  $('evEfficiency').addEventListener('input', (e) => {
    form.evEfficiency = clampNonNegative(e.target.value, 0);
    activeGarageId = null;
    persistAndCalculate();
  });

  $('batteryKwh').addEventListener('input', (e) => {
    form.batteryKwh = clampNonNegative(e.target.value, 0);
    persistAndCalculate();
  });

  $('evChargingLossPct').addEventListener('input', (e) => {
    form.evChargingLossPct = clampRange(e.target.value, 0, 30, 0);
    persistAndCalculate();
  });

  $('evMixEnabled').addEventListener('change', (e) => {
    form.evMixEnabled = e.target.checked;
    $('evMixFields').classList.toggle('hidden', !form.evMixEnabled);
    persistAndCalculate();
  });

  $('evHomeRange').addEventListener('input', (e) => {
    form.evHomeRange = clampNonNegative(e.target.value, 0);
    persistAndCalculate();
  });

  $('evRapidPrice').addEventListener('input', (e) => {
    form.evRapidPrice = clampNonNegative(e.target.value, 0);
    persistAndCalculate();
  });

  // Passengers, Tolls, CAZ, HMRC
  $('passengers').addEventListener('input', (e) => {
    form.passengers = Math.max(1, Math.floor(clampNonNegative(e.target.value, 1)) || 1);
    persistAndCalculate();
  });

  $('tollsCost').addEventListener('input', (e) => {
    form.tollsCost = clampNonNegative(e.target.value, 0);
    persistAndCalculate();
  });

  $('cazCost').addEventListener('input', (e) => {
    form.cazCost = clampNonNegative(e.target.value, 0);
    persistAndCalculate();
  });

  $('showHmrcToggle').addEventListener('change', (e) => {
    form.showHmrc = e.target.checked;
    persistAndCalculate();
  });

  // Save Trip drawer
  $('openSaveTripBtn').addEventListener('click', openSaveTripDrawer);
  $('confirmSaveTripBtn').addEventListener('click', saveCurrentTrip);
  $('cancelSaveTripBtn').addEventListener('click', closeSaveTripDrawer);
  $('tripNameInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') saveCurrentTrip();
    if (e.key === 'Escape') closeSaveTripDrawer();
  });

  // Quick share actions
  $('copySummaryBtn').addEventListener('click', () => {
    copyText(buildBreakdownText(false), 'Copied trip breakdown to clipboard!');
  });
  $('copyLinkBtn').addEventListener('click', () => {
    copyText(buildShareUrl(), 'Copied shareable trip link!');
  });
  $('whatsappShareBtn').addEventListener('click', () => {
    const text = buildBreakdownText(true);
    window.open(`https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
  });

  // Vehicle Comparison bindings
  $('cmpAnnualDistance').addEventListener('input', (e) => {
    compare.annualDistance = clampNonNegative(e.target.value, 0);
    saveCompareState(compare);
    renderComparison();
  });
  $('cmpPriceDiff').addEventListener('input', (e) => {
    compare.priceDiff = clampNonNegative(e.target.value, 0);
    saveCompareState(compare);
    renderComparison();
  });

  $('cmpLoadCurrentBtn').addEventListener('click', () => {
    const isEv = form.powertrainMode === 'ev';
    const presetMeta = FUEL_PRESET_META.find((m) => m.key === form.fuelType);
    compare.vehicleA = {
      name: isEv ? 'Current EV' : (presetMeta?.label || 'Current Vehicle'),
      powertrain: form.powertrainMode,
      efficiency: isEv ? form.evEfficiency : form.efficiency,
      efficiencyUnit: isEv ? form.evEfficiencyUnit : form.efficiencyUnit,
      price: isEv ? form.evPrice : form.fuelPrice
    };
    saveCompareState(compare);
    syncCompareToDom();
    renderComparison();
    showToast('Loaded current trip vehicle into Vehicle A.');
  });

  for (const side of ['A', 'B']) {
    const getVehicle = () => (side === 'A' ? compare.vehicleA : compare.vehicleB);

    $(`cmpName${side}`).addEventListener('input', (e) => {
      getVehicle().name = e.target.value;
      saveCompareState(compare);
      renderComparison();
    });

    for (const mode of ['fuel', 'ev']) {
      const btnId = mode === 'fuel' ? `cmpModeFuel${side}` : `cmpModeEv${side}`;
      $(btnId).addEventListener('click', () => {
        const v = getVehicle();
        if (v.powertrain === mode) return;
        v.powertrain = mode;
        if (mode === 'ev') {
          v.efficiencyUnit = form.distanceUnit === 'km' ? 'kmkwh' : 'mikwh';
          v.efficiency = form.distanceUnit === 'km' ? 5.8 : 3.6;
          v.price = Number(resolveEvPresetPrice('octopusOffPeak', form.currency, exchangeRateEUR).toFixed(1));
        } else {
          v.efficiencyUnit = form.distanceUnit === 'km' ? 'kml' : 'mpg';
          v.efficiency = form.distanceUnit === 'km' ? 15.0 : 42;
          v.price = Number(resolveFuelPresetPrice('unleaded', presetMap, form.currency, exchangeRateEUR).toFixed(1));
        }
        saveCompareState(compare);
        syncCompareToDom();
        renderComparison();
      });
    }

    $(`cmpUnit${side}`).addEventListener('change', (e) => {
      const v = getVehicle();
      const nextUnit = e.target.value;
      v.efficiency = v.powertrain === 'ev'
        ? convertEvEfficiency(v.efficiency, v.efficiencyUnit, nextUnit)
        : convertFuelEfficiency(v.efficiency, v.efficiencyUnit, nextUnit);
      v.efficiencyUnit = nextUnit;
      $(`cmpEff${side}`).value = v.efficiency;
      saveCompareState(compare);
      renderComparison();
    });

    $(`cmpEff${side}`).addEventListener('input', (e) => {
      getVehicle().efficiency = clampNonNegative(e.target.value, 0);
      saveCompareState(compare);
      renderComparison();
    });

    $(`cmpPrice${side}`).addEventListener('input', (e) => {
      getVehicle().price = clampNonNegative(e.target.value, 0);
      saveCompareState(compare);
      renderComparison();
    });
  }

  // Saved Trips buttons
  $('exportCsvBtn').addEventListener('click', exportTripsCsv);
  $('clearHistoryBtn').addEventListener('click', clearAllTrips);

  // Settings Modal
  $('closeSettingsBtn').addEventListener('click', closeSettingsModal);
  $('settingsModal').addEventListener('click', (e) => {
    if (e.target === $('settingsModal')) closeSettingsModal();
  });
  $('geminiModelPreset').addEventListener('change', (e) => {
    const isCustom = e.target.value === 'custom';
    $('geminiModelCustom').classList.toggle('hidden', !isCustom);
    if (isCustom) $('geminiModelCustom').focus();
  });
  $('saveSettingsBtn').addEventListener('click', () => {
    saveGeminiConfig($('geminiKeyInput').value, getSelectedSettingsModel());
    closeSettingsModal();
    showToast('Settings saved.');
  });
  $('testGeminiBtn').addEventListener('click', async () => {
    const key = ($('geminiKeyInput').value || '').trim();
    const model = getSelectedSettingsModel();
    if (!key) {
      showToast('Enter a Gemini API key first.');
      return;
    }
    const btn = $('testGeminiBtn');
    btn.disabled = true;
    btn.textContent = 'Testing...';
    try {
      const name = await testGeminiApiKey({ apiKey: key, model });
      showToast(`Key valid! Connected to ${name}.`);
    } catch (err) {
      showToast(`Key test failed: ${err?.message || 'Unknown error'}`);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Test Key';
    }
  });
  $('clearGeminiBtn').addEventListener('click', () => {
    lsDel(KEYS.GEMINI_KEY);
    $('geminiKeyInput').value = '';
    showToast('Gemini API key removed from this device.');
  });
  $('resetPricesBtn').addEventListener('click', async () => {
    lsDel(KEYS.PRESETS);
    for (const m of FUEL_PRESET_META) presetMap[m.key] = m.defaultPrice;
    freshness.priceSource = 'Built-in defaults';
    freshness.priceDate = null;
    await initDataFeeds();
    showToast('Fuel presets reset to bundled snapshot.');
  });

  // Garage Modal
  $('closeGarageModalBtn').addEventListener('click', closeGarageModal);
  $('cancelGarageModalBtn').addEventListener('click', closeGarageModal);
  $('garageModal').addEventListener('click', (e) => {
    if (e.target === $('garageModal')) closeGarageModal();
  });
  $('confirmSaveGarageBtn').addEventListener('click', confirmSaveGarageVehicle);
  $('garageNameInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') confirmSaveGarageVehicle();
  });

  // Global Escape key closes modals
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('settingsModal').classList.contains('hidden')) closeSettingsModal();
    if (!$('garageModal').classList.contains('hidden')) closeGarageModal();
  });

  // Toast Undo action
  $('toastActionBtn').addEventListener('click', () => {
    if (toastActionHandler) {
      const fn = toastActionHandler;
      toastActionHandler = null;
      $('toast').classList.add('hidden');
      fn();
    }
  });

  // SW update banner button
  $('applyUpdateBtn').addEventListener('click', () => {
    if (waitingServiceWorker) {
      waitingServiceWorker.postMessage({ type: 'SKIP_WAITING' });
    } else {
      window.location.reload();
    }
  });
}

// ==================== SERVICE WORKER ====================

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('sw.js').then((reg) => {
    const showUpdate = (sw) => {
      waitingServiceWorker = sw;
      $('updateBanner')?.classList.remove('hidden');
    };

    if (reg.waiting) showUpdate(reg.waiting);

    reg.addEventListener('updatefound', () => {
      const next = reg.installing;
      if (!next) return;
      next.addEventListener('statechange', () => {
        if (next.state === 'installed' && navigator.serviceWorker.controller) {
          showUpdate(next);
        }
      });
    });

    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (refreshing) return;
      refreshing = true;
      window.location.reload();
    });
  }).catch(() => {});
}

// ==================== BOOT ====================

function boot() {
  hydrateIcons();

  // Apply shareable URL params if present (without clobbering saved garage)
  const sharedPatch = decodeTripFromParams(window.location.search);
  if (sharedPatch) {
    form = { ...form, ...sharedPatch };
  }

  syncFormToDom();
  renderGarageBar();
  renderHistory();
  bindUnitConverters();
  bindEvents();
  renderJourneyResults();
  renderComparison();
  updateFreshnessUi();
  initDataFeeds();
  registerServiceWorker();

  if (sharedPatch) {
    showToast('Loaded shared trip from link!');
  }
}

boot();
