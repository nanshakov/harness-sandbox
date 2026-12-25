# Harness Sandbox

[English](README.md) · **Русский** · [Изоляция](docs/Isolation.ru.md) · [Подробное руководство](GUIDE.ru.md) · [Roadmap](ROADMAP.md)

Один чат DeepSeek Harness управляет отдельными контейнерами Node.js, Python 3.11, Kali Linux и Chromium на Windows. Агент сам находит установленные команды, передаёт файлы, собирает программы и читает полные журналы долгих заданий. У каждого проекта свои диалоги, утилиты и рабочие файлы в томах Docker.

Например, можно попросить агента определить формат файла в Kali, извлечь поля через `jq` в Node.js и написать на Python скрипт для проверки данных. Весь ход работы останется в одном чате. Эти же инструменты можно вызывать из PowerShell без загрузки модели.

## Панель управления

В Windows откройте [Start.vbs](Start.vbs) для запуска без окна терминала или [Start.bat](Start.bat). Из папки проекта можно выполнить `node manager.mjs web`. Прежнее меню открывается через [Console.bat](Console.bat) или `node manager.mjs menu`.

Панель работает и при остановленных контейнерах. Выберите проект, запустите службы и откройте Harness. В панели доступны сборка образов, поиск инструментов, задания и журналы, подключение файлов, cookies, параметры сети, лимиты и диагностика. Запуск модели в Windows требует отдельного действия. При обновлении завершите активные задания, выполните `node manager.mjs build harness`, затем `node manager.mjs start`.

**Доступ к панели** · Локальный сервер Node.js работает от вашего имени с правами на Docker. По умолчанию он слушает `127.0.0.1:47832`. Для входа используйте программу запуска. Не публикуйте порт, не передавайте стартовую ссылку и не подключайте к агенту каталог `.harness-panel` из домашней папки. Закрытие вкладки оставляет сервер панели запущенным. Значок питания рядом с Docker выключает только панель.

**Linux** · Выполните `./start.sh` или `node manager.mjs web` в графической сессии с Node.js 22.20+, работающим Docker Engine, Compose v2 и `xdg-open`. Используйте абсолютные пути Linux. Кнопки WSL и запуска модели через PowerShell скрыты. Шлюз обращается к `host.docker.internal` через Docker host-gateway. Сервер модели на loopback хоста может быть недоступен. API панели проверен в Linux-контейнере, полный запуск на рабочем столе проверен в Windows.

## Первый запуск без модели

Пример ниже рассчитан на Windows с PowerShell, Docker Desktop с Linux-контейнерами, Compose v2 и Node.js 22.20 или новее. Для первой сборки нужны интернет и несколько гигабайт свободного места. Выполните в PowerShell

```powershell
git clone https://github.com/nanshakov/harness-sandbox.git
cd harness-sandbox
node manager.mjs start
node manager.mjs tool boxes
node manager.mjs import examples/demo.json
node manager.mjs tool kali file demo.json -- -b --mime-type
node manager.mjs tool node jq demo.json -- -c .workers
node manager.mjs tool python python -- --version
```

В результатах заданий ищите `exitCode: 0`. В выводе `jq` будет массив `["node","python","kali"]`. Импортируйте [пример](examples/demo.json) один раз для каждого проекта. Импорт сохраняет существующие файлы и останавливается при совпадении имён. Отсутствие сервера модели и статус HTTP 401 в строке Strata не мешают выполнять эти команды.

Для остановки используйте `node manager.mjs stop`. Тома с данными сохранятся. Запускайте проект через менеджер, который добавляет к базовой конфигурации Compose окружения, лимиты и подключения файлов.

## Как подключить локальную модель

Профиль рассчитан на сервер с OpenAI-совместимым API в Windows. Шлюз обращается к `host.docker.internal:8091` по двум маршрутам — `GET /v1/models` и `POST /v1/chat/completions`. Выберите модель с поддержкой вызова инструментов и задайте подходящие для неё `contextTokens` и `replyTokens` в [limits.json](limits.json). Сервер и веса модели устанавливаются отдельно.

```powershell
$env:MODEL_ID = "your-server-model-id"
# Если сервер работает без ключа, пропустите следующую строку.
$env:STRATA_KEY_FILE = "$HOME\.config\strata\api.key"
node manager.mjs open
```

Храните файл ключа вне репозитория. Менеджер также читает `STRATA_API_KEY` из среды процесса. Не передавайте другим ссылку с токеном входа. Для нового диалога выберите **`/home/node/workspace`** и разрешите запись в рабочую папку.

