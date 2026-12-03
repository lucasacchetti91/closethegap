/* ============================================================
   APP-MOBILE.JS  (viste nuove: mobile e desktop)
   Oggi, Piano, Dettaglio allenamento, Attivita su ogni larghezza;
   Analisi a fisarmonica solo su mobile (<= 900px). Va caricato dopo
   ui-redesign.js.

   Le funzioni di rendering esistenti (renderHome, renderPlanPage,
   renderActs, renderAnalytics) vengono "avvolte": girano come prima e
   poi disegnano le nuove viste nei contenitori #m-*. Il CSS decide la
   disposizione: css/app-mobile.css sotto i 900 px, css/app-desktop.css
   sopra. Su desktop il dettaglio allenamento e' un pannello a destra
   in Piano; su mobile e' una pagina a se'.

   Le funzioni pure (fuelPlan, groupBlocks, sessionIF, ...) non
   toccano il DOM e sono coperte da test/test.js.
   ============================================================ */

var M = { week: 0, actMonth: null, actFilter: 'all', actSearch: '', searchOpen: false,
          prev: 'home', detailDate: null, anOpen: {}, sheetNodes: [] };

function isMobile() {
  return !!(window.matchMedia && window.matchMedia('(max-width:900px)').matches);
}
function $m(id) { return document.getElementById(id); }

/* ---------- Funzioni pure ---------- */

function fmtHM(min) {
  min = Math.round(min || 0);
  var h = Math.floor(min / 60), m = min % 60;
  if (h === 0) return m + ' min';
  return h + 'h' + (m < 10 ? '0' : '') + m;
}

/* Raggruppa blocchi consecutivi identici: 6 sprint uguali diventano
   una riga "6 x". Serve a rendere leggibile la tabella della struttura. */
function groupBlocks(blocks) {
  var out = [];
  (blocks || []).forEach(function (b) {
    var last = out[out.length - 1];
    if (last && last.b.l === b.l && last.b.lo === b.lo && last.b.hi === b.hi && last.b.d === b.d && last.b.z === b.z) {
      last.n++;
    } else {
      out.push({ b: b, n: 1 });
    }
  });
  return out;
}

/* Fattore di intensita' (potenza normalizzata / FTP) dai blocchi:
   media quarta potenza pesata sulla durata. Per sessioni a blocchi e'
   una stima, non il valore che misurera' il Garmin. */
function sessionIF(blocks) {
  var tot = 0, acc = 0;
  (blocks || []).forEach(function (b) {
    var mid = (b.lo + b.hi) / 2 / 100;
    tot += b.d; acc += b.d * Math.pow(mid, 4);
  });
  return tot > 0 ? Math.pow(acc / tot, 0.25) : 0;
}
function sessionKJ(blocks, ftp) {
  var kj = 0;
  (blocks || []).forEach(function (b) {
    kj += b.d * 60 * ((b.lo + b.hi) / 2 / 100) * ftp / 1000;
  });
  return Math.round(kj);
}

/* Tipo di sessione a partire dai blocchi: serve per scegliere note e
   nutrizione. 'sprint' = blocchi sotto il minuto, 'long' = 150 min o
   piu', 'hard' = lavoro in Z5+, 'tempo' = Z3-Z4, 'easy' = solo Z1-Z2. */
function sessionKind(s) {
  if (!s || s.type === 'off') return 'off';
  var blocks = s.blocks || [];
  var maxZ = 0, hasSprint = false;
  blocks.forEach(function (b) {
    if (b.z > maxZ) maxZ = b.z;
    if (b.d < 1) hasSprint = true;
  });
  if (s.type === 'race') return 'race';
  if ((s.durMin || 0) >= 150) return 'long';
  if (hasSprint) return 'sprint';
  if (maxZ >= 5) return 'hard';
  if (maxZ >= 3) return 'tempo';
  return 'easy';
}
var KIND_LABEL = { easy: 'Facile', sprint: 'Z2 + sprint', hard: 'Intenso', tempo: 'Medio', long: 'Lungo', race: 'Gara', off: 'Riposo' };

/* Indicazioni di carboidrati prima / durante / dopo. Soglie dalle
   linee guida di nutrizione sportiva: niente durante sotto ~60 min,
   30-60 g/h tra 1 e 2,5 h, fino a 60-90 g/h oltre. Sono indicazioni
   generali per peso e durata, non una prescrizione individuale. */
function fuelPlan(s, kg) {
  kg = kg || 72;
  var dur = (s && s.durMin) || 0;
  var kind = sessionKind(s);
  var hard = kind === 'hard' || kind === 'race' || kind === 'tempo' || kind === 'sprint';
  var pre, during, post;

  if (dur >= 150 || kind === 'race') {
    pre = 'Pasto ricco di carboidrati 3-4 ore prima (circa ' + Math.round(kg * 2.5) + ' g di carboidrati), poco grasso e poche fibre. Un piccolo snack 30-60 minuti prima.';
  } else if (dur >= 75 || hard) {
    pre = 'Pasto con carboidrati 2-3 ore prima (circa ' + Math.round(kg * 1.5) + ' g di carboidrati), poche fibre.';
  } else {
    pre = 'Pasto normale 2-3 ore prima. Bevi acqua nell\'ora precedente.';
  }

  if (dur < 60 && !hard) {
    during = 'Solo acqua. Per un\'uscita facile sotto l\'ora non servono carboidrati.';
  } else if (dur < 75) {
    during = 'Acqua o bevanda con elettroliti. Carboidrati facoltativi, fino a 30 g/h.';
  } else if (dur < 150) {
    var h1 = hard ? '45-60' : '30-45';
    during = 'Carboidrati ' + h1 + ' g/h dalla prima mezz\'ora, con bevanda e un gel o una barretta. Circa 500 ml di liquidi all\'ora.';
  } else {
    during = 'Carboidrati 60-90 g/h dall\'inizio, ben distribuiti (ogni 20 minuti), meglio con due fonti (glucosio e fruttosio). Circa 500-750 ml all\'ora con sodio.';
  }

  if (dur >= 150 || kind === 'race' || kind === 'hard') {
    post = 'Entro 30-60 minuti carboidrati (' + Math.round(kg * 1.0) + ' g circa) e proteine (' + Math.round(kg * 0.3) + ' g circa), poi un pasto completo. Reintegra i liquidi persi.';
  } else {
    post = 'Pasto completo entro 2 ore con 20-30 g di proteine. Nessuna ricarica extra.';
  }
  return { pre: pre, during: during, post: post };
}

/* Note operative per sessione. Regole generali per tipo di lavoro,
   piu' la nota di adattamento del piano se c'e'. */
