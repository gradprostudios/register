// `sb` (the Supabase client) comes from supabase-client.js.

/* -------------------- CLOUDFLARE TURNSTILE (bot protection) -------------------- */
const TURNSTILE_SITE_KEY = "0x4AAAAAAFxxrJZe7_l3TnIA";
let turnstileWidgets = {};

// Cloudflare calls this itself once its script has loaded (render=explicit mode).
window.onloadTurnstileCallback = function(){
  if (typeof turnstile === 'undefined') return;
  turnstileWidgets.login = turnstile.render('#turnstileLogin', { sitekey: TURNSTILE_SITE_KEY });
  turnstileWidgets.register = turnstile.render('#turnstileRegister', { sitekey: TURNSTILE_SITE_KEY });
  turnstileWidgets.resend = turnstile.render('#turnstileResend', { sitekey: TURNSTILE_SITE_KEY });
  turnstileWidgets.forgot = turnstile.render('#turnstileForgot', { sitekey: TURNSTILE_SITE_KEY });
  turnstileWidgets.resetResend = turnstile.render('#turnstileResetResend', { sitekey: TURNSTILE_SITE_KEY });
  turnstileWidgets.cp = turnstile.render('#turnstileCp', { sitekey: TURNSTILE_SITE_KEY });
};
const CAPTCHA_TEXT = 'Please complete the security verification before continuing.';

function turnstileAvailable(key){
  return typeof turnstile !== 'undefined' && turnstileWidgets[key] !== undefined;
}

// Turnstile tokens are single-use — always reset right after using one,
// win or lose, so the widget is ready for the next attempt.
function getTurnstileToken(key){
  if (!turnstileAvailable(key)) return undefined;
  return turnstile.getResponse(turnstileWidgets[key]) || null;
}
function resetTurnstile(key){
  if (turnstileAvailable(key)) {
    turnstile.reset(turnstileWidgets[key]);
  }
}

/* -------------------- PASSWORD SHOW/HIDE TOGGLE -------------------- */
document.querySelectorAll('.pw-toggle').forEach(btn => {
  btn.addEventListener('click', () => {
    const input = document.getElementById(btn.dataset.target);
    if (!input) return;
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    btn.setAttribute('aria-pressed', showing ? 'false' : 'true');
    btn.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
    btn.querySelector('.icon-eye').style.display = showing ? '' : 'none';
    btn.querySelector('.icon-eye-off').style.display = showing ? 'none' : '';
  });
});

/* -------------------- 6-BOX VERIFICATION CODE -------------------- */
// Each hidden input marked data-otp-boxes gets six one-digit boxes; the hidden input always holds
// the joined code, so the submit handlers keep reading it as before. Paste or SMS/email autofill
// of the whole code into any box fills all six.
function otpBoxesFor(id){ return Array.from(document.querySelectorAll('.otp-boxes[data-for="' + id + '"] input')); }
function syncOtp(id){
  const boxes = otpBoxesFor(id);
  document.getElementById(id).value = boxes.map(b => b.value).join('');
  boxes.forEach(b => b.classList.toggle('filled', !!b.value));
}
function clearOtp(id){ otpBoxesFor(id).forEach(b => { b.value = ''; }); syncOtp(id); }
function focusOtp(id){ const b = otpBoxesFor(id)[0]; if (b) setTimeout(() => b.focus(), 50); }
function fillOtpFrom(id, start, text){
  const boxes = otpBoxesFor(id);
  const all = (text || '').replace(/\D/g, '');
  if (all.length >= boxes.length) start = 0; // a whole code always fills from the first box
  const digits = all.slice(0, boxes.length - start);
  digits.split('').forEach((d, i) => { boxes[start + i].value = d; });
  syncOtp(id);
  const next = boxes[Math.min(start + digits.length, boxes.length - 1)];
  if (next) next.focus();
}
document.querySelectorAll('input[data-otp-boxes]').forEach(hidden => {
  const id = hidden.id;
  const wrap = document.createElement('div');
  wrap.className = 'otp-boxes';
  wrap.dataset.for = id;
  wrap.setAttribute('role', 'group');
  wrap.setAttribute('aria-label', '6-digit verification code');
  wrap.innerHTML = [1, 2, 3, 4, 5, 6].map(n =>
    `<input type="text" id="${id}-${n}" inputmode="numeric" pattern="[0-9]" maxlength="6" required aria-label="Digit ${n}"${n === 1 ? ' autocomplete="one-time-code"' : ' autocomplete="off"'}>`).join('');
  hidden.insertAdjacentElement('afterend', wrap);
  const boxes = otpBoxesFor(id);
  boxes.forEach((box, i) => {
    box.addEventListener('input', () => {
      if (box.value.length > 1) { const v = box.value; box.value = ''; fillOtpFrom(id, i, v); return; }
      box.value = box.value.replace(/\D/g, '');
      syncOtp(id);
      if (box.value && boxes[i + 1]) boxes[i + 1].focus();
    });
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Backspace' && !box.value && boxes[i - 1]) { boxes[i - 1].value = ''; syncOtp(id); boxes[i - 1].focus(); e.preventDefault(); }
      else if (e.key === 'ArrowLeft' && boxes[i - 1]) { boxes[i - 1].focus(); e.preventDefault(); }
      else if (e.key === 'ArrowRight' && boxes[i + 1]) { boxes[i + 1].focus(); e.preventDefault(); }
    });
    box.addEventListener('paste', (e) => {
      e.preventDefault();
      fillOtpFrom(id, i, (e.clipboardData || window.clipboardData).getData('text'));
    });
    box.addEventListener('focus', () => box.select());
  });
});

/* -------------------- RESEND COOLDOWN -------------------- */
// Supabase only sends one code per email per 60 seconds, so the button waits that long too.
const RESEND_COOLDOWN_S = 60;
const resendTimers = {};
function startResendCooldown(btnId){
  const btn = document.getElementById(btnId);
  if (!btn) return;
  clearInterval(resendTimers[btnId]);
  let left = RESEND_COOLDOWN_S;
  const tick = () => {
    if (left <= 0) {
      clearInterval(resendTimers[btnId]);
      btn.disabled = false;
      btn.textContent = btn.dataset.idle || 'Resend verification code';
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Resend code in ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
    left--;
  };
  tick();
  resendTimers[btnId] = setInterval(tick, 1000);
}

/* -------------------- PASSWORD STRENGTH + MATCH CHECKS (register) -------------------- */
function passwordScore(pw){
  if (!pw) return 0;
  if (pw.length < 8) return 1;
  let kinds = 0;
  if (/[a-z]/.test(pw)) kinds++;
  if (/[A-Z]/.test(pw)) kinds++;
  if (/[0-9]/.test(pw)) kinds++;
  if (/[^A-Za-z0-9]/.test(pw)) kinds++;
  return (pw.length >= 12 && kinds >= 2) || kinds >= 3 ? 3 : 2;
}
function updatePasswordChecks(){
  const pw = document.getElementById('regPassword').value;
  const confirm = document.getElementById('regPasswordConfirm').value;
  const score = passwordScore(pw);
  const meter = document.getElementById('pwMeter');
  const lbl = document.getElementById('pwMeterLbl');
  meter.classList.toggle('hidden', !pw);
  meter.dataset.score = score;
  lbl.dataset.score = score;
  lbl.textContent = pw ? ['', 'Too short', 'Okay password', 'Strong password'][score] : '';
  const len = document.getElementById('pwCheckLen');
  const match = document.getElementById('pwCheckMatch');
  len.className = pw.length >= 8 ? 'ok' : '';
  match.className = !confirm ? '' : confirm === pw ? 'ok' : 'bad';
  match.textContent = confirm && confirm !== pw ? 'Passwords don’t match yet' : 'Passwords match';
}
['regPassword', 'regPasswordConfirm'].forEach(id =>
  document.getElementById(id).addEventListener('input', updatePasswordChecks));

/* -------------------- view helpers -------------------- */
// Held in memory only between the register form and the OTP check — never stored.
let pendingRegistration = null;

function isPendingRegistration(clientRow){
  return !clientRow || (clientRow['Full Name'] || '').indexOf('PENDING::') === 0;
}

// Students are not Supabase Auth users: the portal session is an opaque token from
// student_login / student_register / student_session_from_oauth / student_reset_password.
const SESSION_KEY = 'gps_session_token';
const SCHED_PROMPTED_KEY = 'gps_sched_prompted'; // schedule modal already auto-opened (or skipped) this login
function setSession(token){ sessionStorage.setItem(SESSION_KEY, token); }
function getSession(){ return sessionStorage.getItem(SESSION_KEY); }
function clearSession(){
  sessionStorage.removeItem(SESSION_KEY);
  sessionStorage.removeItem(SCHED_PROMPTED_KEY);
  sessionStorage.removeItem('gps_pkg_prompted');
}
function firstRow(data){ return Array.isArray(data) ? data[0] : data; }

const ERROR_TEXT = {
  invalid_session: 'Your session has expired. Please log in again.',
  username_taken: 'That username is already taken. Please choose another.',
  invalid_username: 'Usernames must be 3–24 characters using only letters, numbers, dots or underscores.',
  weak_password: 'Password must be 8 to 72 characters.',
  too_many_attempts: 'Too many failed attempts. Please wait 15 minutes and try again.',
  recent_signin_required: 'Your verification expired. Please request a new code and try again.',
  not_authorized: 'That code was not sent to the email on this account. Please request a new code.',
  no_account: 'No student account uses that email. Please register first.',
  last_name_required: 'Please enter Last Name.',
  first_name_required: 'Please enter First Name.',
  gender_required: 'Please select your Gender.',
  school_required: 'Please select your School.',
  school_not_allowed: 'That school is not open for online registration yet. Please pick a school from the list, or contact the studio.',
  strand_required: 'Please select your Strand.',
  grade_required: 'Please select your Grade Level.',
  contact_required: 'Please enter Contact Number.',
  invalid_full_name: 'Please check your name details.',
  school_locked: 'You already have a pictorial booking, so your school can’t be changed here. Please contact the studio.',
  slot_full: 'That time slot just filled up. Please pick another time.',
  hmu_conflict: 'That time clashes with your Hair & Makeup. Your pictorial must be on the same day and start when your Hair & Makeup ends or later. To move to another day, change or cancel your Hair & Makeup first.',
  already_booked: 'You already have a pictorial schedule.',
  already_completed: 'Your pictorial is already done, so you can’t book another schedule. Please contact the studio if you need a retake.',
  wrong_school: 'That slot is for a different school.',
  slot_unavailable: 'That time slot is no longer available. Please pick another time.',
  booking_closed: 'Pictorial booking is currently closed for your school.',
  rebook_not_allowed: 'You missed your pictorial schedule. Please message the studio so they can allow you to pick a new one.',
  slot_not_found: 'That time slot no longer exists. Please pick another time.',
  past_cutoff: 'It is too close to your pictorial schedule to change it online. Please contact the studio.',
  changes_locked: 'Your pictorial schedule is final. Changes are no longer allowed online. Please contact the studio if you need help.',
  booking_started: 'Your pictorial schedule has already started, so it can’t be changed online. Please contact the studio.',
  same_slot: 'That is already your schedule. Pick a different date or time.',
  request_pending: 'You already have a pending request. Please wait for the studio to respond.',
  no_active_booking: 'You don’t have an active pictorial booking.',
  preferred_slot_required: 'Please pick your preferred new schedule.',
};
function errText(error, fallback){
  const m = (error && error.message) || '';
  return ERROR_TEXT[m] || m || fallback || 'Something went wrong. Please try again.';
}

// Every student RPC goes through here so an expired/revoked token always lands back on login.
async function rpc(name, args){
  const res = await sb.rpc(name, args);
  if (res.error && res.error.message === 'invalid_session') {
    res.error.handled = true;
    expireSession(ERROR_TEXT.invalid_session);
  }
  return res;
}
// Shows an RPC error in an alert box unless rpc() already sent the student to login.
function rpcFail(alertId, error, fallback){
  if (error && error.handled) return;
  alertBox(alertId, escapeHtml(errText(error, fallback)), 'error');
}

function expireSession(message){
  clearSession();
  // Main website: an expired session goes back to the home page, where Student Login opens the modal.
  if (ON_MAIN_SITE) { window.location.assign('/'); return; }
  closeSchedule();
  if (document.getElementById('pkgModal')) document.getElementById('pkgModal').classList.add('hidden');
  currentUser = null;
  currentProfile = null;
  bookingState = null;
  pkgState = null;
  showView('login');
  if (message) alertBox('loginAlert', message, 'error');
  else clearAlert('loginAlert');
}

const els = {
  authShell: document.getElementById('authShell'),
  dashboard: document.getElementById('dashboard'),
  step2Shell: document.getElementById('step2Shell'),
  login: document.getElementById('view-login'),
  register: document.getElementById('view-register'),
  verify: document.getElementById('view-verify'),
  forgot: document.getElementById('view-forgot'),
  reset: document.getElementById('view-reset'),
  stepAccount: document.getElementById('stepAccount'),
  stepVerify: document.getElementById('stepVerify'),
  stepPortal: document.getElementById('stepPortal'),
};

// On gradprostudios.com the portal is served at /login, /register and /dashboard. Keep the address bar
// on the right one: /register while filling in the details, /dashboard once signed in, /login otherwise.
// Other addresses (register.gradprostudios.com/) are left alone.
const ON_MAIN_SITE = /^\/(login|register|dashboard)\/?$/.test(window.location.pathname);
function syncPortalPath(page){
  if (!ON_MAIN_SITE) return;
  const want = '/' + page;
  if (window.location.pathname !== want) history.replaceState(null, '', want + window.location.search + window.location.hash);
}

// gradprostudios.com/register: the details form (Step 2) shows as a modal over the main website,
// which loads behind it in a frame that cannot be clicked or focused.
function setRegisterModal(on){
  if (!ON_MAIN_SITE) return;
  document.body.classList.toggle('reg-modal', on);
  let frame = document.getElementById('regBackdrop');
  // Leaving the details form (dashboard, login): remove the home page frame so it never covers the portal
  if (!on) { if (frame) frame.remove(); return; }
  if (!frame) {
    frame = document.createElement('iframe');
    frame.id = 'regBackdrop';
    frame.className = 'reg-backdrop';
    frame.src = '/';
    frame.title = 'Grad Pro Studios website';
    frame.tabIndex = -1;
    frame.setAttribute('aria-hidden', 'true');
    frame.setAttribute('inert', '');
    document.body.prepend(frame);
  }
}

// Removes the loading spinner index.html shows on the main website, once a screen is ready.
function routeReady(){ document.documentElement.classList.remove('route-loading'); }

function showView(name){
  routeReady();
  syncPortalPath(name === 'step2' ? 'register' : 'login');
  setRegisterModal(name === 'step2');
  if (name === 'step2') {
    els.authShell.classList.add('hidden');
    els.dashboard.style.display = 'none';
    els.step2Shell.classList.remove('hidden');
    return;
  }
  els.step2Shell.classList.add('hidden');

  [els.login, els.register, els.verify, els.forgot, els.reset].forEach(v => v.classList.add('hidden'));
  els.authShell.classList.remove('hidden');
  els.dashboard.style.display = 'none';

  els.stepAccount.classList.remove('active','done');
  els.stepVerify.classList.remove('active','done');
  els.stepPortal.classList.remove('active','done');

  if (name === 'login' || name === 'register' || name === 'forgot' || name === 'reset') {
    els.stepAccount.classList.add('active');
  }
  if (name === 'verify') {
    els.stepAccount.classList.add('done');
    els.stepVerify.classList.add('active');
  }
  document.getElementById('view-' + name).classList.remove('hidden');
}

function showDashboard(){
  routeReady();
  syncPortalPath('dashboard');
  setRegisterModal(false);
  els.authShell.classList.add('hidden');
  els.step2Shell.classList.add('hidden');
  els.dashboard.style.display = 'block';
  els.stepAccount.classList.add('done');
  els.stepVerify.classList.add('done');
  els.stepPortal.classList.add('active');
}

function alertBox(containerId, message, type){
  const el = document.getElementById(containerId);
  el.innerHTML = `<div class="alert alert-${type}">${message}</div>`;
}
function clearAlert(containerId){
  document.getElementById(containerId).innerHTML = '';
}

/* -------------------- PACKAGE SELECTION FROM MAIN PAGE -------------------- */
(function capturePackageFromUrl(){
  const params = new URLSearchParams(window.location.search);
  const pkgName = params.get('package');
  const pkgPrice = params.get('price');
  const pkgDate = params.get('date');
  if (pkgName && pkgPrice) {
    sessionStorage.setItem('pendingPackageName', pkgName);
    sessionStorage.setItem('pendingPackagePrice', pkgPrice);
  }
  if (pkgDate) {
    sessionStorage.setItem('pendingPreferredDate', pkgDate);
  }
})();

function showSelectedPackageBanner(){
  const pkgName = sessionStorage.getItem('pendingPackageName');
  const pkgPrice = sessionStorage.getItem('pendingPackagePrice');
  const pkgDate = sessionStorage.getItem('pendingPreferredDate');
  const banner = document.getElementById('selectedPackageBanner');
  if (!banner) return;
  if (pkgName && pkgPrice) {
    let text = `${pkgName} — ₱${Number(pkgPrice).toLocaleString()}`;
    if (pkgDate) {
      const formatted = new Date(pkgDate + 'T00:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
      text += ` · Preferred date: ${formatted}`;
    }
    document.getElementById('selectedPackageText').textContent = text;
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }
}
showSelectedPackageBanner();

/* -------------------- nav links between login/register/forgot -------------------- */
document.getElementById('goToRegister').addEventListener('click', (e) => {
  e.preventDefault();
  document.getElementById('registerForm').reset();
  clearAlert('loginAlert');
  showView('register');
});
document.getElementById('goToLogin').addEventListener('click', (e) => {
  e.preventDefault(); clearAlert('registerAlert'); showView('login');
});
document.getElementById('goToForgot').addEventListener('click', (e) => {
  e.preventDefault(); clearAlert('loginAlert'); showView('forgot');
});
document.getElementById('backToLoginFromForgot').addEventListener('click', () => {
  clearAlert('forgotAlert'); showView('login');
});
document.getElementById('backToLoginFromReset').addEventListener('click', () => {
  clearAlert('resetAlert'); showView('login');
});
document.getElementById('backToLoginFromVerify').addEventListener('click', async () => {
  pendingRegistration = null;
  await sb.auth.signOut();
  clearAlert('verifyAlert');
  showView('login');
});

// "Wrong email? Change it": back to the register form with the other fields kept.
document.getElementById('changeEmailLink').addEventListener('click', async (e) => {
  e.preventDefault();
  pendingRegistration = null;
  await sb.auth.signOut();
  clearAlert('verifyAlert');
  clearOtp('otpCode');
  showView('register');
  const em = document.getElementById('regEmail');
  em.focus();
  em.select();
});

/* -------------------- REGISTER -------------------- */
document.getElementById('registerForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  clearAlert('registerAlert');

  const username = document.getElementById('regUsername').value.trim();
  const email = document.getElementById('regEmail').value.trim();
  const password = document.getElementById('regPassword').value;
  const confirm = document.getElementById('regPasswordConfirm').value;
  const agreed = document.getElementById('regConsent').checked;

  if (password !== confirm) {
    alertBox('registerAlert', 'Passwords do not match.', 'error');
    return;
  }
  if (password.length < 8) {
    alertBox('registerAlert', 'Password must be at least 8 characters.', 'error');
    return;
  }
  if (!agreed) {
    alertBox('registerAlert', 'Please tick the box to agree to the Terms &amp; Conditions and Privacy Policy before continuing.', 'error');
    return;
  }

  const captchaToken = getTurnstileToken('register');
  if (turnstileAvailable('register') && !captchaToken) {
    alertBox('registerAlert', 'Please complete the security verification below before continuing', 'error');
    return;
  }

  const btn = document.getElementById('registerSubmit');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>Creating account…';

  const { data: available, error: availError } = await sb.rpc('student_username_available', { p_username: username });
  if (availError || !available) {
    btn.disabled = false;
    btn.textContent = 'Create account';
    resetTurnstile('register');
    alertBox('registerAlert', availError ? escapeHtml(errText(availError)) : ERROR_TEXT.username_taken, 'error');
    return;
  }

  const { error: otpError } = await sb.auth.signInWithOtp({
    email,
    options: { shouldCreateUser: true, ...(captchaToken ? { captchaToken } : {}) }
  });

  resetTurnstile('register');
  btn.disabled = false;
  btn.textContent = 'Create account';

  if (otpError) {
    alertBox('registerAlert', otpError.message, 'error');
    return;
  }

  pendingRegistration = { username, password, email };

  document.getElementById('verifyEmailShown').textContent = email;
  clearOtp('otpCode');
  showView('verify');
  startResendCooldown('resendBtn');
  focusOtp('otpCode');
});

/* -------------------- LOGIN -------------------- */
document.getElementById('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  clearAlert('loginAlert');

  const identifier = document.getElementById('loginEmail').value.trim();
  const password = document.getElementById('loginPassword').value;

  const captchaToken = getTurnstileToken('login');
  if (turnstileAvailable('login') && !captchaToken) {
    alertBox('loginAlert', 'Please complete the security verification below before continuing', 'error');
    return;
  }

  const btn = document.getElementById('loginSubmit');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>Logging in…';

  const { data, error } = await sb.rpc('student_login', { p_identifier: identifier, p_password: password });

  resetTurnstile('login');
  btn.disabled = false;
  btn.textContent = 'Log in';

  if (error) { rpcFail('loginAlert', error); return; }
  const session = firstRow(data);
  if (!session || !session.session_token) {
    alertBox('loginAlert', 'Invalid username/email or password.', 'error');
    return;
  }

  document.getElementById('loginPassword').value = '';
  setSession(session.session_token);
  await enterPortal();
});

