// Tag dei pasti: dicono per quali pasti un alimento va bene.
// Vuoto vuol dire "va bene ovunque".
export const MEAL_TAGS = ['colazione', 'pranzo', 'cena', 'spuntino'];

const RULES = [
  [/\b(latte|yogurt|yoghurt|kefir|skyr|ricotta|mozzarella|stracchino|philadelphia|formaggio spalmabile)\b/i, ['colazione']],
  [/\b(pane|fette biscottate|biscotti|cereali|fiocchi|muesli|corn flakes|gallette|cracker|cornetto|brioche|croissant|marmellata|confettura|miele|nutella|torta)\b/i, ['colazione', 'spuntino']],
  [/\b(caff[eè]|t[eè]|cacao|orzo|succo)\b/i, ['colazione', 'spuntino']],
  [/\b(mela|banana|pera|arancia|mandarino|kiwi|fragola|fragole|uva|pesca|albicocca|prugna|melone|anguria|ananas|frutti di bosco|mirtill|limone)\b/i, ['colazione', 'spuntino']],
  [/\b(mandorle|noci|nocciole|pistacchi|arachidi|anacardi|semi di|cocco)\b/i, ['spuntino']],
  [/\b(pollo|tacchino|manzo|maiale|vitello|salmone|tonno|merluzzo|pesce|uova|prosciutto|bresaola|mortadella|salsiccia|hamburger|seitan|tofu|ceci|fagioli|lenticchie|piselli)\b/i, ['pranzo', 'cena']],
  [/\b(pasta|riso|farro|quinoa|couscous|patate|gnocchi|polenta|pizza|focaccia)\b/i, ['pranzo', 'cena']],
  [/\b(broccoli|carote|zucchine|melanzane|peperoni|insalata|lattuga|spinaci|pomodori|cavolfiore|cavolo|finocchi|cipolla|funghi|asparagi|fagiolini|zucca|bietole)\b/i, ['pranzo', 'cena']],
  [/\b(olio|burro|maionese|panna)\b/i, ['pranzo', 'cena']],
];

// Tag probabili dal nome. Serve solo come proposta: l'utente può cambiarli.
export function guessTags(name) {
  const text = String(name ?? '');
  const found = new Set();
  for (const [pattern, tags] of RULES) {
    if (!pattern.test(text)) continue;
    for (const tag of tags) found.add(tag);
  }
  return [...found].join(',');
}

// Accetta una lista o una stringa. Undefined vuol dire "non cambiare".
export function normalizeTags(value) {
  if (value === undefined) return undefined;
  const list = Array.isArray(value) ? value : String(value ?? '').split(',');
  const found = new Set();
  for (const raw of list) {
    const tag = String(raw).trim().toLowerCase();
    if (MEAL_TAGS.includes(tag)) found.add(tag);
  }
  return [...found].join(',');
}

export function tagsOf(food) {
  return String(food?.tags ?? '')
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean);
}

// Nessun tag: l'alimento va bene per ogni pasto.
export function allowedFor(tags, meal) {
  if (tags.length === 0) return true;
  return tags.includes(meal);
}
