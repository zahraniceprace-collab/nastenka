-- Tabulka lístků
create table if not exists notes (
  id text primary key,
  type text not null default 'note',
  title text not null default '',
  body text default '',
  items jsonb default '[]',
  color text not null default 'yellow',
  x float not null default 0,
  y float not null default 0,
  z integer not null default 1,
  rotation float not null default 0,
  created_by text not null default 'anonym',
  updated_by text not null default 'anonym',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Automaticky aktualizovat updated_at
create or replace function update_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

create trigger notes_updated_at
  before update on notes
  for each row execute function update_updated_at();

-- Povolit čtení a zápis pro všechny (sdílená nástěnka bez přihlášení)
alter table notes enable row level security;

create policy "Všichni mohou číst" on notes for select using (true);
create policy "Všichni mohou přidávat" on notes for insert with check (true);
create policy "Všichni mohou upravovat" on notes for update using (true);
create policy "Všichni mohou mazat" on notes for delete using (true);

-- Povolit Realtime
alter publication supabase_realtime add table notes;
