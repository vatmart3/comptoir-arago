# COMPTOIR

Caisse et gestion de stock pour la buvette d'un club sportif. Construit pour l'Arago de Sète par MJAGENCY, et prévu dès le départ pour plusieurs clubs : chaque club a ses produits, son équipe, ses couleurs et ses données, isolés les uns des autres.

- **Caisse** : grosses tuiles, ticket en cours, espèces avec rendu de monnaie ou CB (le TPE reste séparé, l'appli note seulement le moyen de paiement). Fonctionne sans réseau.
- **Soirées** : ouverture avec fond de caisse, suivi en direct, clôture avec comptage des espèces et bilan.
- **Réceptions** : saisie des livraisons, coût moyen pondéré (CMP) mis à jour, recettes (hot-dog, crêpes, pression au fût avec 5 % de perte).
- **Stock** : réserve et comptoirs, alertes de seuil, DLC, autonomie estimée, stock dormant.
- **Transferts et réappro** : bouton « Il manque… » côté caisse, file de demandes côté responsable, notification push.
- **Liste de commande** : quantités proposées d'après les ventes, export PDF et envoi WhatsApp.
- **Inventaire** : comptage par lieu, écarts valorisés, ajustements tracés.
- **Gestion** : tableau de bord par saison, journal des mouvements avec corrections, exports CSV et Excel, équipe et rôles, réglages du club.

Pour les bénévoles : [guide « comment encaisser en 3 gestes »](docs/guide-benevole.md), également servi par l'application sur `/guide` (imprimable).

## Principes

**Le stock est une somme.** Chaque entrée ou sortie est une ligne de `stock_movements` (vente, réception, transfert, casse, offert, inventaire…). La table est en ajout seul : un déclencheur refuse toute modification ou suppression. Une erreur se corrige par un mouvement inverse, avec un motif obligatoire (Gestion > Journal > Corriger). Le stock d'un article dans un lieu est `sum(quantity)` sur ses mouvements.

**Hors ligne d'abord.** La caisse enregistre chaque vente dans IndexedDB avec un identifiant créé sur l'appareil, puis la synchronise (au retour du réseau, au retour au premier plan et toutes les 5 secondes). Le serveur ignore un identifiant déjà reçu : une vente rejouée n'est jamais comptée deux fois. Un indicateur discret montre « en ligne », « hors ligne » ou « N en attente ». Le service worker garde l'application en cache pour qu'elle se rouvre sans réseau.

**Multi-club par la base.** Toutes les tables portent un `club_id`. Les politiques RLS de Postgres limitent chaque requête aux clubs dont l'utilisateur est membre, avec la permission requise. Les écritures sensibles (vente, transfert, inventaire, correction) passent par des fonctions SQL qui vérifient les droits et écrivent les mouvements dans une seule transaction.

**Bénévoles sans compte.** Une tablette du club est appairée une fois par un responsable (QR code). Un bénévole qui rejoint depuis son téléphone scanne le QR affiché, choisit son prénom et tape son PIN à 4 chiffres. Il reçoit une session d'appareil révocable, limitée au club et à ses permissions.

## Pile technique

- Next.js (App Router, TypeScript), Tailwind CSS, déployé sur Vercel.
- Supabase : Postgres, Auth, RLS, Realtime (vue en direct, file de réappro), Storage (logos).
- PWA : manifeste, service worker `public/sw.js`, notifications Web Push, IndexedDB (`idb`).
- Exports : CSV (séparateur `;`, virgule décimale, BOM pour Excel) et XLSX écrit à la main avec `fflate`. PDF avec `jspdf`.

```
src/app/            pages : caisse, tablette, rejoindre, connexion, guide, gestion/*
src/app/api/        routes serveur : invitations d'équipe, notifications push et e-mail
src/components/     interface (kit, caisse, gestion, réglages)
src/lib/            session, client Supabase, file hors ligne, exports, journal, palette
supabase/migrations schéma, sécurité, opérations, accès, bilans, création de club, démo, plateforme
supabase/seed.sql   club de démonstration (développement uniquement)
scripts/            club:create, pile locale sans Docker, génération des icônes
tests/              intégration SQL (vitest) et parcours navigateur (Playwright)
```

## Rôles et permissions

Trois rôles sont créés avec chaque club, tous modifiables dans Gestion > Équipe et rôles, où l'on peut aussi en créer d'autres.

| Rôle | Permissions |
|---|---|
| Admin | toutes |
| Responsable | caisse, réappro, casse, offerts, soirées, réceptions, transferts, inventaires, stock, commandes, bilans |
| Bénévole (rôle par défaut des nouveaux bénévoles) | caisse, demander un réappro, signaler une casse, offerts |

Permissions disponibles : `caisse`, `reappro_demander`, `casse_signaler`, `offerts`, `soirees`, `receptions`, `transferts`, `inventaires`, `stock_voir`, `commandes`, `bilans`, `catalogue`, `equipe`, `reglages`. Un club garde toujours au moins un administrateur actif.

## Développement local

Prérequis : Node 22, Postgres 16.

```bash
npm install
```

### Base de données

Avec Docker et la CLI Supabase, la configuration de `supabase/` suffit :

```bash
npx supabase start
```

```bash
npx supabase db reset
```

Sans Docker, `scripts/dev-stack/stack.sh` lance un Postgres local avec GoTrue (Supabase Auth), PostgREST et une petite passerelle sur le port 54321. Placez les binaires `auth` (avec son dossier `migrations/`) et `postgrest` dans `.dev-stack/bin`, puis :

```bash
npm run db:reset
```

```bash
npm run db:start
```

La commande affiche les clés anon et service_role à mettre dans `.env.local` (voir `.env.example`). Realtime et Storage ne sont pas fournis par cette pile : la vue en direct se rafraîchit alors toutes les 10 secondes et l'envoi de logo échoue.

### Application

```bash
npm run dev
```

Comptes de démonstration créés par `supabase/seed.sql` :

| Accès | Identifiants |
|---|---|
| Admin (MJAGENCY) | `admin@comptoir.demo` / `comptoir-demo` |
| Responsable | `resp@comptoir.demo` / `comptoir-demo` |
| Bénévoles | Léa, Hugo, Manon, Yanis, Chloé, Nathan, Inès, Théo, Camille, PIN `1234` |

Le service worker n'est enregistré qu'en production (`npm run build && npm start`). Pour l'essayer en développement : `localStorage.setItem('comptoir-sw-dev', '1')` dans la console, puis recharger.

### Tests

```bash
npm run test:db
```

Tests d'intégration SQL : RLS entre clubs, mouvements en ajout seul, ventes idempotentes, CMP, recettes, droits.

Les parcours navigateur se lancent un par un sur une base fraîche, application démarrée :

```bash
npm run db:reset && npm run db:start && node tests/e2e/step3-caisse.mjs
```

`step10-pwa.mjs` vise un serveur de production (`BASE=http://localhost:3100` par défaut) : manifeste, service worker, caisse rechargée hors ligne, ventes synchronisées, notification push et absence de débordement sur téléphone.

## Mode démo (sans Supabase)

Sans `NEXT_PUBLIC_SUPABASE_URL` (ou avec `NEXT_PUBLIC_DEMO=1`), l'application tourne entièrement dans le navigateur. Une vraie base Postgres (PGlite, en WebAssembly) remplace Supabase, avec le même schéma, les mêmes règles d'accès et les données d'exemple.

- Au `npm run build`, `scripts/demo/build-db.mjs` construit la base de démonstration dans `public/demo/` (environ 12 Mo, téléchargés à la première visite). `npm run demo:db` la reconstruit à la main.
- Comptes : `admin@comptoir.demo` et `resp@comptoir.demo`, mot de passe `comptoir-demo`. Pour les bénévoles, le PIN est 1234. Sur la page de connexion, les boutons « Entrer comme… » font la connexion en un clic.
- Les données restent dans le navigateur de la personne qui teste : rien n'est partagé entre deux appareils. Le bouton « Réinitialiser la démo » du menu remet tout à zéro.
- La démo ne s'ouvre que dans un onglet à la fois. Les notifications push et les e-mails ne sont pas envoyés, et un téléphone ne peut pas rejoindre la caisse par QR code.

## Mise en production

1. **Projet Supabase dédié.** Créez un projet (région UE). Dans Authentication > Providers, activez l'e-mail et les connexions anonymes (utilisées par les bénévoles).
2. **Migrations.** Appliquez `supabase/migrations/*.sql` dans l'ordre des noms de fichier, avec `npx supabase link` puis `npx supabase db push`, ou en les collant une à une dans l'éditeur SQL. **N'exécutez pas `seed.sql` en production** : il crée des comptes de démonstration au mot de passe connu.
3. **Premier club.** Avec `DATABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL` et `SUPABASE_SERVICE_ROLE_KEY` dans `.env.local` :

   ```bash
   npm run club:create -- --nom "Arago de Sète" --court "Arago" --slug arago-sete --ville "Sète" --couleurs "#0B3D91,#FFFFFF,#F2C230" --admin-email bureau@exemple.fr --admin-nom "Prénom"
   ```

   Le script crée le club avec ses rôles, sa réserve, trois comptoirs et trois caisses, le catalogue de départ et ses prix. Il crée aussi le compte administrateur et affiche un mot de passe provisoire (ou utilisez `--admin-mdp`). Ajoutez `--pin 1234` pour que l'admin puisse aussi tenir une caisse. Si l'e-mail a déjà un compte, ce compte est réutilisé : un admin MJAGENCY peut ainsi gérer plusieurs clubs et passer de l'un à l'autre dans le menu.
4. **Clés de notification.** Générez une paire VAPID :

   ```bash
   npx web-push generate-vapid-keys
   ```

   Pour les e-mails d'alerte, créez une clé [Resend](https://resend.com) et vérifiez le domaine d'envoi. Sans ces clés, l'application fonctionne mais n'envoie pas d'alerte.
5. **Vercel.** Importez le dépôt et renseignez les variables de `.env.example` (sauf `DATABASE_URL`, inutile à l'exécution). `SUPABASE_SERVICE_ROLE_KEY` et `VAPID_PRIVATE_KEY` restent côté serveur : ne les préfixez jamais par `NEXT_PUBLIC_`.
6. **Supabase Auth.** Dans Authentication > URL Configuration, indiquez l'adresse Vercel comme Site URL.

## Vendre COMPTOIR à un autre club

Un club de plus, c'est une commande `npm run club:create` sur le même projet : les données sont séparées par RLS et l'application prend le nom, le logo et les couleurs du club connecté. Ensuite, dans Gestion > Réglages, le club :

- envoie son logo. COMPTOIR propose alors trois couleurs tirées du logo (bouton « Utiliser ces couleurs »), avec une alerte si le contraste du texte devient insuffisant ;
- renomme ses lieux et caisses, saisit ses fournisseurs, choisit qui reçoit les alertes ;
- règle le début de saison, la perte pression, l'alerte DLC, la couverture de la liste de commande, le délai d'annulation et les raccourcis du rendu de monnaie.

Les prix, recettes et seuils d'alerte se règlent dans Gestion > Produits et prix, les bénévoles et leurs PIN dans Gestion > Équipe et rôles.

## Limites connues

- Le paiement par carte n'est pas relié au TPE : le bénévole encaisse sur le terminal puis touche « CB » dans COMPTOIR.
- Hors ligne, la caisse vend sur le dernier stock connu ; les autres écrans (réceptions, inventaire…) demandent le réseau.
- Les couleurs officielles de l'Arago n'ont pas pu être confirmées de façon fiable : la palette par défaut est un bleu marine, blanc et jaune, à ajuster dans les réglages ou à tirer du logo.
- La pile locale sans Docker ne fournit ni Realtime ni Storage : ces deux parties n'ont été vérifiées que par le code et doivent être essayées sur le projet Supabase réel.
