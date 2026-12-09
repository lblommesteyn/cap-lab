@echo off
rem Daily Cap Lab data refresh (Task Scheduler: cap-lab-daily-refresh)
cd /d C:\Users\LukeB\dev\cap-lab
set PYTHONUTF8=1
git pull -q --rebase
C:\Users\LukeB\AppData\Local\Programs\Python\Python312\python.exe tools\daily_refresh.py %*
