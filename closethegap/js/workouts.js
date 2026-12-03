/* ============================================================
   WORKOUTS.JS
   Libreria di formati di allenamento, ognuno dimensionato sui TUOI
   CP/W'/Pmax reali. Sostituisce i due soli schemi ripetuti all'infinito
   della versione precedente.

   Riferimenti (con onestà sul livello di evidenza - vedi anche il
   messaggio in chat):

   - 30/15 di Rønnestad: 3 serie da 13x(30s on / 15s off). Studi di
     Rønnestad et al. (2015, e repliche successive) mostrano più tempo
     sopra il 90% del VO2max e miglioramenti superiori rispetto ai
     classici 4-5x5'. ATTENZIONE: le critiche metodologiche sono reali e
     documentate - nel confronto originale il gruppo 30/15 svolgeva più
     lavoro totale rispetto al gruppo 5x5', quindi parte del vantaggio
     può derivare dal volume e non dal formato; inoltre parte
     dell'effetto potrebbe essere un effetto-taper. È un formato valido,
     non una bacchetta magica.
   - Intervalli alternati "Bossi": 5x5' con oscillazione invece che a
     potenza costante. Bossi et al. hanno riportato VO2peak più alto e
     più tempo sopra il 90% VO2max rispetto a ripetute costanti.
   - Fast-start: partenza dura ~90s poi potenza leggermente più bassa.
     Rønnestad et al. su fondisti: più tempo sopra 90% VO2max senza
     essere percepito come più duro.
   - Durabilità / fatigue resistance: filone di ricerca recente
     (Maunder/Seiler 2021, Mateo-March 2022, e uno studio 2025 su
     amatori) - la capacità di mantenere potenza DOPO lavoro accumulato
     discrimina gli atleti più forti meglio dei valori "da fresco". Per
     una gran fondo è probabilmente il singolo concetto più rilevante.
     Nota: una revisione sistematica recente avverte che i kJ da soli
     non bastano come metrica di fatica, perché l'intensità del lavoro
     precedente conta molto - qui i kJ sono usati come target pratico,
     consapevoli del limite.
   - Over-under / criss-cross e Sweet Spot: pratica consolidata di
     scuola Coggan/Seiler, meno "nuovi" ma utili e time-efficient.
   - Lavoro di forza-resistenza a bassa cadenza: pratica diffusa,
     evidenza più debole e contrastata rispetto ai punti sopra - inserito
     con parsimonia, non come pilastro.
   ============================================================ */

/* Calcolo TSS uniforme da una lista di blocchi, via media alla quarta
   potenza (stessa logica della Normalized Power). Gestisce anche i
   micro-intervalli, dove il pattern on/off va pesato al suo interno e
   non appiattito su una media semplice. */
/* Calcolo del TSS di una sessione pianificata.

   LA MEDIA MOBILE A 30 SECONDI NON E' UN DETTAGLIO.
   La Normalized Power e' definita come media alla QUARTA POTENZA di una
   media mobile a 30 secondi, non della potenza istantanea. Una versione
   precedente elevava alla quarta l'intensita' di ogni blocco cosi'
   com'era: su sforzi brevissimi il risultato esplodeva, perche' 12
   secondi a ~285% del CP pesavano come se quella potenza fosse durata
   un blocco intero. Si ottenevano 137 TSS per 8 sprint da 12 secondi e
   247 TSS/h per una seduta di attacchi: valori impossibili.

   Qui la sessione viene espansa secondo per secondo, si applica la
   finestra mobile di 30 secondi e solo dopo la quarta potenza. E'
   piu' lavoro ma e' la definizione corretta, e rende confrontabili
   formati con durate molto diverse. */
function tssFromBlocks(blocks, CP) {
  var series = [];
  blocks.forEach(function (b) {
    var secs = Math.max(1, Math.round(b.d * 60));
    if (b.micro) {
      var onI = b.micro.onPct / 100, offI = b.micro.offPct / 100;
      var cycle = b.micro.onSec + b.micro.offSec;
      for (var t = 0; t < secs; t++) {
        series.push((t % cycle) < b.micro.onSec ? onI : offI);
      }
    } else {
      var i = ((b.lo + b.hi) / 2) / 100;
      for (var k = 0; k < secs; k++) series.push(i);
    }
  });
  if (!series.length) return 0;

  // media mobile a 30 secondi
  var W = 30, sum = 0, roll = [];
  for (var n = 0; n < series.length; n++) {
    sum += series[n];
    if (n >= W) sum -= series[n - W];
    roll.push(sum / Math.min(n + 1, W));
  }

  var p4 = roll.reduce(function (s, v) { return s + Math.pow(v, 4); }, 0) / roll.length;
  var normI = Math.pow(p4, 0.25);          // IF rispetto a CP
  var hours = series.length / 3600;
  return Math.round(hours * Math.pow(normI, 2) * 100);
}

function finishSession(date, week, name, type, blocks, CP, desc, tag) {
  var durMin = blocks.reduce(function(s,b){return s+b.d;},0);
  return {date:date, week:week, name:name, type:type, tss:tssFromBlocks(blocks,CP),
          durMin:Math.round(durMin), desc:desc, blocks:blocks, method:tag};
}

function wuBlock(CP, min) { return {z:1,l:'WU',lo:45,hi:60,d:min||15}; }
function cdBlock(CP, min) { return {z:1,l:'CD',lo:40,hi:55,d:min||10}; }

/* ---------- Isoeffort: target dalle ripetute gia' svolte ----------
   Negli studi di Rønnestad (2015, 2020) il 30/15 NON e' prescritto a una
   percentuale fissa: e' "la massima potenza media sostenibile per tutte
   le serie" (isoeffort). Odden et al. (2024) mostrano che i guadagni
   crescono con la frazione di VO2max tenuta nelle ripetute: l'esecuzione
   conta quanto il formato. Qui il target parte da una stima (MAP ~ CP +
   W'/5min, minimo 125% CP: la conversione in %CP e' un'interpretazione)
   e poi segue la potenza media REALE dei tratti "on" dell'ultima
   sessione, misurata dagli stream (vedi isoOnPower). */
var ISO_STORE_KEY = 'ctg_iso_v1';
var ISO_KEYS = {'ronnestad-3015': {on: 30, reps: 39}, 'ronnestad4020': {on: 40, reps: 30}, 'billat3030': {on: 30, reps: 24}};
var isoHistory = {};
function loadIsoHistory() {
  try { isoHistory = JSON.parse(localStorage.getItem(ISO_STORE_KEY) || '{}') || {}; } catch (e) { isoHistory = {}; }
  return isoHistory;
}
function saveIsoHistory() { try { localStorage.setItem(ISO_STORE_KEY, JSON.stringify(isoHistory)); } catch (e) {} }
/* Registra la potenza "on" misurata per un formato in una data. */
function recordIsoPower(method, date, watts) {
  if (!ISO_KEYS[method] || !(watts > 0)) return;
  var list = (isoHistory[method] || []).filter(function (x) { return x.date !== date; });
  list.push({date: date, w: Math.round(watts)});
  list.sort(function (a, b) { return a.date.localeCompare(b.date); });
  isoHistory[method] = list.slice(-12);
  saveIsoHistory();
}
/* Funzione pura: media dei migliori `n` tratti da `onSec` secondi non
   sovrapposti (stream a 1 Hz). Approssima la potenza "on" di una
   sessione a microintervalli senza conoscere l'istante di inizio. */
function isoOnPower(watts, onSec, n) {
  if (!watts || watts.length < onSec * n) return null;
  var len = watts.length, pre = new Float64Array(len + 1);
  for (var i = 0; i < len; i++) pre[i + 1] = pre[i] + (watts[i] > 0 ? watts[i] : 0);
  var means = [];
  for (var s = 0; s + onSec <= len; s++) means.push({s: s, m: (pre[s + onSec] - pre[s]) / onSec});
  means.sort(function (a, b) { return b.m - a.m; });
  var taken = [], used = new Uint8Array(len);
  for (var k = 0; k < means.length && taken.length < n; k++) {
    var st = means[k].s, ok = true;
    for (var t = st; t < st + onSec; t++) { if (used[t]) { ok = false; break; } }
    if (!ok) continue;
    for (var u = st; u < st + onSec; u++) used[u] = 1;
    taken.push(means[k].m);
  }
  if (taken.length < n) return null;
  return Math.round(taken.reduce(function (a, b) { return a + b; }, 0) / taken.length);
}
/* Target "on" per un formato isoeffort: ultima media reale (se degli
   ultimi 120 giorni) altrimenti la stima di partenza. Limitato a
   115-145% CP per non propagare letture anomale. */
function isoTarget(method, CP, Wp) {
  var start = Math.max(Math.round(CP + Wp / 300), Math.round(CP * 1.25));
  var list = isoHistory[method] || [];
  var last = list.length ? list[list.length - 1] : null;
  var recent = !!(last && last.date >= addDays(dateKey(new Date()), -120));
  var w = recent ? last.w : start;
  w = Math.max(Math.round(CP * 1.15), Math.min(Math.round(CP * 1.45), w));
  return {w: w, measured: recent, last: last};
}

