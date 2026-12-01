/* Nährwert-Rechnung: Mengen in Gramm umrechnen, Werte pro Zutat und Summen bilden.
 * Ein "food" sieht so aus:
 *   { name, brand, per100: { kcal, fat, satFat, carbs, sugar, fiber, protein, salt },
 *     density (g pro ml, Standard 1), unitWeights: { 'Stück': 60, EL: 12 } }
 * Läuft im Browser (window.ZutatenNutrition) und in Node (module.exports).
 */
(function (root) {
  'use strict';

  const KEYS = ['kcal', 'fat', 'satFat', 'carbs', 'sugar', 'fiber', 'protein', 'salt'];
  const LABELS = {
    kcal: 'Energie', fat: 'Fett', satFat: 'davon gesättigte Fettsäuren', carbs: 'Kohlenhydrate',
    sugar: 'davon Zucker', fiber: 'Ballaststoffe', protein: 'Eiweiß', salt: 'Salz'
  };
  const SUB = { satFat: true, sugar: true };   // eingerückte "davon"-Zeilen

  const MASS = { g: 1, kg: 1000, mg: 0.001 };
  const VOLUME = { ml: 1, cl: 10, dl: 100, l: 1000 };
  const SPOON = { EL: 15, TL: 5, 'Löffel': 15, Prise: 0.5 };   // grobe Standardwerte

  const isVolume = unit => Object.prototype.hasOwnProperty.call(VOLUME, unit);
  const isMass = unit => Object.prototype.hasOwnProperty.call(MASS, unit);
  // Einheiten, für die man ein Gewicht pro Einheit braucht (Stück, Scheibe, Becher …)
  const needsUnitWeight = unit => !!unit && !isMass(unit) && !isVolume(unit) && !SPOON[unit];

  /** Menge -> Gramm. null, wenn das Gewicht pro Einheit unbekannt ist. */
  function toGrams(amount, unit, food) {
    if (amount == null || isNaN(amount)) return null;
    unit = unit || 'g';
    const custom = food && food.unitWeights && food.unitWeights[unit];
    if (isMass(unit)) return amount * MASS[unit];
    if (isVolume(unit)) return amount * VOLUME[unit] * ((food && food.density) || 1);
    if (custom) return amount * custom;
    if (SPOON[unit]) return amount * SPOON[unit];
    return null;
  }

  /** Werte einer Zutat: { status: 'ok'|'nofood'|'noweight', grams, values } */
  function itemNutrients(item, food) {
    if (!food || !food.per100) return { status: 'nofood' };
    const grams = toGrams(item.amount, item.unit, food);
    if (grams == null) return { status: 'noweight' };
    const values = {};
    KEYS.forEach(k => {
      const v = food.per100[k];
      values[k] = v == null || isNaN(v) ? null : v * grams / 100;
    });
    return { status: 'ok', grams, values };
  }

  /**
   * Summe über alle Zutaten.
   * getFood(item) liefert das passende food oder null.
   * -> { total, perPortion, portions, missing: [{item, status}], partial: [keys ohne Wert bei manchen Zutaten], grams }
   */
  function sumNutrients(items, getFood, portions) {
    const total = {};
    KEYS.forEach(k => { total[k] = 0; });
    const missing = [];
    const partial = new Set();
    let grams = 0;
    (items || []).forEach(item => {
      const r = itemNutrients(item, getFood(item));
      if (r.status !== 'ok') { missing.push({ item, status: r.status }); return; }
      grams += r.grams;
      KEYS.forEach(k => {
        if (r.values[k] == null) partial.add(k);
        else total[k] += r.values[k];
      });
    });
    const p = Math.max(1, Number(portions) || 1);
    const perPortion = {};
    KEYS.forEach(k => { perPortion[k] = total[k] / p; });
    return { total, perPortion, portions: p, missing, partial: Array.from(partial), grams };
  }

  function num(v) {
    if (v == null || v === '') return null;
    const n = typeof v === 'string' ? parseFloat(v.replace(',', '.')) : Number(v);
    return isNaN(n) ? null : n;
  }

  /** Open-Food-Facts-Produkt -> per100 */
  function fromOFF(product) {
    const n = (product && product.nutriments) || {};
    let kcal = num(n['energy-kcal_100g']);
    if (kcal == null) {
      const kj = num(n['energy-kj_100g']) != null ? num(n['energy-kj_100g']) : num(n.energy_100g);
      if (kj != null) kcal = kj / 4.184;
    }
    let salt = num(n.salt_100g);
    if (salt == null && num(n.sodium_100g) != null) salt = num(n.sodium_100g) * 2.5;
    return {
      kcal,
      fat: num(n.fat_100g),
      satFat: num(n['saturated-fat_100g']),
      carbs: num(n.carbohydrates_100g),
      sugar: num(n.sugars_100g),
      fiber: num(n.fiber_100g),
      protein: num(n.proteins_100g),
      salt
    };
  }

  /** Anzeige: kcal ganzzahlig, Salz 2 Nachkommastellen, sonst 1 */
  function format(key, v) {
    if (v == null || isNaN(v)) return '–';
    const digits = key === 'kcal' ? 0 : key === 'salt' ? 2 : 1;
    const s = Number(v).toLocaleString('de-DE', { minimumFractionDigits: 0, maximumFractionDigits: digits });
    return key === 'kcal' ? s + ' kcal' : s + ' g';
  }

  const api = { KEYS, LABELS, SUB, toGrams, itemNutrients, sumNutrients, fromOFF, format, num, isVolume, needsUnitWeight };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ZutatenNutrition = api;
})(typeof window !== 'undefined' ? window : this);