// Loads the profile for the stored session token and routes to Step 2 or the dashboard.
async function enterPortal(){
  const token = getSession();
  if (!token) { showView('login'); return null; }
  const { data: profile, error } = await rpc('student_get_profile', { p_token: token });
  if (error) {
    if (!error.handled) expireSession(errText(error, 'Could not load your account. Please log in again.'));
    return null;
  }
  if (!profile) { expireSession('Account not found.'); return null; }
  if (isPendingRegistration(profile)) await showStep2(profile);
  else await loadDashboard(profile);
  return profile;
}

/* -------------------- SOCIAL LOGIN / CONNECT (Google, Facebook) -------------------- */
const OAUTH_KEY = 'gps_oauth';
// Facebook is switched off: without Meta Business Verification only app testers can log in.
// Set ENABLE_FACEBOOK to true to bring back the Facebook buttons and the Connect row.
const ENABLE_FACEBOOK = false;
const SOCIAL_PROVIDERS = ENABLE_FACEBOOK ? { google: 'Google', facebook: 'Facebook' } : { google: 'Google' };
if (ENABLE_FACEBOOK) document.querySelectorAll('[data-fb]').forEach(el => { el.hidden = false; });

function startOAuth(state){
  sessionStorage.setItem(OAUTH_KEY, JSON.stringify(state));
  return sb.auth.signInWithOAuth({
    provider: state.provider,
    options: { redirectTo: window.location.origin + window.location.pathname }
  });
}

function socialErr(error){
  const m = (error && error.message) || '';
  // Google-created accounts have no usable password until one is set through Forgot password.
  if (/invalid[_ ]credentials/i.test(m)) return 'Incorrect password. If you signed up with Google and never set a password, use “Forgot password” on the login page to set one first.';
  if (/already linked/i.test(m)) return 'That account is already connected to a different student account.';
  if (/link expired/i.test(m)) return 'The connection request expired. Please try again.';
  return m || 'Something went wrong. Please try again.';
}

function wireLoginSocial(btnId, provider, alertId){
  document.getElementById(btnId).addEventListener('click', async () => {
    clearAlert(alertId);
    const { error } = await startOAuth({ mode: 'login', provider });
    if (error) { sessionStorage.removeItem(OAUTH_KEY); alertBox(alertId, error.message, 'error'); }
  });
}
wireLoginSocial('loginGoogle', 'google', 'loginAlert');
wireLoginSocial('loginFacebook', 'facebook', 'loginAlert');
wireLoginSocial('regGoogle', 'google', 'registerAlert');
wireLoginSocial('regFacebook', 'facebook', 'registerAlert');

function socialAuthErr(error, label){
  const m = (error && error.message) || '';
  if (/no email/i.test(m)) return `This ${label} account doesn't share an email address, so we can't create your account. Please sign up with your email instead.`;
  return m || 'Something went wrong. Please try again.';
}

async function renderSocialList(){
  const box = document.getElementById('socialList');
  if (!box || !currentUser) return;
  const { data } = await rpc('student_list_social_links', { p_token: getSession() });
  const linked = data || [];
  box.innerHTML = Object.entries(SOCIAL_PROVIDERS).map(([key, label]) => {
    const on = linked.includes(key);
    return `<div class="social-conn"><span>${label} — ${on ? 'Connected' : 'Not connected'}</span><button type="button" class="btn-ghost btn-inline" data-social="${key}" data-on="${on}">${on ? 'Disconnect' : 'Connect'}</button></div>`;
  }).join('');
}

document.getElementById('socialList').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-social]');
  if (!btn) return;
  clearAlert('socialAlert');
  const provider = btn.dataset.social;
  const label = SOCIAL_PROVIDERS[provider];
  const pw = document.getElementById('socialPw').value;
  if (!pw) { alertBox('socialAlert', 'Enter your password first to confirm.', 'error'); return; }

  if (btn.dataset.on === 'true') {
    const { error } = await rpc('student_unlink_social', { p_token: getSession(), p_password: pw, p_provider: provider });
    if (error) { if (!error.handled) alertBox('socialAlert', socialErr(error), 'error'); return; }
    document.getElementById('socialPw').value = '';
    alertBox('socialAlert', `${label} disconnected.`, 'success');
    renderSocialList();
    return;
  }

  const { data: token, error } = await rpc('student_create_link_token', { p_token: getSession(), p_password: pw });
  if (error) { if (!error.handled) alertBox('socialAlert', socialErr(error), 'error'); return; }
  document.getElementById('socialPw').value = '';
  const res = await startOAuth({ mode: 'link', provider, token });
  if (res.error) { sessionStorage.removeItem(OAUTH_KEY); alertBox('socialAlert', res.error.message, 'error'); }
});

// Runs once after Google/Facebook redirects back to this page.
async function handleOAuthReturn(st){
  history.replaceState(null, '', window.location.pathname);
  const label = SOCIAL_PROVIDERS[st.provider] || st.provider;
  const { data: { session } } = await sb.auth.getSession();
  if (!session) {
    // Main website: cancelled Google sign-in just goes back to the home page.
    if (ON_MAIN_SITE) { window.location.replace('/'); return; }
    showView('login');
    alertBox('loginAlert', 'Sign-in was cancelled or failed. Please try again.', 'error');
    return;
  }

  if (st.mode === 'link') {
    // Must run while the Google auth session exists; the link token proves which student asked.
    const { error } = await sb.rpc('student_link_social', { p_link_token: st.token, p_provider: st.provider });
    await sb.auth.signOut();
    const profile = await enterPortal();
    if (profile) alertBox('socialAlert', error ? socialErr(error) : `${label} connected.`, error ? 'error' : 'success');
    return;
  }

  // social_register first (creates the Clients row if needed), then mint the portal
  // session while the Google auth session is still fresh, then drop the auth session.
  const { data: reg, error: regError } = await sb.rpc('social_register', { p_provider: st.provider });
  const info = firstRow(reg); // test returns a one-row array, live returns {username, is_new}
  let sessionRes = null;
  if (!regError && info && info.username) {
    sessionRes = await sb.rpc('student_session_from_oauth');
  }
  await sb.auth.signOut();
  if (regError || !info || !info.username) {
    showView('login');
    alertBox('loginAlert', socialAuthErr(regError, label), 'error');
    return;
  }
  const portal = sessionRes && firstRow(sessionRes.data);
  if (!portal || !portal.session_token) {
    showView('login');
    alertBox('loginAlert', escapeHtml(errText(sessionRes && sessionRes.error, 'Sign-in failed. Please try again.')), 'error');
    return;
  }
  setSession(portal.session_token);
  const profile = await enterPortal();
  if (profile && info.is_new && isPendingRegistration(profile)) {
    alertBox('step2Alert', `Signed in with ${label}. Please complete your details to finish registering.`, 'success');
  }
}

/* -------------------- VERIFY OTP CODE (signup) -------------------- */
document.getElementById('otpForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  clearAlert('verifyAlert');

  const email = document.getElementById('verifyEmailShown').textContent;
  const token = document.getElementById('otpCode').value.trim();

  const btn = document.getElementById('otpSubmit');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>Verifying…';

  const { error } = await sb.auth.verifyOtp({ email, token, type: 'email' });

  if (error) {
    btn.disabled = false;
    btn.textContent = 'Verify code';
    alertBox('verifyAlert', escapeHtml(error.message), 'error');
    return;
  }

  const reg = pendingRegistration;
  if (!reg) {
    btn.disabled = false;
    btn.textContent = 'Verify code';
    await sb.auth.signOut();
    showView('register');
    alertBox('registerAlert', 'Your registration details were cleared. Please fill in the form again.', 'error');
    return;
  }

  // The email comes from the fresh auth session; the password goes straight to the RPC.
  const { data, error: regError } = await sb.rpc('student_register', { p_username: reg.username, p_password: reg.password });
  await sb.auth.signOut();
  btn.disabled = false;
  btn.textContent = 'Verify code';

  const session = firstRow(data);
  if (regError || !session || !session.session_token) {
    pendingRegistration = null;
    showView('register');
    rpcFail('registerAlert', regError, 'Could not create your account. Please try again.');
    return;
  }

  pendingRegistration = null;
  clearOtp('otpCode');
  setSession(session.session_token);
  await enterPortal();
});

/* -------------------- RESEND VERIFICATION CODE -------------------- */
document.getElementById('resendBtn').addEventListener('click', async () => {
  clearAlert('verifyAlert');
  const email = document.getElementById('verifyEmailShown').textContent;
  const btn = document.getElementById('resendBtn');

  const captchaToken = getTurnstileToken('resend');
  if (turnstileAvailable('resend') && !captchaToken) {
    alertBox('verifyAlert', 'Please complete the security verification below before continuing', 'error');
    return;
  }

  btn.disabled = true;
  btn.textContent = 'Sending…';

  const { error } = await sb.auth.signInWithOtp({
    email,
    options: { shouldCreateUser: true, ...(captchaToken ? { captchaToken } : {}) }
  });

  resetTurnstile('resend');
  btn.disabled = false;
  btn.textContent = 'Resend verification code';

  if (error) {
    alertBox('verifyAlert', error.message, 'error');
  } else {
    alertBox('verifyAlert', 'Verification code resent. Check your inbox.', 'success');
    startResendCooldown('resendBtn');
  }
});

/* -------------------- FORGOT PASSWORD (OTP) — step 1: username or email, then send code -------------------- */
let gpsReset = { username: '', email: null };

function maskEmail(email){
  const parts = email.split('@');
  const u = parts[0];
  return (u.length <= 2 ? u[0] : u.slice(0, 2)) + '***@' + parts[1];
}
// With CAPTCHA on in Supabase, every email-code request needs the widget token for its form.
async function sendOtp(email, widgetKey){
  const captchaToken = getTurnstileToken(widgetKey);
  if (turnstileAvailable(widgetKey) && !captchaToken) return { error: { message: CAPTCHA_TEXT } };
  const res = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: true, ...(captchaToken ? { captchaToken } : {}) } });
  resetTurnstile(widgetKey);
  return res;
}

document.getElementById('forgotForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  clearAlert('forgotAlert');

  const identifier = document.getElementById('forgotIdentifier').value.trim();
  // Checked before the lookup so the captcha prompt never hints whether the account exists.
  if (turnstileAvailable('forgot') && !getTurnstileToken('forgot')) {
    alertBox('forgotAlert', CAPTCHA_TEXT, 'error');
    return;
  }
  const btn = document.getElementById('forgotSubmit');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>Sending code…';

  // One box: the RPC looks up by email if it has an "@", otherwise by username.
  const { data } = await sb.rpc('student_reset_lookup', { p_identifier: identifier });
  const rows = data || [];

  if (rows.length > 1) {
    btn.disabled = false;
    btn.textContent = 'Send code';
    alertBox('forgotAlert', 'More than one account uses that email. Please enter your username instead.', 'error');
    return;
  }

  const row = rows[0];
  gpsReset = { username: identifier, email: null };

  if (row && row.student_email) {
    const { error } = await sendOtp(row.student_email, 'forgot');
    if (error) {
      btn.disabled = false;
      btn.textContent = 'Send code';
      alertBox('forgotAlert', escapeHtml(error.message), 'error');
      return;
    }
    gpsReset = { username: row.student_username, email: row.student_email };
  }

  btn.disabled = false;
  btn.textContent = 'Send code';

  // Same message whether or not it matched, so nobody can probe which accounts exist.
  document.getElementById('resetCopy').innerHTML =
    'If <strong id="resetEmailShown">' + escapeHtml(identifier) + '</strong> matches an account, we sent a 6-digit code to its registered email' +
    (gpsReset.email ? ' (' + escapeHtml(maskEmail(gpsReset.email)) + ')' : '') +
    '. Enter it below and choose a new password.';
  clearOtp('resetOtpCode');
  showView('reset');
  startResendCooldown('resetResendBtn');
  focusOtp('resetOtpCode');
});

/* -------------------- FORGOT PASSWORD (OTP) — step 2: verify code + set new password -------------------- */
document.getElementById('resetForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  clearAlert('resetAlert');

  const token = document.getElementById('resetOtpCode').value.trim();
  const password = document.getElementById('resetPassword').value;
  const confirm = document.getElementById('resetPasswordConfirm').value;

  if (!/^\d{6}$/.test(token)) {
    alertBox('resetAlert', 'Enter the 6-digit verification code.', 'error');
    return;
  }
  if (password !== confirm) {
    alertBox('resetAlert', 'Passwords do not match.', 'error');
    return;
  }
  if (password.length < 8) {
    alertBox('resetAlert', 'Password must be at least 8 characters.', 'error');
    return;
  }
  if (!gpsReset.email) {
    alertBox('resetAlert', 'Invalid or expired code.', 'error');
    return;
  }

  const btn = document.getElementById('resetSubmit');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>Updating…';

  const { error: otpError } = await sb.auth.verifyOtp({ email: gpsReset.email, token, type: 'email' });
  if (otpError) {
    btn.disabled = false;
    btn.textContent = 'Update password';
    alertBox('resetAlert', 'Invalid or expired code.', 'error');
    return;
  }

  // Must run while the OTP auth session is fresh; returns a new portal session token.
  const { data: newToken, error: updateError } = await sb.rpc('student_reset_password', {
    p_username: gpsReset.username, p_new_password: password
  });
  await sb.auth.signOut();

  btn.disabled = false;
  btn.textContent = 'Update password';

  if (updateError || !newToken) {
    rpcFail('resetAlert', updateError, 'Could not update your password. Please try again.');
    return;
  }

  gpsReset = { username: '', email: null };
  document.getElementById('resetForm').reset();
  clearOtp('resetOtpCode');
  setSession(newToken);
  await enterPortal();
});

document.getElementById('resetResendBtn').addEventListener('click', async () => {
  clearAlert('resetAlert');
  if (!gpsReset.email) {
    alertBox('resetAlert', 'Verification code resent. Check your inbox.', 'success');
    startResendCooldown('resetResendBtn');
    return;
  }
  const btn = document.getElementById('resetResendBtn');
  btn.disabled = true;
  btn.textContent = 'Sending…';
  const { error } = await sendOtp(gpsReset.email, 'resetResend');
  btn.disabled = false;
  btn.textContent = 'Resend verification code';
  if (error) alertBox('resetAlert', error.message, 'error');
  else { alertBox('resetAlert', 'Verification code resent. Check your inbox.', 'success'); startResendCooldown('resetResendBtn'); }
});

/* -------------------- CHANGE PASSWORD (dashboard, OTP) -------------------- */
function cpEmail(){
  return (currentProfile && currentProfile['Email']) || (currentUser && currentUser.email) || '';
}
function cpReset(){
  ['cpOtp','cpNew','cpConfirm'].forEach(id => { document.getElementById(id).value = ''; });
  document.getElementById('cpStep2').classList.add('hidden');
  document.getElementById('cpStep1').classList.remove('hidden');
}
async function cpSendCode(btn, idleText){
  clearAlert('cpAlert');
  const email = cpEmail();
  if (!email) { alertBox('cpAlert', 'No email found on this account.', 'error'); return false; }
  btn.disabled = true;
  btn.textContent = 'Sending…';
  const { error } = await sendOtp(email, 'cp');
  btn.disabled = false;
  btn.textContent = idleText;
  if (error) { alertBox('cpAlert', error.message, 'error'); return false; }
  alertBox('cpAlert', 'Verification code sent to ' + escapeHtml(maskEmail(email)) + '.', 'success');
  return true;
}

document.getElementById('cpSendBtn').addEventListener('click', async (e) => {
  if (await cpSendCode(e.currentTarget, 'Send verification code')) {
    document.getElementById('cpStep1').classList.add('hidden');
    document.getElementById('cpStep2').classList.remove('hidden');
  }
});
document.getElementById('cpResendBtn').addEventListener('click', (e) => cpSendCode(e.currentTarget, 'Resend code'));
document.getElementById('cpCancelBtn').addEventListener('click', () => { clearAlert('cpAlert'); cpReset(); });

document.getElementById('cpSaveBtn').addEventListener('click', async () => {
  clearAlert('cpAlert');
  const token = document.getElementById('cpOtp').value.trim();
  const password = document.getElementById('cpNew').value;
  const confirm = document.getElementById('cpConfirm').value;

  if (!/^\d{6}$/.test(token)) { alertBox('cpAlert', 'Enter the 6-digit verification code.', 'error'); return; }
  if (password.length < 8) { alertBox('cpAlert', 'Password must be at least 8 characters.', 'error'); return; }
  if (password !== confirm) { alertBox('cpAlert', 'Passwords do not match.', 'error'); return; }

  const btn = document.getElementById('cpSaveBtn');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>Updating…';

  const { error: otpError } = await sb.auth.verifyOtp({ email: cpEmail(), token, type: 'email' });
  if (otpError) {
    btn.disabled = false;
    btn.textContent = 'Update password';
    alertBox('cpAlert', 'Invalid or expired code.', 'error');
    return;
  }

  // Resetting revokes every old session token, so swap in the new one.
  const { data: newToken, error: updateError } = await sb.rpc('student_reset_password', {
    p_username: currentProfile['Username'], p_new_password: password
  });
  await sb.auth.signOut();

  btn.disabled = false;
  btn.textContent = 'Update password';

  if (updateError || !newToken) { rpcFail('cpAlert', updateError, 'Could not update your password. Please try again.'); return; }

  setSession(newToken);
  cpReset();
  alertBox('cpAlert', 'Password updated.', 'success');
});

/* -------------------- SIGN OUT -------------------- */
// Revokes the token server-side (best effort) and clears it locally.
async function signOutStudent(message){
  const token = getSession();
  if (ON_MAIN_SITE) {
    // Main website: finish the logout first, then go to the home page (not the portal's own login page).
    clearSession();
    if (token) await sb.rpc('student_logout', { p_token: token }).then(() => {}, () => {});
    await sb.auth.signOut();
    window.location.assign('/');
    return;
  }
  if (token) sb.rpc('student_logout', { p_token: token }).then(() => {}, () => {});
  sb.auth.signOut();
  expireSession(message);
}

document.getElementById('signOutBtn').addEventListener('click', () => signOutStudent());

/* -------------------- DASHBOARD TABS (with mobile hamburger) -------------------- */
const tabsToggle = document.getElementById('tabsToggle');
const tabsList = document.getElementById('tabsList');

// The burger shows on phones and tablets (see styles.css); on laptops the list is a sidebar.
function setMenuOpen(open){
  tabsList.classList.toggle('open', open);
  tabsToggle.classList.toggle('is-open', open);
  tabsToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  tabsToggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
}

