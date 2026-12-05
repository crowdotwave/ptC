-- Chris goes from three days to two: Shoulders folds into the leg day, and the rotation is written
-- on both days where he will read it.
--
-- Data only. No table, no policy, no function changes.
--
-- The schedule Chris is moving to:
--
--   Legs and shoulders, Back and chest, rest, repeat.
--
--   Now: train every second day for 4 to 6 weeks and focus on adding weight. About 3.5 sessions a
--   week, about 12 sets per muscle.
--   Then: 2 on, 1 off. About 5 sessions a week. Add about one set per muscle every few weeks until
--   16 to 20 sets per muscle a week.
--
-- The app already does the rotation without being told about it. pickDay suggests the day trained
-- longest ago, so with two days it alternates them, and a rest day is a day the app is not opened.
-- Which phase he is in is only how often he shows up, so nothing in the schema carries it. The day
-- comments say it, because that is the text the program view shows under each day.
--
-- The leg day, as he chose it: legs first, then shoulders.
--
--   1   Kettlebell goblet squat
--   2   Bench hip thrust
--   3A  Lying leg curl                   superset
--   3B  Leg extension
--   4   Back extension hold
--   5   Single leg glute bridge hold
--   6   Seated dumbbell shoulder press
--   7   Incline side lying lateral raise
--   8   Chest supported reverse fly
--   9   Seated dumbbell lateral raise
--
-- The shoulder rows are moved, not rewritten: same ids, same prescription, same notes, only the day
-- they hang off, their position and their label change. No foreign key points at template_items, so
-- moving them touches nothing logged. Logged sets point at exercises, which are unchanged, so every
-- shoulder lift keeps its history and its prefill.
--
-- Days renumber to 0 and 1, because the builder keeps day_index contiguous (builder.js renumbers on
-- save) and a gap would be undone the first time Clay opens the program. Old sessions are unaffected:
-- every screen that names a past session resolves its day_index against that session's own
-- assignment snapshot, and snapshots are frozen.
--
-- The template is renamed to say two days. Found by either name, so a second run still finds it.
--
-- Then a new assignment carrying the current snapshot, starting today, deload_weeks carried: the same
-- move as 0018 and 0021 to 0028.
--
-- Idempotent. The day is merged only while a day called Shoulders still exists, and the assignment is
-- written only when Chris's current snapshot still has three days.

do $$
declare
  v_clay uuid;
  v_chris uuid;
  v_template uuid;
  v_back uuid;
  v_legs uuid;
  v_shoulders uuid;
  v_moved integer;
  v_current record;
  v_snapshot jsonb;
  v_schedule constant text :=
    'The order: Legs and shoulders, Back and chest, rest, then repeat.' || E'\n' ||
    'Now: train every second day for 4 to 6 weeks and focus on adding weight.' || E'\n' ||
    'Then: 2 on, 1 off. Add about one set per muscle every few weeks until 16 to 20 sets per muscle a week.';
  v_progress constant text := 'When you hit the top of the rep range on every set, add weight. '
                              'Stop each set 1 to 2 reps short of failure.';
