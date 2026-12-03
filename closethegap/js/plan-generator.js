/* ============================================================
   PLAN-GENERATOR.JS
   Genera algoritmicamente le sessioni future (da oggi alla gara
   obiettivo), usando solo dati reali invece di un calendario scritto
   a mano. Metodi applicati (vedi anche il messaggio in chat per i
   riferimenti):

   1. Zone di potenza individualizzate (zones.js) - CP/W'/Pmax reali,
      non %FTP da manuale.
   2. Ramp rate dimostrato (demonstratedRampRate) - quanto CTL/settimana
      hai già dimostrato di reggere senza far crollare il TSB sotto una
      soglia di allarme, ispirato ai lavori di Gabbett su ACWR. Clampato
      comunque in un range di sicurezza letterario (3-8 CTL/settimana).
   3. Controllo di polarizzazione reale (polarizationCheck) - quanto
      tempo passi davvero in bassa/alta intensità (Seiler 80/20) negli
      ultimi 42 giorni, non un'assunzione.
   4. Profilo di sforzo delle gare analizzate (raceDemandProfile) - usa
      i decoupling/durate reali di GF Biella/Colma/Nove Colli/Strade
      Bianche per calibrare la sessione "specifica gara" nella fase di
      picco (principio di specificità, Coggan & Allen / Friel).
   5. Progressione aerobica gate-ata da EF/Decoupling (il trend è
      mostrato in Analisi ed è usato qui come controllo di sicurezza,
      non ancora per modulare direttamente il volume Z2).
   6. Proiezione Banister (già in models.js) per verificare che il TSB
      atteso al giorno della gara sia nel range "picco forma".

   Le sessioni chiave (soglia/VO2max) dimensionano le ripetute usando
   la formula CP + W'/t (tempo di esaurimento sopra CP), non tabelle
   generiche - quindi cambiano automaticamente quando cambia la tua
   forma reale.
   ============================================================ */

/* ------------------------------------------------------------
   OBIETTIVO DI STAGIONE — unica fonte di verita'.

   Prima: data e watt erano scritti a mano in tre punti (qui,
   ui-redesign.js, etichette dei grafici) e GOAL_DATE faceva due mestieri
   diversi (data dell'obiettivo E fine del piano), quindi con piu' gare
   in calendario le proiezioni puntavano all'ULTIMA gara invece che alla
   prossima gara A.

   Ora sono separati:
     GOAL_DATE  data dell'obiettivo: prossima gara A del calendario
                Intervals.icu; se non ce n'e', la data impostata a mano;
                altrimenti null (nessun obiettivo).
     GOAL_FTP   watt obiettivo: valore impostato a mano, altrimenti un
                punto di partenza (eFTP/FTP attuale +5%) da correggere.
     PLAN_END   ultimo giorno coperto dal piano: l'ultima gara in
                calendario, oppure 12 settimane da oggi se non c'e'
                nessun obiettivo (blocco di base a scorrimento).
   ------------------------------------------------------------ */
var GOAL_STORE_KEY = 'ctg_goal_v1';
var DEFAULT_PLAN_WEEKS = 12;
var goalOverride = null;      // {date:'YYYY-MM-DD'|null, watts:number|null}
var GOAL_DATE = null;
var GOAL_NAME = null;
var GOAL_SOURCE = 'none';     // 'race-A' | 'manual' | 'none'
var GOAL_FTP = 360;           // sovrascritto da resolveGoalDate()
var GOAL_FTP_IS_DEFAULT = true;
var PLAN_END = null;

/* Disponibilita' settimanale: uscite feriali (2 o 3, max 90' l'una) +
   una lunga la domenica. Impostabile dalla tab Piano. */
var AVAIL_STORE_KEY = 'ctg_availability_v1';
var WEEKDAY_RIDES = 3;
function loadAvailability() {
  try {
    var a = JSON.parse(localStorage.getItem(AVAIL_STORE_KEY) || 'null');
    if (a && (a.weekdayRides === 2 || a.weekdayRides === 3)) WEEKDAY_RIDES = a.weekdayRides;
  } catch (e) {}
  return WEEKDAY_RIDES;
}
function setWeekdayRides(n) {
  n = parseInt(n, 10);
  if (n !== 2 && n !== 3) return WEEKDAY_RIDES;
  WEEKDAY_RIDES = n;
  try { localStorage.setItem(AVAIL_STORE_KEY, JSON.stringify({weekdayRides: n})); } catch (e) {}
  return WEEKDAY_RIDES;
}

/* ---------- Festività e giorni liberi ----------
   Nei giorni festivi (o liberi) in cui sei a casa il piano mette
   un'uscita lunga al posto della sessione feriale. Modalita':
     'free'   = libero, uscita lunga
     'off'    = non esco (riposo)
     'normal' = giorno qualunque, nessuna modifica
   Predefinito: tutte le festività nazionali sono 'free' tranne il 25/12
   ('off'). Le scelte e i giorni aggiunti a mano stanno in localStorage.
   Una gara in calendario ha sempre la precedenza. */