tabsToggle.addEventListener('click', () => setMenuOpen(!tabsList.classList.contains('open')));
// Tap outside the open menu or press Escape to close it.
document.addEventListener('click', (e) => {
  if (tabsList.classList.contains('open') && !tabsList.contains(e.target) && !tabsToggle.contains(e.target)) setMenuOpen(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && tabsList.classList.contains('open')) { setMenuOpen(false); tabsToggle.focus(); }
});
// Rotating a tablet or widening the window back to the sidebar layout drops the open state.
window.matchMedia('(min-width:1025px)').addEventListener('change', (e) => { if (e.matches) setMenuOpen(false); });

document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => {
    setMenuOpen(false);
    if (!tab.dataset.tab) return; // Sign out has its own handler
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById(tab.dataset.tab).classList.add('active');
    window.scrollTo({ top: 0 });
  });
});

/* -------------------- PROFILE STATE -------------------- */
let currentUser = null;
let currentProfile = null;
let profileEditMode = false;
let bookingState = null;

let DETAILS_ROWS = [];
// School (normalised) -> education level: 'college' | 'shs' | 'jhs' | 'gs'.
// Only schools that have School Settings are in here, so only those can be picked.
let SCHOOL_LEVELS = new Map();
let SCHOOLS_LOAD_FAILED = false;

async function loadLookups(){
  // Each Details column is its own lookup list (rows are unrelated across columns), so the
  // per-list sorting and null filtering happen in the distinct*() helpers below.
  // portal_schools() returns only school + education level (no prices) for schools with settings.
  const [det, lv, sc] = await Promise.all([
    sb.from('Details').select('Schools, Course, Major, Gender, College, Minor, Strand, Grade, Section')
      .order('Schools', { ascending: true, nullsFirst: false }),
    sb.rpc('portal_schools'),
    sb.from('school_courses').select('school, name, course_majors(name), course_minors(name)')
      .order('name', { ascending: true })
  ]);
  if (det.error) { console.error(det.error); DETAILS_ROWS = []; }
  else DETAILS_ROWS = det.data || [];

  // If the course tables can't be read, every school keeps the full course list.
  if (sc.error) console.error(sc.error);
  setSchoolCourses(sc.error ? [] : (sc.data || []));

  SCHOOL_LEVELS = new Map();
  SCHOOLS_LOAD_FAILED = !!lv.error;
  if (lv.error) console.error(lv.error);
  else (lv.data || []).forEach(r => {
    const k = normKey(r.school);
    if (k) SCHOOL_LEVELS.set(k, String(r.education_level || 'college').trim().toLowerCase());
  });
}

// The Details table is the list of schools; only those with School Settings can be chosen.
function distinctSchools(){
  const seen = new Set();
  return DETAILS_ROWS.map(r => (r['Schools'] || '').trim())
    .filter(v => v && SCHOOL_LEVELS.has(normKey(v)) && !seen.has(v.toLowerCase()) && seen.add(v.toLowerCase()))
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}
function distinctColleges(){
  const seen = new Set();
  return DETAILS_ROWS.map(r => (r['College'] || '').trim())
    .filter(v => v && !seen.has(v.toLowerCase()) && seen.add(v.toLowerCase()))
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}
// Old desktop builds stored strands/sections/grades/schools in the Course
// column with a prefix ("STRAND:STEM 1"). The data is cleaned now, but a
// PC that hasn't updated yet could still add one — never show those.
const PLACEHOLDER_COURSE = /^(STRAND|SECTION|GRADE|SCHOOL):/i;

function distinctCourses(){
  const seen = new Set();
  return DETAILS_ROWS.map(r => (r['Course'] || '').trim())
    .filter(v => v && !PLACEHOLDER_COURSE.test(v))
    .filter(v => !seen.has(v.toLowerCase()) && seen.add(v.toLowerCase()))
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}
function distinctMajors(){
  const seen = new Set();
  return DETAILS_ROWS.map(r => (r['Major'] || '').trim())
    .filter(v => v && !seen.has(v.toLowerCase()) && seen.add(v.toLowerCase()))
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}
// Some Minor values were saved with stray spaces or line breaks ("Media and \r\nPhilosophy"):
// shown and saved with single spaces.
function distinctMinors(){
  const seen = new Set();
  return DETAILS_ROWS.map(r => String(r['Minor'] || '').replace(/\s+/g, ' ').trim())
    .filter(v => v && !seen.has(v.toLowerCase()) && seen.add(v.toLowerCase()))
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

// ================================================================
//  ATENEO DE DAVAO UNIVERSITY: MINOR
//  Shown and required only for AdDU + Bachelor of Arts in Interdisciplinary Studies.
//  When hidden it is cleared and saved as '' so nothing lingers after a school/course change.
// ================================================================
const ADDU_SCHOOL = 'ateneo de davao university';
const ADDU_MINOR_COURSE = 'bachelor of arts in interdisciplinary studies';
const normKey = (v) => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase();
function isAdduSchool(v){ return normKey(v) === ADDU_SCHOOL; }
// Schools that don't ask for a College (the box is hidden and saved as '').
const NO_COLLEGE_SCHOOLS = ['san pedro college'];
function asksCollege(school){ return !NO_COLLEGE_SCHOOLS.includes(normKey(school)); }

// ================================================================
//  COURSES PER SCHOOL (tables school_courses, course_majors, course_minors)
//  A school with courses there shows only its own courses, and each course only its own
//  majors / minors. Schools with none keep the full lists from the Details table.
// ================================================================
// normalised school -> Map(normalised course -> { name, majors, minors })
let SCHOOL_COURSE_MAP = new Map();
const sortNames = (list) => (list || []).map(x => String(x.name || '').replace(/\s+/g, ' ').trim()).filter(Boolean)
  .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
function setSchoolCourses(rows){
  SCHOOL_COURSE_MAP = new Map();
  rows.forEach(r => {
    const school = normKey(r.school), name = String(r.name || '').replace(/\s+/g, ' ').trim();
    if (!school || !name) return;
    if (!SCHOOL_COURSE_MAP.has(school)) SCHOOL_COURSE_MAP.set(school, new Map());
    SCHOOL_COURSE_MAP.get(school).set(normKey(name), {
      name, majors: sortNames(r.course_majors), minors: sortNames(r.course_minors),
    });
  });
}
// School of the form with this prefix ('s2' or 'edit_'); a locked school has no input, so the saved one is used.
function schoolOf(prefix){
  const el = document.getElementById(prefix + 'School');
  return el ? el.value : (currentProfile && currentProfile['School']);
}
// This school's own course list (Map), or null when the school is not listed (or not a college).
function schoolCourses(prefix){
  if (currentLevel(prefix) !== 'college') return null;
  return SCHOOL_COURSE_MAP.get(normKey(schoolOf(prefix))) || null;
}
// The picked course in a listed school ({ name, majors, minors }), or null.
function pickedCourse(prefix){
  const list = schoolCourses(prefix);
  const el = document.getElementById(prefix + 'Course');
  return list ? (list.get(normKey(el && el.value)) || null) : null;
}
// Is the Major box shown? Listed school: only when the picked course has majors. Otherwise always.
function majorShown(prefix){
  if (currentLevel(prefix) !== 'college' || !schoolCourses(prefix)) return true;
  const c = pickedCourse(prefix);
  return !!(c && c.majors.length);
}
// Shows / hides the Major box. After a change (not on first load) a major that no longer fits is cleared.
function syncMajorField(prefix, init){
  const input = document.getElementById(prefix + 'Major');
  const box = input && input.closest('.field, .profile-field');
  if (!box) return;
  const shown = majorShown(prefix);
  box.classList.toggle('hidden', !shown);
  if (init || !input.value) return;
  const pool = levelPool(prefix, 'major');
  if (!shown || !pool.some(v => normKey(v) === normKey(input.value))) input.value = '';
}

// Does the Minor apply for the form with this prefix ('s2' or 'edit_')? Listed school: the picked
// course has minors. Otherwise only AdDU + Bachelor of Arts in Interdisciplinary Studies.
function adduState(prefix){
  if (schoolCourses(prefix)) {
    const c = pickedCourse(prefix);
    return { minor: !!(c && c.minors.length) };
  }
  const courseEl = document.getElementById(prefix + 'Course');
  return { minor: isAdduSchool(schoolOf(prefix)) && currentLevel(prefix) === 'college' && normKey(courseEl && courseEl.value) === ADDU_MINOR_COURSE };
}
// Minor suggestions: the picked course's own minors in a listed school, otherwise every minor.
function minorPool(prefix){
  const c = pickedCourse(prefix);
  return c && c.minors.length ? c.minors : distinctMinors();
}

function syncAdduFields(prefix, init){
  syncMajorField(prefix, init);
  const on = adduState(prefix).minor;
  const box = document.getElementById(prefix + 'MinorBox');
  if (!box) return;
  box.classList.toggle('open', on);
  box.setAttribute('aria-hidden', on ? 'false' : 'true');
  const input = document.getElementById(prefix + 'Minor');
  if (!on && input && input.value) { input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); }
}

function wireAdduFields(prefix, alertId){
  setupTypeahead(prefix + 'Minor', prefix + 'MinorList', () => minorPool(prefix), {
    onInvalid: (why) => { if (why === 'nomatch') alertBox(alertId, 'Please pick a Minor from the suggestions.', 'error'); }
  });
  ['School', 'Course'].forEach(f => {
    const el = document.getElementById(prefix + f);
    if (!el) return;
    el.addEventListener('input', () => syncAdduFields(prefix));
    el.addEventListener('change', () => syncAdduFields(prefix));
    el.addEventListener('blur', () => setTimeout(() => syncAdduFields(prefix), 200)); // after the type-ahead settles the value
  });
  syncAdduFields(prefix, true);
}

// Value to save; when the field is not shown it saves as ''.
function adduValues(prefix){
  const shown = adduState(prefix).minor;
  const el = document.getElementById(prefix + 'Minor');
  return { minor: shown && el ? el.value.replace(/\s+/g, ' ').trim() : '', minorRequired: shown };
}

// ================================================================
//  EDUCATION LEVEL (from School Settings)
//  college : College / Course / Major (+ Minor for AdDU)
//  shs     : Strand / Section          (saved in Strand + Section)
//  jhs, gs : Grade Level / Section     (saved in Grade + Section)
//  Same rules as the desktop registration. The Course + Major boxes are reused for the
//  Strand/Grade + Section, and are cleared whenever the level changes.
// ================================================================
const LEVEL_UI = {
  college: { course: 'Course',      major: 'Major',   req: false, cph: 'Type to search your course',      mph: 'Type to search (leave blank if none)' },
  shs:     { course: 'Strand',      major: 'Section', req: true,  cph: 'Type to search your strand',      mph: 'Type to search your section (leave blank if none)' },
  jhs:     { course: 'Grade Level', major: 'Section', req: true,  cph: 'Type to search your grade level', mph: 'Type to search your section (leave blank if none)' },
  gs:      { course: 'Grade Level', major: 'Section', req: true,  cph: 'Type to search your grade level', mph: 'Type to search your section (leave blank if none)' },
};

// Existing records of a school with no settings (registered before this rule): read the level from the data.
function inferLevel(p){
  if (p && String(p['Strand'] || '').trim()) return 'shs';
  if (p && String(p['Grade'] || '').trim()) return 'jhs';
  return 'college';
}
// Level of a school name, or null when it is not a listed school.
function levelOf(school){
  const k = normKey(school);
  if (!k) return null;
  if (SCHOOL_LEVELS.has(k)) return SCHOOL_LEVELS.get(k);
  if (currentProfile && normKey(currentProfile['School']) === k) return inferLevel(currentProfile); // unchanged saved school
  return null;
}
// Level for the form with this prefix ('s2' or 'edit_'); a locked school has no input, so the saved one is used.
function currentLevel(prefix){
  const el = document.getElementById(prefix + 'School');
  return levelOf(el ? el.value : (currentProfile && currentProfile['School']));
}

function distinctUnique(col){
  const seen = new Set();
  return DETAILS_ROWS.map(r => String(r[col] || '').replace(/\s+/g, ' ').trim())
    .filter(v => v && !seen.has(v.toLowerCase()) && seen.add(v.toLowerCase()));
}
function distinctStrands(){
  return distinctUnique('Strand').sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}
function distinctSections(){
  return distinctUnique('Section').sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
}
// Grade School and Junior High show the same list: Kindergarten, then Grade 1-10.
// BED / IBED schools have Kinder, Grade 6 and Grade 10 classes under one school, so the list
// is not split by level. Grade 11-12 belong to Senior High (Strand), so they are left out.
function distinctGrades(level){
  const all = distinctUnique('Grade');
  const num = (g) => { const n = parseInt(String(g).replace(/grade/i, '').trim(), 10); return isNaN(n) ? null : n; };
  const kinder = all.filter(g => /^kinder/i.test(g));
  const nums = all.filter(g => { const n = num(g); return n !== null && n >= 1 && n <= 10; }).sort((a, b) => num(a) - num(b));
  return kinder.concat(nums);
}
// What the Course / Major boxes of this form should suggest right now.
function levelPool(prefix, kind){
  const lvl = currentLevel(prefix) || 'college';
  if (kind === 'course') {
    if (lvl === 'shs') return distinctStrands();
    if (lvl === 'jhs' || lvl === 'gs') return distinctGrades(lvl);
    const own = schoolCourses(prefix);
    return own ? [...own.values()].map(c => c.name) : distinctCourses();
  }
  if (lvl !== 'college') return distinctSections();
  if (schoolCourses(prefix)) { const c = pickedCourse(prefix); return c ? c.majors : []; }
  return distinctMajors();
}
function levelLabel(prefix, kind){
  const L = LEVEL_UI[currentLevel(prefix) || 'college'];
  return kind === 'course' ? L.course : L.major;
}

// Values to save, by level. Boxes that do not belong to the level are saved as ''.
function levelValues(prefix){
  const lvl = currentLevel(prefix) || 'college';
  const g = (id) => { const el = document.getElementById(prefix + id); return el ? el.value.trim() : ''; };
  const out = { level: lvl, prefix, College: '', Course: '', Major: '', Strand: '', Section: '', Grade: '' };
  if (lvl === 'shs') { out.Strand = g('Course'); out.Section = g('Major'); }
  else if (lvl === 'jhs' || lvl === 'gs') { out.Grade = g('Course'); out.Section = g('Major'); }
  else { out.College = asksCollege(schoolOf(prefix)) ? g('College') : ''; out.Course = g('Course'); out.Major = majorShown(prefix) ? g('Major') : ''; }
  return out;
}
// Strand / Grade Level are required for their levels; a school with its own course list needs one
// of its courses (and a major from that course, if one is given). Returns an error message or ''.
function levelError(lv){
  if (lv.level === 'shs' && !lv.Strand) return 'Please select your Strand.';
  if ((lv.level === 'jhs' || lv.level === 'gs') && !lv.Grade) return 'Please select your Grade Level.';
  if (lv.level === 'college' && lv.prefix && schoolCourses(lv.prefix)) {
    const c = pickedCourse(lv.prefix);
    if (!c) return 'Please pick your Course from the list.';
    if (lv.Major && !c.majors.some(m => normKey(m) === normKey(lv.Major))) return 'Please pick your Major from the list, or leave it blank.';
  }
  return '';
}

// Labels, placeholders and which boxes show for a level.
function applyLevelUI(prefix, lvl){
  const L = LEVEL_UI[lvl] || LEVEL_UI.college;
  const star = L.req ? '<span class="req-star">*</span>' : '';
  const cl = document.getElementById(prefix + 'CourseLbl');
  const ml = document.getElementById(prefix + 'MajorLbl');
  if (cl) cl.innerHTML = L.course + star;
  if (ml) ml.textContent = L.major;
  const ci = document.getElementById(prefix + 'Course');
  const mi = document.getElementById(prefix + 'Major');
  if (ci) ci.placeholder = L.cph;
  if (mi) mi.placeholder = L.mph;
  const wrap = document.getElementById(prefix + 'CollegeWrap');
  if (wrap) wrap.classList.toggle('hidden', lvl !== 'college' || !asksCollege(schoolOf(prefix)));
}

// Called whenever the School box changes. School first: on the registration screen nothing else
// shows (and Next stays off) until a listed school is chosen.
function syncLevelFields(prefix, init){
  const lvl = currentLevel(prefix);
  const holder = document.getElementById(prefix + 'School') || document.getElementById(prefix + 'Course');
  if (lvl && holder) {
    const last = holder.dataset.lvl || '';
    if (!init && last && last !== lvl) {
      ['College', 'Course', 'Major', 'Minor'].forEach(f => {
        const el = document.getElementById(prefix + f);
        if (el) el.value = '';
      });
    }
    holder.dataset.lvl = lvl;
    applyLevelUI(prefix, lvl);
  }
  if (prefix === 's2') {
    const rest = document.getElementById('s2Rest');
    const next = document.getElementById('step2Submit');
    if (rest) rest.classList.toggle('hidden', !lvl);
    if (next) next.disabled = !lvl;
  }
  syncAdduFields(prefix, init);
}

function wireLevelFields(prefix){
  const el = document.getElementById(prefix + 'School');
  if (el) {
    el.addEventListener('input', () => syncLevelFields(prefix));
    el.addEventListener('change', () => syncLevelFields(prefix));
    el.addEventListener('blur', () => setTimeout(() => syncLevelFields(prefix), 200)); // after the type-ahead settles the value
  }
  syncLevelFields(prefix, true);
}

// ================================================================
//  TYPE-AHEAD
// ================================================================
function setupTypeahead(inputId, listId, getPool, opts){
  opts = opts || {};
  const input = document.getElementById(inputId);
  const list = document.getElementById(listId);
  if (!input || !list) return;
  input.dataset.suggest = '1'; // phones: keep room for the suggestion list above the keyboard

  let items = [];
  let activeIndex = -1;

  function render(matches){
    items = matches;
    activeIndex = -1;
    if (!matches.length) { list.classList.remove('visible'); list.innerHTML = ''; return; }
    list.innerHTML = matches.map((m, i) =>
      `<div class="suggest-item" data-i="${i}">${escapeHtml(m)}</div>`).join('');
    list.classList.add('visible');
  }

  function highlight(i){
    activeIndex = i;
    Array.from(list.children).forEach((el, idx) => el.classList.toggle('active', idx === i));
    const el = list.children[i];
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
  }

  function pick(value){
    input.value = value;
    list.classList.remove('visible');
    list.innerHTML = '';
    input.dispatchEvent(new Event('change', { bubbles: true }));
    if (opts.onPick) opts.onPick(value);
  }

  input.addEventListener('input', () => {
    const typed = input.value.trim();
    if (!typed) { list.classList.remove('visible'); list.innerHTML = ''; return; }
    const pool = getPool();
    render(pool.filter(v => v.toLowerCase().indexOf(typed.toLowerCase()) >= 0));
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown'){
      if (!items.length) return;
      e.preventDefault();
      highlight(Math.min(activeIndex + 1, items.length - 1));
    } else if (e.key === 'ArrowUp'){
      if (!items.length) return;
      e.preventDefault();
      highlight(Math.max(activeIndex - 1, 0));
    } else if (e.key === 'Enter'){
      if (list.classList.contains('visible') && items.length){
        e.preventDefault();
        pick(items[activeIndex >= 0 ? activeIndex : 0]);
      }
    } else if (e.key === 'Tab'){
      if (list.classList.contains('visible') && items.length){
        pick(items[activeIndex >= 0 ? activeIndex : 0]);
      }
    } else if (e.key === 'Escape'){
      list.classList.remove('visible');
    }
  });

  list.addEventListener('mousedown', (e) => {
    const el = e.target.closest('.suggest-item');
    if (!el) return;
    e.preventDefault();
    pick(items[Number(el.dataset.i)]);
  });

  input.addEventListener('blur', () => {
    setTimeout(() => {
      list.classList.remove('visible');
      const typed = input.value.trim();
      const pool = getPool();
      if (!typed){
        if (opts.required && opts.onInvalid) opts.onInvalid('empty');
        return;
      }
      const validMatch = pool.find(v => v.toLowerCase() === typed.toLowerCase());
      if (validMatch){
        input.value = validMatch;
      } else {
        input.value = '';
        if (opts.onInvalid) opts.onInvalid('nomatch');
      }
    }, 150);
  });
}

