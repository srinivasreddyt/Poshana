// ============================================
// Poshaná admin panel — auth + enquiries dashboard.
//
// The PIN the admin types maps to the password of a single, fixed
// Firebase Auth account (ADMIN_EMAIL). This keeps the login UI a
// simple PIN while Firestore security rules still require a real
// authenticated session (request.auth != null) for read/update —
// the PIN is not just a client-side gate.
// ============================================
import { visitDetailsHtml, profileHtml, findProfileSource } from './consultation-format.js';
import { createTypeahead } from './typeahead.js';
import { loginEmail, loginVersionKey, currentLoginEmail } from './login-email.js';

const firebaseConfig = {
  apiKey: "AIzaSyA6q2cN75_iHY9-hzyb6C6gObjrUBFOH94",
  authDomain: "poshana-36204.firebaseapp.com",
  projectId: "poshana-36204",
  storageBucket: "poshana-36204.firebasestorage.app",
  messagingSenderId: "658965368041",
  appId: "1:658965368041:web:c19e0d85e79a8a5e013478",
};

const ADMIN_EMAIL = "admin@poshana-admin.local";

const { initializeApp } = await import('https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js');
const {
  getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged, createUserWithEmailAndPassword,
} = await import('https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js');
const {
  getFirestore, collection, query, where, orderBy, onSnapshot, doc, getDoc, updateDoc, addDoc, setDoc, deleteDoc, getDocs, serverTimestamp,
} = await import('https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js');

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const loginScreen = document.getElementById('login-screen');
const adminApp = document.getElementById('admin-app');
const pinForm = document.getElementById('pin-form');
const pinInput = document.getElementById('pin-input');
const loginError = document.getElementById('login-error');
const logoutBtn = document.getElementById('logout-btn');

let allEnquiries = [];
let unsubscribeSnapshot = null;
let allSubscribers = [];
let unsubscribeSubSnapshot = null;
let allDeliveryExecs = [];
let unsubscribeDeSnapshot = null;
let allMentors = [];
let unsubscribeMentorSnapshot = null;
let allBranches = [];
let unsubscribeBranchSnapshot = null;
let selectedBranch = 'all';
try { selectedBranch = localStorage.getItem('poshana-admin-branch') || 'all'; } catch (e) { /* storage unavailable */ }

// ---------- Auth ----------
// Two kinds of sign-in share this page: the admin (PIN only) and branch
// users (phone + PIN, see loginKinds.bu), who only get their own branch and
// the sections the admin granted them. Firestore rules enforce the same.
let branchLoginMode = false;
document.getElementById('login-mode-toggle').addEventListener('click', () => {
  branchLoginMode = !branchLoginMode;
  document.getElementById('login-phone-field').hidden = !branchLoginMode;
  document.getElementById('login-phone').required = branchLoginMode;
  document.getElementById('login-title').textContent = branchLoginMode ? 'Branch Login' : 'Admin Access';
  document.getElementById('login-intro').textContent = branchLoginMode
    ? 'Sign in with your phone number and PIN.'
    : 'Enter your PIN to open the admin panel.';
  document.getElementById('login-mode-toggle').textContent = branchLoginMode
    ? 'Admin? Sign in with the admin PIN'
    : 'Branch staff? Sign in with your phone number';
  loginError.textContent = '';
});

pinForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const pin = pinInput.value.trim();
  const phone = normalizePhone(document.getElementById('login-phone').value);
  loginError.textContent = '';
  if (branchLoginMode && phone.length !== 10) {
    loginError.textContent = 'Enter your 10-digit phone number.';
    return;
  }
  const submitBtn = pinForm.querySelector('button[type="submit"]');
  submitBtn.disabled = true;
  submitBtn.textContent = 'Checking…';
  try {
    const email = branchLoginMode ? await currentLoginEmail(db, { doc, getDoc }, 'bu', phone) : ADMIN_EMAIL;
    await signInWithEmailAndPassword(auth, email, pin);
  } catch (err) {
    loginError.textContent = branchLoginMode ? 'Incorrect phone number or PIN.' : 'Incorrect PIN. Please try again.';
    pinInput.value = '';
    pinInput.focus();
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Unlock';
  }
});

logoutBtn.addEventListener('click', () => signOut(auth));

// Who is signed in: { admin: true } or, for a branch user,
// { admin: false, id, name, branchId, branchName, permissions }.
let role = null;
const PERMISSION_SECTIONS = ['subscribers', 'team', 'reports', 'revenue'];

// level: 'view' (view or edit granted) or 'edit'.
function can(section, level = 'view') {
  if (!role) return false;
  if (role.admin) return true;
  const granted = role.permissions?.[section] || 'none';
  return level === 'edit' ? granted === 'edit' : granted === 'view' || granted === 'edit';
}

async function resolveRole(user) {
  if (user.email === ADMIN_EMAIL) return { admin: true };
  const login = await getDoc(doc(db, 'branchLogins', user.uid));
  if (!login.exists()) throw new Error('This account is not set up for the admin panel.');
  const id = login.data().branchUserId;
  const snap = await getDoc(doc(db, 'branchUsers', id));
  if (!snap.exists()) throw new Error('This branch user no longer exists.');
  const data = snap.data();
  if (data.status === 'inactive') throw new Error('Your account is inactive. Please contact the admin.');
  return { admin: false, id, ...data };
}

onAuthStateChanged(auth, async (user) => {
  if (user) {
    try {
      role = await resolveRole(user);
    } catch (err) {
      await signOut(auth);
      loginError.textContent = err.message;
      return;
    }
    applyRole();
    loginScreen.hidden = true;
    adminApp.hidden = false;
    if (role.admin) startListening();
    if (can('subscribers') || can('reports') || can('revenue')) startListeningSubscribers();
    if (can('team') || can('subscribers') || can('reports')) {
      startListeningDeliveryExecs();
      startListeningMentors();
    }
    startListeningBranches();
    if (role.admin) startListeningBranchUsers();
  } else {
    role = null;
    stopListeningBranchUsers();
    adminApp.hidden = true;
    loginScreen.hidden = false;
    pinInput.value = '';
    if (unsubscribeSnapshot) {
      unsubscribeSnapshot();
      unsubscribeSnapshot = null;
    }
    if (unsubscribeSubSnapshot) {
      unsubscribeSubSnapshot();
      unsubscribeSubSnapshot = null;
    }
    if (unsubscribeDeSnapshot) {
      unsubscribeDeSnapshot();
      unsubscribeDeSnapshot = null;
    }
    if (unsubscribeMentorSnapshot) {
      unsubscribeMentorSnapshot();
      unsubscribeMentorSnapshot = null;
    }
    allEnquiries = [];
    allSubscribers = [];
    allDeliveryExecs = [];
    allMentors = [];
    if (unsubscribeBranchSnapshot) {
      unsubscribeBranchSnapshot();
      unsubscribeBranchSnapshot = null;
    }
    allBranches = [];
    stopReportListener();
    stopUpcomingSkipsListener();
    reportTabOpened = false;
  }
});

// Shapes the panel for the signed-in role: a branch user is pinned to their
// branch (no switcher), only sees the tabs they were granted, and opens on
// the first of them.
const TAB_SECTIONS = {
  enquiries: null, // admin only
  subscribers: 'subscribers',
  mentors: 'team',
  delivery: 'team',
  reports: 'reports',
  revenue: 'revenue',
  branches: null, // admin only
};

function applyRole() {
  const isAdmin = role.admin;
  document.getElementById('panel-subtitle').textContent = isAdmin ? 'Admin Panel' : 'Branch Panel';
  document.getElementById('branch-switcher-label').hidden = !isAdmin;
  const badge = document.getElementById('branch-user-badge');
  badge.hidden = isAdmin;
  if (isAdmin) {
    try { selectedBranch = localStorage.getItem('poshana-admin-branch') || 'all'; } catch (e) { selectedBranch = 'all'; }
  } else {
    badge.textContent = `${role.name || 'Branch user'} · ${role.branchName || 'Branch'}`;
    selectedBranch = role.branchId;
  }

  let firstTab = null;
  document.querySelectorAll('.admin-nav-item').forEach((btn) => {
    const section = TAB_SECTIONS[btn.dataset.tab];
    const visible = isAdmin || (section !== null && can(section));
    btn.hidden = !visible;
    if (visible && !firstTab) firstTab = btn;
  });

  // Add buttons only for sections the user can edit.
  document.getElementById('add-subscriber-btn').hidden = !can('subscribers', 'edit');
  document.getElementById('add-mentor-btn').hidden = !can('team', 'edit');
  document.getElementById('add-de-btn').hidden = !can('team', 'edit');
  firstTab?.click();
}

// View-only drawers: every field disabled and the save / login / upload
// controls hidden.
function lockDrawerForm(formId, editable) {
  const form = document.getElementById(formId);
  form.querySelectorAll('input, select, textarea').forEach((el) => { el.disabled = !editable; });
  form.querySelectorAll('button[type="submit"]').forEach((btn) => { btn.hidden = !editable; });
}

// ---------- Tabs ----------
document.querySelectorAll('.admin-nav-item').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.admin-nav-item').forEach((b) => b.classList.toggle('active', b === btn));
    const tab = btn.dataset.tab;
    document.getElementById('tab-enquiries').hidden = tab !== 'enquiries';
    document.getElementById('tab-subscribers').hidden = tab !== 'subscribers';
    document.getElementById('tab-mentors').hidden = tab !== 'mentors';
    document.getElementById('tab-delivery').hidden = tab !== 'delivery';
    document.getElementById('tab-branches').hidden = tab !== 'branches';
    document.getElementById('tab-reports').hidden = tab !== 'reports';
    document.getElementById('tab-revenue').hidden = tab !== 'revenue';
    if (tab === 'reports') ensureReportListener();
  });
});

// ---------- Data ----------
function startListening() {
  const tbody = document.getElementById('enquiries-tbody');
  const loadingState = document.getElementById('loading-state');
  const q = query(collection(db, 'enquiries'), orderBy('createdAt', 'desc'));
  unsubscribeSnapshot = onSnapshot(q, (snapshot) => {
    allEnquiries = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
    loadingState.hidden = true;
    renderStats();
    renderTable();
  }, (err) => {
    loadingState.textContent = 'Could not load enquiries: ' + err.message;
  });
}

function renderStats() {
  document.getElementById('stat-total').textContent = allEnquiries.length;
  document.getElementById('stat-new').textContent = allEnquiries.filter((e) => e.status !== 'closed').length;
  document.getElementById('stat-closed').textContent = allEnquiries.filter((e) => e.status === 'closed').length;
}

// ---------- Filters ----------
const state = {
  statusFilter: 'all',
  search: '',
  dateType: 'all',
};

document.querySelectorAll('.status-pill').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.status-pill').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.statusFilter = btn.dataset.statusFilter;
    renderTable();
  });
});

document.getElementById('search-input').addEventListener('input', (e) => {
  state.search = e.target.value.trim().toLowerCase();
  renderTable();
});

const dateFilterType = document.getElementById('date-filter-type');
const dayInput = document.getElementById('date-filter-day');
const monthInput = document.getElementById('date-filter-month');
const yearInput = document.getElementById('date-filter-year');

function todayParts() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return { y, m, d };
}

dateFilterType.addEventListener('change', () => {
  state.dateType = dateFilterType.value;
  dayInput.hidden = state.dateType !== 'day';
  monthInput.hidden = state.dateType !== 'month';
  yearInput.hidden = state.dateType !== 'year';

  const { y, m, d } = todayParts();
  if (state.dateType === 'day' && !dayInput.value) dayInput.value = `${y}-${m}-${d}`;
  if (state.dateType === 'month' && !monthInput.value) monthInput.value = `${y}-${m}`;
  if (state.dateType === 'year' && !yearInput.value) yearInput.value = `${y}`;

  renderTable();
});
[dayInput, monthInput, yearInput].forEach((el) => el.addEventListener('input', renderTable));

document.getElementById('clear-filters-btn').addEventListener('click', () => {
  state.statusFilter = 'all';
  state.search = '';
  state.dateType = 'all';
  document.querySelectorAll('.status-pill').forEach((b) => b.classList.toggle('active', b.dataset.statusFilter === 'all'));
  document.getElementById('search-input').value = '';
  dateFilterType.value = 'all';
  dayInput.hidden = monthInput.hidden = yearInput.hidden = true;
  dayInput.value = monthInput.value = yearInput.value = '';
  renderTable();
});

function toDate(ts) {
  if (!ts) return null;
  if (typeof ts.toDate === 'function') return ts.toDate();
  return new Date(ts);
}

function matchesDateFilter(enq) {
  if (state.dateType === 'all') return true;
  const d = toDate(enq.createdAt);
  if (!d) return false;
  const iso = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  if (state.dateType === 'day') return !!dayInput.value && iso === dayInput.value;
  if (state.dateType === 'month') return !!monthInput.value && iso.slice(0, 7) === monthInput.value;
  if (state.dateType === 'year') return !!yearInput.value && String(d.getFullYear()) === String(yearInput.value);
  return true;
}

function getFilteredEnquiries() {
  return allEnquiries.filter((enq) => {
    if (!inBranch(enq)) return false;
    if (state.statusFilter === 'new' && enq.status === 'closed') return false;
    if (state.statusFilter === 'closed' && enq.status !== 'closed') return false;
    if (state.search) {
      const haystack = `${enq.name || ''} ${enq.phone || ''}`.toLowerCase();
      if (!haystack.includes(state.search)) return false;
    }
    if (!matchesDateFilter(enq)) return false;
    return true;
  });
}

function formatDate(ts) {
  const d = toDate(ts);
  if (!d) return '—';
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) +
    ' · ' + d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
}

