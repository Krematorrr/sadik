// =========================================================================
// 1. КОНФИГУРАЦИЯ И ЖЕСТКО ЗАШИТЫЕ КЛЮЧИ (CLOUD + TELEGRAM)
// =========================================================================
const HARDCODED_CLOUD = {
  apiKey: '',
  binId: ''
};

const HARDCODED_TELEGRAM = {
  botToken: '',
  chatId: ''
};

const FIREBASE_CONFIG = {
  apiKey: "AIzaSyDeUCJf9UCJOlrLzDhb10EgDJdc-C68Avs",
  authDomain: "appulei.firebaseapp.com",
  projectId: "appulei",
  storageBucket: "appulei.firebasestorage.app",
  messagingSenderId: "113329898258",
  appId: "1:113329898258:web:bbeb4f2bfa8cfc234b69cb"
};

let fcmMessaging = null;
if (typeof firebase !== 'undefined' && typeof firebase.messaging === 'function') {
  try {
    if (!firebase.apps.length) firebase.initializeApp(FIREBASE_CONFIG);
    fcmMessaging = firebase.messaging();
  } catch (error) {
    console.warn('Системные уведомления недоступны', error);
  }
}

let disableAlerts = true; // Блокируем отправку уведомлений до загрузки облака

const STORAGE_KEY = 'kg_tracker_state_v6';
const CLOUD_CONFIG_KEY = 'kg_tracker_cloud_cfg_v1';

// --- БАЗОВЫЕ УТИЛИТЫ ДАТ ---
function toISODate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function roundMoney(amount) {
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

function hasDatedPayment(record) {
  return record.isPaid === true && typeof record.paidOn === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(record.paidOn) &&
    toISODate(new Date(record.paidOn + 'T12:00:00')) === record.paidOn &&
    Number.isFinite(record.paymentAmount) && record.paymentAmount >= 0;
}

function choosePaymentDate(title, apply, hint = 'Укажите день, когда внесли оплату.', initial = '') {
  const dialog = document.getElementById('paymentDialog');
  const input = document.getElementById('paymentDate');
  const form = document.getElementById('paymentForm');
  document.getElementById('paymentTitle').textContent = title;
  document.getElementById('paymentHint').textContent = hint;
  input.max = toISODate(new Date());
  input.value = initial || input.max;
  const snapshot = JSON.stringify([state.subscriptions, state.english, state.startDate, state.exceptions]);
  form.onsubmit = event => {
    event.preventDefault();
    const date = input.value;
    if (!form.reportValidity() || !scheduleISO(date) || date > toISODate(new Date())) return;
    if (snapshot !== JSON.stringify([state.subscriptions, state.english, state.startDate, state.exceptions])) {
      dialog.close();
      notifyUser('Данные изменились. Откройте оплату ещё раз.');
      return;
    }
    dialog.close();
    apply(date);
  };
  dialog.onclose = () => { if (!dialog.open) form.onsubmit = null; };
  dialog.showModal();
}

function setEnglishPackageDate(id, missingOnly = false) {
  const sub = enrichEnglishSubscriptions().find(s => s.id === id);
  if (!sub || (!missingOnly && (!sub.activeTotal || sub.paidLessonsCount !== sub.activeTotal))) return;
  const rows = englishPaymentRows(sub).filter(r=>!missingOnly || !r.date);
  if (!rows.length) return;
  const dates = new Set(rows.map(r => r.date));
  const title = 'Английский · абонемент №' + sub.index;
  choosePaymentDate(title, date => {
    if (dates.size > 1 && !confirm('Заменить разные даты оплаты всех уроков одной датой ' + formatHumanDate(date) + '?')) return;
    const next = structuredClone(state);
    const target = next.english.subscriptions.find(s => s.id === id);
    for (const row of rows) {
      const lesson = target.lessons.find(l => l.id === row.lesson);
      lesson.paidOn = date;
      lesson.paymentAmount = row.amount;
    }
    saveState(next);
  }, missingOnly ? 'Дата будет указана для записей без даты. Ранее указанные даты сохранятся.' :
    'Одна дата для всех оплаченных уроков этого абонемента, включая оплаты за другие месяцы. Общая сумма останется прежней.',
  dates.size === 1 ? rows[0].date : '');
}

function markPaidRecord(record, paid, amount, paidOn) {
  const wasPaid = record.isPaid === true;
  record.isPaid = paid;
  if (!paid) {
    delete record.paidOn;
    delete record.paymentAmount;
  } else if (!wasPaid) {
    record.paidOn = paidOn || toISODate(new Date());
    record.paymentAmount = roundMoney(Math.max(0, Number(amount) || 0));
  }
}

function copyPaidRecord(from, to) {
  markPaidRecord(to, false, 0);
  to.isPaid = from.isPaid === true;
  if (hasDatedPayment(from)) {
    to.paidOn = from.paidOn;
    to.paymentAmount = from.paymentAmount;
  }
}

function englishPaymentAmounts(sub, targetCount) {
  const price = sub.price || 5600;
  const active = sub.lessons.filter(l => l.status !== 'canceled');
  const marked = active.filter(l => l.isPaid);
  const dated = sub.lessons.filter(hasDatedPayment);
  const snapshots = dated.reduce((total, lesson) => total + lesson.paymentAmount, 0);
  const oldCount = marked.filter(l => !hasDatedPayment(l)).length;
  const fullyMarked = active.length > 0 && marked.length === active.length;
  const legacyDue = Math.max(0, roundMoney(price - snapshots));
  const undated = oldCount
    ? (fullyMarked ? legacyDue : Math.min(legacyDue, oldCount * Math.round(price / targetCount)))
    : 0;
  return {active, marked, fullyMarked, paidAmount: roundMoney(snapshots + undated)};
}

function markEnglishLessonPaid(sub, lesson, paid, paidOn) {
  if (!paid || lesson.isPaid) {
    markPaidRecord(lesson, paid, 0);
    return;
  }
  const targetCount = state.english.lessonsPerSub || 8;
  const {active, marked, paidAmount} = englishPaymentAmounts(sub, targetCount);
  const price = sub.price || 5600;
  const remaining = Math.max(0, roundMoney(price - paidAmount));
  const unit = roundMoney(price / targetCount);
  markPaidRecord(lesson, true, marked.length + 1 === active.length ? remaining : Math.min(unit, remaining), paidOn);
}

function formatHumanDate(isoStr) {
  if (!isoStr) return '—';
  const [y, m, d] = isoStr.split('-');
  return `${d}.${m}.${y}`;
}

function formatShortDate(isoStr) {
  if (!isoStr) return '—';
  const [y, m, d] = isoStr.split('-');
  return `${d}.${m}`;
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// --- ГЛОБАЛЬНЫЕ ПЕРЕМЕННЫЕ АНАЛИТИКИ ---
let analYear = new Date().getFullYear(), analMonth = new Date().getMonth();
let analFilter = 'all', analPeriodType = 'month';
let cachedSubStats = [], cachedEngStats = [], cachedCurrentSub = null;

function changeAnalyticMonth(offset) {
  const d = new Date(analYear, analMonth + offset, 1);
  analYear = d.getFullYear();
  analMonth = d.getMonth();
  render();
}

function changeAnalyticYear(offset) {
  analYear += offset;
  render();
}

function changeAnalyticPeriodType(type) {
  analPeriodType = type;
  render();
}

function changeAnalyticFilter(val) {
  analFilter = val;
  render();
}

// =========================================================================
// ТЕМНАЯ ТЕМА (DARK MODE)
// =========================================================================
function toggleTheme() {
  const isDark = document.documentElement.classList.toggle('dark');
  localStorage.setItem('uley_theme', isDark ? 'dark' : 'light');
  updateThemeIcon();

  // Добавляем эту строку, чтобы график перекрасился под новую тему
  if (typeof render === 'function') render();
}

function updateThemeIcon() {
  const isDark = document.documentElement.classList.contains('dark');
  const btn = document.getElementById('themeToggleBtn');
  if (btn) btn.innerHTML = isDark ? '☀️' : '🌙';
  
  const metaTheme = document.getElementById('themeColorMeta');
  if (metaTheme) {
    metaTheme.setAttribute('content', isDark ? '#0f172a' : '#ffffff');
  }
}

document.addEventListener('DOMContentLoaded', updateThemeIcon);

// =========================================================================
// 2. PWA SERVICE WORKER И СИСТЕМНЫЕ PUSH-УВЕДОМЛЕНИЯ
// =========================================================================
let deferredInstallPrompt = null;
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  document.getElementById('pwaInstallBanner')?.classList.remove('hidden');
});

async function installPWA() {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  const { outcome } = await deferredInstallPrompt.userChoice;
  if (outcome === 'accepted') {
    document.getElementById('pwaInstallBanner')?.classList.add('hidden');
  }
  deferredInstallPrompt = null;
}

function updatePushBadge() {
  const badge = document.getElementById('pushPermissionBadge');
  if (!badge) return;
  if (!('Notification' in window)) {
    badge.textContent = 'Не поддерживается';
    badge.className = 'px-2 py-0.5 text-[10px] font-bold rounded bg-rose-100 text-rose-800';
    return;
  }
  if (Notification.permission === 'granted') {
    badge.textContent = '✓ Включены';
    badge.className = 'px-2 py-0.5 text-[10px] font-bold rounded bg-emerald-100 text-emerald-800 border border-emerald-300';
  } else if (Notification.permission === 'denied') {
    badge.textContent = 'Заблокированы';
    badge.className = 'px-2 py-0.5 text-[10px] font-bold rounded bg-rose-100 text-rose-800';
  } else {
    badge.textContent = 'Не активированы';
    badge.className = 'px-2 py-0.5 text-[10px] font-bold rounded bg-amber-100 text-amber-800';
  }
}

async function requestSystemPushPermission() {
  if (!('Notification' in window)) {
    notifyUser('Ваше устройство или браузер не поддерживает системные уведомления.');
    return;
  }
  const perm = await Notification.requestPermission();
  updatePushBadge();
  if (perm === 'granted') {
    try {
      if (!fcmMessaging) throw new Error('Firebase SDK не загружен');
      const reg = await navigator.serviceWorker.ready;
      const token = await fcmMessaging.getToken({
        serviceWorkerRegistration: reg,
        vapidKey: 'BF_ukmnhgqHr1HY-xk549x3bIsZ0zUHbpEcWGl7P6Zhc8gGoN8YN3ADuNhouifDem_PSiTz2T10bDBxWRhxNccA'
      });

      if (token) {
        if (!Array.isArray(state.fcmTokens)) state.fcmTokens = [];
        if (!state.fcmTokens.includes(token)) state.fcmTokens.push(token);
        state.fcmToken = token;
        saveState();
      }
      triggerSystemPush('Детский клуб «Улей»', '✅ Push-уведомления успешно подключены!');
    } catch (e) {
      notifyUser('Ошибка получения Push-токена: ' + e.message);
    }
  } else {
    notifyUser('Разрешение не получено.');
  }
}

async function triggerSystemPush(title, body) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && reg.showNotification) {
        await reg.showNotification(title, {
          body,
          icon: './icon.jpg',
          badge: './icon.jpg',
          vibrate: [200, 100, 200],
          tag: 'uley-push-' + Date.now()
        });
        return;
      }
    }
    new Notification(title, { body, icon: './icon.jpg' });
  } catch (e) {}
}

function sendTestSystemPush() {
  if (!('Notification' in window) || Notification.permission !== 'granted') {
    requestSystemPushPermission();
    return;
  }
  triggerSystemPush('🐝 Детский клуб «Улей»',notificationSummary());
}

// =========================================================================
// 3. ИНИЦИАЛИЗАЦИЯ СОСТОЯНИЯ И ДАННЫХ
// =========================================================================
let activeMainTab = 'garden';
let highlightedSubIndex = null;
let expandedMonthsOverride = new Set();

const SUB_THEMES = [
  { name: 'Индиго', cardBorder: 'border-indigo-600', cardBg: 'bg-indigo-50/40 dark:bg-indigo-900/10', badge: 'bg-indigo-600 text-white', cellPlanned: 'bg-indigo-50/80 dark:bg-indigo-900/20 border-indigo-300 dark:border-indigo-700/50 text-indigo-950 dark:text-indigo-200 hover:bg-indigo-100 dark:hover:bg-indigo-900/40', cellBorderAccent: 'border-l-[3px] sm:border-l-4 border-l-indigo-600', dayPill: 'bg-indigo-200/80 dark:bg-indigo-800/80 text-indigo-900 dark:text-indigo-100' },
  { name: 'Океан', cardBorder: 'border-sky-600', cardBg: 'bg-sky-50/40 dark:bg-sky-900/10', badge: 'bg-sky-600 text-white', cellPlanned: 'bg-sky-50/80 dark:bg-sky-900/20 border-sky-300 dark:border-sky-700/50 text-sky-950 dark:text-sky-200 hover:bg-sky-100 dark:hover:bg-sky-900/40', cellBorderAccent: 'border-l-[3px] sm:border-l-4 border-l-sky-600', dayPill: 'bg-sky-200/80 dark:bg-sky-800/80 text-sky-900 dark:text-sky-100' },
  { name: 'Фуксия', cardBorder: 'border-fuchsia-600', cardBg: 'bg-fuchsia-50/40 dark:bg-fuchsia-900/10', badge: 'bg-fuchsia-600 text-white', cellPlanned: 'bg-fuchsia-50/80 dark:bg-fuchsia-900/20 border-fuchsia-300 dark:border-fuchsia-700/50 text-fuchsia-950 dark:text-fuchsia-200 hover:bg-fuchsia-100 dark:hover:bg-fuchsia-900/40', cellBorderAccent: 'border-l-[3px] sm:border-l-4 border-l-fuchsia-600', dayPill: 'bg-fuchsia-200/80 dark:bg-fuchsia-800/80 text-fuchsia-900 dark:text-fuchsia-100' },
  { name: 'Фиолет', cardBorder: 'border-violet-600', cardBg: 'bg-violet-50/40 dark:bg-violet-900/10', badge: 'bg-violet-600 text-white', cellPlanned: 'bg-violet-50/80 dark:bg-violet-900/20 border-violet-300 dark:border-violet-700/50 text-violet-950 dark:text-violet-200 hover:bg-violet-100 dark:hover:bg-violet-900/40', cellBorderAccent: 'border-l-[3px] sm:border-l-4 border-l-violet-600', dayPill: 'bg-violet-200/80 dark:bg-violet-800/80 text-violet-900 dark:text-violet-100' }
];

const defaultEnglishData = {
  defaultPrice: 5600,
  lessonsPerSub: 8,
  hidePastPeriods: false,
  subscriptions: [
    {
      id: 1,
      price: 5600,
      isPaid: false,
      hiddenManually: false,
      forceShow: false,
      lessons: [
        { id: 101, date: '2026-10-12', status: 'attended', isPaid: false, note: 'Проведено (Пн)' },
        { id: 102, date: '2026-10-15', status: 'attended', isPaid: false, note: 'Проведено' },
        { id: 103, date: '2026-10-20', status: 'planned', isPaid: false, note: '' },
        { id: 104, date: '2026-10-22', status: 'planned', isPaid: false, note: '' },
        { id: 105, date: '2026-10-27', status: 'planned', isPaid: false, note: '' },
        { id: 106, date: '2026-10-29', status: 'planned', isPaid: false, note: '' },
        { id: 107, date: '2026-11-03', status: 'planned', isPaid: false, note: '' },
        { id: 108, date: '2026-11-05', status: 'planned', isPaid: false, note: '' }
      ]
    }
  ]
};

const defaultState = {
  startDate: '2026-10-05',
  simulatedToday: toISODate(new Date()),
  hidePastPeriods: false,
  hideWeekends: false,
  pastAttendedStyle: 'green',
  defaultPrice: 28800,
  daysPerSub: 20,
  updatedAt: Date.now(),
  extraExpenses: [],
  subscriptions: [
    { id: 1, price: 28800, isPaid: true, hiddenManually: false, forceShow: false },
    { id: 2, price: 28800, isPaid: false, hiddenManually: false, forceShow: false },
    { id: 3, price: 28800, isPaid: false, hiddenManually: false, forceShow: false }
  ],
  exceptions: {
    '2026-10-06': 'missed',
    '2026-10-07': 'missed',
    '2026-10-08': 'missed',
    '2026-10-09': 'missed',
    '2026-11-04': 'holiday',
    '2026-12-31': 'holiday'
  },
  english: JSON.parse(JSON.stringify(defaultEnglishData)),
  telegram: {
    botToken: HARDCODED_TELEGRAM.botToken,
    chatId: HARDCODED_TELEGRAM.chatId,
    sentAlertsLog: {}
  }
};

function ensureDataIntegrity(targetState) {
  if (!targetState.telegram) targetState.telegram = { sentAlertsLog: {} };
  targetState.telegram.botToken = HARDCODED_TELEGRAM.botToken || targetState.telegram.botToken;
  targetState.telegram.chatId = HARDCODED_TELEGRAM.chatId || targetState.telegram.chatId;
  if (!targetState.telegram.sentAlertsLog) targetState.telegram.sentAlertsLog = {};

  if (!Array.isArray(targetState.extraExpenses)) targetState.extraExpenses = [];

  if (Array.isArray(targetState.subscriptions)) {
    const usedIds = new Set();
    targetState.subscriptions.forEach((sub, idx) => {
      const numId = Number(sub.id);
      if (!numId || numId > 100000 || usedIds.has(numId)) {
        sub.id = idx + 1;
        while (usedIds.has(sub.id)) sub.id++;
      }
      usedIds.add(sub.id);
      if (!hasDatedPayment(sub)) {
        delete sub.paidOn;
        delete sub.paymentAmount;
      }
    });
  }

  if (!targetState.english || !Array.isArray(targetState.english.subscriptions)) {
    targetState.english = JSON.parse(JSON.stringify(defaultEnglishData));
  } else {
    if (typeof targetState.english.hidePastPeriods !== 'boolean') {
      targetState.english.hidePastPeriods = false;
    }
    targetState.english.subscriptions.forEach(sub => {
      if (typeof sub.hiddenManually !== 'boolean') sub.hiddenManually = false;
      if (typeof sub.forceShow !== 'boolean') sub.forceShow = false;
      if (Array.isArray(sub.lessons)) {
        sub.lessons.forEach(l => {
          if (typeof l.isPaid !== 'boolean') {
            l.isPaid = Boolean(sub.isPaid && l.status !== 'canceled');
          }
          if (!hasDatedPayment(l)) {
            delete l.paidOn;
            delete l.paymentAmount;
          }
        });
      }
    });
  }
  reconcileEnglishDates(targetState);
  return targetState;
}

const REPLACEMENT_BACKUP_KEY = 'kg_tracker_previous_state_v1';
let lastLocalRaw = localStorage.getItem(STORAGE_KEY);
let hasLocalState = Boolean(lastLocalRaw || localStorage.getItem('kg_tracker_state_v5') || localStorage.getItem('kg_tracker_state_v4'));
let syncMeta = {};
let state = loadState();
let cloudConfig = loadCloudConfig();
const ATTENDANCE_HOUR = 14;
const initialCalendarTime = new Date();
state.simulatedToday = toISODate(initialCalendarTime);
let attendanceCutoffReached = initialCalendarTime.getHours() >= ATTENDANCE_HOUR;
let simulatedDateOverride = false;
let calendarRolloverTimer;

function isAttendanceDue(isoDate) {
  return isoDate < state.simulatedToday ||
    (isoDate === state.simulatedToday && !simulatedDateOverride && attendanceCutoffReached);
}

function isEnglishLessonCompleted(lesson) {
  return lesson.status === 'attended' ||
    (lesson.status === 'planned' && isAttendanceDue(lesson.date));
}

function syncCalendarDate() {
  const now = new Date();
  const today = toISODate(now);
  const nextCutoffReached = now.getHours() >= ATTENDANCE_HOUR;
  const calendarChanged = state.simulatedToday !== today || attendanceCutoffReached !== nextCutoffReached;
  attendanceCutoffReached = nextCutoffReached;
  if (!simulatedDateOverride && calendarChanged) {
    if (state.simulatedToday !== today) selectedGardenDay = "";
    state.simulatedToday = today;
    render();
  }

  clearTimeout(calendarRolloverTimer);
  const nextUpdate = new Date(now);
  nextUpdate.setHours(attendanceCutoffReached ? 24 : ATTENDANCE_HOUR, 0, 0, 0);
  calendarRolloverTimer = setTimeout(syncCalendarDate, nextUpdate - now);
}

function loadState() {
  const saved = lastLocalRaw || localStorage.getItem('kg_tracker_state_v5') || localStorage.getItem('kg_tracker_state_v4');
  if (saved) {
    try {
      const { __localSync, ...parsed } = JSON.parse(saved);
      const loaded = ensureDataIntegrity({ ...defaultState, ...parsed });
      syncMeta = __localSync && typeof __localSync === 'object' ? __localSync : {};
      return loaded;
    } catch (e) {}
  }
  return ensureDataIntegrity(JSON.parse(JSON.stringify(defaultState)));
}

function loadCloudConfig() {
  const saved = localStorage.getItem(CLOUD_CONFIG_KEY);
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      if (typeof parsed.apiKey === 'string' && typeof parsed.binId === 'string') return parsed;
    } catch (e) {}
  }
  return { ...HARDCODED_CLOUD };
}

// Local, one-step undo. Remote replacements and imports invalidate the snapshot.
let undoSnapshot = null;
let committedSnapshot = structuredClone(state);
let noticeTimer;
function askUser(message, action) {
  const dialog = document.getElementById('decisionDialog');
  if (dialog.open) return Promise.resolve(false);
  dialog.querySelector('p').textContent = message;
  dialog.querySelector('[value=yes]').textContent = action;
  dialog.returnValue = '';
  return new Promise(resolve=>{
    dialog.addEventListener('close',()=>resolve(dialog.returnValue === 'yes'),{once:true});
    dialog.showModal();
  });
}
function notifyUser(message, undo = false) {
  const bar = document.getElementById('noticeBar');
  const modal = !undo && [...document.querySelectorAll('dialog[open]')].at(-1);
  (modal || document.body).append(bar);
  bar.querySelector('span').textContent = message;
  bar.querySelector('button').hidden = !undo;
  bar.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(()=>bar.hidden=true,undo ? 4800 : 7500);
}
function resetUndo() {
  undoSnapshot = null;
  document.getElementById('undoLast').hidden = true;
  document.getElementById('noticeBar').hidden = true;
}
function undoLastChange() {
  if (!undoSnapshot) return;
  if (lastLocalRaw !== localStorage.getItem(STORAGE_KEY)) {
    resetUndo();
    return notifyUser('Данные изменены в другой вкладке. Обновите страницу.');
  }
  const restored = structuredClone(undoSnapshot);
  restored.simulatedToday = state.simulatedToday;
  restored.telegram = state.telegram;
  if (saveState(restored, false)) {
    resetUndo();
    notifyUser('Последнее изменение отменено');
  }
}

