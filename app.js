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
    document.querySelectorAll('.screen').forEach(s => { s.hidden = s.id !== id; });
    window.scrollTo(0, 0);
    if (id === 'home') renderHome();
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
    const items = session.items.filter(it => it.amount != null).map(({ name, amount, unit }) => ({ name, amount, unit }));
    if (items.length) {
      const entry = { id: session.id, title: session.title, date: session.startedAt, items };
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

  // ---------- Darstellung: Ergebnis ----------
  function resultText(entry) {
    const lines = [`${entry.title} – ${fmtDate(entry.date)}`];
    entry.items.forEach(it => lines.push(`- ${it.name}: ${P.formatAmount(it.amount)} ${it.unit}`));
    return lines.join('\n');
  }

  function showResult(entry) {
    resultEntry = entry;
    $('#resultTitle').textContent = entry.title;
    $('#resultText').textContent = resultText(entry);
    $('#shareBtn').hidden = !navigator.share;
    show('result');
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
      main.append(el('strong', '', h.title), el('small', '', `${fmtDate(h.date)} · ${h.items.length} Zutaten`));
      main.addEventListener('click', () => showResult(h));
      li.append(main); hl.append(li);
    });
    if (!history.length) hl.append(el('li', 'empty', 'Noch keine Mahlzeiten erfasst.'));

    $('#setSpeak').checked = settings.speak;
    $('#setUnit').value = settings.defaultUnit;
    $('#noSpeech').hidden = !!SR;
    $('#words').value = words.join('\n');
    renderAliases();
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
