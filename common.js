// Shared bits for the guest page and the host screen.
const BB = (() => {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const COLORS = ['#ff3d8b', '#ffe14d', '#3df5c0', '#9a86ff', '#fff6e6'];
  const OFFLINE = 'No connection. Check your signal and try again.';

  const ARROW = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.2 21 13.4h-5.4V21H8.4v-7.6H3z"/></svg>';

  const cfg = window.BB_CONFIG || {};
  const client = window.supabase && cfg.url
    ? window.supabase.createClient(cfg.url, cfg.key, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      })
    : null;

  // A random id that stays with this phone, so each person gets one hype per song.
  function deviceId() {
    let id = null;
    try { id = localStorage.getItem('bb-device'); } catch {}
    if (!id || !/^[A-Za-z0-9-]{8,64}$/.test(id)) {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      id = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      try { localStorage.setItem('bb-device', id); } catch {}
    }
    return id;
  }

  // Call one of the database functions. Always resolves to { ok, data }.
  async function rpc(name, args) {
    if (!client) return { ok: false, data: { error: OFFLINE } };
    try {
      const { data, error } = await client.rpc(name, args || {});
      if (error) return { ok: false, data: { error: OFFLINE } };
      if (data && data.error) return { ok: false, data };
      return { ok: true, data: data || {} };
    } catch {
      return { ok: false, data: { error: OFFLINE } };
    }
  }

  function el(tag, props, ...children) {
    const node = document.createElement(tag);
    if (props) Object.assign(node, props);
    for (const child of children) {
      if (child != null) node.append(child);
    }
    return node;
  }

  function toast(message, kind) {
    const box = document.getElementById('toasts');
    if (!box) return;
    const t = el('div', { className: 'toast' + (kind === 'oops' ? ' oops' : ''), textContent: message });
    box.append(t);
    setTimeout(() => t.classList.add('bye'), 2600);
    setTimeout(() => t.remove(), 2900);
  }

  function confetti(x, y, count = 16) {
    if (reduced) return;
    for (let i = 0; i < count; i++) {
      const bit = el('i', { className: 'bit' });
      bit.style.left = x + 'px';
      bit.style.top = y + 'px';
      bit.style.background = COLORS[i % COLORS.length];
      if (i % 3 === 0) bit.style.borderRadius = '50%';
      document.body.append(bit);
      const angle = Math.random() * Math.PI * 2;
      const reach = 50 + Math.random() * 90;
      const dx = Math.cos(angle) * reach;
      const dy = Math.sin(angle) * reach - 50;
      bit.animate(
        [
          { transform: 'translate(-50%, -50%) scale(1) rotate(0deg)', opacity: 1 },
          { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(1) rotate(${Math.random() * 540}deg)`, opacity: 1, offset: 0.7 },
          { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy + 60}px)) scale(.4) rotate(${Math.random() * 720}deg)`, opacity: 0 },
        ],
        { duration: 800 + Math.random() * 400, easing: 'cubic-bezier(.15, .8, .3, 1)' }
      ).onfinish = () => bit.remove();
    }
  }

  // Slide rows to their new places when the ranking changes.
  function flip(container, mutate) {
    const before = new Map();
    for (const child of container.children) before.set(child, child.getBoundingClientRect().top);
    mutate();
    if (reduced) return;
    for (const child of container.children) {
      const was = before.get(child);
      const now = child.getBoundingClientRect().top;
      if (was === undefined) {
        child.animate(
          [{ opacity: 0, transform: 'translateY(14px) scale(.94)' }, { opacity: 1, transform: 'none' }],
          { duration: 380, easing: 'cubic-bezier(.2, 1.4, .4, 1)' }
        );
      } else if (Math.abs(was - now) > 1) {
        child.animate(
          [{ transform: `translateY(${was - now}px)` }, { transform: 'none' }],
          { duration: 480, easing: 'cubic-bezier(.2, .9, .3, 1)' }
        );
      }
    }
  }

  // Keep a list of rows in step with the data: make new ones, update, reorder, drop the gone.
  function syncList(container, items, make) {
    const rows = container._rows || (container._rows = new Map());
    flip(container, () => {
      const seen = new Set();
      items.forEach((item, i) => {
        let row = rows.get(item.id);
        if (!row) {
          row = make(item);
          rows.set(item.id, row);
        }
        row.update(item, i);
        seen.add(item.id);
        if (container.children[i] !== row) container.insertBefore(row, container.children[i] || null);
      });
      for (const [id, row] of rows) {
        if (!seen.has(id)) {
          row.remove();
          rows.delete(id);
        }
      }
    });
  }

  // Live updates: the database pings every open page when the board changes, and the
  // page fetches the fresh list. A slow timer covers any ping that gets lost.
  // Returns a function that fetches right now. `extra` (optional) returns more arguments
  // for each fetch: the host screen uses it to send its token, which is what unlocks the notes.
  function connect(device, onState, extra) {
    const flag = document.getElementById('offline');
    let busy = false;
    let again = false;

    async function refresh() {
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      const res = await rpc('get_board', { p_device: device, ...(extra ? extra() : {}) });
      busy = false;
      if (flag) flag.hidden = res.ok;
      if (res.ok) onState(res.data);
      if (again) {
        again = false;
        refresh();
      }
    }

    refresh();
    if (client) {
      client
        .channel('board')
        .on('broadcast', { event: 'changed' }, () => setTimeout(refresh, Math.random() * 250))
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') refresh();
        });
    }
    setInterval(() => {
      if (!document.hidden) refresh();
    }, 15000);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refresh();
    });
    return refresh;
  }

  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  return { ARROW, deviceId, rpc, el, toast, confetti, syncList, connect, plural };
})();