function renderTable() {
  const tbody = document.getElementById('enquiries-tbody');
  const emptyState = document.getElementById('empty-state');
  const filtered = getFilteredEnquiries();

  tbody.innerHTML = '';
  emptyState.hidden = filtered.length > 0;

  filtered.forEach((enq) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${formatDate(enq.createdAt)}</td>
      <td class="cell-name">${escapeHtml(enq.name || '—')}</td>
      <td>${escapeHtml(enq.phone || '—')}</td>
      <td>${escapeHtml(enq.branchName || '—')}</td>
      <td>${escapeHtml(enq.plan || enq.goal || '—')}</td>
      <td>${escapeHtml(enq.source || '—')}</td>
      <td><span class="badge ${enq.status === 'closed' ? 'badge-closed' : 'badge-new'}">${enq.status === 'closed' ? 'Closed' : 'New'}</span></td>
    `;
    tr.addEventListener('click', () => openDrawer(enq.id));
    tbody.appendChild(tr);
  });
}

// ---------- Branches ----------
function startListeningBranches() {
  unsubscribeBranchSnapshot = onSnapshot(collection(db, 'branches'), (snapshot) => {
    allBranches = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => branchLabel(a).localeCompare(branchLabel(b)));
    populateBranchSwitcher();
    rerenderBranchScoped();
  });
}

function branchLabel(b) {
  return b.city || 'Unnamed branch';
}

function inBranch(record) {
  return selectedBranch === 'all' || record.branchId === selectedBranch;
}

function populateBranchSwitcher() {
  const select = document.getElementById('branch-switcher');
  select.innerHTML = '<option value="all">All branches</option>';
  allBranches.forEach((b) => {
    const opt = document.createElement('option');
    opt.value = b.id;
    opt.textContent = branchLabel(b);
    select.appendChild(opt);
  });
  if (selectedBranch !== 'all' && !allBranches.some((b) => b.id === selectedBranch)) selectedBranch = 'all';
  select.value = selectedBranch;
}

document.getElementById('branch-switcher').addEventListener('change', (e) => {
  selectedBranch = e.target.value;
  try { localStorage.setItem('poshana-admin-branch', selectedBranch); } catch (err) { /* storage unavailable */ }
  rerenderBranchScoped();
});

function rerenderBranchScoped() {
  if (role?.admin) renderTable();
  syncBranchFilters();
  refreshAssigneeFilters();
  renderSubStats();
  renderSubscribersTable();
  renderMentorStats();
  renderMentorTable();
  renderDeStats();
  renderDeTable();
  renderBranchTable();
  renderReport();
  renderRevenue();
}

function refreshAssigneeFilters() {
  populateAssigneeFilter('sub-mentor-filter', allMentors.filter(inBranch), 'mentorFilter', 'All Mentors', 'No Mentor');
  populateAssigneeFilter('sub-de-filter', allDeliveryExecs.filter(inBranch), 'deFilter', 'All Executives', 'Unassigned');
}

// New records default to the branch currently selected in the sidebar; with
// "All branches" selected the admin must pick one (the select is required).
// Branch users only get their own branch.
function populateBranchSelect(selectId, currentId) {
  const select = document.getElementById(selectId);
  select.innerHTML = '<option value="">Select branch</option>';
  allBranches.filter((b) => role?.admin || b.id === role?.branchId).forEach((b) => {
    const opt = document.createElement('option');
    opt.value = b.id;
    opt.textContent = branchLabel(b);
    select.appendChild(opt);
  });
  select.value = currentId || (selectedBranch !== 'all' ? selectedBranch : '');
}

function readBranch(selectId) {
  const select = document.getElementById(selectId);
  const branch = allBranches.find((b) => b.id === select.value);
  return { branchId: branch ? branch.id : null, branchName: branch ? branchLabel(branch) : null };
}

// Mentor / delivery exec options for the subscriber form: people in the
// subscriber's branch (or with no branch yet). When opening an existing
// subscriber, keepCurrent also keeps their current assignee listed.
// The empty option explains an empty list: no branch picked yet, or nobody
// in that branch.
function populateSubAssignees(mentorId, deId, keepCurrent) {
  const branchSelect = document.getElementById('sub-branch');
  const branchId = branchSelect.value;
  const branchName = branchSelect.selectedOptions[0]?.textContent;
  const allowed = (p, currentId) => !p.branchId || p.branchId === branchId || (keepCurrent && p.id === currentId);
  const emptyLabel = (people, tab) => {
    if (people.length) return 'Unassigned';
    if (!branchId) return 'Select a branch first';
    return `None in ${branchName} yet — add one in the ${tab} tab`;
  };
  const mentors = allMentors.filter((p) => allowed(p, mentorId));
  const execs = allDeliveryExecs.filter((p) => allowed(p, deId));
  populateAssigneeSelect('sub-mentor', mentors, mentorId, 'specialization', emptyLabel(mentors, 'Mentors'));
  populateAssigneeSelect('sub-delivery-exec', execs, deId, 'area', emptyLabel(execs, 'Delivery Executives'));
}

document.getElementById('sub-branch').addEventListener('change', () => {
  populateSubAssignees(document.getElementById('sub-mentor').value, document.getElementById('sub-delivery-exec').value, false);
});

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

// ---------- Drawer ----------
const drawer = document.getElementById('detail-drawer');
let activeEnquiryId = null;

function openDrawer(id) {
  const enq = allEnquiries.find((e) => e.id === id);
  if (!enq) return;
  activeEnquiryId = id;

  document.getElementById('drawer-name').textContent = enq.name || 'Unnamed';
  document.getElementById('drawer-phone').textContent = enq.phone || '—';
  document.getElementById('drawer-email').textContent = enq.email || '—';
  document.getElementById('drawer-plan').textContent = enq.plan || enq.goal || '—';
  document.getElementById('drawer-source').textContent = enq.source || '—';
  document.getElementById('drawer-branch').textContent = enq.branchName || '—';
  document.getElementById('drawer-date').textContent = formatDate(enq.createdAt);

  const msg = enq.message || enq.notes || '';
  const msgBox = document.getElementById('drawer-message');
  const msgLabel = document.getElementById('drawer-message-label');
  if (msg) {
    msgBox.textContent = msg;
    msgBox.hidden = false;
    msgLabel.hidden = false;
  } else {
    msgBox.hidden = true;
    msgLabel.hidden = true;
  }

  const isClosed = enq.status === 'closed';
  const badge = document.getElementById('drawer-badge');
  badge.textContent = isClosed ? 'Closed' : 'New';
  badge.className = 'badge ' + (isClosed ? 'badge-closed' : 'badge-new');

  document.querySelectorAll('.status-toggle button').forEach((btn) => {
    const matches = (btn.dataset.status === 'closed') === isClosed;
    btn.classList.toggle('active', matches);
  });

  document.getElementById('drawer-comment').value = enq.adminComment || '';
  document.getElementById('drawer-save-status').textContent = '';

  drawer.hidden = false;
}

function closeDrawer() {
  drawer.hidden = true;
  activeEnquiryId = null;
}

document.getElementById('drawer-close').addEventListener('click', closeDrawer);
document.getElementById('drawer-backdrop').addEventListener('click', closeDrawer);

document.querySelectorAll('.status-toggle button').forEach((btn) => {
  btn.addEventListener('click', async () => {
    if (!activeEnquiryId) return;
    const newStatus = btn.dataset.status;
    document.querySelectorAll('.status-toggle button').forEach((b) => b.classList.toggle('active', b === btn));
    try {
      await updateDoc(doc(db, 'enquiries', activeEnquiryId), {
        status: newStatus,
        updatedAt: serverTimestamp(),
      });
      const badge = document.getElementById('drawer-badge');
      badge.textContent = newStatus === 'closed' ? 'Closed' : 'New';
      badge.className = 'badge ' + (newStatus === 'closed' ? 'badge-closed' : 'badge-new');
      document.getElementById('drawer-save-status').textContent = 'Status updated.';
    } catch (err) {
      document.getElementById('drawer-save-status').textContent = 'Could not update status.';
    }
  });
});

document.getElementById('save-drawer-btn').addEventListener('click', async () => {
  if (!activeEnquiryId) return;
  const saveStatus = document.getElementById('drawer-save-status');
  const comment = document.getElementById('drawer-comment').value;
  saveStatus.textContent = 'Saving…';
  try {
    await updateDoc(doc(db, 'enquiries', activeEnquiryId), {
      adminComment: comment,
      updatedAt: serverTimestamp(),
    });
    saveStatus.textContent = 'Comment saved.';
  } catch (err) {
    saveStatus.textContent = 'Could not save comment.';
  }
});

// ============================================
// Subscribers
// ============================================
// The admin reads whole collections; a branch user may only query their
// own branch (Firestore rules reject anything wider). Branch queries skip
// orderBy, which would need a composite index, and sort here instead.
function scopedQuery(collectionName, field, direction) {
  if (role?.admin) return query(collection(db, collectionName), orderBy(field, direction));
  return query(collection(db, collectionName), where('branchId', '==', role.branchId));
}

function sortedDocs(snapshot, field, direction) {
  const value = (x) => (field === 'startDate' ? toDate(x[field])?.getTime() || 0 : (x[field] || '').toString().toLowerCase());
  const docs = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
  if (role?.admin) return docs;
  return docs.sort((a, b) => (value(a) < value(b) ? -1 : value(a) > value(b) ? 1 : 0) * (direction === 'desc' ? -1 : 1));
}

function startListeningSubscribers() {
  const loadingState = document.getElementById('sub-loading-state');
  const q = scopedQuery('subscribers', 'startDate', 'desc');
  unsubscribeSubSnapshot = onSnapshot(q, (snapshot) => {
    allSubscribers = sortedDocs(snapshot, 'startDate', 'desc');
    loadingState.hidden = true;
    renderSubStats();
    renderSubscribersTable();
    renderDeTable();
    renderMentorTable();
    renderBranchTable();
    renderReport();
    renderRevenue();
    if (activeDeId && !deDrawer.hidden) renderAssignedList('de', 'deliveryExecId', activeDeId, closeDeDrawer);
    if (activeMentorId && !mentorDrawer.hidden) renderAssignedList('mentor', 'mentorId', activeMentorId, closeMentorDrawer);
    if (activeSubscriberId && !subDrawer.hidden) renderLogin('cust', allSubscribers.find((s) => s.id === activeSubscriberId));
  }, (err) => {
    loadingState.textContent = 'Could not load subscribers: ' + err.message;
  });
}

function renderSubStats() {
  const subs = allSubscribers.filter(inBranch);
  document.getElementById('sub-stat-total').textContent = subs.length;
  document.getElementById('sub-stat-active').textContent = subs.filter((s) => s.status === 'active').length;
  document.getElementById('sub-stat-essential').textContent = subs.filter((s) => s.plan === 'Essential').length;
  document.getElementById('sub-stat-balanced').textContent = subs.filter((s) => s.plan === 'Balanced').length;
  document.getElementById('sub-stat-complete').textContent = subs.filter((s) => s.plan === 'Complete Wellness').length;
}

// ---------- Subscriber filters ----------
const subState = {
  statusFilter: 'all',
  search: '',
  subscriberId: null, // set when a subscriber is picked from the search suggestions
  planFilter: 'all',
  mentorFilter: 'all',
  deFilter: 'all',
  dateType: 'all',
};

document.querySelectorAll('[data-sub-status-filter]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-sub-status-filter]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    subState.statusFilter = btn.dataset.subStatusFilter;
    renderSubscribersTable();
  });
});

// Typing narrows the table and lists matching subscribers; picking one
// shows just that subscriber.
const subSearch = createTypeahead({
  input: document.getElementById('sub-search-input'),
  list: document.getElementById('sub-search-suggestions'),
  suggest: (q) => suggestSubscribers(q, (s) => subBranchFilter.matches(s)),
  emptyText: 'No matching subscriber',
  onType: (q) => {
    subState.search = q;
    subState.subscriberId = null;
    renderSubscribersTable();
  },
  onPick: (item) => {
    subState.search = '';
    subState.subscriberId = item.id;
    renderSubscribersTable();
  },
});

// ---------- Subscriber search ----------
function matchesNameOrPhone(sub, query) {
  return `${sub.name || ''} ${sub.phone || ''}`.toLowerCase().includes(query);
}

// Type-ahead items for subscribers in the sidebar's branch whose name or
// phone matches; `extraFilter` narrows them further.
function suggestSubscribers(query, extraFilter = () => true) {
  return allSubscribers
    .filter((s) => inBranch(s) && extraFilter(s) && matchesNameOrPhone(s, query))
    .sort((a, b) => (a.name || '').localeCompare(b.name || ''))
    .slice(0, 8)
    .map((s) => ({ id: s.id, label: s.name || 'Unnamed', meta: [s.phone, s.branchName, s.plan].filter(Boolean).join(' · ') }));
}

// ---------- Branch type-ahead filter ----------
// Used by the Subscribers, Mentors and Delivery Executives tabs. From 2
// letters on it suggests matching branches and narrows the table to them;
// picking a suggestion filters to that branch. It only shows while the
// sidebar is on "All branches" (see syncBranchFilters).
function matchingBranches(query) {
  return query.length < 2 ? [] : allBranches.filter((b) => branchLabel(b).toLowerCase().includes(query));
}

function createBranchFilter(prefix, onChange) {
  const input = document.getElementById(`${prefix}-branch-filter`);
  let query = '';
  let branchId = null;

  const typeahead = createTypeahead({
    input,
    list: document.getElementById(`${prefix}-branch-suggestions`),
    suggest: (q) => matchingBranches(q).map((b) => ({ id: b.id, label: branchLabel(b) })),
    emptyText: 'No matching branch',
    onType: (q) => {
      query = q;
      branchId = null;
      onChange();
    },
    onPick: (item) => {
      query = item.label.toLowerCase();
      branchId = item.id;
      onChange();
    },
  });

  function reset() {
    query = '';
    branchId = null;
    typeahead.reset();
  }

  return {
    reset,
    sync() {
      const showAll = selectedBranch === 'all';
      input.parentElement.hidden = !showAll;
      if (!showAll) reset();
    },
    matches(record) {
      if (branchId) return record.branchId === branchId;
      if (query.length < 2) return true;
      return matchingBranches(query).some((b) => b.id === record.branchId);
    },
  };
}

const subBranchFilter = createBranchFilter('sub', () => renderSubscribersTable());
const mentorBranchFilter = createBranchFilter('mentor', () => renderMentorTable());
const deBranchFilter = createBranchFilter('de', () => renderDeTable());

function syncBranchFilters() {
  [subBranchFilter, mentorBranchFilter, deBranchFilter].forEach((f) => f.sync());
}

document.getElementById('sub-plan-filter').addEventListener('change', (e) => {
  subState.planFilter = e.target.value;
  renderSubscribersTable();
});

document.getElementById('sub-mentor-filter').addEventListener('change', (e) => {
  subState.mentorFilter = e.target.value;
  renderSubscribersTable();
});

document.getElementById('sub-de-filter').addEventListener('change', (e) => {
  subState.deFilter = e.target.value;
  renderSubscribersTable();
});

// Rebuilt whenever the mentor / delivery exec list changes; keeps the current
// selection, falling back to "all" if that person was removed.
function populateAssigneeFilter(selectId, people, stateKey, allLabel, noneLabel) {
  const select = document.getElementById(selectId);
  select.innerHTML = '';
  [['all', allLabel], ['unassigned', noneLabel], ...people.map((p) => [p.id, p.name])].forEach(([value, label]) => {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = label;
    select.appendChild(opt);
  });
  const current = subState[stateKey];
  const stillExists = current === 'all' || current === 'unassigned' || people.some((p) => p.id === current);
  if (!stillExists) subState[stateKey] = 'all';
  select.value = subState[stateKey];
}

function matchesAssignee(filterValue, assignedId) {
  if (filterValue === 'all') return true;
  if (filterValue === 'unassigned') return !assignedId;
  return assignedId === filterValue;
}

const subDateFilterType = document.getElementById('sub-date-filter-type');
const subDayInput = document.getElementById('sub-date-filter-day');
const subMonthInput = document.getElementById('sub-date-filter-month');
const subYearInput = document.getElementById('sub-date-filter-year');

subDateFilterType.addEventListener('change', () => {
  subState.dateType = subDateFilterType.value;
  subDayInput.hidden = subState.dateType !== 'day';
  subMonthInput.hidden = subState.dateType !== 'month';
  subYearInput.hidden = subState.dateType !== 'year';

  const { y, m, d } = todayParts();
  if (subState.dateType === 'day' && !subDayInput.value) subDayInput.value = `${y}-${m}-${d}`;
  if (subState.dateType === 'month' && !subMonthInput.value) subMonthInput.value = `${y}-${m}`;
  if (subState.dateType === 'year' && !subYearInput.value) subYearInput.value = `${y}`;

  renderSubscribersTable();
});
[subDayInput, subMonthInput, subYearInput].forEach((el) => el.addEventListener('input', renderSubscribersTable));

document.getElementById('sub-clear-filters-btn').addEventListener('click', () => {
  subState.statusFilter = 'all';
  subState.search = '';
  subState.subscriberId = null;
  subState.planFilter = 'all';
  subState.mentorFilter = 'all';
  subState.deFilter = 'all';
  subState.dateType = 'all';
  subBranchFilter.reset();
  document.querySelectorAll('[data-sub-status-filter]').forEach((b) => b.classList.toggle('active', b.dataset.subStatusFilter === 'all'));
  subSearch.reset();
  document.getElementById('sub-plan-filter').value = 'all';
  document.getElementById('sub-mentor-filter').value = 'all';
  document.getElementById('sub-de-filter').value = 'all';
  subDateFilterType.value = 'all';
  subDayInput.hidden = subMonthInput.hidden = subYearInput.hidden = true;
  subDayInput.value = subMonthInput.value = subYearInput.value = '';
  renderSubscribersTable();
});

// A subscriber "matches" a day/month/year when their [startDate, endDate]
// window overlaps that period — e.g. someone who started in September on a
// 3-month plan still shows up under a November or December filter.
function matchesSubDateFilter(sub) {
  if (subState.dateType === 'all') return true;
  const start = toDate(sub.startDate);
  const end = toDate(sub.endDate) || start;
  if (!start) return false;

  let periodStart, periodEnd;
  if (subState.dateType === 'day') {
    if (!subDayInput.value) return false;
    const [y, m, d] = subDayInput.value.split('-').map(Number);
    periodStart = new Date(y, m - 1, d);
    periodEnd = new Date(y, m - 1, d, 23, 59, 59);
  } else if (subState.dateType === 'month') {
    if (!subMonthInput.value) return false;
    const [y, m] = subMonthInput.value.split('-').map(Number);
    periodStart = new Date(y, m - 1, 1);
    periodEnd = new Date(y, m, 0, 23, 59, 59);
  } else if (subState.dateType === 'year') {
    if (!subYearInput.value) return false;
    const y = Number(subYearInput.value);
    periodStart = new Date(y, 0, 1);
    periodEnd = new Date(y, 11, 31, 23, 59, 59);
  } else {
    return true;
  }

  return start <= periodEnd && end >= periodStart;
}

function getFilteredSubscribers() {
  return allSubscribers.filter((sub) => {
    if (!inBranch(sub)) return false;
    if (!subBranchFilter.matches(sub)) return false;
    if (subState.statusFilter !== 'all' && sub.status !== subState.statusFilter) return false;
    if (subState.planFilter !== 'all' && sub.plan !== subState.planFilter) return false;
    if (!matchesAssignee(subState.mentorFilter, sub.mentorId)) return false;
    if (!matchesAssignee(subState.deFilter, sub.deliveryExecId)) return false;
    if (subState.subscriberId && sub.id !== subState.subscriberId) return false;
    if (subState.search && !matchesNameOrPhone(sub, subState.search)) return false;
    if (!matchesSubDateFilter(sub)) return false;
    return true;
  });
}

function formatShortDate(ts) {
  const d = toDate(ts);
  if (!d) return '—';
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function formatCurrency(amount) {
  if (amount === undefined || amount === null || amount === '') return '—';
  return '₹' + Number(amount).toLocaleString('en-IN');
}

const subStatusLabel = { active: 'Active', paused: 'Paused', cancelled: 'Cancelled' };
const subStatusBadgeClass = { active: 'badge-new', paused: 'badge-paused', cancelled: 'badge-closed' };

function renderSubscribersTable() {
  const tbody = document.getElementById('subscribers-tbody');
  const emptyState = document.getElementById('sub-empty-state');
  const filtered = getFilteredSubscribers();

  document.getElementById('sub-stat-shown').textContent = filtered.length;
  tbody.innerHTML = '';
  emptyState.hidden = filtered.length > 0;

  filtered.forEach((sub) => {
    const tr = document.createElement('tr');
    const status = sub.status || 'active';
    tr.innerHTML = `
      <td class="cell-name">${escapeHtml(sub.name || '—')}</td>
      <td>${escapeHtml(sub.phone || '—')}</td>
      <td>${escapeHtml(sub.branchName || '—')}</td>
      <td>${escapeHtml(sub.plan || '—')}</td>
      <td>${formatShortDate(sub.startDate)}</td>
      <td>${formatShortDate(sub.endDate)}</td>
      <td>${formatCurrency(sub.amount)}</td>
      <td><span class="badge ${subStatusBadgeClass[status] || 'badge-new'}">${subStatusLabel[status] || status}</span></td>
      <td>${escapeHtml(sub.mentorName || '—')}</td>
      <td>${escapeHtml(sub.deliveryExecName || '—')}</td>
    `;
    tr.addEventListener('click', () => openSubscriberDrawer(sub.id));
    tbody.appendChild(tr);
  });
}

// ---------- Subscriber drawer (add / edit) ----------
const subDrawer = document.getElementById('subscriber-drawer');
const subForm = document.getElementById('subscriber-form');
const subComputedEnd = document.getElementById('sub-computed-end');
let activeSubscriberId = null;

function toDateInputValue(ts) {
  const d = toDate(ts);
  if (!d) return '';
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function computeEndDate(startDateStr, durationMonths) {
  const [y, m, d] = startDateStr.split('-').map(Number);
  const start = new Date(y, m - 1, d);
  const end = new Date(start);
  end.setMonth(end.getMonth() + Number(durationMonths));
  end.setDate(end.getDate() - 1);
  return end;
}

function updateComputedEndPreview() {
  const startVal = document.getElementById('sub-start-date').value;
  const duration = document.getElementById('sub-duration').value;
  if (!startVal) {
    subComputedEnd.textContent = '';
    return;
  }
  const end = computeEndDate(startVal, duration);
  subComputedEnd.textContent = 'Subscription ends: ' + end.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}
document.getElementById('sub-start-date').addEventListener('input', updateComputedEndPreview);
document.getElementById('sub-duration').addEventListener('change', updateComputedEndPreview);

function populateAssigneeSelect(selectId, people, selectedId, detailKey, emptyLabel = 'Unassigned') {
  const select = document.getElementById(selectId);
  select.innerHTML = '';
  const none = document.createElement('option');
  none.value = '';
  none.textContent = emptyLabel;
  select.appendChild(none);
  people.forEach((p) => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name + (p[detailKey] ? ' — ' + p[detailKey] : '');
    opt.dataset.name = p.name || '';
    select.appendChild(opt);
  });
  select.value = selectedId || '';
}

// Returns the selected person's id and name, or nulls when unassigned.
function readAssigneeSelect(selectId) {
  const select = document.getElementById(selectId);
  if (!select.value) return { id: null, name: null };
  return { id: select.value, name: select.options[select.selectedIndex].dataset.name };
}

function openSubscriberDrawer(id) {
  activeSubscriberId = id || null;
  const sub = id ? allSubscribers.find((s) => s.id === id) : null;

  document.getElementById('sub-drawer-title').textContent = sub ? 'Edit Subscriber' : 'Add Subscriber';
  populateBranchSelect('sub-branch', sub?.branchId);
  document.getElementById('sub-name').value = sub?.name || '';
  document.getElementById('sub-phone').value = sub?.phone || '';
  document.getElementById('sub-email').value = sub?.email || '';
  document.getElementById('sub-plan').value = sub?.plan || 'Balanced';
  document.getElementById('sub-address').value = sub?.address || '';
  document.getElementById('sub-lat').value = sub?.location?.lat ?? '';
  document.getElementById('sub-lng').value = sub?.location?.lng ?? '';
  syncSubLocationPreview();
  document.getElementById('sub-start-date').value = sub ? toDateInputValue(sub.startDate) : '';
  document.getElementById('sub-duration').value = sub?.durationMonths || '1';
  document.getElementById('sub-amount').value = sub?.amount ?? '';
  document.getElementById('sub-status').value = sub?.status || 'active';
  populateSubAssignees(sub?.mentorId, sub?.deliveryExecId, true);
  document.getElementById('sub-notes').value = sub?.notes || '';
  document.getElementById('sub-save-status').textContent = '';
  updateComputedEndPreview();
  loadSubscriberConsultations(activeSubscriberId);
  lockDrawerForm('subscriber-form', can('subscribers', 'edit'));
  renderLogin('cust', sub);
  // Keeps the customer's copy fresh (e.g. after a branch contact change).
  if (sub?.loginUid && can('subscribers', 'edit')) syncCustomerView(sub);

  subDrawer.hidden = false;
}

async function loadSubscriberConsultations(subId) {
  const section = document.getElementById('sub-consult-section');
  const list = document.getElementById('sub-consult-list');
  if (!subId) {
    section.hidden = true;
    return;
  }
  section.hidden = false;
  list.innerHTML = '<p class="assigned-empty">Loading…</p>';
  try {
    // Branch users may only read consultations tagged with their branch.
    const constraints = [where('subscriberId', '==', subId)];
    if (!role.admin) constraints.push(where('branchId', '==', role.branchId));
    const snap = await getDocs(query(collection(db, 'consultations'), ...constraints));
    if (activeSubscriberId !== subId) return;
    const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (toDate(b.date)?.getTime() || 0) - (toDate(a.date)?.getTime() || 0));
    const profileSource = findProfileSource(items);
    document.getElementById('sub-profile').innerHTML = profileSource
      ? profileHtml(profileSource.profile)
      : '<p class="assigned-empty">Not recorded yet — the mentor captures it during the first consultation.</p>';
    document.getElementById('sub-consult-count').textContent = items.length;
    list.innerHTML = items.length
      ? items.map((c) => consultationCardHtml(c, profileSource)).join('')
      : '<p class="assigned-empty">No consultations recorded yet.</p>';
  } catch (err) {
    list.innerHTML = `<p class="assigned-empty">Could not load consultations: ${escapeHtml(err.message)}</p>`;
  }
}

function consultationCardHtml(c, profileSource) {
  return `
    <div class="assigned-item consult-item">
      <div class="assigned-item-top">
        <strong>${formatShortDate(c.date)}${c.id === profileSource?.id ? ' · First consultation' : ''}</strong>
        <span class="assigned-item-meta">${escapeHtml(c.mentorName || '')}</span>
      </div>
      <div class="assigned-item-meta">${visitDetailsHtml(c, profileSource?.profile?.height)}</div>
    </div>`;
}

function closeSubscriberDrawer() {
  subDrawer.hidden = true;
  activeSubscriberId = null;
}

// Optional delivery coordinates: both or neither, within valid ranges.
// Returns { location } on success or { error }.
function readSubLocation() {
  const latVal = document.getElementById('sub-lat').value.trim();
  const lngVal = document.getElementById('sub-lng').value.trim();
  if (latVal === '' && lngVal === '') return { location: null };
  const lat = Number(latVal);
  const lng = Number(lngVal);
  if (latVal === '' || lngVal === '' || !Number.isFinite(lat) || !Number.isFinite(lng)
    || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return { error: 'Enter both latitude (-90 to 90) and longitude (-180 to 180), or leave both empty.' };
  }
  return { location: { lat, lng } };
}

function syncSubLocationPreview() {
  const link = document.getElementById('sub-location-preview');
  const { location } = readSubLocation();
  link.hidden = !location;
  if (location) link.href = `https://www.google.com/maps/search/?api=1&query=${location.lat},${location.lng}`;
}
['sub-lat', 'sub-lng'].forEach((id) => document.getElementById(id).addEventListener('input', syncSubLocationPreview));

document.getElementById('add-subscriber-btn').addEventListener('click', () => openSubscriberDrawer(null));
document.getElementById('sub-drawer-close').addEventListener('click', closeSubscriberDrawer);
document.getElementById('sub-drawer-backdrop').addEventListener('click', closeSubscriberDrawer);

// ---------- Customer view ----------
// A customer with a login reads only customers/{subscriberId}: a copy of
// the details they may see (plan, dates, branch contact, dietician and
// delivery executive contacts), never admin notes or payments. It is
// rewritten whenever the subscriber, their mentor or executive is saved, a
// customer login is created, or the subscriber is opened by an editor.
// `overrides` supplies a just-saved mentor / executive before the
// listeners catch up. Failures are logged, never shown as a save error.
async function syncCustomerView(sub, overrides = {}) {
  if (!sub?.loginUid) return;
  const mentor = sub.mentorId ? overrides.mentor || allMentors.find((m) => m.id === sub.mentorId) : null;
  const exec = sub.deliveryExecId ? overrides.deliveryExec || allDeliveryExecs.find((d) => d.id === sub.deliveryExecId) : null;
  const branch = allBranches.find((b) => b.id === sub.branchId);
  try {
    await setDoc(doc(db, 'customers', sub.id), {
      subscriberId: sub.id,
      name: sub.name || '',
      phone: sub.phone || '',
      plan: sub.plan || '',
      status: sub.status || 'active',
      startDate: sub.startDate || null,
      endDate: sub.endDate || null,
      durationMonths: sub.durationMonths || null,
      branchId: sub.branchId || null,
      branchName: sub.branchName || '',
      branchContact: branch?.contactNumber || '',
      mentor: mentor ? { name: mentor.name || '', phone: mentor.phone || '', specialization: mentor.specialization || '' } : null,
      deliveryExec: exec ? { name: exec.name || '', phone: exec.phone || '' } : null,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    console.warn('Could not update the customer view for', sub.id, err);
  }
}

// Refreshes the customer views of everyone assigned to a mentor / executive.
async function syncCustomerViewsFor(field, personId, overrides) {
  const subs = allSubscribers.filter((s) => s[field] === personId && s.loginUid);
  await Promise.all(subs.map((s) => syncCustomerView(s, overrides)));
}

subForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const saveStatus = document.getElementById('sub-save-status');
  const saveBtn = document.getElementById('sub-save-btn');

  const name = document.getElementById('sub-name').value.trim();
  const phone = document.getElementById('sub-phone').value.trim();
  const startDateVal = document.getElementById('sub-start-date').value;
  const durationMonths = Number(document.getElementById('sub-duration').value);

  if (!name || !phone || !startDateVal) {
    saveStatus.textContent = 'Name, phone and start date are required.';
    return;
  }
  const { location, error: locationError } = readSubLocation();
  if (locationError) {
    saveStatus.textContent = locationError;
    return;
  }

  const [startY, startM, startD] = startDateVal.split('-').map(Number);
  const startDate = new Date(startY, startM - 1, startD);
  const endDate = computeEndDate(startDateVal, durationMonths);

  const mentor = readAssigneeSelect('sub-mentor');
  const deliveryExec = readAssigneeSelect('sub-delivery-exec');

  const data = {
    name,
    phone,
    ...readBranch('sub-branch'),
    email: document.getElementById('sub-email').value.trim(),
    plan: document.getElementById('sub-plan').value,
    address: document.getElementById('sub-address').value.trim(),
    location,
    startDate,
    durationMonths,
    endDate,
    amount: document.getElementById('sub-amount').value ? Number(document.getElementById('sub-amount').value) : null,
    status: document.getElementById('sub-status').value,
    mentorId: mentor.id,
    mentorName: mentor.name,
    deliveryExecId: deliveryExec.id,
    deliveryExecName: deliveryExec.name,
    notes: document.getElementById('sub-notes').value.trim(),
    updatedAt: serverTimestamp(),
  };

  saveBtn.disabled = true;
  saveStatus.textContent = 'Saving…';
  try {
    if (activeSubscriberId) {
      await updateDoc(doc(db, 'subscribers', activeSubscriberId), data);
      const existing = allSubscribers.find((s) => s.id === activeSubscriberId);
      await syncCustomerView({ ...existing, ...data, id: activeSubscriberId });
    } else {
      await addDoc(collection(db, 'subscribers'), { ...data, createdAt: serverTimestamp() });
    }
    saveStatus.textContent = 'Saved.';
  } catch (err) {
    saveStatus.textContent = 'Could not save: ' + err.message;
  } finally {
    saveBtn.disabled = false;
  }
});

// ============================================
// Delivery Executives
// ============================================
function startListeningDeliveryExecs() {
  const loadingState = document.getElementById('de-loading-state');
  const q = scopedQuery('deliveryExecutives', 'name', 'asc');
  unsubscribeDeSnapshot = onSnapshot(q, (snapshot) => {
    allDeliveryExecs = sortedDocs(snapshot, 'name', 'asc');
    loadingState.hidden = true;
    renderDeStats();
    renderDeTable();
    renderBranchTable();
    refreshAssigneeFilters();
    renderSubscribersTable();
    renderReport();
    if (activeDeId && !deDrawer.hidden) {
      const de = allDeliveryExecs.find((x) => x.id === activeDeId);
      renderLogin('de', de);
      renderIdProof('de', de);
    }
  }, (err) => {
    loadingState.textContent = 'Could not load delivery executives: ' + err.message;
  });
}

function renderDeStats() {
  const execs = allDeliveryExecs.filter(inBranch);
  document.getElementById('de-stat-total').textContent = execs.length;
  document.getElementById('de-stat-active').textContent = execs.filter((d) => d.status !== 'inactive').length;
}

// ---------- Delivery executive filters ----------
const deState = {
  statusFilter: 'all',
  search: '',
  vehicleFilter: 'all',
};

document.querySelectorAll('[data-de-status-filter]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-de-status-filter]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    deState.statusFilter = btn.dataset.deStatusFilter;
    renderDeTable();
  });
});

