"""Calendar-first phone layout and separate dated expenses and attendance."""
import copy
import unittest

import test_sync_import as sync


class MobileFinances(unittest.TestCase):
    setUpClass = classmethod(sync.SyncImport.setUpClass.__func__)
    tearDownClass = classmethod(sync.SyncImport.tearDownClass.__func__)
    setUp = sync.SyncImport.setUp
    route = sync.SyncImport.route
    open = sync.SyncImport.open
    answer_dialog = sync.SyncImport.answer_dialog
    stored = sync.SyncImport.stored
    import_file = sync.SyncImport.import_file
    visit_settings = sync.SyncImport.visit_settings

    def money(self, p, key):
        return ''.join(p.locator(f'[data-metric="{key}"]').inner_text().split())

    def test_mobile_calendar_first_and_panels_are_optional(self):
        data = copy.deepcopy(sync.STUB)
        data['subscriptions'] = [dict(id=i,price=28800,isPaid=False) for i in range(1,5)]
        p = self.open(data, cloud=False, mobile=True, clock_time='2026-12-15T10:00:00+03:00')
        months = p.locator('#calendarContainer > [data-month]')
        self.assertEqual(months.first.get_attribute('data-month'), '2026-12')
        self.assertEqual(months.filter(has_text='Октябрь 2026').count(), 1)
        first_cell = months.first.locator('.day-card').first.bounding_box()
        self.assertLess(first_cell['y'] + first_cell['height'], p.evaluate('innerHeight') - 65)
        p.set_viewport_size(dict(width=360,height=640))
        this_day = months.first.locator("[onclick=\"toggleDayStatus('2026-12-15')\"]").bounding_box()
        self.assertLess(this_day['y'] + this_day['height'], p.evaluate('innerHeight') - 65)
        today = p.locator('#mobileTodayToggle')
        schedule = p.locator('#mobileScheduleToggle')
        self.assertEqual(today.get_attribute('aria-expanded'), 'false')
        self.assertEqual(schedule.get_attribute('aria-expanded'), 'false')
        self.assertFalse(p.locator('#weekSchedule').is_visible())
        today.click()
        self.assertEqual(today.get_attribute('aria-expanded'), 'true')
        self.assertTrue(p.locator('#todayOverview').is_visible())
        today.click()
        schedule.click()
        self.assertTrue(p.locator('#weekScheduleImport').is_visible())
        schedule.click()
        self.assertEqual(schedule.get_attribute('aria-expanded'), 'false')
        self.assertFalse(p.locator('#weekSchedule').is_visible())
        self.assertFalse(self.errors, self.errors)
        desktop = self.open(data, cloud=False, clock_time='2026-12-15T10:00:00+03:00')
        self.assertEqual(desktop.locator('#calendarContainer > [data-month]').first.get_attribute('data-month'), '2026-10')
        self.assertTrue(desktop.locator('#todayOverview').is_visible())

    def test_cash_month_follows_payment_date_and_keeps_legacy_amount(self):
        data = copy.deepcopy(sync.STUB)
        data['subscriptions'].append(dict(id=2, price=30000, isPaid=False))
        data['extraExpenses'] = [
            dict(id=9,date='2026-12-12',amount=1000,saturday=True,note='Суббота'),
            dict(id=10,date='2026-12-15',amount=125,note='Расход')
        ]
        p = self.open(data, cloud=False, clock_time='2026-12-15T10:00:00+03:00')
        p.locator('[onclick="togglePaidStatus(2, event)"]').click()
        saved = self.stored(p)
        self.assertNotIn('paidOn', saved['subscriptions'][0])
        self.assertEqual(saved['subscriptions'][1]['paidOn'], '2026-12-15')
        self.assertEqual(saved['subscriptions'][1]['paymentAmount'], 30000)
        p.evaluate('updateSubPrice(2, 31000)')
        p.reload()
        p.locator('#deskNav-analytics').click()
        self.assertEqual(self.money(p,'garden-paid'), '30000₽')
        self.assertEqual(self.money(p,'known'), '31125₽')
        self.assertEqual(self.money(p,'undated'), '28800₽')
        self.assertEqual(self.money(p,'hourly-visits'), '1')
        p.get_by_role('button', name='Предыдущий период').click()
        self.assertEqual(self.money(p,'garden-paid'), '0₽')
        self.assertEqual(self.money(p,'known'), '0₽')
        self.assertEqual(self.money(p,'undated'), '28800₽')
        p.get_by_label('Период', exact=True).select_option('all')
        self.assertEqual(self.money(p,'all-paid'), '59925₽')
        self.assertEqual(p.get_by_text('Сэкономлено', exact=False).count(), 0)
        self.assertFalse(self.errors, self.errors)

    def test_english_amount_and_date_survive_move_undo_and_json_import(self):
        data = copy.deepcopy(sync.STUB)
        data['english'] = dict(lessonsPerSub=2, defaultPrice=5601, subscriptions=[
            dict(id=8, price=5601, lessons=[
                dict(id=41, date='2026-12-29', status='planned', isPaid=False),
                dict(id=42, date='2026-12-31', status='planned', isPaid=False),
            ])
        ])
        p = self.open(data, cloud=False, clock_time='2026-12-28T10:00:00+03:00')
        p.locator('#deskNav-english').click()
        p.evaluate('toggleEngSubPaidAll(8)')
        first = self.stored(p)['english']['subscriptions'][0]['lessons'][0]
        self.assertEqual((first['paidOn'], first['paymentAmount']), ('2026-12-28', 2800.5))
        p.locator('button[onclick="toggleEngLessonCancel(8, 41)"]:visible').click()
        updated = self.stored(p)['english']['subscriptions'][0]['lessons']
        replacement = next(x for x in updated if x.get('replacementFor') == 41)
        self.assertTrue(replacement['date'].startswith('2027-01-'))
        self.assertEqual((replacement['paidOn'], replacement['paymentAmount']), ('2026-12-28', 2800.5))
        p.reload()
        p.locator('#deskNav-english').click()
        p.locator('button[onclick="toggleEngLessonCancel(8, 41)"]:visible').click()
        self.assertEqual(self.stored(p)['english']['subscriptions'][0]['lessons'][0]['paymentAmount'], 2800.5)
        p.locator('#deskNav-analytics').click()
        self.assertEqual(self.money(p,'english-paid'), '5601₽')
        p.get_by_role('button', name='Следующий период').click()
        self.assertEqual(self.money(p,'english-paid'), '0₽')
        p.locator('#deskNav-settings').click()
        self.import_file(p, self.stored(p))
        self.assertEqual(self.stored(p)['english']['subscriptions'][0]['lessons'][0]['paidOn'], '2026-12-28')
        self.assertFalse(self.errors, self.errors)
