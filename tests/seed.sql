select private.add_member('writer','test-pass-1','Writer','letters',true,false,1), private.add_member('plain','test-pass-1','Plain','plain',false,false,2), private.add_member('kid','test-pass-1','Kid','plain',false,true,3), private.add_member('bro','test-pass-1','Bro','plain',false,true,4), private.add_member('stranger','test-pass-1','Stranger','plain',false,false,5);
delete from public.profiles where name='Stranger';
insert into public.sections(owner,title,kind) select id,'Section','photos' from public.profiles;
