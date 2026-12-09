-- R&D본부 소통게임 v5.4.1 -> v5.5.0 업데이트
-- 반드시 미니게임 전용 Supabase 프로젝트에서 실행하세요.
-- 기존 참가자, 게임 기록, 관리자 비밀번호와 수정한 문제는 유지됩니다.

begin;

-- O/X 퀴즈 11번 답안까지 저장할 수 있도록 범위를 확장합니다.
alter table public.rds_quiz_answers
  drop constraint if exists rds_quiz_answers_question_index_check;
alter table public.rds_quiz_answers
  add constraint rds_quiz_answers_question_index_check check (question_index between 0 and 10);

-- 기존에 작성해 둔 11번 문제는 내용 그대로 다시 활성화합니다.
update public.rds_questions
set active = true,
    updated_at = now()
where category = 'quiz'
  and sort_order = 11;

-- 11번 문제가 없는 설치본에만 편집 가능한 기본 문제를 추가합니다.
insert into public.rds_questions(category, prompt, option_a, option_b, answer, explanation, media_url, sort_order, active)
select 'quiz',
       '관리자가 11번 문제를 입력해 주세요.',
       null,
       null,
       'O',
       '정답 공개 때 표시할 해설을 입력해 주세요.',
       null,
       11,
       true
where not exists (
  select 1 from public.rds_questions
  where category = 'quiz' and sort_order = 11
);

commit;
