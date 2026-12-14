// Categoria dell'alimento: serve a mostrarlo e a sceglierlo nel menu.
export const CATEGORIES = ['protein', 'carb', 'veg', 'fruit', 'dairy', 'nuts', 'fat', 'sweet', 'other'];

// Regole sul nome: vanno prima dei valori, perché alcuni alimenti
// hanno macro ingannevoli (lo sciroppo d'acero è un topping, non un contorno).
const RULES = [
  // Dolcificanti, salse dolci e topping.
  [/\b(miele|marmellata|confettura|sciroppo|zucchero|dolcificante|nutella|cioccolat\w*|crema spalmabile|gelatina|topping|granella)\b/i, 'sweet'],
  // Latticini e bevande vegetali: il menu li usa per la colazione.
  [/\b(latte|yogurt|yoghurt|kefir|skyr|ricotta|mozzarella|stracchino|philadelphia|parmigiano|grana|pecorino|asiago|feta|scamorza|formaggio|fiocchi di latte|provolone|gorgonzola|bevanda di soia|total 0%)\b/i, 'dairy'],
  // Frutta secca e semi (prima dei grassi, per il burro di arachidi).
  [/\b(mandorle|noci|nocciole|pistacchi|arachidi|anacardi|semi di|frutta secca|cocco|burro di arachidi)\b/i, 'nuts'],
  // Grassi e condimenti grassi.
  [/\b(olio|burro(?! di arachidi)|maionese|panna|strutto|margarina|lardo|tahina|pesto|avocado)\b/i, 'fat'],
  // Carne, pesce, uova, legumi e proteine in polvere.
  [/\b(pollo|tacchino|manzo|maiale|vitello|macinato|salmone|tonno|merluzzo|pesce|gamberi|sardine|sgombro|uova|uovo|prosciutto|bresaola|mortadella|salsiccia|hamburger|seitan|tofu|tempeh|ceci|fagioli|lenticchie|piselli|edamame|proteine|whey)\b/i, 'protein'],
  // Frutta fresca.
  [/\b(mela|mele|banana|pere|pera|arancia|arance|mandarino|kiwi|fragol\w*|uva|pesca|albicocca|prugna|melone|anguria|ananas|frutti di bosco|mirtill\w*|limone|frutta stagionale|frutta fresca)\b/i, 'fruit'],
  // Verdura e contorni.
  [/\b(broccoli|carote|zucchine|melanzane|peperoni|insalata|lattuga|spinaci|pomodor\w*|cavolfiore|cavolo|finocchi|cipolla|funghi|asparagi|fagiolini|zucca|bietole|cetrioli|pico de gallo|salsa)\b/i, 'veg'],
  // Pane, pasta, riso, patate e cereali.
  [/\b(pane|pasta|riso|farro|quinoa|cous cous|patate|patata|gnocchi|polenta|piadine|tortillas|fette biscottate|biscotti|cereali|fiocchi di avena|avena|muesli|granola|corn flakes|gallette|cracker|pizza|focaccia|cornetto|brioche)\b/i, 'carb'],
];

// Accetta solo una categoria valida.
export function normalizeCategory(value) {
  const key = String(value ?? '').trim().toLowerCase();
  return CATEGORIES.includes(key) ? key : null;
}

// Stima la categoria dal nome. Se il nome non basta, guarda i valori.
export function estimateCategory(food) {
  const name = String(food?.name ?? '');
  for (const [pattern, category] of RULES) {
    if (pattern.test(name)) return category;
  }

  const kcal = Number(food?.kcal ?? 0);
  const protein = Number(food?.protein ?? 0);
  const carbs = Number(food?.carbs ?? 0);
  const fat = Number(food?.fat ?? 0);
  if (!(kcal > 0)) return 'other';
  if (fat >= 50) return 'fat';
  if (protein >= 10 && (protein * 4) / kcal >= 0.25) return 'protein';
  if (carbs >= 40) return 'carb';
  if (kcal <= 60 && carbs < 20) return 'veg';
  return 'other';
}

// Categoria salvata, oppure stimata se manca.
export function categoryOf(food) {
  return normalizeCategory(food?.category) ?? estimateCategory(food);
}
