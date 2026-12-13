import { useEffect, useMemo, useState } from 'react';
import { api } from './api';
import { foodStatus, formatAmount, formatMacro, formatPieces } from './format';
import type { Food } from './types';

type Props = {
  version: number;
  onOpen: (id: number) => void;
};

type Filter = 'all' | 'low' | 'expiring';
type View = 'stock' | 'archive';
type Sort = 'name' | 'expiry';

export default function Pantry({ version, onOpen }: Props) {
  const [foods, setFoods] = useState<Food[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [view, setView] = useState<View>('stock');
  const [sort, setSort] = useState<Sort>('name');

  useEffect(() => {
    let alive = true;
    api
      .foods()
      .then((list) => alive && setFoods(list))
      .catch((err: Error) => alive && setError(err.message));
    return () => {
      alive = false;
    };
  }, [version]);

  // In dispensa compaiono solo gli alimenti che hai davvero, più quelli sotto la soglia minima.
  const items = useMemo(
    () => (foods ?? []).filter((food) => food.stock_g > 0 || (food.min_stock > 0 && food.stock_g <= food.min_stock)),
    [foods],
  );

  // Archivio: alimenti già creati ma con scorta a zero.
  const archive = useMemo(() => (foods ?? []).filter((food) => food.stock_g <= 0), [foods]);
  const source = view === 'stock' ? items : archive;

  const visible = useMemo(() => {
    const search = query.trim().toLowerCase();
    const filtered = source.filter((food) => {
      if (view === 'stock') {
        const status = foodStatus(food);
        if (filter === 'low' && !(status.kind === 'low' || status.kind === 'out')) return false;
        if (filter === 'expiring' && status.kind !== 'soon' && status.kind !== 'expired') return false;
      }
      if (!search) return true;
      return `${food.name} ${food.brand ?? ''}`.toLowerCase().includes(search);
    });

    // Chi scade prima sta davanti. Chi non ha scadenza va in fondo.
    return filtered.sort((a, b) => {
      if (sort === 'expiry') {
        const first = a.days_to_expiry;
        const second = b.days_to_expiry;
        if (first === null && second !== null) return 1;
        if (first !== null && second === null) return -1;
        if (first !== null && second !== null && first !== second) return first - second;
      }
      return a.name.localeCompare(b.name, 'it');
    });
  }, [source, query, filter, view, sort]);

  const lowCount = items.filter((food) => {
    const kind = foodStatus(food).kind;
    return kind === 'low' || kind === 'out';
  }).length;

  const expiringCount = items.filter((food) => {
    const kind = foodStatus(food).kind;
    return kind === 'soon' || kind === 'expired';
  }).length;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <p className="eyebrow">La mia casa</p>
          <h1>Dispensa</h1>
        </div>
        <div className="counts">
          <div className="count">
            <strong>{foods ? source.length : '—'}</strong>
            <span>{view === 'stock' ? 'alimenti' : 'in archivio'}</span>
          </div>
        </div>
      </header>

      <div className="segmented">
        <button type="button" className={view === 'stock' ? 'active' : ''} onClick={() => setView('stock')}>
          In dispensa
        </button>
        <button type="button" className={view === 'archive' ? 'active' : ''} onClick={() => setView('archive')}>
          Archivio
        </button>
      </div>

      {view === 'stock' && foods && items.length > 0 && (
        <section className="summary">
          <button type="button" className={`summary-item ${filter === 'low' ? 'selected' : ''}`} onClick={() => setFilter(filter === 'low' ? 'all' : 'low')}>
            <span className="summary-value">{lowCount}</span>
            <span className="summary-label">da comprare</span>
          </button>
          <button type="button" className={`summary-item ${filter === 'expiring' ? 'selected' : ''}`} onClick={() => setFilter(filter === 'expiring' ? 'all' : 'expiring')}>
            <span className="summary-value">{expiringCount}</span>
            <span className="summary-label">in scadenza</span>
          </button>
        </section>
      )}

      {view === 'stock' && source.length > 1 && (
        <div className="amount-row">
          <div className="segmented mini">
            <button type="button" className={sort === 'name' ? 'active' : ''} onClick={() => setSort('name')}>
              Nome
            </button>
            <button type="button" className={sort === 'expiry' ? 'active' : ''} onClick={() => setSort('expiry')}>
              Scadenza
            </button>
          </div>
          <span className="muted small">ordina per</span>
        </div>
      )}

      <div className="search">
        <input
          type="search"
          placeholder="Cerca un alimento"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="Cerca un alimento"
        />
        {query && (
          <button type="button" className="search-clear" onClick={() => setQuery('')} aria-label="Cancella la ricerca">
            ✕
          </button>
        )}
      </div>

      {error && <p className="notice error">{error}</p>}

      {!foods && !error && <p className="notice">Carico la dispensa…</p>}

      {foods && view === 'stock' && items.length === 0 && (
        <div className="empty">
          <h2>La dispensa è vuota</h2>
          <p>Registra il primo acquisto: scansiona il barcode o inserisci l'alimento a mano.</p>
        </div>
      )}

      {foods && view === 'archive' && archive.length === 0 && (
        <div className="empty">
          <h2>Archivio vuoto</h2>
          <p>Qui finiscono gli alimenti che hai finito. Restano salvati con i loro valori.</p>
        </div>
      )}

      {foods && source.length > 0 && visible.length === 0 && (
        <p className="notice">Nessun alimento con questa ricerca.</p>
      )}

      <ul className="list">
        {visible.map((food) => {
          const status = foodStatus(food);
          const ratio = food.min_stock > 0 ? Math.min(1, food.stock_g / (food.min_stock * 2)) : null;
          const pieces = formatPieces(food.stock_g, food.grams_per_piece);

          return (
            <li key={food.id}>
              <button type="button" className="card" onClick={() => onOpen(food.id)}>
                <div className="card-head">
                  <div className="card-title">
                    <span className="card-name">{food.name}</span>
                    {food.brand && <span className="muted small">{food.brand}</span>}
                  </div>
                  {view === 'stock' && status.label && <span className={`badge ${status.kind}`}>{status.label}</span>}
                </div>

                <div className="card-foot">
                  <span className="stock">
                    {formatAmount(food.stock_g, food.unit)}
                    {pieces ? <span className="muted small"> · {pieces}</span> : null}
                  </span>
                  <span className="muted small">
                    {food.kcal !== null ? `${formatMacro(food.kcal)} kcal / 100 ${food.unit}` : 'valori da inserire'}
                  </span>
                </div>

                {view === 'stock' && ratio !== null && (
                  <div className="bar" aria-hidden="true">
                    <span className={status.kind === 'low' || status.kind === 'out' ? 'fill low' : 'fill'} style={{ width: `${Math.max(4, ratio * 100)}%` }} />
                  </div>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
