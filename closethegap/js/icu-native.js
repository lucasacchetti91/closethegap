/* ============================================================
   ICU-NATIVE.JS
   Legge le metriche già calcolate NATIVAMENTE da Intervals.icu invece
   di ricalcolarle da zero: decoupling (power_hr), W'bal depletion
   (max_wbal_depletion), Variability Index, Efficiency Factor, TRIMP,
   e il modello CP/W'/Pmax (da sportInfo nei record di wellness,
   calcolato con Morton 3-parametri da Intervals.icu stesso).

   AVVISO SUI NOMI DEI CAMPI: la documentazione pubblica di Intervals.icu
   elenca questi campi come "field_id" utilizzabili nei filtri attività
   (ActivityFilter), ma non conferma al 100% che il JSON di risposta di
   /activities?fields=... usi ESATTAMENTE questi stessi nomi (altri campi
   ICU-calcolati sono prefissati "icu_", es. icu_training_load). Questo
   file richiede quindi ENTRAMBE le varianti (es. sia "power_hr" che
   "icu_power_hr") nella query e controlla entrambe in lettura - è un
   controllo difensivo, non uno spreco: se un nome non esiste nella
   risposta viene semplicemente ignorato.

   DOPO IL PRIMO SYNC REALE: apri la console del browser, guarda cosa
   contiene realmente `icuNativeLastRawSample` (loggato lì sotto) e,
   se vuoi, incollamelo così pulisco il codice dai nomi che non servono.
   ============================================================ */

/* --------------------------------------------------------------
   icuFetch — chiamata al proxy con fallback automatico.

   PERCHÉ SERVE: esistono DUE proxy verso Intervals.icu.
   1) il Worker standalone (ICU_WORKER in config.js), quello
      storicamente usato dall'app;
   2) la Pages Function `functions/api/[[path]].js`, deployata insieme
      al sito e raggiungibile su same-origin `/api/...`.
   Se uno dei due non conosce un endpoint risponde 403/404 (è successo
   con /activity/{id}/streams: il Worker aveva la vecchia lista di
   endpoint permessi). Qui proviamo il primario e, se serve, l'altro.

   DUE BUG CORRETTI IN QUESTA VERSIONE:

   1. Il fallback era GLOBALE E PERMANENTE: bastava un 403 su
      /activity/... perché TUTTE le chiamate successive (comprese
      /wellness e /activities, che il Worker gestisce benissimo)
      venissero dirottate sulla Pages Function. Questo rompeva la
      sincronizzazione dopo aver aperto un dettaglio attività.
      Ora il fallback è memorizzato PER FAMIGLIA DI ENDPOINT: se
      /activity funziona solo via /api, gli altri continuano a usare
      il Worker.

   2. Cloudflare Pages, per una rotta non gestita, restituisce
      index.html con status 200. `resp.ok` era quindi true e tornavamo
      una pagina HTML: il successivo .json() esplodeva con un errore
      di parsing incomprensibile. Ora si verifica che la risposta sia
      davvero JSON prima di accettarla; una pagina HTML viene trattata
      come fallimento, con un messaggio chiaro.
   -------------------------------------------------------------- */
var ICU_FALLBACK_BASE = '/api';
var icuFallbackFor = {};   // {'activity': true} - fallback per famiglia di endpoint

