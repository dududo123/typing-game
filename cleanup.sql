-- Run only after unpublishing the event and confirming deletion is authorized.
begin;
select singleton from orac_v3.session where singleton for update;
update orac_v3.session set phase='waiting',round_id=null where singleton;
delete from orac_v3.answers;
delete from orac_v3.rounds;
delete from orac_v3.players;
commit;
