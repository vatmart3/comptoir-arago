# Base de données COMPTOIR

Les migrations s'appliquent dans l'ordre de leur nom :

| Fichier | Contenu |
|---|---|
| `…0100_core_schema.sql` | tables, permissions, journal `stock_movements`, vue `stock_levels` |
| `…0200_security.sql` | RLS, fonctions d'accès (schéma `app`), table en ajout seul, gardes d'équipe |
| `…0300_operations.sql` | ventes et annulations, pertes, soirées et clôtures, réceptions et CMP, transferts, réappro, inventaires, corrections |
| `…0400_access.sql` | contexte de session, équipe et PIN, QR + PIN des bénévoles, tablettes |
| `…0500_reporting.sql` | bilan et suivi en direct des soirées, tableau de bord, consommations (liste de commande, suggestions d'ouverture) |
| `…0600_bootstrap.sql` | `app.bootstrap_club` (création d'un club avec son catalogue de départ) |
| `…0700_demo.sql` | `app.generate_demo_data` (définition seulement, rien n'est exécuté) |
| `…0800_platform.sql` | Realtime, buckets Storage, droits d'exécution |

`seed.sql` crée le club de démonstration et des comptes au mot de passe connu : **développement uniquement**. En production, créez chaque club avec `npm run club:create` (voir le README à la racine).
