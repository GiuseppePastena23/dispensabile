import { useState, type FormEvent } from 'react';
import { auth } from './api';

type Props = {
  mode: 'setup' | 'locked';
  onDone: () => void;
};

// Chiede il PIN. Al primo avvio lo fa scegliere.
export default function Lock({ mode, onDone }: Props) {
  const [pin, setPin] = useState('');
  const [conferma, setConferma] = useState('');
  const [errore, setErrore] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const setup = mode === 'setup';

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setErrore(null);

    if (pin.trim().length < 4) {
      setErrore('Il PIN deve avere almeno 4 caratteri.');
      return;
    }
    if (setup && pin !== conferma) {
      setErrore('I due PIN non sono uguali.');
      return;
    }

    setBusy(true);
    try {
      if (setup) await auth.setup(pin);
      else await auth.unlock(pin);
      onDone();
    } catch (error) {
      setErrore((error as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="lock">
      <h1>{setup ? 'Scegli un PIN' : 'Inserisci il PIN'}</h1>
      <p className="muted small">
        {setup ? 'Il PIN tiene fuori chi trova il link. Scegli almeno 4 caratteri.' : 'Dispensa e diario sono protetti.'}
      </p>

      <form className="form" onSubmit={submit}>
        <label>
          PIN
          <input
            type="password"
            inputMode="numeric"
            autoComplete={setup ? 'new-password' : 'current-password'}
            value={pin}
            onChange={(event) => setPin(event.target.value)}
            autoFocus
          />
        </label>

        {setup && (
          <label>
            Ripeti il PIN
            <input
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              value={conferma}
              onChange={(event) => setConferma(event.target.value)}
            />
          </label>
        )}

        {errore && <p className="notice error">{errore}</p>}

        <button type="submit" className="btn primary wide" disabled={busy}>
          {setup ? 'Salva PIN' : 'Entra'}
        </button>
      </form>
    </div>
  );
}
