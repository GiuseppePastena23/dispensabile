import { useEffect, useState } from 'react';
import { api } from './api';
import { formatKcal, formatMacro, todayString } from './format';
import type { HealthState, TargetValues, WeightLog } from './types';

type Props = {
  day: string;
  onClose: () => void;
  onChanged: () => void;
};

const ACTIVITY_LABELS: Record<string, string> = {
  sedentary: 'Sedentario',
  light: 'Leggero',
  medium: 'Medio',
  high: 'Alto',
};

const GOAL_LABELS: Record<string, string> = {
  lose: 'Dimagrire',
  maintain: 'Mantenere',
  gain: 'Ingrassare',
};

function computeAuto(
  weightKg: number | null,
  profile: { sex: string; age: number | null; heightCm: number | null; activity: string; goal: string },
): TargetValues | null {
  if (!weightKg || !profile.age || !profile.heightCm) return null;

  const base = 10 * weightKg + 6.25 * profile.heightCm - 5 * profile.age + (profile.sex === 'f' ? -161 : 5);
  const factor = { sedentary: 1.2, light: 1.375, medium: 1.55, high: 1.725 }[profile.activity] ?? 1.375;
  const adjust = { lose: 0.85, maintain: 1, gain: 1.1 }[profile.goal] ?? 1;
  const kcal = Math.round(base * factor * adjust);
  const protein = Math.round(weightKg * 1.6);
  const fat = Math.round((kcal * 0.25) / 9);
  const carbs = Math.max(0, Math.round((kcal - protein * 4 - fat * 9) / 4));

  return { kcal, protein, carbs, fat };
}

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const normalized = (base64 + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(normalized);
  const output = new Uint8Array(new ArrayBuffer(raw.length));
  for (let index = 0; index < raw.length; index += 1) output[index] = raw.charCodeAt(index);
  return output;
}

function WeightChart({ logs }: { logs: WeightLog[] }) {
  const points = logs.slice(-30);
  if (points.length < 2) {
    return <p className="muted small">Servono almeno due pesate per il grafico.</p>;
  }

  const width = 320;
  const height = 120;
  const pad = 10;
  const values = points.map((point) => point.kg);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;

  const x = (index: number) => pad + (index * (width - pad * 2)) / (points.length - 1);
  const y = (kg: number) => pad + (1 - (kg - min) / span) * (height - pad * 2);
  const path = points.map((point, index) => `${index === 0 ? 'M' : 'L'}${x(index).toFixed(1)},${y(point.kg).toFixed(1)}`).join(' ');

  return (
    <div className="chart-wrap">
      <svg viewBox={`0 0 ${width} ${height}`} className="chart" role="img" aria-label="Andamento del peso">
        <path d={path} fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinejoin="round" />
        {points.map((point, index) => (
          <circle key={point.day} cx={x(index)} cy={y(point.kg)} r="2.5" fill="var(--accent)" />
        ))}
      </svg>
      <div className="chart-labels muted small">
        <span>{points[0].day.slice(5)}</span>
        <span>
          {formatMacro(min)}–{formatMacro(max)} kg
        </span>
        <span>{points[points.length - 1].day.slice(5)}</span>
      </div>
    </div>
  );
}

