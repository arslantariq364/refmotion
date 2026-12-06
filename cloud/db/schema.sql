create extension if not exists pgcrypto;
create table if not exists jobs (
  id          uuid primary key default gen_random_uuid(),
  client_id   text not null,               -- anonymous browser id (no login yet)
  idea        text not null,               -- what the creator typed
  profile     jsonb not null default '{}', -- onboarding answers (see CONTRACT.md)
  status      text not null default 'queued', -- queued | rendering | done | failed
  stage       text not null default 'Queued', -- short human label of the current step
  progress    int  not null default 0,     -- 0..100
  script      jsonb,                       -- {hook, sentences:[{text, visual_query}], cta}
  seo         jsonb,                       -- {title, description, hashtags[], tags[]}
  facts       jsonb,                       -- {subject, summary, source_url}
  sources     jsonb,                       -- [{title, url, author, license, provider}] footage credits
  video_url   text,
  thumb_url   text,
  duration_sec real,
  error       text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists jobs_client_idx on jobs (client_id, created_at desc);