document.getElementById('de-search-input').addEventListener('input', (e) => {
  deState.search = e.target.value.trim().toLowerCase();
  renderDeTable();
});

document.getElementById('de-vehicle-filter').addEventListener('change', (e) => {
  deState.vehicleFilter = e.target.value;
  renderDeTable();
});

document.getElementById('de-clear-filters-btn').addEventListener('click', () => {
  deState.statusFilter = 'all';
  deState.search = '';
  deState.vehicleFilter = 'all';
  document.querySelectorAll('[data-de-status-filter]').forEach((b) => b.classList.toggle('active', b.dataset.deStatusFilter === 'all'));
  document.getElementById('de-search-input').value = '';
  document.getElementById('de-vehicle-filter').value = 'all';
  deBranchFilter.reset();
  renderDeTable();
});

function getFilteredDeliveryExecs() {
  return allDeliveryExecs.filter((de) => {
    if (!inBranch(de)) return false;
    if (!deBranchFilter.matches(de)) return false;
    const status = de.status || 'active';
    if (deState.statusFilter !== 'all' && status !== deState.statusFilter) return false;
    if (deState.vehicleFilter !== 'all' && de.vehicle !== deState.vehicleFilter) return false;
    if (deState.search) {
      const haystack = `${de.name || ''} ${de.phone || ''} ${de.area || ''}`.toLowerCase();
      if (!haystack.includes(deState.search)) return false;
    }
    return true;
  });
}

const deStatusLabel = { active: 'Active', inactive: 'Inactive' };
const deStatusBadgeClass = { active: 'badge-new', inactive: 'badge-closed' };

function renderDeTable() {
  const tbody = document.getElementById('de-tbody');
  const emptyState = document.getElementById('de-empty-state');
  if (!tbody || !emptyState) return;
  const filtered = getFilteredDeliveryExecs();

  document.getElementById('de-stat-shown').textContent = filtered.length;
  tbody.innerHTML = '';
  emptyState.hidden = filtered.length > 0;

  filtered.forEach((de) => {
    const tr = document.createElement('tr');
    const status = de.status || 'active';
    const subCount = allSubscribers.filter((s) => s.deliveryExecId === de.id).length;
    tr.innerHTML = `
      <td class="cell-name">${escapeHtml(de.name || '—')}</td>
      <td>${escapeHtml(de.phone || '—')}</td>
      <td>${escapeHtml(de.branchName || '—')}</td>
      <td>${escapeHtml(de.area || '—')}</td>
      <td>${escapeHtml(de.vehicle || '—')}</td>
      <td>${subCount}</td>
      <td><span class="badge ${deStatusBadgeClass[status] || 'badge-new'}">${deStatusLabel[status] || status}</span></td>
    `;
    tr.addEventListener('click', () => openDeDrawer(de.id));
    tbody.appendChild(tr);
  });
}

