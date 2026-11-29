import { initializeApp } from "firebase/app";
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from "firebase/app-check";
import { getAuth, signInAnonymously, type Auth, type User } from "firebase/auth";
import { getFirestore, type Firestore } from "firebase/firestore";
import { fetchAndActivate, getRemoteConfig, getValue } from "firebase/remote-config";

const env = import.meta.env;

export const app = initializeApp({
  apiKey: env.VITE_FIREBASE_API_KEY,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: env.VITE_FIREBASE_APP_ID,
});

// App Check is required by Firebase AI Logic. Local builds use a debug token
// (registered in the console); hosted builds use reCAPTCHA Enterprise.
// VITE_APPCHECK_DEBUG is "true" (print a new token) or an already-registered token.
if (env.VITE_APPCHECK_DEBUG) {
  (self as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN: boolean | string }).FIREBASE_APPCHECK_DEBUG_TOKEN =
    env.VITE_APPCHECK_DEBUG === "true" ? true : env.VITE_APPCHECK_DEBUG;
}
export const appCheck = initializeAppCheck(app, {
  provider: new ReCaptchaEnterpriseProvider(env.VITE_RECAPTCHA_SITE_KEY || "debug-only"),
  isTokenAutoRefreshEnabled: true,
});

// Created on first use so the on-device steps still work if Auth or Firestore is unreachable.
let authInstance: Auth | null = null;
let dbInstance: Firestore | null = null;
export const db = (): Firestore => (dbInstance ??= getFirestore(app));

/** Anonymous sign-in gives every visitor a uid for per-user limits. */
export async function ensureUser(): Promise<User> {
  const auth = (authInstance ??= getAuth(app));
  if (auth.currentUser) return auth.currentUser;
  const cred = await signInAnonymously(auth);
  return cred.user;
}

/**
 * Server-controlled settings, with safe defaults if Remote Config is unreachable.
 * Keys are prefixed because the Firebase project may be shared with other apps.
 */
export interface AppConfig {
  cloudModel: string;
  dailyCloudBriefs: number;
  maxInputChars: number;
  promptVersion: string;
}

const DEFAULTS: AppConfig = {
  cloudModel: "gemini-3.5-flash-lite",
  dailyCloudBriefs: 10,
  maxInputChars: 4000,
  promptVersion: "v1",
};

export async function loadConfig(): Promise<AppConfig> {
  const rc = getRemoteConfig(app);
  rc.settings.minimumFetchIntervalMillis = 60 * 60 * 1000;
  rc.defaultConfig = {
    visitprep_cloud_model: DEFAULTS.cloudModel,
    visitprep_daily_cloud_briefs: DEFAULTS.dailyCloudBriefs,
    visitprep_max_input_chars: DEFAULTS.maxInputChars,
    visitprep_prompt_version: DEFAULTS.promptVersion,
  };
  try {
    await fetchAndActivate(rc);
  } catch {
    // Offline or not configured: defaults apply.
  }
  return {
    cloudModel: getValue(rc, "visitprep_cloud_model").asString(),
    dailyCloudBriefs: getValue(rc, "visitprep_daily_cloud_briefs").asNumber(),
    maxInputChars: getValue(rc, "visitprep_max_input_chars").asNumber(),
    promptVersion: getValue(rc, "visitprep_prompt_version").asString(),
  };
}
