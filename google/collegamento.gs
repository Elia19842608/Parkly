/**
 * Collegamento Parkly - Google Calendar.
 *
 * PRIMA VOLTA: 1) Servizi + > Google Calendar API > Aggiungi
 *              2) Impostazioni progetto > Proprieta' script > PASSWORD
 *              3) Esegui il deployment > Nuovo > App web, accesso "Chiunque":
 *                 copia l'indirizzo in Proprieta' script > INDIRIZZO
 *              4) esegui "anteprima": fa vedere cosa succede, senza scrivere niente
 *              5) esegui "avvia"
 * SE CAMBIA IL PROGRAMMA: Gestisci deployment > matita > Nuova versione.
 * PER FERMARLO: esegui "ferma".
 */
const CALENDARI = { nuova_era: 'ZENNARO - NUOVA ERA', altri: 'ALTRI POSATORI' };
const VERSIONE = 2;
const OGNI_MINUTI = 5;
const PARKLY = 'https://mobefattfjxtmqgflzts.supabase.co/rest/v1/rpc/';
const CHIAVE_PUBBLICA = 'sb_publishable_-MVBpbDy2-W_C4Nhtw1Zvw_lVIW9V9F';
const FUSO = 'Europe/Rome';
const SEGNO = '—— Da Parkly: non scrivere qui sotto ——';

function avvia() {
  ferma();
  sincronizza();
  // Google avvisa subito; il controllo a tempo resta se un avviso si perde
  ScriptApp.newTrigger('sincronizza').timeBased().everyMinutes(OGNI_MINUTI).create();
  Object.values(trovaCalendari()).forEach(id =>
    ScriptApp.newTrigger('sincronizza').forUserCalendar(id).onEventUpdated().create());
  const p = PropertiesService.getScriptProperties(), indirizzo = (p.getProperty('INDIRIZZO') || '').trim();
  if (!indirizzo) {
    console.log('Collegamento attivo, ma da Parkly a Google serve ancora fino a ' + OGNI_MINUTI + ' minuti: manca INDIRIZZO nelle Proprieta\' script.');
    return;
  }
  const gettone = Utilities.getUuid().replace(/-/g, '');
  p.setProperty('GETTONE', gettone);
  parkly('google_sync_avviso', { p_url: indirizzo + '?k=' + gettone });
  console.log('Collegamento immediato attivo.');
}

/* Parkly chiama qui quando si salva un lavoro */
function doPost(e) {
  const gettone = PropertiesService.getScriptProperties().getProperty('GETTONE');
  if (gettone && e && e.parameter && e.parameter.k === gettone) sincronizza();
  return ContentService.createTextOutput('ok');
}

function ferma() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'sincronizza')
    .forEach(t => ScriptApp.deleteTrigger(t));
  parkly('google_sync_avviso', { p_url: null });
}

function sincronizza() {
  const blocco = LockService.getScriptLock();
  if (!blocco.tryLock(60000)) return;
  try {
    const { cal, dati, eventi, oggi } = raccogli();
    const esito = confronta(dati, eventi, oggi, {
      crea: (dove, ev) => Calendar.Events.insert(ev, cal[dove]),
      cambia: (dove, id, ev) => Calendar.Events.patch(ev, cal[dove], id),
      sposta: (da, id, a) => Calendar.Events.move(cal[da], id, cal[a]),
      togli: id => Object.values(cal).forEach(c => {
        try { Calendar.Events.remove(c, id); } catch (e) { if (!sparito(e)) throw e; }
      }),
      cerca: id => cerca(cal, id)
    });
    console.log(JSON.stringify(parkly('google_sync_scrivi', { p_dati: esito })));
  } finally {
    blocco.releaseLock();
  }
}

/* Fa vedere che cosa succederebbe: non scrive ne' su Google ne' in Parkly */
function anteprima() {
  const { cal, dati, eventi, oggi } = raccogli(), su = [], n = dati.persone;
  const dove = k => CALENDARI[k], titolo = id => (eventi.find(e => e.id === id) || {}).summary;
  const esito = confronta(dati, eventi, oggi, {
    crea: (c, ev) => { su.push('NUOVO in ' + dove(c) + ': ' + ev.start.date + ' ' + ev.summary); return { id: 'anteprima' + su.length }; },
    cambia: (c, id, ev) => { su.push('CAMBIA in ' + dove(c) + ': ' + titolo(id) + ' -> ' + Object.keys(ev).join(', ')); },
    sposta: (da, id, a) => { su.push('SPOSTA in ' + dove(a) + ': ' + titolo(id)); },
    togli: id => { su.push('TOGLIE: ' + (titolo(id) || id)); },
    cerca: id => cerca(cal, id)
  });
  console.log('SU GOOGLE: ' + (su.length ? su.length + '\n' + su.join('\n') : 'niente'));
  console.log('ENTRANO IN PARKLY: ' + esito.nuovi.length + '\n' + esito.nuovi.map(r =>
    r.inizio + ' ' + r.titolo + ' [' + (nomi(r.squadra, n).join(', ') || (r.google_squadra ? 'non in Parkly: ' + r.google_squadra : 'senza squadra')) + ']').join('\n'));
  console.log('TOLTI DA PARKLY: ' + esito.eliminate.length);
  console.log('SENZA CALENDARIO in Utenti: ' + (n.filter(p => !p.calendario).map(p => p.nome).join(', ') || 'nessuno'));
  console.log('Anteprima finita: non ho scritto niente.');
}

