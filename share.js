/* Mahlzeit als Link verschicken und wieder einlesen.
 * Die Mahlzeit steckt komprimiert im Teil nach dem "#" der Adresse (wird nie an einen Server geschickt).
 * Vitamine & Co. stehen nicht im Link: Es wird nur der BLS-Code mitgegeben, die Empfänger-App holt die Werte aus ihrer bls.json.
 * Der Link ist fremde Eingabe -> decode() prüft alles streng.
 */
(function (root) {
  'use strict';
  const N = root.ZutatenNutrition;

  const VERSION = 1;
  const MAX_ITEMS = 60;
  const MAX_PAYLOAD = 60000;        // Zeichen
  const MAX_JSON = 200000;          // Bytes nach dem Entpacken (Schutz vor "Zip-Bomben")

  // ---------- Base64url ----------
  function toB64url(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function fromB64url(str) {
    const s = str.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(s + '='.repeat((4 - s.length % 4) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  // ---------- Komprimieren ----------
  const canCompress = typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';

  async function deflate(bytes) {
    const cs = new CompressionStream('deflate-raw');
    const w = cs.writable.getWriter();
    w.write(bytes); w.close();
    return new Uint8Array(await new Response(cs.readable).arrayBuffer());
  }

  async function inflate(bytes) {
    const ds = new DecompressionStream('deflate-raw');
    const w = ds.writable.getWriter();
    w.write(bytes).catch(() => {}); w.close().catch(() => {});
    const reader = ds.readable.getReader();
    const chunks = []; let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_JSON) { reader.cancel().catch(() => {}); throw new Error('zu groß'); }
      chunks.push(value);
    }
    const out = new Uint8Array(total); let o = 0;
    chunks.forEach(c => { out.set(c, o); o += c.length; });
    return out;
  }

  // ---------- Kodieren ----------
  const round = v => (v == null || !isFinite(v) ? null : Math.round(v * 1000) / 1000);

  /** entry: Mahlzeit aus dem Verlauf; getFood(item) liefert das Lebensmittel (mit per100, density, unitWeights, ref) oder null */
  async function encode(entry, getFood) {
    const foods = [], index = {};
    const items = entry.items.filter(it => it.amount != null).map(it => {
      const f = getFood(it);
      let idx = -1;
      if (f && f.per100) {
        const key = String(it.name).toLowerCase().trim();
        if (index[key] == null) {
          index[key] = foods.length;
          foods.push({
            n: f.name || '', b: f.brand || '',
            k: N.KEYS.map(k => round(f.per100[k])),
            ds: f.density && f.density !== 1 ? f.density : undefined,
            w: f.unitWeights && Object.keys(f.unitWeights).length ? f.unitWeights : undefined,
            r: f.ref ? f.ref.code : undefined, rn: f.ref ? f.ref.name : undefined
          });
        }
        idx = index[key];
      }
      return [it.name, round(it.amount), it.unit, idx];
    });
    const json = JSON.stringify({ v: VERSION, id: String(entry.id || ''), t: entry.title, d: entry.date, p: entry.portions || 1, i: items, f: foods });
    const bytes = new TextEncoder().encode(json);
    if (canCompress) return 'z.' + toB64url(await deflate(bytes));
    return 'j.' + toB64url(bytes);
  }

  const linkFor = (payload, base) => (base || (location.origin + location.pathname)) + '#m=' + payload;

  // ---------- Einlesen & Prüfen ----------
  const fail = msg => { throw new Error(msg); };
  const isNum = v => typeof v === 'number' && isFinite(v);
  const str = (v, max, what) => {
    if (typeof v !== 'string') fail(what + ' fehlt');
    const s = v.replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (s.length > max) fail(what + ' ist zu lang');
    return s;
  };
  const num = (v, min, max, what) => { if (!isNum(v) || v < min || v > max) fail(what + ' ist ungültig'); return v; };

  /** Link oder nackten Text -> Nutzdaten (oder null, wenn nichts Passendes enthalten ist) */
  function extract(text) {
    const s = String(text || '');
    let m = s.match(/#m=([A-Za-z0-9_\-.]+)/);
    if (!m) m = s.match(/(?:^|\s)([zj]\.[A-Za-z0-9_\-]+)/);
    return m ? m[1] : null;
  }

  async function decode(text) {
    const payload = extract(text);
    if (!payload) fail('Hier steckt keine Mahlzeit drin. Bitte den ganzen Link einfügen.');
    if (payload.length > MAX_PAYLOAD) fail('Der Link ist zu groß.');
    let data;
    try {
      const kind = payload.slice(0, 2), body = fromB64url(payload.slice(2));
      let bytes;
      if (kind === 'z.') {
        if (!canCompress) fail('Dieser Browser kann den Link nicht entpacken. Bitte ein aktuelles Chrome oder Safari nutzen.');
        bytes = await inflate(body);
      } else if (kind === 'j.') bytes = body;
      else fail('x');
      data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch (e) {
      if (/Browser kann/.test(e.message)) throw e;
      fail('Der Link ist unvollständig oder beschädigt. Bitte den ganzen Link nochmal schicken lassen.');
    }
    return validate(data);
  }

  function validate(d) {
    if (!d || typeof d !== 'object') fail('Unlesbare Mahlzeit.');
    if (d.v !== VERSION) fail('Die Mahlzeit stammt aus einer anderen App-Version. Bitte beide Handys aktualisieren.');
    if (!Array.isArray(d.i) || !d.i.length) fail('Die Mahlzeit enthält keine Zutaten.');
    if (d.i.length > MAX_ITEMS) fail('Zu viele Zutaten.');
    if (!Array.isArray(d.f) || d.f.length > MAX_ITEMS) fail('Ungültige Lebensmittelliste.');

    const foods = d.f.map(f => {
      if (!f || typeof f !== 'object') fail('Ungültiges Lebensmittel.');
      if (!Array.isArray(f.k) || f.k.length !== N.KEYS.length) fail('Ungültige Nährwerte.');
      const per100 = {};
      N.KEYS.forEach((k, i) => { per100[k] = f.k[i] == null ? null : num(f.k[i], 0, 100000, 'Nährwert'); });
      const unitWeights = {};
      if (f.w != null) {
        if (typeof f.w !== 'object' || Array.isArray(f.w)) fail('Ungültige Einheitengewichte.');
        Object.keys(f.w).slice(0, 12).forEach(u => { unitWeights[str(u, 20, 'Einheit')] = num(f.w[u], 0.001, 100000, 'Gewicht'); });
      }
      return {
        name: str(f.n == null ? '' : f.n, 120, 'Name'), brand: str(f.b == null ? '' : f.b, 120, 'Marke'),
        per100, unitWeights,
        density: f.ds == null ? 1 : num(f.ds, 0.01, 20, 'Dichte'),
        ref: f.r == null ? null : { code: str(f.r, 12, 'BLS-Code'), name: str(f.rn == null ? '' : f.rn, 160, 'BLS-Name') }
      };
    });

    const items = d.i.map(it => {
      if (!Array.isArray(it) || it.length !== 4) fail('Ungültige Zutat.');
      const idx = it[3];
      if (!Number.isInteger(idx) || idx < -1 || idx >= foods.length) fail('Ungültiger Verweis.');
      return {
        name: str(it[0], 80, 'Zutat') || fail('Zutat ohne Namen.'),
        amount: num(it[1], 0, 1000000, 'Menge'),
        unit: str(it[2], 20, 'Einheit') || 'g',
        food: idx === -1 ? null : foods[idx]
      };
    });

    return {
      id: str(d.id == null ? '' : d.id, 40, 'Kennung'),
      title: str(d.t, 120, 'Titel') || 'Mahlzeit',
      date: num(d.d, 946684800000, 4102444800000, 'Datum'),   // 2000 … 2100
      portions: num(d.p, 1, 50, 'Portionen'),
      items
    };
  }

  root.ZutatenShare = { encode, decode, extract, linkFor, canCompress };
})(typeof window !== 'undefined' ? window : this);
