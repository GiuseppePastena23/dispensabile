export type LabelValues = {
  kcal?: number;
  protein?: number;
  carbs?: number;
  sugars?: number;
  fat?: number;
  saturatedFat?: number;
  fiber?: number;
  salt?: number;
};

// Cerca il primo numero in una riga del testo letto dalla foto.
function firstNumber(line: string): number | null {
  const match = line.match(/(\d+(?:\.\d+)?)/);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

function kcalNumber(line: string): number | null {
  const match = line.match(/(\d+(?:\.\d+)?)\s*kcal/);
  if (match) return Number(match[1]);

  // A volte manca "kcal" dopo il numero: uso l'ultimo numero della riga.
  const numbers = line.match(/\d+(?:\.\d+)?/g);
  if (!numbers || numbers.length === 0) return null;
  const value = Number(numbers[numbers.length - 1]);
  return Number.isFinite(value) ? value : null;
}

export function parseLabel(text: string): LabelValues {
  const values: LabelValues = {};
  const lines = text
    .toLowerCase()
    .replace(/,/g, '.')
    .split(/\n+/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const take = (key: keyof LabelValues, test: (line: string) => boolean, read = firstNumber) => {
    if (values[key] !== undefined) return;
    for (const line of lines) {
      if (!test(line)) continue;
      const value = read(line);
      if (value !== null) {
        values[key] = value;
        return;
      }
    }
  };

  take('kcal', (line) => line.includes('kcal') || line.includes('energia') || line.includes('energy'), kcalNumber);
  take('saturatedFat', (line) => line.includes('satur'));
  take('sugars', (line) => line.includes('zuccher') || line.includes('sugars'));
  take('protein', (line) => line.includes('proteine') || line.includes('protein'));
  take('carbs', (line) => line.includes('carboidrat') || line.includes('carbohydrat'));
  take('fiber', (line) => line.includes('fibre') || line.includes('fiber'));
  take('salt', (line) => line.includes('sale') || line.includes('salt'));
  take('fat', (line) => line.includes('grassi') || line.includes('fat'));

  // Scarto numeri assurdi, per esempio un codice a barre letto per sbaglio.
  for (const key of Object.keys(values) as (keyof LabelValues)[]) {
    const value = values[key];
    if (value === undefined) continue;
    const limit = key === 'kcal' ? 1000 : 100;
    if (value < 0 || value > limit) delete values[key];
  }

  return values;
}
