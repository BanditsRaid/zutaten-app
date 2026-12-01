/* Wörterbuch-Korrektur: gleicht falsch verstandene Zutaten mit eigenen Wörtern ab.
 *   "skr" -> "Skyr", "Toro" -> "KoRo"
 * Reihenfolge: gelernte Korrektur > exaktes Wort > ähnlich klingendes Wort.
 */
(function (root) {
  'use strict';

  const DEFAULT_WORDS = ['Skyr', 'KoRo'];

  // Alltagswörter werden nie "verbessert" (sonst würde z. B. aus Reis plötzlich Eis)
  const COMMON = new Set(('mehl zucker salz pfeffer milch wasser butter öl olivenöl reis eis ei eier nudeln hafer haferflocken ' +
    'quark joghurt sahne käse banane apfel beeren honig nüsse mandeln kakao zimt hefe senf essig tofu mais lachs ' +
    'huhn hähnchen rind pute wurst brot toast tomate tomaten zwiebel kartoffeln karotte gurke paprika bohnen linsen ' +
    'mohn rum kokos soja dinkel roggen obst saft').split(' '));

  const norm = s => String(s || '').toLowerCase().trim();

  // Laute, die die Erkennung leicht verwechselt, zählen nur halb
  const GROUPS = ['aeiouyäöü', 'ktpgdbcq', 'mn', 'szßx', 'fvw'];
  function subCost(a, b) {
    if (a === b) return 0;
    return GROUPS.some(g => g.includes(a) && g.includes(b)) ? 0.5 : 1;
  }
  function distance(a, b) {
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      for (let j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + subCost(a[i - 1], b[j - 1]));
      }
      prev = cur;
    }
    return prev[b.length];
  }

  // Gleiches Konsonantengerüst ("skr" = "skyr")
  const skeleton = s => s.replace(/ck/g, 'k').replace(/c/g, 'k').replace(/[aeiouyäöüh\s-]/g, '').replace(/(.)\1+/g, '$1');

  // Bewertung: 0 = exakt, kleiner = ähnlicher, null = passt nicht
  function score(heard, word) {
    if (heard === word) return 0;
    if (COMMON.has(heard) || Math.min(heard.length, word.length) < 3) return null;
    const sk = skeleton(heard);
    if (sk.length >= 2 && sk === skeleton(word) && Math.abs(heard.length - word.length) <= 2) return 0.4;
    const d = distance(heard, word);
    const limit = word.length <= 4 ? 1 : word.length <= 7 ? 1.5 : 2;
    return d <= limit ? d : null;
  }

  function bestWord(heard, words) {
    let best = null;
    for (const w of words) {
      const s = score(heard, norm(w));
      if (s != null && (!best || s < best.score)) best = { word: w, score: s };
    }
    return best;
  }

  /** Liefert { name, score }. score: -1 gelernt, 0 exakt, >0 ähnlich, null unbekannt */
  function match(name, words, aliases) {
    const n = norm(name);
    if (!n) return { name, score: null };
    aliases = aliases || {};
    const has = k => Object.prototype.hasOwnProperty.call(aliases, k);
    if (has(n)) return { name: aliases[n], score: -1 };
    const whole = bestWord(n, words);
    if (whole) return { name: whole.word, score: whole.score };

    // sonst Wort für Wort ("Toro Erdnussmus")
    let total = null;
    const parts = String(name).trim().split(/\s+/).map(p => {
      const k = norm(p);
      const hit = has(k) ? { word: aliases[k], score: -1 } : bestWord(k, words);
      if (!hit) return p;
      total = total == null ? hit.score : Math.max(total, hit.score);
      return hit.word;
    });
    return { name: parts.join(' '), score: total };
  }

  const isCommon = w => COMMON.has(norm(w));

  const api = { match, isCommon, distance, DEFAULT_WORDS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ZutatenVocab = api;
})(typeof window !== 'undefined' ? window : this);
