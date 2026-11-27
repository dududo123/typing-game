begin;
create schema if not exists orac_v3;
revoke all on schema orac_v3 from public, anon, authenticated;
create table if not exists orac_v3.questions(id integer primary key, body text not null unique);
insert into orac_v3.questions(id,body) values
(1,'올해도 수고했어요! 박수는 크게, 경품은 두 손으로 받겠습니다.'),
(2,'따끈한 붕어빵 세 마리와 호호 부는 호떡 두 장을 챙겼어요.'),
(3,'반짝반짝 트리 아래, 빨간 리본을 묶은 선물 상자가 기다립니다.'),
(4,'달력의 마지막 장을 넘기며, 함께 웃었던 순간을 하나씩 떠올려요.'),
(5,'눈송이는 소복소복, 타자 소리는 타닥타닥, 박수 소리는 짝짝짝!'),
(6,'귤 한 알 까먹고, 올해의 걱정은 껍질과 함께 내려놓아요.'),
(7,'미니키보드는 작아도, 오늘의 타자왕을 향한 박수는 아주 큽니다!'),
(8,'올해의 마지막 회의는 짧게, 내년의 첫 인사는 따뜻하게!'),
(9,'장갑 낀 손으로는 박수를, 장갑 벗은 손으로는 타자를 칩니다.'),
(10,'새해에는 좋은 일이 차곡차곡, 웃을 일이 꼬리에 꼬리를 물기를!')
on conflict(id) do nothing;
create table if not exists orac_v3.players(id uuid primary key default gen_random_uuid(),dept text not null,emp text not null unique,name text not null,joined timestamptz not null default clock_timestamp());
create table if not exists orac_v3.rounds(id uuid primary key default gen_random_uuid(),num integer not null unique,question integer not null unique references orac_v3.questions(id),started timestamptz not null default clock_timestamp(),received integer not null default 0 check(received>=0));
create table if not exists orac_v3.session(singleton boolean primary key check(singleton),phase text not null check(phase in ('waiting','active','closed')),round_id uuid references orac_v3.rounds(id));
insert into orac_v3.session values(true,'waiting',null) on conflict do nothing;
create table if not exists orac_v3.answers(round_id uuid not null references orac_v3.rounds(id), player uuid not null references orac_v3.players(id),seq integer not null check(seq>0),ms bigint not null check(ms>=0),body text not null,correct boolean not null,primary key(round_id,seq),unique(round_id,player));
alter table orac_v3.questions enable row level security;
alter table orac_v3.players enable row level security;
alter table orac_v3.rounds enable row level security;
alter table orac_v3.session enable row level security;
alter table orac_v3.answers enable row level security;
create or replace function public.orac_v3_action(a text,d jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare g orac_v3.session%rowtype; rr orac_v3.rounds%rowtype; mine orac_v3.answers%rowtype; qid integer; n integer; remain integer; pid uuid; txt text; dept_ text; emp_ text; name_ text; visible_rows jsonb := '[]'::jsonb; data jsonb;
begin
 if a in ('start','close','next','submit','join') then
  select * into g from orac_v3.session where singleton for update;
 else
  select * into g from orac_v3.session where singleton;
 end if;
 if a='join' then
  dept_:=btrim(coalesce(d->>'dept','')); emp_:=upper(btrim(coalesce(d->>'emp',''))); name_:=btrim(coalesce(d->>'name',''));
  if char_length(dept_) not between 1 and 50 or char_length(name_) not between 1 and 30 or emp_ !~ '^[A-Z0-9-]{1,24}$' then return jsonb_build_object('error','fields'); end if;
  insert into orac_v3.players(dept,emp,name) values(dept_,emp_,name_) on conflict(emp) do nothing returning id into pid;
  if pid is null and d ? 'existing' then select id into pid from orac_v3.players where id=(d->>'existing')::uuid and emp=emp_ and dept=dept_ and name=name_; end if;
  if pid is null then return jsonb_build_object('error','duplicate'); end if;
  return jsonb_build_object('id',pid);
 elsif a='people' then
  select coalesce(jsonb_agg(jsonb_build_object('dept',p.dept,'emp',p.emp,'name',p.name,'joined',p.joined) order by p.joined,p.id),'[]'::jsonb) into data from orac_v3.players p;
  return jsonb_build_object('people',data);
 end if;
 select * into rr from orac_v3.rounds where id=g.round_id;
 select count(*) into remain from orac_v3.questions q where not exists(select 1 from orac_v3.rounds x where x.question=q.id);
 select count(*) into n from orac_v3.rounds;
 if a='start' then
  if g.phase<>'waiting' then return jsonb_build_object('error','phase'); end if;
  select q.id into qid from orac_v3.questions q where not exists(select 1 from orac_v3.rounds x where x.question=q.id) order by random() limit 1;
  if qid is null then return jsonb_build_object('error','pool'); end if;
  insert into orac_v3.rounds(num,question) values(n+1,qid) returning id into pid;
  update orac_v3.session set phase='active',round_id=pid where singleton;
  return jsonb_build_object('ok',true);
 elsif a='close' then
  if g.phase<>'active' then return jsonb_build_object('error','phase'); end if;
  update orac_v3.session set phase='closed' where singleton;
  return jsonb_build_object('ok',true);
 elsif a='next' then
  if g.phase<>'closed' then return jsonb_build_object('error','phase'); end if;
  if remain=0 then return jsonb_build_object('error','pool'); end if;
  update orac_v3.session set phase='waiting',round_id=null where singleton;
  return jsonb_build_object('ok',true);
 elsif a='adminState' then
  select count(*),coalesce(jsonb_agg(jsonb_build_object('seq',s.seq,'ms',s.ms,'answer',s.body,'correct',s.correct,'dept',p.dept,'name',p.name) order by s.seq),'[]'::jsonb) into n,visible_rows from orac_v3.answers s join orac_v3.players p on s.player=p.id where s.round_id=g.round_id;
  return jsonb_build_object('phase',g.phase,'number',rr.num,'left',remain,'count',n,'rows',visible_rows);
 elsif a in ('status','submit') then
  pid:=(d->>'player')::uuid;
  if not exists(select 1 from orac_v3.players where id=pid) then return jsonb_build_object('error','session'); end if;
  select * into mine from orac_v3.answers where round_id=g.round_id and player=pid;
  if a='submit' then
   if d->>'round' is distinct from g.round_id::text then return jsonb_build_object('error','round'); end if;
   if mine.seq is null then
    if g.phase<>'active' then return jsonb_build_object('error','closed'); end if;
    txt:=d->>'answer';
    if coalesce(char_length(txt),0) not between 1 and 300 or txt !~ '[^[:space:]]' then return jsonb_build_object('error','fields'); end if;
    insert into orac_v3.answers(round_id,player,seq,ms,body,correct)
      select rr.id,pid,rr.received+1,greatest(0,floor(extract(epoch from (clock_timestamp()-rr.started))*1000)::bigint),txt,convert_to(txt,'UTF8')=convert_to(q.body,'UTF8') from orac_v3.questions q where q.id=rr.question returning * into mine;
    update orac_v3.rounds set received=mine.seq where id=rr.id;
   end if;
  end if;
  if mine.seq is not null or g.phase='closed' then
   select count(*),coalesce(jsonb_agg(jsonb_build_object('seq',s.seq,'ms',s.ms) order by s.seq),'[]'::jsonb) into n,visible_rows from orac_v3.answers s where s.round_id=g.round_id;
  else
   n:=coalesce(rr.received,0);
   if g.phase='active' then select body into txt from orac_v3.questions where id=rr.question; else txt:=null; end if;
  end if;
  data:=jsonb_build_object('phase',g.phase,'round',g.round_id,'number',rr.num,'count',n,'prompt',case when g.phase='active' and mine.seq is null then txt end,'rows',visible_rows,'mine',case when mine.seq is not null then jsonb_build_object('seq',mine.seq,'ms',mine.ms) end);
  if a='submit' then return jsonb_build_object('snapshot',data); end if;
  return data;
 end if;
 return jsonb_build_object('error','invalid');
end;
$$;
revoke all on function public.orac_v3_action(text,jsonb) from public, anon, authenticated;
grant execute on function public.orac_v3_action(text,jsonb) to service_role;
commit;
