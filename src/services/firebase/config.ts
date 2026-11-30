import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import { getAuth, type Auth } from 'firebase/auth';
import { getDatabase, type Database } from 'firebase/database';
import { getAnalytics, isSupported, type Analytics } from 'firebase/analytics';
import bundledConfig from './firebase-web-config.json';

const env = import.meta.env;

function cleanEnvValue(value: unknown): string {
  return String(value ?? '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .trim();
}

export const firebaseConfig = {
  apiKey: cleanEnvValue(env.VITE_FIREBASE_API_KEY) || bundledConfig.apiKey || '',
  authDomain: cleanEnvValue(env.VITE_FIREBASE_AUTH_DOMAIN) || bundledConfig.authDomain || '',
  databaseURL: cleanEnvValue(env.VITE_FIREBASE_DATABASE_URL) || bundledConfig.databaseURL || '',
  projectId: cleanEnvValue(env.VITE_FIREBASE_PROJECT_ID) || bundledConfig.projectId || '',
  storageBucket: cleanEnvValue(env.VITE_FIREBASE_STORAGE_BUCKET) || bundledConfig.storageBucket || '',
  messagingSenderId:
    cleanEnvValue(env.VITE_FIREBASE_MESSAGING_SENDER_ID) || bundledConfig.messagingSenderId || '',
  appId: cleanEnvValue(env.VITE_FIREBASE_APP_ID) || bundledConfig.appId || '',
  measurementId: cleanEnvValue(env.VITE_FIREBASE_MEASUREMENT_ID) || bundledConfig.measurementId || '',
};

export const isFirebaseConfigured = Boolean(
  firebaseConfig.apiKey && firebaseConfig.databaseURL && firebaseConfig.projectId
);

export interface FirebaseServices {
  app: FirebaseApp;
  auth: Auth;
  rtdb: Database;
  analytics?: Analytics;
}

let cachedServices: FirebaseServices | null = null;

export function getFirebaseServices(): FirebaseServices | null {
  if (!isFirebaseConfigured) return null;
  if (cachedServices) return cachedServices;

  const app = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
  const auth = getAuth(app);
  const rtdb = getDatabase(app);

  let analytics: Analytics | undefined;
  if (typeof window !== 'undefined' && firebaseConfig.measurementId) {
    isSupported().then((supported) => {
      if (supported) {
        analytics = getAnalytics(app);
      }
    }).catch(() => {});
  }

  cachedServices = { app, auth, rtdb, analytics };
  return cachedServices;
}
