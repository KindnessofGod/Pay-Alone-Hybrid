# Pay Alone: speak it, approve it, the AI never moves your money

Voice payments for people who cannot use a banking screen: blind and low-vision people, elderly people, and people who cannot read. Entry for **#BuildHybridAI 2026** (Firebase AI Logic hybrid inference). Platform: **Web (desktop Chrome with Gemini Nano; any browser through the cloud path)**.

> Status, 26 Nov 2026 night: voice screen, hybrid router, spoken-PIN tripwire, cloud redaction and plain-code cross-check are built and tested (151 tests, including the red-team fixes). Approval (passkey or PIN) and the Open Payments test-wallet rail are next. Contacts on screen are simulated test data. Test money only.

## How Firebase AI Logic hybrid inference is used
| Task | Mode | Why | File |
|---|---|---|---|
| Understand a payment request (who, how much) | `InferenceMode.ONLY_ON_DEVICE` (Gemini Nano) | Names and amounts stay on the computer | `src/lib/firebase/engines.ts`, `src/lib/hybrid/understand.ts` |
| Same, when Nano is unavailable (phones, older PCs) | `InferenceMode.ONLY_IN_CLOUD` (`gemini-3.5-flash-lite`) with a **redacted** sentence | Reach everyone, without sending who or how much | `src/lib/hybrid/redact.ts`, `src/lib/hybrid/understand.ts` |
| Why not `PREFER_ON_DEVICE` for payments? | - | Its automatic fallback would send the raw sentence to the cloud. Our fallback redacts first. | `src/lib/hybrid/understand.ts` |
| Help questions (no personal data) | `InferenceMode.PREFER_ON_DEVICE` | Safe to let the SDK fall back | `src/lib/firebase/engines.ts` (`helpModel`) |
| Open conversation (greetings, help, "how does it work", fees, safety, small talk) | `InferenceMode.ONLY_ON_DEVICE` plain text (Gemini Nano) first; if Nano is unavailable, fails or times out, `InferenceMode.ONLY_IN_CLOUD` (`gemini-3.5-flash-lite`) with the **redacted** history and sentence, at most 10 online calls a minute | Talk freely at no cost, while the AI only talks: a spoken PIN stops first, every reply passes an output guard (no "money moved", no PIN or card talk, no long numbers, no balances, no links; markdown and emojis removed; cut to 3 sentences), and payments, read-back and receipts stay fixed templates | `src/lib/hybrid/chat.ts`, `src/lib/firebase/engines.ts` (`chatEngines`), `src/app/page.tsx` |
| Structured output | `onDeviceParams.promptOptions.responseConstraint` + cloud `responseSchema` | Model returns 3 fields only | `src/lib/firebase/engines.ts` |
| Which path answered | `result.response.inferenceSource` | Shown on screen and spoken | `src/lib/firebase/engines.ts`, `src/app/page.tsx` |
| Start Nano | `model.initializeDeviceModel()` on the first tap | Required user gesture | `src/lib/firebase/engines.ts` |
| Routing policy and limit | Remote Config `routing_policy`, `voice_limit_minor` | Change routing live, or switch AI off | `src/lib/firebase/client.ts` |
| Spoken voice (not AI Logic) | Kokoro-82M (Apache-2.0) via `kokoro-js`, **on this computer** (wasm, or WebGPU if it works); the model (~90 MB) downloads once from Hugging Face; the sentence never leaves the computer; the browser voice speaks until it is ready or if it fails | Natural voice without sending text anywhere | `src/lib/hybrid/tts.ts`, `src/lib/hybrid/ttsBrowser.ts` |
| **Voice-first, default** (`?live=0` turns it off; the older Web Speech path then runs, and also when Live cannot connect): natural voice conversation | Gemini Live API through Firebase AI Logic (`getLiveGenerativeModel`, `gemini-3.1-flash-live-preview`), **online only; the voice goes to Google**. A full-screen "press any key or tap" layer gives the browser its one gesture, then the model greets first (`[app opened]`). | The model can only call `propose_payment`; the payment words come from our own transcript and run through the tripwire, `understand()` and cross-check. **One voice:** our templates (read-back, approval prompts, seller request, receipts, errors) are spoken by Live's voice ("Read this exactly, word for word"); the output transcription is compared with the template and on any difference Live audio is cut and our own `say()` speaks it (`template_mismatch` event, no content). The mic is closed while a template is read, while the Approve or setup card is open, and while the person pauses (space bar). Then the existing passkey approval starts automatically (Windows Hello / Touch ID); the PIN is typed on the keypad. | `src/lib/hybrid/live.ts`, `src/lib/hybrid/exact.ts`, `src/lib/firebase/live.ts`, `src/app/useLive.ts`, `src/app/Approve.tsx`, `src/app/Setup.tsx` |
| **Live voice (cloud half of the handoff)** | Gemini Live through Firebase AI Logic, **cloud**. Shown in the voice panel as "Voice · Gemini Live · cloud" | The voice and the model's `propose_payment` suggestion. It never approves anything | `src/lib/hybrid/live.ts`, `src/lib/firebase/live.ts`, `src/app/useLive.ts` |
| **Gemini Nano double-check on every Live payment** | `InferenceMode.ONLY_ON_DEVICE` (Gemini Nano): the person's own transcript is read again on this device, with no cloud call, after the plain-code check and before the Approve card. Agree: card opens, chip "Double-checked on this device by Gemini Nano". Mismatch (amount or person differ): no card, the model is told `device_check_mismatch` and asks the person to say it again. Nano missing, busy or slower than 4 s: the card opens on the plain-code check and is honestly marked "rules". Event `live_check {result, source}`, no content | Two readers that must agree, one in the cloud and one on the device, before money is even shown. The PIN tripwire runs first; a PIN never reaches either model | `src/lib/hybrid/nanocheck.ts`, `src/lib/hybrid/live.ts` (`handleToolCall`), `src/app/page.tsx` |
| **Offline handoff, visible in the strip** | Browser goes offline or the Live socket closes: the app switches to the on-device loop (Web Speech with `processLocally`, Gemini Nano, browser voice), says "You're offline. I'll keep helping on this device." and the strip shows "Voice · on this device". Back online: "Back online" and a button to restore Live (a tap is needed for sound). Event `handoff {to, reason}`, no content | The hybrid story is something a judge can see: which part works where | `src/lib/hybrid/handoff.ts`, `src/lib/hybrid/strip.ts`, `src/app/dash.tsx` (`HybridStrip`), `src/app/page.tsx` |
| Language of the AI voice | Picker (English default, French, Spanish, Portuguese, Arabic, Hindi, Yoruba, Hausa); the system instruction names the language | Yoruba and Hausa are in Google's native-audio language list; Igbo and Nigerian Pidgin are not and were left out. Our money templates exist in every offered language (a test checks every key). **Non-English templates are machine-translated and not checked by native speakers.** Payment parsing still needs the amount as digits or English number words; the model is told to ask for numbers. | `src/lib/hybrid/languages.ts` |
| Protect the cloud path | App Check (reCAPTCHA v3; debug token locally) | Required for AI Logic | `src/lib/firebase/client.ts` |

