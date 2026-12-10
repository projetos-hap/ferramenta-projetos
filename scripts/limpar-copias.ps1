# Mantem as 4 copias mais recentes de cada tipo; as mais antigas vao para a Lixeira.
# So mexe em arquivos de backup com data no nome. Registro, instrucoes e outros ficam.
# Autorizado em 07/12/2026. Rodado pela tarefa agendada do Claude (sextas).
#   -SomenteListar  mostra o que sairia, sem apagar.
# Sem acentos de proposito: o PowerShell do Windows le este arquivo como ANSI.
param([switch]$SomenteListar)

$guardar = 4
$projeto = Split-Path $PSScriptRoot -Parent
$backups = Join-Path (Split-Path $projeto -Parent) 'Backups do Portal de Projetos'
if (-not (Test-Path -LiteralPath $backups)) { Write-Host 'Pasta das copias nao encontrada.'; exit 1 }
Add-Type -AssemblyName Microsoft.VisualBasic

$tipos = @(
  @{ nome = 'portal-projetos'; fim = 'bundle' },
  @{ nome = 'portal-demandas'; fim = 'bundle' },
  @{ nome = 'consulta-agendas'; fim = 'bundle' },
  @{ nome = 'assinaturas'; fim = 'bundle' },
  @{ nome = 'dados-ferramentas'; fim = 'json[.]gz' },
  @{ nome = 'memoria-do-claude'; fim = 'zip' }
)
$saem = @()
foreach ($tipo in $tipos) {
  $padrao = '^' + $tipo.nome + '-[0-9]{4}-[0-9]{2}-[0-9]{2}[.]' + $tipo.fim + '$'
  # a data no nome (AAAA-MM-DD) ordena as copias; as primeiras $guardar ficam
  $saem += @(Get-ChildItem -LiteralPath $backups -File | Where-Object { $_.Name -match $padrao } |
    Sort-Object Name -Descending | Select-Object -Skip $guardar)
}
# desde 10/12/2026 a copia dos dados fica fora da Area de Trabalho (que tem link publico)
$dados = Join-Path (Split-Path (Split-Path $projeto -Parent) -Parent) 'Backups de Dados'
if (Test-Path -LiteralPath $dados) {
  $saem += @(Get-ChildItem -LiteralPath $dados -File |
    Where-Object { $_.Name -match '^dados-ferramentas-[0-9]{4}-[0-9]{2}-[0-9]{2}[.]json[.]gz$' } |
    Sort-Object Name -Descending | Select-Object -Skip $guardar)
}

if ($saem.Count -eq 0) { Write-Host 'Nada para limpar.'; exit 0 }
foreach ($arquivo in $saem) {
  if ($SomenteListar) { Write-Host ('sairia: ' + $arquivo.Name); continue }
  [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($arquivo.FullName, 'OnlyErrorDialogs', 'SendToRecycleBin')
  Write-Host ('para a Lixeira: ' + $arquivo.Name)
}
exit 0
