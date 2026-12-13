import { useMemo, useState } from 'react';
import { formatAmount, formatKcal, gramsToText, toGrams, type AmountMode } from './format';
import type { Food, Recipe } from './types';

export type Pick = { foodId?: number; recipeId?: number; grams: number };

type Props = {
  title: string;
  foods: Food[];
  recipes: Recipe[];
  onPick: (pick: Pick) => Promise<void>;
  onClose: () => void;
};

type Choice = {
  kind: 'food' | 'recipe';
  id: number;
  name: string;
  unit: string;
  gramsPerPiece: number | null;
  kcalPer100: number | null;
  stock: number | null;
};

export default function Picker({ title, foods, recipes, onPick, onClose }: Props) {
  const [tab, setTab] = useState<'food' | 'recipe'>('food');
  const [query, setQuery] = useState('');
  const [choice, setChoice] = useState<Choice | null>(null);
  const [amount, setAmount] = useState('');
  const [mode, setMode] = useState<AmountMode>('g');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const foodList = useMemo(() => {
    const search = query.trim().toLowerCase();
    return foods
      .filter((food) => !search || food.name.toLowerCase().includes(search))
      .sort((a, b) => Number(b.stock_g > 0) - Number(a.stock_g > 0) || a.name.localeCompare(b.name, 'it'));
  }, [foods, query]);

  const recipeList = useMemo(() => {
    const search = query.trim().toLowerCase();
    return recipes.filter((recipe) => !search || recipe.name.toLowerCase().includes(search));
  }, [recipes, query]);

  const pickFood = (food: Food) => {
    setChoice({
      kind: 'food',
      id: food.id,
      name: food.name,
      unit: food.unit,
      gramsPerPiece: food.grams_per_piece,
      kcalPer100: food.kcal,
      stock: food.stock_g,
    });
    // Se l'alimento si conta a pezzi, parto dai pezzi: 1 banana, 2 uova.
    setMode(food.grams_per_piece ? 'piece' : 'g');
    setAmount(food.grams_per_piece ? '1' : '');
  };

  const pickRecipe = (recipe: Recipe) => {
    setChoice({
      kind: 'recipe',
      id: recipe.id,
      name: recipe.name,
      unit: 'g',
      gramsPerPiece: null,
      kcalPer100: recipe.per100.kcal,
      stock: null,
    });
    setMode('g');
    setAmount('');
  };

  function switchMode(next: AmountMode) {
    if (!choice || mode === next) return;
    const grams = toGrams(amount, mode, choice.gramsPerPiece);
    if (Number.isFinite(grams) && grams > 0) setAmount(gramsToText(grams, next, choice.gramsPerPiece));
    setMode(next);
  }

  async function confirm() {
    if (!choice) return;
    const grams = toGrams(amount, mode, choice.gramsPerPiece);
    if (!Number.isFinite(grams) || grams <= 0) {
      setError(mode === 'piece' ? 'Inserisci i pezzi.' : 'Inserisci i grammi.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onPick(
        choice.kind === 'food'
          ? { foodId: choice.id, grams }
          : { recipeId: choice.id, grams },
      );
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-label={title}>
      <div className="sheet-inner">
        <div className="sheet-head">
          <button type="button" className="btn ghost" onClick={onClose} aria-label="Chiudi">
            ← Indietro
          </button>
        </div>

        <h1>{title}</h1>

        {error && <p className="notice error">{error}</p>}

        {choice ? (
          <div className="form">
            <div className="picked">
              <div>
                <strong>{choice.name}</strong>
                <span className="muted small">
                  {choice.stock !== null ? `In dispensa: ${formatAmount(choice.stock, choice.unit)}` : 'Ricetta'}
                </span>
              </div>
              <button type="button" className="btn ghost" onClick={() => setChoice(null)}>
                Cambia
              </button>
            </div>

            <label>
              {mode === 'piece' ? 'Pezzi' : `Grammi (${choice.unit})`}
              <input
                type="text"
                inputMode="decimal"
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                placeholder={mode === 'piece' ? 'es. 2' : 'es. 80'}
                autoFocus
              />
            </label>

            {choice.gramsPerPiece ? (
              <>
                <div className="amount-row">
                  <div className="segmented mini">
                    <button type="button" className={mode === 'piece' ? 'active' : ''} onClick={() => switchMode('piece')}>
                      pezzi
                    </button>
                    <button type="button" className={mode === 'g' ? 'active' : ''} onClick={() => switchMode('g')}>
                      g
                    </button>
                  </div>
                  <span className="muted small">1 pezzo = {choice.gramsPerPiece} g</span>
                </div>

                <div className="chips">
                  {[1, 2, 3].map((pieces) => (
                    <button
                      key={pieces}
                      type="button"
                      className="chip"
                      onClick={() =>
                        setAmount(
                          mode === 'piece'
                            ? String(pieces)
                            : String(Math.round(pieces * (choice.gramsPerPiece ?? 0))),
                        )
                      }
                    >
                      {pieces} {pieces === 1 ? 'pezzo' : 'pezzi'}
                    </button>
                  ))}
                </div>
              </>
            ) : null}

            {choice.kcalPer100 !== null && toGrams(amount, mode, choice.gramsPerPiece) > 0 ? (
              <p className="muted small">
                Circa {formatKcal((choice.kcalPer100 * toGrams(amount, mode, choice.gramsPerPiece)) / 100)} kcal ·{' '}
                {formatAmount(toGrams(amount, mode, choice.gramsPerPiece))}
              </p>
            ) : null}

            <button type="button" className="btn primary wide" disabled={busy} onClick={confirm}>
              {busy ? 'Aggiungo…' : 'Aggiungi'}
            </button>
          </div>
        ) : (
          <>
            <div className="segmented">
              <button type="button" className={tab === 'food' ? 'active' : ''} onClick={() => setTab('food')}>
                Alimenti
              </button>
              <button type="button" className={tab === 'recipe' ? 'active' : ''} onClick={() => setTab('recipe')}>
                Ricette
              </button>
            </div>

            <div className="search">
              <input
                type="search"
                placeholder={tab === 'food' ? 'Cerca un alimento' : 'Cerca una ricetta'}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                aria-label="Cerca"
              />
            </div>

            {tab === 'food' ? (
              <ul className="pick-list">
                {foodList.map((food) => (
                  <li key={food.id}>
                    <button type="button" className="pick" onClick={() => pickFood(food)}>
                      <span>{food.name}</span>
                      <span className="muted small">
                        {food.stock_g > 0 ? formatAmount(food.stock_g, food.unit) : 'esaurito'}
                      </span>
                    </button>
                  </li>
                ))}
                {foodList.length === 0 && <li className="muted">Nessun alimento.</li>}
              </ul>
            ) : (
              <ul className="pick-list">
                {recipeList.map((recipe) => (
                  <li key={recipe.id}>
                    <button type="button" className="pick" onClick={() => pickRecipe(recipe)}>
                      <span>{recipe.name}</span>
                      <span className="muted small">{formatKcal(recipe.per100.kcal)} kcal / 100 g</span>
                    </button>
                  </li>
                ))}
                {recipeList.length === 0 && <li className="muted">Nessuna ricetta. Creala dalla scheda Ricette.</li>}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  );
}
