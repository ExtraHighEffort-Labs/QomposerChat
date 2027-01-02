# QomposerChat per-user bootstrap and lifecycle manager. Windows PowerShell 5.1+.
[CmdletBinding()]
param(
    [string]$Version,
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'QomposerChat'),
    [string]$FromLocal,
    [switch]$NoPathModify,
    [ValidateSet('Install','Update','Rollback','Uninstall')][string]$Action = 'Install',
    [switch]$PurgeData
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2
$repository = 'ExtraHighEffort-Labs/QomposerChat'
$semver = '(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)'
$utf8 = [Text.UTF8Encoding]::new($false, $true)

function Get-QcVersion([string]$Value) {
    if ($Value.Length -gt 48 -or $Value -cnotmatch "^v?($semver)\z") { throw 'Use a version like v0.1.2.' }
    return 'v' + $Matches[1]
}

function Get-QcPath([string]$Path) {
    if ([string]::IsNullOrWhiteSpace($Path) -or $Path -match '[;*?"<>|]|^\\\\|(^|[\\/])\.\.([\\/]|$)') {
        throw 'Choose a dedicated local directory.'
    }
    if ($Path -match '^~[\\/]') { $Path = Join-Path $env:USERPROFILE $Path.Substring(2) }
    $full = [IO.Path]::GetFullPath($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path)).TrimEnd('\')
    if ($full -notmatch '^[a-z]:\\' -or $full.Substring(2) -match ':|[. ](\\|$)') { throw 'Invalid local directory.' }
    return $full
}

function Assert-QcPath([string]$Path) {
    for ($part = $Path; $part; $part = [IO.Path]::GetDirectoryName($part)) {
        $item = Get-Item -LiteralPath $part -Force -ErrorAction SilentlyContinue
        if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'QomposerChat installation paths cannot pass through links.'
        }
    }
}

function Test-QcOverlap([string]$A, [string]$B) {
    return ($A+'\').StartsWith($B+'\',[StringComparison]::OrdinalIgnoreCase) -or
           ($B+'\').StartsWith($A+'\',[StringComparison]::OrdinalIgnoreCase)
}

function New-QcPrivateFolder([string]$Path) {
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $acl.SetAccessRuleProtection($true,$false)
    $acl.SetOwner($sid)
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
        $sid,'FullControl','ContainerInherit, ObjectInherit','None','Allow'))
    if ($PSVersionTable.PSVersion.Major -ge 7) {
        $dir = [IO.DirectoryInfo]::new($Path)
        [IO.FileSystemAclExtensions]::Create($dir,$acl)
        $actual = [IO.FileSystemAclExtensions]::GetAccessControl($dir)
    } else {
        $actual = [IO.Directory]::CreateDirectory($Path,$acl).GetAccessControl()
    }
    Assert-QcPath $Path
    $rules = $actual.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
    if (!$actual.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $sid.Value) {
        throw 'Could not secure the installation directory.'
    }
}