/* ---------- 1. Rønnestad 30/15 (isoeffort) ----------
   3x13x(30s on / 15s off), 3' tra le serie, come nel protocollo
   originale. Recupero dei 15s attivo a ~60% CP (fonti secondarie: 50%
   della potenza di lavoro). */
function buildRonnestad3015(date, week, CP, Wp, pz, phase) {
  var it = isoTarget('ronnestad-3015', CP, Wp);
  var onPct = Math.round(it.w / CP * 100);
  var offPct = 60;
  var series = phase==='Affilatura' ? 2 : 3;
  var reps = 13;
  var seriesMin = reps*(30+15)/60; // 9.75'
  var blocks=[wuBlock(CP,15)];
  for (var s=0;s<series;s++){
    blocks.push({z:5,l:reps+'x30/15',lo:offPct,hi:onPct,d:seriesMin,
                 micro:{onSec:30,offSec:15,onPct:onPct,offPct:offPct}});
    if (s<series-1) blocks.push({z:1,l:'Rec',lo:40,hi:55,d:3});
  }
  blocks.push(cdBlock(CP,10));
  var desc = 'Rønnestad 30/15 ISOEFFORT: '+series+' serie da '+reps+'x(30s on / 15s a ~'+Math.round(CP*0.6)+'W), 3\' facili tra le serie. '+
    'La potenza "on" non e\' un valore fisso: e\' la massima media che riesci a tenere uguale in TUTTE le serie. '+
    (it.measured ? 'Riferimento: '+it.w+'W, la tua media reale dell\'ultima sessione ('+it.last.date.split('-').reverse().join('/')+'): prova a stare 3-5W sopra. '
                 : 'Riferimento di partenza: ~'+it.w+'W (stima). Dopo la prima sessione il riferimento diventa la tua media reale. ')+
    'Se l\'ultima serie cala di oltre il 5%, la prossima volta parti piu\' basso. '+
    'Evidenza alta: +8,7% VO2max e +12% potenza 40\' in 10 settimane contro 4x5\' (Rønnestad 2015, ciclisti ben allenati).';
  return finishSession(date,week,'Rønnestad '+series+'x13x30/15','z5',blocks,CP,desc,'ronnestad-3015');
}

/* ---------- 2. Intervalli a intensita' variabile (Bossi 2020) ----------
   6x5' con tre surge da 30s al 100% MAP dentro ogni ripetuta, il resto
   piu' basso. Bossi et al. 2020 (IJSPP): tempo >90% VO2max 410s contro
   286s della ripetuta costante. Funziona solo con surge AMPIE: con
   variazioni piccole (60/60 al 110/90%) Urianstad 2023 non ha trovato
   vantaggi. Dati acuti, nessun trial di allenamento sui ciclisti. */
function buildBossiAlternating(date, week, CP, Wp, pz, phase) {
  var high = Math.max(Math.round(CP + Wp/300), Math.round(CP*1.2));   // 100% MAP stimata
  var base = Math.max(Math.round(CP*0.95), high - 60);                 // surge ~+60W
  var hiP = Math.round(high/CP*100), baP = Math.round(base/CP*100);
  var reps = phase==='Affilatura'?4:6;
  var blocks=[wuBlock(CP,15)];
  for (var i=0;i<reps;i++){
    [[0.5,1],[1,0],[0.5,1],[1,0],[0.5,1],[1.5,0]].forEach(function (seg) {
      blocks.push(seg[1] ? {z:6,l:'Surge',lo:hiP-3,hi:hiP,d:seg[0]} : {z:5,l:'Base',lo:baP-3,hi:baP,d:seg[0]});
    });
    if (i<reps-1) blocks.push({z:1,l:'Rec',lo:40,hi:55,d:2.5});
  }
  blocks.push(cdBlock(CP,10));
  var desc = reps+'x5\' a intensita\' variabile (Bossi): in ogni ripetuta 3 surge da 30s a ~'+high+'W (100% MAP stimata) '+
    'separati da 60s a ~'+base+'W, chiusura di 90s a ~'+base+'W. Rec 2\'30" tra le ripetute. '+
    'Le surge devono essere davvero ampie (~60W sopra la base): con oscillazioni piccole il vantaggio sparisce. '+
    'Evidenza media: piu\' tempo vicino al VO2max nello studio acuto, nessun trial di allenamento.';
  return finishSession(date,week,'Variabili '+reps+"x5' (Bossi)",'z5',blocks,CP,desc,'bossi-alternating');
}

/* ---------- 3. Fast-start VO2max ----------
   90s duri in apertura, poi il resto della ripetuta leggermente più
   basso: sale prima il VO2 e ci resta più a lungo. */
function buildFastStartVO2(date, week, CP, Wp, pz, phase) {
  // partenza al ~100% MAP stimata (non oltre: 2' piu' forte non e' ripetibile)
  var startP = Math.min(Math.round(CP + Wp/120), Math.max(Math.round(CP + Wp/300), Math.round(CP*1.2)));
  var holdP  = Math.round(CP*1.06);
  var reps = phase==='Affilatura'?3:4;
  var blocks=[wuBlock(CP,15)];
  for (var i=0;i<reps;i++){
    blocks.push({z:6,l:'Start',lo:Math.round(startP/CP*100)-3,hi:Math.round(startP/CP*100),d:2});
    blocks.push({z:5,l:'Hold',lo:Math.round(holdP/CP*100)-3,hi:Math.round(holdP/CP*100),d:3});
    if (i<reps-1) blocks.push({z:1,l:'Rec',lo:40,hi:55,d:5});
  }
  blocks.push(cdBlock(CP,10));
  var desc = reps+'x5\' con partenza dura: primi 2\' a '+startP+'W, poi 3\' a '+holdP+'W. Rec 5\'. '+
             'Un fast-start da 1\' non basta (Miller 2023): serve 1\'30"-2\' (Rønnestad 2020-2022). '+
             'Il fast-start fa salire il VO2 prima, così si accumula più tempo vicino al massimo nella stessa ripetuta.';
  return finishSession(date,week,'Fast-start '+reps+"x5'",'z5',blocks,CP,desc,'fast-start');
}

/* ---------- 4. Over-Under (criss-cross) ----------
   Alterna appena sotto e appena sopra soglia: allena la capacità di
   tamponare/riciclare lattato mentre si continua a spingere. */
function buildOverUnder(date, week, CP, pz, phase) {
  var under = Math.round(CP*0.95), over = Math.round(CP*1.05);
  var sets = phase==='Affilatura'?2:3;
  var setMin = phase==='Picco Forma'?12:10;
  var blocks=[wuBlock(CP,15)];
  for (var i=0;i<sets;i++){
    blocks.push({z:4,l:'O/U '+setMin+"'",lo:Math.round(under/CP*100),hi:Math.round(over/CP*100),d:setMin,
                 micro:{onSec:120,offSec:180,onPct:Math.round(over/CP*100),offPct:Math.round(under/CP*100)}});
    if (i<sets-1) blocks.push({z:1,l:'Rec',lo:40,hi:55,d:5});
  }
  blocks.push(cdBlock(CP,10));
  var desc = sets+'x'+setMin+'\' over-under: alterna 3\' a '+under+'W (under) e 2\' a '+over+'W (over) senza pause dentro il blocco. Rec 5\' tra i blocchi. '+
             'Serve a gestire lo sforzo quando il ritmo cambia in continuazione - esattamente cosa succede in gruppo in gran fondo.';
  return finishSession(date,week,'Over-Under '+sets+'x'+setMin+"'",'z4',blocks,CP,desc,'over-under');
}

/* ---------- 5. Sweet Spot (88-94% CP) ----------
   Rapporto stimolo/fatica favorevole, buono per infrasettimanali corte. */
function buildSweetSpot(date, week, CP, pz, phase, maxMin) {
  var lo = Math.round(CP*0.88), hi = Math.round(CP*0.94);
  var reps = 3, repMin = 12;
  if (maxMin && maxMin<90) { reps=2; repMin=15; }
  var blocks=[wuBlock(CP,12)];
  for (var i=0;i<reps;i++){
    blocks.push({z:3,l:'SST',lo:88,hi:94,d:repMin});
    if (i<reps-1) blocks.push({z:1,l:'Rec',lo:40,hi:55,d:4});
  }
  blocks.push(cdBlock(CP,8));
  var desc = reps+'x'+repMin+'\' in sweet spot a '+lo+'-'+hi+'W (88-94% CP), rec 4\'. '+
             'Carico aerobico alto con recupero più rapido rispetto a lavori a soglia piena: adatto a una seduta infrasettimanale.';
  return finishSession(date,week,'Sweet Spot '+reps+'x'+repMin+"'",'z3',blocks,CP,desc,'sweet-spot');
}