function sessionNotes(s) {
  var kind = sessionKind(s), notes = [];
  if (kind === 'off') return notes;
  var maxZ = 0;
  (s.blocks || []).forEach(function (b) { if (b.z > maxZ) maxZ = b.z; });

  if (maxZ >= 4) notes.push('Riscaldamento completo: i primi 10-15 minuti servono a portare i muscoli a regime, non saltarli.');
  if (kind === 'hard') {
    notes.push('Parti sulla potenza target e tienila uguale dalla prima all\'ultima ripetuta: partire troppo forte costa le ultime serie.');
    notes.push('Tra le serie pedala facile (Z1) senza fermarti. Se non rientri sul target per due serie di fila, chiudi la sessione.');
  }
  if (kind === 'tempo') {
    notes.push('Resta sul target di zona, anche se le gambe stanno bene: il lavoro funziona se la potenza e\' costante.');
    notes.push('Cadenza libera tra 85 e 95 rpm. Evita di salire di rapporto per "tenere" i watt.');
  }
  if (kind === 'sprint') {
    notes.push('Sprint al massimo dello sforzo, seduto o in piedi come in gara. Tra uno sprint e l\'altro torna in Z2: non e\' un lavoro di soglia.');
    notes.push('Se la potenza di punta cala nettamente a meta serie, ferma gli sprint e finisci in Z2.');
  }
  if (kind === 'long') {
    notes.push('I blocchi di ritmo arrivano dopo ore di lavoro accumulato: parti dalla potenza indicata, non oltre. Se negli ultimi blocchi non reggi il target, e\' un dato utile sulla tua durability.');
    notes.push('Mangia e bevi dalla prima mezz\'ora seguendo la nutrizione qui sotto: la durability si allena anche con il carburante.');
  }
  if (kind === 'easy') {
    notes.push('Resta in Z2 anche se le gambe sono fresche. Su salita usa la frequenza cardiaca per non superare la zona.');
  }
  if (kind === 'race') {
    notes.push('Prova prima la colazione e l\'alimentazione in gara in allenamento, mai novita\' il giorno della gara.');
  }
  if (s.adaptNote) notes.push(s.adaptNote);
  try {
    var rec = (typeof recoveryStatus === 'function') ? recoveryStatus() : null;
    if (rec && rec.score !== 'ok' && maxZ >= 4) {
      notes.push('Gli indicatori di recupero degli ultimi giorni sono sotto la tua media: se le prime serie sembrano piu\' dure del solito, riduci il volume.');
    }
  } catch (e) {}
  return notes;
}

/* Zona di potenza (1-6) da una potenza in watt rispetto all'FTP. */
function zoneOfWatts(w, ftp) {
  var p = ftp > 0 ? w / ftp * 100 : 0;
  return p < 55 ? 1 : p < 75 ? 2 : p < 90 ? 3 : p < 105 ? 4 : p < 120 ? 5 : 6;
}

/* Riduce uno stream di potenza a n valori medi per tratto. */
function profileFromWatts(w, n) {
  var out = [], step = w.length / n;
  for (var i = 0; i < n; i++) {
    var s = Math.floor(i * step), e = Math.max(s + 1, Math.floor((i + 1) * step)), sum = 0, c = 0;
    for (var j = s; j < e && j < w.length; j++) { sum += (w[j] || 0); c++; }
    out.push(c ? Math.round(sum / c) : 0);
  }
  return out;
}

/* ---------- Pezzi di interfaccia ---------- */

var IC = {
  gear: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  left: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>',
  right: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
  down: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
  arrow: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
  download: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M7 10l5 5 5-5M4 21h16"/></svg>',
  search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>'
};

function mHeader(kicker, title, right) {
  return '<div class="m-head"><div><div class="m-kick">' + kicker + '</div><h1 class="m-title">' + title + '</h1></div>' +
    '<div class="m-head-r">' + (right || '') +
    '<button class="m-ico" aria-label="Impostazioni e sincronizzazione" onclick="openSheet(\'settings\')">' + IC.gear + '</button></div></div>';
}

function profileBars(blocks, h) {
  if (!blocks || !blocks.length) return '';
  var out = '';
  blocks.forEach(function (b) {
    var hp = Math.max(3, Math.round(Math.min((b.lo + b.hi) / 2 / 150, 1) * h));
    out += '<i style="flex:' + Math.max(b.d, 0.6) + ';height:' + hp + 'px;background:' + zc(b.z) + ';"></i>';
  });
  return out;
}

function mSeg(active) {
  return '<div class="m-seg" role="tablist">' +
    '<button role="tab" aria-selected="' + (active === 'plan') + '" class="' + (active === 'plan' ? 'on' : '') + '" onclick="showPage(\'plan\')">Settimana</button>' +
    '<button role="tab" aria-selected="' + (active === 'calendar') + '" class="' + (active === 'calendar' ? 'on' : '') + '" onclick="showPage(\'calendar\')">Calendario</button></div>';
}

function weekKeyNow() {
  var td = today(), mon = new Date(td + 'T12:00');
  mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7));
  var sun = new Date(mon); sun.setDate(mon.getDate() + 6);
  var a = dateKey(mon), b = dateKey(sun);
  var p = plan.find(function (x) { return x.date >= a && x.date <= b && x.week; });
  return p ? p.week : null;
}
function phaseChip() {
  var wk = weekKeyNow();
  if (!wk) return '';
  var n = (wk.match(/Sett\.\s*(\d+)/) || [])[1];
  return phaseOf(wk) + (n ? ' · sett. ' + n : '');
}
function daysToGoal() {
  if (typeof resolveGoal !== 'function') return null;
  var g = resolveGoal();
  if (!g.date) return null;
  var n = Math.round((new Date(g.date + 'T12:00') - new Date(today() + 'T12:00')) / 86400000);
  return n >= 0 ? n : null;
}
function mondayOf(offset) {
  var d = new Date(today() + 'T12:00');
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7) + (offset || 0) * 7);
  return d;
}
var DOW3 = ['LUN', 'MAR', 'MER', 'GIO', 'VEN', 'SAB', 'DOM'];
var DOW1 = ['L', 'M', 'M', 'G', 'V', 'S', 'D'];

/* ---------- Pannello a foglio (impostazioni, obiettivo) ---------- */

function mEnsureSheet() {
  if ($m('m-sheet')) return;
  var d = document.createElement('div');
  d.id = 'm-sheet'; d.className = 'm-sheet';
  d.innerHTML = '<div class="m-sheet-bg" onclick="closeSheet()"></div>' +
    '<div class="m-sheet-box" role="dialog" aria-modal="true" aria-labelledby="m-sheet-title">' +
    '<div class="m-sheet-head"><b id="m-sheet-title"></b><button class="m-ico" aria-label="Chiudi" onclick="closeSheet()">&#10005;</button></div>' +
    '<div id="m-sheet-body"></div></div>';
  document.body.appendChild(d);
  var st = document.createElement('div');
  st.id = 'm-stash'; st.style.display = 'none';
  document.body.appendChild(st);
}
function openSheet(kind) {
  mEnsureSheet();
  var title, ids;
  if (kind === 'goal') { title = 'Obiettivo e disponibilità'; ids = ['goal-render']; try { renderGoalCard(); } catch (e) {} }
  else { title = 'Sincronizzazione e impostazioni'; ids = []; }
  $m('m-sheet-title').textContent = title;
  var body = $m('m-sheet-body'); body.innerHTML = '';
  M.sheetNodes = [];
  if (kind === 'settings') {
    var tr = document.querySelector('.topbar-right'), sb = document.querySelector('.sidebar-bottom');
    [tr, sb].forEach(function (n) { if (n) ids.push(n); });
  }
  ids.forEach(function (x) {
    var n = (typeof x === 'string') ? $m(x) : x;
    if (n) { body.appendChild(n); M.sheetNodes.push(n); n.classList.add('m-in-sheet'); }
  });
  $m('m-sheet').classList.add('open');
}
function closeSheet() {
  var s = $m('m-sheet'); if (!s) return;
  s.classList.remove('open');
  var st = $m('m-stash');
  M.sheetNodes.forEach(function (n) { n.classList.remove('m-in-sheet'); st.appendChild(n); });
  M.sheetNodes = [];
}

