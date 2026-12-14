import type {
  BarcodeResult,
  Breakfast,
  DiaryDay,
  Food,
  FoodWithLots,
  HealthState,
  MenuState,
  NotifySettings,
  PushState,
  Recipe,
  ShoppingList,
  TargetState,
  WaterState,
  WeekStats,
  WeightState,
} from './types';

const QUEUE_KEY = 'spesa-queue';
const QUEUE_MAX_BYTES = 200_000;
const QUEUE_MAX_ITEMS = 50;

type Tokens = { access: string; refresh: string };

// I gettoni restano solo in memoria: ricaricando la pagina si rientra.
let accessToken = '';
let refreshToken = '';

function setTokens(tokens: Tokens) {
  accessToken = tokens.access ?? '';
  refreshToken = tokens.refresh ?? '';
}
// Due tocchi troppo vicini sono lo stesso tocco ripetuto.
const DOPPIO_TOCCO_MS = 2500;

type QueuedSave = { path: string; method: string; body: string; at: number };

function readQueue(): QueuedSave[] {
  try {
    const text = sessionStorage.getItem(QUEUE_KEY);
    return text ? (JSON.parse(text) as QueuedSave[]) : [];
  } catch {
    return [];
  }
}

function writeQueue(items: QueuedSave[]) {
  try {
    sessionStorage.setItem(QUEUE_KEY, JSON.stringify(items));
  } catch {
    // Se il telefono non ha spazio, pazienza: il salvataggio si perde.
    return;
  }

  // Avvisa chi mostra il numero di salvataggi in attesa.
  window.dispatchEvent(new Event('spesa-queue'));
}

async function clearCaches() {
  if (!('caches' in window)) return;
  try {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith('spesa-')).map((key) => caches.delete(key)));
  } catch {
    // Il browser puo vietare l'accesso alla cache.
  }
  navigator.serviceWorker?.controller?.postMessage({ type: 'CLEAR_CACHE' });
}

// Blocco o uscita: niente gettoni, niente coda, niente copie offline.
export function clearClientData() {
  accessToken = '';
  refreshToken = '';
  try {
    sessionStorage.removeItem(QUEUE_KEY);
  } catch {
    // Niente storage: va bene lo stesso.
  }
  window.dispatchEvent(new Event('spesa-queue'));
  void clearCaches();
}

function lockClient() {
  clearClientData();
  window.dispatchEvent(new Event('spesa-blocco'));
}

export function queuedSaves(): number {
  return readQueue().length;
}

// Salvo la richiesta e la mando io quando la rete torna.
function enqueue(path: string, init?: RequestInit) {
  const method = (init?.method ?? 'GET').toUpperCase();
  if (method === 'GET') return;
  if (init?.body && typeof init.body !== 'string') return;

  const bodyText = String(init?.body ?? '');
  // Niente foto ne corpi enormi nello storage del browser.
  if (bodyText.length > QUEUE_MAX_BYTES || bodyText.includes('data:image/')) return;

  const now = Date.now();
  const items = readQueue();

  // Un doppio tocco salva una volta sola. Un secondo tocco voluto, piu tardi, passa.
  const doppioTocco = items.some(
    (item) =>
      item.path === path &&
      item.method === method &&
      item.body === bodyText &&
      now - item.at < DOPPIO_TOCCO_MS,
  );
  if (doppioTocco) return;

  writeQueue([...items.slice(-(QUEUE_MAX_ITEMS - 1)), { path, method, body: bodyText, at: now }]);
}

async function refreshAccess(): Promise<boolean> {
  if (!refreshToken) return false;

  try {
    const response = await fetch('/api/auth/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh: refreshToken }),
    });
    if (!response.ok) return false;

    const data = (await response.json()) as Tokens;
    if (!data.access || !data.refresh) return false;
    setTokens(data);
    return true;
  } catch {
    return false;
  }
}

// Riprovo i salvataggi in coda. Mi fermo al primo problema di rete.
export async function flushQueue(): Promise<number> {
  const items = readQueue();
  let done = 0;

  while (items.length > 0) {
    const next = items[0];
    try {
      const response = await fetch(next.path, {
        method: next.method,
        headers: {
          ...(next.body ? { 'Content-Type': 'application/json' } : {}),
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        },
        body: next.body || undefined,
      });
      if (response.status === 401) {
        if (await refreshAccess()) continue;
        lockClient();
        return done;
      }
      if (response.status >= 500) break;
    } catch {
      break;
    }

    items.shift();
    done += 1;
  }

  writeQueue(items);
  return done;
}

