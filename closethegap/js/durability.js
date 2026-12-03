/* ============================================================
   DURABILITY.JS
   Quanta potenza riesci ancora a esprimere DOPO molto lavoro
   accumulato (kJ), rispetto a quanto fai da fresco.

   COSA MISURA: per ogni uscita lunga, la migliore potenza media su 5'
   e 20' in finestre che iniziano solo dopo aver gia' speso 1500 o 2500
   kJ. Il confronto e' con il tuo best stagionale (o assoluto) della
   curva di potenza di Intervals.icu, cioe' con la capacita' "da fresco".

   COSA NON E' (leggere prima di fidarsi dei numeri):
     - e' un LIMITE INFERIORE, non una misura di capacita': se in
       un'uscita non hai mai provato a spingere forte dopo 2500 kJ, il
       valore e' basso senza che la durability lo sia. Per questo si
       riporta il migliore fra tutte le uscite analizzate, non la media;
     - le soglie 1500 e 2500 kJ sono una scelta di comodo, non valori
       validati: cambiandole cambia il numero;
     - e' un'analisi descrittiva su un solo atleta: serve a vedere se
       il rapporto migliora da una stagione all'altra, non a diagnosticare;
     - assume stream a 1 Hz (un campione al secondo), come il resto
       dell'app (vedi bestMeanPowers in activity-detail.js).

   Il recupero degli stream costa una richiesta per uscita, quindi NON
   parte da solo: si lancia dal bottone e i risultati restano in cache.
   ============================================================ */

var DURABILITY_KEY = 'ctg_durability_v1';
var DURABILITY_KJ_LEVELS = [0, 1500, 2500];     // kJ gia' spesi prima della finestra
var DURABILITY_DURS = [300, 1200];              // 5' e 20'
var DURABILITY_WINDOW_DAYS = 180;               // finestra mobile, non la sola stagione
var DURABILITY_MIN_RIDE_SECS = 9000;            // solo uscite >= 2h30
var DURABILITY_MAX_RIDES_PER_RUN = 8;           // tetto di richieste per esecuzione
var durabilityCache = {};                       // icuId -> {date, kj, res}

function loadDurabilityCache() {
  try { durabilityCache = JSON.parse(localStorage.getItem(DURABILITY_KEY) || '{}') || {}; }
  catch (e) { durabilityCache = {}; }
  return durabilityCache;
}
function saveDurabilityCache() {
  try { localStorage.setItem(DURABILITY_KEY, JSON.stringify(durabilityCache)); } catch (e) {}
}

/* Funzione pura. `watts`: array a 1 Hz. Restituisce
   { kj: totale, res: { '<livelloKJ>': { '<durata>': watt|null } } }.
   Una finestra conta solo se l'energia accumulata PRIMA del suo inizio
   e' almeno il livello richiesto, e se sta tutta dentro l'uscita. */
function durabilityFromWatts(watts, levelsKJ, durs, cp) {
  levelsKJ = levelsKJ || DURABILITY_KJ_LEVELS;
  durs = durs || DURABILITY_DURS;
  var n = (watts && watts.length) || 0;
  var out = { kj: 0, res: {}, hi: {} };
  if (!n) return out;

  /* Conta anche COME sono stati spesi i kJ: lo stesso lavoro sopra CP
     affatica molto piu' di quello a bassa intensita' (Spragg 2024,
     revisione sistematica 2025). `hi[L]` = kJ spesi sopra CP prima che
     l'accumulo raggiunga il livello L. */
  cp = cp || ((typeof FTP === 'number' && FTP > 0) ? FTP : 0);
  var pre = new Float64Array(n + 1), preHi = new Float64Array(n + 1);
  for (var i = 0; i < n; i++) {
    var w = watts[i] > 0 ? watts[i] : 0;
    pre[i + 1] = pre[i] + w;
    preHi[i + 1] = preHi[i] + (cp && w > cp ? w : 0);
  }
  out.kj = Math.round(pre[n] / 1000);

  levelsKJ.forEach(function (L) {
    var row = {};
    // primo istante in cui l'energia accumulata raggiunge il livello
    var startIdx = -1;
    if (L <= 0) startIdx = 0;
    else {
      for (var k = 0; k <= n; k++) { if (pre[k] / 1000 >= L) { startIdx = k; break; } }
    }
    out.hi[L] = startIdx >= 0 ? Math.round(preHi[startIdx] / 1000) : null;
    durs.forEach(function (d) {
      var best = null;
      if (startIdx >= 0) {
        for (var s = startIdx; s + d <= n; s++) {
          var m = (pre[s + d] - pre[s]) / d;
          if (best === null || m > best) best = m;
        }
      }
      row[d] = best === null ? null : Math.round(best);
    });
    out.res[L] = row;
  });
  return out;
}

