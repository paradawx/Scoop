/* Scoop stats website: pages and charts. Read-only: games are added and deleted in the app. */
(function () {
  'use strict';
  var C = window.StatsCore, SH = window.ScoopHub;
  var DATA_KEY = 'scoop.site.data', HUB_KEY = 'scoop.site.hub', APP_HUB_KEY = 'scoop.hub.v1';
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var COLOR_NAMES = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green', C: 'Colourless' };
  var EXIT_NAMES = { life: 'Life hit zero', cmdr: 'Commander damage', poison: 'Poison', other: 'Conceded or other' };
  var EMPTY = { players: [], decks: [], games: [] };

  var data = readJson(DATA_KEY) || EMPTY, sample = false, hub = null;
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
    var d = a.wins - a.expected;
    return Math.abs(d) < 0.05 ? 'even' : (d > 0 ? '+' : '\u2212') + Math.abs(d).toFixed(1);
  }
  function table(name, cols, rows) {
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
      h('tbody', {}, rows.map(function (r) { return h('tr', {}, cols.map(function (c) { return h('td' + (c.num ? '.n' : ''), {}, c.cell(r)); })); }))));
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

  function playersPage(S) {
    return card('Players', 'Wins vs even share compares wins with an equal split of each table. Players with under ' + C.MIN_GAMES + ' games are listed last by win rate.', table('players', [
      { key: 'name', label: 'Player', sort: function (p) { return p.name; }, cell: function (p) { return [plink(p.key, p.name), p.guest ? h('span.sub', {}, 'Guest') : null]; } },
      { key: 'games', label: 'Games', num: 1, sort: function (p) { return p.games; }, cell: function (p) { return p.games; } },
      { key: 'wins', label: 'Wins', num: 1, sort: function (p) { return p.wins; }, cell: function (p) { return p.wins; } },
      { key: 'rate', label: 'Win rate', num: 1, sort: C.rate, cell: function (p) { return pct(C.rate(p)); } },
      { key: 'vs', label: 'Wins vs even share', num: 1, sort: function (p) { return p.wins - p.expected; }, cell: versus },
      { key: 'best', label: 'Best streak', num: 1, sort: function (p) { return p.best; }, cell: function (p) { return p.best; } },
      { key: 'cmdr', label: 'Commander damage dealt', num: 1, sort: function (p) { return p.cmdrDealt; }, cell: function (p) { return p.cmdrDealt; } },
      { key: 'last', label: 'Last game', num: 1, sort: function (p) { return p.last; }, cell: function (p) { return date(p.last); } }
    ], S.players), true);
  }
  function decksPage(S) {
    if (!S.decks.length) return card('Decks', null, h('p.muted', {}, 'No decks recorded in these games.'), true);
    return card('Decks', 'Decks with under ' + C.MIN_GAMES + ' games are listed last by win rate.', table('decks', [
      { key: 'name', label: 'Deck', sort: function (d) { return d.name; }, cell: function (d) { return [dlink(d.key, d.name), d.commander ? h('span.sub', {}, d.commander) : null]; } },
      { key: 'col', label: 'Colours', sort: function (d) { return (d.colors || []).join(''); }, cell: function (d) { return pips(d.colors); } },
      { key: 'pilot', label: 'Mostly played by', sort: function (d) { return topPilot(d).name; }, cell: function (d) { return topPilot(d).name; } },
      { key: 'games', label: 'Games', num: 1, sort: function (d) { return d.games; }, cell: function (d) { return d.games; } },
      { key: 'wins', label: 'Wins', num: 1, sort: function (d) { return d.wins; }, cell: function (d) { return d.wins; } },
      { key: 'rate', label: 'Win rate', num: 1, sort: C.rate, cell: function (d) { return pct(C.rate(d)); } },
      { key: 'vs', label: 'Wins vs even share', num: 1, sort: function (d) { return d.wins - d.expected; }, cell: versus },
      { key: 'last', label: 'Last game', num: 1, sort: function (d) { return d.last; }, cell: function (d) { return date(d.last); } }
    ], S.decks), true);
  }
  function vals(map) { return Object.keys(map).map(function (k) { return map[k]; }).sort(function (a, b) { return b.games - a.games || b.wins - a.wins; }); }
  function topPilot(d) { return vals(d.pilots)[0]; }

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
    var p = S.playerMap[key];
    if (!p) return missing('player');
    var row = S.h2h[key] || {}, foes = vals(row).filter(function (c) { return c.losses; }).sort(function (a, b) { return b.losses - a.losses || a.games - b.games; });
    return [h('a.back', { href: '#/players' }, 'All players'), h('div.head', {}, h('h1', {}, p.name)), layout(
      tiles([[pct(C.rate(p)), 'win rate'], [p.wins, 'wins in ' + n(p.games, 'game')], [versus(p), 'wins vs even share'], [p.best, 'best win streak'],
        foes.length ? [S.playerMap[foes[0].key].name, 'beats them most (' + foes[0].losses + ')'] : null, [p.cmdrDealt, 'commander damage dealt'], p.firstGames ? [p.firstWins + ' of ' + p.firstGames, 'won going first'] : null]),
      card('Latest results', 'Oldest to newest' + (p.runType === 'W' && p.run > 1 ? '. On a ' + p.run + '-win streak' : p.runType === 'L' && p.run > 2 ? '. ' + p.run + ' games since the last win' : ''), form(p.results)),
      p.games > 4 ? card('Win rate over time', null, rateLine(p)) : null,
      card('Decks played', null, vals(p.decks).length ? plain(['Deck', 'Games', 'Wins', 'Win rate'], vals(p.decks).map(function (d) { return [dlink(d.key, d.name), d.games, d.wins, pct(C.rate(d))]; })) : h('p.muted', {}, 'No decks recorded.')),
      card('Against each player', 'Games where both were at the table', plain(['Player', 'Games', p.name + ' won', 'They won'], rivalRows(S, row, function (k) { return S.playerMap[k].name; }, plink))),
      card('How they go out', null, exitBars(p.exits)))];
  }
  function deckPage(S, key) {
    var d = S.deckMap[key];
    if (!d) return missing('deck');
    var vs = rivalRows(S, d.versus, function (k) { return S.deckMap[k] && S.deckMap[k].name; }, dlink);
    return [h('a.back', { href: '#/decks' }, 'All decks'), h('div.head', {}, h('h1', {}, d.name), d.commander ? h('span', {}, d.commander) : null, pips(d.colors)), layout(
      tiles([[pct(C.rate(d)), 'win rate'], [d.wins, 'wins in ' + n(d.games, 'game')], [versus(d), 'wins vs even share'], [d.cmdrDealt, 'commander damage dealt'], [date(d.last), 'last game']]),
      card('Latest results', 'Oldest to newest', form(d.results)),
      d.games > 4 ? card('Win rate over time', null, rateLine(d)) : null,
      card('Who plays it', null, plain(['Player', 'Games', 'Wins', 'Win rate'], vals(d.pilots).map(function (p) { return [plink(p.key, p.name), p.games, p.wins, pct(C.rate(p))]; }))),
      vs.length ? card('Against other decks', 'Games where both were at the table', plain(['Deck', 'Games', 'This won', 'That won'], vs)) : null)];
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
      }))];
  }
  function missing(what) { return h('section.card', {}, h('h2', {}, 'No ' + what + ' to show'), h('p.muted', {}, 'It may have been deleted, or the filters above may be hiding it.')); }

  function joinPage(problem) {
    var err = h('p.err', { role: 'alert' }, problem || ''), input = h('input', { type: 'text', id: 'code', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'Paste the code or link' });
    var btn = h('button.btn.btn-primary', { type: 'submit' }, 'Open stats');
    return h('div.join', {}, h('h1', {}, 'Your group\'s Commander stats'),
      SH.configured() ? h('form.card', { onsubmit: function (e) { e.preventDefault(); btn.disabled = true; err.textContent = ''; open(input.value).then(function (m) { btn.disabled = false; if (m) err.textContent = m; }); } },
        h('label', { 'for': 'code' }, h('b', {}, 'Group code')), h('p.muted.small', { style: { margin: '2px 0 10px' } }, 'In the app, open the Stats tab, tap Invite, then copy the code.'), input, h('p', { style: { marginTop: '12px' } }, btn), err)
        : h('p.card', {}, 'Shared stats are not switched on yet. They start working once the database is connected.'),
      h('p', {}, h('button.btn', { type: 'button', onclick: function () { location.hash = '#/sample'; } }, 'Look around with sample data')));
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
    document.getElementById('group').textContent = sample ? 'Sample data' : hub && hub.connected() ? hub.groupName() : '';
    if (!sample && !(hub && hub.connected())) { main.replaceChildren(joinPage()); return; }
    var section = { player: 'players', deck: 'decks', game: 'games' }[r[0]] || r[0];
    kids.push(h('nav', { 'aria-label': 'Sections' }, NAV.map(function (x) { return h('a', { href: '#/' + x[0], 'aria-current': section === x[0] ? 'page' : null }, x[1]); })));
    if (sample) kids.push(h('div.note', {}, h('span', {}, 'These are made-up games, to show what the site does.'), h('button.btn', { type: 'button', onclick: leaveSample }, 'Leave sample')));
    if (!data.games.length) {
      kids.push(h('section.card', {}, h('h2', {}, 'No games yet'), h('p.muted', {}, 'Finish a game in the Scoop app while it is in this group and it shows up here.')));
    } else {
      if (r[0] !== 'game') kids.push(h('div.filters', {}, select('When', 'range', [['all', 'All time'], ['30d', 'Last 30 days'], ['90d', 'Last 90 days'], ['year', 'This year']]),
        select('Table size', 'size', [['any', 'Any'], ['2', '2 players'], ['3', '3 players'], ['4', '4 players'], ['5', '5 players'], ['6', '6 players']])));
      var S = C.build(data, filter);
      if (r[0] === 'game') kids.push(gamePage(r[1]));
      else if (!S.games.length) kids.push(h('section.card', {}, h('h2', {}, 'No games match'), h('p.muted', {}, 'Try a longer time or any table size.')));
      else kids.push(r[0] === 'players' ? playersPage(S) : r[0] === 'player' ? playerPage(S, r[1]) : r[0] === 'decks' ? decksPage(S) : r[0] === 'deck' ? deckPage(S, r[1]) : r[0] === 'rivals' ? rivalsPage(S) : r[0] === 'games' ? gamesPage(S) : overview(S));
    }
    if (!sample) kids.push(h('p.small.muted', { style: { marginTop: '28px' } }, h('button.btn', { type: 'button', onclick: function () { hub.leave(); data = EMPTY; try { localStorage.removeItem(DATA_KEY); } catch (e) { /* ignore */ } location.hash = '#/'; render(); } }, 'Switch group'), ' Nothing is deleted.'));
    main.replaceChildren.apply(main, [].concat.apply([], kids).filter(Boolean));
  }
  function status() {
    var t = { syncing: 'Updating\u2026', ok: 'Up to date', offline: 'Offline, showing the last download', denied: 'The shared store refused access', busy: 'Daily limit reached, showing the last download', error: 'Could not update' };
    document.getElementById('sync').textContent = !sample && hub && hub.connected() ? t[hub.status] || '' : '';
  }

  function open(code) {
    return hub.join(code).then(function (res) {
      if (res.ok) { render(); return ''; }
      return { code: 'That is not a full group code. Paste the whole code or link.', missing: 'No group uses that code.', offline: 'Could not reach the internet. Try again when you are connected.', server: 'The shared store did not answer. Try again in a minute.' }[res.reason];
    });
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
  function leaveSample() { sample = false; data = readJson(DATA_KEY) || EMPTY; location.hash = '#/'; render(); status(); }

  /* ---------- start ---------- */
  function takeHash() {
    if (/^#\/?sample$/.test(location.hash)) { enterSample(); return true; }
    var m = /^#(?:group|join)=(.+)$/.exec(location.hash);
    if (!m) return false;
    history.replaceState(null, '', '#/');          // keep the group code out of screenshots and history
    if (!SH.configured()) return false;
    sample = false;
    open(m[1]).then(function (msg) { if (msg && !hub.connected()) main.replaceChildren(joinPage(msg)); });
    return true;
  }
  hub = new SH.Hub({
    key: HUB_KEY, readOnly: true,
    read: function () { return sample ? readJson(DATA_KEY) || EMPTY : data; },
    write: function (d) {
      try { localStorage.setItem(DATA_KEY, JSON.stringify(d)); } catch (e) { /* storage unavailable */ }
      if (!sample) { data = d; render(); }
    },
    onStatus: function () { status(); }
  });
  window.addEventListener('hashchange', function () { takeHash(); render(); scrollTo(0, 0); });
  var wide = innerWidth;
  window.addEventListener('resize', function () { if (innerWidth !== wide) { wide = innerWidth; render(); } });
  var linked = takeHash();
  if (!linked && !hub.connected() && SH.configured()) {
    /* same browser as the app: use the group it is already in */
    var app = readJson(APP_HUB_KEY);
    if (app && app.pod) open(app.pod);
  }
  render();
  if (SH.configured()) hub.start(60000);
})();
