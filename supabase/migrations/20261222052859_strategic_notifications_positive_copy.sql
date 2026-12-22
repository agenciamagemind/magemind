update private.strategic_notification_templates
set required=array['ok_roas','positive'],title='Quem sabe faz sobrar',
    body='ROAS de {ROAS} e {lucro} de lucro. Isso é o que importa.',tone='positive'
where id='n02';
