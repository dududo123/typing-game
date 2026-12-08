-- R&D본부 소통게임 v5.4.0 -> v5.4.1 업데이트
-- 반드시 미니게임 전용 Supabase 프로젝트에서 실행하세요.
-- 타이핑게임 라운드 마감과 우승자 확정을 하나의 트랜잭션으로 처리합니다.

begin;

create or replace function public.rds_close_typing_round(p_round_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_round public.rds_typing_rounds%rowtype;
  v_winner record;
  v_has_winner boolean := false;
begin
  select *
  into v_round
  from public.rds_typing_rounds
  where id = p_round_id
  for update;

  if not found then
    raise exception 'TYPING_ROUND_NOT_FOUND';
  end if;

  update public.rds_typing_rounds
  set status = 'closed',
      closed_at = coalesce(closed_at, now())
  where id = p_round_id
  returning * into v_round;

  select participant_id, elapsed_ms
  into v_winner
  from public.rds_typing_answers
  where round_id = p_round_id
    and is_correct = true
  order by elapsed_ms asc, submitted_at asc
  limit 1;

  if found then
    v_has_winner := true;
    insert into public.rds_typing_winners(round_id, session_id, participant_id, elapsed_ms)
    values (v_round.id, v_round.session_id, v_winner.participant_id, v_winner.elapsed_ms)
    on conflict (round_id) do nothing;
  end if;

  return jsonb_build_object(
    'id', v_round.id,
    'session_id', v_round.session_id,
    'round_no', v_round.round_no,
    'prompt', v_round.prompt,
    'status', v_round.status,
    'starts_at', v_round.starts_at,
    'ends_at', v_round.ends_at,
    'closed_at', v_round.closed_at,
    'has_winner', v_has_winner
  );
end;
$$;

revoke all on function public.rds_close_typing_round(uuid) from public, anon, authenticated;
grant execute on function public.rds_close_typing_round(uuid) to service_role;

commit;
