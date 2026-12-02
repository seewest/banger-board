// Host screen: the QR code, the live ranking, and the DJ's controls.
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
  const keybox = document.getElementById('keybox');
  const keyHelp = document.getElementById('key-help');
  const keyInput = document.getElementById('key');
  const keyGo = document.getElementById('key-go');

  let isHost = false;
  let claimed = true;   // has a host PIN been set yet?
  let latest = null;
  let token = '';
  try { token = localStorage.getItem('bb-host-token') || ''; } catch {}

  // ----- the QR code points at the guest page, which sits next to this one -----

  const guestUrl = new URL('.', location.href).href;
  document.getElementById('guest-url').textContent = guestUrl.replace(/^https?:\/\//, '').replace(/\/$/, '');
  (function drawQr() {
    const qr = qrcode(0, 'M');
    qr.addData(guestUrl);
    qr.make();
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
    const voteNum = el('b');
    const voteWord = el('span');
    const votes = el('div', { className: 'votes' }, voteNum, voteWord);

    const playedBtn = el('button', { className: 'btn btn-small btn-played', type: 'button', textContent: 'Played' });
    playedBtn.addEventListener('click', () => act('host_set_played', { p_id: id, p_played: true }));
    const removeBtn = el('button', { className: 'btn btn-small', type: 'button', textContent: 'Remove' });
    removeBtn.addEventListener('click', () => act('host_remove', { p_id: id }));
    const controls = el('div', { className: 'controls' }, playedBtn, removeBtn);

    const row = el('li', { className: 'song' }, rank, el('div', { className: 'song-info' }, title, artist, by), votes, controls);

    row.update = (r, i) => {
      row.dataset.rank = i + 1;
      rank.textContent = i + 1;
      title.textContent = r.title;
      artist.textContent = r.artist;
      artist.hidden = !r.artist;
      by.replaceChildren();
      if (r.by) by.append('from ', el('b', { textContent: r.by }));
      by.hidden = !r.by;
      voteNum.textContent = r.votes;
      voteWord.textContent = r.votes === 1 ? 'hype' : 'hypes';
      if (lastVotes !== null && r.votes > lastVotes) {
        votes.classList.remove('bump');
        void votes.offsetWidth;
        votes.classList.add('bump');
      }
      lastVotes = r.votes;
      controls.hidden = !isHost;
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
      back.hidden = !isHost;
    };
    return row;
  }

  function render() {
    resetBtn.hidden = !isHost;
    lockBtn.hidden = !isHost;
    keybox.hidden = isHost;
    if (!claimed) {
      keyHelp.replaceChildren(el('b', { textContent: 'Set your host PIN. ' }),
        'It unlocks the Played, Remove and Clear controls, here and on any other device. At least 6 characters.');
      keyInput.placeholder = 'Choose a host PIN';
      keyInput.autocomplete = 'new-password';
      keyGo.textContent = 'Set PIN';
    } else {
      keyHelp.textContent = 'Anyone can watch this screen. The host PIN unlocks the DJ controls.';
      keyInput.placeholder = 'Host PIN';
      keyInput.autocomplete = 'off';
      keyGo.textContent = 'Unlock controls';
    }
    if (!latest) return;
    const { queue, played } = latest;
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
    if (!res.ok) return;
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
    toast(claimed ? 'Controls unlocked.' : 'PIN set. You are the host!');
    claimed = true;
    isHost = true;
    render();
  });

  lockBtn.addEventListener('click', () => {
    token = '';
    try { localStorage.removeItem('bb-host-token'); } catch {}
    isHost = false;
    render();
    toast('Controls locked.');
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
    if (await act('host_reset')) toast('Fresh board. Let the requests roll in.');
  });

  // Party screen: hides the controls and goes full screen, for a TV or projector.
  function setParty(on) {
    document.body.classList.toggle('party', on);
    if (on) {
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
  });
})();
