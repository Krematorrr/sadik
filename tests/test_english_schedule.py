"""Regression tests for English lessons across subscription boundaries."""
import copy
import unittest

import test_sync_import as sync


class EnglishSchedule(unittest.TestCase):
    setUpClass = classmethod(sync.SyncImport.setUpClass.__func__)
    tearDownClass = classmethod(sync.SyncImport.tearDownClass.__func__)
    setUp = sync.SyncImport.setUp
    route = sync.SyncImport.route
    open = sync.SyncImport.open
    answer_dialog = sync.SyncImport.answer_dialog
    stored = sync.SyncImport.stored

    def schedule(self):
        data = copy.deepcopy(sync.STUB)
        dates = ['11-19', '11-24', '11-26', '12-01', '12-03', '12-08', '12-10', '12-15']
        lessons = [dict(id=i, date='2026-' + day, status='planned', isPaid=True, note='')
                   for i, day in enumerate(dates, 1)]
        data['english']['subscriptions'] = [dict(id=1, price=5600, lessons=lessons)]
        return data

    def test_move_and_undo(self):
        p = self.open(self.schedule(), cloud=False, clock_time='2026-12-13T10:00:00+03:00')
        p.click('#deskNav-english')
        for _ in range(2):
            p.click('button[onclick="addEnglishSubscription()"]')
        original = self.stored(p)['english']['subscriptions']
        button = 'button[onclick="toggleEngLessonCancel(1, 7)"]:visible'
        p.click(button)
        subs = self.stored(p)['english']['subscriptions']
        self.assertEqual(subs[0]['lessons'][-1]['date'], '2026-12-17')
        self.assertTrue(subs[0]['lessons'][-1]['isPaid'])
        self.assertEqual(subs[1]['lessons'][0]['date'], '2026-12-22')
        dates = [l['date'] for sub in subs for l in sub['lessons'] if l['status'] != 'canceled']
        self.assertEqual(dates, sorted(set(dates)))
        p.reload()
        p.click('#deskNav-english')
        p.click(button)
        self.assertEqual(self.stored(p)['english']['subscriptions'][1:], original[1:])
        self.assertFalse(self.errors)

    def test_saved_overlap(self):
        data = self.schedule()
        subs = data['english']['subscriptions']
        subs[0]['lessons'][6]['status'] = 'canceled'
        subs[0]['lessons'].append(dict(id=9, date='2026-12-17', status='planned',
                                         note='Добавлено взамен пропуска'))
        subs.append(dict(id=2, price=5600, lessons=[
            dict(id=10, date='2026-12-17', status='planned', isPaid=True, note='Аванс'),
            dict(id=11, date='2026-12-29', status='planned')]))
        data['exceptions']['2026-12-22'] = 'holiday'
        p = self.open(data, cloud=False, clock_time='2026-12-13T10:00:00+03:00')
        lessons = p.evaluate('state.english.subscriptions[1].lessons')
        self.assertEqual([l['date'] for l in lessons], ['2026-12-24', '2026-12-29'])
        self.assertTrue(lessons[0]['isPaid'])
        self.assertEqual(lessons[0]['note'], 'Аванс')
        self.assertFalse(self.errors)
