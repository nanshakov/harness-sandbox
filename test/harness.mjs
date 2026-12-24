import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'

const project = process.env.BOX_PROJECT || 'default'
const prefix = project === 'default' ? 'harness-sandbox' : 'harness-sandbox-' + project
const run = (script, ...args) => execFileSync('docker',
  ['compose','-p',prefix,'exec','-T','harness','bash','-ec',script,'test',...args],{ encoding:'utf8', windowsHide:true }).trim()
const mode = JSON.parse(run('printenv HARNESS_NETWORK')).mode
const id = 'harness-check-' + randomUUID()
const result = run(`
  test "$(id -u)" = 1000
  test ! -S /var/run/docker.sock
  test ! -w /usr/local/bin
  test ! -w /etc
  test "$(npm prefix -g)" = "$PWD/packages"
  for dir in bin src downloads packages/bin .cache/npm; do test -w "$dir"; done
  for tool in curl wget git g++ gcc cmake ninja tar 7z unzip make jq; do command -v "$tool" >/dev/null; done
  test ! -e "bin/$1"
  d=$(mktemp -d "$PWD/src/check.XXXXXXXX")
  trap 'rm -f -- "bin/$1" "$d/test.cpp"; rmdir -- "$d"' EXIT
  echo 'int main(){return 0;}' > "$d/test.cpp"
  g++ "$d/test.cpp" -o "bin/$1"
  "$1"
  if [ "$2" = off ]; then
    test ! -S /links/egress/proxy.sock
    test -z "$https_proxy"
  else
    test -S /links/egress/proxy.sock
    for target in host.docker.internal:443 127.0.0.1:443 192.168.1.1:443 example.org:80; do
      code=$(curl -s -x "$https_proxy" --noproxy "" -o /dev/null -w '%{http_connect}' "https://$target/" || :)
      test "$code" = 403
    done
  fi
  echo passed
`, id, mode)
assert.equal(result, 'passed')
console.log('OK · Harness PATH, local compilation, non-root, workspace, network mode', mode)
if (process.argv.includes('--online')) {
  assert.notEqual(mode, 'off')
  const response = run(`
    d=$(mktemp -d "$PWD/downloads/check.XXXXXXXX")
    trap 'rm -rf -- "$d"' EXIT
    curl -fsSL https://registry.npmjs.org/semver/latest -o "$d/package.json"
    jq -e '.name=="semver"' "$d/package.json" >/dev/null
    wget -qO /dev/null https://registry.npmjs.org/semver/latest
    git clone --quiet --depth=1 https://github.com/octocat/Hello-World.git "$d/repo"
    npm install --prefix "$d/cli" -g --ignore-scripts --silent semver@7.7.2
    "$d/cli/bin/semver" 1.2.3
  `)
  assert.equal(response, '1.2.3')
  console.log('OK · HTTPS curl, wget, git clone and npm CLI')
}
