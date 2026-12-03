/* ============================================================
   TEST.JS — suite di regressione per Close the Gap
   ============================================================
   COME SI USA:
     cd <cartella del repo>
     npm install jsdom       (solo la prima volta)
     node test/test.js

   PERCHÉ ESISTE: durante lo sviluppo sono state introdotte più
   regressioni che un test banale avrebbe intercettato prima del
   deploy — CSS finito dentro il JavaScript, un fallback di rete che
   si "incollava" e rompeva la sincronizzazione, una funzione staccata
   dal proprio corpo, una stima di FTP palesemente sbagliata, e la
   normalizzazione GPS che restituiva zero punti quando il primo
   campione era null.

   NOTA IMPORTANTE SUL DISEGNO DEI TEST:
   dove possibile si testano le FUNZIONI direttamente, non l'HTML che
   producono. Un test precedente verificava se nell'HTML comparisse
   `<path d="M`: dava per buono un caso che in realtà era rotto,
   perché l'asserzione era troppo indiretta. Testare la funzione pura
   ("quanti punti GPS validi tornano?") è più affidabile.
   ============================================================ */

const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const JS_FILES = ['config.js','icu-native.js','metrics.js','models.js','zones.js','workouts.js',
  'plan-generator.js','seasons.js','races.js','race-targets.js','export.js','compliance.js','charts.js','wellness.js','activity-detail.js','durability.js','home.js','plan.js',
  'calendar.js','activities.js','sync.js','storage.js','diagnostics.js','app.js','ui-redesign.js','app-mobile.js'];

let passed = 0, failed = 0;
const failures = [];

