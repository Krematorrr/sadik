const WEEK_OCR_CONFIG = 'uley_week_ocr_v1';
const weekScheduleTypes = { activity: 'Занятие', english: 'Английский', trip: 'Путешествие' };
const weekScheduleDateFormat = new Intl.DateTimeFormat('ru-RU', {
  weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC'
});
const weekScheduleField = id => document.getElementById('weekSchedule' + id);
let displayedScheduleWeek = '';
let schedulePhotoFile = null;
let schedulePhotoId = null;
let schedulePreviewUrl = '';
let schedulePhotoUrl = '';
let schedulePhotoShown = null;
let scheduleBusy = false;

function scheduleISO(date) {
  return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
}

function scheduleShift(date, days) {
  const result = new Date(date);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

function scheduleMonday(date) {
  return scheduleShift(date, -((new Date(date).getUTCDay() + 6) % 7));
}

function scheduleText(value, maxLength) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function normalizeScheduleWeek(raw, draft = false) {
  if (!raw || !Array.isArray(raw.events) || raw.events.length > 100) {
    throw new Error('В расписании должен быть список событий (до 100 строк).');
  }
  const weekStart = scheduleISO(raw.weekStart) && scheduleMonday(raw.weekStart) === raw.weekStart
    ? raw.weekStart : '';
  if (!weekStart && !draft) throw new Error('Укажите дату понедельника.');
  const weekEnd = weekStart && scheduleShift(weekStart, 6);
  const events = raw.events.map(event => {
    if (!event || !Object.hasOwn(weekScheduleTypes, event.kind)) {
      throw new Error('Не удалось определить тип события.');
    }
    const title = scheduleText(event.title, 160);
    const english = event.kind === 'english' || /^(англ(?:\.|ийский)(?:\s*язык)?|английский язык)$/i.test(title);
    const kind = english ? 'english' : event.kind;
    const date = scheduleISO(event.date) ? event.date : '';
    const time = english ? '09:30' : (/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(event.time) ? event.time : '');
    if (!draft && (!title || !date || date < weekStart || date > weekEnd ||
        (event.time && !time))) {
      throw new Error('Проверьте название, дату и время каждого события. Дата должна быть в пределах недели.');
    }
    return {
      date, time, kind, title: english ? 'Английский язык' : title,
      note: scheduleText(event.note, 600), source: event.source === 'trip' ? 'trip' : 'day', cancelled: event.cancelled === true,
      review: draft ? scheduleText(event.review, 200) : ''
    };
  });

  // Places with the same name can be visited on different days.
  const key = event => event.title.toLocaleLowerCase('ru').replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const combined = [];
  for (const event of events) {
    if (event.kind !== 'trip') {
      combined.push(event);
      continue;
    }
    const dates = new Set(events.filter(other => other.kind === 'trip' && key(other) === key(event) && other.date)
      .map(other => other.date));
    const matches = combined.filter(other => other.kind === 'trip' && key(other) === key(event) &&
      (other.date === event.date || (dates.size <= 1 && (!other.date || !event.date))));
    const duplicate = event.title && matches[0];
    if (!duplicate) {
      combined.push(event);
      continue;
    }
    duplicate.date ||= event.date;
    if (draft && duplicate.time && event.time && duplicate.time !== event.time) {
      duplicate.review ||= 'На фото указано разное время. Проверьте время в блоке «Путешествие».';
    }
    if (!duplicate.time || (event.time && event.source === 'trip' && duplicate.source !== 'trip')) {
      duplicate.time = event.time;
      duplicate.source = event.source;
    }
    duplicate.cancelled ||= event.cancelled;
    if (event.note && !duplicate.note.includes(event.note)) {
      duplicate.note = [duplicate.note, event.note].filter(Boolean).join(' · ').slice(0, 600);
    }
    duplicate.review ||= event.review;
  }
  const photoId = /^[a-f0-9-]{36}$/.test(raw.photoId) ? raw.photoId : null;
  combined.sort((a, b) => a.date.localeCompare(b.date) || (a.time || '99:99').localeCompare(b.time || '99:99'));
  return {
    weekStart, theme: scheduleText(raw.theme, 160), photoId,
    events: combined.map(({ source, ...event }) => event)
  };
}

function validateWeekSchedules(value) {
  if (!Array.isArray(value)) throw new Error('Проверьте расписания недель.');
  const weeks = value.map(week => normalizeScheduleWeek(week));
  if (new Set(weeks.map(week => week.weekStart)).size !== weeks.length) {
    throw new Error('Одна и та же неделя расписания указана несколько раз.');
  }
  return weeks.sort((a, b) => a.weekStart.localeCompare(b.weekStart));
}

async function schedulePhoto(id, file) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('uley-week-schedule', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('photos');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction('photos', file === undefined ? 'readonly' : 'readwrite');
      const photos = transaction.objectStore('photos');
      if (Array.isArray(id) && file === null) {
        id.forEach(key=>photos.delete(key));
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error);
        return;
      }
      const request = id === undefined ? photos.getAllKeys() : file === undefined ? photos.get(id) : file === null ? photos.delete(id) : photos.put(file, id);
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

function scheduleEventMarkup(event) {
  return (specialEvent(event) ? '<li class="special-event"><span aria-label="Особое событие">★ </span>' : '<li class="py-0.5">') +
    (event.time ? '<span class="mr-2 font-semibold">' + event.time + '</span>' : '') +
    (event.cancelled ? '<s>' + escapeHtml(event.title) + '</s> <span class="text-rose-600 dark:text-rose-300">Отменено</span>' :
      escapeHtml(event.title)) +
    (event.note ? '<p class="text-xs text-slate-500 dark:text-slate-400">' + escapeHtml(event.note) + '</p>' : '') + '</li>';
}

function selectedScheduleWeek() {
  return displayedScheduleWeek || scheduleMonday(state.simulatedToday);
}

function renderWeekSchedule() {
  const monday = selectedScheduleWeek();
  const currentMonday = scheduleMonday(state.simulatedToday);
  const isCurrent = monday === currentMonday;
  const status = weekScheduleField('PeriodLabel');
  if (isCurrent) {
    status.textContent = 'Текущая неделя';
    displayedScheduleWeek = '';
  } else if (monday > currentMonday) {
    status.textContent = monday === scheduleShift(currentMonday, 7) ? 'Следующая неделя' : 'Будущая неделя';
  } else {
    status.textContent = monday === scheduleShift(currentMonday, -7) ? 'Предыдущая неделя' : 'Прошедшая неделя';
  }
  status.className = 'rounded-full px-2.5 py-1 font-semibold ' + (isCurrent
    ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900 dark:text-emerald-100'
    : monday > currentMonday
      ? 'bg-blue-100 text-blue-900 dark:bg-blue-900 dark:text-blue-100'
      : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200');
  const friday = scheduleShift(monday, 4);
  const week = state.weekSchedules?.find(entry => entry.weekStart === monday);
  weekScheduleField('Dates').textContent = formatShortDate(monday) + ' – ' + formatHumanDate(friday);
  weekScheduleField('Jump').value = monday;
  weekScheduleField('Export').hidden = !week;
  weekScheduleField('Export').textContent = week?.photoId ? 'Скачать .uley' : 'Скачать JSON';
  showUpcomingEvent();
  weekScheduleField('Edit').hidden = !week;
  weekScheduleField('Current').hidden = isCurrent;
  weekScheduleField('Summary').innerHTML = week
    ? (week.theme ? '<p class="font-bold">' + escapeHtml(week.theme) + '</p>' : '')
    : '<p class="text-slate-500">Расписание на эту неделю ещё не добавлено.</p>';
  weekScheduleField('Days').innerHTML = week ? Array.from({ length: 5 }, (_, index) => {
    const date = scheduleShift(monday, index);
    const events = week.events.filter(event => event.date === date);
    const today = date === state.simulatedToday;
    const card = today
      ? '<div aria-current="date" class="rounded-xl p-2 bg-indigo-50 ring-2 ring-inset ring-indigo-600 dark:bg-indigo-950 dark:ring-indigo-400">'
      : '<div class="rounded-xl bg-slate-50 p-2 dark:bg-slate-800">';
    const badge = today
      ? '<span class="rounded-full bg-indigo-600 px-2 py-0.5 text-xs font-bold text-white dark:bg-indigo-300 dark:text-indigo-950">Сегодня</span>'
      : '';
    return card + '<h3 class="flex flex-wrap items-center justify-between gap-1 font-semibold capitalize">' +
      weekScheduleDateFormat.format(new Date(date)) + badge + '</h3>' + (events.length
        ? '<ul>' + events.map(event => scheduleEventMarkup(event)).join('') + '</ul>'
        : '<p class="text-slate-500">Нет событий</p>') + '</div>';
  }).join('') : '';

  const photoId = week?.photoId || null;
  if (photoId === schedulePhotoShown) return;
  schedulePhotoShown = photoId;
  weekScheduleField('Photo').hidden = true;
  if (weekScheduleField('PhotoDialog').open) weekScheduleField('PhotoDialog').close();
  weekScheduleField('PhotoImage').removeAttribute('src');
  URL.revokeObjectURL(schedulePhotoUrl);
  schedulePhotoUrl = '';
  if (!photoId) return;
  schedulePhoto(photoId).then(file => {
    if (!file || schedulePhotoShown !== photoId) return;
    schedulePhotoUrl = URL.createObjectURL(file);
    weekScheduleField('PhotoImage').src = schedulePhotoUrl;
    weekScheduleField('Photo').hidden = false;
  }).catch(() => {});
}

function setSchedulePreview(file) {
  URL.revokeObjectURL(schedulePreviewUrl);
  const preview = weekScheduleField('Preview');
  preview.removeAttribute('src');
  preview.hidden = !file;
  if (file) {
    schedulePreviewUrl = URL.createObjectURL(file);
    preview.src = schedulePreviewUrl;
  }
}

function scheduleStatus(message) {
  weekScheduleField('Status').textContent = message;
}

function readScheduleConfig() {
  try {
    return JSON.parse(localStorage.getItem(WEEK_OCR_CONFIG)) || {};
  } catch {
    return {};
  }
}

function openScheduleEditor(week) {
  const { endpoint, token } = readScheduleConfig();
  weekScheduleField('Endpoint').value = endpoint || '';
  weekScheduleField('Token').value = token || '';
  weekScheduleField('File').value = '';
  weekScheduleField('Json').value = '';
  weekScheduleField('ImportFields').hidden = Boolean(week);
  weekScheduleField('DialogHeading').textContent = week ? 'Изменить расписание' : 'Расписание по фото';
  weekScheduleField('Draft').hidden = true;
  weekScheduleField('Start').readOnly = Boolean(week);
  weekScheduleField('DraftRows').replaceChildren();
  schedulePhotoFile = null;
  schedulePhotoId = week?.photoId || null;
  scheduleStatus('');
  setSchedulePreview(null);
  weekScheduleField('Dialog').showModal();
  if (week) fillScheduleDraft(week);
  if (schedulePhotoId) {
    const id = schedulePhotoId;
    schedulePhoto(id).then(file => {
      if (weekScheduleField('Dialog').open && schedulePhotoId === id) setSchedulePreview(file);
    }).catch(() => {});
  }
}

function addScheduleRow(event = {}) {
  const row = document.createElement('fieldset');
  row.className = 'grid min-w-0 gap-2 rounded-xl border border-slate-300 p-2 dark:border-slate-700 sm:grid-cols-3';
  row.innerHTML =
    '<label>Дата<input type="date" name="date" class="week-schedule-input" required></label>' +
    '<label>Время<input type="time" name="time" class="week-schedule-input"></label>' +
    '<label>Тип<select name="kind" class="week-schedule-input">' +
    Object.entries(weekScheduleTypes).map(([key, title]) => '<option value="' + key + '">' + title + '</option>').join('') +
    '</select></label>' +
    '<label class="sm:col-span-3">Название<input name="title" class="week-schedule-input" maxlength="160" required></label>' +
    '<label class="sm:col-span-3">Примечание<input name="note" class="week-schedule-input" maxlength="600"></label>' +
    '<label class="flex items-center gap-2"><input type="checkbox" name="cancelled">Отменено</label>' +
    '<button type="button" class="justify-self-start rounded-lg border px-3 py-1 sm:col-start-3">Удалить событие</button>';
  for (const key of ['date', 'time', 'kind', 'title', 'note']) {
    row.elements.namedItem(key).value = event[key] ?? (key === 'kind' ? 'activity' : '');
  }
  row.elements.cancelled.checked = Boolean(event.cancelled);
  const setTime = () => {
    const english = row.elements.kind.value === 'english';
    if (english) row.elements.time.value = '09:30';
    row.elements.time.readOnly = english;
  };
  setTime();
  row.elements.kind.addEventListener('change', setTime);
  row.querySelector('button').addEventListener('click', () => {
    row.remove();
    renderScheduleChanges();
  });
  if (event.review || (event.title && !event.date)) {
    const review = document.createElement('p');
    review.className = 'text-amber-700 dark:text-amber-300 sm:col-span-3';
    review.textContent = 'Проверьте по фото. ' + (event.review || 'Дата не распознана.');
    row.append(review);
  }
  weekScheduleField('DraftRows').append(row);
}

function fillScheduleDraft(raw) {
  const week = normalizeScheduleWeek(raw, true);
  weekScheduleField('Start').value = week.weekStart;
  weekScheduleField('Theme').value = week.theme;
  weekScheduleField('DraftRows').replaceChildren();
  week.events.forEach(addScheduleRow);
  weekScheduleField('Draft').hidden = false;
  renderScheduleChanges();
}

function readScheduleDraft() {
  const events = [...weekScheduleField('DraftRows').children].map(row => {
    const values = {};
    for (const input of row.elements) {
      if (input.name) values[input.name] = input.type === 'checkbox' ? input.checked : input.value;
    }
    return values;
  });
  return normalizeScheduleWeek({
    weekStart: weekScheduleField('Start').value, theme: weekScheduleField('Theme').value, events, photoId: schedulePhotoId
  });
}

function renderScheduleChanges() {
  const date = weekScheduleField('Start').value;
  const current = state.weekSchedules?.find(week => week.weekStart === date);
  const summary = weekScheduleField('Changes');
  summary.textContent = '';
  if (!current) return;
  let next;
  try {
    next = readScheduleDraft();
  } catch {
    summary.textContent = 'Эта неделя уже есть. Проверьте поля и сравните изменения перед сохранением.';
    return;
  }
  const label = event => [formatShortDate(event.date), event.time, event.title, event.cancelled ? 'отменено' : '', event.note]
    .filter(Boolean).join(' · ');
  function listChanges(source, other) {
    const unmatched = other.map(event => JSON.stringify(event));
    return source.filter(event => {
      const index = unmatched.indexOf(JSON.stringify(event));
      if (index < 0) return true;
      unmatched.splice(index, 1);
      return false;
    }).map(label);
  }
  const added = listChanges(next.events, current.events);
  const removed = listChanges(current.events, next.events);
  const parts = [];
  if (current.theme !== next.theme) parts.push('Новая тема — ' + (next.theme || 'без темы'));
  if (removed.length) parts.push('Уйдут старые записи — ' + removed.join('; '));
  if (added.length) parts.push('Появятся записи — ' + added.join('; '));
  summary.textContent = parts.length ? parts.join('. ') + '.' : 'Список событий и тема останутся прежними.';
}

async function scheduleImageData(file) {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  try {
    const scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d', { alpha: false });
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.9);
  } finally {
    bitmap.close();
  }
}

function scheduleSetBusy(value) {
  scheduleBusy = value;
  for (const control of weekScheduleField('Dialog').querySelectorAll('button, input, select, textarea')) {
    control.disabled = value;
  }
}

async function recognizeSchedulePhoto() {
  if (!schedulePhotoFile) return scheduleStatus('Выберите фото расписания.');
  const { endpoint, token } = readScheduleConfig();
  if (!endpoint || !token) {
    weekScheduleField('Config').open = true;
    return scheduleStatus('Подключите сервис распознавания или вставьте готовый результат из ChatGPT.');
  }
  scheduleStatus('Распознаём расписание…');
  scheduleSetBusy(true);
  try {
    const image = await scheduleImageData(schedulePhotoFile);
    const response = await fetch(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ image, referenceDate: selectedScheduleWeek() }),
      signal: AbortSignal.timeout(60000)
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Сервис распознавания недоступен.');
    fillScheduleDraft(data);
    scheduleStatus('Проверьте дни, время и выделенные строки.');
  } catch (error) {
    scheduleStatus('Распознавание не удалось. ' + (error.message || 'Можно повторить или вставить результат из ChatGPT.'));
  } finally {
    scheduleSetBusy(false);
  }
}

