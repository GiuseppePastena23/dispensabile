import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api } from './api';
import ChooseFoods from './ChooseFoods';
import { formatAmount, toGrams, type AmountMode } from './format';
import type { ShoppingItem, ShoppingList } from './types';

type Props = {
  version: number;
  onChanged: () => void;
};

function reason(item: ShoppingItem): string {
  if (item.origin === 'manual') return 'scritta a mano';
  if (item.origin === 'chosen') return 'scelto da te';
  if (item.origin === 'menu') return 'dal menu';
  if (item.origin === 'low') return 'sotto la soglia';
  const days = item.days_to_expiry;
  if (days === null) return 'in scadenza';
  if (days < 0) return 'scaduto';
  if (days === 0) return 'scade oggi';
  return `scade tra ${days} g`;
}

export default function Shopping({ version, onChanged }: Props) {
  const [data, setData] = useState<ShoppingList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [openId, setOpenId] = useState<number | null>(null);
  const [grams, setGrams] = useState('');
  const [expiry, setExpiry] = useState('');
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [buyMode, setBuyMode] = useState<AmountMode>('g');

  const load = useCallback(async () => {
    setData(await api.shopping());
  }, []);

  useEffect(() => {
    let alive = true;
    load().catch((err: Error) => alive && setError(err.message));
    // Se la lista si ricarica, l'avviso "sei offline" non serve più.
    setMessage((current) => (current?.startsWith('Sei offline') ? null : current));
    return () => {
      alive = false;
    };
  }, [load, version]);

  function open(item: ShoppingItem) {
    setOpenId(item.id);
    setGrams(item.suggested_g > 0 ? String(item.suggested_g) : '');
    setExpiry('');
    setBuyMode('g');
    setError(null);
    setMessage(null);
  }

  async function add(event: FormEvent) {
    event.preventDefault();
    const name = draft.trim();
    if (!name) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api.addShoppingItem({ name });
      setData(result);
      setDraft('');
      setMessage(result.added ? `Aggiunto: ${name}.` : `${name} era già in lista.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // Manda la lista come testo, per esempio su WhatsApp.
  async function shareList() {
    const items = data?.items ?? [];
    if (items.length === 0) return;

    const text = items
      .map((item) => `- ${item.name}${item.suggested_g > 0 ? ` (${formatAmount(item.suggested_g, item.unit)})` : ''}`)
      .join('\n');
    const message = `Lista spesa\n${text}`;

    try {
      if (navigator.share) {
        await navigator.share({ title: 'Lista spesa', text: message });
        setMessage('Lista condivisa.');
        return;
      }
      await navigator.clipboard.writeText(message);
      setMessage('Lista copiata. Incollala dove vuoi.');
    } catch {
      setError('Non riesco a copiare la lista.');
    }
  }

  async function remove(item: ShoppingItem) {
    setBusy(true);
    setError(null);
    try {
      setData(await api.removeShoppingItem(item.id));
      onChanged();
      setMessage(`Tolto dalla lista: ${item.name}.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function buy(item: ShoppingItem) {
    setBusy(true);
    setError(null);
    // Con i pezzi devo convertire: la dispensa salva sempre grammi.
    const amount = item.food_id ? toGrams(grams, buyMode, item.grams_per_piece) : 0;
    if (item.food_id && !(amount > 0)) {
      setError(buyMode === 'piece' ? 'Scrivi quanti pezzi hai comprato' : 'Scrivi i grammi comprati');
      setBusy(false);
      return;
    }

    try {
      const result = await api.buyShoppingItem(item.id, item.food_id ? { grams: amount, expiresOn: expiry || null } : {});
      setData(result);
      setOpenId(null);
      setMessage(
        result.bought.grams
          ? `Acquisto registrato: ${formatAmount(result.bought.grams, result.bought.unit ?? 'g')} di ${result.bought.name}.`
          : `Tolto dalla lista: ${result.bought.name}.`,
      );
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <p className="eyebrow">Da comprare</p>
          <h1>Spesa</h1>
        </div>
        <div className="counts">
          <div className="count">
            <strong>{data ? data.counts.total : '—'}</strong>
            <span>voci</span>
          </div>
        </div>
      </header>

      <form className="shop-add" onSubmit={add}>
        <input
          type="text"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Scrivi una cosa da comprare"
          aria-label="Cosa devi comprare"
        />
        <button type="submit" className="btn primary" disabled={busy || !draft.trim()}>
          Aggiungi
        </button>
      </form>

      <div className="inline">
        <button type="button" className="btn wide" onClick={() => setPicking(true)}>
          Scegli dall'elenco degli alimenti
        </button>
        {data && data.items.length > 0 && (
          <button type="button" className="btn tonal" onClick={shareList}>
            Condividi
          </button>
        )}
      </div>

      {error && <p className="notice error">{error}</p>}
      {message && <p className="notice">{message}</p>}

      {!data && !error && <p className="notice">Carico la lista…</p>}

      {data && data.items.length === 0 && (
        <div className="empty">
          <h2>La lista è vuota</h2>
          <p>Si riempie da sola quando un alimento scende sotto la soglia minima o si avvicina alla scadenza. Puoi anche scrivere una cosa a mano.</p>
        </div>
      )}

      <ul className="list">
        {(data?.items ?? []).map((item) => (
          <li key={item.id} className="shop-item">
            <div className="shop-head">
              <div className="card-title">
                <span className="card-name">{item.name}</span>
                {item.food_id !== null ? (
                  <span className="muted small">
                    In dispensa: {formatAmount(item.stock_g, item.unit)}
                    {item.min_stock > 0 ? ` · soglia ${formatAmount(item.min_stock, item.unit)}` : ''}
                  </span>
                ) : (
                  <span className="muted small">Non è in dispensa</span>
                )}
              </div>
              <span
                className={`badge ${
                  item.origin === 'manual' || item.origin === 'chosen' || item.origin === 'menu'
                    ? 'manual'
                    : item.origin === 'low'
                      ? 'low'
                      : 'soon'
                }`}
              >
                {reason(item)}
              </span>
            </div>

            {item.food_id === null ? (
              <button type="button" className="btn wide" disabled={busy} onClick={() => buy(item)}>
                ✓ Comprato
              </button>
            ) : openId === item.id ? (
              <div className="shop-form">
                {item.grams_per_piece ? (
                  <div className="amount-row">
                    <div className="segmented mini">
                      <button type="button" className={buyMode === 'g' ? 'active' : ''} onClick={() => setBuyMode('g')}>
                        g
                      </button>
                      <button
                        type="button"
                        className={buyMode === 'piece' ? 'active' : ''}
                        onClick={() => setBuyMode('piece')}
                      >
                        pezzi
                      </button>
                    </div>
                    <span className="muted small">1 pezzo = {item.grams_per_piece} g</span>
                  </div>
                ) : null}
                <div className="grid2">
                  <label>
                    {buyMode === 'piece' ? 'Pezzi comprati' : `Quantità (${item.unit})`}
                    <input
                      type="text"
                      inputMode="decimal"
                      value={grams}
                      onChange={(event) => setGrams(event.target.value)}
                      placeholder={buyMode === 'piece' ? 'es. 2' : 'es. 500'}
                    />
                  </label>
                  <label>
                    Scadenza
                    <input type="date" value={expiry} onChange={(event) => setExpiry(event.target.value)} />
                  </label>
                </div>
                <div className="inline">
                  <button type="button" className="btn primary wide" disabled={busy} onClick={() => buy(item)}>
                    {busy ? 'Salvo…' : 'Registra acquisto'}
                  </button>
                  <button type="button" className="btn" disabled={busy} onClick={() => setOpenId(null)}>
                    Annulla
                  </button>
                </div>
              </div>
            ) : (
              <div className="inline">
                <button type="button" className="btn wide" onClick={() => open(item)}>
                  ✓ Comprato
                </button>
                {(item.origin === 'chosen' || item.origin === 'menu') && (
                  <button type="button" className="btn ghost" disabled={busy} onClick={() => remove(item)}>
                    Togli
                  </button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>

      {data && data.items.length > 0 && (
        <p className="muted small">
          Le voci della dispensa escono da sole quando compri l'alimento. Le voci scritte a mano le togli con la spunta.
        </p>
      )}

      {picking && (
        <ChooseFoods
          inList={(data?.items ?? []).filter((item) => item.food_id !== null).map((item) => item.food_id as number)}
          onAdd={(result) => {
            setData(result);
            onChanged();
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </div>
  );
}
