import { db } from './db.js';
import { readSetting, writeSetting } from './settings.js';
import { badRequest, checkDay, notFound, round, toNumber, today } from './util.js';

const DEFAULT_WATER = { goalMl: 2000, glassMl: 250, bottleMl: 500, customMl: [330, 750] };
const DEFAULT_PROFILE = { sex: 'm', age: null, heightCm: null, weightKg: null, activity: 'light', goal: 'maintain' };
const DEFAULT_TARGET = { mode: 'auto', manual: { kcal: 2000, protein: 120, carbs: 220, fat: 65 } };

const ACTIVITY_FACTOR = { sedentary: 1.2, light: 1.375, medium: 1.55, high: 1.725 };
const GOAL_FACTOR = { lose: 0.85, maintain: 1, gain: 1.1 };

// --- Acqua ----------------------------------------------------------------

export function waterState(ownerId, day) {
  const owner = Number(ownerId);
  const settings = readSetting(owner, 'water', DEFAULT_WATER);
  const logs = db.prepare('SELECT * FROM water_logs WHERE owner_id = ? AND day = ? ORDER BY id').all(owner, day);
  const total = logs.reduce((sum, log) => sum + log.ml, 0);

  return {
    day,
    total_ml: round(total),
    goal_ml: settings.goalMl,
    glass_ml: settings.glassMl,
    bottle_ml: settings.bottleMl,
    custom_ml: Array.isArray(settings.customMl) ? settings.customMl : DEFAULT_WATER.customMl,
    logs,
  };
}

export function addWater(ownerId, body) {
  const owner = Number(ownerId);
  const day = checkDay(body.day ?? today());
  const ml = toNumber(body.ml);
  if (ml === null || ml <= 0) throw badRequest('Inserisci i millilitri');
  if (ml > 5000) throw badRequest('Quantità troppo grande');

  db.prepare('INSERT INTO water_logs (owner_id, day, ml) VALUES (?, ?, ?)').run(owner, day, ml);
  return waterState(owner, day);
}

export function removeWater(ownerId, id) {
  const owner = Number(ownerId);
  const log = db.prepare('SELECT * FROM water_logs WHERE id = ? AND owner_id = ?').get(Number(id), owner);
  if (!log) throw notFound('Bevuta non trovata');
  db.prepare('DELETE FROM water_logs WHERE id = ? AND owner_id = ?').run(log.id, owner);
  return waterState(owner, log.day);
}

export function saveWaterSettings(ownerId, body) {
  const owner = Number(ownerId);
  const current = readSetting(owner, 'water', DEFAULT_WATER);
  // Quantità custom: fino a quattro pulsanti in più.
  let customMl = current.customMl;
  if (Array.isArray(body.customMl)) {
    customMl = body.customMl
      .map((value) => toNumber(value))
      .filter((value) => value !== null && value > 0 && value <= 5000)
      .slice(0, 4);
  }

  const next = {
    goalMl: toNumber(body.goalMl) ?? current.goalMl,
    glassMl: toNumber(body.glassMl) ?? current.glassMl,
    bottleMl: toNumber(body.bottleMl) ?? current.bottleMl,
    customMl,
  };

  if (!(next.goalMl > 0) || !(next.glassMl > 0) || !(next.bottleMl > 0)) {
    throw badRequest('I valori devono essere maggiori di zero');
  }

  writeSetting(owner, 'water', next);
  return waterState(owner, today());
}

// --- Peso -----------------------------------------------------------------

function average(rows) {
  if (rows.length === 0) return null;
  return round(rows.reduce((sum, row) => sum + row.kg, 0) / rows.length, 1);
}

export function weightState(ownerId) {
  const logs = db
    .prepare('SELECT id, day, kg FROM weight_logs WHERE owner_id = ? ORDER BY day')
    .all(Number(ownerId));
  const latest = logs.length > 0 ? logs[logs.length - 1] : null;
  const weekly = average(logs.slice(-7));
  const previous = average(logs.slice(-14, -7));

  return {
    logs,
    latest,
    weekly_avg: weekly,
    previous_avg: previous,
    change: weekly !== null && previous !== null ? round(weekly - previous, 1) : null,
  };
}