/* ---------- 6. Ripetute di deplezione W' ----------
   Dimensionate per consumare una frazione target della TUA riserva
   anaerobica reale, con recuperi calcolati per ricaricarla solo in
   parte: allena la tolleranza a ripetuti attacchi sopra CP. */
function buildWprimeRepeats(date, week, CP, Wp, pz, phase) {
  var targetFrac = 0.6; // consuma il 60% di W' per ripetuta
  var p = Math.round(CP + Wp/180); // potenza sostenibile ~3min
  var repSec = Math.round(Wp*targetFrac/(p-CP));
  repSec = Math.max(45, Math.min(180, Math.round(repSec/15)*15));
  var reps = phase==='Affilatura'?4:6;
  var recMin = 3;
  var blocks=[wuBlock(CP,15)];
  for (var i=0;i<reps;i++){
    blocks.push({z:6,l:repSec+'s',lo:Math.round(p/CP*100)-3,hi:Math.round(p/CP*100),d:repSec/60});
    if (i<reps-1) blocks.push({z:1,l:'Rec',lo:40,hi:55,d:recMin});
  }
  blocks.push(cdBlock(CP,10));
  var desc = reps+'x'+repSec+'s a '+p+'W, rec '+recMin+'\'. '+
             'Durata calcolata per consumare circa il '+Math.round(targetFrac*100)+'% della tua W\' reale ('+Math.round(Wp/1000)+'kJ) a ogni ripetuta. '+
             'Simula gli strappi ripetuti: attacco, rientro, riattacco.';
  return finishSession(date,week,"W' repeats "+reps+'x'+repSec+'s','z6',blocks,CP,desc,'wprime-repeats');
}

/* ---------- 7. Forza-resistenza a bassa cadenza ----------
   Evidenza più debole degli altri formati: usato con parsimonia. */
function buildTorqueSession(date, week, CP, pz, phase) {
  var p = Math.round(CP*0.88);
  var reps = 4, repMin = 6;
  var blocks=[wuBlock(CP,15)];
  for (var i=0;i<reps;i++){
    blocks.push({z:3,l:'Torque',lo:82,hi:90,d:repMin});
    if (i<reps-1) blocks.push({z:1,l:'Rec',lo:40,hi:55,d:4});
  }
  blocks.push(cdBlock(CP,10));
  var desc = reps+'x'+repMin+'\' a '+p+'W tenendo 50-60 rpm (in salita o rapporto lungo), rec 4\' a cadenza libera. '+
             'Lavoro di tensione muscolare. Nota: in un trial di 12 settimane (Kristoffersen 2014) la bassa cadenza non ha dato effetti misurabili: '+
             'qui è solo varietà, non un pilastro. Salta se hai fastidi alle ginocchia.';
  return finishSession(date,week,'Forza-resistenza '+reps+'x'+repMin+"'",'z3',blocks,CP,desc,'torque');
}

/* ---------- 8. Durabilità / fatigue resistance (WEEKEND) ----------
   Il concetto più rilevante per una gran fondo: gli sforzi di qualità
   vengono messi DOPO aver accumulato lavoro, non da freschi. Target
   in kJ scalato sul tuo peso (~20 kJ/kg, in linea con i protocolli
   usati in letteratura). */
function buildDurabilitySession(date, week, CP, pz, phase) {
  var z2 = pz[1];
  var z2mid = Math.round((z2.lo+z2.hi)/2);
  var kjTarget = Math.round(WEIGHT_KG*20);
  var accumMin = Math.round(kjTarget*1000/z2mid/60);
  var effortP_lo = Math.round(CP*0.92), effortP_hi = Math.round(CP*1.0);
  var reps = phase==='Picco Forma'?2:2;
  var repMin = phase==='Picco Forma'?15:12;
  var blocks=[wuBlock(CP,15)];
  blocks.push({z:2,l:'Z2 accumulo',lo:55,hi:75,d:accumMin});
  for (var i=0;i<reps;i++){
    blocks.push({z:4,l:'Sforzo stanco',lo:92,hi:100,d:repMin});
    if (i<reps-1) blocks.push({z:1,l:'Rec',lo:40,hi:55,d:6});
  }
  blocks.push(cdBlock(CP,10));
  var desc = 'Sessione di DURABILITÀ: '+accumMin+'\' Z2 ('+z2.lo+'-'+z2.hi+'W) per accumulare ~'+kjTarget+' kJ, POI '+reps+'x'+repMin+'\' a '+effortP_lo+'-'+effortP_hi+'W da stanco, rec 6\'. '+
             'Il punto non è la potenza assoluta ma quanto riesci a tenerla con ~'+kjTarget+' kJ nelle gambe: è la situazione reale del finale di gran fondo. '+
             'Mangia 60-90g di carboidrati/ora durante l\'accumulo, altrimenti stai testando il digiuno e non la durabilità. '+
             'Annota la potenza media delle ripetute: confrontala nel tempo con le stesse ripetute fatte da fresco. '+
             'Evidenza bassa: che le ripetute da stanchi allenino la durability meglio di quelle da freschi è plausibile ma non dimostrato; '+
             'la forza in palestra ha prove migliori.';
  return finishSession(date,week,'Durabilità '+reps+'x'+repMin+"' post-"+kjTarget+'kJ','z4',blocks,CP,desc,'durability');
}

/* ---------- 9. Lungo Z2 + soglia (formato "classico" già esistente) ---------- */
function buildLongWithThreshold(date, week, CP, pz, phase) {
  var z2 = pz[1], z4 = pz[3];
  var totalMin = phase==='Affilatura'?150:175;
  var reps = phase==='Affilatura'?1:2;
  var repMin = phase==='Picco Forma'?18:15;
  var thresholdMin = reps*repMin + (reps-1)*5;
  var z2Min = Math.max(30, totalMin-15-15-thresholdMin);
  var blocks=[wuBlock(CP,15), {z:2,l:'Z2',lo:55,hi:75,d:Math.round(z2Min*0.6)}];
  for (var i=0;i<reps;i++){
    blocks.push({z:4,l:'Soglia',lo:92,hi:103,d:repMin});
    if (i<reps-1) blocks.push({z:1,l:'Rec',lo:40,hi:55,d:5});
  }
  blocks.push({z:2,l:'Z2',lo:55,hi:75,d:Math.round(z2Min*0.4)});
  blocks.push(cdBlock(CP,15));
  var desc = Math.round(totalMin/60*10)/10+'h totali: Z2 '+z2.lo+'-'+z2.hi+'W con '+reps+'x'+repMin+'\' a '+Math.round(CP*0.92)+'-'+Math.round(CP*1.03)+'W incorporati a metà uscita.';
  return finishSession(date,week,'Lungo + Soglia '+reps+'x'+repMin+"'",'z4',blocks,CP,desc,'long-threshold');
}

/* ---------- 10. Z2 semplice ---------- */
function buildZ2Simple(date, week, CP, pz, durMin, label) {
  var z2 = pz[1];
  var blocks=[wuBlock(CP,10), {z:2,l:'Z2',lo:55,hi:75,d:Math.max(20,durMin-20)}, cdBlock(CP,10)];
  var desc = Math.max(20,durMin-20)+'\' in Z2 a '+z2.lo+'-'+z2.hi+'W, cadenza libera. Sessione di volume aerobico: resta in zona, non trasformarla in un tempo.';
  return finishSession(date,week,label||'Z2 Aerobico','z2',blocks,CP,desc,'z2');
}

/* ============================================================
   FORMATI A RIPETUTE CLASSICHE
   Costruttore generico: invece di scrivere una funzione quasi identica
   per ogni schema (4x8, 4x4, 8x3...), qui si descrive lo schema e il
   codice lo trasforma in sessione. Aggiungerne uno nuovo costa una
   riga di configurazione.

   NOTA SULLA PRESCRIZIONE: negli studi di Seiler le ripetute NON erano
   a percentuale fissa, ma "alla massima intensita' media sostenibile
   per l'intera sessione". E' una differenza sostanziale: l'atleta si
   autoregola e l'ultima ripetuta deve essere completabile. Le
   percentuali qui sotto sono un punto di partenza, non un vincolo, e
   la descrizione lo dice esplicitamente.
   ============================================================ */
