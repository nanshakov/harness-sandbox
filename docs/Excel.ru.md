# Excel в Harness Sandbox

Окружение `excel` предназначено для работы с таблицами через Python 3.11 и LibreOffice Calc. Его каталог `/work` доступен из Harness как `/home/node/workspace/tools/excel`. Файлы, созданные командами в этом каталоге, остаются в рабочем томе после остановки контейнера.

## Подключить Excel и передать книгу

1. В панели откройте **Окружения**. При первом подключении новой версии нажмите **Собрать всё** и после завершения текущих заданий выберите **Применить к проекту**. Это действие может пересоздать контейнеры. Том с файлами сохраняется, запущенные процессы прерываются.
2. Откройте **Файлы и папки**, выберите **Excel · Calc** и загрузите исходный XLSX. В корне окружения имя файла передаётся без префикса. Если вы выбрали Harness, используйте каталог `tools/excel/`.
3. Дайте агенту задание, например «В окружении excel пересчитай формулы в Ведомость.xlsx, сохрани новую книгу и PDF в results, покажи значение B2. Оригинал сохрани». Агент может проверить доступность команд через `environment_search` и выполнить их через `environment_exec` с `box="excel"`.
4. Скачайте результаты через **Файлы и папки → Excel · Calc → results**.

## Выбрать инструмент

| Задача | Инструмент |
| --- | --- |
| Чтение и редактирование XLSX | `openpyxl` |
| Создание XLSX с форматированием и диаграммами | `XlsxWriter` |
| Обработка таблиц и массивов данных | `pandas`, `numpy` |
| Чтение XLS, XLSB и ODS | `xlrd`, `pyxlsb`, `python-calamine`, `odfpy` |
| Запись XLS и ODS | `xlwt`, `odfpy` |
| Построение графиков и работа с изображениями | `matplotlib`, `Pillow` |
| Пересчёт формул XLSX и экспорт в PDF | `excel-office` |
| Просмотр свойств PDF и извлечение текста | `pdfinfo`, `pdftotext` |

## Пересчитать формулы и подготовить PDF

Поместите книгу в `tools/excel/incoming/Ведомость.xlsx` в панели файлов Harness. В командах ниже путь начинается с `incoming`, потому что рабочая папка окружения Excel уже открыта по адресу `/work`.

```bash
envtool excel excel-office -- recalc 'incoming/Ведомость.xlsx' --outdir 'results/recalc'
envtool excel excel-office -- pdf 'results/recalc/Ведомость.xlsx' --outdir 'results/pdf'
envtool excel pdfinfo -- 'results/pdf/Ведомость.pdf'
```

Файлы появятся в `tools/excel/results`. Команда создаёт недостающие выходные каталоги и сохраняет имя исходной книги. При совпадении имени выберите другой выходной каталог. Допустимы относительные пути и абсолютные пути внутри `/work` без символических ссылок.

Внутри контейнера доступны те же команды напрямую.

```bash
excel-office recalc 'incoming/Ведомость.xlsx' --outdir 'results/recalc'
excel-office pdf 'incoming/Ведомость.xlsx' --outdir 'results/pdf'
```

LibreOffice запускается с отдельным временным профилем для каждой операции. В этом профиле отключены макросы и активные вложения, а для XLSX включён пересчёт формул при загрузке. Синтаксис формул, оформление и параметры печати обрабатывает LibreOffice Calc. [Параметры запуска LibreOffice](https://help.libreoffice.org/latest/en-GB/text/shared/guide/start_parameters.html)

## Прочитать рассчитанные значения из Python

```bash
envtool excel python -- -c 'from openpyxl import load_workbook; book = load_workbook("results/recalc/Ведомость.xlsx", data_only=True); print(book.active["B2"].value); book.close()'
envtool --files excel results
```

`data_only=True` читает сохранённые значения формул из обработанного XLSX. Чтобы прочитать выражение формулы, откройте книгу с `data_only=False`.

## Создать XLSX с формулой

Сохраните этот скрипт как `tools/excel/report.py` в Harness. Он создаст новую книгу с простым примером. Если файл с таким именем уже существует, скрипт завершится без перезаписи.

```python
from pathlib import Path
from openpyxl import Workbook

book = Workbook()
sheet = book.active
sheet.title = "Отчёт"
sheet.append(["Описание", "Сумма"])
sheet.append(["Итого", "=SUM(B3:B4)"])
sheet.append(["Первая строка", 18])
sheet.append(["Вторая строка", 24])
sheet.column_dimensions["A"].width = 28
with Path("example.xlsx").open("xb") as output:
    book.save(output)
```

Запустите из Bash в Harness. После пересчёта значение B2 должно быть равно 42.

```bash
envtool excel python -- report.py
envtool excel excel-office -- recalc example.xlsx --outdir calc
envtool excel excel-office -- pdf calc/example.xlsx --outdir export
```

## Ограничения

Команда `excel-office` принимает только XLSX. Для книг с VBA, Power Query, внешними подключениями или функциями, специфичными для Microsoft Excel, сохраните исходник и проверьте результат в Excel. Сложное оформление и разбивка на страницы после пересохранения в Calc могут отличаться. Временная папка профиля и промежуточные файлы используют `/tmp`. Для больших книг учитывайте `tmpMiB` и `workerMiB` в `limits.json`.

## Проверочный запуск

```powershell
node test/excel.mjs
```

Тест использует локальный Docker-образ `harness-sandbox-excel-tools`. Для установки другого имени задайте `TEST_EXCEL_IMAGE`. Тест запускает временный контейнер без сети и проверяет импорты библиотек, пересчёт синтетической книги и PDF с кириллическим текстом.