/* ---------- OGGI ---------- */

function tileTrend(field, label, fmt) {
  try {
    var rec = recoveryStatus();
    if (!rec || !rec.checks) return { v: '—', s: 'nessun dato', c: '' };
    var c = rec.checks.filter(function (x) { return x.field === field; })[0];
    if (!c) return { v: '—', s: 'nessun dato', c: '' };
    var st = c.bad ? 'Sotto media' : (c.deltaPct > 8 ? 'Sopra media' : 'In media');
    return { v: fmt(c.recent), s: st, c: c.bad ? 'warn' : '' };
  } catch (e) { return { v: '—', s: 'nessun dato', c: '' }; }
}
function fmtSleep(h) { var m = Math.round(h * 60); return Math.floor(m / 60) + 'h' + ('0' + (m % 60)).slice(-2); }

function mRenderHome() {
  var host = $m('m-home'); if (!host) return;
  var td = today(), s = plan.find(function (p) { return p.date === td; });
  var doneActs = activities.filter(function (a) { return a.date === td; });
  var pmc = computePMC();
  var g = (typeof resolveGoal === 'function') ? resolveGoal() : { watts: 0, date: null };
  var days = daysToGoal();
  var dl = new Date(td + 'T12:00').toLocaleDateString('it', { weekday: 'short', day: 'numeric', month: 'short' }).replace('.', '');
  var chip = phaseChip();

  var h = mHeader(dl, 'Oggi',
    '<div class="m-chips-r">' + (chip ? '<span class="m-chip acc">' + escHtml(chip) + '</span>' : '') +
    (days != null ? '<span class="m-sub">Gara A tra ' + days + ' gg</span>' : '') + '</div>');

  var hero;
  if (s && s.type === 'off' && s.strength) {
    hero = '<section class="m-card m-hero"><div class="m-lbl">Oggi niente bici</div><div class="m-h2">Forza in palestra</div>' +
      '<p class="m-p">' + escHtml(s.strength.scheme) + ' · ' + escHtml(STRENGTH_EXERCISES.join(', ')) + '</p>' +
      '<button class="m-cta" onclick="openSessionDetail(\'' + s.date + '\')">Dettaglio seduta' + IC.right + '</button></section>';
  } else if (!s || s.type === 'off') {
    hero = '<section class="m-card m-hero"><div class="m-lbl">Allenamento di oggi</div><div class="m-h2">Riposo</div>' +
      '<p class="m-p">Nessuna uscita in programma. Il recupero fa parte del piano.</p></section>';
  } else {
    var kind = sessionKind(s);
    var ifv = sessionIF(s.blocks);
    var mainBlock = (s.blocks || []).filter(function (b) { return b.z >= 2; })[0];
    var rng = mainBlock ? Math.round(mainBlock.lo * FTP / 100) + '-' + Math.round(mainBlock.hi * FTP / 100) + ' W' : '—';
    hero = '<section class="m-card m-hero"><div class="m-row"><div><div class="m-lbl">Allenamento di oggi</div><div class="m-h2">' + escHtml(s.name) + '</div></div>' +
      '<span class="m-tag">' + (doneActs.length ? 'Svolto' : KIND_LABEL[kind]) + '</span></div>' +
      '<div class="m-prof" role="img" aria-label="Profilo dell\'allenamento">' + profileBars(s.blocks, 64) + '</div>' +
      '<div class="m-kpis"><div><b>' + fmtHM(s.durMin) + '</b><span>Durata</span></div><div><b>' + s.tss + '</b><span>TSS stimato</span></div>' +
      '<div><b>' + rng + '</b><span>Potenza target</span></div></div>' +
      '<button class="m-cta" onclick="openSessionDetail(\'' + td + '\')">Dettaglio e nutrizione ' + IC.arrow + '</button></section>';
  }

  var tsb = pmc.tsb || 0;
  var tsbLbl = tsb > 5 ? 'Fresco' : tsb > -10 ? 'In carico' : 'Affaticato';
  var tsbCol = tsb > 5 ? 'up' : tsb > -10 ? 'warn' : 'dn';
  var hrv = tileTrend('hrv', 'HRV', function (v) { return Math.round(v) + ' ms'; });
  var slp = tileTrend('sleepH', 'Sonno', fmtSleep);
  var tiles = '<div class="m-tiles">' +
    '<div class="m-tile"><span class="m-lbl2">Forma (TSB)</span><b class="' + tsbCol + '">' + (tsb > 0 ? '+' : '') + tsb + '</b><em>' + tsbLbl + '</em><small>CTL ' + (pmc.ctl || '—') + ' · ATL ' + (pmc.atl || '—') + '</small></div>' +
    '<div class="m-tile"><span class="m-lbl2">HRV</span><b>' + hrv.v + '</b><em class="' + hrv.c + '">' + hrv.s + '</em></div>' +
    '<div class="m-tile"><span class="m-lbl2">Sonno</span><b>' + slp.v + '</b><em class="' + slp.c + '">' + slp.s + '</em></div></div>';

  var mon = mondayOf(0), strip = '';
  for (var i = 0; i < 7; i++) {
    var d = new Date(mon); d.setDate(mon.getDate() + i);
    var ds = dateKey(d), sp = plan.find(function (p) { return p.date === ds; });
    var dn = activities.some(function (a) { return a.date === ds; });
    var cls = 'm-day' + (ds === td ? ' today' : '');
    var dot = dn ? 'grn' : (sp && sp.type !== 'off') ? (ds === td ? 'acc' : 'blu') : 'off';
    strip += '<button class="' + cls + '" onclick="mOpenDay(\'' + ds + '\')" aria-label="' + DOW3[i] + ' ' + d.getDate() + '"><span>' + DOW1[i] + '</span><i class="' + dot + '"></i></button>';
  }
  var week = '<section><div class="m-row"><b class="m-h3">Questa settimana</b></div><div class="m-days">' + strip + '</div></section>';

  var pct = g.watts > 0 ? Math.min(100, Math.round(FTP / g.watts * 100)) : 0;
  var ftpCard = '<section class="m-card"><div class="m-row"><b class="m-h3">FTP verso obiettivo</b><span class="m-mono">' + FTP + ' / ' + (g.watts || '—') + ' W</span></div>' +
    '<div class="m-track"><div style="width:' + pct + '%;background:var(--acc);"></div></div>' +
    '<div class="m-sub">' + (g.watts > FTP ? 'Mancano ' + (g.watts - FTP) + ' W' : 'Obiettivo raggiunto') + (days != null ? ' · ' + days + ' giorni alla gara' : '') + '</div></section>';

  var ws = weekStats(0), wp = weekPlanned(0);
  var sunD = mondayOf(0); sunD.setDate(sunD.getDate() + 6);
  var mon0 = dateKey(mondayOf(0)), sun0 = dateKey(sunD);
  var nDone = activities.filter(function (a) { return a.date >= mon0 && a.date <= sun0; }).length;
  function bar(lbl, done, planned, fmt, col) {
    var p = planned > 0 ? Math.min(100, Math.round(done / planned * 100)) : 0;
    return '<div class="m-prog"><div class="m-row"><span class="m-sub">' + lbl + '</span><span class="m-mono">' + fmt(done) + ' <i>/ ' + fmt(planned) + ' previsti</i></span></div>' +
      '<div class="m-track"><div style="width:' + p + '%;background:' + col + ';"></div></div></div>';
  }
  var wsum = '<section class="m-card"><div class="m-row"><b class="m-h3">Riepilogo settimana</b><span class="m-sub">' + mon.getDate() + ' - ' + (function () { var x = new Date(mon); x.setDate(x.getDate() + 6); return x.getDate() + ' ' + x.toLocaleDateString('it', { month: 'short' }).replace('.', ''); })() + '</span></div>' +
    bar('TSS', Math.round(ws.tss), Math.round(wp.tss), function (v) { return Math.round(v); }, 'var(--acc)') +
    bar('Ore', ws.dur / 3600, wp.dur / 3600, function (v) { return fmtHM(v * 60); }, 'var(--blu)') +
    '<div class="m-sub">Uscite svolte ' + nDone + ' su ' + wp.sessions + ' · ' + Math.round(ws.km / 1000) + ' km</div></section>';

  host.innerHTML = h + '<div class="m-cols"><div class="m-col">' + hero + tiles + week + '</div><div class="m-col">' + ftpCard + wsum + '</div></div>';
}
function mOpenDay(ds) {
  var s = plan.find(function (p) { return p.date === ds; });
  if (s && (s.type !== 'off' || s.strength)) openSessionDetail(ds);
}