function persistLocal(nextState, nextMeta = syncMeta) {
  const raw = JSON.stringify({ ...nextState, __localSync: nextMeta });
  localStorage.setItem(STORAGE_KEY, raw);
  lastLocalRaw = raw;
  hasLocalState = true;
  if (state !== nextState) {
    committedSnapshot = structuredClone(nextState);
    resetUndo();
  }
  state = nextState;
  syncMeta = nextMeta;
}

function replaceLocal(nextState, nextMeta) {
  // A recoverable copy is required before replacing the current data.
  localStorage.setItem(REPLACEMENT_BACKUP_KEY, JSON.stringify(state, null, 2));
  persistLocal(nextState, nextMeta);
  updateRecoveryButton();
}

let cloudPushTimeout = null;

function saveState(nextState = state, allowUndo = true) {
  const previous = committedSnapshot;
  const content = ({updatedAt, simulatedToday, telegram, ...rest}) => JSON.stringify(rest);
  ensureDataIntegrity(nextState);
  try {
    persistLocal({ ...nextState, updatedAt: Date.now() });
  } catch (error) {
    state = structuredClone(previous);
    render();
    updateCloudBadge('⚠ Не сохранено', false);
    notifyUser('Изменения не сохранены на устройстве. Проверьте свободное место в браузере.');
    return false;
  }
  if (cloudConfig.apiKey && cloudConfig.binId) {
    clearTimeout(cloudPushTimeout);
    if (!syncMeta.hold) {
      updateCloudBadge('☁️ Ожидание...', true);
      cloudPushTimeout = setTimeout(() => pushToCloud(true), 1500);
    }
  }
  render();
  if (allowUndo && content(previous) !== content(state)) {
    undoSnapshot = previous;
    document.getElementById('undoLast').hidden = false;
    notifyUser('Сохранено на устройстве', true);
  }
  return true;
}

// Внедряем стили для плавной анимации вкладок (один раз)
if (!document.getElementById('swipeAnimationStyles')) {
  const style = document.createElement('style');
  style.id = 'swipeAnimationStyles';
  style.textContent = `
    @keyframes tabFadeIn {
      0% { opacity: 0;  }
      100% { opacity: 1;  }
    }
    .tab-animated { animation: tabFadeIn 0.15s cubic-bezier(0.4, 0, 0.2, 1) forwards; }
  `;
  document.head.appendChild(style);
}

const tabOffsets = new Map();
function switchMainTab(tab) {
  const main = document.querySelector('main');
  if (tab === activeMainTab) {
    main.scrollTop = 0;
    return;
  }
  tabOffsets.set(activeMainTab, main.scrollTop);
  activeMainTab = tab;
  if (tab === 'analytics') {
    const {subStats, dayMap} = calculateSchedule();
    renderAnalytics(subStats, enrichEnglishSubscriptions(), dayMap);
  }
  const sections = ['garden', 'english', 'analytics', 'settings'];

  sections.forEach(s => {
    const el = document.getElementById(s + 'Section');
    if (el) {
      if (s === tab) {
        el.classList.remove('hidden');
        el.classList.remove('tab-animated');
        void el.offsetWidth; // Принудительный reflow браузера для перезапуска анимации
        el.classList.add('tab-animated');
      } else {
        el.classList.add('hidden');
      }
    }
  });

  const titles = { 
    garden: '🐝 Детский сад', 
    english: '🎓 Английский',
    analytics: 'Аналитика',
    settings: '⚙️ Настройки' 
  };
  const headerTitle = document.getElementById('headerTitle');
  if (headerTitle) headerTitle.textContent = titles[tab] || 'Улей';

  sections.forEach(s => {
    const isAct = (s === tab);
    
    // Десктопное меню
    const deskBtn = document.getElementById('deskNav-' + s);
    if (deskBtn) {
      deskBtn.className = `flex items-center gap-3 w-full px-4 py-3 rounded-xl font-bold text-sm transition ${isAct ? 'text-indigo-600 bg-indigo-50 dark:bg-indigo-900/30 dark:text-indigo-400' : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800'}`;
      if (s === 'english') { deskBtn.className = deskBtn.className.replace('gap-3', 'justify-between'); }
    }

    // Мобильное меню (Pill-дизайн)
    const mobBg = document.getElementById('mobNavBg-' + s);
    const mobText = document.getElementById('mobNavText-' + s);
    if (mobBg && mobText) {
      mobBg.className = `px-4 py-1 rounded-2xl transition-colors flex items-center justify-center relative ${isAct ? 'bg-indigo-100 dark:bg-indigo-900/40' : 'bg-transparent'}`;
      mobText.className = `text-[10px] font-bold transition-colors mt-1 ${isAct ? 'text-indigo-700 dark:text-indigo-400' : 'text-slate-400 dark:text-slate-500'}`;
    }
  });

  updateMainBanner();
  main.scrollTop = tabOffsets.get(tab) || 0;
}

// =========================================================================
// 4. ЛОГИКА РАЗДЕЛА «АНГЛИЙСКИЙ ЯЗЫК»
// =========================================================================
const WEEKDAY_NAMES_FULL = ['Воскресенье', 'Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота'];
const WEEKDAY_NAMES_SHORT = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];

function getWeekdayName(isoStr, short = false) {
  if (!isoStr) return '—';
  const d = new Date(isoStr + 'T00:00:00');
  return short ? WEEKDAY_NAMES_SHORT[d.getDay()] : WEEKDAY_NAMES_FULL[d.getDay()];
}

function getNextTueThuDate(afterIsoStr, exceptions = state.exceptions) {
  let d = new Date(afterIsoStr + 'T00:00:00');
  let safety = 0;
  while (safety < 100) {
    safety++;
    d.setDate(d.getDate() + 1);
    const iso = toISODate(d);
    const day = d.getDay();
    const isHoliday = ['holiday','missed'].includes(exceptions[iso]);
    if ((day === 2 || day === 4) && !isHoliday) {
      return iso;
    }
  }
  return afterIsoStr;
}

// Сдвигаем только занятую часть расписания. Исходная дата нужна для отмены переноса.
function reconcileEnglishDates(targetState) {
  const today = toISODate(new Date());
  let previousEnd = '';
  for (const sub of targetState.english.subscriptions) {
    if (!Array.isArray(sub.lessons)) continue;
    const lessons = [...sub.lessons].sort((a, b) => a.date.localeCompare(b.date));
    const reserved = new Set(lessons.filter(l => l.status !== 'planned').map(l => l.date));
    let end = previousEnd;
    let shifted = false;
    let hasReplacement = false;
    for (const lesson of lessons) {
      if (lesson.status === 'canceled') continue;
      if (lesson.status === 'planned' && lesson.date >= today) {
        const original = lesson.beforeShift || lesson.date;
        let date = original < today ? lesson.date : original;
        if ((date <= end && (previousEnd || shifted || lesson.beforeShift)) ||
            (lesson.beforeShift && reserved.has(date))) {
          date = getNextTueThuDate(date > end ? date : end, targetState.exceptions);
          while (reserved.has(date)) {
            const next = getNextTueThuDate(date, targetState.exceptions);
            if (next === date) break;
            date = next;
          }
        }
        if (date !== original) {
          lesson.beforeShift = original;
          shifted = true;
        } else {
          delete lesson.beforeShift;
        }
        lesson.date = date;
      }
      if (lesson.date > end) end = lesson.date;
      if (lesson.replacementFor || lesson.note?.startsWith('Добавлено взамен пропуска')) {
        hasReplacement = true;
      }
    }
    previousEnd = shifted || hasReplacement ? end : '';
  }
}

function enrichEnglishSubscriptions() {
  const targetCount = state.english.lessonsPerSub || 8;
  return state.english.subscriptions.map((sub, sIdx) => {
    const orderedLessons = [...sub.lessons].sort((a, b) => a.date.localeCompare(b.date));
    let activeNumber = 0;
    let attendedCount = 0;
    let paidLessonsCount = 0;
    let canceledCount = 0;
    let activeDates = [];

    const unitPrice = roundMoney((sub.price || 5600) / targetCount);

    const enrichedLessons = orderedLessons.map(lesson => {
      const effectiveCompleted = isEnglishLessonCompleted(lesson);

      if (lesson.status === 'canceled') {
        canceledCount++;
        return { ...lesson, lessonNumber: null, effectiveCompleted: false, unitPrice: 0 };
      } else {
        activeNumber++;
        activeDates.push(lesson.date);
        if (effectiveCompleted) attendedCount++;
        if (lesson.isPaid) paidLessonsCount++;
        return { ...lesson, lessonNumber: activeNumber, effectiveCompleted, unitPrice };
      }
    });

    const startDate = activeDates.length > 0 ? activeDates[0] : (orderedLessons[0]?.date || null);
    const endDate = activeDates.length > 0 ? activeDates[activeDates.length - 1] : null;
    const remainingCount = Math.max(0, targetCount - attendedCount);

    const totalSubPrice = sub.price || 5600;
    const {paidAmount} = englishPaymentAmounts(sub, targetCount);
    const remainingToPay = Math.max(0, roundMoney(totalSubPrice - paidAmount));
    const isFullyPaid = remainingToPay === 0 && paidLessonsCount >= activeNumber && activeNumber > 0;

    const isPast = (remainingCount === 0) && endDate && (endDate < state.simulatedToday);

    return {
      ...sub, index: sIdx + 1, startDate, endDate, attendedCount, paidLessonsCount, paidAmount,
      remainingToPay, isFullyPaid, unitPrice, canceledCount, remainingCount, activeTotal: activeNumber,
      isPast, enrichedLessons
    };
  });
}

function isEngSubCurrentlyHidden(es) {
  if (es.hiddenManually) return true;
  if (state.english.hidePastPeriods && es.isPast && !es.forceShow) return true;
  return false;
}

function toggleEngHidePast(checked) {
  state.english.hidePastPeriods = checked;
  if (checked) state.english.subscriptions.forEach(s => s.forceShow = false);
  saveState();
}

function hideEngSubscription(subId, event) {
  if (event) event.stopPropagation();
  const sub = state.english.subscriptions.find(s => s.id === subId);
  if (sub) {
    sub.hiddenManually = true;
    sub.forceShow = false;
    saveState();
  }
}

function restoreSingleEngSubscription(subId) {
  const sub = state.english.subscriptions.find(s => s.id === subId);
  if (sub) {
    sub.hiddenManually = false;
    sub.forceShow = true;
    saveState();
    renderEngHiddenModalList();
  }
}

function openEngHiddenModal() {
  renderEngHiddenModalList();
  document.getElementById('engHiddenModal').classList.remove('hidden');
  document.getElementById('engHiddenModal').classList.add('flex');
}

function closeEngHiddenModal() {
  document.getElementById('engHiddenModal').classList.add('hidden');
  document.getElementById('engHiddenModal').classList.remove('flex');
}

function renderEngHiddenModalList() {
  const engStats = enrichEnglishSubscriptions();
  const hiddenSubs = engStats.filter(es => isEngSubCurrentlyHidden(es));
  const container = document.getElementById('engHiddenSubsList');

  if (hiddenSubs.length === 0) {
    container.innerHTML = `<div class="p-4 text-center text-xs text-slate-400 font-medium bg-slate-50 dark:bg-slate-800 rounded-xl">Нет скрытых абонементов английского.</div>`;
    return;
  }

  container.innerHTML = hiddenSubs.map(es => `
    <div class="p-3.5 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-xl flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
      <div>
        <div class="flex flex-wrap items-center gap-2">
          <span class="px-2 py-0.5 text-[10px] font-extrabold uppercase rounded bg-blue-600 text-white">Абонемент #${es.index}</span>
          <span class="text-xs font-extrabold text-slate-900 dark:text-white">${formatHumanDate(es.startDate)} — ${formatHumanDate(es.endDate)}</span>
        </div>
        <div class="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
          Посещено: <b>${es.attendedCount}/${es.activeTotal}</b> • Долг к доплате: <b>${es.remainingToPay.toLocaleString('ru-RU')} ₽</b>
        </div>
      </div>
      <div class="flex items-center gap-1.5 shrink-0 w-full sm:w-auto justify-end">
        <button onclick="restoreSingleEngSubscription(${es.id})" class="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-lg shadow-sm transition">
          👁 Открыть
        </button>
        <button onclick="deleteEngSubscription(${es.id}, ${es.index})" class="px-2.5 py-1.5 bg-rose-50 dark:bg-rose-900/30 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-800/50 text-xs font-bold rounded-lg">
          🗑
        </button>
      </div>
    </div>
  `).join('');
}

function showAllEngHiddenSubs() {
  state.english.hidePastPeriods = false;
  state.english.subscriptions.forEach(s => {
    s.hiddenManually = false;
    s.forceShow = false;
  });
  closeEngHiddenModal();
  saveState();
}

function managePayment(title, rows, remove, edit) {
  const dialog = document.getElementById('managePayment');
  const total = roundMoney(rows.reduce((n,r) => n + r.amount, 0)).toLocaleString('ru-RU') + ' ₽';
  const dates = [...new Set(rows.map(r => r.date ? formatHumanDate(r.date) : 'без даты'))];
  const summary = title + ' · ' + total;
  dialog.querySelector('h3').textContent = summary;
  dialog.querySelector('p').textContent = 'Оплата · ' + dates.join(', ');
  const snapshot = JSON.stringify([state.subscriptions,state.english]);
  const act = callback => {
    dialog.close();
    if (snapshot !== JSON.stringify([state.subscriptions,state.english])) return notifyUser('Данные изменились. Откройте оплату заново.');
    callback();
  };
  document.getElementById('paymentEdit').onclick = () => act(() => {
    if (edit) return edit();
    const row = rows[0];
    choosePaymentDate(title, date => changePaymentDate({...row,title},date), 'Меняется только дата платежа.', row.date);
  });
  document.getElementById('paymentRemove').onclick = () => act(() => {
    if (confirm('Снять отметку об оплате? ' + summary + '. Даты этих платежей будут удалены.')) remove();
  });
  dialog.showModal();
}

function toggleEngLessonPaid(subId, lessonId, paidOn, confirmed = false) {
  const sub = state.english.subscriptions.find(s => s.id === subId);
  if (!sub) return;
  const lesson = sub.lessons.find(l => l.id === lessonId);
  if (!lesson || lesson.status === 'canceled') return;

  if (lesson.isPaid && !confirmed) {
    const row = englishPaymentRows(enrichEnglishSubscriptions().find(s=>s.id===subId)).find(r=>r.lesson===lessonId);
    return managePayment(row.detail, [row], () => toggleEngLessonPaid(subId,lessonId,null,true));
  }
  if (!lesson.isPaid && !paidOn) {
    return choosePaymentDate('Урок ' + formatHumanDate(lesson.date), date => toggleEngLessonPaid(subId, lessonId, date));
  }
  markEnglishLessonPaid(sub, lesson, !lesson.isPaid, paidOn);
  const activeLessons = sub.lessons.filter(l => l.status !== 'canceled');
  sub.isPaid = activeLessons.length > 0 && activeLessons.every(l => l.isPaid);
  saveState();
}

function toggleEngSubPaidAll(subId, paidOn, confirmed = false) {
  const sub = state.english.subscriptions.find(s => s.id === subId);
  if (!sub) return;
  const activeLessons = sub.lessons.filter(l => l.status !== 'canceled');
  const allPaid = activeLessons.length > 0 && activeLessons.every(l => l.isPaid);
  if (!activeLessons.length) return;
  const stats = enrichEnglishSubscriptions().find(s=>s.id===subId);
  if (allPaid && !confirmed) {
    const rows = englishPaymentRows(stats).filter(r=>activeLessons.some(l=>l.id===r.lesson));
    return managePayment('Английский №' + stats.index + ' · уроков ' + rows.length, rows,
      () => toggleEngSubPaidAll(subId,null,true), () => setEnglishPackageDate(subId));
  }
  if (!allPaid && !paidOn) {
    return choosePaymentDate('Английский · оплата абонемента', date => toggleEngSubPaidAll(subId, date),
      'К оплате ' + stats.remainingToPay.toLocaleString('ru-RU') + ' ₽. Даты оплаченных уроков сохранятся.');
  }
  const nextState = !allPaid;

  sub.lessons.forEach(l => {
    if (l.status !== 'canceled') markEnglishLessonPaid(sub, l, nextState, paidOn);
  });
  sub.isPaid = nextState;
  saveState();
}

function toggleEngLessonCancel(subId, lessonId) {
  const sub = state.english.subscriptions.find(s => s.id === subId);
  if (!sub) return;
  const lesson = sub.lessons.find(l => l.id === lessonId);
  if (!lesson) return;

  moveEnglishLesson(sub, lesson);
  saveState();
}

// Calendar and English actions share one transfer, including the payment snapshot.
function moveEnglishLesson(sub, lesson, fromGarden = false) {
  const targetCount = state.english.lessonsPerSub || 8;

  if (lesson.status !== 'canceled') {
    if (fromGarden) lesson.gardenPreviousStatus = lesson.status;
    const priorPayment = {...lesson};
    const wasPaid = Boolean(lesson.isPaid);
    lesson.status = 'canceled';
    markPaidRecord(lesson, false, 0);
    if (!fromGarden && !lesson.note) lesson.note = 'Перенос (+1 занятие)';

    const activeCount = sub.lessons.filter(l => l.status !== 'canceled').length;
    if (fromGarden || activeCount < targetCount) {
      const lastDate = sub.lessons.reduce((max, l) => (l.date > max ? l.date : max), lesson.date);
      const nextDate = getNextTueThuDate(lastDate);
      let id = Date.now();
      while (sub.lessons.some(l => l.id === id)) id++;
      sub.lessons.push({
        id,
        date: nextDate,
        replacementFor: lesson.id,
        status: 'planned',
        isPaid: wasPaid,
        note: wasPaid ? 'Добавлено взамен пропуска (оплата перенесена)' : 'Добавлено взамен пропуска'
      });
      copyPaidRecord(priorPayment, sub.lessons.at(-1));
    } else if (hasDatedPayment(priorPayment)) {
      // A paid visit without a replacement still represents money already paid.
      copyPaidRecord(priorPayment, lesson);
    }
  } else {
    const prior = lesson.gardenPreviousStatus;
    const linked = ['planned', 'attended', 'unvisited_override'].includes(prior);
    lesson.status = linked ? prior : (lesson.date < state.simulatedToday ? 'attended' : 'planned');
    delete lesson.gardenPreviousStatus;
    if (!linked && lesson.note === 'Перенос (+1 занятие)') lesson.note = '';

    const activeLessons = sub.lessons.filter(l => l.status !== 'canceled');
    if (linked || activeLessons.length > targetCount) {
      let lastAddedIdx = sub.lessons.findIndex(l => l.replacementFor === lesson.id);
      if (!linked && lastAddedIdx === -1) {
        lastAddedIdx = sub.lessons.findLastIndex(l =>
          !l.replacementFor && l.status === 'planned' && l.note?.startsWith('Добавлено взамен пропуска')
        );
      }
      if (lastAddedIdx !== -1) {
        // A replacement may itself have moved again. Follow its own chain only.
        let removed = sub.lessons.splice(lastAddedIdx, 1)[0];
        while (removed.status === 'canceled') {
          const child = sub.lessons.findIndex(l => l.replacementFor === removed.id);
          if (child < 0) break;
          removed = sub.lessons.splice(child, 1)[0];
        }
        if (removed?.isPaid) copyPaidRecord(removed, lesson);
      }
    }
  }
}

// An explicit change to the replacement takes precedence over calendar undo.
function gardenReplacement(sub, lesson) {
  const seen = new Set();
  while (lesson?.gardenPreviousStatus && !seen.has(lesson.id)) {
    seen.add(lesson.id);
    lesson = sub.lessons.find(l => l.replacementFor === lesson.id);
  }
  return lesson;
}

function syncGardenLessons(iso, absent) {
  for (const sub of state.english.subscriptions) {
    for (const lesson of sub.lessons.filter(l => l.date === iso)) {
      if (absent && lesson.status !== 'canceled') {
        moveEnglishLesson(sub, lesson, true);
      } else if (!absent && lesson.status === 'canceled' && lesson.gardenPreviousStatus) {
        const replacement = gardenReplacement(sub, lesson);
        if (replacement?.status === 'planned' && !replacement.editedReplacement) {
          moveEnglishLesson(sub, lesson, true);
        }
      }
    }
  }
}

function toggleEngLessonAttended(subId, lessonId) {
  const sub = state.english.subscriptions.find(s => s.id === subId);
  if (!sub) return;
  const lesson = sub.lessons.find(l => l.id === lessonId);
  if (!lesson || lesson.status === 'canceled') return;

  const isCurrentlyDone = isEnglishLessonCompleted(lesson);
  if (isCurrentlyDone) {
    lesson.status = 'unvisited_override';
  } else {
    lesson.status = 'attended';
  }
  saveState();
}

function editLesson(button) {
  const editor = button.closest('.lesson-card').querySelector('.lesson-editor');
  editor.hidden = false;
  editor.querySelector(button.classList.contains('lesson-note') ? '[type=text]' : '[type=date]').focus();
}

function saveLessonEdit(event, subId, lessonId) {
  event.preventDefault();
  const lesson = state.english.subscriptions.find(s=>s.id===subId)?.lessons.find(l=>l.id===lessonId);
  const fields = event.currentTarget.elements;
  if (!lesson || !scheduleISO(fields.date.value)) return;
  if (lesson.replacementFor && (lesson.date !== fields.date.value || lesson.note !== fields.note.value.trim())) lesson.editedReplacement = true;
  if (lesson.date !== fields.date.value) delete lesson.beforeShift;
  lesson.date = fields.date.value;
  lesson.note = fields.note.value.trim();
  saveState();
}

function changeEngLessonDate(subId, lessonId, newDate) {
  if (!newDate) return;
  const sub = state.english.subscriptions.find(s => s.id === subId);
  if (!sub) return;
  const lesson = sub.lessons.find(l => l.id === lessonId);
  if (lesson) {
    if (lesson.replacementFor && lesson.date !== newDate) lesson.editedReplacement = true;
    delete lesson.beforeShift;
    lesson.date = newDate;
    saveState();
  }
}

function changeEngLessonNote(subId, lessonId, newNote) {
  const sub = state.english.subscriptions.find(s => s.id === subId);
  if (!sub) return;
  const lesson = sub.lessons.find(l => l.id === lessonId);
  if (lesson) {
    if (lesson.replacementFor && lesson.note !== newNote) lesson.editedReplacement = true;
    lesson.note = newNote;
    saveState();
  }
}