begin
  select id into v_clay from public.trainers where lower(email) = lower('clayh97@outlook.com');
  select id into v_chris from public.clients where lower(email) = lower('chris.merryweather@gmail.com');
  select id into v_template from public.program_templates
   where name in ('Chris, three day split', 'Chris, two day split')
   order by name = 'Chris, two day split' desc
   limit 1;

  if v_clay is null then
    raise exception 'No trainers row for clayh97@outlook.com. Nothing changed.';
  end if;
  if v_chris is null then
    raise exception 'No clients row for chris.merryweather@gmail.com. Nothing changed.';
  end if;
  if v_template is null then
    raise exception 'No program_templates row named Chris, three day split. Nothing changed.';
  end if;
  if (select trainer_id from public.program_templates where id = v_template) is distinct from v_clay then
    raise exception 'Chris''s split is not Clay''s program. Nothing changed.';
  end if;

  select id into v_back from public.template_days where template_id = v_template and name = 'Back and chest';
  select id into v_legs from public.template_days
   where template_id = v_template and name in ('Legs and core', 'Legs and shoulders');
  select id into v_shoulders from public.template_days where template_id = v_template and name = 'Shoulders';

  if v_back is null or v_legs is null then
    raise exception 'Chris''s split has no Back and chest or no leg day. Nothing changed.';
  end if;

  -- ---------------------------------------------------------------- the day

  if v_shoulders is not null then
    if exists (select 1 from public.template_items where day_id = v_legs and order_index >= 6) then
      raise exception 'The leg day already has lifts past the sixth. Nothing changed.';
    end if;

    update public.template_items
       set day_id = v_legs,
           order_index = order_index + 6,
           group_label = case when group_label ~ '^\d+$' then (group_label::int + 5)::text else group_label end,
           updated_at = now()
     where day_id = v_shoulders;
    get diagnostics v_moved = row_count;
    raise notice 'moved % shoulder lifts onto the leg day', v_moved;

    delete from public.template_days where id = v_shoulders;
  end if;

  update public.template_days
     set name = 'Legs and shoulders',
         split = 'LEGS/SHOULDERS',
         day_index = 1,
         comments = 'Shoulders are back friendly: every shoulder lift is seated or supported. '
                    || v_progress || E'\n\n' || v_schedule,
         updated_at = now()
   where id = v_legs
     and (name, split, day_index, comments) is distinct from
         ('Legs and shoulders', 'LEGS/SHOULDERS', 1,
          'Shoulders are back friendly: every shoulder lift is seated or supported. '
            || v_progress || E'\n\n' || v_schedule);

  update public.template_days
     set day_index = 0,
         comments = v_schedule,
         updated_at = now()
   where id = v_back
     and (day_index, comments) is distinct from (0, v_schedule);

  update public.program_templates
     set name = 'Chris, two day split', updated_at = now()
   where id = v_template and name <> 'Chris, two day split';

  -- ---------------------------------------------------------------- to his phone

  -- The snapshot as js/snapshot.js buildSnapshot writes it.
  select jsonb_build_object(
    'template', jsonb_build_object('id', t.id, 'name', t.name, 'notes', t.notes),
    'days', (
      select jsonb_agg(jsonb_build_object(
          'id', d.id, 'day_index', d.day_index, 'name', d.name, 'day_type', d.day_type,
          'split', d.split, 'warmup', d.warmup, 'comments', d.comments, 'emom', d.emom,
          'items', coalesce((
            select jsonb_agg(to_jsonb(i) || jsonb_build_object('exercise',
                     jsonb_build_object('id', e.id, 'name', e.name, 'slug', e.slug,
                                        'equipment', e.equipment, 'increment_kg', e.increment_kg))
                   order by i.order_index)
            from public.template_items i
            join public.exercises e on e.id = i.exercise_id
            where i.day_id = d.id), '[]'::jsonb))
        order by d.day_index)
      from public.template_days d where d.template_id = t.id))
  into v_snapshot
  from public.program_templates t where t.id = v_template;

  if v_snapshot->'days' is null or jsonb_array_length(v_snapshot->'days') <> 2 then
    raise exception 'Chris, two day split did not freeze to two days. Nothing assigned.';
  end if;

  select * into v_current
    from public.assignments
   where client_id = v_chris
   order by starts_on desc, created_at desc
   limit 1;

  if v_current.id is not null
     and v_current.template_id = v_template
     and jsonb_array_length(v_current.snapshot->'days') = 2 then
    raise notice 'Chris already has the two day split. Nothing sent.';
    return;
  end if;

  insert into public.assignments (id, client_id, template_id, snapshot, starts_on, ends_on, deload_weeks)
  values (
    gen_random_uuid(), v_chris, v_template, v_snapshot, current_date, null,
    case when v_current.template_id = v_template then coalesce(v_current.deload_weeks, '[]'::jsonb) else '[]'::jsonb end
  );
  raise notice 'sent Chris, two day split';
end $$;

-- Expected after this runs: two days on Chris's current assignment.
--
--   0  Back and chest        8 lifts
--   1  Legs and shoulders   10 lifts, goblet squat first, seated dumbbell lateral raise last
--
--   select d->>'day_index', d->>'name', jsonb_array_length(d->'items')
--     from public.assignments a
--     cross join lateral jsonb_array_elements(a.snapshot->'days') d
--    where a.id = (select id from public.assignments
--                   where client_id = (select id from public.clients where email = 'chris.merryweather@gmail.com')
--                   order by starts_on desc, created_at desc limit 1)
--    order by (d->>'day_index')::int;