async function saveWeekSchedule(event) {
  event.preventDefault();
  if (scheduleBusy) return;
  scheduleSetBusy(true);
  let newPhotoId;
  let committed = false;
  try {
    const week = readScheduleDraft();
    const original = state.weekSchedules?.find(item => item.weekStart === week.weekStart);
    const snapshot = JSON.stringify(original);
    if (original && !weekScheduleField('Start').readOnly &&
        !await askUser('Неделя с '+formatHumanDate(week.weekStart)+' уже есть. Заменить её расписание? '+
          (schedulePhotoFile ? 'Будет сохранено новое фото.' : 'Прежнее фото сохранится.'),'Заменить неделю')) return;
    if (schedulePhotoFile) {
      newPhotoId = crypto.randomUUID();
      await schedulePhoto(newPhotoId, schedulePhotoFile);
      week.photoId = newPhotoId;
    }
    const prior = state.weekSchedules?.find(item => item.weekStart === week.weekStart);
    if (snapshot !== JSON.stringify(prior) || localStorage.getItem(STORAGE_KEY) !== lastLocalRaw)
      throw new Error('Данные изменились. Обновите страницу и проверьте неделю.');
    week.photoId ||= prior?.photoId || null;
    const weeks = (state.weekSchedules || []).filter(item => item.weekStart !== week.weekStart);
    displayedScheduleWeek = week.weekStart === scheduleMonday(state.simulatedToday) ? '' : week.weekStart;
    committed = saveState({ ...state, weekSchedules: validateWeekSchedules([...weeks, week]) });
    if (!committed) throw new Error('Неделя не сохранена. Проверьте свободное место в браузере.');
    weekScheduleField('Dialog').close();
  } catch (error) {
    if (newPhotoId && !committed) schedulePhoto(newPhotoId, null).catch(() => {});
    scheduleStatus(error.message || 'Не удалось сохранить неделю.');
  } finally {
    scheduleSetBusy(false);
  }
}

