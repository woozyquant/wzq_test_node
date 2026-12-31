@echo off
echo %USERNAME% pull from Gitee.com ----------------
echo.
set PATH=%PATH%;C:\Program Files\Git\cmd
IF EXIST D:\Works\working\Proj2023\njy_projects (
	cd /d D:\Works\working\Proj2023\njy_projects
) ELSE (
	cd /d D:\Works\working\Proj2023\njy_projects
)
git status | find /i "nothing to commit"
IF %errorlevel% NEQ 0 (
	echo Some local files have been modified! Don't pull.
	goto exit
)
echo.
echo Git pull njy_Projects?[y/n]
set /p yn=
echo %yn%
IF NOT "%yn%"=="y" goto exit
git pull
:exit
PAUSE