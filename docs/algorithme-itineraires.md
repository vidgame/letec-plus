# L'algorithme d'itinéraires du site

Comment le site cherche un trajet, calcule le risque de le rater et choisit celui qu'il recommande ; puis les expériences qui ont fixé les réglages et la façon de les refaire. L'app Android a son propre calcul, non décrit ici.

État au 31 décembre 2026, sur la branche `test/stib-delijn` et sur le [site de test](https://halte-test.norlide.com).

## En bref

Un trajet qui arrive à 9 h 00 mais rate une fois sur deux sa correspondance ne vaut pas un trajet sûr qui arrive à 9 h 05. L'algorithme compare donc l'heure où l'on arrive **en moyenne**, trajet de rattrapage compris, et pas l'heure prévue.

1. **Chercher** beaucoup de trajets possibles, avec les bus tels qu'ils roulent.
2. **Estimer** pour chacun la chance de rater chaque véhicule, et l'heure d'arrivée si cela arrive.
3. **Noter** : arrivée moyenne, incertitude, risque, effort.
4. **Trier et masquer** les trajets qu'un autre bat nettement.
5. **Recalculer** à chaque nouvelle donnée en direct.

Tout se passe dans le navigateur, dans un worker : aucun serveur ne reçoit le trajet.

## Où est le code

| Fichier (`web/src/`) | Rôle |
|---|---|
| `planner.ts` | recherche, trajets de rattrapage, note, tri |
| `ontime.ts` | heures réelles des courses, d'après le direct |
| `risk.ts` | chance de rater un véhicule, heure de départ conseillée, seuils d'alerte |
| `delays.ts` | statistiques de retard (données seulement) |
| `planner.worker.ts` | lance la recherche hors de la page |
| `main.ts` | affichage, et mise à jour avec le direct (`renderJourneys`, `journeyRisks`) |
| `live.test.ts`, `units.test.ts`, `../e2e/risk.spec.ts` | tests |

## 1. Chercher les trajets

**Choisir les lignes** (`candidateRoutes`). Seules les lignes utiles sont téléchargées : 160 au plus, dans un couloir autour de la ligne droite (détour permis : la moitié de la distance plus 8 km) et reliées aux deux bouts par assez peu de changements (le minimum possible, plus deux).

**Appliquer le direct** (`runTimes`). Pour un départ à moins de deux heures, chaque course prend ses heures réelles :

- la prévision du réseau d'abord ; sinon, pour le TEC, la position GPS du bus ;
- après le dernier arrêt annoncé, le même retard est gardé jusqu'au bout ;
- une course supprimée disparaît, un arrêt non desservi ne sert plus à monter ni à descendre.

Si le direct ne répond pas en 4 s, la recherche part sur l'horaire.

**Chercher** (`raptor`). C'est l'algorithme RAPTOR : pour 1, 2, 3… véhicules, l'arrivée la plus tôt possible. On le relance après chaque départ trouvé, sur quatre heures, avec cinq réglages :

| Réglage | Passages |
|---|---|
| normal : 2 min au moins par correspondance | 10 |
| 4 min au moins | 4 |
| 6 min au moins | 4 |
| 10 min au moins | 4 |
| peu de marche : 3 min aux deux bouts, 80 m entre deux arrêts | 4 |

Les réglages à 4, 6 et 10 min servent à **trouver** des trajets plus sûrs. Sans eux, le choix n'aurait que des trajets serrés à comparer.

**Abandonner tôt** (`leastTimes`, `limitsFrom`). Le temps minimal de chaque arrêt à la destination est calculé une fois, à l'envers : chaque véhicule à son plus rapide, sans attente. Un chemin qui, même ainsi, arriverait après un trajet déjà trouvé est abandonné aussitôt. Les trajets de rattrapage partent de ce que la recherche connaît déjà et, d'une minute à l'autre, resservent tant que leur premier véhicule n'est pas parti. Rien n'est approché : aucune heure d'arrivée ne change. Entre deux trajets à égalité (mêmes heures, autant de véhicules), celui qui reste peut différer.

**Bus qui se doublent** (`inOrder`). RAPTOR suppose que les courses d'une même ligne ne se doublent pas. Avec des retards, cela arrive : elles sont alors rangées dans des listes séparées.

**Contrôle.** `planner.test.ts` compare la recherche à un calcul exhaustif, sur des réseaux tirés au hasard, avec et sans retards. À sa mise en place, 50 840 calculs ont aussi été comparés un par un à l'ancienne version, sur les vrais horaires et avec des retards simulés : aucun moins bon, 15 meilleurs.

Limites : 6 correspondances, 500 m à pied entre deux arrêts, 2 h d'attente, 8 h de trajet.

## 2. Estimer le risque

### Les retards sont des listes, pas une moyenne

`delays.ts` contient, pour chaque cas, **vingt retards également probables**, en dixièmes de minute. Les cas dépendent du réseau, du moment (pointe, journée, soir) et, sauf pour `FORECAST`, du type de véhicule.

| Table | Ce qu'elle donne | Découpée selon |
|---|---|---|
| `USUAL` | retard par rapport à l'horaire, sans direct | temps depuis le début de la course |
| `FORECAST` | erreur du direct | temps avant le passage |
| `RIDE` | retard pris pendant le trajet à bord | durée à bord |

### De véhicule en véhicule (`journeyRisk`)

1. On part des vingt heures d'arrivée possibles du premier véhicule.
2. On ajoute la marche, puis on compare aux vingt heures de départ possibles du suivant : la part des cas où l'on arrive trop tard est le risque de la correspondance.
3. On ne garde que les cas où elle réussit. Un bus **parti en retard** est plus facile à attraper, mais ce retard passe à la correspondance suivante.
4. On ajoute le retard pris à bord, et on recommence.

C'est ce qui fait que les retards s'accumulent. Multiplier des risques calculés séparément donnerait un résultat faux.

`TOGETHER` (0,25) : avec le direct, deux véhicules au même arrêt subissent en partie les mêmes bouchons. Un quart de l'erreur est supposé commun et ne les sépare pas.

### Le premier véhicule (`firstRisk`, `readyAt`)

Un bus annoncé en retard en rattrape souvent une partie. L'heure conseillée à l'arrêt précède donc l'heure annoncée :

| Départ annoncé dans | Marge |
|---|---|
| moins de 5 min | 1 min |
| 5 à 15 min | 2 min |
| 15 à 30 min | 4 min |
| plus de 30 min | 6 min |

Jamais avant l'horaire, ni avant que l'on puisse y être à pied. Pour la **STIB**, c'est l'heure de l'horaire qui est conseillée : ses grands retards annoncés sont trop souvent ceux d'un autre véhicule de la ligne.

Le risque du premier véhicule suppose que l'on est à l'arrêt 2 min avant l'heure conseillée (`EARLY`).

### Si l'on rate (`wayOn`, `outlook`)

Pour chaque véhicule du trajet, on cherche le meilleur trajet de rattrapage **depuis l'arrêt où l'on est resté**, toutes lignes confondues. Le trajet devient une liste de fins possibles, chacune avec sa chance et son heure d'arrivée. On en tire :

- `mean` : l'arrivée moyenne ;
- `spread` : l'écart type ;
- `miss` : la chance de rater au moins un véhicule.

Si un retard connu après la recherche fait arriver le voyageur trop tard pour ce rattrapage (`backBy`), il est remplacé par le véhicule suivant de la même ligne qui part après son arrivée réelle à l'arrêt (`there`, `nextAfter`).

`GONE` (2 %) ajoute, à chaque correspondance, la chance que le véhicule ne vienne jamais. `STRANDED` (240 min) est la perte comptée quand rien ne permet de continuer, et la perte maximale dans les autres cas.

## 3. Noter

« Recommandé » est le trajet à la note la plus basse, en minutes (`score`) :

```
A    = mean + 0,5 × spread + 15 × miss
note = A + 0,2 × (A − départ) + 5 × correspondances + 0,5 × minutes à pied
```

| Terme | Pourquoi |
|---|---|
| `0,5 × spread` | entre deux trajets de même moyenne, le plus régulier |
| `15 × miss` | rater un bus est pénible, même quand on perd peu de temps |
| `0,2 × (A − départ)` | sans lui, partir deux heures plus tôt pour attendre en route passait premier |
| `5` et `0,5` | l'effort de changer et de marcher |

« Arriver à » (`scoreBy`) cherche le départ le plus tardif qui arrive encore à temps :

```
note = 3 × minutes de retard moyennes + 20 × chance d'être en retard − départ + effort
```

L'effort est celui de la première formule : 5 par correspondance et 0,5 par minute à pied.

## 4. Masquer (`worthShowing`)

Un trajet est retiré de la liste dans ces cas :

- **Dominé** : un autre part au moins aussi tard, arrive au moins aussi tôt en moyenne, sans plus de changements, de marche ni de risque.
- **Même premier véhicule** : la même comparaison sans le risque, si l'autre trajet réussit plus d'une fois sur deux. Le choix se fait alors en route.
- **Battu de loin** : un autre, partant au plus 10 min plus tôt, a une note meilleure de 20 points ou plus. L'écart exigé tombe à 0 si le trajet a au moins deux correspondances de plus.
- **Plus souvent raté que réussi** (`miss` ≥ 50 %) : un autre a au moins 25 points de risque en moins et arrive en moyenne au plus 15 min plus tard, avec la même limite de 10 min au départ.

Ces règles traduisent des demandes précises : ne pas montrer un trajet de 10 min plus court mais 80 % plus risqué, ni cinq heures de plus pour gagner 30 % de fiabilité, ni une foule de correspondances pour un peu de sûreté. Elles ont leurs tests dans `live.test.ts`.

## 5. Suivre le direct et prévenir

À chaque mise à jour, `renderJourneys` recalcule le risque, la note et l'ordre. Le trajet recommandé ne cède sa place que si un autre fait mieux de 3 points, pour ne pas changer sans arrêt.

Une correspondance ou un premier départ est signalé (`isRisky`) :

- s'il est raté 1 fois sur 4 ou plus, sauf si cela coûte moins de 5 min ;
- s'il est raté 1 fois sur 10 ou plus et que cela coûte 30 min, ou qu'il n'y a rien après ;
- toujours, pour une correspondance que le direct donne déjà perdue.

## Les expériences

### Mode opératoire

**Données.** Passages réels, horaires et direct archivés de [MobilityTwin.Brussels](https://mobilitytwin.brussels/doc/) (ULB), qui demande une clé personnelle. Leur licence n'est pas claire : seules les statistiques qui en sont tirées sont dans le dépôt. Ne jamais y ajouter la clé, les données brutes ou les horaires.

**Rejouer une journée :**

1. Construire les horaires de ce jour avec `web/tools/build_data.py`, options `--archive` et `--published`.
2. Tirer des paires d'arrêts au hasard, en favorisant ceux qui ont plus de lignes. En garder à courte et à longue distance, et entre réseaux.
3. Fixer l'horloge (`Date.now`) à l'heure de la recherche, et donner à `plan()` le dernier direct archivé **avant** cette heure, passé par le code du relais (`server/networks/feeds.mjs`).
4. Suivre le trajet avec les passages réels. Le voyageur est à l'arrêt 2 min avant l'heure conseillée et prend le premier véhicule de la ligne qui va où il faut.
5. S'il rate un véhicule, ou si celui-ci est supprimé, il refait une recherche depuis cet arrêt, avec le direct de ce moment-là.
6. Comparer deux versions sur **les mêmes recherches**.

**Pour que le résultat tienne :**

- séparer les jours de réglage et les jours de contrôle, et ne regarder les seconds qu'à la fin ;
- calculer la marge d'erreur en tirant au sort des trajets, pas des recherches : le même trajet à huit heures différentes n'est pas huit preuves ;
- plafonner les écarts d'arrivée (60 min ici), sinon quelques nuits passées à un arrêt décident de la moyenne ;
- regarder les pires cas un par un.

**Pièges rencontrés :**

- Un trajet bloqué compté comme 4 h de retard gonflait le gain. Les chiffres ci-dessous sont corrigés.
- Le voyageur simulé refaisait sa recherche avant l'heure affichée, retrouvait le même bus et tournait en rond. Il attend maintenant 3 min après cette heure.
- Dans l'archive du TEC, des courses marquées « supprimées » ont roulé. Seules celles sans aucun passage comptent.
- L'archive de la STIB est reconstruite et ne signale aucune suppression.

### Expérience 1 : les statistiques de retard

Environ 35 millions de passages, d'août 2025 à décembre 2026, un jour sur quatre mis de côté. Sur 39 000 voyages reconstitués avec ces jours-là : 17,2 % de voyages avec une correspondance ratée annoncés, 15,5 % réels.

### Expérience 2 : quelle façon de choisir ?

Dix journées de 2026 : cinq pour régler (2 815 recherches), cinq pour contrôler (1 567). Une recherche sur deux se fait avec le direct, reconstitué : le retard au dernier arrêt desservi, gardé jusqu'au bout. Résultats du contrôle :

| Façon de choisir | Arrivée par rapport à l'ancien classement | Au moins une correspondance ratée | Retard dépassé 1 fois sur 20 |
|---|---|---|---|
| Ancien classement (temps de correspondance seulement) | — | 27 % | 67 min |
| Arrivée prévue la plus tôt | 1,3 min plus tôt | 33 % | 64 min |
| Jamais plus de 25 % de risque | 4,6 min plus tard | 17 % | 49 min |
| Arrivée tenue 4 fois sur 5 | 0,2 min plus tôt | 25 % | 59 min |
| 45 min × le risque | 1,7 min plus tôt | 21 % | 61 min |
| Arrivée moyenne seule | 2,9 min plus tôt | 26 % | 59 min |
| **Retenue** | **2,4 min plus tôt** | **21 %** | **56 min** |

L'arrivée moyenne seule fait gagner un peu plus de temps, mais rate plus souvent. Fuir le risque à tout prix coûte trop de temps. Autour des valeurs retenues, les résultats bougent à peine.

« L'ancien classement » est proche de celui du site officiel, sans être identique : il profitait déjà du direct et de 6 correspondances.

### Expérience 3 : à quoi sert le direct ?

10 décembre 2026, avec le vrai direct archivé. Erreur moyenne sur l'heure de passage, horaire → direct, en minutes :

| Passage dans | TEC | De Lijn | STIB |
|---|---|---|---|
| 0 à 5 min | 3,1 → 1,9 | 3,7 → 1,8 | 2,5 → 2,2 |
| 15 à 30 min | 3,3 → 3,1 | 4,5 → 3,4 | 2,8 → 2,9 |
| 30 à 60 min | 3,7 → 3,7 | 5,5 → 4,7 | 3,2 → 3,4 |

Le direct aide surtout pour les véhicules proches. Entre 30 et 60 min, il ne couvre qu'un passage sur quatre. Son plus grand apport : éviter les courses supprimées (premier problème de 37 trajets avec l'horaire, de 4 avec le direct).

Cette expérience a montré un défaut : sur 120 trajets dont le direct repoussait le départ, le premier véhicule était raté 18 fois, contre 3 en suivant l'horaire. D'où la marge et le risque du premier véhicule.

### Expérience 4 : la marge et le premier véhicule

Avec le direct, avant → après :

| | 10 décembre (1 168 recherches) | Contrôle : 15 octobre, 1er novembre, 1er décembre (859) |
|---|---|---|
| Premier véhicule raté | 7,2 → 5,1 % | 4,7 → 3,8 % |
| Au moins un véhicule raté ou supprimé | 25,2 → 22,9 % | 20,0 → 19,0 % |
| Risque annoncé après / réel (hors suppressions) | 21,0 / 22,5 % | 19,2 / 18,6 % |
| Arrivée | 1,0 min plus tôt | inchangée (0,2 min, dans la marge d'erreur) |
| Nouveau code : direct face à l'horaire seul | 1,2 min plus tôt | 1,5 min plus tôt |

Les marges ont été choisies sur le 10 décembre : **la colonne de contrôle est la plus honnête.** Les trois jours ont été tirés au hasard parmi ceux jamais utilisés.

### Expérience 5 : l'API de De Lijn et l'envoi compact

31 décembre 2026, vers 18 h 30, après le passage à la propre API de De Lijn et au format `/v2` ([temps-reel.md](temps-reel.md)). Huit relevés du site de test en 7 min. L'heure donnée par `runTimes` au premier relevé, 3 min ou plus avant le passage, est comparée à celle du relevé où le véhicule arrive à l'arrêt :

| À 2 min près | Passages | Direct | Horaire seul |
|---|---|---|---|
| TEC | 2 261 | 95 % | 77 % |
| STIB | 1 393 | 95 % | 82 % |
| De Lijn | 3 239 | 95 % | 73 % |

L'heure d'arrivée vient des mêmes flux : ce n'est pas une mesure indépendante. Le retard annoncé, comparé à la position GPS au même instant, l'est davantage : à 2 min près pour 96 % de 987 véhicules de De Lijn et 93 % de 509 du TEC. La STIB ne dit pas quelle course fait un véhicule, elle ne peut pas être vérifiée ainsi.

Puis 120 recherches au hasard à Charleroi, Liège, Bruxelles, Anvers et Gand, avec les trois réseaux : aucune course supprimée, aucun véhicule déjà parti, aucune correspondance impossible. Trois recherches ne donnaient rien avec le direct alors que l'horaire proposait un trajet : une course supprimée, sans autre possibilité.

Un seul soir de réveillon et des prévisions à une dizaine de minutes au plus : cela vérifie que le direct est bien lu, pas les réglages.

## Limites connues

- **STIB :** le premier véhicule est encore raté dans 13 à 16 % des recherches, sur une centaine de cas par expérience.
- **Trajets directs :** le risque annoncé est trop prudent, environ 4 % contre 1 à 2 % réels.
- **Erreur du direct de la STIB** (`FORECAST`) : tirée d'une seule soirée, le 30 décembre 2026.
- **Peu de jours :** 14 journées rejouées en tout, trois en mai et les autres d'octobre à décembre, aucune en été.
- **Vitesse :** sur un serveur, avec les vrais horaires des trois réseaux et 60 recherches, la médiane est passée d'environ 230 à 50 ms et la plus lente de 1 718 à 350 ms (31 décembre 2026). **Toujours pas mesurée sur un vrai téléphone.**

## Changer un réglage

1. Lancer `npm test` et `npx playwright test` dans `web/`. Les tests de bon sens de `live.test.ts` protègent les règles de la partie 4.
2. Un changement de note, de seuil ou de marge se juge en rejouant des journées, jamais sur un exemple. Prendre des jours qui n'ont pas servi ici.
3. Garder ce qui aide sur les jours de contrôle, même si un autre réglage est meilleur sur les jours de réglage.
4. Reporter le résultat dans ce fichier, y compris s'il est décevant.

Jours déjà rejoués, tous en 2026 : 5, 7 et 9 mai ; 17, 19, 21 et 25 novembre ; 8, 11 et 13 décembre (expérience 2) ; 10 décembre (3 et 4) ; 15 octobre, 1er novembre et 1er décembre (4).