// ---------- Delivery executive drawer (add / edit) ----------
const deDrawer = document.getElementById('de-drawer');
const deForm = document.getElementById('de-form');
let activeDeId = null;

function openDeDrawer(id) {
  activeDeId = id || null;
  const de = id ? allDeliveryExecs.find((d) => d.id === id) : null;

  document.getElementById('de-drawer-title').textContent = de ? 'Edit Delivery Executive' : 'Add Delivery Executive';
  populateBranchSelect('de-branch', de?.branchId);
  document.getElementById('de-name').value = de?.name || '';
  document.getElementById('de-phone').value = de?.phone || '';
  document.getElementById('de-email').value = de?.email || '';
  document.getElementById('de-area').value = de?.area || '';
  document.getElementById('de-vehicle').value = de?.vehicle || 'Bike';
  document.getElementById('de-status').value = de?.status || 'active';
  document.getElementById('de-notes').value = de?.notes || '';
  document.getElementById('de-save-status').textContent = '';

  renderAssignedList('de', 'deliveryExecId', id, closeDeDrawer);
  renderLogin('de', de);
  renderIdProof('de', de);
  lockDrawerForm('de-form', can('team', 'edit'));

  deDrawer.hidden = false;
}

// Lists the subscribers whose `field` (mentorId / deliveryExecId) points at
// ownerId, inside the `${prefix}-assigned-*` section of a drawer. Clicking one
// closes that drawer and opens the subscriber.
function renderAssignedList(prefix, field, ownerId, closeOwnerDrawer) {
  const section = document.getElementById(`${prefix}-assigned-section`);
  const list = document.getElementById(`${prefix}-assigned-list`);
  const countEl = document.getElementById(`${prefix}-assigned-count`);

  if (!ownerId) {
    section.hidden = true;
    return;
  }
  section.hidden = false;

  const assigned = allSubscribers.filter((s) => s[field] === ownerId);
  countEl.textContent = assigned.length;
  list.innerHTML = '';

  if (assigned.length === 0) {
    list.innerHTML = '<p class="assigned-empty">No subscribers assigned yet.</p>';
    return;
  }

  assigned.forEach((sub) => {
    const status = sub.status || 'active';
    const item = document.createElement('div');
    item.className = 'assigned-item';
    item.innerHTML = `
      <div class="assigned-item-top">
        <strong>${escapeHtml(sub.name || 'Unnamed')}</strong>
        <span class="badge ${subStatusBadgeClass[status] || 'badge-new'}">${subStatusLabel[status] || status}</span>
      </div>
      <div class="assigned-item-meta">
        ${escapeHtml(sub.phone || '—')} · ${escapeHtml(sub.plan || '—')}<br>
        ${formatShortDate(sub.startDate)} – ${formatShortDate(sub.endDate)}
        ${sub.address ? '<br>' + escapeHtml(sub.address) : ''}
      </div>
    `;
    item.addEventListener('click', () => {
      closeOwnerDrawer();
      openSubscriberDrawer(sub.id);
    });
    list.appendChild(item);
  });
}

function closeDeDrawer() {
  deDrawer.hidden = true;
  activeDeId = null;
}

document.getElementById('add-de-btn').addEventListener('click', () => openDeDrawer(null));
document.getElementById('de-drawer-close').addEventListener('click', closeDeDrawer);
document.getElementById('de-drawer-backdrop').addEventListener('click', closeDeDrawer);

deForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const saveStatus = document.getElementById('de-save-status');
  const saveBtn = document.getElementById('de-save-btn');

  const name = document.getElementById('de-name').value.trim();
  const phone = document.getElementById('de-phone').value.trim();

  if (!name || !phone) {
    saveStatus.textContent = 'Name and phone are required.';
    return;
  }

  const data = {
    name,
    phone,
    ...readBranch('de-branch'),
    email: document.getElementById('de-email').value.trim(),
    area: document.getElementById('de-area').value.trim(),
    vehicle: document.getElementById('de-vehicle').value,
    status: document.getElementById('de-status').value,
    notes: document.getElementById('de-notes').value.trim(),
    updatedAt: serverTimestamp(),
  };

  saveBtn.disabled = true;
  saveStatus.textContent = 'Saving…';
  try {
    if (activeDeId) {
      await updateDoc(doc(db, 'deliveryExecutives', activeDeId), data);
      await syncCustomerViewsFor('deliveryExecId', activeDeId, { deliveryExec: { id: activeDeId, ...data } });
    } else {
      await addDoc(collection(db, 'deliveryExecutives'), { ...data, createdAt: serverTimestamp() });
    }
    saveStatus.textContent = 'Saved.';
  } catch (err) {
    saveStatus.textContent = 'Could not save: ' + err.message;
  } finally {
    saveBtn.disabled = false;
  }
});

// ============================================
// Mentors
// ============================================
function startListeningMentors() {
  const loadingState = document.getElementById('mentor-loading-state');
  const q = scopedQuery('mentors', 'name', 'asc');
  unsubscribeMentorSnapshot = onSnapshot(q, (snapshot) => {
    allMentors = sortedDocs(snapshot, 'name', 'asc');
    loadingState.hidden = true;
    renderMentorStats();
    renderMentorTable();
    renderBranchTable();
    refreshAssigneeFilters();
    renderSubscribersTable();
    if (activeMentorId && !mentorDrawer.hidden) {
      const m = allMentors.find((x) => x.id === activeMentorId);
      renderMentorLogin(m);
      renderIdProof('mentor', m);
    }
  }, (err) => {
    loadingState.textContent = 'Could not load mentors: ' + err.message;
  });
}

function renderMentorStats() {
  const mentors = allMentors.filter(inBranch);
  document.getElementById('mentor-stat-total').textContent = mentors.length;
  document.getElementById('mentor-stat-active').textContent = mentors.filter((m) => m.status !== 'inactive').length;
}

// ---------- Mentor filters ----------
const mentorState = {
  statusFilter: 'all',
  search: '',
};

document.querySelectorAll('[data-mentor-status-filter]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-mentor-status-filter]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    mentorState.statusFilter = btn.dataset.mentorStatusFilter;
    renderMentorTable();
  });
});

document.getElementById('mentor-search-input').addEventListener('input', (e) => {
  mentorState.search = e.target.value.trim().toLowerCase();
  renderMentorTable();
});

document.getElementById('mentor-clear-filters-btn').addEventListener('click', () => {
  mentorState.statusFilter = 'all';
  mentorState.search = '';
  document.querySelectorAll('[data-mentor-status-filter]').forEach((b) => b.classList.toggle('active', b.dataset.mentorStatusFilter === 'all'));
  document.getElementById('mentor-search-input').value = '';
  mentorBranchFilter.reset();
  renderMentorTable();
});

function getFilteredMentors() {
  return allMentors.filter((m) => {
    if (!inBranch(m)) return false;
    if (!mentorBranchFilter.matches(m)) return false;
    const status = m.status || 'active';
    if (mentorState.statusFilter !== 'all' && status !== mentorState.statusFilter) return false;
    if (mentorState.search) {
      const haystack = `${m.name || ''} ${m.phone || ''} ${m.specialization || ''}`.toLowerCase();
      if (!haystack.includes(mentorState.search)) return false;
    }
    return true;
  });
}

function renderMentorTable() {
  const tbody = document.getElementById('mentor-tbody');
  const emptyState = document.getElementById('mentor-empty-state');
  const filtered = getFilteredMentors();

  document.getElementById('mentor-stat-shown').textContent = filtered.length;
  tbody.innerHTML = '';
  emptyState.hidden = filtered.length > 0;

  filtered.forEach((m) => {
    const tr = document.createElement('tr');
    const status = m.status || 'active';
    const subCount = allSubscribers.filter((s) => s.mentorId === m.id).length;
    const experience = m.experience || m.experience === 0 ? `${m.experience} yrs` : '—';
    tr.innerHTML = `
      <td class="cell-name">${escapeHtml(m.name || '—')}</td>
      <td>${escapeHtml(m.phone || '—')}</td>
      <td>${escapeHtml(m.branchName || '—')}</td>
      <td>${escapeHtml(m.specialization || '—')}</td>
      <td>${experience}</td>
      <td>${subCount}</td>
      <td><span class="badge ${deStatusBadgeClass[status] || 'badge-new'}">${deStatusLabel[status] || status}</span></td>
    `;
    tr.addEventListener('click', () => openMentorDrawer(m.id));
    tbody.appendChild(tr);
  });
}

// ---------- Mentor drawer (add / edit) ----------
const mentorDrawer = document.getElementById('mentor-drawer');
const mentorForm = document.getElementById('mentor-form');
let activeMentorId = null;

function openMentorDrawer(id) {
  activeMentorId = id || null;
  const m = id ? allMentors.find((x) => x.id === id) : null;

  document.getElementById('mentor-drawer-title').textContent = m ? 'Edit Mentor' : 'Add Mentor';
  populateBranchSelect('mentor-branch', m?.branchId);
  document.getElementById('mentor-name').value = m?.name || '';
  document.getElementById('mentor-phone').value = m?.phone || '';
  document.getElementById('mentor-email').value = m?.email || '';
  document.getElementById('mentor-specialization').value = m?.specialization || '';
  document.getElementById('mentor-experience').value = m?.experience ?? '';
  document.getElementById('mentor-status').value = m?.status || 'active';
  document.getElementById('mentor-notes').value = m?.notes || '';
  document.getElementById('mentor-save-status').textContent = '';

  renderAssignedList('mentor', 'mentorId', id, closeMentorDrawer);
  renderMentorLogin(m);
  renderIdProof('mentor', m);
  lockDrawerForm('mentor-form', can('team', 'edit'));

  mentorDrawer.hidden = false;
}

// ---------- Phone + PIN logins ----------
// Mentors sign in on mentor.html, delivery executives on delivery.html,
// customers on customer.html and branch users on this page, all with phone +
// PIN: a Firebase Auth email / password account whose email comes from the
// phone number (js/login-email.js). The admin can set a new PIN for an
// existing login, which creates a fresh account under the next email
// version and retires the old one, since Firebase won't let anyone else
// change an account's password.
function normalizePhone(phone) {
  return String(phone || '').replace(/\D/g, '').slice(-10);
}

// Keys match the login kinds in js/login-email.js.
const loginKinds = {
  mentor: {
    who: 'mentor',
    page: 'mentor.html',
    collection: 'mentors',
    loginsCollection: 'mentorLogins',
    idField: 'mentorId',
    active: () => allMentors.find((x) => x.id === activeMentorId),
  },
  de: {
    who: 'executive',
    page: 'delivery.html',
    collection: 'deliveryExecutives',
    loginsCollection: 'deliveryLogins',
    idField: 'deliveryExecId',
    active: () => allDeliveryExecs.find((x) => x.id === activeDeId),
  },
  // Customers sign in on customer.html and only read customers/{id} (a
  // copy of their details kept by syncCustomerView), their deliveries and
  // consultations.
  cust: {
    who: 'customer',
    page: 'customer.html',
    collection: 'subscribers',
    loginsCollection: 'customerLogins',
    idField: 'subscriberId',
    active: () => allSubscribers.find((x) => x.id === activeSubscriberId),
  },
  // Branch users sign in on this page (Branch staff sign-in).
  bu: {
    who: 'branch user',
    page: 'the admin page (Branch staff sign-in)',
    collection: 'branchUsers',
    loginsCollection: 'branchLogins',
    idField: 'branchUserId',
    active: () => allBranchUsers.find((x) => x.id === activeBuId),
  },
};

// Only the admin manages branch users; customer logins need edit access to
// Subscribers, mentor / executive logins to Mentors & Delivery Executives.
function canManageLogin(prefix) {
  if (prefix === 'bu') return !!role?.admin;
  if (prefix === 'cust') return can('subscribers', 'edit');
  return can('team', 'edit');
}

function renderLogin(prefix, record) {
  const section = document.getElementById(`${prefix}-login-section`);
  const info = document.getElementById(`${prefix}-login-info`);
  const createBox = document.getElementById(`${prefix}-login-create`);
  const { who, page } = loginKinds[prefix];
  document.getElementById(`${prefix}-login-pin`).value = '';
  document.getElementById(`${prefix}-login-status`).textContent = '';

  if (!record) {
    section.hidden = true;
    return;
  }
  section.hidden = false;

  const loginBtn = document.getElementById(`${prefix}-login-btn`);
  const pinLabel = createBox.querySelector(`label[for="${prefix}-login-pin"]`);
  const active = !!record.loginUid;
  if (active && normalizePhone(record.phone) !== record.loginPhone) {
    info.textContent = `The login still uses the old phone ${record.loginPhone}. Set a new PIN to move it to ${normalizePhone(record.phone)} — the old number will stop working.`;
    loginBtn.textContent = 'Move Login';
    pinLabel.textContent = 'New 6-digit PIN';
  } else if (active) {
    info.textContent = `Login active — ${who} signs in at ${page} with phone ${record.loginPhone} and their PIN.`;
    loginBtn.textContent = 'Change PIN';
    pinLabel.textContent = 'New 6-digit PIN';
  } else {
    info.textContent = `No login yet. Set a PIN to let this ${who} sign in with their phone number.`;
    loginBtn.textContent = 'Create Login';
    pinLabel.textContent = 'Set a 6-digit PIN';
  }
  createBox.hidden = !canManageLogin(prefix);
}

function renderMentorLogin(m) {
  renderLogin('mentor', m);
}

// Creating a user with the client SDK signs that user in, so it's done on a
// throwaway secondary app to keep the admin's own session intact.
let secondaryAuth = null;
function getSecondaryAuth() {
  if (!secondaryAuth) {
    secondaryAuth = getAuth(initializeApp(firebaseConfig, 'mentor-login-creator'));
  }
  return secondaryAuth;
}

Object.entries(loginKinds).forEach(([prefix, kind]) => {
  document.getElementById(`${prefix}-login-btn`).addEventListener('click', async () => {
    const status = document.getElementById(`${prefix}-login-status`);
    const btn = document.getElementById(`${prefix}-login-btn`);
    const record = kind.active();
    const pin = document.getElementById(`${prefix}-login-pin`).value.trim();
    const phone = normalizePhone(record?.phone);

    if (!record) return;
    if (phone.length !== 10) {
      status.textContent = `Save a valid 10-digit phone number for this ${kind.who} first.`;
      return;
    }
    if (!/^\d{6}$/.test(pin)) {
      status.textContent = 'PIN must be exactly 6 digits.';
      return;
    }

    const replacing = !!record.loginUid;
    btn.disabled = true;
    status.textContent = replacing ? 'Updating PIN…' : 'Creating login…';
    const tempAuth = getSecondaryAuth();
    try {
      // The next free email version for this phone: one past the stored
      // version when replacing this person's own login, skipping any taken
      // by older, retired accounts.
      const versionRef = doc(db, 'loginVersions', await loginVersionKey(prefix, phone));
      let version = 1;
      try {
        const snap = await getDoc(versionRef);
        if (snap.exists()) version = snap.data().v || 1;
      } catch (err) { /* start from 1 */ }
      if (replacing && record.loginPhone === phone) version += 1;
      let cred = null;
      for (let tries = 0; !cred && tries < 20; tries += 1) {
        try {
          cred = await createUserWithEmailAndPassword(tempAuth, loginEmail(prefix, phone, version), pin);
        } catch (err) {
          if (err.code !== 'auth/email-already-in-use') throw err;
          version += 1;
        }
      }
      if (!cred) throw new Error('too many old logins for this phone number');
      const uid = cred.user.uid;
      await signOut(tempAuth);
      // Record the new login first: if that's refused, the old one still works.
      await setDoc(doc(db, kind.loginsCollection, uid), { [kind.idField]: record.id, phone, createdAt: serverTimestamp() });
      await setDoc(versionRef, { v: version, updatedAt: serverTimestamp() });
      // The old auth account can't be deleted from the browser, but without
      // its login doc it can no longer see anything.
      if (record.loginUid && record.loginUid !== uid) await deleteDoc(doc(db, kind.loginsCollection, record.loginUid));
      await updateDoc(doc(db, kind.collection, record.id), { loginUid: uid, loginPhone: phone, updatedAt: serverTimestamp() });
      if (prefix === 'cust') await syncCustomerView({ ...record, loginUid: uid });
      status.textContent = replacing ? `PIN updated. The old PIN no longer works.` : 'Login created.';
    } catch (err) {
      status.textContent = 'Could not save the PIN: ' + err.message;
    } finally {
      btn.disabled = false;
    }
  });
});

// ---------- Mentor & delivery executive ID proofs ----------
// The file itself lives in idProofs/{collection}_{personId} as a data URL
// (admin-only, and kept out of the people listeners so they stay small);
// the person's record only carries idProof: { fileName, mimeType, uploadedAt }.
// Firestore documents max out at 1 MiB, so photos are shrunk to JPEG and
// PDFs must be under MAX_ID_PROOF_BYTES.
const MAX_ID_PROOF_BYTES = 700 * 1024;
const MAX_ID_PROOF_DATA_URL = 950 * 1024;

