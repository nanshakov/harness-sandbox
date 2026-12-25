export function parseBlocks(input) {
  function check(ok) { if (!ok) throw new Error('Invalid browser cookie block') }
  const dict = x => x && typeof x === 'object' && !Array.isArray(x)
  check(dict(input))
  const blocks = new Map()
  for (const [label, block] of Object.entries(input)) {
    check(/^[a-zA-Z0-9_-]+$/.test(label) && dict(block))
    const {origin,cookies} = block
    const u = new URL(origin)
    check(u.protocol === 'https:' && u.origin === origin && !u.port && u.hostname.includes('.') &&
      !u.hostname.endsWith('.') && Array.isArray(cookies) && cookies.length)
    const entries = cookies.map(c => {
      check(dict(c) && Object.keys(c).every(k => ['name','value','path','httpOnly','sameSite','expires','secure'].includes(k)))
      const {name,value,path='/',httpOnly=true,sameSite='Lax',expires,secure=true} = c
      check(typeof name === 'string' && /^[A-Za-z0-9!#$%&'*+.^_|\x60~-]+$/.test(name) &&
        typeof value === 'string' && value !== 'REPLACE_ME' && /^[\x21-\x7e]+$/.test(value) && !/[;,\\"]/.test(value) &&
        typeof path === 'string' && /^\/[^\s;]*$/.test(path) && typeof httpOnly === 'boolean' &&
        ['Lax','Strict','None'].includes(sameSite) && secure === true &&
        (expires === undefined || (Number.isFinite(expires) && expires > Date.now()/1000)))
      return {name,value,domain:u.hostname,path,httpOnly,sameSite,secure,expires}
    })
    blocks.set(label,{origin,entries})
  }
  check(blocks.size)
  return blocks
}
