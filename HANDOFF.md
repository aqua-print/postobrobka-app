# Передача роботи: «Кольори етапів і розбивка «Інше»» (17.12.2026)

Робота лежить у гілці **`feature/colors`** в обох репозиторіях:

- `aqua-print/postobrobka-app` — Apps Script (сервер), застосунок працівника, інструменти перевірок, ТЗ і макети (`docs/`);
- `aqua-print/postobrobka-dashboard` — дашборд і адмінка («Налаштування»).

`main` не змінювався, тож GitHub Pages і Web App показують попередню версію:
- **main:** `e25fa58` (app), `75a3768` (dashboard);
- **Web App:** **@16**.

## Що зроблено в `feature/colors`

Докладно — у README обох репозиторіїв, розділ «Стан на 17.12 (вечір): кольори етапів і розбивка «Інше»».

- **Кольори етапів**
  - Палітра з 10 кольорів у 4 родинах відтінків, для світлої й темної теми.
  - Колір етапу постійний:
    - вибраний в адмінці (стовпець `StageTypes.color`, лише з палітри);
    - інакше стандартний етап має свій колір;
    - інакше новий етап отримує перший вільний колір за порядком додавання.
  - Перетягування етапів кольорів не змінює, перейменування зберігає колір.
- **Дашборд**
  - Кольори однакові в міні-смужках рядків, таймлайні розгорнутого рядка, «Час по етапах», легенді й номерах етапів.
  - Пауза помаранчева, «Інше» сіре зі штрихуванням, етап, що триває, — з рисками.
  - Над смугою рамочки «+N» з пунктиром, під нею вісь часу.
  - Підказки при наведенні.
- **«Час по етапах»** (замість «Середній час етапу»)
  - Показує загальний час, сортується за часом.
  - «Інше» розгортається: написи без урахування регістру й пробілів, ×N, мітка «часто», «Показати всі».
  - Стан згортання пам'ятається.
- **«Інше» → етап без переписування Stages**
  - Записи «Інше» з текстом, що збігається з назвою етапу, рахуються в цей етап.
  - Перейменування або видалення етапу повертає їх в «Інше».
- **Адмінка → «Етапи / причини паузи»**
  - Палітра біля кожного етапу.
  - Блок «Часто вписують в «Інше»» (за 30 днів) з кнопкою «+ Додати як етап».
  - Видалення невикористаного етапу (✕).
  - Параметр «Пропонувати «Інше» як етап, від разів» (1–50, за замовчуванням 5).
  - Усе пишеться в «Журнал змін».
- **Застосунок працівника:** кольорова крапка біля етапу в «Зроблені етапи».
- **Демо-дані:** «Монтаж кріплень» ×7, «Пакування» ×5, «Фарбування торців» ×4, «свердління отворів» ×2, з різним написанням.
- **Тести**
  - `testOtherToStage_` (у `runTestsAdmin`) і перевірка «Інше» в `testDemo`.
  - Локальна перевірка «до setup()» без стовпця `color`.
  - e2e в Firefox для дашборда, адмінки й застосунку.
  - Усе пройдено 17.12.2026, 17:36–17:44.

## Що лишилось

1. **«Час по етапах»:** у кожному рядку додати під назвою або біля часу дрібний сірий текст «сер. X хв · N разів» (зараз це лише в підказці).
   - Дані вже є в `getStats.byStage`: `avgSec`, `count`.
   - Місце в коді: `renderStages` у `postobrobka-dashboard/web/dashboard.js`, стилі `.sbar*` у `dashboard.css`.
   - Оновити e2e: крок «час по етапах: підказка…» у `postobrobka-dashboard/tools/e2e.mjs`.
   - Перевірити у світлій і темній темі та на телефоні (390 px).
2. Прогнати всі перевірки (розділ «Перевірки» нижче) і показати звіт.
3. **Публікація — лише після «так» користувача:**
   1. `clasp push --force` у `postobrobka-app`;
   2. оновити Web App до **@17** за тією самою адресою:
      `clasp update-deployment AKfycbyiBLiquMIWtz4byR9v17yHyXVRvkEP1ohOZ0tqsuxY5KNoBNP8pXK-0tUJ2lo-GYTtSw -d "Stage colours"`;
   3. злити `feature/colors` у `main` в обох репозиторіях і відправити; GitHub Pages оновляться самі.
4. **Після публікації:** у таблиці запустити `setup()`. Він додає стовпець `color` у StageTypes і параметр `other_suggest_min`, дані не змінює. Потім `runTestsCore`, `runTestsAdmin` (дізнатися тривалість, має вкластися в 6 хв), `runTestsDemo`.

## Новий ПК: покроково (Windows)

### 1. Програми

