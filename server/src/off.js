const FIELDS = [
  'product_name', 'brands', 'quantity', 'product_quantity', 'product_quantity_unit', 'serving_size',
  'nutriments.energy-kcal_100g', 'nutriments.proteins_100g', 'nutriments.carbohydrates_100g',
  'nutriments.sugars_100g', 'nutriments.fat_100g', 'nutriments.saturated-fat_100g',
  'nutriments.fiber_100g', 'nutriments.salt_100g',
  'nutriments.calcium_100g', 'nutriments.iron_100g', 'nutriments.magnesium_100g',
  'nutriments.potassium_100g', 'nutriments.zinc_100g', 'nutriments.vitamin-c_100g',
].join(',');

const MICROS = ['calcium', 'iron', 'magnesium', 'potassium', 'zinc', 'vitamin-c'];
const HEADERS = { 'User-Agent': 'SpesaApp/0.1 (uso personale)' };

// Risposte già viste: evito di martellare Open Food Facts.
const CACHE_MS = 10 * 60 * 1000;
const CACHE_MAX = 200;
const cache = new Map();

function cached(key, load) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  const value = load();
  cache.set(key, { at: Date.now(), value });
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  return value;
}

async function readJson(response) {
  const text = await response.text();
  if (text.length > 1_000_000) throw new Error('Risposta troppo grande');
  return JSON.parse(text);
}

// Open Food Facts a volte risponde 503: riprovo due volte prima di arrendermi.
async function fetchOff(url, attempts = 3) {
  let response;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    response = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(9000) });
    if (response.ok) return response;
    if (attempt < attempts - 1) {
      await new Promise((resolve) => setTimeout(resolve, 700 * (attempt + 1)));
    }
  }

  return response;
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : null;
}

// Il barcode non dice il peso: lo prendo dalla confezione che descrive Open Food Facts.
function packageGrams(product) {
  const qty = Number(product.product_quantity);
  if (Number.isFinite(qty) && qty > 0) return Math.round(qty);

  const text = String(product.quantity ?? '').toLowerCase().replace(',', '.');
  const toGrams = (value, unit) => Math.round(Number(value) * (unit === 'kg' || unit === 'l' ? 1000 : 1));

  // Confezioni multiple: "6 x 125 g".
  const multi = text.match(/(\d+)\s*[x×]\s*(\d+(?:\.\d+)?)\s*(kg|g|ml|l)\b/);
  if (multi) return Math.round(Number(multi[1]) * toGrams(multi[2], multi[3]));

  const single = text.match(/(\d+(?:\.\d+)?)\s*(kg|g|ml|l)\b/);
  if (single) return toGrams(single[1], single[2]);

  return null;
}

// Trasforma un prodotto di Open Food Facts nei campi che mi servono.
function toProduct(product) {
  const n = product.nutriments ?? {};
  const micros = {};
  for (const key of MICROS) {
    const value = num(n[`${key}_100g`]);
    if (value !== null) micros[key] = value;
  }

  return {
    name: (product.product_name || '').trim(),
    brand: (product.brands || '').split(',')[0].trim() || null,
    quantity: product.quantity || null,
    packageGrams: packageGrams(product),
    per100g: {
      kcal: num(n['energy-kcal_100g']),
      protein: num(n.proteins_100g),
      carbs: num(n.carbohydrates_100g),
      sugars: num(n.sugars_100g),
      fat: num(n.fat_100g),
      saturatedFat: num(n['saturated-fat_100g']),
      fiber: num(n.fiber_100g),
      salt: num(n.salt_100g),
    },
    micros,
  };
}

// Cerca prodotti per nome: utile quando il barcode non c'è o non si legge.
export function searchProducts(query) {
  const term = String(query ?? '').trim();
  if (term.length < 3) return Promise.resolve({ found: false, results: [], error: 'Scrivi almeno 3 lettere' });

  return cached(`search:${term.toLowerCase()}`, async () => {
    // L'API v2 ignora il testo cercato: uso la ricerca classica.
    const url = `https://world.openfoodfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(term)}&search_simple=1&action=process&json=1&fields=${FIELDS},code&page_size=20`;
    const response = await fetchOff(url);

    if (!response.ok) {
      return { found: false, results: [], error: `Open Food Facts ha risposto ${response.status}` };
    }

    const data = await readJson(response);
    const results = (data.products ?? [])
      .map((product) => ({ barcode: product.code ?? null, found: true, ...toProduct(product) }))
      .filter((item) => item.name && item.per100g.kcal !== null)
      .slice(0, 8);

    return { found: results.length > 0, results };
  });
}

export function lookupBarcode(barcode) {
  const code = String(barcode ?? '').trim();
  return cached(`barcode:${code}`, async () => {
    const url = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(code)}.json?fields=${FIELDS}`;

    const response = await fetchOff(url);

    if (!response.ok) return { found: false, error: `Open Food Facts ha risposto ${response.status}` };

    const data = await readJson(response);
    if (data.status !== 1 || !data.product) return { found: false, error: 'Prodotto non trovato' };

    return { found: true, barcode: code, ...toProduct(data.product) };
  });
}
