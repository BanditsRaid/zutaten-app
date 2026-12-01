/* Zutaten-Parser: versteht deutsche Mengenangaben wie
 *   "250 Gramm Mehl", "Mehl 250", "zweihundertfünfzig g Zucker",
 *   "ein halber Liter Milch", "2 Eier", "anderthalb TL Salz"
 * und Befehle wie "rückgängig", "fertig", "überspringen", "zurück".
 * Läuft im Browser (window.ZutatenParser) und in Node (module.exports).
 */
(function (root) {
  'use strict';

  // ---------- Einheiten ----------
  const UNIT_MAP = {
    g: 'g', gr: 'g', gramm: 'g', grams: 'g',
    kg: 'kg', kilo: 'kg', kilogramm: 'kg',
    mg: 'mg', milligramm: 'mg',
    ml: 'ml', milliliter: 'ml',
    cl: 'cl', zentiliter: 'cl',
    dl: 'dl', deziliter: 'dl',
    l: 'l', liter: 'l',
    el: 'EL', esslöffel: 'EL', eßlöffel: 'EL',
    tl: 'TL', teelöffel: 'TL',
    löffel: 'Löffel',
    stück: 'Stück', stk: 'Stück', stueck: 'Stück',
    prise: 'Prise', prisen: 'Prise',
    scheibe: 'Scheibe', scheiben: 'Scheibe',
    becher: 'Becher', dose: 'Dose', dosen: 'Dose',
    packung: 'Packung', packungen: 'Packung', päckchen: 'Päckchen',
    tasse: 'Tasse', tassen: 'Tasse',
    glas: 'Glas', gläser: 'Glas',
    handvoll: 'Handvoll', bund: 'Bund',
    zehe: 'Zehe', zehen: 'Zehe',
    schuss: 'Schuss', spritzer: 'Spritzer'
  };

  function normalizeUnit(word) {
    if (!word) return null;
    const w = String(word).toLowerCase().replace(/\.$/, '');
    return UNIT_MAP[w] || null;
  }

  // Dinge, die man eher zählt als wiegt ("2 Eier" -> Stück statt g)
  const COUNTABLE = /^(ei|eier|banane|bananen|apfel|äpfel|zwiebel|zwiebeln|tomate|tomaten|kartoffel|kartoffeln|karotte|karotten|möhre|möhren|zitrone|zitronen|limette|limetten|orange|orangen|paprika|paprikas|gurke|gurken|avocado|avocados|brötchen|semmel|semmeln|knoblauchzehe|knoblauchzehen|toast|toasts|wrap|wraps|tortilla|tortillas|pfirsich|pfirsiche|birne|birnen|kiwi|kiwis|mandarine|mandarinen)$/i;

  function guessUnit(name, defaultUnit) {
    const last = String(name || '').trim().split(/\s+/).pop();
    if (last && COUNTABLE.test(last)) return 'Stück';
    return defaultUnit || 'g';
  }

  // ---------- Zahlwörter ----------
  const SMALL = {
    null: 0, ein: 1, eins: 1, eine: 1, einen: 1, einem: 1, einer: 1, eines: 1,
    zwei: 2, zwo: 2, drei: 3, vier: 4, fünf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9,
    zehn: 10, elf: 11, zwölf: 12, dreizehn: 13, vierzehn: 14, fünfzehn: 15,
    sechzehn: 16, siebzehn: 17, achtzehn: 18, neunzehn: 19
  };
  const TENS = {
    zwanzig: 20, dreißig: 30, dreissig: 30, vierzig: 40, fünfzig: 50,
    sechzig: 60, siebzig: 70, achtzig: 80, neunzig: 90
  };
  // Bruchwörter: nach einer Zahl = Teiler ("drei viertel"), allein = Wert ("halbe")
  const FRACTION_DIVISOR = /^(halb|halbe|halber|halbes|halben|halbem)$/;
  const QUARTER = /^(viertel)$/;
  const THIRD = /^(drittel)$/;

  function wordToNumber(w) {
    if (!w) return null;
    if (Object.prototype.hasOwnProperty.call(SMALL, w)) return SMALL[w];
    if (Object.prototype.hasOwnProperty.call(TENS, w)) return TENS[w];
    if (FRACTION_DIVISOR.test(w)) return 0.5;
    if (w === 'einhalb') return 0.5;
    if (w === 'anderthalb') return 1.5;
    if (w === 'dreiviertel') return 0.75;
    let m = w.match(/^(.+)einhalb$/);            // zweieinhalb, eineinhalb
    if (m) { const b = wordToNumber(m[1]); return b == null ? null : b + 0.5; }

    for (const [word, mult] of [['tausend', 1000], ['hundert', 100]]) {
      const i = w.indexOf(word);
      if (i >= 0) {
        const left = w.slice(0, i);
        let right = w.slice(i + word.length);
        if (right.startsWith('und')) right = right.slice(3);
        const lv = left ? wordToNumber(left) : 1;
        const rv = right ? wordToNumber(right) : 0;
        if (lv == null || rv == null) return null;
        return lv * mult + rv;
      }
    }
    m = w.match(/^(.+?)und(.+)$/);               // fünfundzwanzig
    if (m) {
      const u = wordToNumber(m[1]);
      const t = TENS[m[2]];
      if (u != null && u > 0 && u < 10 && t) return t + u;
    }
    return null;
  }

  function digitToNumber(t) {
    if (t === '½') return 0.5;
    if (t === '¼') return 0.25;
    if (t === '¾') return 0.75;
    let m = t.match(/^(\d+)\/(\d+)$/);
    if (m && +m[2] !== 0) return +m[1] / +m[2];
    if (/^\d{1,3}(\.\d{3})+$/.test(t)) return parseInt(t.replace(/\./g, ''), 10); // 1.000
    if (/^\d+([.,]\d+)?$/.test(t)) return parseFloat(t.replace(',', '.'));
    return null;
  }

  function tokenToNumber(lower) {
    const d = digitToNumber(lower);
    if (d != null) return { value: d, digit: true };
    const w = wordToNumber(lower);
    if (w != null) return { value: w, digit: false };
    return null;
  }

  // Liest ab Position i eine Menge, ggf. über mehrere Tokens.
  function readQuantity(low, i) {
    const first = tokenToNumber(low[i]);
    if (!first) return null;
    let value = first.value;
    let len = 1;
    const next = low[i + 1];

    if (next === 'komma' && low[i + 2]) {                 // "eins komma fünf"
      const dec = low[i + 2];
      const dv = /^\d+$/.test(dec) ? dec : (wordToNumber(dec) != null && wordToNumber(dec) < 10 ? String(wordToNumber(dec)) : null);
      if (dv != null) return { value: parseFloat(value + '.' + dv), len: 3, digit: first.digit };
    }
    if (next && Number.isInteger(value)) {
      if (FRACTION_DIVISOR.test(next)) { value = value / 2; len = 2; }      // "ein halber"
      else if (QUARTER.test(next)) { value = value / 4; len = 2; }          // "drei viertel"
      else if (THIRD.test(next)) { value = value / 3; len = 2; }            // "ein drittel"
      else if (next === 'einhalb') { value = value + 0.5; len = 2; }        // "2 einhalb"
      else if (next === 'und' && low[i + 2] === 'ein' && low[i + 3] && FRACTION_DIVISOR.test(low[i + 3])) {
        value = value + 0.5; len = 4;                                        // "zwei und ein halb"
      }
    }
    return { value, len, digit: first.digit };
  }

  // ---------- Befehle ----------
  const COMMANDS = [
    ['undo', /^(rückgängig|rueckgaengig|lösch\w*|loesch\w*|streich\w*|letzte[ns]? weg|weg damit|falsch)( das| den| die| letzte\w*)?$/],
    ['stop', /^(fertig|stopp?|ende|beenden|aufhören|schluss|das war'?s|das wars)$/],
    ['skip', /^(überspringen|ueberspringen|weiter|nächste[rs]?|naechste[rs]?|skip|gibt'?s nicht|haben wir nicht)$/],
    ['back', /^(zurück|zurueck|vorherige[rs]?|eins zurück|nochmal|noch mal)$/]
  ];

  const FILLERS = new Set(['von', 'vom', 'der', 'die', 'das', 'dem', 'den', 'des', 'noch', 'und',
    'dann', 'bitte', 'also', 'äh', 'ähm', 'öhm', 'hm', 'okay', 'ok', 'jetzt', 'so', 'mit', 'an', 'davon']);

  function cleanTokens(text) {
    const out = [];
    String(text || '').trim().split(/\s+/).forEach(raw => {
      let t = raw.replace(/^[„"'(\[]+|[“"')\].,!?;:]+$/g, '');
      if (!t) return;
      const m = t.match(/^(\d+(?:[.,]\d+)?)([a-zA-ZäöüÄÖÜß]+)\.?$/); // "250g"
      if (m) { out.push(m[1], m[2]); return; }
      out.push(t);
    });
    return out;
  }

  function capitalize(s) {
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
  }

  function stripFillers(tokens) {
    const t = tokens.slice();
    while (t.length && FILLERS.has(t[0].toLowerCase())) t.shift();
    while (t.length && FILLERS.has(t[t.length - 1].toLowerCase())) t.pop();
    return t;
  }

  /**
   * parse(text) liefert:
   *  { type:'command', cmd:'undo'|'stop'|'skip'|'back' }
   *  { type:'entry', amount, unit|null, name|null }   (unit null = nicht gesagt)
   *  { type:'name', name }                            (nur Zutat, keine Menge)
   *  null                                             (nichts Brauchbares)
   */
  function parse(text) {
    const tokens = cleanTokens(text);
    if (!tokens.length) return null;
    const low = tokens.map(t => t.toLowerCase());
    const joined = low.join(' ');

    if (low.length <= 4) {
      for (const [cmd, re] of COMMANDS) if (re.test(joined)) return { type: 'command', cmd };
    }

    // Alle möglichen Mengen sammeln
    const cands = [];
    for (let i = 0; i < low.length; i++) {
      const q = readQuantity(low, i);
      if (q) {
        const unit = normalizeUnit(low[i + q.len]);
        cands.push({ i, len: q.len, value: q.value, digit: q.digit, unit });
        i += q.len - 1;
      }
    }

    if (!cands.length) {
      const name = stripFillers(tokens).join(' ');
      return name ? { type: 'name', name: capitalize(name) } : null;
    }

    // Beste Menge: mit Einheit > als Ziffer > erste
    const pick = cands.find(c => c.unit) || cands.find(c => c.digit) || cands[0];
    const used = pick.len + (pick.unit ? 1 : 0);
    const rest = tokens.slice(0, pick.i).concat(tokens.slice(pick.i + used));

    // Einheit evtl. vor der Zahl ("Gramm 250") oder ohne direkten Anschluss
    let unit = pick.unit;
    if (!unit) {
      const idx = rest.findIndex(t => normalizeUnit(t));
      if (idx >= 0 && rest.length > 1) { unit = normalizeUnit(rest[idx]); rest.splice(idx, 1); }
    }

    const name = stripFillers(rest).join(' ');
    return {
      type: 'entry',
      amount: Math.round(pick.value * 1000) / 1000,
      unit: unit || null,
      name: name ? capitalize(name) : null
    };
  }

  function formatAmount(n) {
    if (n == null || isNaN(n)) return '–';
    return Number(n).toLocaleString('de-DE', { maximumFractionDigits: 2 });
  }

  const api = { parse, normalizeUnit, guessUnit, wordToNumber, formatAmount };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ZutatenParser = api;
})(typeof window !== 'undefined' ? window : this);