var HOLIDAY_STORE_KEY = 'ctg_holidays_v1';
var HOLIDAY_DEFAULT_CUSTOM = {'2026-12-07': 'Ponte dell\'Immacolata'};
var holidayPrefs = {overrides:{}, custom:null};

function easterSunday(y) {
  var a=y%19, b=Math.floor(y/100), c=y%100, d=Math.floor(b/4), e=b%4,
      f=Math.floor((b+8)/25), g=Math.floor((b-f+1)/3),
      h=(19*a+b-d-g+15)%30, i=Math.floor(c/4), k=c%4,
      l=(32+2*e+2*i-h-k)%7, m=Math.floor((a+11*h+22*l)/451),
      month=Math.floor((h+l-7*m+114)/31), day=((h+l-7*m+114)%31)+1;
  return y+'-'+(month<10?'0':'')+month+'-'+(day<10?'0':'')+day;
}
function italianHolidays(y) {
  var fixed = {'01-01':'Capodanno','01-06':'Epifania','04-25':'Festa della Liberazione',
    '05-01':'Festa del Lavoro','06-02':'Festa della Repubblica','08-15':'Ferragosto',
    '11-01':'Ognissanti','12-08':'Immacolata','12-25':'Natale','12-26':'Santo Stefano'};
  var out = {};
  Object.keys(fixed).forEach(function(k){ out[y+'-'+k] = fixed[k]; });
  var easter = easterSunday(y);
  out[easter] = 'Pasqua';
  out[addDays(easter, 1)] = 'Pasquetta';
  return out;
}
function loadHolidayPrefs() {
  holidayPrefs = {overrides:{}, custom:null};
  try {
    var h = JSON.parse(localStorage.getItem(HOLIDAY_STORE_KEY) || 'null');
    if (h && typeof h === 'object') {
      holidayPrefs.overrides = h.overrides || {};
      holidayPrefs.custom = h.custom || null;
    }
  } catch (e) {}
  return holidayPrefs;
}
function saveHolidayPrefs() {
  try { localStorage.setItem(HOLIDAY_STORE_KEY, JSON.stringify(holidayPrefs)); } catch (e) {}
}
function customFreeDays() {
  return holidayPrefs.custom || HOLIDAY_DEFAULT_CUSTOM;
}
function holidayName(date) {
  var y = parseInt(date.slice(0,4), 10);
  return italianHolidays(y)[date] || customFreeDays()[date] || null;
}
/* null = giorno non festivo e senza scelta. */
function holidayMode(date) {
  var o = holidayPrefs.overrides[date];
  if (o === 'free' || o === 'off' || o === 'normal') return o;
  if (!holidayName(date)) return null;
  return date.slice(5) === '12-25' ? 'off' : 'free';
}
function setHolidayMode(date, mode) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return;
  if (mode !== 'free' && mode !== 'off' && mode !== 'normal') return;
  holidayPrefs.overrides[date] = mode;
  saveHolidayPrefs();
}
function addCustomFreeDay(date, name) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return false;
  var c = {}; var cur = customFreeDays();
  Object.keys(cur).forEach(function(k){ c[k] = cur[k]; });
  c[date] = (name || '').trim() || 'Giorno libero';
  holidayPrefs.custom = c;
  delete holidayPrefs.overrides[date];
  saveHolidayPrefs();
  return true;
}
function removeCustomFreeDay(date) {
  var c = {}; var cur = customFreeDays();
  Object.keys(cur).forEach(function(k){ if (k !== date) c[k] = cur[k]; });
  holidayPrefs.custom = c;
  delete holidayPrefs.overrides[date];
  saveHolidayPrefs();
}
/* Giorni festivi o liberi tra due date (incluse), ordinati. */
function holidaysBetween(from, to) {
  var out = [], y0 = parseInt(from.slice(0,4),10), y1 = parseInt(to.slice(0,4),10);
  var all = {};
  for (var y=y0; y<=y1; y++) { var h = italianHolidays(y); Object.keys(h).forEach(function(k){ all[k]=h[k]; }); }
  var cu = customFreeDays();
  Object.keys(cu).forEach(function(k){ all[k] = cu[k]; });
  Object.keys(all).sort().forEach(function(d){
    if (d >= from && d <= to) out.push({date:d, name:all[d], mode:holidayMode(d), custom: !!cu[d]});
  });
  return out;
}
/* Durata dell'uscita lunga di un giorno festivo: piu' corta della
   domenica (80%, minimo 2h30) e al massimo 2h se tocca un giorno
   attaccato alla domenica lunga (sab/lun), per non fare due lunghe
   consecutive. In scarico, Affilatura e Taper resta breve. */
function holidayLongMin(dow, sundayMin, phase, isDeload) {
  if (phase==='Tapering Finale') return 90;
  if (phase==='Affilatura' || isDeload) return 120;
  if (dow===6 || dow===1) return 120;
  return Math.min(240, Math.max(150, Math.round(sundayMin*0.8/15)*15));
}