function raccogli() {
  const cal = trovaCalendari(), dati = parkly('google_sync_leggi', { p_versione: VERSIONE });
  const diProva = dati.pose.filter(p => p.google_id && !CALENDARI[p.google_calendario]);
  if (diProva.length) throw new Error('Ci sono ancora lavori collegati al calendario di prova: ' + diProva.map(p => p.titolo).join(', '));
  const oggi = Utilities.formatDate(new Date(), FUSO, 'yyyy-MM-dd'), eventi = [];
  Object.keys(cal).forEach(k => leggiEventi(cal[k], piu(oggi, -30), piu(oggi, 400)).forEach(e => { e.dove = k; eventi.push(e); }));
  return { cal, dati, eventi, oggi };
}

function trovaCalendari() {
  const r = {};
  Object.keys(CALENDARI).forEach(k => {
    const c = CalendarApp.getOwnedCalendarsByName(CALENDARI[k]);
    if (c.length !== 1) throw new Error('Calendari di nome "' + CALENDARI[k] + '" trovati: ' + c.length + '. Ne serve uno solo.');
    r[k] = c[0].getId();
  });
  return r;
}

function cerca(cal, id) {
  for (const k of Object.keys(cal)) {
    try {
      const e = Calendar.Events.get(cal[k], id);
      if (e.status !== 'cancelled') { e.dove = k; return e; }
    } catch (e) { if (!sparito(e)) throw e; }
  }
  return null;
}

function leggiEventi(cal, da, a) {
  const tutti = [];
  let pagina;
  do {
    const r = Calendar.Events.list(cal, {
      timeMin: da + 'T00:00:00Z', timeMax: a + 'T00:00:00Z',
      singleEvents: true, maxResults: 2500, pageToken: pagina
    });
    tutti.push(...(r.items || []));
    pagina = r.nextPageToken;
  } while (pagina);
  return tutti;
}

function parkly(nome, corpo) {
  const password = PropertiesService.getScriptProperties().getProperty('PASSWORD');
  if (!password) throw new Error('Manca PASSWORD nelle Proprieta\' script.');
  const r = UrlFetchApp.fetch(PARKLY + nome, {
    method: 'post', contentType: 'application/json', headers: { apikey: CHIAVE_PUBBLICA },
    payload: JSON.stringify(Object.assign({ p_chiave: password.trim() }, corpo)), muteHttpExceptions: true
  });
  if (r.getResponseCode() >= 300) throw new Error('Parkly risponde ' + r.getResponseCode() + ': ' + r.getContentText());
  return JSON.parse(r.getContentText() || 'null');
}

const sparito = e => /not found|deleted|404|410/i.test(String(e && e.message || e));

/* ---------- confronto: per ogni campo vince chi e' cambiato dall'ultima volta ---------- */

