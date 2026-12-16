# postobrobka-app

Облік постобробки: застосунок працівника (`web/`, етап 2) і бекенд на Google Apps Script (`apps-script/`).
Повна інструкція з розгортання для непрограміста з'явиться на етапі 4. Нижче лише нотатки до етапу 1.

## Бекенд (`apps-script/`)

| Файл | Що в ньому |
| --- | --- |
| `Main.gs` | `doPost`, маршрутизація за `action`, ролі, помилки, меню «Постобробка» в таблиці |
| `Auth.gs` | вхід, токени, `addUser`, `cleanupSessions` |
| `Journal.gs` | читання журналів (тільки читання; запис вимкнено `write_back_enabled = FALSE`), `rotateJournal` |
| `Work.gs` | `getBoard`, `getOrder`, `start`, `nextStage`, `updateStage`, `pause`, `resume`, `finish`, `recalcOrder` |
| `Store.gs` | аркуші за заголовками, налаштування, `setup()` |
| `Tests.gs` | `testPure`, `testJournal`, `testAuth`, `testScenario`, `runAllTests` |

Ролі: `worker` — дії застосунку; `manager` — дашборд (`getStats`, етап 3), `getOrder`, `me`; `admin` — усе.

Відмінності від ТЗ, узгоджені під час роботи:

- `Orders.current_worker_login` — логін того, чий зараз етап (за ним «одне активне замовлення на працівника»).
- `Pauses.resumed_by` — хто натиснув «Продовжити». Якщо це інший працівник, етап першого закривається
  в момент паузи, а для нового працівника відкривається етап того ж типу.
- Завершення з паузи: етап закривається в момент паузи, пауза до завершення — очікування.
- `nextStage` приймає необов'язковий `current_stage_id`; якщо він застарів — `bad_state` (захист від подвійного натискання).
- `getBoard` з `refresh: true` читає журнал в обхід кешу (кнопка «Оновити»). Якщо журнал не читається,
  `getBoard` повертає `journalError`, а дії з уже початими замовленнями працюють.
- Додаткові коди помилок: `forbidden` (роль не має доступу), `server` (внутрішня помилка).
- Дія `me` — перевірити токен і отримати ім'я та роль.

## Перевірки

- Локально, без Google: `node tools/gas-local-test.mjs` (імітація сервісів Apps Script).
- У редакторі Apps Script: `runAllTests` або окремо `testJournal` (лише читає журнали).
- Розгорнутий Web App: `API_URL='…/exec' PB_LOGIN=<логін> bash scripts/smoke.sh` — пароль спитає сам.