function deleteEngLessonRow(subId, lessonId) {
  const sub = state.english.subscriptions.find(s => s.id === subId);
  if (!sub) return;
  if (sub.lessons.length <= 1) return;
  sub.lessons = sub.lessons.filter(l => l.id !== lessonId);
  saveState();
}

function addManualEngLessonRow(subId) {
  const sub = state.english.subscriptions.find(s => s.id === subId);
  if (!sub) return;
  const lastDate = sub.lessons.reduce((max, l) => (l.date > max ? l.date : max), state.simulatedToday);
  const nextDate = getNextTueThuDate(lastDate);
  sub.lessons.push({
    id: Date.now(),
    date: nextDate,
    status: 'planned',
    isPaid: false,
    note: ''
  });
  saveState();
}

function addEnglishSubscription() {
  appendEnglishSubscription(false);
  saveState();
}

function appendEnglishSubscription(isPaid, paidOn) {
  const subs = state.english.subscriptions;
  const nextId = subs.length > 0 ? Math.max(...subs.map(s => s.id)) + 1 : 1;
  const targetCount = state.english.lessonsPerSub || 8;

  let lastDate = state.simulatedToday;
  if (subs.length > 0) {
    const lastSub = subs[subs.length - 1];
    lastDate = lastSub.lessons.reduce((max, l) => (l.date > max ? l.date : max), lastDate);
  }

  const newLessons = [];
  let curDate = lastDate;
  for (let i = 0; i < targetCount; i++) {
    curDate = getNextTueThuDate(curDate);
    newLessons.push({
      id: Date.now() + i,
      date: curDate,
      status: 'planned',
      isPaid: false,
      note: ''
    });
  }

  if (isPaid) {
    const draft = {price: state.english.defaultPrice || 5600, lessons: newLessons};
    newLessons.forEach(l => markEnglishLessonPaid(draft, l, true, paidOn));
  }
  subs.push({
    id: nextId,
    price: state.english.defaultPrice || 5600,
    isPaid,
    hiddenManually: false,
    forceShow: false,
    lessons: newLessons
  });
}

function missingPaymentDate(sub) {
  return (sub.lessons || [sub]).some(r => r.isPaid && !hasDatedPayment(r));
}

function requirePaymentDates(sub) {
  if (!missingPaymentDate(sub)) return true;
  notifyUser('Сначала укажите дату старой оплаты в разделе «Аналитика» → «Без даты». Так сохранится исходная сумма.');
  render();
  return false;
}

function updateEngSubPrice(subId, val) {
  const sub = state.english.subscriptions.find(s => s.id === subId);
  if (sub && requirePaymentDates(sub)) {
    sub.price = Number(val) || 0;
    saveState();
  }
}

function deleteEngSubscription(subId, idx) {
  if (state.english.subscriptions.length <= 1) {
    notifyUser('Нельзя удалить единственный абонемент английского.');
    return;
  }
  if (confirm(`Удалить Абонемент английского #${idx}?`)) {
    state.english.subscriptions = state.english.subscriptions.filter(s => s.id !== subId);
    saveState();
    renderEngHiddenModalList();
  }
}

function updateEngBasePrice(val) {
  const price = Number(val) || 5600;
  state.english.defaultPrice = price;
  state.english.subscriptions.forEach(s => { if (!s.isPaid && !missingPaymentDate(s)) s.price = price; });
  saveState();
}

// =========================================================================
// 5. ЛОГИКА ДОПОЛНИТЕЛЬНЫХ РАСХОДОВ (БАНКОВСКАЯ МОДЕЛЬ)
// =========================================================================
let editingExpenseId = null;

function openExtraExpensesModal() {
  document.getElementById('newExpDate').value = state.simulatedToday;
  document.getElementById('newExpNote').value = '';
  document.getElementById('newExpAmount').value = '';

  document.getElementById('extraExpensesModal').classList.remove('hidden');
  document.getElementById('extraExpensesModal').classList.add('flex');
}

function closeExtraExpensesModal() {
  document.getElementById('extraExpensesModal').classList.add('hidden');
  document.getElementById('extraExpensesModal').classList.remove('flex');
}

function addExtraExpense() {
  const date = document.getElementById('newExpDate').value || state.simulatedToday;
  const note = document.getElementById('newExpNote').value.trim();
  const amount = Number(document.getElementById('newExpAmount').value);

  if (!Number.isFinite(amount) || amount <= 0) {
    notifyUser('Пожалуйста, введите сумму больше нуля.');
    return;
  }

  state.extraExpenses.push({
    id: Date.now(),
    date: date,
    amount: amount,
    note: note
  });

  state.extraExpenses.sort((a, b) => b.date.localeCompare(a.date));
  saveState();
  closeExtraExpensesModal();
}

function openEditExpenseModal(id) {
  const exp = state.extraExpenses.find(e => e.id === id);
  if (!exp) return;

  if (exp.saturday) return openSaturday(exp.date);
  editingExpenseId = id;
  document.getElementById('editExpDate').value = exp.date;
  document.getElementById('editExpNote').value = exp.note;
  document.getElementById('editExpAmount').value = exp.amount;

  document.getElementById('editExpenseModal').classList.remove('hidden');
  document.getElementById('editExpenseModal').classList.add('flex');
}

function closeEditExpenseModal() {
  editingExpenseId = null;
  document.getElementById('editExpenseModal').classList.add('hidden');
  document.getElementById('editExpenseModal').classList.remove('flex');
}

function saveEditedExpense() {
  if (!editingExpenseId) return;
  const exp = state.extraExpenses.find(e => e.id === editingExpenseId);
  if (exp) {
    const amount = Number(document.getElementById('editExpAmount').value);
    if (!Number.isFinite(amount) || amount <= 0) {
      notifyUser('Пожалуйста, введите сумму больше нуля.');
      return;
    }
    exp.date = document.getElementById('editExpDate').value || state.simulatedToday;
    exp.note = document.getElementById('editExpNote').value.trim();
    exp.amount = amount;

    state.extraExpenses.sort((a, b) => b.date.localeCompare(a.date));
    saveState();
  }
  closeEditExpenseModal();
}

function deleteExpenseFromEdit() {
  if (!editingExpenseId) return;
  if (confirm('Удалить эту запись расходов?')) {
    state.extraExpenses = state.extraExpenses.filter(e => e.id !== editingExpenseId);
    saveState();
    closeEditExpenseModal();
  }
}

// =========================================================================
// 6. АНАЛИТИКА И ФИНАНСЫ (КОНТЕКСТНЫЙ УЧЕТ + DUAL PROGRESS)
// =========================================================================
let trendMonths = 6;
function englishPaymentRows(s) {
  const rows = s.enrichedLessons.filter(l=>l.isPaid && (l.paidOn || l.status !== 'canceled'));
  const dated = rows.filter(l=>l.paidOn);
  const legacy = rows.filter(l=>!l.paidOn);
  const rest = roundMoney(s.paidAmount - dated.reduce((n,l)=>n+l.paymentAmount,0));
  const split = (price, n, i) => roundMoney(roundMoney(price*(i+1)/n) - roundMoney(price*i/n));
  return rows.map(l=>({date:l.paidOn || '',amount:l.paymentAmount ?? split(rest,legacy.length,legacy.indexOf(l)),
    id:s.id,lesson:l.id,detail:'Урок ' + formatHumanDate(l.date)}));
}

function financeModel(subStats, engStats, dayMap) {
  const today = state.simulatedToday;
  const garden = analFilter !== 'english', english = analFilter !== 'garden';
  const payments = [], services = [], packages = [], plan = [];
  const sum = rows => roundMoney(rows.reduce((a,r) => a + r.amount, 0));
  const split = (price, n, i) => roundMoney(roundMoney(price*(i+1)/n) - roundMoney(price*i/n));
  const monthStart = (iso, offset) => toISODate(new Date(+iso.slice(0,4), +iso.slice(5,7)-1+offset, 1));
  const horizon = monthStart(today, 2);
  function addPackage(sub, kind, count, dates, records) {
    const title = (kind === 'garden' ? 'Сад' : 'Английский') + ' №' + sub.index;
    const price = kind === 'garden' ? sub.price : sub.price || 5600;
    const paid = records.map(r => ({...r, title, kind}));
    payments.push(...paid);
    const visits = dates.map((date,i) => ({date, amount:split(price,count,i), kind}));
    services.push(...visits);
    packages.push({title,kind,price,count,paid,visits,start:sub.startDate,end:sub.endDate});
    const due = kind === 'garden' ? (sub.isPaid ? 0 : price) : sub.remainingToPay;
    if (due > 0) plan.push({title,date:sub.startDate || '',amount:due});
  }
  if (garden) for (const s of subStats) {
    addPackage(s,'garden',state.daysPerSub,s.attendedDates.filter(d=>dayMap[d].isCompletedVisit),
      s.isPaid ? [{date:s.paidOn || '',amount:s.paymentAmount ?? s.price,id:s.id}] : []);
  }
  if (english) for (const s of engStats) {
    addPackage(s,'english',state.english.lessonsPerSub || 8,
      s.enrichedLessons.filter(l=>l.effectiveCompleted && l.date<=today).map(l=>l.date),
      englishPaymentRows(s));
  }
  if (garden) for (const e of state.extraExpenses) {
    const row = {date:e.date,amount:e.amount,id:e.id,kind:e.saturday?'hourly':'extra',
      title:e.saturday?'Почасовая суббота':e.note || 'Дополнительный расход'};
    if (e.date > today) plan.push({...row,planned:true});
    else {
      payments.push(row);
      if (e.saturday) services.push(row);
    }
  }
  // Estimate only renewals beyond existing packages. Never append to application state.
  function project(last, count, price, isGarden) {
    if (!last || !count || !price) return;
    let date = last < today ? scheduleShift(today,-1) : last;
    let used = 0;
    while ((date = scheduleShift(date,1)) < horizon) {
      const day = new Date(date).getUTCDay(), ex = state.exceptions[date];
      if (ex === 'holiday' || ex === 'missed') continue;
      if (isGarden ? (!day || (day===6 && ex!=='saturday') || ex==='missed') : (day!==2 && day!==4)) continue;
      if (used++ % count === 0) plan.push({date, amount:price, estimate:true,
        title:isGarden?'Продление сада':'Продление английского'});
    }
  }
  if (garden) project(subStats.at(-1)?.endDate,state.daysPerSub,state.defaultPrice,true);
  if (english) project(engStats.at(-1)?.endDate,state.english.lessonsPerSub || 8,state.english.defaultPrice || 5600,false);
  const dated = payments.filter(r=>r.date && r.date<=today);
  const undated = payments.filter(r=>!r.date);
  const period = analPeriodType==='all' ? '' : String(analYear) +
    (analPeriodType==='month' ? '-'+String(analMonth+1).padStart(2,'0') : '');
  const start = period ? period+(period.length===4?'-01-01':'-01') : '0001-01-01';
  const end = period ? scheduleShift(monthStart(start,period.length===4?12:1),-1) : today;
  const cutoff = end < today ? end : today;
  const within = r => r.date.startsWith(period) && r.date<=today;
  const balances = packages.map(p=>{
    const used = p.visits.filter(r=>r.date<=cutoff);
    const paid = p.paid.filter(r=>r.date ? r.date<=cutoff : cutoff===today);
    return {...p, left:Math.max(0,p.count-used.length), credit:Math.max(0,roundMoney(sum(paid)-sum(used)))};
  });
  return {today, garden,english, sum,monthStart, dated,undated,within,services,balances,cutoff,start,end,
    plan:plan.sort((a,b)=>a.date.localeCompare(b.date)), history:dated.filter(within).sort((a,b)=>b.date.localeCompare(a.date))};
}

function changePaymentDate(row, date) {
  if (!scheduleISO(date) || date > toISODate(new Date())) return notifyUser('Выберите дату не позднее сегодняшней.');
  const next = structuredClone(state);
  const record = row.kind==='garden' ? next.subscriptions.find(s=>s.id===row.id)
    : next.english.subscriptions.find(s=>s.id===row.id)?.lessons.find(l=>l.id===row.lesson);
  if (!record?.isPaid || (record.paidOn || '')!==row.date) return notifyUser('Запись изменилась. Откройте её заново.');
  if (date===row.date || !confirm('Записать оплату «'+row.title+'» за '+formatHumanDate(date)+'?')) return;
  record.paidOn = date;
  record.paymentAmount = row.amount;
  saveState(next);
}

