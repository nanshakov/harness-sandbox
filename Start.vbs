Option Explicit
Dim shell, fs, root, result
Set shell = CreateObject("WScript.Shell")
Set fs = CreateObject("Scripting.FileSystemObject")
root = fs.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = root
result = shell.Run("node manager.mjs web", 0, True)
If result <> 0 Then MsgBox "Could not open Harness Sandbox. Run Start.bat to see details.", 48, "Harness Sandbox"
