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

  // ---------- Vitamine, Mineralstoffe, Fettsäuren (Werte pro 100 g aus dem BLS) ----------
  // [Schlüssel, Name, Einheit wie im BLS, EU-Referenzmenge in dieser Einheit | null]
  // Referenzmengen für Erwachsene: Verordnung (EU) Nr. 1169/2011, Anhang XIII
  const MICRO = [
    { title: 'Vitamine', rows: [
      ['vitA', 'Vitamin A', 'µg', 800], ['vitD', 'Vitamin D', 'µg', 5], ['vitE', 'Vitamin E', 'mg', 12], ['vitK', 'Vitamin K', 'µg', 75],
      ['vitC', 'Vitamin C', 'mg', 80], ['b1', 'Vitamin B1 (Thiamin)', 'mg', 1.1], ['b2', 'Vitamin B2 (Riboflavin)', 'mg', 1.4],
      ['niacin', 'Niacin', 'mg', 16], ['panto', 'Pantothensäure', 'mg', 6], ['b6', 'Vitamin B6', 'µg', 1400],
      ['biotin', 'Biotin', 'µg', 50], ['folate', 'Folat', 'µg', 200], ['b12', 'Vitamin B12', 'µg', 2.5] ] },
    { title: 'Mineralstoffe', rows: [
      ['potassium', 'Kalium', 'mg', 2000], ['chloride', 'Chlorid', 'mg', 800], ['calcium', 'Calcium', 'mg', 800],
      ['phosphorus', 'Phosphor', 'mg', 700], ['magnesium', 'Magnesium', 'mg', 375], ['iron', 'Eisen', 'mg', 14],
      ['zinc', 'Zink', 'mg', 10], ['copper', 'Kupfer', 'µg', 1000], ['manganese', 'Mangan', 'µg', 2000],
      ['fluoride', 'Fluorid', 'µg', 3500], ['chromium', 'Chrom', 'µg', 40], ['molybdenum', 'Molybdän', 'µg', 50],
      ['iodine', 'Jod', 'µg', 150] ] },
    { title: 'Fettsäuren', rows: [
      ['mufa', 'Einfach ungesättigt', 'g', null], ['pufa', 'Mehrfach ungesättigt', 'g', null],
      ['omega3', 'Omega-3', 'g', null], ['omega6', 'Omega-6', 'g', null], ['cholesterol', 'Cholesterin', 'mg', null] ] }
  ];
  const MICRO_KEYS = MICRO.reduce((a, g) => a.concat(g.rows.map(r => r[0])), []);

  /**
   * Summe der Zusatzwerte. Zutaten ohne BLS-Referenz oder ohne Gewicht fehlen.
   * -> { total: {key: Zahl|null}, perPortion, portions, covered, count, missing: [Namen], incomplete: {key: true} }
   */
  function sumMicros(items, getFood, portions) {
    const total = {}, incomplete = {}, missing = [];
    MICRO_KEYS.forEach(k => { total[k] = null; });
    let covered = 0;
    (items || []).forEach(item => {
      const food = getFood(item);
      const grams = food && food.micro ? toGrams(item.amount, item.unit, food) : null;
      if (grams == null) { missing.push(item.name); return; }
      covered++;
      MICRO_KEYS.forEach(k => {
        const v = food.micro[k];
        if (v == null || isNaN(v)) incomplete[k] = true;
        else total[k] = (total[k] || 0) + v * grams / 100;
      });
    });
    if (missing.length) MICRO_KEYS.forEach(k => { incomplete[k] = true; });
    const p = Math.max(1, Number(portions) || 1);
    const perPortion = {};
    MICRO_KEYS.forEach(k => { perPortion[k] = total[k] == null ? null : total[k] / p; });
    return { total, perPortion, portions: p, covered, count: (items || []).length, missing, incomplete };
  }

  /** Menge mit passender Einheit, große µg/mg-Werte werden umgerechnet */
  function formatMicro(v, unit) {
    if (v == null || isNaN(v)) return '–';
    let value = v, u = unit;
    if (u === 'µg' && value >= 1000) { value /= 1000; u = 'mg'; }
    if (u === 'mg' && value >= 1000) { value /= 1000; u = 'g'; }
    const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
    return Number(value).toLocaleString('de-DE', { maximumFractionDigits: digits }) + ' ' + u;
  }

  /** Anteil an der Referenzmenge in Prozent, null ohne Referenz */
  const percentOf = (v, ref) => (v == null || !ref ? null : Math.round(v / ref * 100));

  // ---------- Tage ----------
  const pad2 = n => String(n).padStart(2, '0');

  /** Tag in lokaler Zeit als "JJJJ-MM-TT" (Tagesgrenze 00:00) */
  function dayKey(ts) {
    const d = new Date(ts);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  /**
   * Werte einer Mahlzeit für die Menge, die gegessen wurde (entry.eaten von entry.portions Portionen).
   * Verdichtete Mahlzeiten (entry.compact) rechnen mit der gespeicherten Summe.
   */
  function mealTotals(entry, getFood) {
    const portions = Math.max(1, Number(entry.portions) || 1);
    const eaten = entry.eaten == null ? 1 : Number(entry.eaten);
    const f = eaten / portions;
    const items = (entry.items || []).length;
    const macro = {}, micro = {};
    let missingMacro, missingMicro, incompleteMicro, microCovered;
    if (entry.compact && entry.sum) {
      const s = entry.sum;
      KEYS.forEach(k => { macro[k] = (s.macro[k] || 0) * f; });
      MICRO_KEYS.forEach(k => { micro[k] = s.micro[k] == null ? null : s.micro[k] * f; });
      missingMacro = s.missingMacro || [];
      missingMicro = s.missingMicro || [];
      incompleteMicro = s.incompleteMicro || {};
      microCovered = items - missingMicro.length;
    } else {
      const a = sumNutrients(entry.items, getFood, 1);
      const b = sumMicros(entry.items, getFood, 1);
      KEYS.forEach(k => { macro[k] = a.total[k] * f; });
      MICRO_KEYS.forEach(k => { micro[k] = b.total[k] == null ? null : b.total[k] * f; });
      missingMacro = a.missing.map(m => m.item.name);
      missingMicro = b.missing;
      incompleteMicro = b.incomplete;
      microCovered = b.covered;
    }
    return { macro, micro, missingMacro, missingMicro, incompleteMicro, microCovered, items };
  }

  /** Summe über mehrere Mahlzeiten (z. B. ein Tag) */
  function sumDay(entries, getFood) {
    const macro = {}, micro = {}, incompleteMicro = {};
    KEYS.forEach(k => { macro[k] = 0; });
    MICRO_KEYS.forEach(k => { micro[k] = null; });
    const missingMacro = [], missingMicro = [];
    let items = 0, microCovered = 0;
    (entries || []).forEach(e => {
      const t = mealTotals(e, getFood);
      KEYS.forEach(k => { macro[k] += t.macro[k]; });
      MICRO_KEYS.forEach(k => {
        if (t.micro[k] != null) micro[k] = (micro[k] || 0) + t.micro[k];
        if (t.incompleteMicro[k]) incompleteMicro[k] = true;
      });
      t.missingMacro.forEach(n => { if (!missingMacro.includes(n)) missingMacro.push(n); });
      t.missingMicro.forEach(n => { if (!missingMicro.includes(n)) missingMicro.push(n); });
      items += t.items;
      microCovered += t.microCovered;
    });
    return { macro, micro, incompleteMicro, missingMacro, missingMicro, items, microCovered, meals: (entries || []).length };
  }

  /**
   * Alte Mahlzeit verdichten: Lebensmittelkopien weg, fertige Summe bleibt.
   * Nur wenn alle Etikettwerte berechenbar sind; sonst null (die Kopien bleiben, damit man noch zuordnen kann).
   */
  function compactEntry(entry, getFood) {
    if (entry.compact) return entry;
    const a = sumNutrients(entry.items, getFood, 1);
    if (a.missing.length) return null;
    const b = sumMicros(entry.items, getFood, 1);
    return Object.assign({}, entry, {
      compact: true,
      items: entry.items.map(it => ({ name: it.name, amount: it.amount, unit: it.unit })),
      sum: { macro: a.total, micro: b.total, incompleteMicro: b.incomplete, missingMicro: b.missing, missingMacro: [] }
    });
  }

  const api = { KEYS, LABELS, SUB, MICRO, MICRO_KEYS, toGrams, itemNutrients, sumNutrients, sumMicros, fromOFF, format, formatMicro, percentOf, num, isVolume, needsUnitWeight, dayKey, mealTotals, sumDay, compactEntry };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ZutatenNutrition = api;
})(typeof window !== 'undefined' ? window : this);
