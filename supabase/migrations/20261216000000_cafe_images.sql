-- Images an employee made for the café (for example an Instagram post), kept so the owner can
-- see them in chat and ask for changes. The OpenAI image API returns bytes only; nothing else
-- holds them. One row per image; a revision is a new image that names the one it changed.
create table aicafe_workforce.cafe_images (
  business_id uuid not null references public.businesses(id),
  id uuid not null,
  employee_id uuid not null,
  revises uuid,
  description text not null check (length(description) between 1 and 4000),
  content_type text not null check (content_type in ('image/jpeg', 'image/png', 'image/webp')),
  data bytea not null check (octet_length(data) between 1 and 8000000),
  created_at timestamptz not null default now(),
  primary key (business_id, id)
);
alter table aicafe_workforce.cafe_images enable row level security;
revoke all on aicafe_workforce.cafe_images from public, anon, authenticated, aicafe_business_reader;
grant select, insert on aicafe_workforce.cafe_images to aicafe_workforce_app;
create policy cafe_images_application on aicafe_workforce.cafe_images
  to aicafe_workforce_app
  using (business_id = nullif(current_setting('aicafe.image_business', true),'')::uuid)
  with check (business_id = nullif(current_setting('aicafe.image_business', true),'')::uuid);
