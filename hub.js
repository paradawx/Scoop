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
 * The group code is the key to the data: anyone who has it can read and add games.
 */
(function () {
  'use strict';

  var KINDS = { player: 'players', deck: 'decks', game: 'games' };
  var CODE_LEN = 24;
  var ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
  var PAGE = 300, BATCH = 200;
  var OVERLAP_MS = 120000;     // re-read this much so a write that lands while we read is never skipped
  var GONE = 'x';

  function config() { return window.SCOOP_HUB || {}; }
  function configured() { return !!config().projectId; }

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

  function newCode() {
    var bytes = new Uint8Array(CODE_LEN), out = '';
    window.crypto.getRandomValues(bytes);
    for (var i = 0; i < CODE_LEN; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
    return out;
  }
  /* accepts a bare code or a whole invite link */
  function parseCode(text) {
    var t = String(text || '').trim();
    var m = /(?:join|group)=([a-z0-9]+)/i.exec(t);
    var c = (m ? m[1] : t).toLowerCase();
    return new RegExp('^[a-z0-9]{' + CODE_LEN + '}$').test(c) ? c : null;
  }

  /* Items come from other people's phones, so check the shape before the app relies on it. */
  function valid(kind, o) {
    if (!o || typeof o !== 'object' || typeof o.id !== 'string' || !o.id) return false;
    if (kind === 'player') return typeof o.name === 'string';
    if (kind === 'deck') return typeof o.name === 'string' && Array.isArray(o.colors);
    if (kind === 'game') {
      return typeof o.at === 'number' && typeof o.winner === 'number' && Array.isArray(o.seats) &&
        o.seats.every(function (s) { return s && typeof s === 'object'; });
    }
    return kind === 'meta';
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
  function remapSeats(seats, pmap, dmap) {
    (seats || []).forEach(function (s) {
      if (s.playerId && pmap[s.playerId]) s.playerId = pmap[s.playerId];
      if (s.deckId && dmap[s.deckId]) s.deckId = dmap[s.deckId];
    });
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
   * opts.onStatus  called when status / pending / group changes
   * opts.onRemap(playerIds, deckIds)  ids that were replaced while joining
   * opts.readOnly  never upload (the website)
   */
  function Hub(opts) {
    var st = load();
    var self = this, running = null, again = false, timer = null;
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
    self.code = function () { return st ? st.pod : null; };
    self.groupName = function () { return (st && st.name) || 'Our group'; };
    self.lastSync = function () { return st ? st.last || 0 : 0; };

    function eachLocal(fn) {
      var d = opts.read();
      Object.keys(KINDS).forEach(function (kind) {
        d[KINDS[kind]].forEach(function (item) { fn(kind, item, keyOf(kind, item.id)); });
      });
    }
    function pendingWrites() {
      var w = [];
      if (!st || opts.readOnly) return w;
      eachLocal(function (kind, item, key) {
        var hsh = hashOf(item);
        if (st.shadow[key] !== hsh) w.push({ kind: kind, key: key, data: item, hash: hsh });
      });
      Object.keys(st.tombs).forEach(function (key) {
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
        if (r.kind === 'meta') { if (r.data && r.data.name) st.name = String(r.data.name); return; }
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
      }).then(function () { if (st === mine) { st.last = Date.now(); save(); } });
    }

    self.sync = function () {
      if (!st) return Promise.resolve();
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
      if (!st) return;
      clearTimeout(timer);
      timer = setTimeout(self.sync, 600);
    };

    self.create = function (name) {
      var pod = newCode();
      var meta = { id: 'pod', name: String(name || '').trim().slice(0, 40) || 'Our group', createdAt: Date.now() };
      return push(pod, [{ kind: 'meta', key: 'meta_pod', data: meta }]).then(function () { return self.join(pod); });
    };

    /* resolves to { ok:true } or { ok:false, reason:'code'|'missing'|'offline'|'server' } */
    self.join = function (text) {
      var pod = parseCode(text);
      if (!pod) return Promise.resolve({ ok: false, reason: 'code' });
      if (st && st.pod === pod) return self.sync().then(function () { return { ok: true }; });
      return pullSince(pod, null).then(function (res) {
        var meta = res.items.find(function (r) { return r.kind === 'meta' && r.data; });
        if (!meta) return { ok: false, reason: 'missing' };
        var remote = { players: [], decks: [], games: [] }, shadow = {};
        res.items.forEach(function (r) {
          if (!KINDS[r.kind]) return;
          shadow[r.key] = r.data ? hashOf(r.data) : GONE;
          if (r.data) remote[KINDS[r.kind]].push(r.data);
        });
        if (!opts.readOnly) {
          var mine = opts.read();
          var alive = function (kind) { return function (x) { return shadow[keyOf(kind, x.id)] !== GONE; }; };
          var add = reconcile(remote, withoutSamples({
            players: mine.players.filter(alive('player')), decks: mine.decks.filter(alive('deck')), games: mine.games.filter(alive('game'))
          }));
          ['players', 'decks', 'games'].forEach(function (k) { remote[k] = remote[k].concat(add[k]); });
          if (opts.onRemap) opts.onRemap(add.playerIds, add.deckIds);
        }
        st = { pod: pod, name: String(meta.data.name || ''), cursor: res.cursor, shadow: shadow, tombs: {}, last: Date.now() };
        save();
        opts.write(remote);
        return self.sync().then(function () { return { ok: true }; });
      }).catch(function (e) { return { ok: false, reason: e.offline ? 'offline' : 'server' }; });
    };
    self.leave = function () { st = null; save(); clearTimeout(timer); setStatus('idle'); };

    self.start = function (everyMs) {
      function go() { if (st && document.visibilityState !== 'hidden') self.sync(); }
      window.addEventListener('online', go);
      document.addEventListener('visibilitychange', go);
      setInterval(go, everyMs || 60000);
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

  window.ScoopHub = { Hub: Hub, configured: configured, parseCode: parseCode, reconcile: reconcile, remapSeats: remapSeats };
})();
