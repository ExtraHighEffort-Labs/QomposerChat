# Shared by the extracted archive and the stable per-user command directory.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$pointer = Join-Path $root 'current.json'
$release = $root
if (Test-Path -LiteralPath $pointer -PathType Leaf) {
    $state = Get-Content -LiteralPath $pointer -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($state.product -cne 'QomposerChat' -or $state.root -ine $root -or
        $state.current -cnotmatch '^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)\z') {
        throw 'Invalid QomposerChat installation record.'
    }
    $release = Join-Path "$root\releases" $state.current
}
# Handle removal outside node.exe so Windows can release its executable.
if ($args.Count -and $args[0] -in 'update','rollback','uninstall') {
    if ($release -eq $root) { throw 'Run install.ps1 before using installation commands.' }
    $options = @{ Action = $args[0]; InstallDir = $root }
    for ($i = 1; $i -lt $args.Count; $i++) {
        $flag = $args[$i]
        if ($args[0] -eq 'uninstall' -and $flag -eq '--purge-data' -and !$options.PurgeData) {
            $options.PurgeData = $true
        } elseif ($args[0] -eq 'update' -and $flag -in '--from-local','-FromLocal','--version','-Version' -and $i+1 -lt $args.Count) {
            $key = if ($flag -in '--from-local','-FromLocal') { 'FromLocal' } else { 'Version' }
            if ($options.ContainsKey($key)) { throw 'Duplicate update option.' }
            $options[$key] = $args[++$i]
        } else { throw 'Invalid installation option. See qomposerchat --help.' }
    }
    try { & "$release\bin\install.ps1" @options }
    catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
    exit 0
}
& "$release\node\node.exe" --no-global-search-paths "$release\bin\qomposerchat.mjs" @args
exit $LASTEXITCODE
