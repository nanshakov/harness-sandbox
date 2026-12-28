# Проверка проекта и покрытие кода

Для проверки нужны Node.js 22.20 или новее и c8. Браузерный сценарий использует установленный Chrome и Playwright Core. Установка тестовых зависимостей в отдельный каталог сохраняет рабочую установку Harness.

```sh
npm install --prefix .local/coverage-tools --ignore-scripts --no-audit --no-fund c8@10.1.3 playwright-core@1.66.1
node test/coverage.mjs local
node test/coverage.mjs browser
node test/coverage.mjs integration
```

| Режим | Что проверяет |
| --- | --- |
| `base` | Пять исходных проверок. Конфигурация, очистка, папки проекта, системный промпт и API панели. |
| `local` | Дополнительно проверяет права, состояния проектов, выбор томов, снапшоты, ZIP-навык, параметры генерации и маршрутизацию. |
| `browser` | Открывает панель в Chrome, подставляет тестовую заявку, проверяет отображение текста и параметров, мобильную ширину и данные подтверждения. |
| `integration` | Запускает также изолированные проекты Docker. Проверяет отказ, подмену параметров заявки, занятый проект, повторное подтверждение и вызов Python через сокет. Проверяет нативный плагин DSH с локальным имитатором ответов. |

Для интеграционного прогона заранее соберите стандартные образы проекта. При использовании отдельного комплекта образов укажите префикс тегов в `TEST_IMAGE_PREFIX`. Учитывайте, что тест создания окружения запускает Docker Build и может обращаться к репозиториям пакетов. Тестовые контейнеры, тома и теги создаются с уникальными именами и убираются в конце проверки. Запуск LLM не требуется.

Для отдельной проверки сборки с Graphviz в PowerShell выполните следующее.

```powershell
$env:TEST_APT='1'
try { node test/environment-create.mjs } finally { Remove-Item Env:TEST_APT }
```

Для проверки Builder на установленном сервере используйте `node test/environment-create.mjs --managed`. Нужны запущенный системный PostgreSQL и опубликованный выпуск с Node.js и Python. Тест читает выпуск, создаёт временные планы с отдельными ключами, запускает контейнеры тестового проекта и отправляет заявку на создание `viz`. Он проверяет защиту зарезервированных имён, отклонение и подтверждение заявки, занятость проекта, изоляцию и повторный запуск обработчика. Вход под реальными пользователями и запуск модели не нужны.

Чтобы установить Graphviz и отрисовать SVG, добавьте `--managed` в команду из блока выше с `TEST_APT=1`. Если Docker исчерпал пул подсетей, можно перед запуском задать в `TEST_DOCKER_SUBNET` свободную локальную подсеть в формате CIDR. Она используется только для временной внутренней сети теста. После проверки снимите переменную командой `Remove-Item Env:TEST_DOCKER_SUBNET`.

Откройте `.local/coverage-integration/index.html` или аналогичный каталог выбранного режима. В `coverage-summary.json` есть итоги по каждому файлу. Отчёт содержит локальные пути, храните его вне Git.

Измеряются исполняемые строки JavaScript из корня проекта, `runtime`, `builder`, `snapshots` и `panel`, включая незагруженные модули. В отчёт входят процессы Node на компьютере и записи V8 из Chrome в браузерных прогонах. Исполнение внутри контейнеров не передаёт счётчики в отчёт, хотя интеграционные тесты проверяют ответы. За пределами метрики остаются шаблон React, C, Python, скрипты оболочки, тесты и генераторы документации. Сравнивайте одинаковые режимы при оценке изменений кода. Разница между режимами показывает вклад дополнительных тестов.

## Провайдеры в серверном режиме

Команда `node test/providers.mjs` проверяет шифрование, допустимые адреса, наследование, ограничения токенов и разбор потока SSE. Вариант `node test/providers.mjs --live` требует базу локальной установки и её служебные секреты. Сценарий создаёт отдельную схему PostgreSQL, очередь и тестовый HTTP API на случайных локальных портах. Он проверяет выдачу и отзыв доступа, сохранение ключа, подмену ID модели, ответ с ошибкой и учёт токенов, затем удаляет свою схему. Реальные модели не нужны.

Проверка ролей и браузерной панели описана в [руководстве по многопользовательскому режиму](Multiuser.ru.md#резервирование-и-проверки).

## Running tests in English

Install the tools above, then run `node test/coverage.mjs local` for the host checks. Use `browser` for the Chrome approval flow and `integration` for two disposable Docker projects, including a real worker build and the DSH plugin with a local mock provider. No LLM is required. Build the standard images first. An optional `TEST_IMAGE_PREFIX` selects separate test tags. Set `TEST_APT=1` for the extra Graphviz package check. Docker builds may need internet access.

Open `.local/coverage-integration/index.html` or the matching directory for your mode. The report counts first-party JavaScript in the project root, runtime, builder, snapshots and panel, including unvisited modules. Host Node and Chrome supply execution counts. In-container execution, templates and non-JavaScript sources are outside the collected coverage. Keep the report private because it contains local paths.
