import { useState, type FormEvent } from 'react';
import { auth } from './api';

type Props = {
  mode: 'setup' | 'locked';
  onDone: () => void;
};

// Primo avvio: crea l'amministratore. Dopo: nome utente e password.
export default function Lock({ mode, onDone }: Props) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [conferma, setConferma] = useState('');
  const [errore, setErrore] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const setup = mode === 'setup';

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setErrore(null);

    if (username.trim().length < 3) {
      setErrore('Il nome utente ha almeno 3 caratteri.');
      return;
    }
    if (password.length < 12) {
      setErrore('La password ha almeno 12 caratteri.');
      return;
    }
    if (setup && password !== conferma) {
      setErrore('Le due password non sono uguali.');
      return;
    }

    setBusy(true);
    try {
      if (setup) await auth.setup(username, password);
      else await auth.unlock(username, password);
      onDone();
    } catch (error) {
      setErrore((error as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="lock">
      <h1>{setup ? 'Crea l\u2019amministratore' : 'Entra'}</h1>
      <p className="muted small">
        {setup
          ? 'Il primo account amministra gli utenti. Scegli una password lunga.'
          : 'Dispensa e diario sono protetti da nome utente e password.'}
      </p>

      <form className="form" onSubmit={submit}>
        <label>
          Nome utente
          <input
            type="text"
            autoComplete="username"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            autoFocus
          />
        </label>

        <label>
          Password
          <input
            type="password"
            autoComplete={setup ? 'new-password' : 'current-password'}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>

        {setup && (
          <label>
            Ripeti la password
            <input
              type="password"
              autoComplete="new-password"
              value={conferma}
              onChange={(event) => setConferma(event.target.value)}
            />
          </label>
        )}

        {errore && <p className="notice error">{errore}</p>}

        <button type="submit" className="btn primary wide" disabled={busy}>
          {setup ? 'Crea account' : 'Entra'}
        </button>
      </form>
    </div>
  );
}
