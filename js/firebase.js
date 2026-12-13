// ============================================
// Firebase wiring for Poshaná enquiry forms.
// Leads are written to the "enquiries" collection in Firestore, with the
// branch the visitor picks: a "Your city" field is added to every form from
// the branches collection.
// ============================================
const firebaseConfig = {
  apiKey: "AIzaSyA6q2cN75_iHY9-hzyb6C6gObjrUBFOH94",
  authDomain: "poshana-36204.firebaseapp.com",
  projectId: "poshana-36204",
  storageBucket: "poshana-36204.firebasestorage.app",
  messagingSenderId: "658965368041",
  appId: "1:658965368041:web:c19e0d85e79a8a5e013478",
};

const isConfigured = !Object.values(firebaseConfig).some((v) => v.startsWith('REPLACE_WITH'));

let dbPromise = null;
async function getDb() {
  if (!isConfigured) return null;
  if (!dbPromise) {
    dbPromise = (async () => {
      const { initializeApp } = await import('https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js');
      const {
        getFirestore, collection, addDoc, getDocs, serverTimestamp,
      } = await import('https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js');
      const app = initializeApp(firebaseConfig);
      const firestore = getFirestore(app);
      return { firestore, collection, addDoc, getDocs, serverTimestamp };
    })();
  }
  return dbPromise;
}

// Branches visitors can choose from, loaded once for all forms on the page.
let branchesPromise = null;
function loadBranches() {
  branchesPromise ??= getDb().then(async (db) => {
    if (!db) return [];
    const snap = await db.getDocs(db.collection(db.firestore, 'branches'));
    return snap.docs.map((d) => ({ id: d.id, city: d.data().city || '' }))
      .filter((b) => b.city)
      .sort((a, b) => a.city.localeCompare(b.city));
  }).catch(() => []);
  return branchesPromise;
}

async function submitEnquiry(data, source) {
  const db = await getDb();
  if (!db) {
    throw new Error('not_configured');
  }
  const { firestore, collection, addDoc, serverTimestamp } = db;
  const branch = (await loadBranches()).find((b) => b.id === data.branchId);
  await addDoc(collection(firestore, 'enquiries'), {
    ...data,
    branchId: branch ? branch.id : null,
    branchName: branch ? branch.city : null,
    source,
    status: 'new',
    adminComment: '',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
}

// Adds a required "Your city" dropdown, listing the branches, right after
// the name / phone row (or above the submit button).
async function addBranchField(form) {
  const branches = await loadBranches();
  if (!branches.length) return;
  const id = `${form.dataset.source || 'enquiry'}-branch`;
  const field = document.createElement('div');
  field.className = 'field';
  field.innerHTML = `<label for="${id}">Your city</label><select id="${id}" name="branchId" required><option value="">Select your city</option></select>`;
  const select = field.querySelector('select');
  branches.forEach((b) => {
    const opt = document.createElement('option');
    opt.value = b.id;
    opt.textContent = b.city;
    select.appendChild(opt);
  });
  // With one branch, preselect it (defaultSelected survives form.reset()).
  if (branches.length === 1) select.options[1].defaultSelected = true;
  const nameRow = form.querySelector('.form-row');
  if (nameRow) nameRow.after(field);
  else form.querySelector('button[type="submit"]').before(field);
}

function wireEnquiryForm(form) {
  const status = form.querySelector('.form-status');
  const submitBtn = form.querySelector('button[type="submit"]');
  addBranchField(form);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form).entries());

    if (!data.name || !data.phone) {
      showStatus(status, 'error', 'Please fill in your name and phone number.');
      return;
    }

    const originalLabel = submitBtn ? submitBtn.textContent : null;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Sending…';
    }

    try {
      await submitEnquiry(data, form.dataset.source || 'website');
      showStatus(status, 'success', "Thanks! We've received your details — our team will call you shortly.");
      form.reset();
    } catch (err) {
      if (err.message === 'not_configured') {
        showStatus(status, 'error', `We're setting things up — please call us directly at +91 7416242883 for now.`);
      } else {
        showStatus(status, 'error', 'Something went wrong. Please try again or call us at +91 7416242883.');
      }
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = originalLabel;
      }
    }
  });
}

function showStatus(el, type, message) {
  if (!el) return;
  el.textContent = message;
  el.className = `form-status ${type}`;
}

document.querySelectorAll('form.enquiry-form').forEach(wireEnquiryForm);