weekScheduleField('Prev').onclick = () => {
  displayedScheduleWeek = scheduleShift(selectedScheduleWeek(), -7);
  renderWeekSchedule();
};
weekScheduleField('Next').onclick = () => {
  displayedScheduleWeek = scheduleShift(selectedScheduleWeek(), 7);
  renderWeekSchedule();
};
weekScheduleField('Current').onclick = () => {
  displayedScheduleWeek = '';
  renderWeekSchedule();
};
weekScheduleField('Photo').onclick = () => {
  if (schedulePhotoUrl && !weekScheduleField('PhotoDialog').open) weekScheduleField('PhotoDialog').showModal();
};
weekScheduleField('Edit').onclick = () =>
  openScheduleEditor(state.weekSchedules?.find(week => week.weekStart === selectedScheduleWeek()));
weekScheduleField('Import').onclick = () => openScheduleEditor();
weekScheduleField('Close').onclick = () => weekScheduleField('Dialog').close();
weekScheduleField('Dialog').addEventListener('cancel', event => { if (scheduleBusy) event.preventDefault(); });
weekScheduleField('Dialog').addEventListener('close', () => setSchedulePreview(null));
weekScheduleField('File').onchange = event => {
  schedulePhotoFile = event.target.files[0] || null;
  setSchedulePreview(schedulePhotoFile);
  weekScheduleField('Draft').hidden = true;
  scheduleStatus('');
};
weekScheduleField('Recognize').onclick = recognizeSchedulePhoto;
weekScheduleField('ConfigSave').onclick = () => {
  try {
    const endpoint = new URL(weekScheduleField('Endpoint').value.trim());
    const token = weekScheduleField('Token').value.trim();
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || !token) throw new Error();
    localStorage.setItem(WEEK_OCR_CONFIG, JSON.stringify({ endpoint: endpoint.href, token }));
    weekScheduleField('Config').open = false;
    scheduleStatus('Сервис распознавания подключён в этом браузере.');
  } catch {
    scheduleStatus('Укажите HTTPS-адрес сервиса и код доступа.');
  }
};
weekScheduleField('CopyPrompt').onclick = async () => {
  try {
    await navigator.clipboard.writeText(
      'Распознай приложенное фото расписания детского сада. Верни только JSON формата ' +
      '{"weekStart":"YYYY-MM-DD","theme":"","events":[{"date":"YYYY-MM-DD","time":"HH:MM","kind":"activity|english|trip","title":"","note":"","cancelled":false,"review":""}]}. ' +
      'Ориентир для года — ' + selectedScheduleWeek() + '. weekStart — дата понедельника. ' +
      'Английский всегда в 09:30. Зачёркнутые события пометь cancelled. ' +
      'Путешествия из блоков дней и из блока «Путешествие» объедини по дате и месту. Сохрани время и детали из обеих записей. ' +
      'Если значения нет или его не разобрать, оставь пустую строку. Сомнения укажи в review.'
    );
    scheduleStatus('Запрос скопирован. Отправьте его в ChatGPT вместе с фото.');
  } catch {
    scheduleStatus('Браузер не разрешил скопировать запрос.');
  }
};
weekScheduleField('ParseJson').onclick = () => {
  try {
    const text = weekScheduleField('Json').value.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    fillScheduleDraft(JSON.parse(text));
    scheduleStatus('Проверьте дни, время и выделенные строки.');
  } catch {
    scheduleStatus('Ответ не удалось прочитать. Вставьте только JSON с расписанием.');
  }
};
weekScheduleField('AddRow').onclick = () => addScheduleRow({ date: weekScheduleField('Start').value });
weekScheduleField('Draft').addEventListener('change', renderScheduleChanges);
weekScheduleField('Draft').addEventListener('submit', saveWeekSchedule);

