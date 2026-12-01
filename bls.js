/* Bundeslebensmittelschlüssel (BLS) 4.0 – lokale Suche in bls.json
 * Quelle: Max Rubner-Institut (2025), Lizenz CC BY 4.0, https://blsdb.de
 */
(function (root) {
  'use strict';

  let data = null;
  let index = null;
  let loading = null;

  function load() {
    if (data) return Promise.resolve(data);
    if (!loading) {
      loading = fetch('bls.json')
        .then(r => { if (!r.ok) throw new Error('BLS-Daten nicht ladbar (' + r.status + ')'); return r.json(); })
        .then(d => { setData(d); return d; })
        .catch(e => { loading = null; throw e; });
    }
    return loading;
  }

  const words = s => String(s || '').toLowerCase().split(/[^a-zäöüß0-9]+/).filter(Boolean);
  const compact = s => words(s).join('');

  function setData(d) {
    data = d;
    index = d.foods.map(row => ({ row, words: words(row[1]), compact: compact(row[1]) }));
  }

  // Alltagswort -> Begriffe, unter denen das BLS das Lebensmittel führt
  const SYNONYMS = {
    ei: ['hühnerei roh', 'hühnerei'], eier: ['hühnerei roh', 'hühnerei'], eigelb: ['hühnerei eigelb'], eiweiß: ['hühnerei eiklar'],
    milch: ['vollmilch frisch', 'milch fettarm frisch'], vollmilch: ['vollmilch frisch'],
    mehl: ['weizen mehl type 405', 'weizen mehl'], weizenmehl: ['weizen mehl'], dinkelmehl: ['dinkel mehl'],
    quark: ['speisequark'], magerquark: ['speisequark magerstufe'], erdnussbutter: ['erdnussbutter'],
    nudeln: ['teigwaren', 'nudeln'], zwiebel: ['speisezwiebel', 'zwiebel'], zwiebeln: ['speisezwiebel', 'zwiebel'],
    zucker: ['zucker weiß'], butter: ['butter mild gesäuert'],
    öl: ['rapsöl', 'olivenöl'], karotte: ['karotte', 'möhre'], möhre: ['möhre', 'karotte'], sahne: ['schlagsahne', 'sahne']
  };

  // Einzahl-Formen mitprobieren (Bananen -> Banane, Tomaten -> Tomate, Eier -> Ei)
  function variants(term) {
    const v = [term];
    if (term.length > 4) {
      if (term.endsWith('n')) v.push(term.slice(0, -1));
      if (term.endsWith('en') || term.endsWith('er')) v.push(term.slice(0, -2));
      if (term.endsWith('s') || term.endsWith('e')) v.push(term.slice(0, -1));
    }
    return v;
  }

  /** Wie gut passt ein Suchbegriff (evtl. mehrere Wörter) zu einem Eintrag? 0 = gar nicht */
  function matchScore(entry, phrase) {
    const parts = words(phrase);
    const joined = parts.join('');
    if (!joined) return 0;
    if (entry.compact === joined) return 100;
    if (parts.every(p => entry.words.includes(p))) return entry.words[0] === parts[0] ? 90 : 60;
    // "Haferflocken" = "Hafer Flocken": zusammengezogen am Anfang, nur an Wortgrenzen
    let acc = '';
    for (const w of entry.words) {
      acc += w;
      if (acc === joined) return 85;
    }
    if (entry.compact.startsWith(joined)) return 55;
    if (parts.length === 1 && joined.length >= 4 && entry.words.some(w => w.startsWith(joined))) return 40;
    if (joined.length >= 5 && entry.compact.includes(joined)) return 25;
    return 0;
  }

  function rank(entry, base) {
    let s = base;
    if (entry.words.includes('roh')) s += 8;
    if (/^[XY]/.test(entry.row[0])) s -= 15;                 // zubereitete Rezepte
    s -= Math.min(entry.compact.length, 80) / 8;             // kurze Namen zuerst
    return s;
  }

  /** Suche -> [{ code, name }] */
  function search(query, limit) {
    if (!index) return [];
    const q = words(query).join(' ');
    if (!q) return [];
    // Ganze Eingabe, Synonyme, Einzahl; bei mehreren Wörtern auch einzeln (Markennamen fallen so weg)
    const phrases = [];
    const add = (p, bonus) => { phrases.push([p, bonus]); };
    const expand = (term, bonus) => {
      (SYNONYMS[term] || []).forEach((s, i) => add(s, bonus + 20 - i * 5));
      variants(term).forEach((v, i) => add(v, bonus - i * 6));
    };
    expand(q, 0);
    const parts = q.split(' ');
    if (parts.length > 1) parts.forEach((p, i) => { if (p.length >= 3) expand(p, i === parts.length - 1 ? -25 : -40); });

    const hits = [];
    for (const entry of index) {
      let best = -Infinity;
      for (const [p, bonus] of phrases) {
        const s = matchScore(entry, p);
        if (s) best = Math.max(best, s + bonus);
      }
      if (best > -Infinity) hits.push({ s: rank(entry, best), entry });
    }
    hits.sort((a, b) => b.s - a.s);
    return hits.slice(0, limit || 8).map(h => ({ code: h.entry.row[0], name: h.entry.row[1] }));
  }

  /** Eintrag -> { code, name, per100, micro } */
  function get(code) {
    const entry = index && index.find(e => e.row[0] === code);
    if (!entry) return null;
    const row = entry.row;
    const per100 = {}, micro = {};
    data.macros.forEach((k, i) => { per100[k] = row[2 + i]; });
    data.micros.forEach((k, i) => { micro[k] = row[2 + data.macros.length + i]; });
    return { code: row[0], name: row[1], per100, micro };
  }

  const api = { load, setData, search, get };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ZutatenBLS = api;
})(typeof window !== 'undefined' ? window : this);