var INTERVAL_FORMATS = {
  seiler4x8: {
    name: "Seiler 4x8'", reps: 4, repMin: 8, recMin: 2, z: 4, lo: 92, hi: 100, type: 'z4',
    note: "Il formato con il miglior rapporto stimolo/fatica nello studio di Seiler et al. (2013): " +
          "su 35 ciclisti amatori in 7 settimane, il gruppo 4x8' guadagno' l'11.4% combinato fra VO2peak, " +
          "potenza al VO2peak e potenza a 4 mmol, contro il 5.6% del 4x16' e il 5.5% del 4x4'. " +
          "Attenzione: gruppi da 9 persone e atleti da ~6h/settimana, quindi il dato e' indicativo, non definitivo. " +
          "E' un lavoro AD ALTA INTENSITA' (~90% FC max, lattato ~10 mmol), non un lavoro a ritmo: nella settimana in cui c'e' " +
          "conta come seconda seduta intensa, e il giovedi' prima resta leggero."
  },
  seiler4x16: {
    name: "Seiler 4x16'", reps: 4, repMin: 16, recMin: 3, z: 3, lo: 84, hi: 92, type: 'z3',
    note: "Il braccio sub-soglia dello stesso studio: piu' volume a intensita' minore (~88% della FC di picco). " +
          "Ha prodotto guadagni inferiori al 4x8' ma con fatica percepita molto piu' bassa: utile quando " +
          "vuoi carico aerobico senza pagarlo nei giorni successivi."
  },
  norwegian4x4: {
    name: "4x4' VO2max", reps: 4, repMin: 4, recMin: 3, z: 5, lo: 103, hi: 112, type: 'z5',
    note: "Il classico protocollo norvegese (Helgerud 2007: corsa, soggetti moderatamente allenati). " +
          "In un ciclista ben allenato lascia meno tempo sopra il 90% del VO2max del 30/15: qui e' una variante, non il formato principale."
  },
  eight3: {
    name: "8x3'", reps: 8, repMin: 3, recMin: 3, z: 5, lo: 105, hi: 113, type: 'z5',
    note: "Volume alto vicino al VO2max frazionato in blocchi brevi: piu' tempo totale sopra il 90% del VO2max " +
          "rispetto a poche ripetute lunghe, con ogni singola ripetuta piu' gestibile."
  },
  fivex5fast: {
    name: "5x5' partenza veloce", reps: 5, repMin: 5, recMin: 3, z: 5, lo: 104, hi: 110, type: 'z5',
    fastStart: true,
    note: "Primi 2 minuti decisamente piu' duri, poi si assesta. Il VO2 sale prima e ci resta piu' a lungo, " +
          "a parita' di durata della ripetuta."
  }
};

function buildIntervalFormat(key, date, week, CP, Wp, pz, phase) {
  var f = INTERVAL_FORMATS[key];
  if (!f) return null;
  /* In affilatura e taper si riduce il numero di ripetute, non la
     loro intensita': si mantiene lo stimolo togliendo volume. */
  var reps = phase === 'Tapering Finale' ? Math.max(2, f.reps - 2)
           : phase === 'Affilatura'      ? Math.max(2, f.reps - 1)
           : f.reps;
  var loW = Math.round(CP * f.lo / 100), hiW = Math.round(CP * f.hi / 100);

  var blocks = [wuBlock(CP, 15)];
  for (var i = 0; i < reps; i++) {
    if (f.fastStart) {
      var startHi = Math.min(f.hi + 8, Math.round((CP + Wp / 120) / CP * 100));
      blocks.push({z: 6, l: 'Start', lo: f.hi, hi: startHi, d: 2});
      blocks.push({z: f.z, l: 'Hold', lo: f.lo, hi: f.hi, d: f.repMin - 2});
    } else {
      blocks.push({z: f.z, l: f.repMin + "'", lo: f.lo, hi: f.hi, d: f.repMin});
    }
    if (i < reps - 1) blocks.push({z: 1, l: 'Rec', lo: 40, hi: 55, d: f.recMin});
  }
  blocks.push(cdBlock(CP, 10));

  var title = f.fastStart
    ? reps + "x" + f.repMin + "' partenza veloce"
    : (key.indexOf('seiler') === 0 ? 'Seiler ' : '') + reps + 'x' + f.repMin + "'";
  var desc = 'WU 15\', poi ' + reps + 'x' + f.repMin + "' a " + loW + '-' + hiW + 'W (' +
    f.lo + '-' + f.hi + '% CP), rec ' + f.recMin + "' Z1, CD 10'. " +
    (f.fastStart ? 'Primi 2 minuti sopra il target, poi assestati: un fast-start piu\' corto (1\') non allunga il tempo vicino al VO2max. ' : '') +
    'Regolati per completare TUTTE le ripetute: se non arrivi in fondo all\'ultima, ' +
    'sei partito troppo forte. ' + f.note;
  return finishSession(date, week, title, f.type, blocks, CP, desc, key);
}

/* ---------- Microintervalli 40/20 (variante del 30/15, isoeffort) ----------
   Nessun trial di allenamento specifico sul 40/20 nei ciclisti:
   evidenza indiretta (Rønnestad & Hansen 2016, rapporto 2:1). */
function buildRonnestad4020(date, week, CP, Wp, pz, phase) {
  var it = isoTarget('ronnestad4020', CP, Wp);
  var w = it.measured ? it.w : Math.round(it.w * 0.97);
  var onPct = Math.round(w / CP * 100);
  var offPct = 60;
  var series = phase === 'Affilatura' ? 2 : 3;
  var reps = 10;
  var seriesMin = reps * (40 + 20) / 60; // 10'
  var blocks = [wuBlock(CP, 15)];
  for (var s = 0; s < series; s++) {
    blocks.push({z: 5, l: reps + 'x40/20', lo: offPct, hi: onPct, d: seriesMin,
                 micro: {onSec: 40, offSec: 20, onPct: onPct, offPct: offPct}});
    if (s < series - 1) blocks.push({z: 1, l: 'Rec', lo: 40, hi: 55, d: 3});
  }
  blocks.push(cdBlock(CP, 10));
  var desc = series + ' serie da ' + reps + 'x(40s on / 20s a ~' + Math.round(CP * 0.6) + 'W), 3\' facili fra le serie. ' +
    'Isoeffort come il 30/15: la potenza "on" e\' la massima media che tieni in tutte le serie' +
    (it.measured ? ' (ultima media reale ' + it.w + 'W). ' : ' (partenza ~' + w + 'W, stima). ') +
    'Tratti duri piu\' lunghi del 30/15 con recupero relativo minore. ' +
    'Evidenza indiretta: nessun trial di allenamento specifico su questo formato, si basa sui risultati del 30/15.';
  return finishSession(date, week, series + 'x' + reps + 'x40/20', 'z5', blocks, CP, desc, 'ronnestad4020');
}

/* ---------- Billat 30/30 (regressione del 30/15, fase Base) ----------
   Evidenza dalla corsa (Billat); nel ciclismo il 30/15 e' piu'
   documentato. Serve come ingresso ai microintervalli in Base. */
function buildBillat3030(date, week, CP, Wp, pz, phase) {
  var it = isoTarget('billat3030', CP, Wp);
  var onPct = Math.round(it.w / CP * 100), offPct = Math.round(onPct * 0.5);
  var series = 2, reps = 12;
  var blocks = [wuBlock(CP, 15)];
  for (var s = 0; s < series; s++) {
    blocks.push({z: 5, l: reps + 'x30/30', lo: offPct, hi: onPct, d: reps,
                 micro: {onSec: 30, offSec: 30, onPct: onPct, offPct: offPct}});
    if (s < series - 1) blocks.push({z: 1, l: 'Rec', lo: 40, hi: 55, d: 4});
  }
  blocks.push(cdBlock(CP, 10));
  var desc = series + ' serie da ' + reps + 'x(30s a ~' + it.w + 'W / 30s a ~' + Math.round(it.w * 0.5) + 'W), 4\' tra le serie. ' +
    'Versione piu\' morbida del 30/15 (recupero uguale al lavoro): introduce i microintervalli in fase Base. ' +
    'Evidenza bassa per il ciclismo (protocollo nato nella corsa).';
  return finishSession(date, week, 'Billat ' + series + 'x' + reps + 'x30/30', 'z5', blocks, CP, desc, 'billat3030');
}

/* ---------- Intervalli decrescenti (HIDIT) ----------
   Vaccari, Giovanelli, Lazzer 2020 (Eur J Appl Physiol): ripetute di
   durata decrescente a potenza costante, tempo >90% VO2max 312s contro
   ~180s di 3'/2' e 30/20. Dati SOLO acuti, su amatori; 2 soggetti su 12
   hanno risposto meglio ad altri formati. Durate e recuperi qui sono
   un adattamento (interpretazione), non il protocollo esatto. */
function buildHidit(date, week, CP, Wp, pz, phase) {
  var w = Math.round(CP * 1.15);
  var pct = Math.round(w / CP * 100);
  var series = phase === 'Affilatura' ? 1 : 2;
  var durs = [3, 2, 1.5, 1, 0.5];
  var blocks = [wuBlock(CP, 15)];
  for (var s = 0; s < series; s++) {
    durs.forEach(function (d, i) {
      blocks.push({z: 5, l: (d >= 1 ? d + "'" : '30s'), lo: pct - 3, hi: pct, d: d});
      if (i < durs.length - 1) blocks.push({z: 1, l: 'Rec', lo: 45, hi: 55, d: 1.5});
    });
    if (s < series - 1) blocks.push({z: 1, l: 'Rec', lo: 40, hi: 55, d: 4});
  }
  blocks.push(cdBlock(CP, 10));
  var desc = series + ' serie decrescenti 3\'-2\'-1\'30"-1\'-30" tutte a ~' + w + 'W, 1\'30" facili tra le ripetute, 4\' tra le serie. ' +
    'La potenza resta la stessa mentre le ripetute si accorciano: il VO2 resta alto anche quando la fatica cresce. ' +
    'Evidenza bassa: solo dati acuti (tempo vicino al VO2max), nessun trial di allenamento.';
  return finishSession(date, week, 'Decrescenti ' + series + 'x(3-2-1.5-1-0.5)', 'z5', blocks, CP, desc, 'hidit');
}