/* ---------- PIANO ---------- */

function mRenderPlan() {
  var host = $m('m-plan'); if (!host) return;
  var td = today();
  var pl = plan.filter(function (p) { return p.date >= SEASON_START && p.week; });
  var keys = [];
  pl.forEach(function (p) { if (keys.indexOf(p.week) < 0) keys.push(p.week); });
  var bands = [];
  keys.forEach(function (k) {
    var ph = phaseOf(k);
    if (bands.length && bands[bands.length - 1].phase === ph) bands[bands.length - 1].n++;
    else bands.push({ phase: ph, n: 1 });
  });
  var cur = weekKeyNow(), idx = cur ? keys.indexOf(cur) : -1;
  var macro = '';
  if (keys.length) {
    var left = idx >= 0 ? ((idx + 0.5) / keys.length * 100) : null;
    macro = '<section class="m-card"><div class="m-row"><b class="m-h3">Macrociclo</b><span class="m-sub">' + (idx >= 0 ? 'sett. ' + (idx + 1) + ' di ' + keys.length : keys.length + ' settimane') + '</span></div>' +
      '<div class="m-macro">' + (left != null ? '<span class="m-you" style="left:' + left + '%">TU</span>' : '') +
      '<div class="m-bands">' + bands.map(function (b) { return '<i style="flex:' + b.n + ';background:' + (PHASE_COLORS[b.phase] || '#4a5168') + ';"></i>'; }).join('') + '</div></div>' +
      '<div class="m-legend">' + bands.map(function (b) { return '<span><i style="background:' + (PHASE_COLORS[b.phase] || '#4a5168') + '"></i>' + escHtml(b.phase) + '</span>'; }).join('') + '</div>';
    if (idx >= 0) {
      var curBand = -1, endOfCur = 0;
      bands.forEach(function (b, i) { if (curBand < 0) { endOfCur += b.n; if (idx < endOfCur) curBand = i; } });
      var nxt = bands[curBand + 1];
      macro += '<div class="m-sub">Ora: ' + escHtml(bands[curBand].phase) + (nxt ? '. ' + escHtml(nxt.phase) + ' tra ' + (endOfCur - idx) + ' settimane.' : '. Ultima fase del piano.') + '</div>';
    }
    macro += '</section>';
  }

  var mon = mondayOf(M.week), sun = new Date(mon); sun.setDate(mon.getDate() + 6);
  var monS = dateKey(mon), sunS = dateKey(sun);
  var wk = plan.filter(function (p) { return p.date >= monS && p.date <= sunS; });
  var wTss = wk.reduce(function (s, p) { return s + (p.tss || 0); }, 0);
  var wMin = wk.reduce(function (s, p) { return s + (p.durMin || 0); }, 0);
  var nav = '<div class="m-weeknav"><button class="m-ico" aria-label="Settimana precedente" onclick="mWeek(-1)">' + IC.left + '</button>' +
    '<div><b>' + mon.getDate() + ' - ' + sun.getDate() + ' ' + sun.toLocaleDateString('it', { month: 'short' }).replace('.', '') + '</b><span class="m-sub">TSS ' + wTss + ' · ' + fmtHM(wMin) + '</span></div>' +
    '<button class="m-ico" aria-label="Settimana successiva" onclick="mWeek(1)">' + IC.right + '</button></div>';

  if (!isMobile()) {
    var okd = M.detailDate && plan.some(function (p) { return p.date === M.detailDate && (p.type !== 'off' || p.strength); });
    if (!okd) {
      var dflt = plan.find(function (p) { return p.date === td && p.type !== 'off'; }) ||
                 plan.find(function (p) { return p.date >= td && p.type !== 'off'; });
      M.detailDate = dflt ? dflt.date : null;
    }
  }
  var cards = '';
  for (var i = 0; i < 7; i++) {
    var d = new Date(mon); d.setDate(mon.getDate() + i);
    var ds = dateKey(d), s = plan.find(function (p) { return p.date === ds; });
    var act = activities.filter(function (a) { return a.date === ds; });
    if (s && s.type === 'off' && s.strength && !act.length) {
      cards += '<button class="m-pday rest' + (!isMobile() && ds === M.detailDate ? ' sel' : '') + '" onclick="openSessionDetail(\'' + ds + '\')"><span class="m-dow">' + DOW3[i] + '</span><span class="m-restl">Forza in palestra · ' + escHtml(s.strength.scheme) + '</span></button>';
      continue;
    }
    if (!s || s.type === 'off') {
      cards += '<div class="m-pday rest"><span class="m-dow">' + DOW3[i] + '</span><span class="m-restl">' + (act.length ? 'Uscita libera · ' + act.reduce(function (n, a) { return n + calcTSS(a); }, 0) + ' TSS' : 'Riposo') + '</span></div>';
      continue;
    }
    var st, stc;
    if (act.length) { st = 'Fatto · ' + act.reduce(function (n, a) { return n + calcTSS(a); }, 0) + ' TSS'; stc = 'grn'; }
    else if (ds === td) { st = 'Oggi'; stc = 'acc'; }
    else if (ds < td) { st = 'Non svolto'; stc = 'dim'; }
    else { st = 'Previsto'; stc = 'dim'; }
    cards += '<button class="m-pday' + (ds === td ? ' today' : '') + (!isMobile() && ds === M.detailDate ? ' sel' : '') + '" onclick="openSessionDetail(\'' + ds + '\')">' +
      '<span class="m-dow">' + DOW3[i] + '</span>' +
      '<span class="m-pmain"><b>' + escHtml(s.name) + '</b><span class="m-mono sm">' + fmtHM(s.durMin) + ' · TSS ' + s.tss + '</span><span class="m-mono sm ' + stc + '">' + st + '</span></span>' +
      '<span class="m-mini" aria-hidden="true">' + profileBars(s.blocks, 32) + '</span></button>';
  }

  var rides = (typeof WEEKDAY_RIDES === 'number') ? WEEKDAY_RIDES : 3;
  var goalRow = '<button class="m-row-btn" onclick="openSheet(\'goal\')"><span><b>Obiettivo e disponibilità</b><span class="m-sub">' +
    (typeof GOAL_FTP === 'number' ? GOAL_FTP + ' W' + (GOAL_FTP_IS_DEFAULT ? ' (predefinito)' : '') + ' · ' : '') + rides + ' uscite in settimana</span></span>' + IC.right + '</button>';

  var more = '<details class="m-more"><summary>Gare, aderenza e dettagli del piano</summary><div id="m-more-body"></div></details>';

  mStash(['export-status', 'races-render', 'compliance-render', 'plan-gen-meta']);
  host.innerHTML = mHeader(escHtml(phaseChip() || 'Piano di allenamento'), 'Piano',
      '<button class="m-btn" onclick="exportPlanToICU()">' + IC.download + 'Esporta</button>') +
    '<div id="m-export-slot" class="m-sub"></div>' + mSeg('plan') + macro +
    '<div class="m-pgrid"><div class="m-pleft">' + nav + '<div class="m-plist">' + cards + '</div>' + goalRow + more + '</div>' +
    '<aside class="m-pside" id="m-plan-side" aria-label="Dettaglio allenamento"></aside></div>';
  if (!isMobile()) mRenderDetail('m-plan-side');

  var slot = $m('m-export-slot'), ex = $m('export-status');
  if (slot && ex) slot.appendChild(ex);
  var body = $m('m-more-body');
  ['races-render', 'compliance-render', 'plan-gen-meta'].forEach(function (id) {
    var n = $m(id); if (n && body) body.appendChild(n);
  });
}
/* Sposta nodi esistenti in un deposito nascosto prima di riscrivere
   un contenitore, cosi' non vanno persi con innerHTML. */
