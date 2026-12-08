-- R&D본부 소통게임 v5.2.0 -> v5.3.0 업데이트
-- 반드시 미니게임 전용 Supabase 프로젝트에서 실행하세요.
-- 기존 참가자, 게임 기록, 관리자 비밀번호는 유지됩니다.

begin;

-- 신규 1번 문제를 추가하고 기존 사진 문제를 2번으로 이동합니다.
-- 중복 실행 시 문제 순서가 다시 밀리지 않도록 신규 문제 존재 여부를 확인합니다.
do $$
begin
  if not exists (
    select 1 from public.rds_questions
    where category = 'quiz' and prompt = 'R&D본부의 점심시간은 12:30~13:31이다.'
  ) then
    update public.rds_questions
      set sort_order = sort_order + 1,
          updated_at = now()
    where category = 'quiz'
      and coalesce(media_url, '') <> '/assets/quiz-face-parts.webp'
      and sort_order >= 2;

    insert into public.rds_questions(category, prompt, option_a, option_b, answer, media_url, sort_order, active)
    values ('quiz','R&D본부의 점심시간은 12:30~13:31이다.',null,null,'X',null,1,true);
  end if;
end $$;

update public.rds_questions
set prompt = 'R&D본부의 점심시간은 12:30~13:31이다.',
    answer = 'X',
    media_url = null,
    sort_order = 1,
    active = true,
    updated_at = now()
where category = 'quiz'
  and prompt = 'R&D본부의 점심시간은 12:30~13:31이다.';

update public.rds_questions
set sort_order = 2,
    active = true,
    updated_at = now()
where category = 'quiz'
  and media_url = '/assets/quiz-face-parts.webp';

-- 게임은 10문제로 유지합니다. 새 1번 추가로 11번 이후가 된 항목은 보존하되 비활성화합니다.
update public.rds_questions
set active = false,
    updated_at = now()
where category = 'quiz'
  and sort_order > 10;

commit;
