# Build FolioChess for Windows

This package builds the FolioChess reader and supports Windows UCI engines. The Windows app bundles the reader, sample books, recognition models, and Stockfish 19 lite.

Run these commands from the root of a fresh checkout on x64 Windows. The build uses Node.js 22.18 or newer and the Windows .NET Framework compiler.

```powershell
npm.cmd ci
npm.cmd run build

Set-Location desktop
npm.cmd ci --ignore-scripts
Copy-Item -LiteralPath ../dist -Destination site -Recurse
Copy-Item -LiteralPath ../LICENSE -Destination LICENSE
& .\node_modules\.bin\electron-builder.cmd --win dir --x64 --publish never
./build-launcher.ps1
```

The executable is `desktop/release/FolioChess.exe`. On first launch it unpacks the bundled runtime into your Windows local app data. The reader's library and engine selection are stored in the app's own profile.

To use a different engine, open **Engine → Choose UCI engine (.exe)** and select the extracted Windows executable. Use **Engine → Use bundled Stockfish** to switch back.
