import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from './api';
import Picker, { type Pick } from './Picker';
import { MICRO_LABELS, formatAmount, formatKcal, formatMacro, formatMicro } from './format';
import type { Food, Macros, Recipe } from './types';

type Props = {
  version: number;
  onChanged: () => void;
};

type Draft = {
  key: string;
  kind: 'food' | 'recipe';
  foodId: number | null;
  recipeId: number | null;
  name: string;
  unit: string;
  grams: string;
};

type Editor = {
  id: number | null;
  name: string;
  yieldG: string;
  note: string;
  items: Draft[];
};

const emptyMacros: Macros = { kcal: 0, protein: 0, carbs: 0, sugars: 0, fat: 0, saturated_fat: 0, fiber: 0, salt: 0 };

function per100Of(draft: Draft, foods: Food[], recipes: Recipe[]): Macros | null {
  if (draft.foodId) {
    const food = foods.find((item) => item.id === draft.foodId);
    if (!food) return null;
    return {
      kcal: food.kcal ?? 0,
      protein: food.protein ?? 0,
      carbs: food.carbs ?? 0,
      sugars: food.sugars ?? 0,
      fat: food.fat ?? 0,
      saturated_fat: food.saturated_fat ?? 0,
      fiber: food.fiber ?? 0,
      salt: food.salt ?? 0,
    };
  }
  if (draft.recipeId) {
    const recipe = recipes.find((item) => item.id === draft.recipeId);
    return recipe ? recipe.per100 : null;
  }
  return null;
}

