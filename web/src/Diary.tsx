import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from './api';
import Picker, { type Pick } from './Picker';
import { shrinkPhoto } from './photo';
import { MEAL_LABELS, dayTitle, formatAmount, formatKcal, formatMacro, formatPieces, microLine, shiftDay, todayString } from './format';
import type { Breakfast, DiaryDay, DiaryEntry, Food, HealthState, MealKey, MenuState, Recipe } from './types';

const MEALS: MealKey[] = ['colazione', 'pranzo', 'cena', 'spuntino'];

const MACROS = [
  { key: 'protein', label: 'Proteine', tone: 'protein' },
  { key: 'carbs', label: 'Carboidrati', tone: 'carbs' },
  { key: 'fat', label: 'Grassi', tone: 'fat' },
] as const;

const percent = (value: number, goal: number | null | undefined) =>
  goal && goal > 0 ? Math.min(100, Math.max(0, (value / goal) * 100)) : 0;

type Props = {
  version: number;
  onChanged: () => void;
};

type PickerTarget = { meal: MealKey } | { template: true };

export default function Diary({ version, onChanged }: Props) {
  const [day, setDay] = useState(todayString());
  const [data, setData] = useState<DiaryDay | null>(null);
  const [breakfast, setBreakfast] = useState<Breakfast | null>(null);
  const [foods, setFoods] = useState<Food[]>([]);
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [target, setTarget] = useState<PickerTarget | null>(null);
  const [health, setHealth] = useState<HealthState | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editAmount, setEditAmount] = useState('');
  const [photos, setPhotos] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    const [diary, breakfastData, foodList, recipeList, healthData, menuData, photoData] = await Promise.all([
      api.diary(day),
      api.breakfast(),
      api.foods(),
      api.recipes(),
      api.health(day),
      api.menu(day),
      api.photos(day),
    ]);
    setPhotos(photoData.photos);
    setData(diary);
    setBreakfast(breakfastData);
    setFoods(foodList);
    setRecipes(recipeList);
    setHealth(healthData);
    setMenu(menuData);
    if (diary.autoAdded > 0) setMessage(`Colazione aggiunta (${diary.autoAdded}).`);
  }, [day]);

  useEffect(() => {
    let alive = true;
    load().catch((err: Error) => alive && setError(err.message));
    return () => {
      alive = false;
    };
  }, [load, version]);

  const pieceWeights = useMemo(() => {
    const map = new Map<number, number | null>();
    for (const food of foods) map.set(food.id, food.grams_per_piece);
    return map;
  }, [foods]);

  const entriesByMeal = useMemo(() => {
    const map = new Map<MealKey, DiaryEntry[]>(MEALS.map((meal) => [meal, []]));
    for (const entry of data?.entries ?? []) {
      const bucket = map.get(entry.meal);
      if (bucket) bucket.push(entry);
      else map.set(entry.meal, [entry]);
    }
    return map;
  }, [data]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const addToDiary = (pick: Pick) =>
    run(async () => {
      if (!target || 'template' in target) return;
      const result = await api.addDiary({ day, meal: target.meal, ...pick });
      setData(result);
      onChanged();
      setMessage(
        result.missing > 0
          ? `Aggiunto. In dispensa mancavano ${formatAmount(result.missing)}.`
          : 'Aggiunto al diario.',
      );
    });

  const addToBreakfast = (pick: Pick) =>
    run(async () => {
      const template = await api.addBreakfastItem(pick);
      setBreakfast(template);
      setMessage('Aggiunto alla colazione automatica.');
    });

  const saveAmount = (entry: DiaryEntry) =>
    run(async () => {
      const grams = Number(editAmount.replace(',', '.'));
      if (!Number.isFinite(grams) || grams <= 0) throw new Error('Scrivi una quantità valida.');
      const result = await api.updateDiaryAmount(entry.id, grams);
      setData(result);
      onChanged();
      setEditingId(null);
      setMessage('Quantità aggiornata.');
    });

  const copyYesterday = () =>
    run(async () => {
      const result = await api.copyDay(shiftDay(day, -1), day);
      setData(result);
      onChanged();
      setMessage(
        result.copied > 0 ? `Copiati ${result.copied} pasti da ieri.` : 'Ieri non avevi pasti da copiare.',
      );
    });

  const removeEntry = (entry: DiaryEntry) =>
    run(async () => {
      const result = await api.deleteDiary(entry.id);
      setData(result);
      onChanged();
      setMessage(entry.source === 'template' ? 'Tolto. La dispensa è tornata come prima.' : 'Pasto eliminato. La dispensa è tornata come prima.');
    });

  const toggleBreakfast = () =>
    run(async () => {
      const template = await api.setBreakfast(!(breakfast?.active ?? 0));
      setBreakfast(template);
      if (template.active) {
        const result = await api.applyBreakfast(day);
        setData(result);
        onChanged();
        setMessage(result.autoAdded > 0 ? 'Colazione aggiunta adesso.' : 'Colazione attiva. Si aggiunge domani mattina.');
      } else {
        setMessage('Colazione automatica spenta. Le voci già aggiunte restano.');
      }
    });

  const applyNow = () =>
    run(async () => {
      const result = await api.applyBreakfast(day);
      setData(result);
      onChanged();
      setMessage(result.autoAdded > 0 ? `Aggiunte ${result.autoAdded} voci.` : 'Niente da aggiungere.');
    });

  const removeTemplateItem = (id: number) =>
    run(async () => {
      setBreakfast(await api.deleteBreakfastItem(id));
      setMessage('Riga tolta dalla colazione.');
    });

  const addWater = (ml: number) =>
    run(async () => {
      const water = await api.addWater({ day, ml });
      setHealth((current) => (current ? { ...current, water } : current));
      onChanged();
    });

  const undoWater = () =>
    run(async () => {
      const last = health?.water.logs[health.water.logs.length - 1];
      if (!last) return;
      const water = await api.removeWater(last.id);
      setHealth((current) => (current ? { ...current, water } : current));
      onChanged();
    });

  const generateMenu = (meal: 'pranzo' | 'cena') =>
    run(async () => {
      const result = await api.generateMenu(day, meal);
      setMenu(result);
      setMessage(`Proposta per ${MEAL_LABELS[meal].toLowerCase()}.`);
    });

  // Foto del piatto: la rimpicciolisco e la mando al server.
  const addPhoto = (meal: MealKey, file: File) =>
    run(async () => {
      const dataUrl = await shrinkPhoto(file);
      const result = await api.savePhoto(day, meal, dataUrl);
      setPhotos(result.photos);
      setMessage(`Foto salvata per ${MEAL_LABELS[meal].toLowerCase()}.`);
    });

  const removePhoto = (meal: MealKey) =>
    run(async () => {
      const result = await api.deletePhoto(day, meal);
      setPhotos(result.photos);
      setMessage('Foto tolta.');
    });

  const menuToShopping = () =>
    run(async () => {
      const result = await api.menuShopping(day);
      onChanged();
      setMessage(
        result.added > 0
          ? `Messi in lista ${result.added} alimenti che ti mancano.`
          : 'Hai tutto quello che serve per questo menu.',
      );
    });

  const applyMenu = (meal: 'pranzo' | 'cena') =>
    run(async () => {
      const result = await api.applyMenu(day, meal);
      setData(result);
      onChanged();
      setMessage(
        result.missing > 0
          ? `Menu aggiunto. In dispensa mancavano ${formatAmount(result.missing)}.`
          : 'Menu aggiunto al diario.',
      );
    });

  const totals = data?.totals;
  const goal = health?.target.active ?? null;
  const water = health?.water ?? null;
  const isToday = day === todayString();

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <p className="eyebrow">Diario</p>
          <h1>{dayTitle(day)}</h1>
        </div>
        <div className="day-nav">
          <button type="button" onClick={() => setDay(shiftDay(day, -1))} aria-label="Giorno prima">
            ‹
          </button>
          <button type="button" onClick={() => setDay(shiftDay(day, 1))} aria-label="Giorno dopo">
            ›
          </button>
        </div>
      </header>

      {error && <p className="notice error">{error}</p>}
      {message && <p className="notice">{message}</p>}

      <section className="totals">
        <div className="totals-top">
          <div className="totals-kcal">
            <strong>{formatKcal(totals?.kcal ?? 0)}</strong>
            <span>kcal{goal ? ` di ${formatKcal(goal.kcal)}` : ''}</span>
          </div>
          {goal && (
            <span className="totals-left">{formatKcal(Math.max(0, goal.kcal - (totals?.kcal ?? 0)))} rimaste</span>
          )}
        </div>

        {goal && (
          <div className="bar" aria-hidden="true">
            <span className="fill" style={{ width: `${percent(totals?.kcal ?? 0, goal.kcal)}%` }} />
          </div>
        )}

        <div className="macros-grid">
          {MACROS.map((macro) => {
            const value = totals?.[macro.key] ?? 0;
            const macroGoal = goal?.[macro.key] ?? null;

            return (
              <div className="macro-row" key={macro.key}>
                <span className={`macro-dot ${macro.tone}`} />
                <span className="macro-name">{macro.label}</span>
                <span className="macro-value">
                  {formatMacro(value)}
                  {macroGoal ? <em> / {macroGoal} g</em> : null}
                </span>
                <span className="macro-bar">
                  <span className={macro.tone} style={{ width: `${percent(value, macroGoal)}%` }} />
                </span>
              </div>
            );
          })}
        </div>

        <details className="more">
          <summary>Altri valori</summary>
          <div className="more-body">
            <p>
              Zuccheri {formatMacro(totals?.sugars ?? 0)} g · fibre {formatMacro(totals?.fiber ?? 0)} g · sale{' '}
              {formatMacro(totals?.salt ?? 0)} g
            </p>
            {data?.micros && <p>Micronutrienti: {microLine(data.micros)}</p>}
          </div>
        </details>
      </section>

      {water && (
        <section className="card">
          <div className="row-head">
            <h2>Acqua</h2>
            <span className="muted small">
              {water.total_ml} / {water.goal_ml} ml
            </span>
          </div>
          <div className="bar" aria-hidden="true">
            <span
              className="fill water"
              style={{ width: `${percent(water.total_ml, water.goal_ml)}%` }}
            />
          </div>
          <div className="row-actions">
            <button type="button" className="btn small tonal" disabled={busy} onClick={() => addWater(water.glass_ml)}>
              + {water.glass_ml} ml
            </button>
            <button type="button" className="btn small tonal" disabled={busy} onClick={() => addWater(water.bottle_ml)}>
              + {water.bottle_ml} ml
            </button>
            {water.logs.length > 0 && (
              <button type="button" className="btn text small" disabled={busy} onClick={undoWater}>
                Annulla
              </button>
            )}
          </div>
        </section>
      )}

      {menu && (
        <details className="panel">
          <summary>
            Menu del giorno
            <span className="spacer" />
            <span className="muted small">{menu.target ? `${formatKcal(menu.target.kcal)} kcal` : 'target da impostare'}</span>
          </summary>
          <div className="panel-body">
            {menu.meals.map((entry) => (
              <div className="menu-row" key={entry.meal}>
                <div className="meal-head">
                  <strong>{MEAL_LABELS[entry.meal]}</strong>
                  <span className="muted small">
                    {entry.plan
                      ? `${formatKcal(entry.plan.kcal)} kcal`
                      : entry.target_kcal
                        ? `circa ${formatKcal(entry.target_kcal)} kcal`
                        : ''}
                  </span>
                </div>

                {entry.plan ? (
                  <>
                    <ul className="plain">
                      {entry.plan.items.map((item) => (
                        <li key={`${entry.meal}-${item.foodId ?? `r${item.recipeId}`}`}>
                          <span>{item.name}</span>
                          <span className="muted small">{formatAmount(item.grams, item.unit)}</span>
                        </li>
                      ))}
                    </ul>
                    <div className="inline">
                      <button
                        type="button"
                        className="btn primary small wide"
                        disabled={busy}
                        onClick={() => applyMenu(entry.meal)}
                      >
                        Aggiungi
                      </button>
                      <button type="button" className="btn small tonal" disabled={busy} onClick={() => generateMenu(entry.meal)}>
                        Cambia
                      </button>
                    </div>
                    <button type="button" className="btn ghost small wide" disabled={busy} onClick={menuToShopping}>
                      Metti in lista quello che manca
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn small tonal wide"
                    disabled={busy || !menu.target}
                    onClick={() => generateMenu(entry.meal)}
                  >
                    Proponi
                  </button>
                )}
              </div>
            ))}

            {!menu.target && (
              <p className="muted small">Imposta il target in Profilo › Peso e target per avere le proposte.</p>
            )}
          </div>
        </details>
      )}

      {isToday && breakfast && (
        <details className="panel">
          <summary>
            Colazione automatica
            <span className="spacer" />
            <span className="muted small">{breakfast.active ? 'attiva' : 'spenta'}</span>
          </summary>
          <div className="panel-body">
            <div className="row-head">
              <span className="muted small">Si aggiunge da sola ogni mattina. Se la togli, la dispensa torna come prima.</span>
              <button
                type="button"
                className={`switch ${breakfast.active ? 'on' : ''}`}
                role="switch"
                aria-checked={Boolean(breakfast.active)}
                aria-label="Colazione automatica"
                disabled={busy}
                onClick={toggleBreakfast}
              >
                <span />
              </button>
            </div>

            <ul className="plain">
              {breakfast.items.map((item) => (
                <li key={item.id}>
                  <span>
                    {item.name}
                    <span className="muted small"> · {formatAmount(item.grams, item.unit)}</span>
                  </span>
                  <button type="button" className="btn text small" disabled={busy} onClick={() => removeTemplateItem(item.id)}>
                    Togli
                  </button>
                </li>
              ))}
              {breakfast.items.length === 0 && <li className="muted small">Nessun alimento nella colazione.</li>}
            </ul>

            <div className="inline">
              <button type="button" className="btn small tonal wide" disabled={busy} onClick={() => setTarget({ template: true })}>
                Aggiungi alimento
              </button>
              <button
                type="button"
                className="btn small tonal wide"
                disabled={busy || !breakfast.active || breakfast.items.length === 0}
                onClick={applyNow}
              >
                Aggiungi ora
              </button>
            </div>
          </div>
        </details>
      )}

      <section className="card">
        <h2>Pasti</h2>

        {MEALS.map((meal) => {
          const entries = entriesByMeal.get(meal) ?? [];
          const kcal = entries.reduce((sum, entry) => sum + entry.macros.kcal, 0);

          return (
            <div className="meal-block" key={meal}>
              <div className="meal-row">
                <span className="meal-name">{MEAL_LABELS[meal]}</span>
                <span className="muted small">{entries.length > 0 ? `${formatKcal(kcal)} kcal` : 'vuoto'}</span>
                <button type="button" className="btn text small" disabled={busy} onClick={() => setTarget({ meal })}>
                  Aggiungi
                </button>
                <label className="btn text small photo-take" title="Foto del piatto">
                  Foto
                  <input
                    type="file"
                    accept="image/*"
                    hidden
                    disabled={busy}
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      if (file) addPhoto(meal, file);
                      event.target.value = '';
                    }}
                  />
                </label>
              </div>

              {photos[meal] && (
                <div className="meal-photo">
                  <img src={photos[meal]} alt={`Foto ${MEAL_LABELS[meal].toLowerCase()}`} loading="lazy" />
                  <button type="button" className="btn ghost small" disabled={busy} onClick={() => removePhoto(meal)}>
                    Togli foto
                  </button>
                </div>
              )}

              {entries.length > 0 && (
                <ul className="entries">
                  {entries.map((entry) => (
                    <li key={entry.id} className="entry">
                      <div className="entry-main">
                        <span>{entry.name}</span>

                        {editingId === entry.id ? (
                          <div className="inline">
                            <input
                              className="grams-input"
                              type="text"
                              inputMode="decimal"
                              value={editAmount}
                              onChange={(event) => setEditAmount(event.target.value)}
                              aria-label={`Nuova quantità per ${entry.name}`}
                              autoFocus
                            />
                            <button type="button" className="btn text small" disabled={busy} onClick={() => saveAmount(entry)}>
                              Salva
                            </button>
                            <button type="button" className="btn ghost small" onClick={() => setEditingId(null)}>
                              Annulla
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            className="entry-amount"
                            onClick={() => {
                              setEditingId(entry.id);
                              setEditAmount(String(entry.grams).replace('.', ','));
                            }}
                          >
                            {entry.food_id && formatPieces(entry.grams, pieceWeights.get(entry.food_id))
                              ? `${formatPieces(entry.grams, pieceWeights.get(entry.food_id))} · ${formatAmount(entry.grams)}`
                              : formatAmount(entry.grams)}
                            {entry.shortage > 0 ? ` · mancavano ${formatAmount(entry.shortage)}` : ''}
                          </button>
                        )}
                      </div>
                      <span className="entry-kcal">{formatKcal(entry.macros.kcal)}</span>
                      <button
                        type="button"
                        className="btn text small"
                        disabled={busy}
                        aria-label={`Elimina ${entry.name}`}
                        onClick={() => removeEntry(entry)}
                      >
                        ✕
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}

        {(data?.entries.length ?? 0) === 0 && (
          <button type="button" className="btn small tonal wide" disabled={busy} onClick={copyYesterday}>
            Copia i pasti di ieri
          </button>
        )}
      </section>

      {target && (
        <Picker
          title={'template' in target ? 'Aggiungi alla colazione' : `Aggiungi a ${MEAL_LABELS[target.meal]}`}
          foods={foods}
          recipes={recipes}
          onPick={'template' in target ? addToBreakfast : addToDiary}
          onClose={() => setTarget(null)}
        />
      )}
    </div>
  );
}
