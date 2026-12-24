import { BlockList, isIPv4 } from 'node:net'
import { resolve4 } from 'node:dns/promises'

// Conservative exclusions based on the IANA IPv4 Special-Purpose Address Registry.
// Do not use the system resolver's search suffixes, hosts file or IPv6 fallback.
const excluded = new BlockList()
for (const range of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.31.196.0/24',
  '192.52.193.0/24', '192.88.99.0/24', '192.168.0.0/16', '192.175.48.0/24',
  '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3',
]) {
  const [addr, bits] = range.split('/')
  excluded.addSubnet(addr, Number(bits))
}
excluded.addAddress('168.63.129.16')

function domain(name) {
  return typeof name === 'string' && name.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(name) &&
    !/(^|\.)(localhost|local|internal|lan|home|home\.arpa|arpa|onion|invalid|test)$/.test(name)
}

export function networkPolicy(policy) {
  if (!policy || !['off', 'public', 'allowlist'].includes(policy.mode) ||
      Object.keys(policy).some(k => !['mode', 'domains'].includes(k)) ||
      !Array.isArray(policy.domains) || !policy.domains.every(domain) ||
      (policy.mode === 'allowlist' && !policy.domains.length)) {
    throw new Error('Проверьте network.json · mode = public, allowlist или off. domains — массив точных доменных имён в нижнем регистре')
  }
  return { mode: policy.mode, domains: policy.mode === 'allowlist' ? [...new Set(policy.domains)] : [] }
}

export function destination(policy, hostAddresses = [], resolve = resolve4) {
  const { mode, domains } = networkPolicy(policy)
  return async authority => {
    const host = authority.toLowerCase().match(/^([a-z0-9.-]+):443$/)?.[1]
    if (mode === 'off' || !domain(host) || (mode === 'allowlist' && !domains.includes(host))) return
    const addresses = await resolve(host + '.')
    if (!addresses.length || addresses.some(addr => !isIPv4(addr) || excluded.check(addr) || hostAddresses.includes(addr))) return
    // Connect only to a validated literal. A second DNS query could return another address.
    return addresses[0]
  }
}
