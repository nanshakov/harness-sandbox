# Run in an elevated PowerShell only if Windows blocks the phone.
[CmdletBinding(SupportsShouldProcess = $true, DefaultParameterSetName = 'Allow')]
param(
    [Parameter(ParameterSetName = 'Allow')]
    [string] $Phone,
    [Parameter(Mandatory = $true, ParameterSetName = 'Remove')]
    [switch] $Remove
)
$ErrorActionPreference = 'Stop'
$config = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $PSScriptRoot 'limits.json') | ConvertFrom-Json
$port = [int]($config.PSObject.Properties.Value.mobilePort.value)
if ($port -lt 1024 -or $port -gt 65535 -or $port -eq $config.PSObject.Properties.Value.panelPort.value) {
    throw 'Check mobilePort and panelPort in limits.json.'
}
$name = "HarnessSandbox-Mobile-$port"
if ($Remove) {
    if ($PSCmdlet.ShouldProcess($name, 'Remove the DSH Mobile firewall rule')) {
        Remove-NetFirewallRule -Name $name
    }
    return
}

function Get-MobileAddressBytes([string] $Address) {
    $ip = [System.Net.IPAddress]::Parse($Address)
    $bytes = $ip.GetAddressBytes()
    if ($ip.ToString() -ne $Address -or $bytes.Length -ne 4 -or -not (
        $bytes[0] -eq 10 -or
        ($bytes[0] -eq 172 -and $bytes[1] -ge 16 -and $bytes[1] -le 31) -or
        ($bytes[0] -eq 192 -and $bytes[1] -eq 168)
    )) { throw 'Expected a private IPv4 address.' }
    return $bytes
}

$listener = @(Get-NetTCPConnection -State Listen -LocalPort $port)
if ($listener.Count -ne 1) { throw 'Enable DSH Mobile on just one interface first.' }
$address = $listener[0].LocalAddress
$local = Get-MobileAddressBytes $address
$nic = @(Get-NetIPAddress -IPAddress $address -AddressFamily IPv4)
if ($nic.Count -ne 1 -or $nic[0].PrefixLength -lt 1) { throw 'Check the selected interface.' }
$node = Get-Process -Id $listener[0].OwningProcess
if ($node.ProcessName -ne 'node' -or !$node.Path) { throw 'Expected a Node.js listener.' }
$profile = Get-NetConnectionProfile -InterfaceIndex $nic[0].InterfaceIndex
$category = [string]$profile.NetworkCategory
if ($category -eq 'DomainAuthenticated') { $category = 'Domain' }
if ($category -notin @('Public', 'Private', 'Domain')) { throw 'Unknown network profile.' }
if (!$Phone) { $Phone = Read-Host 'Phone Wi-Fi IPv4' }
$remote = Get-MobileAddressBytes $Phone
if ($Phone -eq $address) { throw 'Enter the phone address, not the computer address.' }
for ($bit = 0; $bit -lt $nic[0].PrefixLength; $bit++) {
    $i = $bit -shr 3
    $mask = 128 -shr ($bit % 8)
    if (($local[$i] -band $mask) -ne ($remote[$i] -band $mask)) { throw 'Phone must be on the selected subnet.' }
}

$rule = @{
    Name = $name
    DisplayName = "Harness Sandbox - DSH Mobile ($port)"
    Direction = 'Inbound'
    Action = 'Allow'
    Protocol = 'TCP'
    LocalAddress = $address
    LocalPort = $port
    RemoteAddress = $Phone
    Program = $node.Path
    Profile = $category
    InterfaceAlias = $nic[0].InterfaceAlias
    EdgeTraversalPolicy = 'Block'
}
if ($PSCmdlet.ShouldProcess("$Phone -> $address TCP $port ($category, $($node.Path))", 'Allow DSH Mobile')) {
    New-NetFirewallRule @rule
}