// Links and files contain a draft only. Never accept service settings or photo IDs.
function receiveScheduleDraft(raw) {
  const clean = normalizeScheduleWeek({ weekStart:raw.weekStart, theme:raw.theme, events:raw.events }, true);
  if (!clean.weekStart) throw new Error('Empty draft');
  if (!weekScheduleField('Dialog').open) openScheduleEditor(null);
  fillScheduleDraft(clean);
  scheduleStatus('Черновик получен. Проверьте расписание перед сохранением.');
  weekScheduleField('Draft').scrollIntoView({block:'start'});
}
async function unpackSchedulePhoto(raw) {
  if (raw.format !== 'uley-week-v1' || typeof raw.photo !== 'string') throw new Error();
  const header = /^data:image\/(jpeg|png|webp);base64,/.exec(raw.photo);
  if (!header) throw new Error();
  const type = header[1];
  const binary = atob(raw.photo.slice(header[0].length));
  const signature = {jpeg:'\xff\xd8\xff', png:'\x89PNG\r\n\x1a\n', webp:'RIFF'};
  if (!binary.startsWith(signature[type]) || (type === 'webp' && binary.slice(8,12) !== 'WEBP')) throw new Error();
  const bytes = new Uint8Array(binary.length);
  for (let i=0; i<binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const photo = new File([bytes], 'schedule.' + type, {type:'image/' + type});
  const bitmap = await createImageBitmap(photo);
  bitmap.close();
  return photo;
}

weekScheduleField('ImportFile').onchange = async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file || scheduleBusy) return;
  scheduleSetBusy(true);
  try {
    if (file.size > 12 * 1024 * 1024) return scheduleStatus('Файл больше 12 МБ. Уменьшите фото.');
    const raw = JSON.parse(await file.text());
    const bundle = /\.uley$/i.test(file.name) || 'photo' in raw || raw.format === 'uley-week-v1';
    if (!bundle && file.size > 100000) throw new Error();
    const photo = bundle ? await unpackSchedulePhoto(raw) : null;
    if (!weekScheduleField('Dialog').open) return;
    receiveScheduleDraft(raw);
    if (photo) {
      weekScheduleField('File').value = '';
      schedulePhotoFile = photo;
      setSchedulePreview(photo);
      scheduleStatus('Фото и расписание загружены. Проверьте неделю перед сохранением.');
      weekScheduleField('Preview').scrollIntoView({block:'start'});
    }
  } catch {
    scheduleStatus('Проверьте файл. Нужен .uley с фото или JSON одной недели.');
  } finally { scheduleSetBusy(false); }
};
function receiveScheduleLink() {
  const prefix = '#uley-week=';
  if (!location.hash.startsWith(prefix)) return;
  const encoded = location.hash.slice(prefix.length);
  history.replaceState(history.state, '', location.pathname + location.search);
  if (scheduleBusy || document.querySelector('dialog[open]')) {
    notifyUser('Закройте открытое окно и повторно откройте ссылку.');
    return;
  }
  try {
    if (encoded.length > 100000) throw new Error();
    const bytes = Uint8Array.from(atob(encoded.replace(/-/g,'+').replace(/_/g,'/')), c=>c.charCodeAt(0));
    receiveScheduleDraft(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)));
  } catch { notifyUser('Не удалось открыть расписание. Попробуйте импорт файла недели.'); }
}
window.addEventListener('load', receiveScheduleLink);
window.addEventListener('hashchange', receiveScheduleLink);

