// ============================================
// Poshaná customer portal ("My Poshaná").
//
// Customers sign in with phone + PIN, which maps to a Firebase Auth
// email/password account created by the admin from the subscriber's drawer
// (see loginKinds.cust in js/admin.js). Firestore rules let a customer read
// only:
//   - customers/{subscriberId}: a copy of their plan and contacts the admin
//     panel keeps up to date (never admin notes or payments),
//   - deliveries and consultations filtered on their subscriberId.
// Meals are due breakfast, lunch and dinner Monday–Saturday within the
// subscription; Sunday is the day off.
//
// Customers can cancel (and restore) tomorrow's meals, any time today:
// mealSkips/{subscriberId}_{date} with breakfast / lunch / dinner true when
// cancelled. Firestore rules only accept tomorrow's date (India time), so
// once tomorrow becomes today it's locked. Delivery executives see these
// meals as cancelled and reports leave them out.
// ============================================
import { currentLoginEmail, rememberPin } from './login-email.js';

const firebaseConfig = {
  apiKey: "AIzaSyA6q2cN75_iHY9-hzyb6C6gObjrUBFOH94",
  authDomain: "poshana-36204.firebaseapp.com",
  projectId: "poshana-36204",
  storageBucket: "poshana-36204.firebasestorage.app",
  messagingSenderId: "658965368041",
  appId: "1:658965368041:web:c19e0d85e79a8a5e013478",
};

const { initializeApp } = await import('https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js');
const {
  getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged,
} = await import('https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js');
const {
  getFirestore, collection, query, where, onSnapshot, doc, getDoc, setDoc, serverTimestamp,
} = await import('https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js');

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const loginScreen = document.getElementById('login-screen');
const customerApp = document.getElementById('customer-app');
const loginForm = document.getElementById('login-form');
const loginError = document.getElementById('login-error');

const MEALS = [['breakfast', 'Breakfast', '🍳'], ['lunch', 'Lunch', '🍱'], ['dinner', 'Dinner', '🍲']];
const PLAN_STATUS = { active: ['Active', 'badge-new'], paused: ['Paused', 'badge-paused'], cancelled: ['Cancelled', 'badge-closed'] };

let me = null; // customers/{id} document
let mySubscriberId = null;
let deliveries = new Map(); // 'YYYY-MM-DD' -> delivery doc
let skips = new Map(); // 'YYYY-MM-DD' -> meals the customer cancelled
let consultations = [];
let unsubscribers = [];
let monthCursor = null; // first day of the month shown in "Meals delivered"

function normalizePhone(phone) {
  return String(phone || '').replace(/\D/g, '').slice(-10);
}


// ---------- Auth ----------
// The PIN just typed, so the admin's copy can be kept once signed in.
let pendingPin = null;

loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  loginError.textContent = '';
  const phone = normalizePhone(document.getElementById('login-phone').value);
  const pin = document.getElementById('login-pin').value.trim();
  if (phone.length !== 10) {
    loginError.textContent = 'Enter your 10-digit phone number.';
    return;
  }
  const btn = loginForm.querySelector('button[type="submit"]');
  btn.disabled = true;
  btn.textContent = 'Signing in…';
  try {
    pendingPin = { pin, phone };
    await signInWithEmailAndPassword(auth, await currentLoginEmail(db, { doc, getDoc }, 'cust', phone), pin);
  } catch (err) {
    pendingPin = null;
    loginError.textContent = 'Incorrect phone number or PIN.';
    document.getElementById('login-pin').value = '';
  } finally {
    btn.disabled = false;
    btn.textContent = 'Sign In';
  }
});

document.getElementById('logout-btn').addEventListener('click', () => signOut(auth));

