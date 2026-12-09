// scripts/set-admin-claim.mjs
// Jednorazowy pomocnik: nadaje użytkownikowi-botu custom claim {admin: true}.
// Dlaczego to potrzebne: na stronie admin to NIE pole w users/{uid} —
// jedynym źródłem prawdy jest custom claim "admin" w tokenie Firebase Auth
// (index.html: currentUserIsAdmin = idTokenResult.claims.admin === true).
// Claimu nie da się ustawić z konsoli Firebase — tylko przez Admin SDK.
//
// Użycie (raz, lokalnie; klucz serwisowy potem USUŃ z dysku):
//   1. Firebase Console > Ustawienia projektu > Konta usługi
//      > „Wygeneruj nowy klucz prywatny” — zapisz JSON, np. /tmp/sa.json
//   2. npm install --no-save firebase-admin
//   3. FIREBASE_SERVICE_ACCOUNT_PATH=/tmp/sa.json node scripts/set-admin-claim.mjs --uid <UID_BOTA>
//      albo: ... --email bot@example.com
//   Wersja bez klucza, w przeglądarce (Cloud Shell): otwórz Cloud Shell
//   w konsoli Google Cloud dla tego projektu, wgraj ten skrypt i odpal
//   go BEZ zmiennej FIREBASE_SERVICE_ACCOUNT_PATH — wtedy użyje Twojego
//   zalogowanego konta Google (musisz być właścicielem projektu).
//   Np.: node set-admin-claim.mjs --uid <UID_BOTA> --verify-email
//   3b. Jeśli link weryfikacyjny ciągle wygasa (np. skaner poczty klika
//      w link przed Tobą): ten sam skrypt może oznaczyć e-mail bota jako
//      zweryfikowany bez linku — to konto bota, którego jesteś właścicielem:
//      ... --uid <UID_BOTA> --verify-email
//   4. Sprawdzenie: ... --check --uid <UID_BOTA>
//   5. Usunięcie roli: ... --revoke --uid <UID_BOTA>
//   6. rm /tmp/sa.json ; rm -rf node_modules  (jeśli firebase-admin nie jest potrzebny dalej)
//
// Ten skrypt NIE jest częścią pollera (poller nie ma zależności).

import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const getArg = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const uidArg = getArg('--uid');
const emailArg = getArg('--email');
const checkOnly = args.includes('--check');
const revoke = args.includes('--revoke');
const verifyEmail = args.includes('--verify-email');

if (!uidArg && !emailArg) {
    console.error('Użycie: FIREBASE_SERVICE_ACCOUNT_PATH=/ścieżka/klucz.json node scripts/set-admin-claim.mjs --uid <UID> [--check] [--revoke]\n   albo --email <adres> zamiast --uid.');
    process.exit(1);
}
const saPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH;
// Bez klucza (np. w Cloud Shell) skrypt użyje zalogowanego konta Google.

let getAuth;
try {
    const appMod = await import('firebase-admin/app');
    const authMod = await import('firebase-admin/auth');
    if (!appMod.getApps().length) {
        if (saPath) appMod.initializeApp({ credential: appMod.cert(JSON.parse(readFileSync(saPath, 'utf8'))) });
        else appMod.initializeApp({ credential: appMod.applicationDefault(), projectId: 'akademicka-liga-darta' });
    }
    getAuth = () => authMod.getAuth();
} catch (e) {
    console.error('Brak pakietu firebase-admin albo błąd inicjalizacji. Zainstaluj go raz lokalnie: npm install --no-save firebase-admin');
    console.error(String(e && e.message || e));
    process.exit(1);
}
const auth = getAuth();

let uid = uidArg;
if (!uid) {
    const user = await auth.getUserByEmail(emailArg);
    uid = user.uid;
}
if (checkOnly) {
    const user = await auth.getUser(uid);
    console.log(`Użytkownik ${user.email} (${uid})`);
    console.log(`  customClaims: ${JSON.stringify(user.customClaims || {})}`);
    console.log(`  emailVerified: ${user.emailVerified}`);
    console.log(`  admin: ${user.customClaims && user.customClaims.admin === true ? 'TAK' : 'NIE'}`);
    process.exit(0);
}
if (revoke) {
    await auth.setCustomUserClaims(uid, { admin: false });
    console.log(`Usunięto claim admin dla ${uid}.`);
} else {
    if (verifyEmail) {
        await auth.updateUser(uid, { emailVerified: true });
        console.log(`Oznaczono e-mail jako zweryfikowany dla ${uid} (bez linku, przez Admin SDK).`);
    }
    await auth.setCustomUserClaims(uid, { admin: true });
    const user = await auth.getUser(uid);
    console.log(`Nadano claim admin dla ${user.email} (${uid}).`);
    console.log(`  customClaims: ${JSON.stringify(user.customClaims || {})}`);
    console.log('Uwaga: claim działa w NOWYCH tokenach — poller loguje się na nowo przy każdym biegu, więc nic więcej nie trzeba robić.');
}
