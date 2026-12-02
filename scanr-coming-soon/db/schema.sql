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

create index if not exists page_views_viewed_at_idx
  on page_views (viewed_at desc);

create index if not exists page_views_page_idx
  on page_views (page);

create index if not exists page_views_country_idx
  on page_views (country);

create table if not exists request_limits (
  rate_key text primary key,
  hits integer not null default 0,
  expires_at timestamptz not null
);

create index if not exists request_limits_expires_at_idx
  on request_limits (expires_at);
