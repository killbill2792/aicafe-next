-- What a picture is when the café keeps and uses it again, such as "counter sign: Try our mocha". Empty for a one-off
-- picture. Employees are given the piece the café already has instead of paying for the same one twice.
alter table aicafe_workforce.cafe_images add column if not exists piece text check (length(piece) between 1 and 300);
