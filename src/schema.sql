create table if not exists trainers(
  id uuid primary key default gen_random_uuid(), slug text unique not null check(slug ~ '^[a-z0-9][a-z0-9-]{1,39}$'),
  domain text unique, name text not null, color text not null default '#0e9f87', logo bytea, logo_type text, logo_rev int not null default 0,
  tag text not null default 'Online tréning a strava', bio text not null default '', packages jsonb not null default '[]',
  rules text not null default '', samples text not null default '',
  services jsonb not null default '{"plan":true,"food":true,"chat":true,"ai":true,"sale":true}',
  billing text not null default 'monthly' check(billing in('monthly','lifetime')), fee_eur numeric(8,2) not null default 0,
  active boolean not null default true, created_at timestamptz not null default now());
create table if not exists users(
  id uuid primary key default gen_random_uuid(), trainer_id uuid references trainers on delete cascade,
  role text not null check(role in('admin','trainer','client')), email text not null, pass text not null, created_at timestamptz not null default now(),
  check((role='admin')=(trainer_id is null)));
create unique index if not exists users_email on users(coalesce(trainer_id,'00000000-0000-0000-0000-000000000000'::uuid),email);
create table if not exists sessions(hash text primary key, user_id uuid not null references users on delete cascade, expires timestamptz not null);
create table if not exists links(hash text primary key, kind text not null check(kind in('trainer','client','reset')),
  trainer_id uuid references trainers on delete cascade, user_id uuid references users on delete cascade, expires timestamptz not null, used_at timestamptz);
create table if not exists clients(
  id uuid primary key default gen_random_uuid(), trainer_id uuid not null references trainers on delete cascade,
  user_id uuid unique not null references users on delete cascade, name text not null, q jsonb not null, ai boolean not null default true,
  plan jsonb not null default '[]', food jsonb not null default '{"t":[],"v":[]}', draft jsonb, ask text not null default '', hold boolean not null default false,
  rev int not null default 0, mkt boolean not null default false, ended_at timestamptz, consent_at timestamptz not null default now(), created_at timestamptz not null default now());
create index if not exists clients_trainer on clients(trainer_id);
create table if not exists logs(client_id uuid references clients on delete cascade, day date, data jsonb not null, primary key(client_id,day));
create table if not exists weights(client_id uuid references clients on delete cascade, day date, kg numeric(5,1) not null, primary key(client_id,day));
create table if not exists messages(id bigserial primary key, client_id uuid not null references clients on delete cascade,
  f text not null check(f in('k','t','ai','sys')), t text not null, at timestamptz not null default now());
create index if not exists messages_client on messages(client_id,id);
create table if not exists events(id bigserial primary key, trainer_id uuid not null references trainers on delete cascade,
  client_id uuid references clients on delete cascade, t text not null, at timestamptz not null default now());
create index if not exists events_trainer on events(trainer_id,id);
create table if not exists jobs(id bigserial primary key, client_id uuid not null references clients on delete cascade,
  kind text not null check(kind in('plan','reply')), note text not null default '', first boolean not null default false,
  status text not null default 'pending' check(status in('pending','running')), attempts int not null default 0,
  run_at timestamptz not null default now(), started_at timestamptz);
create unique index if not exists jobs_one on jobs(client_id,kind) where status='pending';
create table if not exists ai_usage(id bigserial primary key, trainer_id uuid not null references trainers on delete cascade, kind text not null,
  model text not null, input int not null, output int not null, at timestamptz not null default now());
create index if not exists ai_usage_trainer on ai_usage(trainer_id,at);
create table if not exists leads(id uuid primary key default gen_random_uuid(), trainer_id uuid not null references trainers on delete cascade,
  name text not null, email text not null, goal text not null default '', package text not null default '',
  status text not null default 'new' check(status in('new','sent','old','won')), mkt boolean not null default false, mkt_at timestamptz,
  touched_at timestamptz not null default now(), created_at timestamptz not null default now(), unique(trainer_id,email));
alter table clients add column if not exists goal jsonb;
alter table weights add column if not exists waist numeric(5,1);
create table if not exists intake(id uuid primary key default gen_random_uuid(), client_id uuid not null references clients on delete cascade, day date not null,
  n text not null, plan text, k int not null, p int not null, c int not null, f int not null, l int not null, at timestamptz not null default now());
create index if not exists intake_client on intake(client_id,day);
create unique index if not exists intake_plan on intake(client_id,day,plan) where plan is not null;
create table if not exists moves(id uuid primary key default gen_random_uuid(), client_id uuid not null references clients on delete cascade, day date not null, n text not null, min int not null);
create index if not exists moves_client on moves(client_id,day);
create table if not exists posts(id uuid primary key default gen_random_uuid(), trainer_id uuid not null references trainers on delete cascade,
  title text not null, body text not null default '', video text not null default '', at timestamptz not null default now());
create index if not exists posts_trainer on posts(trainer_id,at);
create table if not exists notes(id bigserial primary key, client_id uuid not null references clients on delete cascade, key text, t text not null, tab text not null, at timestamptz not null default now(), read_at timestamptz);
create unique index if not exists notes_key on notes(client_id,key) where key is not null;
create index if not exists notes_client on notes(client_id,id);
alter table trainers drop constraint if exists trainers_billing_check;
alter table trainers add constraint trainers_billing_check check(billing in('monthly','lifetime','client','share'));
alter table trainers add column if not exists share_pct numeric(5,2) not null default 0;
alter table trainers add column if not exists activities jsonb;
alter table clients add column if not exists checkin boolean not null default false;
alter table clients add column if not exists checkin_ok timestamptz;
alter table moves add column if not exists kind text not null default 'move';
alter table notes add column if not exists pushed_at timestamptz;
create table if not exists kv(k text primary key, v jsonb not null);
create table if not exists media(id uuid primary key default gen_random_uuid(), trainer_id uuid not null references trainers on delete cascade,
  client_id uuid references clients on delete cascade, type text not null, data bytea not null, at timestamptz not null default now());
create table if not exists exercises(id uuid primary key default gen_random_uuid(), trainer_id uuid not null references trainers on delete cascade,
  n text not null, body text not null default '', video text not null default '', media_id uuid references media on delete set null);
create unique index if not exists exercises_name on exercises(trainer_id,lower(n));
create table if not exists challenges(id uuid primary key default gen_random_uuid(), trainer_id uuid not null references trainers on delete cascade,
  title text not null, body text not null default '', days int not null check(days in(30,60,90)), at timestamptz not null default now());
create index if not exists challenges_trainer on challenges(trainer_id);
create table if not exists joins(challenge_id uuid references challenges on delete cascade, client_id uuid references clients on delete cascade, start date not null, primary key(challenge_id,client_id));
create table if not exists ticks(challenge_id uuid, client_id uuid, day date, primary key(challenge_id,client_id,day), foreign key(challenge_id,client_id) references joins on delete cascade);
create table if not exists checkins(client_id uuid references clients on delete cascade, day date, status text not null check(status in('ok','excused','missed')),
  media_id uuid references media on delete set null, reason text not null default '', fee numeric(6,2) not null default 0, settled text not null default '' check(settled in('','paid','waived')),
  at timestamptz not null default now(), primary key(client_id,day));
create table if not exists subs(endpoint text primary key, user_id uuid not null references users on delete cascade, keys jsonb not null);