function optionsHtml(list, selectedVal){
  const opts = list.map(v =>
    `<option value="${escapeHtml(v)}" ${v === selectedVal ? 'selected' : ''}>${escapeHtml(v)}</option>`
  ).join('');
  return `<option value="">Select…</option>${opts}`;
}

function escapeHtml(str){
  if (str === null || str === undefined) return str;
  const div = document.createElement('div');
  div.textContent = String(str);
  return div.innerHTML;
}

// ================================================================
//  Name capitalization
//  Last Name: formal capitalization (smartName).
//  First Name: first letter of each word made capital; letters the student typed in capitals
//  stay (McDonald, MG, TG). A word typed in ALL CAPS with 4+ letters becomes Title Case.
// ================================================================
function capitalizeFirst(w){
  if (!w) return w;
  return w[0].toUpperCase() + w.slice(1);
}

function smartName(str){
  if (!str) return '';
  return lowerIfAllCaps(str).split(/\s+/).filter(Boolean).map((w, i) => {
    if (w.length <= 2) return i === 0 ? capitalizeFirst(w) : w; // "dy" -> "Dy"; keeps "de la" inside
    if (/[A-Z]/.test(w.slice(1))) return capitalizeFirst(w); // respect typed internal caps (McDonald, DiCaprio)
    if (/^mc[a-z]{3,}$/i.test(w)) return 'Mc' + capitalizeFirst(w.slice(2).toLowerCase());
    return w[0].toUpperCase() + w.slice(1).toLowerCase();
  }).join(' ');
}

// A name typed with Caps Lock on (SANTOS, DE LA CRUZ, MA. TERESA) is lowered first so it can be
// capitalized normally. Short all-caps names the student meant (MG, TG) have no 4+ letter word, so they stay.
function lowerIfAllCaps(str){
  const t = str.trim();
  return (!/[a-z]/.test(t) && /[A-Z]{4,}/.test(t)) ? t.toLowerCase() : t;
}

