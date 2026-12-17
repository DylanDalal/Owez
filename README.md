# Owez

> Snap a receipt. Split the bill. Get paid.

Take a photo of your restaurant receipt, share a link with your friends, and let them claim what they ordered and pay you via Venmo, Cash App, or Zelle. Free forever, no account needed for friends.

## Monorepo layout

```
owez/
├── apps/
│   ├── web/         # Next.js 15 + Tailwind 4, deployed on Vercel. Also a PWA.
│   └── mobile/      # Expo + expo-router, iOS first.
├── packages/
│   └── shared/      # @owez/shared — types, payment link builders, totals math
├── pnpm-workspace.yaml
└── package.json
```

All three consume `@owez/shared` so the bill data model lives in exactly one place.

## Stack (all free tier)

| Concern | Pick |
|---|---|
| Web + PWA | Next.js 15, Tailwind 4, deployed on Vercel |
| iOS app | Expo SDK 52, expo-router |
| Receipt parsing | [Gemini API](https://aistudio.google.com/docs) — `gemini-3.5-flash-lite` by default, falling back to `gemini-3.1-flash-lite`, constrained by a JSON schema |
| Auth / DB | Firebase Spark plan (Auth + Firestore only — Storage is Blaze-only, so we skip saving receipt images) |
| Payments | Deep links only — no processing (`venmo://`, `cash.app/$tag`, Zelle's QR-code URL, which opens a bank picker) |

Receipts are parsed by sending the image to a Gemini model constrained by a JSON schema, so the response maps directly onto `ParsedReceipt`. The `GEMINI_API_KEY` lives only on the Next.js server (`/api/parse-receipt`) — the Expo app posts images to that same route so the key never ships in the mobile bundle.

### Keeping the Gemini key from being abused

`/api/parse-receipt` spends real money per call, so it is locked down (see
`apps/web/src/app/api/parse-receipt/route.ts`):

- **Auth required.** Callers must send `Authorization: Bearer <Firebase ID token>`
  for a signed-in **Google/Apple** user. Anonymous uids are rejected because
  they're free to mint. Tokens are verified server-side against Google's public
  signing keys (`lib/server/verifyIdToken.ts`) — no service account needed.
- **Rate limits** (`lib/server/rateLimit.ts`): 12 parses / 10 min and 60 / day
  per user, plus a 300 / hour circuit breaker per server instance. The
  in-memory limits reset when a serverless instance recycles; set
  `FIREBASE_SERVICE_ACCOUNT_JSON` in production to make the daily cap durable
  (it's stored in `parseUsage/{uid}`, which clients can't read or write).
- **Upload checks.** Max 10 MB, must sniff as JPEG/PNG/WEBP/HEIC, 25 s
  timeout per model attempt, and upstream error bodies are never echoed to clients.
- The web client wraps all of this in `lib/parse.ts`. `RECEIPT_PARSER_MOCK=true`
  returns a canned receipt in dev so the UI can be exercised without a key.
- To try the real parser on a local image without signing in:
  `cd apps/web && node --env-file=.env.local scripts/test-parse.mjs photo.jpg`
  (Node 22.18+).

The Firestore rules were tightened at the same time: documents can still be
fetched by id (that's how share links work) but collections can no longer be
listed by anyone (`list` is limited to "my own bills/tabs" and "bills on this
tabId"), profiles are owner-only, friends can only *append* themselves to a
tab's member list, and claim docs have a validated shape. Deploy with
`firebase deploy --only firestore:rules`.
`apps/web/scripts/test-rules.mjs` exercises all of this against the local
emulator (`node scripts/test-rules.mjs` from `apps/web` with the emulators up).

## Prereqs

- Node 20+ and pnpm 10+
- Xcode (for iOS simulator) or Expo Go on your phone
- A [Firebase project](https://console.firebase.google.com/) (Spark plan is fine)
- A [Gemini API key](https://aistudio.google.com/apikey)

## First-time setup

```bash
# From the repo root
pnpm install
pnpm build:shared

# Web
cp apps/web/.env.example apps/web/.env.local
# …fill in GEMINI_API_KEY and NEXT_PUBLIC_FIREBASE_* values

# Mobile
cp apps/mobile/.env.example apps/mobile/.env.local
# …fill in EXPO_PUBLIC_* values. For EXPO_PUBLIC_API_BASE_URL in dev, use your
# Mac's LAN IP (not localhost) so your phone can reach the Next.js dev server.
```

## Running

```bash
# Terminal 1 — web + API routes
pnpm dev:web                  # → http://localhost:3000

# Terminal 2 — iOS
pnpm dev:mobile                # → opens Expo dev tools
#   press "i" for iOS simulator, or scan the QR in Expo Go
```

### Running on the iOS simulator

`pnpm dev:mobile`, then press `i` in the Expo terminal to launch the iOS simulator. The default `apps/mobile/.env.local` points at `http://localhost:3000`, which works out of the box because the simulator shares the Mac's network stack.

A few simulator-specific notes:

- **No camera.** Use the "Choose from library" button on the `/new` screen. To add receipt images to the simulator, drag an image file from Finder onto the simulator window — it lands in the Photos app.
- **Payment deep links.** `venmo.com`, `cash.app`, and Zelle (`enroll.zellepay.com`) links open in mobile Safari fine, but there are no bank apps in the sim for Zelle to hand off to. Non-US phone numbers fall back to `sms:`, which pops an alert with the URL.
- **Auth persists across reloads.** Anonymous session is stored in AsyncStorage, so fast-refresh won't log you out.

### Running on a physical iPhone via Expo Go

Override the two localhost vars in `apps/mobile/.env.local`:

```bash
# Get your Mac's LAN IP
ipconfig getifaddr en0
# Then in .env.local:
EXPO_PUBLIC_API_BASE_URL=http://<that-ip>:3000
EXPO_PUBLIC_WEB_ORIGIN=http://<that-ip>:3000
```

The phone can't reach `localhost` — that means the phone itself. Your Mac and phone need to be on the same Wi-Fi network.

After changing anything in `packages/shared`, run `pnpm build:shared` (or leave `pnpm --filter @owez/shared dev` running in a separate terminal).

## Firebase local emulators

The Firestore port is `8181` (not 8080 — mitmproxy holds 8080 on this machine). Set `NEXT_PUBLIC_USE_FIREBASE_EMULATORS=true` in `apps/web/.env.local` and start the suite:

```bash
firebase emulators:start --only auth,firestore
```

With the emulators on, run the web app as
`NEXT_PUBLIC_USE_FIREBASE_EMULATORS=true RECEIPT_PARSER_MOCK=true pnpm dev:web`
to get fake Google accounts (the Auth emulator's sign-in popup lets you add any
account) and canned receipt parsing with no Gemini key. To play the "friend"
role in the same browser, open the share link on `http://127.0.0.1:3000` —
it's a different origin from `localhost`, so it gets its own anonymous session.

## Build order (MVP)

1. ✅ Monorepo scaffold
2. ✅ Receipt parse pipeline (Gemini vision + JSON schema)
3. ✅ Firebase Auth (Google for creators, anonymous for friends)
4. ✅ Firestore write flow: parse → edit → save → share link
5. ✅ `/b/[billId]` public claim page with live item totals and pay buttons
6. 🚧 Polish pass + PWA install test on iPhone
7. 🚧 Mobile save flow (Expo currently parses only — add auth + save)
8. 🚧 TestFlight build for the Expo app

## Firebase setup checklist

One-time steps in the [Firebase Console](https://console.firebase.google.com/) before the save flow will work:

1. Create a new project (Spark plan is fine).
2. **Authentication → Sign-in method**: enable **Google** AND **Anonymous** providers.
   - Google → for bill creators
   - Anonymous → for friends claiming items (the `/b/[billId]` page calls `signInAnonymously` on load)
3. **Firestore Database** → Create database → production mode → any region. Rules deploy from `firestore.rules`.
4. **Project settings → General → Your apps → Add Web app** → copy the config into `apps/web/.env.local`.
5. Deploy rules and indexes: `firebase deploy --only firestore:rules,firestore:indexes` (or use the emulators for local dev).

> No Firebase Storage step — it's Blaze-only, so Owez skips receipt-image upload entirely. Friends only see the parsed line items, not the original photo.

Put your project id in `.firebaserc`:
```bash
cp .firebaserc.example .firebaserc
# then edit "your-firebase-project-id-here" to your actual project id
```