function Get-QcDownload([string]$Uri, [string]$File) {
    Add-Type -AssemblyName System.Net.Http
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect = $false
    $http = [Net.Http.HttpClient]::new($handler)
    $http.Timeout = [TimeSpan]::FromMinutes(15)
    try {
        for ($i = 0; $i -lt 6; $i++) {
            $url = [Uri]$Uri
            if ($url.Scheme -ne 'https' -or $url.UserInfo -or !$url.IsDefaultPort -or
                $url.Host -notin 'github.com','release-assets.githubusercontent.com','objects.githubusercontent.com','github-releases.githubusercontent.com') {
                throw 'Unexpected release redirect.'
            }
            $req = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Get,$url)
            $res = $null
            try {
                $req.Headers.UserAgent.ParseAdd('QomposerChat-Installer/1')
                $req.Headers.Accept.ParseAdd('application/octet-stream')
                $res = $http.SendAsync($req,[Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
                if ([int]$res.StatusCode -in 301,302,303,307,308) {
                    $Uri = [Uri]::new($url,$res.Headers.Location).AbsoluteUri
                    continue
                }
                if ([int]$res.StatusCode -ne 200) { throw 'Asset unavailable.' }
                $limit = if ($File.EndsWith('.zip')) { 1GB } else { 2MB }
                if ($res.Content.Headers.ContentLength -gt $limit) { throw 'Oversized download.' }
                $stream = $res.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
                $dest = [IO.File]::Open($File,'CreateNew','Write','None')
                try {
                    $buffer = [byte[]]::new(131072)
                    while (($read = $stream.Read($buffer,0,$buffer.Length)) -gt 0) {
                        if ($dest.Position + $read -gt $limit) { throw 'Oversized download.' }
                        $dest.Write($buffer,0,$read)
                    }
                } finally { $dest.Dispose(); $stream.Dispose() }
                return
            } finally { if ($res) { $res.Dispose() }; $req.Dispose() }
        }
        throw 'Too many redirects.'
    } catch {
        # Network exceptions can include a signed asset URL.
        throw 'GitHub download failed. Check the release version and your network connection, or use -FromLocal.'
    } finally { $http.Dispose() }
}

function Save-QcAsset([string]$Name, [string]$Tag, [string]$Temp) {
    $path = Join-Path $Temp $Name
    if ($FromLocal) {
        $source = Join-Path (Get-QcPath $FromLocal) $Name
        Assert-QcPath $source
        [IO.File]::Copy($source,$path)
    } else {
        $route = if ($Tag) { "download/$Tag" } else { 'latest/download' }
        Get-QcDownload "https://github.com/$repository/releases/$route/$Name" $path
    }
}

function Get-QcBundle([string]$Temp) {
    $tag = if ($Version) { Get-QcVersion $Version } else { '' }
    Save-QcAsset 'SHA256SUMS.txt' $tag $Temp
    $sums = Join-Path $Temp 'SHA256SUMS.txt'
    if ([IO.FileInfo]::new($sums).Length -gt 65536) { throw 'Invalid checksum file.' }
    $records = @([IO.File]::ReadAllLines($sums,$utf8) | Where-Object { $_ -imatch 'win-x64\.zip' })
    if ($records.Count -ne 1 -or $records[0] -cnotmatch "^([a-fA-F0-9]{64})  (qomposerchat-(v$semver)-win-x64\.zip)\z") {
        throw 'Expected one exact Windows x64 checksum.'
    }
    $sha = $Matches[1].ToLowerInvariant()
    $name = $Matches[2]
    $selected = Get-QcVersion $Matches[3]
    if ($tag -and $tag -cne $selected) { throw 'Requested version and checksum name differ.' }
    Save-QcAsset $name $selected $Temp
    return @{ Tag=$selected; File=(Join-Path $Temp $name); Digest=$sha }
}

function Expand-QcBundle($Bundle, [string]$Folder) {
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $stream = [IO.File]::Open($Bundle.File,'Open','Read','Read')
    $zip = $null
    try {
        if ($stream.Length -gt 1GB -or (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash -ine $Bundle.Digest) {
            throw 'Archive SHA-256 mismatch. Nothing was installed.'
        }
        $stream.Position = 0
        $zip = [IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Read,$true)
        $prefix = "qomposerchat-$($Bundle.Tag)-win-x64/"
        $names = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        $total = 0L
        if ($zip.Entries.Count -gt 65000) { throw 'Too many archive entries.' }
        # Check the complete inventory before writing even the first file.
        foreach ($entry in $zip.Entries) {
            $name = $entry.FullName
            $type = ($entry.ExternalAttributes -shr 16) -band 0xf000
            if (!$name.StartsWith($prefix,[StringComparison]::Ordinal) -or $name.Length -gt 512 -or
                $name -match '[:\\*?"<>|\x00-\x1F]|//|[. ](/|$)|(^|/)(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9\xB9\xB2\xB3]|LPT[1-9\xB9\xB2\xB3])([./]|$)' -or
                $type -notin 0,0x4000,0x8000 -or ($entry.ExternalAttributes -band 0x400) -or
                !$names.Add($name.TrimEnd('/'))) { throw 'Unsafe or duplicate archive entry.' }
            # Windows PowerShell 5.1 uses legacy Win32 file paths. Fail before extraction.
            if ($PSVersionTable.PSVersion.Major -lt 6 -and
                ($Folder.Length + 1 + $name.Length - $prefix.Length) -ge 260) {
                throw 'Installation path too long for Windows PowerShell. Choose a shorter local -InstallDir or use PowerShell 7.'
            }
            $total += $entry.Length
            if ($entry.Length -gt 256MB -or $total -gt 2GB) { throw 'Archive exceeds the extraction limit.' }
        }
        [void][IO.Directory]::CreateDirectory($Folder)
        $parents = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        foreach ($entry in $zip.Entries) {
            if ($entry.FullName.EndsWith('/')) { continue }
            $path = [IO.Path]::GetFullPath([IO.Path]::Combine($Folder,$entry.FullName.Substring($prefix.Length)))
            if (!$path.StartsWith($Folder+'\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Invalid archive destination.' }
            $parent = [IO.Path]::GetDirectoryName($path)
            if ($parents.Add($parent)) { [void][IO.Directory]::CreateDirectory($parent) }
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,$path,$false)
        }
    } finally {
        if ($zip) { $zip.Dispose() }
        $stream.Dispose()
    }
}

function Confirm-QcRelease([string]$Dir, [string]$Tag) {
    Assert-QcPath $Dir
    $file = Join-Path $Dir 'manifest.json'
    if (![IO.File]::Exists($file) -or [IO.FileInfo]::new($file).Length -gt 4096) { throw 'Missing or invalid manifest.' }
    $raw = [IO.File]::ReadAllText($file,$utf8)
    $info = $raw | ConvertFrom-Json
    $fields = @('appVersion','buildId','upstreamVersion','platform','arch','nodeVersion')
    if (@($info.PSObject.Properties).Count -ne $fields.Length) { throw 'Invalid manifest fields.' }
    foreach ($key in $fields) {
        if ($info.$key -isnot [string] -or [regex]::Matches($raw,('"'+$key+'"\s*:')).Count -ne 1) { throw 'Invalid release manifest.' }
    }
    if ($info.platform -cne 'win32' -or $info.arch -cne 'x64' -or $info.nodeVersion -cne '24.24.0' -or
        $info.upstreamVersion -cne '0.4.0-rc.1' -or ('v'+$info.appVersion) -cne $Tag -or
        $info.buildId -cnotmatch '^[a-f0-9]{16}\z') { throw 'Incompatible release manifest.' }
    $base = 'runtime\node_modules\@deepseek-ai\dsh-base'
    foreach ($name in @('bin\qomposerchat.mjs','bin\qomposerchat.cmd','bin\qomposerchat.ps1','bin\install.ps1',
        'node\node.exe','node\LICENSE','node\pnpm\pnpm.exe','runtime\lib\bin.js','runtime\package.json',
        "$base\intelligence\version.js","$base\node_modules\typescript\lib\typescript.js",
        "$base\node_modules\@ast-grep\napi\index.js","$base\node_modules\@ast-grep\napi-win32-x64-msvc\ast-grep-napi.win32-x64-msvc.node")) {
        $path = Join-Path $Dir $name
        Assert-QcPath $path
        if (![IO.File]::Exists($path) -or ![IO.FileInfo]::new($path).Length) { throw "Missing release component: $name" }
    }
    $stamp = [IO.File]::ReadAllText("$Dir\$base\intelligence\version.js",$utf8).Replace([string][char]13,'').Trim()
    $expected = 'export const buildId = "'+$info.buildId+'";'+[char]10+'export const appVersion = "'+$info.appVersion+'";'
    $pkg = [IO.File]::ReadAllText("$Dir\runtime\package.json",$utf8) | ConvertFrom-Json
    if ($stamp -cne $expected -or $pkg.name -cne '@deepseek-ai/dsh' -or $pkg.version -cne $info.upstreamVersion) {
        throw 'Runtime stamp does not match the manifest.'
    }
    if ((Get-FileHash -LiteralPath "$Dir\node\node.exe" -Algorithm SHA256).Hash -ine '48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e' -or
        (Get-FileHash -LiteralPath "$Dir\node\pnpm\pnpm.exe" -Algorithm SHA256).Hash -ine '6052300915b4d839772595dc15dd6539333bf2af440839d1f8c1ffe34c86b4fd') {
        throw 'Invalid portable executable.'
    }
    return $info
}

function Get-QcPathChange([string]$Original,[string]$Bin,[bool]$Remove) {
    $parts = if ($Original.Length) { $Original.Split(';') }
    $kept = [Collections.Generic.List[string]]::new()
    $found = $false
    foreach ($part in $parts) {
        $match = [Environment]::ExpandEnvironmentVariables($part.Trim().Trim('"')).TrimEnd('\') -ieq $Bin
        if ($match) { $found = $true }
        if (!$Remove -or !$match) { $kept.Add($part) }
    }
    if (!$Remove -and !$found) { $kept.Add($Bin) }
    return ($kept -join ';')
}

function Set-QcUserPath([string]$Bin,[bool]$Remove) {
    # Preserve other entries literally, including expandable %VARIABLES%.
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment',$true)
    try {
        $value = $key.GetValue('Path',$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        $kind = if ($null -eq $value) { [Microsoft.Win32.RegistryValueKind]::ExpandString } else { $key.GetValueKind('Path') }
        $next = Get-QcPathChange ([string]$value) $Bin $Remove
        if ($next -ceq [string]$value) { return $false }
        $key.SetValue('Path',$next,$kind)
        return $true
    } finally { $key.Dispose() }
}

function Get-QcState([string]$Root) {
    $pointer = Join-Path $Root 'current.json'
    if (![IO.File]::Exists($pointer)) { return }
    Assert-QcPath $pointer
    $state = [IO.File]::ReadAllText($pointer,$utf8) | ConvertFrom-Json
    if ($state.product -cne 'QomposerChat' -or $state.root -ine $Root -or $state.pathAdded -isnot [bool] -or
        $state.current -cne (Get-QcVersion $state.current) -or
        ($null -ne $state.previous -and $state.previous -cne (Get-QcVersion $state.previous))) {
        throw 'Invalid QomposerChat installation record.'
    }
    return $state
}

function Set-QcState([string]$Root,[string]$Temp,$Current,$Previous,[bool]$PathAdded) {
    $pointer = Join-Path $Root 'current.json'
    $json = [ordered]@{product='QomposerChat';root=$Root;current=$Current;previous=$Previous;pathAdded=$PathAdded} | ConvertTo-Json -Compress
    $pending = Join-Path $Temp 'next.json'
    [IO.File]::WriteAllText($pending,$json,$utf8)
    if ([IO.File]::Exists($pointer)) { [IO.File]::Replace($pending,$pointer,(Join-Path $Temp 'last.json')) }
    else { [IO.File]::Move($pending,$pointer) }
}


function Remove-QcTree([string]$Path, [string]$Parent) {
    if ([IO.Path]::GetDirectoryName($Path) -ine $Parent -or [IO.Path]::GetFullPath($Path) -ine $Path) {
        throw 'Refusing to remove an unexpected path.'
    }
    if ([IO.Directory]::Exists($Path)) {
        Assert-QcPath $Path
        [IO.Directory]::Delete($Path,$true)
    }
}

function Get-QcPurgeTarget([string]$DataHome,[string]$Root) {
    # Only a home created by this launcher has an ownership marker. Never
    # treat an arbitrary DSH_HOME, workspace or existing profile as ours.
    if ((Test-QcOverlap $DataHome $Root) -or (Test-QcOverlap $DataHome "$env:USERPROFILE\.dsh") -or
        $DataHome -ieq $env:USERPROFILE -or $DataHome -ieq $env:LOCALAPPDATA) { throw 'Refusing to purge a shared directory.' }
    Assert-QcPath $DataHome
    if (![IO.Directory]::Exists($DataHome)) { return }
    $marker = Join-Path $DataHome '.qomposerchat-home'
    Assert-QcPath $marker
    if (![IO.File]::Exists($marker) -or [IO.File]::ReadAllText($marker,$utf8) -ine $DataHome) {
        throw 'Only a dedicated home created by QomposerChat can be purged.'
    }
    return $DataHome
}

function Uninstall-QcApp($State, [string]$DataHome) {
    $purge = if ($PurgeData) { Get-QcPurgeTarget $DataHome $root }
    $bin = Join-Path $root 'bin'
    $releases = Join-Path $root 'releases'
    Assert-QcPath $bin
    Assert-QcPath $releases
    foreach ($entry in [IO.Directory]::GetFileSystemEntries($root)) {
        if ([IO.Path]::GetFileName($entry) -notin 'bin','releases','current.json','.install.lock') { throw 'Unexpected files in the install folder. Move them before uninstalling.' }
    }
    foreach ($entry in [IO.Directory]::GetFileSystemEntries($bin)) {
        if ([IO.Path]::GetFileName($entry) -notin 'qomposerchat.cmd','qomposerchat.ps1') { throw 'Unexpected files in the bin folder.' }
    }
    foreach ($entry in [IO.Directory]::GetFileSystemEntries($releases)) {
        $tag = [IO.Path]::GetFileName($entry)
        if ($tag -cne (Get-QcVersion $tag) -or ![IO.File]::Exists("$entry\.archive-sha256")) { throw 'Unknown release directory.' }
        Assert-QcPath $entry
        foreach ($exe in 'node\node.exe','node\pnpm\pnpm.exe') {
            try { [IO.File]::Open("$entry\$exe",'Open','ReadWrite','None').Dispose() }
            catch { throw 'Close running QomposerChat processes before uninstalling.' }
        }
    }
    if ($State.pathAdded -and !$NoPathModify) { [void](Set-QcUserPath $bin $true) }
    Remove-QcTree $releases $root
    Remove-QcTree $bin $root
    [IO.File]::Delete("$root\current.json")
    if ($purge) { Remove-QcTree $purge ([IO.Path]::GetDirectoryName($purge)) }
    Write-Output 'QomposerChat uninstalled.'
}

function Install-QcApp($State,[string]$Temp) {
    $releases = Join-Path $root 'releases'
    $bin = Join-Path $root 'bin'
    Assert-QcPath $releases
    Assert-QcPath $bin
    if ($Action -eq 'Rollback') {
        if (!$State.previous) { throw 'No previous QomposerChat version is available.' }
        $tag = $State.previous
        $info = Confirm-QcRelease (Join-Path $releases $tag) $tag
        Set-QcState $root $Temp $tag $State.current $State.pathAdded
        Write-Output "Restored QomposerChat $tag (build $($info.buildId))."
        return
    }
    $bundle = Get-QcBundle $Temp
    $tag = $bundle.Tag
    $stage = Join-Path $Temp 'app'
    Expand-QcBundle $bundle $stage
    $info = Confirm-QcRelease $stage $tag
    $dest = Join-Path $releases $tag
    $created = $false
    $added = $false
    try {
        if ([IO.Directory]::Exists($dest)) {
            $existing = Confirm-QcRelease $dest $tag
            if ($existing.buildId -cne $info.buildId -or [IO.File]::ReadAllText("$dest\.archive-sha256") -cne $bundle.Digest) {
                throw 'A different archive already owns this version.'
            }
            if ($State -and $State.current -ceq $tag) { Write-Output "Already on QomposerChat $tag."; return }
        } else {
            [IO.File]::WriteAllText("$stage\.archive-sha256",$bundle.Digest,$utf8)
            [void][IO.Directory]::CreateDirectory($releases)
            [IO.Directory]::Move($stage,$dest)
            $created = $true
        }
        if ($State) {
            Set-QcState $root $Temp $tag $State.current $State.pathAdded
        } else {
            [void][IO.Directory]::CreateDirectory($bin)
            foreach ($file in 'qomposerchat.cmd','qomposerchat.ps1') {
                [IO.File]::Copy("$dest\bin\$file","$bin\$file")
            }
            if (!$NoPathModify) { $added = Set-QcUserPath $bin $false }
            Set-QcState $root $Temp $tag $null $added
        }
    } catch {
        if ($added) { [void](Set-QcUserPath $bin $true) }
        if (!$State) { Remove-QcTree $bin $root }
        if ($created) { Remove-QcTree $dest $releases }
        throw
    }
    Write-Output "Installed QomposerChat $tag (build $($info.buildId))."
    if (!$State -and !$NoPathModify) {
        $env:Path = Get-QcPathChange $env:Path $bin $false
        Write-Output 'Run qomposerchat web to start.'
    } else { Write-Output "Run $bin\qomposerchat.cmd web to start." }
}

function Invoke-QcInstaller {
    if ([Environment]::OSVersion.Platform -ne 'Win32NT' -or ![Environment]::Is64BitOperatingSystem) { throw 'Windows x64 is required.' }
    if ($PurgeData -and $Action -ne 'Uninstall') { throw 'PurgeData is only valid with uninstall.' }
    if ($Action -in 'Rollback','Uninstall' -and ($FromLocal -or $Version)) { throw 'Unexpected installation arguments.' }
    $root = Get-QcPath $InstallDir
    $homePath = if ($env:QOMPOSERCHAT_HOME -and $env:QOMPOSERCHAT_HOME.Trim()) { $env:QOMPOSERCHAT_HOME.Trim() }
        elseif ($env:DSH_HOME -and $env:DSH_HOME.Trim()) { $env:DSH_HOME.Trim() }
        else { Join-Path $env:USERPROFILE '.qomposerchat' }
    $homePath = Get-QcPath $homePath
    if ((Test-QcOverlap $root $homePath) -or (Test-QcOverlap $root "$env:USERPROFILE\.dsh") -or
        (Test-QcOverlap $root "$env:USERPROFILE\.qomposerchat") -or $root -ieq $env:LOCALAPPDATA) {
        throw 'Choose an install folder separate from your data.'
    }
    Assert-QcPath $root
    $fresh = ![IO.Directory]::Exists($root)
    if ($fresh) {
        if ($Action -ne 'Install') { throw 'Installation not found.' }
        [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($root))
        New-QcPrivateFolder $root
    }
    $lock = $null
    $temp = $null
    try {
        $lock = [IO.FileStream]::new("$root\.install.lock",[IO.FileMode]::CreateNew,
            [IO.FileAccess]::ReadWrite,[IO.FileShare]::None,4096,[IO.FileOptions]::DeleteOnClose)
        $state = Get-QcState $root
        if (!$state -and ($Action -ne 'Install' -or [IO.Directory]::GetFileSystemEntries($root).Length -ne 1)) {
            throw 'Choose an empty installation directory.'
        }
        if ($Action -eq 'Uninstall') { Uninstall-QcApp $state $homePath; return }
        $temp = Join-Path $root ('tmp-' + [guid]::NewGuid().ToString('N').Substring(0,12))
        New-QcPrivateFolder $temp
        Install-QcApp $state $temp
    } finally {
        if ($temp) { Remove-QcTree $temp $root }
        if ($lock) { $lock.Dispose() }
        if (($fresh -or $Action -eq 'Uninstall') -and [IO.Directory]::Exists($root) -and
            [IO.Directory]::GetFileSystemEntries($root).Length -eq 0) { [IO.Directory]::Delete($root) }
    }
}

Invoke-QcInstaller
