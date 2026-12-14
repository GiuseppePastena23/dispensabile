import { db } from './db.js';
import { listDay } from './diary.js';
import { round, toDay } from './util.js';

function dayBefore(day, days) {
  const date = new Date(`${day}T12:00:00`);
  date.setDate(date.getDate() - days);
  return toDay(date);
}

// Medie degli ultimi 7 giorni, contando solo i giorni con almeno un pasto.
export function weekStats(ownerId, end = toDay()) {
  const owner = Number(ownerId);
  const from = dayBefore(end, 6);
  const days = [];

  for (let index = 6; index >= 0; index -= 1) {
    const day = dayBefore(end, index);
    const data = listDay(owner, day);
    if (data.entries.length === 0) continue;
    days.push({
      day,
      kcal: data.totals.kcal,
      protein: data.totals.protein,
      carbs: data.totals.carbs,
      fat: data.totals.fat,
    });
  }

  const average = (key) =>
    days.length > 0 ? round(days.reduce((sum, item) => sum + item[key], 0) / days.length, 0) : 0;

  const weights = db
    .prepare('SELECT day, kg FROM weight_logs WHERE owner_id = ? ORDER BY day DESC LIMIT 14')
    .all(owner);

  return {
    from,
    to: end,
    days: days.length,
    average: {
      kcal: average('kcal'),
      protein: average('protein'),
      carbs: average('carbs'),
      fat: average('fat'),
    },
    weight: {
      latest: weights[0] ?? null,
      oldest: weights.length > 1 ? weights[weights.length - 1] : null,
    },
  };
}