function renderAnalytics(subStats, engStats, dayMap) {
  const el = document.getElementById('analyticsContainer');
  if (!el) return;
  const m = financeModel(subStats,engStats,dayMap);
  const {sum,monthStart,history,undated,within,services,balances,cutoff,today,plan} = m;
  const money = n=>roundMoney(n).toLocaleString('ru-RU',{maximumFractionDigits:2})+' ₽';
  const label = iso=>new Date(iso+'T12:00:00').toLocaleDateString('ru-RU',{month:'long',year:'numeric'});
  const esc = escapeHtml;
  const panel = 'rounded-2xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900';
  const muted = 'text-xs text-slate-600 dark:text-slate-300';
  const button = 'rounded-lg border border-slate-300 px-2 py-2 dark:border-slate-600 dark:bg-slate-900';
  const row = (title,value,key='')=>`<div class="flex justify-between gap-2 py-1 text-sm"><span>${title}</span><b class="text-right shrink-0" data-metric="${key}">${value}</b></div>`;
  const card = (key,title,value,hint,color)=>`<div class="min-w-0 rounded-2xl p-3 ${color}"><div class="text-xs font-semibold">${title}</div><div class="my-1 text-lg font-bold tabular-nums" style="overflow-wrap:anywhere" data-metric="${key}">${value}</div><div class="text-xs">${hint}</div></div>`;
  const fold = (title,body,open=false)=>`<details class="${panel}" ${open?'open':''}><summary class="cursor-pointer font-semibold">${title}</summary><div class="mt-2">${body}</div></details>`;
  const by = (rows,kind)=>rows.filter(r=>r.kind===kind);
  const paid = sum(history), consumed = services.filter(within);
  const days = Object.values(dayMap).filter(within);
  const lessons = engStats.flatMap(s=>s.enrichedLessons).filter(within);
  const future = m.start>today;
  const credit = balances.reduce((n,p)=>n+p.credit,0);
  const next = monthStart(today,1);
  const upcoming = plan.filter(r=>(r.date>today || (r.estimate && r.date===today)) && r.date<monthStart(today,2));
  const pending = plan.filter(r=>r.date && r.date<=today && !r.estimate);
  const step = analPeriodType==='year'?'changeAnalyticYear':'changeAnalyticMonth';
  const options = (values,selected)=>values.map(([k,v])=>`<option value="${k}" ${selected===k?'selected':''}>${v}</option>`).join('');
  const plannedRows = plan.filter(r=>r.date>today && (analPeriodType==='all' || (r.date<=m.end && r.date>=m.start)) && !r.estimate);
  const summary = `<div class="flex flex-wrap gap-2 text-sm">
    <select aria-label="Направление" onchange="changeAnalyticFilter(this.value)" class="${button}">${options([['all','Всё'],['garden','Сад'],['english','Английский']],analFilter)}</select>
    <select aria-label="Период" onchange="changeAnalyticPeriodType(this.value)" class="${button}">${options([['month','Месяц'],['year','Год'],['all','Всё время']],analPeriodType)}</select></div>
    ${analPeriodType==='all'?'':`<div class="flex items-center justify-between font-semibold"><button class="${button}" aria-label="Предыдущий период" onclick="${step}(-1)">‹</button>${analPeriodType==='year'?analYear:label(m.start)}<button class="${button}" aria-label="Следующий период" onclick="${step}(1)">›</button></div>`}
    <div class="grid grid-cols-2 gap-2 lg:grid-cols-4">
    ${card('known','Оплачено',money(paid),'По известным датам','bg-indigo-100 text-indigo-950 dark:bg-indigo-950 dark:text-indigo-100')}
    ${card('services','Получено услуг',money(sum(consumed)),'По посещениям','bg-teal-100 text-teal-950 dark:bg-teal-950 dark:text-teal-100')}
    ${card('credit','Предоплата',future?'—':money(credit),future?'Период впереди':'На '+formatHumanDate(cutoff)+(undated.length && cutoff<today?' · без старых оплат':''),'bg-slate-200 text-slate-900 dark:bg-slate-800 dark:text-slate-100')}
    ${card('planned','Предстоит',money(sum(plannedRows)),'Без прогноза продлений','bg-amber-100 text-amber-950 dark:bg-amber-950 dark:text-amber-100')}
    </div>`;

  function direction(kind,title) {
    const isGarden = kind==='garden';
    const visits = by(consumed,kind);
    const actual = isGarden ? visits.concat(by(consumed,'hourly')) : visits;
    const packs = by(balances,kind);
    const active = packs.find(p=>p.start<=cutoff && cutoff<=p.end);
    const applicable = packs.filter(p=>p===active || p.credit>0 || p.visits.some(within));
    return fold(title+' · '+money(sum(actual)),row(isGarden?'Оплата абонементов':'Оплачено',money(sum(by(history,kind))),kind+'-paid')+
      row(isGarden?'Дни сада':'Проведено уроков',visits.length,kind+'-visits')+
      row(isGarden?'В среднем за день':'В среднем за урок',actual.length?money(sum(actual)/actual.length):'—',kind+'-average')+
      (isGarden ? row('Пропуски',days.filter(d=>d.status==='missed').length,'missed')+
      row('Почасовые субботы',by(consumed,'hourly').length,'hourly-visits')+
      row('За субботы',money(sum(by(history,'hourly'))),'saturday-paid')+
      row('Допрасходы',money(sum(by(history,'extra'))),'extra-paid')
      : row('Переносы и отмены',lessons.filter(l=>l.status==='canceled').length,'english-canceled')+
        row('Проведено без отметки оплаты',lessons.filter(l=>l.effectiveCompleted && !l.isPaid).length))+
      (future?'':row('Остаток на '+formatHumanDate(cutoff),active?active.left+(isGarden?' дн.':' зан.'):'Нет активного',kind+'-balance')+
        applicable.map(p=>`<div class="mt-2 border-t border-slate-400/40 pt-1 ${muted}">${p.title} · ${money(p.price/p.count)} за ${isGarden?'день':'урок'}<br>Окончание по плану ${formatHumanDate(p.end)} · осталось ${p.left} из ${p.count}${row('Предоплата',money(p.credit))}</div>`).join('')),true);
  }
  // Attendance follows the same cutoff and manual overrides as the calendar.
  function attendancePanel() {
    const buckets = new Map();
    function bucket(date) {
      const key = date.slice(0,7);
      if (!buckets.has(key)) buckets.set(key,{garden:0,english:0,moved:0});
      return buckets.get(key);
    }
    let gardenVisits = 0, englishVisits = 0;
    if (m.garden) {
      for (const day of days) {
        if (day.status === 'missed') bucket(day.date).garden++;
        if (day.isCompletedVisit) { gardenVisits++; bucket(day.date); }
      }
      for (const visit of by(consumed,'hourly')) {
        if (!dayMap[visit.date]?.isCompletedVisit) { gardenVisits++; bucket(visit.date); }
      }
    }
    if (m.english) for (const lesson of lessons) {
      if (lesson.status === 'canceled') bucket(lesson.date).moved++;
      else if (lesson.effectiveCompleted) { englishVisits++; bucket(lesson.date); }
      else if (lesson.status === 'unvisited_override' || isAttendanceDue(lesson.date)) bucket(lesson.date).english++;
    }
    const months = [...buckets.keys()].sort().reverse();
    const total = key=>months.reduce((n,k)=>n+buckets.get(k)[key],0);
    function rate(name,key,visits) {
      const count = visits+total(key);
      const value = count ? (100*visits/count).toLocaleString('ru-RU',{maximumFractionDigits:1})+'%' : '—';
      return `<div class="rate-row">${row(name,value,key+'-rate')}<progress aria-label="${name} · посещаемость" max="${count||1}" value="${visits}"></progress>
        <p class="${muted}">${count ? 'Посещено '+visits+' из '+count+' · пропуски '+total(key) : 'Нет прошедших занятий'}${key==='english'?' · переносы '+total('moved'):''}</p></div>`;
    }
    const lines = months.map(k=>{
      const b = buckets.get(k);
      return `<div class="absence-line"><span>${esc(label(k+'-01'))}</span>${m.garden?'<b>'+b.garden+'</b>':''}${m.english?'<b>'+b.english+'</b><span>'+b.moved+'</span>':''}</div>`;
    }).join('');
    return `<section class="${panel}" id="attendanceReport"><h2 class="font-bold">Посещаемость</h2>
      ${m.garden?rate('Сад','garden',gardenVisits):''}${m.english?rate('Английский','english',englishVisits):''}
      <details class="mt-2 text-sm"><summary class="font-semibold cursor-pointer">Пропуски по месяцам</summary>
      ${lines ? '<div class="absence-line"><span>Месяц</span>'+(m.garden?'<span>Сад</span>':'')+(m.english?'<span>Англ.</span><span>Переносы</span>':'')+'</div>'+lines : 'За период нет данных'}
      <p class="mt-2 ${muted}">Учитываются посещения и пропуски за выбранный период. Выходные без посещения, будущие даты и перенесённые уроки исключены из процента. Для просмотра нескольких месяцев выберите год или всё время.</p></details></section>`;
  }
  function endings() {
    function line(title,sub,remaining,unit) {
      if (!sub) return row(title,'Нет активного');
      return row(title+' №'+sub.index,formatHumanDate(sub.endDate))+
        '<p class="'+muted+'">Осталось по расписанию · '+remaining+' '+unit+'</p>';
    }
    const g = subStats.find(s=>s.endDate>=today && s.remainingVisits>0);
    const e = engStats.find(s=>s.endDate>=today && s.enrichedLessons.some(l=>l.date>=today && !l.effectiveCompleted && l.status==='planned'));
    const due = e?.enrichedLessons.filter(l=>l.date>=today && l.status==='planned' && !l.effectiveCompleted).length;
    return fold('Прогноз окончания абонементов',
      '<p class="'+muted+'">На '+formatHumanDate(today)+' · ближайший незавершённый период по текущему расписанию с учётом переносов.</p>'+
      (m.garden?line('Сад',g,g?.remainingVisits,'дн.'):'')+
      (m.english?line('Английский',e,due,'зан.'):''));
  }
  function compareYears() {
    const last = Number(today.slice(0,4));
    const current = analPeriodType==='all' ? last : analYear;
    if (current>last) return '';
    const partial = current===last && !today.endsWith('12-31');
    const limit = partial ? today.slice(5) : '12-31';
    const range = y=>m.dated.filter(r=>r.date.startsWith(y+'-') && r.date.slice(5)<=limit);
    const a=range(current), b=range(current-1);
    const delta=roundMoney(sum(a)-sum(b));
    const change = sum(b) ? (delta>0?'+':'')+(delta*100/sum(b)).toLocaleString('ru-RU',{maximumFractionDigits:1})+'%' : 'нет базы для %';
    const category = (title,kinds)=>{
      const amount = rows=>money(sum(rows.filter(r=>kinds.includes(r.kind))));
      return '<div class="year-line"><span>'+title+'</span><span>'+amount(b)+'</span><span>'+amount(a)+'</span></div>';
    };
    return fold('Сравнение расходов · '+(current-1)+' и '+current,
      '<p class="'+muted+'">'+(partial?'С 1 января по '+formatShortDate(today)+' каждого года. ':'Полные календарные годы. ')+'Только платежи с датой, с учётом фильтра.</p>'+
      '<div class="year-line"><span>Расходы</span><b>'+(current-1)+'</b><b>'+current+'</b></div>'+
      (m.garden?category('Сад',['garden','hourly']):'')+(m.english?category('Английский',['english']):'')+
      (m.garden?category('Дополнительно',['extra']):'')+
      '<div class="year-line"><b>Итого</b><b data-metric="year-before">'+money(sum(b))+'</b><b data-metric="year-now">'+money(sum(a))+'</b></div>'+
      row('Разница',(delta>0?'+':'')+money(delta),'year-delta')+'<p class="text-right '+muted+'">'+change+'</p>',analPeriodType==='year');
  }
  const trendEnd = monthStart(future?today:cutoff,0);
  const trend = Array.from({length:trendMonths},(_,i)=>{
    const date = monthStart(trendEnd,i-trendMonths+1);
    const match = r=>r.date.startsWith(date.slice(0,7));
    return {date,values:[sum(m.dated.filter(match)),sum(services.filter(match)),sum(by(m.dated,'extra').filter(match))]};
  });
  const peak = Math.max(1,...trend.flatMap(r=>r.values));
  const names = ['Платежи','Услуги','Из платежей · допрасходы'];
  const colors = ['#818cf8','#14b8a6','#f59e0b'];
  const diff = roundMoney(trend.at(-1).values[0]-trend.at(-2).values[0]);
  const previous = trend.at(-2).values[0];
  const percent = previous ? (diff>0?'+':'') + (diff/previous*100).toLocaleString('ru-RU',{maximumFractionDigits:1})+'%' :
    diff ? 'нет базы для сравнения' : 'без изменений';
  const year = analPeriodType === 'all' ? Number(today.slice(0,4)) : analYear;
  const yearRows = m.dated.filter(r=>r.date.startsWith(year+'-'));
  const annual = fold('Платежи за '+year+' год · '+money(sum(yearRows)),
    (m.garden ? row('Сад и субботы',money(sum(yearRows.filter(r=>['garden','hourly'].includes(r.kind)))),'year-garden') : '')+
    (m.english ? row('Английский за год',money(sum(by(yearRows,'english'))),'year-english') : '')+
    (m.garden ? row('Дополнительные расходы',money(sum(by(yearRows,'extra'))),'year-extra') : '')+
    '<p class="'+muted+'">По датам оплаты с учётом выбранного направления. Платежи без даты не включены.</p>',
    analPeriodType==='year');
  const chargeList = (rows) => rows.length ? rows.map(r => {
    const name = r.title || (r.kind==='garden' ? 'Сад' : 'Английский');
    const detail = r.detail ? ' · '+r.detail : '';
    return row(esc((r.date ? formatHumanDate(r.date)+' · ' : '')+name+detail),money(r.amount));
  }).join('') : 'Нет записей';
  const breakdown = {
    known:history, services:consumed,
    credit:future?[]:balances.filter(p=>p.credit>0).map(p=>({title:p.title, amount:p.credit})),
    planned:plannedRows
  };
  const chart = `<section class="${panel}"><div class="flex flex-wrap items-center justify-between gap-2"><h2 class="font-bold">Динамика</h2><select aria-label="Длина графика" class="${button} text-sm" onchange="trendMonths=Number(this.value);render()">${options([3,6,12].map(i=>[i,i+' мес.']),trendMonths)}</select></div>
    ${row('В среднем за месяц',money(trend.reduce((n,r)=>n+r.values[0],0)/trendMonths),'average')}
    ${row('К предыдущему месяцу',(diff>0?'+':'')+money(diff),'difference')}
    <p class="text-right text-sm font-bold" data-change>${percent}</p>
    ${trendEnd===monthStart(today,0)?'<p class="'+muted+'">Текущий месяц ещё идёт. Сравнение с полным предыдущим месяцем.</p>':''}
    <p class="${muted}">Платежи за календарные месяцы до ${formatHumanDate(future?today:cutoff)}. Включены месяцы без записей. Нажмите на месяц для детализации.</p>
    <div class="my-3 flex flex-wrap gap-2 ${muted}">${names.map((n,i)=>`<span><b style="color:${colors[i]}">●</b> ${n}</span>`).join('')}</div>
    ${trend.map(t=>`<details class="py-1"><summary class="cursor-pointer text-xs"><span class="inline-flex w-[90%] items-center gap-2"><span>${t.date.slice(5,7)}.${t.date.slice(2,4)}</span><span class="flex-1">${t.values.map((n,i)=>`<span style="display:block;height:5px;border-radius:4px;margin:2px 0;background:${colors[i]};width:${Math.max(0,n)*100/peak}%"></span>`).join('')}</span><b>${money(t.values[0])}</b></span></summary>${names.map((n,i)=>row(n,money(t.values[i]))).join('')}<button class="action" data-month-open="${t.date}">Открыть ${label(t.date)}</button></details>`).join('')}</section>`;
  const allRows = [...history,...undated,...plan.filter(r=>r.planned)];
  const recordIndices = new Map(allRows.map((r,i)=>[r,i]));
  function entry(r) {
    const i = recordIndices.get(r);
    return `<details class="border-t border-slate-400/40 py-2 text-sm"><summary class="cursor-pointer" style="overflow-wrap:anywhere">${r.kind==='english'?esc(r.detail):(r.date?formatHumanDate(r.date)+' · ':'')+esc(r.title)} · <b>${money(r.amount)}</b></summary>
      ${r.kind==='english' && r.date?'Оплата '+formatHumanDate(r.date):''}
      ${['extra','hourly'].includes(r.kind)?`<button class="${button}" data-edit="${i}">Изменить расход</button>`:
      `<form data-payment="${i}" class="mt-2 flex flex-wrap gap-2"><input class="${button} min-w-0" aria-label="Дата оплаты" type="date" required max="${toISODate(new Date())}" value="${r.date}"><button class="${button}">Сохранить дату</button></form>`}</details>`;
  }
  const listing = rows=>rows.map(r=>r.planned?entry(r):row((r.date?formatHumanDate(r.date)+' · ':'')+r.title,money(r.amount))).join('');
  const forecast = upcoming.filter(r=>r.date>=next);
  const current = upcoming.filter(r=>r.date<next);
  const budget = `<section class="${panel}"><h2 class="font-bold">Бюджет на ${label(next)}</h2>
    ${row('Прогноз',money(sum(forecast)),'forecast')}
    ${forecast.length ? row('Уже запланировано',money(sum(forecast.filter(r=>!r.estimate))),'forecast-known')+
      row('Ожидаемые продления',money(sum(forecast.filter(r=>r.estimate))),'forecast-renewals')+fold('Из чего складывается прогноз',listing(forecast)) :
      '<p class="'+muted+'">По текущим данным платежей не ожидается.</p>'}
    ${row('До конца текущего месяца',money(sum(current)),'upcoming')}${listing(current)}
    ${row('Не оплачено по начатым абонементам',money(sum(pending)),'outstanding')}${listing(pending)}
    ${plan.some(r=>!r.date) ? fold('Без даты начала',listing(plan.filter(r=>!r.date))) : ''}
    <p class="${muted}">На ${formatHumanDate(today)}. Продления оценены по текущим тарифам на первый день нового пакета, с учётом отмеченных исключений. Английский по вторникам и четвергам. Фактическая дата оплаты может отличаться.</p>
    ${plan.some(r=>r.date>=monthStart(today,2)) ? fold('Позднее',listing(plan.filter(r=>r.date>=monthStart(today,2)))) : ''}</section>`;
  // Group only the visible payments. A package can span several months.
  const packagesById = new Map(engStats.map(s=>[s.id,s]));
  function packageActions(s, rows, scope) {
    const all = englishPaymentRows(s);
    const missing = all.filter(r=>!r.date);
    const partial = s.paidLessonsCount < s.activeTotal;
    const actions = [];
    const primary = 'w-full rounded-xl bg-indigo-600 px-3 py-2.5 text-sm font-semibold text-white';
    if (partial) {
      actions.push(`<button class="${primary}" data-pay-rest="${s.index-1}">${s.paidLessonsCount?'Доплатить':'Оплатить период'} · ${money(s.remainingToPay)}</button>`);
    }
    if (partial) {
      const unpaid = s.enrichedLessons.filter(l=>!l.isPaid && l.status!=='canceled');
      actions.push(`<details><summary class="cursor-pointer py-1 text-sm font-semibold">Оплатить отдельный урок</summary>
        ${unpaid.map(l=>`<button data-pay-lesson="${s.index-1}" data-lesson-index="${s.enrichedLessons.indexOf(l)}" class="block w-full border-t border-slate-400/40 py-2 text-sm">Урок ${formatHumanDate(l.date)} · Оплатить</button>`).join('')}</details>`);
    }
    if (missing.length && scope==='legacy') {
      const label = missing.length===all.length && !partial ? 'Указать дату за весь период' : 'Указать дату для записей без даты';
      actions.push(`<button class="${partial?button+' w-full':primary}" data-package-date="${s.index-1}" data-missing="true">${label}</button>`);
    }
    if (s.isFullyPaid && (scope!=='legacy' || missing.length<all.length)) {
      actions.push(`<button class="${actions.length?button+' w-full':primary}" data-package-date="${s.index-1}">Изменить дату за весь период</button>`);
    }
    return `<div class="my-2 space-y-2 rounded-xl bg-slate-50 p-3 dark:bg-slate-800">
      <div class="${muted}">${formatHumanDate(s.startDate)} – ${formatHumanDate(s.endDate)} · оплачено ${s.paidLessonsCount} из ${s.activeTotal}</div>
      ${rows.length!==all.length?row('Всего оплачено',money(s.paidAmount)):''}
      ${actions.join('')}
    </div>`;
  }
  function groupedEntries(rows, scope) {
    const groups = new Map();
    for (const r of rows) {
      const key = r.kind==='english' ? r.id : r;
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(r);
    }
    return [...groups.values()].map(items=>{
      const first = items[0];
      if (first.kind!=='english') return entry(first);
      const s = packagesById.get(first.id);
      const dates = new Set(items.map(r=>r.date));
      const date = first.date ? (dates.size===1 ? formatHumanDate(first.date) : 'Разные даты') : '';
      return `<details data-english-group="${scope}" class="border-t border-slate-400/40 text-sm">
        <summary class="cursor-pointer py-3"><span class="inline-flex w-[91%] flex-wrap justify-between gap-1">
          <span>${first.title}</span><b>${money(sum(items))}</b></span>
          <span class="ml-4 block ${muted}">${date?date+' · ':''}Занятий: ${items.length}</span></summary>
        ${packageActions(s,items,scope)}
        <details class="mb-2"><summary class="cursor-pointer py-2 font-semibold text-indigo-700 dark:text-indigo-300">По занятиям</summary>
          ${items.map(entry).join('')}</details>
      </details>`;
    }).join('');
  }
  const visiblePackages = new Set(allRows.filter(r=>r.kind==='english').map(r=>r.id));
  const otherPackages = m.english ? engStats.filter(s=>s.activeTotal && !visiblePackages.has(s.id)) : [];
  const packageEditor = otherPackages.length ? fold('Другие абонементы английского',
    otherPackages.map(s=>`<details class="border-t border-slate-400/40 text-sm">
      <summary class="cursor-pointer py-3">Английский №${s.index} · ${s.isFullyPaid?'Оплачен': 'К оплате '+money(s.remainingToPay)}</summary>
      ${packageActions(s,[],'other')}</details>`).join('')) : '';
  el.innerHTML = summary+'<div id="chargeDetails" class="'+panel+'" hidden></div>'+attendancePanel()+endings()+annual+compareYears()+
    `<p class="${muted}">Услуги рассчитаны по цене пакета и посещениям с учётом почасовых суббот. Допрасходы входят только в платежи. Остатки рассчитаны по сохранённым данным.</p>`+
    (m.garden?direction('garden','Сад'):'')+(m.english?direction('english','Английский'):'')+
    fold('История операций',groupedEntries(history,'history') || 'Нет платежей за период')+
    fold('Без даты · <span data-metric="undated">'+money(sum(undated))+'</span>',
      `<p class="${muted}">Оценка по старым отметкам. Укажите дату, чтобы включить платёж в месяц.</p>`+groupedEntries(undated,'legacy'))+packageEditor+
    (analPeriodType==='all'?row('Всего с оплатами без даты',money(paid+sum(undated)),'all-paid'):'')+chart+budget;
  for (const [key,rows] of Object.entries(breakdown)) {
    const tile = el.querySelector('[data-metric="'+key+'"]').parentElement;
    const title = tile.firstElementChild.textContent;
    const detail = el.querySelector('#chargeDetails');
    tile.tabIndex = 0;
    tile.setAttribute('role','button');
    tile.setAttribute('aria-expanded','false');
    tile.setAttribute('aria-controls',detail.id);
    tile.onclick = () => {
      const close = tile.getAttribute('aria-expanded')==='true';
      el.querySelectorAll('[aria-controls="chargeDetails"]').forEach(t=>t.setAttribute('aria-expanded','false'));
      detail.hidden = close;
      if (!close) {
        tile.setAttribute('aria-expanded','true');
        detail.innerHTML = '<div class="flex items-center justify-between"><h3 class="font-bold">'+esc(title)+'</h3><button class="action">Свернуть</button></div>'+chargeList(rows);
        detail.querySelector('button').onclick = ()=>{tile.click();tile.focus();};
        detail.scrollIntoView({block:'nearest'});
      }
    };
    tile.onkeydown = e=>{if (['Enter',' '].includes(e.key)) {e.preventDefault();tile.click();}};
  }
  el.querySelectorAll('[data-month-open]').forEach(b=>b.onclick=()=>{
    analYear = Number(b.dataset.monthOpen.slice(0,4));
    analMonth = Number(b.dataset.monthOpen.slice(5,7))-1;
    analPeriodType = 'month';
    render();
    el.querySelector('[data-metric="known"]').parentElement.click();
    document.querySelector('main').scrollTop = 0;
  });
  el.querySelectorAll('[data-package-date]').forEach(b=>b.onclick=()=>setEnglishPackageDate(engStats[b.dataset.packageDate].id,b.dataset.missing==='true'));
  el.querySelectorAll('[data-pay-lesson]').forEach(b=>b.onclick=()=>{
    const s = engStats[b.dataset.payLesson];
    toggleEngLessonPaid(s.id,s.enrichedLessons[b.dataset.lessonIndex].id);
  });
  el.querySelectorAll('[data-pay-rest]').forEach(b=>b.onclick=()=>quickPayEnglish(String(engStats[b.dataset.payRest].id)));
  el.querySelectorAll('[data-payment]').forEach(form=>form.onsubmit=e=>{
    e.preventDefault();
    changePaymentDate(allRows[form.dataset.payment],form.querySelector('input').value);
  });
  el.querySelectorAll('[data-edit]').forEach(b=>b.onclick=()=>openEditExpenseModal(allRows[b.dataset.edit].id));
}


// =========================================================================
// 7. ЛОГИКА ДЕТСКОГО САДА И КАЛЕНДАРЯ
// =========================================================================
function calculateSchedule(data = state) {
  const totalSubscriptions = data.subscriptions.length;
  let currentValDate = new Date(data.startDate + 'T00:00:00');
  let currentSubIndex = 0;
  let attendedInCurrentSub = 0;

  const subStats = data.subscriptions.map((sub, idx) => ({
    ...sub, index: idx + 1, startDate: null, endDate: null, attendedCount: 0, completedCount: 0,
    missedCount: 0, missedDates: [], holidayDates: [], attendedDates: [], remainingVisits: 0, remainingAfterToday: 0, isPast: false
  }));

  const dayMap = {};
  let safetyCounter = 0;

  while (currentSubIndex < totalSubscriptions && safetyCounter < 2000) {
    safetyCounter++;
    const iso = toISODate(currentValDate);
    const dayOfWeek = currentValDate.getDay();
    const exception = data.exceptions[iso];
    const isWeekend = dayOfWeek === 0 || (dayOfWeek === 6 && exception !== 'saturday');

    let status = 'attended';
    if (isWeekend) status = 'weekend';
    else if (exception === 'holiday') status = 'holiday';
    else if (exception === 'missed') status = 'missed';

    const activeSub = subStats[currentSubIndex];

    if (!isWeekend && status !== 'holiday' && !activeSub.startDate) {
      activeSub.startDate = iso;
    }

    dayMap[iso] = {
      date: iso, status, availablePeriod: currentSubIndex + 1,
      subIndex: (!isWeekend && status !== 'holiday') ? (currentSubIndex + 1) : null,
      dayNumberInSub: null, isSubStart: false, isSubEnd: false, isCompletedVisit: false
    };

    if (status === 'attended') {
      attendedInCurrentSub++;
      activeSub.attendedCount++;
      activeSub.attendedDates.push(iso);
      dayMap[iso].dayNumberInSub = attendedInCurrentSub;

      if (attendedInCurrentSub === 1) dayMap[iso].isSubStart = true;

      if (isAttendanceDue(iso)) {
        dayMap[iso].isCompletedVisit = true;
        activeSub.completedCount++;
      } else {
        activeSub.remainingVisits++;
        // Keep the renewal reminder tied to dates strictly after today.
        if (iso > data.simulatedToday) activeSub.remainingAfterToday++;
      }

      activeSub.endDate = iso;

      if (attendedInCurrentSub === data.daysPerSub) {
        dayMap[iso].isSubEnd = true;
        currentSubIndex++;
        attendedInCurrentSub = 0;
      }
    } else if (status === 'missed') {
      if (!activeSub.startDate) activeSub.startDate = iso;
      activeSub.missedCount++;
      activeSub.missedDates.push(iso);
    } else if (status === 'holiday' && activeSub.startDate) {
      activeSub.holidayDates.push(iso);
    }

    currentValDate.setDate(currentValDate.getDate() + 1);
  }

  subStats.forEach(sub => {
    sub.isPast = (sub.endDate && sub.endDate < data.simulatedToday);
  });

  return { subStats, dayMap, lastCalculatedDate: toISODate(currentValDate) };
}

function isSubCurrentlyHidden(sub) {
  if (sub.hiddenManually) return true;
  if (state.hidePastPeriods && sub.isPast && !sub.forceShow) return true;
  return false;
}

function shiftWorkingDays(isoDate, offset) {
  let d = new Date(isoDate + 'T00:00:00');
  let steps = Math.abs(offset);
  const dir = offset > 0 ? 1 : -1;

  while (steps > 0) {
    d.setDate(d.getDate() + dir);
    const day = d.getDay();
    const iso = toISODate(d);
    const isWeekend = (day === 0 || day === 6);
    const isHoliday = state.exceptions[iso] === 'holiday';

    if (!isWeekend && !isHoliday) steps--;
  }
  return toISODate(d);
}

function saturdayExpense(iso) {
  return state.extraExpenses.find(e => e.saturday === true && e.date === iso);
}

function openSaturday(iso) {
  const form = document.getElementById('saturdayForm');
  form.reset();
  form.dataset.date = iso;
  const expense = saturdayExpense(iso);
  const full = state.exceptions[iso] === 'saturday';
  const info = calculateSchedule().dayMap[iso];
  const period = info?.availablePeriod;
  document.getElementById('saturdayTitle').textContent = 'Суббота, ' + formatHumanDate(iso);
  document.getElementById('saturdayPeriod').textContent = period
    ? 'Списать 1 день из периода №' + period
    : 'Для списания добавьте следующий период';
  form.querySelector('[value="full"]').disabled = !period;
  form.elements.visit.value = expense ? 'hourly' : full ? 'full' : '';
  form.elements.hours.value = expense?.hours ?? '';
  form.elements.price.value = expense?.rate ?? expense?.amount ?? '';
  document.getElementById('saturdayRemove').hidden = !full && !expense;
  updateSaturdayForm();
  document.getElementById('saturdayDialog').showModal();
}

function saturdayAmount(form) {
  const hours = form.elements.hours.valueAsNumber || 1;
  return Math.round(hours * form.elements.price.valueAsNumber * 100) / 100;
}

function updateSaturdayForm() {
  const form = document.getElementById('saturdayForm');
  const mode = form.elements.visit.value;
  const fields = document.getElementById('saturdayPrice');
  fields.hidden = fields.disabled = mode !== 'hourly';
  document.getElementById('saturdayRateLabel').textContent = form.elements.hours.value
    ? 'Стоимость часа, ₽' : 'Стоимость посещения, ₽';
  const amount = saturdayAmount(form);
  const valid = Number.isSafeInteger(Math.round(amount * 100)) && amount > 0;
  document.getElementById('saturdayTotal').textContent = valid
    ? 'Итого ' + amount.toLocaleString('ru-RU') + ' ₽' : '';
  document.getElementById('saturdaySave').disabled = !mode || (mode === 'hourly' && !valid);
}

function removeSaturday() {
  if (confirm('Убрать субботнее посещение и связанный с ним расход или списание дня?')) {
    saveSaturday(null);
  }
}

function saveSaturday(event) {
  event?.preventDefault();
  const form = document.getElementById('saturdayForm');
  const iso = form.dataset.date;
  const mode = event ? form.elements.visit.value : 'remove';
  const next = structuredClone(state);
  const expense = saturdayExpense(iso);
  if (expense) next.extraExpenses = next.extraExpenses.filter(e => e.id !== expense.id);
  if (next.exceptions[iso] === 'saturday') delete next.exceptions[iso];

  if (mode === 'full') {
    if (!calculateSchedule().dayMap[iso]) return;
    next.exceptions[iso] = 'saturday';
    const schedule = calculateSchedule(next);
    if (Object.keys(next.exceptions).some(date => next.exceptions[date] === 'saturday' &&
        date >= iso && !schedule.dayMap[date])) {
      notifyUser('Для всех выбранных суббот не хватает дней. Добавьте следующий период.');
      return;
    }
  } else if (mode === 'hourly') {
    const hours = form.elements.hours.valueAsNumber;
    const rate = form.elements.price.valueAsNumber;
    const amount = saturdayAmount(form);
    if (!form.reportValidity() || !Number.isFinite(amount) || amount <= 0) return;
    let id = expense?.id ?? Date.now();
    while (next.extraExpenses.some(e => e.id === id)) id++;
    next.extraExpenses.push({
      id, date: iso, amount, saturday: true,
      ...(hours ? { hours, rate } : {}),
      note: hours ? `Сад в субботу · ${hours} ч × ${rate} ₽` : 'Сад в субботу · почасовая оплата'
    });
    next.extraExpenses.sort((a, b) => b.date.localeCompare(a.date));
  }
  if (saveState(next)) document.getElementById('saturdayDialog').close();
}

