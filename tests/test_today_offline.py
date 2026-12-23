"""Release acceptance on isolated data. Firebase and CDNs use local fixtures."""
import copy
import functools
from http.server import ThreadingHTTPServer
import os
from pathlib import Path
import tempfile
import threading
import unittest
from urllib.request import urlopen

import test_sync_import as sync


class TodayAndExpenses(unittest.TestCase):
    setUpClass = classmethod(sync.SyncImport.setUpClass.__func__)
    tearDownClass = classmethod(sync.SyncImport.tearDownClass.__func__)
    setUp = sync.SyncImport.setUp
    route = sync.SyncImport.route
    open = sync.SyncImport.open
    answer_dialog = sync.SyncImport.answer_dialog
    stored = sync.SyncImport.stored
    visit_settings = sync.SyncImport.visit_settings

    def test_mobile_today_and_reminders(self):
        data = copy.deepcopy(sync.STUB)
        data['subscriptions'][0]['isPaid'] = False
        data['english']['subscriptions'] = [dict(id=41, price=5600, lessons=[
            dict(id=1, date='2026-10-12', status='planned', isPaid=False),
            dict(id=2, date='2026-10-15', status='planned', isPaid=False),
        ])]
        data['weekSchedules'] = [dict(weekStart='2026-10-12', theme='', events=[
            dict(date='2026-10-12', time='10:00', kind='trip', title='Отменённая поездка', cancelled=True),
            dict(date='2026-10-13', time='11:30', kind='trip', title='Библиотека'),
        ])]
        p = self.open(data, cloud=False, mobile=True)
        summary = p.locator('#todaySummary')
        self.assertFalse(p.locator('#todayOverview').is_visible())
        p.locator('#mobileTodayToggle').click()
        self.assertTrue(p.locator('#todayOverview').is_visible())
        text = summary.inner_text()
        self.assertIn('09:30 · Запланировано', text)
        self.assertIn('11:30 · Библиотека', text)
        self.assertNotIn('Отменённая поездка', text)
        self.assertIn('28800', ''.join(text.split()))
        self.visit_settings(p, mobile=True)
        self.assertEqual(p.get_by_text('Скачать файл напоминаний', exact=False).count(), 0)
        self.assertEqual(p.evaluate('typeof downloadICSReminders'), 'undefined')
        self.assertEqual(p.locator('[onclick="sendTestSystemPush()"]').count(), 1)
        self.assertEqual(p.locator('#tgBotTokenInput').count(), 1)
        self.assertFalse(self.errors, self.errors)

    def test_today_cancelled_english_without_time(self):
        data = copy.deepcopy(sync.STUB)
        data['english']['subscriptions'] = [dict(id=41, price=5600, lessons=[
            dict(id=1, date='2026-10-12', status='canceled', isPaid=False),
            dict(id=2, date='2026-10-15', status='planned', isPaid=False),
        ])]
        p = self.open(data, cloud=False)
        text = p.locator('#todaySummary').inner_text()
        self.assertIn('Сегодня отменён', text)
        self.assertNotIn('09:30', text)
        self.assertFalse(self.errors, self.errors)

    def test_invalid_extra_expense_edits_keep_previous_amount(self):
        data = copy.deepcopy(sync.STUB)
        data['extraExpenses'] = [sync.EXPENSE.copy()]
        p = self.open(data, cloud=False)
        p.evaluate('openEditExpenseModal(1)')
        for value in ('0', '-1', ''):
            p.locator('#editExpAmount').fill(value)
            p.locator('[onclick="saveEditedExpense()"]').click()
            self.assertEqual(self.stored(p)['extraExpenses'], [sync.EXPENSE])
            self.assertTrue(p.locator('#editExpenseModal').is_visible())
        p.locator('#editExpAmount').fill('501.5')
        p.locator('[onclick="saveEditedExpense()"]').click()
        p.reload()
        self.assertEqual(self.stored(p)['extraExpenses'][0]['amount'], 501.5)

    def test_saturday_hourly_full_remove_does_not_double_count(self):
        p = self.open(copy.deepcopy(sync.STUB), cloud=False, mobile=True)
        def end():
            return p.evaluate('calculateSchedule().subStats[0].endDate')
        initial = end()
        day = p.get_by_role('button', name='Суббота, 17.10.2026', exact=True)
        form = p.locator('#saturdayForm')
        day.click()
        form.locator('[value="hourly"]').check()
        form.locator('[name="hours"]').fill('2.5')
        form.locator('[name="price"]').fill('400')
        p.locator('#saturdaySave').click()
        p.reload()
        self.assertEqual([x['amount'] for x in self.stored(p)['extraExpenses']], [1000])
        self.assertEqual(end(), initial)
        day.click()
        form.locator('[value="full"]').check()
        p.locator('#saturdaySave').click()
        self.assertEqual(self.stored(p)['extraExpenses'], [])
        self.assertLess(end(), initial)
        day.click()
        p.locator('#saturdayRemove').click()
        p.reload()
        self.assertNotIn('2026-10-17', self.stored(p)['exceptions'])
        self.assertEqual(self.stored(p)['extraExpenses'], [])
        self.assertEqual(end(), initial)


