-- What a picture is when the café keeps and uses it again, such as "counter sign: Try our mocha". Empty for a one-off
-- picture. Employees are given the piece the café already has instead of paying for the same one twice.
-- `size` is the shape it was made in: a landscape sign is not the portrait one.
alter table aicafe_workforce.cafe_images add column if not exists piece text check (length(piece) between 1 and 300),
  add column if not exists size text;