let selectedGardenDay = '';
function gardenStatus(info) {
  if (!info) return 'Нет периода';
  if (info.status === 'missed') return 'Пропуск';
  if (info.status === 'holiday') return 'Выходной';
  return info.isCompletedVisit ? 'Посещено' : 'План';
}

function gardenActions(iso, info) {
  const normal = isAttendanceDue(iso) ? 'Посещение' : 'По плану';
  const transfers = state.english.subscriptions.flatMap(sub => sub.lessons
    .filter(l => l.date === iso && l.gardenPreviousStatus)
    .map(l => gardenReplacement(sub, l))
    .filter(l => l && l.status !== 'canceled')
    .map(l => formatHumanDate(l.date)));
  return `<div class="day-actions" role="group" aria-label="Статус дня">
    <b>${iso === state.simulatedToday ? 'Сегодня · ' : ''}${formatHumanDate(iso)} · ${gardenStatus(info)}</b>
    ${transfers.length ? `<span style="grid-column:1/-1" role="status">Английский перенесён на ${transfers.join(', ')}</span>` : ''}
    ${[['attended',normal],['missed','Пропуск'],['holiday','Выходной']].map(([key,label]) =>
      `<button type="button" data-status="${key}" aria-pressed="${info.status===key}" onclick="toggleDayStatus('${iso}','${key}')">${label}</button>`).join('')}
  </div>`;
}

function toggleDayStatus(isoDate, status) {
  if (isoDate < state.startDate) return; // Запрещаем кликать по пустым дням до старта трекера
  const d = new Date(isoDate + 'T00:00:00');
  if (d.getDay() === 6) return openSaturday(isoDate);
  if (d.getDay() === 0) return;

  const { subStats, dayMap } = calculateSchedule();
  if (!dayMap[isoDate]) return;
  if (!status) {
    selectedGardenDay = isoDate;
    document.querySelectorAll('.day-actions').forEach(el=>el.remove());
    document.querySelectorAll('.day-card[aria-pressed="true"]').forEach(el=>el.setAttribute('aria-pressed','false'));
    const cell = document.querySelector('[data-garden-date="'+isoDate+'"]');
    if (!cell) return;
    cell.setAttribute('aria-pressed','true');
    const cells = [...cell.parentElement.children];
    const columns = state.hideWeekends ? 5 : 7;
    const rowEnd = cells[Math.floor(cells.indexOf(cell) / columns) * columns + columns - 1];
    rowEnd.insertAdjacentHTML('afterend', gardenActions(isoDate,dayMap[isoDate]));
    rowEnd.nextElementSibling.scrollIntoView({block:'nearest'});
    return;
  }
  if (!['attended','missed','holiday'].includes(status)) return;
  const activeSub = subStats.find(s => !s.isPast);

  const isArchiveToggle = !activeSub || dayMap[isoDate].availablePeriod < activeSub.index;

  const current = state.exceptions[isoDate] || 'attended';
  const toStatus = status;
  if (current === toStatus) return;
  if (status === 'attended') delete state.exceptions[isoDate];
  else state.exceptions[isoDate] = status;
  selectedGardenDay = isoDate;
  if (current === 'attended' || status === 'attended') syncGardenLessons(isoDate, status !== 'attended');

  if (isArchiveToggle) {
    const wasConsuming = (current === 'missed' || current === 'holiday');
    const willConsume = (toStatus === 'missed' || toStatus === 'holiday');

    if (!wasConsuming && willConsume) {
      state.startDate = shiftWorkingDays(state.startDate, -1);
    } else if (wasConsuming && !willConsume) {
      state.startDate = shiftWorkingDays(state.startDate, 1);
    }
  }
  saveState();
}

function togglePaidStatus(subId, event, paidOn, confirmed = false) {
  if (event) event.stopPropagation();
  const sub = state.subscriptions.find(s => s.id === subId);
  if (!sub) return;
  if (sub.isPaid && !confirmed) {
    return managePayment('Сад №' + (state.subscriptions.indexOf(sub)+1),
      [{kind:'garden',id:sub.id,date:sub.paidOn || '',amount:sub.paymentAmount ?? sub.price}],
      () => togglePaidStatus(subId,null,null,true));
  }
  if (!sub.isPaid && !paidOn) {
    return choosePaymentDate('Сад · оплата периода', date => togglePaidStatus(subId, null, date));
  }
  markPaidRecord(sub, !sub.isPaid, sub.price, paidOn);
  saveState();
}

function hideSubscription(subId, event) {
  if (event) event.stopPropagation();
  const sub = state.subscriptions.find(s => s.id === subId);
  if (sub) {
    sub.hiddenManually = true;
    sub.forceShow = false;
    if (highlightedSubIndex) highlightedSubIndex = null;
    expandedMonthsOverride.clear();
    saveState();
  }
}

function restoreSingleSubscription(subId) {
  const sub = state.subscriptions.find(s => s.id === subId);
  if (sub) {
    sub.hiddenManually = false;
    sub.forceShow = true;
    saveState();
    renderHiddenModalList();
  }
}

function addArchivePeriod(type, paidOn) {
  if (type === 'garden' && !paidOn) return choosePaymentDate('Сад · архивный период', date => addArchivePeriod(type, date));
  if (type === 'garden') {
    if (!state.subscriptions) state.subscriptions = [];
    let curD = new Date(state.startDate + 'T00:00:00');
    let workdaysNeeded = state.daysPerSub || 20;

    while (workdaysNeeded > 0) {
      curD.setDate(curD.getDate() - 1);
      const day = curD.getDay();
      const iso = toISODate(curD);
      const isWeekend = (day === 0 || day === 6);
      const isHoliday = state.exceptions[iso] === 'holiday';

      if (!isWeekend && !isHoliday) {
        workdaysNeeded--;
      }
    }

    // Генерируем аккуратный порядковый ID (1, 2, 3...), игнорируя старые 13-значные таймстампы
    const validIds = state.subscriptions
      .map(s => Number(s.id) || 0)
      .filter(id => id > 0 && id < 100000);
    const nextId = validIds.length > 0 ? Math.max(...validIds) + 1 : 1;

    state.startDate = toISODate(curD);
    state.subscriptions.unshift({
      id: nextId, paidOn, paymentAmount: state.defaultPrice || 28800,
      price: state.defaultPrice || 28800,
      isPaid: true,
      hiddenManually: false,
      forceShow: false
    });
  }
  saveState();
}

function deleteSubscription(subId, subIndex, event) {
  if (event) event.stopPropagation();
  if (state.subscriptions.length <= 1) {
    notifyUser('Нельзя удалить единственный период в расписании.');
    return;
  }
  if (confirm(`Удалить Период #${subIndex} из расписания?`)) {
    state.subscriptions = state.subscriptions.filter(s => s.id !== subId);
    highlightedSubIndex = null;
    expandedMonthsOverride.clear();
    saveState();
    renderHiddenModalList();
  }
}

function updateSubPrice(subId, newPrice) {
  const sub = state.subscriptions.find(s => s.id === subId);
  if (sub && requirePaymentDates(sub)) { sub.price = Number(newPrice) || 0; saveState(); }
}

function updateBasePrice(val) {
  const price = Number(val) || 0;
  state.defaultPrice = price;
  state.subscriptions.forEach(s => { if (!s.isPaid && !missingPaymentDate(s)) s.price = price; });
  saveState();
}

function updateSimulatedToday(val) {
  if (!val) return;
  selectedGardenDay = '';
  simulatedDateOverride = true;
  state.simulatedToday = val;
  expandedMonthsOverride.clear();
  saveState();
}

function resetSimulatedToday() {
  simulatedDateOverride = false;
  syncCalendarDate();
  expandedMonthsOverride.clear();
  saveState();
}

function updatePastStyle(val) {
  state.pastAttendedStyle = val;
  saveState();
}

function toggleHidePast(checked) {
  state.hidePastPeriods = checked;
  if (checked) state.subscriptions.forEach(s => s.forceShow = false);
  expandedMonthsOverride.clear();
  saveState();
}

function toggleHideWeekends(checked) {
  state.hideWeekends = checked;
  saveState();
}

function toggleHidePastWeeks(checked) {
  state.hidePastWeeks = checked;
  saveState();
}

function toggleMonthHiddenWeeks(monthKey) {
  if (expandedMonthsOverride.has(monthKey)) expandedMonthsOverride.delete(monthKey);
  else expandedMonthsOverride.add(monthKey);
  render();
}

function selectSubHighlight(subIndex) {
  highlightedSubIndex = (highlightedSubIndex === subIndex) ? null : subIndex;
  render();
}

function addSubscription() {
  appendGardenPeriod(false);
  saveState();
}

function appendGardenPeriod(isPaid, paidOn) {
  if (!state.subscriptions) state.subscriptions = [];

  // Генерируем аккуратный порядковый ID (1, 2, 3...), игнорируя старые 13-значные таймстампы
  const validIds = state.subscriptions
    .map(s => Number(s.id) || 0)
    .filter(id => id > 0 && id < 100000);
  const nextId = validIds.length > 0 ? Math.max(...validIds) + 1 : 1;

  const sub = {
    id: nextId,
    price: state.defaultPrice,
    isPaid: false,
    hiddenManually: false,
    forceShow: false
  };
  markPaidRecord(sub, isPaid, sub.price, paidOn);
  state.subscriptions.push(sub);
}

function resetViewFilters() {
  highlightedSubIndex = null;
  state.hideWeekends = false;
  state.hidePastWeeks = false;
  expandedMonthsOverride.clear();
  saveState();
}

function openHiddenModal() {
  renderHiddenModalList();
  document.getElementById('hiddenModal').classList.remove('hidden');
  document.getElementById('hiddenModal').classList.add('flex');
}

function closeHiddenModal() {
  document.getElementById('hiddenModal').classList.add('hidden');
  document.getElementById('hiddenModal').classList.remove('flex');
}

function renderHiddenModalList() {
  const { subStats } = calculateSchedule();
  const hiddenSubs = subStats.filter(s => isSubCurrentlyHidden(s));
  const container = document.getElementById('hiddenSubsList');

  if (hiddenSubs.length === 0) {
    container.innerHTML = `<div class="p-4 text-center text-xs text-slate-400 font-medium bg-slate-50 dark:bg-slate-800 rounded-xl">Нет скрытых периодов.</div>`;
    return;
  }

  container.innerHTML = hiddenSubs.map(sub => `
    <div class="p-3.5 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-xl flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
      <div>
        <div class="flex items-center gap-2">
          <span class="px-2 py-0.5 text-[10px] font-extrabold uppercase rounded bg-slate-800 text-white">Период #${sub.index}</span>
          <span class="text-xs font-extrabold text-slate-900 dark:text-white">${formatHumanDate(sub.startDate)} — ${formatHumanDate(sub.endDate)}</span>
        </div>
        <div class="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
          Отхожено: <b>${sub.completedCount}/${state.daysPerSub}</b> • Пропусков: <b>+${sub.missedCount} дн.</b>
        </div>
      </div>
      <div class="flex items-center gap-1.5">
        <button onclick="restoreSingleSubscription(${sub.id})" class="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-lg">👁 Раскрыть</button>
        <button onclick="deleteSubscription(${sub.id}, ${sub.index})" class="px-2.5 py-1.5 bg-rose-50 dark:bg-rose-900/30 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-800/50 text-xs font-bold rounded-lg">🗑</button>
      </div>
    </div>
  `).join('');
}

function showAllHiddenSubs() {
  state.hidePastPeriods = false;
  state.subscriptions.forEach(s => { s.hiddenManually = false; s.forceShow = false; });
  expandedMonthsOverride.clear();
  closeHiddenModal();
  saveState();
}

// =========================================================================
// 8. УВЕДОМЛЕНИЯ И КОНТЕКСТНЫЕ ПЛАШКИ
// =========================================================================

// Кэш данных для мгновенного переключения между вкладками
window._cachedGardenBannerHtml = '';
window._cachedEnglishBannerHtml = '';

// Функция переключения плашки в зависимости от активной вкладки
function updateMainBanner() {
  // 1. Ищем глобальный контейнер
  let container = document.getElementById('paymentAlertContainer');
  
  // 2. Если контейнера нет — создаем его автоматически и ставим в самый верх <main>
  if (!container) {
    container = document.createElement('div');
    container.id = 'paymentAlertContainer';
    container.className = 'w-full mb-4 shrink-0 transition-all';
    
    // Ищем главный блок, куда сложить плашку (чтобы она не пряталась при смене вкладок)
    const mainContent = document.querySelector('main') || document.querySelector('.flex-1.overflow-y-auto');
    if (mainContent) {
      mainContent.prepend(container); // Вставляем в самый верх
    } else {
      return; // Если уж вообще нет структуры, тогда сдаемся
    }
  }

  const currentTab = typeof activeMainTab !== 'undefined' ? activeMainTab : 'garden';

  // На вкладках Аналитика и Настройки плашка всегда скрыта
  if (currentTab !== 'garden' && currentTab !== 'english') {
    container.innerHTML = '';
    container.classList.add('hidden');
    return;
  }

  // Вкладка Сад
  if (currentTab === 'garden') {
    if (window._cachedGardenBannerHtml) {
      container.innerHTML = window._cachedGardenBannerHtml;
      container.classList.remove('hidden');
    } else {
      container.innerHTML = '';
      container.classList.add('hidden');
    }
    return;
  }

  // Вкладка Английский
  if (currentTab === 'english') {
    if (window._cachedEnglishBannerHtml) {
      container.innerHTML = window._cachedEnglishBannerHtml;
      container.classList.remove('hidden');
    } else {
      container.innerHTML = '';
      container.classList.add('hidden');
    }
    return;
  }
}

// Генерация баннера Сада (вызывается из render)
function checkPaymentNotifications(subStats, currentSub) {
  window._cachedGardenBannerHtml = '';
  if (!prefs.gardenAlerts || !currentSub || !Array.isArray(subStats)) return;

  const daysLeft = currentSub.remainingAfterToday ?? 0;
  
  // Определяем, за какой абонемент мы сейчас должны платить
  // Если текущий не оплачен — платим за него. Если текущий оплачен — смотрим на следующий.
  const targetIndex = currentSub.isPaid ? currentSub.index + 1 : currentSub.index;
  const existingTarget = subStats.find(s => s.index === targetIndex);
  const targetSub = existingTarget || {
    index: targetIndex, 
    price: state.defaultPrice || 28800, 
    startDate: currentSub.endDate, // Для нового абонемента ставим условную дату старта
    isPaid: false 
  };

  // Показывать плашку, если:
  // 1. Текущий абонемент не оплачен (долг)
  // ИЛИ
  // 2. Текущий оплачен, но до его конца осталось <= 5 рабочих дней (готовим оплату за следующий)
  const isDebt = !currentSub.isPaid;
  const isTimeToPayNext = currentSub.isPaid && daysLeft <= 5 && !targetSub.isPaid;

  if (isDebt || (prefs.renewal && isTimeToPayNext)) {
    const alertMessage = isDebt 
      ? `Не оплачен текущий Период сада #${targetSub.index} с ${formatHumanDate(targetSub.startDate)}`
      : `Конец периода #${currentSub.index}: ${formatHumanDate(currentSub.endDate)}`;

    window._cachedGardenBannerHtml = `
      <div class="bg-white dark:bg-slate-900 p-4 sm:p-5 rounded-3xl border border-slate-200 dark:border-slate-800 border-l-4 border-indigo-500 shadow-sm flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 mb-4">
        <div>
          <div class="text-[11px] font-black uppercase tracking-wider text-indigo-600 dark:text-indigo-400">🐝 Детский сад: напоминание</div>
          <div class="text-sm font-bold text-slate-800 dark:text-white mt-1">${alertMessage}</div>
          <div class="text-xs text-slate-500 dark:text-slate-400 mt-0.5">К оплате Период сада #${targetSub.index}: ${targetSub.price.toLocaleString('ru-RU')} ₽.</div>
        </div>
        <button data-sub-id="${escapeHtml(String(existingTarget?.id ?? currentSub.id))}" data-next="${!existingTarget}" onclick="quickPayGarden(this.dataset.subId, this.dataset.next === 'true')" class="px-4 py-2 bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold rounded-xl transition shadow-sm shrink-0 cursor-pointer">
          ✓ Отметить #${targetSub.index} оплаченным
        </button>
      </div>
    `;
  }
}

// Генерация баннера Английского (вызывается из render)
function checkEnglishNotifications(engStats) {
  window._cachedEnglishBannerHtml = '';
  if (!prefs.englishAlerts) return;
  if (!Array.isArray(engStats) || engStats.length === 0) return;

  const activeEngSub = engStats.find(s => s.remainingCount > 0) || engStats[engStats.length - 1];
  if (!activeEngSub) return;

  // 1. Неоплаченные уроки в текущем абонементе
  if (activeEngSub.remainingToPay > 0) {
    const unpaidCount = (activeEngSub.activeTotal || 8) - (activeEngSub.paidLessonsCount || 0);
    window._cachedEnglishBannerHtml = `
      <div class="bg-white dark:bg-slate-900 p-4 sm:p-5 rounded-3xl border border-slate-200 dark:border-slate-800 border-l-4 border-blue-500 shadow-sm flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 mb-4">
        <div>
          <div class="text-[11px] font-black uppercase tracking-wider text-blue-600 dark:text-blue-400">🎓 Английский язык: напоминание</div>
          <div class="text-sm font-bold text-slate-800 dark:text-white mt-1">В Абонементе #${activeEngSub.index} не оплачено ${unpaidCount} ур.</div>
          <div class="text-xs text-slate-500 dark:text-slate-400 mt-0.5">К доплате: ${activeEngSub.remainingToPay.toLocaleString('ru-RU')} ₽ (${activeEngSub.unitPrice || 700} ₽/ур.).</div>
        </div>
        <button data-sub-id="${escapeHtml(String(activeEngSub.id))}" onclick="quickPayEnglish(this.dataset.subId)" class="px-4 py-2 bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold rounded-xl transition shadow-sm shrink-0 cursor-pointer">
          ✓ Оплатить долг (${activeEngSub.remainingToPay.toLocaleString('ru-RU')} ₽)
        </button>
      </div>
    `;
    return;
  }

  // 2. Осталось 1-2 занятия — напоминание о следующем абонементе
  if (prefs.renewal && activeEngSub.remainingCount <= 2) {
    const nextIndex = activeEngSub.index + 1;
    const nextSub = engStats.find(s => s.index === nextIndex);
    const nextIsPaid = nextSub && nextSub.remainingToPay === 0 && nextSub.paidLessonsCount >= nextSub.activeTotal;

    if (!nextIsPaid) {
      const defaultPrice = (activeEngSub.unitPrice || 700) * 8;
      window._cachedEnglishBannerHtml = `
        <div class="bg-white dark:bg-slate-900 p-4 sm:p-5 rounded-3xl border border-slate-200 dark:border-slate-800 border-l-4 border-blue-500 shadow-sm flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 mb-4">
          <div>
            <div class="text-[11px] font-black uppercase tracking-wider text-blue-600 dark:text-blue-400">🎓 Английский язык: напоминание</div>
            <div class="text-sm font-bold text-slate-800 dark:text-white mt-1">В Абонементе #${activeEngSub.index} осталось ${activeEngSub.remainingCount} ${activeEngSub.remainingCount === 1 ? 'занятие' : 'занятия'}</div>
            <div class="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Подготовьте оплату за Абонемент #${nextIndex}: ${defaultPrice.toLocaleString('ru-RU')} ₽ (8 ур.).</div>
          </div>
          <button data-sub-id="${escapeHtml(String(nextSub?.id ?? activeEngSub.id))}" data-next="${!nextSub}" onclick="quickPayEnglish(this.dataset.subId, this.dataset.next === 'true')" class="px-4 py-2 bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold rounded-xl transition shadow-sm shrink-0 cursor-pointer">
            ✓ Отметить #${nextIndex} оплаченным
          </button>
        </div>
      `;
    }
  }
}

function quickPayGarden(subId, payNext = false, paidOn) {
  if (!paidOn) return choosePaymentDate('Сад · оплата периода', date => quickPayGarden(subId, payNext, date));
  const subs = state.subscriptions;
  const index = subs.findIndex(s => String(s.id) === subId);
  if (index < 0) return;

  const sub = subs[index + Number(payNext)];
  if (sub) {
    markPaidRecord(sub, true, sub.price, paidOn);
  } else {
    appendGardenPeriod(true, paidOn);
  }
  saveState();
  render();
}

function quickPayEnglish(subId, payNext = false, paidOn) {
  if (!paidOn) {
    const stats = enrichEnglishSubscriptions();
    const index = stats.findIndex(s => String(s.id) === subId);
    if (index < 0) return;
    const due = stats[index + Number(payNext)]?.remainingToPay;
    return choosePaymentDate('Английский · оплата абонемента', date => quickPayEnglish(subId, payNext, date),
      (due == null ? '' : 'К оплате ' + due.toLocaleString('ru-RU') + ' ₽. ') + 'Даты оплаченных уроков сохранятся.');
  }
  const subs = state.english.subscriptions;
  const index = subs.findIndex(s => String(s.id) === subId);
  if (index < 0) return;

  const sub = subs[index + Number(payNext)];
  if (sub) {
    sub.lessons.forEach(l => { if (l.status !== 'canceled') markEnglishLessonPaid(sub, l, true, paidOn); });
    sub.isPaid = true;
  } else {
    appendEnglishSubscription(true, paidOn);
  }
  saveState();
  render();
}

function getAlertDatesForSub(sub) {
  const dates = sub.attendedDates;
  if (!dates || dates.length < 20) return [];
  return [
    { daysLeft: 5, date: dates[dates.length - 5] },
    { daysLeft: 3, date: dates[dates.length - 3] },
    { daysLeft: 1, date: dates[dates.length - 1] }
  ];
}