class ColdOffline(unittest.TestCase):
    setUpClass = classmethod(sync.SyncImport.setUpClass.__func__)
    tearDownClass = classmethod(sync.SyncImport.tearDownClass.__func__)

    def test_fresh_mobile_tab_offline_can_save_and_reload(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            deps = os.getenv('ULEY_CDN_DIR')
            for path in ('app.js', 'week-schedule.js', 'manifest.json', 'icon.jpg'):
                (root / path).write_bytes((sync.ROOT / path).read_bytes())
            for cdn_url, path in sync.CDN.items():
                if deps:
                    (root / path).write_bytes((Path(deps) / path).read_bytes())
                else:
                    with urlopen(cdn_url, timeout=15) as response:
                        (root / path).write_bytes(response.read())
            (root / 'firebase.js').write_text('self.firebase={apps:[],initializeApp(){},messaging(){}};')
            server = ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(sync.QuietServer, directory=root))
            self.addCleanup(server.server_close)
            threading.Thread(target=server.serve_forever, daemon=True).start()
            self.addCleanup(server.shutdown)
            url = f'http://127.0.0.1:{server.server_port}/'
            translations = {
                'https://cdn.tailwindcss.com/': url + 'tailwind.js',
                'https://cdn.tailwindcss.com': url + 'tailwind.js',
                'https://cdn.jsdelivr.net/npm/chart.js': url + 'chart.js',
                'https://www.gstatic.com/firebasejs/10.14.0/firebase-app-compat.js': url + 'firebase.js',
                'https://www.gstatic.com/firebasejs/10.14.0/firebase-messaging-compat.js': url + 'firebase.js',
            }
            for path in ('index.html', 'sw.js'):
                body = (sync.ROOT / path).read_text()
                for old, new in translations.items():
                    body = body.replace(old, new)
                (root / path).write_text(body)
            ctx = self.browser.new_context(**self.pw.devices['Pixel 7'], timezone_id='Europe/Moscow')
            self.addCleanup(ctx.close)
            ctx.route('**/*', lambda route: route.continue_() if route.request.url.startswith(url) else route.abort())
            first = ctx.new_page()
            first.goto(url)
            first.wait_for_function('navigator.serviceWorker.controller !== null', timeout=15000)
            self.assertTrue(first.evaluate("async () => Boolean(await caches.match('./app.js?v=15'))"))
            self.assertTrue(first.evaluate("async () => Boolean(await caches.match('./tailwind.js'))"))
            first.close()
            ctx.set_offline(True)
            p = ctx.new_page()
            p.goto(url + '?launch=offline')
            self.assertTrue(p.locator('#mobileTodayToggle').is_visible())
            self.assertTrue(p.locator('#calendarContainer .day-card').first.is_visible())
            self.assertTrue(p.locator('#mobNav-garden').is_visible())
            self.assertEqual(p.locator('#deskNav-garden').is_visible(), False)
            p.locator('[onclick="openExtraExpensesModal()"]').first.click()
            p.locator('#newExpNote').fill('Проверка офлайн')
            p.locator('#newExpAmount').fill('123')
            p.locator('[onclick="addExtraExpense()"]').click()
            p.reload()
            self.assertTrue(p.locator('#mobileTodayToggle').is_visible())
            self.assertEqual(sync.SyncImport.stored(self, p)['extraExpenses'][0]['amount'], 123)