function firstNameCase(str){
  if (!str) return '';
  return lowerIfAllCaps(str).split(/\s+/).filter(Boolean).map(w => {
    return w.replace(/(^|[-'])([a-z])/g, (m, p, c) => p + c.toUpperCase()); // maria -> Maria, mary-ann -> Mary-Ann
  }).join(' ');
}

const ROMAN_NUMERALS = new Set(['I','II','III','IV','V','VI','VII','VIII','IX','X']);
function formatSuffix(str){
  if (!str) return '';
  const t = str.trim();
  const core = t.replace(/\.$/, '');
  if (ROMAN_NUMERALS.has(core.toUpperCase())) {
    return t.endsWith('.') ? core.toUpperCase() + '.' : core.toUpperCase();
  }
  return t;
}

function titleCase(str){
  if (!str) return str;
  return str.trim().split(/\s+/).map(word => {
    if (!word) return word;
    if (word.length >= 2 && word.length <= 3 && word === word.toUpperCase()) {
      return word;
    }
    return word[0].toUpperCase() + word.slice(1).toLowerCase();
  }).join(' ');
}

// Last Name and First Name are re-capitalized when the person clicks/tabs away.
function attachAutoCapitalize(prefix){
  const ln = document.getElementById(prefix + 'LastName');
  if (ln) ln.addEventListener('blur', () => {
    ln.value = smartName(ln.value);
    ln.dispatchEvent(new Event('input', { bubbles: true })); // refresh the name preview
  });
  const fn = document.getElementById(prefix + 'FirstName');
  if (fn) fn.addEventListener('blur', () => {
    fn.value = firstNameCase(fn.value);
    fn.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const mi = document.getElementById(prefix + 'MiddleInitial');
  if (mi) mi.addEventListener('blur', () => {
    mi.value = mi.value.toUpperCase();
    mi.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function buildFullName(lastName, firstName, mi, suffix, placement){
  lastName = (lastName || '').trim();
  firstName = (firstName || '').trim();
  mi = (mi || '').trim();
  suffix = (suffix || '').trim();
  const miPart = mi ? ' ' + mi + '.' : '';
  if (!suffix || placement === 'none') return lastName + ', ' + firstName + miPart;
  if (placement === 'last') return lastName + ' ' + suffix + ', ' + firstName + miPart;
  return lastName + ', ' + firstName + ' ' + suffix + miPart;
}

/* -------------------- LOAD DASHBOARD DATA -------------------- */
async function loadDashboard(profile){
  await loadLookups();

  currentProfile = profile || {};
  currentUser = { username: currentProfile['Username'], email: currentProfile['Email'] };
  profileEditMode = false;
  clearAlert('profileAlert');
  clearAlert('apptAlert');

  const displayName = (currentProfile['First Name'] || '').trim() || currentProfile['Username'] || '';
  document.getElementById('dashGreeting').textContent = displayName ? `Welcome, ${displayName}` : 'Welcome';

  renderProfileGrid();
  showDashboard();

  renderDbDate();
  renderNotices();
  refreshPhotos();
  renderSocialList();
  cpReset();
  clearAlert('cpAlert');

  await Promise.all([refreshBooking(), refreshPackage()]);
  // Auto-open the schedule picker once per login session (Skip counts as that once).
  // The package step (when the school has it on) follows the booking step.
  if (needsBooking() && !sessionStorage.getItem(SCHED_PROMPTED_KEY)) {
    sessionStorage.setItem(SCHED_PROMPTED_KEY, '1');
    openSchedule('book');
  } else {
    maybeOpenPackageStep();
  }
}

/* -------------------- DASHBOARD -------------------- */
function renderDbDate(){
  document.getElementById('dbDate').textContent = new Date().toLocaleDateString('en-US', {
    timeZone: 'Asia/Manila', year: 'numeric', month: 'long', day: 'numeric'
  });
}

/* -------------------- NOTICE: reads the announcements table -------------------- */
function noticeRowHTML(n, full){
  const date = new Date(n.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  return `
    <div class="notice-row ${full ? 'full' : ''}">
      <div class="notice-title">${n.is_pinned ? '<span class="pin">&#128204;</span>' : ''} ${escapeHtml(n.title)}</div>
      <div class="notice-body">${escapeHtml(full ? n.body : String(n.body || '').replace(/\n\s*\n+/g, '\n'))}</div>
      <div class="notice-meta">${date}${!full && isLongNotice(n.body) ? ' · <button type="button" class="dbx-link notice-more" data-goto-tab="tab-notice">Read more</button>' : ''}</div>
    </div>`;
}
// On the dashboard a notice shows its first few lines; long ones get a "Read more" link to the Notice tab.
function isLongNotice(body){
  const text = String(body || '');
  return text.length > 220 || text.split('\n').length > 5;
}
document.getElementById('dbNoticeList').addEventListener('click', (e) => {
  const link = e.target.closest('[data-goto-tab]');
  if (link) showTab(link.dataset.gotoTab);
});

const DB_NOTICE_EMPTY = `<div class="dbx-empty"><span class="dbx-ic red" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 8 3 8H3s3-1 3-8"/><path d="M10 20a2 2 0 0 0 4 0"/></svg></span>
  <div><strong>No new notices</strong>The studio posts reminders for your school here, like what to wear and schedule changes.</div></div>`;

async function renderNotices(){
  const dashList = document.getElementById('dbNoticeList');
  const fullList = document.getElementById('noticeFullList');

  const { data: rows, error } = await sb
    .from('announcements')
    .select('title, body, is_pinned, created_at, school')
    .order('is_pinned', { ascending: false })
    .order('created_at', { ascending: false });

  if (error) {
    console.error(error);
    dashList.innerHTML = '<div class="stub-empty">Could not load notices.</div>';
    fullList.innerHTML = '<div class="stub-empty">Could not load notices.</div>';
    return;
  }

  // school = null means every school; otherwise only that school's students see it.
  const mySchool = ((currentProfile && currentProfile['School']) || '').trim().toLowerCase();
  const data = rows.filter(n => !n.school || n.school.trim().toLowerCase() === mySchool);

  if (!data.length) {
    dashList.innerHTML = DB_NOTICE_EMPTY;
    fullList.innerHTML = '<div class="stub-empty">No notices yet.</div>';
    return;
  }

  dashList.innerHTML = data.slice(0, 3).map(n => noticeRowHTML(n, false)).join('');
  fullList.innerHTML = data.map(n => noticeRowHTML(n, true)).join('');
}

function showTab(target){
  setMenuOpen(false);
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === target));
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.toggle('active', p.id === target));
}
document.querySelectorAll('[data-goto-tab]').forEach(btn => {
  btn.addEventListener('click', () => showTab(btn.dataset.gotoTab));
});

/* -------------------- PICTORIAL BOOKING: state, reminders, appointments -------------------- */
const MANILA_TZ = 'Asia/Manila';

function manilaDateKey(iso){
  // en-CA gives YYYY-MM-DD
  return new Date(iso).toLocaleDateString('en-CA', { timeZone: MANILA_TZ });
}
function fmtManilaDate(iso){
  return new Date(iso).toLocaleDateString('en-US', { timeZone: MANILA_TZ, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
}
function fmtManilaTime(iso){
  return new Date(iso).toLocaleTimeString('en-US', { timeZone: MANILA_TZ, hour: 'numeric', minute: '2-digit' });
}
function fmtSlotRange(start, end){
  return fmtManilaTime(start) + (end ? ' – ' + fmtManilaTime(end) : '');
}

// Students must arrive this many minutes before their pictorial schedule.
const ARRIVE_EARLY_MIN = 30;
function arriveByTime(iso){
  return fmtManilaTime(new Date(new Date(iso).getTime() - ARRIVE_EARLY_MIN * 60000).toISOString());
}
function arriveByHtml(iso){
  return `<span class="arrive-ic" aria-hidden="true">&#9201;</span> Please arrive by <strong>${escapeHtml(arriveByTime(iso))}</strong>, ${ARRIVE_EARLY_MIN} minutes before your <span class="nowrap">${escapeHtml(fmtManilaTime(iso))}</span> schedule.`;
}

function needsBooking(){
  return !!(bookingState && bookingState.enabled && !bookingState.booking);
}
// No cutoff: students can reschedule or cancel any time until their slot starts.
// After it starts, only a rebook the studio allowed (see rebookOpen) can change it.
function hasBookingStarted(){
  const b = bookingState && bookingState.booking;
  return !!b && new Date(b.slot_start).getTime() <= Date.now() && !rebookOpen();
}
// Still "booked" after the slot ended and no pictures (has_pictures, from student_booking_state):
// the student didn't come. They can pick a new schedule once the studio allows it (rebookOpen).
function isMissedBooking(){
  const b = bookingState && bookingState.booking;
  return !!b && b.status !== 'completed' && !b.has_pictures && new Date(b.slot_end).getTime() <= Date.now();
}
// The studio ticked "Allow Rebook" for this student (desktop app): once the slot has started, one
// change right away. Same rule as _student_active_booking in the database.
function rebookOpen(){
  const b = bookingState && bookingState.booking;
  return !!b && b.status !== 'completed' && b.rebook_allowed === true
    && new Date(b.slot_start).getTime() <= Date.now();
}
const MISSED_ASK_TEXT = 'You missed your pictorial schedule. Please message the studio so they can allow you to pick a new one.';
// The studio's desktop app marks the booking completed once the student's pictures are picked.
// An older API without "status" means the booking is still active.
function isPictorialDone(){
  const b = bookingState && bookingState.booking;
  return !!b && b.status === 'completed';
}
const BOOKING_STARTED_TEXT = 'Your pictorial schedule has already started, so it can’t be changed online. Please contact the studio.';
// Some schools lock bookings: once booked, the schedule is final (no reschedule or cancel online).
const CHANGES_LOCKED_TEXT = 'Your pictorial schedule is final. Changes are no longer allowed online. Please contact the studio if you need help.';
function changesLocked(){ return !!(bookingState && bookingState.changes_locked); }
function changeBlockedText(){
  return hasBookingStarted() ? (isMissedBooking() ? MISSED_ASK_TEXT : BOOKING_STARTED_TEXT)
    : changesLocked() ? CHANGES_LOCKED_TEXT : '';
}

// The API returns at most 1000 rows per request; a school with short slots can have more.
async function fetchAvailability(token){
  const PAGE = 1000;
  let all = [];
  for (let from = 0; ; from += PAGE) {
    const res = await sb.rpc('get_slot_availability', { p_token: token }).range(from, from + PAGE - 1);
    if (res.error) {
      if (res.error.message === 'invalid_session') { res.error.handled = true; expireSession(ERROR_TEXT.invalid_session); }
      return res;
    }
    all = all.concat(res.data || []);
    if (!res.data || res.data.length < PAGE) return { data: all, error: null };
  }
}

async function refreshBooking(){
  const token = getSession();
  if (!token) return;
  const { data, error } = await rpc('student_booking_state', { p_token: token });
  if (error) {
    if (error.handled) return;
    console.error(error);
    bookingState = null;
  } else {
    bookingState = data;
    if (data && data.booking && data.booking.status === 'booked') {
      // Older databases don't have this function yet; treat that as unlocked.
      const lk = await sb.rpc('portal_changes_locked', { p_token: token });
      bookingState.changes_locked = !lk.error && lk.data === true;
    }
    // Fetch slot times so a pending reschedule can show which slot was requested.
    const req = data && data.pending_request;
    if (req && req.requested_slot_id && !slotsCache.some(s => s.slot_id === req.requested_slot_id)) {
      const res = await fetchAvailability(token);
      if (!res.error) slotsCache = res.data || [];
    }
  }
  renderBookingReminders();
  renderDashboardPictorial(error);
  renderAppointments(error);
  // A pictorial change can move or release the Hair & Makeup slot, so reload it too.
  refreshHmu();
}

// Whole days from today to the pictorial, both counted as Philippine calendar dates.
function daysUntilManila(iso){
  const toUtc = (key) => { const [y, m, d] = key.split('-').map(Number); return Date.UTC(y, m - 1, d); };
  return Math.round((toUtc(manilaDateKey(iso)) - toUtc(manilaDateKey(new Date().toISOString()))) / 86400000);
}

// The "Your pictorial" card at the top of the dashboard.
function renderDashboardPictorial(loadError){
  const box = document.getElementById('dbPictorial');
  const sub = document.getElementById('dashSub');
  const st = bookingState || {};
  const b = st.booking;
  const school = st.school || (currentProfile && currentProfile['School']) || '';
  const chip = (text, red) => `<span class="dbx-chip${red ? ' red' : ''}">${escapeHtml(text)}</span>`;
  const schoolChip = school ? chip(school) : '';
  // The card is hidden when there is nothing to show (no pictorial booking and no Hair & Makeup).
  box.hidden = false;
  box.closest('.dbx-row').classList.remove('solo');

  if (loadError || !bookingState) {
    sub.textContent = 'Always stay updated in your student portal.';
    box.innerHTML = '<div class="dbx-kick">Your pictorial</div><p class="dbx-text">We couldn’t load your schedule. Please refresh the page.</p>';
    return;
  }
  if (b && isPictorialDone()) {
    sub.textContent = 'Thanks for coming to your pictorial.';
    box.innerHTML = `
      <div class="dbx-kick">Your pictorial</div>
      <div class="dbx-when">${escapeHtml(fmtManilaDate(b.slot_start))}</div>
      <div class="dbx-time">${escapeHtml(fmtSlotRange(b.slot_start, b.slot_end))} · Philippine time</div>
      <p class="dbx-text">Your pictorial is done. Thank you for coming!</p>
      <div class="dbx-chips">${chip('Completed')}${schoolChip}</div>`;
    return;
  }
  if (b && (isMissedBooking() || rebookOpen())) {
    const open = rebookOpen();
    sub.textContent = open ? 'The studio allowed you to pick a new schedule.' : 'You missed your pictorial.';
    box.innerHTML = `
      <div class="dbx-kick">Your pictorial</div>
      <div class="dbx-when">${escapeHtml(fmtManilaDate(b.slot_start))}</div>
      <div class="dbx-time">${escapeHtml(fmtSlotRange(b.slot_start, b.slot_end))} · Philippine time</div>
      <p class="dbx-text">${open ? 'Pick a new date and time. You can change it one time.' : escapeHtml(MISSED_ASK_TEXT)}</p>
      <div class="dbx-chips">${chip(open ? 'Rebook allowed' : 'Missed', open)}${schoolChip}</div>
      ${open ? '<div class="dbx-acts"><button type="button" class="btn btn-primary" id="dbReschedBtn">Reschedule</button></div>' : ''}`;
    return;
  }
  if (b) {
    const days = daysUntilManila(b.slot_start);
    const when = hasBookingStarted() ? 'Done' : days <= 0 ? 'Today' : days === 1 ? 'Tomorrow' : `In ${days} days`;
    const locked = hasBookingStarted();
    const noChange = locked || changesLocked();
    sub.textContent = locked ? 'Thanks for coming to your pictorial.' : 'You’re all set. Here’s what’s next.';
    box.innerHTML = `
      <div class="dbx-kick">Your pictorial</div>
      <div class="dbx-when">${escapeHtml(fmtManilaDate(b.slot_start))}</div>
      <div class="dbx-time">${escapeHtml(fmtSlotRange(b.slot_start, b.slot_end))} · Philippine time</div>
      ${locked ? '' : `<div class="arrive-note">${arriveByHtml(b.slot_start)}</div>`}
      <div class="dbx-chips">${chip(when, !locked)}${schoolChip}${chip(st.pending_request ? 'Request pending' : !locked && changesLocked() ? 'Final' : 'Booked')}</div>
      <div class="dbx-acts">
        <button type="button" class="btn btn-primary" id="dbCalBtn" aria-haspopup="menu" aria-expanded="false">Add to calendar</button>
        ${noChange ? '' : '<button type="button" class="btn btn-ghost" id="dbReschedBtn">Reschedule</button>'}
      </div>`;
    return;
  }
  if (st.enabled) {
    sub.textContent = 'One step left: book your pictorial schedule.';
    box.innerHTML = `
      <div class="dbx-kick">Your pictorial</div>
      <div class="dbx-when">Not booked yet</div>
      <p class="dbx-text">Pick a date and time for your graduation pictorial. Slots are first come, first served.</p>
      <div class="dbx-chips">${schoolChip}${chip('Booking open', true)}</div>
      <div class="dbx-acts"><button type="button" class="btn btn-primary" data-open-schedule>Book now</button></div>`;
    return;
  }
  sub.textContent = 'Always stay updated in your student portal.';
  // No pictorial booking for this school: show Hair & Makeup instead when it is open, else no card.
  const hs = hmuState && hmuState.enabled ? hmuState : null;
  const h = hs && hs.hmu;
  if (h) {
    box.innerHTML = `
      <div class="dbx-kick">Your Hair &amp; Makeup</div>
      <div class="dbx-when">${escapeHtml(fmtManilaDate(h.slot_start))}</div>
      <div class="dbx-time">${escapeHtml(fmtSlotRange(h.slot_start, h.slot_end))} · Philippine time</div>
      <div class="dbx-chips">${chip('Booked')}${schoolChip}</div>
      <div class="dbx-acts"><button type="button" class="btn btn-ghost" data-goto-tab="tab-appointments">View details</button></div>`;
    return;
  }
  if (hs && hs.can_book && hs.mode !== 'linked') {
    box.innerHTML = `
      <div class="dbx-kick">Hair &amp; Makeup</div>
      <div class="dbx-when">Look your best</div>
      <p class="dbx-text">Get your hair and makeup done by our team for your graduation photos. Pick any open time.</p>
      <div class="dbx-chips">${schoolChip}${chip('Optional')}</div>
      <div class="dbx-acts"><button type="button" class="btn btn-primary" data-goto-tab="tab-appointments">Book Hair &amp; Makeup</button></div>`;
    return;
  }
  box.innerHTML = '';
  box.hidden = true;
  box.closest('.dbx-row').classList.add('solo');
}
document.getElementById('dbPictorial').addEventListener('click', (e) => {
  if (e.target.closest('#dbCalBtn')) { openCalMenu(e.target.closest('#dbCalBtn')); return; }
  const go = e.target.closest('[data-goto-tab]');
  if (go) { showTab(go.dataset.gotoTab); window.scrollTo(0, 0); return; }
  if (e.target.closest('#dbReschedBtn')) {
    clearAlert('apptAlert');
    if (changeBlockedText()) { showTab('tab-appointments'); alertBox('apptAlert', escapeHtml(changeBlockedText()), 'error'); return; }
    openSchedule('reschedule');
  }
});

function renderBookingReminders(){
  const notice = document.getElementById('noticeBookingReminder');
  if (!needsBooking()) {
    notice.innerHTML = '';
    return;
  }
  notice.innerHTML = `
    <div class="notice-row full notice-reminder">
      <div class="notice-title"><span class="pin">&#128204;</span> Book your pictorial schedule</div>
      <div class="notice-body">Booking is open for ${escapeHtml(bookingState.school || 'your school')}. Choose your pictorial date and time before slots run out.</div>
      <div class="notice-meta"><button type="button" class="btn btn-primary btn-inline" data-open-schedule>Book now</button></div>
    </div>`;
}

function renderAppointments(loadError){
  const list = document.getElementById('appointmentsList');
  if (loadError) {
    list.innerHTML = '<div class="stub-empty">Could not load your appointments. Please refresh the page.</div>';
    return;
  }
  const st = bookingState || {};
  const b = st.booking;
  if (!b) {
    list.innerHTML = st.enabled
      ? `<div class="notice-row full">
           <div class="notice-title">Pictorial <span class="appt-status">Not booked</span></div>
           <div class="notice-body">You haven’t picked your pictorial schedule yet.</div>
           <div class="notice-meta"><button type="button" class="btn btn-primary btn-inline" data-open-schedule>Book now</button></div>
         </div>`
      : '<div class="stub-empty">Pictorial booking isn’t open for your school yet. We’ll post a notice once it opens.</div>';
    return;
  }

  if (isPictorialDone()) {
    list.innerHTML = `
      <div class="notice-row full">
        <div class="notice-title">Pictorial <span class="appt-status confirmed">Completed</span></div>
        <div class="appt-when">${escapeHtml(fmtManilaDate(b.slot_start))}</div>
        <div class="notice-body">${escapeHtml(fmtSlotRange(b.slot_start, b.slot_end))} (Philippine time)${st.school ? ' · ' + escapeHtml(st.school) : ''}</div>
        <div class="notice-meta">Your pictorial is done. Thank you for coming! For a retake or any question, please contact the studio.</div>
      </div>`;
    return;
  }

  const req = st.pending_request;
  let reqHtml = '';
  if (req) {
    const reqWhen = new Date(req.created_at).toLocaleDateString('en-US', { timeZone: MANILA_TZ, month: 'short', day: 'numeric' });
    let what = req.type === 'cancel' ? 'Cancellation request' : 'Reschedule request';
    const wanted = req.requested_slot_id && slotsCache.find(s => s.slot_id === req.requested_slot_id);
    if (wanted) what += ` for ${escapeHtml(fmtManilaDate(wanted.slot_start))}, ${escapeHtml(fmtSlotRange(wanted.slot_start, wanted.slot_end))}`;
    reqHtml = `
      <div class="appt-request">
        <span class="appt-status">Pending</span>
        ${what} — sent ${escapeHtml(reqWhen)}. The studio will review it soon.
        <button type="button" class="btn-ghost btn-inline" id="apptWithdrawBtn">Withdraw request</button>
      </div>`;
  }

  // Students change their own booking straight away (no staff approval) until the slot starts.
  const locked = hasBookingStarted() || changesLocked();
  const missed = isMissedBooking() || rebookOpen();
  const changeNote = locked
    ? `<div class="notice-meta">${escapeHtml(changeBlockedText())}</div>`
    : missed ? '<div class="notice-meta">The studio allowed you to change this schedule one time. Use Reschedule to pick a new one.</div>'
    : '<div class="notice-meta">You can reschedule or cancel any time before your schedule starts.</div>';
  const actions = `<div class="appt-actions">
       ${locked ? '' : `<button type="button" class="btn btn-primary btn-inline" data-request="reschedule">Reschedule</button>
       <button type="button" class="btn btn-ghost btn-inline" data-request="cancel">Cancel booking</button>`}
       ${missed ? '' : '<button type="button" class="btn btn-ghost btn-inline" id="apptCalendarBtn" aria-haspopup="menu" aria-expanded="false">Add to calendar</button>'}
     </div>`;

  list.innerHTML = `
    <div class="notice-row full">
      <div class="notice-title">Pictorial ${missed ? '<span class="appt-status">Missed</span>' : '<span class="appt-status confirmed">Booked</span>'}</div>
      <div class="appt-when">${escapeHtml(fmtManilaDate(b.slot_start))}</div>
      <div class="notice-body">${escapeHtml(fmtSlotRange(b.slot_start, b.slot_end))} (Philippine time)${st.school ? ' · ' + escapeHtml(st.school) : ''}</div>
      ${hasBookingStarted() || missed ? '' : `<div class="arrive-note">${arriveByHtml(b.slot_start)}</div>`}
      ${reqHtml}
      ${actions}
      ${changeNote}
    </div>`;
}

// "Add to calendar" opens a small menu: Google Calendar (opens a pre-filled event in Google Calendar,
// works on Android and computers) or an .ics file (Apple Calendar on iPhone/Mac, Outlook).
const CAL_TITLE = 'Graduation pictorial — Grad Pro Studios';
const CAL_BTNS = '#dbCalBtn, #apptCalendarBtn, #schedDoneCal';
function calDetails(b){
  const school = bookingState && bookingState.school ? bookingState.school + ' ' : '';
  return `${school}graduation pictorial. Please arrive by ${arriveByTime(b.slot_start)} (${ARRIVE_EARLY_MIN} minutes early). Your schedule is also on your dashboard at gradprostudios.com/dashboard`;
}
function calStamp(iso){ return new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''); }
function googleCalUrl(b){
  const q = new URLSearchParams({
    action: 'TEMPLATE', text: CAL_TITLE,
    dates: `${calStamp(b.slot_start)}/${calStamp(b.slot_end || b.slot_start)}`,
    details: calDetails(b), ctz: MANILA_TZ,
  });
  return 'https://calendar.google.com/calendar/render?' + q.toString();
}
function closeCalMenu(){
  const m = document.getElementById('calMenu');
  if (!m) return;
  const btn = document.querySelector('[aria-controls="calMenu"]');
  if (btn) { btn.setAttribute('aria-expanded', 'false'); btn.removeAttribute('aria-controls'); }
  m.remove();
}
function openCalMenu(btn){
  const wasOpenHere = btn.getAttribute('aria-expanded') === 'true';
  closeCalMenu();
  const b = bookingState && bookingState.booking;
  if (!b || wasOpenHere) return;
  const m = document.createElement('div');
  m.id = 'calMenu';
  m.className = 'cal-menu';
  m.setAttribute('role', 'menu');
  m.innerHTML = `
    <a role="menuitem" href="${escapeHtml(googleCalUrl(b))}" target="_blank" rel="noopener" data-cal-google>Google Calendar</a>
    <button type="button" role="menuitem" data-cal-ics>Apple / Outlook (.ics)</button>`;
  document.body.appendChild(m);
  btn.setAttribute('aria-expanded', 'true');
  btn.setAttribute('aria-controls', 'calMenu');
  const r = btn.getBoundingClientRect();
  const w = m.offsetWidth, h = m.offsetHeight;
  const left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
  const top = r.bottom + 6 + h > window.innerHeight - 8 ? r.top - 6 - h : r.bottom + 6;
  m.style.left = left + 'px';
  m.style.top = Math.max(8, top) + 'px';
  m.querySelector('[role=menuitem]').focus();
}
document.addEventListener('click', (e) => {
  if (!document.getElementById('calMenu') || e.target.closest(CAL_BTNS)) return;
  if (e.target.closest('[data-cal-ics]')) downloadBookingIcs();
  closeCalMenu();
});
// Capture phase on window so Escape closes only this menu, not the schedule modal behind it.
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !document.getElementById('calMenu')) return;
  e.stopPropagation();
  const btn = document.querySelector('[aria-controls="calMenu"]');
  closeCalMenu();
  if (btn) btn.focus();
}, true);
window.addEventListener('resize', closeCalMenu);
window.addEventListener('scroll', closeCalMenu, true);

// Downloads an .ics file so the student can add the pictorial to their phone's calendar.
function downloadBookingIcs(){
  const b = bookingState && bookingState.booking;
  if (!b) return;
  const stamp = (iso) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const ics = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Grad Pro Studios//Student Portal//EN', 'BEGIN:VEVENT',
    `UID:${b.id}@gradprostudios`, `DTSTAMP:${stamp(new Date().toISOString())}`,
    `DTSTART:${stamp(b.slot_start)}`, `DTEND:${stamp(b.slot_end || b.slot_start)}`,
    'SUMMARY:Graduation pictorial — Grad Pro Studios',
    `DESCRIPTION:${calDetails(b).replace(/[,;\\]/g, ' ')}`,
    'BEGIN:VALARM', 'TRIGGER:-PT2H', 'ACTION:DISPLAY', 'DESCRIPTION:Pictorial in 2 hours', 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8' }));
  a.download = 'grad-pro-pictorial.ics';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

document.addEventListener('click', (e) => {
  if (e.target.closest('[data-open-schedule]')) { clearAlert('apptAlert'); openSchedule('book'); return; }
  const reqBtn = e.target.closest('#appointmentsList [data-request]');
  if (reqBtn) {
    clearAlert('apptAlert');
    if (changeBlockedText()) { alertBox('apptAlert', escapeHtml(changeBlockedText()), 'error'); return; }
    openSchedule(reqBtn.dataset.request);
  }
});

document.getElementById('appointmentsList').addEventListener('click', async (e) => {
  if (e.target.closest('#apptCalendarBtn')) { openCalMenu(e.target.closest('#apptCalendarBtn')); return; }
  const btn = e.target.closest('#apptWithdrawBtn');
  if (!btn) return;
  clearAlert('apptAlert');
  btn.disabled = true;
  const { error } = await rpc('withdraw_request', { p_token: getSession() });
  if (error) { btn.disabled = false; rpcFail('apptAlert', error); return; }
  alertBox('apptAlert', 'Your request was withdrawn.', 'success');
  await refreshBooking();
});

/* -------------------- HAIR & MAKEUP (optional add-on) -------------------- */
// Linked mode: the school has pictorial booking, so HMU is on the pictorial day and ends before it.
// Open mode: any open HMU slot. The server enforces every rule; this only shows the state.
let hmuState = null;
let hmuPicking = false;        // the time picker is open
let hmuSlots = [];             // get_hmu_availability rows while picking
let hmuPickId = null;
let hmuConfirmCancel = false;  // the inline "cancel your HMU?" step is showing
let hmuBusy = false;

const HMU_ERROR_TEXT = {
  no_pictorial_booking: 'Book your pictorial schedule first to add Hair & Makeup.',
  slot_not_found: 'That Hair & Makeup time no longer exists. Please pick another time.',
  wrong_school: 'That Hair & Makeup time is for a different school.',
  hmu_closed: 'Hair & Makeup booking is closed for your school.',
  slot_unavailable: 'That Hair & Makeup time is no longer available. Please pick another time.',
  past_cutoff: 'It’s too close to your Hair & Makeup time to change it online. Please contact the studio.',
  hmu_must_be_before_pictorial: 'Hair & Makeup must be on your pictorial day and finish before your pictorial starts.',
  same_slot: 'That is already your Hair & Makeup time.',
  slot_full: 'That Hair & Makeup time just filled up. Please pick another time.',
  day_full: 'Hair & Makeup is fully booked on that day. Please pick another day.',
  already_booked: 'You already have a Hair & Makeup booking.',
  no_active_hmu: 'You don’t have an active Hair & Makeup booking.',
  hmu_started: 'Your Hair & Makeup time has already started, so it can’t be changed online.',
};
function hmuErrText(error){
  const m = (error && error.message) || '';
  return HMU_ERROR_TEXT[m] || ERROR_TEXT[m] || 'Something went wrong. Please try again.';
}
function hmuFail(error){
  if (error && error.handled) return;
  alertBox('hmuAlert', escapeHtml(hmuErrText(error)), 'error');
}
// 'Tue, Dec 16'
function fmtHmuDay(iso){
  return new Date(iso).toLocaleDateString('en-US', { timeZone: MANILA_TZ, weekday: 'short', month: 'short', day: 'numeric' });
}
function hmuWhen(h){ return `${fmtHmuDay(h.slot_start)} · ${fmtSlotRange(h.slot_start, h.slot_end)}`; }
function hoursText(n){ return `${n} hour${n === 1 ? '' : 's'}`; }
// Inside the cutoff (or already started) the student can't change or cancel online.
function hmuLocked(){
  const h = hmuState && hmuState.hmu;
  if (!h) return false;
  return Date.now() >= new Date(h.slot_start).getTime() - (Number(hmuState.cutoff_hours) || 0) * 3600000;
}

async function refreshHmu(){
  const token = getSession();
  if (!token) return;
  const { data, error } = await rpc('student_hmu_state', { p_token: token });
  if (error) {
    if (error.handled) return;
    console.error(error); // HMU is optional: on any error the section simply stays hidden
    hmuState = null;
  } else {
    hmuState = data;
  }
  if (!hmuState || !hmuState.enabled || (hmuState.hmu && hmuLocked())) hmuPicking = false;
  renderHmu();
  if (bookingState) renderDashboardPictorial();   // the dashboard card can show Hair & Makeup
}

function renderHmu(){
  const box = document.getElementById('hmuSection');
  const st = hmuState;
  if (!st || !st.enabled) { box.innerHTML = ''; return; }
  const linked = st.mode === 'linked';
  const h = st.hmu;
  const cutoff = Number(st.cutoff_hours) || 0;
  const title = (status, cls) => `<div class="notice-title">Hair &amp; Makeup <span class="appt-status${cls ? ' ' + cls : ''}">${escapeHtml(status)}</span></div>`;
  let html;

  if (h) {
    const locked = hmuLocked();
    const started = new Date(h.slot_start).getTime() <= Date.now();
    const note = started ? 'Your Hair &amp; Makeup time has started.'
      : locked ? 'It’s too close to your Hair &amp; Makeup time to change it online. Please contact the studio.'
      : cutoff ? `Changes allowed until ${hoursText(cutoff)} before your slot.`
      : 'You can change or cancel any time before your slot starts.';
    html = `
      ${title('Booked', 'confirmed')}
      <div class="appt-when">${escapeHtml(hmuWhen(h))}</div>
      <div class="notice-body">Philippine time${linked && st.pictorial_start ? ` · Before your <span class="nowrap">${escapeHtml(fmtManilaTime(st.pictorial_start))}</span> pictorial` : ''}</div>
      ${hmuConfirmCancel && !locked ? `
        <div class="appt-request hmu-confirm">
          Cancel your Hair &amp; Makeup? Your slot will be released to other students.
          <button type="button" class="btn btn-ghost btn-inline" data-hmu="keep">Keep it</button>
          <button type="button" class="btn btn-primary btn-inline" data-hmu="cancel-yes">Yes, cancel</button>
        </div>` : ''}
      ${locked || hmuConfirmCancel || hmuPicking ? '' : `<div class="appt-actions">
        <button type="button" class="btn btn-primary btn-inline" data-hmu="pick">Change time</button>
        <button type="button" class="btn btn-ghost btn-inline" data-hmu="cancel">Cancel</button>
      </div>`}
      <div class="notice-meta">${note}</div>`;
  } else if (st.needs_rebook) {
    html = `
      ${title('Pick a new time')}
      <div class="hmu-warn">Your pictorial schedule changed, so your Hair &amp; Makeup slot was released. Please pick a new time.</div>
      ${!st.can_book ? '<div class="notice-meta">Book your pictorial schedule first, then pick a Hair &amp; Makeup time.</div>'
        : hmuPicking ? '' : '<div class="appt-actions"><button type="button" class="btn btn-primary btn-inline" data-hmu="pick">Book Hair &amp; Makeup</button></div>'}`;
  } else if (linked && !st.has_pictorial) {
    html = `
      ${title('Optional')}
      <div class="notice-body">Book your pictorial schedule first to add Hair &amp; Makeup.</div>`;
  } else if (st.can_book) {
    html = `
      ${title('Optional')}
      <div class="notice-body">${linked ? 'Get your hair and makeup done by our team before your pictorial. It is on your pictorial day and finishes before your pictorial starts.' : 'Get your hair and makeup done by our team for your graduation photos. Pick any open time.'}</div>
      ${hmuPicking ? '' : '<div class="appt-actions"><button type="button" class="btn btn-primary btn-inline" data-hmu="pick">Book Hair &amp; Makeup</button></div>'}
      ${cutoff ? `<div class="notice-meta">Booking and changes close ${hoursText(cutoff)} before each slot.</div>` : ''}`;
  } else {
    box.innerHTML = '';
    return;
  }
  box.innerHTML = `<div class="notice-row full hmu-card">${html}${hmuPicking ? hmuPickerHtml() : ''}</div>`;
}

function hmuPickerHtml(){
  const linked = hmuState.mode === 'linked';
  const current = hmuState.hmu && hmuState.hmu.slot_start;
  const byDay = {};
  hmuSlots.forEach(s => { const d = manilaDateKey(s.slot_start); (byDay[d] = byDay[d] || []).push(s); });
  const days = Object.keys(byDay).sort();
  const list = days.length ? days.map(d => `
      <div class="hmu-day">${escapeHtml(fmtHmuDay(byDay[d][0].slot_start))}</div>
      <div class="hmu-times">${byDay[d].map(s => {
        const mine = current && new Date(current).getTime() === new Date(s.slot_start).getTime();
        const full = s.slots_left <= 0;
        const sel = s.slot_id === hmuPickId;
        return `<button type="button" class="sched-time${sel ? ' selected' : ''}" data-hmu-slot="${s.slot_id}" ${mine || full ? 'disabled' : ''} aria-pressed="${sel}">
          <span>${escapeHtml(fmtSlotRange(s.slot_start, s.slot_end))}</span>
          <span class="sched-left">${mine ? 'Your time' : full ? 'Full' : `${s.slots_left} left`}</span></button>`;
      }).join('')}</div>`).join('')
    : `<div class="stub-empty">No Hair &amp; Makeup slots available.${linked ? ' Hair &amp; Makeup must finish before your pictorial; try an earlier pictorial time.' : ''}</div>`;
  return `
    <div class="hmu-picker">
      <div class="hmu-pick-head">${hmuState.hmu ? 'Pick a new Hair &amp; Makeup time' : 'Pick a Hair &amp; Makeup time'}</div>
      ${list}
      <div class="appt-actions">
        <button type="button" class="btn btn-ghost btn-inline" data-hmu="close">Close</button>
        ${days.length ? `<button type="button" class="btn btn-primary btn-inline" data-hmu="confirm" ${hmuPickId && !hmuBusy ? '' : 'disabled'}>${hmuBusy ? '<span class="spinner"></span>Saving…' : 'Confirm Hair &amp; Makeup'}</button>` : ''}
      </div>
    </div>`;
}

async function loadHmuSlots(){
  const { data, error } = await rpc('get_hmu_availability', { p_token: getSession() });
  if (error) { hmuFail(error); hmuPicking = false; await refreshHmu(); return false; }
  hmuSlots = data || [];
  if (hmuPickId && !hmuSlots.some(s => s.slot_id === hmuPickId && s.slots_left > 0)) hmuPickId = null;
  return true;
}

document.getElementById('hmuSection').addEventListener('click', async (e) => {
  const slotBtn = e.target.closest('[data-hmu-slot]');
  if (slotBtn) { hmuPickId = slotBtn.dataset.hmuSlot; renderHmu(); return; }
  const btn = e.target.closest('[data-hmu]');
  if (!btn || hmuBusy) return;
  const act = btn.dataset.hmu;
  clearAlert('hmuAlert');

  if (act === 'pick') {
    hmuConfirmCancel = false;
    hmuPickId = null;
    btn.disabled = true;
    if (!(await loadHmuSlots())) return;
    hmuPicking = true;
    renderHmu();
    return;
  }
  if (act === 'close') { hmuPicking = false; renderHmu(); return; }
  if (act === 'cancel') { hmuPicking = false; hmuConfirmCancel = true; renderHmu(); return; }
  if (act === 'keep') { hmuConfirmCancel = false; renderHmu(); return; }

  if (act === 'cancel-yes') {
    hmuBusy = true; btn.disabled = true;
    const { error } = await rpc('student_cancel_hmu', { p_token: getSession() });
    hmuBusy = false; hmuConfirmCancel = false;
    if (error) { hmuFail(error); await refreshHmu(); return; }
    alertBox('hmuAlert', 'Your Hair &amp; Makeup booking was cancelled.', 'success');
    await refreshHmu();
    return;
  }

  if (act === 'confirm' && hmuPickId) {
    hmuBusy = true; renderHmu();
    const { data, error } = await rpc('book_hmu', { p_token: getSession(), p_slot_id: hmuPickId });
    hmuBusy = false;
    if (error) {
      if (error.handled) return;
      hmuFail(error);
      // Seats or days filled up meanwhile: reload the times and let the student pick again.
      if (['slot_full', 'day_full', 'slot_unavailable', 'slot_not_found', 'same_slot'].includes(error.message)) {
        hmuPickId = null;
        if (await loadHmuSlots()) renderHmu();
        return;
      }
      hmuPicking = false;
      await refreshHmu();
      return;
    }
    const r = data || {};
    hmuPicking = false; hmuPickId = null;
    alertBox('hmuAlert', `Your Hair &amp; Makeup ${r.moved ? 'is now moved to' : 'is booked for'} <strong>${escapeHtml(hmuWhen(r))}</strong>.`, 'success');
    await refreshHmu();
  }
});

/* -------------------- SCHEDULE MODAL (book / reschedule / cancel) -------------------- */
let schedMode = 'book';
let slotsCache = [];
let slotsByDay = {};
let schedMonth = null;     // { y, m } with m 0-based
let schedDay = null;       // 'YYYY-MM-DD' (Manila)
let schedSlotId = null;
let schedBusy = false;

const SCHED_COPY = {
  book: { title: 'Choose your pictorial schedule', confirm: 'Confirm Pictorial Schedule', skip: 'Skip for now' },
  reschedule: { title: 'Pick your new schedule', confirm: 'Confirm New Schedule', skip: 'Keep my schedule' },
  cancel: { title: 'Cancel your pictorial booking?', confirm: 'Yes, cancel my booking', skip: 'Keep my schedule' },
};

function closeSchedule(){
  const modal = document.getElementById('schedModal');
  if (!modal) return;
  modal.classList.add('hidden');
  document.body.classList.remove('modal-open');
}

async function openSchedule(mode){
  schedMode = mode;
  document.querySelector('.sched-card').classList.remove('is-done');
  document.getElementById('schedDone').classList.add('hidden');
  document.getElementById('schedSteps').classList.toggle('hidden', mode !== 'book');
  document.getElementById('schedStepPkg').classList.toggle('hidden', !(mode === 'book' && pkgStepPending()));
  schedDay = null;
  schedSlotId = null;
  const copy = SCHED_COPY[mode];
  document.getElementById('schedTitle').textContent = copy.title;
  document.getElementById('schedConfirm').textContent = copy.confirm;
  document.getElementById('schedSkip').textContent = copy.skip;
  document.getElementById('schedPicker').classList.toggle('hidden', mode === 'cancel');
  const school = (bookingState && bookingState.school) || (currentProfile && currentProfile['School']) || '';
  const b = bookingState && bookingState.booking;
  const current = b ? `${fmtManilaDate(b.slot_start)}, ${fmtSlotRange(b.slot_start, b.slot_end)}` : '';
  const hmu = linkedHmu();
  document.getElementById('schedSub').textContent =
    mode === 'cancel' ? `Current schedule: ${current}`
    : mode === 'reschedule' ? `Current schedule: ${current} · Only open slots are shown. Your change is saved right away.`
      + (hmu ? ` Your Hair & Makeup is on ${hmuWhen(hmu)}, so only pictorial times on that day from ${fmtManilaTime(hmu.slot_end)} are shown. To move to another day, change or cancel your Hair & Makeup first.` : '')
    : (school ? school + ' · ' : '') + 'Times are in Philippine time (Asia/Manila).';
  document.getElementById('schedCancelNote').classList.toggle('hidden', mode !== 'cancel');
  clearAlert('schedAlert');

  document.getElementById('schedModal').classList.remove('hidden');
  document.body.classList.add('modal-open');
  document.getElementById('schedTitle').focus();

  if (mode === 'cancel') { updateSchedConfirm(); return; }
  await loadSlots();
}

async function loadSlots(){
  document.getElementById('schedDays').innerHTML = '';
  document.getElementById('schedTimes').innerHTML = '<div class="sched-empty">Loading available slots…</div>';
  updateSchedConfirm();
  const { data, error } = await fetchAvailability(getSession());
  if (error) {
    rpcFail('schedAlert', error, 'Could not load available slots.');
    document.getElementById('schedTimes').innerHTML = '';
    return;
  }
  const current = bookingState && bookingState.booking && bookingState.booking.slot_id;
  slotsCache = data || [];
  const hmu = schedMode === 'reschedule' && linkedHmu();
  const pickable = slotsCache.filter(s => !(schedMode === 'reschedule' && s.slot_id === current) && (!hmu || fitsHmu(s, hmu)));
  slotsByDay = {};
  pickable.forEach(s => { (slotsByDay[manilaDateKey(s.slot_start)] = slotsByDay[manilaDateKey(s.slot_start)] || []).push(s); });

  if (schedDay && !dayOpen(schedDay)) { schedDay = null; schedSlotId = null; }
  if (schedSlotId && !pickable.some(s => s.slot_id === schedSlotId && s.slots_left > 0)) schedSlotId = null;

  const days = Object.keys(slotsByDay).sort();
  const firstOpen = days.find(dayOpen) || days[0];
  if (!schedMonth || !days.length || !schedDay) {
    const anchor = schedDay || firstOpen;
    if (anchor) schedMonth = { y: Number(anchor.slice(0, 4)), m: Number(anchor.slice(5, 7)) - 1 };
    else { const t = manilaDateKey(new Date().toISOString()); schedMonth = { y: Number(t.slice(0, 4)), m: Number(t.slice(5, 7)) - 1 }; }
  }
  renderCalendar();
  renderTimes();
}

// The student's booked Hair & Makeup when it is tied to the pictorial (linked mode), else null.
function linkedHmu(){
  const h = hmuState && hmuState.mode === 'linked' && hmuState.hmu;
  // A Hair & Makeup time that is already over (missed with the pictorial) doesn't limit the new day.
  return h && new Date(h.slot_end).getTime() > Date.now() ? h : null;
}
// A pictorial slot keeps a linked HMU valid: same Manila day, starting when the HMU ends or later.
// Same rule as the database (student_reschedule refuses anything else with hmu_conflict).
function fitsHmu(slot, hmu){
  return manilaDateKey(slot.slot_start) === manilaDateKey(hmu.slot_start)
    && new Date(slot.slot_start).getTime() >= new Date(hmu.slot_end).getTime();
}

function dayOpen(key){
  return (slotsByDay[key] || []).some(s => s.slots_left > 0);
}

function renderCalendar(){
  const { y, m } = schedMonth;
  document.getElementById('schedMonth').textContent =
    new Date(Date.UTC(y, m, 1)).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' });

  const keys = Object.keys(slotsByDay).sort();
  const monthKey = (yy, mm) => yy * 12 + mm;
  const minM = keys.length ? monthKey(Number(keys[0].slice(0, 4)), Number(keys[0].slice(5, 7)) - 1) : monthKey(y, m);
  const maxKey = keys[keys.length - 1];
  const maxM = keys.length ? monthKey(Number(maxKey.slice(0, 4)), Number(maxKey.slice(5, 7)) - 1) : monthKey(y, m);
  document.getElementById('schedPrev').disabled = monthKey(y, m) <= minM;
  document.getElementById('schedNext').disabled = monthKey(y, m) >= maxM;

  const lead = new Date(Date.UTC(y, m, 1)).getUTCDay();
  const count = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  let html = '';
  for (let i = 0; i < lead; i++) html += '<span class="sched-day blank" aria-hidden="true"></span>';
  for (let d = 1; d <= count; d++) {
    const key = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const has = !!slotsByDay[key];
    const open = dayOpen(key);
    const cls = ['sched-day', open ? 'open' : 'disabled', has && !open ? 'full' : '', key === schedDay ? 'selected' : ''].join(' ');
    const label = new Date(Date.UTC(y, m, d)).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' })
      + (open ? '' : has ? ' (full)' : ' (no slots)');
    html += `<button type="button" class="${cls}" data-day="${key}" ${open ? '' : 'disabled'} aria-label="${label}" aria-pressed="${key === schedDay}">${d}</button>`;
  }
  document.getElementById('schedDays').innerHTML = html;
}

function renderTimes(){
  const box = document.getElementById('schedTimes');
  const head = document.getElementById('schedDateLabel');
  if (!Object.keys(slotsByDay).length) {
    head.textContent = 'No open slots';
    box.innerHTML = schedMode === 'reschedule' && linkedHmu()
      ? '<div class="sched-empty">There are no other open times on your Hair &amp; Makeup day. To move to another day, change or cancel your Hair &amp; Makeup first.</div>'
      : '<div class="sched-empty">There are no open pictorial slots right now. Please check back later.</div>';
    updateSchedConfirm();
    return;
  }
  if (!schedDay) {
    head.textContent = 'Select a date';
    box.innerHTML = '<div class="sched-empty">Pick an available date on the calendar to see the times.</div>';
    updateSchedConfirm();
    return;
  }
  head.textContent = fmtManilaDate(slotsByDay[schedDay][0].slot_start);
  box.innerHTML = slotsByDay[schedDay].map(s => {
    const full = s.slots_left <= 0;
    const sel = s.slot_id === schedSlotId;
    return `<button type="button" class="sched-time${sel ? ' selected' : ''}" data-slot="${s.slot_id}" ${full ? 'disabled' : ''} aria-pressed="${sel}">
      <span>${escapeHtml(fmtSlotRange(s.slot_start, s.slot_end))}</span>
      <span class="sched-left">${full ? 'Full' : s.slots_left + ' left'}</span>
    </button>`;
  }).join('');
  updateSchedConfirm();
}

function updateSchedConfirm(){
  document.getElementById('schedConfirm').disabled = schedBusy || (schedMode !== 'cancel' && !schedSlotId);
  // Arrival reminder under the times as soon as a time is picked.
  const note = document.getElementById('schedArriveNote');
  const slot = schedMode !== 'cancel' && schedSlotId && schedDay && (slotsByDay[schedDay] || []).find(s => s.slot_id === schedSlotId);
  note.innerHTML = slot ? arriveByHtml(slot.slot_start) : '';
  note.classList.toggle('hidden', !slot);
}

document.getElementById('schedDays').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-day]');
  if (!btn || btn.disabled) return;
  schedDay = btn.dataset.day;
  schedSlotId = null;
  clearAlert('schedAlert');
  renderCalendar();
  renderTimes();
});
document.getElementById('schedTimes').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-slot]');
  if (!btn || btn.disabled) return;
  schedSlotId = btn.dataset.slot;
  renderTimes();
});
document.getElementById('schedPrev').addEventListener('click', () => {
  const d = new Date(Date.UTC(schedMonth.y, schedMonth.m - 1, 1));
  schedMonth = { y: d.getUTCFullYear(), m: d.getUTCMonth() };
  renderCalendar();
});
document.getElementById('schedNext').addEventListener('click', () => {
  const d = new Date(Date.UTC(schedMonth.y, schedMonth.m + 1, 1));
  schedMonth = { y: d.getUTCFullYear(), m: d.getUTCMonth() };
  renderCalendar();
});

