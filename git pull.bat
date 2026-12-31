@echo off
echo %USERNAME% pull from Gihub.com ----------------
echo.
set PATH=%PATH%;C:\Program Files\Git\cmd
git status | find /i "nothing to commit"
IF %errorlevel% NEQ 0 (
	echo Some local files have been modified! Don't pull.
	goto exit
)
echo.
echo Git pull wzq_test_node?[y/n]
set /p yn=
echo %yn%
IF NOT "%yn%"=="y" goto exit
git pull
:exit
PAUSE