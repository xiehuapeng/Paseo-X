@echo off
python -B -X utf8 "%~dp0tools\manage.py" %*
exit /b %errorlevel%
