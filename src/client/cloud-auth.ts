import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  getAuth,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();

function serializeUser(user: User | null) {
  if (!user) return null;
  return {
    uid: user.uid,
    email: user.email || '',
    displayName: user.displayName || user.email || 'Akun Cloud',
    photoURL: user.photoURL || '',
  };
}

const listeners = new Set<(u: ReturnType<typeof serializeUser>) => void>();

onAuthStateChanged(auth, (user) => {
  const info = serializeUser(user);
  listeners.forEach((fn) => {
    try {
      fn(info);
    } catch {
      // ignore listener errors
    }
  });
});

async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Silakan masuk dengan akun Google Cloud terlebih dahulu.');
  }
  const token = await user.getIdToken();
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(input, { ...init, headers });
}

declare global {
  interface Window {
    CloudAuth: {
      ready: Promise<void>;
      getUser: () => ReturnType<typeof serializeUser>;
      signIn: () => Promise<ReturnType<typeof serializeUser>>;
      signOut: () => Promise<void>;
      onAuthChange: (cb: (u: ReturnType<typeof serializeUser>) => void) => () => void;
      authFetch: typeof authFetch;
    };
  }
}

window.CloudAuth = {
  ready: auth.authStateReady(),
  getUser: () => serializeUser(auth.currentUser),
  signIn: async () => {
    const res = await signInWithPopup(auth, googleProvider);
    return serializeUser(res.user);
  },
  signOut: () => signOut(auth),
  onAuthChange: (cb) => {
    listeners.add(cb);
    auth.authStateReady().then(() => {
      try {
        cb(serializeUser(auth.currentUser));
      } catch {
        // ignore
      }
    });
    return () => {
      listeners.delete(cb);
    };
  },
  authFetch,
};
