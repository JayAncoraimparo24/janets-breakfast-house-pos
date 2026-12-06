# Small local web server for the POS. Only this computer can reach it.
param([switch]$NoBrowser)
$url = 'http://localhost:8080/'
$root = $PSScriptRoot.TrimEnd('\') + '\'
$types = @{ '.html'='text/html; charset=utf-8'; '.css'='text/css; charset=utf-8'; '.js'='text/javascript; charset=utf-8'
            '.json'='application/json; charset=utf-8'; '.png'='image/png'
            '.jpg'='image/jpeg'; '.jpeg'='image/jpeg'; '.webp'='image/webp'; '.svg'='image/svg+xml'; '.ico'='image/x-icon'; '.txt'='text/plain; charset=utf-8' }

$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add($url)
try { $listener.Start() }
catch {
    Write-Host "Hindi ma-start. Baka bukas na ang POS server, o may ibang gumagamit ng port 8080."
    Read-Host "Pindutin ang Enter para isara"
    exit 1
}
Write-Host "Tumatakbo ang POS sa $url"
Write-Host "HUWAG isara ang window na ito habang ginagamit ang POS."
if (-not $NoBrowser) { Start-Process $url }

while ($listener.IsListening) {
    $context = $listener.GetContext()
    try {
        $name = [Uri]::UnescapeDataString($context.Request.Url.AbsolutePath.TrimStart('/'))
        if (-not $name) { $name = 'index.html' }
        $path = [IO.Path]::GetFullPath((Join-Path $root $name))
        $type = $types[[IO.Path]::GetExtension($path)]
        if ($type -and $path.StartsWith($root) -and (Test-Path -LiteralPath $path -PathType Leaf)) {
            $bytes = [IO.File]::ReadAllBytes($path)
            $context.Response.ContentType = $type
            $context.Response.OutputStream.Write($bytes, 0, $bytes.Length)
        } else { $context.Response.StatusCode = 404 }
    } catch { $context.Response.StatusCode = 500 }
    try { $context.Response.Close() } catch {}
}
