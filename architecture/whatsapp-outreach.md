# Démarchage des restaurants par WhatsApp (migration 115)

Le super-administrateur donne l'ordre à l'agent admin ; un **agent à part** (`services/whatsapp/outreach/`)
écrit aux restaurants qui ne connaissent pas Yaammoo. Décisions du 25/12/2026 : rien n'est
automatique ; chaque message d'un restaurant est transmis à l'administrateur avec des réponses
proposées, et rien ne repart sans sa validation (mode `manual`, défaut depuis la migration 117) ;
pas de limite d'envois par jour.

**Pourquoi un agent à part** : l'agent admin ne parle qu'à l'administrateur, comme pour l'agent des
boutiques et l'agent relais. L'agent de recrutement (migration 106) commence par une invitation à
vendre sur l'app : il n'intervient ici qu'après l'accord du restaurant.

## Règles tenues par le code (pas seulement par les consignes du modèle)

| Règle | Où |
|---|---|
| Aucun premier message sans ordre ; liste complète envoyée AVANT les boutons Confirmer / Annuler | `outreachAdmin.actions.outreach_send` (`detail`), `adminActions.propose` |
| Un seul premier message par restaurant (nouvel essai seulement s'il n'a pas été livré), réservé en base avant l'envoi | `waOutreach.claimFirstSend` |
| Plafond par jour (heure de Douala), relu avant chaque envoi | `outreach_daily_cap` (1000 = sans limite en pratique ; 0 = coupé ; clé absente = 0) |
| Aucune réponse sans validation (mode `manual`), notes vocales et boutons compris ; texte exact montré avant Confirmer | `outreachAgent.reportWithDrafts`, `outreachDraft.service`, `voiceNotes.listen`, `outreach_reply` |
| Modèle non approuvé sur le numéro d'envoi : rien n'est proposé | `outreach.planSend` |
| L'application n'est expliquée qu'à un restaurant intéressé : proposition et explication sont des textes fixes ; un accord écrit doit citer un message réellement reçu ; un texte du modèle ou dicté qui en parle avant est refusé | `outreachTools.present_app`, `outreachTexts.isPitch`, `outreachAgent.finalize`, `outreach_reply` |
| Mode `auto` seulement : la première réponse dit qui écrit. En `manual`, ni présentation d'assistant ni ligne STOP (décision du 25/12/2026 : l'administrateur valide chaque message) ; un STOP reçu reste respecté | `outreachAgent.finalize`, `outreachDraft` |
| STOP ou refus : plus aucun message, sans accusé, même pour les autres agents | `outreachAgent.onStop`, `merchantChannel.send` |
| Menu et logo : accord daté avec sa preuve. Sans lui, boutique relais possible sur ordre de l'administrateur, à son vrai nom, puis demande de confirmation avec le lien (`relay_confirm`) ; STOP ou refus : boutique masquée | `menu_consent_at`, `logo_consent_at`, `media_consent_proof`, `relayAdmin.outreachBlock`, `relayOwner.hideRelayShop` |

## Réponses proposées (mode `manual`)

`outreachDraft.draft` lit la conversation et propose 2 ou 3 réponses (texte exact, ou message fixe :
`application`, `presentation`, `essai`, `menu_logo`), sans rien envoyer ; elles suivent le message du
restaurant dans le compte rendu. L'administrateur en choisit une, la corrige ou dicte la sienne ;
l'agent admin montre le texte exact puis les boutons (`outreach_reply`). L'adresse et la récupération
sont enregistrées au passage. Accord écrit : `outreach_reply { question: "presentation", accord }`, ou
`outreach_consent` (menu, logo), avec ses mots exacts retrouvés dans un message reçu. Modèle
indisponible ou sans proposition utilisable : question de la prochaine étape (`outreachTexts.defaultReply`).

Contre les confusions de l'agent admin (vécu le 25/12/2026) :

- question du délai : phrase fixe `outreachTexts.PREP_QUESTION` (nous commandons, le restaurant
  prépare, NOTRE livreur vient) ;
- texte corrigé ou dicté : proposé tout de suite avec les boutons, sans « Souhaitez-vous que je
  l'envoie ? » ; une nouvelle version annule l'ancienne (`adminActions.propose`) ;
- `demarchageEnCours` dans l'état de l'agent admin : derniers messages, déjà su et prochaine étape
  de chaque restaurant qui a répondu (`outreachAdmin.inProgress`) ;
- message cité journalisé avec son début et sa fin (`conversationLog.shortQuote`) ; compte rendu sans
  premier message répété ni adresse de photo (`outreachTexts.readable`).

## Déroulé

Étapes visées par les propositions en mode `manual`, suivies seul par l'agent en mode `auto` (en
`manual`, l'agent de recrutement ne prend jamais la main).

