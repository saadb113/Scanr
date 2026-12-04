create table if not exists subscribers (
  email text primary key,
  subscribed_at timestamptz not null default now()
);

create index if not exists subscribers_subscribed_at_idx
  on subscribers (subscribed_at desc);

create table if not exists page_views (
  id bigserial primary key,
  page text not null,
  country text,
  viewed_at timestamptz not null default now()
);

-- Analytics upgrade: unique visitors, bot filtering, device context and visitor-local time.
alter table page_views add column if not exists visitor_id text;
alter table page_views add column if not exists session_id text;
alter table page_views add column if not exists is_bot boolean not null default false;
alter table page_views add column if not exists user_agent text;
alter table page_views add column if not exists referrer text;
alter table page_views add column if not exists device text;
alter table page_views add column if not exists browser text;
alter table page_views add column if not exists timezone_name text;
alter table page_views add column if not exists local_hour smallint;
alter table page_views add column if not exists local_date date;
alter table page_views add column if not exists language text;

create index if not exists page_views_viewed_at_idx
  on page_views (viewed_at desc);

create index if not exists page_views_page_idx
  on page_views (page);

create index if not exists page_views_country_idx
  on page_views (country);

create index if not exists page_views_visitor_idx
  on page_views (visitor_id);

create index if not exists page_views_is_bot_idx
  on page_views (is_bot);

create index if not exists page_views_local_hour_idx
  on page_views (local_hour);

create index if not exists page_views_local_date_idx
  on page_views (local_date);

create table if not exists request_limits (
  rate_key text primary key,
  hits integer not null default 0,
  expires_at timestamptz not null
);

create index if not exists request_limits_expires_at_idx
  on request_limits (expires_at);
