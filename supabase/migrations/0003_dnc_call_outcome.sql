-- Callback outcomes include DNC and must be representable on settled calls.
alter table calls drop constraint if exists calls_status_check;
alter table calls
  add constraint calls_status_check
  check (status in ('dialling', 'in_progress', 'answered', 'busy', 'no_answer', 'failed', 'invalid_number', 'dnc', 'timed_out'));