/* ---------- Sprint interval training (SIT) ----------
   4-6 x 30s all-out, rec 4'. Meta-analisi 2026 (78 studi) positiva sul
   VO2max, ma su popolazioni per lo piu' poco allenate: nei ciclisti
   allenati i risultati sono misti. Qui: tocco anaerobico a basso volume
   in Affilatura e Taper. Target "max" con floor al 150% CP. */
function buildSit30(date, week, CP, Wp, pz, phase) {
  var target = Math.round(predictedPower(30) || CP * 1.8);
  var reps = phase === 'Tapering Finale' ? 4 : 6;
  var hiP = Math.max(155, Math.round(target / CP * 100));
  var blocks = [wuBlock(CP, 20)];
  for (var i = 0; i < reps; i++) {
    blocks.push({z: 7, l: '30s max', lo: 150, hi: hiP, d: 0.5});
    if (i < reps - 1) blocks.push({z: 1, l: 'Rec', lo: 40, hi: 55, d: 4});
  }
  blocks.push(cdBlock(CP, 15));
  var desc = 'WU 20\' con 2-3 accelerazioni, poi ' + reps + 'x30s ALL-OUT (riferimento ~' + target + 'W, mai sotto ' + Math.round(CP * 1.5) + 'W), 4\' facilissimi tra uno e l\'altro. ' +
    'Volume minimo, stimolo massimo: tiene sveglio il sistema anaerobico senza fatica residua. ' +
    'Evidenza media, piu\' bassa sugli atleti allenati.';
  return finishSession(date, week, 'SIT ' + reps + 'x30s', 'z6', blocks, CP, desc, 'sit30');
}

/* ---------- Intensita' moderata (MIT, Mølmen 2025) ----------
   5-6 x 12' a RPE 14-15 (dominio "heavy", fra la prima e la seconda
   soglia). La conversione in ~85-92% CP e' un'interpretazione: la
   prescrizione originale e' per sforzo percepito. */
function buildMit(date, week, CP, pz, phase) {
  var reps = phase === 'Picco Forma' ? 6 : 5;
  var blocks = [wuBlock(CP, 15)];
  for (var i = 0; i < reps; i++) {
    blocks.push({z: 3, l: "12' RPE 14-15", lo: 85, hi: 92, d: 12});
    if (i < reps - 1) blocks.push({z: 1, l: 'Rec', lo: 45, hi: 55, d: 3});
  }
  blocks.push(cdBlock(CP, 10));
  var desc = reps + 'x12\' a sforzo "abbastanza duro" (RPE 14-15 su 20), circa ' + Math.round(CP * 0.85) + '-' + Math.round(CP * 0.92) + 'W, rec 3\'. ' +
    'Regola la potenza sulla sensazione: a fine ripetuta devi poter continuare ancora qualche minuto. ' +
    'Evidenza alta per il formato a blocchi (Mølmen 2025: +4% potenza a 4 mmol in ciclisti ben allenati); la singola sessione ne usa la dose.';
  return finishSession(date, week, 'MIT ' + reps + "x12'", 'z3', blocks, CP, desc, 'mit');
}

/* ---------- Sedute delle settimane a blocco ---------- */
function buildBlockHit(date, week, CP, Wp, pz) {
  var s = buildRonnestad3015(date, week, CP, Wp, pz, 'Costruzione');
  s.name = 'Blocco HIT · ' + s.name;
  s.desc = 'Settimana a blocco HIT (Rønnestad 2014, 2021): 5 sedute intense in 7 giorni, poi 6 giorni di recupero attivo. ' +
    'Se l\'HRV crolla o non tieni la potenza della prima seduta, trasforma la seduta in Z2. ' + s.desc;
  s.block = 'hit';
  return s;
}
function buildBlockMit(date, week, CP, idx) {
  var reps = idx % 2 ? 6 : 5, rep = idx % 2 ? 10 : 12;
  var blocks = [wuBlock(CP, 15)];
  for (var i = 0; i < reps; i++) {
    blocks.push({z: 3, l: rep + "' RPE 14-15", lo: 85, hi: 92, d: rep});
    if (i < reps - 1) blocks.push({z: 1, l: 'Rec', lo: 45, hi: 55, d: 3});
  }
  blocks.push(cdBlock(CP, 10));
  var desc = 'Settimana a blocco MIT (Mølmen 2025): 6 sedute in 7 giorni da 5-7 ripetute di 10-14\' a RPE 14-15, poi 6 giorni di recupero attivo. ' +
    'Oggi ' + reps + 'x' + rep + '\' a ~' + Math.round(CP * 0.85) + '-' + Math.round(CP * 0.92) + 'W regolati sulla sensazione, rec 3\'.';
  var s = finishSession(date, week, 'Blocco MIT · ' + reps + 'x' + rep + "'", 'z3', blocks, CP, desc, 'mit');
  s.block = 'mit';
  return s;
}

/* ---------- Forza in palestra (modulo complementare) ----------
   Rønnestad 2010, Vikmoen 2017: forza pesante 2 volte a settimana per
   10-12 settimane, poi 1 di mantenimento. E' la migliore evidenza
   disponibile per la durability (Zanini 2025, nei runner). Non e' una
   sessione in bici: va nei giorni di riposo. */
var STRENGTH_EXERCISES = ['mezzo squat', 'leg press monolaterale', 'step-up con manubri', 'calf raise'];
function strengthPrescription(weekNo, maintenance) {
  var scheme;
  if (maintenance) scheme = '3x5 al 5RM (mantenimento)';
  else if (weekNo <= 3) scheme = '3x10 al 10RM';
  else if (weekNo <= 6) scheme = '3x6 al 6RM';
  else scheme = '3x4-5 al 5RM';
  return {
    scheme: scheme,
    desc: 'Niente bici. Palestra 45-60\': ' + STRENGTH_EXERCISES.join(', ') + ' - ' + scheme + ', 2-3\' di recupero, ' +
      'salita veloce e discesa controllata. Nelle prime 2 settimane resta 1-2 ripetizioni lontano dal cedimento. ' +
      'Evidenza alta (Rønnestad 2010, Vikmoen 2017): migliora la potenza a fine uscita lunga. ' +
      'Salta la seduta se il giorno dopo hai un lavoro chiave e sei ancora indolenzito.'
  };
}

/* ---------- Livello di evidenza per formato (mostrato nel dettaglio) ---------- */
var WORKOUT_EVIDENCE = {
  'ronnestad-3015': {lvl: 'alta', txt: 'Rønnestad 2015 e 2020: trial su ciclisti ben allenati ed élite.'},
  'ronnestad4020':  {lvl: 'bassa', txt: 'Evidenza indiretta: nessun trial specifico sul 40/20.'},
  'billat3030':     {lvl: 'bassa', txt: 'Protocollo nato nella corsa (Billat), usato come regressione del 30/15.'},
  'bossi-alternating': {lvl: 'media', txt: 'Bossi 2020: piu\' tempo vicino al VO2max, solo studio acuto.'},
  'fast-start':     {lvl: 'media', txt: 'Rønnestad 2020-2022: dati acuti, fast-start di almeno 1\'30".'},
  'fivex5fast':     {lvl: 'media', txt: 'Fast-start: dati acuti; il 4x5 costante e\' stato battuto dal 30/15.'},
  'eight3':         {lvl: 'media', txt: 'Formato classico, nessun vantaggio dimostrato sul 30/15.'},
  'pyramid':        {lvl: 'bassa', txt: 'Formato di varieta\', senza trial specifici.'},
  'hidit':          {lvl: 'bassa', txt: 'Vaccari 2020: solo dati acuti, su amatori.'},
  'sit30':          {lvl: 'media', txt: 'Meta-analisi 2026 positiva, ma su popolazioni poco allenate.'},
  'norwegian4x4':   {lvl: 'media', txt: 'Helgerud 2007: corsa, soggetti moderatamente allenati.'},
  'seiler4x8':      {lvl: 'media', txt: 'Seiler 2013: ciclisti amatori, gruppi piccoli. Conta come seduta intensa.'},
  'seiler4x16':     {lvl: 'media', txt: 'Seiler 2013: ciclisti amatori, gruppi piccoli.'},
  'mit':            {lvl: 'alta', txt: 'Mølmen 2025, Rønnestad 2025: crossover su ciclisti ben allenati (formato a blocchi).'},
  'lit30':          {lvl: 'alta', txt: 'Almquist 2020-2021: protocollo originale, ciclisti élite.'},
  'long3x3x30':     {lvl: 'alta', txt: 'Almquist 2020-2021: 3x3x30s dentro un\'uscita lunga, ciclisti élite.'},
  'lit10':          {lvl: 'bassa', txt: 'Estrapolazione da Almquist: sprint da 10s, lavoro neuromuscolare.'},
  'lit20':          {lvl: 'bassa', txt: 'Estrapolazione da Almquist: durata non testata.'},
  'torque':         {lvl: 'bassa', txt: 'Kristoffersen 2014: nessun effetto in 12 settimane. Solo varieta\'.'},
  'durability':     {lvl: 'bassa', txt: 'Plausibile ma non dimostrato: nessun trial confronta ripetute da stanchi e da freschi.'}
};

