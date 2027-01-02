// Statalis — contrôle Pinnacle (OddsPapi, offre gratuite : 250 requêtes par mois).
// Deux passages par jour au plus, lancés par la collecte horaire.
// 1. Calcule les probabilités Statalis des matchs des 36 prochaines heures, avec le moteur de l'appli (copie dans moteur/).
// 2. Lit les cotes Pinnacle (avant-match uniquement) des compétitions concernées, 5 compétitions par requête.
// 3. Publie seulement le résultat de la comparaison dans data/pinnacle.json : « d'accord » (0)
//    ou l'écart en points quand Pinnacle est plus prudent. Jamais les cotes Pinnacle elles-mêmes
//    (conditions OddsPapi : pas de redistribution des données).
// La clé (secret ODDSPAPI_KEY) n'est jamais affichée : aucune adresse de requête n'est écrite dans le journal.
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const E = require('./moteur/engine.js');
const DM = require('./moteur/data.js');
DM.Engine = E; // data.js cherche le moteur sur son propre objet
const D = DM.Data;
const G = require('./moteur/digest.js');

const API = 'https://api.oddspapi.io/v4/';
const OUT = 'data/pinnacle.json';
const STATE = 'pinnacle-etat.json';
const SEUIL = 0.05;      // écart signalé : Pinnacle au moins 5 points sous Statalis
const MIN_P = 0.6;       // sélections contrôlées : probabilité Statalis d'au moins 60 %
const MAX_MONTH = 220;   // marge sous les 250 requêtes gratuites
const GAP_H = 7.5;       // au moins 7 h 30 entre deux passages
const HOURS = [6, 20];   // passages entre 6 h et 20 h UTC
const AHEAD_H = 36;      // matchs des 36 prochaines heures
const MARKETS = new Set(['win', 'dc', 'total', 'spread']);

// Compétitions de l'appli -> compétition OddsPapi (trouvée une fois, puis gardée dans pinnacle-etat.json)
const WANT = {
  'soccer/eng.1': { sport: 'soccer', cat: 'england', names: ['premier league'] },
  'soccer/esp.1': { sport: 'soccer', cat: 'spain', names: ['laliga', 'la liga', 'primera division'] },
  'soccer/ita.1': { sport: 'soccer', cat: 'italy', names: ['serie a'] },
  'soccer/ger.1': { sport: 'soccer', cat: 'germany', names: ['bundesliga'] },
  'soccer/fra.1': { sport: 'soccer', cat: 'france', names: ['ligue 1'] },
  'soccer/uefa.champions': { sport: 'soccer', cat: '', names: ['uefa champions league', 'champions league'] },
  'soccer/uefa.europa': { sport: 'soccer', cat: '', names: ['uefa europa league', 'europa league'] },
  'basketball/nba': { sport: 'basketball', cat: 'usa', names: ['nba'] },
  'hockey/nhl': { sport: 'ice hockey', cat: 'usa', names: ['nhl'] },
  'football/nfl': { sport: 'american football', cat: 'usa', names: ['nfl'] }
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
function readJSON(f, def) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return def; } }
function writeJSON(f, v) { fs.writeFileSync(f, JSON.stringify(v)); }

class ApiError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

/** Requête OddsPapi. Le message d'erreur ne contient jamais l'adresse (elle porte la clé). */
function makeApi(key, state, fetchImpl) {
  let last = 0;
  return async function get(path, params) {
    if (state.used >= MAX_MONTH) throw new ApiError(0, 'quota mensuel atteint (' + state.used + ' requêtes)');
    const wait = 1600 - (Date.now() - last);
    if (wait > 0) await sleep(wait);
    last = Date.now();
    const q = new URLSearchParams(Object.assign({}, params, { apiKey: key }));
    state.used++;
    let r;
    try { r = await fetchImpl(API + path + '?' + q, { headers: { Accept: 'application/json', 'User-Agent': 'Statalis/1.0 (lecture seule)' } }); }
    catch (e) { throw new ApiError(0, 'réseau : ' + (e && e.name || 'erreur')); }
    if (r.status === 401 || r.status === 403) throw new ApiError(r.status, 'clé refusée (HTTP ' + r.status + ')');
    if (r.status === 429) throw new ApiError(429, 'trop de requêtes (HTTP 429)');
    if (!r.ok) throw new ApiError(r.status, 'HTTP ' + r.status + ' sur ' + path);
    return r.json();
  };
}