onAuthStateChanged(auth, async (user) => {
  stopListening();
  if (!user) {
    customerApp.hidden = true;
    loginScreen.hidden = false;
    return;
  }
  let subscriberId;
  try {
    const login = await getDoc(doc(db, 'customerLogins', user.uid));
    if (!login.exists()) {
      await signOut(auth);
      loginError.textContent = 'This account is not set up as a customer.';
      return;
    }
    subscriberId = login.data().subscriberId;
  } catch (err) {
    await signOut(auth);
    loginError.textContent = 'Could not load your account: ' + err.message;
    return;
  }
  if (pendingPin) rememberPin(db, { doc, setDoc, serverTimestamp }, 'cust', subscriberId, pendingPin, user.uid);
  pendingPin = null;
  loginScreen.hidden = true;
  customerApp.hidden = false;
  startListening(subscriberId);
});

function stopListening() {
  unsubscribers.forEach((fn) => fn());
  unsubscribers = [];
  me = null;
  mySubscriberId = null;
  deliveries = new Map();
  skips = new Map();
  consultations = [];
}

function showLoadError(err) {
  const el = document.getElementById('load-error');
  el.hidden = false;
  el.textContent = 'Some details could not be loaded: ' + err.message;
}

function startListening(subscriberId) {
  mySubscriberId = subscriberId;
  unsubscribers.push(onSnapshot(query(collection(db, 'mealSkips'), where('subscriberId', '==', subscriberId)), (snap) => {
    skips = new Map(snap.docs.map((d) => [d.data().date, d.data()]));
    render();
  }, showLoadError));

  unsubscribers.push(onSnapshot(doc(db, 'customers', subscriberId), (snap) => {
    me = snap.exists() ? snap.data() : null;
    render();
  }, showLoadError));

  unsubscribers.push(onSnapshot(query(collection(db, 'deliveries'), where('subscriberId', '==', subscriberId)), (snap) => {
    deliveries = new Map(snap.docs.map((d) => [d.data().date, d.data()]));
    render();
  }, showLoadError));

  unsubscribers.push(onSnapshot(query(collection(db, 'consultations'), where('subscriberId', '==', subscriberId)), (snap) => {
    consultations = snap.docs.map((d) => d.data())
      .sort((a, b) => (toDate(b.date)?.getTime() || 0) - (toDate(a.date)?.getTime() || 0));
    render();
  }, showLoadError));
}

// ---------- Helpers ----------
function toDate(ts) {
  if (!ts) return null;
  if (typeof ts.toDate === 'function') return ts.toDate();
  return new Date(ts);
}