/* Uscite candidate: lunghe, recenti, con id Intervals.icu noto, non
   ancora in cache. Le piu' recenti per prime. */
function durabilityCandidates() {
  var td = today();
  var from = addDays(td, -DURABILITY_WINDOW_DAYS);
  return (activities || [])
    .filter(function (a) {
      return a.date >= from && a.date <= td && (a.dur || 0) >= DURABILITY_MIN_RIDE_SECS && icuIdOf(a);
    })
    .sort(function (a, b) { return b.date.localeCompare(a.date); });
}

/* Aggrega le uscite in cache dentro la finestra: per ogni livello e
   durata tiene il MIGLIOR valore (limite inferiore ottimistico, vedi
   intestazione) e l'uscita da cui viene. */
function durabilitySummary() {
  var td = today();
  var from = addDays(td, -DURABILITY_WINDOW_DAYS);
  var ids = Object.keys(durabilityCache).filter(function (id) {
    var c = durabilityCache[id]; return c && c.date >= from && c.date <= td;
  });
  var best = {};
  DURABILITY_KJ_LEVELS.forEach(function (L) {
    best[L] = {};
    DURABILITY_DURS.forEach(function (d) {
      var top = null;
      ids.forEach(function (id) {
        var c = durabilityCache[id];
        var v = c.res && c.res[L] ? c.res[L][d] : null;
        if (v != null && (top === null || v > top.watts)) top = { watts: v, date: c.date, hi: c.hi ? c.hi[L] : null };
      });
      best[L][d] = top;
    });
  });

  // riferimento "da fresco": curva stagionale se c'e', altrimenti assoluta
  function ref(secs) {
    var src = (typeof bestEffortsSeason !== 'undefined' && bestEffortsSeason && bestEffortsSeason.length)
      ? { list: bestEffortsSeason, label: 'stagionale' }
      : ((typeof bestEffortsAllTime !== 'undefined' && bestEffortsAllTime && bestEffortsAllTime.length)
          ? { list: bestEffortsAllTime, label: 'assoluto' } : null);
    if (!src) return null;
    var p = src.list.filter(function (e) { return e.secs === secs; })[0];
    return p ? { watts: p.watts, label: src.label } : null;
  }
  var refs = {};
  DURABILITY_DURS.forEach(function (d) { refs[d] = ref(d); });

  return { rides: ids.length, best: best, refs: refs,
           fromICU: (typeof BEST_EFFORTS_SOURCE !== 'undefined' && BEST_EFFORTS_SOURCE === 'icu') };
}

async function computeDurability(onProgress) {
  var cands = durabilityCandidates().filter(function (a) { return !durabilityFresh(icuIdOf(a)); })
    .slice(0, DURABILITY_MAX_RIDES_PER_RUN);
  var done = 0, failed = 0;
  for (var i = 0; i < cands.length; i++) {
    var a = cands[i], id = icuIdOf(a);
    try {
      var s = await fetchICUActivityStreams(id, ['watts']);
      var w = Array.isArray(s.watts) ? s.watts : null;
      if (!w || w.length < 600) { durabilityCache[id] = { date: a.date, kj: 0, res: {} }; }
      else {
        var r = durabilityFromWatts(w);
        durabilityCache[id] = { date: a.date, kj: r.kj, res: r.res, hi: r.hi };
      }
      done++;
    } catch (e) {
      failed++;
      console.warn('Durability: stream non disponibile per ' + id + ':', e.message);
    }
    saveDurabilityCache();
    if (onProgress) onProgress(i + 1, cands.length);
  }
  return { done: done, failed: failed, remaining: durabilityCandidates().filter(function (a) { return !durabilityFresh(icuIdOf(a)); }).length };
}

/* In cache e gia' con il dato "kJ sopra FTP" (le voci vecchie vengono rianalizzate). */
function durabilityFresh(id) { var c = durabilityCache[id]; return !!(c && (c.hi || c.kj === 0)); }

function durabilityLabel(secs) { return Math.round(secs / 60) + '\''; }

