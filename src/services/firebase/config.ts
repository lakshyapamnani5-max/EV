import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import { getAuth, type Auth } from 'firebase/auth';
import { getDatabase, type Database } from 'firebase/database';
import { getStorage, type FirebaseStorage } from 'firebase/storage';
import { getAnalytics, isSupported, type Analytics } from 'firebase/analytics';
import bundledConfig from './firebase-web-config.json';

const env = import.meta.env;

export const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY || bundledConfig.apiKey || '',
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN || bundledConfig.authDomain || '',
  databaseURL: env.VITE_FIREBASE_DATABASE_URL || bundledConfig.databaseURL || '',
  projectId: env.VITE_FIREBASE_PROJECT_ID || bundledConfig.projectId || '',
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET || bundledConfig.storageBucket || '',
  messagingSenderId:
    env.VITE_FIREBASE_MESSAGING_SENDER_ID || bundledConfig.messagingSenderId || '',
  appId: env.VITE_FIREBASE_APP_ID || bundledConfig.appId || '',
  measurementId: env.VITE_FIREBASE_MEASUREMENT_ID || bundledConfig.measurementId || '',
};

export const isFirebaseConfigured = Boolean(
  firebaseConfig.apiKey && firebaseConfig.databaseURL && firebaseConfig.projectId
);

export interface FirebaseServices {
  app: FirebaseApp;
  auth: Auth;
  rtdb: Database;
  storage?: FirebaseStorage;
  analytics?: Analytics;
}

let cachedServices: FirebaseServices | null = null;

export function getFirebaseServices(): FirebaseServices | null {
  if (!isFirebaseConfigured) return null;
  if (cachedServices) return cachedServices;

  const app = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
  const auth = getAuth(app);
  const rtdb = getDatabase(app);
  const storage = firebaseConfig.storageBucket ? getStorage(app) : undefined;

  let analytics: Analytics | undefined;
  if (typeof window !== 'undefined' && firebaseConfig.measurementId) {
    isSupported().then((supported) => {
      if (supported) {
        analytics = getAnalytics(app);
      }
    }).catch(() => {});
  }

  cachedServices = { app, auth, rtdb, storage, analytics };
  return cachedServices;
}
