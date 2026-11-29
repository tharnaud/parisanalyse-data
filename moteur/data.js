/*
 * ParisAnalyse — récupération des données (ESPN, accessible depuis la France).
 * Cotes : DraftKings, publiées par ESPN. Blessures : listes officielles ESPN (NBA, NFL, NHL).
 */
(function (root) {
  'use strict';
  const BASE = 'https://site.api.espn.com/apis/site/v2/sports/';

  const LEAGUES = [
    { key: 'soccer/fra.1', sport: 'soccer', kind: 'soccer', name: 'Ligue 1', group: 'Foot', on: true },
    { key: 'soccer/eng.1', sport: 'soccer', kind: 'soccer', name: 'Premier League', group: 'Foot', on: true },
    { key: 'soccer/esp.1', sport: 'soccer', kind: 'soccer', name: 'LaLiga', group: 'Foot', on: true },
    { key: 'soccer/ita.1', sport: 'soccer', kind: 'soccer', name: 'Serie A', group: 'Foot', on: true },
    { key: 'soccer/ger.1', sport: 'soccer', kind: 'soccer', name: 'Bundesliga', group: 'Foot', on: true },
    { key: 'soccer/uefa.champions', sport: 'soccer', kind: 'soccer', name: 'Ligue des champions', group: 'Foot', on: true },
    { key: 'soccer/uefa.europa', sport: 'soccer', kind: 'soccer', name: 'Ligue Europa', group: 'Foot', on: true },
    { key: 'soccer/uefa.europa.conf', sport: 'soccer', kind: 'soccer', name: 'Conference League', group: 'Foot', on: false },
    { key: 'soccer/fra.2', sport: 'soccer', kind: 'soccer', name: 'Ligue 2', group: 'Foot', on: false },
    { key: 'soccer/eng.2', sport: 'soccer', kind: 'soccer', name: 'Championship', group: 'Foot', on: false },
    { key: 'soccer/por.1', sport: 'soccer', kind: 'soccer', name: 'Liga Portugal', group: 'Foot', on: false },
    { key: 'soccer/ned.1', sport: 'soccer', kind: 'soccer', name: 'Eredivisie', group: 'Foot', on: false },
    { key: 'basketball/nba', sport: 'basketball', kind: 'us', name: 'NBA', group: 'NBA', on: true },
    { key: 'football/nfl', sport: 'football', kind: 'us', name: 'NFL', group: 'NFL', on: true },
    { key: 'hockey/nhl', sport: 'hockey', kind: 'us', name: 'NHL', group: 'NHL', on: true },
    // Suivis uniquement via Polymarket/Kalshi (pas de cotes chez ESPN)
    { key: 'tennis/atp', sport: 'tennis', kind: 'tennis', name: 'Tennis ATP', group: 'Tennis', on: true, espn: false },
    { key: 'tennis/wta', sport: 'tennis', kind: 'tennis', name: 'Tennis WTA', group: 'Tennis', on: true, espn: false },
    { key: 'rugby/top14', sport: 'rugby', kind: 'rugby', name: 'Rugby Top 14', group: 'Rugby', on: true, espn: false },
    { key: 'rugby/premiership', sport: 'rugby', kind: 'rugby', name: 'Rugby Premiership', group: 'Rugby', on: true, espn: false },
    { key: 'rugby/champions-cup', sport: 'rugby', kind: 'rugby', name: 'Rugby Champions Cup', group: 'Rugby', on: true, espn: false },
    { key: 'rugby/six-nations', sport: 'rugby', kind: 'rugby', name: 'Rugby Six Nations', group: 'Rugby', on: true, espn: false }
  ];

  function fetchJSON(url, ms, headers) {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, ms || 15000);
    const opt = {}; if (ctrl) opt.signal = ctrl.signal; if (headers) opt.headers = headers;
    return fetch(url, opt).then(function (r) {
      clearTimeout(timer);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }, function (e) { clearTimeout(timer); throw e; });
  }

  /** Dates ESPN (calendrier américain, heure de New York) de aujourd'hui à +days. */
  function espnDates(days) {
    const out = [];
    for (let i = 0; i <= days; i++) {
      const d = new Date(Date.now() + i * 86400e3);
      const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
      out.push(parts.replace(/-/g, ''));
    }
    return Array.from(new Set(out));
  }

  /** Exécute des tâches asynchrones avec une limite de parallélisme. */
  function pool(tasks, limit) {
    let i = 0; const results = new Array(tasks.length);
    function next() {
      if (i >= tasks.length) return Promise.resolve();
      const k = i++;
      return tasks[k]().then(function (v) { results[k] = { ok: true, v: v }; }, function (e) { results[k] = { ok: false, e: e }; }).then(next);
    }
    const starters = [];
    for (let j = 0; j < Math.min(limit, tasks.length); j++) starters.push(next());
    return Promise.all(starters).then(function () { return results; });
  }

  /**
   * Charge les matchs à venir (jamais de live : uniquement les matchs non commencés).
   * @returns {Promise<{events, errors, fetchedAt}>}
   */
  function loadEvents(settings, onProgress) {
    const leagues = LEAGUES.filter(function (l) { return settings.leagues[l.key] && l.espn !== false; });
    const dates = espnDates(settings.days);
    const jobs = [];
    leagues.forEach(function (lg) {
      dates.forEach(function (dt) {
        jobs.push({ lg: lg, dt: dt });
      });
    });
    let done = 0;
    const tasks = jobs.map(function (j) {
      return function () {
        return fetchJSON(BASE + j.lg.key + '/scoreboard?dates=' + j.dt).then(function (d) {
          done++; if (onProgress) onProgress(done, jobs.length);
          return d;
        }, function (e) { done++; if (onProgress) onProgress(done, jobs.length); throw e; });
      };
    });
    return pool(tasks, 6).then(function (res) {
      const now = Date.now();
      const horizon = now + (settings.days + 1) * 86400e3;
      const seen = {}; const events = []; const errors = [];
      res.forEach(function (r, k) {
        const lg = jobs[k].lg;
        if (!r.ok) { errors.push(lg.name + ' : ' + (r.e && r.e.message || 'erreur')); return; }
        (r.v.events || []).forEach(function (raw) {
          const e = root.Engine.parseEvent(raw, { key: lg.key, sport: lg.sport, kind: lg.kind, name: lg.name, group: lg.group });
          if (!e || seen[e.id]) return;
          const t = Date.parse(e.date);
          // Pas de live : on écarte tout match commencé ou terminé.
          if (e.state !== 'pre' || !(t > now) || t > horizon) return;
          seen[e.id] = true; events.push(e);
        });
      });
      events.sort(function (a, b) { return Date.parse(a.date) - Date.parse(b.date); });
      return { events: events, errors: Array.from(new Set(errors)), fetchedAt: now };
    });
  }

  /**
   * Blessures NBA / NFL / NHL -> {leagueKey: {teamId: [{name, status, pos}]}}
   * (les numéros d'équipe ESPN se répètent d'un sport à l'autre : on sépare par ligue)
   */
  function loadInjuries(sportKeys) {
    const keys = sportKeys.filter(function (k) { return /nba|nfl|nhl/.test(k); });
    return Promise.all(keys.map(function (k) {
      return fetchJSON(BASE + k + '/injuries', 20000).then(function (d) { return d; }, function () { return null; });
    })).then(function (all) {
      const out = {};
      all.forEach(function (d, idx) {
        if (!d || !d.injuries) return;
        const map = out[keys[idx]] = {};
        d.injuries.forEach(function (team) {
          map[String(team.id)] = (team.injuries || []).map(function (i) {
            return { name: (i.athlete && i.athlete.displayName) || '?', status: i.status || '', pos: (i.athlete && i.athlete.position && i.athlete.position.abbreviation) || '' };
          });
        });
      });
      return out;
    });
  }

  /** Score final d'un match (pour régler l'historique). */
  function loadResult(leagueKey, eventId) {
    return fetchJSON(BASE + leagueKey + '/summary?event=' + encodeURIComponent(eventId)).then(function (d) {
      const comp = d && d.header && d.header.competitions && d.header.competitions[0];
      if (!comp) return null;
      const st = (comp.status && comp.status.type) || {};
      const h = (comp.competitors || []).find(function (x) { return x.homeAway === 'home'; });
      const a = (comp.competitors || []).find(function (x) { return x.homeAway === 'away'; });
      if (!h || !a) return null;
      return {
        completed: !!st.completed, state: st.state, statusName: st.name || '',
        hs: parseFloat(h.score), as: parseFloat(a.score)
      };
    });
  }

  /**
   * Cotes Polymarket + Kalshi collectées chaque heure par GitHub Actions (serveurs hors de France)
   * et publiées dans le dépôt public parisanalyse-data.
   */
  // Édition Play Store : mêmes fichiers, servis par le serveur de données à qui présente un jeton de session (abonnés).
  const ST = root.Store && root.Store.api ? root.Store : null; // édition Play Store, ou version perso avec clé propriétaire
  const MARKETS_URL = ST ? ST.api + '/data/odds.json' : 'https://raw.githubusercontent.com/tharnaud/parisanalyse-data/main/data/odds.json';
  function fetchData(url, ms) {
    if (!ST || url.indexOf(ST.api + '/') !== 0) return fetchJSON(url, ms);
    return ST.session().then(function (tok) {
      if (!tok) throw new Error('abonnement requis');
      return fetchJSON(url, ms, { Authorization: 'Bearer ' + tok }).catch(function (e) {
        if (/HTTP 401/.test(e.message)) ST.forget(); // jeton refusé : un nouveau sera demandé
        throw e;
      });
    });
  }
  function loadMarkets(url) {
    if (ST) url = MARKETS_URL; // l'adresse des données ne se règle pas dans l'édition Play Store
    const bust = Math.floor(Date.now() / (10 * 60e3)); // nouvelle version toutes les 10 min au plus
    return fetchData((url || MARKETS_URL) + '?v=' + bust, 20000).then(function (d) {
      if (!d || !d.generatedAt) throw new Error('format inattendu');
      return d;
    });
  }

  /** Historique 48 h des prix Polymarket + Kalshi, publié à côté de odds.json. */
  function loadHistory(url) {
    if (ST) url = MARKETS_URL;
    const h = (url || MARKETS_URL).replace(/odds\.json$/, 'history.json');
    if (h === (url || MARKETS_URL)) return Promise.reject(new Error('adresse sans odds.json'));
    const bust = Math.floor(Date.now() / (10 * 60e3));
    return fetchData(h + '?v=' + bust, 30000).then(function (d) {
      const n = d && root.Engine && root.Engine.normalizeHistory ? root.Engine.normalizeHistory(d) : (d && d.v === 1 && Array.isArray(d.t) ? d : null);
      if (!n) throw new Error('format inattendu');
      return n;
    });
  }

  /**
   * Contrôle Pinnacle (2 passages par jour, publié à côté de odds.json) : pour chaque sélection contrôlée,
   * 0 = Pinnacle d'accord, -N = Pinnacle plus prudent de N points. Jamais les cotes Pinnacle elles-mêmes.
   */
  function loadPinnacle(url) {
    if (ST) url = MARKETS_URL;
    const f = (url || MARKETS_URL).replace(/odds\.json$/, 'pinnacle.json');
    if (f === (url || MARKETS_URL)) return Promise.reject(new Error('adresse sans odds.json'));
    const bust = Math.floor(Date.now() / (10 * 60e3));
    return fetchData(f + '?v=' + bust, 20000).then(function (d) {
      if (!d || d.v !== 1 || !d.generatedAt || !d.sel || typeof d.sel !== 'object') throw new Error('format inattendu');
      const sel = {};
      Object.keys(d.sel).forEach(function (k) { const v = d.sel[k]; if (typeof v === 'number' && isFinite(v) && v <= 0 && v >= -100) sel[k] = Math.round(v); });
      return { generatedAt: d.generatedAt, sel: sel };
    });
  }

  root.Data = { LEAGUES: LEAGUES, MARKETS_URL: MARKETS_URL, loadEvents: loadEvents, loadInjuries: loadInjuries, loadResult: loadResult, loadMarkets: loadMarkets, loadHistory: loadHistory, loadPinnacle: loadPinnacle, espnDates: espnDates };
})(typeof window !== 'undefined' ? window : this);
