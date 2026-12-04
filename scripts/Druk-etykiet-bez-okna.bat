@echo off
title MargoLine - druk etykiet bez okna
color 0B
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0druk-etykiet-bez-okna.ps1"
echo.
echo Nacisnij dowolny klawisz, zeby zamknac to okno.
pause >nul
