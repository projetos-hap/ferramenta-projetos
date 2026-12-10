# Backup semanal do Portal de Projetos.
# 1) Se houver algo sem commit, faz o commit (nada se perde entre uma semana e outra).
# 2) Gera uma copia completa do historico (git bundle) na pasta
#    "Backups do Portal de Projetos", ao lado da pasta do projeto.
# 3) Anota o resultado em "registro-dos-backups.txt" na mesma pasta.
# Faz o mesmo (commit + copia) com o portal "Acompanhe suas Demandas".
# Os DADOS cadastrados nao saem daqui: sao copiados pela tarefa agendada do Claude
# com exportar-dados.cjs (o login do Cloudflare so existe dentro do aplicativo).
# Com -Instalar, tambem cadastra a rotina no Agendador de Tarefas do Windows
# (toda sexta, 17h; se o computador estiver desligado, roda quando ligar).
#
# Restaurar uma copia:  git clone "portal-projetos-AAAA-MM-DD.bundle" pasta-nova
#
# Sem acentos de proposito: o PowerShell do Windows le este arquivo como ANSI.
param([switch]$Instalar)

$ErrorActionPreference = 'Continue'
$projeto = Split-Path $PSScriptRoot -Parent
$backups = Join-Path (Split-Path $projeto -Parent) 'Backups do Portal de Projetos'
New-Item -ItemType Directory -Force -Path $backups | Out-Null
$registro = Join-Path $backups 'registro-dos-backups.txt'
function Anotar($texto) { Add-Content -Path $registro -Value ('{0:dd/MM/yyyy HH:mm}  {1}' -f (Get-Date), $texto) }

$git = (Get-Command git -ErrorAction SilentlyContinue).Source
if (-not $git) {
  foreach ($caminho in @("$env:ProgramFiles\Git\cmd\git.exe", "$env:LOCALAPPDATA\Programs\Git\cmd\git.exe")) {
    if (Test-Path $caminho) { $git = $caminho; break }
  }
}
if (-not $git) { Anotar 'ERRO: o Git nao foi encontrado neste computador.'; Write-Host 'ERRO: o Git nao foi encontrado.'; exit 1 }

