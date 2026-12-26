export const ranges={
  temperature:[0,2,0.01],top_p:[0,1,0.01],top_k:[0,200,1],min_p:[0,1,0.01],
  repetition_penalty:[0.5,2,0.01],presence_penalty:[-2,2,0.01],frequency_penalty:[-2,2,0.01],
}
export const presets={
  code:{temperature:0.25,top_p:0.9,top_k:20,min_p:0,repetition_penalty:1,presence_penalty:0,frequency_penalty:0,reasoning_effort:'high'},
  dialog:{temperature:0.9,top_p:0.95,top_k:40,min_p:0.03,repetition_penalty:1.05,presence_penalty:0.3,frequency_penalty:0.1,reasoning_effort:'low'},
}

export function sampling(profile){
  if (typeof profile==='string' && Object.hasOwn(presets,profile))return presets[profile]
  const result={}
  for(const [key,[min,max,step]] of Object.entries(ranges)){
    const value=profile?.[key]
    if(!Number.isFinite(value)||value<min||value>max||(step===1&&!Number.isInteger(value)))throw Error('Invalid '+key)
    result[key]=value
  }
  if(!['low','medium','high','off'].includes(profile.reasoning_effort))throw Error('Invalid reasoning_effort')
  return {...result,reasoning_effort:profile.reasoning_effort}
}

export async function customize(stream,encoded,maxBytes){
  const settings=sampling(JSON.parse(Buffer.from(encoded,'base64url').toString()))
  let size=0
  const chunks=[]
  for await(const chunk of stream){
    if((size+=chunk.length)>maxBytes)throw Error('Request exceeds profileBodyMiB')
    chunks.push(chunk)
  }
  const body=JSON.parse(Buffer.concat(chunks).toString())
  if(!body || typeof body!=='object'||Array.isArray(body))throw Error('Invalid request')
  return JSON.stringify({...body,...settings})
}
