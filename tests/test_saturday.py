"""Manual Saturday visits, using the existing isolated Chromium fixture."""
import unittest

import test_sync_import as sync


class SaturdayVisits(unittest.TestCase):
    setUpClass = classmethod(sync.SyncImport.setUpClass.__func__)
    tearDownClass = classmethod(sync.SyncImport.tearDownClass.__func__)
    setUp = sync.SyncImport.setUp
    route = sync.SyncImport.route
    open = sync.SyncImport.open
    answer_dialog = sync.SyncImport.answer_dialog
    stored = sync.SyncImport.stored

    def test_full_day_moves_existing_periods_and_can_be_removed(self):
        p = self.open(sync.STUB, cloud=False)
        p.click('[onclick="addSubscription()"]')
        dates = "calculateSchedule().subStats.map(s => [s.startDate, s.endDate])"
        original = [['2026-10-05', '2026-10-30'], ['2026-11-02', '2026-11-27']]
        self.assertEqual(p.evaluate(dates), original)
        saturday = p.get_by_role('button', name='Суббота, 10.10.2026')
        saturday.click()
        p.check('[name=visit][value=full]')
        p.click('#saturdaySave')
        p.reload()
        self.assertEqual(p.evaluate(dates), [['2026-10-05', '2026-10-29'],
                                             ['2026-10-30', '2026-11-26']])
        self.assertEqual(p.evaluate('calculateSchedule().subStats[0].completedCount'), 6)
        self.assertFalse(self.stored(p)['extraExpenses'])
        self.assertEqual(p.evaluate("normalizeIncomingState(state).exceptions['2026-10-10']"), 'saturday')
        saturday.click()
        p.click('#saturdayRemove')
        self.assertEqual(p.evaluate(dates), original)
        self.assertFalse(self.errors)

    def test_hourly_edit_and_switch_on_mobile(self):
        p = self.open(sync.STUB, cloud=False, mobile=True)
        saturday = p.get_by_role('button', name='Суббота, 17.10.2026')
        saturday.click()
        p.check('[name=visit][value=hourly]')
        self.assertTrue(p.is_disabled('#saturdaySave'))
        p.fill('#saturdayForm [name=hours]', '2.5')
        p.fill('#saturdayForm [name=price]', '400')
        p.click('#saturdaySave')
        self.assertEqual(self.stored(p)['extraExpenses'][0]['amount'], 1000)
        p.reload()
        p.evaluate('openEditExpenseModal(state.extraExpenses[0].id)')
        p.fill('#saturdayForm [name=hours]', '')
        p.fill('#saturdayForm [name=price]', '850')
        p.click('#saturdaySave')
        self.assertEqual(p.evaluate('normalizeIncomingState(state).extraExpenses.map(e => e.amount)'), [850])
        self.assertEqual(p.evaluate('calculateSchedule().subStats[0].endDate'), '2026-10-30')
        saturday.click()
        p.check('[name=visit][value=full]')
        p.click('#saturdaySave')
        self.assertFalse(self.stored(p)['extraExpenses'])
        self.assertEqual(p.evaluate('calculateSchedule().subStats[0].endDate'), '2026-10-29')
        self.assertFalse(self.errors)

    def test_saturday_can_end_a_period_without_adding_more_weekends(self):
        data = dict(sync.STUB, daysPerSub=6)
        p = self.open(data, cloud=False)
        saturday = p.get_by_role('button', name='Суббота, 10.10.2026')
        saturday.click()
        p.check('[name=visit][value=full]')
        p.click('#saturdaySave')
        p.click('[onclick="addSubscription()"]')
        dates = "calculateSchedule().subStats.map(s => [s.startDate, s.endDate])"
        self.assertEqual(p.evaluate(dates), [['2026-10-05', '2026-10-10'],
                                             ['2026-10-12', '2026-10-19']])
        saturday.click()
        p.check('[name=visit][value=hourly]')
        p.fill('#saturdayForm [name=price]', '600')
        p.click('#saturdaySave')
        self.assertEqual(p.evaluate(dates), [['2026-10-05', '2026-10-12'],
                                             ['2026-10-13', '2026-10-20']])
        self.assertEqual(self.stored(p)['extraExpenses'][0]['amount'], 600)
        self.assertFalse(self.errors)
