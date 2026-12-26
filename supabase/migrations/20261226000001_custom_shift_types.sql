-- Allow custom start times (e.g. 'custom:19:00', 'custom:21:30') in `shift_members.shift_type`
-- without needing to edit global settings first.

create or replace function public.is_valid_shift_type(p_shift_settings jsonb, p_shift_type text)
returns boolean
language sql
immutable
as $$
  select
    p_shift_type ~ '^custom:([01][0-9]|2[0-3]):[0-5][0-9]$'
    or case
      when p_shift_settings ? 'shift_types'
        and jsonb_typeof(p_shift_settings -> 'shift_types') = 'array'
      then exists (
        select 1
        from jsonb_array_elements(p_shift_settings -> 'shift_types') elem
        where elem ->> 'key' = p_shift_type
      )
      else p_shift_type in ('6pm', '8pm', '10pm', 'infill')
    end;
$$;

notify pgrst, 'reload schema';