async function request<T>(path: string, init?: RequestInit, retried = false): Promise<T> {
  const headers: Record<string, string> = {
    ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
    ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
  };

  let response: Response;
  try {
    response = await fetch(path, { ...init, headers });
  } catch {
    enqueue(path, init);
    throw new Error('Sei offline. Ho messo il salvataggio in coda: lo mando appena torna la rete.');
  }

  if (response.status === 401 && !retried && (await refreshAccess())) {
    return request<T>(path, init, true);
  }

  if (response.status === 401) {
    lockClient();
    throw new Error('Sessione scaduta. Entra di nuovo.');
  }

  if (response.status === 204) return undefined as T;

  const text = await response.text();
  const data = text ? JSON.parse(text) : null;

  if (!response.ok) throw new Error(data?.error ?? `Errore ${response.status}`);
  return data as T;
}

const body = (payload: unknown, method = 'POST') => ({ method, body: JSON.stringify(payload) });

type AuthResult = Tokens & { user: { id: number; username: string; role: string } };

async function authCall(path: string, payload?: unknown): Promise<AuthResult> {
  const response = await fetch(
    path,
    payload === undefined
      ? undefined
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) },
  );

  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  if (!response.ok) throw new Error(data?.error ?? `Errore ${response.status}`);
  return data as AuthResult;
}

export const auth = {
  state: async () => {
    const response = await fetch('/api/auth/state');
    if (!response.ok) throw new Error('Server non raggiungibile');
    return (await response.json()) as { setup: boolean };
  },
  setup: async (username: string, password: string) => {
    const data = await authCall('/api/auth/setup', { username, password });
    setTokens(data);
    return data;
  },
  unlock: async (username: string, password: string) => {
    const data = await authCall('/api/auth/login', { username, password });
    setTokens(data);
    return data;
  },
  lock: async () => {
    try {
      if (refreshToken) {
        await fetch('/api/auth/logout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh: refreshToken }),
        });
      }
    } finally {
      lockClient();
    }
  },
};

