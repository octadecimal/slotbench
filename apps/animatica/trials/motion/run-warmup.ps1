param(
  [string]$CardTurn = "C:\code\animatica-briefs\card-turn.mjs",
  [int]$PauseSeconds = 65,
  [int[]]$Pieces = @(1, 2, 3, 4, 5, 6),
  [string]$StopFile = "C:\code\animatica-briefs\card-stop.txt",
  [switch]$Force,
  [switch]$SkipPreflight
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
$DistWarmup = Join-Path $MotionDir "dist\warmup.js"
$DistCli = Join-Path $MotionDir "dist\cli.js"
$RunsDir = Join-Path $MotionDir "runs\warmup-2"
$HashCache = Join-Path $MotionDir "runs\warmup\model-hashes.json"

if (-not $SkipPreflight) {
  Write-Host "=== Running preflight check for all 6 warm-up pieces ==="
  node $DistCli --preflight-warmup --hash-cache $HashCache --state-dir $RunsDir
  if ($LASTEXITCODE -ne 0) {
    throw "Preflight check failed with exit code $LASTEXITCODE"
  }
}

$Models = @(
  @{
    Id = "Qwen3.5-2B"
    Path = "C:\code\animatica-models\unsloth\Qwen3.5-2B-GGUF\Qwen3.5-2B-Q4_K_M.gguf"
    Mmproj = "C:\code\animatica-models\unsloth\Qwen3.5-2B-GGUF\mmproj-F16.gguf"
    Extra = ""
  },
  @{
    Id = "Qwen3-VL-8B-Instruct"
    Path = "C:\code\animatica-models\Qwen\Qwen3-VL-8B-Instruct-GGUF\Qwen3VL-8B-Instruct-Q4_K_M.gguf"
    Mmproj = "C:\code\animatica-models\Qwen\Qwen3-VL-8B-Instruct-GGUF\mmproj-Qwen3VL-8B-Instruct-F16.gguf"
    Extra = ""
  },
  @{
    Id = "Qwen4-35B-A3B"
    Path = "C:\code\animatica-models\unsloth\Qwen4-35B-A3B-GGUF\UD-IQ4_XS\Qwen4-35B-A3B-UD-IQ4_XS-00001-of-00002.gguf"
    Mmproj = "C:\code\animatica-models\unsloth\Qwen4-35B-A3B-GGUF\mmproj-F16.gguf"
    Extra = "C:\code\animatica-models\unsloth\Qwen4-35B-A3B-GGUF\UD-IQ4_XS\Qwen4-35B-A3B-UD-IQ4_XS-00002-of-00002.gguf"
  }
)

$piece = 1
foreach ($m in $Models) {
  $modelState = Join-Path $RunsDir $m.Id
  $warmupReport = Join-Path $modelState "warmup-report.json"
  if ($Pieces -contains $piece) {
    if (-not $Force -and (Test-Path $warmupReport)) {
      Write-Host "=== Skipping warm-up piece $piece ($($m.Id)): $warmupReport already exists ==="
    } else {
      Write-Host "=== Warm-up piece $piece ($($m.Id): load, metrics, 0.2 vs 0.7, change, joints, pair) ==="
      node $CardTurn "Animatica foundation 10, warmup piece $piece" 15 30 -- node $DistWarmup --model $m.Id --model-path $m.Path --mmproj-path $m.Mmproj --stop-file $StopFile --state-dir $modelState
      if ($LASTEXITCODE -eq 5) {
        Write-Host "stopped: the card is asked for"
        exit 5
      }
      if ($LASTEXITCODE -ne 0) {
        throw "Warm-up piece $piece failed with exit code $LASTEXITCODE"
      }
      if ($PauseSeconds -gt 0) { Start-Sleep -Seconds $PauseSeconds }
    }
  }
  $piece++

  $coldState = Join-Path $RunsDir "$($m.Id)-cold"
  $coldReport = Join-Path $coldState "cold-benchmark.json"
  if ($Pieces -contains $piece) {
    if (-not $Force -and (Test-Path $coldReport)) {
      Write-Host "=== Skipping warm-up piece $piece ($($m.Id)): $coldReport already exists ==="
    } else {
      Write-Host "=== Warm-up piece $piece ($($m.Id): cold benchmark both directions) ==="
      $extraArg = if ($m.Extra) { @("--extra-model-paths", $m.Extra) } else { @() }
      node $CardTurn "Animatica foundation 10, warmup piece $piece" 15 30 -- node $DistCli --provider llama --model $m.Id --model-path $m.Path --mmproj-path $m.Mmproj @extraArg --hash-cache $HashCache --cold-benchmark --warmup-only --stop-file $StopFile --state-dir $coldState
      if ($LASTEXITCODE -eq 5) {
        Write-Host "stopped: the card is asked for"
        exit 5
      }
      if ($LASTEXITCODE -ne 0) {
        throw "Warm-up piece $piece failed with exit code $LASTEXITCODE"
      }
      if ($m.Id -ne "Qwen4-35B-A3B" -and $PauseSeconds -gt 0) {
        Start-Sleep -Seconds $PauseSeconds
      }
    }
  }
  $piece++
}

Write-Host "Warm-up complete. Reports saved under $RunsDir"
