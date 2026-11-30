param(
  [int]$Port = 8095,
  [switch]$OpenBrowser
)

$ErrorActionPreference = 'Stop'
$root = [System.IO.Path]::GetFullPath($PSScriptRoot).TrimEnd('\')

$mime = @{
  '.html' = 'text/html; charset=utf-8'
  '.css'  = 'text/css; charset=utf-8'
  '.js'   = 'application/javascript; charset=utf-8'
  '.mjs'  = 'application/javascript; charset=utf-8'
  '.json' = 'application/json; charset=utf-8'
  '.csv'  = 'text/csv; charset=utf-8'
  '.svg'  = 'image/svg+xml'
  '.png'  = 'image/png'
}

$listener = New-Object System.Net.HttpListener
$prefix = "http://127.0.0.1:$Port/"
$listener.Prefixes.Add($prefix)
$listener.Start()

Write-Host "COMS Eye Plaque 3D Web TPS running at http://127.0.0.1:$Port (PowerShell)"
Write-Host "Close this window or press Ctrl+C to stop."

if ($OpenBrowser) {
  Start-Process "http://127.0.0.1:$Port"
}

try {
  while ($listener.IsListening) {
    $context = $listener.GetContext()
    $req = $context.Request
    $res = $context.Response

    try {
      $urlPath = [Uri]::UnescapeDataString($req.Url.AbsolutePath)
      $relPath = if ($urlPath -eq '/' -or [string]::IsNullOrEmpty($urlPath)) {
        'index.html'
      } else {
        $urlPath.TrimStart('/') -replace '/', '\'
      }

      $fullPath = [System.IO.Path]::GetFullPath((Join-Path $root $relPath))

      if (-not $fullPath.StartsWith($root + '\', [System.StringComparison]::OrdinalIgnoreCase) -and
          -not $fullPath.Equals($root, [System.StringComparison]::OrdinalIgnoreCase)) {
        $res.StatusCode = 403
        $bytes = [System.Text.Encoding]::UTF8.GetBytes('Forbidden')
        $res.OutputStream.Write($bytes, 0, $bytes.Length)
      } elseif (-not [System.IO.File]::Exists($fullPath)) {
        $res.StatusCode = 404
        $bytes = [System.Text.Encoding]::UTF8.GetBytes('Not Found')
        $res.OutputStream.Write($bytes, 0, $bytes.Length)
      } else {
        $ext = [System.IO.Path]::GetExtension($fullPath).ToLowerInvariant()
        $res.ContentType = if ($mime.ContainsKey($ext)) { $mime[$ext] } else { 'application/octet-stream' }
        $res.StatusCode = 200
        $bytes = [System.IO.File]::ReadAllBytes($fullPath)
        $res.ContentLength64 = $bytes.Length
        $res.OutputStream.Write($bytes, 0, $bytes.Length)
      }
    } catch {
      try {
        $res.StatusCode = 500
      } catch {}
    } finally {
      $res.OutputStream.Close()
    }
  }
} finally {
  $listener.Stop()
  $listener.Close()
}