function mStash(ids) {
  mEnsureSheet();
  var st = $m('m-stash');
  ids.forEach(function (id) { var n = $m(id); if (n && st) st.appendChild(n); });
}
function mWeek(dir) { M.week += dir; mRenderPlan(); }

/* ---------- DETTAGLIO ALLENAMENTO ---------- */

function openSessionDetail(ds) {
  if (!isMobile()) {
    /* desktop: il dettaglio e' il pannello di destra in Piano */
    M.detailDate = ds;
    var m0 = mondayOf(0), m1 = new Date(ds + 'T12:00');
    m1.setDate(m1.getDate() - ((m1.getDay() + 6) % 7));
    M.week = Math.round((m1 - m0) / 604800000);
    var act0 = document.querySelector('.page.active');
    if (!act0 || act0.id !== 'page-plan') showPage('plan');
    else mRenderPlan();
    return;
  }
  var act = document.querySelector('.page.active');
  M.prev = act ? act.id.replace('page-', '') : 'home';
  if (M.prev === 'detail') M.prev = 'plan';
  M.detailDate = ds;
  showPage('detail');
  mRenderDetail();
  window.scrollTo(0, 0);
  var c = document.querySelector('.content'); if (c) c.scrollTop = 0;
}
function closeDetail() { showPage(M.prev || 'home'); }

function mRenderDetail(hostId) {
  var side = !!hostId && hostId !== 'm-detail';
  var host = $m(hostId || 'm-detail'); if (!host) return;
  var s = plan.find(function (p) { return p.date === M.detailDate; });
  var back = side ? '' : '<div class="m-topbar"><button class="m-ico" aria-label="Indietro" onclick="closeDetail()">' + IC.left + '</button>' +
    '<span class="m-kick">' + (M.detailDate ? new Date(M.detailDate + 'T12:00').toLocaleDateString('it', { weekday: 'short', day: 'numeric', month: 'short' }).replace('.', '') : '') + '</span><span style="width:44px"></span></div>';
  if (side && M.detailDate) back = '<div class="m-kick">' + new Date(M.detailDate + 'T12:00').toLocaleDateString('it', { weekday: 'long', day: 'numeric', month: 'long' }) + '</div>';
  if (!s) { host.innerHTML = back + '<p class="m-p">Nessun allenamento per questo giorno.</p>'; return; }
  if (s.type === 'off' && s.strength) {
    host.innerHTML = back + '<h1 class="m-title">Forza in palestra</h1><div class="m-chips"><span class="m-chip acc">' + escHtml(phaseOf(s.week)) + '</span>' +
      '<span class="m-chip">' + escHtml(s.strength.scheme) + '</span><span class="m-chip">Evidenza alta</span></div>' +
      '<section class="m-card"><b class="m-h3">Seduta</b><p class="m-p">' + escHtml(s.desc) + '</p></section>';
    return;
  }

  var kind = sessionKind(s), ifv = sessionIF(s.blocks), kj = sessionKJ(s.blocks, FTP);
  var chips = '<span class="m-chip acc">' + escHtml(phaseOf(s.week)) + '</span><span class="m-chip">' + KIND_LABEL[kind] + '</span>';
  var act = activities.filter(function (a) { return a.date === s.date; });
  var ev = (typeof WORKOUT_EVIDENCE !== 'undefined') ? WORKOUT_EVIDENCE[s.method] : null;
  if (ev) chips += '<span class="m-chip">Evidenza ' + ev.lvl + '</span>';
  if (s.heat) chips += '<span class="m-chip">Calore</span>';
  if (s.block) chips += '<span class="m-chip">' + (s.block === 'rec' ? 'Recupero post-blocco' : 'Blocco ' + s.block.toUpperCase()) + '</span>';
  if (act.length) chips += '<span class="m-chip grn">Svolto · ' + act.reduce(function (n, a) { return n + calcTSS(a); }, 0) + ' TSS</span>';

  var head = '<h1 class="m-title">' + escHtml(s.name) + '</h1><div class="m-chips">' + chips + '</div>';
  var prof = '<section class="m-card"><div class="m-prof tall" role="img" aria-label="Profilo dell\'allenamento">' + profileBars(s.blocks, 84) + '</div>' +
    '<div class="m-kpis four"><div><b>' + fmtHM(s.durMin) + '</b><span>Durata</span></div><div><b>' + s.tss + '</b><span>TSS</span></div>' +
    '<div><b>' + (ifv ? ifv.toFixed(2) : '—') + '</b><span>IF stimato</span></div><div><b>' + kj + '</b><span>kJ</span></div></div></section>';

  var goal = s.desc ? '<section class="m-card"><b class="m-h3">Obiettivo della sessione</b><p class="m-p">' + escHtml(s.desc) + '</p>' +
    (ev ? '<div class="m-sub">Evidenza ' + ev.lvl + ': ' + escHtml(ev.txt) + '</div>' : '') + '</section>' : '';

  var rows = groupBlocks(s.blocks).map(function (g) {
    var b = g.b, lo = Math.round(b.lo * FTP / 100), hi = Math.round(b.hi * FTP / 100);
    var dur = b.d < 1 ? '30 s' : (b.d % 1 ? b.d.toFixed(1) : b.d) + ' min';
    return '<div class="m-step"><i style="background:' + zc(b.z) + '"></i><span><b>' + escHtml(b.l) + '</b><span class="m-sub">Z' + b.z + ' · ' + b.lo + '-' + b.hi + '% FTP</span></span>' +
      '<span class="m-stepr"><b class="m-mono">' + (g.n > 1 ? g.n + ' × ' : '') + dur + '</b><span class="m-mono sm">' + lo + '-' + hi + ' W</span></span></div>';
  }).join('');
  var struct = rows ? '<section class="m-card"><b class="m-h3">Struttura</b>' + rows + '</section>' : '';

  var notes = sessionNotes(s);
  var notesH = notes.length ? '<section class="m-card"><b class="m-h3">Note e accortezze</b><ul class="m-ul">' +
    notes.map(function (n) { return '<li>' + escHtml(n) + '</li>'; }).join('') + '</ul></section>' : '';

  var f = fuelPlan(s, (typeof WEIGHT_KG === 'number') ? WEIGHT_KG : 72);
  var fuel = '<section class="m-card"><b class="m-h3">Nutrizione</b>' +
    '<div class="m-fuel"><span class="m-lbl2">Prima</span><p>' + escHtml(f.pre) + '</p></div>' +
    '<div class="m-fuel"><span class="m-lbl2">Durante</span><p>' + escHtml(f.during) + '</p></div>' +
    '<div class="m-fuel"><span class="m-lbl2">Dopo</span><p>' + escHtml(f.post) + '</p></div>' +
    '<div class="m-sub">Indicazioni generali calcolate su peso (' + ((typeof WEIGHT_KG === 'number') ? WEIGHT_KG : 72) + ' kg) e durata, non una prescrizione individuale.</div></section>';

  host.innerHTML = back + head + prof + goal + struct + notesH + fuel;
}

