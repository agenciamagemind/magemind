-- Run as the project database administrator; these checks never send notifications.
do $$
declare result jsonb;
begin
  if private.strategic_operation_state(270675,3.65,50.38)<>'healthy' then
    raise exception 'A profitable day with good ROAS and margin must be celebrated';
  end if;
  if private.strategic_tone_allowed('healthy','caution','payments',false)
      or private.strategic_tone_allowed('healthy','caution','profit',false)
      or not private.strategic_tone_allowed('healthy','celebration','roas',false) then
    raise exception 'Healthy operations must only receive positive copy';
  end if;
  result:=private.strategic_pix_outcome('{"profit":270675,"roas":3.65,"margin":50.38,"net":537250,"spend":147024,"pix_pending_minor":1500000}'::jsonb,.9,.2);
  if (result->>'eligible')::boolean then
    raise exception 'Even a large pending Pix balance must not trigger a healthy operation';
  end if;
  result:=private.strategic_pix_outcome('{"profit":-20000,"roas":0.5,"margin":-100,"net":20000,"spend":40000,"pix_pending_minor":150000}'::jsonb,.9,.25);
  if not (result->>'eligible')::boolean then
    raise exception 'A poor day must allow a Pix alert if payment would make it healthy';
  end if;
  result:=private.strategic_pix_outcome('{"profit":-20000,"roas":0.5,"margin":-100,"net":20000,"spend":40000,"pix_pending_minor":10000}'::jsonb,.9,.25);
  if (result->>'eligible')::boolean then
    raise exception 'Insufficient potential Pix recovery must not trigger a Pix alert';
  end if;
end $$;
