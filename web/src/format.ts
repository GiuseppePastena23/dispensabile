import type { Food } from './types';

export const MICRO_LABELS: Record<string, string> = {
  calcium: 'Calcio',
  iron: 'Ferro',
  magnesium: 'Magnesio',
  potassium: 'Potassio',
  zinc: 'Zinco',
  'vitamin-c': 'Vitamina C',
};

// I micro-nutrienti sono salvati in grammi: li mostro in milligrammi.
export function formatMicro(value: number): string {
  const mg = value * 1000;
  return `${mg >= 10 ? Math.round(mg) : Math.round(mg * 10) / 10} mg`;
}

export function microLine(micros: Record<string, number> | null | undefined): string {
  if (!micros) return '';
  return Object.entries(micros)
    .map(([key, value]) => `${MICRO_LABELS[key] ?? key} ${formatMicro(value)}`)
    .join(' · ');
}

export type AmountMode = 'g' | 'piece';

// La dispensa lavora sempre in grammi, ma l'utente può scrivere i pezzi.
export function toGrams(value: string, mode: AmountMode, gramsPerPiece: number | null): number {
  const amount = Number(value.replace(',', '.'));
  if (!Number.isFinite(amount) || amount <= 0) return NaN;
  // Senza il peso del pezzo non posso convertire: meglio un errore che 4 grammi.
  if (mode === 'piece') return gramsPerPiece ? amount * gramsPerPiece : NaN;
  return amount;
}

export function gramsToText(grams: number, mode: AmountMode, gramsPerPiece: number | null): string {
  const value = mode === 'piece' && gramsPerPiece ? grams / gramsPerPiece : grams;
  return String(Math.round(value * 10) / 10).replace('.', ',');
}

// Mostra la quantità anche in pezzi, quando l'alimento ha il peso del pezzo.
export function formatPieces(grams: number, gramsPerPiece: number | null | undefined): string | null {
  if (!gramsPerPiece || gramsPerPiece <= 0 || grams <= 0) return null;
  const pieces = Math.round((grams / gramsPerPiece) * 10) / 10;
  if (pieces < 0.05) return null;
  return `${String(pieces).replace('.', ',')} ${pieces === 1 ? 'pezzo' : 'pezzi'}`;
}

export const MEAL_LABELS: Record<string, string> = {
  colazione: 'Colazione',
  pranzo: 'Pranzo',
  cena: 'Cena',
  spuntino: 'Spuntino',
};

export function formatAmount(value: number | null | undefined, unit = 'g'): string {
  if (value === null || value === undefined) return '—';
  const rounded = value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded} ${unit}`;
}

export function formatMacro(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return `${Math.round(value * 10) / 10}`;
}

export function formatKcal(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return String(Math.round(value));
}

export function formatDate(dateText: string | null): string {
  if (!dateText) return '—';
  const date = new Date(`${dateText}T00:00:00`);
  return date.toLocaleDateString('it-IT', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function todayString(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function shiftDay(day: string, delta: number): string {
  const date = new Date(`${day}T00:00:00`);
  date.setDate(date.getDate() + delta);
  return todayString(date);
}

export function dayTitle(day: string): string {
  const today = todayString();
  if (day === today) return 'Oggi';
  if (day === shiftDay(today, -1)) return 'Ieri';
  if (day === shiftDay(today, 1)) return 'Domani';
  return new Date(`${day}T00:00:00`).toLocaleDateString('it-IT', { weekday: 'long', day: '2-digit', month: 'long' });
}

export type FoodStatus = { kind: 'out' | 'expired' | 'soon' | 'low' | 'ok'; label: string | null };

export function foodStatus(food: Food): FoodStatus {
  if (food.stock_g <= 0) {
    if (food.min_stock > 0) return { kind: 'out', label: 'da comprare' };
    return { kind: 'ok', label: null };
  }

  const days = food.days_to_expiry;
  if (days !== null) {
    if (days < 0) return { kind: 'expired', label: 'scaduto' };
    if (days === 0) return { kind: 'soon', label: 'scade oggi' };
    if (days <= 3) return { kind: 'soon', label: `scade tra ${days} g` };
  }

  if (food.min_stock > 0 && food.stock_g <= food.min_stock) {
    return { kind: 'low', label: 'scorte basse' };
  }

  return { kind: 'ok', label: null };
}