/* ============================================================
   LACUNE COPERTE DA QUESTI FORMATI

   1. POTENZA NEUROMUSCOLARE (Pmax). Il modello a tre parametri usa
      Pmax, ma nessun allenamento della libreria lo allenava: lo sforzo
      piu' breve erano le W' repeats a 45-180s, che e' capacita'
      anaerobica, non potenza massima. Per chi corre in circuito e
      arriva in volata e' una lacuna concreta.
      NOTA: Pmax non e' una delle due leve degli obiettivi di gara
      (li' si imposta CP e W'). Il modello lo assume costante, quindi
      questi lavori servono a MANTENERLO, non compaiono nel calcolo
      dell'enfasi.

   2. SFORZI DA RITMO GARA. Le W' repeats partono da fresco; in gara si
      attacca quando si e' gia' a soglia, con W' parzialmente esaurita.
      E' una situazione fisiologicamente diversa e va allenata come tale.

   3. DURATE VARIABILI nella stessa seduta: le transizioni fra sforzi di
      lunghezza diversa non erano allenate da nessun formato.
   ============================================================ */

/* ---------- 13. Sprint neuromuscolari ----------
   Recuperi lunghissimi: l'obiettivo e' la potenza di picco, non
   l'accumulo di fatica. Se le ultime partenze calano molto, la seduta
   e' finita: continuare allena altro. */
function buildSprints(date, week, CP, Wp, pz, phase) {
  var pdm = pdmModel();
  var target = Math.round((pdm.Pmax || CP * 3) * 0.92);
  var reps = phase === 'Tapering Finale' ? 4 : phase === 'Affilatura' ? 5 : 8;
  var blocks = [wuBlock(CP, 20)];
  for (var i = 0; i < reps; i++) {
    blocks.push({z: 7, l: '12s', lo: Math.round(target / CP * 100) - 15, hi: Math.round(target / CP * 100), d: 0.2});
    if (i < reps - 1) blocks.push({z: 1, l: 'Rec', lo: 40, hi: 55, d: 4});
  }
  blocks.push(cdBlock(CP, 12));
  var desc = 'WU 20\', poi ' + reps + 'x12 secondi da fermo o quasi, tutto quello che hai (~' + target + 'W), ' +
    'rec 4\' COMPLETI fra una e l\'altra. Il recupero lungo non e\' un dettaglio: serve a ricostituire i fosfati, ' +
    'e accorciarlo trasforma la seduta in un lavoro anaerobico diverso. ' +
    'Se le ultime partenze calano di oltre il 10%, fermati: allenare Pmax da stanco non allena Pmax.';
  return finishSession(date, week, 'Sprint ' + reps + 'x12s', 'z6', blocks, CP, desc, 'sprints');
}

/* ---------- 14. Z2 lungo con sprint ----------
   Mantiene la potenza di picco a costo aerobico quasi nullo: gli sprint
   sono cosi' brevi da non intaccare la seduta di fondo. Sta nel giro
   del sabato senza rubargli spazio. */
function buildZ2Sprints(date, week, CP, Wp, pz, phase) {
  var pdm = pdmModel();
  var target = Math.round((pdm.Pmax || CP * 3) * 0.88);
  var z2 = pz[1];
  var totalMin = phase === 'Tapering Finale' ? 75 : 150;
  var sprints = 6;
  var blocks = [wuBlock(CP, 15)];
  var chunk = Math.round((totalMin - 25) / sprints);
  for (var i = 0; i < sprints; i++) {
    blocks.push({z: 2, l: 'Z2', lo: 55, hi: 75, d: chunk});
    blocks.push({z: 7, l: 'Sprint', lo: Math.round(target / CP * 100) - 15, hi: Math.round(target / CP * 100), d: 0.17});
  }
  blocks.push(cdBlock(CP, 10));
  var desc = Math.round(totalMin / 60 * 10) / 10 + 'h in Z2 (' + z2.lo + '-' + z2.hi + 'W) con ' + sprints +
    ' sprint di 10 secondi a ~' + target + 'W, uno ogni ' + chunk + '\'. ' +
    'Gli sprint sono troppo brevi per intaccare il lavoro aerobico: mantieni la potenza di picco senza pagare nulla ' +
    'sulla seduta di fondo. Riparti in Z2 subito dopo, senza recupero aggiuntivo.';
  return finishSession(date, week, 'Z2 lungo + ' + sprints + ' sprint', 'z2', blocks, CP, desc, 'z2sprints');
}

/* ---------- 15. Attacchi da ritmo gara ----------
   Strappi ripetuti partendo da Z3-Z4 invece che da fermo: in gara si
   attacca con la W' gia' parzialmente consumata, ed e' li' che si
   decide. Piu' duro di quanto i numeri suggeriscano. */
function buildRaceAttacks(date, week, CP, Wp, pz, phase) {
  var base = Math.round(CP * 0.88);
  /* Potenza dell'attacco dal modello di Morton, non dall'iperbole a 2
     parametri: CP + W'/45 dava 1010W su questo profilo, cioe' quasi
     Pmax, che e' uno sprint e non un attacco. E' lo stesso errore gia'
     corretto nel grafico della curva di potenza, qui reintrodotto.
     Si parte dal massimo sostenibile 30s e si scala all'85%, perche'
     l'attacco avviene da ritmo gara con la W' gia' in parte consumata. */
  var attack = Math.round(predictedPower(30, cpModel()) * 0.85);
  var sets = phase === 'Affilatura' ? 2 : 3;
  var attacksPerSet = 4;
  var blocks = [wuBlock(CP, 15)];
  for (var s = 0; s < sets; s++) {
    for (var i = 0; i < attacksPerSet; i++) {
      blocks.push({z: 3, l: 'Ritmo', lo: 84, hi: 92, d: 2});
      blocks.push({z: 6, l: 'Attacco', lo: Math.round(attack / CP * 100) - 5, hi: Math.round(attack / CP * 100), d: 0.5});
    }
    if (s < sets - 1) blocks.push({z: 1, l: 'Rec', lo: 40, hi: 55, d: 8});
  }
  blocks.push(cdBlock(CP, 10));
  var desc = sets + ' serie da ' + attacksPerSet + 'x(2\' a ' + base + 'W + 30s di attacco a ' + attack + 'W), rec 8\' fra le serie. ' +
    'Gli attacchi NON partono da fermo ma da ritmo gara, con la W\' gia\' in parte consumata: e\' la situazione reale ' +
    'del finale di una granfondo o di un circuito. Aspettati che sia piu\' duro di quanto i numeri suggeriscano.';
  return finishSession(date, week, 'Attacchi ' + sets + 'x' + attacksPerSet, 'z5', blocks, CP, desc, 'raceattacks');
}

/* ---------- 16. Piramide ----------
   Durate crescenti e poi decrescenti: allena le transizioni fra sforzi
   di lunghezza diversa, che nessun formato a ripetute uguali copre. */
function buildPyramid(date, week, CP, Wp, pz, phase) {
  var steps = phase === 'Affilatura' ? [1, 2, 3, 2, 1] : [1, 2, 3, 4, 3, 2, 1];
  var blocks = [wuBlock(CP, 15)];
  steps.forEach(function (m, i) {
    /* Piu' lunga la ripetuta, minore l'intensita': si usa il modello per
       scegliere un target sostenibile a QUELLA durata, invece di una
       percentuale unica che sarebbe troppo dura sui gradini lunghi. */
    var sust = Math.round(predictedPower(m * 60, cpModel()) * 0.93);
    var pct = Math.round(sust / CP * 100);
    blocks.push({z: m <= 2 ? 6 : 5, l: m + "'", lo: pct - 4, hi: pct, d: m});
    if (i < steps.length - 1) blocks.push({z: 1, l: 'Rec', lo: 40, hi: 55, d: Math.max(2, m)});
  });
  blocks.push(cdBlock(CP, 10));
  var desc = 'Piramide ' + steps.join('-') + ' minuti, recupero pari alla durata della ripetuta appena conclusa. ' +
    'Ogni gradino ha un target diverso, calcolato sul tuo modello per quella durata specifica: ' +
    'una percentuale unica sarebbe impossibile sui gradini lunghi e troppo facile su quelli brevi. ' +
    'La parte difficile e\' la discesa, quando le ripetute si accorciano ma la fatica e\' gia\' addosso.';
  return finishSession(date, week, 'Piramide ' + steps.join('-'), 'z5', blocks, CP, desc, 'pyramid');
}

