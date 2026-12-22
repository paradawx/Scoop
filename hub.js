/* Scoop shared stats hub: keeps a local copy of the players, decks and games in step with a group's
 * shared store (Cloud Firestore, plain REST). Used by the life tracker and by the stats website.
 *
 * How it stays correct:
 *  - Every item is its own document, so two phones saving at once never overwrite each other's games.
 *  - `shadow` remembers a hash of what the server last had for each item. Anything local that differs
 *    from it still has to be uploaded, so games finished offline are sent whenever the phone reconnects.
 *  - Deletes are explicit (`tombs`) and stored as markers, so a deleted game does not come back from
 *    another phone, and a phone that loses its local copy re-downloads instead of deleting for everyone.
 *
 * Every copy of the app uses the one group named in hub-config.js and joins it by itself.
 * Joining merges the games already on the phone into the shared ones.
 */
(function () {
  'use strict';

  var KINDS = { player: 'players', deck: 'decks', game: 'games' };
  var PAGE = 300, BATCH = 200;
  var OVERLAP_MS = 120000;     // re-read this much so a write that lands while we read is never skipped
  var GONE = 'x';

  function config() { return window.SCOOP_HUB || {}; }
  function configured() { return !!(config().projectId && config().group); }

  function hash(str) {
    var a = 0xdeadbeef, b = 0x41c6ce57;
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677);
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
  }
  function hashOf(item) { return hash(JSON.stringify(item)); }
  function keyOf(kind, id) { return kind + '_' + encodeURIComponent(id); }
  function lc(s) { return String(s || '').trim().toLowerCase(); }

  /* Items come from other people's phones, so check the shape before the app relies on it. */
  function valid(kind, o) {
    if (!o || typeof o !== 'object' || typeof o.id !== 'string' || !o.id) return false;
    if (kind === 'player') return typeof o.name === 'string';
    if (kind === 'deck') return typeof o.name === 'string' && Array.isArray(o.colors);
    if (kind === 'game') {
      return typeof o.at === 'number' && typeof o.winner === 'number' && Array.isArray(o.seats) &&
        o.seats.every(function (s) { return s && typeof s === 'object'; });
    }
    return false;
  }

  /* Fit `incoming` into `base`: the same person or deck entered on two phones has two ids, so match
   * them by name and point the incoming games at the ids that are already there. */
  function reconcile(base, incoming) {
    var pmap = {}, dmap = {};
    function has(list, id) { return list.some(function (x) { return x.id === id; }); }
    var out = { players: [], decks: [], games: [], playerIds: pmap, deckIds: dmap };
    (incoming.players || []).forEach(function (p) {
      if (!valid('player', p) || has(base.players, p.id)) return;
      var twin = base.players.find(function (q) { return lc(q.name) === lc(p.name); });
      if (twin) pmap[p.id] = twin.id; else out.players.push(p);
    });
    (incoming.decks || []).forEach(function (d) {
      if (!valid('deck', d) || has(base.decks, d.id)) return;
      var owner = d.ownerId ? (pmap[d.ownerId] || d.ownerId) : null;
      var twin = base.decks.find(function (e) {
        return lc(e.name) === lc(d.name) &&
          ((e.ownerId || null) === owner || (lc(d.commander) && lc(e.commander) === lc(d.commander)));
      });
      if (twin) { dmap[d.id] = twin.id; return; }
      if (owner !== (d.ownerId || null)) { d = JSON.parse(JSON.stringify(d)); d.ownerId = owner; }
      out.decks.push(d);
    });
    (incoming.games || []).forEach(function (g) {
      if (!valid('game', g) || has(base.games, g.id)) return;
      g = JSON.parse(JSON.stringify(g));
      remapSeats(g.seats, pmap, dmap);
      out.games.push(g);
    });
    return out;
  }
  /* Two phones can add the same person or deck before they hear from each other, so tidy up after every
   * change. Same name = same player. Same name and owner, with no clash of commander = same deck. The oldest
   * one is kept, so every phone reaches the same answer, and it remembers the ids it replaced (`aka`): a game
   * finished offline with an old id still lands on the right player. Never changes `data`; returns
   * { changed, players, decks, games, playerIds, deckIds } where the last two map replaced id -> kept id. */
  function dedupe(data) {
    var games = data.games, changed = false;
    function together(a, b) {
      return games.some(function (g) {
        var x = false, y = false;
        g.seats.forEach(function (s) { if (s.playerId === a) x = true; if (s.playerId === b) y = true; });
        return x && y;
      });
    }
    function fold(list, same, fill) {
      var map = {}, kept = [];
      list.slice().sort(function (a, b) { return (a.createdAt || 0) - (b.createdAt || 0) || (a.id < b.id ? -1 : 1); }).forEach(function (x) {
        var i = kept.findIndex(function (k) { return (k.aka || []).indexOf(x.id) >= 0 || (x.aka || []).indexOf(k.id) >= 0 || same(k, x); });
        if (i < 0) { kept.push(x); return; }
        var k = JSON.parse(JSON.stringify(kept[i]));
        if (fill) fill(k, x);
        var aka = {};
        (k.aka || []).concat(x.aka || [], x.id).forEach(function (id) { if (id !== k.id) aka[id] = 1; });
        k.aka = Object.keys(aka).sort();
        kept[i] = k; map[x.id] = k.id; changed = true;
      });
      kept.forEach(function (k) { (k.aka || []).forEach(function (id) { map[id] = k.id; }); });
      var byId = {}; kept.forEach(function (k) { byId[k.id] = k; });
      return { map: map, byId: byId, list: list.filter(function (x) { return byId[x.id]; }).map(function (x) { return byId[x.id]; }) };
    }
    var P = fold(data.players, function (k, x) { return lc(k.name) === lc(x.name) && !together(k.id, x.id); });
    var decks = data.decks.map(function (d) {
      if (!d.ownerId || !P.map[d.ownerId]) return d;
      changed = true; d = JSON.parse(JSON.stringify(d)); d.ownerId = P.map[d.ownerId]; return d;
    });
    var D = fold(decks, function (k, x) {
      return lc(k.name) === lc(x.name) && (k.ownerId || null) === (x.ownerId || null) &&
        (!lc(k.commander) || !lc(x.commander) || lc(k.commander) === lc(x.commander));
    }, function (k, x) {
      if (!lc(k.commander) && lc(x.commander)) { k.commander = x.commander; k.colors = x.colors; }
      if (!k.notes && x.notes) k.notes = x.notes;
    });
    var byName = {};
    P.list.forEach(function (p) { byName[lc(p.name)] = p.id; });
    var newGames = games.map(function (g) {
      var copy = null;
      g.seats.forEach(function (s, i) {
        /* replaced id, or a guest typed in by name who is on the roster */
        var pid = P.map[s.playerId] || (!P.byId[s.playerId] && byName[lc(s.name)]) || s.playerId, did = D.map[s.deckId] || s.deckId;
        if (pid !== s.playerId && (copy || g).seats.some(function (o, j) { return j !== i && o.playerId === pid; })) pid = s.playerId;
        if (pid === s.playerId && did === s.deckId) return;
        copy = copy || JSON.parse(JSON.stringify(g));
        copy.seats[i].playerId = pid; copy.seats[i].deckId = did; changed = true;
      });
      return copy || g;
    });
    return { changed: changed, players: P.list, decks: D.list, games: newGames, playerIds: P.map, deckIds: D.map };
  }

  function remapSeats(seats, pmap, dmap) {
    (seats || []).forEach(function (s) {
      if (s.playerId && pmap[s.playerId]) s.playerId = pmap[s.playerId];
      if (s.deckId && dmap[s.deckId]) s.deckId = dmap[s.deckId];
    });
  }

  /* ---------- the "log a game" / "edit game" form, shared by the app and the site ----------
   * form: { date: 'YYYY-MM-DD', winner: seat index, -1 for none, null for not chosen,
   *         seats: [{ player: id | GUEST | SAME | '', guest: name, deck: id | SAME | '' }] }
   * SAME stands for a player or deck that is no longer on the list and stays as recorded. */
  var GUEST = '__guest', SAME = '__same';
  function dayOf(ms) {
    var d = new Date(ms);
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function byId(list, id) { return list.find(function (x) { return x.id === id; }) || null; }
  function gameToForm(game, data) {
    return {
      date: dayOf(game.at), winner: game.seats[game.winner] ? game.winner : -1,
      seats: game.seats.map(function (s) {
        var named = s.deckName && s.deckName !== 'No deck';
        return {
          player: !s.playerId ? GUEST : byId(data.players, s.playerId) ? s.playerId : SAME, guest: s.playerId ? '' : s.name || 'Guest',
          deck: byId(data.decks, s.deckId) ? s.deckId : s.deckId || named ? SAME : ''
        };
      })
    };
  }
  /* -> { game } or { error }. With `old`, seat i of the form is seat i of that game, and whatever the form does not
   * ask about (life totals, commander damage, length, turn order) is kept. Seats without a player are dropped. */
  function gameFromForm(form, data, old) {
    var seats = [], from = [], map = {}, seen = {}, clash = '';
    form.seats.forEach(function (f, i) {
      var was = old && old.seats[i], p = byId(data.players, f.player), d = byId(data.decks, f.deck);
      var id = p ? p.id : f.player === SAME ? was.playerId : null;
      var name = p ? p.name : f.player === SAME ? was.name : f.player === GUEST ? String(f.guest || '').trim() : '';
      if (!name) return;
      if (id && seen[id]) clash = name;
      if (id) seen[id] = 1;
      var s = was ? JSON.parse(JSON.stringify(was)) : { life: null, poison: 0, cmdrTaken: {} };
      s.playerId = id; s.name = name;
      if (d) { s.deckId = d.id; s.deckName = d.name; }
      else if (f.deck !== SAME && (s.deckId || s.deckName !== 'No deck')) { s.deckId = null; s.deckName = ''; }
      map[i] = seats.length;
      from.push(i); seats.push(s);
    });
    if (clash) return { error: clash + ' is in two seats.' };
    if (seats.length < 2) return { error: 'Pick a player or enter a guest name for at least 2 seats.' };
    if (form.winner === null) return { error: 'Choose a winner, or "No winner / draw".' };
    if (form.winner >= 0 && map[form.winner] == null) return { error: 'The winner needs a player in their seat.' };
    var winner = form.winner >= 0 ? map[form.winner] : -1;

    var game = old ? JSON.parse(JSON.stringify(old)) : { durationMs: null, format: 'commander', startLife: 40, manual: true };
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(form.date || '');
    if (!old || (m && form.date !== dayOf(old.at))) {
      var t = old ? new Date(old.at) : new Date(2000, 0, 1, 12);
      game.at = Math.min(Date.now(), m ? new Date(+m[1], m[2] - 1, +m[3], t.getHours(), t.getMinutes(), t.getSeconds()).getTime() : Date.now());
    }
    seats.forEach(function (s, i) {
      if (game.manual) { s.life = i === winner ? 40 : 0; s.eliminated = i !== winner; }
      else if (i === winner) s.eliminated = false;
      else if (!old.seats[from[i]] || (from[i] === old.winner && winner >= 0)) s.eliminated = true;
      var dmg = {};
      Object.keys(s.cmdrTaken || {}).forEach(function (k) { if (map[k] != null) dmg[map[k]] = s.cmdrTaken[k]; });
      s.cmdrTaken = dmg;
    });
    if (typeof game.firstSeat === 'number') game.firstSeat = map[game.firstSeat] == null ? null : map[game.firstSeat];
    game.winner = winner; game.seats = seats;
    return { game: game };
  }

  /* ---------- server calls ---------- */
  function base() {
    return (config().host || 'https://firestore.googleapis.com') + '/v1/projects/' + config().projectId + '/databases/(default)/documents';
  }
  function docName(pod, key) {
    return 'projects/' + config().projectId + '/databases/(default)/documents/pods/' + pod + '/items/' + key;
  }
  function post(url, body) {
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctl) ctl.abort(); }, 20000);
    return fetch(url, { method: 'POST', body: JSON.stringify(body), signal: ctl ? ctl.signal : undefined })
      .then(function (r) {
        if (r.ok) return r.json();
        var e = new Error('hub ' + r.status);
        e.status = r.status;
        throw e;
      }, function () { var e = new Error('offline'); e.offline = true; throw e; })
      .finally(function () { clearTimeout(timer); });
  }

  /* -> { items: [{key, kind, data|null}], cursor } : everything written since `cursor` */
  function pullSince(pod, cursor) {
    var items = [], next = null;
    function page(after) {
      var q = {
        from: [{ collectionId: 'items' }],
        orderBy: [{ field: { fieldPath: 'syncedAt' } }, { field: { fieldPath: '__name__' } }],
        limit: PAGE
      };
      if (cursor) q.where = { fieldFilter: { field: { fieldPath: 'syncedAt' }, op: 'GREATER_THAN_OR_EQUAL', value: { timestampValue: cursor } } };
      if (after) q.startAt = { values: [{ timestampValue: after.at }, { referenceValue: after.name }], before: false };
      return post(base() + '/pods/' + pod + ':runQuery', { structuredQuery: q }).then(function (rows) {
        var n = 0, last = null;
        rows.forEach(function (r) {
          if (!next && r.readTime) next = new Date(Date.parse(r.readTime) - OVERLAP_MS).toISOString();
          if (!r.document) return;
          n++;
          var f = r.document.fields || {}, name = r.document.name;
          last = { at: f.syncedAt.timestampValue, name: name };
          var kind = f.kind && f.kind.stringValue, data = null;
          var gone = !!(f.deleted && f.deleted.booleanValue);
          if (!gone) {
            try { data = JSON.parse(f.data.stringValue); } catch (e) { return; }
            if (!valid(kind, data)) return;
          }
          items.push({ key: name.slice(name.lastIndexOf('/') + 1), kind: kind, data: data });
        });
        return n === PAGE ? page(last) : { items: items, cursor: next || cursor };
      });
    }
    return page(null);
  }

  function push(pod, writes) {
    return post(base() + ':commit', {
      writes: writes.map(function (w) {
        return {
          update: {
            name: docName(pod, w.key),
            fields: {
              kind: { stringValue: w.kind },
              data: { stringValue: w.data ? JSON.stringify(w.data) : '' },
              deleted: { booleanValue: !w.data }
            }
          },
          updateTransforms: [{ fieldPath: 'syncedAt', setToServerValue: 'REQUEST_TIME' }]
        };
      })
    });
  }

  /* ---------- one connected copy ----------
   * opts.key       localStorage key for the sync state
   * opts.read()    -> { players, decks, games } (live arrays)
   * opts.write(d)  replace the local data with d and redraw
   * opts.onStatus  called when the status changes
   * opts.onRemap(playerIds, deckIds)  ids that were replaced while joining
   */
  function Hub(opts) {
    var st = load();
    var self = this, running = null, again = false, timer = null, joining = null;
    self.status = 'idle';            // idle | syncing | ok | offline | denied | busy | error

    function load() {
      try { return JSON.parse(localStorage.getItem(opts.key)) || null; } catch (e) { return null; }
    }
    function save() {
      try {
        if (st) localStorage.setItem(opts.key, JSON.stringify(st)); else localStorage.removeItem(opts.key);
      } catch (e) { /* storage unavailable */ }
    }
    function setStatus(s) { self.status = s; if (opts.onStatus) opts.onStatus(self); }
    function fail(e) {
      setStatus(e.offline ? 'offline' : e.status === 403 ? 'denied' : e.status === 429 ? 'busy' : 'error');
    }

    self.connected = function () { return !!st; };
    function eachLocal(fn) {
      var d = opts.read();
      Object.keys(KINDS).forEach(function (kind) {
        d[KINDS[kind]].forEach(function (item) { fn(kind, item, keyOf(kind, item.id)); });
      });
    }
    function pendingWrites() {
      var w = [];
      eachLocal(function (kind, item, key) {
        var hsh = hashOf(item);
        if (!st || st.shadow[key] !== hsh) w.push({ kind: kind, key: key, data: item, hash: hsh });
      });
      Object.keys(st ? st.tombs : {}).forEach(function (key) {
        w.push({ kind: key.slice(0, key.indexOf('_')), key: key, data: null, hash: GONE });
      });
      return w;
    }
    self.pending = function () { return pendingWrites().length; };

    self.removed = function (kind, id) {
      if (!st) return;
      var key = keyOf(kind, id);
      if (st.shadow[key] && st.shadow[key] !== GONE) st.tombs[key] = 1;
      save();
    };

    function merge(items) {
      var d = opts.read(), local = {}, changed = false;
      var out = { players: d.players.slice(), decks: d.decks.slice(), games: d.games.slice() };
      eachLocal(function (kind, item, key) { local[key] = item; });
      items.forEach(function (r) {
        if (!KINDS[r.kind]) return;
        var list = out[KINDS[r.kind]], mine = local[r.key];
        var was = st.shadow[r.key], now = r.data ? hashOf(r.data) : GONE;
        if (was === now) return;
        st.shadow[r.key] = now;
        if (now === GONE) delete st.tombs[r.key];
        if (st.tombs[r.key]) return;                          // deleted here, upload pending
        if (mine && hashOf(mine) !== was) return;             // edited here, upload pending
        var i = list.indexOf(mine);
        if (r.data) { if (i < 0) list.push(r.data); else list[i] = r.data; }
        else if (i >= 0) list.splice(i, 1);
        local[r.key] = r.data || undefined;
        changed = true;
      });
      if (changed) opts.write(out);
    }

    function lostLocalCopy() {
      var here = {};
      eachLocal(function (kind, item, key) { here[key] = 1; });
      return Object.keys(st.shadow).filter(function (k) { return st.shadow[k] !== GONE && !here[k] && !st.tombs[k]; });
    }

    function run() {
      var lost = lostLocalCopy();
      if (lost.length) { lost.forEach(function (k) { delete st.shadow[k]; }); st.cursor = null; }
      var mine = st;
      return pullSince(st.pod, st.cursor).then(function (res) {
        if (st !== mine) return;
        merge(res.items);
        st.cursor = res.cursor;
        save();
        var all = pendingWrites();
        function next() {
          if (st !== mine || !all.length) return;
          var part = all.splice(0, BATCH);
          return push(st.pod, part).then(function () {
            if (st !== mine) return;
            part.forEach(function (w) { st.shadow[w.key] = w.hash; if (!w.data) delete st.tombs[w.key]; });
            save();
            return next();
          });
        }
        return next();
      });
    }

    self.sync = function () {
      if (!st || st.pod !== config().group) return join();
      if (running) { again = true; return running; }
      if (self.status !== 'ok') setStatus('syncing');
      running = run().then(function () { if (st) setStatus('ok'); }, function (e) { if (st) fail(e); }).then(function () {
        running = null;
        if (again) { again = false; return self.sync(); }
      });
      return running;
    };
    /* call after any local change */
    self.touch = function () {
      clearTimeout(timer);
      timer = setTimeout(self.sync, 600);
    };

    /* First run, or the group in hub-config.js changed: download everything, fit this phone's own games
     * into it, then upload them. Nothing is saved until the download has worked, so it is safe to retry. */
    function join() {
      if (joining) return joining;
      var pod = config().group;
      setStatus('syncing');
      joining = pullSince(pod, null).then(function (res) {
        var remote = { players: [], decks: [], games: [] }, shadow = {};
        res.items.forEach(function (r) {
          if (!KINDS[r.kind]) return;
          shadow[r.key] = r.data ? hashOf(r.data) : GONE;
          if (r.data) remote[KINDS[r.kind]].push(r.data);
        });
        var mine = opts.read();
        var alive = function (kind) { return function (x) { return shadow[keyOf(kind, x.id)] !== GONE; }; };
        var add = reconcile(remote, withoutSamples({
          players: mine.players.filter(alive('player')), decks: mine.decks.filter(alive('deck')), games: mine.games.filter(alive('game'))
        }));
        ['players', 'decks', 'games'].forEach(function (k) { remote[k] = remote[k].concat(add[k]); });
        if (opts.onRemap) opts.onRemap(add.playerIds, add.deckIds);
        st = { pod: pod, cursor: res.cursor, shadow: shadow, tombs: {} };
        save();
        opts.write(remote);
        joining = null;
        return self.sync();
      }).catch(function (e) { joining = null; fail(e); });
      return joining;
    }

    self.start = function (everyMs) {
      function go() { if (document.visibilityState !== 'hidden') self.sync(); }
      window.addEventListener('online', go);
      document.addEventListener('visibilitychange', go);
      setInterval(go, everyMs || 15000);
      go();
    };
  }

  /* the "Sample data" button's made-up pod should never reach the shared stats */
  function withoutSamples(d) {
    var games = d.games.filter(function (g) { return !g.demo; });
    var real = {}, sample = {};
    function mark(into) { return function (g) { (g.seats || []).forEach(function (s) { if (s) { into[s.playerId] = 1; into[s.deckId] = 1; } }); }; }
    games.forEach(mark(real));
    d.games.filter(function (g) { return g.demo; }).forEach(mark(sample));
    var decks = d.decks.filter(function (x) { return x.notes !== 'Sample deck' || real[x.id]; });
    decks.forEach(function (x) { if (x.ownerId) real[x.ownerId] = 1; });
    return { games: games, decks: decks, players: d.players.filter(function (p) { return real[p.id] || !sample[p.id]; }) };
  }

  window.ScoopHub = { Hub: Hub, configured: configured, reconcile: reconcile, dedupe: dedupe, remapSeats: remapSeats,
    GUEST: GUEST, SAME: SAME, dayOf: dayOf, gameToForm: gameToForm, gameFromForm: gameFromForm };
})();