Чтобы пользоваться меню Windows, запустите `.\Console.bat` из того же окна PowerShell и нажмите **1**. Пункт **M** вызывает [start-model.ps1](start-model.ps1) для запуска уже подготовленной модели Strata. Задайте в PowerShell `MODEL_ID`, `STRATA_DATA_DIR`, ключ доступа и при необходимости `STRATA_CMD`. Если сервер уже запущен, пропустите **M**.

## Как выполняется задание

```text
Браузер Windows ── локальный порт ── Шлюз ── API локальной модели
                                      │
                                 Unix-сокеты
                                      │
                               DeepSeek Harness
                           /home/node/workspace
                          ┌───────────┼───────────┬────────────┐
                      tools/node  tools/python  tools/kali  tools/browser
                          │           │           │            │
                        Node.js    Python 3.11    Kali       Chromium
                        /work        /work       /work        /work
```

| Окружение | Для чего использовать | Примеры инструментов |
| --- | --- | --- |
| Harness | Скачивание исходников, сборка и установка своих утилит | Git, curl, npm, GCC, CMake, Ninja |
| Node.js | Разработка на JavaScript, обработка JSON, компиляция | Node.js 24, npm, jq, g++, make |
| Python | Разработка и тестирование скриптов в постоянном виртуальном окружении | pip, Ruff, Black, mypy, Pylint, pytest |
| Browser | Работа с сайтами, проверка форм и снимки страниц | Chromium, Playwright |
| Kali | Определение типов файлов, извлечение текста из PDF, работа со своими APK | file, Poppler, apktool, JADX, apksigner |

В Bash внутри Harness выполните `envtool search pdf` для поиска программ и `envtool info kali pdfinfo` для сведений о конкретной команде. Контейнеры сообщают о программах в PATH. Каталог служит для поиска и не управляет правами доступа.

- **Один файл.** Команда `envtool kali file demo.json -- -b` временно передаёт файл через Unix-сокет.
- **Проект.** Сохраните скрипт в `tools/python/app.py` и выполните `envtool python python -- app.py`. Python видит этот же файл по пути `/work/app.py`.
- **Большой отчёт.** Используйте `envtool history` и `envtool logs ID stderr`. В чат попадает начало вывода. Полные журналы хранятся на диске в `.envtool/`.
- **Свои утилиты.** Помещайте исполняемые файлы в `bin/` или устанавливайте доверенные пакеты через `npm install -g`. Пользовательский префикс npm — `packages/`. Обе папки с командами входят в PATH.

## Chromium для агента

В базовой поставке есть отдельный Chromium с Playwright. При старте Harness получает его команды через Unix-сокет. Вкладкой Browser в боковой панели по-прежнему управляет пользователь. Для обновления существующего проекта завершите текущие задания, выполните `node manager.mjs build harness browser` и затем `node manager.mjs start`.

```powershell
node manager.mjs tool browser open -- https://example.com
node manager.mjs tool browser snapshot
node manager.mjs tool browser screenshot
node manager.mjs tool browser reset
```

Все диалоги проекта используют одну вкладку. Для автономного HTML положите `demo.html` в `tools/browser/` и вызовите `envtool browser preview -- demo.html` из Harness. Снимки и загрузки сохраняются в этой же папке. Открытие через `open` создаёт новую сессию.

### Авторизация по желанию

Пункт **B** консольного меню открывает локальный файл `browser-cookies.local.json`. Заполните блок своего сайта по [образцу](browser-cookies.example.json). Задайте точный HTTPS origin без завершающего слеша. Менеджер передаёт выбранный блок через stdin. Профиль основного браузера остаётся на компьютере.

```powershell
node manager.mjs cookies edit
node manager.mjs cookies load portal
node manager.mjs tool browser open -- https://portal.example.org portal
node manager.mjs cookies clear
```

**Каждый диалог проекта может действовать от имени выбранной учётной записи.** Соединения ограничены доменом блока, поэтому внешняя авторизация и часть ресурсов могут не работать. После работы очистите блоки через **B** или `cookies clear`. Команда `reset` закрывает только вкладку. Файл Windows хранится открытым текстом и исключён из Git. Не монтируйте его и не добавляйте в импорт. Можно указать другой путь через `BOX_COOKIE_FILE`. Очистка оставляет исходный файл, журналы, снимки и серверную сессию.

Внутренняя песочница Chromium отключена в этом образе. Контейнер работает без привилегий и внешнего сетевого интерфейса, корневой раздел доступен только для чтения. Используйте доверенные сайты, ограничьте домены через [network.json](network.json) и учитывайте возможное сохранение личных данных в отчётах.

## Фоновые задания

```powershell
node manager.mjs tool run --background --timeout 14400 python python -- -u analysis.py
node manager.mjs tool jobs
node manager.mjs tool status ID
node manager.mjs tool logs ID --follow
node manager.mjs tool logs ID stderr --follow
node manager.mjs tool wait ID
```

