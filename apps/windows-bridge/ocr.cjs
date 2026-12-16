"use strict";

const { win32 } = require("node:path");
const { execFile } = require("node:child_process");
const png = Buffer.from("89504e470d0a1a0a", "hex");
const jpeg = Buffer.from("ffd8ff", "hex");
const command = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$ocrType = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$decoderType = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
$bitmapType = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType = WindowsRuntime]
$resultType = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType = WindowsRuntime]
$engine = $ocrType::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) { exit 0 }
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and
    $_.GetGenericArguments().Length -eq 1 -and $_.GetParameters().Length -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation?1'
} | Select-Object -First 1
function Get-OperationResult($operation, [Type]$resultClass) {
    $task = $asTask.MakeGenericMethod($resultClass).Invoke($null, @($operation))
    $task.GetAwaiter().GetResult()
}
$bytes = [System.IO.MemoryStream]::new()
try {
    [Console]::OpenStandardInput().CopyTo($bytes)
    $bytes.Position = 0
    $stream = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($bytes)
    $decoder = Get-OperationResult ($decoderType::CreateAsync($stream)) $decoderType
    if ($decoder.PixelWidth -gt $ocrType::MaxImageDimension -or $decoder.PixelHeight -gt $ocrType::MaxImageDimension) { exit 0 }
    if ($decoder.PixelWidth * $decoder.PixelHeight -gt 33554432) { exit 0 }
    $bitmap = Get-OperationResult ($decoder.GetSoftwareBitmapAsync()) $bitmapType
    $result = Get-OperationResult ($engine.RecognizeAsync($bitmap)) $resultType
    $text = [string]$result.Text
    [Console]::Write($text.Substring(0, [Math]::Min(4000, $text.Length)))
} finally {
    if ($bitmap) { $bitmap.Dispose() }
    if ($stream) { $stream.Dispose() }
    $bytes.Dispose()
}
`;

async function recognize(
  bytes,
  { platform = process.platform, env = process.env, invoke = execFile } = {},
) {
  const root = env.SystemRoot || env.SYSTEMROOT;
  if (
    platform !== "win32" ||
    !Buffer.isBuffer(bytes) ||
    bytes.length > 32 * 1024 * 1024 ||
    !(
      bytes.subarray(0, png.length).equals(png) ||
      bytes.subarray(0, jpeg.length).equals(jpeg)
    ) ||
    !/^[A-Za-z]:\\/.test(root)
  ) {
    return "";
  }
  const system = win32.join(root, "System32");
  const powershell = win32.join(
    system,
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  try {
    const text = await new Promise((resolve, reject) => {
      const child = invoke(
        powershell,
        [
          "-NoLogo",
          "-NoProfile",
          "-NonInteractive",
          "-MTA",
          "-Command",
          command,
        ],
        {
          windowsHide: true,
          encoding: "utf8",
          shell: false,
          timeout: 12000,
          maxBuffer: 32768,
          cwd: system,
          env: {
            SystemRoot: root,
            WINDIR: root,
            USERPROFILE: env.USERPROFILE,
            TEMP: env.TEMP,
            TMP: env.TMP,
            LOCALAPPDATA: env.LOCALAPPDATA,
            APPDATA: env.APPDATA,
            PATH: win32.dirname(powershell) + ";" + system,
          },
        },
        (error, stdout) => {
          if (error) {
            reject(error);
          } else {
            resolve(stdout);
          }
        },
      );
      child.stdin.once("error", reject);
      child.stdin.end(bytes);
    });
    return text
      .replace(/[\p{Cc}\p{Cf}]/gu, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 4000)
      .toWellFormed();
  } catch {
    return "";
  }
}
module.exports = { recognize };
