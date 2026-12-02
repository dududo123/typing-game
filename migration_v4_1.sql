-- 케미이음 미니게임 v4.1: 여러 브라우저 재접속 지원
-- 반드시 케미이음 미니게임용 Supabase 프로젝트에서만 실행하세요.
-- 기존 참가자, 라운드, 답안, 관리자 설정은 삭제하거나 변경하지 않습니다.

begin;

create table if not exists public.orac_participant_sessions (
  token_hash text primary key,
  participant_id uuid not null references public.orac_participants(id) on delete cascade,
  created_at timestamptz not null default now()
);

create index if not exists orac_participant_sessions_participant_idx
  on public.orac_participant_sessions(participant_id, created_at);

-- 기존 v4 브라우저 토큰도 세션 표에 보존합니다.
insert into public.orac_participant_sessions (token_hash, participant_id)
select token_hash, id
from public.orac_participants
on conflict (token_hash) do nothing;

alter table public.orac_participant_sessions enable row level security;
revoke all on table public.orac_participant_sessions from anon, authenticated;

commit;