function ymd(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function parseYmd(value) {
  const [y, m, d] = value.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function formatDate(ts, opts = { day: '2-digit', month: 'short', year: 'numeric' }) {
  const d = toDate(ts);
  return d ? d.toLocaleDateString('en-IN', opts) : '—';
}

function formatTime(ts) {
  const d = toDate(ts);
  return d ? d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '';
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str ?? '';
  return div.innerHTML;
}

const todayYmd = () => ymd(new Date());
const tomorrowYmd = () => {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return ymd(d);
};

const isCancelled = (date, meal) => !deliveries.get(date)?.[meal] && !!skips.get(date)?.[meal];

function subscriptionRange() {
  const start = toDate(me?.startDate);
  if (!start) return null;
  return { start: ymd(start), end: ymd(toDate(me.endDate) || start) };
}

// A meal day: Monday–Saturday inside the subscription.
function isMealDay(value) {
  const range = subscriptionRange();
  return !!range && value >= range.start && value <= range.end && parseYmd(value).getDay() !== 0;
}

function contactButtons(phone) {
  const digits = normalizePhone(phone);
  if (!digits) return '';
  return `
    <div class="person-actions">
      <a class="btn btn-primary btn-sm" href="tel:+91${digits}">📞 Call</a>
      <a class="btn btn-outline btn-sm" href="https://wa.me/91${digits}" target="_blank" rel="noopener">💬 WhatsApp</a>
    </div>`;
}

function initials(name) {
  return (name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
}

// ---------- Render ----------
function render() {
  if (!me) {
    document.getElementById('cust-plan').textContent = 'Setting up your account…';
    document.getElementById('cust-dates').textContent = 'Your details will appear here shortly. If they don\'t, please call us.';
    return;
  }
  renderPlan();
  renderToday();
  renderTomorrow();
  renderPeople();
  renderMonth();
  renderConsultations();
  renderHelp();
}

function renderPlan() {
  document.getElementById('cust-name').textContent = (me.name || 'there').split(' ')[0];
  document.getElementById('cust-plan').textContent = me.plan ? `${me.plan} Plan` : 'Your plan';
  const [label, cls] = PLAN_STATUS[me.status] || PLAN_STATUS.active;
  const badge = document.getElementById('cust-status');
  badge.textContent = label;
  badge.className = `badge ${cls}`;

  const range = subscriptionRange();
  const bar = document.getElementById('cust-progress-bar');
  const text = document.getElementById('cust-progress-text');
  document.getElementById('cust-dates').textContent = range
    ? `${formatDate(me.startDate)} – ${formatDate(me.endDate)}${me.branchName ? ` · ${me.branchName}` : ''}`
    : '—';
  if (!range) {
    bar.style.width = '0%';
    text.textContent = '';
    return;
  }
  const day = 86400000;
  const start = parseYmd(range.start);
  const end = parseYmd(range.end);
  const today = parseYmd(todayYmd());
  const total = Math.round((end - start) / day) + 1;
  const done = Math.min(total, Math.max(0, Math.round((today - start) / day) + 1));
  bar.style.width = `${Math.round((done / total) * 100)}%`;
  if (today < start) text.textContent = `Starts on ${formatDate(me.startDate)} — ${Math.round((start - today) / day)} days to go`;
  else if (today > end) text.textContent = `Your plan ended on ${formatDate(me.endDate)}. Call us to renew.`;
  else text.textContent = `Day ${done} of ${total} · ${total - done} days left`;
}

function mealStatusHtml(date, meal, rec) {
  const done = rec?.[meal];
  if (done) {
    return `<span class="meal-state done">✓ Delivered${done.at ? ` · ${formatTime(done.at)}` : ''}</span>`;
  }
  if (isCancelled(date, meal)) return '<span class="meal-state upcoming">Cancelled by you</span>';
  if (date > todayYmd()) return '<span class="meal-state upcoming">Upcoming</span>';
  if (date === todayYmd()) return '<span class="meal-state pending">On its way</span>';
  return '<span class="meal-state missed">Not delivered</span>';
}

function renderToday() {
  const today = todayYmd();
  document.getElementById('today-date').textContent = formatDate(new Date(), { weekday: 'long', day: 'numeric', month: 'short' });
  const box = document.getElementById('today-meals');
  if (parseYmd(today).getDay() === 0) {
    box.innerHTML = '<p class="cust-empty">🎉 Sunday — no deliveries today. Enjoy your cheat day!</p>';
    return;
  }
  if (!isMealDay(today)) {
    box.innerHTML = '<p class="cust-empty">No meals are scheduled today.</p>';
    return;
  }
  const rec = deliveries.get(today);
  box.innerHTML = MEALS.map(([meal, label, icon]) => `
    <div class="meal-tile ${rec?.[meal] ? 'is-done' : ''}">
      <span class="meal-icon">${icon}</span>
      <strong>${label}</strong>
      ${mealStatusHtml(today, meal, rec)}
    </div>`).join('');
}

// ---------- Tomorrow (cancel / restore) ----------
let savingMeal = null; // the meal being saved, so its button shows "Saving…"

function renderTomorrow() {
  const date = tomorrowYmd();
  document.getElementById('tomorrow-date').textContent = formatDate(parseYmd(date), { weekday: 'long', day: 'numeric', month: 'short' });
  const note = document.getElementById('tomorrow-note');
  const box = document.getElementById('tomorrow-meals');
  if (parseYmd(date).getDay() === 0) {
    note.textContent = '';
    box.innerHTML = '<p class="cust-empty">Tomorrow is Sunday — no deliveries.</p>';
    return;
  }
  if (!isMealDay(date) || me.status !== 'active') {
    note.textContent = '';
    box.innerHTML = '<p class="cust-empty">No meals are scheduled for tomorrow.</p>';
    return;
  }
  note.textContent = 'Not hungry or away? Cancel any of tomorrow\'s meals before midnight tonight. You can restore them until then too.';
  const skip = skips.get(date) || {};
  const allCancelled = MEALS.every(([meal]) => skip[meal]);
  box.innerHTML = MEALS.map(([meal, label, icon]) => {
    const cancelled = !!skip[meal];
    const busy = savingMeal === meal || savingMeal === 'all';
    return `
      <div class="tomorrow-row ${cancelled ? 'is-cancelled' : ''}">
        <span class="meal-icon">${icon}</span>
        <span class="tomorrow-meal"><strong>${label}</strong><span class="cust-muted">${cancelled ? 'Cancelled' : 'Will be delivered'}</span></span>
        <button type="button" class="btn btn-sm ${cancelled ? 'btn-primary' : 'btn-outline'}" data-meal="${meal}" ${busy ? 'disabled' : ''}>
          ${busy ? 'Saving…' : cancelled ? 'Restore' : 'Cancel'}
        </button>
      </div>`;
  }).join('') + `
    <button type="button" class="btn-clear-filters tomorrow-all" data-meal="all" ${savingMeal ? 'disabled' : ''}>
      ${allCancelled ? 'Restore all of tomorrow\'s meals' : 'Cancel all of tomorrow\'s meals'}
    </button>`;
  box.querySelectorAll('button[data-meal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const meals = btn.dataset.meal === 'all' ? MEALS.map(([m]) => m) : [btn.dataset.meal];
      const cancel = btn.dataset.meal === 'all' ? !allCancelled : !skip[btn.dataset.meal];
      saveTomorrow(btn.dataset.meal, meals, cancel);
    });
  });
}

