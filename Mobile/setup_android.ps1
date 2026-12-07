# Run ONCE after Flutter + Android Studio are installed.
# Generates the android/ folder around the existing lib/ code and applies the
# settings this app needs. Safe to re-run.
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

if (-not (Get-Command flutter -ErrorAction SilentlyContinue)) {
  Write-Error 'flutter is not on PATH. Install Flutter first (see README.md).'
}

# 1. Generate platform files. Existing files (lib/, pubspec.yaml) are kept.
flutter create --platforms=android --org com.superlinkit --project-name superlink_crm .
Remove-Item -ErrorAction SilentlyContinue test\widget_test.dart   # template test refers to the demo app

# 2. AndroidManifest: internet permission for release builds + allow http://
#    (the live CRM is served on plain http://72.61.236.52:2000)
$manifest = 'android\app\src\main\AndroidManifest.xml'
$m = Get-Content $manifest -Raw
if ($m -notmatch 'android.permission.INTERNET') {
  $perms = @(
    '<uses-permission android:name="android.permission.INTERNET"/>',
    '<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION"/>',
    '<uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION"/>',
    '<uses-permission android:name="android.permission.CAMERA"/>'
  ) -join "`n    "
  $m = $m -replace '(\s*)<application', "`n    $perms`$1<application"
}
# Package visibility (Android 11+) for phone dialer, maps and browser links
if ($m -notmatch 'android.intent.action.DIAL') {
  $intents = @(
    '<intent><action android:name="android.intent.action.DIAL"/><data android:scheme="tel"/></intent>',
    '<intent><action android:name="android.intent.action.VIEW"/><data android:scheme="https"/></intent>',
    '<intent><action android:name="android.intent.action.VIEW"/><data android:scheme="geo"/></intent>'
  ) -join "`n        "
  if ($m -match '<queries>') { $m = $m.Replace('<queries>', "<queries>`n        $intents") }
  else { $m = $m.Replace('</manifest>', "    <queries>`n        $intents`n    </queries>`n</manifest>") }
}
if ($m -notmatch 'usesCleartextTraffic') {
  $m = $m -replace '<application', '<application android:usesCleartextTraffic="true"'
}
$m = $m -replace 'android:label="superlink_crm"', 'android:label="SuperLink CRM"'
[IO.File]::WriteAllText((Resolve-Path $manifest), $m, (New-Object Text.UTF8Encoding $false))

# 3. flutter_secure_storage needs Android 6.0+ (minSdk 23)
foreach ($g in 'android\app\build.gradle.kts', 'android\app\build.gradle') {
  if (Test-Path $g) {
    $t = Get-Content $g -Raw
    $t = $t -replace 'minSdk\s*=\s*flutter\.minSdkVersion', 'minSdk = 23'
    $t = $t -replace 'minSdkVersion\s+flutter\.minSdkVersion', 'minSdkVersion 23'
    [IO.File]::WriteAllText((Resolve-Path $g), $t, (New-Object Text.UTF8Encoding $false))
  }
}

flutter pub get
Write-Host "`nDone. Connect a phone (USB debugging on) and run:  flutter run" -ForegroundColor Green