/* ---------- 17. Soglia progressiva ----------
   Ogni ripetuta piu' dura della precedente. Insegna a gestire il passo:
   partire troppo forte qui si paga in modo evidente. */
function buildProgressive(date, week, CP, Wp, pz, phase) {
  var reps = phase === 'Affilatura' ? 3 : 4;
  var repMin = 8;
  var startPct = 88, stepPct = 5;
  var blocks = [wuBlock(CP, 15)];
  for (var i = 0; i < reps; i++) {
    var pct = startPct + i * stepPct;
    blocks.push({z: pct >= 100 ? 4 : 3, l: repMin + "'", lo: pct - 3, hi: pct, d: repMin});
    if (i < reps - 1) blocks.push({z: 1, l: 'Rec', lo: 40, hi: 55, d: 4});
  }
  blocks.push(cdBlock(CP, 10));
  var watts = [];
  for (var j = 0; j < reps; j++) watts.push(Math.round(CP * (startPct + j * stepPct) / 100) + 'W');
  var desc = reps + 'x' + repMin + '\' progressivi: ' + watts.join(' → ') + ', rec 4\'. ' +
    'Ogni ripetuta piu\' dura della precedente, e l\'ultima deve essere completabile. ' +
    'Serve a imparare a gestire il passo: se parti troppo forte qui te ne accorgi subito, ' +
    'invece che a meta\' gara.';
  return finishSession(date, week, 'Progressiva ' + reps + 'x' + repMin + "'", 'z4', blocks, CP, desc, 'progressive');
}

/* ---------- 11. Riposo ---------- */
function buildOffDay(date, week) {
  return {date:date, week:week, name:'Riposo', type:'off', tss:0, durMin:0,
          desc:'Riposo completo o pedalata rigenerante facilissima. Il recupero è quando arrivano gli adattamenti.', blocks:[], method:'off'};
}

/* ---------- 12. Simulazione gara ----------
   Durata del blocco centrale calibrata sul profilo reale delle tue gare
   già analizzate (principio di specificità). */
function buildRaceSpecificSession(date, week, CP, pz, raceProfile) {
  var z3 = pz[2], z4top = pz[3].hi;
  var coreMin = raceProfile ? Math.min(150, Math.max(60, Math.round(raceProfile.avgDurMin*0.4))) : 90;
  var blocks=[wuBlock(CP,15), {z:3,l:'Tempo',lo:78,hi:103,d:coreMin}, cdBlock(CP,15)];
  var note = raceProfile ? ' Durata calibrata sulla media delle tue '+raceProfile.count+' gare analizzate ('+raceProfile.avgDurMin+"' medi, decoupling medio "+raceProfile.avgDecoupling+'%).' : '';
  var desc = 'WU 15\', poi '+coreMin+'\' continuativi a '+z3.lo+'-'+z4top+'W oscillando tra tempo e soglia come in gara, CD 15\'.'+note;
  return finishSession(date,week,'Simulazione Gara '+coreMin+"'",'z3',blocks,CP,desc,'race-sim');
}

/* ---------- REGISTRO E ROTAZIONE ----------
   Ogni slot pesca da un pool filtrato per fase, ruotando con l'indice
   di settimana: così le sessioni cambiano davvero di settimana in
   settimana invece di ripetersi identiche. */
/* Pool infrasettimanale: tutti formati che stanno sotto le 2h.
   Il 4x16' di Seiler sta nel pool del weekend: con 98 minuti totali
   rientrerebbe nel tetto infrasettimanale, ma e' un lavoro lungo e
   continuo, e la tua preferenza e' di fare i lavori lunghi nel giro
   del sabato. */
/* ------------------------------------------------------------
   STRUTTURA DELLA SETTIMANA (vincoli dichiarati da te)
     Lun-Ven: 2-3 uscite da massimo 90'
       Mar  qualita' BREVE e intensa (VO2max, 30/15, 5x5): niente
            lavori a ritmo infrasettimanali
       Gio  Z2 con sprint (10s / 20s / 30s a rotazione)
       Ven  Z2 facile, solo se hai impostato 3 uscite feriali
     Dom: una sola uscita lunga da 2h30-4h, dove finiscono soglia,
          sweet spot, over-under e durability.
   ------------------------------------------------------------ */
var WEEKDAY_MAX_MIN = 90;

/* Martedi': solo formati brevi e intensi, tutti sotto i 90'. */
/* Il 30/15 isoeffort e' il formato principale (evidenza piu' forte sui
   ciclisti allenati): compare piu' volte nella rotazione, e il vincolo
   di non ripetere un formato entro 2 settimane lo distanzia. Il 4x4 e'
   declassato a variante. */
var MIDWEEK_QUALITY_POOL = {
  'Base':           ['billat3030','ronnestad','fivex5fast','bossi','ronnestad','pyramid'],
  'Costruzione':    ['ronnestad','fivex5fast','ronnestad4020','bossi','ronnestad','hidit','eight3','norwegian4x4'],
  'Picco Forma':    ['ronnestad','raceattacks','ronnestad4020','fivex5fast','ronnestad','wprime','bossi','hidit'],
  'Affilatura':     ['ronnestad','sit30','raceattacks','fivex5fast','wprime'],
  'Tapering Finale':['fivex5fast','sit30','sprints']
};

/* Domenica: i lavori a ritmo e la durability. I formati piu' corti
   delle 2h30 vengono allungati con Z2 PRIMA della parte di lavoro
   (vedi toLongRide): cosi' ogni lavoro a ritmo e' anche un lavoro di
   durability, perche' arriva con i kJ gia' spesi. */
var WEEKEND_POOL = {
  'Base':           ['z2base','long3x3x30','sweetspotlong','torque','durability','progressive'],
  'Costruzione':    ['longthreshold','mit','durability','seiler4x16','overunder','sweetspotlong','progressive','seiler4x8'],
  'Picco Forma':    ['durability','racesim','longthreshold','mit','seiler4x16','overunder'],
  'Affilatura':     ['longthreshold','durability'],
  'Tapering Finale':['z2long']
};

/* Giovedi': Z2 con sprint. Fasi di scarico e taper usano solo la
   variante leggera. */
var LIT_SPRINT_POOL = {
  'Base':           ['lit10','lit20','lit30'],
  'Costruzione':    ['lit10','lit20','lit30'],
  'Picco Forma':    ['lit10','lit20','lit30'],
  'Affilatura':     ['lit10'],
  'Tapering Finale':['lit10']
};

/* Venerdi' (terza uscita feriale): solo bassa intensita', ma non
   sempre identica. */
var EASY_POOL = ['z2easy','z2cadence','z2easy','z2cadence'];

/* Durata dell'uscita lunga per fase (minuti). Ruota dentro la fase. */
var LONG_RIDE_MIN = {
  'Base':           [150, 180, 165],
  'Costruzione':    [180, 210, 240],
  'Picco Forma':    [210, 240, 195],
  'Affilatura':     [150],
  'Tapering Finale':[90]
};

/* Allunga una sessione fino a `targetMin` aggiungendo Z2 dopo il
   riscaldamento, cioe' PRIMA della parte di lavoro. Il TSS viene
   ricalcolato dai blocchi, non stimato. */
function toLongRide(session, targetMin, CP, pz) {
  if (!session || !session.blocks || session.durMin >= targetMin) return session;
  var add = Math.round(targetMin - session.durMin);
  var blocks = session.blocks.slice();
  var at = (blocks.length && blocks[0].l === 'WU') ? 1 : 0;
  blocks.splice(at, 0, {z:2, l:'Z2', lo:55, hi:75, d:add});
  var z2 = pz[1];
  var desc = 'Prima ' + add + '\' in Z2 (' + z2.lo + '-' + z2.hi + 'W), poi il lavoro sotto: arriva con i kJ gia\' spesi, quindi conta anche come durability. ' + (session.desc || '');
  var out = finishSession(session.date, session.week, session.name + ' (lungo ' + Math.round(targetMin/60*10)/10 + 'h)',
                          session.type, blocks, CP, desc, session.method);
  return out;
}

/* ---------- Z2 con sprint (giovedi') ----------
   Riferimento: Almquist, Rønnestad et al. (Front Physiol 2020; MSSE
   2021): sprint da 30s inseriti in uscite a bassa intensita' hanno
   migliorato sprint e potenza breve senza peggiorare il recupero. Le
   varianti da 10s e 20s NON sono state testate in quegli studi: sono
   un'estrapolazione ragionevole (costo metabolico minore) e allenano
   qualita' diverse (neuromuscolari). lit30 e' il protocollo originale. */
