@echo off
set PATH=%PATH%;C:\Program Files\Git\cmd
set yourname="Test"
git status
echo.
echo Git push wzq_test_node?[y/n]
set /p yn=
echo %yn%
IF NOT "%yn%"=="y" goto exit
git add .
git commit -m "%yourname% %date%-%time%"
git push
:exit
PAUSE