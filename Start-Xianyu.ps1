#requires -Version 5.1
<#
.SYNOPSIS
    启动已完成源码部署的闲鱼自动回复系统（含推广返佣）。

.EXAMPLE
    .\Start-Xianyu.ps1
    将脚本放在 xianyu-auto-reply 源码根目录运行。

.EXAMPLE
    .\Start-Xianyu.ps1 -SingleWindow
    在当前控制台显示所有服务日志，按 Ctrl+C 结束本次启动的服务。

.EXAMPLE
    .\Start-Xianyu.ps1 -ProjectRoot 'K:\workspace\idea_space\xianyu-auto-reply' -RedisDir 'K:\workspace\Redis-8.10.3-Windows-x64-cygwin'

.NOTES
    MySQL 应事先启动。脚本会复用已有 Redis，或启动本地 Redis。
    首次同步或 pyproject.toml 变更时，启动前会在对应的 .venv 中安装 Python 依赖。
    两个前端的依赖缺失或与锁文件不一致时，启动前会执行 npm ci。
    -RedisConfig 可指定 Redis 安装目录内的配置文件名，或 Windows 绝对路径。
    默认等待 Backend-Web 就绪最多 300 秒，其他服务 120 秒。
    指定 -StartupTimeoutSeconds 时，该值用于所有服务。
    默认在各服务的日志控制台按 Ctrl+C 停止对应服务。
    -SingleWindow 模式下，Ctrl+C 会停止本次启动的服务及其子进程。
#>
[CmdletBinding()]
param(
    [string]$ProjectRoot,
    [string]$RedisDir = 'K:\workspace\Redis-8.10.3-Windows-x64-cygwin',
    [string]$RedisConfig = 'redis.conf',
    [ValidateRange(1, 3600)]
    [int]$StartupTimeoutSeconds = 120,
    [switch]$SingleWindow
)

$ErrorActionPreference = 'Stop'
# Windows PowerShell 5.1 的 -File 调用可能在 $PSScriptRoot 初始化前绑定参数。
if ([string]::IsNullOrWhiteSpace($ProjectRoot)) {
    $ProjectRoot = $PSScriptRoot
}
$windowsPowerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'

function Test-TcpPort {
    param([string]$ComputerName, [int]$Port)

    $client = [Net.Sockets.TcpClient]::new()
    try {
        return $client.ConnectAsync($ComputerName, $Port).Wait(1000) -and $client.Connected
    } catch {
        return $false
    } finally {
        $client.Dispose()
    }
}

function Test-BackendHealth {
    param([uri]$Uri)

    $request = [Net.HttpWebRequest][Net.WebRequest]::Create($Uri)
    $request.Proxy = $null
    $request.Timeout = 2000
    $request.ReadWriteTimeout = 2000
    try {
        $response = $request.GetResponse()
        try {
            $reader = [IO.StreamReader]::new($response.GetResponseStream())
            $health = $reader.ReadToEnd() | ConvertFrom-Json
            return ($health.success -eq $true -and $health.data.database -eq 'connected')
        } finally {
            $response.Dispose()
        }
    } catch {
        return $false
    }
}

