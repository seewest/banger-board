-- Song requests with upvote-only voting.
-- The tables are locked (row level security on, no policies). The pages only
-- ever talk to the functions at the bottom, which enforce the rules.
-- Run this once in a new Supabase project's SQL editor to recreate the backend.

create extension if not exists pgcrypto with schema extensions;

create schema if not exists app_private;
revoke all on schema app_private from public, anon, authenticated;

create table public.requests (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 80),
  artist text not null default '' check (char_length(artist) <= 60),
  requested_by text not null default '' check (char_length(requested_by) <= 24),
  song_key text not null,
  owner text not null,
  created_at timestamptz not null default now(),
  played_at timestamptz,
  cleared_at timestamptz  -- set by "Clear the board": off the board, but kept for Popular tracks
);
-- One open entry per song: asking again becomes a hype instead.
create unique index requests_open_song on public.requests (song_key) where played_at is null and cleared_at is null;
create index requests_owner on public.requests (owner);

create table public.votes (
  request_id uuid not null references public.requests (id) on delete cascade,
  device text not null,
  created_at timestamptz not null default now(),
  primary key (request_id, device)
);
create index votes_created_at on public.votes (created_at);

-- A note for the DJ ("it's Sam's birthday", "before midnight please").
-- One per phone per song. Only the host screen can read them all.
create table public.request_notes (
  request_id uuid not null references public.requests (id) on delete cascade,
  device text not null,
  note text not null check (char_length(note) between 1 and 140),
  requested_by text not null default '' check (char_length(requested_by) <= 24),
  created_at timestamptz not null default now(),
  primary key (request_id, device)
);

create table public.host_settings (
  id boolean primary key default true check (id),
  pin_hash text not null,
  open boolean not null default true,  -- the on/off switch: off means no requests and no hypes
  created_at timestamptz not null default now()
);

create table public.host_sessions (
  token_hash text primary key,
  created_at timestamptz not null default now()
);

create table public.host_login_failures (
  at timestamptz not null default now()
);

alter table public.requests enable row level security;
alter table public.votes enable row level security;
alter table public.request_notes enable row level security;
alter table public.host_settings enable row level security;
alter table public.host_sessions enable row level security;
alter table public.host_login_failures enable row level security;
revoke all on public.requests, public.votes, public.request_notes, public.host_settings, public.host_sessions, public.host_login_failures from anon, authenticated;

-- ---------- helpers (not reachable from the web) ----------

