/* Open Food Facts (freie Lebensmittel-Datenbank, https://openfoodfacts.org)
 * Suche: search.openfoodfacts.org (liefert Namen, aber keine Nährwerte)
 * Nährwerte: Produkt-Schnittstelle per Strichcode
 */
(function (root) {
  'use strict';
  const N = root.ZutatenNutrition;
  const SEARCH = 'https://search.openfoodfacts.org/search';
  const PRODUCT = 'https://world.openfoodfacts.org/api/v2/product/';
  const LIST_FIELDS = 'code,product_name,product_name_de,brands,quantity';
  const PRODUCT_FIELDS = 'code,product_name,product_name_de,brands,quantity,nutriments';

  const cleanBrand = b => String((Array.isArray(b) ? b[0] : String(b || '').split(',')[0]) || '').replace(/^[a-z]{2}:/, '').trim();
  const nameOf = p => (p.product_name_de || p.product_name || '').trim();

  async function getJSON(url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error('Open Food Facts antwortet nicht (' + r.status + ')');
    return r.json();
  }

  /** Suche nach Produkten, die in Deutschland verkauft werden -> [{ code, name, brand, quantity }] */
  async function search(query) {
    const q = String(query || '').trim();
    if (!q) return [];
    const params = new URLSearchParams({
      q: q + ' countries:"en:germany"',
      langs: 'de',
      page_size: '25',          // Sortierung nach Relevanz (Beliebtheit liefert bei "Ei" Würstchen)
      fields: LIST_FIELDS
    });
    const j = await getJSON(SEARCH + '?' + params);
    return (j.hits || [])
      .map(p => ({ code: p.code, name: nameOf(p), brand: cleanBrand(p.brands), quantity: p.quantity || '' }))
      .filter(p => p.code && p.name);
  }

  /** Produkt mit Nährwerten -> { code, name, brand, quantity, per100 } oder null */
  async function product(code) {
    const j = await getJSON(PRODUCT + encodeURIComponent(code) + '?fields=' + PRODUCT_FIELDS);
    if (!j || j.status !== 1 || !j.product) return null;
    const p = j.product;
    return { code: p.code || code, name: nameOf(p), brand: cleanBrand(p.brands), quantity: p.quantity || '', per100: N.fromOFF(p) };
  }

  root.ZutatenOFF = { search, product };
})(window);