function idProofDocId(prefix, record) {
  return `${loginKinds[prefix].collection}_${record.id}`;
}

function renderIdProof(prefix, record) {
  const section = document.getElementById(`${prefix}-idproof-section`);
  document.getElementById(`${prefix}-idproof-status`).textContent = '';
  if (!record) {
    section.hidden = true;
    return;
  }
  section.hidden = false;
  const proof = record.idProof;
  document.getElementById(`${prefix}-idproof-info`).textContent = proof
    ? `${proof.fileName} · uploaded ${formatShortDate(proof.uploadedAt)}`
    : 'No ID proof uploaded yet. Upload a photo or PDF of their Aadhaar, PAN, driving licence or similar.';
  const editable = can('team', 'edit');
  document.getElementById(`${prefix}-idproof-view`).hidden = !proof;
  document.getElementById(`${prefix}-idproof-remove`).hidden = !proof || !editable;
  const uploadLabel = document.getElementById(`${prefix}-idproof-upload-label`);
  uploadLabel.textContent = proof ? 'Replace' : 'Upload';
  uploadLabel.parentElement.hidden = !editable;
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

// Re-encodes a photo as JPEG, shrinking dimensions / quality until it fits.
async function compressImage(file) {
  const img = new Image();
  img.src = await readFileAsDataUrl(file);
  await img.decode();
  let scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.85, 0.7, 0.55]) {
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      if (dataUrl.length <= MAX_ID_PROOF_DATA_URL) return dataUrl;
    }
    scale *= 0.75;
  }
  throw new Error('Image is too large even after compressing.');
}

['mentor', 'de'].forEach((prefix) => {
  const kind = loginKinds[prefix];
  const status = () => document.getElementById(`${prefix}-idproof-status`);

  document.getElementById(`${prefix}-idproof-file`).addEventListener('change', async (e) => {
    const input = e.target;
    const file = input.files[0];
    input.value = '';
    const record = kind.active();
    if (!file || !record) return;

    let dataUrl;
    let mimeType = file.type;
    let fileName = file.name;
    try {
      if (file.type.startsWith('image/')) {
        status().textContent = 'Compressing…';
        dataUrl = await compressImage(file);
        mimeType = 'image/jpeg';
        fileName = file.name.replace(/\.[^.]+$/, '') + '.jpg';
      } else if (file.type === 'application/pdf') {
        if (file.size > MAX_ID_PROOF_BYTES) {
          status().textContent = 'PDF must be under 700 KB. Try a photo of the ID instead.';
          return;
        }
        dataUrl = await readFileAsDataUrl(file);
      } else {
        status().textContent = 'Please choose a photo or a PDF.';
        return;
      }
      status().textContent = 'Uploading…';
      await setDoc(doc(db, 'idProofs', idProofDocId(prefix, record)), {
        personId: record.id,
        collection: kind.collection,
        fileName,
        mimeType,
        dataUrl,
        uploadedAt: serverTimestamp(),
      });
      await updateDoc(doc(db, kind.collection, record.id), {
        idProof: { fileName, mimeType, uploadedAt: serverTimestamp() },
        updatedAt: serverTimestamp(),
      });
      status().textContent = 'Uploaded.';
    } catch (err) {
      status().textContent = 'Could not upload: ' + err.message;
    }
  });

  // The tab is opened before the await so popup blockers allow it.
  document.getElementById(`${prefix}-idproof-view`).addEventListener('click', async () => {
    const record = kind.active();
    if (!record) return;
    const win = window.open('', '_blank');
    try {
      const snap = await getDoc(doc(db, 'idProofs', idProofDocId(prefix, record)));
      if (!snap.exists()) throw new Error('file not found');
      const blob = await (await fetch(snap.data().dataUrl)).blob();
      const url = URL.createObjectURL(blob);
      if (win) win.location = url;
      else window.location.assign(url);
    } catch (err) {
      if (win) win.close();
      status().textContent = 'Could not open: ' + err.message;
    }
  });

  document.getElementById(`${prefix}-idproof-remove`).addEventListener('click', async () => {
    const record = kind.active();
    if (!record || !confirm(`Remove ${record.name || 'this person'}'s ID proof?`)) return;
    try {
      await deleteDoc(doc(db, 'idProofs', idProofDocId(prefix, record)));
      await updateDoc(doc(db, kind.collection, record.id), { idProof: null, updatedAt: serverTimestamp() });
    } catch (err) {
      status().textContent = 'Could not remove: ' + err.message;
    }
  });
});

function closeMentorDrawer() {
  mentorDrawer.hidden = true;
  activeMentorId = null;
}

document.getElementById('add-mentor-btn').addEventListener('click', () => openMentorDrawer(null));
document.getElementById('mentor-drawer-close').addEventListener('click', closeMentorDrawer);
document.getElementById('mentor-drawer-backdrop').addEventListener('click', closeMentorDrawer);

mentorForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const saveStatus = document.getElementById('mentor-save-status');
  const saveBtn = document.getElementById('mentor-save-btn');

  const name = document.getElementById('mentor-name').value.trim();
  const phone = document.getElementById('mentor-phone').value.trim();

  if (!name || !phone) {
    saveStatus.textContent = 'Name and phone are required.';
    return;
  }

  const experienceVal = document.getElementById('mentor-experience').value;
  const data = {
    name,
    phone,
    ...readBranch('mentor-branch'),
    email: document.getElementById('mentor-email').value.trim(),
    specialization: document.getElementById('mentor-specialization').value.trim(),
    experience: experienceVal === '' ? null : Number(experienceVal),
    status: document.getElementById('mentor-status').value,
    notes: document.getElementById('mentor-notes').value.trim(),
    updatedAt: serverTimestamp(),
  };

  saveBtn.disabled = true;
  saveStatus.textContent = 'Saving…';
  try {
    if (activeMentorId) {
      await updateDoc(doc(db, 'mentors', activeMentorId), data);
      await syncCustomerViewsFor('mentorId', activeMentorId, { mentor: { id: activeMentorId, ...data } });
    } else {
      await addDoc(collection(db, 'mentors'), { ...data, createdAt: serverTimestamp() });
    }
    saveStatus.textContent = 'Saved.';
  } catch (err) {
    saveStatus.textContent = 'Could not save: ' + err.message;
  } finally {
    saveBtn.disabled = false;
  }
});

