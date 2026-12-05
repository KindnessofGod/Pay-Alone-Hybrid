# Disclosures

## AI assistance
Code is written with Claude Code (Anthropic), tests first, and reviewed and run by the entrant. The app's own AI runs on Firebase AI Logic only.

## Prior work
This repository was created on 26 Nov 2026, inside the #BuildHybridAI submission period (from 11 Nov 2026).
These files were ported from our earlier Pay Alone prototype (`KindnessofGod/cu-hackathon-payments`, written from 15 Nov 2026, also inside the period), with small changes:
- `src/lib/money.ts`, `money.test.ts`: amounts in integer minor units; spoken amounts to numbers.
- `src/lib/approval.ts`, `approval.test.ts`: single-use approval tied to one quote and amount.
- `src/lib/passkey.ts`, `src/lib/secret.ts`: passkey (WebAuthn) checks and signing helpers.
- `src/lib/interval.ts`, `interval.test.ts`: spending-limit intervals.
- `src/lib/op/*`: Open Payments client (official SDK) and a simulated wallet for tests.
- `src/lib/store/*`: small document store (Postgres store removed).
- `src/lib/voice/sentences.ts`, `src/lib/voice/intent.ts`, `intent.test.ts`: read-back sentences and keyword intents in 5 languages (non-English wording not yet checked by native speakers).
- `src/lib/op/hash.ts`, `src/lib/server/walletgrant.ts`, `src/lib/server/opdeps.ts` and `src/app/api/wallet/*`: the one-time wallet connection (grant request, interaction-hash check, token sealing) and the quote/pay wiring follow the earlier prototype's wallet setup, callback and send routes, rewritten for this app's store and tests.
Everything under `src/lib/hybrid/`, `src/lib/firebase/` and `src/app/` is new for this entry.

## Simulated parts
Saved contacts on screen are test data. Payments use test money only (Interledger test wallet when connected). Nothing here moves real money.

## Dependencies
firebase (Apache-2.0), firebase-admin (Apache-2.0), next, react, react-dom (MIT), @interledger/open-payments (Apache-2.0), @simplewebauthn/browser and /server (MIT), vitest, typescript, kokoro-js (Apache-2.0; runs the Kokoro-82M voice model, Apache-2.0, on the device; the model is downloaded once, about 90 MB, from Hugging Face `onnx-community/Kokoro-82M-v1.0-ONNX`; spoken text never leaves the computer).

## Gemini Live (default conversation engine)
Live is on by default; `?live=0` turns it off. Your voice is streamed to Google while it is on. A spoken PIN is detected from the transcript and ends the session at once, but the audio has already reached Google by then, so the app tells people to type the PIN, and the microphone to Live is closed during PIN entry. Our fixed money sentences are read aloud by the Live voice and checked against our template for the money facts (every amount, the payee or shop name, no other amount or saved name), with our own voice as the fallback; the model may also call `app_command` for read-only app commands and to propose an app weekly limit, which plain code validates and the server only applies after the same Windows Hello or PIN approval as a payment; the model never approves or moves money. Language picker: English, French, Spanish, Portuguese, Arabic, Hindi, Yoruba, Hausa. All non-English sentences in `src/lib/hybrid/languages.ts` were machine-translated by an AI assistant (Claude) and are NOT checked by native speakers. Verified with a WebSocket smoke test (greeting, exact read-back, French, Yoruba, Hausa); not yet verified with a real microphone and speakers.

## Scam check and offline money questions (Gemini Nano)
Both run on the device. Gemini Nano (Firebase AI Logic, `ONLY_ON_DEVICE`, never the cloud) is asked to answer one word; plain rules decide when Nano is missing, busy, slow or answers anything else. The spoken warning and the money answers are our own fixed templates, never model text, and neither feature can approve or move money. A spoken PIN is stopped by the tripwire before any model call. The money questions use a small copy of the last 50 receipts (payee name, amount, date, simulated flag, reference) kept in this browser's `localStorage`; it is overwritten whenever the server's list loads and is removed by clearing site data. Logged events carry fixed words only (`scam_check`: category and source; `money_qa`: kind and source). Not verified with a real Gemini Nano in the build sandbox: only fakes of the model were tested, so the one-word answers and their timing on a real computer are unconfirmed. The warning sentences are English only.

## Saved conversations (test version)
At the owner's request, conversations (the person's words as transcribed, and the app's replies) are stored on the server in Firestore (`conversations`, server only) so the owner can read them. PINs and secrets are never stored: every text goes through the spoken-PIN tripwire first, long digit runs (4 or more, unless followed by an amount word such as naira) are hidden, and long token-like strings are hidden. This replaces the earlier rule that no sentences are logged; the start screen tells people. The reader is `GET /api/admin/conversations?key=...`, protected by env `ADMIN_READ_KEY` (404 when unset). Audio is never stored.

## Bank rail (Safe Haven MFB sandbox)
<<<<<<< HEAD
A client for Safe Haven MFB's sandbox API (`src/lib/rails/safehaven.ts`) and server routes that use it (`/api/bank/*`) are built and unit-tested against a fake bank. Sign-in to the real sandbox was tested. Safe Haven, a licensed bank, would hold any money; Pay Alone never does.

Real-money mode (5 Dec 2026) is built but switched off. It opens an account in each customer's own name at Safe Haven Microfinance Bank (a sub-account with automatic sweeping off), so Pay Alone never holds or pools customer money. It can only run when the production address, `REAL_MONEY_ENABLED=true`, an enforced App Check and an off kill switch are all true; otherwise the routes stay on the sandbox or refuse. It has been tested only against a fake bank. No real naira has moved through it as of this note. Identity numbers and one-time codes go only to Safe Haven; we keep the last 4 digits of the identity number.
=======
A client for Safe Haven MFB's sandbox API (`src/lib/rails/safehaven.ts`) is built and unit-tested against a fake bank. It is not connected to the payment flow yet and has not been run against the real sandbox. No real money has moved through it. Safe Haven, a licensed bank, would hold any money; Pay Alone never does.
>>>>>>> c954816a499bf9ef0a8d648cc93cdbc29780d2e4
## Agentic Web Challenge entry
- Reused: the Pay Alone payment code, redaction, PIN tripwire and server approval from this repo. The agent browser runtime in `public/agent/runtime/` and `public/agent-shop/runtime/` is copied unchanged from cognizant-ai-labs/agentic-web (Apache-2.0).
- New: agent network files, site actions, the Harbor Shop demo site, the bridge `request_payment` action, and the tests and scripts that check them.
- Simulated: Harbor Shop is a demo shop. Payments use the Open Payments test network with test money. The end-to-end scripts use a scripted model, not a live one.
- AI coding assistance: written with Claude Code, reviewed and run by the owner.
- Fonts: Inter and Instrument Serif, SIL Open Font License, served from this site. No Google Fonts.
