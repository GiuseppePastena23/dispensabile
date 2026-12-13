import { useEffect, useState } from 'react';
import { api } from './api';
import EditFood from './EditFood';
import { MICRO_LABELS, formatAmount, formatDate, formatMacro, formatMicro, formatPieces, foodStatus, gramsToText, toGrams, type AmountMode } from './format';
import type { FoodWithLots } from './types';

type Props = {
  id: number;
  onClose: () => void;
  onChanged: () => void;
};

export default function FoodDetail({ id, onClose, onChanged }: Props) {
  const [food, setFood] = useState<FoodWithLots | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [consumeAmount, setConsumeAmount] = useState('');
  const [consumeMode, setConsumeMode] = useState<AmountMode>('g');
  const [addAmount, setAddAmount] = useState('');
  const [addMode, setAddMode] = useState<AmountMode>('g');
  const [addExpiry, setAddExpiry] = useState('');
  const [minStock, setMinStock] = useState('');
  const [stockAmount, setStockAmount] = useState('');
  const [editOpen, setEditOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .food(id)
      .then((data) => {
        if (!alive) return;
        setFood(data);
        setMinStock(String(data.min_stock ?? 0));
        setConsumeMode(data.grams_per_piece ? 'piece' : 'g');
        setAddMode(data.grams_per_piece ? 'piece' : 'g');
      })
      .catch((err: Error) => alive && setError(err.message));
    return () => {
      alive = false;
    };
  }, [id]);

  function apply(data: FoodWithLots) {
    setFood(data);
    setMinStock(String(data.min_stock ?? 0));
    onChanged();
  }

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

  const switchConsume = (next: AmountMode) => {
    if (!food || next === consumeMode) return;
    const grams = toGrams(consumeAmount, consumeMode, food.grams_per_piece);
    if (Number.isFinite(grams) && grams > 0) setConsumeAmount(gramsToText(grams, next, food.grams_per_piece));
    setConsumeMode(next);
  };

  const switchAdd = (next: AmountMode) => {
    if (!food || next === addMode) return;
    const grams = toGrams(addAmount, addMode, food.grams_per_piece);
    if (Number.isFinite(grams) && grams > 0) setAddAmount(gramsToText(grams, next, food.grams_per_piece));
    setAddMode(next);
  };

  const consume = (grams: number) =>
    run(async () => {
      if (!Number.isFinite(grams) || grams <= 0) {
        throw new Error(consumeMode === 'piece' ? 'Inserisci i pezzi.' : 'Inserisci i grammi.');
      }
      const result = await api.consume(id, grams);
      apply(result);
      setConsumeAmount('');
      setMessage(
        result.missing > 0
          ? `Consumati ${formatAmount(result.consumed)}. Mancavano ${formatAmount(result.missing)}: la dispensa è a zero.`
          : `Consumati ${formatAmount(result.consumed)}.`,
      );
    });

  const addStock = () =>
    run(async () => {
      const grams = toGrams(addAmount, addMode, food?.grams_per_piece ?? null);
      if (!Number.isFinite(grams) || grams <= 0) {
        throw new Error(addMode === 'piece' ? 'Inserisci i pezzi acquistati.' : 'Inserisci i grammi acquistati.');
      }
      const result = await api.addLot({ foodId: id, grams: String(grams), expiresOn: addExpiry || null });
      apply(result);
      setAddAmount('');
      setAddExpiry('');
      setMessage('Acquisto registrato.');
    });

  const correctStock = () =>
    run(async () => {
      const grams = Number(stockAmount.replace(',', '.'));
      if (!Number.isFinite(grams) || grams < 0) throw new Error('Scrivi quanto ne resta.');
      const result = await api.setStock(id, grams);
      apply(result);
      setStockAmount('');
      setMessage(`Scorta impostata a ${formatAmount(grams, food?.unit ?? 'g')}.`);
    });

  const lookup = () =>
    run(async () => {
      const result = await api.lookupFood(id);
      apply(result);
      setMessage('Valori caricati da Open Food Facts. Controllali.');
    });

  const saveMinStock = () =>
    run(async () => {
      const result = await api.updateFood(id, { minStock });
      apply(result);
      setMessage('Soglia aggiornata.');
    });

  const remove = () =>
    run(async () => {
      if (!confirm('Eliminare l\'alimento e i suoi lotti?')) return;
      await api.deleteFood(id);
      onChanged();
      onClose();
    });

  const status = food ? foodStatus(food) : null;

  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-label={food?.name ?? 'Alimento'}>
      <div className="sheet-inner">
        <div className="sheet-head">
          <button type="button" className="btn ghost" onClick={onClose} aria-label="Chiudi">
            ← Indietro
          </button>
          {food && (
            <button type="button" className="btn text small" onClick={() => setEditOpen(true)}>
              Modifica
            </button>
          )}
        </div>

        {error && <p className="notice error">{error}</p>}
        {message && <p className="notice">{message}</p>}
        {!food && !error && <p className="notice">Carico…</p>}

        {food && (
          <>
            <header className="detail-head">
              <h1>{food.name}</h1>
              <p className="muted">
                {food.brand ?? 'Senza marca'}
                {food.barcode ? ` · ${food.barcode}` : ''}
              </p>
              <div className="detail-stock">
                <span className="big">{formatAmount(food.stock_g, food.unit)}</span>
                {status?.label && <span className={`badge ${status.kind}`}>{status.label}</span>}
              </div>
              {formatPieces(food.stock_g, food.grams_per_piece) && (
                <p className="muted small">
                  {formatPieces(food.stock_g, food.grams_per_piece)} · 1 pezzo = {food.grams_per_piece} g
                </p>
              )}
              {food.nearest_expiry && (
                <p className="muted small">Prima scadenza: {formatDate(food.nearest_expiry)}</p>
              )}
            </header>

            <section className="macros">
              <div>
                <strong>{formatMacro(food.kcal)}</strong>
                <span>kcal</span>
              </div>
              <div>
                <strong>{formatMacro(food.protein)}</strong>
                <span>proteine</span>
              </div>
              <div>
                <strong>{formatMacro(food.carbs)}</strong>
                <span>carboidrati</span>
              </div>
              <div>
                <strong>{formatMacro(food.fat)}</strong>
                <span>grassi</span>
              </div>
              <div>
                <strong>{formatMacro(food.fiber)}</strong>
                <span>fibre</span>
              </div>
              <div>
                <strong>{formatMacro(food.salt)}</strong>
                <span>sale</span>
              </div>
            </section>
            <p className="muted small">Valori per 100 {food.unit}.</p>

            {food.barcode && (
              <button
                type="button"
                className={food.kcal === null ? 'btn tonal wide' : 'btn text small'}
                disabled={busy}
                onClick={lookup}
              >
                {food.kcal === null ? 'Cerca i valori online (barcode)' : 'Aggiorna valori da Open Food Facts'}
              </button>
            )}

            {food.micros && Object.keys(food.micros).length > 0 && (
              <section className="block">
                <h2>Micronutrienti</h2>
                <ul className="plain">
                  {Object.entries(food.micros).map(([key, value]) => (
                    <li key={key}>
                      <span>{MICRO_LABELS[key] ?? key}</span>
                      <span className="muted">{formatMicro(value)}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section className="block">
              <h2>Consuma</h2>
              <div className="inline">
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder={consumeMode === 'piece' ? 'Pezzi' : `Grammi (${food.unit})`}
                  value={consumeAmount}
                  onChange={(event) => setConsumeAmount(event.target.value)}
                  aria-label={consumeMode === 'piece' ? 'Pezzi da consumare' : 'Grammi da consumare'}
                />
                <button
                  type="button"
                  className="btn primary"
                  disabled={busy}
                  onClick={() => consume(toGrams(consumeAmount, consumeMode, food.grams_per_piece))}
                >
                  Consuma
                </button>
              </div>
              {food.grams_per_piece ? (
                <>
                  <div className="amount-row">
                    <div className="segmented mini">
                      <button type="button" className={consumeMode === 'piece' ? 'active' : ''} onClick={() => switchConsume('piece')}>
                        pezzi
                      </button>
                      <button type="button" className={consumeMode === 'g' ? 'active' : ''} onClick={() => switchConsume('g')}>
                        g
                      </button>
                    </div>
                    <span className="muted small">1 pezzo = {food.grams_per_piece} g</span>
                  </div>
                  <div className="chips">
                    {[0.5, 1, 2].map((pieces) => (
                      <button key={pieces} type="button" className="chip" disabled={busy} onClick={() => consume(pieces * (food.grams_per_piece ?? 0))}>
                        {pieces} {pieces === 1 ? 'pezzo' : 'pezzi'} · {formatAmount(pieces * (food.grams_per_piece ?? 0))}
                      </button>
                    ))}
                  </div>
                </>
              ) : null}
            </section>

            <section className="block">
              <h2>Rettifica scorta</h2>
              <p className="muted small">
                Se il prodotto è già aperto o ne hai usato una parte, scrivi quanto ne resta.
                La scorta diventa quel numero e le scadenze dei lotti vecchi si perdono.
              </p>
              <div className="inline">
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder={`Quanto ne resta (${food.unit})`}
                  value={stockAmount}
                  onChange={(event) => setStockAmount(event.target.value)}
                  aria-label="Quantità rimasta"
                />
                <button type="button" className="btn" disabled={busy} onClick={correctStock}>
                  Rettifica
                </button>
              </div>
            </section>

            <section className="block">
              <h2>Nuovo acquisto</h2>
              <div className="grid2">
                <label>
                  {addMode === 'piece' ? 'Pezzi' : `Quantità (${food.unit})`}
                  <input
                    type="text"
                    inputMode="decimal"
                    value={addAmount}
                    onChange={(event) => setAddAmount(event.target.value)}
                    placeholder={addMode === 'piece' ? 'es. 6' : 'es. 500'}
                  />
                </label>
                <label>
                  Scadenza
                  <input type="date" value={addExpiry} onChange={(event) => setAddExpiry(event.target.value)} />
                </label>
              </div>
              {food.grams_per_piece ? (
                <div className="amount-row">
                  <div className="segmented mini">
                    <button type="button" className={addMode === 'piece' ? 'active' : ''} onClick={() => switchAdd('piece')}>
                      pezzi
                    </button>
                    <button type="button" className={addMode === 'g' ? 'active' : ''} onClick={() => switchAdd('g')}>
                      g
                    </button>
                  </div>
                  <span className="muted small">1 pezzo = {food.grams_per_piece} g</span>
                </div>
              ) : null}
              <button type="button" className="btn wide" disabled={busy} onClick={addStock}>
                Aggiungi
              </button>
            </section>

            <section className="block">
              <h2>Soglia minima</h2>
              <div className="inline">
                <input
                  type="text"
                  inputMode="decimal"
                  value={minStock}
                  onChange={(event) => setMinStock(event.target.value)}
                  aria-label={`Scorta minima in ${food.unit}`}
                />
                <button type="button" className="btn" disabled={busy} onClick={saveMinStock}>
                  Salva
                </button>
              </div>
              <p className="muted small">Quando scendi sotto questa soglia, l'alimento va in lista della spesa.</p>
            </section>

            <section className="block">
              <h2>Lotti</h2>
              {food.lots.length === 0 && <p className="muted">Nessun lotto in dispensa.</p>}
              <ul className="plain lots">
                {food.lots.map((lot) => (
                  <li key={lot.id}>
                    <span>{formatAmount(lot.grams, food.unit)}</span>
                    <span className="muted small">{lot.expires_on ? `scade ${formatDate(lot.expires_on)}` : 'senza scadenza'}</span>
                    <button
                      type="button"
                      className="btn ghost danger"
                      disabled={busy}
                      onClick={() =>
                        run(async () => {
                          apply(await api.deleteLot(lot.id));
                          setMessage('Lotto eliminato.');
                        })
                      }
                    >
                      Elimina
                    </button>
                  </li>
                ))}
              </ul>
            </section>

            <button type="button" className="btn ghost danger wide" disabled={busy} onClick={remove}>
              Elimina alimento
            </button>

            {editOpen && (
              <EditFood
                food={food}
                onClose={() => setEditOpen(false)}
                onSaved={(updated) => {
                  apply(updated);
                  setEditOpen(false);
                  setMessage('Alimento aggiornato.');
                }}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}
