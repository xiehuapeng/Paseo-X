Set sh = CreateObject("WScript.Shell")
scriptPath = sh.ExpandEnvironmentStrings("%LOCALAPPDATA%\AntigravityQuota\quota-sampler.ps1")
WScript.Quit sh.Run("powershell.exe -NoProfile -ExecutionPolicy Bypass -File """ & scriptPath & """", 0, True)