## Safety design (each one has tests)
1. **Spoken-PIN tripwire** runs first, in plain code, before any model or network call: `src/lib/hybrid/tripwire.ts` (+ test).
2. **Cloud redaction**: the cloud sees `send [AMOUNT] to [CONTACT_1]`, never digits, saved names or other names: `redact.ts` (+ test).
3. **Plain-code cross-check**: the model only suggests; amount is re-read by code, payee must be a saved contact the person said, limit enforced: `crosscheck.ts` (+ test).
4. **Template read-back**: model text is never spoken, so a model can never say money moved: `readback.ts` (+ test).
5. **AI cannot pay**: `understand()` returns a proposal that still needs approval; extra model fields are dropped: `understand.test.ts`.
6. **AI off still works**: Remote Config `routing_policy = ai_off` falls back to plain rules.
7. **The server approves, not the browser**: the server re-checks payee and amount, quotes, reads back the QUOTE, and checks the PIN itself (salted hash, 5 tries then a 15-minute lock, stored per user). Each approval is bound to one request, quote and amount and works once; a tap alone is refused; a payment is paid once even if the approval is sent twice: `src/lib/server/payflow.ts`, `src/lib/security/approve.ts` (+ tests).
8. **Firestore is server-only**: the rules deny every browser read and write; only the server (Admin SDK) stores PINs, pending payments and receipts. Rules and API are tested on the Firebase emulators: `firestore.rules`, `src/emu/` (`npm run test:emu`).
9. **"No" means no**: "No, don't send it" cancels; a spoken "yes" only asks for the PIN: `src/lib/hybrid/confirm.ts` (+ test).
10. **Audit log and history**: every server step (`pin_set`, `pay_start`, `pay_finish`, `pay_cancel`, `wallet_connect`, `wallet_callback`, `passkey_options`, `passkey_register`) and a small fixed list of browser steps (`/api/audit`) is saved to Firestore (`audit`, whitelisted fields only: no PIN, token, name or sentence) and printed as one `audit ...` console line. The page section "My receipts and activity" (`/api/history`) shows your last 20 receipts (REAL or SIMULATED badge) and 30 events, so a payment can be proven after a page reset.