1. Liste : `outreach_add` (agent admin) ou import SQL. Rien n'est envoyé.
2. `outreach_send` : ouverture `retrait` par défaut (`yam_demarchage_livreur`) : salutation, notre
   livreur peut-il récupérer une commande sur place (`save_pickup`), et dans quelle ville et quel
   quartier (`save_location`), sans insister. Ouverture `menu` (`yam_relais_menu_jour`) sur demande.
3. Au bout de combien de temps une commande est prête (`save_prep_time`, `prep_time`, migration 118).
4. Application proposée (texte fixe, boutons). Intéressé : explication fixe, « Voulez-vous l'essayer ? ».
   Oui : statut `app` (en `auto`, l'agent de recrutement prend la suite : vidéos, création de la boutique).
5. Pas intéressé, option de secours : son accord pour son nom, son logo et son menu avec les prix ;
   commandes transmises sur WhatsApp, récupérées par notre livreur. Oui : accord daté (`relay_ok`),
   on demande le menu et le logo ; l'administrateur crée la boutique avec `relay_create`. Non : arrêt.

`outreachTexts.nextStep` calcule la prochaine étape : donnée au modèle et affichée dans le compte
rendu. L'administrateur peut la sauter ou discuter librement.

Statuts : `to_contact`, `contacted`, `talking`, `app`, `relay_ok`, `failed`, `stopped`.

## Pilotage par l'administrateur (`admin/outreachAdmin.js`)

Lecture et réglage : `outreach_list`, `outreach_conversation`, `outreach_files`, `outreach_templates`, `outreach_add`,
`outreach_guide` (retour en mode manuel, consigne). Confirmées : `outreach_send`, `outreach_reply`
(réponse choisie ou dictée, ou message fixe), `outreach_consent`, `outreach_reopen` (seulement si le
restaurant a réécrit après son arrêt), `outreach_auto` (l'agent répond seul à UN restaurant :
seulement s'il le demande clairement, et après Confirmer).

Compte rendu (`outreach.report`) : tous les messages échangés depuis le dernier (`reported_at`), à
l'administrateur qui a lancé l'envoi, mot pour mot (texte long : plusieurs messages). Sa fenêtre de
24 h fermée : alerte `yam_alerte_admin`.

Fichiers (`outreachForward.forward`, avant tous les agents) : photo, note vocale, vidéo, document,
autocollant et position d'un restaurant sont renvoyés tels quels à cet administrateur, avec le nom du
restaurant ; la transcription d'une note vocale suit dans le compte rendu. Fenêtre de 24 h fermée :
WhatsApp refuse les fichiers, seule l'alerte part. Échec : il en est prévenu.

`outreach_files` (`outreachForward.resend`) : à sa demande (« renvoie-moi le vocal et le menu de … »),
les fichiers (10 au plus) lui sont renvoyés, à lui seul : tous ceux des 7 derniers jours (conservation
chez Meta), puis les plus anciens (photos, PDF, notes vocales, vidéos) depuis notre copie
(`ai_conversation_retention_days`, 60). Ils sont retrouvés dans l'historique du module (`GET /whatsapp/messages`) : le journal
`wa_conversation_messages` ne garde pas l'identifiant du fichier. Un menu PDF pas encore gardé est
rangé et lu à cette occasion (whatsapp-ai.md, « PDF »).

`types` prend plusieurs types à la fois (vocal ET PDF). Le compte rendu final est écrit par le code
(`admin/resentFiles.js` : fichiers partis, échecs, autres fichiers reçus de lui) et remplace ce que le
modèle en dit : le 31/12/2026, il annonçait « plus disponible » un vocal qui venait de partir.

## Aiguillage

STOP et numéros arrêtés avant tous les agents de marchands ; conversation après l'agent relais, avant
l'agent de recrutement. Notes vocales : comme un marchand relais (pas de boutons de confirmation).
`voiceNotes` est enregistré AVANT les agents de démarchage et de recrutement (`merchantOrders`), qui
prennent tous les autres médias ; corrigé le 28/12/2026 : les vocaux n'étaient plus transcrits.

## Numéro d'envoi

`outreach_sender` = `main` : le numéro de Yaammoo de l'environnement. Des signalements peuvent faire
baisser la qualité de ce numéro, voire le bloquer : commandes des boutiques WhatsApp et codes de
connexion ([auth-phone.md](./auth-phone.md)) partiraient du même. `dedicated` : un numéro à part, une
autre appli du module (un numéro par appli) dont le relais pointe vers `/whatsapp/webhook`, avec les
secrets `WHATSAPP_OUTREACH_API_KEY` et `WHATSAPP_OUTREACH_WEBHOOK_SECRET`. Le numéro qui a écrit en
premier à un restaurant (`channel`) garde toute sa conversation. Les modèles sont propres à chaque numéro.

## Modèles

`node scripts/submit-outreach-template.js status` : numéro d'envoi et état (lecture seule). Sans
argument : liste d'abord, puis soumet seulement les modèles absents (`yam_demarchage_livreur`,
`yam_relais_menu_jour`, et `yam_relais_commande` pour les commandes qui suivent).