function specialEvent(event) {
  return !event.cancelled && (event.kind === 'trip' || /праздник|утренник|экскурси|мастер[ –-]?класс|ярмарк|спектакл|концерт/i.test(event.title));
}

function showWeek(date) {
  if (!scheduleISO(date) || date<'1900-01-01' || date>'9999-12-24') return;
  displayedScheduleWeek = scheduleMonday(date);
  renderWeekSchedule();
  const panel = document.getElementById('weekSchedule');
  panel.classList.add('mobile-open');
  document.getElementById('mobileScheduleToggle').setAttribute('aria-expanded','true');
  panel.scrollIntoView({block:'start'});
}

function showUpcomingEvent() {
  const now = new Date();
  const time = simulatedDateOverride ? '' : now.toTimeString().slice(0,5);
  const event = (state.weekSchedules || []).flatMap(w=>w.events)
    .filter(e=>!e.cancelled && ![0,6].includes(new Date(e.date).getUTCDay()) &&
      (e.date > state.simulatedToday || (e.date === state.simulatedToday && (!e.time || e.time >= time))) &&
      !(e.kind==='english' && ['holiday','missed'].includes(state.exceptions[e.date])))
    .sort((a,b)=>a.date.localeCompare(b.date) || (a.time||'99:99').localeCompare(b.time||'99:99'))[0];
  const button = weekScheduleField('Upcoming');
  button.hidden = !event;
  if (!event) return;
  button.textContent = (specialEvent(event)?'★ ':'') + (event.date===state.simulatedToday?'Сегодня':formatShortDate(event.date)) +
    (event.time?' · '+event.time:'')+' · '+event.title+' ›';
  button.setAttribute('aria-label','Ближайшее мероприятие. '+button.textContent);
  button.onclick = ()=>showWeek(event.date);
}