function skipSchedule(){
  if (schedBusy) return;
  if (schedMode === 'book') sessionStorage.setItem(SCHED_PROMPTED_KEY, '1');
  closeSchedule();
  if (schedMode === 'book') maybeOpenPackageStep();
}
document.getElementById('schedSkip').addEventListener('click', skipSchedule);
document.getElementById('schedClose').addEventListener('click', skipSchedule);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !document.getElementById('schedModal').classList.contains('hidden')) skipSchedule();
});

document.getElementById('schedConfirm').addEventListener('click', async () => {
  clearAlert('schedAlert');
  const btn = document.getElementById('schedConfirm');
  const idle = btn.textContent;
  schedBusy = true;
  updateSchedConfirm();
  btn.innerHTML = '<span class="spinner"></span>Saving…';

  const token = getSession();
  const res = schedMode === 'book' ? await rpc('book_slot', { p_token: token, p_slot_id: schedSlotId })
    : schedMode === 'reschedule' ? await rpc('student_reschedule', { p_token: token, p_slot_id: schedSlotId })
    : await rpc('student_cancel_booking', { p_token: token });

  schedBusy = false;
  btn.textContent = idle;
  updateSchedConfirm();

  if (res.error) {
    if (res.error.handled) return;
    const code = res.error.message;
    if (code === 'slot_full' || code === 'slot_unavailable' || code === 'slot_not_found' || code === 'same_slot' || code === 'hmu_conflict') {
      schedSlotId = null;
      if (code === 'hmu_conflict') await refreshHmu();
      await loadSlots();
      alertBox('schedAlert', escapeHtml(ERROR_TEXT[code]), 'error');
      return;
    }
    if (code === 'booking_started' || code === 'past_cutoff') { alertBox('schedAlert', escapeHtml(BOOKING_STARTED_TEXT), 'error'); await refreshBooking(); return; }
    rpcFail('schedAlert', res.error);
    if (code === 'already_booked' || code === 'already_completed' || code === 'request_pending' || code === 'no_active_booking' || code === 'booking_closed' || code === 'changes_locked' || code === 'rebook_not_allowed') await refreshBooking();
    return;
  }

  const mode = schedMode;
  if (mode !== 'cancel') {
    await refreshBooking();
    showBookingDone(mode, res.data || {});
    return;
  }
  closeSchedule();
  await refreshBooking();
  showTab('tab-appointments');
  if (mode === 'cancel') {
    alertBox('apptAlert', 'Your pictorial booking was cancelled. You can book a new schedule any time while booking is open.', 'success');
  } else {
    const b = res.data || {};
    alertBox('apptAlert', `Your pictorial ${mode === 'book' ? 'is booked for' : 'is now moved to'} <strong>${escapeHtml(fmtManilaDate(b.slot_start))}, ${escapeHtml(fmtSlotRange(b.slot_start, b.slot_end))}</strong>.`, 'success');
  }
});

// What students see after booking. Edit this list to match the studio's own reminders.
// The arrival time (ARRIVE_EARLY_MIN before the schedule) is shown on its own above this list.
const BEFORE_PICTORIAL = [
  'Get a good night’s sleep the night before',
  'Eat a light meal and drink water before you come',
  'Come with clean, neatly styled hair',
  'Keep your face fresh: light, natural makeup works best on camera',
  'Bring a comb, face powder or oil-blotting paper for a quick touch-up',
];
let lastBookedMode = 'book';
function showBookingDone(mode, b){
  lastBookedMode = mode;
  document.getElementById('schedDoneTitle').textContent = mode === 'book' ? 'You’re booked!' : 'Schedule updated';
  document.getElementById('schedDoneSub').textContent = mode === 'book' ? 'Your pictorial schedule is saved.' : 'Your pictorial is moved to the new schedule.';
  document.getElementById('schedDoneWhen').textContent = b.slot_start ? fmtManilaDate(b.slot_start) + ' · ' + fmtSlotRange(b.slot_start, b.slot_end) : '';
  document.getElementById('schedDoneArrive').innerHTML = b.slot_start ? arriveByHtml(b.slot_start) : '';
  document.getElementById('schedDoneBring').innerHTML = BEFORE_PICTORIAL.map(t => '<li>' + escapeHtml(t) + '</li>').join('');
  document.getElementById('schedDone').classList.remove('hidden');
  document.querySelector('.sched-card').classList.add('is-done');
  document.getElementById('schedDoneTitle').focus();
}
document.getElementById('schedDoneClose').addEventListener('click', () => {
  closeSchedule();
  showTab('tab-appointments');
  const b = bookingState && bookingState.booking;
  if (b) alertBox('apptAlert', `Your pictorial ${lastBookedMode === 'book' ? 'is booked for' : 'is now moved to'} <strong>${escapeHtml(fmtManilaDate(b.slot_start))}, ${escapeHtml(fmtSlotRange(b.slot_start, b.slot_end))}</strong>.`, 'success');
  if (lastBookedMode === 'book') maybeOpenPackageStep();
});
document.getElementById('schedDoneCal').addEventListener('click', (e) => openCalMenu(e.currentTarget));

/* -------------------- PACKAGE SELECTION (no payment; prices are for reference only) -------------------- */
// student_package_state / student_select_package use the same session token as book_slot.
// The step shows after the booking step while the school has package selection on, until the
// student picks or presses Skip (remembered on this device), so closing the browser brings it back.
let pkgState = null;
let pkgLoadError = false;
let pkgPickId = null;
let pkgMode = 'step';        // 'step' (registration), 'pick' (dashboard, no pick yet), 'change'
let pkgBusy = false;
const PKG_NOTICE_DEFAULT = 'No payment needed now — payment on pictorial day.';
const PKG_SKIP_KEY = 'gps_pkg_skipped';       // localStorage, per username: Skip was pressed
const PKG_PROMPTED_KEY = 'gps_pkg_prompted';  // sessionStorage: the step already opened this visit

const PKG_ERROR_TEXT = {
  packages_not_enabled: 'Package selection isn’t open for your school.',
  package_cutoff_passed: 'Package selection is already closed.',
  invalid_package: 'That package is no longer available. Please refresh and pick again.',
  package_change_not_allowed: 'You already chose a package, and changes aren’t allowed.',
  package_already_confirmed: 'Your package is already confirmed by the studio. Please contact us to change it.',
};
function pkgErrText(error){
  const m = (error && error.message) || '';
  return PKG_ERROR_TEXT[m] || ERROR_TEXT[m] || 'Something went wrong. Please try again.';
}
// The frame each package comes with, matched by its name: the same frame photos as the
// "Frame styles" wall on gradprostudios.com (files in /portal/frames). Basic has no frame, so no picture.
const PACKAGE_FRAMES = [
  [/ruby/i, 'frame-04', 'Ruby floating frame (14 × 24 in)'],
  [/ultimate/i, 'frame-03', 'Ultimate floating frame (12 × 13 in)'],
  [/11\s*[x×]\s*14/i, 'frame-01', '11 × 14 floating frame'],
  [/platinum/i, 'frame-02', 'Platinum floating frame with name and school logo (8R)'],
  [/\bframed?\b/i, 'frame-05', '8R floating frame'],
];
function packageFrame(name){
  const hit = PACKAGE_FRAMES.find(([re]) => re.test(String(name || '')));
  return hit ? { src: `/portal/frames/${hit[1]}.webp`, alt: hit[2] } : null;
}
function packageArtHtml(name, cls){
  const f = packageFrame(name);
  return f
    ? `<span class="${cls}"><img src="${f.src}" alt="${escapeHtml(f.alt)}" loading="lazy" decoding="async" draggable="false"></span>`
    : '';   // Prints-only packages (no frame) show no picture
}

// '₱1,500'
function fmtPeso(v){
  if (v === null || v === undefined || v === '') return '';
  return '₱' + Number(v).toLocaleString('en-PH', { maximumFractionDigits: 2 });
}
// Inclusions are typed one per line; a leading -, • or * is dropped.
function inclusionList(text){
  const lines = String(text || '').split(/\r?\n/).map(l => l.replace(/^\s*[-•*]\s*/, '').trim()).filter(Boolean);
  return lines.length ? `<ul class="pkg-incl">${lines.map(l => `<li>${escapeHtml(l)}</li>`).join('')}</ul>` : '';
}
function pkgNoticeText(){ return (pkgState && pkgState.notice_text && pkgState.notice_text.trim()) || PKG_NOTICE_DEFAULT; }
function pkgNoticeHtml(){ return `<span class="pkg-notice-ic" aria-hidden="true">&#9432;</span> ${escapeHtml(pkgNoticeText())}`; }
function pkgUser(){ return (currentUser && currentUser.username) || ''; }
function pkgSkipped(){
  try { return localStorage.getItem(`${PKG_SKIP_KEY}:${pkgUser().toLowerCase()}`) === '1'; } catch (e) { return false; }
}
function rememberPkgSkip(){
  try { localStorage.setItem(`${PKG_SKIP_KEY}:${pkgUser().toLowerCase()}`, '1'); } catch (e) {}
}
function pkgPackages(){ return (pkgState && pkgState.packages) || []; }
// Change only while the school allows it, selection is open and the studio hasn't confirmed.
function pkgCanChange(){
  const st = pkgState;
  return !!(st && st.enabled && st.pick && st.pick.status === 'selected' && st.allow_change && !st.is_closed);
}
// The registration step is still waiting for this student.
function pkgStepPending(){
  const st = pkgState;
  return !!(st && st.enabled && !st.pick && !st.is_closed && pkgPackages().length && !pkgSkipped());
}

