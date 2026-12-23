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
        p.locator("#paymentForm button[type=submit]").click()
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
        p.locator("#paymentForm button[type=submit]").click()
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

    def finance_data(self):
        data = copy.deepcopy(sync.STUB)
        data.update(startDate='2026-12-01', exceptions={'2026-12-07':'missed'})
        data['subscriptions'][0].update(paidOn='2026-11-30',paymentAmount=28800)
        data['extraExpenses'] = [dict(id=11,date='2026-12-26',amount=900,saturday=True,note='Суббота')]
        data['english']['subscriptions'] = [dict(id=9,price=5600,lessons=[
            dict(id=i,date=f'2026-12-{i:02}',status='planned',isPaid=True,paidOn='2026-12-01',paymentAmount=700)
            for i in [1,3,8,10,15,17,22,24]])]
        return data

    def test_summary_history_and_forecast(self):
        p = self.open(self.finance_data(),cloud=False,clock_time='2026-12-23T15:00:00+03:00')
        p.evaluate('toggleEngLessonCancel(9,8)')
        p.locator('#deskNav-analytics').click()
        for key,value in dict(known='5600₽',services='27240₽',credit='7160₽',planned='900₽',
                              outstanding='0₽',upcoming='35300₽').items():
            self.assertEqual(self.money(p,key),value,key)
        p.get_by_role('button',name='Предыдущий период').click()
        self.assertEqual(self.money(p,'known'),'28800₽')
        self.assertEqual(self.money(p,'credit'),'28800₽')
        self.assertEqual(self.money(p,'services'),'0₽')
        p.get_by_text('История операций',exact=False).first.click()
        p.locator('summary').filter(has_text='30.11.2026 · Сад').first.click()
        p.locator('input[aria-label="Дата оплаты"]:visible').fill('2026-12-02')
        p.get_by_role('button',name='Сохранить дату').click()
        self.assertEqual(self.money(p,'known'),'0₽')
        self.assertEqual(self.stored(p)['subscriptions'][0]['paidOn'],'2026-12-02')
        p.reload()
        p.locator('#deskNav-analytics').click()
        self.assertEqual(self.money(p,'known'),'34400₽')
        self.assertFalse(self.errors,self.errors)

    def test_month_end_partial_english(self):
        data = self.finance_data()
        for l in data['english']['subscriptions'][0]['lessons'][3:]:
            l.update(isPaid=False)
            del l['paidOn'], l['paymentAmount']
        p=self.open(data,cloud=False,clock_time='2027-01-03T10:00:00+03:00')
        p.locator('#deskNav-analytics').click()
        p.get_by_role('button',name='Предыдущий период').click()
        p.get_by_label('Направление',exact=True).select_option('english')
        self.assertEqual(self.money(p,'known'),'2100₽')
        self.assertEqual(self.money(p,'services'),'5600₽')
        self.assertEqual(self.money(p,'credit'),'0₽')
        self.assertEqual(self.money(p,'outstanding'),'3500₽')
        p.get_by_label('Направление',exact=True).select_option('garden')
        self.assertEqual(self.money(p,'services'),'29700₽')
        self.assertEqual(self.money(p,'known'),'900₽')
        self.assertFalse(self.errors,self.errors)

    def test_legacy_payment_and_mobile_trends(self):
        p=self.open(sync.STUB,cloud=False,mobile=True,clock_time='2026-12-23T13:00:00+03:00')
        p.evaluate('updateSubPrice(1,31000)')
        self.assertEqual(self.stored(p)['subscriptions'][0]['price'],28800)
        p.locator('#mobNav-analytics').click()
        p.get_by_text('Без даты ·',exact=False).first.click()
        p.locator('summary').filter(has_text='Сад №1').first.click()
        p.locator('input[aria-label="Дата оплаты"]:visible').fill('2026-12-01')
        p.get_by_role('button',name='Сохранить дату').click()
        self.assertEqual(self.money(p,'known'),'28800₽')
        self.assertEqual(self.money(p,'undated'),'0₽')
        for n in [3,6,12]:
            p.get_by_label('Длина графика').select_option(str(n))
            self.assertEqual(p.locator('#analyticsContainer section:has(select) details').count(),n)
            self.assertEqual(self.money(p,'average'),f'{28800//n}₽')
        self.assertFalse(self.errors,self.errors)

    def test_prepaid_renewal_and_holidays(self):
        data=self.finance_data()
        data['subscriptions'].append(dict(id=2,price=28800,isPaid=True,paidOn='2026-12-20',paymentAmount=28800))
        data['exceptions'].update({f'2027-01-{i:02}':'holiday' for i in range(1,11)})
        data['extraExpenses'].append(dict(id=12,date='2027-01-11',note='Театр',amount=450))
        p=self.open(data,cloud=False,clock_time='2026-12-23T15:00:00+03:00')
        p.locator('#deskNav-analytics').click()
        p.get_by_label('Направление',exact=True).select_option('garden')
        self.assertEqual(self.money(p,'forecast'),'450₽')
        self.assertEqual(self.money(p,'upcoming'),'900₽')
        self.assertEqual(self.money(p,'credit'),'34560₽')
        self.assertEqual(self.money(p,'outstanding'),'0₽')
        self.assertEqual(self.money(p,'known'),'28800₽')
        p.get_by_role('button',name='Следующий период').click()
        self.assertEqual(self.money(p,'planned'),'450₽')
        self.assertEqual(self.money(p,'known'),'0₽')
        self.assertEqual(self.money(p,'credit'),'—')
        self.assertFalse(self.errors,self.errors)

    def test_year_end_balance_and_payment_cancel(self):
        data=self.finance_data()
        data['startDate']='2026-12-28'
        p=self.open(data,cloud=False,clock_time='2027-01-08T15:00:00+03:00')
        p.locator('#deskNav-analytics').click()
        p.get_by_label('Направление',exact=True).select_option('garden')
        p.get_by_label('Период',exact=True).select_option('year')
        p.get_by_role('button',name='Предыдущий период').click()
        self.assertEqual(self.money(p,'garden-balance'),'16дн.')
        self.assertEqual(self.money(p,'credit'),'23040₽')
        self.assertEqual(self.money(p,'known'),'29700₽')
        p.get_by_text('История операций',exact=False).first.click()
        p.locator('summary').filter(has_text='30.11.2026 · Сад').first.click()
        p.locator('input[aria-label="Дата оплаты"]:visible').fill('2026-12-28')
        self.confirm=False
        p.get_by_role('button',name='Сохранить дату').click()
        self.assertEqual(self.stored(p)['subscriptions'][0]['paidOn'],'2026-11-30')
        self.assertFalse(self.errors,self.errors)

    def save_payment(self, p, date):
        p.locator('#paymentDate').fill(date)
        p.locator('#paymentForm button[type=submit]').click()

    def test_garden_payment_cancel_future_and_backdate(self):
        data=copy.deepcopy(sync.STUB)
        data['subscriptions'][0]['isPaid']=False
        p=self.open(data,cloud=False)
        b=p.locator('[onclick="togglePaidStatus(1, event)"]')
        b.click()
        self.assertEqual(p.locator('#paymentDate').input_value(),'2026-10-12')
        self.save_payment(p,'2026-10-13')
        self.assertTrue(p.locator('#paymentDialog').is_visible())
        p.locator('#paymentForm button[type=button]').click()
        self.assertFalse(self.stored(p)['subscriptions'][0]['isPaid'])
        b.click()
        self.save_payment(p,'2026-09-29')
        p.reload()
        self.assertEqual(self.stored(p)['subscriptions'][0]['paidOn'],'2026-09-29')
        p.locator('#deskNav-analytics').click()
        self.assertEqual(self.money(p,'garden-paid'),'0₽')
        p.get_by_role('button',name='Предыдущий период').click()
        self.assertEqual(self.money(p,'garden-paid'),'28800₽')
        self.assertFalse(self.errors,self.errors)

    def test_mobile_lesson_then_whole_package_date(self):
        data=self.finance_data()
        for l in data['english']['subscriptions'][0]['lessons']:
            l['isPaid']=False
            del l['paidOn'],l['paymentAmount']
        p=self.open(data,cloud=False,mobile=True,clock_time='2026-12-10T10:00:00+03:00')
        p.locator('#mobNav-english').click()
        p.locator('[onclick="toggleEngLessonPaid(9, 1)"]:visible').click()
        self.save_payment(p,'2026-11-29')
        p.locator('[onclick="toggleEngSubPaidAll(9)"]:visible').click()
        self.save_payment(p,'2026-12-03')
        def dates():
            return [l['paidOn'] for l in self.stored(p)['english']['subscriptions'][0]['lessons']]
        self.assertEqual(dates(),['2026-11-29']+['2026-12-03']*7)
        p.locator('#mobNav-analytics').click()
        self.assertEqual(self.money(p,'english-paid'),'4900₽')
        p.get_by_text('История операций',exact=False).first.click()
        p.locator('[data-english-group="history"] > summary').click()
        self.confirm=False
        p.locator('[data-package-date]').click()
        self.save_payment(p,'2026-11-30')
        self.assertEqual(dates()[0],'2026-11-29')
        self.confirm=True
        p.locator('[data-package-date]').click()
        self.save_payment(p,'2026-11-30')
        self.assertEqual(dates(),['2026-11-30']*8)
        self.assertEqual(self.money(p,'english-paid'),'0₽')
        p.get_by_role('button',name='Предыдущий период').click()
        self.assertEqual(self.money(p,'english-paid'),'5600₽')
        self.assertFalse(self.errors,self.errors)

    def test_legacy_package_with_replacement(self):
        data=self.finance_data()
        for l in data['english']['subscriptions'][0]['lessons']:
            del l['paidOn'],l['paymentAmount']
        p=self.open(data,cloud=False,clock_time='2026-12-10T10:00:00+03:00')
        p.evaluate('toggleEngLessonCancel(9,8)')
        p.locator('#deskNav-analytics').click()
        p.get_by_text('Без даты ·',exact=False).first.click()
        p.locator('[data-english-group="legacy"] > summary').click()
        p.locator('[data-package-date]').click()
        self.save_payment(p,'2026-12-01')
        lessons=self.stored(p)['english']['subscriptions'][0]['lessons']
        self.assertNotIn('paidOn',next(l for l in lessons if l['id']==8))
        self.assertEqual(next(l for l in lessons if l.get('replacementFor')==8)['paidOn'],'2026-12-01')
        self.assertEqual(self.money(p,'english-paid'),'5600₽')
        self.assertEqual(self.money(p,'undated'),'0₽')
        self.assertFalse(self.errors,self.errors)

    def test_new_quick_payment_dates(self):
        data=self.finance_data()
        p=self.open(data,cloud=False,clock_time='2026-12-23T15:00:00+03:00')
        p.locator('[onclick^=quickPayGarden]').click()
        self.save_payment(p,'2026-12-21')
        self.assertEqual(self.stored(p)['subscriptions'][1]['paidOn'],'2026-12-21')
        p.locator('#deskNav-english').click()
        p.locator('[onclick^=quickPayEnglish]').click()
        self.save_payment(p,'2026-12-22')
        subs=self.stored(p)['english']['subscriptions']
        self.assertEqual([l['paidOn'] for l in subs[1]['lessons']],['2026-12-22']*8)
        self.assertEqual(subs[0]['lessons'][0]['paidOn'],'2026-12-01')
        self.assertFalse(self.errors,self.errors)

    def test_grouped_legacy_dates_keep_existing_payment(self):
        data = self.finance_data()
        for l in data['english']['subscriptions'][0]['lessons'][1:]:
            del l['paidOn'], l['paymentAmount']
        p=self.open(data,cloud=False,mobile=True,clock_time='2026-12-23T10:00:00+03:00')
        p.locator('#mobNav-analytics').click()
        p.get_by_text('Без даты ·',exact=False).first.click()
        group=p.locator('[data-english-group="legacy"]')
        self.assertEqual(group.count(),1)
        self.assertIn('4900₽',''.join(group.inner_text().split()))
        group.locator('> summary').click()
        group.get_by_text('По занятиям',exact=True).click()
        self.assertEqual(group.locator('form[data-payment]').count(),7)
        group.locator('[data-missing]').click()
        self.save_payment(p,'2026-11-30')
        lessons=self.stored(p)['english']['subscriptions'][0]['lessons']
        self.assertEqual(lessons[0]['paidOn'],'2026-12-01')
        self.assertEqual(self.money(p,'english-paid'),'700₽')
        self.assertEqual(self.money(p,'undated'),'0₽')
        self.assertFalse(self.errors,self.errors)

    def test_pay_lesson_and_rest_from_analytics(self):
        data=self.finance_data()
        for l in data['english']['subscriptions'][0]['lessons']:
            l['isPaid']=False
            del l['paidOn'],l['paymentAmount']
        p=self.open(data,cloud=False,mobile=True,clock_time='2026-12-23T10:00:00+03:00')
        p.locator('#mobNav-analytics').click()
        p.get_by_text('Другие абонементы английского').click()
        p.locator('summary').filter(has_text='К оплате').first.click()
        p.get_by_text('Оплатить отдельный урок').click()
        p.locator('[data-pay-lesson]').first.click()
        self.save_payment(p,'2026-12-01')
        self.assertEqual(self.money(p,'english-paid'),'700₽')
        p.get_by_text('История операций',exact=True).click()
        p.locator('[data-english-group="history"] > summary').click()
        p.locator('[data-pay-rest]').click()
        self.save_payment(p,'2026-12-10')
        self.assertEqual(self.money(p,'english-paid'),'5600₽')
        self.assertEqual([l['paidOn'] for l in self.stored(p)['english']['subscriptions'][0]['lessons']],
                         ['2026-12-01']+['2026-12-10']*7)
        self.assertFalse(self.errors,self.errors)
