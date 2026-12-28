import unittest
import test_sync_import as sync
import test_mobile_finances as finance

class Actions(unittest.TestCase):
    setUpClass = classmethod(finance.MobileFinances.setUpClass.__func__)
    tearDownClass = classmethod(finance.MobileFinances.tearDownClass.__func__)
    setUp = finance.MobileFinances.setUp
    open = finance.MobileFinances.open
    route = finance.MobileFinances.route
    stored = finance.MobileFinances.stored
    answer_dialog = finance.MobileFinances.answer_dialog
    finance_data = finance.MobileFinances.finance_data

    def phone(self):
        return self.open(self.finance_data(),cloud=False,mobile=True,clock_time='2026-12-10T15:00:00+03:00')

    def test_day_choices(self):
        p=self.phone()
        def stats():
            return p.evaluate('calculateSchedule().subStats[0]')
        initial=stats()
        p.click('[data-status=holiday]')
        self.assertIn('2026-12-10',stats()['holidayDates'])
        self.assertEqual(stats()['missedCount'],initial['missedCount'])
        self.assertGreater(stats()['endDate'],initial['endDate'])
        p.click('[data-status=missed]')
        self.assertEqual(stats()['missedCount'],initial['missedCount']+1)
        p.click('[data-status=attended]')
        self.assertEqual(stats(),initial)
        p.click('[data-garden-date="2026-12-01"]')
        self.assertEqual(stats(),initial)
        p.click('[data-status=holiday]')
        p.reload()
        p.click('[data-garden-date="2026-12-01"]')
        p.click('[data-status=attended]')
        self.assertEqual(stats(),initial)
        self.assertFalse(self.errors,self.errors)

    def test_manage(self):
        p=self.phone()
        p.click('#mobNav-english')
        original=self.stored(p)['english']
        package='[onclick="toggleEngSubPaidAll(9)"]'
        p.click(package)
        self.assertIn('5600', ''.join(p.inner_text('#managePayment').split()))
        self.confirm=False
        p.click('#paymentRemove')
        self.assertEqual(self.stored(p)['english'],original)
        self.assertIn('5600',''.join(self.dialogs[-1][1].split()))
        self.confirm=True
        p.click('[onclick="toggleEngLessonPaid(9, 1)"]:visible')
        p.click('#paymentEdit')
        finance.MobileFinances.save_payment(self,p,'2026-12-02')
        lessons=self.stored(p)['english']['subscriptions'][0]['lessons']
        self.assertEqual([l['paidOn'] for l in lessons],['2026-12-02']+['2026-12-01']*7)
        p.click(package)
        p.click('#paymentRemove')
        self.assertTrue(all(not l['isPaid'] for l in self.stored(p)['english']['subscriptions'][0]['lessons']))
        p.click('#mobNav-garden')
        p.click('[onclick="togglePaidStatus(1, event)"]')
        p.click('#paymentEdit')
        finance.MobileFinances.save_payment(self,p,'2026-12-04')
        self.assertEqual(self.stored(p)['subscriptions'][0]['paidOn'],'2026-12-04')
        self.assertFalse(self.errors,self.errors)

    def test_tabs(self):
        p=self.phone()
        p.set_viewport_size(dict(width=320,height=640))
        p.click('#mobNav-english')
        main=p.locator('main')
        main.evaluate('m=>m.scrollTop=410')
        p.click('#mobNav-analytics')
        self.assertEqual(main.evaluate('m=>m.scrollTop'),0)
        p.click('#mobNav-english')
        self.assertEqual(main.evaluate('m=>m.scrollTop'),410)
        p.click('#mobNav-english')
        self.assertEqual(main.evaluate('m=>m.scrollTop'),0)
        for tab in ['english','garden','settings']:
            p.click('#mobNav-'+tab)
            self.assertLessEqual(main.evaluate('m=>m.scrollWidth'),320,tab)
        self.assertFalse(self.errors,self.errors)

    def test_lesson_edit(self):
        p=self.phone()
        p.click('#mobNav-english')
        card=p.locator('.lesson-card').first
        card.locator('.lesson-note').click()
        card.locator('[name=note]').fill('Перенос на среду')
        card.locator('[name=date]').fill('2026-12-02')
        card.get_by_text('Сохранить', exact=True).click()
        p.reload()
        lesson=self.stored(p)['english']['subscriptions'][0]['lessons'][0]
        self.assertEqual(lesson['date'],'2026-12-02')
        self.assertEqual(lesson['note'],'Перенос на среду')
        self.assertEqual(lesson['paidOn'],'2026-12-01')
        self.assertFalse(self.errors,self.errors)

    def test_garden_moves_english_and_restores_payment(self):
        for status in ('missed','holiday'):
            p=self.phone()
            def lessons():
                return self.stored(p)['english']['subscriptions'][0]['lessons']
            original=lessons()
            p.click('[data-status='+status+']')
            self.assertEqual(lessons()[3]['status'],'canceled')
            moved=lessons()[-1]
            self.assertIn('29.12.2026',p.inner_text('.day-actions'))
            self.assertEqual((moved['date'],moved['replacementFor']),('2026-12-29',10))
            self.assertEqual((moved['paidOn'],moved['paymentAmount']),('2026-12-01',700))
            self.assertEqual(sum(l.get('paymentAmount',0) for l in lessons()),5600)
            p.reload()
            p.click('[data-status='+('holiday' if status=='missed' else 'missed')+']')
            self.assertEqual(len(lessons()),9)
            p.click('[data-status=attended]')
            self.assertEqual(lessons(),original)
            self.assertFalse(self.errors,self.errors)

    def test_manual_move_not_undone_and_skips_absences(self):
        data=self.finance_data()
        data['exceptions']['2026-12-29']='missed'
        data['exceptions']['2026-12-31']='holiday'
        p=self.open(data,cloud=False,mobile=True,clock_time='2026-12-10T15:00:00+03:00')
        p.evaluate('toggleEngLessonCancel(9,10)')
        before=self.stored(p)['english']
        self.assertEqual(before['subscriptions'][0]['lessons'][-1]['date'],'2027-01-05')
        p.click('[data-status=missed]')
        p.click('[data-status=attended]')
        self.assertEqual(self.stored(p)['english'],before)

    def test_replacement_edited_by_hand(self):
        p=self.phone()
        p.click('[data-status=missed]')
        p.evaluate("changeEngLessonDate(9,state.english.subscriptions[0].lessons.at(-1).id,'2026-12-30')")
        p.click('[data-status=attended]')
        lessons=self.stored(p)['english']['subscriptions'][0]['lessons']
        self.assertEqual(lessons[-1]['date'],'2026-12-30')
        self.assertEqual(lessons[3]['status'],'canceled')
        self.assertEqual(sum(l.get('paymentAmount',0) for l in lessons),5600)

    def test_undo_garden_and_english_together(self):
        p=self.phone()
        before=p.evaluate("structuredClone(state)")
        p.click('[data-status=holiday]')
        self.assertTrue(p.is_visible('#noticeBar'))
        p.click('#noticeBar button:first-of-type')
        for key in ('english','exceptions','subscriptions'):
            self.assertEqual(self.stored(p)[key],before[key])
        self.assertFalse(p.is_visible('#undoLast'))
        self.assertFalse(self.errors,self.errors)

    def test_analytics_month_jump_and_year(self):
        p=self.phone()
        p.set_viewport_size(dict(width=320,height=640))
        p.click('#mobNav-analytics')
        p.click('[data-metric=known]')
        self.assertIn('Английский',p.inner_text('#chargeDetails'))
        self.assertIn('%',p.inner_text('[data-change]'))
        self.assertEqual(finance.MobileFinances.money(self,p,'garden-average'),'1440₽')
        p.get_by_label('Период',exact=True).select_option('year')
        self.assertEqual(finance.MobileFinances.money(self,p,'year-english'),'5600₽')
        self.assertEqual(finance.MobileFinances.money(self,p,'year-garden'),'28800₽')
        p.locator('details:has(> [data-month-open="2026-11-01"]) > summary').click()
        p.click('[data-month-open="2026-11-01"]')
        self.assertEqual(finance.MobileFinances.money(self,p,'known'),'28800₽')
        self.assertIn('Сад №1',p.inner_text('#chargeDetails'))
        self.assertEqual(p.locator('main').evaluate('m=>m.scrollWidth'),320)
        self.assertFalse(self.errors,self.errors)

    def test_no_percentage_without_previous_month_and_no_visits(self):
        p=self.open(sync.STUB,cloud=False,mobile=True,clock_time='2026-10-01T10:00:00+03:00')
        p.click('#mobNav-analytics')
        self.assertIn('без изменений',p.inner_text('[data-change]'))
        self.assertEqual(p.inner_text('[data-metric=garden-average]'),'—')
        self.assertNotIn('NaN',p.inner_text('#analyticsContainer'))

    def test_sync_state_and_undo_guard(self):
        p=self.phone()
        p.click('[data-status=holiday]')
        p.evaluate('''() => {
          localStorage.setItem(STORAGE_KEY,JSON.stringify({...state, updatedAt:123}));
          cloudConfig={apiKey:"test",binId:"test-bin-not-real"};
          updateCloudBadge("Ожидание",true);
        }''')
        self.assertEqual(p.get_attribute('#cloudSyncBadge','data-sync'),'pending')
        p.click('#noticeBar button:first-of-type')
        self.assertEqual(self.stored(p)['updatedAt'],123)
        self.assertIn('другой вкладке',p.inner_text('#noticeBar'))

    def test_rates_months_forecasts_years(self):
        d=self.finance_data()
        d['exceptions']['2026-12-04']='holiday'
        d['extraExpenses'] += [dict(id=21,date='2025-12-09',amount=200,note='До границы'),
                               dict(id=22,date='2025-12-15',amount=500,note='После границы')]
        d['english']['subscriptions'][0]['lessons'][0]['status']='unvisited_override'
        p=self.open(d,mobile=True,cloud=False,clock_time='2026-12-10T15:00:00+03:00')
        p.evaluate('toggleEngLessonCancel(9,3)')
        p.click('#mobNav-analytics')
        self.assertEqual(p.inner_text('[data-metric=garden-rate]'),'85,7%')
        self.assertEqual(p.inner_text('[data-metric=english-rate]'),'66,7%')
        p.get_by_text('Пропуски по месяцам',exact=True).click()
        self.assertEqual(p.locator('.absence-line').last.locator('b,span').all_text_contents()[1:],['1','1','1'])
        p.get_by_text('Прогноз окончания абонементов',exact=True).click()
        self.assertIn('29.12.2026',p.locator('details').filter(has_text='Прогноз окончания').inner_text())
        p.get_by_label('Период',exact=True).select_option('year')
        self.assertEqual(finance.MobileFinances.money(self,p,'year-before'),'200₽')
        self.assertEqual(finance.MobileFinances.money(self,p,'year-now'),'34400₽')
        p.get_by_label('Направление',exact=True).select_option('english')
        self.assertEqual(finance.MobileFinances.money(self,p,'year-before'),'0₽')
        self.assertEqual(p.locator('[data-metric=garden-rate]').count(),0)
        self.assertFalse(self.errors,self.errors)

    def test_local_display(self):
        d=self.finance_data()
        d['subscriptions'][0]=dict(id=1,price=28800,isPaid=False)
        d['weekSchedules']=[dict(weekStart='2026-12-07',theme='Зима',events=[
            dict(kind='trip',date='2026-12-11',title='Музей')])]
        p=self.open(d,mobile=True,cloud=False,clock_time='2026-12-10T15:00:00+03:00')
        before=self.stored(p)
        self.assertTrue(p.is_visible('#paymentAlertContainer'))
        self.assertTrue(p.is_visible('#weekScheduleUpcoming'))
        p.click('#mobNav-settings')
        p.click('#personalize summary')
        p.check('#personalize [value=teal]')
        for key in ['today','periods','upcoming','englishMarks','calendarFirst','gardenAlerts','noticePayments']:
            p.uncheck('#personalize [name='+key+']')
        p.check('#personalize [name=compact]')
        self.assertEqual(before,self.stored(p))
        p.reload()
        self.assertEqual(p.get_attribute('html','data-accent'),'teal')
        self.assertTrue(p.evaluate("document.documentElement.classList.contains('compact-days')"))
        for el in ['#mobileTodayToggle','#subscriptionsContainer','#weekScheduleUpcoming','#paymentAlertContainer']:
            self.assertFalse(p.is_visible(el))
        self.assertTrue(p.is_visible('#mobileScheduleToggle'))
        self.assertNotIn('английский',p.get_attribute('[data-garden-date="2026-12-10"]','aria-label'))
        self.assertNotIn('оплат',p.evaluate('notificationSummary()'))
        p.click('#mobNav-settings')
        p.click('#personalize summary')
        p.click('#resetDisplay')
        p.click('#mobNav-garden')
        self.assertTrue(p.is_visible('#paymentAlertContainer'))
        self.assertEqual(p.get_attribute('html','data-accent'),'indigo')
        self.assertEqual(before,self.stored(p))
        self.assertFalse(self.errors,self.errors)

    def test_calendar_tools(self):
        d=self.finance_data()
        d['subscriptions'].append(dict(id=2,price=28800,isPaid=False,hiddenManually=True))
        p=self.open(d,mobile=True,cloud=False,clock_time='2026-12-10T10:00:00+03:00')
        for width in [320,390,430,960,320]:
            p.set_viewport_size(dict(width=width,height=740))
            p.wait_for_function("document.querySelector('#calendarBlock').previousElementSibling.id === 'weekSchedule'" if width<768 else "document.querySelector('#calendarBlock').nextElementSibling===null")
            buttons=p.locator('.tool-row button')
            self.assertEqual(buttons.count(),3)
            self.assertTrue(buttons.evaluate_all('bs=>bs.every(b=>b.offsetTop===bs[0].offsetTop && b.scrollWidth<=b.clientWidth && b.offsetHeight>=44)'))
            self.assertTrue(p.evaluate("document.querySelector('#calendarTools').nextElementSibling.id==='calendarContainer'"))
        self.assertEqual(p.inner_text('#archiveCount'),'1')
        p.click('#hiddenArchiveBtn')
        p.click('#hiddenSubsList button[onclick^=restoreSingleSubscription]')
        self.assertEqual(p.text_content('#archiveCount'),'0')
        p.click('#hiddenModal button[onclick="closeHiddenModal()"]')
        p.click('[aria-controls=calendarView]')
        p.check('#hideWeekendsCheckbox')
        self.assertTrue(self.stored(p)['hideWeekends'])
        p.click('[aria-controls=calendarLegend]')
        self.assertFalse(p.is_visible('#calendarView'))
        self.assertTrue(p.is_visible('#calendarLegend'))
        p.click('[aria-controls=calendarLegend]')
        self.assertFalse(p.is_visible('#calendarLegend'))
        self.assertTrue(p.is_visible('[onclick="openExtraExpensesModal()"]'))
        self.assertFalse(self.errors,self.errors)
