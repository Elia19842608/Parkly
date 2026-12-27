/**
 * Parkly - mail delle segnalazioni dei comuni.
 *
 * E' un progetto a parte: non c'entra con quello del calendario.
 * 1) Impostazioni progetto > Proprieta' script > CHIAVE (quella mostrata da Supabase)
 * 2) esegui "prova": arriva una mail di prova all'indirizzo della pagina Azienda
 * 3) esegui "avvia": da li' in poi controlla da solo ogni 5 minuti
 * Per fermarlo: esegui "ferma".
 */
const PARKLY = 'https://mobefattfjxtmqgflzts.supabase.co/rest/v1/rpc/';
const CHIAVE_PUBBLICA = 'sb_publishable_-MVBpbDy2-W_C4Nhtw1Zvw_lVIW9V9F';
const PAGINA = 'https://elia19842608.github.io/Parkly/#/giochi/';

function avvia() {
  ferma();
  spedisci();
  ScriptApp.newTrigger('spedisci').timeBased().everyMinutes(5).create();
  console.log('Attivo: controlla le segnalazioni ogni 5 minuti.');
}

function ferma() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'spedisci')
    .forEach(t => ScriptApp.deleteTrigger(t));
}

function prova() {
  const a = indirizzo(parkly('segnalazioni_da_inviare', {}));
  MailApp.sendEmail({ to: a, subject: 'Prova segnalazioni Parkly', name: 'Parkly',
    body: 'Se leggi questa mail, le segnalazioni dei comuni arrivano qui.' });
  console.log('Mail di prova spedita a ' + a);
}

function spedisci() {
  const blocco = LockService.getScriptLock();
  if (!blocco.tryLock(1000)) return;
  try {
    const dati = parkly('segnalazioni_da_inviare', {});
    if (!dati.righe.length) return;
    const a = indirizzo(dati), fatte = PropertiesService.getScriptProperties();
    dati.righe.forEach(r => {
      // se la mail e' partita ma Parkly non l'ha saputo, non la rispedisce
      const segno = 'FATTA_' + r.id;
      if (!fatte.getProperty(segno)) {
        MailApp.sendEmail(componi(r, a));
        fatte.setProperty(segno, '1');
      }
      parkly('segnalazione_inviata', { p_id: r.id });
      fatte.deleteProperty(segno);
    });
  } finally { blocco.releaseLock(); }
}

function componi(r, a) {
  const sicuro = t => String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const quando = Utilities.formatDate(new Date(r.creata_il), 'Europe/Rome', "dd/MM/yyyy 'alle' HH:mm");
  const voci = [['Comune', r.comune], ['Parco', [r.parco, r.indirizzo].filter(Boolean).join(', ')],
    ['Gioco', [r.gioco, r.codice && 'codice ' + r.codice].filter(Boolean).join(', ')],
    ['Segnalato da', [r.autore_nome, r.autore_email].filter(Boolean).join(', ')], ['Quando', quando]];
  const allegati = [], mancate = [];
  (r.foto || []).forEach((url, i) => {
    try {
      const f = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
      if (f.getResponseCode() !== 200) throw new Error('foto ' + f.getResponseCode());
      allegati.push(f.getBlob().setName('foto_' + (i + 1) + '.jpg'));
    } catch (e) { mancate.push(url); }
  });
  const m = {
    to: a, name: 'Parkly', attachments: allegati,
    subject: ('Segnalazione: ' + r.gioco + ', ' + r.parco + ' - ' + r.comune).replace(/\s+/g, ' ').slice(0, 200),
    body: voci.map(v => v[0] + ': ' + v[1]).join('\n') + '\n\n' + r.testo + '\n\n' + mancate.concat(PAGINA + r.gioco_id).join('\n'),
    htmlBody: '<div style="font-family:Arial,sans-serif;font-size:15px;color:#2B2924">'
      + '<p style="font-size:17px;white-space:pre-line">' + sicuro(r.testo) + '</p><table style="font-size:14px">'
      + voci.map(v => '<tr><td style="padding:2px 14px 2px 0;color:#6B665A">' + v[0] + '</td><td>' + sicuro(v[1]) + '</td></tr>').join('') + '</table>'
      + mancate.map((u, i) => '<p><a href="' + sicuro(u) + '">Foto non allegata ' + (i + 1) + '</a></p>').join('')
      + '<p><a href="' + PAGINA + r.gioco_id + '">Apri il gioco in Parkly</a></p></div>'
  };
  if (/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(r.autore_email || '')) m.replyTo = r.autore_email;
  return m;
}

function indirizzo(dati) {
  if (!dati.a) throw new Error('In Parkly manca l\'email nella pagina Azienda.');
  return dati.a;
}

function parkly(nome, corpo) {
  const chiave = PropertiesService.getScriptProperties().getProperty('CHIAVE');
  if (!chiave) throw new Error('Manca CHIAVE nelle Proprieta\' script.');
  const r = UrlFetchApp.fetch(PARKLY + nome, {
    method: 'post', contentType: 'application/json', headers: { apikey: CHIAVE_PUBBLICA },
    payload: JSON.stringify(Object.assign({ p_chiave: chiave.trim() }, corpo)), muteHttpExceptions: true
  });
  if (r.getResponseCode() >= 300) throw new Error('Parkly risponde ' + r.getResponseCode() + ': ' + r.getContentText());
  return JSON.parse(r.getContentText() || 'null');
}
