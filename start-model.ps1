# Optional Windows launcher for a model already prepared with Strata.
$ErrorActionPreference = 'Stop'
if (!$env:MODEL_ID -or !$env:STRATA_DATA_DIR) { throw 'Set MODEL_ID and STRATA_DATA_DIR in PowerShell first.' }
if (!(Test-Path -LiteralPath $env:STRATA_DATA_DIR -PathType Container)) { throw 'STRATA_DATA_DIR must be an existing directory.' }
if (!$env:STRATA_API_KEY) { throw 'Set STRATA_API_KEY or STRATA_KEY_FILE before using M.' }
if (Get-NetTCPConnection -LocalPort 8091 -State Listen -ErrorAction SilentlyContinue) { throw 'Port 8091 already in use.' }
$strata = $env:STRATA_CMD
if (!$strata) { $strata = Join-Path $env:LOCALAPPDATA 'Strata\terminal\current\bin\strata.cmd' }
if (!(Test-Path -LiteralPath $strata -PathType Leaf)) { throw 'Set STRATA_CMD to the path of your Strata executable.' }

$limits = @{}
$groups = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $PSScriptRoot 'limits.json') | ConvertFrom-Json
foreach ($group in $groups.PSObject.Properties) {
    foreach ($item in $group.Value.PSObject.Properties) {
        $limits[$item.Name] = [Convert]::ToString($item.Value.value, [Globalization.CultureInfo]::InvariantCulture)
    }
}
$settings = @('launch', '--model', $env:MODEL_ID, '--data-dir', $env:STRATA_DATA_DIR,
    '--context', $limits.contextTokens, '--parallel', $limits.modelSlots,
    '--set', "kv_resident=$($limits.kvTokens)", '--set', "conversation_cache_mib=$($limits.cacheMiB)",
    '--set', "conversation_cache_min_tokens=$($limits.cacheMinTokens)",
    '--access', 'local', '--port', '8091', '--api-key-env', 'STRATA_API_KEY', '--no-tui')
if ($env:STRATA_MTP_PATH) {
    if (!(Test-Path -LiteralPath $env:STRATA_MTP_PATH)) { throw 'STRATA_MTP_PATH does not exist.' }
    $settings += @('--set', "mtp=$($env:STRATA_MTP_PATH)", '--set', "spec=$($limits.specTokens)",
        '--set', "spec_min_p=$($limits.specMinP)")
}
& $strata @settings | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Strata launch failed.' }
