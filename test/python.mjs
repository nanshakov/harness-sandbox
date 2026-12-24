// Use only a newly created directory inside the Python worker's project volume.
// No prompts or model requests. Add --online to exercise real PyPI installation.
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

const project = process.env.BOX_PROJECT || 'default'
const compose = project === 'default' ? 'harness-sandbox' : 'harness-sandbox-' + project
const directory = 'python-test-' + randomUUID()
const online = process.argv.includes('--online')
const run = (...args) => {
  const raw = execFileSync('docker', ['compose', '-p', compose, 'exec', '-T', 'harness', 'envtool', ...args],
    { windowsHide: true, encoding: 'utf8' })
  return JSON.parse(raw)
}
const call = (command, ...args) => run('python', command, '--', ...args).stdout.trim()
const shell = script => call('sh', '-ec', 'cd "$1" && ' + script, 'test', directory)
const box = run('boxes').find(v => v.box === 'python')
assert.equal(box?.venv, '/work/.venv')
if (online) assert.equal(box.pypi, true)
assert.equal(call('python', '-c', [
  'import os, sys, pathlib',
  'assert sys.version_info[:2] == (3, 11)',
  'assert os.getuid() == 1000 and not os.getenv("STRATA_API_KEY")',
  'assert not pathlib.Path("/var/run/docker.sock").exists()',
  'assert not pathlib.Path("/links/model/strata.sock").exists()',
  'assert sorted(os.listdir("/sys/class/net")) == ["lo"]',
  'print(sys.prefix)',
].join('\n')), box.venv)
if (box.pypi) {
  assert.equal(call('python', '-c', [
    'import http.client, os, urllib.parse',
    'url = urllib.parse.urlsplit(os.environ["PIP_PROXY"])',
    'c = http.client.HTTPConnection(url.hostname, url.port)',
    'c.request("CONNECT", "example.org:443")',
    'print(c.getresponse().status)',
  ].join('\n')), '403')
}
call('mkdir', directory)
try {
  call('python', '-c', 'import sys, pathlib; pathlib.Path(sys.argv[1]).write_text(sys.argv[2])',
    directory + '/test_example.py', 'def test_value() -> None:\n    assert sum([10, 32]) == 42\n')
  shell('ruff check . && black --check . && isort --check-only . && mypy test_example.py')
  shell('pylint --errors-only test_example.py && pytest -q --cov=test_example')
  console.log('OK · Python 3.11, Ruff, Black, isort, mypy, Pylint, pytest, coverage')
  call('python', '-m', 'venv', directory + '/.venv')
  shell('.venv/bin/python -m pip install --no-index --no-cache-dir PyYAML')
  assert.equal(shell(`.venv/bin/python -c 'import yaml; print(yaml.safe_load("42"))'`), '42')
  console.log('OK · отдельное окружение venv, установка из локальных колёс')
  if (online) {
    shell('.venv/bin/python -m pip install --no-cache-dir --only-binary=:all: humanize==4.12.3')
    assert.equal(shell(`.venv/bin/python -c 'import humanize; print(humanize.intword(2000000))'`), '2.0 million')
    console.log('OK · pip install из PyPI и импорт в следующей команде')
  }
} finally {
  call('python', '-c', 'import shutil, sys; shutil.rmtree(sys.argv[1])', directory)
}