/** Trouve les numéros OddsPapi des sports et compétitions (environ 5 requêtes, une seule fois). */
async function discover(get, state, log) {
  state.tournaments = state.tournaments || {};
  const missing = Object.keys(WANT).filter((k) => !state.tournaments[k]);
  if (!missing.length) return;
  if (!state.sports) {
    const list = await get('sports', {});
    state.sports = {};
    (Array.isArray(list) ? list : []).forEach((s) => {
      const n = norm(s.sportName || s.name || s.slug);
      state.sports[n] = s.sportId;
      if (s.slug) state.sports[norm(s.slug)] = s.sportId;
    });
    if (!state.sports.soccer) state.sports.soccer = 10; // n° du football dans la documentation OddsPapi
  }
  const bySport = {};
  missing.forEach((k) => { (bySport[WANT[k].sport] = bySport[WANT[k].sport] || []).push(k); });
  for (const [sport, keys] of Object.entries(bySport)) {
    const sid = state.sports[norm(sport)];
    if (!sid) { log('sport introuvable chez OddsPapi : ' + sport); continue; }
    const list = await get('tournaments', { sportId: sid });
    for (const k of keys) {
      const w = WANT[k];
      const cands = (Array.isArray(list) ? list : []).filter((t) => w.names.includes(norm(t.tournamentName)) || w.names.includes(norm(String(t.tournamentSlug || '').replace(/-/g, ' '))));
      const good = cands.filter((t) => !w.cat || norm(t.categorySlug || t.categoryName).includes(w.cat));
      const pick = (good.length ? good : (w.cat ? [] : cands)).sort((a, b) => ((b.futureFixtures || 0) + (b.upcomingFixtures || 0)) - ((a.futureFixtures || 0) + (a.upcomingFixtures || 0)))[0];
      if (pick) { state.tournaments[k] = pick.tournamentId; log(k + ' -> ' + pick.tournamentName + ' (' + (pick.categoryName || pick.categorySlug || '?') + ', n° ' + pick.tournamentId + ')'); }
      else log(k + ' : compétition introuvable');
    }
  }
}

/**
 * Cotes Pinnacle d'un match (match complet, avant-match) : {ml:{home,draw,away}, totals:{L:{over,under}}, spreads:{h:{home,away}}}
 * Les identifiants Pinnacle ont la forme « line/<sport>/<ligue>/<match>/<ligne>/<période>/<type> » ;
 * les issues : « home », « draw », « away », « 2.5/over », « -1.5/home ».
 */
