# Infrastructure — Configuration & Secrets

## Rôle

Gestion centralisée configuration, variables d'environnement, secrets (clés API, credentials DB).

---

## Configuration Files

### `src/config/` Directory

| Fichier                | Rôle                                       |
| ---------------------- | ------------------------------------------ |
| `firebase.js`          | Init Firebase Admin SDK                    |
| `supabase.js`          | Init Supabase client                       |
| `dbProvider.js`        | Router DB_PROVIDER (Firestore vs Supabase) |
| `swagger.js`           | Config Swagger/OpenAPI                     |
| `multer.js`            | Upload fichiers (image)                    |
| `serviceAccountKey.js` | Charger Firebase service account           |
| `bird.js`              | Secret Bird (OTP) + région/URL déduites    |
| `whatsapp.js`          | Module WhatsApp : URL, clé API, secret     |
| `openrouter.js`        | OpenRouter (agent IA WhatsApp) : URL, clé  |
| `deliveryCode.js`      | Secret des codes de livraison (QR)         |
| `agora.js`             | Appels vocaux : identifiants du projet Agora |

### `.env` (gitignoré)

```bash
# Database Provider — `supabase` est la SEULE valeur supportée
# (la couche Firestore a été retirée ; toute autre valeur est ignorée avec un warn)
DB_PROVIDER=supabase

# Firebase — auth, push et storage UNIQUEMENT (plus de Firestore comme BD)
FIREBASE_PROJECT_ID=yaammoo-prod
FIREBASE_PRIVATE_KEY=-----BEGIN PRIVATE KEY-----...
FIREBASE_CLIENT_EMAIL=firebase-adminsdk-xxx@...
FIREBASE_DATABASE_URL=https://yaammoo-prod.firebaseio.com

# Supabase — base de données
SUPABASE_URL=https://xxx.supabase.co
SUPABASE_ANON_KEY=eyJxxx...
SUPABASE_SERVICE_KEY=eyJxxx...

# Versioning par version d'app : AUCUNE variable ici (R11). Tout est en base,
# settings_deployment : platform_min_app_version, platform_latest_app_version.

# Tarification — cache mémoire des réglages `settings_*` (ms)
# ⚠️ Les réglages EUX-MÊMES (marge, frais, campagne) sont en BASE, pas ici :
#    ce sont des décisions commerciales à basculer sans redéploiement.
#    Répartis par catégorie depuis la migration 046 (settings_pricing,
#    settings_delivery, settings_withdrawal, settings_deployment, settings_auth,
#    puis settings_notification, settings_client, settings_test).
SETTINGS_CACHE_TTL_MS=30000

# Bird — auth par numéro de téléphone (OTP WhatsApp/SMS)
# SEUL le secret est ici. Les réglages (cooldown de renvoi, durée annoncée,
# indicatif par défaut, timeout) sont en base : table `settings_auth`, préfixe
# `otp_`, modifiables à chaud via PATCH /settings/:key.
# Voir architecture/auth-phone.md
BIRD_API_KEY=bk_us1_xxxx...              # région et URL déduites de la clé
# BIRD_REGION=us1                        # optionnel, surcharge la région déduite
# BIRD_API_URL=https://us1.platform.bird.com  # optionnel, si Bird change de domaine

# Agora — voix des appels livreur <-> client (console Agora > projet, 32 caractères
# hexadécimaux chacun). Absents : appels coupés, bouton caché. Réglages en base :
# settings_app, clés `call*`. Voir architecture/calls.md
AGORA_APP_ID=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx            # envoyé aux téléphones
AGORA_APP_CERTIFICATE=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx   # SECRET : signe les jetons et clés d'appel

# Site dont les liens /shop/<id> ouvrent l'app : lien d'appel envoyé au livreur sur
# WhatsApp. NON secret : posé dans fly.toml et fly.dev.toml. Absent : fiche sans lien.
APP_LINK_URL=https://yaammoo.rauval.com

# Module WhatsApp de rauval-backend (appli « Yaammoo ») — architecture/whatsapp.md
# Délai des appels en base : settings_app.whatsapp_timeout_ms
WHATSAPP_MODULE_URL=https://rauval-backend.fly.dev/whatsapp
WHATSAPP_API_KEY=rvk_...                 # clé x-api-key de l'appli Yaammoo
WHATSAPP_WEBHOOK_SECRET=whsec_...        # vérifie X-Rauval-Signature des événements reçus

# Qezaly (comptes Netflix des bonus) — architecture/bonus-netflix.md
# Adresse et nom NON secrets : posés dans fly.toml et fly.dev.toml. Secret absent :
# livraison à la main, comme avant. Un secret différent en prod et en test, identique
# à PARTNER_YAAMMOO_SECRET / PARTNER_YAAMMOO_TEST_SECRET côté Qezaly.
QEZALY_API_URL=https://qezaly-backend-dev.fly.dev/api
QEZALY_PARTNER_NAME=yaammoo              # yaammoo-test sur le backend de test
QEZALY_PARTNER_SECRET=...                # signe les demandes, vérifie les événements reçus

# OpenRouter (agent IA des boutiques WhatsApp) — architecture/whatsapp-ai.md
# Modèles, interrupteur, délai en base : settings_app.ai_*
OPENROUTER_API_URL=https://openrouter.ai/api/v1
OPENROUTER_API_KEY=sk-or-...             # clé du compte OpenRouter

# Codes de livraison du QR client (HMAC de l'id de commande) — architecture/orders.md
# Le changer invalide les QR déjà affichés.
DELIVERY_CODE_SECRET=...

# Payments
MOBILEWALLET_URL=https://api.mobilewallet.com
MOBILEWALLET_YAAMMOO_KEY=sk_live_xxxx...      # clé API de l'app Yaammoo (HTTP + socket)
# L'agrégateur actif n'est PAS ici : settings_deployment.payment_aggregator
# (migration 065, pawapay | digikuntz), modifiable à chaud.
# Délai artificiel avant de servir GET /payment-page (test du squelette côté app)
# Absent ou 0 = aucun délai
PAYMENT_PAGE_DELAY_MS=0

# Keep-alive Supabase (src/utils/supabaseKeepAlive.js) : un projet de plus =
# 2 variables, sans recoder. Ex. projet Rauval :
#   URL : Project Settings > API > Project URL
#   KEY : OBLIGATOIREMENT la clé service_role (Project Settings > API Keys >
#         Legacy API Keys > service_role, commence par eyJ...).
#         ⚠️ anon et sb_publishable_... sont refusées (401) : le ping lit
#         /rest/v1/, réservé à la service_role.
KEEPALIVE_RAUVAL_SUPABASE_URL=https://<ref>.supabase.co
KEEPALIVE_RAUVAL_SUPABASE_KEY=<clé service_role du projet Rauval>

# Push Notifications
FCM_PROJECT_ID=yaammoo-fcm
EXPO_ACCESS_TOKEN=ExponentPushToken[xxx]

# Server
NODE_ENV=production                      # ou 'development'
PORT=3000
API_URL=https://api.yaammoo.com

# Logging & Monitoring
SENTRY_DSN=https://xxx@sentry.io/xxx
LOG_LEVEL=info                           # debug, info, warn, error

# Optional: Redis (caching future)
REDIS_URL=redis://localhost:6379
```

