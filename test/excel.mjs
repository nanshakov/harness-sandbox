import { execFileSync } from 'node:child_process'

const image = process.env.TEST_EXCEL_IMAGE || 'harness-sandbox-excel-tools'
const check = String.raw`
from importlib import import_module
from pathlib import Path
import re
import subprocess

for name in (
    "openpyxl", "xlsxwriter", "pandas", "numpy", "xlrd", "xlwt", "pyxlsb",
    "python_calamine", "odf", "defusedxml", "matplotlib", "PIL", "tabulate",
    "docx", "pptx",
):
    import_module(name)

from openpyxl import Workbook, load_workbook

source = Path("/work/Входные книги/Ведомость.xlsx")
source.parent.mkdir()
book = Workbook()
sheet = book.active
sheet.title = "Отчёт"
sheet.append(["Итог", 18, 24])
sheet["B2"] = "=SUM(B1:C1)"
book.save(source)
book.close()

def office(*args, expected=0):
    result = subprocess.run(["excel-office", *args], cwd="/work", capture_output=True, text=True, timeout=90)
    assert result.returncode == expected, (result.args, result.returncode, result.stdout, result.stderr)
    return result

relative = str(source.relative_to("/work"))
recalculated = Path(office("recalc", relative, "--outdir", "delivery/recalc").stdout.strip())
assert recalculated == Path("/work/delivery/recalc/Ведомость.xlsx")
formula_book = load_workbook(recalculated)
assert formula_book["Отчёт"]["B2"].data_type == "f"
formula_book.close()
value_book = load_workbook(recalculated, data_only=True)
assert value_book["Отчёт"]["A1"].value == "Итог"
assert value_book["Отчёт"]["B2"].value == 42
value_book.close()

pdf = Path(office("pdf", str(source), "--outdir", "/work/delivery/pdf").stdout.strip())
assert pdf == Path("/work/delivery/pdf/Ведомость.pdf")
information = subprocess.check_output(["pdfinfo", str(pdf)], text=True)
assert re.search(r"^Pages:\s+[1-9]\d*$", information, re.MULTILINE), information
rendered = subprocess.check_output(["pdftotext", str(pdf), "-"], text=True)
assert "Итог" in rendered and "42" in rendered, rendered
assert "already exists" in office("pdf", relative, "--outdir", "delivery/pdf", expected=1).stderr
office("pdf", relative, "--outdir", "/tmp", expected=1)
Path("/work/symlink").symlink_to("/tmp", target_is_directory=True)
office("pdf", relative, "--outdir", "symlink/nested", expected=1)
Path("/work/book.xlsx").symlink_to(source)
office("pdf", "book.xlsx", "--outdir", "delivery", expected=1)
office("recalc", "book.xlsm", "--outdir", "delivery", expected=1)
print("excel worker: XLSX formulas, PDF and Python libraries OK")
`

const output = execFileSync('docker', [
  'run', '--rm', '--pull', 'never', '--interactive', '--network', 'none', '--read-only',
  '--user', '1000:1000', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true',
  '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=256m,mode=1777',
  '--tmpfs', '/work:rw,nosuid,nodev,size=64m,mode=1777',
  '--env', 'HOME=/work', '--entrypoint', 'python', image, '-',
], { encoding: 'utf8', input: check, timeout: 240_000 })
process.stdout.write(output)