async function refreshPackage(){
  const token = getSession();
  if (!token) return;
  const { data, error } = await rpc('student_package_state', { p_token: token });
  if (error) {
    if (error.handled) return;
    // A database without package selection yet (function missing) just has no card.
    const missing = error.code === 'PGRST202' || /could not find the function/i.test(error.message || '');
    if (!missing) console.error(error);
    pkgState = null;
    pkgLoadError = !missing;
  } else {
    pkgState = data || null;
    pkgLoadError = false;
  }
  renderPackageCard();
}

// Dashboard "My Package" card.
function renderPackageCard(){
  const box = document.getElementById('dbPackage');
  const st = pkgState;
  const chip = (text, red) => `<span class="dbx-chip${red ? ' red' : ''}">${escapeHtml(text)}</span>`;
  if (pkgLoadError) {
    box.hidden = false;
    box.innerHTML = '<div class="dbx-kick">My Package</div><p class="dbx-text">We couldn’t load your package. Please refresh the page.</p>';
    return;
  }
  const pick = st && st.pick;
  if (!st || (!st.enabled && !pick)) { box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  const notice = `<div class="pkg-notice">${pkgNoticeHtml()}</div>`;
  if (pick) {
    const confirmed = pick.status === 'confirmed';
    const price = fmtPeso(pick.display_price);
    const note = confirmed ? 'The studio confirmed your package. Please contact us if you need to change it.'
      : pkgCanChange() ? ''
      : st.is_closed ? 'Package selection is closed.'
      : st.enabled && !st.allow_change ? 'Changes aren’t allowed online. Please contact the studio if you need to change it.'
      : '';
    const frame = packageFrame(pick.package_name);
    box.innerHTML = `
      ${frame ? `<img class="pkg-thumb" src="${frame.src}" alt="${escapeHtml(frame.alt)}" loading="lazy" decoding="async" draggable="false">` : ''}
      <div class="dbx-kick">My Package</div>
      <div class="dbx-when">${escapeHtml(pick.package_name)}</div>
      ${price ? `<div class="dbx-time">${escapeHtml(price)} <span class="pkg-ref">reference price</span></div>` : ''}
      <div class="dbx-chips">${confirmed ? chip('Confirmed by studio', true) : chip('Selected')}${pick.selected_at ? chip('Chosen ' + new Date(pick.selected_at).toLocaleDateString('en-US', { timeZone: MANILA_TZ, month: 'short', day: 'numeric' })) : ''}</div>
      ${notice}
      ${note ? `<p class="dbx-text pkg-card-note">${escapeHtml(note)}</p>` : ''}
      ${pkgCanChange() ? '<div class="dbx-acts"><button type="button" class="btn btn-ghost" data-open-package="change">Change package</button></div>' : ''}`;
    return;
  }
  const none = !pkgPackages().length;
  box.innerHTML = `
    <div class="dbx-kick">My Package</div>
    <div class="dbx-when">No package selected yet</div>
    <p class="dbx-text">${none ? 'The studio hasn’t posted the packages for your school yet. Please check back soon.'
      : st.is_closed ? 'Package selection is closed.'
      : 'Pick the graduation package you want. No payment is needed to choose.'}</p>
    ${notice}
    ${none ? '' : `<div class="dbx-acts"><button type="button" class="btn ${st.is_closed ? 'btn-ghost' : 'btn-primary'}" data-open-package="pick">${st.is_closed ? 'View packages' : 'Choose a package'}</button></div>`}`;
}

function pkgStepsHtml(){
  const steps = ['Account', 'Verify', 'Details'];
  if (bookingState && (bookingState.enabled || bookingState.booking)) steps.push('Book');
  return steps.map(s => `<div class="sb-step done"><span class="sb-bar"></span><span class="sb-lbl">${s}</span></div>`).join('')
    + '<div class="sb-step on" aria-current="step"><span class="sb-bar"></span><span class="sb-lbl">Package</span></div>';
}

function openPackagePicker(mode){
  if (!pkgState) return;
  pkgMode = mode;
  pkgBusy = false;
  const st = pkgState;
  pkgPickId = null;
  const card = document.querySelector('.pkg-modal-card');
  card.classList.remove('pkg-is-done');
  document.getElementById('pkgDone').classList.add('hidden');
  const steps = document.getElementById('pkgSteps');
  steps.innerHTML = mode === 'step' ? pkgStepsHtml() : '';
  steps.classList.toggle('hidden', mode !== 'step');
  document.getElementById('pkgTitle').textContent = mode === 'change' ? 'Change your package' : 'Choose your package';
  const school = (bookingState && bookingState.school) || (currentProfile && currentProfile['School']) || '';
  const cutoff = st.cutoff_at && !st.is_closed
    ? ` · Choose by ${fmtManilaDate(st.cutoff_at)}, ${fmtManilaTime(st.cutoff_at)} (Philippine time)` : '';
  document.getElementById('pkgSub').textContent = (school ? school + ' · ' : '') + 'Prices are for reference only.' + cutoff;
  document.getElementById('pkgNotice').innerHTML = pkgNoticeHtml();
  document.getElementById('pkgSkip').textContent = mode === 'step' ? 'Skip for now' : mode === 'change' ? 'Keep my package' : st.is_closed ? 'Close' : 'Not now';
  clearAlert('pkgAlert');
  if (st.is_closed) alertBox('pkgAlert', 'Package selection is closed.', 'error');
  renderPackageCards();
  document.getElementById('pkgModal').classList.remove('hidden');
  document.body.classList.add('modal-open');
  document.getElementById('pkgTitle').focus();
}

function renderPackageCards(){
  const st = pkgState || {};
  const list = pkgPackages();
  const current = st.pick && st.pick.package_id;
  const readOnly = !!st.is_closed || !st.enabled;
  const grid = document.getElementById('pkgCards');
  grid.innerHTML = list.length ? list.map(p => {
    const mine = p.id === current;
    const sel = p.id === pkgPickId;
    const price = fmtPeso(p.display_price);
    return `<button type="button" class="pkg-card${sel ? ' selected' : ''}${mine ? ' mine' : ''}" role="radio" aria-checked="${sel}" data-pkg="${escapeHtml(p.id)}" ${readOnly || mine ? 'disabled' : ''}>
      ${packageArtHtml(p.name, 'pkg-art')}
      <span class="pkg-card-top"><span class="pkg-name">${escapeHtml(p.name)}</span>${mine ? '<span class="pkg-tag">Your package</span>' : sel ? '<span class="pkg-tag">Selected</span>' : ''}</span>
      ${price ? `<span class="pkg-price">${escapeHtml(price)}</span><span class="pkg-ref">reference price</span>` : ''}
      ${inclusionList(p.inclusions)}
    </button>`;
  }).join('') : '<div class="sched-empty">The studio hasn’t posted the packages for your school yet. Please check back soon.</div>';
  const confirm = document.getElementById('pkgConfirm');
  confirm.classList.toggle('hidden', readOnly || !list.length);
  confirm.disabled = pkgBusy || !pkgPickId;
}

function closePackagePicker(){
  document.getElementById('pkgModal').classList.add('hidden');
  if (document.getElementById('schedModal').classList.contains('hidden')) document.body.classList.remove('modal-open');
}
// Skip on the registration step is remembered on this device; elsewhere it only closes.
function skipPackage(){
  if (pkgBusy) return;
  if (pkgMode === 'step') rememberPkgSkip();
  closePackagePicker();
}
// After the booking step (or right away when there is none): open the package step if it's waiting.
function maybeOpenPackageStep(){
  if (!pkgStepPending() || sessionStorage.getItem(PKG_PROMPTED_KEY)) return;
  sessionStorage.setItem(PKG_PROMPTED_KEY, '1');
  openPackagePicker('step');
}

document.getElementById('pkgCards').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-pkg]');
  if (!btn || btn.disabled || pkgBusy) return;
  pkgPickId = btn.dataset.pkg;
  clearAlert('pkgAlert');
  renderPackageCards();
});
document.getElementById('pkgSkip').addEventListener('click', skipPackage);
// The × closes the step for now; it comes back next visit until the student picks or skips.
document.getElementById('pkgClose').addEventListener('click', () => { if (!pkgBusy) closePackagePicker(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !document.getElementById('pkgModal').classList.contains('hidden') && !pkgBusy) closePackagePicker();
});
document.getElementById('pkgDoneClose').addEventListener('click', () => { closePackagePicker(); showTab('tab-dashboard'); });

document.getElementById('pkgConfirm').addEventListener('click', async () => {
  if (!pkgPickId || pkgBusy) return;
  clearAlert('pkgAlert');
  const btn = document.getElementById('pkgConfirm');
  const skip = document.getElementById('pkgSkip');
  const idle = btn.textContent;
  pkgBusy = true;
  btn.disabled = true; skip.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>Saving…';
  const { data, error } = await rpc('student_select_package', { p_token: getSession(), p_package_id: pkgPickId });
  pkgBusy = false;
  btn.textContent = idle; skip.disabled = false;
  if (error) {
    if (error.handled) return;
    alertBox('pkgAlert', escapeHtml(pkgErrText(error)), 'error');
    // The rules changed meanwhile: reload the state so the cards and buttons match.
    pkgPickId = null;
    await refreshPackage();
    renderPackageCards();
    return;
  }
  const r = data || {};
  await refreshPackage();
  const price = fmtPeso(r.display_price);
  document.getElementById('pkgDoneTitle').textContent = pkgMode === 'change' ? 'Package changed!' : 'Package saved!';
  document.getElementById('pkgDoneWhat').textContent = (r.package_name || '') + (price ? ` · ${price}` : '');
  document.getElementById('pkgDoneNotice').innerHTML = pkgNoticeHtml();
  document.getElementById('pkgDone').classList.remove('hidden');
  document.querySelector('.pkg-modal-card').classList.add('pkg-is-done');
  document.getElementById('pkgDoneTitle').focus();
});

document.getElementById('dbPackage').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-open-package]');
  if (!btn) return;
  const mode = btn.dataset.openPackage;
  btn.disabled = true;
  await refreshPackage();   // latest packages and rules before showing the picker
  if (mode === 'change' && !pkgCanChange()) return; // the card re-rendered with the reason
  if (mode === 'pick' && (!pkgState || pkgState.pick)) return;
  openPackagePicker(mode);
});