Положите скрипт в `tools/python/`, подставьте полученный идентификатор вместо ID. В меню **J** есть список, состояние, отмена и повтор. Диспетчер в Harness удерживает соединение после выхода клиента, ведёт очередь по окружениям и хранит статусы в `.envtool/jobs/`. Команда `cancel ID` останавливает задачу, `retry ID` создаёт новую с текущими входными файлами. Повтор может ещё раз изменить данные. Аргументы последних команд остаются в памяти до перезапуска Harness. Остановка контейнера может прервать процесс. Незавершённые задания автоматически не повторяются.

На свободном стенде запустите `node test/jobs.mjs`, `node test/browser.mjs` и `node test/browser-cookies.mjs`. Проверки используют синтетические данные без LLM. Тест браузера заменяет текущую вкладку.

## Очистка истории

Нажмите **Очистить** в разделах «Задания», «Журнал вызовов» или «Операции». Выберите период или откройте одну запись. Оценка учитывает и записи за пределами отображаемого списка. В консольном меню доступна клавиша **D**.

```powershell
node manager.mjs cleanup all
node manager.mjs cleanup history --days 30
node manager.mjs cleanup jobs --id UUID
node manager.mjs cleanup operations
```

По умолчанию команды показывают оценку. **Добавление `--apply` безвозвратно удаляет выбранные записи.** Чтобы сохранить границу времени, укажите `--before` с отметкой из оценки и повторите фильтр по ID, если использовали его. Параметр `jobs` удаляет завершённые задания с выводом и возможностью повтора, `history` удаляет сводки и потоки вывода, сохраняя статусы, `operations` очищает завершённые операции в памяти панели, `all` объединяет три раздела проекта. Активные задания, очередь, файлы проекта, чаты и cookies сохраняются.

Внутри Harness команда `envtool cleanup jobs|history|all` работает с данными контейнера. Очистка памяти веб-панели доступна через менеджер на компьютере.

## Настройка и границы доступа

В [техническом разборе изоляции](docs/Isolation.ru.md) есть карта томов, разбор одного вызова через Unix-сокет и практикум по проверке работающих контейнеров с отключёнными прокси. Доступна [версия для чтения без интернета](docs/Isolation.ru.html).

| Файл | Что можно изменить |
| --- | --- |
| [environments.json](environments.json) | Набор окружений и отдельный доступ Python к PyPI |
| [network.json](network.json) | Режим загрузок Harness — `public`, `allowlist` или `off` |
| [workspace.example.json](workspace.example.json) | Создайте по примеру локальный `workspace.local.json` для папок Windows. По умолчанию доступ только на чтение |
| [limits.json](limits.json) | Память, процессор, таймауты, размер временного файла и длина фрагментов вывода |
| [Системная инструкция](docs/System-Prompt.ru.md) | Русский перевод. Для изменения поведения отредактируйте [английский шаблон](runtime/instructions.md) и пересоберите Harness |

После изменения конфигурации выполните `node manager.mjs start`. Чтобы добавить пакеты в образ, отредактируйте нужный список в [images](images) и запустите, например, `node manager.mjs build python`, затем запустите проект. Перед пересозданием контейнеров завершите активные задания.

**Выход в интернет включён по умолчанию.** Harness и Chromium могут устанавливать двусторонние соединения с публичными доменами на порту 443. Программы могут скачивать и отправлять данные. Для конфиденциального проекта задайте `mode` равным `off` и переключите `pypi` на `false` у Python. Запросы к серверу модели продолжат работать. При импорте каталога передаются и скрытые файлы, поэтому исключите из него секреты. Подключение папки Windows в режиме записи позволяет менять оригиналы.

Harness и обработчики работают без root и сокета Docker. Из сетевых интерфейсов им доступен только loopback. Harness видит рабочие папки всех подключённых окружений. Контейнеры используют общее ядро Linux. Запускайте доверенный код и проверяйте зависимости. Пункт **C** и отдельная команда `apply-wsl` действуют на общую среду WSL.

## Проверки

```powershell
node test/config.mjs
node test/workspace.mjs
node test/network.mjs
node test/prompt.mjs
node test/panel.mjs
node test/cleanup.mjs
```

Для запущенного проекта со стандартными окружениями доступны `node test/harness.mjs`, `node test/smoke.mjs` и `node test/python.mjs`. Эти команды не запрашивают генерацию модели. В [руководстве](GUIDE.ru.md) описаны меню, проверка Android, установка Python-пакетов без интернета, подключение папок и диагностика. Для чтения в браузере откройте локальный [Guide.html](Guide.html).