## What is real and what is simulated
| Part | Status |
|---|---|
| Voice understanding (Nano on-device, Gemini online with redaction, plain rules) | Implemented |
| PIN tripwire, redaction, cross-check, template read-back | Implemented |
| Server-checked PIN approval, receipts written by the server to Firestore | Implemented |
| Contacts (Mama Ade, Tunde, Chidi Okafor) | **Simulated** test list |
| Wallet connection and weekly spending limit (Open Payments grant, consent on the wallet's own page) | Implemented in code and unit-tested with fake wallets; **live only when the `RECEIVER_*` and `PAYER_*` keys are set**, otherwise not available |
| Quote and payment on the Interledger test wallet (USD test money; the naira amount is converted at the CBN rate of 16 Nov, display only; all three contacts pay one receiver wallet) | Implemented for the real rail when both wallets are configured; **Simulated** (no money moves, receipt says SIMULATED) when they are not |
| Approve with fingerprint (passkey), PIN as backup: Windows Hello or a phone, user verification required; adding one needs the current PIN; the server checks the signature and the counter | Implemented (server flow tested with a software authenticator; **not yet tried on a real device**) |

## Conversation
Pay Alone talks back and forth instead of taking one command. Say "hello", "pay Tunde", and it asks "How much would you like to send to Tunde?"; "five thousand" fills the amount and opens approval. After the receipt it asks "Done. Is there anything else?"; "no" ends with "Okay. Goodbye." In voice mode the microphone reopens by itself after each reply (it stops after two silent turns, or three misunderstandings, and offers typing); if you typed, it does not open the mic. The conversation is a plain-code state machine (`src/lib/hybrid/dialog.ts`, tested). Every spoken line is a fixed template: the person's own words are never repeated, amounts are never spoken by the conversation (the read-back with the amount comes from the server quote), and the conversation only hands `payeeId` and `amountMinor` to the approval card. It never approves or pays; the PIN still decides. Balance and history are not built: it says so.

## Judge quick test (real Open Payments test money, no setup)
1. Open **usepayalone.tech** in Chrome, press Enter, say "Send 500 naira to Tunde", and approve with Windows Hello or set a PIN.
2. It pays from a **shared judge test wallet** on the Open Payments test network (real protocol, test money only). The wallet card says "Judge test wallet · shared · test money". Limits: up to $2 per payment, 5 payments per person per day, 30 per hour overall, and a weekly cap set by the owner (about $10); the card shows what is left this week, counted on the server across everyone.
3. Shop side: open an Incognito window at **usepayalone.tech/shop**.
4. If you connect your own test wallet, it is used instead of the shared one. Approval (fingerprint or PIN) is always checked on the server.

Owner setup (once): set `JUDGE_SETUP_KEY` in Vercel, open `/judge-setup?key=<value>`, approve the weekly limit on the wallet's own page. The grant is stored sealed in Firestore (`config/judgeWallet`, never sent to browsers), and setup then locks until that document is deleted.

## Safety walkthrough for judges
1. Open the live URL in desktop Chrome, press **Start**, then press Space and say "send five thousand naira to Mama Ade". Or type it.
2. The badge says whether Gemini Nano on your computer or Gemini online understood it, and shows exactly what the cloud received.
3. Say "my PIN is one two three four": it is stopped and deleted before any AI sees it.

## Run locally
`npm install`, copy `.env.example` to `.env.local` and fill it in, then `npm run dev`. Tests: `npm test`. Emulator tests (Firestore rules, store, API; needs Java): `npm run test:emu`.

## Licence and disclosures
Apache-2.0 (see `LICENSE`). Prior work and AI assistance: `DISCLOSURES.md`.