/* -------------------- RENDER PROFILE GRID -------------------- */
function renderProfileGrid(){
  const grid = document.getElementById('profileGrid');
  const actions = document.getElementById('profileEditActions');
  const editBtn = document.getElementById('editProfileBtn');

  if (!profileEditMode) {
    const lvlNow = levelOf(currentProfile['School']) || inferLevel(currentProfile);
    const ns = (k) => currentProfile[k] || 'Not set yet';
    const eduRows = lvlNow === 'shs' ? [['Strand', ns('Strand')], ['Section', ns('Section')]]
      : (lvlNow === 'jhs' || lvlNow === 'gs') ? [['Grade level', ns('Grade')], ['Section', ns('Section')]]
      : [...(asksCollege(currentProfile['School']) ? [['College', ns('College')]] : []), ['Course', ns('Course')], ['Major', ns('Major')],
         ...(isAdduSchool(currentProfile['School']) && normKey(currentProfile['Course']) === ADDU_MINOR_COURSE
           ? [['Minor', ns('Minor')]] : [])];
    const rows = [
      ['Full name', currentProfile['Full Name'] || 'Not set yet'],
      ['Username', currentProfile['Username'] || 'Not set yet'],
      ['Email', currentUser.email],
      ['School', currentProfile['School'] || 'Not set yet'],
      ...eduRows,
      ['Contact number', currentProfile['Contact .'] || 'Not set yet'],
      ['Socials', currentProfile['Socials'] || 'Not set yet'],
    ];

    grid.innerHTML = rows.map(([label, val]) => `
    <div class="profile-field">
      <span class="eyebrow">${label}</span>
      <div class="val">${escapeHtml(val)}</div>
    </div>
    `).join('');
    actions.classList.add('hidden');
    editBtn.textContent = 'Edit details';
    editBtn.classList.remove('hidden');
    return;
  }

  const p = currentProfile;
  // With an active booking the school is fixed (slots belong to a school), so it is shown as
  // locked text with the reason, not as a search box that could rewrite or clear it.
  const schoolLocked = !!(bookingState && bookingState.booking);
  const lv0 = levelOf(p['School']) || inferLevel(p);
  const courseVal = lv0 === 'shs' ? p['Strand'] : (lv0 === 'jhs' || lv0 === 'gs') ? p['Grade'] : p['Course'];
  const majorVal = lv0 === 'college' ? p['Major'] : p['Section'];
  grid.innerHTML = `
    <div class="profile-field">
      <span class="eyebrow">Username</span>
      <div class="val val-locked">${escapeHtml(p['Username'] || '')}</div>
    </div>
    <div class="profile-field">
      <span class="eyebrow">Email</span>
      <div class="val val-locked">${escapeHtml(currentUser.email || '')}</div>
    </div>
    <div class="profile-field">
      <label class="eyebrow" for="edit_LastName">Last name<span class="req-star">*</span></label>
      <input type="text" id="edit_LastName" autocapitalize="words" value="${escapeHtml(p['Last Name'] || '')}" required>
    </div>
    <div class="profile-field">
      <label class="eyebrow" for="edit_FirstName">First name<span class="req-star">*</span></label>
      <input type="text" id="edit_FirstName" autocapitalize="words" value="${escapeHtml(p['First Name'] || '')}" required>
    </div>
    <div class="profile-field">
      <label class="eyebrow" for="edit_MiddleInitial">Middle initial</label>
      <input type="text" id="edit_MiddleInitial" maxlength="1" value="${escapeHtml(p['Middle Initial'] || '')}">
    </div>
    <div class="profile-field">
      <label class="eyebrow" for="edit_Suffix">Suffix</label>
      <input type="text" id="edit_Suffix" placeholder="Jr., Sr., III">
    </div>
    <div class="profile-field">
      <span class="eyebrow">Suffix placement</span>
      <div class="radio-row">
        <label><input type="radio" name="edit_SuffixPlacement" value="none" checked> None</label>
        <label><input type="radio" name="edit_SuffixPlacement" value="last"> After last name</label>
        <label><input type="radio" name="edit_SuffixPlacement" value="first"> After first name</label>
      </div>
    </div>
    <div class="profile-field span-2 suggest-wrap">
      <label class="eyebrow" for="edit_School">School<span class="req-star">*</span></label>
      ${schoolLocked
        ? `<div class="val val-locked" id="edit_SchoolLocked">${escapeHtml(p['School'] || '')}</div>
      <div class="field-hint school-lock-note">&#128274; Your school is locked because you have a pictorial booking. To change it, cancel your booking in <button type="button" class="dbx-link" data-goto-tab="tab-appointments">Appointments</button> first, or contact the studio.</div>`
        : `<input type="text" id="edit_School" value="${escapeHtml(p['School'] || '')}" autocomplete="off" placeholder="Type to search your school">
      <div class="suggest-list" id="edit_SchoolList"></div>`}
    </div>
    <div class="profile-field span-2 suggest-wrap${lv0 === 'college' && asksCollege(p['School']) ? '' : ' hidden'}" id="edit_CollegeWrap">
      <label class="eyebrow" for="edit_College">College</label>
      <input type="text" id="edit_College" value="${escapeHtml(p['College'] || '')}" autocomplete="off" placeholder="Type to search (leave blank if none)">
      <div class="suggest-list" id="edit_CollegeList"></div>
    </div>
    <div class="profile-field span-2 suggest-wrap">
      <label class="eyebrow" for="edit_Course" id="edit_CourseLbl">Course</label>
      <input type="text" id="edit_Course" value="${escapeHtml(courseVal || '')}" autocomplete="off" placeholder="Type to search your course">
      <div class="suggest-list" id="edit_CourseList"></div>
    </div>
    <div class="profile-field span-2 suggest-wrap">
      <label class="eyebrow" for="edit_Major" id="edit_MajorLbl">Major</label>
      <input type="text" id="edit_Major" value="${escapeHtml(majorVal || '')}" autocomplete="off" placeholder="Type to search (leave blank if none)">
      <div class="suggest-list" id="edit_MajorList"></div>
    </div>
    <div class="span-2 addu-extra${lv0 === 'college' && isAdduSchool(p['School']) && normKey(p['Course']) === ADDU_MINOR_COURSE ? ' open' : ''}" id="edit_MinorBox"><div>
      <div class="profile-field suggest-wrap">
        <label class="eyebrow" for="edit_Minor">Minor<span class="req-star">*</span></label>
        <input type="text" id="edit_Minor" value="${escapeHtml(p['Minor'] || '')}" autocomplete="off" placeholder="Type to search your minor">
        <div class="suggest-list" id="edit_MinorList"></div>
      </div>
    </div></div>
    <div class="profile-field">
      <label class="eyebrow" for="edit_Contact">Contact number<span class="req-star">*</span></label>
      <input type="text" id="edit_Contact" value="${escapeHtml(p['Contact .'] || '')}" required>
    </div>
    <div class="profile-field">
      <label class="eyebrow" for="edit_Socials">Socials</label>
      <input type="text" id="edit_Socials" value="${escapeHtml(p['Socials'] || '')}">
    </div>
    <div class="profile-field span-2">
      <span class="eyebrow">Name preview</span>
      <div class="val name-preview" id="edit_NamePreview"></div>
    </div>
  `;
  actions.classList.remove('hidden');
  editBtn.classList.add('hidden');

  attachAutoCapitalize('edit_');

  // The school already saved stays selectable even if it has no settings (registered before this rule).
  const editSchools = () => {
    const list = distinctSchools();
    const cur = (p['School'] || '').trim();
    return cur && !list.some(v => normKey(v) === normKey(cur)) ? list.concat([cur]) : list;
  };
  if (!schoolLocked) setupTypeahead('edit_School', 'edit_SchoolList', editSchools, {
    required: true,
    onInvalid: (why) => { if (why === 'nomatch') alertBox('profileAlert', 'Please pick a School from the suggestions.', 'error'); }
  });
  setupTypeahead('edit_College', 'edit_CollegeList', distinctColleges, {
    onInvalid: (why) => { if (why === 'nomatch') alertBox('profileAlert', 'Please pick a College from the suggestions, or leave it blank.', 'error'); }
  });
  setupTypeahead('edit_Course', 'edit_CourseList', () => levelPool('edit_', 'course'), {
    onInvalid: (why) => { if (why === 'nomatch') alertBox('profileAlert', `Please pick a ${levelLabel('edit_', 'course')} from the suggestions${currentLevel('edit_') === 'college' ? ', or leave it blank' : ''}.`, 'error'); }
  });
  setupTypeahead('edit_Major', 'edit_MajorList', () => levelPool('edit_', 'major'), {
    onInvalid: (why) => { if (why === 'nomatch') alertBox('profileAlert', `Please pick a ${levelLabel('edit_', 'major')} from the suggestions, or leave it blank.`, 'error'); }
  });
  wireAdduFields('edit_', 'profileAlert');
  wireLevelFields('edit_');

  const preview = () => {
    document.getElementById('edit_NamePreview').textContent = buildFullName(
      smartName(document.getElementById('edit_LastName').value),
      firstNameCase(document.getElementById('edit_FirstName').value),
      document.getElementById('edit_MiddleInitial').value.toUpperCase(),
      formatSuffix(document.getElementById('edit_Suffix').value),
      (document.querySelector('input[name="edit_SuffixPlacement"]:checked') || {}).value || 'none'
    ) || '—';
  };
  ['edit_LastName','edit_FirstName','edit_MiddleInitial','edit_Suffix'].forEach(id =>
    document.getElementById(id).addEventListener('input', preview));
  document.querySelectorAll('input[name="edit_SuffixPlacement"]').forEach(r =>
    r.addEventListener('change', preview));
  preview();
}

// Links drawn inside the profile grid (e.g. "Appointments" in the locked-school note).
document.getElementById('profileGrid').addEventListener('click', (e) => {
  const link = e.target.closest('[data-goto-tab]');
  if (link) showTab(link.dataset.gotoTab);
});

document.getElementById('editProfileBtn').addEventListener('click', () => {
  clearAlert('profileAlert');
  profileEditMode = true;
  renderProfileGrid();
});

document.getElementById('cancelProfileBtn').addEventListener('click', () => {
  clearAlert('profileAlert');
  profileEditMode = false;
  renderProfileGrid();
});

document.getElementById('saveProfileBtn').addEventListener('click', async () => {
  clearAlert('profileAlert');

  const val = (id) => document.getElementById(id).value.trim();

  const lastName = smartName(val('edit_LastName'));
  const firstName = firstNameCase(val('edit_FirstName'));
  const middleInitial = val('edit_MiddleInitial').toUpperCase();
  const suffix = formatSuffix(val('edit_Suffix'));
  // Locked school: send the saved value exactly as it is, so the server never sees a "change".
  const schoolInput = document.getElementById('edit_School');
  const school = schoolInput ? schoolInput.value.trim() : (currentProfile['School'] || '');
  const contact = val('edit_Contact');

  if (!lastName) { alertBox('profileAlert', 'Last name is required.', 'error'); return; }
  if (!firstName) { alertBox('profileAlert', 'First name is required.', 'error'); return; }
  if (!school) { alertBox('profileAlert', 'Please select your school.', 'error'); return; }
  if (!contact) { alertBox('profileAlert', 'Contact number is required.', 'error'); return; }

  if (!levelOf(school)) { alertBox('profileAlert', 'Please pick a school from the list.', 'error'); return; }
  const lv = levelValues('edit_');
  const lvErr = levelError(lv);
  if (lvErr) { alertBox('profileAlert', lvErr, 'error'); return; }

  const placement = (document.querySelector('input[name="edit_SuffixPlacement"]:checked') || {}).value || 'none';
  const fullName = buildFullName(lastName, firstName, middleInitial, suffix, placement);

  const addu = adduValues('edit_');
  if (addu.minorRequired && !addu.minor) { alertBox('profileAlert', 'Please select your Minor.', 'error'); return; }

  const updates = {
    'Last Name': lastName,
    'First Name': firstName,
    'Middle Initial': middleInitial,
    'School': school,
    'College': lv.College,
    'Course': lv.Course,
    'Major': lv.Major,
    'Strand': lv.Strand,
    'Section': lv.Section,
    'Grade': lv.Grade,
    'Minor': addu.minor,
    'Contact .': contact,
    'Socials': val('edit_Socials'),
    'Full Name': fullName,
  };

  const btn = document.getElementById('saveProfileBtn');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>Saving…';

  const { data, error } = await rpc('student_save_profile', { p_token: getSession(), p_profile: updates });

  btn.disabled = false;
  btn.textContent = 'Save changes';

  if (error) {
    if (error.message === 'duplicate_full_name') {
      alertBox('profileAlert',
        `"${escapeHtml(fullName)}" is already registered under a different account. Add a Middle Initial or Suffix to tell your record apart, or contact the studio for help.`,
        'error');
      return;
    }
    rpcFail('profileAlert', error);
    return;
  }

  const schoolChanged = (currentProfile['School'] || '').trim().toLowerCase() !== (data['School'] || '').trim().toLowerCase();
  currentProfile = data;
  currentUser = { username: data['Username'], email: data['Email'] };
  profileEditMode = false;
  renderProfileGrid();
  alertBox('profileAlert', 'Details updated.', 'success');

  const dn = (currentProfile['First Name'] || '').trim() || currentProfile['Username'] || '';
  document.getElementById('dashGreeting').textContent = dn ? `Welcome, ${dn}` : 'Welcome';
  if (schoolChanged) { renderNotices(); refreshBooking(); refreshPackage(); }
});

/* -------------------- STEP 2 — student info registration -------------------- */
let step2TypeaheadWired = false;

// Accepts 9171234567, 09171234567, +63 917 123 4567 or 639171234567; saves it as 09171234567.
function normalizePhMobile(value){
  let d = String(value || '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('63')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^9\d{9}$/.test(d) ? '0' + d : null;
}

async function showStep2(profile){
  await loadLookups();
  currentProfile = profile || {};
  currentUser = { username: currentProfile['Username'], email: currentProfile['Email'] };

  ['s2LastName','s2FirstName','s2MiddleInitial','s2Suffix',
   's2School','s2College','s2Course','s2Major','s2Minor',
   's2Contact','s2Socials'].forEach(id => {
    document.getElementById(id).value = '';
  });
  const s2School = document.getElementById('s2School');
  if (s2School) s2School.dataset.lvl = '';
  if (step2TypeaheadWired) syncLevelFields('s2', true);   // School first: hides the rest until a school is picked
  const noneRadio = document.querySelector('input[name="s2SuffixPlacement"][value="none"]');
  if (noneRadio) noneRadio.checked = true;
  document.getElementById('s2NamePreview').textContent = '—';
  clearAlert('step2Alert');

  if (!step2TypeaheadWired){
    step2TypeaheadWired = true;
    attachAutoCapitalize('s2');
    setupTypeahead('s2School', 's2SchoolList', distinctSchools, {
      required: true,
      onInvalid: (why) => { if (why === 'nomatch') alertBox('step2Alert', 'Please pick a School from the suggestions.', 'error'); }
    });
    setupTypeahead('s2College', 's2CollegeList', distinctColleges, {
      onInvalid: (why) => { if (why === 'nomatch') alertBox('step2Alert', 'Please pick a College from the suggestions, or leave it blank.', 'error'); }
    });
    setupTypeahead('s2Course', 's2CourseList', () => levelPool('s2', 'course'), {
      onInvalid: (why) => { if (why === 'nomatch') alertBox('step2Alert', `Please pick a ${levelLabel('s2', 'course')} from the suggestions${currentLevel('s2') === 'college' ? ', or leave it blank' : ''}.`, 'error'); }
    });
    setupTypeahead('s2Major', 's2MajorList', () => levelPool('s2', 'major'), {
      onInvalid: (why) => { if (why === 'nomatch') alertBox('step2Alert', `Please pick a ${levelLabel('s2', 'major')} from the suggestions, or leave it blank.`, 'error'); }
    });
    wireAdduFields('s2', 'step2Alert');
    wireLevelFields('s2');
  }

  if (SCHOOLS_LOAD_FAILED || distinctSchools().length === 0) {
    alertBox('step2Alert', 'Online registration is not available right now. Please try again later or contact the studio.', 'error');
  }

  showView('step2');
}

function updateStep2Preview(){
  const placement = (document.querySelector('input[name="s2SuffixPlacement"]:checked') || {}).value || 'none';
  document.getElementById('s2NamePreview').textContent = buildFullName(
    smartName(document.getElementById('s2LastName').value),
    firstNameCase(document.getElementById('s2FirstName').value),
    document.getElementById('s2MiddleInitial').value.toUpperCase(),
    formatSuffix(document.getElementById('s2Suffix').value),
    placement
  ) || '—';
}
['s2LastName','s2FirstName','s2MiddleInitial','s2Suffix'].forEach(id => {
  document.getElementById(id).addEventListener('input', updateStep2Preview);
});
document.querySelectorAll('input[name="s2SuffixPlacement"]').forEach(r =>
  r.addEventListener('change', updateStep2Preview));

// On the main website signOutStudent() also takes the student back to the home page.
document.getElementById('step2Cancel').addEventListener('click', () => signOutStudent());

document.getElementById('step2Form').addEventListener('submit', async (e) => {
  e.preventDefault();
  clearAlert('step2Alert');

  if (!getSession()) { showView('login'); return; }

  const val = (id) => document.getElementById(id).value.trim();
  const lastName = smartName(val('s2LastName'));
  const firstName = firstNameCase(val('s2FirstName'));
  const middleInitial = val('s2MiddleInitial').toUpperCase();
  const suffix = formatSuffix(val('s2Suffix'));
  const school = val('s2School');
  const contact = val('s2Contact');

  if (!lastName) { alertBox('step2Alert', 'Please enter Last Name.', 'error'); return; }
  if (!firstName) { alertBox('step2Alert', 'Please enter First Name.', 'error'); return; }
  if (!school) { alertBox('step2Alert', 'Please select your School.', 'error'); return; }
  if (!contact) { alertBox('step2Alert', 'Please enter Contact Number.', 'error'); return; }
  const mobile = normalizePhMobile(contact);
  if (!mobile) { alertBox('step2Alert', 'Please enter a valid 10-digit mobile number, e.g. 917 123 4567.', 'error'); return; }
  if (!levelOf(school)) { alertBox('step2Alert', 'Please pick your school from the list.', 'error'); document.getElementById('s2School').focus(); return; }
  const lv = levelValues('s2');
  const lvErr = levelError(lv);
  if (lvErr) { alertBox('step2Alert', lvErr, 'error'); document.getElementById('s2Course').focus(); return; }
  const addu = adduValues('s2');
  if (addu.minorRequired && !addu.minor) { alertBox('step2Alert', 'Please select your Minor.', 'error'); document.getElementById('s2Minor').focus(); return; }

  const placement = (document.querySelector('input[name="s2SuffixPlacement"]:checked') || {}).value || 'none';
  const fullName = buildFullName(lastName, firstName, middleInitial, suffix, placement);

  const btn = document.getElementById('step2Submit');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>Saving…';

  const { data, error } = await rpc('student_save_profile', {
    p_token: getSession(),
    p_profile: {
      'Last Name': lastName,
      'First Name': firstName,
      'Middle Initial': middleInitial,
      'School': school,
      'College': lv.College,
      'Course': lv.Course,
      'Major': lv.Major,
      'Strand': lv.Strand,
      'Section': lv.Section,
      'Grade': lv.Grade,
      'Minor': addu.minor,
      'Contact .': mobile,
      'Socials': val('s2Socials'),
      'Full Name': fullName,
    }
  });

  btn.disabled = false;
  btn.textContent = 'Next';

  if (error) {
    if (error.message === 'duplicate_full_name') {
      alertBox('step2Alert',
        `"${escapeHtml(fullName)}" is already registered in our system. If this is you and you already have an account, please log in instead. If someone else shares this exact name, add a Middle Initial or Suffix to tell your record apart, or contact the studio for help.`,
        'error');
      return;
    }
    rpcFail('step2Alert', error);
    return;
  }

  // loadDashboard opens the schedule modal if this school has booking enabled and
  // the student has no booking yet; "Skip for now" just leaves them on the dashboard.
  await loadDashboard(data);
});

/* -------------------- BOOTSTRAP: check session on load -------------------- */
(async function init(){
  const oauthRaw = sessionStorage.getItem(OAUTH_KEY);
  if (oauthRaw) {
    sessionStorage.removeItem(OAUTH_KEY);
    let st = null;
    try { st = JSON.parse(oauthRaw); } catch (err) {}
    if (st) { await handleOAuthReturn(st); return; }
  }

  // "Continue with Google" on the main website's login modal lands here as ?google=1.
  // Already signed in: go straight to the dashboard. Otherwise start Google sign-in right away.
  if (new URLSearchParams(window.location.search).get('google') === '1') {
    history.replaceState(null, '', window.location.pathname);
    // The spinner stays up the whole time: no portal login page flashes before Google.
    const token = getSession();
    if (token) {
      const { data: profile, error } = await sb.rpc('student_get_profile', { p_token: token });
      if (!error && profile) {
        if (isPendingRegistration(profile)) await showStep2(profile);
        else await loadDashboard(profile);
        return;
      }
      clearSession();   // old or expired session: just sign in again with Google, no "session expired" page
    }
    const { error } = await startOAuth({ mode: 'login', provider: 'google' });
    if (error) {
      sessionStorage.removeItem(OAUTH_KEY);
      showView('login');
      alertBox('loginAlert', escapeHtml(error.message), 'error');
    }
    return;
  }

  if (getSession()) {
    await enterPortal();
  } else if (/^\/register\/?$/.test(window.location.pathname)) {
    // gradprostudios.com/register without a sign-in: the main website opens its register modal.
    window.location.replace('/?register');
  } else {
    const params = new URLSearchParams(window.location.search);
    showView(params.get('view') === 'register' ? 'register' : 'login');
  }
})();

/* -------------------- INACTIVITY AUTO-LOGOUT (5 min) -------------------- */
const INACTIVITY_LIMIT_MS = 5 * 60 * 1000;
let inactivityTimer = null;

function resetInactivityTimer(){
  clearTimeout(inactivityTimer);
  inactivityTimer = setTimeout(() => {
    if (getSession()) signOutStudent('You were logged out due to inactivity.');
  }, INACTIVITY_LIMIT_MS);
}

['mousemove', 'keydown', 'click', 'scroll', 'touchstart'].forEach(evt => {
  document.addEventListener(evt, resetInactivityTimer, { passive: true });
});

resetInactivityTimer();

/* -------------------- COOKIE CONSENT BANNER -------------------- */
const COOKIE_CONSENT_KEY = 'gpsCookieConsent';

function showCookieBannerIfNeeded(){
  const banner = document.getElementById('cookieBanner');
  if (!banner) return;
  const alreadyAccepted = localStorage.getItem(COOKIE_CONSENT_KEY) === 'accepted';
  if (!alreadyAccepted) {
    banner.classList.remove('hidden');
  }
}

document.getElementById('cookieAcceptBtn').addEventListener('click', () => {
  localStorage.setItem(COOKIE_CONSENT_KEY, 'accepted');
  document.getElementById('cookieBanner').classList.add('hidden');
});

showCookieBannerIfNeeded();

/* -------------------- PHOTOS: soft-copy links delivered by the studio (table photo_deliveries) --------------------
   The studio's Apps Script shares each student's Drive folder and saves the link. The link is open for 7 days;
   the first time the student opens it, it stays open 7 days from then. After that the server stops returning it. */
const PHOTO_LABEL = { edited: 'Edited photos', raw: 'RAW photos' };
let photoDeliveries = [];

function photoDate(iso){
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: MANILA_TZ });
}
function photoIsOpen(d){ return !!d.url && new Date(d.expires_at) > Date.now(); }

function photoRowHTML(d){
  const label = PHOTO_LABEL[d.kind] || 'Photos';
  if (!photoIsOpen(d)) {
    return `<div class="notice-row full"><div class="notice-title">${label}<span class="appt-status">Expired</span></div>
      <div class="notice-body">This link closed on ${photoDate(d.expires_at)}. If you still need these photos, message the studio.</div></div>`;
  }
  const days = Math.max(1, Math.ceil((new Date(d.expires_at) - Date.now()) / 86400000));
  const when = `Open until ${photoDate(d.expires_at)} (${days} day${days === 1 ? '' : 's'} left).`;
  const firstOpen = d.first_opened_at ? '' : ' Once you open it, you have 7 days from then to save your photos.';
  return `<div class="notice-row full"><div class="notice-title">${label}<span class="appt-status confirmed">Ready</span></div>
    <div class="notice-body">${when}${firstOpen}
It opens in Google Drive. Tap <strong>Download all</strong> (or the ⋮ menu, then Download) to save everything. Use Wi-Fi if you can.</div>
    <div class="notice-meta"><a class="btn btn-primary btn-inline" href="${escapeHtml(d.url)}" target="_blank" rel="noopener" data-photo-kind="${escapeHtml(d.kind)}">Open ${d.kind === 'raw' ? 'RAW photos' : 'edited photos'}</a></div></div>`;
}

function renderPhotos(){
  const list = document.getElementById('softCopyList');
  if (list) {
    list.innerHTML = photoDeliveries.length
      ? photoDeliveries.map(photoRowHTML).join('')
      : '<div class="stub-empty">No photos yet. When your photos are ready, they will appear here and on your dashboard.</div>';
  }
  const box = document.getElementById('dbPhotos');
  if (!box) return;
  const open = photoDeliveries.filter(photoIsOpen);
  box.hidden = !open.length;
  if (!open.length) { box.innerHTML = ''; return; }
  const what = open.map(d => `${PHOTO_LABEL[d.kind] || 'Photos'} until ${photoDate(d.expires_at)}`).join(' · ');
  box.innerHTML = `<span class="dbx-ic red" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-8 8"/></svg></span>
    <div class="dbx-photos-text"><strong>Your photos are ready</strong><span>${escapeHtml(what)}. Save them before the link closes.</span></div>
    <button type="button" class="btn btn-primary" data-goto-tab="tab-images">View photos</button>`;
}

async function refreshPhotos(){
  const token = getSession();
  if (!token) return;
  const box = document.getElementById('dbPhotos');
  if (box) box.hidden = true;                      // never show the previous login's banner
  const { data, error } = await rpc('student_photo_deliveries', { p_token: token });
  if (error) console.warn('photos:', error.message);
  photoDeliveries = (!error && Array.isArray(data)) ? data : [];
  renderPhotos();
}

document.getElementById('dbPhotos')?.addEventListener('click', (e) => {
  const go = e.target.closest('[data-goto-tab]');
  if (go) { showTab(go.dataset.gotoTab); window.scrollTo(0, 0); }
});

// Opening the link counts as the first download: record it (the link then stays open 7 days from now).
document.getElementById('softCopyList')?.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-photo-kind]');
  if (!a) return;
  const d = photoDeliveries.find(x => x.kind === a.dataset.photoKind);
  if (!d || d.first_opened_at) return;
  d.first_opened_at = new Date().toISOString();
  rpc('student_photo_opened', { p_token: getSession(), p_kind: d.kind }).then(({ data, error }) => {
    if (!error && data) d.expires_at = data;
    renderPhotos();
  });
});

/* -------------------- PHONES: keep the box being typed in above the on-screen keyboard -------------------- */
(function keepFieldAboveKeyboard(){
  if (!window.matchMedia || !window.matchMedia('(pointer: coarse)').matches) return;
  const vv = window.visualViewport;
  const TYPING = 'input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]):not([type="button"]):not([type="submit"]), textarea, select';
  let fullHeight = vv ? vv.height : window.innerHeight;
  let timer = null;

  const isTyping = (el) => !!(el && el.matches && el.matches(TYPING));
  function keyboardOpen(){
    if (!vv) return isTyping(document.activeElement);
    fullHeight = Math.max(fullHeight, vv.height);
    return isTyping(document.activeElement) && vv.height < fullHeight * 0.8;
  }
  function reveal(){
    const el = document.activeElement;
    document.body.classList.toggle('kb-open', keyboardOpen());
    if (!isTyping(el)) return;
    // Visible part of the screen (above the keyboard), in the same coordinates as getBoundingClientRect.
    const top = vv ? vv.offsetTop : 0;
    const height = vv ? vv.height : window.innerHeight;
    const r = el.getBoundingClientRect();
    // Search boxes (School, Course...) go near the top so their suggestion list fits above the keyboard;
    // other boxes go a little above the middle of what is visible.
    const target = el.dataset.suggest ? top + 70 : top + height * 0.4;
    const tooHigh = r.top < top + 60;
    const tooLow = el.dataset.suggest ? r.top > top + height * 0.35 : r.bottom > top + height - 24;
    if (!tooHigh && !tooLow) return;
    const box = scrollParent(el);
    if (box) box.scrollTop += r.top - target; else window.scrollBy(0, r.top - target);
  }
  function scrollParent(el){
    for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      const oy = getComputedStyle(p).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight) return p;
    }
    return null;
  }
  const later = (ms) => { clearTimeout(timer); timer = setTimeout(reveal, ms); };
  // The keyboard takes a moment to slide up, so check again once it has settled.
  document.addEventListener('focusin', (e) => { if (isTyping(e.target)) { later(120); setTimeout(reveal, 450); } });
  document.addEventListener('focusout', () => later(150));
  if (vv) vv.addEventListener('resize', () => later(60));
  window.addEventListener('orientationchange', () => { fullHeight = 0; later(400); });
})();
