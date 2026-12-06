-- ya_video: one row per requested video. Additive; nothing existing is altered.
-- Creation is open to the anon key like ya_join (the webhook calls it), so it caps itself.
-- Worker calls (fetch/done/fail) need the worker key stored in ya_private (k = 'video_worker'),
-- the same pattern as ya_admin_list.

create table if not exists public.ya_video (
  id uuid primary key default gen_random_uuid(),
  session text not null,
  platform text not null check (platform in ('telegram','whatsapp')),
  chat text not null,
  topic text not null,
  minutes int not null default 3 check (minutes between 1 and 10),
  voice text not null default 'eg' check (voice in ('eg','sd')),
  status text not null default 'queued'
    check (status in ('queued','rendering','delivered','billing_pending','done','failed')),
  scenes jsonb,
  stage text,
  error text,
  message_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ya_video_chat_day on public.ya_video (chat, created_at desc);
create index if not exists ya_video_status on public.ya_video (status, created_at desc);

create or replace function public.ya_video_auth(p_key text)
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if p_key is null or not exists (select 1 from ya_private p where p.k = 'video_worker' and p.v = p_key) then
    raise exception 'forbidden';
  end if;
end $$;

-- Called by the bot webhook. Caps itself: 3 videos per chat per day, 1 to 10 minutes,
-- PLACEHOLDER until the real credit ledger is wired (a video should be a 'usage' movement):
-- topic length bounded, and it refuses when the same chat already has a job in flight.
create or replace function public.ya_video_new(
  p_session text, p_platform text, p_chat text, p_topic text, p_minutes int default 3, p_voice text default 'eg'
) returns table (id uuid, minutes int, queued_ahead int)
language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_min int; v_ahead int;
begin
  if coalesce(btrim(p_chat), '') = '' then raise exception 'chat required'; end if;
  if p_platform not in ('telegram','whatsapp') then raise exception 'bad platform'; end if;
  v_min := greatest(1, least(10, coalesce(p_minutes, 3)));
  if coalesce(btrim(p_topic), '') = '' then raise exception 'topic required'; end if;
  if exists (select 1 from ya_video v where v.chat = p_chat and v.status in ('queued','rendering')) then
    raise exception 'busy';
  end if;
  if (select count(*) from ya_video v where v.chat = p_chat and v.created_at > now() - interval '1 day') >= 3 then
    raise exception 'limit';
  end if;
  select count(*)::int into v_ahead from ya_video v where v.status in ('queued','rendering');
  insert into ya_video (session, platform, chat, topic, minutes, voice)
  values (left(coalesce(p_session,''), 120), p_platform, left(p_chat, 120), left(btrim(p_topic), 400), v_min,
          case when p_voice = 'sd' then 'sd' else 'eg' end)
  returning ya_video.id into v_id;
  return query select v_id, v_min, v_ahead;
end $$;

create or replace function public.ya_video_get(p_key text, p_id uuid)
returns table (id uuid, session text, platform text, chat text, topic text, minutes int, voice text,
               status text, scenes jsonb, message_id text)
language plpgsql security definer set search_path = public as $$
begin
  perform ya_video_auth(p_key);
  update ya_video v set status = 'rendering', updated_at = now()
   where v.id = p_id and v.status = 'queued';
  return query
    select v.id, v.session, v.platform, v.chat, v.topic, v.minutes, v.voice, v.status, v.scenes, v.message_id
      from ya_video v where v.id = p_id;
end $$;

create or replace function public.ya_video_set_scenes(p_key text, p_id uuid, p_scenes jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform ya_video_auth(p_key);
  if p_scenes is null then raise exception 'scenes required'; end if;
  update ya_video v set scenes = p_scenes, updated_at = now() where v.id = p_id;
end $$;

-- Idempotent: calling twice with the same message id changes nothing.
create or replace function public.ya_video_done(p_key text, p_id uuid, p_message_id text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform ya_video_auth(p_key);
  update ya_video v
     set status = 'done', message_id = coalesce(v.message_id, left(p_message_id, 80)), error = null, updated_at = now()
   where v.id = p_id;
end $$;

create or replace function public.ya_video_fail(p_key text, p_id uuid, p_stage text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform ya_video_auth(p_key);
  -- A job that already delivered is never marked failed: that would invite a duplicate request.
  update ya_video v
     set status = case when v.status in ('delivered','done','billing_pending') then v.status else 'failed' end,
         stage = left(coalesce(p_stage,'unknown'), 40),
         error = left(coalesce(p_stage,'unknown'), 40),
         updated_at = now()
   where v.id = p_id;
end $$;

alter table public.ya_video enable row level security;
revoke all on table public.ya_video from anon, authenticated;
revoke all on function public.ya_video_auth(text) from anon, authenticated;
grant execute on function public.ya_video_new(text,text,text,text,int,text) to anon, authenticated;
grant execute on function public.ya_video_get(text,uuid) to anon, authenticated;
grant execute on function public.ya_video_set_scenes(text,uuid,jsonb) to anon, authenticated;
grant execute on function public.ya_video_done(text,uuid,text) to anon, authenticated;
grant execute on function public.ya_video_fail(text,uuid,text) to anon, authenticated;

-- One-off: set the worker key (replace the placeholder, then never keep it in the repo).
-- insert into public.ya_private (k, v) values ('video_worker', 'REPLACE_WITH_A_LONG_RANDOM_STRING')
--   on conflict (k) do update set v = excluded.v;