/* ---------- ANALISI ---------- */

var AN_SECTIONS = [
  { k: 'proj', t: 'Proiezione FTP', sub: function () { var g = resolveGoal(); return FTP + ' W oggi' + (g.watts ? ', obiettivo ' + g.watts + ' W' : ''); }, ids: ['ch-ftp-proj', 'ch-pmc-proj', 'ch-pdm'] },
  { k: 'pot', t: 'Curva di potenza e best efforts', sub: function () { return 'Stagione e record assoluti'; }, ids: ['ch-pc', 'ch-watts'] },
  { k: 'mod', t: 'Modelli CP, W\' e Banister', sub: function () { var c = $m('cp-val'), w = $m('wp-val'); return (c && c.textContent !== '—') ? 'CP ' + c.textContent + ' · W\' ' + (w ? w.textContent : '') : 'CP, W\' bilanciato, impulso-risposta'; }, ids: ['ch-cp', 'ch-wbal', 'ch-banister'] },
  { k: 'dur', t: 'Durability', sub: function () { return 'Potenza dopo lavoro accumulato'; }, ids: ['durability-render'] },
  { k: 'zone', t: 'Zone e distribuzione intensità', sub: function () { return 'Zone Coggan su FTP ' + FTP + ' W'; }, ids: ['power-zones', 'zone-dist-power', 'zone-dist-hr'] },
  { k: 'load', t: 'Carico, forma e volume', sub: function () { var p = computePMC(); return 'CTL ' + (p.ctl || '—') + ' · ATL ' + (p.atl || '—') + ' · TSB ' + (p.tsb || '—'); }, ids: ['__pmcsplit', 'hm-wrap', 'ch-scatter', 'ch-ef', 'ch-vi', 'ch-decouple'] },
  { k: 'sea', t: 'Confronto stagioni', sub: function () { return 'Stagione attuale contro le precedenti'; }, ids: ['seasons-render'] },
  { k: 'par', t: 'Parametri e diagnostica', sub: function () { return 'FTP, LTHR e report di diagnostica'; }, ids: ['__params', 'diag-output'] }
];

function anNode(id) {
  if (id === '__pmcsplit') return document.querySelector('#page-analytics .pmc-split');
  if (id === '__params') { var f = $m('ftp-inp'); return f ? f.parentElement : null; }
  var e = $m(id); if (!e) return null;
  if (id === 'seasons-render' || id === 'durability-render' || id === 'diag-output') return e;
  return e.closest('.card') || e;
}