async function saveTomorrow(key, meals, cancel) {
  const date = tomorrowYmd();
  const status = document.getElementById('tomorrow-status');
  savingMeal = key;
  status.textContent = '';
  renderTomorrow();
  try {
    await setDoc(doc(db, 'mealSkips', `${mySubscriberId}_${date}`), {
      subscriberId: mySubscriberId,
      branchId: me.branchId || null,
      date,
      ...Object.fromEntries(meals.map((m) => [m, cancel])),
      updatedAt: serverTimestamp(),
    }, { merge: true });
    status.textContent = cancel ? 'Done — we won\'t deliver that tomorrow.' : 'Done — it\'s back on for tomorrow.';
  } catch (err) {
    status.textContent = err.code === 'permission-denied'
      ? 'That day is locked now. Please call us if you need a change.'
      : 'Could not save: ' + err.message;
  } finally {
    savingMeal = null;
    renderTomorrow();
  }
}

function personHtml(person, role, extra = '') {
  if (!person) return `<p class="cust-empty">Your ${role} will be assigned soon.</p>`;
  return `
    <div class="person">
      <span class="person-avatar">${escapeHtml(initials(person.name))}</span>
      <div>
        <strong>${escapeHtml(person.name)}</strong>
        ${person.specialization ? `<span class="cust-muted">${escapeHtml(person.specialization)}</span>` : ''}
        ${extra}
      </div>
    </div>
    ${contactButtons(person.phone)}`;
}

function renderPeople() {
  const next = consultations[0]?.nextFollowUp;
  const followUp = next ? `<span class="cust-muted">Next follow-up: <strong>${formatDate(next)}</strong></span>` : '';
  document.getElementById('mentor-box').innerHTML = personHtml(me.mentor, 'dietician', followUp);
  document.getElementById('exec-box').innerHTML = personHtml(me.deliveryExec, 'delivery executive');
}

