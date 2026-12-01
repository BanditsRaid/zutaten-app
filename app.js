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
    set(k, v) { localStorage.setItem('zl.' + k, JSON.stringify(v)); }
  };
  let settings = Object.assign({ speak: true, defaultUnit: 'g' }, store.get('settings', {}));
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
        recipeId: session.recipeId || null, portions: (recipe && recipe.portions) || 1
      };
      history = [entry].concat(history.filter(h => h.id !== entry.id)).slice(0, 100);
      store.set('history', history);
      session = null; saveSession();
      say('Gespeichert.');
      showResult(entry);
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
  let foods = store.get('foods', {});      // "skyr" -> { label, name, brand, barcode, per100, density, unitWeights, source }
  let pick = null;                          // { name, unit, back: 'result' | 'foods' }
  let stopScan = null;

  const keyOf = name => String(name || '').toLowerCase().trim();
  const saveFoods = () => store.set('foods', foods);
  const saveHistory = () => store.set('history', history);
  const snapshot = f => JSON.parse(JSON.stringify({
    name: f.name || '', brand: f.brand || '', per100: f.per100 || {}, density: f.density || 1, unitWeights: f.unitWeights || {}
  }));
  // Verlauf: gespeicherte Kopie hat Vorrang, damit alte Mahlzeiten sich nicht nachträglich ändern
  const entryFood = it => it.food || foods[keyOf(it.name)] || null;
  const productLabel = f => [f.name, f.brand].filter(Boolean).join(' · ');

  function entrySum(entry) {
    return N.sumNutrients(entry.items, entryFood, entry.portions || 1);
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

  function showResult(entry) {
    resultEntry = entry;
    show('result');
  }

  function renderResult() {
    const entry = resultEntry;
    if (!entry) return;
    $('#resultTitle').textContent = entry.title;
    $('#shareBtn').hidden = !navigator.share;
    $('#portions').textContent = entry.portions || 1;

    const ul = $('#resultItems');
    ul.innerHTML = '';
    entry.items.forEach(it => {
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
      li.addEventListener('click', () => (r.status === 'noweight' ? askUnitWeight(it) : openPick(it.name, it.unit, 'result')));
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

  // ---------- Zuordnung: Suche & Strichcode ----------
  function openPick(name, unit, back) {
    pick = { name, unit: unit || 'g', back };
    $('#pickTitle').textContent = name;
    $('#pickQuery').value = name;
    $('#pickResults').innerHTML = '';
    $('#pickStatus').textContent = '';
    show('foodPick');
    runSearch();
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
    try {
      const hits = await OFF.search(q);
      if (seq !== searchSeq) return;
      $('#pickStatus').textContent = hits.length ? 'Produkt antippen:' : 'Nichts gefunden. Anderer Suchbegriff, Strichcode oder selbst eintragen.';
      hits.forEach(h => {
        const li = el('li', 'card');
        const b = el('button', 'card-main');
        b.append(el('strong', '', h.name), el('small', '', [h.brand, h.quantity].filter(Boolean).join(' · ')));
        b.addEventListener('click', () => loadProduct(h.code));
        li.append(b);
        ul.append(li);
      });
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
      if (p.per100.kcal == null) toast('Für dieses Produkt fehlen Nährwerte – bitte vom Etikett ergänzen.', 4000);
      openForm({ name: p.name, brand: p.brand, barcode: p.code, per100: p.per100, source: 'off' });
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
    $('#formTitle').textContent = pick.name;
    $('#ffProduct').value = productLabel(f);
    $('#ffProduct').dataset.name = f.name;
    $('#ffProduct').dataset.brand = f.brand;
    $('#ffProduct').dataset.barcode = f.barcode;
    $('#ffProduct').dataset.source = f.source;
    document.querySelectorAll('#ffFields input').forEach(inp => {
      const v = f.per100[inp.dataset.key];
      inp.value = v == null ? '' : String(Math.round(v * 100) / 100).replace('.', ',');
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

  function saveForm() {
    const key = keyOf(pick.name);
    const per100 = {};
    document.querySelectorAll('#ffFields input').forEach(inp => { per100[inp.dataset.key] = N.num(inp.value); });
    if (per100.kcal == null) { toast('Bitte mindestens die Energie (kcal) eintragen.'); return; }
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
      source: prodInput.dataset.source || 'manual'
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
        pick = { name: f.label || k, unit, back: 'foods' };
        openForm({});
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
      main.addEventListener('click', () => showResult(h));
      li.append(main); hl.append(li);
    });
    if (!history.length) hl.append(el('li', 'empty', 'Noch keine Mahlzeiten erfasst.'));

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

    $('#resultBack').addEventListener('click', () => show('home'));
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
      show('home');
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
    $('#formBack').addEventListener('click', () => show('foodPick'));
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

  bind();
  show('home');
})();