export const api = {
  info: () => request<{ dataDir: string; date: string }>('/api/info'),
  foods: () => request<Food[]>('/api/foods'),
  food: (id: number) => request<FoodWithLots>(`/api/foods/${id}`),
  createFood: (payload: unknown) => request<FoodWithLots>('/api/foods', body(payload)),
  updateFood: (id: number, payload: unknown) => request<FoodWithLots>(`/api/foods/${id}`, body(payload, 'PATCH')),
  deleteFood: (id: number) => request<void>(`/api/foods/${id}`, { method: 'DELETE' }),
  addLot: (payload: unknown) => request<FoodWithLots>('/api/stock', body(payload)),
  setStock: (id: number, grams: number) =>
    request<FoodWithLots>(`/api/foods/${id}/stock`, body({ grams }, 'PATCH')),
  consume: (foodId: number, grams: number) =>
    request<FoodWithLots & { consumed: number; missing: number }>('/api/stock/consume', body({ foodId, grams })),
  deleteLot: (lotId: number) => request<FoodWithLots>(`/api/stock/${lotId}`, { method: 'DELETE' }),
  barcode: (code: string) => request<BarcodeResult>(`/api/barcode/${encodeURIComponent(code)}`),
  searchProducts: (query: string) =>
    request<{ found: boolean; results: BarcodeResult[]; error?: string }>(
      `/api/off/search?q=${encodeURIComponent(query)}`,
    ),
  lookupFood: (id: number) => request<FoodWithLots>(`/api/foods/${id}/lookup`, body({})),

  recipes: () => request<Recipe[]>('/api/recipes'),
  recipe: (id: number) => request<Recipe>(`/api/recipes/${id}`),
  cookRecipe: (id: number) =>
    request<{ name: string; ingredients: number; consumed: number; missing: number }>(
      `/api/recipes/${id}/cook`,
      body({}),
    ),
  createRecipe: (payload: unknown) => request<Recipe>('/api/recipes', body(payload)),
  updateRecipe: (id: number, payload: unknown) => request<Recipe>(`/api/recipes/${id}`, body(payload, 'PATCH')),
  deleteRecipe: (id: number) => request<void>(`/api/recipes/${id}`, { method: 'DELETE' }),

  diary: (day: string) => request<DiaryDay>(`/api/diary/${day}`),
  addDiary: (payload: unknown) => request<DiaryDay & { missing: number }>('/api/diary', body(payload)),
  deleteDiary: (id: number) => request<DiaryDay>(`/api/diary/${id}`, { method: 'DELETE' }),
  updateDiaryAmount: (id: number, grams: number) =>
    request<DiaryDay & { missing: number }>(`/api/diary/${id}`, body({ grams }, 'PATCH')),
  copyDay: (from: string, to: string) =>
    request<DiaryDay & { copied: number }>('/api/diary/copy', body({ from, to })),
  weekStats: () => request<WeekStats>('/api/stats/week'),
  photos: (day: string) => request<{ photos: Record<string, string> }>(`/api/photos?day=${day}`),
  savePhoto: (day: string, meal: string, dataUrl: string) =>
    request<{ photos: Record<string, string> }>('/api/photos', body({ day, meal, dataUrl })),
  deletePhoto: (day: string, meal: string) =>
    request<{ photos: Record<string, string> }>(`/api/photos/${day}/${meal}`, { method: 'DELETE' }),
  notify: () => request<NotifySettings>('/api/notify'),
  saveNotify: (payload: Partial<NotifySettings>) =>
    request<NotifySettings>('/api/notify', body(payload, 'PATCH')),

  pushState: () => request<PushState>('/api/push'),
  subscribePush: (payload: unknown) => request<PushState>('/api/push/subscribe', body(payload)),
  unsubscribePush: (payload: unknown) => request<PushState>('/api/push/unsubscribe', body(payload)),
  testPush: () => request<{ sent: number; failed: number }>('/api/push/test', body({})),

  menu: (day: string) => request<MenuState>(`/api/menu/${day}`),
  generateMenu: (day: string, meal: string) => request<MenuState>(`/api/menu/${day}/generate`, body({ meal })),
  applyMenu: (day: string, meal: string) =>
    request<DiaryDay & { missing: number }>(`/api/menu/${day}/apply`, body({ meal })),
  menuShopping: (day: string) => request<ShoppingList & { added: number }>(`/api/menu/${day}/shopping`, body({})),

  health: (day: string) => request<HealthState>(`/api/health/day/${day}`),
  addWater: (payload: unknown) => request<WaterState>('/api/water', body(payload)),
  removeWater: (id: number) => request<WaterState>(`/api/water/${id}`, { method: 'DELETE' }),
  saveWaterSettings: (payload: unknown) => request<WaterState>('/api/water/settings', body(payload, 'PATCH')),
  saveWeight: (payload: unknown) => request<WeightState>('/api/weight', body(payload)),
  saveTarget: (payload: unknown) => request<TargetState>('/api/target', body(payload, 'PATCH')),

  shopping: () => request<ShoppingList>('/api/shopping'),
  addShoppingItem: (payload: unknown) => request<ShoppingList & { added: boolean }>('/api/shopping', body(payload)),
  addShoppingFood: (foodId: number) =>
    request<ShoppingList & { added: boolean }>('/api/shopping/food', body({ foodId })),
  removeShoppingItem: (id: number) => request<ShoppingList>(`/api/shopping/${id}`, { method: 'DELETE' }),
  buyShoppingItem: (id: number, payload: unknown) =>
    request<ShoppingList & { bought: { name: string; unit: string; grams: number } }>(
      `/api/shopping/${id}/buy`,
      body(payload),
    ),

  breakfast: () => request<Breakfast>('/api/breakfast'),
  setBreakfast: (active: boolean) => request<Breakfast>('/api/breakfast', body({ active }, 'PATCH')),
  addBreakfastItem: (payload: unknown) => request<Breakfast>('/api/breakfast/items', body(payload)),
  deleteBreakfastItem: (id: number) => request<Breakfast>(`/api/breakfast/items/${id}`, { method: 'DELETE' }),
  applyBreakfast: (day: string) => request<DiaryDay>('/api/breakfast/apply', body({ day })),
};
