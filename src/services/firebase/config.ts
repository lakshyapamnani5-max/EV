import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import { getAuth, type Auth } from 'firebase/auth';
import { getDatabase, type Database } from 'firebase/database';
import bundledConfig from './firebase-web-config.json';

const env = import.meta.env;

export const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY || bundledConfig.apiKey || '',
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN || bundledConfig.authDomain || '',
  databaseURL: env.VITE_FIREBASE_DATABASE_URL || bundledConfig.databaseURL || '',
  projectId: env.VITE_FIREBASE_PROJECT_ID || bundledConfig.projectId || '',
  messagingSenderId:
    env.VITE_FIREBASE_MESSAGING_SENDER_ID || bundledConfig.messagingSenderId || '',
  appId: env.VITE_FIREBASE_APP_ID || bundledConfig.appId || '',
};

export const isFirebaseConfigured = Boolean(
  firebaseConfig.apiKey && firebaseConfig.databaseURL && firebaseConfig.projectId
);

export interface FirebaseServices {
  app: FirebaseApp;
  auth: Auth;
  rtdb: Database;
}

let cachedServices: FirebaseServices | null = null;

export function getFirebaseServices(): FirebaseServices | null {
  if (!isFirebaseConfigured) return null;
  if (cachedServices) return cachedServices;

  const app = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
  const auth = getAuth(app);
  const rtdb = getDatabase(app);

  cachedServices = { app, auth, rtdb };
  return cachedServices;
}
