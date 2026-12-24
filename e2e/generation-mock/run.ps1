# Runs the Generation mock end-to-end test: real extension in a visible Chrome, mock QTS server,
# fake ChatGPT. Mock data only; never touches the live site or database.
#   .\e2e\generation-mock\run.ps1                 all jobs
#   .\e2e\generation-mock\run.ps1 -Only j03,j04   chosen jobs
#   .\e2e\generation-mock\run.ps1 -KeepOpen       leave Chrome open afterwards
#   .\e2e\generation-mock\run.ps1 -RealChatGpt   use the real chatgpt.com (sign in once in the test Chrome)
param([string]$Only = "", [switch]$RealChatGpt, [switch]$KeepOpen, [switch]$Headless, [switch]$Trace, [int]$TimeoutMinutes = 25, [int]$CoverChars = 0, [int]$Chromes = 1, [string]$LiveData = "", [switch]$FindFolder, [string]$ChatGptUrl = "")
$repo = Resolve-Path "$PSScriptRoot\..\.."
$env:Path = "C:\Program Files\nodejs;" + $env:Path
# A dummy address: the mock never connects to a database. Only set for this process.
$env:DATABASE_URL = "postgres://mock:mock@127.0.0.1:1/mock"
$env:NODE_OPTIONS = "--conditions=react-server"
$env:GEN_ONLY = $Only
$env:GEN_TIMEOUT_MS = [string]($TimeoutMinutes * 60000)
$env:GEN_KEEP_OPEN = $(if ($KeepOpen) { "1" } else { "" })
$env:GEN_HEADLESS = $(if ($Headless) { "1" } else { "" })
$env:GEN_TRACE = $(if ($Trace) { "1" } else { "" })
$env:GEN_REAL_CHATGPT = $(if ($RealChatGpt) { "1" } else { "" })
$env:GEN_COVER_CHARS = $(if ($CoverChars) { [string]$CoverChars } else { "" })
$env:GEN_CHROMES = [string]$Chromes
$env:GEN_LIVE_DATA = $LiveData
$env:GEN_CHATGPT_URL = $ChatGptUrl
$env:GEN_FIND_FOLDER = $(if ($FindFolder) { "1" } else { "" })
Push-Location $repo
try { node --require ./scripts/node-user-shim.cjs ./node_modules/tsx/dist/cli.mjs "$PSScriptRoot\gen-e2e.mts" }
finally { Pop-Location }
