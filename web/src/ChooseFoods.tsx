import { useEffect, useState } from 'react';
import { api } from './api';
import { formatAmount } from './format';
import type { Food, ShoppingList } from './types';

type Props = {
  inList: number[];
  onAdd: (result: ShoppingList) => void;
  onClose: () => void;
};

// Scegli tu quali alimenti mettere in lista.
export default function ChooseFoods({ inList, onAdd, onClose }: Props) {
  const [foods, setFoods] = useState<Food[]>([]);
  const [search, setSearch] = useState('');
  const [justAdded, setJustAdded] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .foods()
      .then(setFoods)
      .catch((err: Error) => setError(err.message));
  }, []);

  const term = search.trim().toLowerCase();
  const shown = foods
    .filter((food) => food.name.toLowerCase().includes(term))
    .sort((a, b) => a.name.localeCompare(b.name, 'it'));

  const inLista = (id: number) => inList.includes(id);

  async function pick(food: Food) {
    setBusy(true);
    setError(null);
    try {
      const result = await api.addShoppingFood(food.id);
      onAdd(result);
      setJustAdded(result.added ? food.name : `${food.name} era già in lista.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-label="Scegli gli alimenti">
      <div className="sheet-inner">
        <div className="sheet-head">
          <button type="button" className="btn ghost" onClick={onClose} aria-label="Chiudi">
            ← Indietro
          </button>
        </div>

        <h1>Scegli gli alimenti</h1>
        <p className="muted small">Tocca un alimento per metterlo in lista. Resta aperto: puoi sceglierne altri.</p>

        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Cerca un alimento"
          aria-label="Cerca un alimento"
          autoFocus
        />

        {error && <p className="notice error">{error}</p>}
        {justAdded && <p className="notice">{justAdded}</p>}

        <ul className="list">
          {shown.map((food) => (
            <li key={food.id} className="shop-item">
              <div className="shop-head">
                <div className="card-title">
                  <span className="card-name">{food.name}</span>
                  <span className="muted small">
                    {food.stock_g > 0 ? `In dispensa: ${formatAmount(food.stock_g, food.unit)}` : 'Finito'}
                  </span>
                </div>
                <button
                  type="button"
                  className={`btn small ${inLista(food.id) ? '' : 'tonal'}`}
                  disabled={busy || inLista(food.id)}
                  onClick={() => pick(food)}
                >
                  {inLista(food.id) ? 'in lista' : '+ In lista'}
                </button>
              </div>
            </li>
          ))}
        </ul>

        {foods.length > 0 && shown.length === 0 && <p className="muted small">Nessun alimento con questo nome.</p>}
      </div>
    </div>
  );
}