create function app_private.clean_text(p text, p_max int)
returns text language sql immutable set search_path = '' as $$
  select left(btrim(regexp_replace(regexp_replace(coalesce(p, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g')), p_max)
$$;

-- "Mr. Brightside" and "mr brightside" are the same song. Accents, spaces and punctuation are ignored.
create function app_private.song_key(p_title text, p_artist text)
returns text language sql immutable set search_path = '' as $$
  select regexp_replace(
    lower(normalize(p_title || '|' || p_artist, NFKD)),
    '[\s[:punct:]̀-ͯ‘’“”…–—]', '', 'g')
$$;

-- Tell every open page that the board changed.
create function app_private.ping()
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform realtime.send(jsonb_build_object('at', extract(epoch from clock_timestamp())), 'changed', 'board', false);
exception when others then
  null; -- pages also refresh on a timer, so a missed ping is not a problem
end $$;

create function app_private.new_session()
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_token text := encode(extensions.gen_random_bytes(32), 'hex');
begin
  delete from public.host_sessions where created_at < now() - interval '30 days';
  insert into public.host_sessions (token_hash) values (encode(extensions.digest(v_token, 'sha256'), 'hex'));
  return v_token;
end $$;

create function app_private.is_host(p_token text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.host_sessions
    where token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex')
      and created_at > now() - interval '30 days')
$$;

-- Is the board switched on?
create function app_private.is_open()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select open from public.host_settings), true)
$$;

-- ---------- what guests can do ----------

-- Guests get their own note back ('note'). The full list ('notes') needs the host token.
create function public.get_board(p_device text default '', p_token text default '')
returns jsonb language sql stable security definer set search_path = '' as $$
  with h as (select app_private.is_host(p_token) as ok),
  r as (
    select q.id, q.title, q.artist, q.requested_by, q.created_at, q.played_at,
      (select count(*) from public.votes v where v.request_id = q.id) as votes,
      exists (select 1 from public.votes v where v.request_id = q.id and v.device = p_device) as voted,
      q.owner = p_device as mine,
      coalesce((select n.note from public.request_notes n where n.request_id = q.id and n.device = p_device), '') as note,
      case when (select ok from h) then coalesce((
        select jsonb_agg(jsonb_build_object('note', n.note, 'by', n.requested_by) order by n.created_at)
        from public.request_notes n where n.request_id = q.id), '[]'::jsonb)
      else '[]'::jsonb end as notes
    from public.requests q
    where q.cleared_at is null
  )
  select jsonb_build_object(
    'open', app_private.is_open(),
    'queue', coalesce((
      select jsonb_agg(jsonb_build_object('id', id, 'title', title, 'artist', artist, 'by', requested_by,
        'votes', votes, 'voted', voted, 'mine', mine, 'note', note, 'notes', notes) order by votes desc, created_at asc)
      from r where played_at is null), '[]'::jsonb),
    'played', coalesce((
      select jsonb_agg(jsonb_build_object('id', id, 'title', title, 'artist', artist, 'by', requested_by,
        'votes', votes, 'voted', voted, 'mine', mine, 'note', note, 'notes', notes) order by played_at desc)
      from r where played_at is not null), '[]'::jsonb)
  )
$$;

-- Ask for a song. If it is already on the board, it becomes a hype instead.
create function public.request_song(p_device text, p_title text, p_artist text default '', p_by text default '', p_note text default '')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_title text := app_private.clean_text(p_title, 80);
  v_artist text := app_private.clean_text(p_artist, 60);
  v_by text := app_private.clean_text(p_by, 24);
  v_note text := app_private.clean_text(p_note, 140);
  v_key text;
  v_id uuid;
  v_n int;
  v_last timestamptz;
begin
  if p_device is null or p_device !~ '^[A-Za-z0-9-]{8,64}$' then
    return jsonb_build_object('error', 'Refresh the page and try again.');
  end if;
  if not app_private.is_open() then
    return jsonb_build_object('error', 'Requests are closed right now.', 'closed', true);
  end if;
  if v_title = '' then
    return jsonb_build_object('error', 'Give us a song title!');
  end if;
  v_key := app_private.song_key(v_title, v_artist);

  select id into v_id from public.requests where song_key = v_key and played_at is null and cleared_at is null;
  if found then
    insert into public.votes (request_id, device) values (v_id, p_device) on conflict do nothing;
    get diagnostics v_n = row_count;
    if v_note <> '' then
      insert into public.request_notes (request_id, device, note, requested_by) values (v_id, p_device, v_note, v_by)
      on conflict (request_id, device) do update set note = excluded.note, requested_by = excluded.requested_by, created_at = now();
    end if;
    if v_n > 0 or v_note <> '' then perform app_private.ping(); end if;
    return jsonb_build_object('id', v_id, 'duplicate', true, 'added', v_n > 0, 'noted', v_note <> '');
  end if;

  select max(created_at) into v_last from public.requests where owner = p_device;
  if v_last is not null and v_last > now() - interval '10 seconds' then
    return jsonb_build_object('error', format('Easy, tiger. Try again in %ss.',
      greatest(1, ceil(10 - extract(epoch from (now() - v_last)))::int)));
  end if;
  if (select count(*) from public.requests where owner = p_device and played_at is null and cleared_at is null) >= 8 then
    return jsonb_build_object('error', 'You have plenty in the queue already. Go hype some!');
  end if;
  if (select count(*) from public.requests where played_at is null and cleared_at is null) >= 400 then
    return jsonb_build_object('error', 'The board is full! Hype what is already on it.');
  end if;

  begin
    insert into public.requests (title, artist, requested_by, song_key, owner)
    values (v_title, v_artist, v_by, v_key, p_device)
    returning id into v_id;
  exception when unique_violation then
    -- two people asked for the same song in the same instant
    select id into v_id from public.requests where song_key = v_key and played_at is null and cleared_at is null;
    insert into public.votes (request_id, device) values (v_id, p_device) on conflict do nothing;
    if v_note <> '' then
      insert into public.request_notes (request_id, device, note, requested_by) values (v_id, p_device, v_note, v_by)
      on conflict (request_id, device) do update set note = excluded.note, requested_by = excluded.requested_by, created_at = now();
    end if;
    perform app_private.ping();
    return jsonb_build_object('id', v_id, 'duplicate', true, 'added', true, 'noted', v_note <> '');
  end;

  insert into public.votes (request_id, device) values (v_id, p_device); -- your own request starts with your hype
  if v_note <> '' then
    insert into public.request_notes (request_id, device, note, requested_by) values (v_id, p_device, v_note, v_by);
  end if;
  perform app_private.ping();
  return jsonb_build_object('id', v_id);
end $$;

-- Hype (upvote). One per device per song. There is no downvote and no take-back.
create function public.hype(p_device text, p_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_n int;
begin
  if p_device is null or p_device !~ '^[A-Za-z0-9-]{8,64}$' then
    return jsonb_build_object('error', 'Refresh the page and try again.');
  end if;
  if not app_private.is_open() then
    return jsonb_build_object('error', 'Requests are closed right now.', 'closed', true);
  end if;
  if not exists (select 1 from public.requests where id = p_id and played_at is null and cleared_at is null) then
    return jsonb_build_object('error', 'That one has left the building.');
  end if;
  insert into public.votes (request_id, device) values (p_id, p_device) on conflict do nothing;
  get diagnostics v_n = row_count;
  if v_n > 0 then perform app_private.ping(); end if;
  return jsonb_build_object('ok', true);
end $$;

-- ---------- host ----------

create function public.host_status(p_token text default '')
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'claimed', exists (select 1 from public.host_settings),
    'host', app_private.is_host(p_token))
$$;

-- First visit: whoever sets the PIN is the host.
-- Forgot it? Run "delete from public.host_settings; delete from public.host_sessions;" and set a new one.
create function public.host_claim(p_pin text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_n int;
begin
  if p_pin is null or char_length(p_pin) < 6 or char_length(p_pin) > 72 then
    return jsonb_build_object('error', 'Use at least 6 characters.');
  end if;
  insert into public.host_settings (pin_hash)
  values (extensions.crypt(p_pin, extensions.gen_salt('bf', 10)))
  on conflict do nothing;
  get diagnostics v_n = row_count;
  if v_n = 0 then
    return jsonb_build_object('error', 'A host PIN is already set.');
  end if;
  return jsonb_build_object('token', app_private.new_session());
end $$;

create function public.host_login(p_pin text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_hash text;
begin
  delete from public.host_login_failures where at < now() - interval '10 minutes';
  if (select count(*) from public.host_login_failures) >= 8 then
    return jsonb_build_object('error', 'Too many wrong tries. Wait ten minutes.');
  end if;
  select pin_hash into v_hash from public.host_settings;
  if v_hash is null then
    return jsonb_build_object('error', 'No host PIN has been set yet.');
  end if;
  if p_pin is not null and char_length(p_pin) <= 72 and extensions.crypt(p_pin, v_hash) = v_hash then
    return jsonb_build_object('token', app_private.new_session());
  end if;
  insert into public.host_login_failures default values;
  return jsonb_build_object('error', 'That PIN did not match.');
end $$;

create function public.host_set_played(p_token text, p_id uuid, p_played boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not app_private.is_host(p_token) then
    return jsonb_build_object('error', 'Host only.');
  end if;
  begin
    update public.requests set played_at = case when p_played then now() else null end
    where id = p_id and cleared_at is null;
  exception when unique_violation then
    return jsonb_build_object('error', 'That song is already back on the board.');
  end;
  perform app_private.ping();
  return jsonb_build_object('ok', true);
end $$;

create function public.host_remove(p_token text, p_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not app_private.is_host(p_token) then
    return jsonb_build_object('error', 'Host only.');
  end if;
  delete from public.requests where id = p_id;
  perform app_private.ping();
  return jsonb_build_object('ok', true);
end $$;

-- Clear the board: the songs leave the board but stay in the history for Popular tracks.
-- The personal bits (notes and names) are not kept.
create function public.host_reset(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not app_private.is_host(p_token) then
    return jsonb_build_object('error', 'Host only.');
  end if;
  delete from public.request_notes n using public.requests r where r.id = n.request_id and r.cleared_at is null;
  update public.requests set cleared_at = now(), requested_by = '' where cleared_at is null;
  perform app_private.ping();
  return jsonb_build_object('ok', true);
end $$;

-- The on/off switch.
create function public.host_set_open(p_token text, p_open boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not app_private.is_host(p_token) then
    return jsonb_build_object('error', 'Host only.');
  end if;
  update public.host_settings set open = coalesce(p_open, true) where true;
  perform app_private.ping();
  return jsonb_build_object('ok', true, 'open', coalesce(p_open, true));
end $$;

-- Popular tracks for the host: every hype in the time frame, grouped by song.
-- p_days null means all time.
create function public.host_stats(p_token text, p_days int default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_from timestamptz := case when p_days is null then '-infinity'::timestamptz
                             else now() - make_interval(days => greatest(1, least(p_days, 3660))) end;
begin
  if not app_private.is_host(p_token) then
    return jsonb_build_object('error', 'Host only.');
  end if;
  return (
    with v as (
      select r.id, r.song_key, r.title, r.artist, r.created_at as requested_at, r.played_at, vt.device, vt.created_at
      from public.votes vt
      join public.requests r on r.id = vt.request_id
      where vt.created_at >= v_from
    ),
    songs as (
      select song_key,
        (array_agg(title order by requested_at desc))[1] as title,
        (array_agg(artist order by requested_at desc))[1] as artist,
        count(*) as hypes,
        count(distinct id) as times,
        count(distinct id) filter (where played_at is not null) as played,
        max(created_at) as last_at
      from v group by song_key
    ),
    artists as (
      select (array_agg(artist order by requested_at desc))[1] as artist,
        count(*) as hypes,
        count(distinct song_key) as songs
      from v where artist <> '' group by lower(artist)
    )
    select jsonb_build_object(
      'totals', jsonb_build_object(
        'hypes', (select count(*) from v),
        'songs', (select count(*) from songs),
        'requests', (select count(distinct id) from v),
        'played', (select count(distinct id) from v where played_at is not null),
        'guests', (select count(distinct device) from v)),
      'tracks', coalesce((
        select jsonb_agg(jsonb_build_object('title', title, 'artist', artist, 'hypes', hypes, 'times', times, 'played', played)
          order by hypes desc, last_at desc)
        from (select * from songs order by hypes desc, last_at desc limit 25) s), '[]'::jsonb),
      'artists', coalesce((
        select jsonb_agg(jsonb_build_object('artist', artist, 'hypes', hypes, 'songs', songs) order by hypes desc, artist)
        from (select * from artists order by hypes desc, artist limit 10) a), '[]'::jsonb)
    )
  );
end $$;

revoke execute on all functions in schema app_private from public, anon, authenticated;
grant execute on function
  public.get_board(text, text), public.request_song(text, text, text, text, text), public.hype(text, uuid),
  public.host_status(text), public.host_claim(text), public.host_login(text),
  public.host_set_played(text, uuid, boolean), public.host_remove(text, uuid), public.host_reset(text),
  public.host_set_open(text, boolean), public.host_stats(text, int)
to anon, authenticated;