---

## Database Provider Pattern

### `src/config/dbProvider.js`

```javascript
const DB_PROVIDER = process.env.DB_PROVIDER || 'firestore';

console.log(`[dbProvider] mode=${DB_PROVIDER}`);

module.exports = {
  getProvider: () => DB_PROVIDER,
  isFirestore: () => DB_PROVIDER === 'firestore',
  isSupabase: () => DB_PROVIDER === 'supabase',
};
```

### `src/repositories/index.js` (Router)

```javascript
const dbProvider = require('../config/dbProvider');

let users, fastfoods, menus, orders, transactions, notifications, bonus;

if (dbProvider.isFirestore()) {
  users = require('./firestore/users.repo');
  fastfoods = require('./firestore/fastfoods.repo');
  // ... etc
} else if (dbProvider.isSupabase()) {
  users = require('./supabase/users.repo');
  fastfoods = require('./supabase/fastfoods.repo');
  // ... etc
} else {
  throw new Error(`Unknown DB_PROVIDER: ${dbProvider.getProvider()}`);
}

module.exports = {
  users,
  fastfoods,
  menus,
  orders,
  transactions,
  notifications,
  bonus,
};
```

**Result** : Services ne connaissent PAS la DB utilisée. Simple env var switch.

---

## Firebase Config