/* ---------- Moduli opzionali: forza, calore, settimane a blocco ----------
   strength: forza in palestra nei giorni di riposo (2/sett in Base,
             1/sett di mantenimento in Costruzione e Picco).
   heat:     flag "calore" sulle Z2 facili (giovedi'/venerdi'): non e'
             un workout ma un modificatore (Rønnestad 2021-2022).
   blocks:   settimane speciali a blocco HIT o MIT, da attivare solo
             quando sei libero ogni giorno (ferie): 7 giorni di blocco
             + 6 di recupero attivo. Hanno la precedenza su festivita'
             e settimana tipo, ma non sulle gare. */
var TRAINING_OPTS_KEY = 'ctg_training_opts_v1';
var trainingOpts = {strength: true, heat: false, blocks: []};
function loadTrainingOpts() {
  trainingOpts = {strength: true, heat: false, blocks: []};
  try {
    var o = JSON.parse(localStorage.getItem(TRAINING_OPTS_KEY) || 'null');
    if (o && typeof o === 'object') {
      if (typeof o.strength === 'boolean') trainingOpts.strength = o.strength;
      if (typeof o.heat === 'boolean') trainingOpts.heat = o.heat;
      if (Array.isArray(o.blocks)) trainingOpts.blocks = o.blocks.filter(function (b) {
        return b && /^\d{4}-\d{2}-\d{2}$/.test(b.start) && (b.kind === 'hit' || b.kind === 'mit');
      });
    }
  } catch (e) {}
  return trainingOpts;
}
function saveTrainingOpts() {
  try { localStorage.setItem(TRAINING_OPTS_KEY, JSON.stringify(trainingOpts)); } catch (e) {}
}
function setTrainingOpt(name, val) {
  if (name !== 'strength' && name !== 'heat') return;
  trainingOpts[name] = !!val; saveTrainingOpts();
}
function addTrainingBlock(start, kind) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start || '') || (kind !== 'hit' && kind !== 'mit')) return false;
  /* due blocchi non possono sovrapporsi (13 giorni ciascuno) */
  var clash = trainingOpts.blocks.some(function (b) { return Math.abs(daysBetweenKeys(b.start, start)) < 13; });
  if (clash) return false;
  trainingOpts.blocks.push({start: start, kind: kind});
  trainingOpts.blocks.sort(function (a, b) { return a.start.localeCompare(b.start); });
  saveTrainingOpts();
  return true;
}
function removeTrainingBlock(start) {
  trainingOpts.blocks = trainingOpts.blocks.filter(function (b) { return b.start !== start; });
  saveTrainingOpts();
}
function daysBetweenKeys(a, b) {
  return Math.round((new Date(b + 'T12:00') - new Date(a + 'T12:00')) / 86400000);
}
/* null oppure {kind, part:'load'|'rec', idx} */
function blockDayInfo(date) {
  for (var i = 0; i < trainingOpts.blocks.length; i++) {
    var b = trainingOpts.blocks[i], d = daysBetweenKeys(b.start, date);
    if (d >= 0 && d < 7) return {kind: b.kind, part: 'load', idx: d};
    if (d >= 7 && d < 13) return {kind: b.kind, part: 'rec', idx: d - 7};
  }
  return null;
}
var BLOCK_PATTERN = {hit: ['H', 'H', 'E', 'H', 'H', 'E', 'H'], mit: ['M', 'M', 'M', 'E', 'M', 'M', 'M']};
function buildBlockDay(info, date, weekLabel, CP, Wp, pz) {
  var s;
  if (info.part === 'rec') {
    if (info.idx % 2 === 0) {
      s = buildZ2Simple(date, weekLabel, CP, pz, 60, 'Recupero attivo post-blocco');
      s.desc = 'Dopo il blocco ' + info.kind.toUpperCase() + ': 6 giorni di recupero attivo, gli adattamenti arrivano adesso. ' + s.desc;
    } else {
      s = buildOffDay(date, weekLabel);
      s.name = 'Riposo post-blocco';
    }
    s.block = 'rec';
    return s;
  }
  var code = BLOCK_PATTERN[info.kind][info.idx];
  if (code === 'E') {
    s = buildZ2Simple(date, weekLabel, CP, pz, 60, 'Z2 facile (blocco)');
    s.block = info.kind;
    return s;
  }
  if (code === 'H') return buildBlockHit(date, weekLabel, CP, Wp, pz);
  var n = BLOCK_PATTERN.mit.slice(0, info.idx + 1).filter(function (c) { return c === 'M'; }).length;
  return buildBlockMit(date, weekLabel, CP, n);
}

function loadGoalOverride() {
  try {
    var raw = localStorage.getItem(GOAL_STORE_KEY);
    goalOverride = raw ? (JSON.parse(raw) || null) : null;
  } catch (e) { goalOverride = null; }
  return goalOverride;
}
function setGoalOverride(date, watts) {
  var ok = /^\d{4}-\d{2}-\d{2}$/.test(date || '');
  var w = parseInt(watts, 10);
  goalOverride = {
    date: ok ? date : null,
    watts: (isFinite(w) && w > 100 && w < 600) ? w : null
  };
  try { localStorage.setItem(GOAL_STORE_KEY, JSON.stringify(goalOverride)); } catch (e) {}
  return goalOverride;
}
function clearGoalOverride() {
  goalOverride = null;
  try { localStorage.removeItem(GOAL_STORE_KEY); } catch (e) {}
}