// ============================================
// Branches tab
// ============================================
// Unlike the other tabs, this lists every branch regardless of the sidebar
// branch switcher. Records store a copy of their branch's name (branchName),
// so renaming a branch's city updates those copies too.
function renderBranchTable() {
  const tbody = document.getElementById('branch-tbody');
  document.getElementById('branch-stat-total').textContent = allBranches.length;
  document.getElementById('branch-empty-state').hidden = allBranches.length > 0;
  tbody.innerHTML = '';

  allBranches.forEach((b) => {
    const count = (list) => list.filter((x) => x.branchId === b.id).length;
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="cell-name">${escapeHtml(branchLabel(b))}</td>
      <td>${escapeHtml(b.contactNumber || '—')}</td>
      <td>${escapeHtml(b.email || '—')}</td>
      <td><span class="badge ${b.status === 'Open' ? 'badge-new' : 'badge-paused'}">${escapeHtml(b.status || '—')}</span></td>
      <td>${count(allSubscribers)}</td>
      <td>${count(allMentors)}</td>
      <td>${count(allDeliveryExecs)}</td>
    `;
    tr.addEventListener('click', () => openBranchDrawer(b.id));
    tbody.appendChild(tr);
  });

  if (activeBranchId && !branchDrawer.hidden) renderBranchMembers(activeBranchId);
}

const branchDrawer = document.getElementById('branch-drawer');
const branchForm = document.getElementById('branch-form');
let activeBranchId = null;

function openBranchDrawer(id) {
  activeBranchId = id || null;
  const b = id ? allBranches.find((x) => x.id === id) : null;

  document.getElementById('branch-drawer-title').textContent = b ? `Edit ${branchLabel(b)}` : 'Add Branch';
  document.getElementById('branch-city').value = b?.city || '';
  document.getElementById('branch-contact').value = b?.contactNumber || '';
  document.getElementById('branch-email').value = b?.email || '';
  document.getElementById('branch-status').value = b?.status === 'Open' ? 'Open' : 'Coming Soon';
  document.getElementById('branch-lat').value = b?.location?.lat ?? '';
  document.getElementById('branch-lng').value = b?.location?.lng ?? '';
  document.getElementById('branch-save-status').textContent = '';

  renderBranchMembers(id);
  renderBranchUsers(id);
  branchDrawer.hidden = false;
}

function closeBranchDrawer() {
  branchDrawer.hidden = true;
  activeBranchId = null;
}

document.getElementById('add-branch-btn').addEventListener('click', () => openBranchDrawer(null));
document.getElementById('branch-drawer-close').addEventListener('click', closeBranchDrawer);
document.getElementById('branch-drawer-backdrop').addEventListener('click', closeBranchDrawer);

// Lists a branch's subscribers, mentors and delivery executives; clicking one
// closes this drawer and opens that record's own drawer.
function renderBranchMembers(branchId) {
  const section = document.getElementById('branch-members');
  if (!branchId) {
    section.hidden = true;
    return;
  }
  section.hidden = false;

  const groups = [
    { prefix: 'sub', list: allSubscribers, meta: (s) => [s.phone, s.plan, s.status], open: openSubscriberDrawer },
    { prefix: 'mentor', list: allMentors, meta: (m) => [m.phone, m.specialization, m.status], open: openMentorDrawer },
    { prefix: 'de', list: allDeliveryExecs, meta: (d) => [d.phone, d.area, d.vehicle, d.status], open: openDeDrawer },
  ];
  groups.forEach(({ prefix, list, meta, open }) => {
    const members = list.filter((x) => x.branchId === branchId);
    document.getElementById(`branch-${prefix}-count`).textContent = members.length;
    const box = document.getElementById(`branch-${prefix}-list`);
    box.innerHTML = members.length ? '' : '<p class="assigned-empty">None yet.</p>';
    members.forEach((rec) => {
      const item = document.createElement('div');
      item.className = 'assigned-item';
      item.innerHTML = `
        <div class="assigned-item-top"><strong>${escapeHtml(rec.name || 'Unnamed')}</strong></div>
        <div class="assigned-item-meta">${escapeHtml(meta(rec).filter(Boolean).join(' · ') || '—')}</div>
      `;
      item.addEventListener('click', () => {
        closeBranchDrawer();
        open(rec.id);
      });
      box.appendChild(item);
    });
  });
}

branchForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const saveStatus = document.getElementById('branch-save-status');
  const saveBtn = document.getElementById('branch-save-btn');
  const city = document.getElementById('branch-city').value.trim();
  const contactNumber = document.getElementById('branch-contact').value.trim();
  if (!city || !contactNumber) {
    saveStatus.textContent = 'City and contact number are required.';
    return;
  }
  const duplicate = allBranches.find((b) => b.id !== activeBranchId && branchLabel(b).toLowerCase() === city.toLowerCase());
  if (duplicate) {
    saveStatus.textContent = `A ${city} branch already exists.`;
    return;
  }

  const latVal = document.getElementById('branch-lat').value;
  const lngVal = document.getElementById('branch-lng').value;
  const data = {
    city,
    contactNumber,
    email: document.getElementById('branch-email').value.trim(),
    status: document.getElementById('branch-status').value,
    location: latVal !== '' && lngVal !== '' ? { lat: Number(latVal), lng: Number(lngVal) } : null,
    updatedAt: serverTimestamp(),
  };

  saveBtn.disabled = true;
  saveStatus.textContent = 'Saving…';
  try {
    if (activeBranchId) {
      const previousName = branchLabel(allBranches.find((b) => b.id === activeBranchId) || {});
      await updateDoc(doc(db, 'branches', activeBranchId), data);
      if (previousName !== city) {
        const renamed = [...allSubscribers, ...allMentors, ...allDeliveryExecs, ...allBranchUsers]
          .filter((r) => r.branchId === activeBranchId);
        const collectionOf = (r) => (allSubscribers.includes(r) ? 'subscribers'
          : allMentors.includes(r) ? 'mentors'
            : allDeliveryExecs.includes(r) ? 'deliveryExecutives' : 'branchUsers');
        await Promise.all(renamed.map((r) => updateDoc(doc(db, collectionOf(r), r.id), { branchName: city })));
      }
    } else {
      const ref = await addDoc(collection(db, 'branches'), { ...data, createdAt: serverTimestamp() });
      activeBranchId = ref.id;
      document.getElementById('branch-drawer-title').textContent = `Edit ${city}`;
      renderBranchMembers(ref.id);
      renderBranchUsers(ref.id);
    }
    saveStatus.textContent = 'Saved.';
  } catch (err) {
    saveStatus.textContent = 'Could not save: ' + err.message;
  } finally {
    saveBtn.disabled = false;
  }
});

// ============================================
// Branch users (admin only)
// ============================================
// Staff who manage one branch. branchUsers/{id} holds name, phone, status,
// branchId / branchName and permissions: { subscribers, team, reports,
// revenue } each 'none' | 'view' | 'edit'. Their phone + PIN login works like
// mentors' (loginKinds.bu, branchLogins/{uid}). Firestore rules enforce the
// branch and permissions.
let allBranchUsers = [];
let unsubscribeBranchUserSnapshot = null;
let activeBuId = null;
let buBranchId = null; // branch of the user being added / edited

const PERMISSION_LABELS = { none: 'No access', view: 'View only', edit: 'View & edit' };

function startListeningBranchUsers() {
  unsubscribeBranchUserSnapshot = onSnapshot(collection(db, 'branchUsers'), (snapshot) => {
    allBranchUsers = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    if (activeBranchId && !branchDrawer.hidden) renderBranchUsers(activeBranchId);
    if (activeBuId && !buDrawer.hidden) renderLogin('bu', allBranchUsers.find((u) => u.id === activeBuId));
  });
}

function stopListeningBranchUsers() {
  if (unsubscribeBranchUserSnapshot) unsubscribeBranchUserSnapshot();
  unsubscribeBranchUserSnapshot = null;
  allBranchUsers = [];
}

function permissionSummary(permissions = {}) {
  const names = { subscribers: 'Subscribers', team: 'Team', reports: 'Reports', revenue: 'Revenue' };
  const granted = PERMISSION_SECTIONS
    .filter((s) => (permissions[s] || 'none') !== 'none')
    .map((s) => `${names[s]} (${permissions[s] === 'edit' ? 'edit' : 'view'})`);
  return granted.length ? granted.join(', ') : 'No access yet';
}

function renderBranchUsers(branchId) {
  const section = document.getElementById('branch-users-section');
  section.hidden = !branchId;
  if (!branchId) return;
  const users = allBranchUsers.filter((u) => u.branchId === branchId);
  document.getElementById('branch-users-count').textContent = users.length;
  const list = document.getElementById('branch-users-list');
  list.innerHTML = users.length ? '' : '<p class="assigned-empty">No users yet.</p>';
  users.forEach((u) => {
    const item = document.createElement('div');
    item.className = 'assigned-item';
    item.innerHTML = `
      <div class="assigned-item-top">
        <strong>${escapeHtml(u.name || 'Unnamed')}</strong>
        <span class="badge ${u.status === 'inactive' ? 'badge-closed' : 'badge-new'}">${u.status === 'inactive' ? 'Inactive' : 'Active'}</span>
      </div>
      <div class="assigned-item-meta">${escapeHtml(u.phone || '—')} · ${u.loginUid ? 'Login set' : 'No login yet'}<br>${escapeHtml(permissionSummary(u.permissions))}</div>
    `;
    item.addEventListener('click', () => openBuDrawer(u.id, branchId));
    list.appendChild(item);
  });
}

const buDrawer = document.getElementById('bu-drawer');
const buForm = document.getElementById('bu-form');

document.querySelectorAll('.perm-select').forEach((select) => {
  select.innerHTML = Object.entries(PERMISSION_LABELS).map(([value, label]) => `<option value="${value}">${label}</option>`).join('');
});

function openBuDrawer(id, branchId) {
  activeBuId = id || null;
  const u = id ? allBranchUsers.find((x) => x.id === id) : null;
  buBranchId = u?.branchId || branchId;
  const branch = allBranches.find((b) => b.id === buBranchId);

  document.getElementById('bu-drawer-title').textContent = u ? 'Edit Branch User' : 'Add Branch User';
  document.getElementById('bu-branch-name').textContent = `Branch: ${branch ? branchLabel(branch) : '—'}`;
  document.getElementById('bu-name').value = u?.name || '';
  document.getElementById('bu-phone').value = u?.phone || '';
  document.getElementById('bu-status').value = u?.status || 'active';
  PERMISSION_SECTIONS.forEach((s) => {
    document.getElementById(`bu-perm-${s}`).value = u?.permissions?.[s] || 'none';
  });
  document.getElementById('bu-save-status').textContent = '';
  renderLogin('bu', u);
  buDrawer.hidden = false;
}

function closeBuDrawer() {
  buDrawer.hidden = true;
  activeBuId = null;
}

document.getElementById('add-branch-user-btn').addEventListener('click', () => openBuDrawer(null, activeBranchId));
document.getElementById('bu-drawer-close').addEventListener('click', closeBuDrawer);
document.getElementById('bu-drawer-backdrop').addEventListener('click', closeBuDrawer);

buForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const saveStatus = document.getElementById('bu-save-status');
  const saveBtn = document.getElementById('bu-save-btn');
  const name = document.getElementById('bu-name').value.trim();
  const phone = document.getElementById('bu-phone').value.trim();
  const branch = allBranches.find((b) => b.id === buBranchId);
  if (!name || normalizePhone(phone).length !== 10) {
    saveStatus.textContent = 'Name and a 10-digit phone number are required.';
    return;
  }
  if (!branch) {
    saveStatus.textContent = 'This branch no longer exists.';
    return;
  }
  const duplicate = allBranchUsers.find((u) => u.id !== activeBuId && normalizePhone(u.phone) === normalizePhone(phone));
  if (duplicate) {
    saveStatus.textContent = `${duplicate.name} already uses this phone number.`;
    return;
  }

  const data = {
    name,
    phone,
    status: document.getElementById('bu-status').value,
    branchId: branch.id,
    branchName: branchLabel(branch),
    permissions: Object.fromEntries(PERMISSION_SECTIONS.map((s) => [s, document.getElementById(`bu-perm-${s}`).value])),
    updatedAt: serverTimestamp(),
  };

  saveBtn.disabled = true;
  saveStatus.textContent = 'Saving…';
  try {
    if (activeBuId) {
      await updateDoc(doc(db, 'branchUsers', activeBuId), data);
    } else {
      const ref = await addDoc(collection(db, 'branchUsers'), { ...data, createdAt: serverTimestamp() });
      activeBuId = ref.id;
      document.getElementById('bu-drawer-title').textContent = 'Edit Branch User';
      renderLogin('bu', { id: ref.id, ...data });
    }
    saveStatus.textContent = 'Saved.';
  } catch (err) {
    saveStatus.textContent = 'Could not save: ' + err.message;
  } finally {
    saveBtn.disabled = false;
  }
});

// ============================================
// Delivery reports
// ============================================
// Delivery executives tick meals in delivery.html, stored as
// deliveries/{subscriberId}_{YYYY-MM-DD} with breakfast / lunch / dinner
// fields set to { by, byName, at } (or null). A meal is "due" on every
// Monday–Saturday inside the subscription window, up to today.
const MEALS = [['breakfast', 'Breakfast'], ['lunch', 'Lunch'], ['dinner', 'Dinner']];

function parseDateInput(value) {
  const [y, m, d] = value.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function addDays(value, n) {
  const d = parseDateInput(value);
  d.setDate(d.getDate() + n);
  return toDateInputValue(d);
}

function isSundayValue(value) {
  return parseDateInput(value).getDay() === 0;
}

// Every 'YYYY-MM-DD' from `from` to `to`, inclusive.
function datesBetween(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

function formatMealTime(ts) {
  const d = toDate(ts);
  return d ? d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '';
}

// ---------- Period picker ----------
// Shared by the Delivery Reports and Revenue tabs: all time / specific day /
// month / year (like the other tabs' date filters) or a custom from–to
// range, built from the `${prefix}-period-type`, `-day`, `-month`, `-year`,
// `-range-inputs`, `-from` and `-to` elements. range() resolves the choice
// to ['YYYY-MM-DD', 'YYYY-MM-DD'] (or ['', ''] while incomplete).
const PERIOD_EPOCH = '2020-01-01';
const PERIOD_END = '2100-12-31';

function createPeriodPicker(prefix, onChange) {
  const el = (suffix) => document.getElementById(`${prefix}-${suffix}`);
  const type = el('period-type');
  const day = el('day');
  const month = el('month');
  const year = el('year');
  const rangeInputs = el('range-inputs');
  const from = el('from');
  const to = el('to');

  function range() {
    switch (type.value) {
      case 'all':
        return [PERIOD_EPOCH, PERIOD_END];
      case 'day':
        return [day.value, day.value];
      case 'month': {
        if (!month.value) return ['', ''];
        const [y, m] = month.value.split('-').map(Number);
        return [toDateInputValue(new Date(y, m - 1, 1)), toDateInputValue(new Date(y, m, 0))];
      }
      case 'year': {
        const y = Number(year.value);
        return y >= 2000 && y <= 2100 ? [`${y}-01-01`, `${y}-12-31`] : ['', ''];
      }
      default:
        return [from.value, to.value];
    }
  }

  function label() {
    const [start, end] = range();
    if (type.value === 'all') return 'All time';
    if (type.value === 'month' && start) return parseDateInput(start).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
    if (type.value === 'year' && start) return start.slice(0, 4);
    if (start && start === end) return formatShortDate(parseDateInput(start));
    return start && end ? `${formatShortDate(parseDateInput(start))} – ${formatShortDate(parseDateInput(end))}` : '—';
  }

  // Shows the input for the chosen type, defaulting it to the current
  // day / month / year.
  function syncInputs() {
    day.hidden = type.value !== 'day';
    month.hidden = type.value !== 'month';
    year.hidden = type.value !== 'year';
    rangeInputs.hidden = type.value !== 'range';
    const { y, m, d } = todayParts();
    if (type.value === 'day' && !day.value) day.value = `${y}-${m}-${d}`;
    if (type.value === 'month' && !month.value) month.value = `${y}-${m}`;
    if (type.value === 'year' && !year.value) year.value = `${y}`;
    if (type.value === 'range') {
      if (!from.value) from.value = `${y}-${m}-01`;
      if (!to.value) to.value = `${y}-${m}-${d}`;
    }
  }

  type.addEventListener('change', () => {
    syncInputs();
    onChange();
  });
  [day, month, year, from, to].forEach((input) => input.addEventListener('input', onChange));
  syncInputs();

  return { range, label, type: () => type.value };
}

const reportState = { from: '', to: '', search: '', subscriberId: null, execFilter: 'all' };
let reportDeliveries = []; // delivery docs in [from, to]
let reportSkips = []; // mealSkips docs in [from, to]: meals customers cancelled
let unsubscribeReportSnapshot = null;
let unsubscribeReportSkips = null;
let reportListenedRange = '';
let reportTabOpened = false; // deliveries are only loaded once the tab is used

// "All time" spans every delivery that could have been recorded; due meals
// are still only counted up to today.
const reportPeriod = createPeriodPicker('report', () => {
  [reportState.from, reportState.to] = reportPeriod.range();
  if (reportTabOpened) ensureReportListener();
  renderReport();
});

function reportPeriodLabel() {
  return reportPeriod.label();
}
// Typing narrows the report to matching names / phones and lists them;
// picking one shows just that subscriber.
createTypeahead({
  input: document.getElementById('report-search'),
  list: document.getElementById('report-search-suggestions'),
  suggest: (q) => suggestSubscribers(q),
  emptyText: 'No matching subscriber',
  onType: (q) => {
    reportState.search = q;
    reportState.subscriberId = null;
    renderReport();
  },
  onPick: (item) => {
    reportState.search = '';
    reportState.subscriberId = item.id;
    renderReport();
  },
});
document.getElementById('report-exec-filter').addEventListener('change', (e) => {
  reportState.execFilter = e.target.value;
  renderReport();
});

[reportState.from, reportState.to] = reportPeriod.range();

// Listens to the deliveries of the selected range; started the first time
// the Reports tab is opened, and re-pointed when the range changes.
function ensureReportListener() {
  reportTabOpened = true;
  startUpcomingSkipsListener();
  const { from, to } = reportState;
  const key = `${from}|${to}`;
  if (unsubscribeReportSnapshot && reportListenedRange === key) return;
  stopReportListener();
  if (!from || !to || from > to) {
    renderReport();
    return;
  }
  reportListenedRange = key;
  const loading = document.getElementById('report-loading-state');
  loading.hidden = false;
  loading.textContent = 'Loading deliveries…';
  unsubscribeReportSnapshot = onSnapshot(
    // A branch user may only query their branch; filtering its dates here
    // avoids needing a composite (branchId + date) index.
    role.admin
      ? query(collection(db, 'deliveries'), where('date', '>=', from), where('date', '<=', to))
      : query(collection(db, 'deliveries'), where('branchId', '==', role.branchId)),
    (snap) => {
      reportDeliveries = snap.docs.map((d) => d.data()).filter((d) => d.date >= from && d.date <= to);
      loading.hidden = true;
      renderReport();
    },
    (err) => { loading.textContent = 'Could not load deliveries: ' + err.message; },
  );
  // Meals customers cancelled (customer portal), queried the same way.
  unsubscribeReportSkips = onSnapshot(
    role.admin
      ? query(collection(db, 'mealSkips'), where('date', '>=', from), where('date', '<=', to))
      : query(collection(db, 'mealSkips'), where('branchId', '==', role.branchId)),
    (snap) => {
      reportSkips = snap.docs.map((d) => d.data()).filter((d) => d.date >= from && d.date <= to);
      renderReport();
    },
    (err) => console.warn('Could not load cancelled meals', err),
  );
}

function stopReportListener() {
  if (unsubscribeReportSnapshot) unsubscribeReportSnapshot();
  if (unsubscribeReportSkips) unsubscribeReportSkips();
  unsubscribeReportSnapshot = null;
  unsubscribeReportSkips = null;
  reportListenedRange = '';
  reportDeliveries = [];
  reportSkips = [];
}

// ---------- Meal cancellations (today and tomorrow) ----------
// Live list of meals customers cancelled for today and tomorrow, with how
// many of each meal are left to prepare. Independent of the report period;
// started with the Reports tab and stopped on logout.
let upcomingSkips = []; // mealSkips docs dated today or later
let unsubscribeUpcomingSkips = null;

function startUpcomingSkipsListener() {
  if (unsubscribeUpcomingSkips) return;
  const today = toDateInputValue(new Date());
  unsubscribeUpcomingSkips = onSnapshot(
    // Branch users may only query their branch; dates are filtered here.
    role.admin
      ? query(collection(db, 'mealSkips'), where('date', '>=', today))
      : query(collection(db, 'mealSkips'), where('branchId', '==', role.branchId)),
    (snap) => {
      const from = toDateInputValue(new Date());
      upcomingSkips = snap.docs.map((d) => d.data()).filter((d) => d.date >= from);
      renderCancellations();
    },
    (err) => {
      document.getElementById('cancel-day-today').textContent = 'Could not load cancellations: ' + err.message;
    },
  );
}

function stopUpcomingSkipsListener() {
  if (unsubscribeUpcomingSkips) unsubscribeUpcomingSkips();
  unsubscribeUpcomingSkips = null;
  upcomingSkips = [];
}

// Subscribers due meals on a date: active, inside their subscription, not
// a Sunday, in the sidebar's branch.
function subscribersDueOn(date) {
  if (isSundayValue(date)) return [];
  return allSubscribers.filter((s) => {
    const start = toDate(s.startDate);
    if (!start || !inBranch(s) || (s.status || 'active') !== 'active') return false;
    const end = toDate(s.endDate) || start;
    return toDateInputValue(start) <= date && date <= toDateInputValue(end);
  });
}

function renderCancellationDay(boxId, label, date) {
  const box = document.getElementById(boxId);
  const heading = `<h3>${label} <span>${parseDateInput(date).toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short' })}</span></h3>`;
  if (isSundayValue(date)) {
    box.innerHTML = `${heading}<p class="cancel-empty">Sunday — no deliveries.</p>`;
    return;
  }
  const due = subscribersDueOn(date);
  const dueIds = new Set(due.map((s) => s.id));
  const skips = upcomingSkips.filter((k) => k.date === date && dueIds.has(k.subscriberId) && MEALS.some(([meal]) => k[meal]));
  const counts = MEALS.map(([meal, mealLabel]) => {
    const cancelled = skips.filter((k) => k[meal]).length;
    const plural = { Breakfast: 'Breakfasts', Lunch: 'Lunches', Dinner: 'Dinners' }[mealLabel];
    return `<div><strong>${due.length - cancelled}</strong><span>${plural} to make</span>${cancelled ? `<small>${cancelled} cancelled</small>` : ''}</div>`;
  }).join('');
  const rows = skips
    .map((k) => ({ k, sub: due.find((s) => s.id === k.subscriberId) }))
    .sort((a, b) => (a.sub.name || '').localeCompare(b.sub.name || ''))
    .map(({ k, sub }) => {
      const meals = MEALS.filter(([meal]) => k[meal]).map(([, mealLabel]) => mealLabel);
      const when = toDate(k.updatedAt);
      return `
        <li>
          <button type="button" class="cancel-sub" data-sub="${escapeHtml(sub.id)}">${escapeHtml(sub.name || 'Unnamed')}</button>
          <span class="cancel-meals">${meals.length === MEALS.length ? 'All meals' : meals.join(', ')}</span>
          <span class="cancel-meta">${escapeHtml(selectedBranch === 'all' ? sub.branchName || '' : '')}${when ? ` · ${when.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}</span>
        </li>`;
    }).join('');
  box.innerHTML = `${heading}
    <div class="cancel-counts">${counts}</div>
    ${rows ? `<ul class="cancel-list">${rows}</ul>` : `<p class="cancel-empty">No cancellations${due.length ? '' : ' — no meals due'}.</p>`}`;
  box.querySelectorAll('.cancel-sub').forEach((btn) => btn.addEventListener('click', () => openSubscriberDrawer(btn.dataset.sub)));
}

function renderCancellations() {
  if (!unsubscribeUpcomingSkips) return;
  const today = toDateInputValue(new Date());
  renderCancellationDay('cancel-day-today', 'Today', today);
  renderCancellationDay('cancel-day-tomorrow', 'Tomorrow', addDays(today, 1));
}

function populateReportExecFilter() {
  const select = document.getElementById('report-exec-filter');
  const execs = allDeliveryExecs.filter(inBranch);
  select.innerHTML = '';
  [['all', 'All Executives'], ['unassigned', 'Unassigned'], ...execs.map((d) => [d.id, d.name])].forEach(([value, label]) => {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = label;
    select.appendChild(opt);
  });
  if (!['all', 'unassigned'].includes(reportState.execFilter) && !execs.some((d) => d.id === reportState.execFilter)) reportState.execFilter = 'all';
  select.value = reportState.execFilter;
}

// Map of subscriberId -> Map of date -> delivery doc. A day's meals the
// customer cancelled are attached as rec.skipped ({ breakfast: true, … }).
function deliveriesBySubscriber() {
  const bySub = new Map();
  const dayOf = (subscriberId, date) => {
    if (!bySub.has(subscriberId)) bySub.set(subscriberId, new Map());
    const days = bySub.get(subscriberId);
    if (!days.has(date)) days.set(date, { date });
    return days.get(date);
  };
  reportDeliveries.forEach((rec) => Object.assign(dayOf(rec.subscriberId, rec.date), rec));
  reportSkips.forEach((skip) => { dayOf(skip.subscriberId, skip.date).skipped = skip; });
  return bySub;
}

// A meal the customer cancelled and that wasn't delivered anyway.
function isSkipped(rec, meal) {
  return !rec?.[meal] && !!rec?.skipped?.[meal];
}

// The due dates of a subscriber inside [from, to]: Monday–Saturday within
// the subscription window, never after today.
function dueDates(sub, from, to) {
  const start = toDate(sub.startDate);
  if (!start) return [];
  const end = toDate(sub.endDate) || start;
  const today = toDateInputValue(new Date());
  const first = [from, toDateInputValue(start)].sort()[1];
  const last = [to, toDateInputValue(end), today].sort()[0];
  return first > last ? [] : datesBetween(first, last).filter((d) => !isSundayValue(d));
}

function buildReportRow(sub, days) {
  const { from, to } = reportState;
  const counts = { breakfast: 0, lunch: 0, dinner: 0 };
  let lastDelivery = '';
  days.forEach((rec, date) => {
    MEALS.forEach(([meal]) => {
      if (!rec[meal]) return;
      counts[meal] += 1;
      if (date > lastDelivery) lastDelivery = date;
    });
  });
  // Meals the customer cancelled are neither expected nor missed; today's
  // unticked meals are still pending rather than missed. `skipped` counts
  // cancellations on any day in the period (tomorrow's included), while
  // expected / missed only cover days up to today.
  const today = toDateInputValue(new Date());
  const due = dueDates(sub, from, to);
  const countMeals = (d, test) => MEALS.filter(([meal]) => test(days.get(d), meal)).length;
  const unticked = (d) => countMeals(d, (rec, meal) => !rec?.[meal] && !isSkipped(rec, meal));
  const skippedDue = due.reduce((n, d) => n + countMeals(d, isSkipped), 0);
  const skipped = Array.from(days.keys())
    .filter((d) => d >= from && d <= to)
    .reduce((n, d) => n + countMeals(d, isSkipped), 0);
  const missed = due.filter((d) => d < today).reduce((n, d) => n + unticked(d), 0);
  const pending = due.includes(today) ? unticked(today) : 0;
  const delivered = counts.breakfast + counts.lunch + counts.dinner;
  return {
    sub, counts, delivered, daysDue: due.length, expected: due.length * MEALS.length - skippedDue, skipped, missed, pending, lastDelivery,
  };
}

function getReportRows() {
  const { from, to, search, execFilter, subscriberId } = reportState;
  if (!from || !to || from > to) return [];
  const bySub = deliveriesBySubscriber();
  return allSubscribers
    .filter(inBranch)
    .filter((s) => matchesAssignee(execFilter, s.deliveryExecId))
    .filter((s) => (subscriberId ? s.id === subscriberId : !search || matchesNameOrPhone(s, search)))
    .map((s) => buildReportRow(s, bySub.get(s.id) || new Map()))
    .filter((r) => r.daysDue > 0 || r.delivered > 0)
    .sort((a, b) => (a.sub.name || '').localeCompare(b.sub.name || ''));
}

// Share of due meals delivered, leaving out today's still-pending ones.
function deliveryRate({ expected, missed, pending }) {
  const settled = expected - pending;
  return settled ? Math.round(((settled - missed) / settled) * 100) + '%' : '—';
}

function renderReport() {
  populateReportExecFilter();
  renderCancellations();
  const rows = getReportRows();
  const total = (key) => rows.reduce((n, r) => n + r[key], 0);
  const totals = { expected: total('expected'), missed: total('missed'), pending: total('pending') };
  document.getElementById('report-stat-subs').textContent = rows.length;
  document.getElementById('report-stat-delivered').textContent = total('delivered');
  document.getElementById('report-stat-expected').textContent = totals.expected;
  document.getElementById('report-stat-missed').textContent = totals.missed;
  document.getElementById('report-stat-rate').textContent = deliveryRate(totals);

  const tbody = document.getElementById('report-tbody');
  tbody.innerHTML = '';
  const loading = document.getElementById('report-loading-state');
  document.getElementById('report-empty-state').hidden = rows.length > 0 || !loading.hidden;
  rows.forEach((r) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="cell-name">${escapeHtml(r.sub.name || '—')}</td>
      <td>${escapeHtml(r.sub.branchName || '—')}</td>
      <td>${escapeHtml(r.sub.plan || '—')}</td>
      <td>${escapeHtml(r.sub.deliveryExecName || '—')}</td>
      <td>${r.daysDue}</td>
      <td>${r.counts.breakfast}</td>
      <td>${r.counts.lunch}</td>
      <td>${r.counts.dinner}</td>
      <td>${r.skipped}</td>
      <td><strong>${r.delivered}</strong> / ${r.expected}</td>
      <td class="${r.missed ? 'report-missed' : ''}">${r.missed}</td>
      <td>${r.lastDelivery ? formatShortDate(parseDateInput(r.lastDelivery)) : '—'}</td>
    `;
    tr.addEventListener('click', () => openReportDrawer(r.sub.id));
    tbody.appendChild(tr);
  });

  if (activeReportSubId && !reportDrawer.hidden) renderReportDrawer();
}

// ---------- Excel export ----------
// Reports download as formatted .xlsx workbooks (title, details block,
// styled header, column widths, frozen header, filters, totals). ExcelJS is
// only loaded the first time someone downloads.
const EXCELJS_URL = 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js';
let excelJsPromise = null;

function loadExcelJs() {
  excelJsPromise ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = EXCELJS_URL;
    script.onload = () => resolve(window.ExcelJS);
    script.onerror = () => {
      excelJsPromise = null;
      reject(new Error('Could not load the Excel library. Check your internet connection.'));
    };
    document.head.appendChild(script);
  });
  return excelJsPromise;
}

const XL_COLORS = { green: 'FF2F5233', light: 'FFE9F0E0', cream: 'FFF7F2E7', border: 'FFDCD2B8', red: 'FFB4432F', muted: 'FF5C5C4E', white: 'FFFFFFFF' };

// Excel stores dates without a time zone, so build them at UTC midnight.
function excelDate(value) {
  if (!value) return null;
  const [y, m, d] = value.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

// Delivery rate as a fraction for Excel's % format (null when nothing due).
function deliveryRateValue({ expected, missed, pending }) {
  const settled = expected - pending;
  return settled ? (settled - missed) / settled : null;
}

// One worksheet: a title, "label | value" details, then a table with a
// styled header, alternating row shading and an optional totals row.
// columns: [{ header, width, align?, numFmt? }]; styleRow(row, values) can
// add per-row touches.
function addReportSheet(workbook, name, { title, info, columns, rows, totals, styleRow }) {
  const ws = workbook.addWorksheet(name);
  const lastCol = columns.length;
  columns.forEach((c, i) => { ws.getColumn(i + 1).width = c.width; });

  ws.mergeCells(1, 1, 1, lastCol);
  const titleCell = ws.getCell(1, 1);
  titleCell.value = title;
  titleCell.font = { bold: true, size: 16, color: { argb: XL_COLORS.green } };
  ws.getRow(1).height = 28;

  info.forEach(([label, value], i) => {
    const rowNum = i + 2;
    const labelCell = ws.getCell(rowNum, 1);
    labelCell.value = label;
    labelCell.font = { bold: true, color: { argb: XL_COLORS.muted } };
    ws.mergeCells(rowNum, 2, rowNum, Math.min(lastCol, 4));
    const valueCell = ws.getCell(rowNum, 2);
    valueCell.value = value;
    valueCell.alignment = { horizontal: 'left' };
  });

  const headerRowNum = info.length + 3;
  const headerRow = ws.getRow(headerRowNum);
  headerRow.height = 32;
  columns.forEach((c, i) => {
    const cell = headerRow.getCell(i + 1);
    cell.value = c.header;
    cell.font = { bold: true, color: { argb: XL_COLORS.white } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XL_COLORS.green } };
    cell.alignment = { vertical: 'middle', horizontal: c.align || 'left', wrapText: true };
  });

  const rowBorder = { bottom: { style: 'thin', color: { argb: XL_COLORS.border } } };
  rows.forEach((values, idx) => {
    const row = ws.getRow(headerRowNum + 1 + idx);
    columns.forEach((c, i) => {
      const cell = row.getCell(i + 1);
      cell.value = values[i] ?? null;
      if (c.numFmt) cell.numFmt = c.numFmt;
      cell.alignment = { vertical: 'middle', horizontal: c.align || 'left' };
      cell.border = rowBorder;
      if (idx % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XL_COLORS.cream } };
    });
    styleRow?.(row, values);
  });

  if (totals) {
    const row = ws.getRow(headerRowNum + rows.length + 1);
    columns.forEach((c, i) => {
      const cell = row.getCell(i + 1);
      cell.value = totals[i] ?? null;
      if (c.numFmt) cell.numFmt = c.numFmt;
      cell.font = { bold: true };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XL_COLORS.light } };
      cell.border = { top: { style: 'medium', color: { argb: XL_COLORS.green } } };
      cell.alignment = { horizontal: c.align || 'left' };
    });
  }

  ws.views = [{ state: 'frozen', ySplit: headerRowNum }];
  if (rows.length) ws.autoFilter = { from: { row: headerRowNum, column: 1 }, to: { row: headerRowNum + rows.length, column: lastCol } };
  return ws;
}