function endpointFamily(path) {
  var p = path.replace(/^\//,'');
  return (p.split(/[/?]/)[0] || '').split('.')[0];
}

async function isJsonResponse(resp) {
  var ct = resp.headers && resp.headers.get ? (resp.headers.get('content-type')||'') : '';
  if (ct.indexOf('json') >= 0) return true;
  if (ct.indexOf('html') >= 0) return false;
  return true; // content-type assente o generico: proviamo comunque a parsare
}

async function icuFetch(path, opts) {
  /* opts opzionale: {method, body} per le scritture sul calendario.
     Le richieste di scrittura NON vengono ritentate sul secondo proxy:
     un POST andato a buon fine ma con risposta persa verrebbe rieseguito,
     e per una scrittura questo significa un evento duplicato. Meglio un
     errore visibile che un doppione silenzioso. */
  opts = opts || {};
  var isWrite = opts.method && opts.method !== 'GET';
  var init = isWrite ? {method: opts.method, headers: {'Content-Type':'application/json'}, body: opts.body} : undefined;

  var fam = endpointFamily(path);
  var useFallbackFirst = !!icuFallbackFor[fam];
  var bases = useFallbackFirst ? [ICU_FALLBACK_BASE, ICU_WORKER] : [ICU_WORKER, ICU_FALLBACK_BASE];
  if (isWrite) bases = bases.slice(0, 1);
  var lastStatus = null, htmlSeen = false;

  for (var i=0;i<bases.length;i++) {
    var resp;
    try { resp = await fetch(bases[i] + path, init); }
    catch (e) { lastStatus = 'network'; continue; }
    if (resp.ok) {
      if (!(await isJsonResponse(resp))) { htmlSeen = true; continue; } // pagina HTML travestita da successo
      if (i===1 && !useFallbackFirst) {
        icuFallbackFor[fam] = true;
        console.info('Proxy: "'+fam+'" non è supportato dal Worker standalone, uso la Pages Function /api solo per questa famiglia di endpoint. '+
                     'Per risolvere alla radice aggiorna il codice del Worker (vedi worker/closethegap-proxy.js).');
      }
      return resp;
    }
    lastStatus = resp.status;
    if (resp.status !== 403 && resp.status !== 404) break; // errore vero: inutile ritentare
  }

  if (htmlSeen) {
    throw new Error('Il proxy ha restituito una pagina HTML invece di JSON per "'+fam+'". '+
                    'Probabile che la Pages Function /api non sia attiva: aggiorna il Worker standalone (worker/closethegap-proxy.js).');
  }
  throw new Error('HTTP '+lastStatus+' su entrambi i proxy ('+path.split('?')[0]+'). Aggiorna il codice del Worker: vedi worker/closethegap-proxy.js.');
}

var ICU_NATIVE_CP = null; // {eftp, wPrime, pMax, date} - dal sportInfo piu' recente
var icuNativeLastRawSample = null; // ultima attivita' grezza ricevuta, per debug
var ICU_ZONE_DEFS = null; // {power:{count,names,boundaries}, hr:{...}} dalle impostazioni ICU

/* Le impostazioni zone dell'atleta su Intervals.icu.
   PERCHÉ SERVE: icu_zone_times arriva con 8 valori per la potenza e 7
   per la FC, mentre il modello interno dell'app ne ha 7 e 5. Mapparli
   per indice sfalsa completamente i grafici di distribuzione. Qui si
   leggono le definizioni vere, così le etichette corrispondono ai dati.
   La struttura esatta non è documentata pubblicamente, quindi il
   parsing è difensivo e registra cosa ha trovato per la diagnostica. */
var icuAthleteRawSample = null;

async function syncICUZoneDefs() {
  var resp = await icuFetch('/athlete');
  var ath = await resp.json();
  icuAthleteRawSample = ath;
  var settings = ath && (ath.sportSettings || ath.sport_settings);
  if (!Array.isArray(settings)) return null;
  var ride = settings.find(function(s){
    var types = s.types || s.sportTypes || [];
    return (Array.isArray(types) && types.indexOf('Ride')>=0) || s.type==='Ride' || s.id==='Ride';
  }) || settings[0];
  if (!ride) return null;

  function grab(obj, keys) {
    for (var i=0;i<keys.length;i++) if (Array.isArray(obj[keys[i]])) return obj[keys[i]];
    return null;
  }
  var pz = grab(ride, ['power_zones','powerZones']);
  var pn = grab(ride, ['power_zone_names','powerZoneNames']);
  var hz = grab(ride, ['hr_zones','hrZones']);
  var hn = grab(ride, ['hr_zone_names','hrZoneNames']);

  ICU_ZONE_DEFS = {
    power: pz ? {bounds:pz, names:pn, ftp: ride.ftp||ride.icu_ftp||null} : null,
    hr:    hz ? {bounds:hz, names:hn, lthr: ride.lthr||ride.threshold_hr||null} : null
  };
  return ICU_ZONE_DEFS;
}

/* Etichette per una serie di tempi-in-zona di lunghezza arbitraria.
   Se conosciamo le definizioni ICU le usiamo (con i watt/bpm reali),
   altrimenti etichettiamo Z1..Zn senza inventare intervalli. */
/* I bound delle zone su Intervals.icu possono essere PERCENTUALI della
   soglia oppure valori ASSOLUTI (watt / bpm), e la risposta non lo
   dichiara. Vanno quindi dedotti, con prudenza.

   BUG CORRETTO: la versione precedente considerava percentuale ogni
   valore <= 200. Le zone cardiache assolute (es. 145, 160, 172, 180,
   190 bpm) rientrano tutte in quella soglia, quindi venivano
   moltiplicate: 145 diventava 145x180/100 = 261 bpm. Da qui i valori
   assurdi nel grafico Distribuzione zona HR.

   Discriminante usato: le percentuali di soglia partono in basso
   (la cima della Z1 sta intorno al 55-70%), mentre i valori assoluti
   partono gia' alti (oltre 100 bpm o 150 W). Se il bound piu' basso e'
   sotto 90, sono percentuali. In caso di risultato implausibile si
   preferisce non mostrare alcun intervallo piuttosto che mostrarne uno
   sbagliato. */
/* I confini di zona restituiti da Intervals.icu possono essere valori
   ASSOLUTI (watt, bpm) oppure PERCENTUALI della soglia. Distinguerli con
   una soglia fissa e' fragile: un confine assoluto basso e uno
   percentuale alto ricadono nello stesso intervallo, e sbagliando si
   ottengono zone cardiache senza senso (es. 216 bpm).

   Criterio piu' solido: ogni sistema di zone e' ANCORATO alla soglia,
   quindi in quello giusto un confine cade praticamente su di essa
   (FTP per la potenza, LTHR per la FC). Si provano entrambe le letture
   e si tiene quella in cui un confine si avvicina di piu' al
   riferimento, scartando quelle fisiologicamente impossibili. */
function detectZoneUnit(bounds, ref, ceiling) {
  var nums = (bounds||[]).filter(function(v){ return typeof v === 'number' && isFinite(v); });
  if (!nums.length || !ref) return null;

  function score(vals) {
    var mx = Math.max.apply(null, vals);
    if (ceiling && mx > ceiling) return Infinity;      // impossibile
    var best = Infinity;
    vals.forEach(function(v){ best = Math.min(best, Math.abs(v - ref)); });
    return best / ref;                                  // errore relativo
  }
  var asAbs = nums.slice();
  var asPct = nums.map(function(v){ return v * ref / 100; });
  var sAbs = score(asAbs), sPct = score(asPct);
  if (sAbs === Infinity && sPct === Infinity) return null;
  return sPct < sAbs ? 'percent' : 'absolute';
}

function zoneLabelsFor(count, kind) {
  var defs = ICU_ZONE_DEFS && ICU_ZONE_DEFS[kind];
  var out = [];
  var ref = defs ? (kind==='power' ? (defs.ftp||FTP) : (defs.lthr||LTHR)) : null;
  // limite di plausibilita': oltre questo il valore e' certamente sbagliato
  var ceiling = kind==='power' ? (FTP||300)*4 : Math.max(HR_MAX||200, 210) + 15;
  var unit = defs && defs.bounds ? detectZoneUnit(defs.bounds, ref, ceiling) : null;

  for (var i=0;i<count;i++) {
    var name = defs && defs.names && defs.names[i] ? defs.names[i] : 'Z'+(i+1);
    var range = null;
    if (defs && defs.bounds && unit && ref) {
      var hi = defs.bounds[i], lo = i===0 ? 0 : defs.bounds[i-1];
      if (typeof hi === 'number') {
        var conv = function(v){ return v===0 ? 0 : Math.round(unit==='percent' ? v*ref/100 : v); };
        var hiAbs = conv(hi), loAbs = conv(lo);
        if (hiAbs <= ceiling && hiAbs > loAbs) {
          range = loAbs+'\u2013'+hiAbs+(kind==='power'?'W':'bpm');
        }
      }
    }
    out.push({name:name, range:range});
  }
  return out;
}

var ICU_ACTIVITY_FIELDS = [
  'id','start_date_local','name','type','distance','moving_time',
  'icu_training_load','training_load',
  'icu_average_watts','average_watts','icu_weighted_avg_watts','icu_normalized_watts',
  'icu_intensity','intensity',
  'average_heartrate','max_heartrate','calories',
  // varianti candidate per le metriche native - vedi avviso sopra
  'icu_variability_index','variability_index',
  'icu_power_hr','power_hr','icu_power_hr_z2','power_hr_z2',
  'icu_trimp','trimp',
  'icu_max_wbal_depletion','max_wbal_depletion',
  // tempo per zona calcolato da ICU sullo stream reale: serve per una
  // distribuzione zone corretta (vedi nota in charts.js:renderZoneDist)
  'icu_zone_times','icu_hr_zone_times'
].join(',');

/* Trova l'attività locale corrispondente a un record ICU (stesso
   matching data+distanza già usato in syncIntervals, per non dipendere
   dallo schema di id di Intervals.icu). */
function findLocalMatch(icuDate, icuDistM) {
  return activities.find(function(a) {
    return a.date === icuDate && Math.abs((a.dist||0) - (icuDistM||0)) < 3000;
  });
}

function pick(obj, keys) {
  for (var i=0;i<keys.length;i++) { if (obj[keys[i]]!=null) return obj[keys[i]]; }
  return null;
}

/* ICU può restituire i tempi per zona come array di secondi
   ([1200, 3400, ...]) oppure come array di oggetti ([{id:'Z1',secs:1200},...]).
   Non essendo certo quale delle due arrivi, gestiamo entrambe. */
function normalizeZoneTimes(raw) {
  if (!Array.isArray(raw) || !raw.length) return null;
  if (typeof raw[0] === 'number') return raw;
  if (typeof raw[0] === 'object') {
    return raw.map(function(z){ return z.secs!=null ? z.secs : (z.time!=null ? z.time : 0); });
  }
  return null;
}

/* Scarica le attività nel range con i campi nativi e li fonde nel
   dataset locale `activities`. Non sovrascrive np/avg_watts/tss se già
   presenti da Garmin (quelli restano la fonte primaria per quei campi,
   come da priorità storica del progetto) - aggiunge SOLO i campi nativi
   che prima non avevamo modo di calcolare con la stessa affidabilità. */
async function syncICUNativeMetrics(daysBack) {
  var td = today();
  var from = HISTORY_START;   // storico completo, non solo la stagione in corso
  var resp = await icuFetch('/activities?oldest=' + from + '&newest=' + td + '&fields=' + encodeURIComponent(ICU_ACTIVITY_FIELDS));
  if (!resp.ok) throw new Error('ICU activities HTTP ' + resp.status);
  var icuActs = await resp.json();
  if (!Array.isArray(icuActs)) throw new Error('Risposta inattesa da /activities (non è un array)');

  var matched = 0, unmatched = 0;
  icuActs.forEach(function(ia) {
    if (icuActs.indexOf(ia)===0) icuNativeLastRawSample = ia; // debug: prima attività grezza
    if (!ia.start_date_local) return;
    var date = ia.start_date_local.slice(0,10);
    var dist = Math.round(ia.distance || 0);
    var local = findLocalMatch(date, dist);
    if (!local) { unmatched++; return; }

    var vi = pick(ia, ['icu_variability_index','variability_index']);
    /* L'Efficiency Factor NON è esposto da Intervals.icu (verificato con
       la diagnostica): lo calcoliamo noi come NP / FC media, che è la
       definizione standard. */
    var npForEf = pick(ia, ['icu_weighted_avg_watts','icu_normalized_watts']);
    var hrForEf = ia.average_heartrate;
    var ef = (npForEf && hrForEf) ? parseFloat((npForEf/hrForEf).toFixed(3)) : null;
    var decoupling = pick(ia, ['icu_power_hr','power_hr']);
    var decouplingZ2 = pick(ia, ['icu_power_hr_z2','power_hr_z2']);
    var trimp = pick(ia, ['icu_trimp','trimp']);
    var wbalDepletion = pick(ia, ['icu_max_wbal_depletion','max_wbal_depletion']);

    if (vi!=null) local.icu_vi = vi;
    if (ef!=null) local.icu_ef = ef;
    if (decoupling!=null) local.icu_decoupling = decoupling;
    if (decouplingZ2!=null) local.icu_decoupling_z2 = decouplingZ2;
    if (trimp!=null) local.icu_trimp = trimp;
    if (wbalDepletion!=null) local.icu_wbal_depletion_kj = Math.abs(wbalDepletion) > 1000 ? wbalDepletion/1000 : wbalDepletion; // normalizza J->kJ se serve
    /* Tempo per zona: ICU può restituire un array di secondi oppure un
       array di oggetti {id/zone, secs}. Normalizziamo in array di secondi. */
    if (ia.icu_zone_times) local.icu_zone_times = normalizeZoneTimes(ia.icu_zone_times);
    if (ia.icu_hr_zone_times) local.icu_hr_zone_times = normalizeZoneTimes(ia.icu_hr_zone_times);
    /* Salva l'id VERO di Intervals.icu. Senza questo, un'attività
       abbinata per data+distanza conservava il proprio id d'origine
       (es. quello Strava dei dati seed), e passarlo agli endpoint
       /activity/{id}/... faceva rispondere 422. */
    if (ia.id != null) local.icu_id = ia.id;
    local.icu_native_synced = true;
    matched++;
  });
  return { matched: matched, unmatched: unmatched, total: icuActs.length };
}

/* Legge CP/W'/Pmax stimati NATIVAMENTE da Intervals.icu (modello Morton
   3-parametri), che vive dentro il campo sportInfo dei record di
   wellness. Sostituisce la nostra regressione lineare fatta in casa
   quando disponibile. */
async function syncICUNativeCP() {
  var td = today();
  /* Finestra mobile di 120 giorni e non SEASON_START: a inizio stagione
     (novembre) SEASON_START e' a pochi giorni da oggi e potrebbe non
     contenere nessun record con il modello CP. */
  var from = addDays(td, -120);
  var resp = await icuFetch('/wellness?oldest=' + from + '&newest=' + td);
  if (!resp.ok) throw new Error('ICU wellness HTTP ' + resp.status);
  var records = await resp.json();
  if (!Array.isArray(records) || !records.length) return null;
  for (var i = records.length-1; i>=0; i--) {
    var r = records[i];
    if (r.sportInfo && r.sportInfo.length) {
      var ride = r.sportInfo.find(function(s){ return s.type==='Ride'; });
      if (ride && (ride.eftp || ride.wPrime || ride.pMax)) {
        ICU_NATIVE_CP = { eftp: ride.eftp, wPrime: ride.wPrime, pMax: ride.pMax, date: r.id };
        return ICU_NATIVE_CP;
      }
    }
  }
  return null;
}

/* Curva di potenza reale dell'atleta.
   Sostituisce i bestEfforts scritti a mano in config.js, che erano
   valori statici e non verificati pur essendo etichettati come "reali"
   nei grafici. La forma della risposta non è documentata pubblicamente,
   quindi il parsing prova più strutture plausibili e registra cosa ha
   trovato per la diagnostica. */
var icuPowerCurveRawSample = null;
var BEST_EFFORTS_SOURCE = 'hardcoded'; // 'icu' quando arrivano dati veri

function normalizePowerCurve(raw) {
  icuPowerCurveRawSample = raw;
  var pts = null;

  function fromArrays(o) {
    var secs = o.secs || o.durations || o.x || o.time;
    var watts = o.watts || o.values || o.y || o.power;
    if (Array.isArray(secs) && Array.isArray(watts) && secs.length === watts.length) {
      return secs.map(function(s,i){ return {secs:s, watts:watts[i]}; });
    }
    return null;
  }
  function fromObjects(arr) {
    if (!Array.isArray(arr) || !arr.length) return null;
    var p = arr.find(function(x){ return x && typeof x === 'object'; });
    if (!p) return null;
    /* I valori devono essere NUMERI. Senza questo controllo un oggetto
       curva del tipo {secs:[...], watts:[...]} veniva scambiato per un
       punto: le chiavi ci sono, ma contengono array. Il falso positivo
       impediva poi al ramo corretto di entrare in funzione. */
    var isNum = function(k){ return typeof p[k] === 'number'; };
    var sk = ['secs','duration','seconds','t'].find(isNum);
    var wk = ['watts','value','power','y'].find(isNum);
    if (!sk || !wk) return null;
    return arr.filter(function(x){ return x && typeof x[sk]==='number' && typeof x[wk]==='number'; })
              .map(function(x){ return {secs:x[sk], watts:x[wk]}; });
  }

  if (Array.isArray(raw)) {
    pts = fromObjects(raw);
    if (!pts) { // può essere un array di curve: prendiamo la prima utilizzabile
      for (var i=0;i<raw.length && !pts;i++) {
        if (raw[i] && typeof raw[i]==='object') pts = fromArrays(raw[i]) || fromObjects(raw[i].list || raw[i].points || []);
      }
    }
  } else if (raw && typeof raw === 'object') {
    /* Struttura osservata su Intervals.icu: {list:[...], activities:[...]}.
       `list` non è un elenco di punti ma di CURVE, ognuna con i propri
       array di durate e watt: va quindi ispezionato elemento per
       elemento, non trattato come lista di punti. */
    pts = fromArrays(raw) || fromObjects(raw.list || raw.points || raw.curve || []);
    if (!pts && Array.isArray(raw.list)) {
      for (var j=0;j<raw.list.length && !pts;j++) {
        var c = raw.list[j];
        if (c && typeof c === 'object') {
          pts = fromArrays(c) || fromObjects(c.list || c.points || c.curve || []);
        }
      }
    }
  }
  if (!pts || !pts.length) return null;

  // Tiene solo le durate che l'app usa nei grafici
  /* 1s e 3min aggiunti: servono ai riquadri dei best effort accanto
     alla curva di potenza. */
  var wanted = [1,5,15,30,60,120,180,300,480,600,1200,1800,3600];
  var labelFor = function(s){ return s<60 ? s+'s' : s<3600 ? Math.round(s/60)+'min' : '1h'; };
  var out = [];
  wanted.forEach(function(target){
    var closest = pts.reduce(function(b,p){
      return (!b || Math.abs(p.secs-target) < Math.abs(b.secs-target)) ? p : b;
    }, null);
    // accetta solo se davvero vicino alla durata cercata
    if (closest && Math.abs(closest.secs-target) <= Math.max(2, target*0.06) && closest.watts>0) {
      out.push({label:labelFor(target), secs:target, watts:Math.round(closest.watts)});
    }
  });
  return out.length >= 4 ? out : null;
}

var bestEffortsSeason = null;   // record della stagione in corso
var bestEffortsAllTime = null;  // record assoluti

/* Due curve: quella della stagione in corso e quella di sempre.
   Servono per capire se un valore e' un record personale o solo il
   massimo di un anno in cui non hai ancora fatto quello sforzo. */
async function syncICUPowerCurve() {
  /* IL PARAMETRO curves NON ACCETTA DATE.
     Prende una lista di specifiche temporali (es. "1y,42d,all"). La
     versione precedente passava oldest/newest, che venivano
     semplicemente ignorati: entrambe le chiamate restituivano la curva
     ASSOLUTA, e la colonna "stagione" mostrava quindi i record di
     sempre. Ora si chiedono le due curve in una sola richiesta,
     esprimendo la stagione come numero di giorni trascorsi. */
  var sb = seasonBounds(seasonOf(today()));
  var seasonDays = Math.max(1, Math.round((new Date(today()+'T12:00') - new Date(sb.from+'T12:00')) / 86400000));
  var out = 0;
  try {
    var resp = await icuFetch('/power-curves.json?type=Ride&curves=' + seasonDays + 'd,all');
    var raw = await resp.json();
    icuPowerCurveRawSample = raw;
    var curves = extractAllCurves(raw);
    if (curves.length >= 2) {
      /* Quale delle due e' la stagione? Non ci si affida all'ordine:
         per definizione la curva di stagione non puo' superare quella
         assoluta a NESSUNA durata, quindi l'assegnazione si verifica
         sui dati. */
      var pair = assignSeasonAndAllTime(curves[0], curves[1]);
      if (pair) {
        bestEffortsSeason = pair.season;
        bestEffortsAllTime = pair.allTime;
        bestEfforts = pair.allTime;
        BEST_EFFORTS_SOURCE = 'icu';
        out = pair.allTime.length;
      }
    } else if (curves.length === 1) {
      // una sola curva: e' l'assoluta, la stagione resta non disponibile
      bestEffortsAllTime = curves[0];
      bestEfforts = curves[0];
      bestEffortsSeason = null;
      BEST_EFFORTS_SOURCE = 'icu';
      out = curves[0].length;
    }
  } catch (e) {
    console.warn('Curve di potenza non disponibili:', e.message);
  }
  return out;
}

/* Estrae TUTTE le curve presenti nella risposta, non solo la prima. */
function extractAllCurves(raw) {
  var out = [];
  function tryOne(o) {
    var c = normalizePowerCurve(o);
    if (c && c.length >= 4) out.push(c);
  }
  if (Array.isArray(raw)) raw.forEach(tryOne);
  else if (raw && typeof raw === 'object') {
    if (Array.isArray(raw.list)) raw.list.forEach(tryOne);
    else tryOne(raw);
  }
  return out;
}

/* La curva di stagione non puo' essere superiore all'assoluta a nessuna
   durata: e' un sottoinsieme dello stesso storico. Si usa questa
   proprieta' per capire quale sia quale, e per accorgersi se i dati non
   tornano invece di mostrare numeri sbagliati. */
function assignSeasonAndAllTime(a, b) {
  function dominates(x, y) {           // x >= y ovunque (con tolleranza)
    var checked = 0, ok = 0;
    x.forEach(function(px){
      var py = y.find(function(q){ return q.secs === px.secs; });
      if (!py) return;
      checked++;
      if (px.watts >= py.watts - 1) ok++;
    });
    return checked >= 3 && ok === checked;
  }
  if (dominates(a, b)) return {allTime: a, season: b};
  if (dominates(b, a)) return {allTime: b, season: a};
  /* Nessuna domina l'altra: i dati non sono coerenti con la definizione.
     Meglio mostrare solo l'assoluta che presentare come "stagione" una
     curva di cui non sappiamo la provenienza. */
  console.warn('Curve di potenza: impossibile distinguere stagione e assoluta, mostro solo l\'assoluta.');
  return {allTime: a, season: null};
}
var icuLastStreamShape = null; // diagnostica: cosa e' realmente arrivato dall'API

async function fetchICUActivityStreams(activityId, types) {
  /* BUG CORRETTO (HTTP 422): chiedere un tipo di stream inesistente fa
     rifiutare a Intervals.icu l'INTERA richiesta. La diagnostica
     inviava sia "heartrate" sia "heart_rate" per sicurezza, e proprio
     quel doppione faceva fallire tutto con 422.
     Strategia ora: si chiede un insieme conservativo di nomi validi;
     se comunque arriva un 422 si ritenta SENZA il parametro types,
     lasciando che ICU restituisca tutti gli stream disponibili. */
  var resp;
  var requested = types || ['time','watts','heartrate','altitude','distance','latlng'];
  try {
    resp = await icuFetch('/activity/' + activityId + '/streams.json?types=' + encodeURIComponent(requested.join(',')));
  } catch (e) {
    if (String(e.message).indexOf('422') < 0) throw e;
    console.info('Stream: 422 con types espliciti, ritento senza filtro.');
    resp = await icuFetch('/activity/' + activityId + '/streams.json');
  }
  var raw = await resp.json();
  var out = {};
  var rawEntryTypes = [];
  /* Il formato della risposta non è garantito: può essere un array di
     {type, data} (caso normale) oppure un oggetto con chiavi per tipo.

     BUG CORRETTO — VOCI DUPLICATE: assegnando out[s.type] = s.data una
     seconda voce con lo STESSO type sovrascriveva silenziosamente la
     prima. Sui dati reali lo stream "latlng" arriva come due voci
     distinte (latitudini e longitudini): ne sopravviveva una sola, e la
     mappa risultava fatta di sole latitudini. Ora i duplicati vengono
     conservati come latlng, latlng_2, ... */
  function put(type, data) {
    var key = type;
    var n = 2;
    while (out[key] !== undefined) { key = type + '_' + n; n++; }
    out[key] = data;
  }
  var rawEntryShapes = {};
  if (Array.isArray(raw)) {
    raw.forEach(function(s) {
      if (!s || !s.type) return;
      rawEntryTypes.push(s.type);
      /* Registra TUTTE le chiavi della voce grezza: se la longitudine
         non arriva come voce separata, deve trovarsi in un altro campo
         della stessa voce "latlng". Questo serve a scoprirlo senza
         doverlo indovinare. */
      rawEntryShapes[s.type] = Object.keys(s).map(function(k){
        var v = s[k];
        return k + ':' + (Array.isArray(v) ? 'array['+v.length+'] primo=' + JSON.stringify(v[0])
                                           : (typeof v === 'object' && v !== null ? 'object' : JSON.stringify(v)));
      });
      if (Array.isArray(s.data)) put(s.type, s.data);
      else if (Array.isArray(s.values)) put(s.type, s.values);
      // se la voce contiene ALTRI array oltre a data, conservali
      Object.keys(s).forEach(function(k){
        if (k!=='data' && k!=='values' && Array.isArray(s[k]) && s[k].length>10) put(s.type+'__'+k, s[k]);
      });
    });
  } else if (raw && typeof raw === 'object') {
    Object.keys(raw).forEach(function(k) {
      var v = raw[k];
      rawEntryTypes.push(k);
      if (Array.isArray(v)) put(k, v);
      else if (v && Array.isArray(v.data)) put(k, v.data);
    });
  }
  /* Normalizza i nomi alternativi della frequenza cardiaca. */
  if (!out.heartrate && out.heart_rate) out.heartrate = out.heart_rate;
  if (!out.heart_rate && out.heartrate) out.heart_rate = out.heartrate;
  icuLastStreamShape = {
    responseType: Array.isArray(raw) ? 'array' : typeof raw,
    rawEntryTypes: rawEntryTypes,
    duplicateTypes: rawEntryTypes.filter(function(t,i){ return rawEntryTypes.indexOf(t) !== i; }),
    rawEntryShapes: rawEntryShapes,
    typesReceived: Object.keys(out),
    sampleLatlng: out.latlng ? JSON.stringify(out.latlng.slice(0,2)) : null,
    hasLatLngSeparate: !!(out.lat && out.lng)
  };
  console.debug('Stream ricevuti per attivita ' + activityId + ':', icuLastStreamShape);
  return out;
}

/* Dati nativi di decoupling Pw:Hr per una singola attività (il grafico
   che alimenta la "Decoupling Chart" di Intervals.icu). */
async function fetchICUPowerVsHR(activityId) {
  var resp = await icuFetch('/activity/' + activityId + '/power-vs-hr.json');
  if (!resp.ok) throw new Error('ICU power-vs-hr HTTP ' + resp.status);
  return await resp.json();
}

/* Bottone "Sincronizza metriche avanzate" nella tab Analisi: tira giù
   in un colpo solo decoupling/W'bal/EF/VI/TRIMP nativi per tutto lo
   storico e il modello CP/W'/Pmax più recente. */
async function syncICUAdvanced(opts) {
  opts = opts || {};
  var silent = !!opts.silent;
  var el = document.getElementById('icu-advanced-status');
  if (el && !silent) { el.textContent = 'Sincronizzazione metriche avanzate...'; el.style.color = 'var(--tx3)'; }
  try {
    var res = await syncICUNativeMetrics(400);
    await syncICUNativeCP();
    try { await syncWellness(); } catch(we) { console.warn('Wellness non disponibile:', we.message); }
    try { await syncICUZoneDefs(); } catch(ze) { console.warn('Definizioni zone non disponibili:', ze.message); }
    try { await syncICUPowerCurve(); } catch(pe) { console.warn('Curva di potenza non disponibile:', pe.message); }
    try { await syncRaces(SEASON_START); } catch(re) { console.warn('Gare non disponibili:', re.message); }
    try { await syncPlannedHistory(60); } catch(pe) { console.warn('Storico pianificato non disponibile:', pe.message); }
    applyDataDrivenZones();
    if (el && !silent) {
      el.textContent = '✅ ' + res.matched + '/' + res.total + ' attività arricchite con metriche native'
        + (ICU_NATIVE_CP ? ' · CP nativo: ' + Math.round(ICU_NATIVE_CP.eftp) + 'W' : '');
      el.style.color = 'var(--grn)';
    }
    console.log('Esempio attività grezza ICU (per verificare i nomi dei campi):', icuNativeLastRawSample);
    makePlan();
    saveState();
    renderAnalytics();
    if (document.getElementById('page-plan').classList.contains('active')) renderPlanPage();
  } catch (e) {
    if (el && !silent) { el.textContent = '❌ ' + e.message; el.style.color = 'var(--red)'; }
    console.error('Sync metriche avanzate ICU:', e);
    if (silent) throw e;
  }
}
