import { useState, type ChangeEvent, type FormEvent } from 'react';
import { api } from './api';
import type { FoodWithLots } from './types';

type Props = {
  food: FoodWithLots;
  onClose: () => void;
  onSaved: (food: FoodWithLots) => void;
};

const text = (value: number | null | undefined) => (value != null ? String(value) : '');

export default function EditFood({ food, onClose, onSaved }: Props) {
  const [form, setForm] = useState({
    name: food.name,
    brand: food.brand ?? '',
    unit: food.unit,
    gramsPerPiece: text(food.grams_per_piece),
    kcal: text(food.kcal),
    protein: text(food.protein),
    carbs: text(food.carbs),
    sugars: text(food.sugars),
    fat: text(food.fat),
    saturatedFat: text(food.saturated_fat),
    fiber: text(food.fiber),
    salt: text(food.salt),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = (key: keyof typeof form) => (event: ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((current) => ({ ...current, [key]: event.target.value }));

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!form.name.trim()) {
      setError('Il nome è obbligatorio.');
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const updated = await api.updateFood(food.id, {
        name: form.name,
        brand: form.brand,
        unit: form.unit,
        gramsPerPiece: form.gramsPerPiece,
        kcal: form.kcal,
        protein: form.protein,
        carbs: form.carbs,
        sugars: form.sugars,
        fat: form.fat,
        saturatedFat: form.saturatedFat,
        fiber: form.fiber,
        salt: form.salt,
      });
      onSaved(updated);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-label={`Modifica ${food.name}`}>
      <div className="sheet-inner">
        <div className="sheet-head">
          <button type="button" className="btn ghost" onClick={onClose} aria-label="Chiudi">
            ← Indietro
          </button>
        </div>

        <h1>Modifica alimento</h1>

        {error && <p className="notice error">{error}</p>}

        <form className="form" onSubmit={save}>
          <label>
            Nome
            <input type="text" value={form.name} onChange={set('name')} required />
          </label>

          <div className="grid2">
            <label>
              Marca
              <input type="text" value={form.brand} onChange={set('brand')} placeholder="Facoltativa" />
            </label>
            <label>
              Unità
              <select value={form.unit} onChange={set('unit')}>
                <option value="g">grammi (g)</option>
                <option value="ml">millilitri (ml)</option>
              </select>
            </label>
          </div>

          <label>
            Peso di un pezzo (g)
            <input
              type="text"
              inputMode="decimal"
              value={form.gramsPerPiece}
              onChange={set('gramsPerPiece')}
              placeholder="Vuoto se conti solo i grammi"
            />
          </label>

          <h2>Valori per 100 {form.unit}</h2>
          <div className="grid2">
            <label>
              Calorie (kcal)
              <input type="text" inputMode="decimal" value={form.kcal} onChange={set('kcal')} />
            </label>
            <label>
              Proteine (g)
              <input type="text" inputMode="decimal" value={form.protein} onChange={set('protein')} />
            </label>
            <label>
              Carboidrati (g)
              <input type="text" inputMode="decimal" value={form.carbs} onChange={set('carbs')} />
            </label>
            <label>
              di cui zuccheri (g)
              <input type="text" inputMode="decimal" value={form.sugars} onChange={set('sugars')} />
            </label>
            <label>
              Grassi (g)
              <input type="text" inputMode="decimal" value={form.fat} onChange={set('fat')} />
            </label>
            <label>
              di cui saturi (g)
              <input type="text" inputMode="decimal" value={form.saturatedFat} onChange={set('saturatedFat')} />
            </label>
            <label>
              Fibre (g)
              <input type="text" inputMode="decimal" value={form.fiber} onChange={set('fiber')} />
            </label>
            <label>
              Sale (g)
              <input type="text" inputMode="decimal" value={form.salt} onChange={set('salt')} />
            </label>
          </div>

          <button type="submit" className="btn primary wide" disabled={busy}>
            {busy ? 'Salvo…' : 'Salva modifiche'}
          </button>
        </form>
      </div>
    </div>
  );
}
