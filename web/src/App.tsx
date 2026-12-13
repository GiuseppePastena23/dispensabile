import { useCallback, useEffect, useState } from 'react';
import Pantry from './Pantry';
import AddFood from './AddFood';
import FoodDetail from './FoodDetail';
import Diary from './Diary';
import Recipes from './Recipes';
import Shopping from './Shopping';
import Profile from './Profile';
import Lock from './Lock';
import Icon, { type IconName } from './icons';
import { auth, flushQueue, queuedSaves } from './api';

type Tab = 'pantry' | 'diary' | 'recipes' | 'shopping' | 'add';

const TABS: { key: Tab; label: string; icon: IconName }[] = [
  { key: 'pantry', label: 'Dispensa', icon: 'pantry' },
  { key: 'diary', label: 'Diario', icon: 'diary' },
  { key: 'recipes', label: 'Ricette', icon: 'recipes' },
  { key: 'shopping', label: 'Spesa', icon: 'shopping' },
];

export default function App() {
  const [tab, setTab] = useState<Tab>('pantry');
  const [openId, setOpenId] = useState<number | null>(null);
  const [version, setVersion] = useState(0);
  const [online, setOnline] = useState(navigator.onLine);
  const [profileOpen, setProfileOpen] = useState(false);
  const [queued, setQueued] = useState(queuedSaves());
  const [lock, setLock] = useState<'loading' | 'setup' | 'locked' | 'open'>('loading');

  // Prima di mostrare i dati guardo se l'app ha un PIN.
  useEffect(() => {
    auth
      .state()
      .then((state) => {
        if (!state.set) setLock('setup');
        else setLock(state.unlocked ? 'open' : 'locked');
      })
      .catch(() => {
        // Senza rete lascio guardare le copie salvate.
        setLock(navigator.onLine ? 'locked' : 'open');
      });

    const bloccata = () => setLock('locked');
    window.addEventListener('spesa-blocco', bloccata);
    return () => window.removeEventListener('spesa-blocco', bloccata);
  }, []);

  const refresh = useCallback(() => setVersion((value) => value + 1), []);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [tab]);

  // Il numero sullo schermo segue la coda vera.
  useEffect(() => {
    const aggiorna = () => setQueued(queuedSaves());
    window.addEventListener('spesa-queue', aggiorna);
    return () => window.removeEventListener('spesa-queue', aggiorna);
  }, []);

  // Appena la rete torna, mando i salvataggi che erano rimasti in coda.
  useEffect(() => {
    const send = () => {
      if (queuedSaves() === 0) return;
      flushQueue()
        .then((done) => {
          if (done > 0) refresh();
        })
        .catch(() => undefined);
    };

    send();
    const timer = setInterval(send, 15000);
    window.addEventListener('online', send);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', send);
    };
  }, [refresh]);

  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);

  if (lock !== 'open') {
    return lock === 'loading' ? (
      <div className="lock">
        <p className="muted">Apro l'app…</p>
      </div>
    ) : (
      <Lock mode={lock} onDone={() => setLock('open')} />
    );
  }

  return (
    <div className="app">
      <header className="appbar">
        <button
          type="button"
          className="icon-btn"
          aria-label="Profilo e impostazioni"
          onClick={() => setProfileOpen(true)}
        >
          <Icon name="person" size={22} />
        </button>
      </header>

      {!online && (
        <p className="notice offline">Sei offline. Puoi guardare i dati. I salvataggi restano in coda.</p>
      )}
      {queued > 0 && (
        <p className="notice">
          {queued} {queued === 1 ? 'salvataggio in attesa' : 'salvataggi in attesa'} di rete.
        </p>
      )}

      <main>
        {tab === 'pantry' && <Pantry version={version} onOpen={setOpenId} />}
        {tab === 'diary' && <Diary version={version} onChanged={refresh} />}
        {tab === 'recipes' && <Recipes version={version} onChanged={refresh} />}
        {tab === 'shopping' && <Shopping version={version} onChanged={refresh} />}
        {tab === 'add' && (
          <AddFood
            onDone={(id) => {
              refresh();
              setTab('pantry');
              if (id) setOpenId(id);
            }}
          />
        )}
      </main>

      {tab !== 'add' && (
        <button type="button" className="fab" aria-label="Aggiungi un acquisto" onClick={() => setTab('add')}>
          <Icon name="add" size={26} />
        </button>
      )}

      <nav className="tabbar" aria-label="Sezioni">
        {TABS.map((item) => (
          <button key={item.key} type="button" className={tab === item.key ? 'active' : ''} onClick={() => setTab(item.key)}>
            <span className="tab-icon">
              <Icon name={item.icon} />
            </span>
            {item.label}
          </button>
        ))}
      </nav>

      {profileOpen && <Profile onClose={() => setProfileOpen(false)} onChanged={refresh} />}

      {openId !== null && (
        <FoodDetail key={openId} id={openId} onClose={() => setOpenId(null)} onChanged={refresh} />
      )}
    </div>
  );
}