export default function Health({ day, onClose, onChanged }: Props) {
  const [state, setState] = useState<HealthState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [goal, setGoal] = useState('');
  const [glass, setGlass] = useState('');
  const [bottle, setBottle] = useState('');

  const [kg, setKg] = useState('');
  const [weightDay, setWeightDay] = useState(day);

  const [mode, setMode] = useState<'auto' | 'manual'>('auto');
  const [sex, setSex] = useState('m');
  const [age, setAge] = useState('');
  const [height, setHeight] = useState('');
  const [activity, setActivity] = useState('light');
  const [goalKind, setGoalKind] = useState('maintain');
  const [manual, setManual] = useState({ kcal: '', protein: '', carbs: '', fat: '' });

  const [pushSupported, setPushSupported] = useState(false);
  const [pushOn, setPushOn] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission>('default');

  function apply(data: HealthState) {
    setState(data);
    setGoal(String(data.water.goal_ml));
    setGlass(String(data.water.glass_ml));
    setBottle(String(data.water.bottle_ml));
    setKg(data.weight.latest ? String(data.weight.latest.kg) : '');
    setMode(data.target.mode);
    setSex(data.target.profile.sex);
    setAge(data.target.profile.age ? String(data.target.profile.age) : '');
    setHeight(data.target.profile.heightCm ? String(data.target.profile.heightCm) : '');
    setActivity(data.target.profile.activity);
    setGoalKind(data.target.profile.goal);
    setManual({
      kcal: String(data.target.manual.kcal),
      protein: String(data.target.manual.protein),
      carbs: String(data.target.manual.carbs),
      fat: String(data.target.manual.fat),
    });
  }

  useEffect(() => {
    let alive = true;
    api
      .health(day)
      .then((data) => alive && apply(data))
      .catch((err: Error) => alive && setError(err.message));
    return () => {
      alive = false;
    };
  }, [day]);

  useEffect(() => {
    const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    setPushSupported(supported);
    if (!supported) return;

    setPermission(Notification.permission);
    navigator.serviceWorker.ready
      .then((registration) => registration.pushManager.getSubscription())
      .then((subscription) => setPushOn(Boolean(subscription)))
      .catch(() => setPushOn(false));
  }, []);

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

  // Dopo ogni salvataggio ricarico tutto: così il target segue il peso nuovo.
  const saveWater = () =>
    run(async () => {
      await api.saveWaterSettings({ goalMl: goal, glassMl: glass, bottleMl: bottle });
      apply(await api.health(day));
      setMessage('Obiettivo acqua salvato.');
      onChanged();
    });

  const saveWeight = () =>
    run(async () => {
      await api.saveWeight({ day: weightDay || todayString(), kg });
      apply(await api.health(day));
      setMessage('Peso salvato.');
      onChanged();
    });

  const saveTarget = () =>
    run(async () => {
      await api.saveTarget({
        mode,
        sex,
        age,
        heightCm: height,
        activity,
        goal: goalKind,
        manual,
      });
      apply(await api.health(day));
      setMessage(mode === 'manual' ? 'Target a mano salvato.' : 'Target calcolato salvato.');
      onChanged();
    });

  const enablePush = () =>
    run(async () => {
      const answer = await Notification.requestPermission();
      setPermission(answer);
      if (answer !== 'granted') {
        setMessage('Permesso negato dal browser.');
        return;
      }

      const registration = await navigator.serviceWorker.ready;
      const push = await api.pushState();
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(push.publicKey),
      });
      await api.subscribePush(subscription.toJSON());
      setPushOn(true);
      setMessage('Notifiche attive.');
    });

  const disablePush = () =>
    run(async () => {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        await api.unsubscribePush({ endpoint: subscription.endpoint });
        await subscription.unsubscribe();
      }
      setPushOn(false);
      setMessage('Notifiche spente.');
    });

  const testPush = () =>
    run(async () => {
      const result = await api.testPush();
      setMessage(result.sent > 0 ? `Prova inviata a ${result.sent} dispositivi.` : 'Nessun dispositivo iscritto.');
    });

  const preview = computeAuto(state?.target.weight_kg ?? null, {
    sex,
    age: age ? Number(age.replace(',', '.')) : null,
    heightCm: height ? Number(height.replace(',', '.')) : null,
    activity,
    goal: goalKind,
  });

  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-label="Peso e target">
      <div className="sheet-inner">
        <div className="sheet-head">
          <button type="button" className="btn ghost" onClick={onClose} aria-label="Chiudi">
            ← Indietro
          </button>
        </div>

        <h1>Peso e target</h1>

        {error && <p className="notice error">{error}</p>}
        {message && <p className="notice">{message}</p>}
        {!state && !error && <p className="notice">Carico…</p>}

        {state && (
          <>
            <section className="block">
              <h2>Acqua</h2>
              <div className="grid2">
                <label>
                  Obiettivo (ml)
                  <input type="text" inputMode="numeric" value={goal} onChange={(event) => setGoal(event.target.value)} />
                </label>
                <label>
                  Bicchiere (ml)
                  <input type="text" inputMode="numeric" value={glass} onChange={(event) => setGlass(event.target.value)} />
                </label>
                <label>
                  Bottiglia (ml)
                  <input type="text" inputMode="numeric" value={bottle} onChange={(event) => setBottle(event.target.value)} />
                </label>
              </div>
              <button type="button" className="btn wide" disabled={busy} onClick={saveWater}>
                Salva obiettivo
              </button>
            </section>

            <section className="block">
              <h2>Peso</h2>
              <div className="grid2">
                <label>
                  Peso (kg)
                  <input
                    type="text"
                    inputMode="decimal"
                    value={kg}
                    onChange={(event) => setKg(event.target.value)}
                    placeholder="es. 72,5"
                  />
                </label>
                <label>
                  Giorno
                  <input type="date" value={weightDay} onChange={(event) => setWeightDay(event.target.value)} />
                </label>
              </div>
              <button type="button" className="btn primary wide" disabled={busy} onClick={saveWeight}>
                Salva peso
              </button>

              <WeightChart logs={state.weight.logs} />

              <div className="recipe-total">
                <span>Ultimo peso</span>
                <span>{state.weight.latest ? `${formatMacro(state.weight.latest.kg)} kg` : '—'}</span>
              </div>
              <div className="recipe-total">
                <span>Media 7 giorni</span>
                <span>{state.weight.weekly_avg !== null ? `${formatMacro(state.weight.weekly_avg)} kg` : '—'}</span>
              </div>
              <div className="recipe-total">
                <span>Variazione sulla settimana prima</span>
                <span>
                  {state.weight.change !== null
                    ? `${state.weight.change > 0 ? '+' : ''}${formatMacro(state.weight.change)} kg`
                    : '—'}
                </span>
              </div>
            </section>

            <section className="block">
              <h2>Target</h2>
              <div className="segmented">
                <button type="button" className={mode === 'auto' ? 'active' : ''} onClick={() => setMode('auto')}>
                  Calcolato
                </button>
                <button type="button" className={mode === 'manual' ? 'active' : ''} onClick={() => setMode('manual')}>
                  A mano
                </button>
              </div>

              {mode === 'auto' ? (
                <>
                  <div className="grid2">
                    <label>
                      Sesso
                      <select value={sex} onChange={(event) => setSex(event.target.value)}>
                        <option value="m">Uomo</option>
                        <option value="f">Donna</option>
                      </select>
                    </label>
                    <label>
                      Età
                      <input type="text" inputMode="numeric" value={age} onChange={(event) => setAge(event.target.value)} />
                    </label>
                    <label>
                      Altezza (cm)
                      <input type="text" inputMode="numeric" value={height} onChange={(event) => setHeight(event.target.value)} />
                    </label>
                    <label>
                      Attività
                      <select value={activity} onChange={(event) => setActivity(event.target.value)}>
                        {Object.entries(ACTIVITY_LABELS).map(([key, label]) => (
                          <option key={key} value={key}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Obiettivo
                      <select value={goalKind} onChange={(event) => setGoalKind(event.target.value)}>
                        {Object.entries(GOAL_LABELS).map(([key, label]) => (
                          <option key={key} value={key}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <p className="muted small">
                    Il calcolo usa il peso più recente: {state.target.weight_kg ? `${formatMacro(state.target.weight_kg)} kg` : 'nessuna pesata'}.
                  </p>

                  {preview ? (
                    <div className="recipe-total">
                      <span>Calorie</span>
                      <span>
                        {formatKcal(preview.kcal)} kcal · P {preview.protein} · C {preview.carbs} · G {preview.fat}
                      </span>
                    </div>
                  ) : (
                    <p className="notice">Inserisci età, altezza e almeno una pesata per il calcolo.</p>
                  )}
                </>
              ) : (
                <div className="grid2">
                  <label>
                    Calorie (kcal)
                    <input
                      type="text"
                      inputMode="numeric"
                      value={manual.kcal}
                      onChange={(event) => setManual({ ...manual, kcal: event.target.value })}
                    />
                  </label>
                  <label>
                    Proteine (g)
                    <input
                      type="text"
                      inputMode="decimal"
                      value={manual.protein}
                      onChange={(event) => setManual({ ...manual, protein: event.target.value })}
                    />
                  </label>
                  <label>
                    Carboidrati (g)
                    <input
                      type="text"
                      inputMode="decimal"
                      value={manual.carbs}
                      onChange={(event) => setManual({ ...manual, carbs: event.target.value })}
                    />
                  </label>
                  <label>
                    Grassi (g)
                    <input
                      type="text"
                      inputMode="decimal"
                      value={manual.fat}
                      onChange={(event) => setManual({ ...manual, fat: event.target.value })}
                    />
                  </label>
                </div>
              )}

              <button type="button" className="btn primary wide" disabled={busy} onClick={saveTarget}>
                Salva target
              </button>

              {state.target.active && (
                <p className="muted small">
                  Target attivo: {formatKcal(state.target.active.kcal)} kcal, {state.target.active.protein} g di proteine.
                </p>
              )}
            </section>

            <section className="block">
              <h2>Avvisi</h2>
              <p className="muted small">Scadenze, spesa e acqua. Arrivano anche a app chiusa.</p>

              {!pushSupported && (
                <p className="notice">
                  Questo browser non supporta le notifiche. Su iPhone serve iOS 16.4 o più, con l'app aggiunta alla
                  schermata Home.
                </p>
              )}

              {pushSupported && (
                <>
                  <p className="muted small">
                    Stato: {pushOn ? 'attive' : permission === 'denied' ? 'bloccate dal browser' : 'spente'}
                  </p>
                  <div className="inline">
                    {pushOn ? (
                      <button type="button" className="btn wide" disabled={busy} onClick={disablePush}>
                        Spegni
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn primary wide"
                        disabled={busy || permission === 'denied'}
                        onClick={enablePush}
                      >
                        Attiva notifiche
                      </button>
                    )}
                    <button type="button" className="btn" disabled={busy || !pushOn} onClick={testPush}>
                      Prova
                    </button>
                  </div>
                </>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