function pinnacleBook(fx, diag) {
  const bo = fx.bookmakerOdds || {};
  const slug = Object.keys(bo).find((s) => s === 'pinnacle') || Object.keys(bo).find((s) => /^pinnacle/.test(s));
  const b = slug && bo[slug];
  if (!b || b.suspended || b.bookmakerIsActive === false) return null;
  const out = { ml: {}, totals: {}, spreads: {} };
  // Pinnacle range les corners et les cartons dans des matchs à part (mêmes équipes, mêmes types de marchés) :
  // on garde seulement le match principal, celui du numéro Pinnacle du match (bookmakerFixtureId).
  const groups = {};
  for (const m of Object.values(b.markets || {})) {
    const parts = String(m.bookmakerMarketId || '').split('/');
    if (parts[0] !== 'line' || parts.length < 7) continue;
    (groups[parts[3]] = groups[parts[3]] || []).push(m);
  }
  const fid = String(b.bookmakerFixtureId || '');
  const ids = Object.keys(groups);
  let mainId = groups[fid] ? fid : null;
  if (!mainId && ids.length === 1) mainId = ids[0];
  if (diag) { diag.groups[ids.length] = (diag.groups[ids.length] || 0) + 1; diag.fid[groups[fid] ? 'trouve' : 'absent'] = (diag.fid[groups[fid] ? 'trouve' : 'absent'] || 0) + 1; }
  if (!mainId) return null; // plusieurs matchs Pinnacle sans moyen sûr de reconnaître le principal : on s'abstient
  for (const m of groups[mainId]) {
    if (m.marketActive === false) continue;
    const id = String(m.bookmakerMarketId || '');
    const parts = id.split('/');
    const type = parts[parts.length - 1], period = parts[parts.length - 2];
    if (diag) diag.types[type + '@' + period] = (diag.types[type + '@' + period] || 0) + 1;
    if (period !== '0') continue; // match complet seulement
    for (const o of Object.values(m.outcomes || {})) {
      const pl = (o.players && (o.players['0'] || Object.values(o.players)[0])) || o;
      if (!pl || pl.active === false) continue;
      const price = Number(pl.price);
      if (!(price > 1)) continue;
      const lab = String(pl.bookmakerOutcomeId || '').toLowerCase();
      if (diag && diag.labels.size < 40) diag.labels.add(type + ':' + lab.replace(/[\d.+-]+/g, '#'));
      if (type === 'moneyline' && /^(home|draw|away)$/.test(lab)) out.ml[lab] = price;
      else if (type === 'totals') {
        const mm = /^([\d.]+)\/(over|under)$/.exec(lab);
        if (mm) (out.totals[+mm[1]] = out.totals[+mm[1]] || {})[mm[2]] = price;
      } else if (type === 'spreads' || type === 'spread') {
        const mm = /^([+-]?[\d.]+)\/(home|away)$/.exec(lab);
        if (mm) {
          const h = +mm[1];
          const homeLine = mm[2] === 'home' ? h : -h; // on range par la ligne de l'équipe à domicile
          (out.spreads[homeLine] = out.spreads[homeLine] || {})[mm[2]] = price;
        }
      }
    }
  }
  return out;
}

/** Cotes -> probabilités sans marge, seulement si la marge est plausible (évite d'apparier deux lignes différentes). */
function fair(prices) {
  if (prices.some((x) => !(x > 1))) return null;
  const over = prices.reduce((a, x) => a + 1 / x, 0);
  return over >= 0.995 && over <= 1.12 ? E.devig(prices) : null;
}

/** Probabilité Pinnacle (sans marge) d'une sélection Statalis, ou null. swap : domicile/extérieur inversés chez Pinnacle. */
function pinProb(s, book, kind, swap) {
  const P = (side) => (swap ? (side === 'home' ? 'away' : side === 'away' ? 'home' : side) : side);
  const ml = book.ml;
  if (s.market === 'win' || s.market === 'dc') {
    let pH, pA, pD = null;
    if (kind === 'soccer') {
      const d = fair([ml[P('home')], ml.draw, ml[P('away')]]);
      if (!d) return null;
      [pH, pD, pA] = d;
    } else {
      if (ml.draw) return null; // 3 issues hors foot : temps réglementaire, pas comparable
      const d = fair([ml[P('home')], ml[P('away')]]);
      if (!d) return null;
      [pH, pA] = d;
    }
    if (s.market === 'win') return s.side === 'home' ? pH : s.side === 'away' ? pA : null;
    if (pD === null) return null;
    return s.side === 'home' ? pH + pD : s.side === 'away' ? pA + pD : s.side === 'nodraw' ? pH + pA : null;
  }
  if (s.market === 'total') {
    const t = book.totals[s.line];
    const d = t && fair([t.over, t.under]);
    return d ? (s.side === 'over' ? d[0] : s.side === 'under' ? d[1] : null) : null;
  }
  if (s.market === 'spread') {
    // ligne de l'équipe à domicile chez Statalis -> chez Pinnacle (l'équipe « home » de Pinnacle est l'extérieur si swap)
    const homeLine = s.side === 'home' ? s.line : -s.line;
    const pinHomeLine = swap ? -homeLine : homeLine;
    const sp = book.spreads[pinHomeLine];
    const d = sp && fair([sp.home, sp.away]);
    if (!d) return null;
    const mySide = P(s.side);
    return mySide === 'home' ? d[0] : d[1];
  }
  return null;
}