function confronta(dati, eventi, oggi, google) {
  const out = { nuovi: [], modifiche: [], eliminate: [], cancellate: [], esito: 'ok' };
  const limite = piu(oggi, -30), persone = dati.persone;
  const calendarioDi = squadra => (persone.find(p => p.id === squadra[0]) || {}).calendario;
  const perId = new Map(eventi.map(e => [e.id, e])), visti = new Set();

  const collegate = dati.pose.filter(p => p.google_id && fine(p.inizio, p.giorni) >= limite);
  const sparite = collegate.filter(p => {
    if (perId.has(p.google_id)) return false;
    const e = google.cerca(p.google_id);
    if (e) { perId.set(e.id, e); return false; }
    return true;
  });
  if (sparite.length > 5 && sparite.length > collegate.length / 2)
    throw new Error('Spariti ' + sparite.length + ' eventi su ' + collegate.length + ': mi fermo per sicurezza.');

  dati.cancellate.forEach(id => { google.togli(id); visti.add(id); out.cancellate.push(id); });
  sparite.forEach(p => { visti.add(p.google_id); out.eliminate.push(p.id); });

  const daCollegare = new Map();
  eventi.forEach(e => {
    const id = codice(e), p = id && dati.pose.find(x => x.id === id && !x.google_id);
    if (p && !visti.has(e.id)) daCollegare.set(p.id, e);
  });

  dati.pose.filter(p => !sparite.includes(p)).forEach(p => {
    const P = daParkly(p);
    let ev = p.google_id ? perId.get(p.google_id) : daCollegare.get(p.id);
    if (!ev) {
      const dove = calendarioDi(P.squadra);
      if (p.google_id || !dove || fine(p.inizio, p.giorni) < oggi) return;
      ev = google.crea(dove, {
        summary: [P.titolo, nomi(P.squadra, persone).join(' ')].filter(Boolean).join(' | '),
        description: descrizione(html(P.note), p.dettagli),
        start: { date: P.inizio }, end: { date: piu(fine(P.inizio, P.giorni), 1) },
        transparency: 'transparent', extendedProperties: { private: { parkly: p.id } }
      });
      visti.add(ev.id);
      out.modifiche.push(riga(p, P, ev.id, nomi(P.squadra, persone).join(' '), dove));
      return;
    }
    visti.add(ev.id);
    const G = daGoogle(ev, persone), B = p.google_base, F = {};
    const googleDopo = new Date(ev.updated) > new Date(p.aggiornato_il);
    Object.keys(P).forEach(k => {
      const u = (a, b) => forma(k, a) === forma(k, b);
      F[k] = u(P[k], G[k]) ? P[k] : B && u(P[k], B[k]) ? G[k] : B && u(G[k], B[k]) ? P[k] : googleDopo ? G[k] : P[k];
    });
    const cambi = perGoogle(ev, G, F, p.dettagli, persone);
    // cambia il capo: l'evento nato in Parkly passa nel calendario giusto; quelli scritti a mano restano dove sono
    const dove = p.origine === 'parkly' && (!B || B.squadra[0] !== F.squadra[0]) && calendarioDi(F.squadra) || ev.dove;
    if (dove !== ev.dove) google.sposta(ev.dove, ev.id, dove);
    if (cambi) google.cambia(dove, ev.id, cambi);
    const testo = cambi && cambi.summary ? pezzi(cambi.summary).squadra : G.testo;
    const uguale = B && Object.keys(P).every(k => forma(k, P[k]) === forma(k, F[k]) && forma(k, B[k]) === forma(k, F[k]));
    if (!uguale || p.google_id !== ev.id || p.google_calendario !== dove || (p.google_squadra || '') !== testo) out.modifiche.push(riga(p, F, ev.id, testo, dove));
  });

  eventi.forEach(ev => {
    if (visti.has(ev.id) || ev.status === 'cancelled' || ev.recurringEventId) return;
    if (ev.eventType && ev.eventType !== 'default') return;
    const G = daGoogle(ev, persone);
    if (!G.titolo || /^ispezion/i.test(G.titolo)) return; // le ispezioni non sono pose
    out.nuovi.push(riga(null, G, ev.id, G.testo, ev.dove));
  });
  return out;
}

const forma = (k, v) => k === 'squadra' ? (v || []).slice().sort().join() : String(v == null ? '' : v);
const codice = e => ((e.extendedProperties || {}).private || {}).parkly;

function riga(p, F, googleId, testo, dove) {
  const c = { titolo: F.titolo, inizio: F.inizio, giorni: F.giorni, squadra: F.squadra, note: F.note };
  return Object.assign(p ? { id: p.id, visto: p.aggiornato_il } : {}, c, {
    note: c.note || null, google_id: googleId, google_squadra: testo || null, google_calendario: dove, google_base: c
  });
}

function daParkly(p) {
  return {
    titolo: p.titolo.replace(/\s*\|\s*/g, ' / ').replace(/\s+/g, ' ').trim(),
    inizio: primoLavorativo(p.inizio), giorni: p.giorni, squadra: p.squadra || [], note: pulito(p.note)
  };
}

function daGoogle(ev, persone) {
  const t = pezzi(ev.summary), [da, a] = estremi(ev);
  let n = 0;
  for (let g = da; g < a && n < 60; g = piu(g, 1)) if (lavorativo(g)) n++;
  return {
    titolo: t.titolo, inizio: primoLavorativo(da), giorni: Math.max(1, n),
    squadra: riconosci(t.squadra, persone).map(p => p.id),
    note: testo(taglia(ev.description)[0]), get testo() { return t.squadra; }
  };
}

/* "luogo | squadra | furgone": il furgone e tutto quello che segue non si toccano mai */
function pezzi(s) {
  const t = String(s || '').split('|').map(x => x.replace(/\s+/g, ' ').trim());
  return { titolo: t[0], squadra: t[1] || '', resto: t.slice(2) };
}

