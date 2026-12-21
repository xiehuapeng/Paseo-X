@echo off
setlocal
if "%~1"=="" goto first
python -B -X utf8 "%~dp0tools\portable.py" %*
exit /b %errorlevel%
:first
python -B -X utf8 "%~dp0tools\portable.py" install --bootstrap
pause