function updateCloudBadge(statusText, isOk = true) {
  const badge = document.getElementById('cloudSyncBadge');
  if (!badge) return;
  if (!cloudConfig.apiKey || !cloudConfig.binId) {
    badge.dataset.sync = 'off';
    badge.textContent = '☁️ Не подкл.';
    badge.className = 'cursor-pointer px-2.5 py-1 text-[10px] sm:text-xs font-bold rounded-full bg-slate-100 text-slate-600 border border-slate-300';
    return;
  }
  badge.textContent = statusText || '☁️ Синхр.';
  badge.dataset.sync = /Ожидание|Импорт|Есть обновление|Не отправлено/.test(statusText || '') ? 'pending' : isOk ? 'ok' : 'error';
  badge.className = isOk
    ? 'cursor-pointer px-2.5 py-1 text-[10px] sm:text-xs font-bold rounded-full bg-emerald-100 dark:bg-emerald-900/30 text-emerald-800 dark:text-emerald-400 border border-emerald-300 dark:border-emerald-800/50 hover:opacity-80 transition'
    : 'cursor-pointer px-2.5 py-1 text-[10px] sm:text-xs font-bold rounded-full bg-rose-100 dark:bg-rose-900/30 text-rose-800 dark:text-rose-400 border border-rose-300 dark:border-rose-800/50 hover:opacity-80 transition';
}

function openCloudModal() {
  document.getElementById('cloudApiKeyInput').value = cloudConfig.apiKey || '';
  document.getElementById('cloudBinIdInput').value = cloudConfig.binId || '';
  document.getElementById('cloudModal').classList.remove('hidden');
  document.getElementById('cloudModal').classList.add('flex');
}

function closeCloudModal() {
  document.getElementById('cloudModal').classList.add('hidden');
  document.getElementById('cloudModal').classList.remove('flex');
}

function showCloudMessage(msg, isError = false) {
  const el = document.getElementById('cloudStatusMsg');
  el.textContent = msg;
  el.className = `text-xs font-bold p-2.5 rounded-xl ${isError ? 'bg-rose-100 text-rose-800' : 'bg-emerald-100 text-emerald-800'}`;
  el.classList.remove('hidden');
}

function saveCloudConfig() {
  const nextConfig = {
    apiKey: document.getElementById('cloudApiKeyInput').value.trim(),
    binId: document.getElementById('cloudBinIdInput').value.trim()
  };
  localStorage.setItem(CLOUD_CONFIG_KEY, JSON.stringify(nextConfig));
  cloudConfig = nextConfig;
  clearTimeout(cloudPushTimeout);
  showCloudMessage('Настройки сохранены. Проверяем облачную копию.');
  if (cloudConfig.apiKey && cloudConfig.binId) pullFromCloud(true);
  else updateCloudBadge();
}

function normalizeIncomingState(raw) {
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    toISODate(new Date(value + 'T12:00:00')) === value;
  const money = n => typeof n === 'number' && Number.isFinite(n); // Keep valid legacy expenses as stored.
  const positiveInt = n => Number.isSafeInteger(n) && n > 0;
  const optionalBool = v => v === undefined || typeof v === 'boolean';
  const validPayment = obj => (obj.paidOn === undefined && obj.paymentAmount === undefined) ||
    (date(obj.paidOn) && money(obj.paymentAmount) && obj.paymentAmount >= 0);
  const check = (condition, name) => { if (!condition) throw new Error('Проверьте поле: ' + name); };
  const id = (v, name) => {
    const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
    check(positiveInt(n), name);
    return n;
  };
  const unique = (list, name) => check(new Set(list.map(item => item.id)).size === list.length, name + ': повторяющийся ID');
  check(record(raw), 'структура файла');
  const next = structuredClone(raw);
  delete next.__localSync;
  check(date(next.startDate), 'дата начала сада');
  check(Array.isArray(next.subscriptions) && next.subscriptions.length, 'периоды сада');
  next.subscriptions.forEach((sub, i) => {
    const name = 'период сада №' + (i + 1);
    check(record(sub) && money(sub.price) && optionalBool(sub.isPaid) && validPayment(sub), name);
    sub.id = id(sub.id, name);
  });
  unique(next.subscriptions, 'периоды сада');
  check(next.daysPerSub === undefined || positiveInt(next.daysPerSub) && next.daysPerSub <= 2000, 'дни в периоде');
  check(next.defaultPrice === undefined || money(next.defaultPrice), 'цена сада');
  if (next.exceptions !== undefined) {
    check(record(next.exceptions) && Object.entries(next.exceptions).every(([d, type]) =>
      date(d) && (['holiday', 'missed', 'attended'].includes(type) ||
        (type === 'saturday' && new Date(d + 'T00:00:00').getDay() === 6))), 'календарь исключений');
  }
  if (next.extraExpenses !== undefined) {
    check(Array.isArray(next.extraExpenses), 'дополнительные расходы');
    const saturdayDates = new Set();
    next.extraExpenses.forEach((item, i) => {
      const name = 'расход №' + (i + 1);
      check(record(item) && date(item.date) && money(item.amount) && (item.note === undefined || typeof item.note === 'string'), name);
      if (item.saturday !== undefined) {
        check(item.saturday === true && new Date(item.date + 'T00:00:00').getDay() === 6 &&
          !saturdayDates.has(item.date) && next.exceptions?.[item.date] !== 'saturday' &&
          item.amount > 0, name);
        if (item.hours !== undefined || item.rate !== undefined) {
          check(money(item.hours) && item.hours > 0 && item.hours <= 24 &&
            money(item.rate) && item.rate > 0 &&
            Math.round(item.hours * item.rate * 100) / 100 === item.amount, name);
        }
        saturdayDates.add(item.date);
      }
      item.id = id(item.id, name);
    });
    unique(next.extraExpenses, 'расходы');
  }
  if (next.english !== undefined) {
    const english = next.english;
    check(record(english) && Array.isArray(english.subscriptions), 'английский');
    check(english.lessonsPerSub === undefined || positiveInt(english.lessonsPerSub) && english.lessonsPerSub <= 2000, 'уроки в абонементе');
    check(english.defaultPrice === undefined || money(english.defaultPrice), 'цена английского');
    english.subscriptions.forEach((sub, i) => {
      const name = 'абонемент английского №' + (i + 1);
      check(record(sub) && Array.isArray(sub.lessons) && money(sub.price) && optionalBool(sub.isPaid), name);
      sub.id = id(sub.id, name);
      sub.lessons.forEach((lesson, j) => {
        const label = name + ', урок №' + (j + 1);
        check(record(lesson) && date(lesson.date) &&
          (lesson.gardenPreviousStatus === undefined || (lesson.status === 'canceled' &&
            ['planned','attended','unvisited_override'].includes(lesson.gardenPreviousStatus))) &&
          (lesson.beforeShift === undefined || date(lesson.beforeShift)) &&
          ['planned', 'attended', 'canceled', 'unvisited_override'].includes(lesson.status) &&
          optionalBool(lesson.isPaid) && validPayment(lesson) && (lesson.note === undefined || typeof lesson.note === 'string'), label);
        lesson.id = id(lesson.id, label);
      });
      unique(sub.lessons, name);
    });
    unique(english.subscriptions, 'абонементы английского');
  }
  if (next.telegram !== undefined) {
    check(record(next.telegram) && (next.telegram.sentAlertsLog === undefined || record(next.telegram.sentAlertsLog)) &&
      ['botToken', 'chatId'].every(key => next.telegram[key] === undefined || typeof next.telegram[key] === 'string'), 'настройки Telegram');
  }
  if (next.weekSchedules !== undefined) next.weekSchedules = validateWeekSchedules(next.weekSchedules);
  return ensureDataIntegrity({ ...structuredClone(defaultState), ...next });
}

function canonicalSyncData(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalSyncData).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    return '{' + Object.keys(value).filter(k => value[k] !== undefined).sort().map(key =>
      JSON.stringify(key) + ':' + canonicalSyncData(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

async function syncFingerprint(data) {
  const { updatedAt, simulatedToday, __localSync, ...shared } = data;
  // A simulated date and the local clock do not define a data revision.
  const canonical = canonicalSyncData(JSON.parse(JSON.stringify(shared)));
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

function syncStatus(badge, message, ok) {
  updateCloudBadge(badge, ok);
  if (message) showCloudMessage(message, !ok);
}

let cloudSyncQueue = Promise.resolve();

function queueCloudSync(action, silent) {
  cloudSyncQueue = cloudSyncQueue.then(() => syncWithCloud(action, silent)).catch(() => {
    syncStatus('☁️ Ошибка', 'Синхронизация не завершена. Проверьте сеть и настройки; локальные изменения сохранены.', false);
  });
  return cloudSyncQueue;
}

async function syncWithCloud(action, silent) {
  const { apiKey, binId } = cloudConfig;
  if (!apiKey || !binId) {
    if (!silent) showCloudMessage('Сначала сохраните API-ключ и ID базы.', true);
    return;
  }
  if (!silent && (document.getElementById('cloudApiKeyInput').value.trim() !== apiKey ||
                   document.getElementById('cloudBinIdInput').value.trim() !== binId)) {
    showCloudMessage('Сначала сохраните изменённые настройки облака.', true);
    return;
  }
  const originalRaw = lastLocalRaw;
  const sameConfig = () => apiKey === cloudConfig.apiKey && binId === cloudConfig.binId;
  const unchanged = () => sameConfig() && originalRaw === lastLocalRaw && originalRaw === localStorage.getItem(STORAGE_KEY);
  const snapshot = structuredClone(state);
  const hold = syncMeta.hold === true;
  const base = syncMeta.binId === binId ? syncMeta.base : null;
  const endpoint = `https://api.jsonbin.io/v3/b/${encodeURIComponent(binId)}`;
  const headers = { 'X-Master-Key': apiKey };
  const read = await fetch(endpoint + '/latest', { headers, cache: 'no-store', signal: AbortSignal.timeout(10000) });
  if (!read.ok) {
    syncStatus('☁️ Ошибка', 'Облачную копию не удалось прочитать. Замена данных не выполнялась.', false);
    return;
  }
  let remote;
  try {
    const record = (await read.json()).record;
    // A brand new, empty bin can be initialized explicitly, never by autosync.
    if (record && !Array.isArray(record) && typeof record === 'object' && Object.keys(record).length === 0) {
      if (action !== 'push' || silent || !unchanged() ||
          !confirm('Облачная база пуста. Записать в неё данные этого устройства?')) {
        syncStatus('☁️ База пуста', 'Автозапись не выполнялась. Для подключения пустой базы нажмите «Отправить в облако».', false);
        return;
      }
    } else {
      remote = normalizeIncomingState(record);
    }
  } catch (error) {
    syncStatus('☁️ Ошибка', 'Облачная копия не прошла проверку. Замена данных не выполнялась.', false);
    return;
  }
  const [localVersion, remoteVersion] = await Promise.all([syncFingerprint(snapshot), remote ? syncFingerprint(remote) : Promise.resolve(null)]);
  if (!unchanged()) {
    if (sameConfig()) syncStatus('☁️ Ожидание', 'Локальные данные изменились во время проверки. Повторите синхронизацию.', false);
    return;
  }
  const nextMeta = { binId, base: remoteVersion, hold: false };
  if (localVersion === remoteVersion) {
    persistLocal(state, nextMeta);
    syncStatus('☁️ Синхр.', 'Локальная и облачная копии совпадают.', true);
    return;
  }
  const localEdited = hold || (base ? localVersion !== base : hasLocalState);
  const remoteEdited = !base || remoteVersion !== base;
  if (action === 'pull' && (!localEdited || !silent)) {
    if (localEdited && !confirm('Копии отличаются. Заменить данные на этом устройстве облачной копией? Текущая копия останется доступной в Настройках.')) {
      syncStatus('☁️ Расхождение', 'Локальная копия оставлена без изменений.', false);
      return;
    }
    remote.simulatedToday = state.simulatedToday;
    if (hasLocalState) replaceLocal(remote, nextMeta);
    else persistLocal(remote, nextMeta);
    render();
    syncStatus('☁️ Синхр.', 'Данные загружены из облака.', true);
    return;
  }
  if (action === 'push' && (!silent || (base && localEdited && !remoteEdited && !hold))) {
    if (remote && !silent && (remoteEdited || hold) && !confirm('Отправить данные этого устройства и заменить текущую облачную копию?')) {
      syncStatus('☁️ Расхождение', 'Облачная копия оставлена без изменений.', false);
      return;
    }
    const write = await fetch(endpoint, {
      method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(snapshot), signal: AbortSignal.timeout(10000)
    });
    if (!write.ok) {
      syncStatus('☁️ Ошибка', 'Отправка не завершена. Локальная копия сохранена.', false);
      return;
    }
    // A same-tab edit during PUT is still pending; never mark it as uploaded.
    if (sameConfig() && lastLocalRaw === localStorage.getItem(STORAGE_KEY)) {
      const newerLocal = originalRaw !== lastLocalRaw;
      const keepHold = newerLocal && syncMeta.hold;
      persistLocal(state, { binId, base: localVersion, hold: keepHold });
      syncStatus(newerLocal ? '☁️ Ожидание' : '☁️ Синхр.',
        newerLocal ? 'После отправки появились новые локальные изменения.' : 'Локальная копия отправлена в облако.', true);
    }
    return;
  }
  if (hold) {
    syncStatus('☁️ Импорт локально', 'Импорт сохранён только на устройстве. Для публикации нажмите «Отправить в облако».', false);
  } else if (localEdited && remoteEdited) {
    syncStatus('☁️ Расхождение', 'Копии различаются. Автозамена остановлена. Проверьте данные и выберите, какую копию сохранить.', false);
  } else if (localEdited) {
    syncStatus('☁️ Не отправлено', 'На устройстве есть неотправленные изменения.', false);
    if (action === 'pull' && base && !remoteEdited) setTimeout(() => pushToCloud(true), 0);
  } else {
    syncStatus('☁️ Есть обновление', 'В облаке есть изменения. Выполните загрузку.', false);
  }
}

function pushToCloud(silent = false) { return queueCloudSync('push', silent); }
function pullFromCloud(silent = false) { return queueCloudSync('pull', silent); }

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && cloudConfig.apiKey && cloudConfig.binId) pullFromCloud(true);
});
window.addEventListener('online', () => pullFromCloud(true));

function downloadJson(text, filename) {
  const blob = new Blob([text], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function exportJsonFile() {
  downloadJson(JSON.stringify(state, null, 2), `uley-data-${state.simulatedToday}.json`);
}

function updateRecoveryButton() {
  document.getElementById('previousBackupButton').hidden = !localStorage.getItem(REPLACEMENT_BACKUP_KEY);
}

function downloadPreviousBackup() {
  const saved = localStorage.getItem(REPLACEMENT_BACKUP_KEY);
  if (saved) downloadJson(saved, 'uley-previous-state.json');
}

function showImportMessage(message, isError = false) {
  const el = document.getElementById('importStatus');
  el.textContent = message;
  el.className = `text-xs ${isError ? 'text-rose-700 dark:text-rose-300' : 'text-slate-600 dark:text-slate-300'}`;
}

async function importJsonFile(event) {
  const input = event.target;
  const file = input.files[0];
  if (!file) return;
  const before = lastLocalRaw;
  try {
    let candidate;
    try {
      candidate = normalizeIncomingState(JSON.parse(await file.text()));
    } catch (error) {
      const reason = error instanceof SyntaxError ? 'Файл не является корректным JSON.' : error.message;
      showImportMessage('Импорт отклонён. ' + reason + ' Данные не изменены.', true);
      return;
    }
    if (before !== lastLocalRaw || before !== localStorage.getItem(STORAGE_KEY)) {
      showImportMessage('Данные изменились во время проверки файла. Повторите импорт.', true);
      return;
    }
    if (!confirm('Заменить данные на этом устройстве содержимым файла? Предыдущую копию можно будет скачать в Настройках. В облако файл не отправится автоматически.')) {
      showImportMessage('Импорт отменён. Данные не изменены.');
      return;
    }
    candidate.updatedAt = Date.now();
    candidate.simulatedToday = state.simulatedToday;
    replaceLocal(candidate, { ...syncMeta, hold: true });
    clearTimeout(cloudPushTimeout);
    render();
    if (cloudConfig.apiKey && cloudConfig.binId) updateCloudBadge('☁️ Импорт локально', false);
    showImportMessage('Импорт завершён. Предыдущая копия сохранена. Данные импортированы только на это устройство.');
  } catch (error) {
    showImportMessage('Не удалось завершить импорт. Проверьте свободное место и состояние данных.', true);
  } finally {
    input.value = '';
  }
}

function openReportModal() {
  generateReportText();
  document.getElementById('reportModal').classList.remove('hidden');
  document.getElementById('reportModal').classList.add('flex');
}

function closeReportModal() {
  document.getElementById('reportModal').classList.add('hidden');
  document.getElementById('reportModal').classList.remove('flex');
}

function generateReportText() {
  const { subStats } = calculateSchedule();
  const engStats = enrichEnglishSubscriptions();
  const scope = document.getElementById('reportScopeSelect').value;

  let lines = [`📊 СВЕРКА ПОСЕЩЕНИЙ «УЛЕЙ» (на ${formatHumanDate(state.simulatedToday)})`, ''];

  if (scope === 'all' || scope === 'garden') {
    lines.push(`=== 🐝 ОСНОВНОЙ ДЕТСКИЙ САД ===`);
    subStats.forEach(sub => {
      lines.push(`🔹 Абонемент #${sub.index}: ${formatHumanDate(sub.startDate)} — ${formatHumanDate(sub.endDate)}`);
      lines.push(`• Отхожено: ${sub.completedCount}/20 дн. | Пропусков: +${sub.missedCount} дн.`);
      lines.push(`• Оплата: ${sub.isPaid ? '✅ ОПЛАЧЕН' : '⏳ НЕ ОПЛАЧЕН'} (${sub.price.toLocaleString('ru-RU')} ₽)`);
      lines.push('');
    });

    if (state.extraExpenses && state.extraExpenses.length > 0) {
      lines.push(`🔸 Разовые доп. расходы (Сад):`);
      state.extraExpenses.forEach(e => {
        lines.push(`  • ${formatHumanDate(e.date)}: ${e.note ? e.note + ' — ' : ''}${e.amount.toLocaleString('ru-RU')} ₽`);
      });
      lines.push('');
    }
  }

  if (scope === 'all' || scope === 'english') {
    lines.push(`=== 🎓 АНГЛИЙСКИЙ ЯЗЫК ===`);
    engStats.forEach(es => {
      lines.push(`🔸 Абонемент #${es.index} (${es.startDate ? formatHumanDate(es.startDate) : ''} — ${es.endDate ? formatHumanDate(es.endDate) : ''})`);
      lines.push(`• Посещено: ${es.attendedCount} из ${es.activeTotal} | Оплачено: ${es.paidLessonsCount} из ${es.activeTotal} (${es.paidAmount.toLocaleString('ru-RU')} ₽)`);
      lines.push(`• Остаток к доплате: ${es.remainingToPay.toLocaleString('ru-RU')} ₽`);
      es.enrichedLessons.forEach(l => {
        const st = l.status === 'canceled' ? '❌ Отмена/Перенос' : (l.effectiveCompleted ? '✅ Проведено' : '⏳ План');
        const paySt = l.status === 'canceled' ? '' : (l.isPaid ? ' [💳 Оплачен]' : ' [Не оплачен]');
        lines.push(`  ${l.lessonNumber ? `Урок ${l.lessonNumber}` : '—'}: ${formatHumanDate(l.date)} (${getWeekdayName(l.date, true)}) — ${st}${paySt} ${l.note ? `(${l.note})` : ''}`);
      });
      lines.push('');
    });
  }

  document.getElementById('reportTextarea').value = lines.join('\n');
}

function copyReportToClipboard() {
  const textarea = document.getElementById('reportTextarea');
  textarea.select();
  navigator.clipboard.writeText(textarea.value);
  const btn = document.getElementById('copyReportBtn');
  btn.textContent = '✓ Скопировано!';
  setTimeout(() => btn.textContent = 'Скопировать текст', 2000);
}

function openNotificationsModal() {
  ensureDataIntegrity(state);
  updatePushBadge();
  document.getElementById('tgBotTokenInput').value = state.telegram.botToken || '';
  document.getElementById('tgChatIdInput').value = state.telegram.chatId || '';

  const { subStats } = calculateSchedule();
  const engStats = enrichEnglishSubscriptions();

  let html = subStats.filter(s => !s.isPast).map(sub => `
    <div class="py-1 border-b border-amber-200/60 dark:border-amber-800/40">
      <div class="font-bold">🐝 Сад — Период #${sub.index} (${formatShortDate(sub.startDate)}–${formatShortDate(sub.endDate)}):</div>
      <div class="grid grid-cols-3 gap-1 mt-1">
        ${getAlertDatesForSub(sub).map(m => `
          <div class="bg-white dark:bg-slate-800 px-1.5 py-1 rounded border border-amber-300 dark:border-amber-700 text-center">
            <span class="font-extrabold text-indigo-700 dark:text-indigo-400 block">${formatShortDate(m.date)}</span>
            <span class="text-[9px] text-slate-500 dark:text-slate-400">За ${m.daysLeft} дн.</span>
          </div>
        `).join('')}
      </div>
    </div>
  `).join('');

  engStats.forEach(es => {
    if (es.endDate) {
      html += `
        <div class="py-1">
          <div class="font-bold text-sky-900 dark:text-sky-300">🎓 Английский — Абонемент #${es.index}:</div>
          <div class="text-[11px]">Последнее занятие и уведомление: <b class="text-indigo-700 dark:text-indigo-400">${formatHumanDate(es.endDate)}</b></div>
        </div>
      `;
    }
  });

  document.getElementById('upcomingAlertsList').innerHTML = html;
  document.getElementById('notificationsModal').classList.remove('hidden');
  document.getElementById('notificationsModal').classList.add('flex');
}

function closeNotificationsModal() {
  document.getElementById('notificationsModal').classList.add('hidden');
  document.getElementById('notificationsModal').classList.remove('flex');
}

function saveTelegramConfig() {
  state.telegram.botToken = document.getElementById('tgBotTokenInput').value.trim() || HARDCODED_TELEGRAM.botToken;
  state.telegram.chatId = document.getElementById('tgChatIdInput').value.trim() || HARDCODED_TELEGRAM.chatId;
  saveState();
  const el = document.getElementById('tgStatusMsg');
  el.textContent = '✓ Сохранено!';
  el.classList.remove('hidden');
  setTimeout(() => el.classList.add('hidden'), 3000);
}

async function sendTelegramText(text, silent = false) {
  const botToken = (state.telegram?.botToken || HARDCODED_TELEGRAM.botToken || '').trim();
  const rawChatIds = (state.telegram?.chatId || HARDCODED_TELEGRAM.chatId || '').trim();
  const chatIdList = rawChatIds.split(/[\s,;]+/).map(id => id.trim()).filter(Boolean);

  if (!botToken || chatIdList.length === 0) return;

  let successCount = 0;
  for (const chatId of chatIdList) {
    try {
      const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text })
      });
      const data = await res.json();
      if (data.ok) successCount++;
    } catch (e) {}
  }
  if (!silent) notifyUser(`✅ Сообщение отправлено получателям (${successCount} из ${chatIdList.length})!`);
}

function sendTestTelegramMessage() {
  saveTelegramConfig();
  sendTelegramText('🐝 Детский клуб «Улей»\n'+notificationSummary(), false);
}

