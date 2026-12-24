-- The picture a staff member needs for a plan, such as the sign they are asked to put up. It names one of the café's own
-- images (cafe_images), checked when the plan is saved. The staff member can open that one only.
alter table aicafe_workforce.staff_messages add column if not exists image_id uuid;
