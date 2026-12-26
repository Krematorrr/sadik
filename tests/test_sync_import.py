"""Isolated browser tests. External services are mocked or blocked."""
import copy
import functools
import http.server
import json
import os
from pathlib import Path
import threading
import unittest

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
STATE = "kg_tracker_state_v6"
CONFIG = "kg_tracker_cloud_cfg_v1"
BACKUP = "kg_tracker_previous_state_v1"
CONFIG_VALUE = {"apiKey": "test-key-not-real", "binId": "test-bin-not-real"}
CDN = {
    "https://cdn.tailwindcss.com/": "tailwind.js",
    "https://cdn.jsdelivr.net/npm/chart.js": "chart.js",
}
STUB = {
    "startDate": "2026-10-05",
    "daysPerSub": 20,
    "defaultPrice": 28800,
    "subscriptions": [{"id": 1, "price": 28800, "isPaid": True}],
    "extraExpenses": [],
    "exceptions": {},
    "english": {"subscriptions": [], "defaultPrice": 5600, "lessonsPerSub": 8},
}
EXPENSE = {"id": 1, "note": "Тестовый расход", "date": "2026-10-12", "amount": 420}


class QuietServer(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


class SyncImport(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = http.server.ThreadingHTTPServer(
            ("127.0.0.1", 0), functools.partial(QuietServer, directory=ROOT)
        )
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.url = f"http://127.0.0.1:{cls.server.server_port}/"
        cls.pw = sync_playwright().start()
        exe = os.getenv("ULEY_CHROMIUM")
        cls.browser = cls.pw.chromium.launch(**({"executable_path": exe} if exe else {}))

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        self.remote = copy.deepcopy(STUB)
        self.calls = []
        self.offline = False
        self.fail_put = False
        self.confirm = True
        self.dialogs = []
        self.errors = []

    def route(self, route):
        url = route.request.url
        if url.startswith(self.url):
            return route.continue_()
        if url in CDN:
            deps = os.getenv("ULEY_CDN_DIR")
            if deps:
                return route.fulfill(path=Path(deps) / CDN[url], content_type="application/javascript")
            response = route.fetch()
            return route.fulfill(response=response)
        if url.startswith("https://api.jsonbin.io/v3/b/test-bin-not-real"):
            method = route.request.method
            self.calls.append(method)
            if self.offline:
                return route.abort("internetdisconnected")
            if method == "GET":
                return route.fulfill(headers={"Access-Control-Allow-Origin": "*"}, json={"record": self.remote})
            if method == "PUT":
                if self.fail_put:
                    return route.fulfill(status=503, headers={"Access-Control-Allow-Origin": "*"})
                self.remote = route.request.post_data_json
                return route.fulfill(headers={"Access-Control-Allow-Origin": "*"}, json={"record": self.remote})
        return route.abort()

    def open(self, data=None, cloud=True, mobile=False, clock_time=None):
        args = self.pw.devices["Pixel 7"].copy() if mobile else {"viewport": {"width": 1366, "height": 900}}
        ctx = self.browser.new_context(**args, service_workers="block", timezone_id="Europe/Moscow")
        self.addCleanup(ctx.close)
        ctx.set_default_timeout(4500)
        ctx.route("**/*", self.route)
        # Seed once only; reloading must test persistent state, not reseed it.
        values = {STATE: data, CONFIG: CONFIG_VALUE if cloud else None}
        ctx.add_init_script(
            "if (!localStorage.getItem('qa-seeded')) { for (const [k,v] of Object.entries("
            + json.dumps(values)
            + ")) { if(v!==null) localStorage.setItem(k,JSON.stringify(v)); } localStorage.setItem('qa-seeded','true'); }"
        )
        p = ctx.new_page()
        if clock_time:
            p.clock.install(time=clock_time)
        else:
            p.clock.set_fixed_time("2026-10-12T10:00:00+03:00")
        p.on("pageerror", lambda e: self.errors.append(str(e)))
        p.on("dialog", self.answer_dialog)
        p.goto(self.url)
        return p

    def answer_dialog(self, dialog):
        self.dialogs.append((dialog.type, dialog.message))
        dialog.accept() if self.confirm else dialog.dismiss()

    def wait_text(self, p, selector, text):
        p.wait_for_function(
            "([sel,text]) => document.querySelector(sel).textContent.includes(text)",
            arg=[selector, text],
        )

    def stored(self, p, key=STATE):
        return p.evaluate("(key) => JSON.parse(localStorage.getItem(key))", key)

    def visit_settings(self, p, mobile=False):
        p.locator("#mobNav-settings" if mobile else "#deskNav-settings").click()

    def import_file(self, p, data):
        p.locator('input[onchange="importJsonFile(event)"]').set_input_files({
            "name": "sample.json", "mimeType": "application/json",
            "buffer": data if isinstance(data, bytes) else json.dumps(data).encode(),
        })

    def expense(self, p):
        p.locator("#deskNav-garden").click()
        p.locator('[onclick="openExtraExpensesModal()"]').click()
        p.locator("#newExpNote").fill(EXPENSE["note"])
        p.locator("#newExpAmount").fill(str(EXPENSE["amount"]))
        p.locator('[onclick="addExtraExpense()"]').click()

    def test_existing_local_copy_not_overwritten_on_first_sync(self):
        data = copy.deepcopy(STUB)
        data["extraExpenses"] = [EXPENSE]
        data["updatedAt"] = 900
        self.remote["updatedAt"] = 100
        p = self.open(data)
        self.wait_text(p, "#cloudSyncBadge", "Расхождение")
        self.assertEqual(self.stored(p)["extraExpenses"], [EXPENSE])
        p.reload()
        self.wait_text(p, "#cloudSyncBadge", "Расхождение")
        self.assertEqual(self.stored(p)["extraExpenses"], [EXPENSE])
        self.assertNotIn("PUT", self.calls)

    def test_unchanged_cloud_uploads_offline_edit_after_reconnect(self):
        p = self.open()
        self.wait_text(p, "#cloudStatusMsg", "Данные загружены")
        self.offline = True
        self.expense(p)
        self.wait_text(p, "#cloudStatusMsg", "Синхронизация не завершена")
        self.assertEqual(self.stored(p)["extraExpenses"][0]["amount"], 420)
        self.assertNotIn("PUT", self.calls)
        self.offline = False
        p.evaluate("window.dispatchEvent(new Event('online'))")
        self.wait_text(p, "#cloudStatusMsg", "отправлена в облако")
        self.assertEqual(self.remote["extraExpenses"][0]["amount"], 420)
        self.assertNotIn("__localSync", self.remote)

    def test_both_changed_neither_copy_replaced_until_confirmation(self):
        p = self.open()
        self.wait_text(p, "#cloudStatusMsg", "Данные загружены")
        self.remote["extraExpenses"] = [{**EXPENSE, "note": "Другое устройство", "amount": 120}]
        self.expense(p)
        self.wait_text(p, "#cloudSyncBadge", "Расхождение")
        self.assertEqual(self.remote["extraExpenses"][0]["amount"], 120)
        self.assertEqual(self.stored(p)["extraExpenses"][0]["amount"], 420)
        p.locator("#cloudSyncBadge").click()
        self.confirm = False
        p.get_by_role("button", name="Загрузить из облака").click()
        self.wait_text(p, "#cloudStatusMsg", "без изменений")
        self.assertEqual(self.stored(p)["extraExpenses"][0]["amount"], 420)
        self.confirm = True
        p.get_by_role("button", name="Загрузить из облака").click()
        self.wait_text(p, "#cloudStatusMsg", "Данные загружены")
        self.assertEqual(self.stored(p)["extraExpenses"][0]["amount"], 120)
        self.assertEqual(self.stored(p, BACKUP)["extraExpenses"][0]["amount"], 420)
        self.assertNotIn("PUT", self.calls)

    def test_remote_only_update_applies_automatically(self):
        p = self.open()
        self.wait_text(p, "#cloudStatusMsg", "Данные загружены")
        self.remote["extraExpenses"] = [EXPENSE]
        p.reload()
        p.wait_for_function(f"JSON.parse(localStorage.getItem('{STATE}')).extraExpenses.length===1")
        self.assertEqual(self.stored(p)["extraExpenses"], [EXPENSE])
        self.assertNotIn("PUT", self.calls)

    def test_malformed_import_rejected_and_previous_state_boots(self):
        data = {**STUB, "extraExpenses": [EXPENSE]}
        p = self.open(data, cloud=False, mobile=True)
        self.visit_settings(p, mobile=True)
        for malformed in (b"{", {**STUB, "subscriptions": None}, {**STUB, "startDate": "2026-02-31"}):
            self.import_file(p, malformed)
            self.wait_text(p, "#importStatus", "Импорт отклонён")
            self.assertEqual(self.stored(p), data)
            self.assertIsNone(self.stored(p, BACKUP))
        p.reload()
        self.assertTrue(p.locator("#gardenSection").is_visible())
        self.assertEqual(self.errors, [])

    def test_valid_import_confirm_backup_and_no_cloud_write_until_requested(self):
        p = self.open()
        self.wait_text(p, "#cloudStatusMsg", "Данные загружены")
        self.visit_settings(p)
        imported = {**STUB, "extraExpenses": [EXPENSE]}
        self.confirm = False
        self.import_file(p, imported)
        self.wait_text(p, "#importStatus", "Импорт отменён")
        self.assertEqual(self.stored(p)["extraExpenses"], [])
        self.confirm = True
        self.import_file(p, imported)
        self.wait_text(p, "#importStatus", "Импорт завершён")
        self.assertEqual(self.stored(p)["extraExpenses"], [EXPENSE])
        with p.expect_download() as file:
            p.get_by_role("button", name="Скачать предыдущую копию").click()
        self.assertEqual(json.loads(Path(file.value.path()).read_text())["extraExpenses"], [])
        p.reload()
        self.wait_text(p, "#cloudSyncBadge", "Импорт локально")
        self.assertEqual(self.stored(p)["extraExpenses"], [EXPENSE])
        self.assertNotIn("PUT", self.calls)
        p.locator("#cloudSyncBadge").click()
        p.get_by_role("button", name="Отправить в облако").click()
        self.wait_text(p, "#cloudStatusMsg", "отправлена в облако")
        self.assertEqual(self.remote["extraExpenses"], [EXPENSE])
        self.assertNotIn("__localSync", self.remote)

    def test_failed_put_preserves_pending_data(self):
        p = self.open()
        self.wait_text(p, "#cloudStatusMsg", "Данные загружены")
        self.fail_put = True
        self.expense(p)
        self.wait_text(p, "#cloudStatusMsg", "Отправка не завершена")
        self.assertEqual(self.stored(p)["extraExpenses"][0]["amount"], 420)
        self.assertEqual(self.remote["extraExpenses"], [])

    def test_invalid_remote_is_not_written_or_loaded(self):
        self.remote = {"subscriptions": None}
        p = self.open(STUB)
        self.wait_text(p, "#cloudStatusMsg", "не прошла проверку")
        self.assertEqual(self.stored(p), STUB)
        self.assertNotIn("PUT", self.calls)

    def test_empty_new_bin_needs_explicit_initialization(self):
        self.remote = {}
        p = self.open(STUB)
        self.wait_text(p, "#cloudSyncBadge", "База пуста")
        self.assertNotIn("PUT", self.calls)
        p.locator("#cloudSyncBadge").click()
        p.get_by_role("button", name="Отправить в облако").click()
        self.wait_text(p, "#cloudStatusMsg", "отправлена в облако")
        self.assertEqual(self.remote["startDate"], STUB["startDate"])

    def test_import_never_replaces_state_if_backup_cannot_be_saved(self):
        p = self.open(STUB, cloud=False)
        self.visit_settings(p)
        p.evaluate("""(backupKey) => {
            const write = Storage.prototype.setItem;
            Storage.prototype.setItem = function(key, value) {
                if (key === backupKey) throw new DOMException('Test quota error', 'QuotaExceededError');
                return write.call(this, key, value);
            };
        }""", BACKUP)
        self.import_file(p, {**STUB, "extraExpenses": [EXPENSE]})
        self.wait_text(p, "#importStatus", "Не удалось завершить импорт")
        self.assertEqual(self.stored(p), STUB)
        self.assertIsNone(self.stored(p, BACKUP))
        p.reload()
        self.assertEqual(self.errors, [])

    def test_save_cloud_config_does_not_upload_local_state(self):
        data = {**STUB, "extraExpenses": [EXPENSE]}
        p = self.open(data, cloud=False)
        p.locator("#cloudSyncBadge").click()
        p.locator("#cloudApiKeyInput").fill(CONFIG_VALUE["apiKey"])
        p.locator("#cloudBinIdInput").fill(CONFIG_VALUE["binId"])
        p.locator('[onclick="saveCloudConfig()"]').click()
        self.wait_text(p, "#cloudSyncBadge", "Расхождение")
        self.assertEqual(self.stored(p), data)
        self.assertEqual(self.remote["extraExpenses"], [])
        self.assertEqual(self.calls, ["GET"])
        p.locator("#cloudApiKeyInput").clear()
        p.locator("#cloudBinIdInput").clear()
        p.locator('[onclick="saveCloudConfig()"]').click()
        self.wait_text(p, "#cloudSyncBadge", "Не подкл.")
        p.reload()
        self.wait_text(p, "#cloudSyncBadge", "Не подкл.")
        self.assertEqual(self.calls, ["GET"])

    def test_garden_calendar_and_local_export_still_work(self):
        p = self.open(cloud=False)
        day = p.locator('[onclick="toggleDayStatus(\'2026-10-12\')"]')
        end = p.evaluate("calculateSchedule().subStats[0].endDate")
        day.click()
        p.click('[data-status="missed"]')
        self.assertGreater(p.evaluate("calculateSchedule().subStats[0].endDate"), end)
        self.visit_settings(p)
        with p.expect_download() as file:
            p.get_by_role("button", name="Скачать бэкап").click()
        saved = json.loads(Path(file.value.path()).read_text())
        self.assertEqual(saved["exceptions"]["2026-10-12"], "missed")
        self.assertNotIn("__localSync", saved)
        self.assertEqual(self.errors, [])


    def attendance_data(self, status="planned", exception=None):
        data = copy.deepcopy(STUB)
        data["startDate"] = "2026-12-03"
        data["english"]["subscriptions"] = [{
            "id": 1, "price": 5600, "lessons": [
                {"id": 101, "date": "2026-12-03", "status": status},
            ],
        }]
        if exception:
            data["exceptions"]["2026-12-03"] = exception
        return data

    def attendance_counts(self, p):
        return p.evaluate("""() => {
            const garden = calculateSchedule().subStats[0];
            const english = enrichEnglishSubscriptions()[0];
            return [state.simulatedToday, garden.completedCount, english.attendedCount,
                garden.remainingVisits, garden.remainingAfterToday];
        }""")

    def test_attendance_updates_at_14_without_reload(self):
        p = self.open(self.attendance_data(), cloud=False,
                      clock_time="2026-12-03T13:59:50+03:00")
        garden_day = p.locator('[onclick="toggleDayStatus(\'2026-12-03\')"]')
        self.assertIn("План", garden_day.inner_text())
        p.locator("#deskNav-english").click()
        lesson = p.locator('[onclick="toggleEngLessonAttended(1, 101)"]:visible')
        self.assertIn("План", lesson.inner_text())
        self.assertEqual(self.attendance_counts(p), ["2026-12-03", 0, 0, 20, 19])
        p.clock.fast_forward(11000)
        self.assertIn("Проведено", lesson.inner_text())
        self.assertEqual(self.attendance_counts(p), ["2026-12-03", 1, 1, 19, 19])
        p.locator("#deskNav-garden").click()
        self.assertIn("✓", garden_day.inner_text())
        self.assertNotIn("План", garden_day.inner_text())
        p.clock.fast_forward(10 * 60 * 60 * 1000)
        self.assertEqual(self.attendance_counts(p), ["2026-12-04", 1, 1, 19, 18])
        self.assertEqual(self.errors, [])

    def test_manual_english_attendance_counts_today_and_can_be_undone(self):
        p = self.open(self.attendance_data(), cloud=False, mobile=True,
                      clock_time="2026-12-03T00:01:00+03:00")
        p.locator("#mobNav-english").click()
        lesson = p.locator('[onclick="toggleEngLessonAttended(1, 101)"]:visible')
        self.assertIn("План", lesson.inner_text())
        lesson.click()
        self.assertIn("Был", lesson.inner_text())
        self.assertEqual(self.attendance_counts(p)[1:3], [0, 1])
        lesson.click()
        self.assertIn("План", lesson.inner_text())
        self.assertEqual(self.attendance_counts(p)[1:3], [0, 0])
        self.assertEqual(self.stored(p)["english"]["subscriptions"][0]["lessons"][0]["status"], "unvisited_override")

    def test_missed_day_and_cancelled_lesson_stay_uncompleted(self):
        p = self.open(self.attendance_data("canceled", "missed"), cloud=False,
                      clock_time="2026-12-03T13:59:50+03:00")
        p.clock.fast_forward(11000)
        self.assertEqual(self.attendance_counts(p)[1:3], [0, 0])
        p.locator("#deskNav-english").click()
        self.assertTrue(p.locator('[onclick="toggleEngLessonCancel(1, 101)"]:visible').is_visible())

    def test_simulated_date_survives_real_rollover_until_reset(self):
        p = self.open(self.attendance_data("canceled"), cloud=False,
                      clock_time="2026-12-03T23:59:50+03:00")
        self.visit_settings(p)
        p.locator("#simulatedTodayInput").fill("2026-12-03")
        # Dispatch change even if the date already matched today.
        p.locator("#simulatedTodayInput").dispatch_event("change")
        p.locator("#deskNav-english").click()
        p.locator('[onclick="toggleEngLessonCancel(1, 101)"]:visible').click()
        self.assertEqual(self.stored(p)["english"]["subscriptions"][0]["lessons"][0]["status"], "planned")
        p.clock.fast_forward(11000)
        self.assertEqual(self.attendance_counts(p)[0:3], ["2026-12-03", 0, 0])
        self.visit_settings(p)
        p.get_by_title("Вернуть реальную дату").click()
        self.assertEqual(self.attendance_counts(p)[0:3], ["2026-12-04", 1, 1])


if __name__ == "__main__":
    unittest.main(verbosity=2)