weekScheduleField('Jump').onchange = event => showWeek(event.target.value);
weekScheduleField('Export').onclick = async () => {
  const week = state.weekSchedules?.find(w=>w.weekStart===selectedScheduleWeek());
  if (!week) return;
  const {photoId,...data} = week;
  const name = 'uley-'+data.weekStart;
  try {
    const photo = photoId && await schedulePhoto(photoId);
    if (!photo) {
      if (photoId && !await askUser('Фото недоступно на этом устройстве. Скачать только расписание в JSON?', 'Скачать JSON')) return;
      return downloadJson(JSON.stringify(data),name+'.json');
    }
    if (photo.size > 9*1024*1024) throw new Error('Фото слишком большое для .uley. Лимит файла 12 МБ.');
    const url = await new Promise((resolve,reject)=>{
      const reader = new FileReader();
      reader.onload = ()=>resolve(reader.result);
      reader.onerror = ()=>reject(reader.error);
      reader.readAsDataURL(photo);
    });
    const bundle = {...data,format:'uley-week-v1',photo:url};
    const text = JSON.stringify(bundle);
    if (new Blob([text]).size>12*1024*1024) throw new Error('Файл больше 12 МБ.');
    await unpackSchedulePhoto(bundle);
    downloadJson(text,name+'.uley');
  } catch (error) {
    notifyUser(error.message || 'Не удалось экспортировать снимок. Поддерживаются JPEG, PNG и WebP.');
  }
};

function protectedPhotos() {
  const keep = new Set();
  for (const data of [state, undoSnapshot, JSON.parse(localStorage.getItem(STORAGE_KEY)),
    JSON.parse(localStorage.getItem(REPLACEMENT_BACKUP_KEY))]) {
    for (const week of data?.weekSchedules || []) if (week.photoId) keep.add(week.photoId);
  }
  return keep;
}

document.getElementById('cleanupPhotos').onclick = async () => {
  try {
    const keep = protectedPhotos();
    const keys = (await schedulePhoto()).filter(k=>typeof k==='string' && /^[a-f0-9-]{36}$/.test(k) && !keep.has(k));
    if (!keys.length) return notifyUser('Лишних фотографий нет');
    if (!await askUser('Удалить неиспользуемые фото на этом устройстве ('+keys.length+')? Старые скачанные JSON-копии могут ссылаться на эти снимки. Удаление необратимо.', 'Удалить фото')) return;
    const protectedNow = protectedPhotos();
    const unused = keys.filter(id=>!protectedNow.has(id));
    await schedulePhoto(unused, null);
    notifyUser('Удалено фотографий: '+unused.length);
  } catch { notifyUser('Не удалось проверить хранилище фотографий.'); }
};