// =========================================================================
// 9. ГЛАВНЫЙ РЕНДЕР ИНТЕРФЕЙСА
// =========================================================================
const preferenceKey = 'uley-display-v1';
const defaultPrefs = {
  accent:'indigo', today:true, upcoming:true, periods:true, calendarFirst:true,
  compact:false, englishMarks:true, gardenAlerts:true, englishAlerts:true, renewal:true,
  noticeVisits:true, noticePayments:true, noticeDates:true
};
function readPreferences() {
  const prefs = {...defaultPrefs};
  try {
    const raw = JSON.parse(localStorage.getItem(preferenceKey));
    for (const k of Object.keys(prefs)) if (typeof prefs[k]==='boolean' && typeof raw?.[k]==='boolean') prefs[k]=raw[k];
    if (['indigo','teal','rose','ocean'].includes(raw?.accent)) prefs.accent=raw.accent;
  } catch {}
  return prefs;
}
let prefs = readPreferences();
function applyPreferences() {
  const root = document.documentElement;
  root.dataset.accent = prefs.accent;
  root.classList.toggle('compact-days',prefs.compact);
  for (const [id,show] of Object.entries({todayOverview:prefs.today,mobileTodayToggle:prefs.today,
      weekScheduleUpcoming:prefs.upcoming,subscriptionsContainer:prefs.periods})) {
    document.getElementById(id).classList.toggle('pref-hidden',!show);
  }
  for (const input of document.querySelectorAll('#personalize input')) {
    input.checked = input.type==='radio' ? input.value===prefs.accent : prefs[input.name];
  }
}
function updatePreferences(next) {
  if (!next.noticeVisits && !next.noticePayments && !next.noticeDates) {
    applyPreferences();
    return notifyUser('Выберите хотя бы один пункт для сводки.');
  }
  try { localStorage.setItem(preferenceKey,JSON.stringify(next)); }
  catch { applyPreferences(); return notifyUser('Не удалось сохранить настройки устройства.'); }
  prefs = next;
  applyPreferences();
  render();
}
document.getElementById('personalize').onchange = ({target})=>{
  if (Object.hasOwn(defaultPrefs,target.name)) updatePreferences({...prefs,[target.name]:target.type==='radio'?target.value:target.checked});
};
document.getElementById('resetDisplay').onclick = ()=>updatePreferences({...defaultPrefs});
applyPreferences();

function notificationSummary() {
  const {subStats} = calculateSchedule();
  const eng = enrichEnglishSubscriptions();
  const garden = subStats.find(s=>!s.isPast) || subStats.at(-1);
  const english = eng.find(s=>!s.isPast && s.remainingCount>0) || eng.at(-1);
  function summary(title,s,count,total,amount) {
    if (!s) return '';
    const lines = [];
    if (prefs.noticeVisits) lines.push('посещено '+count+'/'+total);
    if (prefs.noticePayments) lines.push(amount>0?'к оплате '+amount.toLocaleString('ru-RU')+' ₽':'оплачено');
    if (prefs.noticeDates && s.endDate) lines.push('до '+formatHumanDate(s.endDate));
    return title+' №'+s.index+' · '+(lines.join(' · ') || 'нет даты окончания');
  }
  return [summary('Сад',garden,garden?.completedCount,state.daysPerSub,garden?.isPaid?0:garden?.price),
    summary('Английский',english,english?.attendedCount,english?.activeTotal,english?.remainingToPay)].filter(Boolean).join('\n') || 'Нет абонементов';
}

const gardenMobileLayout = window.matchMedia('(max-width: 767px)');
for (const [buttonId, panelId] of [['mobileTodayToggle', 'todayOverview'], ['mobileScheduleToggle', 'weekSchedule']]) {
  const button = document.getElementById(buttonId);
  const panel = document.getElementById(panelId);
  button.addEventListener('click', () => {
    const expanded = panel.classList.toggle('mobile-open');
    button.setAttribute('aria-expanded', String(expanded));
  });
}

const calendarSwitches = document.querySelectorAll('#calendarTools button[aria-expanded]');
function showCalendarPanel(active) {
  for (const button of calendarSwitches) {
    button.setAttribute('aria-expanded', String(button === active));
    document.getElementById(button.getAttribute('aria-controls')).hidden = button !== active;
  }
}
for (const button of calendarSwitches) {
  button.onclick = () => showCalendarPanel(button.getAttribute('aria-expanded') === 'true' ? null : button);
}
document.getElementById('calendarTools').addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  const active = document.querySelector('#calendarTools button[aria-expanded=true]');
  showCalendarPanel(null);
  active?.focus();
});

function syncGardenCalendarLayout() {
  const block = document.getElementById('calendarBlock');
  const calendar = document.getElementById('calendarContainer');
  const week = document.getElementById('weekSchedule');
  if (gardenMobileLayout.matches && prefs.calendarFirst) {
    if (week.nextElementSibling !== block) week.after(block);
  } else if (block.parentElement.lastElementChild !== block) {
    block.parentElement.append(block);
  }
  const current = state.simulatedToday.slice(0, 7);
  const months = [...calendar.children];
  const priority = key => gardenMobileLayout.matches ? (key === current ? 0 : key > current ? 1 : 2) : 0;
  const sorted = months.slice().sort((a, b) => priority(a.dataset.month) - priority(b.dataset.month) ||
    a.dataset.month.localeCompare(b.dataset.month));
  if (sorted.some((element, index) => element !== months[index])) calendar.append(...sorted);
}
gardenMobileLayout.addEventListener('change', syncGardenCalendarLayout);

function renderTodaySummary(subStats, engStats, dayMap) {
  const date = state.simulatedToday;
  const day = dayMap[date];
  const active = s => s.startDate && s.endDate && s.startDate <= date && date <= s.endDate;
  const garden = subStats.find(active);
  const gardenStatus = saturdayExpense(date) ? 'Почасовое посещение' : ({
    attended: day?.isCompletedVisit ? 'Посещено' : 'Запланировано',
    missed: 'Пропуск', holiday: 'Выходной', weekend: 'Без посещения'
  })[day?.status] || 'Нет записи';
  const lessons = engStats.flatMap(s => s.enrichedLessons).filter(l => l.date === date);
  const lesson = lessons.find(l => l.status !== 'canceled');
  const english = engStats.find(active);
  const trip = (state.weekSchedules || []).flatMap(w => w.events)
    .filter(e => e.kind === 'trip' && !e.cancelled && e.date >= date)
    .sort((a, b) => a.date.localeCompare(b.date) || (a.time || '99:99').localeCompare(b.time || '99:99'))[0];
  const nextGarden = subStats.find(s => !s.isPaid && s.startDate && s.endDate >= date);
  const nextEnglish = engStats.find(s => s.remainingToPay > 0 && s.startDate && s.endDate >= date);
  const payment = (s, amount) => s
    ? amount.toLocaleString('ru-RU') + ' ₽' + (s.startDate <= date
      ? ' · текущий период' : ' · новый период с ' + formatShortDate(s.startDate))
    : 'Нет в текущем плане';
  const mobileGardenStatus = gardenStatus === 'Запланировано' ? 'сад' : 'сад: ' + gardenStatus.toLowerCase();
  document.getElementById('mobileTodayToggle').textContent =
    'Сегодня: ' + mobileGardenStatus + (lesson ? ' · EN 09:30' : '');
  document.getElementById('todaySummaryDate').textContent = formatHumanDate(date);
  const rows = [
    ['Сад', gardenStatus + (garden ? ' · остаток после сегодня: ' + garden.remainingAfterToday + ' дн.' : '')],
    ['Английский', (lesson ? '09:30 · ' + (lesson.effectiveCompleted ? 'Проведено' : 'Запланировано')
      : lessons.length ? 'Сегодня отменён' : 'Сегодня нет занятия') + (english ? ' · остаток: ' + english.remainingCount + ' зан.' : '')],
    ['Ближайшая поездка', trip ? formatShortDate(trip.date) + (trip.time ? ' в ' + trip.time : '') + ' · ' + trip.title : 'Нет в загруженных расписаниях'],
    ['Ближайшая оплата сада', payment(nextGarden, nextGarden?.price)],
    ['Ближайшая оплата английского', payment(nextEnglish, nextEnglish?.remainingToPay)]
  ];
  document.getElementById('todaySummary').replaceChildren(...rows.map(([label, value]) => {
    const row = document.createElement('div'), term = document.createElement('dt'), detail = document.createElement('dd');
    term.className = 'text-slate-500 dark:text-slate-400';
    detail.className = 'font-semibold';
    term.textContent = label;
    detail.textContent = value;
    row.append(term, detail);
    return row;
  }));
}

