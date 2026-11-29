# VisitPrep

**Turn messy symptom notes into a clear doctor-visit brief. Names and ID numbers are removed on your device before the cloud sees anything.**

Built for #BuildHybridAI 2026 with Firebase AI Logic hybrid inference (Gemini Nano in Chrome plus cloud Gemini).

## The problem

Appointments are short. Patients and caregivers arrive with scattered notes, a photo of a pill bottle and questions they forget to ask. Pasting those notes into a cloud chatbot also sends names, record numbers, phone numbers and home addresses to a server.

## How VisitPrep uses hybrid inference

Each step runs where it makes sense, not just where it happens to fall back:

| Step | Where | Firebase AI Logic mode | Why |
|---|---|---|---|
| Find names, addresses, record numbers in the notes | **Device only** (Gemini Nano) | `ONLY_ON_DEVICE` | Raw notes must never leave the device, so this step never falls back to the cloud. |
| Read the medicine label photo | **Device only** (Gemini Nano, image input) | `ONLY_ON_DEVICE` | Labels show the patient's name and pharmacy; only the medicine name, strength and directions are kept. |
| Privacy ledger | Device | — | The user sees and edits the exact text that will be sent. |
| Write the visit brief (any language) | **Cloud first** (Gemini Flash-Lite), Nano when offline | `PREFER_IN_CLOUD` | Better writing and translation; still works offline. |
| Put names back | Device | — | Placeholders such as `[NAME_1]` are swapped back locally, so the printed brief is complete. |

Every result shows a badge from `response.inferenceSource` (on device / cloud) so the user always knows where their text went. Without Gemini Nano, a deterministic local redactor ([src/redact.ts](src/redact.ts)) catches emails, phone numbers, ID numbers and dates of birth, and the app asks the user to hide names themselves.

## Firebase products

- **Firebase AI Logic**: hybrid inference with the Gemini Developer API ([src/ai.ts](src/ai.ts)).
- **App Check**: required by AI Logic, with limited-use tokens. reCAPTCHA Enterprise in production, a debug token locally.
- **Authentication**: anonymous sign-in gives each visitor a uid for per-user limits.
- **Remote Config**: cloud model name, daily brief cap, input limit and prompt version, changeable without a deploy.
- **Cloud Firestore**: a per-user daily counter for cloud briefs, and an opt-in history that stores **only the redacted** brief. [firestore.rules](firestore.rules) only lets the counter go up by one and never past 20.
- **Hosting**: static hosting on the free Spark plan.

## Guardrails

- Fixed prompts. User notes are passed as quoted data inside `<notes>` tags. The cloud brief has a JSON schema.
- Input capped at 4,000 characters. Per-user daily cap. AI Logic per-user rate limit set in the console.
- Output check: answers that contain code, key-like strings or prompt text are discarded.
- The project runs on the free Spark plan with no billing account.
- Not medical advice: VisitPrep only organizes the user's own notes.

## Run it

Requirements: Node 20+, a Firebase project with AI Logic (Gemini Developer API), App Check, Anonymous Auth, Firestore and Remote Config enabled. For on-device AI, use desktop Chrome with the Prompt API (Gemini Nano) available. See [Firebase hybrid docs](https://firebase.google.com/docs/ai-logic/hybrid-on-device-inference).

```bash
npm install
cp .env.example .env.local   # fill in your Firebase web config
npm run dev                  # http://localhost:5173
npm test                     # redactor unit tests
npm run build && firebase deploy --only hosting,firestore:rules
```

For local development set `VITE_APPCHECK_DEBUG=true`, copy the debug token from the browser console, and register it under App Check in the Firebase console.

## What was built during the submission period

Everything in this repository was written for #BuildHybridAI 2026, starting 2026-11-23. It does not reuse code from earlier CST apps.

## License

[Apache 2.0](LICENSE)