/* Punto di partenza per i watt obiettivo quando non ne hai impostato
   uno: +5% sulla soglia attuale. E' un default, non una previsione. */
function defaultGoalWatts() {
  var base = (typeof ICU_NATIVE_CP !== 'undefined' && ICU_NATIVE_CP && ICU_NATIVE_CP.eftp) || FTP;
  return Math.round(base * 1.05 / 5) * 5;
}

function resolveGoalDate() {
  var td = today();
  var future = (typeof races !== 'undefined' && races ? races : [])
    .filter(function(r){ return r.date >= td; })
    .sort(function(a,b){ return a.date.localeCompare(b.date); });
  var nextA = future.filter(function(r){ return r.priority === 'A'; })[0];

  if (nextA) {
    GOAL_DATE = nextA.date; GOAL_NAME = nextA.name; GOAL_SOURCE = 'race-A';
  } else if (goalOverride && goalOverride.date && goalOverride.date >= td) {
    GOAL_DATE = goalOverride.date; GOAL_NAME = null; GOAL_SOURCE = 'manual';
  } else {
    GOAL_DATE = null; GOAL_NAME = null; GOAL_SOURCE = 'none';
  }

  if (goalOverride && goalOverride.watts) { GOAL_FTP = goalOverride.watts; GOAL_FTP_IS_DEFAULT = false; }
  else { GOAL_FTP = defaultGoalWatts(); GOAL_FTP_IS_DEFAULT = true; }

  var end = GOAL_DATE;
  if (future.length) {
    var lastRace = future[future.length - 1].date;
    if (!end || lastRace > end) end = lastRace;
  }
  if (!end) end = addDays(td, DEFAULT_PLAN_WEEKS * 7);
  PLAN_END = end;
  return GOAL_DATE;
}

/* Prossimo obiettivo (gara A, o data manuale) a partire da `date`
   compresa. Serve a datare le fasi: ogni gara A apre il proprio ciclo,
   invece di misurare tutto contro l'ultima gara del calendario. */
function nextGoalOnOrAfter(date) {
  var cands = (typeof races !== 'undefined' && races ? races : [])
    .filter(function(r){ return r.priority === 'A' && r.date >= date; })
    .map(function(r){ return r.date; });
  if (GOAL_SOURCE === 'manual' && GOAL_DATE && GOAL_DATE >= date) cands.push(GOAL_DATE);
  cands.sort();
  return cands.length ? cands[0] : null;
}

function addDays(ds, n) { var d=new Date(ds+'T12:00'); d.setDate(d.getDate()+n); return dateKey(d); }
function weeksBetweenDates(d1,d2){ return Math.round((new Date(d2+'T12:00')-new Date(d1+'T12:00'))/(7*86400000)); }

function demonstratedRampRate() {
  var pmc = computePMC();
  var h = pmc.history;
  if (h.length < 21) return 5;
  var weekly = [];
  for (var i=7;i<h.length;i+=7) {
    var delta = h[i].ctl - h[i-7].ctl;
    var windowSlice = h.slice(i, Math.min(i+14, h.length));
    var futureTSBmin = windowSlice.length ? Math.min.apply(null, windowSlice.map(function(x){return x.tsb;})) : 0;
    weekly.push({delta:delta, safe: futureTSBmin > -28});
  }
  var safeDeltas = weekly.filter(function(w){return w.safe && w.delta>0;}).map(function(w){return w.delta;});
  if (!safeDeltas.length) return 5;
  safeDeltas.sort(function(a,b){return a-b;});
  var p75 = safeDeltas[Math.floor(safeDeltas.length*0.75)] || 5;
  return Math.min(Math.max(Math.round(p75), 3), 8);
}

/* Distribuzione reale di intensita' negli ultimi 42 giorni (Seiler).

   BUG CORRETTO: la versione precedente classificava OGNI USCITA in base
   alla sua potenza MEDIA e assegnava l'intera durata a quell'unica
   zona. Ma la media di un'uscita sta quasi sempre in Z1-Z2 anche
   quando contiene 40 minuti sopra soglia: una gran fondo di 4h a 234W
   di media finiva tutta in Z2. Il risultato era sempre "98% bassa /
   0% alta", cioe' "polarizzato" qualunque cosa si facesse, e il
   controllo di sicurezza che trasforma il martedi' in Z2 non poteva
   scattare. E' lo stesso errore gia' corretto nei grafici di
   distribuzione zone, che qui era rimasto.

   Ora si usa il tempo-in-zona reale calcolato da Intervals.icu. Se non
   e' disponibile per abbastanza uscite, la funzione lo DICHIARA
   (available:false) invece di produrre un numero inventato, e il
   generatore non prende decisioni su quella base.

   Le fasce sono tre, come nel modello polarizzato: bassa (Z1-Z2),
   moderata (Z3) e alta (Z4+). Le prime due percentuali da sole non
   sommano a 100: manca la moderata, che ora viene riportata. */