// ---------- Month view ----------
function defaultMonth() {
  const range = subscriptionRange();
  const today = todayYmd();
  // Today's month while the plan runs, else its first / last month.
  const anchor = !range || (today >= range.start && today <= range.end) ? today : today < range.start ? range.start : range.end;
  const d = parseYmd(anchor);
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

function shiftMonth(step) {
  monthCursor = new Date(monthCursor.getFullYear(), monthCursor.getMonth() + step, 1);
  renderMonth();
}

document.getElementById('month-prev').addEventListener('click', () => shiftMonth(-1));
document.getElementById('month-next').addEventListener('click', () => shiftMonth(1));

function renderMonth() {
  if (!monthCursor) monthCursor = defaultMonth();
  const year = monthCursor.getFullYear();
  const month = monthCursor.getMonth();
  document.getElementById('month-label').textContent = monthCursor.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });

  // Meal days up to today (later days have nothing to show yet).
  const today = todayYmd();
  const days = [];
  for (let d = new Date(year, month, 1); d.getMonth() === month; d.setDate(d.getDate() + 1)) {
    const value = ymd(d);
    if (value <= today && (isMealDay(value) || deliveries.has(value))) days.push(value);
  }

  let delivered = 0;
  let due = 0;
  let missed = 0;
  days.forEach((value) => {
    const rec = deliveries.get(value);
    MEALS.forEach(([meal]) => {
      if (rec?.[meal]) delivered += 1;
      if (isMealDay(value) && value <= today && !isCancelled(value, meal)) {
        due += 1;
        if (!rec?.[meal] && value < today) missed += 1;
      }
    });
  });
  document.getElementById('m-delivered').textContent = delivered;
  document.getElementById('m-due').textContent = due;
  document.getElementById('m-missed').textContent = missed;

  const list = document.getElementById('month-days');
  if (!days.length) {
    const range = subscriptionRange();
    list.innerHTML = range && range.start > today
      ? `<p class="cust-empty">Your meals start on ${formatDate(me.startDate)}.</p>`
      : '<p class="cust-empty">No meal days in this month.</p>';
    return;
  }
  // Newest first, so today is at the top.
  list.innerHTML = days.slice().reverse().map((value) => {
    const rec = deliveries.get(value);
    const pills = MEALS.map(([meal, label]) => {
      const done = rec?.[meal];
      const state = done ? 'done' : isCancelled(value, meal) ? 'cancelled'
        : value > today ? 'upcoming' : value === today ? 'pending' : 'missed';
      const title = done ? `${label} delivered${done.at ? ` at ${formatTime(done.at)}` : ''}`
        : state === 'cancelled' ? `${label} cancelled by you` : label;
      const mark = { done: '✓', missed: '✗', cancelled: '–' }[state] || '·';
      return `<span class="meal-pill ${state}" title="${escapeHtml(title)}">${mark} ${label}</span>`;
    }).join('');
    return `
      <div class="day-row ${value === today ? 'is-today' : ''}">
        <span class="day-date">${formatDate(parseYmd(value), { weekday: 'short', day: '2-digit', month: 'short' })}</span>
        <span class="day-pills">${pills}</span>
      </div>`;
  }).join('');
}

// ---------- Consultations ----------
function renderConsultations() {
  const list = document.getElementById('consult-list');
  if (!consultations.length) {
    list.innerHTML = '<p class="cust-empty">No consultations yet. Your dietician will call you to get started.</p>';
    return;
  }
  list.innerHTML = consultations.map((c) => `
    <div class="consult">
      <div class="consult-top">
        <strong>${formatDate(c.date)}</strong>
        ${c.weight ? `<span class="cust-muted">Weight ${escapeHtml(String(c.weight))} kg</span>` : ''}
      </div>
      ${c.dietAdvice ? `<p><span class="cust-label">Diet advice</span>${escapeHtml(c.dietAdvice)}</p>` : ''}
      ${c.nextFollowUp ? `<p class="cust-muted">Next follow-up: ${formatDate(c.nextFollowUp)}</p>` : ''}
    </div>`).join('');
}

function renderHelp() {
  const digits = normalizePhone(me.branchContact) || '7416242883';
  document.getElementById('help-text').textContent = `Questions about your meals or plan? Call your ${me.branchName || 'Poshaná'} branch.`;
  const link = document.getElementById('help-call');
  link.href = `tel:+91${digits}`;
  link.textContent = `📞 Call +91 ${digits}`;
}
