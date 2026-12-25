import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

// The PowerShell program is constant. The URL is never interpolated into code.
export async function openLocal(target) {
  const win = process.platform === 'win32'
  const args = win
    ? ['-NoProfile','-NonInteractive','-Command','Start-Process -FilePath $env:BOX_OPEN_TARGET']
    : [target]
  try {
    await promisify(execFile)(win ? 'powershell.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open', args,
      {windowsHide:true,env:{...process.env,BOX_OPEN_TARGET:target}})
  } catch { throw new Error('Не удалось открыть браузер по умолчанию. Проверьте запуск графического окружения.') }
}
