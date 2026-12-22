/* Scoop stats website: pages, charts, and adding or editing players and decks.
 * Uses the same shared database as the app. Games are added and deleted in the app. */
(function () {
  'use strict';
  var C = window.StatsCore, SH = window.ScoopHub;
  var DATA_KEY = 'scoop.site.data', HUB_KEY = 'scoop.site.hub';
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var COLOR_NAMES = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green', C: 'Colourless' };
  var EXIT_NAMES = { life: 'Life hit zero', cmdr: 'Commander damage', poison: 'Poison', other: 'Conceded or other' };
  var EMPTY = { players: [], decks: [], games: [] };

  var real = readJson(DATA_KEY) || EMPTY;             // the shared stats; `data` is what is on screen
  var data = real, sample = false, hub = null;
  var filter = { range: 'all', size: 'any' };
  var sorts = { players: ['rate', -1], decks: ['rate', -1] };
  var gamesShown = 50;
  var main = document.getElementById('main');

  function readJson(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }

  /* h('div.card', {attrs}, children...) : text always goes in as text, never as HTML */
  function h(tag, attrs) {
    var parts = tag.split('.'), el = document.createElement(parts[0]);
    if (parts.length > 1) el.className = parts.slice(1).join(' ');
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'style') Object.assign(el.style, v);
      else el.setAttribute(k, v === true ? '' : v);
    });
    add(el, Array.prototype.slice.call(arguments, 2));
    return el;
  }
  function add(el, kids) {
    kids.forEach(function (c) {
      if (c == null || c === false) return;
      if (Array.isArray(c)) add(el, c); else el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
    });
  }
  function svg(tag, attrs) {
    var el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.keys(attrs || {}).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    add(el, Array.prototype.slice.call(arguments, 2));
    return el;
  }

  /* ---------- wording ---------- */
  function pct(x) { return Math.round(x * 100) + '%'; }
  function n(count, one, many) { return count + ' ' + (count === 1 ? one : many || one + 's'); }
  function dur(ms) {
    if (!(ms > 0)) return '';
    var m = Math.round(ms / 60000);
    if (m < 1) return 'under 1 min';
    return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + (m % 60) + ' min' : '');
  }
  function date(ms) { return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); }
  function pips(cols) {
    if (!cols) return null;
    var list = cols.length ? 'WUBRG'.split('').filter(function (c) { return cols.indexOf(c) >= 0; }) : ['C'];
    return h('span.pips', { role: 'img', 'aria-label': list.map(function (c) { return COLOR_NAMES[c]; }).join(', ') },
      list.map(function (c) { return h('span.pip.pip-' + c, { 'aria-hidden': 'true' }, c); }));
  }
  function plink(key, name) { return h('a', { href: '#/player/' + encodeURIComponent(key) }, name); }
  function dlink(key, name) { return h('a', { href: '#/deck/' + encodeURIComponent(key) }, name); }
  function seatName(s) { var p = s.playerId && data.players.find(function (x) { return x.id === s.playerId; }); return (p ? p.name : s.name) || 'Guest'; }
  function seatDeck(s) { var d = s.deckId && data.decks.find(function (x) { return x.id === s.deckId; }); return d ? d.name : (s.deckName && s.deckName !== 'No deck' ? s.deckName : ''); }

  /* ---------- tooltip ---------- */
  var tip = null;
  function hideTip() { if (tip) { tip.remove(); tip = null; } }
  function tipAt(x, y, text) {
    hideTip();
    tip = h('div.tip', { role: 'presentation' }, text);
    document.body.appendChild(tip);
    var r = tip.getBoundingClientRect();
    tip.style.left = Math.max(8, Math.min(innerWidth - r.width - 8, x - r.width / 2)) + 'px';
    tip.style.top = (y - r.height - 12 < 8 ? y + 16 : y - r.height - 12) + 'px';
  }
  function withTip(el, text) {
    el.addEventListener('pointermove', function (e) { tipAt(e.clientX, e.clientY, text); });
    el.addEventListener('pointerleave', hideTip);
    el.addEventListener('focus', function () { var r = el.getBoundingClientRect(); tipAt(r.left + r.width / 2, r.top, text); });
    el.addEventListener('blur', hideTip);
    return el;
  }

  /* ---------- pieces ---------- */
  function card(title, sub, body, wide) {
    return h('section.card' + (wide ? '.wide' : ''), {}, h('h2', {}, title), sub ? h('p.muted.small', {}, sub) : null, h('div.body', {}, body));
  }
  function tiles(list) {
    return h('section.card.wide', {}, h('div.tiles', {}, list.filter(Boolean).map(function (t) { return h('div.tile', {}, h('b', {}, t[0]), h('span', {}, t[1])); })));
  }
  /* full-width cards stand alone; runs of normal cards flow into two columns on wide screens */
  function layout() {
    var out = h('div.stack', {}), cols = null;
    Array.prototype.forEach.call(arguments, function (c) {
      if (!c) return;
      if (c.classList.contains('wide')) { out.appendChild(c); cols = null; return; }
      if (!cols) { cols = h('div.cols', {}); out.appendChild(cols); }
      cols.appendChild(c);
    });
    return out;
  }
  /* rows: { name, sub, value 0..1 of the track, label, tip, href, fair, few } */
  function bars(rows, key) {
    return [h('div.bars', {}, rows.map(function (r) {
      return withTip(h((r.href ? 'a' : 'div') + '.bar' + (r.few ? '.few' : ''), { href: r.href, tabindex: r.href ? null : '0', 'aria-label': r.tip },
        h('span.nm', {}, r.pips, r.pips ? ' ' : null, r.name, r.sub ? h('small', {}, r.sub) : null),
        h('span.trackbox', {}, r.value > 0 ? h('span.fill', { style: { width: Math.min(100, r.value * 100) + '%' } }) : null,
          r.fair != null ? h('span.tick', { style: { left: r.fair * 100 + '%' } }) : null),
        h('span.v', {}, r.label)), r.tip);
    })), key ? h('div.key', {}, h('i', { 'aria-hidden': 'true' }), key) : null];
  }
  var FAIR = 'Even share: the win rate if every player at the table were equally likely to win';
  function rateRow(a, href, sub, name) {
    var few = a.games < C.MIN_GAMES, fair = a.expected != null && a.games ? a.expected / a.games : null;
    return { name: name || a.name, sub: sub, href: href, value: C.rate(a), label: pct(C.rate(a)), fair: fair, few: few,
      tip: (name || a.name) + ': ' + n(a.wins, 'win') + ' in ' + n(a.games, 'game') + ' (' + pct(C.rate(a)) + ')' + (fair != null ? ', even share ' + pct(fair) : '') + (few ? '. Too few games to rank.' : '') };
  }
  function versus(a) {
    if (!a.games) return '\u2013';
    var d = a.wins - a.expected;
    return Math.abs(d) < 0.05 ? 'even' : (d > 0 ? '+' : '\u2212') + Math.abs(d).toFixed(1);
  }
  /* groupOf(row) gives a section name; sections go by name, '' last, and the chosen sort applies inside each */
  function table(name, cols, rows, groupOf) {
    var st = sorts[name], col = cols.find(function (c) { return c.key === st[0]; }) || cols[0];
    rows = rows.slice().sort(function (a, b) {
      var few = name === 'players' || name === 'decks' ? (b.games >= C.MIN_GAMES) - (a.games >= C.MIN_GAMES) : 0;
      if (col.key === 'rate' && few) return few;
      var x = col.sort(a), y = col.sort(b);
      return (typeof x === 'string' ? x.localeCompare(y) : x - y) * st[1] || b.games - a.games;
    });
    return h('div.scroll', {}, h('table', {},
      h('thead', {}, h('tr', {}, cols.map(function (c) {
        var on = c.key === col.key;
        return h('th' + (c.num ? '.n' : ''), { scope: 'col', 'aria-sort': on ? (st[1] < 0 ? 'descending' : 'ascending') : 'none' },
          h('button', { type: 'button', onclick: function () { sorts[name] = [c.key, on ? -st[1] : c.num ? -1 : 1]; render(); } }, c.label, on ? (st[1] < 0 ? ' \u25BE' : ' \u25B4') : ''));
      }))),
      groupOf ? sections() : body(rows)));
    function body(rows, head) {
      return h('tbody', {}, head, rows.map(function (r) { return h('tr', {}, cols.map(function (c) { return h('td' + (c.num ? '.n' : ''), {}, c.cell(r)); })); }));
    }
    function sections() {
      var by = new Map();
      rows.forEach(function (r) { var g = groupOf(r); by.set(g, (by.get(g) || []).concat(r)); });
      return Array.from(by.keys()).sort(function (a, b) { return !a - !b || a.localeCompare(b); }).map(function (g) {
        var n = by.get(g).length;
        return body(by.get(g), h('tr.group', {}, h('th', { scope: 'rowgroup', colspan: cols.length }, g || 'No owner', h('span', {}, n + (n === 1 ? ' deck' : ' decks')))));
      });
    }
  }
  function plain(heads, rows) {
    return h('div.scroll', {}, h('table', {}, h('thead', {}, h('tr', {}, heads.map(function (t, i) { return h('th' + (i ? '.n' : ''), { scope: 'col' }, t); }))),
      h('tbody', {}, rows.map(function (r) { return h('tr', {}, r.map(function (c, i) { return h('td' + (i ? '.n' : ''), {}, c); })); }))));
  }
  function form(results) {
    var words = { W: 'Won', L: 'Lost', D: 'No winner' };
    return h('div.form', {}, results.slice(-12).map(function (x) {
      return h('a.' + x.r, { href: '#/game/' + encodeURIComponent(x.game.id), 'aria-label': words[x.r] + ', ' + date(x.game.at), title: words[x.r] + ', ' + date(x.game.at) }, x.r);
    }));
  }
  function width() { return Math.max(260, Math.min(480, (main.clientWidth || 360) - 44)); }

  function columns(months) {
    var W = width(), H = 170, top = 20, bot = 22, max = Math.max.apply(null, months.map(function (m) { return m.games; }));
    var band = W / months.length, bw = Math.min(24, band - 4), s = svg('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'group', 'aria-label': 'Games played each month' });
    s.appendChild(svg('line', { x1: 0, x2: W, y1: H - bot, y2: H - bot, stroke: 'var(--rule)' }));
    months.forEach(function (m, i) {
      var x = i * band + (band - bw) / 2, hh = m.games / max * (H - top - bot), y = H - bot - hh, r = Math.min(4, hh);
      var label = MONTHS[m.month] + ' ' + m.year + ': ' + n(m.games, 'game');
      var g = svg('g', { tabindex: 0, role: 'img', 'aria-label': label });
      g.appendChild(svg('rect', { x: i * band, y: 0, width: band, height: H - bot, fill: 'transparent' }));
      if (m.games) g.appendChild(svg('path', { fill: 'var(--data)', d: 'M' + x + ' ' + (H - bot) + 'V' + (y + r) + 'q0 ' + -r + ' ' + r + ' ' + -r + 'H' + (x + bw - r) + 'q' + r + ' 0 ' + r + ' ' + r + 'V' + (H - bot) + 'Z' }));
      if (m.games) g.appendChild(svg('text', { x: x + bw / 2, y: y - 6, 'text-anchor': 'middle', class: 'lab' }, m.games));
      g.appendChild(svg('text', { x: i * band + band / 2, y: H - 5, 'text-anchor': 'middle' }, MONTHS[m.month].slice(0, band < 30 ? 1 : 3)));
      s.appendChild(withTip(g, label));
    });
    return s;
  }

  function rateLine(a) {
    var pts = C.runningRate(a.results), W = width(), H = 190, L = 38, R = 44, T = 10, B = 24;
    var x = function (i) { return L + (pts.length < 2 ? 0 : i / (pts.length - 1) * (W - L - R)); };
    var y = function (v) { return T + (1 - v) * (H - T - B); };
    var fair = a.expected / a.games, last = pts[pts.length - 1];
    var s = svg('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'Win rate after each game, now ' + pct(last.rate) });
    [0, .5, 1].forEach(function (v) {
      s.appendChild(svg('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: 'var(--line)' }));
      s.appendChild(svg('text', { x: L - 8, y: y(v) + 4, 'text-anchor': 'end' }, pct(v)));
    });
    s.appendChild(svg('line', { x1: L, x2: W - R, y1: y(fair), y2: y(fair), stroke: 'var(--muted)', 'stroke-width': 1.5, 'stroke-dasharray': '6 4' }));
    s.appendChild(svg('path', { fill: 'none', stroke: 'var(--data)', 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', d: pts.map(function (p, i) { return (i ? 'L' : 'M') + x(i) + ' ' + y(p.rate); }).join('') }));
    s.appendChild(svg('circle', { cx: x(pts.length - 1), cy: y(last.rate), r: 5, fill: 'var(--data)', stroke: 'var(--surface)', 'stroke-width': 2 }));
    s.appendChild(svg('text', { x: x(pts.length - 1) + 9, y: y(last.rate) + 4, class: 'lab' }, pct(last.rate)));
    s.appendChild(svg('text', { x: L, y: H - 4 }, 'Game 1'));
    s.appendChild(svg('text', { x: W - R, y: H - 4, 'text-anchor': 'end' }, 'Game ' + pts.length));
    var cross = svg('line', { y1: T, y2: H - B, stroke: 'var(--ink)', visibility: 'hidden' });
    s.appendChild(cross);
    s.addEventListener('pointermove', function (e) {
      var r = s.getBoundingClientRect(), i = Math.round(((e.clientX - r.left) / r.width * W - L) / (W - L - R) * (pts.length - 1));
      i = Math.max(0, Math.min(pts.length - 1, i));
      cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.setAttribute('visibility', 'visible');
      tipAt(r.left + x(i) / W * r.width, r.top + y(pts[i].rate) / H * r.height, 'After game ' + (i + 1) + ', ' + date(pts[i].at) + ': ' + pct(pts[i].rate) + ' (' + n(pts[i].wins, 'win') + ')');
    });
    s.addEventListener('pointerleave', function () { cross.setAttribute('visibility', 'hidden'); hideTip(); });
    return [s, h('div.key', {}, h('i', { 'aria-hidden': 'true' }), 'Even share for the tables they played: ' + pct(fair))];
  }

  function exitBars(ex) {
    var total = Object.keys(ex).reduce(function (a, k) { return a + ex[k]; }, 0);
    if (!total) return h('p.muted', {}, 'Shows up once a game has been tracked with the life counter.');
    return bars(['life', 'cmdr', 'poison', 'other'].map(function (k) {
      return { name: EXIT_NAMES[k], value: ex[k] / total, label: ex[k], tip: EXIT_NAMES[k] + ': ' + ex[k] + ' of ' + n(total, 'elimination') + ' (' + pct(ex[k] / total) + ')' };
    }));
  }
  function gameList(games) {
    return plain(['Winner', 'Table', 'Length', 'Date'], games.map(function (g) {
      var w = g.seats[g.winner];
      return [h('span', {}, h('a', { href: '#/game/' + encodeURIComponent(g.id) }, w ? seatName(w) : 'No winner'), h('span.sub', {}, w ? seatDeck(w) : '')),
        h('span', { style: { whiteSpace: 'normal' } }, g.seats.filter(function (s, i) { return i !== g.winner; }).map(seatName).join(', ')), dur(g.durationMs) || '\u2013', date(g.at)];
    }));
  }

  /* ---------- pages ---------- */
  function overview(S) {
    var last = S.games[S.games.length - 1], colorKeys = 'WUBRGC'.split('').filter(function (c) { return S.colors[c]; });
    return layout(
      tiles([[S.games.length, S.games.length === 1 ? 'game' : 'games'], [S.players.length, 'players'], [S.decks.length, 'decks'],
        S.playMs ? [S.playMs < 36e5 ? dur(S.playMs) : Math.round(S.playMs / 36e5) + ' h', 'played in total'] : null, S.avgMs ? [dur(S.avgMs), 'average game'] : null, [date(last.at), 'last game']]),
      card('Win rate by player', 'Players with ' + C.MIN_GAMES + ' or more games come first', bars(S.players.slice(0, 8).map(function (p) { return rateRow(p, '#/player/' + encodeURIComponent(p.key), n(p.wins, 'win') + ', ' + n(p.games, 'game')); }), FAIR)),
      S.decks.length ? card('Win rate by deck', 'Top decks with ' + C.MIN_GAMES + ' or more games come first', bars(S.decks.slice(0, 8).map(function (d) { return rateRow(d, '#/deck/' + encodeURIComponent(d.key), n(d.wins, 'win') + ', ' + n(d.games, 'game')); }), FAIR)) : null,
      card('How players go out', 'From games tracked with the life counter', exitBars(S.exits)),
      colorKeys.length ? card('Win rate by colour', 'Every deck that includes the colour', bars(colorKeys.map(function (c) { var r = rateRow(S.colors[c], null, null, COLOR_NAMES[c]); r.pips = pips(c === 'C' ? [] : [c]); return r; }), FAIR)) : null,
      card('Games per month', null, columns(S.months)),
      card('Records', null, h('div.rec', {}, S.records.map(function (r) {
        var who = r.player ? r.player.name : r.game.seats[r.seat] ? seatName(r.game.seats[r.seat]) : '';
        var val = r.unit === 'ms' ? dur(r.value) : r.unit === 'life' ? r.value + ' life' : r.unit === 'wins' ? r.value + ' in a row' : r.value + ' damage';
        return h('a', { href: r.player ? '#/player/' + encodeURIComponent(r.player.key) : '#/game/' + encodeURIComponent(r.game.id) },
          h('span', {}, r.label, h('small.sub', {}, (who ? who + (r.unit === 'ms' ? ' won' : '') : '') + (r.game ? (who ? ', ' : '') + date(r.game.at) : ''))), h('b', {}, val));
      }))),
      S.first.games ? card('Going first', 'Games where the app knew who started', bars([rateRow(S.first, null, null, 'First player')], FAIR)) : null,
      card('Latest games', null, gameList(S.games.slice(-6).reverse()), true));
  }

  function button(label, fn, primary) { return sample ? null : h('button.btn' + (primary ? '.btn-primary' : ''), { type: 'button', onclick: fn }, label); }
  function playersPage(S) {
    var rows = S.players.concat(data.players.filter(function (p) { return !S.playerMap['p-' + p.id]; }).map(function (p) {
      return { key: 'p-' + p.id, name: p.name, games: 0, wins: 0, expected: 0, best: 0, cmdrDealt: 0, last: 0 };
    }));
    var add = h('div.actions', {}, button('Add player', function () { playerDialog(null); }, true));
    if (!rows.length) return [add, card('Players', null, h('p.muted', {}, 'No players yet. Add the first one here or in the app.'), true)];
    return [add, card('Players', 'Wins vs even share compares wins with an equal split of each table. Players with under ' + C.MIN_GAMES + ' games are listed last by win rate.', table('players', [
      { key: 'name', label: 'Player', sort: function (p) { return p.name; }, cell: function (p) { return [plink(p.key, p.name), p.guest ? h('span.sub', {}, 'Guest') : null]; } },
      { key: 'games', label: 'Games', num: 1, sort: function (p) { return p.games; }, cell: function (p) { return p.games; } },
      { key: 'wins', label: 'Wins', num: 1, sort: function (p) { return p.wins; }, cell: function (p) { return p.wins; } },
      { key: 'rate', label: 'Win rate', num: 1, sort: C.rate, cell: function (p) { return p.games ? pct(C.rate(p)) : '\u2013'; } },
      { key: 'vs', label: 'Wins vs even share', num: 1, sort: function (p) { return p.wins - p.expected; }, cell: versus },
      { key: 'best', label: 'Best streak', num: 1, sort: function (p) { return p.best; }, cell: function (p) { return p.best; } },
      { key: 'cmdr', label: 'Commander damage dealt', num: 1, sort: function (p) { return p.cmdrDealt; }, cell: function (p) { return p.cmdrDealt; } },
      { key: 'last', label: 'Last game', num: 1, sort: function (p) { return p.last; }, cell: function (p) { return p.last ? date(p.last) : '\u2013'; } }
    ], rows), true)];
  }
  function decksPage(S) {
    var rows = S.decks.concat(data.decks.filter(function (d) { return !S.deckMap[d.id]; }).map(function (d) {
      return { key: d.id, name: d.name, commander: d.commander, colors: d.colors, ownerId: d.ownerId, pilots: {}, games: 0, wins: 0, expected: 0, last: 0 };
    }));
    var add = h('div.actions', {}, button('Add deck', function () { deckDialog(null); }, true));
    if (!rows.length) return [add, card('Decks', null, h('p.muted', {}, 'No decks yet. Add the first one here or in the app.'), true)];
    return [add, card('Decks', 'Grouped by owner. Decks with under ' + C.MIN_GAMES + ' games are listed last by win rate.', table('decks', [
      { key: 'name', label: 'Deck', sort: function (d) { return d.name; }, cell: function (d) { return [dlink(d.key, d.name), d.commander ? h('span.sub', {}, d.commander) : null]; } },
      { key: 'col', label: 'Colours', sort: function (d) { return (d.colors || []).join(''); }, cell: function (d) { return pips(d.colors); } },
      { key: 'pilot', label: 'Mostly played by', sort: pilotName, cell: pilotName },
      { key: 'games', label: 'Games', num: 1, sort: function (d) { return d.games; }, cell: function (d) { return d.games; } },
      { key: 'wins', label: 'Wins', num: 1, sort: function (d) { return d.wins; }, cell: function (d) { return d.wins; } },
      { key: 'rate', label: 'Win rate', num: 1, sort: C.rate, cell: function (d) { return d.games ? pct(C.rate(d)) : '\u2013'; } },
      { key: 'vs', label: 'Wins vs even share', num: 1, sort: function (d) { return d.wins - d.expected; }, cell: versus },
      { key: 'last', label: 'Last game', num: 1, sort: function (d) { return d.last; }, cell: function (d) { return d.last ? date(d.last) : '\u2013'; } }
    ], rows, function (d) { return ownerName(d.ownerId); }), true)];
  }
  function vals(map) { return Object.keys(map).map(function (k) { return map[k]; }).sort(function (a, b) { return b.games - a.games || b.wins - a.wins; }); }
  /* a deck nobody has played yet shows its owner */
  function pilotName(d) { var top = vals(d.pilots)[0]; return top ? top.name : ownerName(d.ownerId) || '\u2013'; }
  function ownerName(id) { var p = id && byId(data.players, id); return p ? p.name : ''; }
  function byId(list, id) { return list.find(function (x) { return x.id === id; }) || null; }

  function rivalsPage(S) {
    var ps = S.players.slice().sort(function (a, b) { return b.games - a.games; }).slice(0, 10);
    if (ps.length < 2) return card('Rivalries', null, h('p.muted', {}, 'Needs at least two players.'), true);
    return card('Rivalries', 'Read across: how often the player on the left won when the player at the top was also at the table. Darker is more often.', h('div.scroll', {}, h('table.matrix', {},
      h('thead', {}, h('tr', {}, h('td', {}), ps.map(function (p) { return h('th', { scope: 'col' }, p.name); }))),
      h('tbody', {}, ps.map(function (p) {
        return h('tr', {}, h('th', { scope: 'row' }, plink(p.key, p.name)), ps.map(function (o) {
          var c = S.h2h[p.key] && S.h2h[p.key][o.key];
          if (p === o || !c) return h('td.muted', {}, p === o ? '' : '\u2013');
          var r = C.rate(c);
          return withTip(h('td', { tabindex: '0', style: { background: 'color-mix(in srgb, var(--data) ' + Math.round(6 + r * 84) + '%, white)', color: r > .72 ? '#fff' : 'var(--ink)' } }, h('b', {}, pct(r)), h('span.small', {}, c.wins + ' of ' + c.games)),
            p.name + ' won ' + c.wins + ' and ' + o.name + ' won ' + c.losses + ' of ' + n(c.games, 'game') + ' together');
        }));
      })))), true);
  }

  function rivalRows(S, map, nameOf, link) {
    return vals(map).filter(function (c) { return nameOf(c.key); }).slice(0, 12).map(function (c) { return [link(c.key, nameOf(c.key)), c.games, c.wins, c.losses]; });
  }
  function playerPage(S, key) {
    var p = S.playerMap[key], who = key.indexOf('p-') === 0 ? byId(data.players, key.slice(2)) : null;
    if (!p && !who) return missing('player');
    var owned = who ? data.decks.filter(function (d) { return d.ownerId === who.id; }) : [];
    var top = [h('a.back', { href: '#/players' }, 'All players'), h('div.head', {}, h('h1', {}, (p || who).name)),
      who && !sample ? h('div.actions', {}, button('Rename', function () { playerDialog(who); }), button('Add deck', function () { deckDialog(null, who.id); })) : null];
    var decksCard = card('Their decks', null, owned.length ? h('div.rec', {}, owned.map(function (d) {
      return h('a', { href: '#/deck/' + encodeURIComponent(d.id) }, h('span', {}, d.name, d.commander ? h('small.sub', {}, d.commander) : null), pips(d.colors));
    })) : h('p.muted', {}, 'None yet.'));
    if (!p) return top.concat(layout(card('No games to show', null, h('p.muted', {}, 'Stats appear after their first game. The filters above may also be hiding some.')), decksCard));
    var row = S.h2h[key] || {}, foes = vals(row).filter(function (c) { return c.losses; }).sort(function (a, b) { return b.losses - a.losses || a.games - b.games; });
    return top.concat(layout(
      tiles([[pct(C.rate(p)), 'win rate'], [p.wins, 'wins in ' + n(p.games, 'game')], [versus(p), 'wins vs even share'], [p.best, 'best win streak'],
        foes.length ? [S.playerMap[foes[0].key].name, 'beats them most (' + foes[0].losses + ')'] : null, [p.cmdrDealt, 'commander damage dealt'], p.firstGames ? [p.firstWins + ' of ' + p.firstGames, 'won going first'] : null]),
      card('Latest results', 'Oldest to newest' + (p.runType === 'W' && p.run > 1 ? '. On a ' + p.run + '-win streak' : p.runType === 'L' && p.run > 2 ? '. ' + p.run + ' games since the last win' : ''), form(p.results)),
      p.games > 4 ? card('Win rate over time', null, rateLine(p)) : null,
      card('Decks played', null, vals(p.decks).length ? plain(['Deck', 'Games', 'Wins', 'Win rate'], vals(p.decks).map(function (d) { return [dlink(d.key, d.name), d.games, d.wins, pct(C.rate(d))]; })) : h('p.muted', {}, 'No decks recorded.')),
      card('Against each player', 'Games where both were at the table', plain(['Player', 'Games', p.name + ' won', 'They won'], rivalRows(S, row, function (k) { return S.playerMap[k].name; }, plink))),
      who ? decksCard : null,
      card('How they go out', null, exitBars(p.exits))));
  }
  function deckPage(S, key) {
    var d = S.deckMap[key], deck = byId(data.decks, key);
    if (!d && !deck) return missing('deck');
    var info = deck || d, owner = ownerName(info.ownerId);
    var top = [h('a.back', { href: '#/decks' }, 'All decks'), h('div.head', {}, h('h1', {}, info.name), info.commander ? h('span', {}, info.commander) : null, pips(info.colors), owner ? h('span.muted', {}, 'Owned by ' + owner) : null),
      deck && !sample ? h('div.actions', {}, button('Edit deck', function () { deckDialog(deck); })) : null];
    if (!d) return top.concat(card('No games to show', null, h('p.muted', {}, 'Stats appear after its first game. The filters above may also be hiding some.')));
    var vs = rivalRows(S, d.versus, function (k) { return S.deckMap[k] && S.deckMap[k].name; }, dlink);
    return top.concat(layout(
      tiles([[pct(C.rate(d)), 'win rate'], [d.wins, 'wins in ' + n(d.games, 'game')], [versus(d), 'wins vs even share'], [d.cmdrDealt, 'commander damage dealt'], [date(d.last), 'last game']]),
      card('Latest results', 'Oldest to newest', form(d.results)),
      d.games > 4 ? card('Win rate over time', null, rateLine(d)) : null,
      card('Who plays it', null, plain(['Player', 'Games', 'Wins', 'Win rate'], vals(d.pilots).map(function (p) { return [plink(p.key, p.name), p.games, p.wins, pct(C.rate(p))]; }))),
      vs.length ? card('Against other decks', 'Games where both were at the table', plain(['Deck', 'Games', 'This won', 'That won'], vs)) : null));
  }
  function gamesPage(S) {
    var all = S.games.slice().reverse();
    return card('Games', n(all.length, 'game') + (S.draws ? ', ' + S.draws + ' without a winner' : ''), [gameList(all.slice(0, gamesShown)),
      all.length > gamesShown ? h('button.btn', { type: 'button', onclick: function () { gamesShown += 50; render(); } }, 'Show more') : null], true);
  }
  function gamePage(id) {
    var g = data.games.find(function (x) { return x.id === id; });
    if (!g) return missing('game');
    var w = g.seats[g.winner];
    return [h('a.back', { href: '#/games' }, 'All games'), h('div.head', {}, h('h1', {}, w ? seatName(w) + ' won' : 'No winner'),
      h('span.muted', {}, [date(g.at), dur(g.durationMs), g.rounds ? n(g.rounds, 'round') : '', g.manual ? 'logged by hand' : ''].filter(Boolean).join(', '))),
      h('section.card', {}, g.seats.map(function (s, i) {
        var cd = s.cmdrTaken || {}, ex = C.exitOf(g, s), facts = [];
        if (!g.manual) {
          if (typeof s.life === 'number') facts.push('Finished on ' + s.life + ' life');
          if (s.poison) facts.push(s.poison + ' poison');
          Object.keys(cd).forEach(function (k) { if (cd[k] > 0 && g.seats[k]) facts.push(cd[k] + ' commander damage from ' + seatName(g.seats[k])); });
          if (ex) facts.push('Out: ' + EXIT_NAMES[ex].toLowerCase());
        }
        if (g.firstSeat === i) facts.push('Went first');
        return h('div.seat', {}, h('div', {}, plink(C.keyOfSeat(s), seatName(s)), seatDeck(s) ? [' with ', s.deckId ? dlink(s.deckId, seatDeck(s)) : seatDeck(s)] : null, i === g.winner ? h('span.won', {}, 'Winner') : null),
          h('div.facts', {}, facts.map(function (f) { return h('span', {}, f); })));
      })), h('div.actions.after', {}, button('Edit game', function () { gameDialog(g); }, true))];
  }
  function missing(what) { return h('section.card', {}, h('h2', {}, 'No ' + what + ' to show'), h('p.muted', {}, 'It may have been deleted, or the filters above may be hiding it.')); }

  function waitingPage() {
    var failed = SH.configured() && hub.status !== 'syncing' && hub.status !== 'idle';
    return h('section.card', {}, h('h2', {}, !SH.configured() ? 'Shared stats are not switched on' : failed ? 'Could not load the stats' : 'Loading the stats\u2026'),
      failed ? h('p.muted', {}, 'Check your connection. This page keeps trying.') : null,
      h('div.row', { style: { display: 'flex', gap: '10px', marginTop: '14px' } },
        failed ? h('button.btn.btn-primary', { type: 'button', onclick: function () { hub.sync(); } }, 'Try again') : null,
        failed || !SH.configured() ? h('button.btn', { type: 'button', onclick: function () { location.hash = '#/sample'; } }, 'See sample data') : null));
  }

  /* ---------- adding and editing ---------- */
  function uid() { return Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4); }
  function store(d) {
    real = d;
    try { localStorage.setItem(DATA_KEY, JSON.stringify(d)); } catch (e) { /* storage unavailable */ }
  }
  /* Repeats fold into one, the same way as in the app. Returns replaced id -> kept id. */
  function tidy() {
    var r = SH.dedupe(real);
    if (r.changed) {
      real.players.forEach(function (p) { if (r.playerIds[p.id]) hub.removed('player', p.id); });
      real.decks.forEach(function (d) { if (r.deckIds[d.id]) hub.removed('deck', d.id); });
      store({ players: r.players, decks: r.decks, games: r.games });
    }
    return Object.assign({}, r.playerIds, r.deckIds);
  }
  /* Add or change one player, deck or game, save it here and send it to everyone. Returns the id it ended up with. */
  function put(kind, id, fields) {
    var list = real[kind].slice(), i = list.findIndex(function (x) { return x.id === id; });
    var item = Object.assign({}, i < 0 ? { id: uid(), createdAt: Date.now() } : list[i], fields);
    if (i < 0) list.push(item); else list[i] = item;
    var next = { players: real.players, decks: real.decks, games: real.games };
    next[kind] = list;
    store(next);
    var kept = tidy()[item.id] || item.id;
    data = real;
    hub.touch();
    return kept;
  }
  function go(hash) {
    if (location.hash === hash) render();
    else if (window.BackButton.replace(hash)) { render(); scrollTo(0, 0); }
    else location.hash = hash;
  }

  function dialog(title, fields, okLabel, onSave) {
    var err = h('p.err', { role: 'alert' });
    var d = h('dialog', { 'aria-label': title }, h('form', { onsubmit: function (e) {
      e.preventDefault();
      var problem = onSave();
      if (problem) { err.textContent = problem; return; }
      d.close();
    } }, h('h2', {}, title), fields, err, h('div.actions', {}, h('button.btn', { type: 'button', onclick: function () { d.close(); } }, 'Cancel'), h('button.btn.btn-primary', { type: 'submit' }, okLabel))));
    d.addEventListener('close', function () { d.remove(); });
    /* keep the form inside the part of the screen a phone keyboard leaves free */
    var vv = window.visualViewport;
    function fit() {
      var kb = vv.scale < 1.1 && innerHeight - vv.height > 100, a = document.activeElement;
      d.classList.toggle('kb', kb);
      d.style.top = kb ? vv.offsetTop + 8 + 'px' : '';
      d.style.maxHeight = kb ? vv.height - 16 + 'px' : '';
      if (kb && a && d.contains(a)) d.scrollTop += a.getBoundingClientRect().top - d.getBoundingClientRect().top - 60;
    }
    if (vv) {
      vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit);
      d.addEventListener('focusin', function () { setTimeout(fit, 60); });
      d.addEventListener('close', function () { vv.removeEventListener('resize', fit); vv.removeEventListener('scroll', fit); });
    }
    document.body.appendChild(d);
    d.showModal();
    d.addEventListener('close', window.BackButton.opened(function () { d.close(); }));
    return { button: d.querySelector('[type=submit]'), clear: function () { err.textContent = ''; } };
  }
  function field(label, input) { return h('label.field', {}, h('span', {}, label), input); }
  function same(a, b) { return String(a).trim().toLowerCase() === String(b).trim().toLowerCase(); }

  function playerDialog(p) {
    var name = h('input', { type: 'text', maxlength: 40, autocomplete: 'off' }), merging = null, ui;
    if (p) name.value = p.name;
    name.addEventListener('input', function () { merging = null; ui.clear(); ui.button.textContent = p ? 'Save' : 'Add player'; });
    ui = dialog(p ? 'Rename ' + p.name : 'Add player', field('Name', name), p ? 'Save' : 'Add player', function () {
      var v = name.value.trim();
      if (!v) return 'Enter a name.';
      var twin = real.players.find(function (q) { return (!p || q.id !== p.id) && same(q.name, v); });
      if (twin && !p) return twin.name + ' is already on the list.';
      if (twin && merging !== twin.id) {
        var met = real.games.some(function (g) { return [p.id, twin.id].every(function (id) { return g.seats.some(function (s) { return s.playerId === id; }); }); });
        if (met) return p.name + ' and ' + twin.name + ' have played in the same game, so they cannot be merged.';
        merging = twin.id; ui.button.textContent = 'Merge players';
        return 'There is already a player called ' + twin.name + '. Merging combines their games and decks on every phone and cannot be undone.';
      }
      go('#/player/p-' + encodeURIComponent(put('players', p && p.id, { name: v })));
    });
  }

  var commanders = null;       // normalised name -> { name, colors }
  function norm(t) { return String(t).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim(); }
  function loadCommanders() {
    commanders = commanders || fetch('../commanders.json').then(function (r) { return r.json(); }).then(function (j) {
      var map = {};
      j.c.forEach(function (c) { map[norm(c[0])] = { name: c[0], colors: String(c[1] || '').split('') }; });
      return map;
    }).catch(function () { commanders = null; return {}; });
    return commanders;
  }

  function deckDialog(deck, ownerId) {
    var name = h('input', { type: 'text', maxlength: 80, autocomplete: 'off', placeholder: 'e.g. Goblin Tribal' });
    var cmd = h('input', { type: 'text', maxlength: 120, autocomplete: 'off', placeholder: 'e.g. Krenko, Mob Boss', list: 'cmd-list' });
    var list = h('datalist', { id: 'cmd-list' }), boxes = {};
    var owner = h('select', {}, h('option', { value: '' }, 'No owner'), real.players.slice().sort(function (a, b) { return a.name.localeCompare(b.name); }).map(function (p) { return h('option', { value: p.id }, p.name); }));
    var colors = h('fieldset.colors', {}, h('legend', {}, 'Colours'), 'WUBRG'.split('').map(function (c) {
      boxes[c] = h('input', { type: 'checkbox' });
      return h('label', {}, boxes[c], pips([c]), COLOR_NAMES[c]);
    }));
    function setColors(cs) { Object.keys(boxes).forEach(function (c) { boxes[c].checked = cs.indexOf(c) >= 0; }); }
    if (deck) { name.value = deck.name; cmd.value = deck.commander || ''; setColors(deck.colors); }
    owner.value = (deck ? deck.ownerId : ownerId) || '';
    /* suggest commanders, and fill in the colours once every name typed is a real one ("A / B" for partners) */
    cmd.addEventListener('input', function () {
      loadCommanders().then(function (map) {
        var parts = cmd.value.split(/\s+[\/&]\s+/), q = norm(parts[parts.length - 1]), before = cmd.value.slice(0, cmd.value.length - parts[parts.length - 1].length);
        var hits = q.length < 2 ? [] : Object.keys(map).filter(function (k) { return k.indexOf(q) >= 0; }).sort(function (a, b) { return a.indexOf(q) - b.indexOf(q) || a.localeCompare(b); }).slice(0, 12);
        list.replaceChildren.apply(list, hits.map(function (k) { return h('option', { value: before + map[k].name }); }));
        var known = parts.map(function (x) { return map[norm(x)]; });
        if (known.every(Boolean)) setColors([].concat.apply([], known.map(function (k) { return k.colors; })));
      });
    });
    loadCommanders();
    dialog(deck ? 'Edit deck' : 'Add deck', [field('Deck name', name), field('Commander', cmd), list, colors, field('Owner', owner)], deck ? 'Save' : 'Add deck', function () {
      if (!name.value.trim()) return 'Give the deck a name.';
      var f = { name: name.value.trim(), commander: cmd.value.trim(), colors: Object.keys(boxes).filter(function (c) { return boxes[c].checked; }), ownerId: owner.value || null };
      if (!deck) {
        f.notes = '';
        var twin = real.decks.find(function (d) { return same(d.name, f.name) && (d.ownerId || null) === f.ownerId && (!d.commander || !f.commander || same(d.commander, f.commander)); });
        if (twin) return (ownerName(f.ownerId) || 'The list') + ' already has a deck called ' + twin.name + '.';
      }
      go('#/deck/' + encodeURIComponent(put('decks', deck && deck.id, f)));
    });
  }

  function gameDialog(game) {
    var f = SH.gameToForm(game, real), first = SH.gameToForm(game, real).seats, box = h('div.seats', {});
    var day = h('input', { type: 'date', value: f.date, max: SH.dayOf(Date.now()) });
    var size = h('select', { onchange: function () {
      var count = Number(size.value);
      while (f.seats.length < count) f.seats.push({ player: '', guest: '', deck: '' });
      f.seats.length = count;
      if (f.winner >= count) f.winner = null;
      draw();
    } }, [2, 3, 4, 5, 6].concat(f.seats.length > 6 ? f.seats.length : []).map(function (c) { return h('option', { value: c }, n(c, 'player')); }));
    size.value = f.seats.length;
    function names(list) { return list.slice().sort(function (a, b) { return a.name.localeCompare(b.name); }).map(function (x) { return h('option', { value: x.id }, x.name); }); }
    function winner(i, label) { return h('label.pick', {}, h('input', { type: 'radio', name: 'winner', checked: f.winner === i, onchange: function () { f.winner = i; } }), label); }
    function draw() {
      box.replaceChildren.apply(box, f.seats.map(function (s, i) {
        var was = first[i] || {}, old = game.seats[i];
        var who = h('select', { 'aria-label': 'Seat ' + (i + 1) + ' player', onchange: function () { s.player = who.value; draw(); } }, h('option', { value: '' }, 'Nobody (remove this seat)'),
          was.player === SH.SAME ? h('option', { value: SH.SAME }, seatName(old)) : null, names(real.players), h('option', { value: SH.GUEST }, 'Guest'));
        var guest = s.player === SH.GUEST ? h('input', { type: 'text', maxlength: 40, placeholder: 'Guest name', 'aria-label': 'Seat ' + (i + 1) + ' guest name', value: s.guest, oninput: function () { s.guest = guest.value; } }) : null;
        var mine = real.decks.filter(function (d) { return d.ownerId && d.ownerId === s.player; }), rest = real.decks.filter(function (d) { return mine.indexOf(d) < 0; });
        var deck = h('select', { 'aria-label': 'Seat ' + (i + 1) + ' deck', onchange: function () { s.deck = deck.value; } }, h('option', { value: '' }, 'No deck'),
          was.deck === SH.SAME ? h('option', { value: SH.SAME }, seatDeck(old) || 'Deleted deck') : null,
          mine.length ? h('optgroup', { label: 'Their decks' }, names(mine)) : null, rest.length ? h('optgroup', { label: mine.length ? 'Other decks' : 'Decks' }, names(rest)) : null);
        who.value = s.player; deck.value = s.deck;
        return h('fieldset.seatform', {}, h('legend', {}, 'Seat ' + (i + 1)), who, guest, deck, winner(i, 'Winner'));
      }).concat(winner(-1, 'No winner / draw')));
    }
    draw();
    dialog('Edit game', [field('Date', day), field('Players', size), box, game.manual ? null : h('p.muted.small', {}, 'Life totals, commander damage and game length stay as they were recorded.')], 'Save', function () {
      f.date = day.value;
      if (!byId(real.games, game.id)) return 'This game was deleted on another phone.';
      var r = SH.gameFromForm(f, real, game);
      if (r.error) return r.error;
      go('#/game/' + encodeURIComponent(put('games', game.id, r.game)));
    });
  }

  /* ---------- frame ---------- */
  var NAV = [['', 'Overview'], ['players', 'Players'], ['decks', 'Decks'], ['rivals', 'Rivalries'], ['games', 'Games']];
  function select(label, key, opts) {
    var s = h('select', { onchange: function () { filter[key] = s.value; gamesShown = 50; render(); } }, opts.map(function (o) { return h('option', { value: o[0], selected: filter[key] === o[0] }, o[1]); }));
    return h('label', {}, label, s);
  }
  function route() { var p = location.hash.replace(/^#\/?/, '').split('/'); return [p[0] || '', p[1] ? safeDecode(p[1]) : '']; }
  function safeDecode(s) { try { return decodeURIComponent(s); } catch (e) { return s; } }

  function render() {
    hideTip();
    var r = route(), kids = [];
    document.getElementById('group').textContent = sample ? 'Sample data' : '';
    if (!sample && !hub.connected()) { main.replaceChildren(waitingPage()); return; }
    var section = { player: 'players', deck: 'decks', game: 'games' }[r[0]] || r[0];
    kids.push(h('nav', { 'aria-label': 'Sections' }, NAV.map(function (x) { return h('a', { href: '#/' + x[0], 'aria-current': section === x[0] ? 'page' : null }, x[1]); })));
    if (sample) kids.push(h('div.note', {}, h('span', {}, 'These are made-up games, to show what the site does.'), h('button.btn', { type: 'button', onclick: leaveSample }, 'Leave sample')));
    var S = C.build(data, filter), roster = { players: playersPage, player: playerPage, decks: decksPage, deck: deckPage }[r[0]];
    if (data.games.length && r[0] !== 'game') kids.push(h('div.filters', {}, select('When', 'range', [['all', 'All time'], ['30d', 'Last 30 days'], ['90d', 'Last 90 days'], ['year', 'This year']]),
      select('Table size', 'size', [['any', 'Any'], ['2', '2 players'], ['3', '3 players'], ['4', '4 players'], ['5', '5 players'], ['6', '6 players']])));
    if (roster) kids.push(roster(S, r[1]));
    else if (r[0] === 'game') kids.push(gamePage(r[1]));
    else if (!data.games.length) kids.push(h('section.card', {}, h('h2', {}, 'No games yet'), h('p.muted', {}, 'Finish a game in the Scoop app and it shows up here. You can add players and decks now, and every phone will have them.'),
      h('div.actions', { style: { margin: '14px 0 0' } }, button('Add player', function () { playerDialog(null); }, true), button('Add deck', function () { deckDialog(null); }))));
    else if (!S.games.length) kids.push(h('section.card', {}, h('h2', {}, 'No games match'), h('p.muted', {}, 'Try a longer time or any table size.')));
    else kids.push(r[0] === 'rivals' ? rivalsPage(S) : r[0] === 'games' ? gamesPage(S) : overview(S));
    main.replaceChildren.apply(main, [].concat.apply([], kids).filter(Boolean));
  }
  function status() {
    var t = { syncing: 'Updating\u2026', ok: 'Up to date', offline: 'Offline, showing the last download', denied: 'The shared store refused access', busy: 'Daily limit reached, showing the last download', error: 'Could not update' };
    var waiting = hub.status !== 'ok' && hub.status !== 'syncing' && hub.pending();
    document.getElementById('sync').textContent = !sample && hub.connected() ? (t[hub.status] || '') + (waiting ? '. ' + n(waiting, 'change') + ' waiting to upload' : '') : '';
  }

  /* ---------- sample data: fixed made-up games ---------- */
  function makeSample() {
    var seed = 7, rnd = function () { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    var names = ['Alex', 'Jordan', 'Sam', 'Riley', 'Casey'], skill = [1.1, 1.5, .8, 1, .7];
    var decks = [['Mind Bender', 'Talrand, Sky Summoner', ['U'], 0], ['Grave Tide', 'Meren of Clan Nel Toth', ['B', 'G'], 1], ['Ember Rush', 'Krenko, Mob Boss', ['R'], 2], ['Soldier Line', 'Lathiel, the Bounteous Dawn', ['W', 'G'], 3], ['Sultai Value', 'Gonti, Lord of Luxury', ['B'], 0], ['Toxic Bloom', 'Atraxa, Praetors\' Voice', ['W', 'U', 'B', 'G'], 4], ['Hammer Time', 'Rograkh, Son of Rohgahh', ['R'], 1]];
    var out = { players: names.map(function (x, i) { return { id: 'sp' + i, name: x }; }), decks: decks.map(function (d, i) { return { id: 'sd' + i, name: d[0], commander: d[1], colors: d[2], ownerId: 'sp' + d[3] }; }), games: [] };
    for (var i = 0; i < 64; i++) {
      var who = [0, 1, 2, 3, 4].sort(function () { return rnd() - .5; }).slice(0, rnd() < .7 ? 4 : rnd() < .5 ? 3 : 5), tot = 0;
      who.forEach(function (p) { tot += skill[p]; });
      var x = rnd() * tot, w = 0; while ((x -= skill[who[w]]) > 0 && w < who.length - 1) w++;
      if (rnd() < .03) w = -1;
      out.games.push({ id: 'sg' + i, at: Date.now() - (64 - i) * 4.6 * 86400000 - rnd() * 2e7, durationMs: (35 + rnd() * 110) * 60000, winner: w, firstSeat: Math.floor(rnd() * who.length), rounds: 6 + Math.floor(rnd() * 9),
        seats: who.map(function (p, s) {
          var mine = out.decks.filter(function (d) { return d.ownerId === 'sp' + p; }), d = mine[Math.floor(rnd() * mine.length)], won = s === w, k = rnd(), from = (s + 1 + Math.floor(rnd() * (who.length - 1))) % who.length, cd = {};
          if (rnd() < .5) cd[from] = 3 + Math.floor(rnd() * 12);
          if (!won && k > .74 && k < .92) { cd = {}; cd[w < 0 ? from : w] = 21 + Math.floor(rnd() * 9); }
          return { playerId: 'sp' + p, name: names[p], deckId: d.id, deckName: d.name, eliminated: !won && w >= 0, life: won ? 2 + Math.floor(rnd() * 48) : k > .74 ? 4 + Math.floor(rnd() * 20) : -Math.floor(rnd() * 9), poison: !won && k >= .92 && k < .96 ? 10 : 0, cmdrTaken: cd };
        }) });
    }
    return out;
  }
  function enterSample() { sample = true; data = makeSample(); history.replaceState(null, '', '#/'); }
  function leaveSample() { sample = false; data = real; location.hash = '#/'; render(); status(); }

  /* ---------- start ---------- */
  function takeHash() { if (/^#\/?sample$/.test(location.hash)) enterSample(); }
  hub = new SH.Hub({
    key: HUB_KEY,
    read: function () { return real; },
    write: function (d) {
      store(d);
      tidy();
      if (!sample) { data = real; render(); }
    },
    onStatus: function () { status(); if (!sample && !hub.connected()) render(); }
  });
  window.addEventListener('hashchange', function () { takeHash(); render(); scrollTo(0, 0); });
  var wide = innerWidth;
  window.addEventListener('resize', function () { if (innerWidth !== wide) { wide = innerWidth; render(); } });
  takeHash();
  render();
  if (SH.configured()) hub.start(15000);
})();