function polarizationCheck() {
  var cutoff = dateKey(new Date(new Date().setDate(new Date().getDate()-42)));
  var recent = activities.filter(function(a){ return a.date >= cutoff; });
  var withZones = recent.filter(function(a){ return a.icu_zone_times && a.icu_zone_times.length; });

  if (withZones.length < Math.max(3, recent.length * 0.5)) {
    return {
      available: false, lowPct: null, midPct: null, highPct: null,
      polarized: null, sampleDays: recent.length, coverage: withZones.length,
      reason: 'Tempo in zona disponibile solo per ' + withZones.length + ' delle ' + recent.length +
              ' uscite recenti: non basta per una stima attendibile. Premi "Sync metriche avanzate ICU".'
    };
  }

  var sums = [];
  withZones.forEach(function(a){
    a.icu_zone_times.forEach(function(v,i){ sums[i] = (sums[i]||0) + (v||0); });
  });
  var total = sums.reduce(function(s,v){ return s + (v||0); }, 0) || 1;
  var low  = (sums[0]||0) + (sums[1]||0);           // Z1-Z2
  var mid  = (sums[2]||0);                           // Z3
  var high = sums.slice(3).reduce(function(s,v){ return s + (v||0); }, 0); // Z4 e oltre

  /* Arrotondamento che preserva il totale: tre arrotondamenti
     indipendenti possono dare 99 o 101, e vedere percentuali che non
     sommano a 100 fa giustamente dubitare del calcolo. Il resto viene
     assegnato alla fascia piu' grande, dove pesa meno in proporzione. */
  var raw = [low/total*100, mid/total*100, high/total*100];
  var pcts = raw.map(Math.round);
  var drift = 100 - pcts.reduce(function(s,v){ return s+v; }, 0);
  if (drift !== 0) {
    var biggest = raw.indexOf(Math.max.apply(null, raw));
    pcts[biggest] += drift;
  }
  var lowPct = pcts[0], midPct = pcts[1], highPct = pcts[2];
  return {
    available: true,
    lowPct: lowPct, midPct: midPct, highPct: highPct,
    polarized: lowPct >= 75 && midPct <= 15,
    sampleDays: recent.length, coverage: withZones.length
  };
}

function raceDemandProfile() {
  var races = activities.filter(function(a){return a.stream_wbal_min_kj!=null || a.icu_decoupling!=null;});
  if (!races.length) return null;
  var decouplings = races.map(function(a){ return a.icu_decoupling!=null?a.icu_decoupling:a.stream_decoupling_pct; }).filter(function(v){return v!=null;});
  var avgDecoupling = decouplings.length ? decouplings.reduce(function(s,v){return s+v;},0)/decouplings.length : null;
  var avgDurMin = Math.round(races.reduce(function(s,a){return s+a.dur;},0)/races.length/60);
  return {avgDecoupling: avgDecoupling!=null?parseFloat(avgDecoupling.toFixed(1)):null, avgDurMin:avgDurMin, count:races.length};
}

function timeToExhaustion(p, CP, Wp) {
  if (p<=CP) return Infinity;
  return Wp/(p-CP);
}

function pctOfCP(watts, CP) { return Math.round(watts/CP*100); }

function mkBlock(z, l, loW, hiW, CP, durMin) {
  return {z:z, l:l, lo:pctOfCP(loW,CP), hi:pctOfCP(hiW,CP), d:durMin};
}

/* NOTA: i vecchi builder monolitici (buildThresholdSession, buildVO2Session,
   buildZ2Session, buildWeekendLongSession) sono stati rimossi: sono
   sostituiti dalla libreria di formati in workouts.js, che offre più
   varietà e dimensiona tutto sui tuoi CP/W' reali. */


/* Fasi in funzione delle settimane che mancano alla prossima gara A.
   La fase "Base" (oltre 12 settimane) e' nuova: prima tutto cio' che
   stava oltre le 4 settimane era "Costruzione", quindi un piano lungo
   non distingueva volume aerobico da lavoro specifico. Le soglie sono
   una convenzione di periodizzazione classica (base -> costruzione ->
   picco -> taper), non un risultato misurato su di te. */
var BASE_WEEKS_THRESHOLD = 12;
function phaseForWeeksToGoal(w) {
  if (w<=1) return 'Tapering Finale';
  if (w<=2) return 'Affilatura';
  if (w<=4) return 'Picco Forma';
  if (w<=BASE_WEEKS_THRESHOLD) return 'Costruzione';
  return 'Base';
}

