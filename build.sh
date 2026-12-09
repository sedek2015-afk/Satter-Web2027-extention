#!/usr/bin/env bash
# Builds dist/satter-chromium.zip (Chrome, Edge, Brave, Opera) and dist/satter-firefox.zip
set -e
cd "$(dirname "$0")"
rm -rf dist && mkdir -p dist/chromium dist/firefox
FILES="manifest.json defaults.js background.js engine.js modeldb.mjs offscreen.html content.js content.css popup.html popup.css popup.js models.html models.js label.html label.js pages.css icons lib models"
cp -r $FILES dist/chromium/
cp -r $FILES background.html dist/firefox/
cp manifest.firefox.json dist/firefox/manifest.json
rm dist/firefox/offscreen.html
(cd dist/chromium && zip -qr ../satter-chromium.zip .)
(cd dist/firefox && zip -qr ../satter-firefox.zip .)
ls -la dist/*.zip