/** Matchs Statalis des 36 prochaines heures, avec leurs sélections à contrôler. */
async function statalisEvents(now, loadEvents) {
  const settings = { leagues: {}, days: 1 };
  Object.keys(WANT).forEach((k) => { settings.leagues[k] = true; });
  const res = await loadEvents(settings);
  const markets = readJSON('data/odds.json', null);
  const fresh = G.freshMarkets(markets, now);
  const evs = G.withExtras(res.events, fresh, G.marketsAge(markets, now), () => true)
    .filter((e) => WANT[e.league.key] && Date.parse(e.date) > now && Date.parse(e.date) <= now + AHEAD_H * 3600e3);
  const out = [];
  evs.forEach((e) => {
    const sels = E.buildSelections(e, e.extras).filter((s) => MARKETS.has(s.market) && s.prob >= MIN_P && s.prob <= 0.97);
    if (sels.length) out.push({ e, sels });
  });
  return { list: out, errors: res.errors || [] };
}

function shouldRun(state, now, force) {
  if (force) return true;
  const h = new Date(now).getUTCHours();
  if (h < HOURS[0] || h >= HOURS[1]) return false;
  if (state.retryAt && now < state.retryAt) return false; // après une erreur : on attend avant de réessayer
  return !state.lastPass || now - state.lastPass >= GAP_H * 3600e3;
}

/** Un passage complet. deps : { key, now, force, fetch, loadEvents, log } (remplaçables pour les tests). */
async function run(deps) {
  const { key, now, log } = deps;
  if (!key) { log('clé OddsPapi absente (secret ODDSPAPI_KEY) : contrôle Pinnacle désactivé'); return { skipped: 'cle' }; }
  const state = readJSON(STATE, {});
  const month = new Date(now).toISOString().slice(0, 7);
  if (state.month !== month) { state.month = month; state.used = 0; }
  if (!shouldRun(state, now, deps.force)) { log('contrôle Pinnacle : pas de passage prévu maintenant (' + state.used + ' requête(s) ce mois-ci)'); return { skipped: 'horaire' }; }

  const get = makeApi(key, state, deps.fetch);
  const summary = { at: new Date(now).toISOString(), checked: 0, alerts: 0, needed: 0, unmatched: [], matches: [] };
  try {
    const { list, errors } = await statalisEvents(now, deps.loadEvents);
    if (errors.length) log('ESPN : ' + errors.join(' ; '));
    summary.needed = list.length;
    if (!list.length) { log('aucun match à contrôler dans les ' + AHEAD_H + ' h'); state.lastPass = now; return finish(state, summary, null, now, log); }
    await discover(get, state, log);

    const tIds = [...new Set(list.map((x) => state.tournaments[x.e.league.key]).filter(Boolean))];
    const byT = {}; // n° de compétition -> clé de ligue
    Object.entries(state.tournaments).forEach(([k, id]) => { byT[id] = k; });
    const fixtures = [];
    const diag = { types: {}, labels: new Set(), fixtures: 0, withPinnacle: 0, groups: {}, fid: {} };
    for (let i = 0; i < tIds.length; i += 5) {
      const ids = tIds.slice(i, i + 5);
      const r = await get('odds-by-tournaments', { tournamentIds: ids.join(','), bookmaker: 'pinnacle', language: 'en', verbosity: 3, oddsFormat: 'decimal' });
      const arr = Array.isArray(r) ? r : (r && (r.data || r.fixtures)) || [];
      arr.forEach((fx) => {
        diag.fixtures++;
        if (fx.statusId !== undefined && fx.statusId !== 0) return; // avant-match seulement
        const book = pinnacleBook(fx, diag);
        if (!book) return;
        diag.withPinnacle++;
        fixtures.push({ league: byT[fx.tournamentId], t: Date.parse(fx.startTime || fx.trueStartTime || ''), p1: fx.participant1Name || '', p2: fx.participant2Name || '', book });
      });
    }
    summary.diag = { fixtures: diag.fixtures, withPinnacle: diag.withPinnacle, groupes: diag.groups, numeroMatch: diag.fid,
      marches: Object.fromEntries(Object.entries(diag.types).filter(([k]) => /^[a-z]/i.test(k))), issues: [...diag.labels] };
    log('OddsPapi : ' + diag.fixtures + ' match(s) reçus, ' + diag.withPinnacle + ' avec Pinnacle ; marchés vus : ' +
      Object.entries(diag.types).map(([k, n]) => k + '×' + n).join(', ') + ' ; issues : ' + [...diag.labels].join(', '));

    const prev = readJSON(OUT, null);
    const res = { events: {}, sel: {} };
    if (prev && prev.v === 1) { // on garde les contrôles précédents des matchs pas encore joués
      Object.entries(prev.events || {}).forEach(([id, st]) => { if (Date.parse(st) > now) res.events[id] = st; });
      Object.entries(prev.sel || {}).forEach(([k, v]) => { if (res.events[k.split(':')[0]]) res.sel[k] = v; });
    }
    for (const { e, sels } of list) {
      const t = Date.parse(e.date);
      const hn = e.home.raw || e.home.name, an = e.away.raw || e.away.name;
      let found = null;
      for (const f of fixtures) {
        if (f.league !== e.league.key || !(Math.abs(f.t - t) <= 3 * 3600e3)) continue;
        const o = E.orient(hn, an, [f.p1], [f.p2]);
        if (o) { found = { f, swap: o === 'crossed' }; break; }
      }
      if (!found) { summary.unmatched.push(hn + ' - ' + an); continue; }
      // Diagnostic (sans cote) : appariement et favori de chaque côté, pour vérifier l'orientation domicile/extérieur
      const ml = found.f.book.ml, favPin = ml.home && ml.away ? (ml.home < ml.away ? 'home' : 'away') : null;
      const wins = sels.filter((x) => x.market === 'win');
      summary.matches.push({ statalis: hn + ' - ' + an, pinnacle: found.f.p1 + ' - ' + found.f.p2, inverse: found.swap,
        minutes: Math.round((found.f.t - t) / 60000), favStatalis: wins.length ? wins[0].side : null,
        favPinnacle: favPin && found.swap ? (favPin === 'home' ? 'away' : 'home') : favPin });
      let any = false;
      for (const s of sels) {
        const q = pinProb(s, found.f.book, e.league.kind, found.swap);
        if (q === null) continue;
        any = true;
        const gap = s.prob - q;
        res.sel[s.key] = gap >= SEUIL ? -Math.round(gap * 100) : 0;
        if (gap >= SEUIL) summary.alerts++;
      }
      if (any) { res.events[e.id] = e.date; summary.checked++; }
    }
    state.lastPass = now;
    return finish(state, summary, res, now, log);
  } catch (err) {
    log('contrôle Pinnacle interrompu : ' + (err && err.message || err));
    // Pas de nouvel essai à chaque heure (chaque essai coûte une requête) : 2 h après une erreur, 12 h si la clé est refusée.
    state.retryAt = now + (err && (err.status === 401 || err.status === 403) ? 12 : 2) * 3600e3;
    if (state.used >= MAX_MONTH) state.lastPass = now;
    writeJSON(STATE, state);
    return { error: String(err && err.message || err) };
  }
}

