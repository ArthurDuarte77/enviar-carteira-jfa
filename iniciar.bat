@echo off
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [ERRO] Node.js nao encontrado. Instale o Node.js LTS em https://nodejs.org/
  pause
  exit /b 1
)

if not exist "node_modules\" (
  echo Instalando dependencias pela primeira vez...
  call npm.cmd install --omit=dev
  if errorlevel 1 (
    echo [ERRO] Falha ao instalar dependencias.
    pause
    exit /b 1
  )
)

if not exist ".env" (
  if exist ".env.example" (
    copy ".env.example" ".env" >nul
    echo Arquivo .env criado a partir de .env.example.
    echo Lembre-se de preencher suas credenciais no .env ou na aba Configuracoes do site.
  )
)

echo Iniciando Carteira de Representantes...
node server.js
if errorlevel 1 (
  echo [ERRO] O servidor encerrou com erro.
  pause
)
