/* Makes the phone's back button close the open window (sheet or dialog) instead of leaving the page.
 * Each open window owns one browser history entry, numbered in history.state.windows. Pressing back removes an entry,
 * so the top window closes; closing a window any other way removes its entry. */
(function () {
  'use strict';
  var open = [], dropping = false;

  function depth() { return (history.state && history.state.windows) || 0; }
  function sync() {
    if (dropping) return;
    if (open.length < depth()) { dropping = true; history.go(open.length - depth()); return; }
    while (open.length > depth()) history.pushState({ windows: depth() + 1 }, '');
  }
  /* after a reload the windows are gone, so this entry no longer stands for one */
  if (depth()) history.replaceState(null, '');

  window.addEventListener('popstate', function () {
    if (dropping) dropping = false;
    else while (open.length > depth()) open.pop()();
    sync();
  });

  window.BackButton = {
    /* call when a window opens, with the function that closes it; call the returned function once it has closed */
    opened: function (close) {
      open.push(close);
      sync();
      return function () {
        var i = open.lastIndexOf(close);
        if (i >= 0) open.splice(i, 1);
        setTimeout(sync, 0);       // one window often closes to open the next, which can reuse the entry
      };
    },
    /* moving to another page from a window: reuse the window's entry. false means there is none, so navigate as usual */
    replace: function (hash) {
      if (!depth() || dropping) return false;
      history.replaceState(null, '', hash);
      return true;
    }
  };
})();
