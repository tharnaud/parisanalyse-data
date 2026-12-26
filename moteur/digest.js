/*
 * Probalis — équipes suivies, recherche, et résumé pour le widget, les rappels et les notifications.
 * Partagé par l'interface (app.js) et la tâche de fond Android (bg.js) : mêmes calculs que l'écran Matchs.
 */
(function (root) {
  'use strict';
  const E = root.Engine || (typeof require !== 'undefined' ? require('./engine.js') : null);
  const NAME = (root.PROBALIS_EDITION && root.PROBALIS_EDITION.name) || 'Probalis'; // « Statalis » dans l'édition Play Store
  const TZ = 'Europe/Paris';
  const fmtTime = new Intl.DateTimeFormat('fr-FR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
  const fmtDay = new Intl.DateTimeFormat('fr-FR', { timeZone: TZ, weekday: 'short' });
  const fmtKey = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

  const NOTIF_DEFAULTS = { moves: false, scope: 'follow', moveTh: 6, remind: false, remindMin: 60 };
  const MAX_P = 0.97; // au-delà : cote quasi nulle, jamais listé (comme l'écran Matchs)

  function norm(s) {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function pct(p) { return Math.round(p * 100) + ' %'; }
  /** « 96,6 % » : même précision que l'écran Matchs (widget). */
  function pct1(p) { const v = Math.round(p * 1000) / 10; return (v % 1 === 0 ? String(v) : v.toFixed(1)).replace('.', ',') + ' %'; }

  // ---------- Équipes et ligues suivies ----------

  /** Clé d'une équipe : compétition + nom simplifié (les joueurs de tennis se suivent de la même façon). */
  function teamKey(leagueKey, name) { return leagueKey + '|' + norm(name); }
  function cleanFollow(f) {
    const out = { teams: {}, leagues: {} };
    if (!f || typeof f !== 'object') return out;
    const teams = f.teams && typeof f.teams === 'object' ? f.teams : {};
    Object.keys(teams).slice(0, 200).forEach(function (k) {
      const t = teams[k];
      if (!t || typeof t.n !== 'string' || typeof t.l !== 'string' || !t.n.trim()) return;
      const key = teamKey(t.l, t.n);
      out.teams[key] = { n: t.n.slice(0, 60), l: t.l.slice(0, 40), ln: typeof t.ln === 'string' ? t.ln.slice(0, 40) : '' };
    });
    const lg = f.leagues && typeof f.leagues === 'object' ? f.leagues : {};
    Object.keys(lg).slice(0, 60).forEach(function (k) { if (lg[k] === true && /^[a-z0-9./-]{3,40}$/.test(k)) out.leagues[k] = true; });
    return out;
  }
  function cleanNotif(n) {
    const o = Object.assign({}, NOTIF_DEFAULTS);
    if (!n || typeof n !== 'object') return o;
    if (typeof n.moves === 'boolean') o.moves = n.moves;
    if (n.scope === 'follow' || n.scope === 'all') o.scope = n.scope;
    if (typeof n.moveTh === 'number' && n.moveTh >= 3 && n.moveTh <= 15) o.moveTh = Math.round(n.moveTh);
    if (typeof n.remind === 'boolean') o.remind = n.remind;
    if ([30, 60, 120].indexOf(n.remindMin) >= 0) o.remindMin = n.remindMin;
    return o;
  }
  /** Équipes suivies présentes dans le match (noms affichés). */
  function followedTeams(e, f) {
    if (!f || !e) return [];
    return [e.home, e.away].filter(function (t) { return t && t.name && f.teams[teamKey(e.league.key, t.name)]; }).map(function (t) { return t.name; });
  }
  /** 'team' (une équipe suivie joue), 'league' (compétition suivie) ou null. */
  function followKind(e, f) {
    if (!f || !e) return null;
    if (followedTeams(e, f).length) return 'team';
    return f.leagues[e.league.key] ? 'league' : null;
  }

  // ---------- Recherche ----------

  /** Surnoms courants tapés dans la recherche. */
  const SEARCH_ALIAS = { psg: 'paris s', om: 'marseille', ol: 'lyon', losc: 'lille', asse: 'saint etienne', barca: 'barcelon',
    juve: 'juventus', spurs: 'tottenham', bvb: 'dortmund', mu: 'manchester united', atleti: 'atletico', ldc: 'champions', c1: 'champions' };
  /**
   * Chaque mot tapé doit commencer un mot des équipes ou de la compétition (accents et casse ignorés),
   * ou être un surnom connu : « psg », « lak » (Lakers), « ligue 1 ».
   */
  function matchesQuery(e, q) {
    const words = norm(q).split(' ').filter(Boolean);
    if (!words.length) return true;
    const hay = norm([e.home.name, e.home.raw, e.away.name, e.away.raw, e.league.name, e.league.group].join(' '));
    const hayWords = hay.split(' ');
    return words.every(function (w) {
      return hayWords.some(function (h) { return h.indexOf(w) === 0; }) || (SEARCH_ALIAS[w] !== undefined && hay.indexOf(SEARCH_ALIAS[w]) >= 0);
    });
  }

  // ---------- Préparation (mêmes règles que l'écran Matchs) ----------

  /** Au-delà de 6 h, les cotes des marchés de prédiction ne sont plus utilisées (collecte arrêtée) : DraftKings seul. */
  const MARKETS_MAX_AGE_H = 6;
  function marketsAge(m, now) { return m && !m.error && m.generatedAt ? ((now || Date.now()) - Date.parse(m.generatedAt)) / 3600e3 : null; }
  function freshMarkets(m, now) { const a = marketsAge(m, now); return a !== null && a <= MARKETS_MAX_AGE_H ? m : null; }
  function prepare(data, settings, now) {
    if (!data || !data.events) return [];
    const m = freshMarkets(data.markets, now);
    return withExtras(data.events, m, marketsAge(data.markets, now), function (e) { return settings.leagues[e.league.key] !== false; });
  }
  /** Rattache à chaque match ses cotes de marchés (avec leur âge, qui règle leur poids) et ajoute les matchs vus seulement sur les marchés. */
  function withExtras(events, m, ageH, keepLeague) {
    const evs = events.map(function (e) { e.extras = m ? Object.assign(E.matchExtras(e, m) || {}, { ageH: ageH }) : null; return e; });
    const extra = m ? E.marketOnlyEvents(m).filter(keepLeague) : [];
    extra.forEach(function (e) { if (e.extras) e.extras.ageH = ageH; });
    return evs.concat(extra);
  }
  /** Sélections listées : à venir, probabilité entre le seuil et 97 %. */
  function listed(events, threshold, now) {
    const out = [];
    events.forEach(function (e) {
      if (!(Date.parse(e.date) > now)) return; // jamais de live
      E.buildSelections(e, e.extras).forEach(function (s) {
        if (s.prob < threshold || s.prob > MAX_P) return;
        s.event = e; out.push(s);
      });
    });
    return out;
  }

  /**
   * Variation récente d'une série horaire : dernier relevé contre le plus ancien des « maxH » dernières heures
   * (au moins 1 h d'écart). Sert aux notifications ; la courbe de l'écran Matchs garde sa fenêtre de 24 h.
   */
  function recentMove(series, t, maxH) {
    if (!series || !t) return null;
    let j = series.length - 1;
    while (j >= 0 && series[j] === null) j--;
    if (j < 1) return null;
    for (let i = 0; i < j; i++) {
      if (series[i] === null) continue;
      const dt = t[j] - t[i];
      if (dt > maxH * 60 + 20) continue;
      if (dt < 50) return null;
      return { from: series[i], to: series[j], delta: series[j] - series[i], hours: Math.max(1, Math.round(dt / 60)) };
    }
    return null;
  }

  // ---------- Résumé ----------

  function winOf(sels, e, teamName) {
    const side = e.home.name === teamName ? 'home' : 'away';
    return sels.find(function (s) { return s.market === 'win' && s.side === side; }) || null;
  }
  function hashStr(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h; }

  /**
   * @param o { events, settings, hist (historique 48 h ou null), now, mode: 'app' | 'bg', notified: {} }
   *   mode 'app' : widget et rappels seulement ; mode 'bg' (tâche de fond) : en plus, les mouvements de cote à notifier.
   * @returns { v, at, widget, reminders, notify, notified }
   */
  function build(o) {
    const now = o.now || Date.now();
    const st = o.settings, th = st.threshold;
    const f = cleanFollow(st.follow), notif = cleanNotif(st.notif);
    const events = (o.events || []).filter(function (e) { return Date.parse(e.date) > now; });
    const sels = listed(events, th, now);

    // Widget : les paris les plus probables des 24 prochaines heures, un par match.
    const soon = sels.filter(function (s) { return Date.parse(s.event.date) <= now + 24 * 3600e3; }).sort(function (a, b) { return b.prob - a.prob; });
    const seen = {}, rows = [];
    soon.forEach(function (s) {
      if (rows.length >= 5 || seen[s.eventId]) return;
      seen[s.eventId] = true;
      const e = s.event, x = new Date(e.date);
      rows.push({ t: fmtTime.format(x), d: fmtKey.format(x) === fmtKey.format(new Date(now)) ? '' : fmtDay.format(x), m: e.home.name + ' – ' + e.away.name, l: s.label, p: pct1(s.prob), f: !!followKind(e, f) });
    });
    const widget = { upd: fmtTime.format(new Date(now)), th: Math.round(th * 100), rows: rows };

    // Rappels : matchs des équipes suivies (pas des ligues entières : trop de rappels).
    const reminders = [];
    if (notif.remind) {
      events.forEach(function (e) {
        const teams = followedTeams(e, f);
        if (!teams.length) return;
        const start = Date.parse(e.date);
        const all = E.buildSelections(e, e.extras);
        const w = winOf(all, e, teams[0]);
        // Titre avec l'heure (pas « dans 1 h ») : reste juste même si Android déclenche le rappel en retard.
        reminders.push({
          id: 'r:' + e.id, code: hashStr('r:' + e.id), at: start - notif.remindMin * 60e3, start: start,
          title: e.home.name + ' – ' + e.away.name + ' à ' + fmtTime.format(new Date(start)),
          text: e.league.name + '. ' + (w ? NAME + ' : ' + w.label + ' ' + pct(w.prob) + '.' : 'Pas encore de cotes.')
        });
      });
    }

    // Mouvements de cote (tâche de fond seulement).
    const notified = {};
    Object.keys(o.notified || {}).forEach(function (k) { const v = o.notified[k]; if (v && v.until > now) notified[k] = v; });
    const notify = [];
    if (o.mode === 'bg' && notif.moves && o.hist) {
      const lim = notif.moveTh / 100, lines = [];
      let cands = [];
      events.forEach(function (e) {
        if (!e.extras || (!e.extras.pm && !e.extras.k)) return;
        const fk = followKind(e, f);
        if (notif.scope === 'follow' && !fk) return;
        let h = null;
        E.buildSelections(e, e.extras).forEach(function (s) {
          const main = s.market === 'win' || s.market === 'dc';
          const isListed = s.prob >= th && s.prob <= MAX_P;
          if (!(fk ? main || isListed : isListed)) return;
          if (h === null) { try { h = E.historyOf(e, o.hist, 1) || false; } catch (err) { h = false; } }
          if (!h) return;
          const mv = recentMove(h.s[s.key.slice(e.id.length + 1)], h.t, 6);
          if (!mv || Math.abs(mv.delta) < lim) return;
          const prev = notified[s.key];
          if (prev && Math.abs(mv.to - prev.p) < lim) return; // déjà signalé à ce niveau
          cands.push({ s: s, e: e, mv: mv });
        });
      });
      // Un seul message par match : une hausse de A est aussi une baisse de B et du nul. On garde le pari
      // gagnant qui monte (sinon la plus forte variation) ; toutes les lignes du match sont marquées signalées.
      const byEvent = {};
      cands.forEach(function (c) { (byEvent[c.e.id] = byEvent[c.e.id] || []).push(c); });
      const best = Object.keys(byEvent).map(function (id) {
        const l = byEvent[id];
        l.forEach(function (c) { notified[c.s.key] = { p: c.mv.to, until: Date.parse(c.e.date) }; });
        const up = l.filter(function (c) { return c.s.market === 'win' && c.mv.delta > 0; });
        return (up.length ? up : l).sort(function (a, b) { return Math.abs(b.mv.delta) - Math.abs(a.mv.delta); })[0];
      }).sort(function (a, b) { return Math.abs(b.mv.delta) - Math.abs(a.mv.delta); });
      best.forEach(function (c) {
        lines.push(c.s.label + ' (' + c.e.home.name + ' – ' + c.e.away.name + ') : ' + Math.round(c.mv.from * 100) + ' → ' + pct(c.mv.to) + ' en ' + c.mv.hours + ' h');
      });
      cands = best;
      if (cands.length === 1) {
        const c = cands[0];
        notify.push({ title: 'Mouvement de cote : ' + c.e.home.name + ' – ' + c.e.away.name,
          text: c.s.label + ' : ' + Math.round(c.mv.from * 100) + ' → ' + pct(c.mv.to) + ' en ' + c.mv.hours + ' h (' + fmtDay.format(new Date(c.e.date)) + ' ' + fmtTime.format(new Date(c.e.date)) + ')', lines: [] });
      } else if (cands.length > 1) {
        const shown = lines.slice(0, 6);
        if (lines.length > 6) shown.push('et ' + (lines.length - 6) + ' autre(s) dans ' + NAME);
        notify.push({ title: cands.length + ' mouvements de cote', text: lines[0], lines: shown });
      }
    }
    return { v: 1, at: now, widget: widget, reminders: reminders, notify: notify, notified: notified };
  }

  const api = { NOTIF_DEFAULTS: NOTIF_DEFAULTS, norm: norm, teamKey: teamKey, cleanFollow: cleanFollow, cleanNotif: cleanNotif,
    followedTeams: followedTeams, followKind: followKind, matchesQuery: matchesQuery, prepare: prepare, listed: listed,
    MARKETS_MAX_AGE_H: MARKETS_MAX_AGE_H, marketsAge: marketsAge, freshMarkets: freshMarkets, withExtras: withExtras,
    recentMove: recentMove, build: build };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Digest = api;
})(typeof window !== 'undefined' ? window : this);
