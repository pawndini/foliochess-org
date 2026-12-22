# Build FolioChess for SteamOS

The SteamOS download uses the standard Electron 45.7.0 Linux x86-64 runtime. Build the web assets into `dist` with Node.js 22.18 or newer.

```sh
npm ci
npm run build
cd desktop
npm ci --ignore-scripts
npm ci --prefix steamos-ocr --ignore-scripts
mkdir -p linux-app
cp main.cjs preload.cjs native-engine.cjs package.json linux-app/
cp ../LICENSE linux-app/
cp -R ../dist linux-app/site
node steamos-ocr/stage.cjs linux-app/site
./node_modules/.bin/asar pack linux-app app.asar
```

Download the `electron-v45.7.0-linux-x64.zip` runtime from the [official Electron release](https://github.com/electron/electron/releases/tag/v45.7.0) and verify it against the release's `SHASUMS256.txt`. Pass the original source archive as the third argument.

```sh
python3 build-steamos.py electron-v45.7.0-linux-x64.zip app.asar \
  FolioChess-Source.zip FolioChess-SteamOS-x86_64.tar.gz
```