function New-ServiceJob {
    # Windows Job Object 跟踪整个进程树，包括 npm、Vite 和 Playwright 的子进程。
    if (-not ('Xianyu.ServiceJobV2' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

namespace Xianyu
{
    public sealed class ServiceJobV2 : IDisposable
    {
        private const uint KillOnJobClose = 0x2000;
        private const uint CreateSuspended = 0x0004;
        private const int BasicAccountingInformation = 1;
        private const int ExtendedLimitInformation = 9;
        private readonly SafeFileHandle job;
        private readonly object gate = new object();
        private readonly ControlHandler controlHandler;
        private readonly SafeFileHandle consoleInput;
        private uint originalConsoleMode;
        private bool consoleModeSaved;
        private int stopRequested;
        private bool handlerRegistered;
        private bool disposed;

        private delegate bool ControlHandler(uint signal);

        public bool StopRequested { get { return Volatile.Read(ref stopRequested) != 0; } }

        [StructLayout(LayoutKind.Sequential)]
        private struct SecurityAttributes
        {
            public int Size;
            public IntPtr Descriptor;
            public int InheritHandle;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct BasicLimits
        {
            public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass, SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct ExtendedLimits
        {
            public BasicLimits Basic;
            public ulong ReadOperations, WriteOperations, OtherOperations;
            public ulong ReadBytes, WriteBytes, OtherBytes;
            public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemory, PeakJobMemory;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct Accounting
        {
            public long UserTime, KernelTime, PeriodUserTime, PeriodKernelTime;
            public uint PageFaultCount, TotalProcesses, ActiveProcesses, TerminatedProcesses;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct StartupInfo
        {
            public int Size;
            public IntPtr Reserved, Desktop, Title;
            public uint X, Y, Width, Height, XChars, YChars, FillAttribute, Flags;
            public ushort ShowWindow, ReservedSize;
            public IntPtr ReservedBytes, StandardInput, StandardOutput, StandardError;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct ProcessInfo
        {
            public IntPtr Process, Thread;
            public uint ProcessId, ThreadId;
        }

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern SafeFileHandle CreateJobObject(IntPtr attributes, string name);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetInformationJobObject(SafeFileHandle job, int kind, ref ExtendedLimits limits, int size);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool QueryInformationJobObject(SafeFileHandle job, int kind, out Accounting accounting, int size, IntPtr written);
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern bool CreateProcess(string executable, StringBuilder command, IntPtr processAttributes,
            IntPtr threadAttributes, bool inheritHandles, uint flags, IntPtr environment, string directory,
            ref StartupInfo startup, out ProcessInfo process);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool AssignProcessToJobObject(SafeFileHandle job, IntPtr process);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern uint ResumeThread(IntPtr thread);
        [DllImport("kernel32.dll")]
        private static extern bool TerminateProcess(IntPtr process, uint exitCode);
        [DllImport("kernel32.dll")]
        private static extern bool CloseHandle(IntPtr handle);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetConsoleCtrlHandler(ControlHandler handler, bool add);
        [DllImport("kernel32.dll", EntryPoint = "SetConsoleCtrlHandler", SetLastError = true)]
        private static extern bool SetConsoleCtrlIgnored(IntPtr handler, bool ignore);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetConsoleMode(SafeFileHandle handle, out uint mode);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetConsoleMode(SafeFileHandle handle, uint mode);
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern SafeFileHandle CreateFile(string path, uint access, uint sharing,
            ref SecurityAttributes attributes, uint creation, uint flags, IntPtr template);
        [DllImport("kernel32.dll")]
        private static extern IntPtr GetStdHandle(int kind);
        [DllImport("kernel32.dll")]
        private static extern IntPtr GetCurrentProcess();
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool DuplicateHandle(IntPtr sourceProcess, IntPtr source, IntPtr targetProcess,
            out SafeFileHandle target, uint access, bool inherit, uint options);

        public ServiceJobV2()
        {
            job = CreateJobObject(IntPtr.Zero, null);
            if (job.IsInvalid)
                throw new Win32Exception();

            var limits = new ExtendedLimits();
            limits.Basic.LimitFlags = KillOnJobClose;
            if (!SetInformationJobObject(job, ExtendedLimitInformation, ref limits, Marshal.SizeOf(typeof(ExtendedLimits))))
            {
                var error = new Win32Exception();
                job.Dispose();
                throw error;
            }

            var attributes = new SecurityAttributes { Size = Marshal.SizeOf(typeof(SecurityAttributes)) };
            consoleInput = CreateFile("CONIN$", 0xC0000000, 3, ref attributes, 3, 0, IntPtr.Zero);
            controlHandler = HandleControlSignal;
            if (!SetConsoleCtrlIgnored(IntPtr.Zero, false) || !SetConsoleCtrlHandler(controlHandler, true))
            {
                var error = new Win32Exception();
                consoleInput.Dispose();
                job.Dispose();
                throw error;
            }
            handlerRegistered = true;
            consoleModeSaved = !consoleInput.IsInvalid && GetConsoleMode(consoleInput, out originalConsoleMode);
            if (consoleModeSaved)
                SetConsoleMode(consoleInput, originalConsoleMode | 1);
        }

        public Process Start(string executable, string encodedCommand, string directory)
        {
            lock (gate)
            {
                if (StopRequested)
                    throw new OperationCanceledException();
                if (disposed)
                    throw new ObjectDisposedException("ServiceJobV2");
                return StartProcess(executable, encodedCommand, directory);
            }
        }

        private Process StartProcess(string executable, string encodedCommand, string directory)
        {
            // NUL keeps Vite/readline from changing the shared console's input mode or consuming keyboard input.
            var attributes = new SecurityAttributes { Size = Marshal.SizeOf(typeof(SecurityAttributes)), InheritHandle = 1 };
            using (var input = CreateFile("NUL", 0x80000000, 3, ref attributes, 3, 0, IntPtr.Zero))
            using (var output = InheritStandardHandle(-11))
            using (var errorOutput = InheritStandardHandle(-12))
            {
                if (input.IsInvalid)
                    throw new Win32Exception();
                return StartWithHandles(executable, encodedCommand, directory,
                    input.DangerousGetHandle(), output.DangerousGetHandle(), errorOutput.DangerousGetHandle());
            }
        }

        private static SafeFileHandle InheritStandardHandle(int kind)
        {
            SafeFileHandle duplicate;
            var current = GetCurrentProcess();
            if (!DuplicateHandle(current, GetStdHandle(kind), current, out duplicate, 0, true, 2))
                throw new Win32Exception();
            return duplicate;
        }

        private Process StartWithHandles(string executable, string encodedCommand, string directory,
            IntPtr input, IntPtr output, IntPtr errorOutput)
        {
            var startup = new StartupInfo {
                Size = Marshal.SizeOf(typeof(StartupInfo)), Flags = 0x100,
                StandardInput = input, StandardOutput = output, StandardError = errorOutput
            };
            var command = new StringBuilder("\"" + executable + "\" -NoProfile -EncodedCommand " + encodedCommand);
            ProcessInfo child;
            if (!CreateProcess(executable, command, IntPtr.Zero, IntPtr.Zero, true,
                CreateSuspended, IntPtr.Zero, directory, ref startup, out child))
                throw new Win32Exception();

            // Assign before resuming so descendants inherit the job. The child shares the launcher's console.
            Process process = null;
            try
            {
                if (!AssignProcessToJobObject(job, child.Process))
                    throw new Win32Exception();
                process = Process.GetProcessById((int)child.ProcessId);
                // Retain the handle so the exit code is available even if the child exits immediately.
                var handle = process.Handle;
                if (ResumeThread(child.Thread) == uint.MaxValue)
                    throw new Win32Exception();
                return process;
            }
            catch
            {
                TerminateProcess(child.Process, 1);
                if (process != null)
                    process.Dispose();
                throw;
            }
            finally
            {
                CloseHandle(child.Thread);
                CloseHandle(child.Process);
            }
        }

        public void WaitForExit(int milliseconds)
        {
            var timer = Stopwatch.StartNew();
            while (timer.ElapsedMilliseconds < milliseconds)
            {
                lock (gate)
                {
                    Accounting accounting;
                    if (job.IsClosed ||
                        !QueryInformationJobObject(job, BasicAccountingInformation, out accounting, Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero) ||
                        accounting.ActiveProcesses == 0)
                        return;
                }
                Thread.Sleep(100);
            }
        }

        private bool HandleControlSignal(uint signal)
        {
            if (signal > 2)
                return false;
            if (Interlocked.Exchange(ref stopRequested, 1) == 0)
            {
                if (signal == 2)
                    CloseJob();
                else
                    ThreadPool.QueueUserWorkItem(delegate {
                        // Cleanup also runs if PowerShell is blocked inside a native command.
                        WaitForExit(5000);
                        CloseJob();
                    });
            }
            return true;
        }

        private void CloseJob()
        {
            lock (gate)
                job.Dispose();
        }

        public void Dispose()
        {
            lock (gate)
            {
                if (disposed)
                    return;
                disposed = true;
                job.Dispose();
                if (consoleModeSaved)
                    SetConsoleMode(consoleInput, originalConsoleMode);
                consoleInput.Dispose();
                if (handlerRegistered)
                {
                    SetConsoleCtrlHandler(controlHandler, false);
                    handlerRegistered = false;
                }
            }
        }
    }
}
'@
    }
    return [Xianyu.ServiceJobV2]::new()
}

function Start-ServiceConsole {
    param([string]$Name, [string]$Directory, [string]$Executable, [string[]]$Arguments)

    # 用 PowerShell 字符串字面量传参，再编码子命令以保留空格和中文路径。
    $titleLiteral = "'" + $Name.Replace("'", "''") + "'"
    $commandLiterals = foreach ($item in (@($Executable) + $Arguments)) {
        "'" + $item.Replace("'", "''") + "'"
    }
    $consoleSetup = ''
    if (-not $SingleWindow) {
        $consoleSetup = "[Console]::Title = $titleLiteral"
    }
    $reportExit = 'if ($LASTEXITCODE -ne 0) { Write-Warning "进程退出，代码 $LASTEXITCODE" }'
    if ($SingleWindow) {
        $reportExit += [Environment]::NewLine + 'exit $LASTEXITCODE'
    }
    $childCommand = @"
$consoleSetup
& $($commandLiterals -join ' ')
$reportExit
"@
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($childCommand))
    if ($SingleWindow) {
        $startedProcesses[$Name] = $serviceJob.Start($windowsPowerShell, $encoded, $Directory)
        return
    }
    Start-Process -FilePath $windowsPowerShell -WorkingDirectory $Directory -WindowStyle Normal -ArgumentList '-NoProfile', '-NoExit', '-EncodedCommand', $encoded
}

function Wait-ServiceReady {
    param([string]$Description, [scriptblock]$Probe, [int]$TimeoutSeconds = $StartupTimeoutSeconds)

    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        if ($serviceJob -and $serviceJob.StopRequested) {
            throw [OperationCanceledException]::new('已收到停止请求。')
        }
        foreach ($entry in $startedProcesses.GetEnumerator()) {
            if ($entry.Value.HasExited) {
                throw "$($entry.Key) 在启动期间退出（退出码 $($entry.Value.ExitCode)）。请查看上方日志。"
            }
        }
        if (& $Probe) { return }
        Start-Sleep -Milliseconds 500
    } while ($timer.Elapsed.TotalSeconds -lt $TimeoutSeconds)

    throw "$Description 在 $TimeoutSeconds 秒内未就绪。请检查对应日志控制台。"
}

function Invoke-PythonProbe {
    param([string]$Python, [string]$Code)

    # Windows PowerShell 5.1 会把原生命令的 stderr 包装成错误记录。
    $ErrorActionPreference = 'Continue'
    $PSNativeCommandUseErrorActionPreference = $false
    & $Python -c $Code 2>$null
}

function Sync-PythonDependencies {
    param([string]$Directory, [string]$Python)

    $manifest = Join-Path $Directory 'pyproject.toml'
    if (-not (Test-Path -LiteralPath $manifest -PathType Leaf)) {
        throw "找不到 $manifest。请同步完整的项目代码。"
    }

    $stamp = Join-Path $Directory '.venv\xianyu-pyproject.sha256'
    $hash = (Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash
    if (Test-Path -LiteralPath $stamp -PathType Leaf) {
        if ([IO.File]::ReadAllText($stamp) -eq $hash) { return }
        Remove-Item -LiteralPath $stamp
    }

    Push-Location -LiteralPath $Directory
    try {
        Write-Host "正在同步 Python 依赖：$Directory"
        $PSNativeCommandUseErrorActionPreference = $false
        & $Python -m pip --disable-pip-version-check install -e .
        if ($LASTEXITCODE -ne 0) {
            throw "Python 依赖安装失败：$Directory。请查看上方 pip 日志。"
        }
        [IO.File]::WriteAllText($stamp, $hash)
    } finally {
        Pop-Location
    }
}

function Sync-FrontendDependencies {
    param([string]$Directory, [string]$Node, [string]$Npm)

    $checkDependencies = @'
const fs = require('node:fs')
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
const dependencyTypes = ['dependencies', 'devDependencies', 'optionalDependencies']

function dependenciesMatch() {
    const manifest = readJson('package.json')
    const { packages: expected } = readJson('package-lock.json')
    const { packages: installed } = readJson('node_modules/.package-lock.json')
    const root = expected['']

    for (const type of dependencyTypes) {
        const declared = manifest[type] || {}
        const locked = root[type] || {}
        if (Object.keys(declared).length !== Object.keys(locked).length) return false
        for (const [name, spec] of Object.entries(declared)) {
            if (locked[name] !== spec) return false
            if (type === 'optionalDependencies') continue
            const key = 'node_modules/' + name
            if (readJson(key + '/package.json').version !== expected[key]?.version) return false
        }
    }

    return Object.entries(expected).every(([key, entry]) => {
        if (!key) return true
        const actual = installed[key]
        if (!actual) return entry.optional === true
        return actual.version === entry.version && actual.integrity === entry.integrity
    })
}

try {
    process.exitCode = dependenciesMatch() ? 0 : 1
} catch {
    process.exitCode = 1
}
'@

    Push-Location -LiteralPath $Directory
    try {
        if (-not (Test-Path -LiteralPath 'package-lock.json' -PathType Leaf)) {
            throw "找不到 $Directory\package-lock.json。请同步完整的项目代码。"
        }

        $PSNativeCommandUseErrorActionPreference = $false
        & $Node -e $checkDependencies
        if ($LASTEXITCODE -eq 0) { return }

        Write-Host "正在同步前端依赖：$Directory"
        & $Npm ci --include=dev --prefer-offline --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) {
            throw "前端依赖安装失败：$Directory。请查看上方 npm 日志。"
        }
        & $Node -e $checkDependencies
        if ($LASTEXITCODE -ne 0) {
            throw "前端依赖安装后仍与锁文件不一致：$Directory。请检查 npm 配置和上方日志。"
        }
    } finally {
        Pop-Location
    }
}

# 通过各服务自己的 Python 和配置类读取 .env，只返回探测所需的字段。
$loadSettings = @'
import sys
from pathlib import Path
sys.path.append(str(next(p for p in Path.cwd().parents if (p / 'common' / 'core' / 'config.py').is_file())))
from app.core.config import get_settings
s = get_settings()
'@
$readSettings = $loadSettings + [Environment]::NewLine + @'
import json
print(json.dumps(dict(port=s.service_port, host=s.host, mysql_host=s.mysql_host, mysql_port=s.mysql_port, redis_host=s.redis_host, redis_port=s.redis_port)))
'@
$pingRedis = $loadSettings + [Environment]::NewLine + @'
from redis import Redis
from redis.exceptions import AuthenticationError
try:
    with Redis.from_url(s.redis_url, socket_connect_timeout=1, socket_timeout=1) as client:
        sys.exit(0 if client.ping() else 1)
except AuthenticationError:
    sys.exit(2)
'@

$mutex = [Threading.Mutex]::new($false, 'Local\XianyuAutoReplyLauncher')
$hasLock = $false
$serviceJob = $null
$startedProcesses = [ordered]@{}
try {
    try {
        $hasLock = $mutex.WaitOne(0)
    } catch [Threading.AbandonedMutexException] {
        $hasLock = $true
    }
    if (-not $hasLock) { throw '另一个闲鱼启动脚本正在运行。' }

    $root = (Resolve-Path -LiteralPath $ProjectRoot).ProviderPath
    $npm = Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $npm) { throw '找不到 npm.cmd。请检查目标机器的 Node.js 和 PATH。' }
    $node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $node) { throw '找不到 node.exe。请检查目标机器的 Node.js 和 PATH。' }

    # Backend-Web 要完成数据库初始化，首次为历史数据建索引时需要更长的等待时间。
    $backendTimeout = 300
    if ($PSBoundParameters.ContainsKey('StartupTimeoutSeconds')) {
        $backendTimeout = $StartupTimeoutSeconds
    }
    $services = @(
        @{ Name = 'backend-web'; Folder = 'backend-web'; HealthTimeout = $backendTimeout }
        @{ Name = 'websocket'; Folder = 'websocket'; HealthTimeout = $StartupTimeoutSeconds }
        @{ Name = 'scheduler'; Folder = 'scheduler'; HealthTimeout = $StartupTimeoutSeconds }
        @{ Name = 'frontend'; Folder = 'frontend'; Port = 9000 }
        @{ Name = 'promotion backend'; Folder = 'promotion\backend' }
        @{ Name = 'promotion frontend'; Folder = 'promotion\frontend'; Port = 9001 }
    )
    $configuredPorts = @{}
    $checkedMysql = @{}
    $frontends = @()
    foreach ($service in $services) {
        $service.Directory = Join-Path $root $service.Folder
        $service.Address = '127.0.0.1'
        if ($service.Port) {
            $frontends += $service
            $entry = Join-Path $service.Directory 'package.json'
            $service.Executable = $npm.Source
            $service.Arguments = @('run', 'dev', '--', '--port', [string]$service.Port, '--strictPort')
        } else {
            $entry = Join-Path $service.Directory 'main.py'
            $service.Executable = Join-Path $service.Directory '.venv\Scripts\python.exe'
            $service.Arguments = @('main.py')
        }
        foreach ($file in @($entry, $service.Executable)) {
            if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
                throw "找不到 $file。请检查源码目录和已安装的依赖。"
            }
        }

        if (-not $service.Port) {
            Sync-PythonDependencies -Directory $service.Directory -Python $service.Executable
            Push-Location -LiteralPath $service.Directory
            try {
                $settingsJson = Invoke-PythonProbe -Python $service.Executable -Code $readSettings
                if ($LASTEXITCODE -ne 0) {
                    throw "无法读取 $($service.Directory) 的配置。请检查该目录的 .venv 和 .env。"
                }
                $settings = $settingsJson | ConvertFrom-Json
            } finally {
                Pop-Location
            }
            $service.Settings = $settings
            $service.Port = [int]$settings.port
            if ($settings.host -notin @('0.0.0.0', '::')) { $service.Address = $settings.host }

            $mysqlEndpoint = '{0}:{1}' -f $settings.mysql_host, $settings.mysql_port
            if (-not $checkedMysql.ContainsKey($mysqlEndpoint)) {
                if (-not (Test-TcpPort -ComputerName $settings.mysql_host -Port $settings.mysql_port)) {
                    throw "无法连接 MySQL $mysqlEndpoint。请启动 MySQL，或检查 $($service.Directory) 的 .env。"
                }
                $checkedMysql[$mysqlEndpoint] = $true
            }
        }
        if ($configuredPorts.ContainsKey($service.Port)) {
            throw "$($service.Name) 与 $($configuredPorts[$service.Port]) 使用了相同端口 $($service.Port)。"
        }
        $configuredPorts[$service.Port] = $service.Name
    }

    $listeners = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
    foreach ($service in $services) {
        if ($service.Port -in $listeners.Port) {
            throw "$($service.Name) 的端口 $($service.Port) 已被占用。请确认项目是否已启动，或排查端口冲突。"
        }
    }

    foreach ($frontend in $frontends) {
        Sync-FrontendDependencies -Directory $frontend.Directory -Node $node.Source -Npm $npm.Source
    }

    if ($SingleWindow) {
        $serviceJob = New-ServiceJob
        Write-Host '单窗口模式。按 Ctrl+C 停止本次启动的服务。'
    }

    $backend = $services[0]
    $redisHost = $backend.Settings.redis_host
    $redisPort = [int]$backend.Settings.redis_port
    if (-not (Test-TcpPort -ComputerName $redisHost -Port $redisPort)) {
        if ($redisHost -notin @('localhost', '127.0.0.1', '::1', $env:COMPUTERNAME)) {
            throw "无法连接项目配置的 Redis $($redisHost):$redisPort。请检查该实例。"
        }
        $redisDirectory = (Resolve-Path -LiteralPath $RedisDir).ProviderPath
        $redisExe = Join-Path $redisDirectory 'redis-server.exe'
        $configPath = $RedisConfig
        if (-not [IO.Path]::IsPathRooted($configPath)) {
            $configPath = Join-Path $redisDirectory $configPath
        }
        foreach ($file in @($redisExe, $configPath)) {
            if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
                throw "找不到 $file。请检查 -RedisDir 和 -RedisConfig。"
            }
        }
        $configFile = Get-Item -LiteralPath $configPath
        $redisArgument = $configFile.Name
        if ($configFile.DirectoryName -ne $redisDirectory) {
            # Cygwin 版 Redis 使用 POSIX 格式的绝对路径。
            $redisArgument = $configFile.FullName -replace '\\', '/'
            if ($redisArgument -match '^([A-Za-z]):(/.*)$') {
                $redisArgument = '/cygdrive/' + $Matches[1].ToLowerInvariant() + $Matches[2]
            }
        }
        Write-Host "启动 Redis，等待 $($redisHost):$redisPort"
        Start-ServiceConsole -Name 'Redis' -Directory $redisDirectory -Executable $redisExe -Arguments @($redisArgument)
    }

    Push-Location -LiteralPath $backend.Directory
    try {
        Wait-ServiceReady "Redis $($redisHost):$redisPort 的 PING 检查" {
            $null = Invoke-PythonProbe -Python $backend.Executable -Code $pingRedis
            if ($LASTEXITCODE -eq 2) { throw 'Redis 认证失败。请检查 backend-web 的 .env 和 Redis 配置。' }
            return ($LASTEXITCODE -eq 0)
        }
    } finally {
        Pop-Location
    }
    Write-Host 'Redis 已就绪'

    foreach ($service in $services) {
        Write-Host "启动 $($service.Name)（$($service.Port)）"
        Start-ServiceConsole -Name $service.Name -Directory $service.Directory -Executable $service.Executable -Arguments $service.Arguments
        if ($service.HealthTimeout) {
            $url = [UriBuilder]::new('http', $service.Address, $service.Port, '/health').Uri
            Wait-ServiceReady "$($service.Name) $url" { Test-BackendHealth -Uri $url } -TimeoutSeconds $service.HealthTimeout
        } else {
            Wait-ServiceReady "$($service.Name) 端口 $($service.Port)" {
                Test-TcpPort -ComputerName $service.Address -Port $service.Port
            }
        }
        Write-Host "$($service.Name) 已就绪"
    }

    Write-Host '主系统     http://localhost:9000'
    Write-Host '推广返佣   http://localhost:9001'
    if ($SingleWindow) {
        while (-not $serviceJob.StopRequested) { Start-Sleep -Milliseconds 200 }
    }
} catch {
    if (-not ($serviceJob -and $serviceJob.StopRequested)) { throw }
} finally {
    if ($serviceJob) {
        try {
            Write-Host '正在停止本次启动的服务……'
            $serviceJob.WaitForExit(5000)
        } finally {
            $serviceJob.Dispose()
            foreach ($process in $startedProcesses.Values) {
                $process.Dispose()
            }
        }
        Write-Host '本次启动的服务已停止。'
    }
    if ($hasLock) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