const parole = s => s.toLowerCase().split(/[^a-zà-ÿ0-9']+/i).filter(Boolean);
const sigla = (p, persone) => {
  const primo = parole(p.nome)[0];
  return persone.some(x => x.id !== p.id && parole(x.nome)[0] === primo) ? parole(p.nome) : [primo];
};
function riconosci(s, persone) {
  const w = parole(s);
  return persone.map(p => [p, sigla(p, persone)])
    .filter(([, n]) => n[0] && n.every(x => w.includes(x)))
    .sort((a, b) => w.indexOf(a[1][0]) - w.indexOf(b[1][0])).map(([p]) => p);
}
const nomi = (ids, persone) => ids.map(id => persone.find(p => p.id === id)).filter(Boolean)
  .map(p => p.nome.trim().split(/\s+/).slice(0, sigla(p, persone).length).join(' '));

function perGoogle(ev, G, F, dettagli, persone) {
  const c = {}, t = pezzi(ev.summary), diverso = k => forma(k, G[k]) !== forma(k, F[k]);
  if (diverso('titolo') || diverso('squadra')) {
    let sq = t.squadra;
    if (diverso('squadra')) {
      const via = new Set(riconosci(sq, persone).flatMap(p => sigla(p, persone)));
      const altri = sq.split(' ').filter(x => x && !parole(x).some(y => via.has(y)));
      sq = [...nomi(F.squadra, persone), ...altri].join(' ');
    }
    const p = [F.titolo, sq, ...t.resto];
    while (p.length > 1 && !p[p.length - 1]) p.pop();
    c.summary = p.join(' | ');
  }
  if (diverso('inizio') || diverso('giorni')) {
    const da = diverso('inizio') ? F.inizio : estremi(ev)[0], ultimo = fine(F.inizio, F.giorni);
    if (ev.start.date) { c.start = { date: da }; c.end = { date: piu(ultimo, 1) }; }
    else {
      const ora = x => x.dateTime.slice(11, 19), notte = ora(ev.end) <= ora(ev.start);
      c.start = { dateTime: da + 'T' + ora(ev.start), timeZone: FUSO };
      c.end = { dateTime: piu(ultimo, notte ? 1 : 0) + 'T' + ora(ev.end), timeZone: FUSO };
    }
  }
  const [sopra, sotto] = taglia(ev.description);
  if (diverso('note') || testo(sotto) !== pulito(dettagli))
    c.description = descrizione(diverso('note') ? html(F.note) : sopra, dettagli);
  return Object.keys(c).length ? c : null;
}

/* ---------- testi ---------- */

function taglia(d) {
  const s = String(d || ''), i = s.indexOf(SEGNO);
  return i < 0 ? [s, ''] : [s.slice(0, i).replace(/(\s|<br\s*\/?>)+$/i, ''), s.slice(i + SEGNO.length)];
}
const descrizione = (sopra, dettagli) =>
  [sopra, pulito(dettagli) && SEGNO + '\n' + html(pulito(dettagli))].filter(Boolean).join('\n\n');
const pulito = s => String(s || '').replace(/\r/g, '').replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
const html = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function testo(s) {
  return pulito(String(s || '')
    .replace(/<li[^>]*>/gi, '\n- ').replace(/<br\s*\/?>|<\/(p|div|ul|ol|h\d)>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&'));
}

/* ---------- giorni di lavoro: come in Parkly, da lunedi' a venerdi' senza feste ---------- */

const piu = (g, n) => { const d = new Date(g + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
function pasquetta(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), n = h + l - 7 * m + 114;
  return piu(y + '-' + String(Math.floor(n / 31)).padStart(2, '0') + '-' + String(n % 31 + 1).padStart(2, '0'), 1);
}
const FESTE = ['01-01', '01-06', '04-25', '05-01', '06-02', '08-15', '11-01', '12-08', '12-25', '12-26'];
const lavorativo = g => { const s = new Date(g + 'T12:00:00Z').getUTCDay(); return s > 0 && s < 6 && !FESTE.includes(g.slice(5)) && g !== pasquetta(+g.slice(0, 4)); };
const primoLavorativo = g => { while (!lavorativo(g)) g = piu(g, 1); return g; };
const fine = (g, n) => { g = primoLavorativo(g); while (--n > 0) g = primoLavorativo(piu(g, 1)); return g; };
function estremi(ev) {
  if (ev.start.date) return [ev.start.date, ev.end.date];
  const a = ev.start.dateTime.slice(0, 10), b = ev.end.dateTime;
  return [a, b.slice(11, 16) === '00:00' && b.slice(0, 10) > a ? b.slice(0, 10) : piu(b.slice(0, 10), 1)];
}
