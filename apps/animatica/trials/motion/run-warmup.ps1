param(
  [string]$CardTurn = "C:\code\animatica-briefs\card-turn.mjs",
  [int]$PauseSeconds = 65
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
$RunsDir = Join-Path $MotionDir "runs\warmup"
$HashCache = Join-Path $RunsDir "model-hashes.json"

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
  Write-Host "=== Warm-up piece $piece ($($m.Id): load, metrics, 0.2 vs 0.7, change, joints, pair) ==="
  node $CardTurn "Animatica foundation 10, warmup piece $piece" 15 30 -- node $DistWarmup --model $m.Id --model-path $m.Path --mmproj-path $m.Mmproj --state-dir $modelState
  if ($LASTEXITCODE -ne 0) {
    throw "Warm-up piece $piece failed with exit code $LASTEXITCODE"
  }
  $piece++
  if ($PauseSeconds -gt 0) { Start-Sleep -Seconds $PauseSeconds }

  $coldState = Join-Path $RunsDir "$($m.Id)-cold"
  Write-Host "=== Warm-up piece $piece ($($m.Id): cold benchmark both directions) ==="
  $extraArg = if ($m.Extra) { @("--extra-model-paths", $m.Extra) } else { @() }
  node $CardTurn "Animatica foundation 10, warmup piece $piece" 15 30 -- node $DistCli --provider llama --model $m.Id --model-path $m.Path --mmproj-path $m.Mmproj @extraArg --hash-cache $HashCache --cold-benchmark --warmup-only --state-dir $coldState
  if ($LASTEXITCODE -ne 0) {
    throw "Warm-up piece $piece failed with exit code $LASTEXITCODE"
  }
  $piece++
  if ($m.Id -ne "Qwen4-35B-A3B" -and $PauseSeconds -gt 0) {
    Start-Sleep -Seconds $PauseSeconds
  }
}

Write-Host "Warm-up complete. Reports saved under $RunsDir"