- **Git for Windows** (разом із Git Bash): https://git-scm.com — тут була 2.56.
- **Node.js** LTS або новіший: https://nodejs.org — тут був Node 26.13, npm 11.20.
- **GitHub CLI** `gh` (для входу в GitHub і перевірки Pages): https://cli.github.com.
- **clasp** (Apps Script з командного рядка): `npm install -g @google/clasp` — тут була 3.4.1.
- **Claude Code:** https://claude.com/claude-code — встановити за інструкцією й увійти.
- Firefox від Playwright ставиться в репозиторії (крок 4). Окремо Firefox не потрібен.

### 2. Клонування: обидва репозиторії поруч в одній теці

```bash
mkdir -p D:/www/postobrobka && cd D:/www/postobrobka
gh auth login                      # або git із вашим входом у GitHub
git clone https://github.com/aqua-print/postobrobka-app.git
git clone https://github.com/aqua-print/postobrobka-dashboard.git
git -C postobrobka-app switch feature/colors
git -C postobrobka-dashboard switch feature/colors
```

Тека має бути одна на обидва репозиторії: e2e дашборда запускає `../postobrobka-app/tools/dev-server.mjs`. Якщо репозиторії лежать окремо, вкажіть `APP_DIR=<шлях до postobrobka-app>`.

Правила проєкту для Claude — у `CLAUDE.md` в кожному репозиторії. Claude Code запускати в теці репозиторію (або в `D:/www/postobrobka`, туди можна скопіювати `CLAUDE.md`).

### 3. Вхід у clasp (Google)

```bash
cd D:/www/postobrobka/postobrobka-app
clasp login            # відкриє браузер: увійти тим Google-акаунтом, якому належить скрипт таблиці
clasp status           # має показати файли з apps-script/
```

- `clasp login` створює `C:\Users\<ви>\.clasprc.json` з токенами Google. **Цей файл не кладемо в git** (він у `.gitignore`) і нікому не передаємо.
- `.clasp.json` (ID скрипту, тека `apps-script`) уже в репозиторії.

### 4. Інструменти перевірок

```bash
cd D:/www/postobrobka/postobrobka-app       && npm install && npx playwright install firefox
cd D:/www/postobrobka/postobrobka-dashboard && npm install && npx playwright install firefox
```

### 5. Локальні налаштування: що НЕ в git і що в ньому має бути

| Що | Де | Звідки взяти |
|---|---|---|
| `.clasprc.json` (токени Google для clasp) | `C:\Users\<ви>\` | створює `clasp login`; не копіювати з іншого ПК і не комітити |
| `node_modules/`, Firefox від Playwright | у репозиторіях / `%LOCALAPPDATA%\ms-playwright` | `npm install`, `npx playwright install firefox` |
| Пам'ять Claude Code про проєкт | профіль Claude на старому ПК | не потрібна: правила перенесено в `CLAUDE.md` |

- **Локальні тести окремих файлів налаштувань не мають.**
  - `tools/dev-server.mjs` і `tools/gas-mock.mjs` запускають сервер у пам'яті з тестовими користувачами: `ivan` і `olena` — працівники, `admin`, `boss` — керівник. Пароль `dev-pass-123` діє лише в цьому локальному макеті і нічого не відкриває в справжній системі.
- **Налаштування справжньої системи** (посилання на журнали, параметри) лежать в аркуші **Settings** Google-таблиці, не на диску.
- **Паролі справжніх користувачів** знає лише адміністратор; у файлах їх немає.
- **Перевірки опублікованого Web App** (`scripts/smoke.sh`, `tools/bench.mjs`) самі питають логін і пароль або беруть їх з `PB_LOGIN` / `PB_PASSWORD` тільки на час запуску; ніде не зберігають.
- **Адреса Web App** — у `web/config.js` обох репозиторіїв (`API_URL`). Це не секрет.

## Перевірки (усі в Firefox від Playwright)

```bash
cd D:/www/postobrobka/postobrobka-app
node tools/gas-local-test.mjs      # серверні тести в макеті Apps Script (runTestsCore/Admin/Demo, setup до/після)
node tools/e2e.mjs                 # застосунок працівника
node tools/e2e-conflicts.mjs       # дії з двох пристроїв
cd ../postobrobka-dashboard
SHOTS=<тека для знімків> node tools/e2e.mjs         # дашборд (зі знімками)
SHOTS=<тека для знімків> node tools/e2e-admin.mjs   # адмінка
```

- Записувати час початку й кінця прогонів у браузері.
- Після прогонів не має лишатися процесів `ms-playwright` і тек `%TEMP%\playwright*`.

## Документи

- ТЗ: `docs/TZ.md` — копія. Посилання на журнал прибрано, бо репозиторій публічний; воно є в Settings → `journal_current_url`.
- Макети: `docs/design/`. Кольори етапів — `kolory-light.png`, `kolory-dark.png`.
