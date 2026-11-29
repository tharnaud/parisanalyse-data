/*
 * ParisAnalyse — moteur de calcul (aucune IA).
 * Transforme les cotes bookmaker (DraftKings via ESPN) en probabilités,
 * construit les sélections (favoris, outsiders, buts/points), évalue les risques,
 * calcule les combinés et règle les paris à partir du score final.
 *
 * Script classique (pas de module ES) pour fonctionner dans une WebView Android
 * chargée depuis file://, et exportable dans Node pour les tests.
 */
(function (root) {
  'use strict';

  // ---------- Conversions de cotes ----------

  /** Cote américaine (+150, -200, "EVEN") -> cote décimale. */
  function americanToDecimal(a) {
    if (a === null || a === undefined || a === '') return null;
    if (typeof a === 'string') {
      const s = a.trim().toUpperCase();
      if (s === 'EVEN' || s === 'EV') return 2;
      a = parseFloat(s.replace('+', ''));
    }
    if (!isFinite(a) || a === 0) return null;
    return a > 0 ? 1 + a / 100 : 1 + 100 / Math.abs(a);
  }

  /** Retire la marge du bookmaker (normalisation proportionnelle). */
  function devig(decimals) {
    if (!decimals.length || decimals.some(function (d) { return !d || d <= 1; })) return null;
    const imp = decimals.map(function (d) { return 1 / d; });
    const sum = imp.reduce(function (s, x) { return s + x; }, 0);
    return imp.map(function (x) { return x / sum; });
  }

  /** "o3.5" / "u3.5" / "-1.5" / "+1.5" -> nombre. */
  function parseLine(l) {
    if (l === null || l === undefined) return null;
    const n = parseFloat(String(l).replace(/^[ou]/i, '').replace('+', ''));
    return isFinite(n) ? n : null;
  }

  function pick(side) {
    // ESPN fournit open/close ; on prend la dernière cote (close), sinon l'ouverture.
    if (!side) return { now: null, open: null };
    return { now: side.close || side.open || null, open: side.open || null };
  }

  // ---------- Noms d'équipes (ESPN anglais -> libellés Betclic) ----------

  const TEAM_FR = {
    'Paris Saint-Germain': 'Paris SG', 'Napoli': 'Naples', 'Sevilla': 'Séville', 'Seville': 'Séville',
    'Como': 'Côme', 'AS Roma': 'Roma', 'Internazionale': 'Inter Milan', 'Inter Milan': 'Inter Milan',
    'AC Milan': 'Milan AC', 'Real Betis': 'Betis', 'Atlético Madrid': 'Atlético Madrid',
    'Atletico Madrid': 'Atlético Madrid', 'Barcelona': 'Barcelone', 'Valencia': 'Valence',
    'Deportivo La Coruña': 'Deportivo La Corogne', 'Deportivo La Coruna': 'Deportivo La Corogne',
    'Bologna': 'Bologne', 'Monaco': 'AS Monaco', 'AS Monaco': 'AS Monaco', 'Bayern Munich': 'Bayern Munich',
    'Bayer Leverkusen': 'Bayer Leverkusen', 'Borussia Dortmund': 'Borussia Dortmund',
    'Borussia Mönchengladbach': "Borussia M'Gladbach", 'Eintracht Frankfurt': 'Eintracht Francfort',
    'Cologne': 'Cologne', 'FC Cologne': 'Cologne', 'Lazio': 'Lazio', 'Juventus': 'Juventus',
    'Genoa': 'Genoa', 'Venezia': 'Venise', 'Real Sociedad': 'Real Sociedad', 'Athletic Club': 'Athletic Bilbao',
    'Mallorca': 'Majorque', 'Celta Vigo': 'Celta Vigo', 'Real Madrid': 'Real Madrid',
    'Olympique Lyonnais': 'Lyon', 'Lyon': 'Lyon', 'Marseille': 'Marseille', 'Olympique de Marseille': 'Marseille',
    'Lille': 'Lille', 'Lens': 'RC Lens', 'Strasbourg': 'Strasbourg', 'Stade Rennais': 'Rennes', 'Rennes': 'Rennes',
    'Le Havre AC': 'Le Havre', 'Le Havre': 'Le Havre', 'Toulouse': 'Toulouse', 'Nice': 'Nice', 'Brest': 'Brest',
    'Nantes': 'Nantes', 'Auxerre': 'Auxerre', 'Angers': 'Angers', 'Lorient': 'Lorient', 'Paris FC': 'Paris FC',
    'Tottenham Hotspur': 'Tottenham', 'Manchester City': 'Manchester City', 'Manchester United': 'Manchester United',
    'Nottingham Forest': 'Nottingham Forest', 'Brighton & Hove Albion': 'Brighton', 'Wolverhampton Wanderers': 'Wolverhampton',
    'West Ham United': 'West Ham', 'Newcastle United': 'Newcastle', 'Leeds United': 'Leeds'
  };
  function frName(team) {
    if (!team) return '?';
    return TEAM_FR[team.displayName] || team.displayName || team.shortDisplayName || team.abbreviation || '?';
  }

  // ---------- Lecture d'un événement ESPN ----------

  /**
   * Normalise un événement du scoreboard ESPN.
   * @param {object} ev  événement brut
   * @param {object} league  {key, sport, name, kind: 'soccer'|'us'}
   */
  function parseEvent(ev, league) {
    const c = ev && ev.competitions && ev.competitions[0];
    if (!c) return null;
    const home = (c.competitors || []).find(function (x) { return x.homeAway === 'home'; });
    const away = (c.competitors || []).find(function (x) { return x.homeAway === 'away'; });
    if (!home || !away) return null;
    const st = (ev.status && ev.status.type) || (c.status && c.status.type) || {};
    const o = (c.odds && c.odds[0]) || null;
    return {
      id: String(ev.id),
      league: league,
      date: ev.date || c.date,
      state: st.state || 'pre',            // pre | in | post
      completed: !!st.completed,
      statusName: st.name || '',
      home: { id: String(home.team.id), name: frName(home.team), raw: home.team.displayName, score: num(home.score), abbr: home.team.abbreviation || '', color: home.team.color || '' },
      away: { id: String(away.team.id), name: frName(away.team), raw: away.team.displayName, score: num(away.score), abbr: away.team.abbreviation || '', color: away.team.color || '' },
      odds: o ? {
        provider: (o.provider && (o.provider.displayName || o.provider.name)) || 'Bookmaker',
        ml: o.moneyline ? { home: pick(o.moneyline.home), away: pick(o.moneyline.away), draw: pick(o.moneyline.draw) } : null,
        spread: o.pointSpread ? { home: pick(o.pointSpread.home), away: pick(o.pointSpread.away) } : null,
        total: o.total ? { over: pick(o.total.over), under: pick(o.total.under) } : null
      } : null
    };
  }
  function num(s) { const n = parseFloat(s); return isFinite(n) ? n : null; }

  // ---------- Correspondance des équipes entre sources ----------

  function norm(s) {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  }
  const STOP = new Set(('fc cf afc sc ac as ss us ssc calcio club de la le el the rc rcd ogc osc sco cd ud sd ca vfb vfl tsg fsv sv bv ' +
    'borussia stade olympique real los las new san st saint fk sk').split(' '));
  const ALIAS = { cologne: 'koln', koln: 'cologne', munich: 'munchen', munchen: 'munich', athletic: 'bilbao', bilbao: 'athletic',
    internazionale: 'inter', napoli: 'naples', naples: 'napoli', sevilla: 'seville', seville: 'sevilla', wolverhampton: 'wolves',
    wolves: 'wolverhampton', psg: 'germain', germain: 'psg' };
  function toks(s) {
    const t = norm(s).split(' ').filter(function (x) { return x.length > 1 && !STOP.has(x) && !/^\d+$/.test(x); });
    const out = t.slice();
    t.forEach(function (x) { if (ALIAS[x]) out.push(ALIAS[x]); });
    return out;
  }
  /** Lettre finale isolée (« Los Angeles L », « New York R ») : distingue deux clubs de la même ville. */
  function initialOf(s) { const p = norm(s).split(' '); const l = p[p.length - 1]; return l && l.length === 1 ? l : null; }
  function lastWord(s) { const p = norm(s).split(' '); return p[p.length - 1] || ''; }
  function sim(a, b) {
    const ia = initialOf(a), ib = initialOf(b);
    if (ia && lastWord(b)[0] !== ia) return 0;
    if (ib && lastWord(a)[0] !== ib) return 0;
    const A = toks(a), B = toks(b);
    let s = 0;
    A.forEach(function (x) {
      if (B.some(function (y) { return x === y || (x.length >= 4 && y.length >= 4 && (x.indexOf(y) >= 0 || y.indexOf(x) >= 0)); })) s++;
    });
    return s + (ia || ib ? 1 : 0);
  }
  function simAny(a, names) { return Math.max.apply(null, names.filter(Boolean).map(function (n) { return sim(a, n); }).concat([0])); }
  /** Oriente deux noms (g1, g2) par rapport à (home, away). Renvoie 'straight', 'crossed' ou null. */
  function orient(home, away, g1names, g2names) {
    const s1 = simAny(home, g1names), s2 = simAny(away, g2names);
    const c1 = simAny(home, g2names), c2 = simAny(away, g1names);
    if (Math.min(s1, s2) > 0 && s1 + s2 >= c1 + c2) return 'straight';
    if (Math.min(c1, c2) > 0) return 'crossed';
    return null;
  }
  function etDate(iso) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
  }

  /** Trouve le match Polymarket et le match Kalshi correspondant à un événement ESPN. */
  function matchExtras(e, markets) {
    const out = { pm: null, pmSwap: false, k: null, kMap: null };
    if (!markets) return out;
    const lg = e.league.key.split('/')[1];
    const t = Date.parse(e.date);
    const hn = e.home.raw || e.home.name, an = e.away.raw || e.away.name;
    (markets.polymarket || []).some(function (g) {
      if (g.league !== lg || Math.abs(Date.parse(g.start) - t) > 3 * 3600e3) return false;
      const o = orient(hn, an, [g.home, g.homeAlias], [g.away, g.awayAlias]);
      if (!o) return false;
      out.pm = g; out.pmSwap = o === 'crossed'; return true;
    });
    const day = Date.parse(etDate(e.date) + 'T00:00:00Z');
    (markets.kalshi || []).some(function (g) {
      if (g.league !== lg || Math.abs(Date.parse(g.date + 'T00:00:00Z') - day) > 86400e3) return false;
      let teams = g.teams && g.teams.length >= 2 ? g.teams : Array.from(new Set((g.spreads || []).map(function (s) { return s.team; })));
      if (teams.length !== 2) return false;
      const o = orient(hn, an, [teams[0]], [teams[1]]);
      if (!o) return false;
      out.k = g; out.kMap = {};
      out.kMap[teams[0]] = o === 'straight' ? 'home' : 'away';
      out.kMap[teams[1]] = o === 'straight' ? 'away' : 'home';
      return true;
    });
    return out;
  }

  /** Matchs sans couverture ESPN (tennis, rugby) créés à partir de Polymarket, enrichis par Kalshi. */
  function marketOnlyEvents(markets) {
    if (!markets) return [];
    const names = { atp: 'ATP', wta: 'WTA', top14: 'Top 14', premiership: 'Premiership', 'champions-cup': 'Champions Cup', 'six-nations': 'Six Nations' };
    const now = Date.now();
    return (markets.polymarket || []).filter(function (g) {
      // marchés trop peu fournis (petits tournois) écartés : prix peu fiables
      return (g.sport === 'tennis' || g.sport === 'rugby') && Date.parse(g.start) > now && (g.vol || 0) >= 2000;
    }).map(function (g) {
      const e = {
        id: 'pm:' + g.id, date: g.start, state: 'pre', completed: false, statusName: '', odds: null,
        league: { key: g.sport + '/' + g.league, sport: g.sport, kind: g.sport, name: names[g.league] || g.league, group: g.sport === 'tennis' ? 'Tennis' : 'Rugby' },
        home: { id: 'h', name: g.home, raw: g.home, score: null }, away: { id: 'a', name: g.away, raw: g.away, score: null }
      };
      e.extras = { pm: g, pmSwap: false, k: null, kMap: null };
      const k = matchExtras(Object.assign({}, e, { league: Object.assign({}, e.league, { key: g.sport + '/' + g.league }) }), { kalshi: markets.kalshi });
      e.extras.k = k.k; e.extras.kMap = k.kMap;
      return e;
    });
  }

  // ---------- Cotes de chaque source -> « citations » {market, side, line, p, src} ----------

  function q(market, side, line, p, src, open) {
    return { market: market, side: side, line: line === undefined ? null : line, p: p, src: src, open: open === undefined ? null : open };
  }
  function oneX2(out, src, pH, pD, pA, oH, oD, oA) {
    out.push(q('win', 'home', null, pH, src, oH), q('win', 'away', null, pA, src, oA));
    if (pD !== null && pD !== undefined) {
      const op = oH !== null && oH !== undefined;
      out.push(q('dc', 'home', null, pH + pD, src, op ? oH + oD : null), q('dc', 'away', null, pA + pD, src, op ? oA + oD : null),
        q('dc', 'nodraw', null, pH + pA, src, op ? oH + oA : null));
    }
  }

  function dkQuotes(e) {
    const out = [];
    if (!e.odds) return out;
    const isSoccer = e.league.kind === 'soccer', ml = e.odds.ml, D = 'DraftKings';
    const dec = function (x) { return americanToDecimal(x && x.odds); };
    if (ml) {
      if (isSoccer) {
        const now = devig([dec(ml.home.now), dec(ml.draw.now), dec(ml.away.now)]);
        const op = devig([dec(ml.home.open), dec(ml.draw.open), dec(ml.away.open)]);
        if (now) oneX2(out, D, now[0], now[1], now[2], op && op[0], op && op[1], op && op[2]);
      } else {
        const now = devig([dec(ml.home.now), dec(ml.away.now)]);
        const op = devig([dec(ml.home.open), dec(ml.away.open)]);
        if (now) out.push(q('win', 'home', null, now[0], D, op && op[0]), q('win', 'away', null, now[1], D, op && op[1]));
      }
    }
    const sp = e.odds.spread;
    if (sp && sp.home.now && sp.away.now) {
      const lh = parseLine(sp.home.now.line), la = parseLine(sp.away.now.line);
      const now = devig([dec(sp.home.now), dec(sp.away.now)]);
      const op = sp.home.open && sp.away.open && parseLine(sp.home.open.line) === lh ? devig([dec(sp.home.open), dec(sp.away.open)]) : null;
      if (now && lh !== null && la !== null && !(isSoccer && Math.abs(lh) === 0.5)) {
        out.push(q('spread', 'home', lh, now[0], D, op && op[0]), q('spread', 'away', la, now[1], D, op && op[1]));
      }
    }
    const t = e.odds.total;
    if (t && t.over.now && t.under.now) {
      const L = parseLine(t.over.now.line);
      const now = devig([dec(t.over.now), dec(t.under.now)]);
      const op = t.over.open && t.under.open && parseLine(t.over.open.line) === L ? devig([dec(t.over.open), dec(t.under.open)]) : null;
      if (now && L !== null) out.push(q('total', 'over', L, now[0], D, op && op[0]), q('total', 'under', L, now[1], D, op && op[1]));
    }
    return out;
  }

  function normalize(arr) {
    if (arr.some(function (x) { return !(x > 0); })) return null;
    const s = arr.reduce(function (a, b) { return a + b; }, 0);
    return arr.map(function (x) { return x / s; });
  }

  function pmQuotes(e, g, swap) {
    const out = [], P = 'Polymarket';
    const S = function (side) { return swap ? (side === 'home' ? 'away' : 'home') : side; };
    const ml = g.ml || {};
    const H = swap ? ml.away : ml.home, A = swap ? ml.home : ml.away;
    if (e.league.kind === 'soccer' || (ml.draw !== undefined && e.league.kind === 'rugby')) {
      const n = normalize([H, ml.draw, A]);
      if (n) oneX2(out, P, n[0], n[1], n[2]);
    } else {
      const n = normalize([H, A]);
      if (n) out.push(q('win', 'home', null, n[0], P), q('win', 'away', null, n[1], P));
    }
    (g.spreads || []).forEach(function (s) { out.push(q('spread', S(s.side), s.line, s.p, P)); });
    (g.totals || []).forEach(function (t) { out.push(q('total', 'over', t.line, t.over, P), q('total', 'under', t.line, 1 - t.over, P)); });
    if (g.btts !== null && g.btts !== undefined) out.push(q('btts', 'yes', null, g.btts, P), q('btts', 'no', null, 1 - g.btts, P));
    (g.sets || []).forEach(function (s) { out.push(q('sets', S(s.side), s.line, s.p, P)); });
    (g.setTotals || []).forEach(function (t) { out.push(q('total', 'over', t.line, t.over, P), q('total', 'under', t.line, 1 - t.over, P)); });
    return out;
  }

  function kQuotes(e, g, map) {
    const out = [], K = 'Kalshi';
    const side = function (team) { return map && map[team]; };
    let pH = null, pA = null;
    Object.keys(g.ml || {}).forEach(function (t) { const s = side(t); if (s === 'home') pH = g.ml[t]; if (s === 'away') pA = g.ml[t]; });
    if (e.league.kind === 'soccer' && g.ml && g.ml.Tie !== undefined) {
      const n = normalize([pH, g.ml.Tie, pA]);
      if (n) oneX2(out, K, n[0], n[1], n[2]);
    } else {
      const n = normalize([pH, pA]);
      if (n) out.push(q('win', 'home', null, n[0], K), q('win', 'away', null, n[1], K));
    }
    (g.spreads || []).forEach(function (s) {
      const sd = side(s.team); if (!sd) return;
      out.push(q('spread', sd, -s.over, s.p, K), q('spread', sd === 'home' ? 'away' : 'home', s.over, 1 - s.p, K));
    });
    (g.totals || []).forEach(function (t) { out.push(q('total', 'over', t.line, t.over, K), q('total', 'under', t.line, 1 - t.over, K)); });
    return out;
  }

  // ---------- Construction des sélections ----------

  function pct(p) { return Math.round(p * 1000) / 10; }
  function goalWord(k) { return k > 1 ? 'buts' : 'but'; }

  /** Libellé Betclic d'un handicap foot (« Écart de buts »). */
  function soccerSpreadLabel(team, line) {
    const k = Math.floor(Math.abs(line));
    if (line > 0) {
      if (k === 0) return team + ' ou Nul';
      if (k === 1) return team + ' ne perd pas ou perd de 1 but exactement';
      return team + ' ne perd pas ou perd de ' + k + ' buts ou -';
    }
    if (k === 0) return team + ' gagne';
    return team + ' gagne de ' + (k + 1) + ' ' + goalWord(k + 1) + ' ou +';
  }
  function fmtLine(l) { return (l > 0 ? '+' : '') + String(l).replace('.', ','); }
  function unitOf(e) {
    const s = e.league.sport;
    return s === 'tennis' ? 'sets' : (s === 'basketball' || s === 'football') ? 'points' : 'buts';
  }
  /**
   * Moteur Probalis : combinaison des sources en log-cotes.
   * Poids mesurés sur 818 matchs joués (17/10 au 21/11/2026, foot européen, NBA, NHL, NFL), en minimisant
   * l'erreur sur les résultats réels : Kalshi 2, Polymarket 1,5, DraftKings 0,5, multipliés par le poids de volume.
   * Calibration mesurée : annoncé 85 % -> passé 85,6 % ; annoncé 75 % -> 74,6 % (voir PERF dans l'appli).
   */
  const ENGINE = { version: '2026-11-21', w: { DraftKings: 0.5, Polymarket: 1.5, Kalshi: 2 }, a: 1 };
  function pool(o, W) {
    let z = 0, ws = 0;
    Object.keys(o).forEach(function (k) {
      const p = Math.min(1 - 1e-4, Math.max(1e-4, o[k]));
      const x = (ENGINE.w[k] !== undefined ? ENGINE.w[k] : 1) * (W && W[k] !== undefined ? W[k] : 1);
      z += x * Math.log(p / (1 - p)); ws += x;
    });
    return ws ? 1 / (1 + Math.exp(-ENGINE.a * z / ws)) : null;
  }
  /** Moyenne simple pondérée (ancienne méthode, gardée pour comparaison). */
  function wmean(o, W) {
    let s = 0, w = 0;
    Object.keys(o).forEach(function (k) { const x = W && W[k] !== undefined ? W[k] : 1; s += o[k] * x; w += x; });
    return s / w;
  }

  // ---------- Volume échangé ----------
  /** Un marché peu actif compte moins dans la moyenne : poids 1 dès 20 000 échangés, 0,2 au minimum. */
  function volWeight(vol) { return typeof vol === 'number' ? Math.min(1, Math.max(0.2, vol / 20000)) : 1; }
  /**
   * Collecte en retard : les cotes des marchés comptent moins à mesure qu'elles vieillissent.
   * Poids plein jusqu'à 1 h 30 (collecte horaire normale), puis baisse régulière jusqu'au quart à 6 h ;
   * au-delà de 6 h, l'appli ne les utilise plus du tout (www/digest.js, MARKETS_MAX_AGE_H).
   * Vérifié sur 813 matchs (tools/backtest-age.mjs) : jamais moins fiable que le poids plein.
   */
  function ageFactor(h) { return typeof h !== 'number' || !(h > 1.5) ? 1 : h >= 6 ? 0.25 : 1 - 0.75 * (h - 1.5) / 4.5; }
  function weightsOf(extra) {
    extra = extra || {};
    const f = ageFactor(extra.ageH);
    return { DraftKings: 1, Polymarket: (extra.pm ? volWeight(extra.pm.vol) : 1) * f, Kalshi: (extra.k ? volWeight(extra.k.vol) : 1) * f };
  }
  /** Volume échangé sur un match : Polymarket en dollars, Kalshi en contrats (1 $ au plus chacun). */
  function volumeOf(e) {
    const x = (e && e.extras) || {};
    const pm = x.pm ? Number(x.pm.vol) || 0 : null, k = x.k ? Number(x.k.vol) || 0 : null;
    if (pm === null && k === null) return null;
    const total = (pm || 0) + (k || 0);
    return { pm: pm, k: k, total: total, level: total >= 100000 ? 'solide' : total >= 20000 ? 'moyen' : 'mince' };
  }
  function groupQuotes(quotes) {
    const groups = {};
    quotes.forEach(function (x) {
      if (!(x.p > 0 && x.p < 1)) return;
      const key = x.market + ':' + x.side + (x.line !== null ? ':' + x.line : '');
      const g = groups[key] || (groups[key] = { market: x.market, side: x.side, line: x.line, src: {}, open: null });
      g.src[x.src] = x.p;
      if (x.src === 'DraftKings' && x.open !== null && !isNaN(x.open)) g.open = x.open;
    });
    return groups;
  }

  /** Libellés et catégorie d'une sélection. */
  function describe(e, m, side, line, favHome) {
    const kind = e.league.kind, unit = unitOf(e);
    const team = side === 'home' ? e.home.name : e.away.name;
    const isFav = side === 'home' ? favHome : !favHome;
    const cat = isFav ? 'favori' : 'outsider';
    const ls = line !== null ? String(line).replace('.', ',') : '';
    switch (m) {
      case 'win': {
        const mk = kind === 'soccer' ? 'Résultat du match (t. rég)' : e.league.sport === 'hockey' ? 'Vainqueur (prolongation incluse)' : 'Vainqueur du match';
        return { label: team + ' gagne', betclic: mk + ' : ' + team, category: cat };
      }
      case 'dc':
        if (side === 'nodraw') return { label: 'Pas de match nul', betclic: 'Double chance (t. rég) : ' + e.home.name + ' ou ' + e.away.name, category: 'autre' };
        return side === 'home'
          ? { label: e.home.name + ' ou nul', betclic: 'Double chance (t. rég) : ' + e.home.name + ' ou Nul', category: cat }
          : { label: 'Nul ou ' + e.away.name, betclic: 'Double chance (t. rég) : Nul ou ' + e.away.name, category: cat };
      case 'spread':
        if (kind === 'soccer') return { label: soccerSpreadLabel(team, line), betclic: 'Écart de buts (t. rég) : ' + soccerSpreadLabel(team, line), category: cat };
        return { label: team + ' (' + fmtLine(line) + ' ' + unit + ')', betclic: 'Handicap : ' + team + ' ' + fmtLine(line), category: cat };
      case 'sets':
        if (line === 1.5) return { label: team + ' gagne au moins un set', betclic: 'Handicap sets : ' + team + ' +1,5', category: cat };
        if (line === -1.5) return { label: team + ' gagne en 2 sets', betclic: 'Handicap sets : ' + team + ' -1,5', category: cat };
        return { label: team + ' (' + fmtLine(line) + ' sets)', betclic: 'Handicap sets : ' + team + ' ' + fmtLine(line), category: cat };
      case 'total':
        return side === 'over'
          ? { label: 'Plus de ' + ls + ' ' + unit, betclic: (unit === 'sets' ? 'Nombre de sets' : 'Nombre total de ' + unit) + ' : + de ' + ls, category: 'buts' }
          : { label: 'Moins de ' + ls + ' ' + unit, betclic: (unit === 'sets' ? 'Nombre de sets' : 'Nombre total de ' + unit) + ' : - de ' + ls, category: 'buts' };
      case 'btts':
        return side === 'yes'
          ? { label: 'Les 2 équipes marquent', betclic: 'Les 2 équipes marquent (t. rég) : Oui', category: 'buts' }
          : { label: 'Une équipe au moins ne marque pas', betclic: 'Les 2 équipes marquent (t. rég) : Non', category: 'buts' };
    }
    return { label: m, betclic: m, category: 'autre' };
  }

  /**
   * Toutes les sélections d'un événement, toutes sources confondues.
   * Probabilité = moyenne des sources disponibles (DraftKings, Polymarket, Kalshi).
   * @param extra {pm, pmSwap, k, kMap} (facultatif)
   */
  /** Toutes les cotes d'un match, regroupées par pari (toutes lignes, toutes sources) : entrée du moteur. */
  function rawGroups(e, extra) {
    if (!e) return {};
    extra = extra || e.extras || {};
    return groupQuotes(dkQuotes(e)
      .concat(extra.pm ? pmQuotes(e, extra.pm, extra.pmSwap) : [])
      .concat(extra.k ? kQuotes(e, extra.k, extra.kMap) : []));
  }

  function buildSelections(e, extra) {
    if (!e) return [];
    extra = extra || e.extras || {};
    const quotes = dkQuotes(e)
      .concat(extra.pm ? pmQuotes(e, extra.pm, extra.pmSwap) : [])
      .concat(extra.k ? kQuotes(e, extra.k, extra.kMap) : []);
    if (!quotes.length) return [];
    const groups = groupQuotes(quotes);
    const W = weightsOf(extra);
    const mean = function (o) { return pool(o, W); };
    const gp = function (k) { return groups[k] ? mean(groups[k].src) : null; };
    const pH = gp('win:home'), pA = gp('win:away');
    const favHome = pH !== null && pA !== null ? pH >= pA : true;
    const kind = e.league.kind;

    // Lignes retenues (évite d'afficher toute l'échelle des handicaps et totaux).
    const keep = {};
    Object.keys(groups).forEach(function (k) {
      const g = groups[k];
      if (g.market === 'win' || g.market === 'dc' || g.market === 'btts') keep[k] = true;
      else if (kind === 'soccer') {
        if (g.market === 'spread') {
          const fav = (g.side === 'home') === favHome;
          if (Math.abs(g.line) === 1.5 || (g.line === 2.5 && !fav) || (g.line === -2.5 && fav)) keep[k] = true;
        }
        if (g.market === 'total' && [1.5, 2.5, 3.5, 4.5].indexOf(g.line) >= 0) keep[k] = true;
      } else if (kind === 'tennis') {
        if (g.market === 'sets' && Math.abs(g.line) === 1.5) keep[k] = true;
        if (g.market === 'total' && g.line === 2.5) keep[k] = true;
      }
    });
    if (kind === 'us') {
      // Ligne principale : celle de DraftKings, sinon la plus proche de 50/50.
      const mainLine = function (market, side) {
        const dk = Object.keys(groups).find(function (k) { return groups[k].market === market && groups[k].side === side && groups[k].src.DraftKings !== undefined; });
        if (dk) return groups[dk].line;
        let best = null, bd = 9;
        Object.keys(groups).forEach(function (k) {
          const g = groups[k]; if (g.market !== market || g.side !== side) return;
          const d = Math.abs(mean(g.src) - 0.5); if (d < bd) { bd = d; best = g.line; }
        });
        return best;
      };
      const ms = mainLine('spread', 'home');
      if (ms !== null) { keep['spread:home:' + ms] = true; keep['spread:away:' + (-ms)] = true; }
      const mt = mainLine('total', 'over');
      if (mt !== null) { keep['total:over:' + mt] = true; keep['total:under:' + mt] = true; }
      // Une ligne « outsider renforcé » : l'outsider avec plus de points, autour de 78 %.
      const dog = favHome ? 'away' : 'home';
      let alt = null, ad = 9;
      Object.keys(groups).forEach(function (k) {
        const g = groups[k]; if (g.market !== 'spread' || g.side !== dog || !(g.line > 0)) return;
        const p = mean(g.src); if (p < 0.65 || p > 0.95) return;
        const d = Math.abs(p - 0.78); if (d < ad) { ad = d; alt = k; }
      });
      if (alt) keep[alt] = true;
    }

    return Object.keys(keep).filter(function (k) { return groups[k]; }).map(function (k) {
      const g = groups[k];
      const d = describe(e, g.market, g.side, g.line, favHome);
      const dkNow = g.src.DraftKings;
      return {
        key: e.id + ':' + k, eventId: e.id, market: g.market, side: g.side, line: g.line,
        label: d.label, betclic: d.betclic, category: d.category,
        prob: mean(g.src), sources: g.src,
        probOpen: g.open, move: dkNow !== undefined && g.open !== null ? dkNow - g.open : null
      };
    });
  }

  // ---------- Historique 48 h (publié par le collecteur) ----------
  const HALPH = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_';
  // Format 2 (depuis le 29/11/2026) : alphabet sans lettres, base 32 (la protection de GitHub prenait certaines séries
  // pour des clés secrètes). Converti au chargement dans le format 1, seul lu par la suite du moteur.
  const HALPH2 = '0123456789!#$%&()*+,-./:;<=>?@[]';
  function normalizeHistory(H) {
    if (!H || !Array.isArray(H.t)) return null;
    if (H.v === 1) return H;
    if (H.v !== 2) return null;
    const conv = function (str) {
      let o = '';
      for (let i = 0; i < str.length; i += 2) {
        const a = str.charAt(i);
        if (a === '~') { o += '~~'; continue; }
        const v = HALPH2.indexOf(a) * 32 + HALPH2.indexOf(str.charAt(i + 1));
        o += v >= 0 && v <= 1000 ? HALPH.charAt(v >> 6) + HALPH.charAt(v & 63) : '~~';
      }
      return o;
    };
    const out = { v: 1, generatedAt: H.generatedAt, t: H.t, polymarket: {}, kalshi: {} };
    ['polymarket', 'kalshi'].forEach(function (src) {
      Object.keys(H[src] || {}).forEach(function (id) {
        const g = H[src][id], k = {};
        Object.keys(g.k || {}).forEach(function (key) { k[key] = conv(String(g.k[key])); });
        out[src][id] = { s: g.s, st: g.st, k: k };
      });
    });
    return out;
  }
  function hval(str, i) {
    const a = str.charAt(2 * i);
    if (!a || a === '~') return null;
    return (HALPH.indexOf(a) * 64 + HALPH.indexOf(str.charAt(2 * i + 1))) / 1000;
  }
  /** Reconstitue un match Polymarket ('pm') ou Kalshi ('k') tel qu'il était au relevé i. */
  function histGame(src, h, i, teams) {
    const j = i - h.s;
    if (j < 0) return null;
    const g = src === 'pm' ? { ml: {}, spreads: [], totals: [], btts: null, sets: [], setTotals: [] } : { ml: {}, spreads: [], totals: [], teams: teams || [] };
    let any = false;
    if (!h._keys) Object.defineProperty(h, '_keys', { value: Object.keys(h.k).map(function (key) { const k = key.split('|'); k.str = h.k[key]; return k; }) });
    h._keys.forEach(function (k) {
      const p = hval(k.str, j);
      if (p === null) return;
      any = true;
      if (k[0] === 'ml') g.ml[k[1]] = p;
      else if (k[0] === 'to') g.totals.push({ line: +k[1], over: p });
      else if (src === 'pm') {
        if (k[0] === 'sp') g.spreads.push({ side: 'home', line: +k[1], p: p }, { side: 'away', line: -k[1], p: 1 - p });
        else if (k[0] === 'se') g.sets.push({ side: 'home', line: +k[1], p: p }, { side: 'away', line: -k[1], p: 1 - p });
        else if (k[0] === 'st') g.setTotals.push({ line: +k[1], over: p });
        else if (k[0] === 'bt') g.btts = p;
      } else if (k[0] === 'sp') g.spreads.push({ team: k[1], over: +k[2], p: p });
    });
    return any ? g : null;
  }
  /**
   * Évolution des probabilités d'un match (Polymarket + Kalshi, mêmes calculs que les sélections).
   * @param step un relevé sur « step » (en partant du plus récent) : 2 suffit pour les courbes
   * @returns { t: [minutes depuis 1970], s: { 'market:side[:line]': [p ou null, ...] } } ou null
   */
  function historyOf(e, H, step) {
    const x = e && e.extras;
    if (!H || !H.t || !x) return null;
    const hp = x.pm && H.polymarket && H.polymarket[x.pm.id];
    const hk = x.k && H.kalshi && H.kalshi[x.k.id];
    if (!hp && !hk) return null;
    const W = weightsOf(x), n = H.t.length, s = {};
    for (let i = n - 1; i >= 0; i -= step || 1) {
      const gp = hp ? histGame('pm', hp, i) : null;
      const gk = hk ? histGame('k', hk, i, x.k.teams) : null;
      if (!gp && !gk) continue;
      const groups = groupQuotes((gp ? pmQuotes(e, gp, x.pmSwap) : []).concat(gk ? kQuotes(e, gk, x.kMap) : []));
      Object.keys(groups).forEach(function (k) {
        const arr = s[k] || (s[k] = new Array(n).fill(null));
        arr[i] = pool(groups[k].src, W);
      });
    }
    return { t: H.t, s: s };
  }
  /** Variation d'une série : dernier relevé contre le plus ancien des dernières 24 h (au moins 6 h d'écart). */
  function trendOf(series, t) {
    if (!series || !t) return null;
    let j = series.length - 1;
    while (j >= 0 && series[j] === null) j--;
    if (j < 1) return null;
    for (let i = 0; i < j; i++) {
      if (series[i] === null || t[j] - t[i] > 24 * 60 + 20) continue;
      if (t[j] - t[i] < 6 * 60 - 20) return null;
      return { from: series[i], to: series[j], delta: series[j] - series[i], hours: Math.round((t[j] - t[i]) / 60) };
    }
    return null;
  }

  // ---------- Risques ----------

  // Noms affichés des sources : les deux marchés de prédiction ne sont pas nommés dans l'interface.
  const SRC_LABEL = { DraftKings: 'DraftKings', Polymarket: 'marché A', Kalshi: 'marché B' };
  const SRC_SHORT = { DraftKings: 'DK', Polymarket: 'marché A', Kalshi: 'marché B' };

  /** Risque principal (texte court) d'une sélection. */
  function mainRisk(s, e) {
    const isSoccer = e.league.kind === 'soccer';
    const team = s.side === 'home' ? e.home.name : e.away.name;
    const opp = s.side === 'home' ? e.away.name : e.home.name;
    const unit = unitOf(e);
    switch (s.market) {
      case 'win': return isSoccer ? 'Nul ou victoire de ' + opp : 'Victoire de ' + opp;
      case 'dc': return s.side === 'nodraw' ? 'Match nul' : 'Victoire de ' + opp;
      case 'spread': {
        const k = Math.abs(s.line);
        if (s.line > 0) {
          if (isSoccer) return opp + ' gagne de ' + (Math.floor(k) + 1) + ' buts ou +';
          return opp + ' gagne de plus de ' + String(k).replace('.', ',') + ' pts';
        }
        if (isSoccer) return team + ' gagne de ' + Math.floor(k) + ' ' + goalWord(Math.floor(k)) + ' ou moins, ou ne gagne pas';
        return team + ' gagne de moins de ' + String(k).replace('.', ',') + ' pts ou perd';
      }
      case 'sets': return s.line > 0 ? team + ' perd 2 sets à 0' : team + ' perd au moins un set';
      case 'total':
        if (unit === 'sets') return s.side === 'over' ? 'Match plié en 2 sets' : 'Match en 3 sets';
        return s.side === 'over' ? 'Match fermé, peu de ' + unit : 'Match ouvert, beaucoup de ' + unit;
      case 'btts': return s.side === 'yes' ? 'Une des deux équipes ne marque pas' : 'Les deux équipes marquent';
    }
    return '';
  }

  /**
   * Signaux de risque factuels (règles fixes, aucune interprétation).
   * @param injuries  map teamId -> [{name, status, pos}]
   */
  function riskFlags(s, e, threshold, injuries, trend) {
    const flags = [];
    if (trend && Math.abs(trend.delta) >= 0.04) {
      const txt = Math.round(trend.from * 100) + ' % → ' + Math.round(trend.to * 100) + ' % en ' + trend.hours + ' h';
      flags.push(trend.delta < 0 ? { level: 'warn', text: 'Le marché baisse : ' + txt } : { level: 'info', text: 'Le marché monte : ' + txt });
    }
    const vol = volumeOf(e);
    if (vol && vol.total < 10000 && s.sources && s.sources.DraftKings === undefined) {
      flags.push({ level: 'warn', text: 'Peu de volume échangé (' + fmtVol(vol.total) + ') : prix moins fiables' });
    }
    const move = s.move !== undefined && s.move !== null ? s.move : (s.probOpen !== null && s.probOpen !== undefined && !s.sources ? s.prob - s.probOpen : null);
    if (move !== null) {
      const d = move * 100;
      if (d <= -3) flags.push({ level: 'warn', text: 'Le marché a bougé contre (' + d.toFixed(1).replace('.', ',') + ' pts depuis l\'ouverture)' });
      else if (d >= 3) flags.push({ level: 'info', text: 'Le marché pousse dans ce sens (+' + d.toFixed(1).replace('.', ',') + ' pts)' });
    }
    if (s.sources) {
      const v = Object.keys(s.sources).map(function (k) { return s.sources[k]; });
      if (v.length >= 2) {
        const gap = (Math.max.apply(null, v) - Math.min.apply(null, v)) * 100;
        if (gap >= 6) flags.push({ level: 'warn', text: 'Sources en désaccord (écart ' + gap.toFixed(0) + ' pts)' });
      } else {
        const k0 = Object.keys(s.sources)[0], lb = k0 in SRC_LABEL ? SRC_LABEL[k0] : k0; // libellé vide (édition Play Store) : sources non nommées
        flags.push({ level: 'info', text: lb ? 'Une seule source : ' + lb : 'Une seule source de données' });
      }
    }
    if ((s.market === 'win' || s.market === 'dc' || ((s.market === 'spread' || s.market === 'sets') && s.line < 0)) && s.side === 'away' && s.category === 'favori' && e.league.kind !== 'tennis') {
      flags.push({ level: 'warn', text: 'Favori à l\'extérieur' });
    }
    if (s.prob - threshold < 0.03 && s.prob >= threshold) flags.push({ level: 'warn', text: 'Juste au-dessus de ton seuil' });
    if (injuries && (s.side === 'home' || s.side === 'away')) {
      const tid = s.side === 'home' ? e.home.id : e.away.id;
      const oid = s.side === 'home' ? e.away.id : e.home.id;
      const mine = (injuries[tid] || []).filter(function (p) { return /out|doubt/i.test(p.status); });
      const theirs = (injuries[oid] || []).filter(function (p) { return /out|doubt/i.test(p.status); });
      const favoursTeam = s.market === 'win' || s.market === 'dc' || s.market === 'spread';
      if (favoursTeam && mine.length) flags.push({ level: 'warn', text: 'Absents ' + (s.side === 'home' ? e.home.name : e.away.name) + ' : ' + mine.slice(0, 4).map(function (p) { return p.name + ' (' + p.status + ')'; }).join(', ') });
      if (favoursTeam && theirs.length) flags.push({ level: 'info', text: 'Absents adverses : ' + theirs.slice(0, 3).map(function (p) { return p.name; }).join(', ') });
    }
    return flags;
  }

  /** 850 $, 45 k$, 1,2 M$ */
  function fmtVol(v) {
    if (v >= 1e6) return (Math.round(v / 1e5) / 10).toString().replace('.', ',') + ' M$';
    if (v >= 1000) return Math.round(v / 1000) + ' k$';
    return Math.round(v) + ' $';
  }

  function sourcesText(s) {
    if (!s.sources) return '';
    return Object.keys(s.sources).map(function (k) { return (SRC_SHORT[k] || k) + ' ' + (Math.round(s.sources[k] * 1000) / 10).toString().replace('.', ',') + ' %'; }).join(' · ');
  }

  // ---------- Combiné ----------

  function combo(legs) {
    const p = legs.reduce(function (acc, l) { return acc * l.prob; }, 1);
    return {
      prob: legs.length ? p : 0,
      fairOdds: legs.length && p > 0 ? 1 / p : null,
      oneIn: legs.length && p > 0 ? Math.round(1 / p) : null,
      sameEvent: legs.length !== new Set(legs.map(function (l) { return l.eventId; })).size
    };
  }

  // ---------- Règlement (score final) ----------

  /**
   * @returns 'won' | 'lost' | 'void' | null (impossible à régler automatiquement)
   * Foot : score du temps réglementaire. Sports US : score final (prolongation incluse).
   */
  function settle(leg, hs, as) {
    if (hs === null || as === null || hs === undefined || as === undefined || isNaN(hs) || isNaN(as)) return null;
    const mine = leg.side === 'home' ? hs : as;
    const theirs = leg.side === 'home' ? as : hs;
    switch (leg.market) {
      case 'win': return mine > theirs ? 'won' : 'lost';
      case 'dc':
        if (leg.side === 'nodraw') return hs !== as ? 'won' : 'lost';
        return mine >= theirs ? 'won' : 'lost';
      case 'spread': {
        const v = mine + leg.line - theirs;
        if (v === 0) return 'void';
        return v > 0 ? 'won' : 'lost';
      }
      case 'total': {
        const tot = hs + as;
        if (tot === leg.line) return 'void';
        return (leg.side === 'over' ? tot > leg.line : tot < leg.line) ? 'won' : 'lost';
      }
      case 'btts': {
        const both = hs > 0 && as > 0;
        return (leg.side === 'yes' ? both : !both) ? 'won' : 'lost';
      }
    }
    return null;
  }

  // ---------- Statistiques de calibration ----------

  const BANDS = [[0.5, 0.6], [0.6, 0.7], [0.7, 0.8], [0.8, 0.9], [0.9, 1.01]];
  function calibration(legs) {
    return BANDS.map(function (b) {
      const inBand = legs.filter(function (l) { return (l.result === 'won' || l.result === 'lost') && l.prob >= b[0] && l.prob < b[1]; });
      const won = inBand.filter(function (l) { return l.result === 'won'; }).length;
      const expected = inBand.length ? inBand.reduce(function (s, l) { return s + l.prob; }, 0) / inBand.length : null;
      return { from: b[0], to: Math.min(b[1], 1), n: inBand.length, won: won, rate: inBand.length ? won / inBand.length : null, expected: expected };
    });
  }

  const api = {
    americanToDecimal: americanToDecimal, devig: devig, parseLine: parseLine, parseEvent: parseEvent,
    buildSelections: buildSelections, mainRisk: mainRisk, riskFlags: riskFlags, combo: combo, settle: settle,
    calibration: calibration, soccerSpreadLabel: soccerSpreadLabel, frName: frName, pct: pct,
    matchExtras: matchExtras, marketOnlyEvents: marketOnlyEvents, sim: sim, orient: orient, sourcesText: sourcesText,
    historyOf: historyOf, normalizeHistory: normalizeHistory, trendOf: trendOf, volumeOf: volumeOf, volWeight: volWeight, fmtVol: fmtVol,
    rawGroups: rawGroups, weightsOf: weightsOf, ageFactor: ageFactor, wmean: wmean, pool: pool, ENGINE: ENGINE, SRC_LABEL: SRC_LABEL
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Engine = api;
})(typeof window !== 'undefined' ? window : this);
