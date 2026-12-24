# Run explicitly from the manager. This script never restarts WSL or Docker.
param(
    [Parameter(Mandatory)][ValidateRange(1,2147483)][int]$MemoryGiB,
    [Parameter(Mandatory)][ValidateRange(0,2147483)][int]$SwapGiB,
    [string]$ConfigPath = (Join-Path $HOME '.wslconfig')
)
$ErrorActionPreference = 'Stop'
$text = if (Test-Path -LiteralPath $ConfigPath) { [IO.File]::ReadAllText($ConfigPath) } else { '' }
$section = [regex]'(?ims)^\s*\[wsl2\][^\r\n]*\r?\n.*?(?=^[ \t]*\[|\z)'
if ($section.Matches($text).Count -gt 1) { throw 'Duplicate WSL2 sections' }
$current = $section.Match($text)
$block = if ($current.Success) { $current.Value } else { "[wsl2]`r`n" }
foreach ($setting in @("memory=${MemoryGiB}GB", "swap=${SwapGiB}GB")) {
    $key = $setting.Split('=')[0]
    $pattern = [regex]("(?im)^[ \t]*" + $key + "[ \t]*=[^\r\n]*")
    if ($pattern.IsMatch($block)) { $block = $pattern.Replace($block, $setting) }
    else { $block = $block.TrimEnd() + "`r`n" + $setting + "`r`n" }
}
if ($current.Success) { $text = $text.Remove($current.Index, $current.Length).Insert($current.Index, $block) }
else { $text = $text.TrimEnd() + "`r`n" + $block }
[IO.File]::WriteAllText($ConfigPath, $text, [Text.UTF8Encoding]::new($false))
Write-Output 'WSL settings saved. Will apply at the next full WSL start.'