function buildLitSprints(date, week, CP, Wp, pz, phase, variant) {
  var pdm = pdmModel();
  var z2 = pz[1];
  var light = (phase === 'Affilatura' || phase === 'Tapering Finale');
  var total = WEEKDAY_MAX_MIN;
  var blocks = [], desc, name, n, sec, target;

  if (variant === 'lit30') {
    target = predictedPower(30);
    blocks.push(wuBlock(CP, 20));
    for (var s = 0; s < 3; s++) {
      for (var r = 0; r < 3; r++) {
        blocks.push({z:7, l:'30s', lo:Math.round(target/CP*100)-10, hi:Math.round(target/CP*100), d:0.5});
        if (r < 2) blocks.push({z:1, l:'Rec', lo:40, hi:55, d:4});
      }
      if (s < 2) blocks.push({z:2, l:'Z2', lo:55, hi:75, d:10});
    }
    var used = blocks.reduce(function(a,b){ return a+b.d; }, 0);
    blocks.push({z:2, l:'Z2', lo:55, hi:75, d:Math.max(0, Math.floor(total - 10 - used))});
    blocks.push(cdBlock(CP, 10));
    name = 'Z2 + 3x3x30s';
    desc = 'WU 20\', poi 3 serie da 3 sprint di 30s ALL-OUT (riferimento ~' + target + 'W dal tuo modello), ' +
      '4\' facili fra uno sprint e l\'altro, 10\' in Z2 fra le serie, poi Z2 (' + z2.lo + '-' + z2.hi + 'W) fino a fine uscita. ' +
      'Protocollo di Almquist/Rønnestad. E\' una seduta DURA anche se il resto e\' Z2: non metterla il giorno prima di un lavoro chiave.';
    return finishSession(date, week, name, 'z6', blocks, CP, desc, 'lit30');
  }

  if (variant === 'lit20') { sec = 20; n = light ? 4 : 6; target = predictedPower(20); }
  else { sec = 10; n = light ? 5 : 8; target = Math.round((pdm.Pmax || CP * 3) * 0.92); }
  var sprintMin = sec / 60;
  var chunk = Math.max(4, Math.floor((total - 25 - n * sprintMin) / n));
  blocks.push(wuBlock(CP, 15));
  for (var i = 0; i < n; i++) {
    blocks.push({z:2, l:'Z2', lo:55, hi:75, d:chunk});
    blocks.push({z:7, l:sec + 's', lo:Math.round(target/CP*100)-12, hi:Math.round(target/CP*100), d:sprintMin});
  }
  var used2 = blocks.reduce(function(a,b){ return a+b.d; }, 0);
  var tail = Math.floor(total - 10 - used2);
  if (tail > 0) blocks.push({z:2, l:'Z2', lo:55, hi:75, d:tail});
  blocks.push(cdBlock(CP, 10));
  name = 'Z2 + ' + n + 'x' + sec + 's';
  desc = total + '\' in Z2 (' + z2.lo + '-' + z2.hi + 'W) con ' + n + ' sprint da ' + sec + 's ALL-OUT (riferimento ~' + target + 'W), uno ogni ~' + chunk + '\'. ' +
    (sec === 10 ? 'Lavoro neuromuscolare: lancia lo sprint da velocita\' moderata, rapporto duro. '
                : 'Piu\' lattacido del 10s: se l\'ultimo cala oltre il 10% fermati. ') +
    'Fra uno sprint e l\'altro torna subito in Z2.';
  return finishSession(date, week, name, 'z6', blocks, CP, desc, variant);
}

/* Z2 con blocchi di cadenza alta: stessa intensita', stimolo diverso. */
function buildZ2Cadence(date, week, CP, pz, durMin) {
  var z2 = pz[1];
  var blocks = [wuBlock(CP, 10)];
  var reps = 5;
  var chunk = Math.max(4, Math.floor((durMin - 20 - reps * 3) / reps));
  for (var i = 0; i < reps; i++) {
    blocks.push({z:2, l:'Z2', lo:55, hi:75, d:chunk});
    blocks.push({z:2, l:'105-110rpm', lo:60, hi:72, d:3});
  }
  blocks.push(cdBlock(CP, 10));
  var desc = 'Z2 (' + z2.lo + '-' + z2.hi + 'W) con ' + reps + ' blocchi da 3\' a 105-110 rpm alla stessa potenza. ' +
    'Bassa intensita\': se il cuore sale, abbassa i watt, non la cadenza.';
  return finishSession(date, week, 'Z2 cadenza alta', 'z2', blocks, CP, desc, 'z2cadence');
}

/* Sceglie dal pool evitando i formati usati di recente (`avoid`).
   Parte dalla posizione di rotazione e prende il primo non escluso;
   se sono tutti esclusi, ripiega sulla rotazione semplice. */
function pickNoRepeat(list, weekIdx, avoid) {
  if (!list || !list.length) return null;
  avoid = avoid || [];
  for (var i = 0; i < list.length; i++) {
    var k = list[(weekIdx + i) % list.length];
    if (avoid.indexOf(k) < 0) return k;
  }
  return list[weekIdx % list.length];
}

function buildByKey(key, date, week, CP, Wp, pz, phase, raceProfile) {
  switch(key) {
    case 'ronnestad':     return buildRonnestad3015(date, week, CP, Wp, pz, phase);
    case 'ronnestad4020': return buildRonnestad4020(date, week, CP, Wp, pz, phase);
    case 'sprints':       return buildSprints(date, week, CP, Wp, pz, phase);
    case 'z2sprints':     return buildZ2Sprints(date, week, CP, Wp, pz, phase);
    case 'raceattacks':   return buildRaceAttacks(date, week, CP, Wp, pz, phase);
    case 'pyramid':       return buildPyramid(date, week, CP, Wp, pz, phase);
    case 'progressive':   return buildProgressive(date, week, CP, Wp, pz, phase);
    case 'seiler4x8':     return buildIntervalFormat('seiler4x8', date, week, CP, Wp, pz, phase);
    case 'seiler4x16':    return buildIntervalFormat('seiler4x16', date, week, CP, Wp, pz, phase);
    case 'norwegian4x4':  return buildIntervalFormat('norwegian4x4', date, week, CP, Wp, pz, phase);
    case 'eight3':        return buildIntervalFormat('eight3', date, week, CP, Wp, pz, phase);
    case 'fivex5fast':    return buildIntervalFormat('fivex5fast', date, week, CP, Wp, pz, phase);
    case 'bossi':         return buildBossiAlternating(date, week, CP, Wp, pz, phase);
    case 'fastart':       return buildFastStartVO2(date, week, CP, Wp, pz, phase);
    case 'overunder':     return buildOverUnder(date, week, CP, pz, phase);
    case 'sweetspot':     return buildSweetSpot(date, week, CP, pz, phase, 110);
    case 'wprime':        return buildWprimeRepeats(date, week, CP, Wp, pz, phase);
    case 'torque':        return buildTorqueSession(date, week, CP, pz, phase);
    case 'durability':    return buildDurabilitySession(date, week, CP, pz, phase);
    case 'longthreshold': return buildLongWithThreshold(date, week, CP, pz, phase);
    case 'sweetspotlong': return buildSweetSpot(date, week, CP, pz, phase, 999);
    case 'racesim':       return buildRaceSpecificSession(date, week, CP, pz, raceProfile);
    case 'z2long':        return buildZ2Simple(date, week, CP, pz, 90, 'Z2 Lungo leggero');
    case 'z2base':        return buildZ2Simple(date, week, CP, pz, 150, 'Z2 Lungo base');
    case 'lit10':
    case 'lit20':
    case 'lit30':         return buildLitSprints(date, week, CP, Wp, pz, phase, key);
    case 'billat3030':    return buildBillat3030(date, week, CP, Wp, pz, phase);
    case 'hidit':         return buildHidit(date, week, CP, Wp, pz, phase);
    case 'sit30':         return buildSit30(date, week, CP, Wp, pz, phase);
    case 'mit':           return buildMit(date, week, CP, pz, phase);
    case 'long3x3x30': {
      var ls = buildLitSprints(date, week, CP, Wp, pz, phase, 'lit30');
      ls.method = 'long3x3x30'; ls.name = 'Lungo + 3x3x30s';
      ls.desc = 'Protocollo Almquist dentro l\'uscita lunga: ' + ls.desc;
      return ls;
    }
    case 'z2easy':        return buildZ2Simple(date, week, CP, pz, 75, 'Z2 Facile');

    case 'z2cadence':     return buildZ2Cadence(date, week, CP, pz, 75);
    default:              return buildZ2Simple(date, week, CP, pz, 75, 'Z2 Aerobico');
  }
}

function pickFromPool(pool, phase, weekIdx) {
  var list = pool[phase] || pool['Costruzione'];
  return list[weekIdx % list.length];
}
