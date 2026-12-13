import { useCallback, useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import Scanner from './Scanner';
import { api } from './api';
import { formatAmount, toGrams, type AmountMode } from './format';
import { parseLabel } from './label';
import type { BarcodeResult, Food } from './types';

type Props = {
  onDone: (id?: number) => void;
};

type Mode = 'new' | 'restock';

type FormState = {
  name: string;
  brand: string;
  barcode: string;
  unit: string;
  gramsPerPiece: string;
  kcal: string;
  protein: string;
  carbs: string;
  sugars: string;
  fat: string;
  saturatedFat: string;
  fiber: string;
  salt: string;
  minStock: string;
  grams: string;
  expiresOn: string;
};

const emptyForm: FormState = {
  name: '', brand: '', barcode: '', unit: 'g', gramsPerPiece: '',
  kcal: '', protein: '', carbs: '', sugars: '', fat: '', saturatedFat: '', fiber: '', salt: '',
  minStock: '', grams: '', expiresOn: '',
};

export default function AddFood({ onDone }: Props) {
  const [mode, setMode] = useState<Mode>('new');
  const [form, setForm] = useState<FormState>(emptyForm);
  const [fromBarcode, setFromBarcode] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [codeInput, setCodeInput] = useState('');
  const [nameQuery, setNameQuery] = useState('');
  const [results, setResults] = useState<BarcodeResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [micros, setMicros] = useState<Record<string, number> | null>(null);
  const [valuesOpen, setValuesOpen] = useState(false);
  const [reading, setReading] = useState(false);
  const [purchaseMode, setPurchaseMode] = useState<AmountMode>('g');

  const [foods, setFoods] = useState<Food[]>([]);
  const [restockQuery, setRestockQuery] = useState('');
  const [restockFood, setRestockFood] = useState<Food | null>(null);
  const [restockGrams, setRestockGrams] = useState('');
  const [restockMode, setRestockMode] = useState<AmountMode>('g');
  const [restockPieceWeight, setRestockPieceWeight] = useState('');
  const [restockExpiry, setRestockExpiry] = useState('');

  useEffect(() => {
    api.foods().then(setFoods).catch(() => setFoods([]));
  }, []);

  const set = (key: keyof FormState) => (event: ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((current) => ({ ...current, [key]: event.target.value }));

  const applyBarcode = useCallback((result: BarcodeResult) => {
    setFromBarcode(result.found);
    if (result.existingId) {
      const existing = foods.find((food) => food.id === result.existingId);
      setCodeInput(result.barcode ?? '');

      // Se la scorta è zero, l'alimento è solo in archivio: passo all'acquisto.
      if (existing && existing.stock_g <= 0) {
        setMode('restock');
        setRestockFood(existing);
        setRestockMode('g');
        setRestockPieceWeight('');
        setInfo(`"${existing.name}" è in archivio ma non in dispensa. Scrivi la quantità comprata.`);
        return;
      }

      setInfo(`"${existing?.name ?? 'Prodotto'}" è già in dispensa. Registra solo l'acquisto.`);
      return;
    }

    if (!result.found) {
      setInfo(`Prodotto non trovato su Open Food Facts. Inserisci i valori a mano.`);
      setForm((current) => ({ ...current, barcode: result.barcode ?? current.barcode }));
      return;
    }

    const per100g = result.per100g ?? ({} as BarcodeResult['per100g']);
    setMicros(result.micros && Object.keys(result.micros).length > 0 ? result.micros : null);
    setForm((current) => ({
      ...current,
      name: result.name || current.name,
      brand: result.brand ?? current.brand,
      barcode: result.barcode ?? current.barcode,
      kcal: per100g?.kcal != null ? String(per100g.kcal) : '',
      protein: per100g?.protein != null ? String(per100g.protein) : '',
      carbs: per100g?.carbs != null ? String(per100g.carbs) : '',
      sugars: per100g?.sugars != null ? String(per100g.sugars) : '',
      fat: per100g?.fat != null ? String(per100g.fat) : '',
      saturatedFat: per100g?.saturatedFat != null ? String(per100g.saturatedFat) : '',
      fiber: per100g?.fiber != null ? String(per100g.fiber) : '',
      salt: per100g?.salt != null ? String(per100g.salt) : '',
      // La confezione dice quanto pesa il prodotto: la uso come quantità comprata.
      grams: result.packageGrams ? String(result.packageGrams) : current.grams,
    }));
    setValuesOpen(true);
    setInfo(
      result.packageGrams
        ? `Valori trovati su Open Food Facts. Confezione da ${result.packageGrams} g, già messa nella quantità. Controlla prima di salvare.`
        : 'Valori trovati su Open Food Facts. Controllali e completa l\'acquisto.',
    );
  }, [foods]);

  // Cerca per nome su Open Food Facts, per chi non ha il barcode.
  async function searchName() {
    const term = nameQuery.trim();
    if (term.length < 3) {
      setError('Scrivi almeno 3 lettere.');
      return;
    }
    setSearching(true);
    setError(null);
    setResults([]);
    try {
      const found = await api.searchProducts(term);
      if (!found.found) {
        setInfo(found.error ?? 'Nessun prodotto trovato. Scrivi i valori a mano.');
        return;
      }
      setResults(found.results);
      setInfo(`${found.results.length} prodotti trovati. Tocca "Usa" per riempire i valori.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSearching(false);
    }
  }

  async function lookup(code: string) {
    const clean = code.replace(/\D/g, '');
    if (clean.length < 6) {
      setError('Il codice deve avere almeno 6 cifre.');
      return;
    }
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      applyBarcode(await api.barcode(clean));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // Rimpicciolisce la foto e la converte in JPEG: il telefono la legge meglio.
  async function toOcrImage(file: File): Promise<Blob> {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();

      const max = 1600;
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      const context = canvas.getContext('2d');
      if (!context) return file;

      context.drawImage(img, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', 0.9),
      );
      return blob ?? file;
    } catch {
      // Formato non leggibile dal browser: provo il file originale.
      return file;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // Legge la foto della tabella nutrizionale e riempie i campi.
  async function readLabel(file: File) {
    setReading(true);
    setError(null);
    setInfo('Leggo la tabella…');
    try {
      const { createWorker } = await import('tesseract.js');
      const worker = await createWorker('ita');
      const { data } = await worker.recognize(await toOcrImage(file));
      await worker.terminate();

      const values = parseLabel(data.text);
      const count = Object.keys(values).length;
      if (count === 0) {
        setInfo(null);
        setError('Non trovo i valori nella foto. Inquadra solo la tabella o scrivili a mano.');
        return;
      }

      setForm((current) => ({
        ...current,
        kcal: values.kcal !== undefined ? String(values.kcal) : current.kcal,
        protein: values.protein !== undefined ? String(values.protein) : current.protein,
        carbs: values.carbs !== undefined ? String(values.carbs) : current.carbs,
        sugars: values.sugars !== undefined ? String(values.sugars) : current.sugars,
        fat: values.fat !== undefined ? String(values.fat) : current.fat,
        saturatedFat: values.saturatedFat !== undefined ? String(values.saturatedFat) : current.saturatedFat,
        fiber: values.fiber !== undefined ? String(values.fiber) : current.fiber,
        salt: values.salt !== undefined ? String(values.salt) : current.salt,
      }));
      setValuesOpen(true);
      setInfo(`Letti ${count} valori dalla foto. Controllali prima di salvare.`);
    } catch {
      setInfo(null);
      setError('Non riesco a leggere la foto. Riprova o inserisci i valori a mano.');
    } finally {
      setReading(false);
    }
  }

  async function saveNew(event: FormEvent) {
    event.preventDefault();
    if (!form.name.trim()) {
      setError('Il nome è obbligatorio.');
      return;
    }

    const pieceWeight = Number(form.gramsPerPiece.replace(',', '.')) || null;
    const counted = form.unit === 'pz' || purchaseMode === 'piece';

    if (counted && !pieceWeight) {
      setError('Scrivi quanto pesa un pezzo.');
      return;
    }

    const purchaseGrams = form.grams ? toGrams(form.grams, counted ? 'piece' : 'g', pieceWeight) : null;

    if (form.grams && (!Number.isFinite(purchaseGrams) || (purchaseGrams ?? 0) <= 0)) {
      setError(purchaseMode === 'piece' ? 'Inserisci i pezzi acquistati.' : 'Inserisci i grammi acquistati.');
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const created = await api.createFood({
        name: form.name,
        brand: form.brand,
        barcode: form.barcode,
        // Con "pezzi" la dispensa salva sempre grammi.
        unit: form.unit === 'pz' ? 'g' : form.unit,
        gramsPerPiece: form.gramsPerPiece,
        kcal: form.kcal,
        protein: form.protein,
        carbs: form.carbs,
        sugars: form.sugars,
        fat: form.fat,
        saturatedFat: form.saturatedFat,
        fiber: form.fiber,
        salt: form.salt,
        minStock: form.minStock,
        micros,
        source: fromBarcode ? 'openfoodfacts' : 'manual',
        purchase: purchaseGrams ? { grams: String(purchaseGrams), expiresOn: form.expiresOn || null } : null,
      });
      onDone(created.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveRestock(event: FormEvent) {
    event.preventDefault();
    if (!restockFood) {
      setError('Scegli l\'alimento.');
      return;
    }
    const pieceWeight =
      Number((restockPieceWeight || '').replace(',', '.')) || restockFood.grams_per_piece || 0;

    if (restockMode === 'piece' && pieceWeight <= 0) {
      setError('Scrivi quanto pesa un pezzo.');
      return;
    }

    const grams = toGrams(restockGrams, restockMode, pieceWeight);
    if (!Number.isFinite(grams) || grams <= 0) {
      setError(restockMode === 'piece' ? 'Inserisci i pezzi acquistati.' : 'Inserisci i grammi acquistati.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // Se il peso del pezzo è nuovo, lo salvo sull'alimento.
      if (restockMode === 'piece' && pieceWeight !== restockFood.grams_per_piece) {
        await api.updateFood(restockFood.id, { gramsPerPiece: String(pieceWeight) });
      }

      const updated = await api.addLot({
        foodId: restockFood.id,
        grams: String(grams),
        expiresOn: restockExpiry || null,
      });
      onDone(updated.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const restockMatches = useMemo(() => {
    const search = restockQuery.trim().toLowerCase();
    if (!search) return foods.slice(0, 6);
    return foods.filter((food) => food.name.toLowerCase().includes(search)).slice(0, 8);
  }, [foods, restockQuery]);

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <p className="eyebrow">Aggiungi</p>
          <h1>Acquisto</h1>
        </div>
        <button type="button" className="btn ghost small" onClick={() => onDone()}>
          Chiudi
        </button>
      </header>

      <div className="segmented">
        <button type="button" className={mode === 'new' ? 'active' : ''} onClick={() => setMode('new')}>
          Nuovo alimento
        </button>
        <button type="button" className={mode === 'restock' ? 'active' : ''} onClick={() => setMode('restock')}>
          Già in dispensa
        </button>
      </div>

      {error && <p className="notice error">{error}</p>}
      {info && <p className="notice">{info}</p>}

      {mode === 'new' ? (
        <>
          <section className="scan">
            <div className="inline">
              <button type="button" className="btn primary wide" onClick={() => setScanning(true)}>
                Scansiona barcode
              </button>
              <label className="btn tonal wide">
                {reading ? 'Leggo…' : 'Foto tabella'}
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  hidden
                  disabled={reading}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) readLabel(file);
                    event.target.value = '';
                  }}
                />
              </label>
            </div>
            <div className="inline">
              <input
                type="text"
                inputMode="numeric"
                placeholder="oppure inserisci il codice"
                value={codeInput}
                onChange={(event) => setCodeInput(event.target.value)}
                aria-label="Codice a barre"
              />
              <button type="button" className="btn" onClick={() => lookup(codeInput)} disabled={busy}>
                Cerca
              </button>
            </div>
            <div className="inline">
              <input
                type="search"
                placeholder="oppure cerca per nome"
                value={nameQuery}
                onChange={(event) => setNameQuery(event.target.value)}
                aria-label="Cerca un prodotto per nome"
              />
              <button type="button" className="btn" onClick={searchName} disabled={busy || searching}>
                {searching ? 'Cerco…' : 'Cerca'}
              </button>
            </div>

            {results.length > 0 && (
              <ul className="list">
                {results.map((result, index) => (
                  <li key={`${result.barcode ?? 'x'}-${index}`} className="shop-item">
                    <div className="shop-head">
                      <div className="card-title">
                        <span className="card-name">{result.name}</span>
                        <span className="muted small">
                          {result.brand ?? 'Senza marca'}
                          {result.per100g?.kcal != null ? ` · ${Math.round(result.per100g.kcal)} kcal / 100 g` : ''}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="btn small tonal"
                        onClick={() => {
                          applyBarcode(result);
                          setResults([]);
                        }}
                      >
                        Usa
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <form onSubmit={saveNew} className="form">
            <h2>Prodotto</h2>
            <label>
              Nome
              <input type="text" value={form.name} onChange={set('name')} placeholder="Yogurt greco" required />
            </label>
            <div className="grid2">
              <label>
                Marca
                <input type="text" value={form.brand} onChange={set('brand')} placeholder="Facoltativa" />
              </label>
              <label>
                Barcode
                <input type="text" inputMode="numeric" value={form.barcode} onChange={set('barcode')} placeholder="Facoltativo" />
              </label>
            </div>
            <div className={form.unit === 'pz' ? 'grid2' : ''}>
              <label>
                Unità
                <select
                  value={form.unit}
                  onChange={(event) => {
                    const value = event.target.value;
                    setForm((current) => ({ ...current, unit: value }));
                    if (value === 'pz') setPurchaseMode('piece');
                  }}
                >
                  <option value="g">grammi (g)</option>
                  <option value="ml">millilitri (ml)</option>
                  <option value="pz">pezzi (pcs)</option>
                </select>
              </label>
              {form.unit === 'pz' && (
                <label>
                  Un pezzo pesa (g)
                  <input type="text" inputMode="decimal" value={form.gramsPerPiece} onChange={set('gramsPerPiece')} placeholder="es. 120" />
                </label>
              )}
            </div>

            <details className="panel details-inline" open={valuesOpen} onToggle={(event) => setValuesOpen(event.currentTarget.open)}>
              <summary>
                Valori per 100 {form.unit === 'pz' ? 'g' : form.unit}
                <span className="spacer" />
                <span className="muted small">facoltativo</span>
              </summary>
              <div className="panel-body">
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
              </div>
            </details>

            <h2>Acquisto</h2>
            <div className="grid2">
              <label>
                {form.unit === 'pz' || purchaseMode === 'piece'
                  ? 'Pezzi in dispensa'
                  : `Quanto ne hai adesso (${form.unit})`}
                <input
                  type="text"
                  inputMode="decimal"
                  value={form.grams}
                  onChange={set('grams')}
                  placeholder={form.unit === 'pz' || purchaseMode === 'piece' ? 'es. 6' : 'es. 500'}
                />
              </label>
              <label>
                Scadenza
                <input type="date" value={form.expiresOn} onChange={set('expiresOn')} />
              </label>
            </div>

            <p className="muted small">
              Scrivi quello che hai davvero. Se la confezione è già aperta, metti quello che resta.
            </p>

            {form.unit === 'pz' ? (
              <p className="muted small">
                {Number(form.gramsPerPiece.replace(',', '.')) > 0
                  ? `Quantità in pezzi · 1 pezzo = ${form.gramsPerPiece} g`
                  : 'Scrivi quanto pesa un pezzo, così la dispensa può calcolare i grammi.'}
              </p>
            ) : (
              <div className="amount-row">
                <div className="segmented mini">
                  <button type="button" className={purchaseMode === 'g' ? 'active' : ''} onClick={() => setPurchaseMode('g')}>
                    g
                  </button>
                  <button type="button" className={purchaseMode === 'piece' ? 'active' : ''} onClick={() => setPurchaseMode('piece')}>
                    pcs
                  </button>
                </div>
                <span className="muted small">
                  {Number(form.gramsPerPiece.replace(',', '.')) > 0
                    ? `1 pezzo = ${form.gramsPerPiece} g`
                    : 'Conta questo alimento a pezzi'}
                </span>
              </div>
            )}

            {form.unit !== 'pz' && purchaseMode === 'piece' && !(Number(form.gramsPerPiece.replace(',', '.')) > 0) && (
              <label>
                Quanto pesa un pezzo? (g)
                <input
                  type="text"
                  inputMode="decimal"
                  value={form.gramsPerPiece}
                  onChange={set('gramsPerPiece')}
                  placeholder="es. 120"
                />
              </label>
            )}
            <label>
              Scorta minima ({form.unit === 'pz' ? 'g' : form.unit})
              <input type="text" inputMode="decimal" value={form.minStock} onChange={set('minStock')} placeholder="Sotto questa soglia finisce nella spesa" />
            </label>

            <button type="submit" className="btn primary wide" disabled={busy}>
              {busy ? 'Salvo…' : 'Salva in dispensa'}
            </button>
          </form>
        </>
      ) : (
        <form onSubmit={saveRestock} className="form">
          <h2>Quale alimento?</h2>
          {restockFood ? (
            <div className="picked">
              <div>
                <strong>{restockFood.name}</strong>
                <span className="muted small">In dispensa: {formatAmount(restockFood.stock_g, restockFood.unit)}</span>
              </div>
              <button type="button" className="btn ghost" onClick={() => setRestockFood(null)}>
                Cambia
              </button>
            </div>
          ) : (
            <>
              <input
                type="search"
                placeholder="Cerca nella dispensa"
                value={restockQuery}
                onChange={(event) => setRestockQuery(event.target.value)}
                aria-label="Cerca nella dispensa"
              />
              <ul className="pick-list">
                {restockMatches.map((food) => (
                  <li key={food.id}>
                    <button
                      type="button"
                      className="pick"
                      onClick={() => {
                        setRestockFood(food);
                        setRestockMode('g');
                        setRestockPieceWeight('');
                      }}
                    >
                      <span>{food.name}</span>
                      <span className="muted small">{formatAmount(food.stock_g, food.unit)}</span>
                    </button>
                  </li>
                ))}
                {restockMatches.length === 0 && <li className="muted">Nessun alimento. Creane uno nuovo.</li>}
              </ul>
            </>
          )}

          {restockFood && (
            <>
              {restockFood.barcode && restockFood.kcal === null && (
                <button
                  type="button"
                  className="btn tonal wide"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    setError(null);
                    try {
                      const updated = await api.lookupFood(restockFood.id);
                      setRestockFood(updated);
                      setInfo('Valori caricati da Open Food Facts. Controllali.');
                    } catch (err) {
                      setError((err as Error).message);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Cerca i valori online (barcode)
                </button>
              )}

              <div className="grid2">
                <label>
                  {restockMode === 'piece' ? 'Pezzi in dispensa' : `Quanto ne hai adesso (${restockFood.unit})`}
                  <input
                    type="text"
                    inputMode="decimal"
                    value={restockGrams}
                    onChange={(event) => setRestockGrams(event.target.value)}
                    placeholder={restockMode === 'piece' ? 'es. 6' : 'es. 500'}
                  />
                </label>
                <label>
                  Scadenza
                  <input type="date" value={restockExpiry} onChange={(event) => setRestockExpiry(event.target.value)} />
                </label>
              </div>

              <p className="muted small">
                Scrivi quello che aggiungi alla dispensa adesso. Se la confezione è aperta, metti quello che resta.
              </p>

              <div className="amount-row">
                <div className="segmented mini">
                  <button type="button" className={restockMode === 'g' ? 'active' : ''} onClick={() => setRestockMode('g')}>
                    g
                  </button>
                  <button type="button" className={restockMode === 'piece' ? 'active' : ''} onClick={() => setRestockMode('piece')}>
                    pcs
                  </button>
                </div>
                <span className="muted small">
                  {restockFood.grams_per_piece
                    ? `1 pezzo = ${restockFood.grams_per_piece} g`
                    : 'Conta questo alimento a pezzi'}
                </span>
              </div>

              {restockMode === 'piece' && !restockFood.grams_per_piece && (
                <label>
                  Quanto pesa un pezzo? (g)
                  <input
                    type="text"
                    inputMode="decimal"
                    value={restockPieceWeight}
                    onChange={(event) => setRestockPieceWeight(event.target.value)}
                    placeholder="es. 120"
                  />
                </label>
              )}

              <button type="submit" className="btn primary wide" disabled={busy}>
                {busy ? 'Salvo…' : 'Aggiungi alla dispensa'}
              </button>
            </>
          )}
        </form>
      )}

      {scanning && (
        <Scanner
          onResult={(code) => {
            setScanning(false);
            setCodeInput(code);
            lookup(code);
          }}
          onClose={() => setScanning(false)}
        />
      )}
    </div>
  );
}
