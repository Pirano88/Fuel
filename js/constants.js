// Core physical conversion constants and application defaults.

export const GALLON_UK_TO_LITRE = 4.54609;
export const GALLON_US_TO_LITRE = 3.785411784;
export const MILES_TO_KM = 1.609344;
export const UK_MPG_TO_KML = MILES_TO_KM / GALLON_UK_TO_LITRE; // ~0.354006
export const L100_PER_UK_MPG = (100 * GALLON_UK_TO_LITRE) / MILES_TO_KM; // ~282.480936
// Energy content of 1 Imperial gallon of petrol (~40.5 kWh thermal equivalent for UK MPGe)
export const KWH_PER_UK_GALLON_EQUIV = 40.5;

// UK HMRC approved mileage allowance payments (AMAP) for cars
export const HMRC_RATE_FIRST_10K = 0.45; // £0.45 / mile
export const HMRC_RATE_OVER_10K = 0.25;  // £0.25 / mile

export const DEFAULT_FX_EUR = 1.18;
export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';

export const GEMINI_MODEL_PRESETS = [
  { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash (Recommended)' },
  { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
  { id: 'gemini-3-flash-preview', label: 'Gemini 3 Flash Preview' },
  { id: 'custom', label: 'Custom model ID...' }
];

// Canonical UK presets in GBP pence per litre; EU presets in EUR cents per litre.
// Storing each region in its native currency avoids drift when the live FX rate updates.
export const FUEL_PRESET_META = [
  // UK
  { key: 'unleaded', group: 'uk', label: 'Unleaded Petrol (E10)', currency: 'GBP', defaultPrice: 153.6 },
  { key: 'diesel', group: 'uk', label: 'Standard Diesel (B7)', currency: 'GBP', defaultPrice: 187.4 },
  { key: 'superUnleaded', group: 'uk', label: 'Super Unleaded (E5)', currency: 'GBP', defaultPrice: 166.9 },
  { key: 'tescoMomentum', group: 'uk', label: 'Tesco Momentum 99', currency: 'GBP', defaultPrice: 161.9 },
  { key: 'sainsburysSuper', group: 'uk', label: "Sainsbury's Super", currency: 'GBP', defaultPrice: 163.9 },
  { key: 'asdaUnleaded', group: 'uk', label: 'Asda Unleaded', currency: 'GBP', defaultPrice: 151.9 },
  { key: 'morrisonsUnleaded', group: 'uk', label: 'Morrisons Unleaded', currency: 'GBP', defaultPrice: 152.4 },
  { key: 'shellVpower', group: 'uk', label: 'Shell V-Power', currency: 'GBP', defaultPrice: 173.9 },
  { key: 'bpUltimate', group: 'uk', label: 'BP Ultimate', currency: 'GBP', defaultPrice: 174.9 },
  // Europe (EUR cents per litre)
  { key: 'franceUnleaded', group: 'eu', label: 'France Petrol (E10)', flag: '🇫🇷', currency: 'EUR', defaultPrice: 184.0 },
  { key: 'franceDiesel', group: 'eu', label: 'France Diesel', flag: '🇫🇷', currency: 'EUR', defaultPrice: 195.0 },
  { key: 'spainUnleaded', group: 'eu', label: 'Spain Petrol (E10)', flag: '🇪🇸', currency: 'EUR', defaultPrice: 166.0 },
  { key: 'spainDiesel', group: 'eu', label: 'Spain Diesel', flag: '🇪🇸', currency: 'EUR', defaultPrice: 179.0 },
  { key: 'belgiumUnleaded', group: 'eu', label: 'Belgium Petrol (E10)', flag: '🇧🇪', currency: 'EUR', defaultPrice: 173.0 },
  { key: 'belgiumDiesel', group: 'eu', label: 'Belgium Diesel', flag: '🇧🇪', currency: 'EUR', defaultPrice: 194.0 },
  { key: 'netherlandsUnleaded', group: 'eu', label: 'Netherlands Petrol (E10)', flag: '🇳🇱', currency: 'EUR', defaultPrice: 199.0 },
  { key: 'netherlandsDiesel', group: 'eu', label: 'Netherlands Diesel', flag: '🇳🇱', currency: 'EUR', defaultPrice: 198.0 },
  { key: 'germanyUnleaded', group: 'eu', label: 'Germany Petrol (E10)', flag: '🇩🇪', currency: 'EUR', defaultPrice: 179.0 },
  { key: 'germanyDiesel', group: 'eu', label: 'Germany Diesel', flag: '🇩🇪', currency: 'EUR', defaultPrice: 191.0 }
];

// Typical spread (pence/L) over DESNZ ULSP average for UK retailers/grades when refreshing from DESNZ CSV
export const UK_SPREAD_OVER_ULSP = {
  unleaded: 0,
  superUnleaded: 13.3,
  tescoMomentum: 8.3,
  sainsburysSuper: 10.3,
  asdaUnleaded: -1.7,
  morrisonsUnleaded: -1.2,
  shellVpower: 20.3,
  bpUltimate: 21.3
};

// EV tariff presets in GBP pence per kWh
export const EV_TARIFF_PRESETS = [
  { key: 'octopusOffPeak', label: 'Octopus Intelligent Off-Peak', gbpPence: 7.0 },
  { key: 'homeStandard', label: 'Home Standard Rate', gbpPence: 24.5 },
  { key: 'publicFast', label: 'Public Fast AC', gbpPence: 45.0 },
  { key: 'rapidDC', label: 'Rapid / Ultra-Rapid DC', gbpPence: 79.0 }
];

// Quick-add UK tolls & road-charging presets (values in GBP)
export const UK_FEE_CHIPS = [
  { id: 'dartford', label: 'Dartford', field: 'tolls', gbp: 2.5 },
  { id: 'm6toll', label: 'M6 Toll', field: 'tolls', gbp: 9.9 },
  { id: 'ulez', label: 'ULEZ', field: 'caz', gbp: 12.5 },
  { id: 'cc', label: 'London CC', field: 'caz', gbp: 15.0 }
];

export const DEFAULT_FORM_STATE = {
  powertrainMode: 'fuel',
  currency: 'GBP',
  distanceUnit: 'miles',
  distance: 120,
  isRoundTrip: false,
  doubleTollsOnReturn: false,
  fuelType: 'tescoMomentum',
  fuelPrice: 161.9,
  customFuelPrice: false,
  efficiencyUnit: 'mpg',
  efficiency: 45,
  tankLitres: 50,
  evTariffPreset: 'homeStandard',
  evPrice: 24.5,
  customEvPrice: false,
  evEfficiencyUnit: 'mikwh',
  evEfficiency: 3.5,
  evChargingLossPct: 10,
  evMixEnabled: false,
  evHomeRange: 180,
  evRapidPrice: 79.0,
  batteryKwh: 64,
  passengers: 1,
  tollsCost: 0,
  cazCost: 0,
  showHmrc: false
};

export const DEFAULT_COMPARE_STATE = {
  annualDistance: 10000,
  priceDiff: 0,
  vehicleA: {
    name: 'Current Petrol',
    powertrain: 'fuel',
    efficiency: 38,
    efficiencyUnit: 'mpg',
    price: 161.9
  },
  vehicleB: {
    name: 'Electric EV (Home)',
    powertrain: 'ev',
    efficiency: 3.6,
    efficiencyUnit: 'mikwh',
    price: 7.0
  }
};