function mInitAnalytics() {
  var page = $m('page-analytics');
  if (!page || $m('m-an')) return;
  var wrap = document.createElement('div'); wrap.id = 'm-an'; wrap.className = 'm-only';
  var head = document.createElement('div'); head.id = 'm-an-head'; wrap.appendChild(head);
  AN_SECTIONS.forEach(function (sec) {
    var box = document.createElement('section'); box.className = 'm-acc'; box.id = 'm-acc-' + sec.k;
    box.innerHTML = '<button class="m-acc-h" aria-expanded="false" onclick="mToggleAn(\'' + sec.k + '\')"><span><b>' + sec.t + '</b><span class="m-sub" id="m-accs-' + sec.k + '"></span></span>' + IC.down + '</button><div class="m-acc-b"></div>';
    var body = box.querySelector('.m-acc-b');
    sec.ids.forEach(function (id) { var n = anNode(id); if (n) body.appendChild(n); });
    wrap.appendChild(box);
  });
  var rec = document.createElement('section'); rec.className = 'm-acc';
  rec.innerHTML = '<button class="m-acc-h" onclick="showPage(\'fitness\')"><span><b>Recupero, HRV e sonno</b><span class="m-sub" id="m-accs-rec"></span></span>' + IC.right + '</button>';
  wrap.insertBefore(rec, wrap.querySelector('#m-acc-sea'));
  page.insertBefore(wrap, page.firstChild);
  /* barra "indietro" sopra la pagina Recupero */
  var fit = $m('page-fitness');
  if (fit && !$m('m-fit-back')) {
    var b = document.createElement('div'); b.id = 'm-fit-back'; b.className = 'm-only m-topbar';
    b.innerHTML = '<button class="m-ico" aria-label="Torna ad Analisi" onclick="showPage(\'analytics\')">' + IC.left + '</button><b class="m-h3">Recupero e carico</b><span style="width:44px"></span>';
    fit.insertBefore(b, fit.firstChild);
  }
  /* Controllo segmentato anche sul Calendario */
  var cal = $m('page-calendar');
  if (cal && !$m('m-cal-seg')) {
    var sg = document.createElement('div'); sg.id = 'm-cal-seg'; sg.className = 'm-only'; sg.innerHTML = mSeg('calendar');
    cal.insertBefore(sg, cal.firstChild);
  }
}
function mToggleAn(k) {
  var box = $m('m-acc-' + k); if (!box) return;
  var open = !box.classList.contains('open');
  box.classList.toggle('open', open);
  box.querySelector('.m-acc-h').setAttribute('aria-expanded', open ? 'true' : 'false');
  M.anOpen[k] = open;
  if (open) {
    /* i grafici creati mentre erano nascosti hanno dimensione zero */
    try { renderAnalytics(); } catch (e) {}
    if (k === 'dur' && typeof renderDurability === 'function') { try { renderDurability(); } catch (e) {} }
    try { window.dispatchEvent(new Event('resize')); } catch (e) {}
  }
}
function mRenderAnalyticsHead() {
  var head = $m('m-an-head'); if (!head) return;
  var pmc = computePMC();
  var sb = (typeof seasonBounds === 'function') ? seasonBounds(seasonOf(today())) : null;
  head.innerHTML = mHeader(sb ? 'Stagione dal ' + sb.from.slice(8) + '/' + sb.from.slice(5, 7) : 'Stagione', 'Analisi') +
    '<div class="m-tiles two"><div class="m-tile"><span class="m-lbl2">CTL (fitness)</span><b>' + (pmc.ctl || '—') + '</b></div>' +
    '<div class="m-tile"><span class="m-lbl2">FTP stimato</span><b>' + FTP + ' W</b><em>' + (typeof WEIGHT_KG === 'number' && WEIGHT_KG ? (FTP / WEIGHT_KG).toFixed(2) + ' W/kg' : '') + '</em></div></div>' +
    '<section class="m-card"><div class="m-row"><b class="m-h3">Fitness, fatica e forma</b><span class="m-sub">ultimi 90 giorni</span></div>' +
    '<div class="m-chart"><canvas id="ch-m-pmc"></canvas></div>' +
    '<div class="m-legend"><span><i style="background:#e8ff47"></i>CTL</span><span><i style="background:#a78bfa"></i>ATL</span><span><i style="background:#3b82f6"></i>TSB</span></div></section>';
  var h = pmc.history.slice(-90);
  try {
    mkChart('ch-m-pmc', 'line', { labels: h.map(function (d) { return d.date.slice(5); }), datasets: [
      { label: 'CTL', data: h.map(function (d) { return d.ctl; }), borderColor: '#e8ff47', tension: .35, pointRadius: 0, borderWidth: 2.2 },
      { label: 'ATL', data: h.map(function (d) { return d.atl; }), borderColor: '#a78bfa', tension: .35, pointRadius: 0, borderWidth: 1.6, borderDash: [5, 4] },
      { label: 'TSB', data: h.map(function (d) { return d.tsb; }), borderColor: '#3b82f6', tension: .35, pointRadius: 0, borderWidth: 1.4 }
    ] }, { scales: { x: { ticks: { color: '#8a93a8', font: { size: 11 }, maxTicksLimit: 6 }, grid: { display: false } }, y: { ticks: { color: '#8a93a8', font: { size: 11 } }, grid: { color: 'rgba(255,255,255,.05)' } } } });
  } catch (e) { console.warn('mini-PMC:', e.message); }
  AN_SECTIONS.forEach(function (sec) {
    var el = $m('m-accs-' + sec.k);
    if (el) { try { el.textContent = sec.sub(); } catch (e) {} }
  });
  var rs = $m('m-accs-rec');
  if (rs) {
    try {
      var r = recoveryStatus();
      rs.textContent = !r ? 'Nessun dato di recupero' : r.score === 'alert' ? 'Segnali di affaticamento' : r.score === 'warn' ? 'Qualcosa da tenere d\'occhio' : 'Recupero nella norma';
    } catch (e) {}
  }
}

/* ---------- ATTIVITA ---------- */

var ACT_PROFILE_KEY = 'ctg_actprofile_v1';
var actProfiles = {};
var actQueue = [], actActive = 0, actObserver = null;
function loadActProfiles() { try { actProfiles = JSON.parse(localStorage.getItem(ACT_PROFILE_KEY) || '{}') || {}; } catch (e) { actProfiles = {}; } }
function saveActProfiles() {
  try {
    var keys = Object.keys(actProfiles);
    if (keys.length > 120) keys.slice(0, keys.length - 120).forEach(function (k) { delete actProfiles[k]; });
    localStorage.setItem(ACT_PROFILE_KEY, JSON.stringify(actProfiles));
  } catch (e) {}
}
function actProfileHtml(arr) {
  if (!arr) return '<div class="m-aprof empty">Nessun dato di potenza</div>';
  var mx = FTP * 1.5;
  return '<div class="m-aprof" role="img" aria-label="Potenza effettiva lungo l\'uscita">' + arr.map(function (w) {
    var hp = Math.max(3, Math.round(Math.min(w / mx, 1) * 44));
    return '<i style="height:' + hp + 'px;background:' + zc(zoneOfWatts(w, FTP)) + ';"></i>';
  }).join('') + '</div>';
}
function fillProfile(id) {
  var els = document.querySelectorAll('.m-aprof-slot[data-icu="' + id + '"]');
  for (var i = 0; i < els.length; i++) els[i].innerHTML = actProfileHtml(actProfiles[id] || null);
}
async function pumpActQueue() {
  while (actActive < 2 && actQueue.length) {
    var id = actQueue.shift();
    if (id in actProfiles) { fillProfile(id); continue; }
    actActive++;
    (async function (id) {
      try {
        var s = await fetchICUActivityStreams(id, ['watts']);
        actProfiles[id] = (s && Array.isArray(s.watts) && s.watts.length > 60) ? profileFromWatts(s.watts, 48) : null;
        if (s && Array.isArray(s.watts)) measureIsoFromActivity(id, s.watts);
        saveActProfiles();
      } catch (e) { actProfiles[id] = null; }
      fillProfile(id);
      actActive--;
      pumpActQueue();
    })(id);
  }
}
/* Se l'attivita' corrisponde a una sessione isoeffort pianificata (30/15,
   40/20, 30/30), misura la potenza media reale dei tratti "on" e la
   usa come riferimento per la prossima sessione dello stesso formato. */
function measureIsoFromActivity(id, watts) {
  if (typeof ISO_KEYS === 'undefined' || typeof isoOnPower !== 'function') return null;
  var a = activities.find(function (x) { return icuIdOf(x) === id; });
  if (!a) return null;
  var p = plan.find(function (x) { return x.date === a.date && ISO_KEYS[x.method]; });
  if (!p) return null;
  var k = ISO_KEYS[p.method], n = 0;
  (p.blocks || []).forEach(function (b) { if (b.micro) n += Math.round(b.d * 60 / (b.micro.onSec + b.micro.offSec)); });
  var w = isoOnPower(watts, k.on, n || k.reps);
  if (w) recordIsoPower(p.method, a.date, w);
  return w;
}
function observeProfiles() {
  var slots = document.querySelectorAll('.m-aprof-slot[data-icu]');
  if (!('IntersectionObserver' in window)) {
    for (var i = 0; i < slots.length && i < 8; i++) { actQueue.push(slots[i].getAttribute('data-icu')); }
    pumpActQueue(); return;
  }
  if (actObserver) actObserver.disconnect();
  actObserver = new IntersectionObserver(function (entries) {
    entries.forEach(function (en) {
      if (en.isIntersecting) { actQueue.push(en.target.getAttribute('data-icu')); actObserver.unobserve(en.target); }
    });
    pumpActQueue();
  }, { rootMargin: '200px' });
  for (var j = 0; j < slots.length; j++) actObserver.observe(slots[j]);
}

