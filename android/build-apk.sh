#!/usr/bin/env bash
# ==========================================================================
# LumiNote Pro — Native Android APK Builder (Zero-Gradle, Direct SDK Toolchain)
# Uses Android SDK 35 (aapt2, d8, zipalign, apksigner) + OpenJDK 21
# ==========================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
BUILD_DIR="$SCRIPT_DIR/build"
DIST_DIR="$PROJECT_DIR/dist"

ANDROID_SDK="${ANDROID_HOME:-/opt/android-sdk}"
BUILD_TOOLS="$ANDROID_SDK/build-tools/35.0.0"
PLATFORM_JAR="$ANDROID_SDK/platforms/android-35/android.jar"

AAPT2="$BUILD_TOOLS/aapt2"
D8="$BUILD_TOOLS/d8"
ZIPALIGN="$BUILD_TOOLS/zipalign"
APKSIGNER="$BUILD_TOOLS/apksigner"

KEYSTORE="$SCRIPT_DIR/luminote-release.keystore"
KEY_ALIAS="luminote"
KEY_PASS="LumiNotePro2026!"
OUT_APK="$DIST_DIR/LumiNote-Pro-v2.0.0.apk"

echo "🎨 Generating high-res Android launcher icons..."
python3 "$SCRIPT_DIR/generate-icons.py"

echo "🧹 Preparing build workspace..."
rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR/compiled_res" "$BUILD_DIR/gen" "$BUILD_DIR/obj" "$BUILD_DIR/dex" "$BUILD_DIR/assets/www" "$DIST_DIR"

echo "📦 Bundling web PWA assets into APK assets/www..."
cp -r "$PROJECT_DIR/public/"* "$BUILD_DIR/assets/www/"

echo "🔨 Compiling Android resources with aapt2..."
"$AAPT2" compile --dir "$SCRIPT_DIR/res" -o "$BUILD_DIR/res.zip"

echo "🔗 Linking resources & generating R.java..."
"$AAPT2" link \
  -o "$BUILD_DIR/unsigned.apk" \
  -I "$PLATFORM_JAR" \
  --manifest "$SCRIPT_DIR/AndroidManifest.xml" \
  --java "$BUILD_DIR/gen" \
  -A "$BUILD_DIR/assets" \
  -R "$BUILD_DIR/res.zip" \
  --auto-add-overlay

echo "☕ Compiling Java sources (target Java 11 bytecode)..."
find "$SCRIPT_DIR/src" "$BUILD_DIR/gen" -name "*.java" > "$BUILD_DIR/sources.txt"
javac \
  -source 11 -target 11 \
  -classpath "$PLATFORM_JAR" \
  -d "$BUILD_DIR/obj" \
  @"$BUILD_DIR/sources.txt"

echo "⚡ Converting JVM bytecode to Android DEX with d8..."
CLASS_FILES=$(find "$BUILD_DIR/obj" -name "*.class")
"$D8" --min-api 26 --lib "$PLATFORM_JAR" --output "$BUILD_DIR/dex" $CLASS_FILES

echo "📥 Packaging classes.dex into APK..."
(cd "$BUILD_DIR/dex" && zip -q -u "$BUILD_DIR/unsigned.apk" classes.dex)

echo "📐 Zip-aligning APK..."
"$ZIPALIGN" -f -p 4 "$BUILD_DIR/unsigned.apk" "$BUILD_DIR/aligned.apk"

if [ ! -f "$KEYSTORE" ]; then
  echo "🔐 Generating 2048-bit RSA release keystore..."
  keytool -genkeypair -v \
    -keystore "$KEYSTORE" \
    -storepass "$KEY_PASS" \
    -keypass "$KEY_PASS" \
    -alias "$KEY_ALIAS" \
    -keyalg RSA \
    -keysize 2048 \
    -validity 9125 \
    -dname "CN=LumiNote Pro, OU=Mobile, O=LumiNote, L=Taipei, ST=Taiwan, C=TW" >/dev/null 2>&1
fi

echo "✍️ Signing APK with apksigner (v1 + v2 + v3)..."
"$APKSIGNER" sign \
  --ks "$KEYSTORE" \
  --ks-key-alias "$KEY_ALIAS" \
  --ks-pass "pass:$KEY_PASS" \
  --key-pass "pass:$KEY_PASS" \
  --out "$OUT_APK" \
  "$BUILD_DIR/aligned.apk"

echo "🔍 Verifying APK signature..."
"$APKSIGNER" verify --verbose "$OUT_APK"

SIZE=$(du -h "$OUT_APK" | awk '{print $1}')
echo "✅ Built & verified signed Android APK: $OUT_APK ($SIZE)"
