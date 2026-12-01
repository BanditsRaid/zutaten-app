/* Zutaten-Diktat – App-Logik */
(function () {
  'use strict';
  const P = window.ZutatenParser;
  const $ = s => document.querySelector(s);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  // ---------- Speicher (nur lokal auf dem Gerät) ----------
  const store = {
    get(k, d) { try { const v = localStorage.getItem('zl.' + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) {
      try { localStorage.setItem('zl.' + k, JSON.stringify(v)); return true; } catch (e) {
        toast('Speicher des Browsers ist voll oder gesperrt. Änderungen gehen verloren, sobald du die App schließt.', 7000);
        return false;
      }
    }
  };
  let settings = Object.assign({ speak: true, defaultUnit: 'g', goals: {} }, store.get('settings', {}));
  let session = store.get('session', null);
  let recipes = store.get('recipes', [{
    id: 'demo', name: 'Porridge (Beispiel)',
    items: [{ name: 'Haferflocken', unit: 'g' }, { name: 'Milch', unit: 'ml' }, { name: 'Banane', unit: 'g' }, { name: 'Erdnussbutter', unit: 'g' }]
  }]);
  let history = store.get('history', []);
  let resultEntry = null;     // gerade angezeigtes Ergebnis
  let editingRecipeId = null;
  let pending = null;         // Freihand: { name } oder { amount, unit } wartet auf die andere Hälfte

  const saveSession = () => store.set('session', session);

  // ---------- Eigenes Wörterbuch ----------
  const V = window.ZutatenVocab;
  let words = store.get('words', V.DEFAULT_WORDS.slice());
  let aliases = store.get('aliases', {});     // "toro" -> "KoRo"

  function allWords() {
    const list = words.concat(...recipes.map(r => r.items.map(i => i.name)));
    return Array.from(new Set(list));
  }

  // Aus den Vorschlägen der Erkennung den nehmen, der am besten zum Wörterbuch passt
  function pickAlternative(alts) {
    const first = P.parse(alts[0]);
    if (!first || first.type === 'command' || !first.name) return alts[0];
    const known = allWords();
    let best = alts[0], bestScore = Infinity;
    alts.forEach(text => {
      const r = P.parse(text);
      if (!r || r.type !== first.type || r.amount !== first.amount || !r.name) return;
      const s = V.match(r.name, known, aliases).score;
      if (s != null && s < bestScore) { best = text; bestScore = s; }
    });
    return best;
  }

  // Merkt sich eine Handkorrektur für das nächste Mal
  function learn(heard, correct) {
    const key = String(heard || '').toLowerCase().trim();
    if (!key || !correct || key === correct.toLowerCase()) return;
    if (!words.some(w => w.toLowerCase() === correct.toLowerCase())) { words.push(correct); store.set('words', words); }
    if (V.isCommon(key)) return;             // Alltagswörter nie umbiegen
    delete aliases[correct.toLowerCase()];   // verhindert Hin-und-her
    aliases[key] = correct;
    store.set('aliases', aliases);
    toast(`Gemerkt: „${heard}“ → ${correct}`, 3500);
  }

  function renderAliases() {
    const ul = $('#aliasList'); ul.innerHTML = '';
    Object.keys(aliases).forEach(k => {
      const li = el('li');
      const del = el('button', 'link', 'löschen');
      del.addEventListener('click', () => { delete aliases[k]; store.set('aliases', aliases); renderAliases(); });
      li.append(el('span', '', `„${k}“ → ${aliases[k]}`), del);
      ul.append(li);
    });
    if (!Object.keys(aliases).length) ul.append(el('li', 'empty', 'Noch nichts gelernt.'));
  }

  // ---------- Bildschirme ----------
  function show(id) {
    if (id !== 'foodPick') stopScanner();
    document.querySelectorAll('.screen').forEach(s => { s.hidden = s.id !== id; });
    window.scrollTo(0, 0);
    if (id === 'home') renderHome();
    if (id === 'result') renderResult();
    if (id === 'foods') renderFoods();
    if (id === 'day') renderDay();
    if (id === 'days') renderDays();
  }

  let toastTimer;
  function toast(msg, ms) {
    const t = $('#toast');
    t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), ms || 2500);
  }

  // ---------- Bildschirm anlassen ----------
  let wakeLock = null;
  async function acquireWakeLock() {
    try { if ('wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } } catch (e) { /* nicht unterstützt */ }
  }
  function releaseWakeLock() { if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; } }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && listening) acquireWakeLock(); });

  // ---------- Spracherkennung ----------
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null;
  let listening = false;     // Nutzer will, dass zugehört wird
  let running = false;       // Erkennung läuft gerade wirklich
  let paused = false;        // kurz pausiert, während die App selbst spricht
  let ignoreUntilEnd = false;
  let silenceTimer = null;
  let lastHandled = { text: '', at: 0 };

  function ensureRec() {
    if (rec) return;
    rec = new SR();
    rec.lang = 'de-DE';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 5;
    rec.onstart = () => { running = true; ignoreUntilEnd = false; updateMic(); };
    rec.onresult = e => {
      if (ignoreUntilEnd || paused) return;
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) handleUtterance(pickAlternative(Array.from(r, a => a.transcript)));
        else interim += r[0].transcript;
      }
      $('#interim').textContent = interim;
      // Manche Geräte (v. a. iPhone) schließen Sätze nie ab -> nach kurzer Stille selbst abschließen
      clearTimeout(silenceTimer);
      if (interim.trim()) {
        silenceTimer = setTimeout(() => {
          ignoreUntilEnd = true;
          $('#interim').textContent = '';
          handleUtterance(interim);
          try { rec.abort(); } catch (err) { /* egal */ }
        }, 1600);
      }
    };
    rec.onerror = e => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        listening = false; releaseWakeLock();
        toast('Mikrofon ist nicht erlaubt. Bitte in den Browser-Einstellungen freigeben.', 5000);
      } else if (e.error === 'network') {
        toast('Spracherkennung braucht eine Internetverbindung.', 4000);
      }
      updateMic();
    };
    rec.onend = () => {
      running = false;
      clearTimeout(silenceTimer);
      updateMic();
      if (listening && !paused) setTimeout(safeStart, 250);   // automatisch weiter zuhören
    };
  }

  function safeStart() {
    if (!listening || running || paused) return;
    try { rec.start(); } catch (e) { /* läuft schon */ }
  }

  function startListening() {
    if (!SR) {
      toast('Dieser Browser kann keine Spracherkennung. Bitte Chrome (Android) oder Safari (iPhone) nutzen. Tippen geht trotzdem.', 6000);
      return;
    }
    listening = true;
    ensureRec();
    acquireWakeLock();
    safeStart();
    updateMic();
    if (session && session.mode === 'recipe') announceCurrent();
  }

  function stopListening() {
    listening = false;
    clearTimeout(silenceTimer);
    releaseWakeLock();
    if (rec) { try { rec.abort(); } catch (e) { /* egal */ } }
    $('#interim').textContent = '';
    updateMic();
  }

  function updateMic() {
    const btn = $('#micBtn');
    if (!btn) return;
    btn.classList.toggle('on', listening && running && !paused);
    btn.classList.toggle('wait', listening && (!running || paused));
    $('#micLabel').textContent = !listening ? 'Zuhören starten' : paused ? 'Spricht …' : running ? 'Hört zu – „fertig“ zum Beenden' : 'Startet …';
  }

  // ---------- Sprachausgabe (pausiert das Mikro, damit die App sich nicht selbst hört) ----------
  function say(text) {
    if (!settings.speak || !window.speechSynthesis) return;
    paused = true;
    updateMic();
    if (rec) { try { rec.abort(); } catch (e) { /* egal */ } }   // auch wenn sie gerade erst startet
    let done = false;
    const finish = () => {
      if (done) return; done = true;
      paused = false; updateMic();
      if (listening) setTimeout(safeStart, 300);
    };
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'de-DE'; u.rate = 1.1;
    u.onend = finish; u.onerror = finish;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
    setTimeout(finish, 1500 + text.length * 90);   // Sicherheitsnetz, falls onend nie kommt
  }

  // ---------- Eingaben verarbeiten ----------
  function itemLabel(it) {
    return `${it.name}, ${P.formatAmount(it.amount)} ${it.unit === 'Stück' ? 'Stück' : unitSpoken(it.unit)}`;
  }
  function unitSpoken(u) {
    return ({ g: 'Gramm', kg: 'Kilo', mg: 'Milligramm', ml: 'Milliliter', l: 'Liter', cl: 'Zentiliter', dl: 'Deziliter', EL: 'Esslöffel', TL: 'Teelöffel' })[u] || u;
  }

  function handleUtterance(raw) {
    const text = String(raw || '').trim();
    if (!text || !session) return;
    const now = Date.now();
    if (text.toLowerCase() === lastHandled.text && now - lastHandled.at < 2000) return;  // doppelt erkannt
    lastHandled = { text: text.toLowerCase(), at: now };
    $('#heard').textContent = '„' + text + '“';

    const res = P.parse(text);
    if (!res) return;
    if (res.type === 'command') return runCommand(res.cmd);
    if (res.name) {
      res.heard = res.name;
      res.name = V.match(res.name, allWords(), aliases).name;
    }
    if (session.mode === 'recipe') return handleRecipeInput(res);
    return handleFreeInput(res);
  }

  function handleFreeInput(res) {
    if (res.type === 'name') {
      if (pending && pending.amount != null) { addItem(res.name, pending.amount, pending.unit, res.heard); pending = null; return; }
      pending = { name: res.name, heard: res.heard };
      renderPending();
      say(res.name + '?');
      return;
    }
    if (!res.name) {
      if (pending && pending.name) { addItem(pending.name, res.amount, res.unit, pending.heard); pending = null; return; }
      pending = { amount: res.amount, unit: res.unit };
      renderPending();
      say('Welche Zutat?');
      return;
    }
    pending = null;
    addItem(res.name, res.amount, res.unit, res.heard);
  }

  function addItem(name, amount, unit, heard) {
    const it = { name, amount, heard, unit: unit || P.guessUnit(name, settings.defaultUnit) };
    session.items.push(it);
    saveSession(); renderSession();
    say(itemLabel(it));
  }

  function handleRecipeInput(res) {
    if (res.type === 'name') {
      const idx = findItem(res.name);
      if (idx === session.index) return;   // z. B. eigenes Echo der Ansage – ignorieren
      if (idx >= 0) { session.index = idx; saveSession(); renderSession(); announceCurrent(); }
      else toast('Keine Menge erkannt – bitte die Zahl sagen.');
      return;
    }
    // Zutat genannt? Dann diese setzen (oder als Extra anhängen)
    let idx = session.index;
    if (res.name) {
      idx = findItem(res.name);
      if (idx < 0) {
        session.items.push({ name: res.name, heard: res.heard, unit: res.unit || P.guessUnit(res.name, settings.defaultUnit), amount: null, extra: true });
        idx = session.items.length - 1;
      }
    }
    const it = session.items[idx];
    if (!it) { toast('Alle Zutaten sind schon erfasst. „fertig“ sagen oder Zutat mit Namen nennen.'); return; }
    it.amount = res.amount;
    if (res.unit) it.unit = res.unit;
    const next = nextOpen(idx);
    session.index = next;
    saveSession(); renderSession();
    const conf = `${P.formatAmount(it.amount)} ${unitSpoken(it.unit)} ${it.name}.`;
    if (next < session.items.length) say(conf + ' ' + session.items[next].name + '?');
    else say(conf + ' Alles erfasst. Sag fertig.');
  }

  function findItem(name) {
    const n = name.toLowerCase();
    return session.items.findIndex(it => it.name.toLowerCase() === n);
  }
  function nextOpen(from) {
    for (let i = from + 1; i < session.items.length; i++) if (session.items[i].amount == null) return i;
    for (let i = 0; i <= from; i++) if (session.items[i].amount == null) return i;
    return session.items.length;
  }
  function announceCurrent() {
    const it = session.items[session.index];
    if (it) say(it.name + '?');
  }

  function runCommand(cmd) {
    if (cmd === 'stop') return finishSession();
    if (cmd === 'undo') return undo();
    if (session.mode !== 'recipe') {
      if (cmd === 'back') return undo();
      return;
    }
    if (cmd === 'skip') {
      session.index = Math.min(session.index + 1, session.items.length);
    } else if (cmd === 'back') {
      session.index = Math.max(session.index - 1, 0);
    }
    saveSession(); renderSession(); announceCurrent();
  }

  function undo() {
    if (session.mode === 'recipe') {
      // letzte erfasste Menge (vor der aktuellen Position) wieder leeren
      let i = Math.min(session.index, session.items.length) - 1;
      while (i >= 0 && session.items[i].amount == null) i--;
      if (i < 0) { say('Nichts zum Löschen.'); return; }
      const it = session.items[i];
      if (it.extra) session.items.splice(i, 1); else it.amount = null;
      session.index = it.extra ? Math.min(session.index, session.items.length) : i;
      saveSession(); renderSession();
      say(it.name + ' gelöscht.' + (it.extra ? '' : ' ' + it.name + '?'));
      return;
    }
    if (pending) { pending = null; renderPending(); say('Verworfen.'); return; }
    const it = session.items.pop();
    saveSession(); renderSession();
    say(it ? it.name + ' gelöscht.' : 'Nichts zum Löschen.');
  }

  // ---------- Sitzungen ----------
  function fmtDate(ts) {
    return new Date(ts).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function startFree() {
    session = { id: uid(), mode: 'free', title: 'Mahlzeit ' + fmtDate(Date.now()).split(',')[0], items: [], index: 0, startedAt: Date.now() };
    pending = null;
    saveSession(); openSession();
  }

  function startRecipe(r) {
    session = {
      id: uid(), mode: 'recipe', recipeId: r.id, title: r.name, startedAt: Date.now(), index: 0,
      items: r.items.map(it => ({ name: it.name, unit: it.unit || P.guessUnit(it.name, settings.defaultUnit), amount: null }))
    };
    saveSession(); openSession();
  }

  function openSession() {
    show('session');
    renderSession();
    startListening();   // läuft im Klick-Kontext -> Mikro-Freigabe klappt
  }

  function finishSession() {
    stopListening();
    pending = null;
    if (!session) return show('home');
    const items = session.items.filter(it => it.amount != null).map(({ name, amount, unit }) => {
      const f = foods[keyOf(name)];
      return f ? { name, amount, unit, food: snapshot(f) } : { name, amount, unit };
    });
    if (items.length) {
      const recipe = session.recipeId && recipes.find(r => r.id === session.recipeId);
      const entry = {
        id: session.id, title: session.title, date: session.startedAt, items,
        recipeId: session.recipeId || null, portions: (recipe && recipe.portions) || 1, eaten: 1
      };
      history = [entry].concat(history.filter(h => h.id !== entry.id)).slice(0, 3000);
      compactOld();
      store.set('history', history);
      session = null; saveSession();
      say('Gespeichert.');
      showResult(entry, 'home');
    } else {
      session = null; saveSession();
      show('home');
    }
  }

  // ---------- Darstellung: Sitzung ----------
  function renderSession() {
    if (!session) return;
    $('#title').value = session.title;
    const isRecipe = session.mode === 'recipe';
    $('#recipeCard').hidden = !isRecipe;
    if (isRecipe) {
      const done = session.items.filter(i => i.amount != null).length;
      const cur = session.items[session.index];
      $('#rcProgress').textContent = `${done} von ${session.items.length} erfasst`;
      $('#rcCurrent').textContent = cur ? cur.name : 'Alles erfasst ✓';
      $('#rcHint').textContent = cur ? `Sag nur die Menge, z. B. „80“ (Einheit: ${cur.unit})` : '„fertig“ sagen oder unten auf Fertig tippen';
    }
    const ul = $('#items');
    ul.innerHTML = '';
    session.items.forEach((it, i) => {
      const li = el('li', it.amount == null ? 'open' : '');
      if (isRecipe && i === session.index) li.classList.add('current');
      li.append(el('span', 'name', it.name), el('span', 'amt', it.amount == null ? '–' : `${P.formatAmount(it.amount)} ${it.unit}`));
      li.addEventListener('click', () => editItem(i));
      ul.append(li);
    });
    if (!session.items.length) ul.append(el('li', 'empty', 'Noch nichts erfasst. Sag z. B. „250 Gramm Mehl“.'));
    renderPending();
  }

  function renderPending() {
    const p = $('#pending');
    if (pending && session && session.mode === 'free') {
      p.hidden = false;
      p.textContent = pending.name ? `${pending.name}: wie viel?` : `${P.formatAmount(pending.amount)} ${pending.unit || ''} – welche Zutat?`;
    } else p.hidden = true;
  }

  function editItem(i) {
    const it = session.items[i];
    if (session.mode === 'recipe' && it.amount == null) { session.index = i; saveSession(); renderSession(); announceCurrent(); return; }
    const cur = it.amount == null ? '' : `${P.formatAmount(it.amount)} ${it.unit} ${it.name}`;
    const val = prompt('Eintrag ändern (leer lassen = löschen):', cur);
    if (val === null) return;
    if (!val.trim()) {
      if (session.mode === 'recipe' && !it.extra) it.amount = null; else session.items.splice(i, 1);
    } else {
      const res = P.parse(val);
      if (!res || res.type !== 'entry') { toast('Nicht verstanden – Beispiel: 250 g Mehl'); return; }
      it.amount = res.amount;
      if (res.unit) it.unit = res.unit;
      if (res.name && res.name !== it.name) {
        // Rezept-Zutaten ohne "heard" wurden nicht diktiert -> nichts zu lernen
        if (it.heard) learn(it.heard, res.name);
        it.name = res.name;
      }
    }
    saveSession(); renderSession();
  }

  // ---------- Lebensmittel & Nährwerte ----------
  const N = window.ZutatenNutrition;
  const OFF = window.ZutatenOFF;
  const SC = window.ZutatenScanner;
  const BLS = window.ZutatenBLS;
  let formRef = { ref: null, micro: null };  // BLS-Referenz im offenen Formular
  let foods = store.get('foods', {});      // "skyr" -> { label, name, brand, barcode, per100, density, unitWeights, source }
  let pick = null;                          // { name, unit, back: 'result' | 'foods' }
  let stopScan = null;

  const keyOf = name => String(name || '').toLowerCase().trim();
  const saveFoods = () => store.set('foods', foods);
  const saveHistory = () => store.set('history', history);
  const snapshot = f => JSON.parse(JSON.stringify({
    name: f.name || '', brand: f.brand || '', per100: f.per100 || {}, density: f.density || 1, unitWeights: f.unitWeights || {},
    ref: f.ref || null, micro: f.micro || null
  }));
  // Verlauf: gespeicherte Kopie hat Vorrang, damit alte Mahlzeiten sich nicht nachträglich ändern
  const entryFood = it => {
    const current = foods[keyOf(it.name)] || null;
    if (!it.food) return current;
    // ältere Einträge kennen noch keine Zusatzwerte -> Referenz des aktuellen Lebensmittels
    if (!it.food.micro && current && current.micro) return Object.assign({}, it.food, { ref: current.ref, micro: current.micro });
    return it.food;
  };
  const productLabel = f => [f.name, f.brand].filter(Boolean).join(' · ');

  // Verdichtete Mahlzeiten haben nur noch eine fertige Summe; die Adapter liefern dieselbe Form wie die Rechenfunktionen
  function entrySum(entry) {
    if (entry.compact && entry.sum) {
      const p = Math.max(1, entry.portions || 1), perPortion = {};
      N.KEYS.forEach(k => { perPortion[k] = (entry.sum.macro[k] || 0) / p; });
      return { total: entry.sum.macro, perPortion, portions: p, missing: [], partial: [] };
    }
    return N.sumNutrients(entry.items, entryFood, entry.portions || 1);
  }

  function entryMicros(entry) {
    if (entry.compact && entry.sum) {
      const p = Math.max(1, entry.portions || 1), perPortion = {}, miss = entry.sum.missingMicro || [];
      N.MICRO_KEYS.forEach(k => { perPortion[k] = entry.sum.micro[k] == null ? null : entry.sum.micro[k] / p; });
      return { total: entry.sum.micro, perPortion, portions: p, covered: entry.items.length - miss.length, count: entry.items.length, missing: miss, incomplete: entry.sum.incompleteMicro || {} };
    }
    return N.sumMicros(entry.items, entryFood, entry.portions || 1);
  }

  // Mahlzeiten, die älter als 21 Tage sind, brauchen keine Lebensmittelkopien mehr -> Speicher sparen
  function compactOld() {
    const limit = Date.now() - 21 * 864e5;
    let changed = 0;
    history = history.map(h => {
      if (h.compact || h.date >= limit) return h;
      const c = N.compactEntry(h, entryFood);
      if (c) changed++;
      return c || h;
    });
    return changed;
  }

  // Nach einer neuen Zuordnung die Kopien in der angezeigten Mahlzeit aktualisieren
  function refreshEntry(key) {
    if (!resultEntry) return;
    resultEntry.items.forEach(it => { if (keyOf(it.name) === key) it.food = foods[key] ? snapshot(foods[key]) : undefined; });
    saveHistory();
  }

  // ---------- Darstellung: Ergebnis ----------
  function resultText(entry) {
    const lines = [`${entry.title} – ${fmtDate(entry.date)}`];
    entry.items.forEach(it => lines.push(`- ${it.name}: ${P.formatAmount(it.amount)} ${it.unit}`));
    const sum = entrySum(entry);
    if (sum.missing.length < entry.items.length) {
      const per = sum.portions > 1;
      lines.push('', per ? `Nährwerte pro Portion (${sum.portions} Portionen):` : 'Nährwerte:');
      N.KEYS.forEach(k => lines.push(`${N.SUB[k] ? '  ' : ''}${N.LABELS[k]}: ${N.format(k, (per ? sum.perPortion : sum.total)[k])}`));
      if (sum.missing.length) lines.push(`(unvollständig, ohne: ${sum.missing.map(m => m.item.name).join(', ')})`);
    }
    return lines.join('\n');
  }

  let resultFrom = 'home';                  // wohin der Zurück-Knopf der Mahlzeit führt: 'home' | 'day'
  function showResult(entry, from) {
    resultEntry = entry;
    if (from) resultFrom = from;
    show('result');
  }

  const fmtNum = n => Number(n).toLocaleString('de-DE', { maximumFractionDigits: 2 });
  const toLocalInput = ts => {
    const d = new Date(ts), p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  };

  function renderResult() {
    const entry = resultEntry;
    if (!entry) return;
    $('#resultTitle').textContent = entry.title;
    $('#shareBtn').hidden = !navigator.share;
    $('#portions').textContent = entry.portions || 1;
    $('#eaten').textContent = fmtNum(entry.eaten == null ? 1 : entry.eaten);
    $('#mealDate').value = toLocalInput(entry.date);
    $('#compactNote').hidden = !entry.compact;
    $('#sendBtn').hidden = $('#linkBtn').hidden = !!entry.compact;   // alte, verdichtete Mahlzeiten lassen sich nicht mehr senden

    const ul = $('#resultItems');
    ul.innerHTML = '';
    entry.items.forEach(it => {
      if (entry.compact) {   // alte Mahlzeit: nur noch Mengen, keine Einzelwerte
        const li = el('li');
        li.append(el('span', 'name', it.name), el('span', 'amt', `${P.formatAmount(it.amount)} ${it.unit}`));
        ul.append(li);
        return;
      }
      const f = entryFood(it);
      const r = N.itemNutrients(it, f);
      const li = el('li', r.status === 'ok' ? '' : 'missing');
      const left = el('div', 'stack');
      left.append(el('span', 'name', it.name),
        el('small', r.status === 'ok' ? '' : 'todo',
          r.status === 'ok' ? productLabel(f) || 'eigene Werte'
            : r.status === 'nofood' ? 'Nährwerte zuordnen ›' : `Gewicht pro ${it.unit} angeben ›`));
      const right = el('div', 'stack right');
      right.append(el('span', 'amt', `${P.formatAmount(it.amount)} ${it.unit}`),
        el('small', '', r.status === 'ok' ? N.format('kcal', r.values.kcal) : ''));
      li.append(left, right);
      li.addEventListener('click', () => {
        if (r.status === 'noweight') return askUnitWeight(it);
        if (foods[keyOf(it.name)]) return editFood(it.name, it.unit, 'result');
        openPick(it.name, it.unit, 'result');
      });
      ul.append(li);
    });

    const sum = entrySum(entry);
    const per = sum.portions > 1;
    const table = $('#nutTable');
    table.innerHTML = '';
    const head = el('tr');
    head.append(el('th', '', ''), el('th', 'num', 'Gesamt'));
    if (per) head.append(el('th', 'num', 'pro Portion'));
    table.append(head);
    N.KEYS.forEach(k => {
      const tr = el('tr', N.SUB[k] ? 'sub' : '');
      tr.append(el('td', '', N.LABELS[k]), el('td', 'num', N.format(k, sum.total[k])));
      if (per) tr.append(el('td', 'num strong', N.format(k, sum.perPortion[k])));
      table.append(tr);
    });

    const warn = $('#nutWarn');
    if (sum.missing.length) {
      warn.hidden = false;
      warn.textContent = `Unvollständig: ${sum.missing.length} ${sum.missing.length === 1 ? 'Zutat' : 'Zutaten'} ohne Werte (${sum.missing.map(m => m.item.name).join(', ')}). Die Summen sind deshalb zu niedrig. Antippen zum Zuordnen.`;
    } else if (sum.partial.length) {
      warn.hidden = false;
      warn.textContent = `Bei manchen Zutaten fehlen Angaben zu: ${sum.partial.map(k => N.LABELS[k].replace('davon ', '')).join(', ')}.`;
    } else warn.hidden = true;

    renderMicros(entry);
  }

  function renderMicros(entry) {
    const s = entryMicros(entry);
    const per = s.portions > 1;
    drawMicros(s, per ? s.perPortion : s.total, $('#microTable'), $('#microCoverage'),
      per ? 'Angaben pro Portion.' : '');
  }

  // Zusatzwerte-Tabelle für Mahlzeit und Tag: s hat covered/count/missing/incomplete, values die anzuzeigenden Mengen
  function drawMicros(s, values, table, coverageEl, suffix) {
    coverageEl.textContent = !s.covered
      ? 'Noch keine Werte. Zutat antippen und unter „Vitamine & Co.“ einen BLS-Eintrag wählen.'
      : `Werte für ${s.covered} von ${s.count} Zutaten${s.missing.length ? ' – es fehlt: ' + s.missing.join(', ') : ''}. ${suffix || ''}`;
    table.innerHTML = '';
    table.hidden = !s.covered;
    if (!s.covered) return;
    N.MICRO.forEach(group => {
      const head = el('tr');
      head.append(el('th', '', group.title), el('th', 'num', 'Menge'), el('th', 'num', group.rows.some(r => r[3]) ? '% Bedarf' : ''));
      table.append(head);
      group.rows.forEach(([key, label, unit, ref]) => {
        const v = values[key];
        // "≥": bei mindestens einer Zutat unbekannt, der echte Wert ist eher höher
        const min = v != null && s.incomplete[key] ? '≥ ' : '';
        const pct = N.percentOf(v, ref);
        const tr = el('tr');
        tr.append(el('td', '', label), el('td', 'num', min + N.formatMicro(v, unit)), el('td', 'num strong', pct == null ? '' : min + pct + ' %'));
        table.append(tr);
      });
    });
  }

  function changeEaten(d) {
    const e = resultEntry, cur = e.eaten == null ? 1 : e.eaten;
    e.eaten = Math.max(0.5, Math.min(50, cur + d));
    saveHistory();
    renderResult();
  }

  function changeMealDate(value) {
    const ts = new Date(value).getTime();
    if (isNaN(ts)) return;
    resultEntry.date = ts;
    history.sort((a, b) => b.date - a.date);
    saveHistory();
    toast('Datum geändert: ' + fmtDate(ts));
  }

  function changePortions(d) {
    const e = resultEntry;
    e.portions = Math.max(1, Math.min(50, (e.portions || 1) + d));
    saveHistory();
    const r = e.recipeId && recipes.find(x => x.id === e.recipeId);
    if (r) { r.portions = e.portions; store.set('recipes', recipes); }   // fürs nächste Mal merken
    renderResult();
  }

  function askUnitWeight(it) {
    const val = prompt(`Wie viel wiegt 1 ${it.unit} ${it.name}? (in Gramm)`);
    const g = N.num(val);
    if (!g || g <= 0) return;
    const key = keyOf(it.name);
    if (!foods[key]) foods[key] = Object.assign({ label: it.name, source: 'manual' }, snapshot(entryFood(it)));
    foods[key].unitWeights = Object.assign({}, foods[key].unitWeights, { [it.unit]: g });
    saveFoods();
    refreshEntry(key);
    renderResult();
  }

  // ---------- Tage & Verlauf ----------
  let viewDay = N.dayKey(Date.now());

  const keyToDate = key => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d); };
  const shiftDay = (key, delta) => { const d = keyToDate(key); d.setDate(d.getDate() + delta); return N.dayKey(d); };
  const todayKey = () => N.dayKey(Date.now());

  function dayLabel(key, long) {
    if (key === todayKey()) return 'Heute';
    if (key === shiftDay(todayKey(), -1)) return 'Gestern';
    return keyToDate(key).toLocaleDateString('de-DE', long
      ? { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' }
      : { weekday: 'short', day: '2-digit', month: '2-digit' });
  }

  function mealsByDay() {
    const days = {};
    history.forEach(h => { (days[N.dayKey(h.date)] = days[N.dayKey(h.date)] || []).push(h); });
    Object.values(days).forEach(list => list.sort((a, b) => a.date - b.date));
    return days;
  }

  const GOALS = [['kcal', 'Energie', 'kcal'], ['protein', 'Eiweiß', 'g'], ['carbs', 'Kohlenhydrate', 'g'], ['fat', 'Fett', 'g']];
  const goalOf = k => { const g = Number(settings.goals && settings.goals[k]); return g > 0 ? g : null; };

  function openDay(key) {
    viewDay = key;
    show('day');
  }

  function renderDay() {
    const key = viewDay;
    const meals = mealsByDay()[key] || [];
    const s = N.sumDay(meals, entryFood);
    $('#dayTitle').textContent = dayLabel(key);
    $('#dayDate').textContent = keyToDate(key).toLocaleDateString('de-DE', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
    $('#dayNext').disabled = key >= todayKey();
    $('#dayEmpty').hidden = meals.length > 0;
    $('#dayData').hidden = meals.length === 0;

    // Ziele
    const goals = $('#goalBars'); goals.innerHTML = '';
    GOALS.forEach(([k, label, unit]) => {
      const goal = goalOf(k);
      if (!goal) return;
      const v = s.macro[k], pct = Math.round(v / goal * 100);
      const li = el('li', 'goal' + (pct > 100 ? ' over' : ''));
      const head = el('div', 'goal-head');
      head.append(el('span', '', label), el('strong', '', `${fmtNum(Math.round(v))} / ${fmtNum(goal)} ${unit} · ${pct} %`));
      const bar = el('div', 'bar-track'), fill = el('div', 'bar-fill');
      fill.style.width = Math.min(100, pct) + '%';
      bar.append(fill);
      li.append(head, bar);
      goals.append(li);
    });

    const table = $('#dayTable'); table.innerHTML = '';
    const head = el('tr'); head.append(el('th', '', ''), el('th', 'num', 'Summe')); table.append(head);
    N.KEYS.forEach(k => {
      const tr = el('tr', N.SUB[k] ? 'sub' : '');
      tr.append(el('td', '', N.LABELS[k]), el('td', 'num strong', (s.missingMacro.length && !N.SUB[k] ? '≥ ' : '') + N.format(k, s.macro[k])));
      table.append(tr);
    });

    const warn = $('#dayWarn');
    warn.hidden = !s.missingMacro.length;
    if (s.missingMacro.length) warn.textContent = `Unvollständig: ohne Werte bleiben ${s.missingMacro.join(', ')}. Die Summen sind deshalb zu niedrig. Mahlzeit antippen zum Zuordnen.`;

    drawMicros({ covered: s.microCovered, count: s.items, missing: s.missingMicro, incomplete: s.incompleteMicro },
      s.micro, $('#dayMicroTable'), $('#dayMicroCov'), '');

    const ul = $('#dayMeals'); ul.innerHTML = '';
    meals.forEach(m => {
      const t = N.mealTotals(m, entryFood);
      const eaten = m.eaten == null ? 1 : m.eaten;
      const incomplete = t.missingMacro.length ? ' (unvollst.)' : '';
      const li = el('li', 'card'), b = el('button', 'card-main');
      b.append(el('strong', '', m.title),
        el('small', '', `${new Date(m.date).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} · ${N.format('kcal', t.macro.kcal)}${incomplete}${(m.portions || 1) > 1 || eaten !== 1 ? ` · ${fmtNum(eaten)} von ${m.portions || 1} Portionen` : ''}`));
      b.addEventListener('click', () => showResult(m, 'day'));
      li.append(b); ul.append(li);
    });
  }

  const SVGNS = 'http://www.w3.org/2000/svg';
  const svgEl = (tag, attrs, text) => {
    const e = document.createElementNS(SVGNS, tag);
    Object.keys(attrs || {}).forEach(k => e.setAttribute(k, attrs[k]));
    if (text != null) e.textContent = text;
    return e;
  };

  function renderDays() {
    const days = mealsByDay();
    const today = todayKey();
    const keys = [];
    for (let i = 13; i >= 0; i--) keys.push(shiftDay(today, -i));
    const sums = keys.map(k => (days[k] ? N.sumDay(days[k], entryFood) : null));
    const goal = goalOf('kcal');
    const top = Math.max(goal || 0, ...sums.map(s => (s ? s.macro.kcal : 0)), 100);
    const step = top > 1500 ? 500 : top > 600 ? 250 : 100;
    const max = Math.ceil(top * 1.08 / step) * step;

    const W = 340, H = 200, L = 40, R = 6, T = 14, B = 26;
    const pw = W - L - R, ph = H - T - B, col = pw / keys.length, bw = Math.min(14, col - 6);
    const y = v => T + ph * (1 - v / max);
    const svg = $('#chart'); svg.innerHTML = '';
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);

    [0, max / 2, max].forEach(v => {                      // leise Hilfslinien mit Beschriftung
      svg.append(svgEl('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: 'grid' }));
      svg.append(svgEl('text', { x: L - 6, y: y(v) + 4, class: 'axis', 'text-anchor': 'end' }, fmtNum(Math.round(v))));
    });

    keys.forEach((k, i) => {
      const s = sums[i], x = L + col * i + (col - bw) / 2;
      const kcal = s ? s.macro.kcal : 0;
      const label = `${dayLabel(k)}: ${s ? N.format('kcal', kcal) + (s.missingMacro.length ? ' (unvollständig)' : '') : 'nichts erfasst'}`;
      const g = svgEl('g', { class: 'day', tabindex: 0, role: 'button', 'aria-label': label });
      g.append(svgEl('title', {}, label));
      g.append(svgEl('rect', { x: L + col * i, y: T, width: col, height: ph, class: 'hit' }));  // große Trefferfläche
      if (kcal > 0) {
        const h = Math.max(2, y(0) - y(kcal)), r = Math.min(4, bw / 2, h);
        g.append(svgEl('path', {
          class: 'bar' + (s.missingMacro.length ? ' part' : ''),
          d: `M${x},${y(0)}V${y(0) - h + r}Q${x},${y(0) - h} ${x + r},${y(0) - h}H${x + bw - r}Q${x + bw},${y(0) - h} ${x + bw},${y(0) - h + r}V${y(0)}Z`
        }));
      }
      g.append(svgEl('text', { x: x + bw / 2, y: H - 8, class: 'axis' + (k === today ? ' today' : ''), 'text-anchor': 'middle' },
        String(keyToDate(k).getDate())));
      g.addEventListener('click', () => openDay(k));
      g.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDay(k); } });
      svg.append(g);
    });

    if (goal) {
      svg.append(svgEl('line', { x1: L, x2: W - R, y1: y(goal), y2: y(goal), class: 'goal-line' }));
      svg.append(svgEl('text', { x: W - R, y: y(goal) - 4, class: 'axis goal-label', 'text-anchor': 'end' }, 'Ziel ' + fmtNum(goal)));
    }
    $('#chartNote').textContent = 'Kalorien pro Tag, letzte 14 Tage. Balken antippen öffnet den Tag.'
      + (sums.some(s => s && s.missingMacro.length) ? ' Blasse Balken: Werte unvollständig.' : '');

    // Liste aller Tage (zugleich die Tabellenansicht des Diagramms)
    const ul = $('#dayList'); ul.innerHTML = '';
    Object.keys(days).sort().reverse().forEach(k => {
      const s = N.sumDay(days[k], entryFood);
      const li = el('li', 'card'), b = el('button', 'card-main');
      b.append(el('strong', '', dayLabel(k)),
        el('small', '', `${N.format('kcal', s.macro.kcal)}${s.missingMacro.length ? ' (unvollst.)' : ''} · Eiweiß ${N.format('protein', s.macro.protein)} · KH ${N.format('carbs', s.macro.carbs)} · Fett ${N.format('fat', s.macro.fat)} · ${s.meals} ${s.meals === 1 ? 'Mahlzeit' : 'Mahlzeiten'}`));
      b.addEventListener('click', () => openDay(k));
      li.append(b); ul.append(li);
    });
    if (!Object.keys(days).length) ul.append(el('li', 'empty', 'Noch keine Mahlzeiten erfasst.'));
  }

  // ---------- Mahlzeit senden & empfangen ----------
  const SH = window.ZutatenShare;
  let incoming = null;        // geprüfte Mahlzeit aus einem Link: { …, items mit food, eaten }
  let incomingSeq = 0;

  function sendSummary(entry) {
    const s = entrySum(entry);
    const lines = [`${entry.title} – ${fmtDate(entry.date)}`];
    entry.items.forEach(it => lines.push(`- ${it.name}: ${P.formatAmount(it.amount)} ${it.unit}`));
    const per = s.portions > 1;
    if (s.missing.length < entry.items.length) {
      lines.push('', `${per ? `Pro Portion (${s.portions} Portionen)` : 'Insgesamt'}: ${N.format('kcal', (per ? s.perPortion : s.total).kcal)}`);
    }
    return lines.join('\n') + '\n\nIn der Zutaten-App öffnen:';
  }

  async function mealLink() {
    return SH.linkFor(await SH.encode(resultEntry, entryFood));
  }

  async function sendMeal() {
    let link;
    try { link = await mealLink(); } catch (e) { toast('Link konnte nicht erstellt werden: ' + e.message, 5000); return; }
    const text = sendSummary(resultEntry);
    if (navigator.share) {
      try { await navigator.share({ title: resultEntry.title, text, url: link }); return; } catch (e) {
        if (e && e.name === 'AbortError') return;      // abgebrochen
      }
    }
    copyText(text + '\n' + link);
  }

  // Link-Inhalt in eine Mahlzeit der eigenen App umwandeln (Vitamine kommen aus dem lokalen BLS)
  async function prepareIncoming(d) {
    try { await BLS.load(); } catch (e) { /* ohne BLS: nur Etikettwerte */ }
    const items = d.items.map(it => {
      let food = null;
      if (it.food) {
        const f = it.food, b = f.ref ? BLS.get(f.ref.code) : null;
        food = { name: f.name, brand: f.brand, per100: f.per100, density: f.density, unitWeights: f.unitWeights,
          ref: b ? { code: b.code, name: b.name } : null, micro: b ? b.micro : null };
      }
      return { name: it.name, amount: it.amount, unit: it.unit, food };
    });
    return Object.assign({}, d, { items, eaten: 1 });
  }

  function openImport(text) {
    $('#impText').value = text || '';
    resetImport();
    show('import');
    if (text) previewIncoming(text);
  }

  function resetImport() {
    incoming = null;
    $('#impError').hidden = true;
    $('#impPreview').hidden = true;
  }

  async function previewIncoming(text) {
    const seq = ++incomingSeq;
    resetImport();
    if (!SH.extract(text)) {
      if (text.trim().length > 20) { $('#impError').hidden = false; $('#impError').textContent = 'Hier steckt keine Mahlzeit drin. Bitte den ganzen Link einfügen.'; }
      return;
    }
    try {
      const d = await SH.decode(text);
      const prepared = await prepareIncoming(d);
      if (seq !== incomingSeq) return;
      incoming = prepared;
      renderIncoming();
    } catch (e) {
      if (seq !== incomingSeq) return;
      $('#impError').hidden = false;
      $('#impError').textContent = e.message;
    }
  }

  function renderIncoming() {
    const m = incoming;
    $('#impPreview').hidden = false;
    $('#impTitle').textContent = m.title;
    $('#impMeta').textContent = `${fmtDate(m.date)} · ${m.items.length} Zutaten · ${m.portions} ${m.portions === 1 ? 'Portion' : 'Portionen'}`;
    const ul = $('#impItems'); ul.innerHTML = '';
    m.items.forEach(it => {
      const li = el('li');
      const left = el('div', 'stack');
      left.append(el('span', 'name', it.name), el('small', it.food ? '' : 'todo', it.food ? productLabel(it.food) : 'ohne Nährwerte'));
      li.append(left, el('span', 'amt', `${P.formatAmount(it.amount)} ${it.unit}`));
      ul.append(li);
    });
    $('#impEaten').textContent = fmtNum(m.eaten);
    const t = N.mealTotals({ items: m.items, portions: m.portions, eaten: m.eaten }, it => it.food);
    const table = $('#impTable'); table.innerHTML = '';
    const head = el('tr'); head.append(el('th', '', `Für dich gezählt (${fmtNum(m.eaten)} von ${m.portions})`), el('th', 'num', '')); table.append(head);
    N.KEYS.forEach(k => {
      const tr = el('tr', N.SUB[k] ? 'sub' : '');
      tr.append(el('td', '', N.LABELS[k]), el('td', 'num strong', N.format(k, t.macro[k])));
      table.append(tr);
    });
    $('#impWarn').hidden = !t.missingMacro.length;
    if (t.missingMacro.length) $('#impWarn').textContent = `Ohne Nährwerte bleiben: ${t.missingMacro.join(', ')}. Du kannst sie nach dem Übernehmen zuordnen.`;
  }

  function acceptIncoming() {
    const m = incoming;
    if (!m) return;
    const same = m.id && history.find(h => h.id === m.id);
    if (same) {
      toast('Diese Mahlzeit ist schon vorhanden.', 3500);
      incoming = null;
      showResult(same, 'home');
      return;
    }
    // unbekannte Lebensmittel übernehmen, eigene Zuordnungen bleiben unangetastet
    m.items.forEach(it => {
      const key = keyOf(it.name);
      if (it.food && !foods[key]) foods[key] = Object.assign({ label: it.name, source: 'import' }, snapshot(it.food));
    });
    saveFoods();
    const entry = {
      id: m.id || uid(), title: m.title, date: m.date, portions: m.portions, eaten: m.eaten, recipeId: null,
      items: m.items.map(it => (it.food ? { name: it.name, amount: it.amount, unit: it.unit, food: snapshot(it.food) } : { name: it.name, amount: it.amount, unit: it.unit }))
    };
    history = [entry].concat(history).sort((a, b) => b.date - a.date).slice(0, 3000);
    compactOld();
    store.set('history', history);
    incoming = null;
    toast('Mahlzeit übernommen ✓');
    showResult(entry, 'home');
  }

  // Öffnet ein Link mit angehängter Mahlzeit die App, erscheint die Vorschau
  function handleHash() {
    if (!/^#m=/.test(location.hash)) return;
    const text = location.href;
    window.history.replaceState(null, '', location.pathname + location.search);   // Neuladen importiert nichts doppelt
    openImport(text);
  }

  // ---------- Zuordnung: Suche & Strichcode ----------
  function openPick(name, unit, back) {
    pick = { name, unit: unit || 'g', back };
    $('#pickTitle').textContent = name;
    $('#pickQuery').value = name;
    $('#pickResults').innerHTML = '';
    $('#blsResults').innerHTML = '';
    $('#pickStatus').textContent = '';
    show('foodPick');
    runSearch();
  }

  // Vorhandene Zuordnung direkt im Formular bearbeiten
  function editFood(name, unit, back) {
    pick = { name, unit: unit || 'g', back, direct: true };
    openForm({});
  }

  function resultCard(title, sub, onClick) {
    const li = el('li', 'card');
    const b = el('button', 'card-main');
    b.type = 'button';
    b.append(el('strong', '', title));
    if (sub) b.append(el('small', '', sub));
    b.addEventListener('click', onClick);
    li.append(b);
    return li;
  }

  async function searchBLS(q, seq) {
    const ul = $('#blsResults');
    try {
      await BLS.load();
    } catch (e) {
      if (seq === searchSeq) ul.replaceChildren(el('li', 'empty', e.message));
      return;
    }
    if (seq !== searchSeq) return;
    const hits = BLS.search(q, 6);
    ul.replaceChildren(...hits.map(h => resultCard(h.name, '', () => {
      const f = BLS.get(h.code);
      openForm({ name: f.name, brand: '', per100: f.per100, ref: { code: f.code, name: f.name }, micro: f.micro, source: 'bls' });
    })));
    if (!hits.length) ul.append(el('li', 'empty', 'Kein passendes Grundlebensmittel.'));
  }

  function goBack() {
    if (pick && pick.back === 'result' && resultEntry) show('result');
    else show('foods');
  }

  let searchSeq = 0;
  async function runSearch() {
    const q = $('#pickQuery').value.trim();
    if (!q) return;
    const seq = ++searchSeq;
    const ul = $('#pickResults');
    ul.innerHTML = '';
    $('#pickStatus').textContent = 'Suche in Open Food Facts …';
    searchBLS(q, seq);
    try {
      const hits = await OFF.search(q);
      if (seq !== searchSeq) return;
      $('#pickStatus').textContent = hits.length ? '' : 'Kein Produkt gefunden. Anderer Suchbegriff, Strichcode oder selbst eintragen.';
      hits.forEach(h => ul.append(resultCard(h.name, [h.brand, h.quantity].filter(Boolean).join(' · '), () => loadProduct(h.code))));
    } catch (e) {
      if (seq === searchSeq) $('#pickStatus').textContent = 'Suche fehlgeschlagen (' + e.message + '). Internet prüfen oder selbst eintragen.';
    }
  }

  async function loadProduct(code) {
    $('#pickStatus').textContent = 'Lade Nährwerte …';
    try {
      const p = await OFF.product(code);
      if (!p) {
        toast('Produkt nicht in Open Food Facts – bitte Werte vom Etikett eintragen.', 4000);
        openForm({ barcode: code, per100: {}, source: 'manual' });
        return;
      }
      openForm({ name: p.name, brand: p.brand, barcode: p.code, per100: p.per100, source: 'off' });
      if (p.per100.kcal == null) {
        toast('Diesem Produkt fehlen Nährwerte. Wähle unten bei „Vitamine & Co.“ ein ähnliches BLS-Lebensmittel, dann werden sie ergänzt.', 6000);
        $('#refPick').scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    } catch (e) {
      $('#pickStatus').textContent = 'Laden fehlgeschlagen (' + e.message + ').';
    }
  }

  async function startScanner() {
    const box = $('#scanBox');
    box.hidden = false;
    $('#pickStatus').textContent = 'Strichcode in den Rahmen halten …';
    try {
      stopScan = await SC.start($('#scanVideo'), code => {
        stopScan = null;
        box.hidden = true;
        if (navigator.vibrate) navigator.vibrate(80);
        loadProduct(code);
      });
    } catch (e) {
      box.hidden = true;
      stopScan = null;
      const msg = e && e.name === 'NotAllowedError' ? 'Kamera ist nicht erlaubt. Bitte in den Browser-Einstellungen freigeben.'
        : e && e.name === 'NotFoundError' ? 'Keine Kamera gefunden.' : (e && e.message) || 'Kamera konnte nicht gestartet werden.';
      $('#pickStatus').textContent = msg;
    }
  }

  function stopScanner() {
    if (stopScan) { stopScan(); stopScan = null; }
    const box = $('#scanBox');
    if (box) box.hidden = true;
  }

  // ---------- Formular: Werte pro 100 g ----------
  function openForm(data) {
    const key = keyOf(pick.name);
    const base = foods[key] || {};
    const f = {
      label: pick.name,
      name: data.name != null ? data.name : base.name || '',
      brand: data.brand != null ? data.brand : base.brand || '',
      barcode: data.barcode || (data.source ? '' : base.barcode) || '',
      per100: Object.assign({}, data.per100 || base.per100 || {}),
      density: base.density || 1,
      unitWeights: Object.assign({}, base.unitWeights || {}),
      source: data.source || base.source || 'manual'
    };
    formRef = data.ref !== undefined ? { ref: data.ref, micro: data.micro } : { ref: base.ref || null, micro: base.micro || null };
    $('#refQuery').value = pick.name;
    renderRef();
    $('#formTitle').textContent = pick.name;
    $('#ffProduct').value = productLabel(f);
    $('#ffProduct').dataset.name = f.name;
    $('#ffProduct').dataset.brand = f.brand;
    $('#ffProduct').dataset.barcode = f.barcode;
    $('#ffProduct').dataset.source = f.source;
    document.querySelectorAll('#ffFields input').forEach(inp => {
      const v = f.per100[inp.dataset.key];
      inp.value = v == null ? '' : String(Math.round(v * 100) / 100).replace('.', ',');
      inp.classList.remove('from-bls');
    });
    const wUnit = N.needsUnitWeight(pick.unit) ? pick.unit : 'Stück';
    $('#ffUnitName').textContent = wUnit;
    $('#ffUnitWeight').dataset.unit = wUnit;
    $('#ffUnitWeight').value = f.unitWeights[wUnit] ? String(f.unitWeights[wUnit]).replace('.', ',') : '';
    $('#ffDensity').value = f.density !== 1 ? String(f.density).replace('.', ',') : '';
    $('#ffEL').value = f.unitWeights.EL ? String(f.unitWeights.EL).replace('.', ',') : '';
    $('#ffTL').value = f.unitWeights.TL ? String(f.unitWeights.TL).replace('.', ',') : '';
    $('#ffConvert').open = N.isVolume(pick.unit) || pick.unit === 'EL' || pick.unit === 'TL';
    $('#ffDelete').hidden = !foods[key];
    show('foodForm');
  }

  // BLS-Referenz für Vitamine & Co. wählen
  function renderRef() {
    const has = !!formRef.ref;
    $('#refName').textContent = has ? formRef.ref.name : 'Keine gewählt';
    $('#refClear').hidden = !has;
    $('#refChange').hidden = !has;
    $('#refPick').hidden = has;
    if (!has) suggestRefs();
  }

  // Leere Etikett-Felder aus dem BLS-Eintrag füllen (z. B. wenn dem Produkt in Open Food Facts Werte fehlen)
  function fillEmptyFromBLS(per100) {
    let n = 0;
    document.querySelectorAll('#ffFields input').forEach(inp => {
      const v = per100[inp.dataset.key];
      if (inp.value.trim() === '' && v != null) {
        inp.value = String(Math.round(v * 100) / 100).replace('.', ',');
        inp.classList.add('from-bls');
        n++;
      }
    });
    return n;
  }

  let refSeq = 0;
  async function suggestRefs() {
    const seq = ++refSeq;
    const ul = $('#refResults');
    const q = $('#refQuery').value;
    try { await BLS.load(); } catch (e) { ul.replaceChildren(el('li', 'empty', e.message)); return; }
    if (seq !== refSeq) return;
    const hits = BLS.search(q, 6);
    ul.replaceChildren(...hits.map(h => resultCard(h.name, '', () => {
      const f = BLS.get(h.code);
      formRef = { ref: { code: f.code, name: f.name }, micro: f.micro };
      const filled = fillEmptyFromBLS(f.per100);
      renderRef();
      if (filled) toast(`${filled} fehlende Werte aus „${f.name}“ (BLS) übernommen. Bitte prüfen.`, 4500);
    })));
    if (!hits.length) ul.append(el('li', 'empty', 'Nichts gefunden – anderen Begriff probieren.'));
  }

  function saveForm() {
    const key = keyOf(pick.name);
    const per100 = {};
    document.querySelectorAll('#ffFields input').forEach(inp => { per100[inp.dataset.key] = N.num(inp.value); });
    if (per100.kcal == null) {
      toast(formRef.ref
        ? 'Energie (kcal) fehlt noch. Wähle bei „Vitamine & Co.“ einen BLS-Eintrag, dann wird sie ergänzt, oder trage sie ein.'
        : 'Bitte mindestens die Energie (kcal) eintragen oder unten einen BLS-Eintrag wählen.', 5000);
      return;
    }
    const prodInput = $('#ffProduct');
    // Hat man den Produkttext geändert, gilt er als eigener Name
    const typed = prodInput.value.trim();
    const orig = productLabel({ name: prodInput.dataset.name, brand: prodInput.dataset.brand });
    const unitWeights = {};
    const base = foods[key];
    if (base && base.unitWeights) Object.assign(unitWeights, base.unitWeights);
    const uw = N.num($('#ffUnitWeight').value);
    const wUnit = $('#ffUnitWeight').dataset.unit;
    if (uw > 0) unitWeights[wUnit] = uw; else delete unitWeights[wUnit];
    const el_ = N.num($('#ffEL').value), tl = N.num($('#ffTL').value);
    if (el_ > 0) unitWeights.EL = el_; else delete unitWeights.EL;
    if (tl > 0) unitWeights.TL = tl; else delete unitWeights.TL;
    const density = N.num($('#ffDensity').value);
    foods[key] = {
      label: pick.name,
      name: typed === orig ? prodInput.dataset.name : typed,
      brand: typed === orig ? prodInput.dataset.brand : '',
      barcode: prodInput.dataset.barcode || '',
      per100,
      density: density > 0 ? density : 1,
      unitWeights,
      source: prodInput.dataset.source || 'manual',
      ref: formRef.ref,
      micro: formRef.ref ? formRef.micro : null
    };
    saveFoods();
    refreshEntry(key);
    toast(`${pick.name}: Nährwerte gespeichert ✓`);
    goBack();
  }

  // ---------- Meine Lebensmittel ----------
  function renderFoods() {
    const ul = $('#foodList');
    ul.innerHTML = '';
    Object.keys(foods).sort((a, b) => a.localeCompare(b, 'de')).forEach(k => {
      const f = foods[k];
      const li = el('li', 'card');
      const b = el('button', 'card-main');
      b.append(el('strong', '', f.label || k),
        el('small', '', [productLabel(f), N.format('kcal', f.per100 && f.per100.kcal) + ' / 100 g'].filter(Boolean).join(' · ')));
      b.addEventListener('click', () => {
        const unit = Object.keys(f.unitWeights || {}).find(u => N.needsUnitWeight(u)) || 'g';
        editFood(f.label || k, unit, 'foods');
      });
      li.append(b);
      ul.append(li);
    });
    if (!Object.keys(foods).length) ul.append(el('li', 'empty', 'Noch keine Lebensmittel. Nach einer Mahlzeit die Zutaten antippen, um Nährwerte zuzuordnen.'));
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); toast('Kopiert ✓'); return; } catch (e) { /* Fallback */ }
    const ta = el('textarea'); ta.value = text; document.body.append(ta); ta.select();
    try { document.execCommand('copy'); toast('Kopiert ✓'); } catch (e) { toast('Kopieren ging nicht'); }
    ta.remove();
  }

  // ---------- Rezepte ----------
  function recipeToText(r) {
    return r.items.map(it => it.unit && it.unit !== P.guessUnit(it.name, settings.defaultUnit) ? `${it.name} (${it.unit})` : it.name).join('\n');
  }
  function textToRecipeItems(text) {
    return text.split('\n').map(l => l.trim()).filter(Boolean).map(l => {
      const m = l.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
      const name = (m ? m[1] : l).replace(/^[-•*]\s*/, '').trim();
      const unit = m ? (P.normalizeUnit(m[2]) || m[2].trim()) : P.guessUnit(name, settings.defaultUnit);
      return { name, unit };
    }).filter(it => it.name);
  }

  function editRecipe(r) {
    editingRecipeId = r ? r.id : null;
    $('#recipeName').value = r ? r.name : '';
    $('#recipeItems').value = r ? recipeToText(r) : '';
    $('#deleteRecipeBtn').hidden = !r;
    show('recipeEdit');
  }

  function saveRecipe() {
    const name = $('#recipeName').value.trim();
    const items = textToRecipeItems($('#recipeItems').value);
    if (!name || !items.length) { toast('Bitte Namen und mindestens eine Zutat angeben.'); return; }
    if (editingRecipeId) {
      const r = recipes.find(x => x.id === editingRecipeId);
      r.name = name; r.items = items;
    } else recipes.push({ id: uid(), name, items });
    store.set('recipes', recipes);
    show('home');
  }

  // ---------- Startseite ----------
  function renderHome() {
    const resume = $('#resumeBtn');
    resume.hidden = !session;
    if (session) resume.querySelector('span').textContent = session.title;

    const rl = $('#recipeList'); rl.innerHTML = '';
    recipes.forEach(r => {
      const li = el('li', 'card');
      const main = el('button', 'card-main');
      main.append(el('strong', '', r.name), el('small', '', r.items.map(i => i.name).join(', ')));
      main.addEventListener('click', () => startRecipe(r));
      const ed = el('button', 'card-edit', '✎'); ed.title = 'Bearbeiten';
      ed.addEventListener('click', () => editRecipe(r));
      li.append(main, ed); rl.append(li);
    });
    if (!recipes.length) rl.append(el('li', 'empty', 'Noch keine Rezepte.'));

    const hl = $('#historyList'); hl.innerHTML = '';
    history.slice(0, 20).forEach(h => {
      const li = el('li', 'card');
      const main = el('button', 'card-main');
      const s = entrySum(h);
      const kcal = s.missing.length < h.items.length
        ? ` · ${N.format('kcal', s.portions > 1 ? s.perPortion.kcal : s.total.kcal)}${s.portions > 1 ? ' pro Portion' : ''}${s.missing.length ? ' (unvollst.)' : ''}`
        : '';
      main.append(el('strong', '', h.title), el('small', '', `${fmtDate(h.date)} · ${h.items.length} Zutaten${kcal}`));
      main.addEventListener('click', () => showResult(h, 'home'));
      li.append(main); hl.append(li);
    });
    if (!history.length) hl.append(el('li', 'empty', 'Noch keine Mahlzeiten erfasst.'));

    const todayMeals = mealsByDay()[todayKey()] || [];
    const ts = N.sumDay(todayMeals, entryFood);
    $('#dayBtnSub').textContent = todayMeals.length
      ? `${N.format('kcal', ts.macro.kcal)}${ts.missingMacro.length ? ' (unvollständig)' : ''} · ${todayMeals.length} ${todayMeals.length === 1 ? 'Mahlzeit' : 'Mahlzeiten'}`
      : 'Noch nichts erfasst';
    GOALS.forEach(([k]) => { $('#goal_' + k).value = goalOf(k) || ''; });

    $('#setSpeak').checked = settings.speak;
    $('#setUnit').value = settings.defaultUnit;
    $('#noSpeech').hidden = !!SR;
    $('#words').value = words.join('\n');
    renderAliases();
    $('#foodsCount').textContent = Object.keys(foods).length;
  }

  // ---------- Ereignisse ----------
  function bind() {
    $('#freeBtn').addEventListener('click', startFree);
    $('#resumeBtn').addEventListener('click', openSession);
    $('#newRecipeBtn').addEventListener('click', () => editRecipe(null));
    $('#setSpeak').addEventListener('change', e => { settings.speak = e.target.checked; store.set('settings', settings); });
    $('#setUnit').addEventListener('change', e => { settings.defaultUnit = e.target.value; store.set('settings', settings); });

    $('#words').addEventListener('change', e => {
      words = e.target.value.split('\n').map(w => w.trim()).filter(Boolean);
      store.set('words', words);
      toast('Wörter gespeichert ✓');
    });

    $('#backHome').addEventListener('click', () => { stopListening(); show('home'); });
    $('#finishBtn').addEventListener('click', finishSession);
    $('#title').addEventListener('change', e => { session.title = e.target.value.trim() || session.title; saveSession(); });
    $('#micBtn').addEventListener('click', () => (listening ? stopListening() : startListening()));
    $('#undoBtn').addEventListener('click', undo);
    $('#prevBtn').addEventListener('click', () => runCommand('back'));
    $('#skipBtn').addEventListener('click', () => runCommand('skip'));
    $('#manualForm').addEventListener('submit', e => {
      e.preventDefault();
      const v = $('#manualInput').value;
      $('#manualInput').value = '';
      lastHandled = { text: '', at: 0 };
      handleUtterance(v);
    });

    const leaveResult = () => (resultFrom === 'day' ? openDay(viewDay) : show('home'));
    $('#resultBack').addEventListener('click', leaveResult);
    $('#eatMinus').addEventListener('click', () => changeEaten(-0.5));
    $('#eatPlus').addEventListener('click', () => changeEaten(0.5));
    $('#mealDate').addEventListener('change', e => changeMealDate(e.target.value));

    $('#sendBtn').addEventListener('click', sendMeal);
    $('#linkBtn').addEventListener('click', async () => {
      try { copyText(await mealLink()); } catch (e) { toast('Link konnte nicht erstellt werden: ' + e.message, 5000); }
    });
    $('#importBtn').addEventListener('click', () => openImport(''));
    $('#importBack').addEventListener('click', () => { incoming = null; show('home'); });
    let impTimer;
    $('#impText').addEventListener('input', e => { clearTimeout(impTimer); impTimer = setTimeout(() => previewIncoming(e.target.value), 300); });
    $('#impClip').addEventListener('click', async () => {
      try {
        const text = await navigator.clipboard.readText();
        $('#impText').value = text;
        previewIncoming(text);
      } catch (e) { toast('Zwischenablage nicht lesbar. Bitte den Link ins Feld einfügen.', 4000); }
    });
    $('#impEaten') && ['impMinus', 'impPlus'].forEach(id => $('#' + id).addEventListener('click', () => {
      if (!incoming) return;
      incoming.eaten = Math.max(0.5, Math.min(50, incoming.eaten + (id === 'impPlus' ? 0.5 : -0.5)));
      renderIncoming();
    }));
    $('#impAccept').addEventListener('click', acceptIncoming);
    $('#impReject').addEventListener('click', () => { incoming = null; show('home'); });

    $('#dayBtn').addEventListener('click', () => openDay(todayKey()));
    $('#dayBack').addEventListener('click', () => show('home'));
    $('#dayPrev').addEventListener('click', () => openDay(shiftDay(viewDay, -1)));
    $('#dayNext').addEventListener('click', () => openDay(shiftDay(viewDay, 1)));
    $('#allDaysBtn').addEventListener('click', () => show('days'));
    $('#daysBack').addEventListener('click', () => show('home'));
    GOALS.forEach(([k]) => $('#goal_' + k).addEventListener('change', e => {
      const v = Number(String(e.target.value).replace(',', '.'));
      settings.goals = Object.assign({}, settings.goals, { [k]: v > 0 ? v : null });
      store.set('settings', settings);
      toast('Ziel gespeichert ✓');
    }));
    $('#copyBtn').addEventListener('click', () => copyText(resultText(resultEntry)));
    $('#shareBtn').addEventListener('click', () => {
      navigator.share({ title: resultEntry.title, text: resultText(resultEntry) }).catch(() => {});
    });
    $('#asRecipeBtn').addEventListener('click', () => {
      editRecipe(null);
      $('#recipeName').value = resultEntry.title;
      $('#recipeItems').value = recipeToText({ items: resultEntry.items });
    });
    $('#deleteEntryBtn').addEventListener('click', () => {
      if (!confirm('Diese Mahlzeit aus dem Verlauf löschen?')) return;
      history = history.filter(h => h.id !== resultEntry.id);
      store.set('history', history);
      if (resultFrom === 'day') openDay(viewDay); else show('home');
    });

    // Nährwerte
    $('#porMinus').addEventListener('click', () => changePortions(-1));
    $('#porPlus').addEventListener('click', () => changePortions(1));
    $('#foodsBtn').addEventListener('click', () => show('foods'));
    $('#foodsBack').addEventListener('click', () => show('home'));
    $('#newFoodBtn').addEventListener('click', () => {
      const name = (prompt('Name der Zutat, so wie du sie ansagst (z. B. Skyr):') || '').trim();
      if (name) openPick(name, 'g', 'foods');
    });
    $('#pickBack').addEventListener('click', goBack);
    $('#pickForm').addEventListener('submit', e => { e.preventDefault(); $('#pickQuery').blur(); runSearch(); });
    $('#scanBtn').addEventListener('click', startScanner);
    $('#scanCancel').addEventListener('click', () => { stopScanner(); $('#pickStatus').textContent = ''; });
    $('#manualFoodBtn').addEventListener('click', () => openForm({ per100: null }));
    $('#formBack').addEventListener('click', () => (pick.direct ? goBack() : show('foodPick')));
    $('#refClear').addEventListener('click', () => { formRef = { ref: null, micro: null }; renderRef(); });
    $('#refChange').addEventListener('click', () => { $('#refPick').hidden = false; $('#refChange').hidden = true; suggestRefs(); });
    $('#refQuery').addEventListener('input', suggestRefs);
    $('#refQuery').addEventListener('keydown', e => { if (e.key === 'Enter') e.preventDefault(); });
    $('#ffSave').addEventListener('click', saveForm);
    $('#ffOther').addEventListener('click', () => openPick(pick.name, pick.unit, pick.back));
    $('#ffDelete').addEventListener('click', () => {
      if (!confirm(`Nährwerte für „${pick.name}“ löschen?`)) return;
      delete foods[keyOf(pick.name)];
      saveFoods();
      goBack();
    });
    const ff = $('#ffFields');
    N.KEYS.forEach(k => {
      const lab = el('label', 'nut-field' + (N.SUB[k] ? ' sub' : ''));
      const inp = el('input');
      inp.dataset.key = k;
      inp.inputMode = 'decimal';
      inp.autocomplete = 'off';
      lab.append(el('span', '', N.LABELS[k] + (k === 'kcal' ? ' (kcal)' : ' (g)')), inp);
      ff.append(lab);
    });

    $('#saveRecipeBtn').addEventListener('click', saveRecipe);
    $('#cancelRecipeBtn').addEventListener('click', () => show('home'));
    $('#deleteRecipeBtn').addEventListener('click', () => {
      if (!confirm('Rezept löschen?')) return;
      recipes = recipes.filter(r => r.id !== editingRecipeId);
      store.set('recipes', recipes);
      show('home');
    });
  }

  if (compactOld()) store.set('history', history);
  bind();
  show('home');
  handleHash();
  window.addEventListener('hashchange', handleHash);
})();
