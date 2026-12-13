export type Food = {
  id: number;
  name: string;
  brand: string | null;
  barcode: string | null;
  unit: string;
  grams_per_piece: number | null;
  kcal: number | null;
  protein: number | null;
  carbs: number | null;
  sugars: number | null;
  fat: number | null;
  saturated_fat: number | null;
  fiber: number | null;
  salt: number | null;
  micros: Record<string, number> | null;
  source: string | null;
  min_stock: number;
  stock_g: number;
  lot_count: number;
  nearest_expiry: string | null;
  days_to_expiry: number | null;
  created_at: string;
  updated_at: string;
};

export type Lot = {
  id: number;
  food_id: number;
  grams: number;
  initial_grams: number;
  expires_on: string | null;
  bought_on: string | null;
  note: string | null;
};

export type FoodWithLots = Food & { lots: Lot[] };

export type NotifySettings = {
  digestOn: boolean;
  digestTime: string;
  waterOn: boolean;
  waterTime: string;
};

export type WeekStats = {
  from: string;
  to: string;
  days: number;
  average: Macros;
  weight: {
    latest: { day: string; kg: number } | null;
    oldest: { day: string; kg: number } | null;
  };
};

export type BarcodeResult = {
  found: boolean;
  barcode?: string;
  existingId?: number;
  name?: string;
  brand?: string | null;
  quantity?: string | null;
  packageGrams?: number | null;
  per100g?: {
    kcal: number | null;
    protein: number | null;
    carbs: number | null;
    sugars: number | null;
    fat: number | null;
    saturatedFat: number | null;
    fiber: number | null;
    salt: number | null;
  };
  micros?: Record<string, number>;
  error?: string;
};

export type Macros = {
  kcal: number;
  protein: number;
  carbs: number;
  sugars: number;
  fat: number;
  saturated_fat: number;
  fiber: number;
  salt: number;
};

export type RecipeItem = {
  id: number;
  kind: 'food' | 'recipe';
  food_id: number | null;
  recipe_id: number | null;
  name: string;
  unit: string;
  grams: number;
};

export type Recipe = {
  id: number;
  name: string;
  note: string | null;
  yield_g: number;
  item_count: number;
  items: RecipeItem[];
  per100: Macros;
  totals: Macros;
  micros: Record<string, number> | null;
};

export type MealKey = 'colazione' | 'pranzo' | 'cena' | 'spuntino';

export type DiaryEntry = {
  id: number;
  day: string;
  meal: MealKey;
  name: string;
  source: string;
  food_id: number | null;
  recipe_id: number | null;
  grams: number;
  consumed_g: number;
  shortage: number;
  macros: Macros;
  micros: Record<string, number> | null;
};

export type DiaryDay = {
  day: string;
  entries: DiaryEntry[];
  totals: Macros;
  micros: Record<string, number> | null;
  autoAdded: number;
  autoSkipped: number;
};

export type TemplateItem = {
  id: number;
  kind: 'food' | 'recipe';
  food_id: number | null;
  recipe_id: number | null;
  name: string;
  unit: string;
  grams_per_piece: number | null;
  grams: number;
  macros: Macros;
};

export type ShoppingItem = {
  id: number;
  origin: 'low' | 'expiry' | 'manual' | 'chosen' | 'menu';
  created_at: string;
  food_id: number | null;
  name: string;
  unit: string;
  min_stock: number;
  grams_per_piece: number | null;
  stock_g: number;
  nearest_expiry: string | null;
  days_to_expiry: number | null;
  suggested_g: number;
};

export type ShoppingList = {
  items: ShoppingItem[];
  counts: { total: number; low: number; expiry: number; manual: number };
};

export type WaterLog = { id: number; day: string; ml: number; created_at: string };

export type WaterState = {
  day: string;
  total_ml: number;
  goal_ml: number;
  glass_ml: number;
  bottle_ml: number;
  logs: WaterLog[];
};

export type WeightLog = { id: number; day: string; kg: number };

export type WeightState = {
  logs: WeightLog[];
  latest: WeightLog | null;
  weekly_avg: number | null;
  previous_avg: number | null;
  change: number | null;
};

export type TargetValues = { kcal: number; protein: number; carbs: number; fat: number };

export type Profile = {
  sex: 'm' | 'f';
  age: number | null;
  heightCm: number | null;
  weightKg: number | null;
  activity: string;
  goal: string;
};

export type TargetState = {
  mode: 'auto' | 'manual';
  manual: TargetValues;
  profile: Profile;
  weight_kg: number | null;
  auto: TargetValues | null;
  active: TargetValues | null;
};

export type HealthState = {
  day: string;
  water: WaterState;
  weight: WeightState;
  target: TargetState;
};

export type MenuItem = {
  foodId?: number;
  recipeId?: number;
  name: string;
  unit: string;
  role: 'protein' | 'carb' | 'veg' | 'fat' | 'dish';
  grams: number;
  kcal: number;
  protein: number;
  carbs: number;
  fat: number;
};

export type MenuPlan = {
  id: number;
  day: string;
  meal: 'pranzo' | 'cena';
  items: MenuItem[];
  kcal: number;
  protein: number;
  carbs: number;
  fat: number;
};

export type MenuMeal = {
  meal: 'pranzo' | 'cena';
  target_kcal: number | null;
  plan: MenuPlan | null;
};

export type MenuState = {
  day: string;
  target: TargetValues | null;
  meals: MenuMeal[];
};

export type PushState = { publicKey: string; subscriptions: number };

export type Breakfast = {
  id: number;
  name: string;
  meal: string;
  active: number;
  items: TemplateItem[];
};
