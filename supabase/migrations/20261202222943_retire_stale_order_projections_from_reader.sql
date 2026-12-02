-- Retire stale analytical projections from AI Cafe's reader interface.
-- The original archive and shared historical tables remain intact.
revoke select on aicafe_records.orders, aicafe_records.order_lines from aicafe_business_reader;
