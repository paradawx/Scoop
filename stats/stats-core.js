/* Scoop stats website: all the counting, no drawing. window.StatsCore.build(data, filter) -> numbers.
 * Data shapes are described at the top of the script in ../index.html. */
(function () {
  'use strict';
  var DAY = 86400000;
  var CMDR_LETHAL = 21, POISON_LETHAL = 10;
  var MIN_GAMES = 3;           // fewer than this is not ranked: one lucky win is not a 100% player

  function keyOfSeat(s) { return s.playerId ? 'p-' + s.playerId : 'g-' + String(s.name || 'Guest').trim().toLowerCase(); }
  function rate(a) { return a && a.games ? a.wins / a.games : 0; }

  function filterGames(games, f, now) {
    now = now || Date.now();
    var year = new Date(now).getFullYear();
    return games.filter(function (g) {
      if (f.range === '30d' && g.at < now - 30 * DAY) return false;
      if (f.range === '90d' && g.at < now - 90 * DAY) return false;
      if (f.range === 'year' && new Date(g.at).getFullYear() !== year) return false;
      if (f.size && f.size !== 'any' && g.seats.length !== Number(f.size)) return false;
      return true;
    }).sort(function (a, b) { return a.at - b.at; });
  }

  /* How a seat went out. Games logged by hand have no life totals, so they say nothing about this. */
  function exitOf(g, s) {
    if (!s.eliminated || g.manual) return null;
    var cd = s.cmdrTaken || {};
    if (Object.keys(cd).some(function (k) { return cd[k] >= CMDR_LETHAL; })) return 'cmdr';
    if ((s.poison || 0) >= POISON_LETHAL) return 'poison';
    if (typeof s.life === 'number' && s.life <= 0) return 'life';
    return 'other';
  }

  function build(data, filter, now) {
    var players = {}, decks = {}, colors = {}, h2h = {}, months = {};
    var pById = {}, dById = {};
    data.players.forEach(function (p) { pById[p.id] = p; });
    data.decks.forEach(function (d) { dById[d.id] = d; });
    var games = filterGames(data.games, filter || {}, now);
    var exits = { life: 0, cmdr: 0, poison: 0, other: 0 };
    var first = { games: 0, wins: 0, expected: 0 };
    var playMs = 0, timed = 0, draws = 0;

    function player(s) {
      var k = keyOfSeat(s);
      var a = players[k] || (players[k] = {
        key: k, name: '', guest: !s.playerId, games: 0, wins: 0, expected: 0, last: 0,
        cmdrDealt: 0, results: [], decks: {}, best: 0, run: 0, runType: null,
        firstGames: 0, firstWins: 0, exits: { life: 0, cmdr: 0, poison: 0, other: 0 }
      });
      a.name = (s.playerId && pById[s.playerId] ? pById[s.playerId].name : s.name) || 'Guest';
      return a;
    }
    function deck(s) {
      var d = dById[s.deckId];
      var a = decks[s.deckId] || (decks[s.deckId] = { key: s.deckId, name: '', commander: '', colors: null, games: 0, wins: 0, expected: 0, last: 0, results: [], pilots: {}, versus: {}, cmdrDealt: 0 });
      a.name = (d ? d.name : s.deckName) || 'Unknown deck';
      if (d) { a.commander = d.commander || ''; a.colors = d.colors; a.ownerId = d.ownerId || null; }
      return a;
    }
    function tally(map, k, won, extra) {
      var a = map[k] || (map[k] = Object.assign({ key: k, games: 0, wins: 0 }, extra));
      a.games++; if (won) a.wins++;
      return a;
    }

    games.forEach(function (g) {
      var n = g.seats.length, w = g.winner >= 0 && g.winner < n ? g.winner : -1;
      if (w < 0) draws++;
      if (g.durationMs > 0) { playMs += g.durationMs; timed++; }
      var d0 = new Date(g.at), mk = d0.getFullYear() * 12 + d0.getMonth();
      months[mk] = (months[mk] || 0) + 1;
      if (typeof g.firstSeat === 'number' && g.firstSeat >= 0 && g.firstSeat < n) {
        first.games++; first.expected += 1 / n; if (g.firstSeat === w) first.wins++;
      }
      var ps = g.seats.map(player), ds = g.seats.map(function (s) { return s.deckId ? deck(s) : null; });
      g.seats.forEach(function (s, i) {
        var won = i === w, p = ps[i], d = ds[i];
        p.games++; p.expected += 1 / n; p.last = g.at;
        if (won) p.wins++;
        var res = won ? 'W' : w < 0 ? 'D' : 'L';
        p.results.push({ r: res, game: g });
        if (won) { p.run = p.runType === 'W' ? p.run + 1 : 1; p.runType = 'W'; p.best = Math.max(p.best, p.run); }
        else { p.run = p.runType === 'L' ? p.run + 1 : 1; p.runType = 'L'; }
        if (g.firstSeat === i) { p.firstGames++; if (won) p.firstWins++; }
        var ex = exitOf(g, s);
        if (ex) { exits[ex]++; p.exits[ex]++; }
        if (d) {
          d.games++; d.expected += 1 / n; d.last = g.at; if (won) d.wins++;
          d.results.push({ r: res, game: g });
          tally(p.decks, d.key, won, { name: d.name });
          p.decks[d.key].name = d.name;
          tally(d.pilots, p.key, won, { name: p.name });
          (d.colors || []).forEach(function (c) {
            var t = tally(colors, c, won); t.expected = (t.expected || 0) + 1 / n;
          });
          if (d.colors && !d.colors.length) { var t0 = tally(colors, 'C', won); t0.expected = (t0.expected || 0) + 1 / n; }
        }
        var cd = s.cmdrTaken || {};
        Object.keys(cd).forEach(function (from) {
          var j = Number(from), amt = Number(cd[from]) || 0;
          if (!ps[j] || j === i || amt <= 0) return;
          ps[j].cmdrDealt += amt; if (ds[j]) ds[j].cmdrDealt += amt;
        });
        g.seats.forEach(function (o, j) {
          if (j === i || ps[j] === p) return;
          var row = h2h[p.key] || (h2h[p.key] = {});
          var c = row[ps[j].key] || (row[ps[j].key] = { key: ps[j].key, games: 0, wins: 0, losses: 0 });
          c.games++; if (won) c.wins++; if (j === w) c.losses++;
          if (d && ds[j] && ds[j] !== d) {
            var v = d.versus[ds[j].key] || (d.versus[ds[j].key] = { key: ds[j].key, games: 0, wins: 0, losses: 0 });
            v.games++; if (won) v.wins++; if (j === w) v.losses++;
          }
        });
      });
    });

    function list(map) { return Object.keys(map).map(function (k) { return map[k]; }); }
    function ranked(rows) {
      return rows.sort(function (a, b) {
        var x = a.games >= MIN_GAMES, y = b.games >= MIN_GAMES;
        return (y - x) || rate(b) - rate(a) || b.games - a.games || a.name.localeCompare(b.name);
      });
    }
    return {
      games: games, players: ranked(list(players)), decks: ranked(list(decks)), playerMap: players, deckMap: decks,
      colors: colors, h2h: h2h, exits: exits, first: first, months: monthSeries(months), draws: draws,
      playMs: playMs, avgMs: timed ? playMs / timed : 0, records: records(games, players)
    };
  }

  /* fill quiet months with zero so gaps show; at most the last 12 */
  function monthSeries(m) {
    var ks = Object.keys(m).map(Number);
    if (!ks.length) return [];
    var lo = Math.min.apply(null, ks), hi = Math.max.apply(null, ks), out = [];
    for (var k = Math.max(lo, hi - 11); k <= hi; k++) out.push({ year: Math.floor(k / 12), month: k % 12, games: m[k] || 0 });
    return out;
  }

  function records(games, players) {
    var out = [];
    function best(label, pick, better, unit) {
      var top = null;
      games.forEach(function (g) {
        var r = pick(g);
        if (r && (!top || better(r.value, top.value))) top = { label: label, value: r.value, unit: unit, seat: r.seat, game: g };
      });
      if (top) out.push(top);
    }
    var more = function (a, b) { return a > b; }, less = function (a, b) { return a < b; };
    function win(g) { return !g.manual && g.seats[g.winner] && typeof g.seats[g.winner].life === 'number' ? { value: g.seats[g.winner].life, seat: g.winner } : null; }
    function len(g) { return g.durationMs > 0 ? { value: g.durationMs, seat: g.winner } : null; }
    best('Longest game', len, more, 'ms');
    best('Fastest game', len, less, 'ms');
    best('Highest winning life', win, more, 'life');
    best('Closest win', win, less, 'life');
    best('Most commander damage to one player', function (g) {
      var top = null;
      g.seats.forEach(function (s) {
        var cd = s.cmdrTaken || {};
        Object.keys(cd).forEach(function (k) { if (g.seats[k] && cd[k] > 0 && (!top || cd[k] > top.value)) top = { value: cd[k], seat: Number(k) }; });
      });
      return top;
    }, more, 'damage');
    var streak = null;
    Object.keys(players).forEach(function (k) { var p = players[k]; if (p.best > 1 && (!streak || p.best > streak.value)) streak = { label: 'Longest win streak', value: p.best, unit: 'wins', player: p }; });
    if (streak) out.push(streak);
    return out;
  }

  /* win rate after each game */
  function runningRate(results) {
    var w = 0;
    return results.map(function (x, i) { if (x.r === 'W') w++; return { rate: w / (i + 1), wins: w, games: i + 1, at: x.game.at }; });
  }

  window.StatsCore = { build: build, rate: rate, keyOfSeat: keyOfSeat, exitOf: exitOf, runningRate: runningRate, MIN_GAMES: MIN_GAMES };
})();