function render() {
  const simulation = document.getElementById('simulationBadge');
  simulation.hidden = !simulatedDateOverride;
  simulation.textContent = 'Тестовая дата · ' + formatHumanDate(state.simulatedToday) + ' · Вернуть сегодня';
  renderWeekSchedule();
  document.getElementById('basePriceInput').value = state.defaultPrice;
  document.getElementById('simulatedTodayInput').value = state.simulatedToday;
  document.getElementById('hidePastCheckbox').checked = state.hidePastPeriods;
  document.getElementById('hideWeekendsCheckbox').checked = !!state.hideWeekends;
  document.getElementById('hidePastWeeksCheckbox').checked = !!state.hidePastWeeks; // <-- ДОБАВИТЬ ЭТУ СТРОКУ
  document.getElementById('pastStyleSelect').value = state.pastAttendedStyle || 'green';
  document.getElementById('engHidePastCheckbox').checked = !!state.english.hidePastPeriods;

  const perDay = Math.round(state.defaultPrice / state.daysPerSub);
  document.getElementById('pricePerDayDisplay').textContent = perDay.toLocaleString('ru-RU') + ' ₽';

  const { subStats, dayMap, lastCalculatedDate } = calculateSchedule();
  const engStats = enrichEnglishSubscriptions();
  renderTodaySummary(subStats, engStats, dayMap);

  // Находим активный абонемент сада (восстановили потерянную переменную)
  const currentGardenSub = subStats.find(s => !s.isPast) || subStats[subStats.length - 1];

  cachedSubStats = subStats;
  cachedEngStats = engStats;
  cachedCurrentSub = currentGardenSub;

  // Счетчики английского
  const currentEngSub = engStats.find(s => s.remainingCount > 0) || engStats[engStats.length - 1];
  if (currentEngSub) {
    const engCountText = `${currentEngSub.attendedCount}`;
    const deskCounter = document.getElementById('engTabCounter');
    if (deskCounter) deskCounter.textContent = `${engCountText}/8`;
    const mobCounter = document.getElementById('engTabCounterMob');
    if (mobCounter) mobCounter.textContent = `${engCountText}/8`;
  }

  const engPrice = state.english.defaultPrice || 5600;
  document.getElementById('engBasePriceInput').value = engPrice;
  document.getElementById('engLessonPriceDisplay').textContent = Math.round(engPrice / 8).toLocaleString('ru-RU') + ' ₽';

  updateMainBanner();

  // Отрисовка Английского языка
  const visibleEngSubs = engStats.filter(es => !isEngSubCurrentlyHidden(es));
  const hiddenEngSubs = engStats.filter(es => isEngSubCurrentlyHidden(es));
  const engArchiveBtn = document.getElementById('engHiddenArchiveBtn');
  if (hiddenEngSubs.length > 0) {
    engArchiveBtn.textContent = `📦 Скрытые (${hiddenEngSubs.length})`;
    engArchiveBtn.classList.remove('hidden');
  } else {
    engArchiveBtn.classList.add('hidden');
  }

  const engContainer = document.getElementById('englishSubscriptionsContainer');
  engContainer.innerHTML = visibleEngSubs.map(es => {
    const paySummaryBadge = es.isFullyPaid
      ? 'bg-emerald-100 dark:bg-emerald-900/30 text-emerald-800 dark:text-emerald-400 border-emerald-300 dark:border-emerald-700/50'
      : (es.paidLessonsCount > 0 ? 'bg-amber-100 dark:bg-amber-900/30 text-amber-900 dark:text-amber-400 border-amber-300 dark:border-amber-700/50' : 'bg-rose-100 dark:bg-rose-900/30 text-rose-800 dark:text-rose-400 border-rose-300 dark:border-rose-700/50');

    const paySummaryText = es.isFullyPaid
      ? `✓ Оплачен полностью (${es.activeTotal}/${es.activeTotal})`
      : (es.paidLessonsCount > 0 ? `Частично оплачен (${es.paidLessonsCount}/${es.activeTotal})` : `Не оплачен (0/${es.activeTotal})`);

    const desktopRowsHtml = es.enrichedLessons.map(l => {
      const isCanceled = l.status === 'canceled';
      const isDone = l.effectiveCompleted;
      const rowBg = isCanceled ? 'bg-amber-50/60 dark:bg-amber-900/10 text-slate-400 dark:text-slate-500' : (isDone ? 'bg-emerald-50/60 dark:bg-emerald-900/10' : 'bg-white dark:bg-slate-900');

      return `
        <tr class="border-b border-slate-100 dark:border-slate-800 last:border-none ${rowBg}">
          <td class="py-2.5 px-3 font-extrabold text-xs text-center">
            ${isCanceled ? '<span class="px-1.5 py-0.5 rounded bg-amber-200 dark:bg-amber-800/50 text-amber-900 dark:text-amber-200 text-[10px]">Отмена</span>' : `<span class="px-2 py-0.5 rounded bg-slate-200 dark:bg-slate-700 text-slate-800 dark:text-slate-200">${l.lessonNumber}</span>`}
          </td>
          <td class="py-2.5 px-3">
            <input type="date" value="${l.date}" onchange="changeEngLessonDate(${es.id}, ${l.id}, this.value)"
                   class="text-xs font-bold bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-2 py-1 focus:outline-none ${isCanceled ? 'line-through text-slate-400 dark:text-slate-500' : 'text-slate-900 dark:text-slate-200'}">
          </td>
          <td class="py-2.5 px-3 text-xs font-semibold ${isCanceled ? 'line-through text-slate-400 dark:text-slate-500' : 'text-slate-600 dark:text-slate-300'}">
            ${getWeekdayName(l.date, false)}
          </td>
          <td class="py-2.5 px-3 text-center">
            ${isCanceled ? '—' : `<button onclick="toggleEngLessonAttended(${es.id}, ${l.id})" class="px-2.5 py-1 rounded-lg text-xs font-extrabold border transition ${isDone ? 'bg-emerald-500 text-white border-emerald-600' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700'}">${isDone ? '✓ Проведено' : '⏳ План'}</button>`}
          </td>
          <td class="py-2.5 px-3 text-center">
            ${isCanceled ? '—' : `<button onclick="toggleEngLessonPaid(${es.id}, ${l.id})" class="px-2.5 py-1 rounded-lg text-xs font-extrabold border transition ${l.isPaid ? 'bg-indigo-600 text-white border-indigo-700 shadow-sm' : 'bg-rose-50 dark:bg-rose-900/30 text-rose-700 dark:text-rose-400 border-rose-200 dark:border-rose-700/50'}">${l.isPaid ? `💳 Оплачен (${l.paymentAmount ?? l.unitPrice} ₽) ${l.paidOn ? formatHumanDate(l.paidOn) : ''}` : `Не оплачен`}</button>`}
          </td>
          <td class="py-2.5 px-3">
            <input type="text" value="${escapeHtml(l.note)}" placeholder="Примечание..." onchange="changeEngLessonNote(${es.id}, ${l.id}, this.value)"
                   class="w-full text-xs bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-200 rounded-lg px-2.5 py-1 focus:outline-none">
          </td>
          <td class="py-2.5 px-3 text-right whitespace-nowrap">
            <button onclick="toggleEngLessonCancel(${es.id}, ${l.id})" class="px-2.5 py-1 rounded-lg text-[11px] font-bold border transition ${isCanceled ? 'bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-400 border-indigo-200 dark:border-indigo-700/50' : 'bg-amber-50 dark:bg-amber-900/30 text-amber-800 dark:text-amber-400 border-amber-300 dark:border-amber-700/50'}">${isCanceled ? '↩ Вернуть' : 'Перенос (+1)'}</button>
            <button onclick="deleteEngLessonRow(${es.id}, ${l.id})" class="ml-1.5 p-1 text-slate-300 dark:text-slate-500 hover:text-rose-600 text-sm font-bold">&times;</button>
          </td>
        </tr>
      `;
    }).join('');

    const mobileCardsHtml = es.enrichedLessons.map(l => {
      const isCanceled = l.status === 'canceled';
      const isDone = l.effectiveCompleted;
      const cardBg = isCanceled
        ? 'bg-amber-50/70 dark:bg-amber-900/10 border-amber-300 dark:border-amber-700/50 border-l-4 border-l-amber-500'
        : (isDone ? 'bg-emerald-50/70 dark:bg-emerald-900/10 border-emerald-300 dark:border-emerald-700/50 border-l-4 border-l-emerald-500' : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 border-l-4 border-l-indigo-500');

      return `
        <div class="lesson-card p-3 rounded-xl border ${cardBg} space-y-2 shadow-sm">
          <div class="flex flex-wrap items-center justify-between gap-1.5">
            <button class="text-left text-xs font-semibold" onclick="editLesson(this)" aria-label="Изменить дату урока ${formatHumanDate(l.date)}">
              <span class="block">${isCanceled ? 'Отмена' : '№' + l.lessonNumber} · ${getWeekdayName(l.date, true)}</span>
              <span class="text-indigo-600 dark:text-indigo-300">${formatHumanDate(l.date)}</span>
            </button>
            ${isCanceled ? '' : `
              <div class="flex items-center gap-1">
                <button onclick="toggleEngLessonAttended(${es.id}, ${l.id})" class="px-2 py-1 rounded-lg text-[11px] font-extrabold border transition ${isDone ? 'bg-emerald-500 text-white border-emerald-600' : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'}">${isDone ? '✓ Был' : '⏳ План'}</button>
                <button onclick="toggleEngLessonPaid(${es.id}, ${l.id})" class="px-1 py-1 rounded-lg text-[11px] font-extrabold border transition ${l.isPaid ? 'bg-indigo-600 text-white border-indigo-700' : 'bg-rose-50 dark:bg-rose-900/30 text-rose-700 dark:text-rose-400 border-rose-200 dark:border-rose-700/50'}">${l.isPaid ? `✓ ${l.paymentAmount ?? l.unitPrice} ₽${l.paidOn ? '<small class="block">' + formatHumanDate(l.paidOn) + '</small>' : ''}` : 'Оплатить'}</button>
              </div>
            `}
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <button class="lesson-note text-xs text-indigo-600 dark:text-indigo-300" onclick="editLesson(this)">${escapeHtml(l.note) || '+ Примечание'}</button>
            <button onclick="toggleEngLessonCancel(${es.id}, ${l.id})" class="shrink-0 px-2.5 py-1.5 rounded-lg text-[11px] font-bold border transition ${isCanceled ? 'bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-400 border-indigo-200' : 'bg-amber-100/80 dark:bg-amber-900/30 text-amber-900 dark:text-amber-400 border-amber-300'}">${isCanceled ? '↩ Вернуть' : 'Перенос (+1)'}</button>
          </div>
          <form hidden class="lesson-editor pt-2 border-t text-xs" onsubmit="saveLessonEdit(event,${es.id},${l.id})">
            <label>Дата занятия<input type="date" name="date" required value="${l.date}" class="w-full mb-2 rounded-lg bg-transparent border p-2"></label>
            <label>Примечание<input type="text" name="note" class="w-full rounded-lg bg-transparent border p-2" value="${escapeHtml(l.note)}"></label>
            <div class="flex flex-wrap justify-between gap-1">
              <button class="font-bold text-indigo-700 dark:text-indigo-300">Сохранить</button>
              <button type="button" onclick="this.form.reset();this.form.hidden=true">Закрыть</button>
              <button type="button" class="text-rose-700 dark:text-rose-300" onclick="deleteEngLessonRow(${es.id}, ${l.id})">Удалить урок</button>
            </div>
          </form>
        </div>
      `;
    }).join('');

    return `
      <div class="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div class="english-summary p-3 sm:p-5 bg-slate-50 dark:bg-slate-800/50 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row justify-between items-start lg:items-center gap-2">
          <div>
            <div class="flex flex-wrap items-center gap-2">
              <span class="px-2.5 py-0.5 text-xs font-extrabold uppercase rounded bg-blue-600 text-white">Абонемент #${es.index}</span>
              ${es.isPast ? `<span class="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/30 text-emerald-800 dark:text-emerald-400">Завершен ✓</span>` : ''}
              <h3 class="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white">${formatHumanDate(es.startDate)} — ${formatHumanDate(es.endDate)}</h3>
              <button onclick="toggleEngSubPaidAll(${es.id})" class="px-3 py-0.5 rounded-full text-xs font-bold border ${paySummaryBadge} hover:opacity-80 transition">${paySummaryText}</button>
              <button onclick="hideEngSubscription(${es.id}, event)" class="px-2 py-0.5 text-slate-500 dark:text-slate-400 hover:text-indigo-600 rounded text-xs font-bold transition">👁‍🗨 Скрыть</button>
              <button onclick="deleteEngSubscription(${es.id}, ${es.index})" class="text-slate-400 hover:text-rose-600 text-xs font-bold ml-1">🗑</button>
            </div>
          </div>
          <div class="w-full lg:max-w-sm text-xs space-y-2">
            <div class="flex flex-wrap gap-2 justify-between items-center">
              <label>Цена <input type="number" value="${es.price}" step="100" onchange="updateEngSubPrice(${es.id}, this.value)" class="w-16 font-bold bg-transparent border-b border-slate-400 text-right py-2"> ₽</label>
              <b class="${es.remainingToPay ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400'}">К оплате ${es.remainingToPay.toLocaleString('ru-RU')} ₽</b>
            </div>
            <div class="flex items-center gap-3">
              <span class="shrink-0">Посещено ${es.attendedCount} из ${es.activeTotal}</span>
              <progress class="flex-1 min-w-0" aria-label="Посещения" max="${es.activeTotal || 1}" value="${es.attendedCount}"></progress>
            </div>
          </div>
        </div>
        <div class="md:hidden p-3 space-y-2.5 bg-slate-50/50 dark:bg-slate-950/40">${mobileCardsHtml}</div>
        <div class="hidden md:block overflow-x-auto">
          <table class="w-full text-left border-collapse">
            <thead>
              <tr class="bg-slate-100/70 dark:bg-slate-800 text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase border-b border-slate-200 dark:border-slate-700">
                <th class="py-2 px-3 text-center w-12">№</th><th class="py-2 px-3">Дата урока</th><th class="py-2 px-3">День недели</th><th class="py-2 px-3 text-center">Посещение</th><th class="py-2 px-3 text-center">Оплата</th><th class="py-2 px-3">Примечание</th><th class="py-2 px-3 text-right">Корректировка</th>
              </tr>
            </thead>
            <tbody>${desktopRowsHtml}</tbody>
          </table>
        </div>
        <div class="p-3 bg-slate-50 dark:bg-slate-800/50 border-t border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 text-xs">
          <span class="text-slate-500 dark:text-slate-400 text-[11px]">Нажмите на дату для редактирования. Оплатить весь период можно в шапке абонемента.</span>
          <button onclick="addManualEngLessonRow(${es.id})" class="w-full sm:w-auto px-3 py-1.5 bg-white dark:bg-slate-800 hover:bg-slate-100 text-indigo-700 dark:text-indigo-400 font-bold rounded-lg border border-slate-300 dark:border-slate-700 shrink-0 text-center transition">+ Добавить дату вручную</button>
        </div>
      </div>
    `;
  }).join('');

  if (hiddenEngSubs.length > 0) {
    engContainer.innerHTML += `
      <div onclick="openEngHiddenModal()" class="bg-slate-200/70 dark:bg-slate-900/60 hover:bg-slate-200 border-2 border-dashed border-slate-300 dark:border-slate-700 rounded-2xl p-5 flex flex-col items-center justify-center text-center gap-1.5 cursor-pointer transition">
        <span class="text-xs font-extrabold text-slate-700 dark:text-slate-300">📦 В архиве скрыто абонементов английского: ${hiddenEngSubs.length}</span>
        <span class="text-[11px] text-slate-500 dark:text-slate-400">Нажмите, чтобы посмотреть сводку или открыть нужный период</span>
      </div>
    `;
  }

  // Отрисовка Основного Сада
  const hiddenSubs = subStats.filter(s => isSubCurrentlyHidden(s));
  const hiddenSubIndices = new Set(hiddenSubs.map(s => s.index));
  const visibleSubs = subStats.filter(s => !hiddenSubIndices.has(s.index));
  const firstVisibleStartDate = visibleSubs.length > 0 ? visibleSubs[0].startDate : state.startDate;

  document.getElementById('archiveCount').textContent = hiddenSubs.length;
  document.getElementById('resetFiltersBtn').classList.toggle('hidden',
    !(highlightedSubIndex || state.hideWeekends || state.hidePastWeeks || expandedMonthsOverride.size > 0));

  const subContainer = document.getElementById('subscriptionsContainer');
  subContainer.innerHTML = visibleSubs.map(sub => {
    const theme = SUB_THEMES[(sub.index - 1) % SUB_THEMES.length];
    const isSelected = highlightedSubIndex === sub.index;
    const paidBadge = sub.isPaid
      ? 'bg-emerald-100 dark:bg-emerald-900/30 text-emerald-800 dark:text-emerald-400 border-emerald-300 dark:border-emerald-700/50'
      : 'bg-rose-100 dark:bg-rose-900/30 text-rose-800 dark:text-rose-400 border-rose-300 dark:border-rose-700/50';

    return `
      <div onclick="selectSubHighlight(${sub.index})" class="garden-period bg-white dark:bg-slate-900 rounded-2xl p-4 shadow-sm border-l-8 ${theme.cardBorder} ${theme.cardBg} dark:!bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col justify-between cursor-pointer transition ${isSelected ? 'ring-2 ring-indigo-600 dark:ring-indigo-400 shadow-md' : 'hover:shadow-md'}">
        <div>
          <div class="garden-header flex flex-wrap justify-between items-start gap-1.5">
            <div>
              <div class="flex items-center gap-1.5">
                <span class="px-2 py-0.5 text-[10px] font-extrabold uppercase rounded ${theme.badge}">Период #${sub.index}</span>
                ${sub.isPast ? `<span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/30 text-emerald-800 dark:text-emerald-400">Завершен ✓</span>` : ''}
              </div>
              <h3 class="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white mt-1">${formatHumanDate(sub.startDate)} — ${formatHumanDate(sub.endDate)}</h3>
              ${sub.paidOn ? `<p class="text-xs text-emerald-700 dark:text-emerald-300">Оплата ${formatHumanDate(sub.paidOn)}</p>` : ''}
            </div>
            <div class="flex items-center gap-1">
              <button onclick="togglePaidStatus(${sub.id}, event)" class="px-2 py-0.5 rounded-full text-[11px] font-bold border ${paidBadge}">${sub.isPaid ? '✓ Оплачен' : 'Не оплачен'}</button>
              <button onclick="hideSubscription(${sub.id}, event)" class="p-1 text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 rounded text-xs font-bold">👁‍🗨</button>
              <button onclick="deleteSubscription(${sub.id}, ${sub.index}, event)" class="p-1 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 rounded text-xs font-bold">🗑</button>
            </div>
          </div>
          <div class="mt-2 grid grid-cols-3 gap-1.5 text-xs bg-slate-50 dark:bg-slate-800/70 p-2 rounded-xl border border-slate-200/80 dark:border-slate-700 text-center">
            <div><span class="text-slate-400 block text-[10px]">Отхожено</span><span class="font-extrabold text-emerald-700 dark:text-emerald-400">✓ ${sub.completedCount}/${state.daysPerSub}</span></div>
            <div><span class="text-slate-400 block text-[10px]">Пропусков</span><span class="font-extrabold ${sub.missedCount > 0 ? 'text-amber-600 dark:text-amber-500' : 'text-slate-700 dark:text-slate-300'}">+${sub.missedCount}</span></div>
            <div><span class="text-slate-400 block text-[10px]">Осталось</span><span class="font-extrabold text-indigo-600 dark:text-indigo-400">${sub.remainingVisits} дн.</span></div>
          </div>
        </div>
        <div class="mt-1 pt-1 border-t border-slate-200/60 dark:border-slate-800 flex justify-between items-center text-xs" onclick="event.stopPropagation()">
          <span class="text-slate-500 dark:text-slate-400 font-medium">Стоимость:</span>
          <div class="flex items-center gap-1">
            <input type="number" value="${sub.price}" step="100" onchange="updateSubPrice(${sub.id}, this.value)" class="w-20 text-right font-extrabold bg-white dark:bg-slate-800 text-slate-900 dark:text-white px-1.5 py-0.5 rounded border border-slate-300 dark:border-slate-700 focus:outline-none">
            <span class="font-bold dark:text-white">₽</span>
          </div>
        </div>
      </div>
    `;
  }).join('');

  // Отрисовка Календаря
  const englishDateMap = {};
  engStats.forEach(es => {
    es.enrichedLessons.forEach(l => {
      if (l.status !== 'canceled') {
        englishDateMap[l.date] = { subIndex: es.index, lessonNumber: l.lessonNumber, completed: l.effectiveCompleted, isPaid: l.isPaid };
      }
    });
  });

  const calContainer = document.getElementById('calendarContainer');
  calContainer.innerHTML = '';

  const trackerStartD = new Date(state.startDate + 'T00:00:00');
  const startYear = trackerStartD.getFullYear(), startMonth = trackerStartD.getMonth();
  const endD = new Date(lastCalculatedDate + 'T00:00:00');
  const finalYear = Math.max(startYear, endD.getFullYear());
  const finalMonth = (finalYear === startYear) ? Math.max(startMonth, endD.getMonth()) : endD.getMonth();

  const calendarMonths = [];
  for (let month = startYear * 12 + startMonth; month <= finalYear * 12 + finalMonth; month++) {
    calendarMonths.push(month);
  }
  const shownDate = new Date(state.simulatedToday + 'T12:00:00');
  const shownMonth = shownDate.getFullYear() * 12 + shownDate.getMonth();
  if (!calendarMonths.includes(shownMonth)) calendarMonths.push(shownMonth);
  calendarMonths.sort((a, b) => a - b);
  const monthNames = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
  const weekDays = state.hideWeekends ? ['Пн', 'Вт', 'Ср', 'Чт', 'Пт'] : ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
  const gridColsClass = state.hideWeekends ? 'grid-cols-5' : 'grid-cols-7';

  for (const month of calendarMonths) {
    const curY = Math.floor(month / 12), curM = month % 12;
    const monthKey = `${curY}-${String(curM + 1).padStart(2, '0')}`;
    const firstDayOfMonth = new Date(curY, curM, 1);
    const daysInMonth = new Date(curY, curM + 1, 0).getDate();
    let startOffset = firstDayOfMonth.getDay() - 1;
    if (startOffset === -1) startOffset = 6;

    let weeks = [], currentWeekCells = [];
    for (let i = 0; i < startOffset; i++) currentWeekCells.push({ type: 'empty', colIndex: i });

    for (let day = 1; day <= daysInMonth; day++) {
      const iso = `${curY}-${String(curM + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      currentWeekCells.push({ type: 'day', day, iso, info: dayMap[iso], colIndex: currentWeekCells.length });
      if (currentWeekCells.length === 7) { weeks.push(currentWeekCells); currentWeekCells = []; }
    }
    if (currentWeekCells.length > 0) {
      while (currentWeekCells.length < 7) currentWeekCells.push({ type: 'empty', colIndex: currentWeekCells.length });
      weeks.push(currentWeekCells);
    }

    let visibleWeeksCount = 0, hiddenWeeksCount = 0;
    const processedWeeks = weeks.map(week => {
      const dayCells = week.filter(c => c.type === 'day');
      if (dayCells.length === 0) return { cells: week, isWeekHidden: true };

      const allBeforeVisible = hiddenSubIndices.size > 0 && dayCells.every(c => c.iso < firstVisibleStartDate);
      const workDaysWithSub = dayCells.filter(c => c.info && c.info.subIndex);
      const allSubsInWeekHidden = workDaysWithSub.length > 0 && workDaysWithSub.every(c => hiddenSubIndices.has(c.info.subIndex));
      
      // Скрывать текущий период ТОЛЬКО если включена галочка в фильтрах
      const isWeekCompletelyInPast = state.hidePastWeeks && dayCells.every(c => c.iso < state.simulatedToday);

      const isWeekHidden = (allBeforeVisible || allSubsInWeekHidden || isWeekCompletelyInPast);
      if (isWeekHidden) hiddenWeeksCount++; else visibleWeeksCount++;
      
      return { cells: week, isWeekHidden };
    });

    const isMonthForceExpanded = expandedMonthsOverride.has(monthKey);
    if (visibleWeeksCount === 0 && hiddenSubIndices.size > 0 && month !== shownMonth) continue;
    
    let weeksHtml = '';
    const chosen = selectedGardenDay && dayMap[selectedGardenDay] ? selectedGardenDay : state.simulatedToday;

    processedWeeks.forEach(w => {
      if (w.isWeekHidden) return; // Просто пропускаем скрытые недели без всяких кнопок
      w.cells.forEach(cell => {
        if (state.hideWeekends && (cell.colIndex === 5 || cell.colIndex === 6)) return;
        if (cell.type === 'empty') { weeksHtml += `<div class="p-1"></div>`; return; }

        const { day, iso, info } = cell;
        const dObj = new Date(iso + 'T00:00:00');
        const isWeekend = (dObj.getDay() === 0 || dObj.getDay() === 6);
        const isToday = (iso === state.simulatedToday);
        const engInfo = prefs.englishMarks && englishDateMap[iso];
        const isSubHidden = info && info.subIndex && hiddenSubIndices.has(info.subIndex);
        const isDimmedByFilter = highlightedSubIndex && (!info || info.subIndex !== highlightedSubIndex);

        let cellClasses = 'bg-white dark:bg-slate-800/80 border-slate-200 dark:border-slate-700 text-slate-400 dark:text-slate-500';
        let topRightHtml = '', bottomBadgeHtml = '', englishPillHtml = '';

        if (engInfo) {
          englishPillHtml = `<div class="w-full text-center px-1 py-0.5 rounded bg-blue-600 text-white text-[8px] sm:text-[10px] font-black tracking-tight shadow-sm truncate leading-none">🎓 EN <span class="hidden sm:inline">(${engInfo.lessonNumber}/8)</span></div>`;
        }

        const saturday = dObj.getDay() === 6 && iso >= state.startDate;
        if (saturday && info?.status !== 'attended') {
          const expense = saturdayExpense(iso);
          cellClasses = 'border-dashed border-indigo-300 bg-indigo-50 dark:bg-indigo-950/40 dark:border-indigo-700 text-indigo-700 dark:text-indigo-200 cursor-pointer';
          const label = expense ? expense.amount.toLocaleString('ru-RU') + ' ₽' : '+';
          bottomBadgeHtml = `<span class="text-center font-bold text-[10px] sm:text-xs break-words">${label}</span>`;
        } else if (isWeekend && !saturday) {
          cellClasses = 'bg-slate-100/80 dark:bg-slate-900 border-slate-200/80 dark:border-slate-800 text-slate-400 dark:text-slate-600 cursor-not-allowed';
        } else if (iso < state.startDate || isSubHidden) {
          cellClasses = 'bg-slate-50 dark:bg-slate-900/40 border-dashed border-slate-200 dark:border-slate-800 text-slate-300 opacity-45';
        } else if (info) {
          const theme = info.subIndex ? SUB_THEMES[(info.subIndex - 1) % SUB_THEMES.length] : SUB_THEMES[0];

          if (info.status === 'attended') {
            if (info.isCompletedVisit) {
              if (state.pastAttendedStyle === 'gray') {
                cellClasses = `bg-slate-200/90 dark:bg-slate-800 border-slate-300 dark:border-slate-700 ${theme.cellBorderAccent} text-slate-600 dark:text-slate-300 cursor-pointer`;
                bottomBadgeHtml = `<span class="w-full text-center text-[9px] sm:text-[11px] font-bold px-0.5 py-0.5 rounded bg-slate-300 dark:bg-slate-700 text-slate-700 dark:text-slate-200 truncate leading-none">✓ ${info.dayNumberInSub}/20</span>`;
              } else {
                cellClasses = `bg-emerald-50 dark:bg-emerald-950/30 border-emerald-400 dark:border-emerald-700/60 ${theme.cellBorderAccent} text-emerald-950 dark:text-emerald-100 cursor-pointer`;
                bottomBadgeHtml = `<span class="w-full text-center text-[9px] sm:text-[11px] font-extrabold px-0.5 py-0.5 rounded bg-emerald-200/90 dark:bg-emerald-800 text-emerald-900 dark:text-emerald-50 truncate leading-none">✓ ${info.dayNumberInSub}/20</span>`;
              }
            } else {
              cellClasses = `${theme.cellPlanned} ${theme.cellBorderAccent} cursor-pointer`;
              bottomBadgeHtml = `<span class="w-full text-center text-[9px] sm:text-[11px] font-extrabold px-0.5 py-0.5 rounded ${theme.dayPill} truncate leading-none"><span class="hidden sm:inline">План </span>${info.dayNumberInSub}/20</span>`;
            }

            if (info.isSubStart) {
              cellClasses += ' ring-1 sm:ring-2 ring-slate-900 dark:ring-white/60';
              topRightHtml = `<span class="px-1 py-0.2 text-[8px] sm:text-[10px] font-black rounded bg-slate-900 text-white leading-tight">🚀#${info.subIndex}</span>`;
            } else if (info.isSubEnd) {
              cellClasses += ' ring-1 sm:ring-2 ring-rose-600 dark:ring-rose-500';
              topRightHtml = `<span class="px-1 py-0.2 text-[8px] sm:text-[10px] font-black rounded bg-rose-600 text-white leading-tight">🏁#${info.subIndex}</span>`;
            } else {
              topRightHtml = `<span class="px-1 py-0.2 text-[8px] sm:text-[10px] font-extrabold rounded ${theme.badge} leading-tight">#${info.subIndex}</span>`;
            }
          } else if (info.status === 'missed') {
            cellClasses = `bg-amber-50 dark:bg-amber-950/30 border-amber-400 dark:border-amber-700/60 border-l-[3px] sm:border-l-4 border-l-amber-500 text-amber-950 dark:text-amber-100 cursor-pointer`;
            topRightHtml = `<span class="px-1 py-0.2 text-[8px] sm:text-[10px] font-bold rounded bg-amber-200 dark:bg-amber-800 text-amber-900 dark:text-amber-100 leading-tight">#${info.subIndex}</span>`;
            bottomBadgeHtml = `<span class="w-full text-center text-[9px] sm:text-[10px] font-extrabold px-0.5 py-0.5 rounded bg-amber-500 dark:bg-amber-600 text-white truncate leading-none"><span class="sm:hidden">Проп.+1</span><span class="hidden sm:inline">Пропуск (+1)</span></span>`;
          } else if (info.status === 'holiday') {
            cellClasses = `bg-purple-50 dark:bg-purple-950/30 border-purple-300 dark:border-purple-700/60 border-l-[3px] sm:border-l-4 border-l-purple-500 text-purple-950 dark:text-purple-100 cursor-pointer`;
            bottomBadgeHtml = `<span class="w-full text-center text-[9px] sm:text-[10px] font-bold px-0.5 py-0.5 rounded bg-purple-200 dark:bg-purple-800 text-purple-900 dark:text-purple-100 truncate leading-none">Выходной</span>`;
          }
        }
        if (isDimmedByFilter) cellClasses += ' opacity-25 scale-95';
        if (isToday) cellClasses += ' ring-2 ring-amber-500';

        const editable = !isWeekend && info && !isSubHidden && iso >= state.startDate;
        const label = gardenStatus(info);
        const compact = info?.status === 'missed' ? 'Пр' : info?.status === 'holiday' ? 'Вых' :
          info?.isCompletedVisit ? '✓' : '·';
        const extra = engInfo ? ', английский' : '';
        const attrs = saturday ? 'aria-label="Суббота, ' + formatHumanDate(iso) + '"' :
          editable ? `aria-label="${formatHumanDate(iso)}, ${label}${extra}" data-garden-date="${iso}" aria-pressed="${chosen===iso}"` : 'disabled';
        weeksHtml += `
          <button type="button" ${attrs} onclick="toggleDayStatus('${iso}')" class="day-card text-left border rounded-lg sm:rounded-xl p-1 sm:p-2 min-h-[64px] sm:min-h-[88px] flex flex-col justify-between select-none overflow-hidden ${cellClasses}">
            <span class="flex justify-between items-start gap-0.5 w-full"><span class="font-extrabold text-xs sm:text-sm leading-none ${isToday ? 'bg-amber-500 text-white px-1 py-0.5 rounded' : ''}">${day}</span><span class="desktop-day">${topRightHtml}</span></span>
            <span class="desktop-day mt-1 flex flex-col gap-0.5 w-full">${englishPillHtml}${bottomBadgeHtml}</span>
            <span class="small-day">${engInfo ? '<b class="text-blue-500">А</b> ' : ''}${editable ? compact : saturday ? (saturdayExpense(iso) ? '₽' : info?.status==='attended' ? '✓' : '+') : ''}</span>
          </button>
        `;
      });
      const selection = w.cells.find(c => c.iso === chosen && c.info && c.colIndex < 5 && !hiddenSubIndices.has(c.info.subIndex));
      if (selection) weeksHtml += gardenActions(chosen,selection.info);
    });

    const hiddenWeeksNoticeHtml = hiddenWeeksCount > 0 ? `<button onclick="toggleMonthHiddenWeeks('${monthKey}')" class="text-[11px] font-bold px-2.5 py-1 rounded-lg border border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-400">${isMonthForceExpanded ? '▲ Свернуть прошедшие' : `▼ Скрыто недель: ${hiddenWeeksCount} (показать)`}</button>` : '';

    calContainer.insertAdjacentHTML('beforeend', `
      <div data-month="${monthKey}" class="bg-white dark:bg-slate-900 p-3 sm:p-5 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-800 transition-colors duration-300">
        <div class="flex flex-wrap justify-between items-center gap-2 mb-2.5">
          <h2 class="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white">${monthNames[curM]} ${curY}</h2>
        </div>
        <div class="grid ${gridColsClass} gap-1 sm:gap-2 text-center text-[11px] sm:text-xs font-bold text-slate-400 mb-1.5">${weekDays.map(w => `<div>${w}</div>`).join('')}</div>
        <div class="grid ${gridColsClass} gap-1 sm:gap-2">${weeksHtml}</div>
      </div>
    `);
  }

  syncGardenCalendarLayout();
  if (activeMainTab === 'analytics') renderAnalytics(subStats, engStats, dayMap);

  checkPaymentNotifications(subStats, currentGardenSub);
  checkEnglishNotifications(engStats);
  updateMainBanner();
}

// ПРАВИЛЬНЫЙ СТАРТ ПРИЛОЖЕНИЯ
async function bootApp() {
  setInterval(()=>{ if (!document.hidden) showUpcomingEvent(); },60000);
  document.addEventListener('visibilitychange',()=>{ if (!document.hidden) showUpcomingEvent(); });
  updateCloudBadge();
  updateRecoveryButton();
  updatePushBadge();
  render(); // Быстрая отрисовка без отправки уведомлений
  
  if (cloudConfig.apiKey && cloudConfig.binId) {
    await pullFromCloud(true); // Ждем, пока прилетят ваши Периоды #9 и #10
  }
  
  disableAlerts = false; // Снимаем замок
  render(); // Финальная отрисовка — теперь уведомления сработают только по реальным датам
}

// =========================================================================
// 10. ЖЕСТЫ (СВАЙПЫ МЕЖДУ ВКЛАДКАМИ)
// =========================================================================
let touchStartX = 0;
let touchStartY = 0;

document.addEventListener('touchstart', e => {
  touchStartX = e.changedTouches[0].screenX;
  touchStartY = e.changedTouches[0].screenY;
}, {passive: true});

document.addEventListener('touchend', e => {
  const touchEndX = e.changedTouches[0].screenX;
  const touchEndY = e.changedTouches[0].screenY;
  
  // Игнорируем свайпы, если пользователь листает горизонтальную таблицу, нажимает инпуты или графики
  if (e.target.closest('.overflow-x-auto') || e.target.closest('canvas') || e.target.closest('input')) return;

  const deltaX = touchEndX - touchStartX;
  const deltaY = touchEndY - touchStartY;
  
  // Свайп должен быть уверенным (более 60px) и горизонтальным (X больше Y)
  if (Math.abs(deltaX) > 60 && Math.abs(deltaX) > Math.abs(deltaY)) {
    const tabs = ['garden', 'english', 'analytics', 'settings'];
    const currentIdx = tabs.indexOf(activeMainTab);
    if (currentIdx === -1) return;
    
    if (deltaX > 0) {
      // Свайп вправо -> предыдущая вкладка
      if (currentIdx > 0) switchMainTab(tabs[currentIdx - 1]);
    } else {
      // Свайп влево -> следующая вкладка
      if (currentIdx < tabs.length - 1) switchMainTab(tabs[currentIdx + 1]);
    }
  }
}, {passive: true});

syncCalendarDate();
window.addEventListener('focus', syncCalendarDate);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') syncCalendarDate();
});
bootApp();
