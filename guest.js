// Guest page: ask for a song, hype the ones you want.
(() => {
  const { ARROW, deviceId, rpc, el, toast, confetti, syncList, connect, plural } = BB;
  const device = deviceId();

  const form = document.getElementById('request-form');
  const requestCard = document.getElementById('request-card');
  const closedCard = document.getElementById('closed');
  const queueEl = document.getElementById('queue');
  const emptyEl = document.getElementById('empty');
  const hintEl = document.getElementById('hint');
  const countEl = document.getElementById('count');
  const playedWrap = document.getElementById('played-wrap');
  const playedEl = document.getElementById('played');
  const playedCount = document.getElementById('played-count');

  let latest = null;            // last state from the server
  const hyped = new Set();      // hypes sent but not yet confirmed, so the tap feels instant
  let flashId = null;           // row to highlight on the next update

  // Remember the name between requests.
  try { form.elements.by.value = localStorage.getItem('bb-name') || ''; } catch {}

  function makeRow(first) {
    const id = first.id;
    const rank = el('div', { className: 'rank' });
    const badge = el('div', { className: 'badge', textContent: 'Top banger' });
    const title = el('div', { className: 'song-title' });
    const artist = el('div', { className: 'song-artist' });
    const by = el('div', { className: 'song-by' });
    const note = el('div', { className: 'song-note' });
    const count = el('span', { className: 'hype-count' });
    const label = el('span', { className: 'hype-label' });
    const button = el('button', { className: 'hype', type: 'button' });
    button.innerHTML = ARROW;
    button.append(count, label);
    button.addEventListener('click', () => hype(id, button));

    const row = el('li', { className: 'song' }, rank, el('div', { className: 'song-info' }, badge, title, artist, by, note), button);

    row.update = (r, i) => {
      const voted = r.voted || hyped.has(r.id);
      const votes = r.votes + (hyped.has(r.id) && !r.voted ? 1 : 0);
      row.dataset.rank = i + 1;
      rank.textContent = i + 1;
      badge.hidden = !(i === 0 && votes > 1);
      title.textContent = r.title;
      artist.textContent = r.artist;
      artist.hidden = !r.artist;
      by.replaceChildren();
      if (r.mine) by.append(el('b', { textContent: 'Your pick' }));
      else if (r.by) by.append('from ', el('b', { textContent: r.by }));
      by.hidden = !r.mine && !r.by;
      // Only you and the DJ see your note.
      note.replaceChildren();
      if (r.note) note.append(el('b', { textContent: 'Your note to the DJ: ' }), r.note);
      note.hidden = !r.note;
      count.textContent = votes;
      label.textContent = voted ? 'Hyped' : 'Hype';
      button.setAttribute('aria-pressed', voted ? 'true' : 'false');
      button.setAttribute('aria-label', `${voted ? 'Hyped' : 'Hype'} ${r.title}, ${plural(votes, 'hype')}`);
      if (flashId === r.id) {
        flashId = null;
        row.classList.remove('flash');
        void row.offsetWidth;
        row.classList.add('flash');
        setTimeout(() => row.scrollIntoView({ behavior: 'smooth', block: 'center' }), 60);
      }
    };
    return row;
  }

  function makePlayed() {
    const row = el('li');
    row.update = (r) => {
      row.replaceChildren(el('b', { textContent: r.title }), r.artist ? ' · ' + r.artist : '');
    };
    return row;
  }

  function render() {
    if (!latest) return;
    const { queue, played } = latest;
    // The DJ can switch the board off: no requests and no hypes until it is back on.
    const open = latest.open !== false;
    requestCard.hidden = !open;
    closedCard.hidden = open;
    document.body.classList.toggle('closed', !open);
    for (const r of queue) if (r.voted) hyped.delete(r.id); // server caught up
    syncList(queueEl, queue, makeRow);
    emptyEl.hidden = queue.length > 0;
    hintEl.hidden = queue.length === 0 || !open;
    countEl.hidden = queue.length === 0;
    countEl.textContent = plural(queue.length, 'song');
    syncList(playedEl, played, makePlayed);
    playedWrap.hidden = played.length === 0;
    playedCount.textContent = played.length;
  }

  async function hype(id, button) {
    const current = latest && latest.queue.find((r) => r.id === id);
    if (!current || current.voted || hyped.has(id)) return;
    if (latest.open === false) return toast('Requests are closed right now.', 'oops');
    hyped.add(id);
    const box = button.getBoundingClientRect();
    confetti(box.left + box.width / 2, box.top + box.height / 2);
    button.classList.remove('pop');
    void button.offsetWidth;
    button.classList.add('pop');
    render();
    const res = await rpc('hype', { p_device: device, p_id: id });
    if (!res.ok) {
      hyped.delete(id);
      render();
      toast(res.data.error || 'That hype did not land. Try again.', 'oops');
      if (res.data.closed) refresh();
    }
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const title = form.elements.title.value.trim();
    const artist = form.elements.artist.value.trim();
    const by = form.elements.by.value.trim();
    const note = form.elements.note.value.trim();
    if (!title) {
      toast('Give us a song title!', 'oops');
      form.elements.title.focus();
      return;
    }
    const submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    const res = await rpc('request_song', { p_device: device, p_title: title, p_artist: artist, p_by: by, p_note: note });
    submit.disabled = false;

    if (!res.ok) {
      toast(res.data.error || 'That did not work. Try again.', 'oops');
      if (res.data.closed) refresh();
      return;
    }
    try { localStorage.setItem('bb-name', by); } catch {}
    form.elements.title.value = '';
    form.elements.artist.value = '';
    form.elements.note.value = '';
    document.activeElement && document.activeElement.blur();
    flashId = res.data.id;
    const box = submit.getBoundingClientRect();
    if (res.data.duplicate) {
      const passed = res.data.noted ? ' Your note is with the DJ.' : '';
      toast((res.data.added
        ? 'Great minds! Already on the board, so we added your hype.'
        : 'Already on the board, and you already hyped it.') + passed);
    } else {
      confetti(box.left + box.width / 2, box.top, 26);
      toast('Request in! Now go rally some hype.');
    }
    refresh();
  });

  const refresh = connect(device, (state) => {
    latest = state;
    render();
  });
})();
