-- R&D본부 소통게임 v5.0.1 -> v5.1.0 업데이트
-- 반드시 미니게임 전용 Supabase 프로젝트에서 실행하세요.
-- 기존 참가자, 게임 기록, 관리자 비밀번호는 유지됩니다.

begin;

create or replace function public.rds_limit_participants()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtext('rds_participants_capacity_350'));
  if (select count(*) from public.rds_participants) >= 350 then
    raise exception 'PARTICIPANT_CAPACITY_REACHED';
  end if;
  return new;
end;
$$;

alter table public.rds_sessions add column if not exists current_question integer not null default 0;
alter table public.rds_sessions add column if not exists phase_starts_at timestamptz;
alter table public.rds_sessions add column if not exists phase_ends_at timestamptz;
alter table public.rds_sessions add column if not exists tiebreak_state jsonb not null default '{"points":{},"rounds":[],"candidateIds":[]}'::jsonb;

alter table public.rds_telepathy_votes drop constraint if exists rds_telepathy_votes_question_index_check;
alter table public.rds_telepathy_votes add constraint rds_telepathy_votes_question_index_check check (question_index between 0 and 99);

alter table public.rds_telepathy_winners drop constraint if exists rds_telepathy_winners_score_check;
alter table public.rds_telepathy_winners add constraint rds_telepathy_winners_score_check check (score between 0 and 100);

create or replace function public.rds_participant_telepathy_score(p_session_id uuid, p_participant_id uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  with totals as (
    select question_index,
      count(*) filter (where choice = 'A') as a_count,
      count(*) filter (where choice = 'B') as b_count
    from public.rds_telepathy_votes
    where session_id = p_session_id and question_index between 0 and 6
    group by question_index
  )
  select count(*)::integer
  from public.rds_telepathy_votes v
  join totals t using (question_index)
  where v.session_id = p_session_id
    and v.participant_id = p_participant_id
    and v.question_index between 0 and 6
    and (t.a_count = t.b_count or (t.a_count > t.b_count and v.choice = 'A') or (t.b_count > t.a_count and v.choice = 'B'));
$$;
revoke all on function public.rds_participant_telepathy_score(uuid, uuid) from public, anon, authenticated;
grant execute on function public.rds_participant_telepathy_score(uuid, uuid) to service_role;

insert into public.rds_questions(category, prompt, option_a, option_b, sort_order)
select * from (values
 ('preference','겨울 간식 하나만 고른다면?','붕어빵','호떡',1),
 ('preference','연말 선물을 받는다면?','내가 고른 선물','깜짝 선물',2),
 ('preference','연휴에 하루가 더 생긴다면?','집에서 푹 쉬기','가까운 곳으로 나들이',3),
 ('preference','추운 날 점심 메뉴를 고른다면?','따끈한 국밥','얼큰한 짬뽕',4),
 ('preference','같은 한 시간이라면?','1시간 늦게 출근','1시간 일찍 퇴근',5),
 ('preference','휴일 아침을 시작한다면?','알람 없이 늦잠','일찍 일어나 산책',6),
 ('preference','카페에서 한 잔을 고른다면?','따뜻한 커피','시원한 커피',7),
 ('preference','여행 계획은 어느 쪽?','꼼꼼한 일정표','그날 기분대로',8),
 ('preference','간식 하나를 고른다면?','달콤한 디저트','짭짤한 스낵',9),
 ('preference','퇴근 후 기분 전환은?','집에서 편하게','밖에서 사람들과',10),
 ('work','빈 보고서 파일을 열었다! 뭐부터 할까요?','목차부터 짜기','떠오르는 내용부터 쓰기',1),
 ('work','큰 일 하나와 작은 일 여러 개, 뭐부터 할까요?','큰 일부터 시작','작은 일부터 처리',2),
 ('work','새 아이디어를 낼 때 어느 쪽이 더 잘 풀리나요?','혼자 생각한 뒤 공유','같이 이야기하며 생각',3),
 ('work','집중이 필요한 일은 언제 하는 게 좋을까요?','오전에 몰아서','오후에 몰아서',4),
 ('work','새 프로그램을 처음 쓴다면?','사용법부터 살펴보기','일단 눌러 보며 익히기',5),
 ('work','회의에서 의견을 낼 때?','생각을 정리해 말하기','대화하며 생각 발전하기',6),
 ('work','마감이 먼 업무를 받았다면?','미리 조금씩 시작','마감 가까이 집중',7),
 ('work','업무 메모는 어느 쪽?','노트에 직접 쓰기','디지털로 정리하기',8),
 ('work','협업 요청을 받으면?','일정부터 맞추기','목표부터 확인하기',9),
 ('work','복잡한 문제를 만났다면?','자료를 먼저 분석','동료와 먼저 논의',10)
) as seed(category,prompt,option_a,option_b,sort_order)
where not exists (
  select 1 from public.rds_questions q where q.category=seed.category and q.prompt=seed.prompt
);

commit;
