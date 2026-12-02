import {createClient} from 'https://esm.sh/@supabase/supabase-js@2.112.3';
import {handleImageRequest} from './handler.mjs';

Deno.serve((req: Request) => handleImageRequest(req, {
  createClient,
  url: Deno.env.get('SUPABASE_URL') || '',
  anonKey: Deno.env.get('SUPABASE_ANON_KEY') || '',
  serviceKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '',
  origin: Deno.env.get('DOCUMENT_FRONTEND_ORIGIN') || 'https://app.magemind.com.br'
}));
