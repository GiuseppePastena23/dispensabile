import { useEffect, useState } from 'react';
import { api, auth } from './api';
import Health from './Health';
import { formatMacro, todayString } from './format';
import type { NotifySettings, WeekStats } from './types';
import { getTheme, setTheme, type Theme } from './theme';

type Props = {
  onClose: () => void;
  onChanged: () => void;
};

const THEMES: { key: Theme; label: string }[] = [
  { key: 'light', label: 'Chiaro' },
  { key: 'dark', label: 'Scuro' },
  { key: 'auto', label: 'Automatico' },
];

export default function Profile({ onClose, onChanged }: Props) {
  const [theme, setThemeState] = useState<Theme>(getTheme());
  const [healthOpen, setHealthOpen] = useState(false);
  const [stats, setStats] = useState<WeekStats | null>(null);
  const [dataDir, setDataDir] = useState<string | null>(null);
  const [notify, setNotify] = useState<NotifySettings | null>(null);
  const [notifyMessage, setNotifyMessage] = useState<string | null>(null);

  useEffect(() => {
    api.weekStats().then(setStats).catch(() => setStats(null));
    api.info().then((info) => setDataDir(info.dataDir)).catch(() => setDataDir(null));
    api.notify().then(setNotify).catch(() => setNotify(null));
  }, []);

  const saveNotify = (next: Partial<NotifySettings>) => {
    setNotifyMessage(null);
    api
      .saveNotify(next)
      .then((value) => {
        setNotify(value);
        setNotifyMessage('Avvisi aggiornati.');
      })
      .catch((err: Error) => setNotifyMessage(err.message));
  };

  const chooseTheme = (value: Theme) => {
    setTheme(value);
    setThemeState(value);
  };

  // Chiude la sessione e torna alla schermata del PIN.
  const lockNow = () => {
    auth
      .lock()
      .catch(() => undefined)
      .finally(() => window.location.reload());
  };

  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-label="Profilo e impostazioni">
      <div className="sheet-inner">
        <div className="sheet-head">
          <button type="button" className="btn ghost" onClick={onClose} aria-label="Chiudi">
            ← Indietro
          </button>
        </div>

        <h1>Profilo</h1>

        <section className="card settings">
          <h2>I tuoi dati</h2>
          <button type="button" className="settings-row" onClick={() => setHealthOpen(true)}>
            <span>Peso, target e avvisi</span>
            <span className="muted small">›</span>
          </button>
        </section>

        <section className="card settings">
          <h2>Aspetto</h2>
          <div className="setting">
            <span>Tema</span>
            <div className="segmented">
              {THEMES.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={theme === item.key ? 'active' : ''}
                  onClick={() => chooseTheme(item.key)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        </section>

        <section className="card settings">
          <h2>Blocco app</h2>
          <div className="settings-row">
            <span>Chi apre il link deve scrivere il PIN</span>
            <button type="button" className="btn small" onClick={lockNow}>
              Blocca ora
            </button>
          </div>
        </section>

        {notify && (
          <section className="card settings">
            <h2>Avvisi</h2>
            <div className="setting">
              <span>Riepilogo del giorno</span>
              <button
                type="button"
                className={`switch ${notify.digestOn ? 'on' : ''}`}
                role="switch"
                aria-checked={notify.digestOn}
                aria-label="Riepilogo del giorno"
                onClick={() => saveNotify({ digestOn: !notify.digestOn })}
              >
                <span />
              </button>
            </div>
            <div className="setting">
              <span>Ora del riepilogo</span>
              <input
                type="time"
                value={notify.digestTime}
                aria-label="Ora del riepilogo"
                onChange={(event) => saveNotify({ digestTime: event.target.value })}
              />
            </div>
            <div className="setting">
              <span>Promemoria acqua</span>
              <button
                type="button"
                className={`switch ${notify.waterOn ? 'on' : ''}`}
                role="switch"
                aria-checked={notify.waterOn}
                aria-label="Promemoria acqua"
                onClick={() => saveNotify({ waterOn: !notify.waterOn })}
              >
                <span />
              </button>
            </div>
            <div className="setting">
              <span>Ora dell'acqua</span>
              <input
                type="time"
                value={notify.waterTime}
                aria-label="Ora del promemoria acqua"
                onChange={(event) => saveNotify({ waterTime: event.target.value })}
              />
            </div>
            {notifyMessage && <p className="notice">{notifyMessage}</p>}
          </section>
        )}

        <section className="card settings">
          <h2>Ultimi 7 giorni</h2>
          {stats && stats.days > 0 ? (
            <>
              <div className="settings-row">
                <span>Media calorie</span>
                <span className="muted small">{formatMacro(stats.average.kcal)} kcal</span>
              </div>
              <div className="settings-row">
                <span>Media proteine</span>
                <span className="muted small">{formatMacro(stats.average.protein)} g</span>
              </div>
              <div className="settings-row">
                <span>Giorni registrati</span>
                <span className="muted small">{stats.days} su 7</span>
              </div>
              {stats.weight.latest && (
                <div className="settings-row">
                  <span>Peso</span>
                  <span className="muted small">
                    {formatMacro(stats.weight.latest.kg)} kg
                    {stats.weight.oldest && stats.weight.oldest.day !== stats.weight.latest.day
                      ? ` · ${stats.weight.latest.kg - stats.weight.oldest.kg > 0 ? '+' : ''}${formatMacro(
                          stats.weight.latest.kg - stats.weight.oldest.kg,
                        )} kg`
                      : ''}
                  </span>
                </div>
              )}
            </>
          ) : (
            <p className="muted small">Nessun pasto negli ultimi 7 giorni.</p>
          )}
        </section>

        <section className="card settings">
          <h2>App</h2>
          <div className="setting">
            <span>Database</span>
            <span className="muted small" style={{ wordBreak: 'break-all' }}>
              {dataDir ?? 'in carico…'}
            </span>
          </div>
          <div className="setting">
            <span>Versione</span>
            <span className="muted small">fase 6</span>
          </div>
          <a className="settings-row" href="/api/backup" download>
            <span>Scarica backup</span>
            <span className="muted small">›</span>
          </a>
        </section>
      </div>

      {healthOpen && (
        <Health day={todayString()} onClose={() => setHealthOpen(false)} onChanged={onChanged} />
      )}
    </div>
  );
}
