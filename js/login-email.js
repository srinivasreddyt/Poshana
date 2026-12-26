// ============================================
// Phone + PIN logins (mentors, delivery executives, customers, branch
// users) are Firebase Auth email / password accounts whose email is made
// from the phone number. Firebase only lets an account change its own
// password, so when the admin sets a new PIN the admin panel creates a
// fresh account with the next "version" of the email (m9123456789.v2@…) and
// retires the old one. loginVersions/{sha256(kind:phone)} (publicly
// readable, holding only { v }) tells the sign-in pages which version is
// current. Shared by admin.js, mentor.js, delivery.js and customer.js.
// ============================================

const LOGIN_DOMAINS = {
  mentor: ['m', 'poshana-mentor.local'],
  de: ['d', 'poshana-delivery.local'],
  cust: ['c', 'poshana-customer.local'],
  bu: ['b', 'poshana-branch.local'],
};

export function normalizePhone(phone) {
  return String(phone || '').replace(/\D/g, '').slice(-10);
}

// The sign-in email for a kind of user, phone and version (1 = original).
export function loginEmail(kind, phone, version = 1) {
  const [prefix, domain] = LOGIN_DOMAINS[kind];
  return `${prefix}${normalizePhone(phone)}${version > 1 ? `.v${version}` : ''}@${domain}`;
}

// Document id in loginVersions: a hash, so the collection doesn't list
// phone numbers.
export async function loginVersionKey(kind, phone) {
  const bytes = new TextEncoder().encode(`${kind}:${normalizePhone(phone)}`);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

// After someone signs in with phone + PIN, keeps an admin-only copy of the
// PIN they typed (loginPins/{kind}_{recordId}) so the admin panel can show
// it, including PINs set before copies were kept. `fs` is { doc, setDoc,
// serverTimestamp }. Never fails the sign-in.
export async function rememberPin(db, fs, kind, recordId, { pin, phone }, uid) {
  try {
    await fs.setDoc(fs.doc(db, 'loginPins', `${kind}_${recordId}`), {
      pin, phone: normalizePhone(phone), loginUid: uid, updatedAt: fs.serverTimestamp(),
    });
  } catch (err) {
    /* the copy is a convenience for the admin */
  }
}

// The email to sign in with now. `fs` is { doc, getDoc } from the Firestore
// SDK; falls back to version 1 if the lookup fails.
export async function currentLoginEmail(db, fs, kind, phone) {
  let version = 1;
  try {
    const snap = await fs.getDoc(fs.doc(db, 'loginVersions', await loginVersionKey(kind, phone)));
    if (snap.exists()) version = snap.data().v || 1;
  } catch (err) {
    /* use the original email */
  }
  return loginEmail(kind, phone, version);
}