function mRenderActs() {
  var host = $m('m-acts'); if (!host) return;
  if (!M.actMonth) M.actMonth = today().slice(0, 7);
  var mo = M.actMonth;
  var label = new Date(mo + '-15T12:00').toLocaleDateString('it', { month: 'long', year: 'numeric' });
  var q = (M.actSearch || '').toLowerCase();
  function followed(a) { var s = plan.find(function (p) { return p.date === a.date; }); return !!(s && s.type !== 'off'); }
  var inMonth = activities.filter(function (a) { return a.date.slice(0, 7) === mo; });
  var list = inMonth.filter(function (a) {
    if (q && a.name.toLowerCase().indexOf(q) < 0) return false;
    if (M.actFilter === 'plan') return followed(a);
    if (M.actFilter === 'free') return !followed(a);
    if (M.actFilter === 'race') return !!a.isRace;
    return true;
  }).sort(function (a, b) { return b.date.localeCompare(a.date); });

  var tss = inMonth.reduce(function (s, a) { return s + calcTSS(a); }, 0);
  var dur = inMonth.reduce(function (s, a) { return s + (a.dur || 0); }, 0);
  function chip(k, t) { return '<button class="m-fchip' + (M.actFilter === k ? ' on' : '') + '" onclick="mActFilter(\'' + k + '\')">' + t + '</button>'; }

  var cards = list.map(function (a, i) {
    var np = calcNP(a), t = calcTSS(a), icu = icuIdOf(a), f = followed(a);
    var tag = a.isRace ? ['Gara', 'pur'] : f ? ['Seguito il piano', 'grn'] : ['Fuori piano', 'dim'];
    var dl = new Date(a.date + 'T12:00').toLocaleDateString('it', { weekday: 'short', day: 'numeric', month: 'short' }).replace('.', '');
    var prof = icu ? '<div class="m-aprof-slot" data-icu="' + icu + '">' + (icu in actProfiles ? actProfileHtml(actProfiles[icu]) : '<div class="m-aprof empty">Carico il profilo…</div>') + '</div>' : '';
    return '<article class="m-card m-act"><div class="m-row"><b class="m-h3">' + (a.isRace ? '🏁 ' : '') + escHtml(a.name) + '</b><span class="m-sub">' + dl + '</span></div>' +
      '<div class="m-kpis four sm"><div><b>' + fmtDur(a.dur) + '</b><span>Durata</span></div><div><b>' + fmtDist(a.dist) + ' km</b><span>Distanza</span></div><div><b>' + t + '</b><span>TSS</span></div><div><b>' + (np ? np + ' W' : '—') + '</b><span>NP</span></div></div>' +
      prof + '<div class="m-row"><span class="m-mono sm ' + tag[1] + '">' + tag[0] + '</span>' +
      '<button class="m-link" id="ad-btn-m' + i + '" onclick="toggleActivityDetail(\'m' + i + '\',' + (icu ? "'" + icu + "'" : 'null') + ')">▸ Dettagli</button></div>' +
      '<div class="ad-panel" id="ad-panel-m' + i + '" style="display:none;"></div></article>';
  }).join('');

  var legend = '<div class="m-legend z">' + [1, 2, 3, 4, 5, 6].map(function (z) { return '<span><i style="background:' + zc(z) + '"></i>Z' + z + '</span>'; }).join('') + '<em>Potenza effettiva nel tempo</em></div>';

  host.innerHTML = mHeader('<span class="m-monthnav"><button class="m-ico s" aria-label="Mese precedente" onclick="mActMonth(-1)">' + IC.left + '</button>' + escHtml(label) + '<button class="m-ico s" aria-label="Mese successivo" onclick="mActMonth(1)">' + IC.right + '</button></span>', 'Attività',
      '<button class="m-ico" aria-label="Cerca" onclick="mToggleSearch()">' + IC.search + '</button>') +
    (M.searchOpen ? '<input id="m-act-q" class="m-search" type="search" placeholder="Cerca per nome" value="' + escHtml(M.actSearch) + '" oninput="mActSearch(this.value)">' : '') +
    '<div class="m-tiles"><div class="m-tile"><span class="m-lbl2">Uscite</span><b>' + inMonth.length + '</b></div><div class="m-tile"><span class="m-lbl2">Ore</span><b>' + fmtHM(dur / 60) + '</b></div><div class="m-tile"><span class="m-lbl2">TSS</span><b>' + Math.round(tss) + '</b></div></div>' +
    '<div class="m-fchips">' + chip('all', 'Tutte') + chip('plan', 'Seguite') + chip('free', 'Fuori piano') + chip('race', 'Gare') + '</div>' + legend +
    (cards ? '<div class="m-alist">' + cards + '</div>' : '<p class="m-p">Nessuna attività con questi filtri.</p>');
  observeProfiles();
  if (M.searchOpen && document.activeElement && document.activeElement.id !== 'm-act-q') { /* il campo resta nello stato precedente */ }
}
function mActMonth(dir) {
  var p = (M.actMonth || today().slice(0, 7)).split('-'), d = new Date(+p[0], +p[1] - 1 + dir, 1);
  M.actMonth = d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2);
  mRenderActs();
}
function mActFilter(k) { M.actFilter = k; mRenderActs(); }
function mToggleSearch() { M.searchOpen = !M.searchOpen; if (!M.searchOpen) M.actSearch = ''; mRenderActs(); var q = $m('m-act-q'); if (q) q.focus(); }
function mActSearch(v) {
  M.actSearch = v; var pos = v.length; mRenderActs();
  var q = $m('m-act-q'); if (q) { q.focus(); try { q.setSelectionRange(pos, pos); } catch (e) {} }
}

/* ---------- Aggancio alle funzioni esistenti ---------- */

(function () {
  function wrap(name, fn, onlyMobile) {
    var orig = window[name];
    if (typeof orig !== 'function') return;
    window[name] = function () {
      var r = orig.apply(this, arguments);
      if (!onlyMobile || isMobile()) { try { fn(); } catch (e) { console.warn(name + ' (mobile):', e.message); } }
      return r;
    };
  }
  wrap('renderHome', mRenderHome);
  wrap('renderPlanPage', mRenderPlan);
  wrap('renderActs', mRenderActs);
  wrap('renderAnalytics', function () { mInitAnalytics(); mRenderAnalyticsHead(); }, true);

  /* La barra di navigazione evidenzia la voce madre: Calendario
     appartiene a Piano, Recupero e Dettaglio a Analisi e Piano. */
  var TAB_OF = { calendar: 'plan', fitness: 'analytics', detail: null };
  window.syncTabbar = function (id) {
    var t = (id in TAB_OF) ? (TAB_OF[id] || M.prev || 'home') : id;
    if (t === 'calendar') t = 'plan';
    var btns = document.querySelectorAll('#tabbar button');
    for (var i = 0; i < btns.length; i++) btns[i].classList.toggle('active', btns[i].dataset.tab === t);
  };
  if (typeof TITLES === 'object') TITLES.detail = 'Dettaglio allenamento';

  function boot() {
    mEnsureSheet();
    loadActProfiles();
    var was = isMobile();
    try {
      window.matchMedia('(max-width:900px)').addEventListener('change', function (e) { if (e.matches !== was) location.reload(); });
    } catch (e) {}
    try { mRenderHome(); mRenderPlan(); mRenderActs(); } catch (e) { console.warn('avvio viste:', e.message); }
    if (!was) return;
    mInitAnalytics();
    try { mRenderAnalyticsHead(); } catch (e) { console.warn('avvio analisi mobile:', e.message); }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
