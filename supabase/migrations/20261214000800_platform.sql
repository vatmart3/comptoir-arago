-- =====================================================================
-- COMPTOIR — Realtime, Storage, droits d'exécution
-- =====================================================================

-- Realtime : synchronisation instantanée entre caisses et vue live
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table
      public.stock_movements, public.tickets, public.restock_requests, public.register_sessions, public.events;
  end if;
end $$;

-- Storage : photos des bons de livraison, rangées par club (<club_id>/<fichier>)
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('bons-livraison', 'bons-livraison', false, 10485760, array['image/jpeg','image/png','image/webp','image/heic','application/pdf'])
    on conflict (id) do nothing;

    execute $p$
      create policy "bons_livraison_select" on storage.objects for select to authenticated
      using (bucket_id = 'bons-livraison'
             and (storage.foldername(name))[1]::uuid = any(app.clubs_with_perm('receptions') || app.clubs_with_perm('stock_voir') || app.clubs_with_perm('bilans')))
    $p$;
    execute $p$
      create policy "bons_livraison_insert" on storage.objects for insert to authenticated
      with check (bucket_id = 'bons-livraison' and (storage.foldername(name))[1]::uuid = any(app.clubs_with_perm('receptions')))
    $p$;

    -- Logos des clubs : publics (affichés avant connexion sur l'écran de caisse)
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('logos', 'logos', true, 2097152, array['image/png','image/jpeg','image/webp','image/svg+xml'])
    on conflict (id) do nothing;
    execute $p$
      create policy "logos_write" on storage.objects for insert to authenticated
      with check (bucket_id = 'logos' and (storage.foldername(name))[1]::uuid = any(app.clubs_with_perm('reglages')))
    $p$;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Droits d'exécution : rien n'est exécutable par défaut, on ouvre au cas par cas
-- ---------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon, authenticated;
grant execute on all functions in schema public to authenticated, service_role;
grant execute on all functions in schema app to service_role;

-- Fonctions utilisées par les politiques RLS / vues (évaluées avec les droits de l'appelant)
grant execute on function app.current_device_session(), app.current_profile_id(), app.my_club_ids(),
  app.clubs_with_perm(text), app.has_perm(uuid, text), app.is_member(uuid) to authenticated;

-- Avant connexion : lecture d'un QR code et d'une tablette
grant execute on function public.join_info(text), public.tablet_info(text) to anon;

alter default privileges in schema public revoke execute on functions from public, anon;
alter default privileges in schema app revoke execute on functions from public;
grant execute on function app.all_permissions(), app.outflow_types(), app.loss_types() to authenticated;