export function saveWeight(ownerId, body) {
  const owner = Number(ownerId);
  const day = checkDay(body.day ?? today());
  const kg = toNumber(body.kg);
  if (kg === null || kg < 20 || kg > 400) throw badRequest('Inserisci un peso valido');

  db.prepare(`
    INSERT INTO weight_logs (owner_id, day, kg) VALUES (?, ?, ?)
    ON CONFLICT(owner_id, day) DO UPDATE SET kg = excluded.kg
  `).run(owner, day, kg);

  return weightState(owner);
}

// --- Target ---------------------------------------------------------------

function computeTarget(profile, weightKg) {
  if (!weightKg || !profile.age || !profile.heightCm) return null;

  const base = 10 * weightKg + 6.25 * profile.heightCm - 5 * profile.age + (profile.sex === 'f' ? -161 : 5);
  const factor = ACTIVITY_FACTOR[profile.activity] ?? ACTIVITY_FACTOR.light;
  const adjust = GOAL_FACTOR[profile.goal] ?? 1;
  const kcal = Math.round(base * factor * adjust);

  const protein = Math.round(weightKg * 1.6);
  const fat = Math.round((kcal * 0.25) / 9);
  const carbs = Math.max(0, Math.round((kcal - protein * 4 - fat * 9) / 4));

  return { kcal, protein, carbs, fat };
}

export function targetState(ownerId) {
  const owner = Number(ownerId);
  const profile = readSetting(owner, 'profile', DEFAULT_PROFILE);
  const target = readSetting(owner, 'target', DEFAULT_TARGET);
  const latestWeight = db
    .prepare('SELECT kg FROM weight_logs WHERE owner_id = ? ORDER BY day DESC LIMIT 1')
    .get(owner);
  const weightKg = latestWeight?.kg ?? profile.weightKg ?? null;
  const auto = computeTarget(profile, weightKg);

  return {
    mode: target.mode,
    manual: target.manual,
    profile,
    weight_kg: weightKg,
    auto,
    active: target.mode === 'manual' ? target.manual : auto,
  };
}

export function saveTarget(ownerId, body) {
  const owner = Number(ownerId);
  const profile = readSetting(owner, 'profile', DEFAULT_PROFILE);
  const target = readSetting(owner, 'target', DEFAULT_TARGET);

  const nextProfile = {
    sex: body.sex === 'f' ? 'f' : body.sex === 'm' ? 'm' : profile.sex,
    age: body.age === undefined ? profile.age : toNumber(body.age),
    heightCm: body.heightCm === undefined ? profile.heightCm : toNumber(body.heightCm),
    weightKg: body.weightKg === undefined ? profile.weightKg : toNumber(body.weightKg),
    activity: Object.hasOwn(ACTIVITY_FACTOR, body.activity) ? body.activity : profile.activity,
    goal: Object.hasOwn(GOAL_FACTOR, body.goal) ? body.goal : profile.goal,
  };

  const manual = body.manual ?? {};
  const nextManual = {
    kcal: toNumber(manual.kcal) ?? target.manual.kcal,
    protein: toNumber(manual.protein) ?? target.manual.protein,
    carbs: toNumber(manual.carbs) ?? target.manual.carbs,
    fat: toNumber(manual.fat) ?? target.manual.fat,
  };

  if (nextProfile.age !== null && (nextProfile.age < 10 || nextProfile.age > 110)) {
    throw badRequest('Età non valida');
  }
  if (nextProfile.heightCm !== null && (nextProfile.heightCm < 100 || nextProfile.heightCm > 250)) {
    throw badRequest('Altezza non valida');
  }
  if (!(nextManual.kcal > 0)) throw badRequest('Le calorie devono essere maggiori di zero');

  writeSetting(owner, 'profile', nextProfile);
  writeSetting(owner, 'target', { mode: body.mode === 'manual' ? 'manual' : 'auto', manual: nextManual });

  return targetState(owner);
}

export function healthState(ownerId, day) {
  const owner = Number(ownerId);
  return { day, water: waterState(owner, day), weight: weightState(owner), target: targetState(owner) };
}
