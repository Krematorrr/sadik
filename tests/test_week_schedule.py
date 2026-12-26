"""Browser tests for the schedule import, without real cloud credentials."""
import json
import os
from pathlib import Path
import unittest

import test_sync_import as sync

MOCK = 'https://schedule.example.test/'
WEEK = {
    'weekStart': '2026-11-30',
    'theme': 'Встречаем зиму!',
    'events': [
        {'date': '2026-12-01', 'kind': 'english', 'title': 'Англ. язык', 'time': '10:00'},
        {'date': '2026-12-02', 'kind': 'activity', 'title': 'Музыкальное занятие',
         'time': '15:30', 'cancelled': True},
        {'date': '2026-12-03', 'kind': 'english', 'title': 'Английский язык'},
        {'date': '2026-12-04', 'kind': 'trip', 'title': 'Картинная галерея',
         'time': '11:00', 'source': 'day', 'note': 'От группы'},
        {'date': '2026-12-04', 'kind': 'trip', 'title': 'картинная галерея',
         'time': '11:30', 'source': 'trip', 'note': 'Экскурсия и мастер-класс'},
        {'date': '2026-12-05', 'kind': 'trip', 'title': 'Картинная галерея'},
    ],
}


class WeekSchedule(unittest.TestCase):
    setUpClass = classmethod(sync.SyncImport.setUpClass.__func__)
    tearDownClass = classmethod(sync.SyncImport.tearDownClass.__func__)
    setUp = sync.SyncImport.setUp
    open = sync.SyncImport.open
    stored = sync.SyncImport.stored
    wait_text = sync.SyncImport.wait_text
    answer_dialog = sync.SyncImport.answer_dialog

    def route(self, route):
        if route.request.url == MOCK:
            headers = {
                'Access-Control-Allow-Origin': self.url.rstrip('/'),
                'Access-Control-Allow-Headers': 'Authorization, Content-Type',
                'Access-Control-Allow-Methods': 'POST, OPTIONS',
            }
            if route.request.method == 'OPTIONS':
                return route.fulfill(status=204, headers=headers)
            self.photo_calls.append(route.request.post_data_json)
            return route.fulfill(headers=headers, json=WEEK)
        return sync.SyncImport.route(self, route)

    def test_week_status_changes_on_monday(self):
        data = dict(sync.STUB, weekSchedules=[{'weekStart': '2026-12-21', 'events': []}])
        p = self.open(data, mobile=True, cloud=False, clock_time='2026-12-20T23:59:30+03:00')
        p.set_viewport_size({'width': 320, 'height': 800})
        p.locator('#mobileScheduleToggle').click()
        status = p.locator('#weekSchedulePeriodLabel')
        back = p.get_by_role('button', name='Вернуться к текущей неделе')
        self.assertEqual(status.inner_text(), 'Текущая неделя')
        self.assertFalse(back.is_visible())
        for action, expected in [('Prev', 'Предыдущая неделя'), ('Prev', 'Прошедшая неделя'),
                                 ('Current', 'Текущая неделя'), ('Next', 'Следующая неделя'),
                                 ('Next', 'Будущая неделя'), ('Prev', 'Следующая неделя')]:
            p.locator('#weekSchedule' + action).click()
            self.assertEqual(status.inner_text(), expected)
        self.assertTrue(back.is_visible())
        self.assertLessEqual(back.bounding_box()['x'] + back.bounding_box()['width'], 320)
        self.assertIn('21.12', p.locator('#weekScheduleDates').inner_text())
        p.clock.fast_forward(31000)
        self.assertEqual(status.inner_text(), 'Текущая неделя')
        self.assertFalse(back.is_visible())
        self.assertIn('понедельник', p.locator('#weekScheduleDays [aria-current]').inner_text().lower())
        self.assertFalse(self.errors, self.errors)

    def test_current_day_moves_at_midnight_and_only_marks_current_week(self):
        data = dict(sync.STUB, weekSchedules=[
            {'weekStart': monday, 'events': []} for monday in ('2026-12-14', '2026-12-21')
        ])
        p = self.open(data, cloud=False, clock_time='2026-12-17T23:59:30+03:00')
        today = p.locator('#weekScheduleDays > [aria-current="date"]')
        self.assertEqual(today.count(), 1)
        self.assertIn('четверг', today.inner_text().lower())
        p.clock.fast_forward(31000)
        self.assertEqual(today.count(), 1)
        self.assertIn('пятница', today.inner_text().lower())
        p.locator('#weekScheduleNext').click()
        self.assertEqual(p.locator('#weekScheduleDays h3').count(), 5)
        self.assertEqual(today.count(), 0)
        p.locator('#weekScheduleCurrent').click()
        self.assertEqual(today.count(), 1)
        p.clock.fast_forward(86400000)
        self.assertEqual(today.count(), 0)
        self.assertEqual(p.locator("#weekScheduleDays h3").count(), 5)
        self.assertFalse(self.errors, self.errors)

    def test_mobile_photo_import_preview_then_persist(self):
        self.photo_calls = []
        data = {
            **sync.STUB,
            'english': {
                **sync.STUB['english'],
                'subscriptions': [{'id': 42, 'price': 5600, 'isPaid': True,
                                   'lessons': [{'id': 1, 'date': '2026-12-04', 'status': 'planned'}]}],
            },
        }
        p = self.open(data, mobile=True, clock_time='2026-12-04T10:00:00+03:00')
        existing_english = p.evaluate('() => state.english')
        self.assertIn('ещё не добавлено', p.locator('#weekScheduleSummary').inner_text())
        p.locator('#mobileScheduleToggle').click()
        p.locator('#weekScheduleImport').click()
        p.locator('#weekScheduleFile').set_input_files(
            Path(os.environ.get('ULEY_SCHEDULE_PHOTO', sync.ROOT / 'icon.jpg'))
        )
        p.locator('#weekScheduleRecognize').click()
        p.locator('#weekScheduleEndpoint').fill(MOCK)
        p.locator('#weekScheduleToken').fill('only-for-this-test')
        p.locator('#weekScheduleConfigSave').click()
        p.locator('#weekScheduleRecognize').click()
        self.wait_text(p, '#weekScheduleStatus', 'Проверьте дни')
        self.assertEqual(len(self.photo_calls), 1)
        self.assertTrue(self.photo_calls[0]['image'].startswith('data:image/jpeg;base64,'))
        self.assertNotIn('weekSchedules', self.stored(p))
        self.assertEqual(p.locator('#weekScheduleDraftRows fieldset').count(), 5)
        self.assertIn('разное время', p.locator('#weekScheduleDraftRows').inner_text())
        p.get_by_role('button', name='Сохранить неделю').click()
        self.wait_text(p, '#weekScheduleDays', '11:30')
        state = self.stored(p)
        events = state['weekSchedules'][0]['events']
        self.assertEqual([event['time'] for event in events if event['kind'] == 'english'], ['09:30', '09:30'])
        self.assertTrue(events[1]['cancelled'])
        self.assertEqual(events[3]['note'], 'От группы · Экскурсия и мастер-класс')
        self.assertEqual(state['english'], existing_english)
        self.assertNotIn('data:image', json.dumps(state))
        p.reload()
        p.locator('#mobileScheduleToggle').click()
        schedule = p.locator('#weekSchedule')
        self.assertEqual(schedule.locator('#weekScheduleDays h3:visible').count(), 5)
        friday_marker = schedule.locator('[aria-current="date"]').get_by_text("Сегодня", exact=True)
        self.assertEqual(friday_marker.count(), 1)
        self.assertEqual(schedule.get_by_text('Ближайшее путешествие', exact=True).count(), 0)
        self.assertEqual(schedule.get_by_text('Вся неделя', exact=True).count(), 0)
        friday = schedule.locator('#weekScheduleDays > div').filter(has_text='пятница')
        self.assertEqual(friday.locator('li').filter(has_text='Картинная галерея').count(), 1)
        self.wait_text(p, '#weekScheduleDays', 'Отменено')
        photo = p.get_by_role('button', name='Открыть исходное фото')
        photo.click()
        viewer = p.get_by_role('dialog', name='Исходное фото расписания')
        viewer.wait_for(state='visible')
        p.wait_for_function("document.querySelector('#weekSchedulePhotoImage').naturalWidth > 0")
        viewer.get_by_role('button', name='Закрыть фото').click()
        viewer.wait_for(state='hidden')
        photo.click()
        p.keyboard.press('Escape')
        viewer.wait_for(state='hidden')
        self.assertEqual(p.evaluate("document.activeElement.id"), 'weekSchedulePhoto')
        p.get_by_role('button', name='Следующая неделя').click()
        self.assertFalse(photo.is_visible())
        self.assertEqual(schedule.locator('#weekScheduleDays h3').count(), 0)
        self.wait_text(p, '#weekScheduleSummary', 'ещё не добавлено')
        p.get_by_role('button', name='Вернуться к текущей неделе').click()
        photo.wait_for(state='visible')
        self.assertFalse(self.errors, self.errors)

    def test_reimport_replaces_one_week_and_validates_backup(self):
        p = self.open(sync.STUB, clock_time='2026-12-04T10:00:00+03:00')
        p.locator('#weekScheduleImport').click()
        p.get_by_text('Вставить результат из ChatGPT').click()
        p.locator('#weekScheduleJson').fill(json.dumps(WEEK, ensure_ascii=False))
        p.locator('#weekScheduleParseJson').click()
        p.get_by_role('button', name='Сохранить неделю').click()
        self.wait_text(p, '#weekScheduleSummary', 'Встречаем зиму!')
        p.locator('#weekScheduleImport').click()
        revised = {'weekStart': WEEK['weekStart'], 'theme': 'Новая тема', 'events': []}
        p.locator('#weekScheduleJson').fill(json.dumps(revised, ensure_ascii=False))
        p.locator('#weekScheduleParseJson').click()
        self.wait_text(p, '#weekScheduleChanges', 'Уйдут старые записи')
        self.assertEqual(len(self.stored(p)['weekSchedules'][0]['events']), 5)
        p.get_by_role('button', name='Сохранить неделю').click()
        p.click('#decisionDialog [value=no]')
        self.assertEqual(len(self.stored(p)['weekSchedules'][0]['events']), 5)
        p.get_by_role('button', name='Сохранить неделю').click()
        p.click('#decisionDialog [value=yes]')
        self.wait_text(p, '#weekScheduleSummary', 'Новая тема')
        self.assertEqual(p.locator('#weekScheduleDays h3:visible').count(), 5)
        self.assertFalse(p.get_by_role('button', name='Открыть исходное фото').is_visible())
        self.assertEqual(len(self.stored(p)['weekSchedules']), 1)
        self.assertEqual(self.stored(p)['weekSchedules'][0]['events'], [])
        self.assertTrue(p.evaluate('() => Boolean(normalizeIncomingState(state).weekSchedules.length)'))
        self.assertTrue(p.evaluate('''() => {
            try { normalizeIncomingState({...state, weekSchedules: [null]}); }
            catch { return true; }
            return false;
        }'''))
        self.assertFalse(self.errors, self.errors)


    def test_photo_export_jump_and_cleanup(self):
        import base64
        photo=(Path(__file__).resolve().parents[1]/'icon.jpg').read_bytes()
        ids=[f'00000000-0000-0000-0000-{i:012}' for i in range(3)]
        data=dict(sync.STUB,weekSchedules=[dict(WEEK,photoId=ids[0])])
        p=self.open(data,cloud=False,mobile=True,clock_time='2026-12-02T10:00:00+03:00')
        p.evaluate("""async ([ids,image])=>{
          const file=await unpackSchedulePhoto({format:'uley-week-v1',photo:image});
          for(const id of ids) await schedulePhoto(id,file);
          localStorage.setItem(REPLACEMENT_BACKUP_KEY,JSON.stringify({weekSchedules:[{photoId:ids[1]}]}));
        }""",[ids,'data:image/jpeg;base64,'+base64.b64encode(photo).decode()])
        p.reload()
        p.click('#weekScheduleUpcoming')
        self.assertTrue(p.is_visible('#weekScheduleDays .special-event'))
        with p.expect_download() as download:
            p.click('#weekScheduleExport')
        bundle=json.loads(Path(download.value.path()).read_text())
        self.assertEqual(base64.b64decode(bundle['photo'].split(',')[1]),photo)
        self.assertNotIn('photoId',bundle)
        self.assertEqual(bundle['format'],'uley-week-v1')
        p.fill('#weekScheduleJump','2026-12-25')
        self.assertIn('21.12',p.inner_text('#weekScheduleDates'))
        p.click('#mobNav-settings')
        p.click('#cleanupPhotos')
        p.click('#decisionDialog [value=yes]')
        self.wait_text(p,'#noticeBar','Удалено фотографий')
        self.assertEqual(p.evaluate('schedulePhoto()'),ids[:2])
        self.assertFalse(self.errors,self.errors)

    def test_bundle(self):
        import base64
        p = self.open(sync.STUB, cloud=False, clock_time='2026-12-04T10:00:00+03:00')
        photo = (Path(__file__).resolve().parents[1] / 'icon.jpg').read_bytes()
        def upload(image):
            raw = dict(WEEK, format='uley-week-v1', photo=image)
            p.locator('#weekScheduleImportFile').set_input_files(dict(
                name='week.uley', mimeType='application/octet-stream',
                buffer=json.dumps(raw).encode()))
        p.click('#weekScheduleImport')
        upload('https://invalid.example/photo.jpg')
        p.wait_for_function("document.querySelector('#weekScheduleStatus').textContent.includes('Проверьте файл')")
        self.assertFalse(p.is_visible('#weekScheduleDraft'))
        data = 'data:image/jpeg;base64,' + base64.b64encode(photo).decode()
        upload(data)
        p.wait_for_function("document.querySelector('#weekSchedulePreview').naturalWidth===640", timeout=3500)
        self.assertFalse(self.stored(p).get('weekSchedules'))
        p.click('#weekScheduleClose')
        self.assertFalse(self.stored(p).get('weekSchedules'))
        p.click('#weekScheduleImport')
        upload(data)
        p.locator('#weekScheduleDraft').wait_for(state='visible')
        p.get_by_role('button', name='Сохранить неделю').click()
        p.locator('#weekScheduleDialog').wait_for(state='hidden')
        p.reload()
        p.click('#weekSchedulePhoto')
        p.wait_for_function("document.querySelector('#weekSchedulePhotoImage').naturalWidth===640")
        self.assertEqual(p.evaluate("async () => (await schedulePhoto(state.weekSchedules[0].photoId)).size"),len(photo))
        self.assertNotIn('base64,',json.dumps(self.stored(p)))
        self.assertFalse(self.errors,self.errors)

    def test_external_draft(self):
        import base64
        p = self.open(sync.STUB,cloud=False,clock_time='2026-12-04T10:00:00+03:00')
        raw = json.dumps(dict(WEEK,photoId='not-local'),ensure_ascii=False).encode()
        p.goto(self.url+'#uley-week='+base64.urlsafe_b64encode(raw).decode().rstrip('='))
        p.locator('#weekScheduleDraft').wait_for(state='visible')
        self.assertNotIn('#',p.url)
        self.assertFalse(self.stored(p).get('weekSchedules'))
        p.get_by_role('button',name='Сохранить неделю').click()
        week = self.stored(p)['weekSchedules'][0]
        self.assertFalse(week.get('photoId'))
        self.assertEqual(len(week['events']),5)
        self.assertEqual(week['events'][0]['time'],'09:30')
        p.reload()
        p.locator('#weekScheduleImport').click()
        p.locator('#weekScheduleImportFile').set_input_files(dict(name='week.json',mimeType='application/json',buffer=raw))
        p.locator('#weekScheduleDraft').wait_for(state='visible')
        p.locator('#weekScheduleClose').click()
        self.assertEqual(self.stored(p)['weekSchedules'],[week])
        self.assertFalse(self.errors,self.errors)

if __name__ == '__main__':
    unittest.main(verbosity=2)
