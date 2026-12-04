# MargoLine - druk etykiet TSC bez okna druku (jednorazowo na komputerze przy drukarce).
#
# Przeglądarka nie może drukować bez okna z samej strony WWW. Edge/Chrome uruchomione z opcją
# --kiosk-printing drukują od razu na DOMYŚLNĄ drukarkę Windows, bez okna. Skrypt:
#   1. (za zgodą) ustawia drukarkę TSC jako domyślną i wyłącza „Windows zarządza drukarką domyślną”,
#   2. tworzy na pulpicie skrót „MargoLine - druk etykiet”, który otwiera MargoLine z tą opcją.
# Skrót używa osobnego profilu przeglądarki - działa także wtedy, gdy zwykły Edge/Chrome jest już otwarty
# (przy pierwszym uruchomieniu trzeba się raz zalogować do MargoLine).

$ErrorActionPreference = 'Stop'
$AppUrl = 'https://margoprod.vercel.app'
$ProfileDir = Join-Path $env:LOCALAPPDATA 'MargoLine-Etykiety'
$ShortcutName = 'MargoLine - druk etykiet'

Write-Host '=== MargoLine: druk etykiet bez okna ===' -ForegroundColor Cyan

# ─── Przeglądarka ───────────────────────────────────────────────────────────
$browsers = @(
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
)
$browser = $browsers | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $browser) { throw 'Nie znaleziono Microsoft Edge ani Google Chrome.' }
Write-Host "Przeglądarka: $browser"

# ─── Drukarka domyślna ──────────────────────────────────────────────────────
# Drukarkę etykiet poznajemy po sterowniku (nazwa drukarki bywa zmieniona, np. „AUTOMAT 3”).
$tsc = @(Get-CimInstance Win32_Printer | Where-Object { $_.DriverName -match 'TSC' -or $_.Name -match 'TSC' })
$default = Get-CimInstance Win32_Printer | Where-Object { $_.Default } | Select-Object -First 1
Write-Host "Obecna drukarka domyślna: $(if ($default) { $default.Name } else { '(brak)' })"

if ($tsc.Count -eq 0) {
  Write-Host 'Nie znaleziono drukarki TSC. Zainstaluj sterownik TSC i uruchom skrypt ponownie' -ForegroundColor Yellow
  Write-Host '(albo ustaw drukarkę etykiet jako domyślną ręcznie: Ustawienia > Drukarki i skanery).' -ForegroundColor Yellow
} else {
  $target = $tsc[0]
  if ($tsc.Count -gt 1) {
    Write-Host 'Znaleziono kilka drukarek TSC:'
    for ($i = 0; $i -lt $tsc.Count; $i++) { Write-Host "  [$($i + 1)] $($tsc[$i].Name) ($($tsc[$i].DriverName))" }
    $pick = Read-Host 'Numer drukarki etykiet'
    $target = $tsc[[int]$pick - 1]
  }
  if ($default -and $default.Name -eq $target.Name) {
    Write-Host "Drukarka $($target.Name) jest już domyślna." -ForegroundColor Green
  } else {
    $answer = Read-Host "Ustawić '$($target.Name)' jako drukarkę domyślną Windows? Inne programy też będą na nią drukować. (T/N)"
    if ($answer -match '^[TtYy]') {
      # Windows sam przestawia domyślną drukarkę na ostatnio używaną - wyłączamy to dla tego użytkownika.
      Set-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows NT\CurrentVersion\Windows' -Name 'LegacyDefaultPrinterMode' -Value 1 -Type DWord
      Invoke-CimMethod -InputObject $target -MethodName SetDefaultPrinter | Out-Null
      Write-Host "Ustawiono: $($target.Name)" -ForegroundColor Green
    } else {
      Write-Host 'Pominięto - wydruk pójdzie na obecną drukarkę domyślną.' -ForegroundColor Yellow
    }
  }
}

# ─── Skrót na pulpicie ──────────────────────────────────────────────────────
$desktop = [Environment]::GetFolderPath('Desktop')
$lnk = Join-Path $desktop "$ShortcutName.lnk"
$shell = New-Object -ComObject WScript.Shell
$s = $shell.CreateShortcut($lnk)
$s.TargetPath = $browser
$s.Arguments = "--kiosk-printing --user-data-dir=`"$ProfileDir`" --app=$AppUrl"
$s.WorkingDirectory = Split-Path $browser
$s.IconLocation = "$browser,0"
$s.Description = 'MargoLine - etykiety drukowane od razu na drukarkę domyślną (bez okna druku)'
$s.Save()
Write-Host "Utworzono skrót: $lnk" -ForegroundColor Green
Write-Host ''
Write-Host 'Dalej: otwórz MargoLine TYM skrótem, zaloguj się i wydrukuj etykietę testową.'
Write-Host 'Zwykła przeglądarka dalej pokazuje okno druku - to normalne.'