function finish(state, summary, res, now, log) {
  if (res) {
    const out = { v: 1, generatedAt: new Date(now).toISOString(), source: 'Pinnacle (OddsPapi)', seuil: Math.round(SEUIL * 100), events: res.events, sel: res.sel };
    fs.mkdirSync('data', { recursive: true });
    writeJSON(OUT, out);
  }
  delete state.retryAt;
  state.lastResult = summary; // diagnostic sans aucune cote : noms des matchs appariés, favoris, types de marchés
  writeJSON(STATE, state);
  log('contrôle Pinnacle : ' + summary.checked + '/' + summary.needed + ' match(s) contrôlé(s), ' + summary.alerts + ' alerte(s), ' + state.used + ' requête(s) ce mois-ci' +
    (summary.unmatched.length ? ' ; non trouvés : ' + summary.unmatched.slice(0, 12).join(' | ') : ''));
  return summary;
}

export { run, pinnacleBook, pinProb, fair, shouldRun, discover, WANT, SEUIL };
if (!process.env.PA_NO_MAIN) {
  await run({
    key: process.env.ODDSPAPI_KEY || '', now: Number(process.env.PA_NOW) || Date.now(), force: process.env.PA_PINNACLE_FORCE === '1',
    fetch: globalThis.fetch, loadEvents: (s) => D.loadEvents(s), log: (m) => console.log(m)
  });
}