if ($Instalar) {
  try {
    $acao = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}"' -f $PSCommandPath)
    $quando = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Friday -At '17:00'
    $ajustes = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName 'Backup semanal - Portal de Projetos' -Action $acao -Trigger $quando -Settings $ajustes `
      -Description 'Commit e copia de seguranca do codigo do Portal de Projetos.' -Force -ErrorAction Stop | Out-Null
    Anotar 'Rotina semanal ativada (sextas, 17h).'
    Write-Host 'Rotina semanal ativada (sextas, 17h).'
  } catch {
    Anotar ('ERRO ao ativar a rotina: ' + $_.Exception.Message)
    Write-Host ('ERRO ao ativar a rotina: ' + $_.Exception.Message)
    exit 1
  }
}

Set-Location $projeto
$pendentes = @(& $git status --porcelain 2>$null)
if ($pendentes.Count -gt 0) {
  & $git add -A 2>$null
  & $git -c user.name='Sheila Darcia Diogenes de Freitas' -c user.email='sheila.diogenes@hapvida.com.br' commit -q -m ('Backup semanal automatico - {0:dd/MM/yyyy}' -f (Get-Date)) 2>$null
  if ($LASTEXITCODE -ne 0) { Anotar 'ERRO: o commit nao foi feito.'; Write-Host 'ERRO: o commit nao foi feito.'; exit 1 }
  Anotar ('Commit feito com {0} arquivo(s) alterado(s).' -f $pendentes.Count)
} else {
  Anotar 'Nada novo para commit; o codigo ja estava todo salvo.'
}

$arquivo = Join-Path $backups ('portal-projetos-{0:yyyy-MM-dd}.bundle' -f (Get-Date))
& $git bundle create $arquivo --all 2>$null
if ($LASTEXITCODE -ne 0) { Anotar 'ERRO: a copia de seguranca nao foi gerada.'; Write-Host 'ERRO: a copia nao foi gerada.'; exit 1 }
& $git bundle verify $arquivo 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) { Anotar 'ERRO: a copia gerada nao passou na conferencia.'; Write-Host 'ERRO: a copia nao passou na conferencia.'; exit 1 }
Anotar ('Copia gerada e conferida: ' + (Split-Path $arquivo -Leaf))
Write-Host ('Copia gerada e conferida: ' + (Split-Path $arquivo -Leaf))

# Portal "Acompanhe suas Demandas": pasta separada, com historico proprio.
# Um erro aqui e anotado e nao impede o restante do backup.
$portal = Join-Path $env:USERPROFILE 'Documents\Codex\acompanhe-demandas'
if (Test-Path (Join-Path $portal '.git')) {
  # a pagina e montada a partir de dois arquivos que ficam fora da pasta: guarda uma copia junto
  $origem = Join-Path $env:USERPROFILE 'Documents\Codex\propostas\portal-area-negocio'
  $copia = Join-Path $portal 'origem-da-pagina'
  New-Item -ItemType Directory -Force -Path $copia | Out-Null
  foreach ($nome in @('index.html', 'hapvida-flor.png')) {
    $fonte = Join-Path $origem $nome
    if (Test-Path $fonte) { Copy-Item -LiteralPath $fonte -Destination $copia -Force }
    else { Anotar ('AVISO (portal de demandas): nao encontrei ' + $nome) }
  }
  Set-Location $portal
  $pendentes = @(& $git status --porcelain 2>$null)
  if ($pendentes.Count -gt 0) {
    & $git add -A 2>$null
    & $git -c user.name='Sheila Darcia Diogenes de Freitas' -c user.email='sheila.diogenes@hapvida.com.br' commit -q -m ('Backup semanal automatico - {0:dd/MM/yyyy}' -f (Get-Date)) 2>$null
    if ($LASTEXITCODE -eq 0) { Anotar ('Portal de demandas: commit feito com {0} arquivo(s).' -f $pendentes.Count) }
    else { Anotar 'ERRO (portal de demandas): o commit nao foi feito.' }
  } else {
    Anotar 'Portal de demandas: nada novo para commit.'
  }
  $arquivoPortal = Join-Path $backups ('portal-demandas-{0:yyyy-MM-dd}.bundle' -f (Get-Date))
  & $git bundle create $arquivoPortal --all 2>$null
  $ok = ($LASTEXITCODE -eq 0)
  if ($ok) { & $git bundle verify $arquivoPortal 2>$null | Out-Null; $ok = ($LASTEXITCODE -eq 0) }
  if ($ok) { Anotar ('Copia gerada e conferida: ' + (Split-Path $arquivoPortal -Leaf)) }
  else { Anotar 'ERRO (portal de demandas): a copia nao foi gerada.' }
} else {
  Anotar 'AVISO: historico do portal de demandas nao encontrado.'
}

# Consulta de Agendas e plataforma de assinaturas: so o CODIGO (commit + copia).
# Chaves e senhas ficam fora pelo .gitignore de cada pasta.
foreach ($par in @(@('consulta-agendas', 'consulta-agendas'), @('plataforma-assinaturas', 'assinaturas'))) {
  $pasta = Join-Path $env:USERPROFILE ('Documents\Codex\' + $par[0])
  if (-not (Test-Path (Join-Path $pasta '.git'))) { Anotar ('AVISO: historico nao encontrado: ' + $par[0]); continue }
  Set-Location $pasta
  $pendentes = @(& $git status --porcelain 2>$null)
  if ($pendentes.Count -gt 0) {
    & $git add -A 2>$null
    & $git -c user.name='Sheila Darcia Diogenes de Freitas' -c user.email='sheila.diogenes@hapvida.com.br' commit -q -m ('Backup semanal automatico - {0:dd/MM/yyyy}' -f (Get-Date)) 2>$null
    if ($LASTEXITCODE -eq 0) { Anotar ('{0}: commit feito com {1} arquivo(s).' -f $par[0], $pendentes.Count) }
    else { Anotar ('ERRO (' + $par[0] + '): o commit nao foi feito.') }
  }
  $copiaCodigo = Join-Path $backups ('{0}-{1:yyyy-MM-dd}.bundle' -f $par[1], (Get-Date))
  & $git bundle create $copiaCodigo --all 2>$null
  $ok = ($LASTEXITCODE -eq 0)
  if ($ok) { & $git bundle verify $copiaCodigo 2>$null | Out-Null; $ok = ($LASTEXITCODE -eq 0) }
  if ($ok) { Anotar ('Copia gerada e conferida: ' + (Split-Path $copiaCodigo -Leaf)) }
  else { Anotar ('ERRO (' + $par[0] + '): a copia nao foi gerada.') }
}

# Memoria do Claude (as anotacoes que ele le no comeco de cada conversa).
# Fica fora do projeto e fora do OneDrive; sem esta copia, o contexto se perde junto com o computador.
$memoria = Join-Path $env:USERPROFILE '.claude\projects\C--Users-sheila-diogenes-Documents-Codex\memory'
if (Test-Path $memoria) {
  $zipMemoria = Join-Path $backups ('memoria-do-claude-{0:yyyy-MM-dd}.zip' -f (Get-Date))
  try {
    Compress-Archive -Path (Join-Path $memoria '*') -DestinationPath $zipMemoria -Force -ErrorAction Stop
    Anotar ('Memoria do Claude copiada: ' + (Split-Path $zipMemoria -Leaf))
  } catch {
    Anotar ('AVISO: a memoria do Claude nao foi copiada: ' + $_.Exception.Message)
  }
} else {
  Anotar 'AVISO: pasta de memoria do Claude nao encontrada.'
}
exit 0