### `src/config/firebase.js`

```javascript
const admin = require('firebase-admin');
const serviceAccount = require('./serviceAccountKey');

const db = admin
  .initializeApp({
    credential: admin.credential.cert(serviceAccount),
    databaseURL: process.env.FIREBASE_DATABASE_URL,
  })
  .firestore();

module.exports = { db, admin };
```

### `src/config/serviceAccountKey.js`

```javascript
// Charge depuis env var (base64 encoded JSON)
const key = JSON.parse(Buffer.from(process.env.FIREBASE_SERVICE_KEY || '{}', 'base64').toString());

module.exports = key;
```

**Alternative** : Fichier `secrets/serviceAccountKey.json` (gitignoré, chargé en prod via secret manager).

---

## Supabase Config

### `src/config/supabase.js`

```javascript
const { createClient } = require('@supabase/supabase-js');

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY // Service role (admin access)
);

module.exports = { supabase };
```

---

## Secrets Management (Production)

### Fly.io Secrets

```bash
# Set secret
fly secrets set MOBILEWALLET_YAAMMOO_KEY=sk_live_xxxx...

# List secrets
fly secrets list

# Remove secret
fly secrets unset MOBILEWALLET_YAAMMOO_KEY
```

### Docker secrets (Kubernetes-style)

```dockerfile
# In Dockerfile
RUN --mount=type=secret,id=firebase_key \
    cat /run/secrets/firebase_key > /app/secrets/serviceAccountKey.json
```

### Alternative: AWS Secrets Manager / HashiCorp Vault

(Future enhancement)

---

## Configuration per environment

### Development

```bash
DB_PROVIDER=firestore
NODE_ENV=development
LOG_LEVEL=debug
# Local Firebase emulator
FIREBASE_EMULATOR_HOST=localhost:8080
```

### Staging

```bash
DB_PROVIDER=firestore
NODE_ENV=staging
LOG_LEVEL=info
# Real Firebase staging project
FIREBASE_PROJECT_ID=yaammoo-staging
```

### Production

```bash
DB_PROVIDER=supabase  # Ou firestore prod
NODE_ENV=production
LOG_LEVEL=warn
# Production credentials from secret manager
SUPABASE_URL=...
SUPABASE_SERVICE_KEY=...
```

---

## Swagger Config

### `src/config/swagger.js`

```javascript
const swaggerJsdoc = require('swagger-jsdoc');

const options = {
  definition: {
    openapi: '3.0.0',
    info: {
      title: 'Yaammoo API',
      version: '1.0.0',
      description: 'Backend API pour app yaammoo',
    },
    servers: [
      {
        url: process.env.API_URL || 'http://localhost:3000',
        description: 'API server',
      },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
        },
      },
    },
  },
  apis: ['./src/routes/*.js'], // Swagger comments in routes
};

const specs = swaggerJsdoc(options);
module.exports = specs;
```

---

## Environment Validation

### On startup

```javascript
// src/server.js
const requiredEnvVars = ['NODE_ENV', 'DB_PROVIDER', 'API_URL'];

const missing = requiredEnvVars.filter(v => !process.env[v]);
if (missing.length > 0) {
  console.error(`❌ Missing env vars: ${missing.join(', ')}`);
  process.exit(1);
}

console.log(`✅ All required env vars present`);
```

---

## Checklist

Before deploy:

- [ ] `.env` is .gitignored
- [ ] All `.env` vars are documented (in README or here)
- [ ] Secrets stored in secret manager (not in repo)
- [ ] DB_PROVIDER matches deployment (firestore vs supabase)
- [ ] API_URL is correct (prod domain)
- [ ] LOG_LEVEL is appropriate (warn for prod)
- [ ] Firebase/Supabase credentials are valid
- [ ] MobileWallet credentials are correct
- [ ] Webhook secrets are in sync with provider