export default function Recipes({ version, onChanged }: Props) {
  const [recipes, setRecipes] = useState<Recipe[] | null>(null);
  const [foods, setFoods] = useState<Food[]>([]);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [recipeList, foodList] = await Promise.all([api.recipes(), api.foods()]);
    setRecipes(recipeList);
    setFoods(foodList);
  }, []);

  useEffect(() => {
    let alive = true;
    load().catch((err: Error) => alive && setError(err.message));
    return () => {
      alive = false;
    };
  }, [load, version]);

  function openNew() {
    setError(null);
    setEditor({ id: null, name: '', yieldG: '', note: '', items: [] });
  }

  function openExisting(recipe: Recipe) {
    setError(null);
    setEditor({
      id: recipe.id,
      name: recipe.name,
      yieldG: String(recipe.yield_g),
      note: recipe.note ?? '',
      items: recipe.items.map((item) => ({
        key: `i${item.id}`,
        kind: item.kind,
        foodId: item.food_id,
        recipeId: item.recipe_id,
        name: item.name,
        unit: item.unit,
        grams: String(item.grams),
      })),
    });
  }

  function addDraft(pick: Pick) {
    if (!editor) return;
    const food = pick.foodId ? foods.find((item) => item.id === pick.foodId) : null;
    const recipe = pick.recipeId ? (recipes ?? []).find((item) => item.id === pick.recipeId) : null;
    const draft: Draft = pick.foodId
      ? {
          key: `f${pick.foodId}-${Date.now()}`,
          kind: 'food',
          foodId: pick.foodId,
          recipeId: null,
          name: food?.name ?? 'Alimento',
          unit: food?.unit ?? 'g',
          grams: String(pick.grams),
        }
      : {
          key: `r${pick.recipeId}-${Date.now()}`,
          kind: 'recipe',
          foodId: null,
          recipeId: pick.recipeId ?? null,
          name: recipe?.name ?? 'Ricetta',
          unit: 'g',
          grams: String(pick.grams),
        };
    setEditor({ ...editor, items: [...editor.items, draft] });
  }

  async function save() {
    if (!editor) return;
    if (!editor.name.trim()) {
      setError('Il nome è obbligatorio.');
      return;
    }
    if (editor.items.length === 0) {
      setError('Aggiungi almeno un ingrediente.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const payload = {
        name: editor.name,
        yieldG: editor.yieldG,
        note: editor.note,
        items: editor.items.map((item) =>
          item.foodId ? { foodId: item.foodId, grams: item.grams } : { recipeId: item.recipeId, grams: item.grams },
        ),
      };
      if (editor.id) await api.updateRecipe(editor.id, payload);
      else await api.createRecipe(payload);
      setEditor(null);
      await load();
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // Ho cucinato: tolgo gli ingredienti dalla dispensa.
  async function cook() {
    if (!editor?.id) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api.cookRecipe(editor.id);
      setEditor(null);
      await load();
      onChanged();
      alert(
        result.missing > 0
          ? `Ingredienti tolti dalla dispensa. Mancavano ${formatAmount(result.missing)}.`
          : 'Ingredienti tolti dalla dispensa.',
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!editor?.id) return;
    if (!confirm(`Eliminare la ricetta "${editor.name}"?`)) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteRecipe(editor.id);
      setEditor(null);
      await load();
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const totals = useMemo(() => {
    const sum = { ...emptyMacros };
    if (!editor) return sum;
    for (const item of editor.items) {
      const grams = Number(item.grams.replace(',', '.'));
      const per100 = per100Of(item, foods, recipes ?? []);
      if (!per100 || !Number.isFinite(grams) || grams <= 0) continue;
      for (const key of Object.keys(sum) as (keyof Macros)[]) {
        sum[key] += (per100[key] * grams) / 100;
      }
    }
    return sum;
  }, [editor, foods, recipes]);

  const micros = useMemo(() => {
    const sum: Record<string, number> = {};
    if (!editor) return sum;

    for (const item of editor.items) {
      const grams = Number(item.grams.replace(',', '.'));
      if (!Number.isFinite(grams) || grams <= 0) continue;

      const source = item.foodId
        ? foods.find((food) => food.id === item.foodId)?.micros
        : (recipes ?? []).find((recipe) => recipe.id === item.recipeId)?.micros;
      if (!source) continue;

      for (const [key, value] of Object.entries(source)) {
        sum[key] = (sum[key] ?? 0) + (value * grams) / 100;
      }
    }

    return sum;
  }, [editor, foods, recipes]);

  const yieldG = editor ? Number(editor.yieldG.replace(',', '.')) : 0;
  const per100kcal = yieldG > 0 ? (totals.kcal / yieldG) * 100 : 0;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <p className="eyebrow">Le mie ricette</p>
          <h1>Ricette</h1>
        </div>
        <div className="counts">
          <div className="count">
            <strong>{recipes ? recipes.length : '—'}</strong>
            <span>ricette</span>
          </div>
        </div>
      </header>

      {error && <p className="notice error">{error}</p>}

      <button type="button" className="btn primary wide" onClick={openNew}>
        ＋ Nuova ricetta
      </button>

      {!recipes && <p className="notice">Carico le ricette…</p>}

      {recipes && recipes.length === 0 && (
        <div className="empty">
          <h2>Nessuna ricetta</h2>
          <p>Una ricetta ha ingredienti e una resa, per esempio 200 g di granella con noci e mandorle.</p>
        </div>
      )}

      <ul className="list">
        {(recipes ?? []).map((recipe) => (
          <li key={recipe.id}>
            <button type="button" className="card" onClick={() => openExisting(recipe)}>
              <div className="card-head">
                <div className="card-title">
                  <span className="card-name">{recipe.name}</span>
                  <span className="muted small">
                    {recipe.item_count} {recipe.item_count === 1 ? 'ingrediente' : 'ingredienti'} · resa{' '}
                    {formatAmount(recipe.yield_g)}
                  </span>
                </div>
                <span className="muted small">{formatKcal(recipe.per100.kcal)} kcal / 100 g</span>
              </div>
              <div className="card-foot">
                <span className="muted small">
                  proteine {formatMacro(recipe.per100.protein)} · carboidrati {formatMacro(recipe.per100.carbs)} · grassi{' '}
                  {formatMacro(recipe.per100.fat)}
                </span>
              </div>
            </button>
          </li>
        ))}
      </ul>

      {editor && (
        <div className="sheet" role="dialog" aria-modal="true" aria-label={editor.id ? 'Modifica ricetta' : 'Nuova ricetta'}>
          <div className="sheet-inner">
            <div className="sheet-head">
              <button type="button" className="btn ghost" onClick={() => setEditor(null)}>
                ← Indietro
              </button>
            </div>

            <h1>{editor.id ? 'Modifica ricetta' : 'Nuova ricetta'}</h1>

            {error && <p className="notice error">{error}</p>}

            <div className="form">
              <label>
                Nome
                <input
                  type="text"
                  value={editor.name}
                  onChange={(event) => setEditor({ ...editor, name: event.target.value })}
                  placeholder="Granella di noci e mandorle"
                />
              </label>

              <label>
                Resa in grammi
                <input
                  type="text"
                  inputMode="decimal"
                  value={editor.yieldG}
                  onChange={(event) => setEditor({ ...editor, yieldG: event.target.value })}
                  placeholder="Quanto pesa il piatto finito, es. 200"
                />
              </label>

              <label>
                Nota
                <input
                  type="text"
                  value={editor.note}
                  onChange={(event) => setEditor({ ...editor, note: event.target.value })}
                  placeholder="Facoltativa"
                />
              </label>
            </div>

            <section className="block">
              <h2>Ingredienti</h2>
              <ul className="plain entries">
                {editor.items.map((item) => (
                  <li key={item.key} className="entry">
                    <div className="entry-main">
                      <span>{item.name}</span>
                      <span className="muted small">{item.kind === 'recipe' ? 'Ricetta' : 'Alimento'}</span>
                    </div>
                    <input
                      type="text"
                      inputMode="decimal"
                      className="grams-input"
                      value={item.grams}
                      aria-label={`Grammi di ${item.name}`}
                      onChange={(event) =>
                        setEditor({
                          ...editor,
                          items: editor.items.map((row) =>
                            row.key === item.key ? { ...row, grams: event.target.value } : row,
                          ),
                        })
                      }
                    />
                    <button
                      type="button"
                      className="btn ghost danger"
                      aria-label={`Togli ${item.name}`}
                      onClick={() => setEditor({ ...editor, items: editor.items.filter((row) => row.key !== item.key) })}
                    >
                      ✕
                    </button>
                  </li>
                ))}
                {editor.items.length === 0 && <li className="muted">Nessun ingrediente.</li>}
              </ul>

              <button type="button" className="btn wide" onClick={() => setPicking(true)}>
                ＋ Aggiungi ingrediente
              </button>
            </section>

            <section className="block">
              <h2>Valori calcolati</h2>
              <div className="recipe-total">
                <span>Totale ricetta</span>
                <span>
                  {formatKcal(totals.kcal)} kcal · P {formatMacro(totals.protein)} · C {formatMacro(totals.carbs)} · G{' '}
                  {formatMacro(totals.fat)}
                </span>
              </div>
              <div className="recipe-total">
                <span>Per 100 g</span>
                <span>
                  {yieldG > 0 ? `${formatKcal(per100kcal)} kcal` : '—'}
                </span>
              </div>
              {Object.keys(micros).length > 0 && (
                <p className="muted small">
                  Micronutrienti: {Object.entries(micros).map(([key, value]) => `${MICRO_LABELS[key] ?? key} ${formatMicro(value)}`).join(' · ')}
                </p>
              )}
              <p className="muted small">Gli ingredienti si scalano quando mangi una porzione della ricetta.</p>
            </section>

            <button type="button" className="btn primary wide" disabled={busy} onClick={save}>
              {busy ? 'Salvo…' : 'Salva ricetta'}
            </button>

            {editor.id && (
              <>
                <button type="button" className="btn tonal wide" disabled={busy} onClick={cook}>
                  Ho cucinato: scala gli ingredienti
                </button>
                <button type="button" className="btn ghost danger wide" disabled={busy} onClick={remove}>
                  Elimina ricetta
                </button>
              </>
            )}
          </div>

          {picking && (
            <Picker
              title="Ingrediente"
              foods={foods}
              recipes={(recipes ?? []).filter((recipe) => recipe.id !== editor.id)}
              onPick={async (pick) => addDraft(pick)}
              onClose={() => setPicking(false)}
            />
          )}
        </div>
      )}
    </div>
  );
}
