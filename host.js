// Host screen: the QR code, the live ranking, and the DJ's controls.
// The whole screen sits behind the host PIN: until it is entered, only the lock screen shows.
(() => {
  const { rpc, el, toast, syncList, connect, plural } = BB;

  const queueEl = document.getElementById('queue');
  const emptyEl = document.getElementById('empty');
  const statsEl = document.getElementById('stats');
  const playedWrap = document.getElementById('played-wrap');
  const playedEl = document.getElementById('played');
  const playedCount = document.getElementById('played-count');
  const resetBtn = document.getElementById('reset');
  const lockBtn = document.getElementById('lock');
  const openBtn = document.getElementById('open-toggle');
  const closedNotice = document.getElementById('closed-notice');
  const boardTitle = document.getElementById('board-title');
  const boardView = document.getElementById('board-view');
  const insights = document.getElementById('insights');
  const insightsBtn = document.getElementById('insights-btn');
  const gate = document.getElementById('gate');
  const board = document.getElementById('board');
  const keybox = document.getElementById('keybox');
  const keyTitle = document.getElementById('key-title');
  const keyHelp = document.getElementById('key-help');
  const keyInput = document.getElementById('key');
  const keyGo = document.getElementById('key-go');

  let isHost = false;
  let checked = false;  // have we heard back about the PIN yet?
  let claimed = true;   // has a host PIN been set yet?
  let latest = null;
  let token = '';
  try { token = localStorage.getItem('bb-host-token') || ''; } catch {}

  // ----- the QR code points at the guest page -----
  // On host.<site> the guest page is <site> itself; anywhere else it sits next to this page.

  const guestUrl = location.hostname.startsWith('host.')
    ? `${location.protocol}//${location.host.slice(5)}/`
    : new URL('.', location.href).href;
  document.getElementById('guest-link').href = guestUrl;
  document.getElementById('guest-url').textContent = guestUrl.replace(/^https?:\/\//, '').replace(/\/$/, '');
  const qr = qrcode(0, 'M');
  qr.addData(guestUrl);
  qr.make();
  (function drawQr() {
    const n = qr.getModuleCount();
    const quiet = 2;
    const size = n + quiet * 2;
    let d = '';
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        if (qr.isDark(y, x)) d += `M${x + quiet} ${y + quiet}h1v1h-1z`;
      }
    }
    document.getElementById('qr').innerHTML =
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges">` +
      `<rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#17102e"/></svg>`;
  })();

  // ----- downloads: a print-ready poster, or just the code -----

  const INK = '#17102e', CREAM = '#fff6e6', PINK = '#ff3d8b', YELLOW = '#ffe14d', MINT = '#3df5c0', VIOLET = '#9a86ff', MUTED = '#bdb3e6';
  const FONT = getComputedStyle(document.body).fontFamily;
  const MONO = 'ui-monospace, "SF Mono", Menlo, monospace';

  // Paint the code in whole-pixel squares so it prints sharp. Returns the size it used.
  function paintQr(ctx, x, y, maxSize, quiet) {
    const n = qr.getModuleCount();
    const cell = Math.floor(maxSize / (n + quiet * 2));
    const size = cell * (n + quiet * 2);
    const ox = x + Math.floor((maxSize - size) / 2);
    const oy = y + Math.floor((maxSize - size) / 2);
    ctx.fillStyle = '#fff';
    ctx.fillRect(ox, oy, size, size);
    ctx.fillStyle = INK;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (qr.isDark(r, c)) ctx.fillRect(ox + (c + quiet) * cell, oy + (r + quiet) * cell, cell, cell);
      }
    }
    return size;
  }

  function box(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // Chunky outlined lettering with a coloured drop, like the logo on screen.
  function word(ctx, text, x, y, fill, drop, size) {
    ctx.font = `900 ${size}px ${FONT}`;
    ctx.lineJoin = 'round';
    ctx.lineWidth = size * 0.14;
    const off = size * 0.08;
    ctx.strokeStyle = drop;
    ctx.fillStyle = drop;
    ctx.strokeText(text, x + off, y + off);
    ctx.fillText(text, x + off, y + off);
    ctx.strokeStyle = INK;
    ctx.strokeText(text, x, y);
    ctx.fillStyle = fill;
    ctx.fillText(text, x, y);
  }

  // The record from the logo, as an image the canvas can draw.
  function recordImage() {
    return new Promise((resolve) => {
      const svg = document.querySelector('.logo .record').cloneNode(true);
      svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      svg.setAttribute('width', '400');
      svg.setAttribute('height', '400');
      svg.removeAttribute('class');
      const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
      img.src = url;
    });
  }

  // A4-shaped sign (1240 x 1754): logo, "Scan to request", the code, the address.
  async function buildPoster() {
    const W = 1240, H = 1754;
    const canvas = el('canvas', { width: W, height: H });
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = INK;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(255, 255, 255, .07)';
    for (let y = 22; y < H; y += 44) {
      for (let x = 22; x < W; x += 44) {
        ctx.beginPath();
        ctx.arc(x, y, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Logo: the title overlaps the front of the record.
    const size = 150, disc = 330, midY = 290;
    ctx.font = `900 ${size}px ${FONT}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    const textW = Math.max(ctx.measureText('BANGER').width, ctx.measureText('BOARD').width);
    const left = (W - (disc * 0.54 + textW)) / 2;
    ctx.save();
    ctx.translate(W / 2, midY);
    ctx.rotate(-2.5 * Math.PI / 180);
    ctx.translate(-W / 2, -midY);
    const record = await recordImage();
    if (record) ctx.drawImage(record, left, midY - disc / 2, disc, disc);
    word(ctx, 'BANGER', left + disc * 0.54, midY - 10, YELLOW, PINK, size);
    word(ctx, 'BOARD', left + disc * 0.54, midY - 10 + size * 0.95, CREAM, VIOLET, size);
    ctx.restore();

    // The yellow sticker card.
    const cx = 150, cy = 520, cw = 940, ch = 1010;
    ctx.fillStyle = PINK;
    box(ctx, cx + 20, cy + 20, cw, ch, 64);
    ctx.fill();
    ctx.fillStyle = YELLOW;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 10;
    box(ctx, cx, cy, cw, ch, 64);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = INK;
    ctx.textAlign = 'center';
    ctx.font = `900 100px ${FONT}`;
    ctx.fillText('Scan to request', W / 2, cy + 132);
    ctx.font = `800 44px ${FONT}`;
    ctx.fillText('Pick a song. Hype your favourites.', W / 2, cy + 198);

    const panel = 640, px = (W - panel) / 2, py = cy + 240;
    ctx.fillStyle = '#fff';
    ctx.lineWidth = 8;
    box(ctx, px, py, panel, panel, 40);
    ctx.fill();
    ctx.stroke();
    paintQr(ctx, px + 28, py + 28, panel - 56, 1);

    const address = guestUrl.replace(/^https?:\/\//, '').replace(/\/$/, '');
    ctx.font = `700 46px ${MONO}`;
    const aw = ctx.measureText(address).width + 64;
    ctx.fillStyle = INK;
    box(ctx, (W - aw) / 2, py + panel + 26, aw, 78, 22);
    ctx.fill();
    ctx.fillStyle = CREAM;
    ctx.textBaseline = 'middle';
    ctx.fillText(address, W / 2, py + panel + 26 + 41);
    ctx.textBaseline = 'alphabetic';

    // Tagline, with the middle part in mint.
    ctx.font = `800 62px ${FONT}`;
    ctx.textAlign = 'left';
    const parts = [['Request it. ', MUTED], ['Hype it. ', MINT], ['Hear it.', MUTED]];
    let tx = (W - parts.reduce((sum, [t]) => sum + ctx.measureText(t).width, 0)) / 2;
    for (const [t, colour] of parts) {
      ctx.fillStyle = colour;
      ctx.fillText(t, tx, 1650);
      tx += ctx.measureText(t).width;
    }
    ctx.textAlign = 'center';
    ctx.font = `700 36px ${FONT}`;
    ctx.fillStyle = 'rgba(189, 179, 230, .75)';
    ctx.fillText('Works on any phone. No app, no sign-up.', W / 2, 1712);
    return canvas;
  }

  // Just the code on white, with the full blank margin scanners expect.
  function buildQrOnly() {
    const n = qr.getModuleCount();
    const cell = Math.floor(1200 / (n + 8));
    const size = cell * (n + 8);
    const canvas = el('canvas', { width: size, height: size });
    paintQr(canvas.getContext('2d'), 0, 0, size, 4);
    return canvas;
  }

  function saveImage(canvas, name) {
    canvas.toBlob((blob) => {
      if (!blob) return toast('Could not make the image.', 'oops');
      const url = URL.createObjectURL(blob);
      const link = el('a', { href: url, download: name });
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
      toast('Saved to your downloads.');
    }, 'image/png');
  }

  document.getElementById('dl-poster').addEventListener('click', async () => saveImage(await buildPoster(), 'banger-board-poster.png'));
  document.getElementById('dl-qr').addEventListener('click', () => saveImage(buildQrOnly(), 'banger-board-qr.png'));
  window.BBHost = { buildPoster, buildQrOnly }; // handy for checking the images without downloading

  // ----- host actions -----

  async function act(name, args) {
    const res = await rpc(name, { p_token: token, ...(args || {}) });
    if (!res.ok) {
      toast(res.data.error || 'That did not work.', 'oops');
      if (res.data.error === 'Host only.') checkHost();
    }
    refresh();
    return res.ok;
  }

  function makeRow(first) {
    const id = first.id;
    let lastVotes = null;
    const rank = el('div', { className: 'rank' });
    const title = el('div', { className: 'song-title' });
    const artist = el('div', { className: 'song-artist' });
    const by = el('div', { className: 'song-by' });
    const notes = el('div', { className: 'song-notes' });
    const voteNum = el('b');
    const voteWord = el('span');
    const votes = el('div', { className: 'votes' }, voteNum, voteWord);

    const playedBtn = el('button', { className: 'btn btn-small btn-played', type: 'button', textContent: 'Played' });
    playedBtn.addEventListener('click', () => act('host_set_played', { p_id: id, p_played: true }));
    const removeBtn = el('button', { className: 'btn btn-small', type: 'button', textContent: 'Remove' });
    removeBtn.addEventListener('click', () => act('host_remove', { p_id: id }));
    const controls = el('div', { className: 'controls' }, playedBtn, removeBtn);

    const row = el('li', { className: 'song' }, rank, el('div', { className: 'song-info' }, title, artist, by, notes), votes, controls);

    row.update = (r, i) => {
      row.dataset.rank = i + 1;
      rank.textContent = i + 1;
      title.textContent = r.title;
      artist.textContent = r.artist;
      artist.hidden = !r.artist;
      by.replaceChildren();
      if (r.by) by.append('from ', el('b', { textContent: r.by }));
      by.hidden = !r.by;
      // Notes guests left for the DJ. Guests never see each other's.
      const list = r.notes || [];
      notes.replaceChildren(...list.map((n) =>
        el('div', { className: 'song-note' }, el('b', { textContent: (n.by || 'Note') + ': ' }), n.note)));
      notes.hidden = list.length === 0;
      voteNum.textContent = r.votes;
      voteWord.textContent = r.votes === 1 ? 'hype' : 'hypes';
      if (lastVotes !== null && r.votes > lastVotes) {
        votes.classList.remove('bump');
        void votes.offsetWidth;
        votes.classList.add('bump');
      }
      lastVotes = r.votes;
      playedBtn.setAttribute('aria-label', `Mark ${r.title} as played`);
      removeBtn.setAttribute('aria-label', `Remove ${r.title}`);
    };
    return row;
  }

  function makePlayed(first) {
    const id = first.id;
    const text = el('span');
    const back = el('button', { className: 'link', type: 'button', textContent: 'Put back' });
    back.addEventListener('click', () => act('host_set_played', { p_id: id, p_played: false }));
    const row = el('li', null, text, back);
    row.update = (r) => {
      text.replaceChildren(el('b', { textContent: r.title }), r.artist ? ' · ' + r.artist : '', ` · ${plural(r.votes, 'hype')}`);
    };
    return row;
  }

  function render() {
    gate.hidden = isHost || !checked;
    board.hidden = !isHost;
    if (!claimed) {
      keyTitle.textContent = 'Set your host PIN';
      keyHelp.textContent = 'It locks this screen and the DJ controls, here and on any other device. At least 6 characters.';
      keyInput.placeholder = 'Choose a host PIN';
      keyInput.autocomplete = 'new-password';
      keyGo.textContent = 'Set PIN';
    } else {
      keyTitle.textContent = 'Host screen';
      keyHelp.textContent = 'This screen is for the DJ. Enter the host PIN to open it.';
      keyInput.placeholder = 'Host PIN';
      keyInput.autocomplete = 'off';
      keyGo.textContent = 'Unlock';
    }
    if (!isHost) {
      // Nothing from the board stays on the page behind the lock.
      syncList(queueEl, [], makeRow);
      syncList(playedEl, [], makePlayed);
      return;
    }
    if (!latest) return;
    const { queue, played } = latest;
    const open = latest.open !== false;
    openBtn.textContent = open ? 'Requests on' : 'Requests off';
    openBtn.classList.toggle('is-off', !open);
    openBtn.setAttribute('aria-pressed', open ? 'true' : 'false');
    closedNotice.hidden = open;
    syncList(queueEl, queue, makeRow);
    emptyEl.hidden = queue.length > 0;
    const hypes = queue.reduce((sum, r) => sum + r.votes, 0);
    statsEl.replaceChildren(
      el('b', { textContent: queue.length }), ` ${queue.length === 1 ? 'song' : 'songs'} · `,
      el('b', { textContent: hypes }), ` ${hypes === 1 ? 'hype' : 'hypes'}`
    );
    syncList(playedEl, played, makePlayed);
    playedWrap.hidden = played.length === 0;
    playedCount.textContent = played.length;
  }

  // Is this screen unlocked, and has anyone set a PIN yet?
  async function checkHost() {
    const res = await rpc('host_status', { p_token: token });
    if (!res.ok) {
      setTimeout(checkHost, 4000); // no signal yet: keep trying
      return;
    }
    checked = true;
    claimed = res.data.claimed;
    isHost = res.data.host;
    render();
  }

  keybox.addEventListener('submit', async (event) => {
    event.preventDefault();
    const pin = keyInput.value;
    if (!pin) return;
    keyGo.disabled = true;
    const res = await rpc(claimed ? 'host_login' : 'host_claim', { p_pin: pin });
    keyGo.disabled = false;
    if (!res.ok) {
      toast(res.data.error || 'That did not work.', 'oops');
      checkHost();
      return;
    }
    token = res.data.token;
    try { localStorage.setItem('bb-host-token', token); } catch {}
    keyInput.value = '';
    toast(claimed ? 'Unlocked. Hello, DJ.' : 'PIN set. You are the host!');
    claimed = true;
    isHost = true;
    render();
    refresh(); // fetch again with the token, which brings the notes
  });

  lockBtn.addEventListener('click', () => {
    token = '';
    try { localStorage.removeItem('bb-host-token'); } catch {}
    isHost = false;
    showInsights(false);
    render();
    toast('Screen locked.');
  });

  // The on/off switch: off means guests cannot request or hype.
  openBtn.addEventListener('click', async () => {
    if (!latest) return;
    const turnOn = latest.open === false;
    openBtn.disabled = true;
    const ok = await act('host_set_open', { p_open: turnOn });
    openBtn.disabled = false;
    if (ok) toast(turnOn ? 'Requests are on. Let them roll in.' : 'Requests are off.');
  });

  // ----- popular tracks: what got the most hype over a time frame -----

  const rangesEl = document.getElementById('ranges');
  const totalsEl = document.getElementById('insight-totals');
  const tracksEl = document.getElementById('insight-tracks');
  const artistsEl = document.getElementById('insight-artists');
  const insightEmpty = document.getElementById('insight-empty');
  const insightLists = document.getElementById('insight-lists');
  let insightsOn = false;
  let days = 7;          // null means all time
  let asked = 0;         // so a slow answer for an old time frame is ignored

  function chartRow(i, name, sub, hypes, most) {
    const bar = el('i', { className: 'bar' });
    bar.style.width = Math.max(4, Math.round((hypes / most) * 100)) + '%';
    return el('li', { className: 'chart-row' },
      el('div', { className: 'rank', textContent: i + 1 }),
      el('div', { className: 'chart-info' },
        el('div', { className: 'song-title', textContent: name }),
        sub ? el('div', { className: 'chart-sub', textContent: sub }) : null,
        bar),
      el('div', { className: 'votes' }, el('b', { textContent: hypes }), el('span', { textContent: hypes === 1 ? 'hype' : 'hypes' })));
  }

  function renderInsights(data) {
    const t = data.totals;
    const tiles = [[t.hypes, t.hypes === 1 ? 'hype' : 'hypes'], [t.requests, t.requests === 1 ? 'request' : 'requests'],
      [t.songs, t.songs === 1 ? 'different song' : 'different songs'], [t.played, 'played'], [t.guests, t.guests === 1 ? 'phone' : 'phones']];
    totalsEl.replaceChildren(...tiles.map(([n, label]) => el('div', { className: 'tile' }, el('b', { textContent: n }), el('span', { textContent: label }))));
    const none = data.tracks.length === 0;
    insightEmpty.hidden = !none;
    insightLists.hidden = none;
    const mostTrack = none ? 1 : data.tracks[0].hypes;
    tracksEl.replaceChildren(...data.tracks.map((s, i) => {
      const bits = [];
      if (s.artist) bits.push(s.artist);
      if (s.times > 1) bits.push(`on the board ${s.times} times`);
      if (s.played > 0) bits.push(s.played === 1 ? 'played' : `played ${s.played} times`);
      return chartRow(i, s.title, bits.join(' · '), s.hypes, mostTrack);
    }));
    const mostArtist = data.artists.length ? data.artists[0].hypes : 1;
    artistsEl.replaceChildren(...data.artists.map((a, i) => chartRow(i, a.artist, plural(a.songs, 'song'), a.hypes, mostArtist)));
    artistsEl.previousElementSibling.hidden = data.artists.length === 0;
  }

  async function loadInsights() {
    const mine = ++asked;
    const res = await rpc('host_stats', { p_token: token, p_days: days });
    if (mine !== asked || !insightsOn) return;
    if (!res.ok) {
      toast(res.data.error || 'Could not load the numbers.', 'oops');
      if (res.data.error === 'Host only.') checkHost();
      return;
    }
    renderInsights(res.data);
  }

  function showInsights(on) {
    insightsOn = on;
    insights.hidden = !on;
    boardView.hidden = on;
    statsEl.hidden = on;
    boardTitle.textContent = on ? 'Popular tracks' : 'Up next';
    insightsBtn.textContent = on ? 'Back to the board' : 'Popular tracks';
    for (const b of rangesEl.children) b.setAttribute('aria-pressed', String((b.dataset.days || null) == days));
    if (on) loadInsights();
  }
  insightsBtn.addEventListener('click', () => showInsights(!insightsOn));
  rangesEl.addEventListener('click', (event) => {
    const b = event.target.closest('.range');
    if (!b) return;
    days = b.dataset.days ? Number(b.dataset.days) : null;
    showInsights(true);
  });

  // Clearing wipes the night, so ask twice.
  let armed = null;
  resetBtn.addEventListener('click', async () => {
    if (!armed) {
      resetBtn.textContent = 'Really clear everything?';
      armed = setTimeout(() => {
        armed = null;
        resetBtn.textContent = 'Clear the board';
      }, 3500);
      return;
    }
    clearTimeout(armed);
    armed = null;
    resetBtn.textContent = 'Clear the board';
    if (await act('host_reset')) toast('Fresh board. Tonight still counts in Popular tracks.');
  });

  // Party screen: hides the controls and goes full screen, for a TV or projector.
  function setParty(on) {
    document.body.classList.toggle('party', on);
    if (on) {
      showInsights(false);
      const go = document.documentElement.requestFullscreen;
      if (go) go.call(document.documentElement).catch(() => {});
    } else if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
  }
  document.getElementById('party').addEventListener('click', () => setParty(true));
  document.getElementById('party-exit').addEventListener('click', () => setParty(false));
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement) document.body.classList.remove('party');
  });

  render();
  checkHost();
  const refresh = connect('', (state) => {
    latest = state;
    render();
    if (insightsOn) loadInsights(); // keep the numbers live while they are on screen
  }, () => ({ p_token: token }));
})();