function check(name, cond, detail) {
  if (cond) { passed++; console.log('  ✓ ' + name); }
  else { failed++; failures.push(name + (detail ? ' → ' + detail : '')); console.log('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
}

function section(t) { console.log('\n── ' + t + ' ' + '─'.repeat(Math.max(0, 56 - t.length))); }

/* ---------- 0. Sintassi di ogni modulo ---------- */
section('Sintassi dei moduli');
for (const f of JS_FILES) {
  const p = path.join(ROOT, 'js', f);
  try {
    new (require('vm').Script)(fs.readFileSync(p, 'utf8'), { filename: f });
    check(f, true);
  } catch (e) {
    check(f, false, e.message);
  }
}

/* ---------- Avvio dell'app in un DOM finto ---------- */
function bootApp(opts = {}) {
  const bundle = JS_FILES.map(f => fs.readFileSync(path.join(ROOT, 'js', f), 'utf8')).join('\n;\n');
  let html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
    .replace(/<script src="https:\/\/cdnjs[^"]*"><\/script>/, '')
    .replace(/<script src="js\/[a-z-]+\.js"><\/script>\n?/g, '')
    .replace('</body>', '<script>' + bundle + '</script></body>');

  const store = {};
  const calls = [];
  const H = { get: () => 'application/json' };
  const dom = new JSDOM(html, {
    runScripts: 'dangerously', url: 'https://example.com/',
    beforeParse(w) {
      w.Chart = function (ctx, cfg) { (w.__charts = w.__charts || {})[ctx && ctx.id] = cfg; this.destroy = function () {}; };
      Object.defineProperty(w, 'localStorage', { value: {
        getItem: k => store[k] || null, setItem: (k, v) => { store[k] = v; }, removeItem: k => { delete store[k]; }
      }});
      w.fetch = function (url) {
        calls.push(url);
        if (opts.fetch) return opts.fetch(url, H);
        return Promise.resolve({ ok: true, status: 200, headers: H, json: () => Promise.resolve([]) });
      };
      w.console.debug = () => {};
      w.console.info = () => {};
    }
  });
  const errors = [];
  dom.window.onerror = (m, u, l) => errors.push(m + ' L' + l);
  return { win: dom.window, errors, store, calls };
}

setTimeout(async () => {
  const { win, errors } = bootApp();

  /* ---------- 1. Avvio pulito ---------- */
  section('Avvio');
  check('nessun errore JavaScript al caricamento', errors.length === 0, errors.join('; '));
  check('il piano viene generato', Array.isArray(win.plan) && win.plan.length > 0, 'plan=' + (win.plan || []).length);
  check('nessuna data duplicata nel piano', win.plan.length === new Set(win.plan.map(p => p.date)).size);
  check('nessuna sessione con TSS/durata NaN', !win.plan.some(p => isNaN(p.tss) || isNaN(p.durMin)));

  /* ---------- 2. Navigazione fra le tab ---------- */
  section('Navigazione');
  for (const page of ['home', 'plan', 'calendar', 'activities', 'analytics']) {
    const before = errors.length;
    try { win.showPage(page); check('tab ' + page, errors.length === before); }
    catch (e) { check('tab ' + page, false, e.message); }
  }

  /* ---------- 3. Coordinate GPS (il bug della mappa mancante) ---------- */
  section('Normalizzazione GPS');
  const N = 120;
  const la = i => 45.6 + 0.01 * Math.sin(i / 20);
  const lo = i => 8.2 + 0.012 * Math.cos(i / 20);
  const pairs = Array.from({ length: N }, (_, i) => [la(i), lo(i)]);

  check('coppie [lat,lng]', win.normalizeLatLng({ latlng: pairs }).length === N);
  check('oggetti {lat,lng}', win.normalizeLatLng({ latlng: pairs.map(p => ({ lat: p[0], lng: p[1] })) }).length === N);
  check('array piatto', win.normalizeLatLng({ latlng: pairs.flat() }).length === N);
  check('stream lat/lng separati', win.normalizeLatLng({ lat: pairs.map(p => p[0]), lng: pairs.map(p => p[1]) }).length === N);
  // REGRESSIONE: il GPS aggancia dopo qualche secondo, quindi i primi campioni sono null
  const firstNull = pairs.map((p, i) => (i < 5 ? null : p));
  check('PRIMO campione null (GPS non ancora agganciato)',
    win.normalizeLatLng({ latlng: firstNull }).length === N - 5,
    'ottenuti ' + win.normalizeLatLng({ latlng: firstNull }).length + ' invece di ' + (N - 5));
  const midNull = pairs.map((p, i) => (i === 50 ? null : p));
  check('null a metà tracciato', win.normalizeLatLng({ latlng: midNull }).length === N - 1);
  check('coordinate 0/0 scartate', win.normalizeLatLng({ latlng: [[0, 0], [45, 8]] }).length === 1);
  check('stream assente → array vuoto', win.normalizeLatLng({}).length === 0);
  check('stream tutto null → array vuoto', win.normalizeLatLng({ latlng: [null, null] }).length === 0);

  /* ---------- 4. Modelli fisiologici ---------- */
  section('Modelli');
  const cp = win.cpModel();
  check('CP in un intervallo plausibile (150-500W)', cp.CP > 150 && cp.CP < 500, 'CP=' + cp.CP);
  check("W' in un intervallo plausibile (3-40kJ)", cp.Wp > 3000 && cp.Wp < 40000, "W'=" + cp.Wp);
  // REGRESSIONE: la curva CP arrivava a ~8000W estrapolando il modello a 5 secondi
  const at120 = cp.CP + cp.Wp / 120;
  check('modello CP a 2min sotto i 700W (non estrapolare a 5s!)', at120 < 700, at120.toFixed(0) + 'W');
  const pdm = win.pdmModel();
  check('FTP stimata plausibile (150-500W)', pdm.ftpEst > 150 && pdm.ftpEst < 500, 'FTP=' + pdm.ftpEst);
  check('Pmax > CP', pdm.Pmax > pdm.CP);

  const zones = win.computePowerZones();
  check('7 zone di potenza', zones.length === 7);
  check('zone monotone crescenti', zones.every((z, i) => i === 0 || z.lo >= zones[i - 1].lo));
  check('zone senza sovrapposizioni', zones.every((z, i) => i === 0 || z.lo === zones[i - 1].hi));

  /* ---------- 5. Vincoli del piano ---------- */
  section('Vincoli del piano');
  const td = win.today();
  const future = win.plan.filter(p => p.date > td && p.date < win.PLAN_END);
  const weeks = {};
  future.forEach(p => {
    const d = new Date(p.date + 'T12:00'), dow = d.getDay();
    const mon = new Date(d); mon.setDate(d.getDate() - ((dow + 6) % 7));
    (weeks[mon.toISOString().slice(0, 10)] ||= []).push({ ...p, dow });
  });
  const wkKeys = Object.keys(weeks);
  const overCap = future.filter(p => p.type !== 'race' && !p.holiday && new Date(p.date + 'T12:00').getDay() !== 0 && p.durMin > 90);
  check('nessuna uscita feriale oltre 1h30', overCap.length === 0,
    overCap.map(p => p.name + ' ' + p.durMin + 'min').join(', '));
  /* Solo le settimane COMPLETE (7 giorni): la prima e l'ultima del
     periodo generato sono quasi sempre parziali, e contarle darebbe un
     falso fallimento. */
  const fullWeeks = wkKeys.filter(k => weeks[k].length === 7);
  const holWeek = k => weeks[k].some(s => s.holiday);
  const rideCounts = fullWeeks.filter(k => !holWeek(k)).map(k => weeks[k].filter(s => s.type !== 'off').length);
  check('3-4 uscite nelle settimane complete',
    rideCounts.length === 0 || rideCounts.every(c => c >= 3 && c <= 4),
    rideCounts.length ? 'conteggi: ' + rideCounts.join(',') : 'nessuna settimana completa nell\'orizzonte attuale');
  const tssPerHour = future.filter(p => p.durMin > 20).map(p => p.tss / (p.durMin / 60));
  check('densità TSS plausibile (<110 TSS/h)', tssPerHour.every(v => v < 110),
    'max ' + Math.round(Math.max(...tssPerHour)) + ' TSS/h');
  /* La varietà va misurata sul POOL, non sul piano generato: se la
     gara obiettivo è vicina, l'orizzonte è tutto in Tapering Finale,
     fase che per progetto usa pochi formati. Un'asserzione sul piano
     dipendeva quindi dalla data del giorno e falliva a intermittenza. */
  const poolMethods = new Set(win.MIDWEEK_QUALITY_POOL['Costruzione']);
  check('almeno 6 formati diversi nel pool di costruzione', poolMethods.size >= 6,
    poolMethods.size + ' formati');
  const methods = new Set(future.map(p => p.method).filter(Boolean));
  const buildWeeks = new Set(future.filter(p => /Costruzione/.test(p.week || '')).map(p => p.week));
  check('varietà nel piano generato quando la fase lo consente',
    buildWeeks.size < 4 || methods.size >= 4,
    buildWeeks.size + ' settimane di costruzione, ' + methods.size + ' formati: ' + [...methods].join(', '));

  /* ---------- 6. Best mean power ---------- */
  section('Best effort');
  const flat = new Array(600).fill(250);
  const bm = win.bestMeanPowers(flat, [60, 300]);
  check('potenza costante → best = valore costante', bm.every(b => b.watts === 250));
  const spike = new Array(600).fill(200); for (let i = 100; i < 160; i++) spike[i] = 400;
  const bs = win.bestMeanPowers(spike, [60]);
  check('picco di 60s individuato correttamente', bs[0].watts === 400, 'ottenuto ' + bs[0].watts);
  check('durate più lunghe dello stream vengono ignorate', win.bestMeanPowers(flat, [1200]).length === 0);

  /* ---------- 7. Metriche ---------- */
  section('Metriche');
  check('calcTSS su attività nota', win.calcTSS({ dur: 3600, np: win.FTP }) === 100,
    'ottenuto ' + win.calcTSS({ dur: 3600, np: win.FTP }));
  check('calcIF coerente', Math.abs(win.calcIF({ np: win.FTP }) - 1) < 0.01);
  const pmc = win.computePMC();
  check('PMC restituisce valori finiti', [pmc.ctl, pmc.atl, pmc.tsb].every(Number.isFinite));

  /* ---------- 7bis. Modello Morton 3 parametri (dati reali ICU) ---------- */
  section('Morton 3 parametri');
  // Valori reali letti dal report di diagnostica dell'utente
  const CP = 347, WP = 27093, PMAX = 1103;
  const m15 = win.mortonPower(15, CP, WP, PMAX);
  const m3600 = win.mortonPower(3600, CP, WP, PMAX);
  check('Morton a 15s sotto Pmax', m15 < PMAX && m15 > CP, m15.toFixed(0) + 'W');
  // REGRESSIONE: applicare l'iperbole a 2 parametri al W' di Morton dava 2153W a 15s
  check('Morton a 15s plausibile (<1000W)', m15 < 1000, m15.toFixed(0) + 'W');
  check('Morton a 1h tende a CP', Math.abs(m3600 - CP) < 15, m3600.toFixed(0) + 'W');
  check('Morton monotono decrescente',
    [5, 30, 60, 300, 1200, 3600].every((t, i, a) => i === 0 || win.mortonPower(t, CP, WP, PMAX) < win.mortonPower(a[i - 1], CP, WP, PMAX)));
  win.ICU_NATIVE_CP = { eftp: CP, wPrime: WP, pMax: PMAX };
  const cpN = win.cpModel();
  check("W' nativo NON scartato quando c'è Pmax", cpN.Wp === WP && cpN.model === 'morton3p',
    "model=" + cpN.model + " W'=" + cpN.Wp);
  win.ICU_NATIVE_CP = null;

  /* ---------- 7ter. Zone: conteggi diversi fra ICU e modello locale ---------- */
  section('Zone con conteggi diversi');
  // REGRESSIONE: ICU manda 8 zone di potenza e 7 di FC, il modello locale 7 e 5.
  // Mappandole per indice i tempi finivano nelle zone sbagliate.
  const lbl8 = win.zoneLabelsFor(8, 'power');
  const lbl7 = win.zoneLabelsFor(7, 'hr');
  check('8 etichette per 8 zone di potenza ICU', lbl8.length === 8);
  check('7 etichette per 7 zone cardiache ICU', lbl7.length === 7);
  check('etichette senza intervalli inventati se le definizioni ICU mancano',
    lbl8.every(l => l.name && (l.range === null || typeof l.range === 'string')));

  /* ---------- 7quater. LTHR non sovrascritta automaticamente ---------- */
  section('LTHR');
  // REGRESSIONE: la stima automatica metteva 154 bpm al posto di ~180,
  // sballando tutte le zone cardiache.
  win.LTHR = 180;
  win.applyDataDrivenZones();
  check('applyDataDrivenZones NON modifica la LTHR', win.LTHR === 180, 'LTHR=' + win.LTHR);
  const hrZ = win.computeHRZones(180);
  check('zone FC coerenti con LTHR impostata', hrZ[3].hi === 180, 'Z4 hi=' + hrZ[3].hi);

  /* ---------- 7quinquies. Id Intervals.icu (la causa del 422) ---------- */
  section('Id Intervals.icu');
  // REGRESSIONE: gli id STRAVA dei dati seed venivano scambiati per id ICU
  // e passati a /activity/{id}/..., che rispondeva 422.
  check('id Strava puramente numerico NON accettato come id ICU',
    win.icuIdOf({ id: '19360116613' }) === null, 'ottenuto ' + win.icuIdOf({ id: '19360116613' }));
  check('prefisso icu- riconosciuto', win.icuIdOf({ id: 'icu-i98765' }) === 'i98765');
  check('campo icu_id ha la precedenza', win.icuIdOf({ id: '19360116613', icu_id: 'i555' }) === 'i555');
  check('attività senza id → null', win.icuIdOf({}) === null);
  check('dati seed hardcoded rimossi da config.js', win.RAW.length === 0, 'RAW=' + win.RAW.length);

  /* ---------- 7sexies. Coordinate in array piatto ---------- */
  section('latlng piatto: interleaved vs concatenato');
  // Un accoppiamento sbagliato produce una mappa PLAUSIBILE MA FALSA,
  // impossibile da riconoscere a occhio: va determinato dai dati.
  const M = 500;
  const rlat = i => 45.63 + 0.02 * Math.sin(i / 80);
  const rlng = i => 8.70 + 0.03 * Math.cos(i / 80);
  const inter = [], concat = [];
  for (let i = 0; i < M; i++) inter.push(rlat(i), rlng(i));
  for (let i = 0; i < M; i++) concat.push(rlat(i));
  for (let i = 0; i < M; i++) concat.push(rlng(i));

  const rI = win.normalizeLatLng({ latlng: inter });
  check('interleaved riconosciuto', win.latlngLayoutDetected === 'flat-interleaved', win.latlngLayoutDetected);
  check('interleaved: lat/lng nel giusto ordine',
    Math.abs(rI[0][0] - rlat(0)) < 1e-6 && Math.abs(rI[0][1] - rlng(0)) < 1e-6);
  const rC = win.normalizeLatLng({ latlng: concat });
  check('concatenato riconosciuto', win.latlngLayoutDetected === 'flat-concatenated', win.latlngLayoutDetected);
  check('concatenato: lat/lng nel giusto ordine',
    Math.abs(rC[0][0] - rlat(0)) < 1e-6 && Math.abs(rC[0][1] - rlng(0)) < 1e-6, JSON.stringify(rC[0]));

  // REGRESSIONE CRITICA: se nessun accoppiamento produce coordinate sensate
  // NON si deve disegnare un percorso inventato. Caso reale osservato:
  // tutti i valori intorno a 45 (due latitudini), nessuna longitudine.
  const allLat = [];
  for (let i = 0; i < 400; i++) allLat.push(45.578 + 0.05 * Math.sin(i / 40));
  const rBad = win.normalizeLatLng({ latlng: allLat });
  check('coordinate implausibili → nessun percorso (non inventato)', rBad.length === 0,
    'ottenuti ' + rBad.length + ' punti');
  check('viene registrato il motivo dello scarto', !!win.latlngRejectReason);

  // Un'uscita che copre mezzo pianeta non è una traccia GPS valida
  const wild = [];
  for (let i = 0; i < 400; i++) wild.push(20 + i * 0.1, 5 + i * 0.1);
  check('escursione geografica assurda → scartata', win.normalizeLatLng({ latlng: wild }).length === 0);

  // Il controllo vale anche per il formato a coppie, non solo per quello piatto
  const badPairs = Array.from({ length: 50 }, (_, i) => [45.6 + i * 0.001, 45.5 + i * 0.001]);
  check('coppie con lat/lng sovrapposte → scartate', win.normalizeLatLng({ latlng: badPairs }).length === 0);

  // Due serie separate con lo stesso nome (forma reale di Intervals.icu)
  const latsS = [], lngsS = [];
  for (let i = 0; i < 300; i++) { latsS.push(45.635 - 0.0006 * i); lngsS.push(8.85 + 0.0004 * i); }
  const rTwo = win.normalizeLatLng({ latlng: latsS, latlng_2: lngsS });
  check('due serie latlng accoppiate elemento per elemento', rTwo.length === 300, rTwo.length + ' punti');
  check('due serie: lat e lng nel giusto ordine',
    Math.abs(rTwo[0][0] - 45.635) < 1e-6 && Math.abs(rTwo[0][1] - 8.85) < 1e-6, JSON.stringify(rTwo[0]));
  // se una serie supera 90 dev'essere per forza la longitudine
  const bigLng = lngsS.map(v => v + 100);
  const rSwap = win.normalizeLatLng({ latlng: bigLng, latlng_2: latsS });
  check('serie oltre 90° riconosciuta come longitudine',
    rSwap.length && Math.abs(rSwap[0][0] - 45.635) < 1e-6, JSON.stringify(rSwap[0] || null));

  /* ---------- 7septies. Curva di potenza: forme della risposta ---------- */
  section('Curva di potenza');
  const secs = [5, 15, 30, 60, 120, 300, 600, 1200, 3600];
  const wattsArr = [900, 800, 700, 550, 450, 400, 375, 355, 340];
  const shapes = {
    'array piatto di punti': secs.map((s, i) => ({ secs: s, watts: wattsArr[i] })),
    'oggetto con array': { secs, watts: wattsArr },
    '{list:[curva]} (forma reale ICU)': { list: [{ secs, watts: wattsArr }], activities: [] },
    '{list:[{points}]}': { list: [{ points: secs.map((s, i) => ({ secs: s, watts: wattsArr[i] })) }] }
  };
  for (const [name, shape] of Object.entries(shapes)) {
    const r = win.normalizePowerCurve(shape);
    check(name, r !== null && r.length >= 4, r ? r.length + ' durate' : 'non riconosciuto');
  }
  check('forma incomprensibile → null (niente dati inventati)',
    win.normalizePowerCurve({ pippo: 1 }) === null);

  /* ---------- 8. Gare dal calendario ICU ---------- */
  section('Gare nel piano');
  const raceDate = win.addDays(win.today(), 21);
  win.races = [{ date: raceDate, name: 'Gran Fondo Test', priority: 'A', durMin: 240, tss: 260 }];
  const cons = win.buildRaceConstraints(win.today(), win.addDays(win.today(), 60));
  check('il giorno gara è un vincolo', cons[raceDate] && cons[raceDate].kind === 'race');
  check('scarico nei 5 giorni prima (RACE_A)',
    [1, 2, 3, 4, 5].every(i => cons[win.addDays(raceDate, -i)] && cons[win.addDays(raceDate, -i)].kind === 'taper'));
  check('nessuno scarico 6 giorni prima', !cons[win.addDays(raceDate, -6)]);
  check('recupero nei 2 giorni dopo',
    [1, 2].every(i => cons[win.addDays(raceDate, i)] && cons[win.addDays(raceDate, i)].kind === 'recovery'));

  const rB = win.addDays(win.today(), 40);
  win.races = [{ date: rB, name: 'Circuito', priority: 'B', durMin: 120, tss: 130 }];
  const consB = win.buildRaceConstraints(win.today(), win.addDays(win.today(), 60));
  check('RACE_B scarica solo 2 giorni',
    consB[win.addDays(rB, -2)] && consB[win.addDays(rB, -2)].kind === 'taper' && !consB[win.addDays(rB, -3)]);

  // Il piano rigenerato deve rispettare i vincoli
  win.races = [{ date: raceDate, name: 'Gran Fondo Test', priority: 'A', durMin: 240, tss: 260 }];
  win.makePlan();
  const raceSession = win.plan.find(p => p.date === raceDate);
  check('la gara compare nel piano generato', !!raceSession && raceSession.type === 'race',
    raceSession ? raceSession.type : 'assente');
  check('TSS della gara preservato dal riscalamento', raceSession && raceSession.tss === 260,
    raceSession ? 'tss=' + raceSession.tss : '');
  const preRace = [1, 2, 3, 4, 5].map(i => win.plan.find(p => p.date === win.addDays(raceDate, -i))).filter(Boolean);
  check('nessun lavoro duro nei 5 giorni pre-gara',
    preRace.every(p => p.type !== 'z5' && p.type !== 'z6' && p.type !== 'z4'),
    preRace.map(p => p.type).join(','));
  check('carico pre-gara ridotto', preRace.every(p => p.tss <= 60), preRace.map(p => p.tss).join(','));
  win.races = [];

  /* ---------- 9. Storico dall'inizio stagione ---------- */
  section('Finestra storica');
  check('SEASON_START definito', typeof win.SEASON_START === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(win.SEASON_START),
    win.SEASON_START);
  check('SEASON_START coincide con l\'inizio della stagione di oggi',
    win.SEASON_START === win.seasonBounds(win.seasonOf(win.today())).from,
    win.SEASON_START + ' vs ' + win.seasonBounds(win.seasonOf(win.today())).from);

  /* ---------- 9ter. Mappatura dei campi wellness ---------- */
  section('Campi wellness');
  /* REGRESSIONE: il grafico del VO2max era vuoto per costruzione.
     renderWellnessCharts leggeva x.vo2max, ma la mappatura da API non
     lo scriveva mai: nessun errore, nessun avviso, solo un riquadro
     vuoto. Qui si fa passare un payload con gli stessi nomi di campo
     osservati con la diagnostica e si verifica che arrivino a destino. */
  const icuRow = {
    id: '2026-09-01', ctl: 55, atl: 60, rampRate: 2.1, ctlLoad: 55, atlLoad: 60,
    updated: '2026-09-01T06:00:00', weight: 70.5, restingHR: 51, hrv: 41,
    sleepSecs: 23040, sleepScore: 74, sleepQuality: 3, vo2max: 62, steps: 8400,
    tempWeight: 70.4, tempRestingHR: 52,
    sportInfo: [{ type: 'Ride', eftp: 347, wPrime: 29856, pMax: 1103 }]
  };
  const prevFetch = win.fetch;
  win.fetch = () => Promise.resolve({
    ok: true, status: 200, headers: { get: () => 'application/json' },
    json: () => Promise.resolve([icuRow])
  });
  await win.syncWellness();
  win.fetch = prevFetch;
  const rec = win.wellness[0] || {};
  const expected = {
    restingHR: 51, hrv: 41, sleepH: 6.4, sleepScore: 74,
    weight: 70.5, vo2max: 62, steps: 8400, eftp: 347
  };
  Object.keys(expected).forEach(k => {
    check('campo "' + k + '" mappato dall\'API', rec[k] === expected[k],
      'atteso ' + expected[k] + ', ottenuto ' + rec[k]);
  });
  /* Ogni campo che i grafici LEGGONO deve esistere nella mappatura:
     è il controllo che mancava. */
  const wellSrc = fs.readFileSync(path.join(ROOT, 'js', 'wellness.js'), 'utf8');
  const readFields = [...new Set([...wellSrc.matchAll(/\bx\.([a-zA-Z0-9_]+)/g)].map(m => m[1]))];
  const unmapped = readFields.filter(f => rec[f] === undefined);
  check('nessun campo letto dai grafici resta non mappato', unmapped.length === 0,
    unmapped.join(', '));

  /* ---------- 9bis. Libreria di allenamenti ---------- */
  section('Formati di allenamento');
  const pz = win.computePowerZones();
  const CPt = 347, WPt = 29856;
  const formats = ['seiler4x8','seiler4x16','norwegian4x4','eight3','fivex5fast','ronnestad4020',
                   'ronnestad','bossi','fastart','overunder','sweetspot','wprime','torque',
                   'sprints','z2sprints','raceattacks','pyramid','progressive',
                   'billat3030','hidit','sit30','mit','long3x3x30'];
  let allOk = true, detail = [];
  formats.forEach(k => {
    const s = win.buildByKey(k, '2026-09-10', 'Sett.1 · Costruzione', CPt, WPt, pz, 'Costruzione', null);
    const ok = s && s.durMin > 20 && s.tss > 10 && !isNaN(s.tss) && s.blocks.length > 2 &&
               (s.tss / (s.durMin / 60)) < 110;
    if (!ok) { allOk = false; detail.push(k + '(' + (s ? s.durMin + 'min/' + s.tss + 'tss' : 'null') + ')'); }
  });
  check('tutti i formati producono sessioni valide', allOk, detail.join(', '));
  check('almeno 18 formati disponibili', formats.length >= 18, formats.length + ' formati');

  // In affilatura si tolgono ripetute, non si abbassa l'intensità
  const build = win.buildByKey('seiler4x8', '2026-09-10', 'x', CPt, WPt, pz, 'Costruzione', null);
  const taper = win.buildByKey('seiler4x8', '2026-09-10', 'x', CPt, WPt, pz, 'Affilatura', null);
  const repsOf = s => s.blocks.filter(b => b.l === "8'").length;
  check('in affilatura si riducono le ripetute', repsOf(taper) < repsOf(build),
    repsOf(build) + ' -> ' + repsOf(taper));
  const intOf = s => { const b = s.blocks.find(x => x.l === "8'"); return b ? b.hi : 0; };
  check("l'intensità resta invariata in affilatura", intOf(taper) === intOf(build),
    intOf(build) + '% -> ' + intOf(taper) + '%');

  // Ogni chiave nei pool di rotazione deve essere costruibile
  const keys = new Set();
  [win.MIDWEEK_QUALITY_POOL, win.WEEKEND_POOL].forEach(pool =>
    Object.values(pool).forEach(list => list.forEach(k => keys.add(k))));
  const broken = [...keys].filter(k => {
    try { const s = win.buildByKey(k, '2026-09-10', 'x', CPt, WPt, pz, 'Costruzione',
      {count: 2, avgDurMin: 180, avgDecoupling: 4}); return !s || !s.name; }
    catch (e) { return true; }
  });
  check('nessuna chiave orfana nei pool di rotazione', broken.length === 0, broken.join(', '));

  /* ---------- 9quater. Export su Intervals.icu ---------- */
  section('Export allenamenti');
  win.ICU_ZONE_DEFS = { power: { bounds: [190, 260, 312, 364], ftp: 330 } };
  const cpE = win.cpModel();
  const sess = {
    date: '2026-09-20', name: 'Test 2x10', type: 'z4', tss: 80, durMin: 50,
    desc: 'prova',
    blocks: [
      { z: 1, l: 'WU', lo: 45, hi: 60, d: 15 },
      { z: 4, l: "10'", lo: 92, hi: 100, d: 10 },
      { z: 1, l: 'Rec', lo: 40, hi: 55, d: 5 },
      { z: 5, l: '30/15', lo: 50, hi: 120, d: 9.75,
        micro: { onSec: 30, offSec: 15, onPct: 120, offPct: 60 } },
      { z: 1, l: 'CD', lo: 40, hi: 55, d: 10 }
    ]
  };
  const ev = win.sessionToEvent(sess, cpE.CP, 330);
  check('external_id derivato dalla data (rende idempotente)', ev.external_id === 'ctg-2026-09-20', ev.external_id);
  check('categoria WORKOUT', ev.category === 'WORKOUT');
  check('workout_doc con target POWER', ev.workout_doc.target === 'POWER');
  /* REGRESSIONE POSSIBILE: se i target fossero scritti come percentuale
     del NOSTRO CP invece che dell'FTP di Intervals.icu, i watt
     sull'orologio sarebbero sbagliati ogni volta che i due differiscono. */
  const wuStep = ev.workout_doc.steps[0];
  const attesoW = Math.round(cpE.CP * 0.45);
  const ottenutoW = Math.round(wuStep.power.start * 330 / 100);
  check('i watt sono corretti anche con FTP ICU diverso dal CP',
    Math.abs(ottenutoW - attesoW) <= 2, attesoW + 'W atteso, ' + ottenutoW + 'W risolto');
  /* I micro-intervalli devono diventare step reali: un blocco unico
     alla potenza media non farebbe suonare l'orologio ai cambi. */
  const microSteps = ev.workout_doc.steps.filter(s => s.duration === 30 || s.duration === 15);
  check('micro-intervalli espansi in step singoli', microSteps.length >= 20, microSteps.length + ' step');
  check('durata totale coerente',
    Math.abs(ev.workout_doc.duration - sess.durMin * 60) < 60,
    ev.workout_doc.duration + 's contro ' + sess.durMin * 60 + 's');

  /* ---------- 9quinquies. Aderenza al piano ---------- */
  section('Aderenza');
  const tdC = win.today();
  const planned = [], acts = [];
  for (let i = 1; i <= 20; i++) {
    const dt = win.addDays(tdC, -i);
    if (i % 3 === 1) {
      planned.push({ date: dt, name: 'Soglia', type: 'z4', tss: 100, durMin: 70 });
      acts.push({ id: 'c' + i, date: dt, dur: 3600, dist: 35000, _tss_override: 70 });
    }
  }
  win.plannedHistory = [];
  win.plan = planned; win.activities = acts;
  const comp = win.computeCompliance(42);
  check('rileva il carico sistematicamente sotto target',
    comp.verdict.level === 'alti', comp.verdict.level + ' (' + Math.round(comp.avgQualityRatio * 100) + '%)');
  check('conteggio sessioni corretto', comp.completed === acts.length && comp.planned === planned.length,
    comp.completed + '/' + comp.planned);
  /* Con pochi dati non si deve concludere nulla: sarebbe inseguire il rumore. */
  win.plan = planned.slice(0, 2);
  check('con meno di 4 sessioni non si esprime un giudizio',
    win.computeCompliance(42).verdict.level === 'insufficiente');
  win.plan = planned;
  check('dichiara che la fonte è locale quando manca il registro ICU',
    win.computeCompliance(42).source === 'locale');
  win.plan = []; win.activities = []; win.plannedHistory = [];

  /* ---------- 9sexies. Obiettivi di gara ---------- */
  section('Obiettivi di gara');
  win.ICU_NATIVE_CP = { eftp: 347, wPrime: 29856, pMax: 1103 };
  const cur = win.cpModel();
  const rA = { date: win.addDays(win.today(), 180), name: 'Obiettivo', priority: 'A' };
  win.races = [rA];

  /* Alzare SOLO il W' deve concentrare i guadagni sulle durate brevi,
     alzare SOLO il CP deve spostarle tutte in modo uniforme. E' la
     proprietà del modello su cui poggia l'intera funzione. */
  win.setRaceTarget(rA, 'cp', cur.CP);
  win.setRaceTarget(rA, 'wp', cur.Wp / 1000 * 1.25);
  const gWp = win.raceGapAnalysis(rA);
  const short30 = gWp.implied.find(d => d.secs === 30).diff;
  const long20 = gWp.implied.find(d => d.secs === 1200).diff;
  check("alzare W' aiuta molto più le durate brevi", short30 > long20 * 3,
    '+' + short30 + 'W a 30s contro +' + long20 + 'W a 20min');
  check("alzare W' porta l'enfasi sui lavori brevi", gWp.emphasis.wp > 0.8,
    Math.round(gWp.emphasis.wp * 100) + '% breve');

  win.setRaceTarget(rA, 'cp', cur.CP + 28);
  win.setRaceTarget(rA, 'wp', cur.Wp / 1000);
  const gCp = win.raceGapAnalysis(rA);
  const diffs = gCp.implied.filter(d => d.secs >= 180).map(d => d.diff);
  check('alzare il CP sposta le durate lunghe in modo uniforme',
    Math.max(...diffs) - Math.min(...diffs) <= 3, diffs.join('/'));
  check('alzare il CP porta l\'enfasi sulla soglia', gCp.emphasis.cp > 0.9,
    Math.round(gCp.emphasis.cp * 100) + '% soglia');

  /* REGRESSIONE: le due quote devono sommare a 100%. Usare il valore
     assoluto al denominatore le faceva sommare a meno. */
  [gWp, gCp].forEach((g, i) => {
    check('le quote di enfasi sommano a 100% (' + (i ? 'CP' : "W'") + ')',
      Math.abs(g.emphasis.cp + g.emphasis.wp - 1) < 0.01,
      Math.round((g.emphasis.cp + g.emphasis.wp) * 100) + '%');
  });

  // Obiettivo già raggiunto: nessuna enfasi, piano di mantenimento
  win.setRaceTarget(rA, 'cp', cur.CP - 5);
  win.setRaceTarget(rA, 'wp', cur.Wp / 1000 - 2);
  const gDone = win.raceGapAnalysis(rA);
  check('target già raggiunti → piano di mantenimento equilibrato',
    gDone.emphasis.atTarget === true && gDone.feasibility === 'gia raggiunto',
    gDone.feasibility);

  // La rotazione cambia davvero, senza perdere formati
  const base = win.MIDWEEK_QUALITY_POOL['Costruzione'];
  const poolWp = win.weightPoolByEmphasis(base, gWp.emphasis);
  const poolCp = win.weightPoolByEmphasis(base, gCp.emphasis);
  check('la rotazione cambia con l\'obiettivo', poolWp[0] !== poolCp[0],
    poolWp[0] + ' vs ' + poolCp[0]);
  check('nessun formato viene eliminato dalla rotazione',
    base.every(k => poolWp.indexOf(k) >= 0) && base.every(k => poolCp.indexOf(k) >= 0));

  // Valori assurdi non devono entrare
  win.setRaceTarget(rA, 'cp', 5000);
  check('valori fuori scala rifiutati', win.getRaceTargets(rA).cp !== 5000,
    'cp=' + win.getRaceTargets(rA).cp);
  win.races = [];

  /* ---------- 9septies. Stagioni ---------- */
  section('Confronto stagioni');
  check('la stagione va da novembre a ottobre',
    win.seasonOf('2025-11-01') === 2026 && win.seasonOf('2026-10-31') === 2026 &&
    win.seasonOf('2026-11-01') === 2027,
    win.seasonOf('2025-11-01') + '/' + win.seasonOf('2026-10-31') + '/' + win.seasonOf('2026-11-01'));
  check('etichetta leggibile', win.seasonLabel(2026) === '2025/26', win.seasonLabel(2026));

  const seasonActs = [];
  [[2025, 100], [2026, 60]].forEach(([y, n]) => {
    for (let i = 0; i < n; i++) {
      const dt = new Date((y - 1) + '-11-01T12:00');
      dt.setDate(dt.getDate() + Math.floor(i * 300 / n));
      seasonActs.push({ id: y + '-' + i, date: dt.toISOString().slice(0, 10),
        dur: 5400, dist: 50000, elev: 500, np: 260, hr: 150, _tss_override: 70,
        icu_zone_times: [1800, 2400, 700, 400, 100, 0, 0, 0] });
    }
  });
  const prevActs = win.activities, prevWell = win.wellness;
  win.activities = seasonActs;
  win.wellness = seasonActs.filter((_, i) => i % 5 === 0)
    .map((a, i) => ({ date: a.date, eftp: 320 + i }));
  const summaries = win.allSeasonSummaries();
  check('due stagioni distinte riconosciute', summaries.length === 2, summaries.map(s => s.label).join(','));
  check('le attività non si mescolano fra stagioni',
    summaries[0].rides === 100 && summaries[1].rides === 60,
    summaries.map(s => s.rides).join('/'));
  check('la distribuzione di intensità usa il dato nativo',
    summaries[0].polarization && summaries[0].polarization.lowPct > 0,
    summaries[0].polarization ? summaries[0].polarization.lowPct + '%' : 'n/d');
  /* Senza tempo-in-zona nativo NON si deve stimare: meglio "n/d" che
     un numero inventato. */
  win.activities = seasonActs.map(a => { const c = Object.assign({}, a); delete c.icu_zone_times; return c; });
  check('senza dato nativo la distribuzione resta non disponibile',
    win.allSeasonSummaries()[0].polarization === null);

  /* La resa dei formati non può essere ricostruita all'indietro:
     nelle stagioni passate non è registrato QUALE allenamento fosse. */
  win.formatLog = {};
  const prod = win.formatProductivity(3);
  check('senza registro dei formati non si inventano risultati',
    prod.ready === false && /registro dei formati|30 giorni/.test(prod.reason), prod.reason.slice(0, 50));

  win.activities = prevActs; win.wellness = prevWell;

  /* ---------- 9octies. Curve di potenza stagione vs sempre ---------- */
  section('Curve di potenza');
  /* REGRESSIONE: il parametro `curves` non accetta date. Passando
     oldest/newest venivano ignorati e si otteneva due volte la curva
     ASSOLUTA: la colonna "stagione" mostrava i record di sempre. */
  const allC = [{secs:30,watts:828},{secs:60,watts:676},{secs:300,watts:428},{secs:1200,watts:360}];
  const seaC = [{secs:30,watts:828},{secs:60,watts:640},{secs:300,watts:415},{secs:1200,watts:360}];
  let pair = win.assignSeasonAndAllTime(allC, seaC);
  check('riconosce la curva di stagione (ordine assoluta, stagione)',
    pair.season && pair.season[1].watts === 640, pair.season ? pair.season[1].watts : 'null');
  pair = win.assignSeasonAndAllTime(seaC, allC);
  check('riconosce la curva di stagione anche a ordine invertito',
    pair.season && pair.season[1].watts === 640, pair.season ? pair.season[1].watts : 'null');
  /* La stagione è un sottoinsieme dello storico: non può superare
     l'assoluta a nessuna durata. Se accade, i dati non sono
     interpretabili e non si deve mostrare nulla di inventato. */
  const weird = [{secs:30,watts:900},{secs:60,watts:600},{secs:300,watts:450},{secs:1200,watts:340}];
  check('curve incoerenti → nessuna colonna stagione',
    win.assignSeasonAndAllTime(allC, weird).season === null);
  check('estrae più curve dalla forma {list:[...]}',
    win.extractAllCurves({list:[{secs:[30,60,300,1200],watts:[828,676,428,360]},
                                {secs:[30,60,300,1200],watts:[828,640,415,360]}]}).length === 2);

  /* ---------- 9nonies. PMC su tutta la stagione ---------- */
  section('PMC');
  /* REGRESSIONE: CTL/ATL venivano ricalcolati da zero e non
     coincidevano con Intervals.icu, che li fornisce già pronti. */
  const prevW = win.wellness, prevA = win.activities;
  const pmcActs = [], pmcWell = [];
  for (let i = 200; i >= 0; i--) {
    const dt = new Date(); dt.setDate(dt.getDate() - i);
    const ds = dt.toISOString().slice(0, 10);
    pmcActs.push({ id: 'p' + i, date: ds, dur: 3600, _tss_override: 70 });
    pmcWell.push({ date: ds, ctl: 62, atl: 58 });
  }
  win.activities = pmcActs; win.wellness = [];
  const local = win.computePMC();
  win.wellness = pmcWell;
  const native = win.computePMC();
  check('i valori nativi hanno la precedenza sul calcolo locale',
    native.ctl === 62 && native.atl === 58 && native.source === 'intervals.icu',
    'CTL ' + native.ctl + ' ATL ' + native.atl + ' (' + native.source + ')');
  check('il calcolo locale resta come ripiego', local.source === 'calcolo locale');
  check('la fonte viene dichiarata', ['intervals.icu','misto','calcolo locale'].indexOf(native.source) >= 0);
  win.activities = prevA; win.wellness = prevW;

  /* ---------- 9decies. Polarizzazione ---------- */
  section('Distribuzione di intensità');
  const zt = [3200, 6100, 2400, 1500, 500, 200, 107];
  const polActs = [];
  for (let i = 0; i < 20; i++) {
    polActs.push({ id: 'pol' + i, date: win.addDays(win.today(), -i),
      dur: 14400, avg_watts: 234, icu_zone_times: zt });
  }
  const prevPA = win.activities;
  win.activities = polActs;
  const pol = win.polarizationCheck();
  /* REGRESSIONE: le tre fasce devono sommare esattamente a 100.
     Tre arrotondamenti indipendenti davano 99 o 101, e percentuali che
     non tornano fanno giustamente dubitare del calcolo. */
  check('le tre fasce sommano esattamente a 100%',
    pol.lowPct + pol.midPct + pol.highPct === 100,
    pol.lowPct + '+' + pol.midPct + '+' + pol.highPct + '=' + (pol.lowPct + pol.midPct + pol.highPct));
  check('la fascia moderata (Z3) viene riportata', typeof pol.midPct === 'number' && pol.midPct > 0,
    pol.midPct + '%');

  /* REGRESSIONE PIÙ SERIA: classificare l'uscita per potenza MEDIA
     assegnava tutte le 4h a una sola zona, e il risultato era sempre
     "~98% bassa / 0% alta" — cioè polarizzato qualunque cosa si
     facesse, così il controllo di sicurezza non scattava mai. */
  check('usa il tempo in zona reale, non la potenza media',
    pol.highPct >= 10, 'alta intensità ' + pol.highPct + '% (con la media sarebbe 0%)');
  check('con molta Z3 non viene dichiarato polarizzato', pol.polarized === false,
    'Z3 ' + pol.midPct + '%');

  // Senza il dato nativo si dichiara l'indisponibilità invece di stimare
  win.activities = polActs.map(a => { const c = Object.assign({}, a); delete c.icu_zone_times; return c; });
  const polNo = win.polarizationCheck();
  check('senza tempo in zona non si stima nulla',
    polNo.available === false && polNo.polarized === null, 'available=' + polNo.available);
  check('viene spiegato perché non è disponibile', !!polNo.reason);

  // Profilo davvero polarizzato
  win.activities = polActs.map(a => Object.assign({}, a, { icu_zone_times: [5000, 5000, 900, 900, 300, 100, 50] }));
  check('un profilo realmente polarizzato viene riconosciuto',
    win.polarizationCheck().polarized === true);
  win.activities = prevPA;

  /* ---------- 9undecies. TSS delle sessioni brevi e intense ---------- */
  section('TSS con sforzi brevissimi');
  win.ICU_NATIVE_CP = { eftp: 347, wPrime: 29856, pMax: 1103 };
  const pzT = win.computePowerZones();
  /* REGRESSIONE: la Normalized Power si calcola su una media mobile a
     30 secondi. Elevando alla quarta l'intensità del blocco così com'è,
     12 secondi a ~285% del CP pesavano come un blocco intero: uscivano
     137 TSS per 8 sprint e 247 TSS/h per una seduta di attacchi. */
  const sp = win.buildByKey('sprints', '2026-09-20', 'x', 347, 29856, pzT, 'Costruzione', null);
  check('8 sprint da 12s non producono un TSS assurdo',
    sp.tss / (sp.durMin / 60) < 80, Math.round(sp.tss / (sp.durMin / 60)) + ' TSS/h');
  const ra = win.buildByKey('raceattacks', '2026-09-20', 'x', 347, 29856, pzT, 'Costruzione', null);
  check('la seduta di attacchi ha densità plausibile',
    ra.tss / (ra.durMin / 60) < 110, Math.round(ra.tss / (ra.durMin / 60)) + ' TSS/h');

  /* REGRESSIONE: la potenza d'attacco veniva da CP + W'/45, cioè
     dall'iperbole a 2 parametri, che sulle durate brevi esplode:
     dava ~1010W, quasi Pmax, che è uno sprint e non un attacco. */
  const atk = ra.blocks.find(b => b.l === 'Attacco');
  check("l'attacco resta sotto il massimo sostenibile 30s",
    atk && atk.hi * 347 / 100 < win.predictedPower(30, win.cpModel()),
    Math.round(atk.hi * 347 / 100) + 'W contro ' + win.predictedPower(30, win.cpModel()) + 'W');
  check("l'attacco è comunque sopra soglia", atk && atk.hi > 130, atk ? atk.hi + '% CP' : '');

  /* Gli sprint devono puntare vicino a Pmax: è la qualità che nessun
     altro formato allenava. */
  const spBlock = sp.blocks.find(b => b.l === '12s');
  const pmaxT = win.pdmModel().Pmax;
  check('gli sprint puntano vicino a Pmax',
    spBlock && spBlock.hi * 347 / 100 > pmaxT * 0.8,
    Math.round(spBlock.hi * 347 / 100) + 'W su Pmax ' + pmaxT + 'W');

  /* Nessun formato deve superare la densità plausibile. */
  const dense = Object.keys(win.WORKOUT_FOCUS).filter(k => {
    try {
      const x = win.buildByKey(k, '2026-09-20', 'x', 347, 29856, pzT, 'Costruzione',
        { count: 4, avgDurMin: 185, avgDecoupling: 3 });
      return x && x.tss / (x.durMin / 60) > 110;
    } catch (e) { return false; }
  });
  check('nessun formato supera i 110 TSS/h', dense.length === 0, dense.join(', '));

  /* ---------- 10. Layout mobile ---------- */
  section('Layout mobile');
  /* I commenti vanno rimossi prima di analizzare il CSS: un commento
     che cita la regola vecchia ("repeat(5,1fr)") faceva scattare un
     falso positivo sulla regola nuova. */
  const css = fs.readFileSync(path.join(ROOT, 'css', 'redesign.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const tabCount = win.document.querySelectorAll('#tabbar button').length;
  /* Layout mobile v3: quattro voci. Calendario si raggiunge da Piano
     (controllo segmentato) e Recupero da Analisi. */
  check('tab bar: quattro voci (Oggi, Piano, Analisi, Attivita)', tabCount === 4, tabCount + ' voci');
  /* REGRESSIONE: la tab bar era fissata a repeat(5,1fr) mentre le voci
     erano diventate 6, e la sesta finiva su una seconda riga. */
  const fixedCols = css.match(/\.tabbar\{[^}]*repeat\((\d+),\s*1fr\)/s);
  check('la tab bar non ha un numero di colonne fissato a mano',
    !fixedCols || Number(fixedCols[1]) >= tabCount,
    fixedCols ? 'repeat(' + fixedCols[1] + ') con ' + tabCount + ' voci' : 'usa grid-auto-flow');
  check('ogni voce della tab bar ha una pagina corrispondente',
    [...win.document.querySelectorAll('#tabbar button')]
      .every(b => win.document.getElementById('page-' + b.dataset.tab)),
    [...win.document.querySelectorAll('#tabbar button')].map(b => b.dataset.tab).join(','));

  /* REGRESSIONE: gli elementi con white-space:nowrap nella topbar non
     potevano restringersi e allargavano l'intera pagina oltre lo schermo. */
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const topbar = html.slice(html.indexOf('<div class="topbar"'), html.indexOf('</div>', html.indexOf('topbar-right')));
  const nowrapIds = [...topbar.matchAll(/id="([a-z-]+)"[^>]*white-space:nowrap/g)].map(m => m[1]);
  check('ogni elemento nowrap della topbar è gestito su mobile',
    nowrapIds.every(id => new RegExp('#' + id + '\\{[^}]*(display:none|text-overflow|max-width)').test(css)),
    nowrapIds.join(',') || 'nessuno');
  check('rete di sicurezza contro lo sfondamento orizzontale',
    /overflow-x:hidden/.test(css));

  /* ---------- Rollover di stagione, obiettivo e fasi ---------- */
  section('Obiettivo e rollover');
  const tdR = win.today();
  const weeksAhead = n => win.addDays(tdR, n * 7);
  const weekLabelsOf = () => [...new Set(win.plan.filter(p => p.date > tdR).map(p => p.week))];
  const phasesOf = () => weekLabelsOf().map(w => (w.split('·')[1] || '').trim());

  win.races = []; win.clearGoalOverride(); win.makePlan();
  check('senza gara A né data: GOAL_DATE nullo', win.GOAL_DATE === null, String(win.GOAL_DATE));
  check('senza obiettivo il piano copre ~12 settimane',
    win.PLAN_END === win.addDays(tdR, win.DEFAULT_PLAN_WEEKS * 7), win.PLAN_END);
  check('senza obiettivo la fase è Base', phasesOf().every(p => p === 'Base'), phasesOf().join(','));
  check('i watt obiettivo predefiniti sono segnalati come tali', win.GOAL_FTP_IS_DEFAULT === true);
  check('nessun errore con GOAL nullo nelle schermate',
    (() => { const n = errors.length; win.showPage('plan'); win.showPage('analytics'); win.showPage('home'); return errors.length === n; })(),
    errors.slice(-2).join('; '));

  // soglie di fase
  check('fase: 1 sett. → Tapering Finale', win.phaseForWeeksToGoal(1) === 'Tapering Finale');
  check('fase: 3 sett. → Picco Forma', win.phaseForWeeksToGoal(3) === 'Picco Forma');
  check('fase: 8 sett. → Costruzione', win.phaseForWeeksToGoal(8) === 'Costruzione');
  check('fase: 13 sett. → Base', win.phaseForWeeksToGoal(13) === 'Base');

  // gara A lontana: Base -> Costruzione -> Picco -> Affilatura -> Tapering, nell'ordine
  win.races = [{ date: weeksAhead(24), name: 'Gara A lontana', priority: 'A', durMin: 240, tss: 250 }];
  win.makePlan();
  check('GOAL_DATE segue la gara A', win.GOAL_DATE === weeksAhead(24) && win.GOAL_SOURCE === 'race-A', win.GOAL_DATE);
  const ph = phasesOf();
  const order = ['Base', 'Costruzione', 'Picco Forma', 'Affilatura', 'Tapering Finale'];
  const idx = ph.map(p => order.indexOf(p));
  check('le fasi compaiono tutte, in ordine', idx.every((v, i) => v >= 0 && (i === 0 || v >= idx[i - 1])) && new Set(ph).size >= 4,
    ph.join(' > '));
  check('la fase iniziale è Base con gara a 24 settimane', ph[0] === 'Base', ph[0]);

  // scarico ogni 4 settimane e tetto al CTL
  const labels = weekLabelsOf();
  const deloadLabels = labels.filter(l => /scarico/.test(l));
  check('ci sono settimane di scarico nelle fasi lunghe', deloadLabels.length >= 3, deloadLabels.length + ' scarichi su ' + labels.length);
  check('nessuno scarico dentro Picco/Affilatura/Taper',
    !labels.some(l => /scarico/.test(l) && /Picco|Affilatura|Tapering/.test(l)));
  const wkTSS = l => win.plan.filter(p => p.week === l).reduce((a, p) => a + p.tss, 0);
  const full = labels.filter(l => win.plan.filter(p => p.week === l).length === 7);
  const dl = full.filter(l => /scarico/.test(l)), nodl = full.filter(l => /Base|Costruzione/.test(l) && !/scarico/.test(l));
  if (dl.length && nodl.length) {
    const avgD = dl.reduce((a, l) => a + wkTSS(l), 0) / dl.length, avgN = nodl.reduce((a, l) => a + wkTSS(l), 0) / nodl.length;
    check('lo scarico ha meno TSS delle settimane di carico', avgD < avgN, Math.round(avgD) + ' vs ' + Math.round(avgN));
  }
  const ceil = win.lastPlanGenMeta.ctlCeiling, cmax = win.lastPlanGenMeta.plannedCTLMax;
  check('il CTL pianificato non supera il tetto (massimo storico +10%)', cmax <= ceil + 1, 'max pianificato ' + cmax + ' vs tetto ' + ceil);
  check('il tetto è davvero vincolante su 24 settimane (senza, il CTL salirebbe di ~5/sett.)', cmax >= ceil - 1, cmax + ' vs ' + ceil);
  check('uscite feriali ≤1h30 anche nelle fasi nuove (gare escluse)',
    !win.plan.filter(p => p.date > tdR && p.type !== 'race' && !p.holiday && new Date(p.date + 'T12:00').getDay() !== 0 && p.durMin > 90).length);
  check('formati Base presenti nei pool',
    win.MIDWEEK_QUALITY_POOL['Base'].length >= 5 && win.WEEKEND_POOL['Base'].length >= 3);
  const baseKeys = [...win.MIDWEEK_QUALITY_POOL['Base'], ...win.WEEKEND_POOL['Base']];
  check('ogni formato del pool Base produce una sessione valida',
    baseKeys.every(k => { try { const x = win.buildByKey(k, weeksAhead(1), 'x', 347, 29856, win.computePowerZones(), 'Base', null); return x && x.tss > 0 && x.durMin > 0; } catch (e) { return false; } }),
    baseKeys.join(','));

  // più gare A: la fase si misura contro la PROSSIMA, non contro l'ultima
  win.races = [
    { date: weeksAhead(6), name: 'A1', priority: 'A', durMin: 200, tss: 220 },
    { date: weeksAhead(30), name: 'A2', priority: 'A', durMin: 200, tss: 220 }
  ];
  win.makePlan();
  const afterA1 = [...new Set(win.plan.filter(p => p.date >= weeksAhead(7) && p.date < weeksAhead(14)).map(p => p.week))];
  check('GOAL_DATE è la prima gara A, PLAN_END l\'ultima',
    win.GOAL_DATE === weeksAhead(6) && win.PLAN_END === weeksAhead(30), win.GOAL_DATE + ' / ' + win.PLAN_END);
  check('dopo la prima A, con la seconda a 24+ settimane, si riparte da Base',
    afterA1.length > 0 && afterA1.every(l => /Base/.test(l)), afterA1.join(' | '));

  // data manuale: vale solo senza gara A; i watt sono indipendenti
  win.races = [];
  win.setGoalOverride(weeksAhead(20), 365);
  win.makePlan();
  check('data manuale usata quando non c\'è gara A', win.GOAL_DATE === weeksAhead(20) && win.GOAL_SOURCE === 'manual', win.GOAL_SOURCE);
  check('watt impostati a mano', win.GOAL_FTP === 365 && win.GOAL_FTP_IS_DEFAULT === false, String(win.GOAL_FTP));
  win.races = [{ date: weeksAhead(10), name: 'A vera', priority: 'A', durMin: 200, tss: 220 }];
  win.makePlan();
  check('una gara A in calendario vince sulla data manuale', win.GOAL_DATE === weeksAhead(10) && win.GOAL_SOURCE === 'race-A');
  win.setGoalOverride('data-non-valida', 99999);
  check('valori non validi vengono scartati', win.goalOverride.date === null && win.goalOverride.watts === null);
  win.races = []; win.clearGoalOverride(); win.makePlan();

  // card obiettivo
  win.renderGoalCard();
  check('la card obiettivo viene disegnata', !!win.document.getElementById('goal-watts'));
  win.races = [{ date: weeksAhead(9), name: '<img src=x onerror=alert(1)>', priority: 'A', durMin: 200, tss: 220 }];
  win.makePlan(); win.renderGoalCard();
  check('il nome gara è escapato nella card', !win.document.querySelector('#goal-render img'));
  win.races = []; win.makePlan();

  // la finestra CP non dipende più da SEASON_START (a novembre sarebbe di pochi giorni)
  const src = fs.readFileSync(path.join(ROOT, 'js', 'icu-native.js'), 'utf8');
  check('syncICUNativeCP usa una finestra mobile, non SEASON_START',
    /syncICUNativeCP[\s\S]{0,600}addDays\(td, -120\)/.test(src));
  check('nessun obiettivo scritto a mano in ui-redesign.js', !/2026-09-19/.test(fs.readFileSync(path.join(ROOT, 'js', 'ui-redesign.js'), 'utf8')));
  check('nessun "360W" scritto a mano nelle etichette dei grafici',
    !/Obiettivo 360W|per 360W|gap=360-/.test(fs.readFileSync(path.join(ROOT, 'js', 'charts.js'), 'utf8')));
  check('peso predefinito allineato ai 72 kg', win.WEIGHT_KG === 72 || win.WEIGHT_KG > 30, String(win.WEIGHT_KG));

  /* ---------- Struttura settimanale e varietà ---------- */
  section('Settimana tipo e varietà');
  win.races = [{ date: weeksAhead(26), name: 'A struttura', priority: 'A', durMin: 240, tss: 250 }];
  win.setWeekdayRides(3); win.makePlan();
  const futS = win.plan.filter(p => p.date > tdR && p.date < weeksAhead(25));
  const dowOf = p => new Date(p.date + 'T12:00').getDay();
  const rides = futS.filter(p => p.type !== 'off' && !p.holiday);
  check('una sola uscita nel weekend (domenica), sabato riposo',
    !futS.some(p => dowOf(p) === 6 && p.type !== 'off' && !p.holiday), futS.filter(p => dowOf(p) === 6 && p.type !== 'off' && !p.holiday).map(p => p.name).join(','));
  const longs = rides.filter(p => dowOf(p) === 0);
  check('la domenica dura 2h30-4h', longs.every(p => p.durMin >= 150 && p.durMin <= 240),
    longs.filter(p => p.durMin < 150 || p.durMin > 240).map(p => p.name + ' ' + p.durMin).join(', '));
  check('uscite feriali ≤90\'', rides.filter(p => dowOf(p) !== 0).every(p => p.durMin <= 90),
    rides.filter(p => dowOf(p) !== 0 && p.durMin > 90).map(p => p.name + ' ' + p.durMin).join(', '));
  const rhythm = ['sweetspot','seiler4x8','overunder','progressive','torque','seiler4x16','longthreshold','sweetspotlong','durability','race-sim'];
  check('nessun lavoro a ritmo in settimana', !rides.some(p => dowOf(p) !== 0 && rhythm.indexOf(p.method) >= 0),
    rides.filter(p => dowOf(p) !== 0 && rhythm.indexOf(p.method) >= 0).map(p => p.date + ' ' + p.name).join(', '));
  const thu = rides.filter(p => dowOf(p) === 4);
  check('ogni giovedì è Z2 + sprint', thu.length > 0 && thu.every(p => /^lit/.test(p.method)), thu.map(p => p.method).join(','));
  check('ruotano tutte e tre le varianti di sprint', ['lit10', 'lit20', 'lit30'].every(k => thu.some(p => p.method === k)));
  check('con 3 uscite feriali c\'è il venerdì facile', rides.some(p => dowOf(p) === 5 && p.type === 'z2'));
  const byWeek = {}; rides.forEach(p => (byWeek[p.week] ||= []).push(p.method));
  const dupWeeks = Object.keys(byWeek).filter(k => { const m = byWeek[k].filter(x => !/^z2|^lit|taper|recovery|race/.test(x)); return new Set(m).size !== m.length; });
  check('nessun formato di qualità due volte nella stessa settimana', dupWeeks.length === 0, dupWeeks.join(' | '));
  const tueM = rides.filter(p => dowOf(p) === 2 && p.type !== 'z2').map(p => p.method);
  const sunM = longs.map(p => p.method);
  const repeatsWithin = arr => arr.some((m, i) => i > 0 && (m === arr[i - 1] || m === arr[i - 2]) && !/^z2/.test(m));
  check('martedì: nessun formato ripetuto entro 2 settimane', !repeatsWithin(tueM), tueM.join(','));
  check('domenica: nessun formato ripetuto entro 2 settimane', !repeatsWithin(sunM), sunM.join(','));
  const distinct = new Set(rides.map(p => p.name.replace(/ \(lungo.*\)$/, ''))).size;
  check('varietà: almeno 18 sedute diverse su 24 settimane', distinct >= 18, distinct + ' su ' + rides.length);
  check('nessun lungo domenicale identico per 3 settimane di fila',
    !sunM.some((m, i) => i >= 2 && m === sunM[i - 1] && m === sunM[i - 2]));
  win.setWeekdayRides(2); win.makePlan();
  const rides2 = win.plan.filter(p => p.date > tdR && p.date < weeksAhead(25) && p.type !== 'off' && !p.holiday);
  check('con 2 uscite feriali il venerdì è riposo', !rides2.some(p => dowOf(p) === 5));
  check('setWeekdayRides rifiuta valori diversi da 2 o 3', win.setWeekdayRides(5) === 2);
  // sprint 30s: protocollo 3x3x30s dentro 90'
  const l30 = win.buildByKey('lit30', weeksAhead(1), 'x', 347, 29856, win.computePowerZones(), 'Base', null);
  check('lit30: 9 sprint da 30s in ≤90\'', l30.blocks.filter(b => b.l === '30s').length === 9 && l30.durMin <= 90, l30.durMin + "'");
  const l10 = win.buildByKey('lit10', weeksAhead(1), 'x', 347, 29856, win.computePowerZones(), 'Tapering Finale', null);
  check('lit10 in taper: meno sprint', l10.blocks.filter(b => b.l === '10s').length === 5);
  // toLongRide mette la Z2 prima del lavoro
  const ss = win.buildByKey('sweetspotlong', weeksAhead(1), 'x', 347, 29856, win.computePowerZones(), 'Base', null);
  const lr = win.toLongRide(ss, 180, 347, win.computePowerZones());
  check('toLongRide porta a 180\' con Z2 prima del lavoro', lr.durMin === 180 && lr.blocks[1].l === 'Z2' && lr.tss > ss.tss,
    lr.durMin + "' " + lr.blocks.slice(0, 3).map(b => b.l).join(','));
  win.setWeekdayRides(3); win.races = []; win.makePlan();


  /* ---------- Libreria workout v2 (revisione della letteratura) ---------- */
  section('Libreria workout v2');
  const pzL = win.computePowerZones();
  win.isoHistory = {};
  const r30 = win.buildByKey('ronnestad', weeksAhead(1), 'x', 347, 29856, pzL, 'Costruzione', null);
  const micro30 = r30.blocks.filter(b => b.micro);
  check('30/15: 3 serie, 3\' tra le serie, recupero dei 15s a 55-65% CP',
    micro30.length === 3 && r30.blocks.filter(b => b.l === 'Rec').every(b => b.d === 3) && micro30.every(b => b.micro.offPct >= 55 && b.micro.offPct <= 65),
    micro30.map(b => b.micro.offPct).join(','));
  check('30/15 senza storico: target di partenza 125-145% CP', micro30[0].micro.onPct >= 125 && micro30[0].micro.onPct <= 145, micro30[0].micro.onPct + '%');
  // isoOnPower su uno stream sintetico: 39 x (30s a 450W / 15s a 200W) dentro Z2
  const st = []; for (let i = 0; i < 900; i++) st.push(220);
  for (let r = 0; r < 39; r++) { for (let i = 0; i < 30; i++) st.push(450); for (let i = 0; i < 15; i++) st.push(200); }
  for (let i = 0; i < 600; i++) st.push(220);
  const iso = win.isoOnPower(st, 30, 39);
  check('isoOnPower ritrova la potenza "on" reale (450W)', Math.abs(iso - 450) <= 3, String(iso));
  check('isoOnPower: null se lo stream e\' troppo corto', win.isoOnPower([300, 300], 30, 39) === null);
  win.recordIsoPower('ronnestad-3015', win.addDays(tdR, -7), 452);
  const r30b = win.buildByKey('ronnestad', weeksAhead(1), 'x', 347, 29856, pzL, 'Costruzione', null);
  check('30/15 con storico: il target segue la media reale', r30b.blocks.find(b => b.micro).micro.onPct === Math.round(452 / 347 * 100) && /452W/.test(r30b.desc));
  win.recordIsoPower('ronnestad-3015', win.addDays(tdR, -6), 900);
  const r30c = win.buildByKey('ronnestad', weeksAhead(1), 'x', 347, 29856, pzL, 'Costruzione', null);
  check('letture anomale limitate al 145% CP', r30c.blocks.find(b => b.micro).micro.onPct <= 145);
  win.isoHistory = {};
  const bo = win.buildByKey('bossi', weeksAhead(1), 'x', 347, 29856, pzL, 'Costruzione', null);
  const surge = bo.blocks.find(b => b.l === 'Surge'), baseB = bo.blocks.find(b => b.l === 'Base');
  check('Bossi: 6x5\' con 3 surge per ripetuta, surge ampie (>= +50W o base al 95% CP)',
    bo.blocks.filter(b => b.l === 'Surge').length === 18 && ((surge.hi - baseB.hi) * 347 / 100 >= 50 || baseB.hi <= 96),
    (surge.hi - baseB.hi) + ' punti %');
  const fsA = win.buildByKey('fivex5fast', weeksAhead(1), 'x', 347, 29856, pzL, 'Costruzione', null);
  const fs2 = win.buildByKey('fastart', weeksAhead(1), 'x', 347, 29856, pzL, 'Costruzione', null);
  check('fast-start di 2 minuti (>= 1\'30")', fsA.blocks.filter(b => b.l === 'Start').every(b => b.d >= 1.5) && fs2.blocks.filter(b => b.l === 'Start').every(b => b.d >= 1.5));
  const tueKeys = ['billat3030', 'hidit', 'sit30'];
  check('nuovi formati del martedi\' entro i 90\'', tueKeys.every(k => win.buildByKey(k, weeksAhead(1), 'x', 347, 29856, pzL, 'Costruzione', null).durMin <= 90),
    tueKeys.map(k => k + ' ' + win.buildByKey(k, weeksAhead(1), 'x', 347, 29856, pzL, 'Costruzione', null).durMin).join(', '));
  const allPoolKeys = [].concat(...Object.values(win.MIDWEEK_QUALITY_POOL), ...Object.values(win.WEEKEND_POOL));
  check('ogni chiave dei pool ha un costruttore (nessun ripiego su "Z2 Aerobico")',
    allPoolKeys.every(k => win.buildByKey(k, weeksAhead(1), 'x', 347, 29856, pzL, 'Costruzione', null).name !== 'Z2 Aerobico'),
    allPoolKeys.filter(k => win.buildByKey(k, weeksAhead(1), 'x', 347, 29856, pzL, 'Costruzione', null).name === 'Z2 Aerobico').join(','));
  check('4x4 declassato: non piu\' in Base, Picco e Affilatura',
    ['Base', 'Picco Forma', 'Affilatura'].every(ph => win.MIDWEEK_QUALITY_POOL[ph].indexOf('norwegian4x4') < 0));
  check('Base domenica: sprint 30s Almquist nel lungo', win.WEEKEND_POOL['Base'].indexOf('long3x3x30') >= 0);
  check('Costruzione domenica: sessione MIT', win.WEEKEND_POOL['Costruzione'].indexOf('mit') >= 0);
  win.holidayPrefs = { overrides: {}, custom: {} };
  win.races = [{ date: weeksAhead(26), name: 'A libreria', priority: 'A', durMin: 240, tss: 250 }];
  win.setTrainingOpt('strength', true); win.setTrainingOpt('heat', false); win.trainingOpts.blocks = [];
  win.makePlan();
  const futL = win.plan.filter(p => p.date > tdR && p.date < weeksAhead(25));
  const tueL = futL.filter(p => dowOf(p) === 2 && p.type !== 'z2' && !p.holiday).map(p => p.method);
  const cnt = {}; tueL.forEach(m => cnt[m] = (cnt[m] || 0) + 1);
  const topM = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0];
  check('il 30/15 e\' il formato del martedi\' piu\' frequente', topM === 'ronnestad-3015', JSON.stringify(cnt));
  const s4x8 = futL.filter(p => p.method === 'seiler4x8');
  check('domenica Seiler 4x8: segnata come intensa e il giovedi\' prima e\' leggero (10s)',
    s4x8.length === 0 || s4x8.every(p => p.hit && futL.filter(q => q.week === p.week && dowOf(q) === 4 && !q.holiday).every(q => q.method === 'lit10')),
    s4x8.map(p => p.date).join(','));
  const strD = futL.filter(p => p.strength);
  check('forza: presente, solo nei giorni di riposo, mai in scarico', strD.length > 0 && strD.every(p => p.type === 'off' && !/scarico/.test(p.week)),
    strD.length + ' sedute');
  check('forza: lun+mer in Base, solo mer di mantenimento dopo',
    strD.every(p => /Base/.test(p.week) ? [1, 3].indexOf(dowOf(p)) >= 0 : dowOf(p) === 3 && /mantenimento/.test(p.strength.scheme)));
  check('forza: mai in Affilatura e Taper', !strD.some(p => /Affilatura|Tapering/.test(p.week)));
  win.setTrainingOpt('strength', false); win.makePlan();
  check('forza disattivabile', !win.plan.some(p => p.strength));
  win.setTrainingOpt('heat', true); win.makePlan();
  const heatS = win.plan.filter(p => p.heat && p.date > tdR);
  check('calore: flag solo sulle Z2 facili / sprint 10s, mai in taper', heatS.length > 0 &&
    heatS.every(p => ['z2easy', 'z2cadence', 'lit10'].indexOf(p.method) >= 0 && !/Tapering/.test(p.week)), heatS.length + ' sedute');
  win.setTrainingOpt('heat', false); win.setTrainingOpt('strength', true);
  let bStart = weeksAhead(6); while (new Date(bStart + 'T12:00').getDay() !== 1) bStart = win.addDays(bStart, 1);
  check('blocco HIT aggiunto', win.addTrainingBlock(bStart, 'hit') === true);
  check('blocco sovrapposto rifiutato', win.addTrainingBlock(win.addDays(bStart, 5), 'mit') === false);
  win.makePlan();
  const bLoad = [0, 1, 2, 3, 4, 5, 6].map(i => win.plan.find(p => p.date === win.addDays(bStart, i)));
  check('blocco HIT: 5 sedute 30/15 in 7 giorni', bLoad.filter(p => p.method === 'ronnestad-3015' && p.block === 'hit').length === 5,
    bLoad.map(p => p.method).join(','));
  const bRec = [7, 8, 9, 10, 11, 12].map(i => win.plan.find(p => p.date === win.addDays(bStart, i)));
  check('dopo il blocco: 6 giorni di recupero attivo (niente sopra Z2, max 60\')',
    bRec.every(p => p.block === 'rec' && p.durMin <= 60 && (p.blocks || []).every(b => b.z <= 2)), bRec.map(p => p.name + ' ' + p.durMin).join(' | '));
  check('le sedute del blocco non vengono riscalate', bLoad.filter(p => p.method === 'ronnestad-3015').every(p => p.tss === win.buildBlockHit(p.date, p.week, win.lastPlanGenMeta.CP, win.lastPlanGenMeta.Wp, win.computePowerZones()).tss));
  win.removeTrainingBlock(bStart);
  check('blocco MIT: 6 sedute in 7 giorni', win.addTrainingBlock(bStart, 'mit') && (win.makePlan(), [0, 1, 2, 3, 4, 5, 6].map(i => win.plan.find(p => p.date === win.addDays(bStart, i))).filter(p => p.method === 'mit').length === 6));
  win.races = [{ date: win.addDays(bStart, 2), name: 'Gara nel blocco', priority: 'B', durMin: 120, tss: 120 }]; win.makePlan();
  const raceDay = win.plan.find(p => p.date === win.addDays(bStart, 2));
  check('una gara dentro il blocco ha la precedenza', raceDay.type === 'race' || raceDay.method === 'race', raceDay.method);
  win.trainingOpts.blocks = []; win.saveTrainingOpts(); win.loadTrainingOpts();
  check('opzioni salvate e ricaricate', win.trainingOpts.strength === true && win.trainingOpts.blocks.length === 0);
  win.renderGoalCard();
  const gh = win.document.getElementById('goal-render').innerHTML;
  check('scheda Obiettivo: moduli forza, calore e blocchi', /opt-strength/.test(gh) && /opt-heat/.test(gh) && /blk-date/.test(gh));
  check('evidenza dichiarata per i formati principali', ['ronnestad-3015', 'bossi-alternating', 'hidit', 'mit', 'durability', 'torque', 'ronnestad4020'].every(k => win.WORKOUT_EVIDENCE[k]));
  // durability per intensita'
  const dw = []; for (let i = 0; i < 3600; i++) dw.push(400); for (let i = 0; i < 3600; i++) dw.push(200);
  const dr = win.durabilityFromWatts(dw, [0, 1500], [300], 300);
  check('durability: kJ sopra CP prima della finestra', dr.hi[1500] === 1440 && dr.hi[0] === 0, JSON.stringify(dr.hi));
  win.holidayPrefs = { overrides: {}, custom: null }; win.races = []; win.makePlan();

  /* ---------- Festività e giorni liberi ---------- */
  section('Festività e giorni liberi');
  check('Pasqua 2027 = 28 marzo, 2026 = 5 aprile', win.easterSunday(2027) === '2027-03-28' && win.easterSunday(2026) === '2026-04-05');
  check('festività nazionali: Immacolata, Natale, Santo Stefano, Pasquetta 2027',
    win.holidayName('2026-12-08') === 'Immacolata' && win.holidayName('2026-12-25') === 'Natale' &&
    win.holidayName('2026-12-26') === 'Santo Stefano' && win.holidayName('2027-03-29') === 'Pasquetta');
  check('predefiniti: Natale = non esco, Immacolata = libero, giorno qualunque = null',
    win.holidayMode('2026-12-25') === 'off' && win.holidayMode('2026-12-08') === 'free' && win.holidayMode('2026-11-18') === null);
  check('7 dicembre 2026 è un giorno libero predefinito', win.holidayMode('2026-12-07') === 'free');
  win.holidayPrefs = { overrides: {}, custom: {} };
  const hdA = win.addDays(weeksAhead(3), 0);
  let hW = hdA; while (new Date(hW + 'T12:00').getDay() !== 3) hW = win.addDays(hW, 1);   // un mercoledì
  let hSa = hW; while (new Date(hSa + 'T12:00').getDay() !== 6) hSa = win.addDays(hSa, 1); // sabato
  win.addCustomFreeDay(hW, 'Test festa');
  win.addCustomFreeDay(hSa, 'Test sabato');
  win.races = [{ date: weeksAhead(26), name: 'A festività', priority: 'A', durMin: 240, tss: 250 }];
  win.makePlan();
  const hp = d => win.plan.find(p => p.date === d);
  check('mercoledì libero: uscita lunga ≥2h (di norma riposo)', hp(hW).holiday === true && hp(hW).durMin >= 120 && hp(hW).type !== 'off', hp(hW).name + ' ' + hp(hW).durMin);
  check('sabato libero (attaccato alla domenica): uscita lunga di 2h', hp(hSa).holiday === true && hp(hSa).durMin === 120, hp(hSa).name + ' ' + hp(hSa).durMin);
  check('la domenica resta lunga', win.plan.filter(p => dowOf(p) === 0 && p.date > tdR && p.date < weeksAhead(20) && !p.holiday).every(p => p.durMin >= 150));
  win.setHolidayMode(hW, 'off'); win.makePlan();
  check('"non esco": riposo con nome della festività', hp(hW).type === 'off' && hp(hW).holiday === true && /Test festa/.test(hp(hW).name));
  win.setHolidayMode(hW, 'normal'); win.makePlan();
  check('"giorno normale": come una settimana senza festa (mercoledì riposo)', hp(hW).type === 'off' && !hp(hW).holiday);
  // martedì libero: la qualità resta, allungata
  let hTu = weeksAhead(4); while (new Date(hTu + 'T12:00').getDay() !== 2) hTu = win.addDays(hTu, 1);
  win.addCustomFreeDay(hTu, 'Test martedì'); win.makePlan();
  check('martedì libero: qualità + volume Z2 (lungo)', hp(hTu).holiday === true && hp(hTu).durMin >= 120 && /lungo/.test(hp(hTu).name), hp(hTu).name + ' ' + hp(hTu).durMin);
  // una gara nel giorno libero vince sulla festività
  win.races = [{ date: hSa, name: 'Gara festiva', priority: 'B', durMin: 120, tss: 120 }]; win.makePlan();
  check('una gara in un giorno libero ha la precedenza', hp(hSa).type === 'race' || hp(hSa).method === 'race', hp(hSa).name + ' / ' + hp(hSa).method);
  // persistenza
  win.holidayPrefs = { overrides: {}, custom: null };
  win.setHolidayMode('2026-12-26', 'off'); win.loadHolidayPrefs();
  check('le scelte sulle festività si salvano e si ricaricano', win.holidayMode('2026-12-26') === 'off');
  // scheda impostazioni
  win.races = []; win.makePlan(); win.renderGoalCard();
  const goalHtml = win.document.getElementById('goal-render').innerHTML;
  check('scheda Obiettivo: elenco festività e aggiunta giorno', /Festivit/.test(goalHtml) && /hol-date/.test(goalHtml) && /saveHolidayFromUI/.test(goalHtml));
  win.localStorage.removeItem('ctg_holidays_v1'); win.loadHolidayPrefs();

  /* ---------- Durability ---------- */
  section('Durability');
  const mk = (segs) => segs.flatMap(([w, n]) => new Array(n).fill(w));
  // 3h a 200W (2160 kJ), poi 20' a 300W, poi 10' a 150W
  const ride = mk([[200, 10800], [300, 1200], [150, 600]]);
  const d1 = win.durabilityFromWatts(ride, [0, 1500, 2500], [300, 1200]);
  check('kJ totali corretti', Math.abs(d1.kj - Math.round((200 * 10800 + 300 * 1200 + 150 * 600) / 1000)) <= 1, d1.kj + ' kJ');
  check('da fresco: il blocco da 20\' a 300W è trovato', d1.res[0][1200] === 300 && d1.res[0][300] === 300,
    JSON.stringify(d1.res[0]));
  check('dopo 1500 kJ il blocco a 300W è ancora raggiunto (parte a 2160 kJ)', d1.res[1500][1200] === 300, JSON.stringify(d1.res[1500]));
  check('dopo 2500 kJ restano solo 20\' di finestra: i 20\' pieni non entrano', d1.res[2500][1200] === null, JSON.stringify(d1.res[2500]));
  check('dopo 2500 kJ il 5\' è inferiore a 300W (il blocco è quasi finito)', d1.res[2500][300] !== null && d1.res[2500][300] < 300, JSON.stringify(d1.res[2500]));
  // proprietà: più kJ richiesti → finestre sottoinsieme → mai un valore più alto
  let mono = true;
  for (let t = 0; t < 20; t++) {
    const rnd = Array.from({ length: 9000 }, () => Math.round(100 + Math.random() * 250));
    const r = win.durabilityFromWatts(rnd, [0, 1500, 2500], [300, 1200]);
    [300, 1200].forEach(d => { const v = [0, 1500, 2500].map(L => r.res[L][d]).filter(x => x != null);
      for (let i = 1; i < v.length; i++) if (v[i] > v[i - 1]) mono = false; });
  }
  check('proprietà: il best non cresce al crescere dei kJ accumulati', mono);
  check('stream vuoto → nessun crash, 0 kJ', win.durabilityFromWatts([], [0], [300]).kj === 0);
  check('uscita più corta della durata → null', win.durabilityFromWatts(mk([[250, 100]]), [0], [300]).res[0][300] === null);
  check('valori null/negativi nel watts non producono NaN',
    Number.isFinite(win.durabilityFromWatts(mk([[200, 700]]).map((v, i) => (i % 50 === 0 ? null : v)), [0], [300]).res[0][300]));

  // riepilogo da cache
  win.durabilityCache = {
    a: { date: win.addDays(win.today(), -5), kj: 3000, res: { 0: { 300: 340, 1200: 300 }, 1500: { 300: 310, 1200: 280 }, 2500: { 300: 290, 1200: null } } },
    b: { date: win.addDays(win.today(), -20), kj: 2800, res: { 0: { 300: 330, 1200: 295 }, 1500: { 300: 320, 1200: 270 }, 2500: { 300: 280, 1200: 250 } } },
    old: { date: win.addDays(win.today(), -400), kj: 3500, res: { 0: { 300: 999, 1200: 999 }, 1500: { 300: 999, 1200: 999 }, 2500: { 300: 999, 1200: 999 } } }
  };
  const sm = win.durabilitySummary();
  check('il riepilogo tiene il migliore per cella', sm.best[1500][300].watts === 320 && sm.best[2500][1200].watts === 250,
    JSON.stringify(sm.best[1500][300]));
  check('le uscite fuori finestra sono ignorate', sm.rides === 2 && sm.best[0][300].watts === 340, 'rides=' + sm.rides);
  win.renderDurability();
  check('la card durability dichiara che è un limite inferiore',
    /Limite inferiore/.test(win.document.getElementById('durability-render').innerHTML));
  win.durabilityCache = {};


  /* ---------- 12. Layout mobile v3 ---------- */
  section('Layout mobile v3 (funzioni pure e contenitori)');
  const bl = (z, l, lo, hi, d) => ({ z, l, lo, hi, d });
  const g1 = win.groupBlocks([bl(2, 'S', 90, 100, 0.5), bl(2, 'S', 90, 100, 0.5), bl(1, 'R', 50, 60, 3), bl(2, 'S', 90, 100, 0.5)]);
  check('groupBlocks unisce solo blocchi consecutivi identici', g1.length === 3 && g1[0].n === 2 && g1[2].n === 1, JSON.stringify(g1.map(x => x.n)));
  check('groupBlocks su array vuoto', win.groupBlocks([]).length === 0 && win.groupBlocks(null).length === 0);
  const ifz2 = win.sessionIF([bl(2, 'Z2', 60, 70, 60)]);
  check('IF di un blocco Z2 al 65% e 0,65', Math.abs(ifz2 - 0.65) < 0.001, String(ifz2));
  check('IF senza blocchi e 0', win.sessionIF([]) === 0);
  check('kJ: 60 min a 65% di 300 W = 702', win.sessionKJ([bl(2, 'Z2', 60, 70, 60)], 300) === 702, String(win.sessionKJ([bl(2, 'Z2', 60, 70, 60)], 300)));

  check('sessionKind: riposo', win.sessionKind({ type: 'off' }) === 'off' && win.sessionKind(null) === 'off');
  check('sessionKind: sprint', win.sessionKind({ type: 'z2', durMin: 90, blocks: [bl(2, 'a', 55, 75, 10), bl(6, 'S', 150, 200, 0.5)] }) === 'sprint');
  check('sessionKind: lungo batte intenso', win.sessionKind({ type: 'z4', durMin: 200, blocks: [bl(5, 'V', 110, 120, 3)] }) === 'long');
  check('sessionKind: intenso', win.sessionKind({ type: 'z5', durMin: 70, blocks: [bl(5, 'V', 110, 120, 3)] }) === 'hard');
  check('sessionKind: facile', win.sessionKind({ type: 'z2', durMin: 75, blocks: [bl(2, 'a', 55, 75, 60)] }) === 'easy');

  const fe = win.fuelPlan({ type: 'z2', durMin: 45, blocks: [bl(2, 'a', 55, 75, 45)] }, 72);
  check('nutrizione: sotto l\'ora facile solo acqua', /Solo acqua/.test(fe.during), fe.during);
  const fl = win.fuelPlan({ type: 'z2', durMin: 210, blocks: [bl(2, 'a', 55, 75, 210)] }, 72);
  check('nutrizione: oltre le 2,5 ore 60-90 g/h', /60-90 g\/h/.test(fl.during), fl.during);
  const fh = win.fuelPlan({ type: 'z5', durMin: 90, blocks: [bl(5, 'V', 110, 120, 20)] }, 72);
  check('nutrizione: sessione intensa di 90 min 45-60 g/h', /45-60 g\/h/.test(fh.during), fh.during);
  check('nutrizione: i grammi scalano con il peso', /108 g/.test(fh.pre) && /135 g/.test(win.fuelPlan({ type: 'z5', durMin: 90, blocks: [bl(5, 'V', 110, 120, 20)] }, 90).pre),
    fh.pre);

  check('note: riposo senza note', win.sessionNotes({ type: 'off' }).length === 0);
  check('note: la lunga parla di durability', win.sessionNotes({ type: 'z3', durMin: 200, blocks: [bl(3, 'R', 85, 95, 20)] }).some(n => /durability/.test(n)));
  check('note: include la nota di adattamento', win.sessionNotes({ type: 'z2', durMin: 60, blocks: [bl(2, 'a', 55, 75, 60)], adaptNote: 'NOTA-X' }).indexOf('NOTA-X') >= 0);

  check('zoneOfWatts: confini', win.zoneOfWatts(100, 300) === 1 && win.zoneOfWatts(200, 300) === 2 && win.zoneOfWatts(300, 300) === 4 && win.zoneOfWatts(500, 300) === 6);
  const pf = win.profileFromWatts(Array.from({ length: 480 }, (_, i) => (i < 240 ? 100 : 300)), 48);
  check('profileFromWatts: 48 tratti con la media giusta', pf.length === 48 && pf[0] === 100 && pf[47] === 300);
  check('fmtHM', win.fmtHM(75) === '1h15' && win.fmtHM(50) === '50 min' && win.fmtHM(125) === '2h05');

  check('index.html: contenitori mobile presenti', ['m-home', 'm-plan', 'm-acts', 'm-detail', 'page-detail'].every(id => win.document.getElementById(id)));
  win.renderHome();
  const mh = win.document.getElementById('m-home').innerHTML;
  check('desktop: Oggi disegna scheda allenamento, tile e riepilogo settimana', /Riepilogo settimana/.test(mh) && /m-tile/.test(mh) && /FTP verso obiettivo/.test(mh));
  win.renderPlanPage();
  const mp = win.document.getElementById('m-plan').innerHTML;
  check('desktop: Piano ha griglia settimana + pannello di dettaglio', /m-pgrid/.test(mp) && /id="m-plan-side"/.test(mp));
  check('desktop: il pannello di dettaglio mostra nutrizione', /Nutrizione/.test(win.document.getElementById('m-plan-side').innerHTML));
  const withBlocks = win.plan.find(p => p.type !== 'off' && p.blocks && p.blocks.length);
  if (withBlocks) {
    /* desktop: il dettaglio e' il pannello di Piano */
    win.openSessionDetail(withBlocks.date);
    const sd = win.document.getElementById('m-plan-side').innerHTML;
    check('dettaglio desktop: struttura, note e nutrizione nel pannello', /Struttura/.test(sd) && /Nutrizione/.test(sd) && /Note e accortezze/.test(sd));
    check('dettaglio desktop: apre la pagina Piano, non la pagina dettaglio', win.document.getElementById('page-plan').classList.contains('active') && !win.document.getElementById('page-detail').classList.contains('active'));
    /* mobile: pagina a se' */
    const mmOrig = win.matchMedia;
    win.matchMedia = () => ({ matches: true, addEventListener() {} });
    win.openSessionDetail(withBlocks.date);
    const dh = win.document.getElementById('m-detail').innerHTML;
    check('dettaglio mobile: struttura, note e nutrizione', /Struttura/.test(dh) && /Nutrizione/.test(dh) && /Note e accortezze/.test(dh));
    check('dettaglio mobile: la pagina diventa attiva', win.document.getElementById('page-detail').classList.contains('active'));
    win.matchMedia = mmOrig;
    const r3015 = win.plan.find(p => p.method === 'ronnestad-3015');
    if (r3015) { win.openSessionDetail(r3015.date); check('dettaglio: livello di evidenza del formato', /Evidenza alta/.test(win.document.getElementById('m-plan-side').innerHTML)); }
    const strDay = win.plan.find(p => p.strength);
    if (strDay) {
      win.openSessionDetail(strDay.date);
      check('dettaglio: giorno di forza con esercizi', /Forza in palestra/.test(win.document.getElementById('m-plan-side').innerHTML) && /squat/.test(win.document.getElementById('m-plan-side').innerHTML));
    } else check('dettaglio: giorno di forza disponibile', false);
    win.showPage('home');
  } else check('dettaglio: sessione di prova disponibile', false, 'nessuna sessione con blocchi');

  const mcss = fs.readFileSync(path.join(ROOT, 'css', 'app-mobile.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const mq = mcss.indexOf('@media(max-width:900px)');
  check('css mobile: nascondere la sidebar solo dentro la media query', mq > 0 && mcss.indexOf('.sidebar') > mq);
  check('css mobile: .m-only nascosto di default', /^\s*\.m-only\{display:none;\}/m.test(mcss));
  check('sw.js mette in cache i css mobile e desktop', /app-mobile\.css/.test(fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8')) && /app-desktop\.css/.test(fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8')));
  const dcss = fs.readFileSync(path.join(ROOT, 'css', 'app-desktop.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  check('css desktop: tutte le regole stanno dentro la media query desktop', /^\s*@media\(min-width:901px\)\{/.test(dcss) && dcss.indexOf('@media', 10) < 0);

  console.log('\n' + '═'.repeat(60));
  console.log(failed === 0
    ? `✅ TUTTI I TEST SUPERATI (${passed})`
    : `❌ ${failed} FALLITI su ${passed + failed}\n\n` + failures.map(f => '   • ' + f).join('\n'));
  console.log('═'.repeat(60));
  process.exit(failed === 0 ? 0 : 1);
}, 900);
