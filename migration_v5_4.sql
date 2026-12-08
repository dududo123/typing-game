-- R&D본부 소통게임 v5.3.0 -> v5.4.0 업데이트
-- 반드시 미니게임 전용 Supabase 프로젝트에서 실행하세요.
-- 기존 참가자, 게임 기록, 관리자 비밀번호는 유지됩니다.

begin;

-- O/X 정답 공개용 해설을 문제별로 저장합니다.
alter table public.rds_questions
  add column if not exists explanation text;

-- 기존 문제는 빈 해설 때문에 게임을 시작할 수 없지 않도록 기본 해설을 채웁니다.
update public.rds_questions
set explanation = case
  when sort_order = 1 then '기준 시간과 일치하지 않으므로 정답은 X입니다.'
  when media_url = '/assets/quiz-face-parts.webp' then '사진 속 인물의 이름과 정답에 맞는 해설을 관리자 페이지에서 수정해 주세요.'
  else '정답은 ' || answer || '입니다. 관리자 페이지에서 실제 해설로 수정해 주세요.'
end,
updated_at = now()
where category = 'quiz'
  and nullif(trim(coalesce(explanation, '')), '') is null;

-- 동일 파일명을 장기 캐시한 관리자 브라우저도 새 이미지를 받도록 버전이 붙은 파일명으로 전환합니다.
update public.rds_questions
set media_url = '/assets/quiz-face-parts-v5-4.webp',
    updated_at = now()
where category = 'quiz'
  and media_url = '/assets/quiz-face-parts.webp';

commit;