function renderDurability() {
  var el = document.getElementById('durability-render');
  if (!el) return;
  var sum = durabilitySummary();
  var cands = durabilityCandidates();
  var pending = cands.filter(function (a) { return !durabilityFresh(icuIdOf(a)); }).length;

  var html = '<div class="card"><div class="ct">Durability — potenza dopo lavoro accumulato</div>';
  if (!sum.rides) {
    html += '<div style="font-size:.7rem;color:var(--tx2);line-height:1.6;">Nessuna uscita analizzata. '+
      (cands.length ? cands.length + ' uscite lunghe (&ge;2h30) negli ultimi ' + DURABILITY_WINDOW_DAYS + ' giorni sono analizzabili.'
                    : 'Servono uscite di almeno 2h30 negli ultimi ' + DURABILITY_WINDOW_DAYS + ' giorni, sincronizzate da Intervals.icu.') +
      '</div>';
  } else {
    html += '<table style="width:100%;font-size:.72rem;border-collapse:collapse;"><tr style="color:var(--tx3);text-align:left;">'+
      '<th style="padding:4px 0;">Dopo</th>'+
      DURABILITY_DURS.map(function (d) { return '<th>' + durabilityLabel(d) + '</th>'; }).join('') + '</tr>';
    DURABILITY_KJ_LEVELS.forEach(function (L) {
      html += '<tr style="border-top:1px solid var(--br);"><td style="padding:5px 0;">' + (L ? L + ' kJ' : 'da fresco (in uscita)') + '</td>';
      DURABILITY_DURS.forEach(function (d) {
        var b = sum.best[L][d], r = sum.refs[d];
        if (!b) { html += '<td style="color:var(--tx3);">n/d</td>'; return; }
        var pct = r ? ' <span style="color:var(--tx3);">(' + Math.round(b.watts / r.watts * 100) + '%)</span>' : '';
        var hiTxt = (L && b.hi != null) ? '<br><span style="color:var(--tx3);font-size:.62rem;">' + b.hi + ' kJ sopra FTP prima</span>' : '';
        html += '<td><strong>' + b.watts + 'W</strong>' + pct + hiTxt + '</td>';
      });
      html += '</tr>';
    });
    html += '</table>';
    var refTxt = DURABILITY_DURS.map(function (d) {
      var r = sum.refs[d]; return r ? durabilityLabel(d) + ' ' + r.watts + 'W (' + r.label + ')' : null;
    }).filter(Boolean).join(' · ');
    html += '<div style="font-size:.64rem;color:var(--tx3);margin-top:8px;line-height:1.6;">'+
      'Percentuale rispetto al tuo best da fresco: ' + (refTxt || 'riferimento non disponibile (sincronizza la curva di potenza)') + '.<br>'+
      sum.rides + ' uscite analizzate (ultimi ' + DURABILITY_WINDOW_DAYS + ' giorni), si riporta il migliore valore per cella. '+
      'I "kJ sopra FTP" dicono quanto del lavoro accumulato era intenso: a parita\' di kJ, piu\' lavoro sopra soglia affatica di piu\'. Le uscite analizzate prima di questo aggiornamento vengono rianalizzate per avere il dato.</div>';
  }
  html += '<div style="font-size:.64rem;color:var(--yel);margin-top:8px;line-height:1.6;">'+
    'Limite inferiore, non una misura di capacita\': se dopo molti kJ non hai provato a spingere, il valore e\' basso senza che la durability lo sia. '+
    'Le soglie 1500/2500 kJ sono una convenzione, non valori validati.</div>';
  html += '<div style="display:flex;gap:8px;align-items:center;margin-top:10px;">'+
    '<button class="tb tb-acc" id="durability-btn" onclick="runDurability()"' + (pending ? '' : ' disabled') + '>'+
    (pending ? 'Analizza ' + Math.min(pending, DURABILITY_MAX_RIDES_PER_RUN) + ' uscite' : 'Tutto analizzato') + '</button>'+
    '<span id="durability-status" style="font-size:.65rem;color:var(--tx3);"></span></div></div>';
  el.innerHTML = html;
}

async function runDurability() {
  var st = document.getElementById('durability-status');
  var btn = document.getElementById('durability-btn');
  if (btn) btn.disabled = true;
  try {
    var r = await computeDurability(function (i, n) { if (st) st.textContent = 'uscita ' + i + '/' + n + '…'; });
    renderDurability();
    var st2 = document.getElementById('durability-status');
    if (st2) st2.textContent = r.done + ' analizzate' + (r.failed ? ', ' + r.failed + ' fallite' : '') +
      (r.remaining ? ' · ne restano ' + r.remaining + ': rilancia' : '');
  } catch (e) {
    if (st) st.textContent = 'Errore: ' + e.message;
    if (btn) btn.disabled = false;
  }
}