async function downloadWorkbook(workbook, filename) {
  const buffer = await workbook.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function reportFileName(...parts) {
  return parts.join(' ').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '.xlsx';
}

function generatedAt() {
  return new Date().toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

// Shows "Preparing…" on the button while the workbook is built.
async function withBusyButton(btn, fn) {
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Preparing…';
  try {
    await fn();
  } catch (err) {
    alert('Could not download: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

// One entry per meal (or one per Sunday) for a subscriber's report days.
function dailyLogEntries(sub, days) {
  const today = toDateInputValue(new Date());
  const entries = [];
  reportDays(sub, days).forEach((date) => {
    const rec = days.get(date) || {};
    const day = parseDateInput(date).toLocaleDateString('en-IN', { weekday: 'long' });
    if (isSundayValue(date) && !MEALS.some(([meal]) => rec[meal])) {
      entries.push({ date, day, meal: 'All meals', status: 'Sunday — no delivery', by: '', time: '' });
      return;
    }
    MEALS.forEach(([meal, label]) => {
      const done = rec[meal];
      entries.push({
        date,
        day,
        meal: label,
        status: done ? 'Delivered' : isSkipped(rec, meal) ? 'Cancelled by customer'
          : date > today ? 'Upcoming' : date === today ? 'Pending' : 'Missed',
        by: done?.byName || '',
        time: done ? formatMealTime(done.at) : '',
      });
    });
  });
  return entries;
}

// Colours the status cell of a daily log row.
function styleStatusCell(cell) {
  const colors = { Delivered: XL_COLORS.green, Missed: XL_COLORS.red };
  cell.font = { bold: cell.value === 'Delivered' || cell.value === 'Missed', color: { argb: colors[cell.value] || XL_COLORS.muted } };
}

const SUMMARY_COLUMNS = [
  { header: 'Subscriber', width: 22 },
  { header: 'Phone', width: 14 },
  { header: 'Branch', width: 14 },
  { header: 'Plan', width: 18 },
  { header: 'Status', width: 11 },
  { header: 'Delivery executive', width: 20 },
  { header: 'Days due', width: 10, align: 'center' },
  { header: 'Breakfasts', width: 11, align: 'center' },
  { header: 'Lunches', width: 10, align: 'center' },
  { header: 'Dinners', width: 10, align: 'center' },
  { header: 'Delivered', width: 11, align: 'center' },
  { header: 'Cancelled by customer', width: 12, align: 'center' },
  { header: 'Expected', width: 11, align: 'center' },
  { header: 'Missed', width: 10, align: 'center' },
  { header: 'Pending today', width: 11, align: 'center' },
  { header: 'Delivery rate', width: 11, align: 'center', numFmt: '0%' },
  { header: 'Last delivery', width: 15, align: 'center', numFmt: 'dd mmm yyyy' },
];
const MISSED_COL = 14;

const LOG_COLUMNS = [
  { header: 'Date', width: 14, numFmt: 'dd mmm yyyy' },
  { header: 'Day', width: 12 },
  { header: 'Subscriber', width: 22 },
  { header: 'Branch', width: 14 },
  { header: 'Meal', width: 12 },
  { header: 'Status', width: 20 },
  { header: 'Delivered by', width: 20 },
  { header: 'Time', width: 11 },
];

document.getElementById('report-csv-btn').addEventListener('click', (e) => withBusyButton(e.currentTarget, async () => {
  const ExcelJS = await loadExcelJs();
  const rows = getReportRows().sort((a, b) =>
    (a.sub.branchName || '').localeCompare(b.sub.branchName || '') || (a.sub.name || '').localeCompare(b.sub.name || ''));
  const sum = (key) => rows.reduce((n, r) => n + r[key], 0);
  const sumMeal = (meal) => rows.reduce((n, r) => n + r.counts[meal], 0);
  const totals = { expected: sum('expected'), missed: sum('missed'), pending: sum('pending') };
  const branch = selectedBranch === 'all' ? 'All branches' : branchLabel(allBranches.find((b) => b.id === selectedBranch) || {});
  const execName = document.getElementById('report-exec-filter').selectedOptions[0]?.textContent || 'All Executives';
  const info = [
    ['Period', reportPeriodLabel()],
    ['Branch', branch],
    ['Delivery executive', execName],
    ['Generated', generatedAt()],
  ];

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Poshaná';
  addReportSheet(workbook, 'Summary', {
    title: 'Poshaná — Delivery Report',
    info: [...info, ['Subscribers', rows.length]],
    columns: SUMMARY_COLUMNS,
    rows: rows.map((r) => [
      r.sub.name, r.sub.phone, r.sub.branchName, r.sub.plan, subStatusLabel[r.sub.status] || r.sub.status,
      r.sub.deliveryExecName || 'Unassigned', r.daysDue,
      r.counts.breakfast, r.counts.lunch, r.counts.dinner, r.delivered, r.skipped,
      r.expected, r.missed, r.pending, deliveryRateValue(r), excelDate(r.lastDelivery),
    ]),
    totals: ['TOTAL', '', '', '', '', '', sum('daysDue'),
      sumMeal('breakfast'), sumMeal('lunch'), sumMeal('dinner'), sum('delivered'), sum('skipped'),
      totals.expected, totals.missed, totals.pending, deliveryRateValue(totals), null],
    styleRow: (row, values) => {
      if (values[MISSED_COL - 1] > 0) row.getCell(MISSED_COL).font = { bold: true, color: { argb: XL_COLORS.red } };
    },
  });

  // Every meal of every subscriber in the report, in date order.
  const bySub = deliveriesBySubscriber();
  const log = rows.flatMap((r) => dailyLogEntries(r.sub, bySub.get(r.sub.id) || new Map())
    .map((entry) => ({ ...entry, name: r.sub.name || 'Unnamed', branch: r.sub.branchName || '' })));
  const mealOrder = { Breakfast: 0, Lunch: 1, Dinner: 2, 'All meals': 3 };
  log.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name) || mealOrder[a.meal] - mealOrder[b.meal]);
  addReportSheet(workbook, 'Daily log', {
    title: 'Poshaná — Daily Delivery Log',
    info,
    columns: LOG_COLUMNS,
    rows: log.map((e) => [excelDate(e.date), e.day, e.name, e.branch, e.meal, e.status, e.by, e.time]),
    styleRow: (row) => styleStatusCell(row.getCell(6)),
  });

  await downloadWorkbook(workbook, reportFileName('poshana delivery report', reportPeriodLabel()));
}));

// ---------- Report drawer (one subscriber, day by day) ----------
const reportDrawer = document.getElementById('report-drawer');
let activeReportSubId = null;

function openReportDrawer(id) {
  activeReportSubId = id;
  renderReportDrawer();
  reportDrawer.hidden = false;
}

function closeReportDrawer() {
  reportDrawer.hidden = true;
  activeReportSubId = null;
}

document.getElementById('report-drawer-close').addEventListener('click', closeReportDrawer);
document.getElementById('report-drawer-backdrop').addEventListener('click', closeReportDrawer);
document.getElementById('report-drawer-open-sub').addEventListener('click', () => {
  const id = activeReportSubId;
  closeReportDrawer();
  openSubscriberDrawer(id);
});

// Days shown for one subscriber: the subscription days inside the range
// (Sundays included, marked as off) plus any day with a delivery recorded.
function reportDays(sub, days) {
  const { from, to } = reportState;
  const start = toDate(sub.startDate);
  const end = toDate(sub.endDate) || start;
  const set = new Set(days.keys());
  if (start) {
    const first = [from, toDateInputValue(start)].sort()[1];
    const last = [to, toDateInputValue(end)].sort()[0];
    if (first <= last) datesBetween(first, last).forEach((d) => set.add(d));
  }
  return Array.from(set).sort();
}

function renderReportDrawer() {
  const sub = allSubscribers.find((s) => s.id === activeReportSubId);
  if (!sub) {
    closeReportDrawer();
    return;
  }
  const days = deliveriesBySubscriber().get(sub.id) || new Map();
  const row = buildReportRow(sub, days);
  const today = toDateInputValue(new Date());

  document.getElementById('report-drawer-title').textContent = sub.name || 'Unnamed';
  document.getElementById('report-drawer-period').textContent =
    `${reportPeriodLabel()} · ${sub.plan || '—'} · ${sub.deliveryExecName || 'No executive'}`;
  document.getElementById('report-drawer-summary').innerHTML = [
    ['Delivered', `${row.delivered} / ${row.expected}`],
    ['Missed', row.missed],
    ['Rate', deliveryRate(row)],
    ['Breakfast', row.counts.breakfast],
    ['Lunch', row.counts.lunch],
    ['Dinner', row.counts.dinner],
    ['Cancelled', row.skipped],
  ].map(([label, value]) => `<div><strong>${value}</strong><span>${label}</span></div>`).join('');

  const tbody = document.getElementById('report-days-tbody');
  const dates = reportDays(sub, days);
  tbody.innerHTML = dates.length ? '' : '<tr><td colspan="4" class="assigned-empty">No subscription days in this period.</td></tr>';
  dates.forEach((date) => {
    const rec = days.get(date) || {};
    const label = parseDateInput(date).toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short' });
    const tr = document.createElement('tr');
    if (isSundayValue(date) && !MEALS.some(([meal]) => rec[meal])) {
      tr.innerHTML = `<td>${label}</td><td colspan="3" class="report-off">Sunday — no delivery</td>`;
    } else {
      tr.innerHTML = `<td>${label}</td>` + MEALS.map(([meal]) => {
        const done = rec[meal];
        if (done) return `<td class="report-done">✓ ${escapeHtml(formatMealTime(done.at))}<br><small>${escapeHtml(done.byName || '')}</small></td>`;
        if (isSkipped(rec, meal)) return '<td class="report-off">Cancelled by customer</td>';
        if (date > today) return '<td class="report-off">—</td>';
        return date === today ? '<td class="report-off">Pending</td>' : '<td class="report-missed">✗ Missed</td>';
      }).join('');
    }
    tbody.appendChild(tr);
  });
}

// ---------- Subscribers tab export ----------
// Exports exactly the rows the Subscribers tab is showing (all filters
// applied), with the active filters listed in the details block.
// Indian digit grouping (₹1,00,000), which Excel only supports via ranges.
const INR_FORMAT = '[>=10000000]"₹"##","##","##","##0;[>=100000]"₹"##","##","##0;"₹"##,##0';

function describeSubFilters() {
  const text = (id) => document.getElementById(id).selectedOptions[0]?.textContent;
  const parts = [];
  if (subState.statusFilter !== 'all') parts.push(`Status: ${subStatusLabel[subState.statusFilter] || subState.statusFilter}`);
  if (subState.planFilter !== 'all') parts.push(`Plan: ${subState.planFilter}`);
  if (subState.mentorFilter !== 'all') parts.push(`Mentor: ${text('sub-mentor-filter')}`);
  if (subState.deFilter !== 'all') parts.push(`Delivery executive: ${text('sub-de-filter')}`);
  const branchQuery = document.getElementById('sub-branch-filter').value.trim();
  if (branchQuery) parts.push(`Branch search: ${branchQuery}`);
  const search = document.getElementById('sub-search-input').value.trim();
  if (search) parts.push(`Search: ${search}`);
  if (subState.dateType !== 'all') {
    const input = { day: subDayInput, month: subMonthInput, year: subYearInput }[subState.dateType];
    parts.push(`Active on ${subState.dateType}: ${input.value}`);
  }
  return parts.length ? parts.join(' · ') : 'None (all subscribers)';
}

document.getElementById('sub-excel-btn').addEventListener('click', (e) => withBusyButton(e.currentTarget, async () => {
  const ExcelJS = await loadExcelJs();
  const subs = getFilteredSubscribers().sort((a, b) =>
    (a.branchName || '').localeCompare(b.branchName || '') || (a.name || '').localeCompare(b.name || ''));
  const branch = selectedBranch === 'all' ? 'All branches' : branchLabel(allBranches.find((b) => b.id === selectedBranch) || {});
  const day = (ts) => excelDate(toDateInputValue(ts));
  const totalAmount = subs.reduce((n, s) => n + (Number(s.amount) || 0), 0);

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Poshaná';
  addReportSheet(workbook, 'Subscribers', {
    title: 'Poshaná — Subscribers',
    info: [
      ['Branch', branch],
      ['Filters', describeSubFilters()],
      ['Subscribers', subs.length],
      ['Generated', generatedAt()],
    ],
    columns: [
      { header: 'Name', width: 22 },
      { header: 'Phone', width: 14 },
      { header: 'Email', width: 24 },
      { header: 'Branch', width: 14 },
      { header: 'Plan', width: 18 },
      { header: 'Status', width: 11 },
      { header: 'Start date', width: 14, align: 'center', numFmt: 'dd mmm yyyy' },
      { header: 'End date', width: 14, align: 'center', numFmt: 'dd mmm yyyy' },
      { header: 'Months', width: 9, align: 'center' },
      { header: 'Amount (₹)', width: 13, align: 'right', numFmt: INR_FORMAT },
      { header: 'Mentor', width: 18 },
      { header: 'Delivery executive', width: 20 },
      { header: 'Address', width: 34 },
      { header: 'Latitude', width: 11, align: 'center' },
      { header: 'Longitude', width: 11, align: 'center' },
      { header: 'Notes', width: 30 },
    ],
    rows: subs.map((s) => [
      s.name, s.phone, s.email, s.branchName, s.plan, subStatusLabel[s.status] || s.status,
      day(s.startDate), day(s.endDate), Number(s.durationMonths) || null,
      s.amount === undefined || s.amount === null || s.amount === '' ? null : Number(s.amount),
      s.mentorName || 'Unassigned', s.deliveryExecName || 'Unassigned', s.address,
      s.location?.lat ?? null, s.location?.lng ?? null, s.notes,
    ]),
    totals: ['TOTAL', `${subs.length} subscribers`, '', '', '', '', null, null, null, totalAmount],
    // Address (col 13) and Notes (col 16) can be long, so wrap them.
    styleRow: (row) => {
      [13, 16].forEach((col) => { row.getCell(col).alignment = { vertical: 'middle', wrapText: true }; });
    },
  });

  await downloadWorkbook(workbook, reportFileName('poshana subscribers', branch, toDateInputValue(new Date())));
}));

document.getElementById('report-drawer-csv-btn').addEventListener('click', (e) => withBusyButton(e.currentTarget, async () => {
  const sub = allSubscribers.find((s) => s.id === activeReportSubId);
  if (!sub) return;
  const ExcelJS = await loadExcelJs();
  const days = deliveriesBySubscriber().get(sub.id) || new Map();
  const row = buildReportRow(sub, days);

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Poshaná';
  addReportSheet(workbook, 'Deliveries', {
    title: `Poshaná — Delivery Report: ${sub.name || 'Subscriber'}`,
    info: [
      ['Period', reportPeriodLabel()],
      ['Phone', sub.phone || ''],
      ['Branch', sub.branchName || ''],
      ['Plan', sub.plan || ''],
      ['Subscription', `${formatShortDate(sub.startDate)} – ${formatShortDate(sub.endDate)}`],
      ['Delivery executive', sub.deliveryExecName || 'Unassigned'],
      ['Delivered', `${row.delivered} of ${row.expected} expected`],
      ['By meal', `Breakfast ${row.counts.breakfast} · Lunch ${row.counts.lunch} · Dinner ${row.counts.dinner}`],
      ['Missed', row.missed],
      ['Delivery rate', deliveryRate(row)],
      ['Generated', generatedAt()],
    ],
    columns: [
      { header: 'Date', width: 14, numFmt: 'dd mmm yyyy' },
      { header: 'Day', width: 12 },
      { header: 'Meal', width: 12 },
      { header: 'Status', width: 22 },
      { header: 'Delivered by', width: 20 },
      { header: 'Time', width: 11 },
    ],
    rows: dailyLogEntries(sub, days).map((e) => [excelDate(e.date), e.day, e.meal, e.status, e.by, e.time]),
    styleRow: (r) => styleStatusCell(r.getCell(4)),
  });

  await downloadWorkbook(workbook, reportFileName('poshana delivery report', sub.name || 'subscriber', reportPeriodLabel()));
}));

// ============================================
// Revenue
// ============================================
// A subscription's full amount counts on its start date (cash collected).
// Cancelled subscriptions are left out; the sidebar branch switcher and the
// plan filter apply. The breakdown is by day, month or year depending on
// the period picked.
const revState = { plan: 'all' };
const revPeriod = createPeriodPicker('rev', () => renderRevenue());
document.getElementById('rev-plan-filter').addEventListener('change', (e) => {
  revState.plan = e.target.value;
  renderRevenue();
});

const PLANS = ['Essential', 'Balanced', 'Complete Wellness'];

// [{ sub, date: 'YYYY-MM-DD', amount }] for paid subscriptions starting in
// the selected period, oldest first.
function revenueEntries() {
  const [from, to] = revPeriod.range();
  if (!from || !to || from > to) return [];
  return allSubscribers
    .filter((s) => inBranch(s)
      && (s.status || 'active') !== 'cancelled'
      && Number(s.amount) > 0
      && (revState.plan === 'all' || s.plan === revState.plan))
    .map((s) => ({ sub: s, date: toDateInputValue(s.startDate), amount: Number(s.amount) }))
    .filter((e) => e.date && e.date >= from && e.date <= to)
    .sort((a, b) => a.date.localeCompare(b.date) || (a.sub.name || '').localeCompare(b.sub.name || ''));
}

// Days for a day / month / short range, months for a year or long range,
// years for all time. A year always lists all 12 months.
function revenueBreakdown(entries) {
  const type = revPeriod.type();
  const [from, to] = revPeriod.range();
  const spanDays = from && to ? (parseDateInput(to) - parseDateInput(from)) / 86400000 : 0;
  const unit = type === 'all' ? 'year' : type === 'year' || (type === 'range' && spanDays > 62) ? 'month' : 'day';
  const keyOf = (d) => (unit === 'year' ? d.slice(0, 4) : unit === 'month' ? d.slice(0, 7) : d);

  const buckets = new Map();
  if (type === 'year' && from) {
    for (let m = 1; m <= 12; m += 1) buckets.set(`${from.slice(0, 4)}-${String(m).padStart(2, '0')}`, { count: 0, amount: 0 });
  }
  entries.forEach((e) => {
    const bucket = buckets.get(keyOf(e.date)) || { count: 0, amount: 0 };
    bucket.count += 1;
    bucket.amount += e.amount;
    buckets.set(keyOf(e.date), bucket);
  });

  const label = (key) => {
    if (unit === 'year') return key;
    if (unit === 'month') return parseDateInput(`${key}-01`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
    return parseDateInput(key).toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
  };
  const rows = Array.from(buckets, ([key, b]) => ({ key, label: label(key), ...b })).sort((a, b) => a.key.localeCompare(b.key));
  return { unit, rows };
}

// [{ name, count, amount }] grouped by `keyFn`, biggest revenue first;
// `names` lists groups to show even with nothing in them.
function revenueGroups(entries, keyFn, names = []) {
  const groups = new Map(names.map((n) => [n, { name: n, count: 0, amount: 0 }]));
  entries.forEach((e) => {
    const name = keyFn(e.sub) || '—';
    const group = groups.get(name) || { name, count: 0, amount: 0 };
    group.count += 1;
    group.amount += e.amount;
    groups.set(name, group);
  });
  return Array.from(groups.values()).sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
}

function sharePercent(amount, total) {
  return total ? Math.round((amount / total) * 100) + '%' : '—';
}

function renderGroupTable(tbodyId, groups, total) {
  document.getElementById(tbodyId).innerHTML = groups.map((g) => `
    <tr>
      <td class="cell-name">${escapeHtml(g.name)}</td>
      <td>${g.count}</td>
      <td>${formatCurrency(g.amount)}</td>
      <td>${sharePercent(g.amount, total)}</td>
    </tr>`).join('') || '<tr><td colspan="4" class="assigned-empty">Nothing yet.</td></tr>';
}

function renderRevenue() {
  const entries = revenueEntries();
  const total = entries.reduce((n, e) => n + e.amount, 0);
  document.getElementById('rev-stat-total').textContent = formatCurrency(total);
  document.getElementById('rev-stat-count').textContent = entries.length;
  document.getElementById('rev-stat-avg').textContent = entries.length ? formatCurrency(Math.round(total / entries.length)) : '—';

  const { unit, rows } = revenueBreakdown(entries);
  const unitName = { day: 'Day', month: 'Month', year: 'Year' }[unit];
  document.getElementById('rev-breakdown-title').textContent = `By ${unitName.toLowerCase()}`;
  document.getElementById('rev-breakdown-col').textContent = unitName;
  const max = Math.max(0, ...rows.map((r) => r.amount));
  document.getElementById('rev-breakdown-tbody').innerHTML = rows.map((r) => `
    <tr>
      <td>${escapeHtml(r.label)}</td>
      <td>${r.count}</td>
      <td><strong>${formatCurrency(r.amount)}</strong></td>
      <td class="revenue-bar-col"><span class="revenue-bar" style="width:${max ? Math.round((r.amount / max) * 100) : 0}%"></span></td>
    </tr>`).join('') || '<tr><td colspan="4" class="assigned-empty">No revenue in this period.</td></tr>';

  renderGroupTable('rev-plan-tbody', revenueGroups(entries, (s) => s.plan, revState.plan === 'all' ? PLANS : [revState.plan]), total);
  const showBranches = selectedBranch === 'all';
  document.getElementById('rev-branch-wrap').hidden = !showBranches;
  if (showBranches) renderGroupTable('rev-branch-tbody', revenueGroups(entries, (s) => s.branchName, allBranches.map(branchLabel)), total);

  const tbody = document.getElementById('rev-subs-tbody');
  tbody.innerHTML = '';
  document.getElementById('rev-empty-state').hidden = entries.length > 0;
  entries.forEach((e) => {
    const status = e.sub.status || 'active';
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${formatShortDate(e.sub.startDate)}</td>
      <td class="cell-name">${escapeHtml(e.sub.name || '—')}</td>
      <td>${escapeHtml(e.sub.phone || '—')}</td>
      <td>${escapeHtml(e.sub.branchName || '—')}</td>
      <td>${escapeHtml(e.sub.plan || '—')}</td>
      <td>${e.sub.durationMonths || '—'}</td>
      <td><span class="badge ${subStatusBadgeClass[status] || 'badge-new'}">${subStatusLabel[status] || status}</span></td>
      <td><strong>${formatCurrency(e.amount)}</strong></td>
    `;
    tr.addEventListener('click', () => openSubscriberDrawer(e.sub.id));
    tbody.appendChild(tr);
  });
}

document.getElementById('rev-excel-btn').addEventListener('click', (e) => withBusyButton(e.currentTarget, async () => {
  const ExcelJS = await loadExcelJs();
  const entries = revenueEntries();
  const total = entries.reduce((n, x) => n + x.amount, 0);
  const { unit, rows } = revenueBreakdown(entries);
  const unitName = { day: 'Day', month: 'Month', year: 'Year' }[unit];
  const branch = selectedBranch === 'all' ? 'All branches' : branchLabel(allBranches.find((b) => b.id === selectedBranch) || {});
  const info = [
    ['Period', revPeriod.label()],
    ['Branch', branch],
    ['Plan', revState.plan === 'all' ? 'All plans' : revState.plan],
    ['Total revenue', formatCurrency(total)],
    ['Subscriptions', entries.length],
    ['Generated', generatedAt()],
  ];
  const groupColumns = (first) => [
    { header: first, width: 22 },
    { header: 'Subscriptions', width: 14, align: 'center' },
    { header: 'Revenue (₹)', width: 16, align: 'right', numFmt: INR_FORMAT },
    { header: 'Share', width: 10, align: 'center', numFmt: '0%' },
  ];
  const groupRows = (groups) => groups.map((g) => [g.name, g.count, g.amount, total ? g.amount / total : null]);
  const groupTotals = [`TOTAL`, entries.length, total, total ? 1 : null];

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Poshaná';
  addReportSheet(workbook, `By ${unitName.toLowerCase()}`, {
    title: 'Poshaná — Revenue',
    info,
    columns: [
      { header: unitName, width: 26 },
      { header: 'Subscriptions', width: 14, align: 'center' },
      { header: 'Revenue (₹)', width: 16, align: 'right', numFmt: INR_FORMAT },
      { header: 'Share', width: 10, align: 'center', numFmt: '0%' },
    ],
    rows: rows.map((r) => [r.label, r.count, r.amount, total ? r.amount / total : null]),
    totals: groupTotals,
  });
  addReportSheet(workbook, 'By plan', {
    title: 'Poshaná — Revenue by plan',
    info,
    columns: groupColumns('Plan'),
    rows: groupRows(revenueGroups(entries, (s) => s.plan, revState.plan === 'all' ? PLANS : [revState.plan])),
    totals: groupTotals,
  });
  if (selectedBranch === 'all') {
    addReportSheet(workbook, 'By branch', {
      title: 'Poshaná — Revenue by branch',
      info,
      columns: groupColumns('Branch'),
      rows: groupRows(revenueGroups(entries, (s) => s.branchName, allBranches.map(branchLabel))),
      totals: groupTotals,
    });
  }
  addReportSheet(workbook, 'Subscriptions', {
    title: 'Poshaná — Revenue: subscriptions',
    info,
    columns: [
      { header: 'Start date', width: 14, align: 'center', numFmt: 'dd mmm yyyy' },
      { header: 'Subscriber', width: 22 },
      { header: 'Phone', width: 14 },
      { header: 'Branch', width: 14 },
      { header: 'Plan', width: 18 },
      { header: 'Months', width: 9, align: 'center' },
      { header: 'Status', width: 11 },
      { header: 'Amount (₹)', width: 14, align: 'right', numFmt: INR_FORMAT },
    ],
    rows: entries.map((x) => [
      excelDate(x.date), x.sub.name, x.sub.phone, x.sub.branchName, x.sub.plan,
      Number(x.sub.durationMonths) || null, subStatusLabel[x.sub.status] || x.sub.status, x.amount,
    ]),
    totals: ['TOTAL', `${entries.length} subscriptions`, '', '', '', null, '', total],
  });

  await downloadWorkbook(workbook, reportFileName('poshana revenue', revPeriod.label(), branch));
}));