function generateFuturePlan(fromDate, toDateExclusive) {
  var cp = cpModel();
  var CP = cp.CP, Wp = cp.Wp;
  var pz = computePowerZones();
  var rampRate = demonstratedRampRate();
  var polarization = polarizationCheck();
  var raceProfile = raceDemandProfile();
  var pmc = computePMC();
  var projectedCTL = pmc.ctl;
  /* Tetto al CTL pianificato: massimo storico + 10%. Senza tetto, un
     piano di 25+ settimane sommava il ramp rate ogni settimana e
     arrivava a CTL irraggiungibili. Il 10% e' un'euristica prudente,
     non una soglia fisiologica: se vuoi spingerti oltre, e' una scelta
     da fare consapevolmente, non un effetto collaterale del calcolo. */
  var histPeak = pmc.history.reduce(function(m,h){ return Math.max(m, h.ctl||0); }, pmc.ctl || 0);
  var ctlCeiling = Math.max(histPeak, pmc.ctl, 20) * 1.10;

  var plannedCTLMax = projectedCTL;
  var hoursCapped = false;
  /* Formati usati di recente per ogni slot, per non ripeterli. */
  var recent = {tue: [], thu: [], fri: [], sun: []};
  function remember(slot, key) { recent[slot].push(key); if (recent[slot].length > 2) recent[slot].shift(); }
  var sessions = [];
  var cur = fromDate;
  var weekNum = 1;
  var raceSpecificUsed = false;
  /* Vincoli imposti dal calendario gare di Intervals.icu: giorni di
     gara, scarico prima e recupero dopo. Hanno la precedenza su
     qualunque sessione il generatore avrebbe messo. */
  var raceConstraints = (typeof buildRaceConstraints === 'function')
    ? buildRaceConstraints(fromDate, toDateExclusive) : {};

  /* Enfasi dettata dagli obiettivi della prossima gara A: se manca
     soprattutto CP i lavori a soglia salgono nella rotazione, se manca
     W' salgono quelli brevi e intensi. Nessun formato viene eliminato:
     azzerare una qualita' per settimane e' controproducente. */
  var raceEmph = (typeof activeRaceEmphasis === 'function') ? activeRaceEmphasis() : null;

  while (cur < toDateExclusive) {
    /* La fase si misura contro la PROSSIMA gara A (o l'obiettivo
       manuale), non contro l'ultima gara del calendario. Senza nessun
       obiettivo davanti si resta in Base. */
    var goalForWeek = nextGoalOnOrAfter(cur);
    var weeksToGoal = goalForWeek ? weeksBetweenDates(cur, addDays(goalForWeek, 1)) : 99;
    var phase = phaseForWeeksToGoal(weeksToGoal);

    /* Settimana di scarico ogni 4 (3 di carico + 1), solo nelle fasi
       lunghe e mai nelle ultime settimane prima dell'obiettivo, dove lo
       scarico lo fa gia' il taper. Schema 3:1 convenzionale. */
    var isDeload = (phase==='Base' || phase==='Costruzione') && weekNum%4===0 && weeksToGoal>5;
    var weekLabel = 'Sett. '+weekNum+' · '+phase+(isDeload ? ' · scarico' : '');

    var ctlDelta;
    if (phase==='Tapering Finale') ctlDelta = -6;
    else if (phase==='Affilatura') ctlDelta = -1;
    else if (isDeload) ctlDelta = -2;
    else ctlDelta = Math.max(0, Math.min(rampRate, ctlCeiling - projectedCTL));
    projectedCTL = Math.max(10, projectedCTL + ctlDelta);
    var weeklyTSS = Math.round(projectedCTL * 7 * (phase==='Tapering Finale'?0.55:phase==='Affilatura'?0.8:isDeload?0.7:1));

    /* Uscite feriali: quelle impostate (2 o 3), ridotte a 2 in
       Affilatura e Taper. Sempre piu' la lunga della domenica. */
    var weekdayRides = (phase==='Tapering Finale' || phase==='Affilatura') ? 2 : WEEKDAY_RIDES;
    /* Se la distribuzione non e' misurabile non si prende alcuna
       decisione su quella base: si mantiene la sessione di qualita'. */
    var midweekQuality = !(polarization.available && polarization.polarized === false && polarization.sampleDays > 10);
    var weekIdx = weekNum-1;
    var usedThisWeek = [];

    var daysLeftInWindow = Math.min(7, Math.round((new Date(toDateExclusive+'T12:00')-new Date(cur+'T12:00'))/86400000));
    for (var d=0; d<daysLeftInWindow; d++) {
      var date = addDays(cur, d);
      if (date >= toDateExclusive) break;
      var dow = new Date(date+'T12:00').getDay(); // 0=Dom..6=Sab
      var session = null;

      /* I vincoli gara vengono prima di tutto il resto. */
      var rc = raceConstraints[date];
      if (rc) {
        if (rc.kind === 'race')          session = buildRaceSession(date, weekLabel, rc.race, CP, pz);
        else if (rc.kind === 'taper')    session = buildTaperSession(date, weekLabel, CP, pz, rc);
        else if (rc.kind === 'recovery') session = buildRecoverySession(date, weekLabel, CP, pz, rc);
        if (session) { sessions.push(session); continue; }
      }

      /* Settimane a blocco (ferie): prima di festivita' e settimana tipo. */
      var bInfo = blockDayInfo(date);
      if (bInfo) {
        session = buildBlockDay(bInfo, date, weekLabel, CP, Wp, pz);
        if (session) { sessions.push(session); continue; }
      }

      /* Festività / giorni liberi scelti dall'utente. */
      var hm = holidayMode(date);
      var hname = hm ? holidayName(date) : null;
      if (hm === 'off') {
        session = buildOffDay(date, weekLabel);
        session.name = 'Riposo' + (hname ? ' · ' + hname : '');
        session.holiday = true;
        sessions.push(session); continue;
      }
      if (hm === 'free' && dow !== 0) {
        var hLens = LONG_RIDE_MIN[phase] || LONG_RIDE_MIN['Costruzione'];
        var hSun = isDeload ? 150 : hLens[weekIdx % hLens.length];
        var hMin = holidayLongMin(dow, hSun, phase, isDeload);
        var hKey;
        /* Qualita' solo se il giorno prima non c'e' gia' stata un'uscita
           lunga (es. domenica + lunedi' libero): in quel caso Z2. */
        var lastS = sessions.length ? sessions[sessions.length-1] : null;
        var prevLong = !!(lastS && lastS.date === addDays(date, -1) && lastS.durMin >= 100);
        if (dow===2 && midweekQuality && !isDeload && !prevLong) {
          hKey = pickNoRepeat((MIDWEEK_QUALITY_POOL[phase] || MIDWEEK_QUALITY_POOL['Costruzione']), weekIdx, recent.tue.concat(usedThisWeek));
          remember('tue', hKey); usedThisWeek.push(hKey);
        } else if (dow===4) {
          hKey = pickNoRepeat(isDeload ? ['lit10'] : (LIT_SPRINT_POOL[phase] || LIT_SPRINT_POOL['Costruzione']), weekIdx, recent.thu);
          remember('thu', hKey);
        } else {
          hKey = null;
        }
        session = hKey
          ? toLongRide(buildByKey(hKey, date, weekLabel, CP, Wp, pz, phase, raceProfile), hMin, CP, pz)
          : buildZ2Simple(date, weekLabel, CP, pz, hMin, 'Z2 Lungo (giorno libero)');
        if (session) {
          session.holiday = true;
          session.desc = 'Giorno libero' + (hname ? ' (' + hname + ')' : '') + ': uscita lunga al posto della sessione feriale. ' + (session.desc || '');
        }
        sessions.push(session); continue;
      }

      if (dow===0) {
        // Domenica: l'unica uscita lunga (2h30-4h). Qui i lavori a
        // ritmo e la durability. In Picco Forma la simulazione gara
        // viene usata una volta sola.
        var lens = LONG_RIDE_MIN[phase] || LONG_RIDE_MIN['Costruzione'];
        var longMin = isDeload ? 150 : lens[weekIdx % lens.length];
        var sunPool = WEEKEND_POOL[phase] || WEEKEND_POOL['Costruzione'];
        if (raceEmph && typeof weightPoolByEmphasis === 'function') sunPool = weightPoolByEmphasis(sunPool, raceEmph.emphasis);
        var wkKey = isDeload ? 'z2base' : pickNoRepeat(sunPool, weekIdx, recent.sun.concat(usedThisWeek));
        if (wkKey==='racesim') {
          if (raceProfile && !raceSpecificUsed) { raceSpecificUsed = true; }
          else { wkKey = 'durability'; }
        }
        session = toLongRide(buildByKey(wkKey, date, weekLabel, CP, Wp, pz, phase, raceProfile), longMin, CP, pz);
        remember('sun', wkKey); usedThisWeek.push(wkKey);
      } else if (dow===2) {
        // Martedi': qualita' BREVE e intensa (VO2max e simili). Se la
        // polarizzazione reale e' sbilanciata verso l'alta intensita',
        // diventa Z2 per riequilibrare (Seiler 80/20).
        var midPool = (MIDWEEK_QUALITY_POOL[phase] || MIDWEEK_QUALITY_POOL['Costruzione']);
        if (raceEmph && typeof weightPoolByEmphasis === 'function') {
          midPool = weightPoolByEmphasis(midPool, raceEmph.emphasis);
        }
        if (midweekQuality && !isDeload) {
          var tKey = pickNoRepeat(midPool, weekIdx, recent.tue.concat(usedThisWeek));
          session = buildByKey(tKey, date, weekLabel, CP, Wp, pz, phase, raceProfile);
          remember('tue', tKey); usedThisWeek.push(tKey);
        } else {
          session = buildZ2Simple(date, weekLabel, CP, pz, 75, 'Z2 Aerobico');
        }
      } else if (dow===4) {
        // Giovedi': Z2 con sprint (10s / 20s / 30s a rotazione).
        var litPool = (isDeload ? ['lit10'] : (LIT_SPRINT_POOL[phase] || LIT_SPRINT_POOL['Costruzione']));
        var hKey = pickNoRepeat(litPool, weekIdx, recent.thu);
        session = buildByKey(hKey, date, weekLabel, CP, Wp, pz, phase, raceProfile);
        remember('thu', hKey);
      } else if (dow===5 && weekdayRides>=3) {
        // Venerdi' (solo con 3 uscite feriali): bassa intensita'.
        var fKey = pickNoRepeat(EASY_POOL, weekIdx, recent.fri);
        session = buildByKey(fKey, date, weekLabel, CP, Wp, pz, phase, raceProfile);
        remember('fri', fKey);
      } else {
        session = buildOffDay(date, weekLabel);
      }
      /* Forza in palestra nei giorni di riposo: lun+mer in Base (non in
         scarico), solo mer di mantenimento in Costruzione e Picco. */
      if (trainingOpts.strength && session && session.type === 'off' && !isDeload) {
        var sDays = phase === 'Base' ? [1, 3] : (phase === 'Costruzione' || phase === 'Picco Forma') ? [3] : [];
        if (sDays.indexOf(dow) >= 0) {
          var sp = strengthPrescription(weekNum, phase !== 'Base');
          session.name = 'Forza in palestra';
          session.desc = sp.desc;
          session.strength = sp;
        }
      }
      /* Flag calore sulle Z2 facili: modificatore, non workout. */
      if (trainingOpts.heat && session && phase !== 'Tapering Finale' &&
          (session.method === 'z2easy' || session.method === 'z2cadence' || session.method === 'lit10')) {
        session.heat = true;
        session.desc = 'CALORE: fai questa uscita al caldo (rulli in ambiente caldo o con giacca/tuta termica), 50-60\' alla stessa potenza; ' +
          'bevi molto e fermati se hai giramenti di testa o la FC sale oltre la Z2. Studi: 5 sedute a settimana per 5 settimane (+2,5% di emoglobina), ' +
          'con 1-3 sedute a settimana la dose e\' da mantenimento. ' + session.desc;
      }
      // Sicurezza: nessuna uscita feriale sopra il tetto dichiarato.
      if (dow!==0 && session && session.type !== 'race' && session.durMin>WEEKDAY_MAX_MIN) session.durMin=WEEKDAY_MAX_MIN;
      sessions.push(session);
    }

    /* Riscalamento verso il TSS settimanale target. Volutamente
       CLAMPATO: il fattore può solo ritoccare le sessioni (±15%), non
       stravolgerle - senza limite un'ultima settimana con poche uscite
       produceva assurdità tipo uno Z2 di 75' a 131 TSS. Se il target
       settimanale non è raggiungibile con questa struttura, è giusto
       che resti non raggiunto: la struttura viene prima del numero. */
    var weekSessions = sessions.slice(-daysLeftInWindow);
    /* Seiler 4x8 la domenica = seconda seduta intensa della settimana:
       il giovedi' diventa la variante leggera (10s). */
    var sun4x8 = weekSessions.filter(function (x) { return x.method === 'seiler4x8'; })[0];
    if (sun4x8) {
      sun4x8.hit = true;
      for (var wi = 0; wi < weekSessions.length; wi++) {
        var ws = weekSessions[wi];
        if ((ws.method === 'lit30' || ws.method === 'lit20') && ws.date < sun4x8.date && !ws.holiday) {
          var light = buildByKey('lit10', ws.date, ws.week, CP, Wp, pz, phase, raceProfile);
          light.desc = 'Settimana con il Seiler 4x8 domenica: giovedi\' leggero. ' + light.desc;
          var gi = sessions.indexOf(ws);
          sessions[gi] = light; weekSessions[wi] = light;
        }
      }
    }
    /* Gara, scarico e recupero NON vengono riscalati: il carico di una
       gara è quello che è, e uno scarico riscalato all'insù smetterebbe
       di essere uno scarico. Il riscalamento agisce solo sulle sessioni
       di allenamento vere e proprie. */
    var fixedKinds = {race:1, taper:1, recovery:1};
    var adjustable = weekSessions.filter(function(x){ return !fixedKinds[x.method] && !x.block; });
    var fixedTSS = weekSessions.filter(function(x){ return fixedKinds[x.method] || x.block; })
                               .reduce(function(s,x){return s+x.tss;},0);
    var actualTSS = adjustable.reduce(function(s,x){return s+x.tss;},0) || 1;
    /* Con le ore disponibili il carico settimanale ha un massimo: il CTL
       pianificato non puo' superare quello che questa settimana (+15%
       di riscalamento) riesce a sostenere. Senza questo limite il piano
       prometteva un CTL che con 5h30-8h30 a settimana non si raggiunge. */
    if (phase!=='Tapering Finale' && phase!=='Affilatura' && daysLeftInWindow===7) {
      var sustainable = (actualTSS*1.15 + fixedTSS) / 7;
      if (projectedCTL > sustainable) { projectedCTL = sustainable; hoursCapped = true; weeklyTSS = Math.round(projectedCTL*7); }
    }
    var scale = (weeklyTSS - fixedTSS) / actualTSS;
    scale = Math.max(0.85, Math.min(1.15, scale));
    if (scale>0 && isFinite(scale)) adjustable.forEach(function(s){ s.tss = Math.round(s.tss*scale); });

    if (projectedCTL > plannedCTLMax) plannedCTLMax = projectedCTL;
    cur = addDays(cur, daysLeftInWindow);
    weekNum++;
  }

  return {sessions: sessions, meta: {rampRate:rampRate, polarization:polarization, raceProfile:raceProfile,
          CP:CP, Wp:Wp, raceEmphasis: raceEmph, ctlCeiling: Math.round(ctlCeiling), plannedCTLMax: Math.round(plannedCTLMax), hoursCapped: hoursCapped, weekdayRides: WEEKDAY_RIDES, racesPlanned: Object.keys(raceConstraints).filter(function(d){return raceConstraints[d].kind==='race';}).length}};
}
