$ErrorActionPreference = 'Stop'

# F1 PULSE one-click launcher.
# Place this file beside the backend and frontend folders.
$projectRoot = $PSScriptRoot
$backendDir = Join-Path $projectRoot 'backend'
$frontendDir = Join-Path $projectRoot 'frontend'
$backendPython = Join-Path $backendDir 'venv\Scripts\python.exe'
$backendUrl = 'http://127.0.0.1:8000/'
$frontendUrl = 'http://127.0.0.1:5501/index.html'

function Test-F1PulseBackend {
    try {
        $response = Invoke-WebRequest -Uri $backendUrl -UseBasicParsing -TimeoutSec 2
        return ($response.StatusCode -eq 200 -and $response.Content -match 'F1 PULSE API')
    } catch {
        return $false
    }
}

function Test-F1PulseFrontend {
    try {
        $response = Invoke-WebRequest -Uri $frontendUrl -UseBasicParsing -TimeoutSec 2
        return ($response.StatusCode -eq 200 -and $response.Content -match '<html')
    } catch {
        return $false
    }
}

try {
    if (-not (Test-Path (Join-Path $frontendDir 'index.html'))) {
        throw "Could not find frontend/index.html. Place this launcher in the main F1 PULSE project folder, beside backend and frontend."
    }

    $pythonLauncher = Get-Command 'py.exe' -ErrorAction SilentlyContinue
    if ($pythonLauncher) {
        $systemPython = $pythonLauncher.Source
    } else {
        $pythonLauncher = Get-Command 'python.exe' -ErrorAction SilentlyContinue
        if (-not $pythonLauncher) {
            throw 'Python is not installed or not available in PATH. Install Python 3.12+ first.'
        }
        $systemPython = $pythonLauncher.Source
    }

    if (-not (Test-Path $backendPython)) {
        Write-Host 'Creating backend virtual environment...' -ForegroundColor Cyan
        & $systemPython -m venv (Join-Path $backendDir 'venv')
        if ($LASTEXITCODE -ne 0) { throw 'Failed to create backend virtual environment.' }
        Write-Host 'Installing backend dependencies...' -ForegroundColor Cyan
        & $backendPython -m pip install -r (Join-Path $backendDir 'requirements.txt')
        if ($LASTEXITCODE -ne 0) { throw 'Failed to install backend requirements.' }
    }

    $backendEnv = Join-Path $backendDir '.env'
    $backendEnvExample = Join-Path $backendDir '.env.example'
    if (-not (Test-Path $backendEnv) -and (Test-Path $backendEnvExample)) {
        Copy-Item $backendEnvExample $backendEnv
        Write-Host 'Created backend/.env from backend/.env.example.' -ForegroundColor Green
    }

    # Start the FastAPI backend only if this F1 PULSE backend is not already responding.
    if (-not (Test-F1PulseBackend)) {
        Write-Host 'Starting F1 PULSE backend...' -ForegroundColor Cyan
        Start-Process -FilePath $backendPython `
            -ArgumentList @('-m', 'uvicorn', 'main:app', '--reload', '--host', '127.0.0.1', '--port', '8000') `
            -WorkingDirectory $backendDir `
            -WindowStyle Minimized
    } else {
        Write-Host 'F1 PULSE backend is already running.' -ForegroundColor Green
    }

    # Start the static frontend only if the expected page is not already being served.
    if (-not (Test-F1PulseFrontend)) {
        $pythonLauncher = Get-Command 'py.exe' -ErrorAction SilentlyContinue
        if ($pythonLauncher) {
            $frontendPython = $pythonLauncher.Source
        } else {
            $pythonLauncher = Get-Command 'python.exe' -ErrorAction SilentlyContinue
            if (-not $pythonLauncher) {
                throw 'Python launcher not found. Install Python or make sure py.exe is available in PATH.'
            }
            $frontendPython = $pythonLauncher.Source
        }

        Write-Host 'Starting F1 PULSE frontend...' -ForegroundColor Cyan
        Start-Process -FilePath $frontendPython `
            -ArgumentList @('-m', 'http.server', '5501', '--bind', '127.0.0.1') `
            -WorkingDirectory $frontendDir `
            -WindowStyle Minimized
    } else {
        Write-Host 'F1 PULSE frontend is already running.' -ForegroundColor Green
    }

    # Wait until both local services respond before opening the website.
    Write-Host 'Waiting for F1 PULSE to become ready...' -ForegroundColor Yellow
    $deadline = (Get-Date).AddSeconds(40)
    $backendReady = $false
    $frontendReady = $false

    do {
        $backendReady = Test-F1PulseBackend
        $frontendReady = Test-F1PulseFrontend

        if ($backendReady -and $frontendReady) {
            break
        }
        Start-Sleep -Milliseconds 700
    } while ((Get-Date) -lt $deadline)

    if (-not $backendReady) {
        throw 'Backend did not become ready within 40 seconds. Check the minimized F1 PULSE backend window for errors.'
    }
    if (-not $frontendReady) {
        throw 'Frontend did not become ready within 40 seconds. Check the minimized F1 PULSE frontend window for errors.'
    }

    Write-Host 'F1 PULSE is ready. Opening your browser...' -ForegroundColor Green
    Start-Process $frontendUrl
} catch {
    Write-Host ''
    Write-Host "F1 PULSE could not start: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host 'The backend/frontend console windows are minimized; check them for detailed errors.' -ForegroundColor Yellow
    Read-Host 'Press Enter to close this launcher'
    exit 1
}
