param(
  [Parameter(Mandatory = $true)]
  [ValidateSet("Qwen3.5-2B", "Qwen3-VL-8B-Instruct", "Qwen4-35B-A3B")]
  [string]$Model,

  [Parameter(Mandatory = $true)]
  [double]$Temperature,

  [int]$MaxTurns = 20,
  [int]$PauseSeconds = 65,
  [string]$StopFile = "C:\code\animatica-briefs\card-stop.txt",
  [string]$CardTurn = "C:\code\animatica-briefs\card-turn.mjs",
  [string]$StateDir = "",
  [string]$HashCache = "",
  [string]$LlamaBin = "",
  [string]$BaseUrl = "",
  [double]$BudgetMinutes = 12,
  [int]$MaxTasks = 0,
  [string]$Only = "",
  [string]$Ways = "",
  [string]$NCpuMoe = "",
  [string]$ModelPath = "",
  [string]$MmprojPath = "",
  [string]$ExtraModelPaths = ""
)

$ErrorActionPreference = "Stop"

$RealCardTurn = "C:\code\animatica-briefs\card-turn.mjs"
$ExpectedCardTurnHash = "75BA45BCDA4FAC75CAFE3EC07891719D3669D6547227BA448CB64B5E58D23AC1"
if ($CardTurn -eq $RealCardTurn) {
  $ActualCardTurnHash = (Get-FileHash -Path $CardTurn -Algorithm SHA256).Hash
  if ($ActualCardTurnHash -ne $ExpectedCardTurnHash) {
    throw "card-turn.mjs SHA-256 mismatch: got $ActualCardTurnHash, expected $ExpectedCardTurnHash"
  }
}

$MotionDir = $PSScriptRoot
$DistCli = Join-Path $MotionDir "dist\cli.js"
if (-not $StateDir) {
  $StateDir = Join-Path $MotionDir "runs\fixed\$Model"
}
if (-not $HashCache) {
  $HashCache = Join-Path $MotionDir "runs\warmup\model-hashes.json"
}

$ModelCatalog = @{
  "Qwen3.5-2B" = @{
    Path = "C:\code\animatica-models\unsloth\Qwen3.5-2B-GGUF\Qwen3.5-2B-Q4_K_M.gguf"
    Mmproj = "C:\code\animatica-models\unsloth\Qwen3.5-2B-GGUF\mmproj-F16.gguf"
    Extra = ""
  }
  "Qwen3-VL-8B-Instruct" = @{
    Path = "C:\code\animatica-models\Qwen\Qwen3-VL-8B-Instruct-GGUF\Qwen3VL-8B-Instruct-Q4_K_M.gguf"
    Mmproj = "C:\code\animatica-models\Qwen\Qwen3-VL-8B-Instruct-GGUF\mmproj-Qwen3VL-8B-Instruct-F16.gguf"
    Extra = ""
  }
  "Qwen4-35B-A3B" = @{
    Path = "C:\code\animatica-models\unsloth\Qwen4-35B-A3B-GGUF\UD-IQ4_XS\Qwen4-35B-A3B-UD-IQ4_XS-00001-of-00002.gguf"
    Mmproj = "C:\code\animatica-models\unsloth\Qwen4-35B-A3B-GGUF\mmproj-F16.gguf"
    Extra = "C:\code\animatica-models\unsloth\Qwen4-35B-A3B-GGUF\UD-IQ4_XS\Qwen4-35B-A3B-UD-IQ4_XS-00002-of-00002.gguf"
  }
}

$Selected = $ModelCatalog[$Model]
$ResolvedModelPath = if ($ModelPath) { $ModelPath } else { $Selected.Path }
$ResolvedMmprojPath = if ($MmprojPath) { $MmprojPath } else { $Selected.Mmproj }
$ResolvedExtraPaths = if ($ExtraModelPaths) { $ExtraModelPaths } else { $Selected.Extra }

$Owner = "Animatica foundation 10, fixed $Model"

for ($turn = 1; $turn -le $MaxTurns; $turn++) {
  Write-Host "=== Fixed run turn $turn/$MaxTurns for $Model (temp=$Temperature) ==="

  $cliArgs = @(
    $DistCli,
    "--provider", "llama",
    "--start-server",
    "--model", $Model,
    "--model-path", $ResolvedModelPath,
    "--mmproj-path", $ResolvedMmprojPath
  )
  if ($ResolvedExtraPaths) {
    $cliArgs += @("--extra-model-paths", $ResolvedExtraPaths)
  }
  $cliArgs += @(
    "--temperature", "$Temperature",
    "--hash-cache", $HashCache,
    "--state-dir", $StateDir,
    "--budget-minutes", "$BudgetMinutes",
    "--stop-file", $StopFile
  )
  if ($LlamaBin) {
    $cliArgs += @("--llama-bin", $LlamaBin)
  }
  if ($BaseUrl) {
    $cliArgs += @("--base-url", $BaseUrl)
  }
  if ($MaxTasks -gt 0) {
    $cliArgs += @("--max-tasks", "$MaxTasks")
  }
  if ($Only) {
    $cliArgs += @("--only", $Only)
  }
  if ($Ways) {
    $cliArgs += @("--ways", $Ways)
  }
  if ($NCpuMoe) {
    $cliArgs += @("--n-cpu-moe", $NCpuMoe)
  }

  $turnLines = @()
  & node $CardTurn $Owner 15 30 -- node @cliArgs | ForEach-Object {
    $turnLines += $_
    Write-Host $_
  }
  $exitCode = $LASTEXITCODE

  if ($exitCode -eq 5) {
    Write-Host "stopped: the card is asked for"
    exit 5
  }
  if ($exitCode -ne 0) {
    throw "Fixed run turn $turn failed with exit code $exitCode"
  }

  $summary = $null
  for ($i = $turnLines.Count - 1; $i -ge 0; $i--) {
    $line = "$($turnLines[$i])".Trim()
    if ($line.StartsWith("{") -and $line.Contains("stoppedByBudget")) {
      $summary = $line | ConvertFrom-Json
      break
    }
  }
  if ($null -eq $summary) {
    throw "Fixed run turn $turn did not print a summary JSON line"
  }

  if (-not $summary.stoppedByBudget) {
    Write-Host "Fixed run complete for $Model (temp=$Temperature). Total completed: $($summary.totalCompleted). State dir: $StateDir"
    exit 0
  }

  Write-Host "Turn $turn finished with stoppedByBudget=true (completedNow=$($summary.completedNow), totalCompleted=$($summary.totalCompleted))."
  if ($turn -lt $MaxTurns -and $PauseSeconds -gt 0) {
    Start-Sleep -Seconds $PauseSeconds
  }
}

Write-Host "Reached MaxTurns ($MaxTurns) for $Model (temp=$Temperature)."
exit 0
